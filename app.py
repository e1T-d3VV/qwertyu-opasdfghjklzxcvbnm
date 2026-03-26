"""
AnonChat - E2EE Anonymous Messaging Application
Server never sees plaintext messages.
"""

from flask import Flask, render_template, request, jsonify, session
from flask_socketio import SocketIO, emit, join_room, leave_room
import sqlite3
import uuid
import hashlib
import json
import os
from datetime import datetime
import secrets

app = Flask(__name__)
app.secret_key = secrets.token_hex(32)
socketio = SocketIO(app, cors_allowed_origins="*", async_mode='eventlet',
                    logger=False, engineio_logger=False)

# ──────────────────────────────────────────────
# App-level password (SHA-256 hashed)
APP_PASSWORD = "qqwweerr11223344556677p01"
APP_PASSWORD_HASH = hashlib.sha256(APP_PASSWORD.encode()).hexdigest()
DB_PATH = os.path.join(os.path.dirname(__file__), "data", "chat.db")

# Online tracking: user_id -> socket_id  &  socket_id -> user_id
online_users: dict[str, str] = {}
socket_to_user: dict[str, str] = {}

# ──────────────────────────────────────────────
# Database helpers
# ──────────────────────────────────────────────
def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    return conn

def init_db():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = get_db()
    c = conn.cursor()
    c.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            id           TEXT PRIMARY KEY,
            display_name TEXT NOT NULL,
            public_key   TEXT NOT NULL,
            created_at   TEXT NOT NULL,
            last_seen    TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS rooms (
            id          TEXT PRIMARY KEY,
            name        TEXT,
            type        TEXT NOT NULL DEFAULT 'direct',
            created_by  TEXT NOT NULL,
            created_at  TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS room_members (
            room_id             TEXT NOT NULL,
            user_id             TEXT NOT NULL,
            encrypted_group_key TEXT,
            creator_id          TEXT,
            joined_at           TEXT NOT NULL,
            PRIMARY KEY (room_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS messages (
            id                TEXT PRIMARY KEY,
            room_id           TEXT NOT NULL,
            sender_id         TEXT NOT NULL,
            encrypted_content TEXT NOT NULL,
            message_type      TEXT NOT NULL DEFAULT 'text',
            created_at        TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, created_at);
    """)
    conn.commit()
    conn.close()

# ──────────────────────────────────────────────
# REST endpoints
# ──────────────────────────────────────────────
@app.route("/")
def index():
    return render_template("index.html")

@app.route("/api/auth", methods=["POST"])
def auth():
    data = request.get_json(silent=True) or {}
    pw = data.get("password", "")
    if hashlib.sha256(pw.encode()).hexdigest() != APP_PASSWORD_HASH:
        return jsonify({"success": False, "error": "Geçersiz şifre"}), 401
    session["authenticated"] = True
    token = secrets.token_hex(32)
    session["token"] = token
    return jsonify({"success": True, "token": token})

@app.route("/api/register", methods=["POST"])
def register():
    if not session.get("authenticated"):
        return jsonify({"error": "Yetkisiz"}), 401
    data = request.get_json(silent=True) or {}
    user_id = data.get("user_id") or str(uuid.uuid4())
    display_name = data.get("display_name") or f"Anon-{user_id[:8]}"
    public_key = data.get("public_key", "")
    now = datetime.utcnow().isoformat()
    conn = get_db()
    c = conn.cursor()
    existing = c.execute("SELECT id FROM users WHERE id=?", (user_id,)).fetchone()
    if existing:
        c.execute("UPDATE users SET public_key=?, last_seen=?, display_name=? WHERE id=?",
                  (public_key, now, display_name, user_id))
    else:
        c.execute("INSERT INTO users VALUES (?,?,?,?,?)",
                  (user_id, display_name, public_key, now, now))
    conn.commit()
    conn.close()
    return jsonify({"success": True, "user_id": user_id, "display_name": display_name})

@app.route("/api/users")
def get_users():
    if not session.get("authenticated"):
        return jsonify({"error": "Yetkisiz"}), 401
    conn = get_db()
    users = conn.execute(
        "SELECT id, display_name, public_key, last_seen FROM users"
    ).fetchall()
    conn.close()
    return jsonify([{
        "id": u["id"],
        "display_name": u["display_name"],
        "public_key": u["public_key"],
        "last_seen": u["last_seen"],
        "online": u["id"] in online_users
    } for u in users])

@app.route("/api/users/<uid>/key")
def get_user_key(uid):
    if not session.get("authenticated"):
        return jsonify({"error": "Yetkisiz"}), 401
    conn = get_db()
    u = conn.execute(
        "SELECT id, display_name, public_key FROM users WHERE id=?", (uid,)
    ).fetchone()
    conn.close()
    if not u:
        return jsonify({"error": "Kullanıcı bulunamadı"}), 404
    return jsonify(dict(u))

@app.route("/api/rooms")
def get_rooms():
    if not session.get("authenticated"):
        return jsonify({"error": "Yetkisiz"}), 401
    uid = request.args.get("user_id", "")
    conn = get_db()
    rows = conn.execute("""
        SELECT r.id, r.name, r.type, r.created_by, r.created_at,
               rm.encrypted_group_key, rm.creator_id
        FROM rooms r
        JOIN room_members rm ON r.id = rm.room_id
        WHERE rm.user_id = ?
        ORDER BY r.created_at DESC
    """, (uid,)).fetchall()
    result = []
    for row in rows:
        members = conn.execute("""
            SELECT u.id, u.display_name, u.public_key
            FROM room_members rm
            JOIN users u ON rm.user_id = u.id
            WHERE rm.room_id = ?
        """, (row["id"],)).fetchall()
        
        # Last message preview (still encrypted, client decrypts)
        last_msg = conn.execute("""
            SELECT encrypted_content, created_at, sender_id
            FROM messages WHERE room_id = ?
            ORDER BY created_at DESC LIMIT 1
        """, (row["id"],)).fetchone()
        
        result.append({
            "id": row["id"],
            "name": row["name"],
            "type": row["type"],
            "created_by": row["created_by"],
            "created_at": row["created_at"],
            "encrypted_group_key": row["encrypted_group_key"],
            "creator_id": row["creator_id"],
            "members": [dict(m) for m in members],
            "last_message": dict(last_msg) if last_msg else None
        })
    conn.close()
    return jsonify(result)

@app.route("/api/rooms", methods=["POST"])
def create_room():
    if not session.get("authenticated"):
        return jsonify({"error": "Yetkisiz"}), 401
    data = request.get_json(silent=True) or {}
    room_id = str(uuid.uuid4())
    now = datetime.utcnow().isoformat()
    conn = get_db()
    c = conn.cursor()
    c.execute("INSERT INTO rooms VALUES (?,?,?,?,?)",
              (room_id, data.get("name",""), data.get("type","direct"),
               data.get("created_by",""), now))
    for m in data.get("members", []):
        c.execute("INSERT INTO room_members VALUES (?,?,?,?,?)",
                  (room_id, m["user_id"], m.get("encrypted_group_key",""),
                   m.get("creator_id",""), now))
    conn.commit()
    conn.close()
    return jsonify({"success": True, "room_id": room_id})

@app.route("/api/rooms/<room_id>/messages")
def get_messages(room_id):
    if not session.get("authenticated"):
        return jsonify({"error": "Yetkisiz"}), 401
    limit = int(request.args.get("limit", 100))
    conn = get_db()
    msgs = conn.execute("""
        SELECT m.id, m.room_id, m.sender_id, m.encrypted_content,
               m.message_type, m.created_at, u.display_name AS sender_name
        FROM messages m
        JOIN users u ON m.sender_id = u.id
        WHERE m.room_id = ?
        ORDER BY m.created_at ASC
        LIMIT ?
    """, (room_id, limit)).fetchall()
    conn.close()
    return jsonify([dict(m) for m in msgs])

# ──────────────────────────────────────────────
# Socket.IO Events
# ──────────────────────────────────────────────
@socketio.on("connect")
def on_connect():
    pass  # auth happens on "identify"

@socketio.on("identify")
def on_identify(data):
    uid = data.get("user_id", "")
    online_users[uid] = request.sid
    socket_to_user[request.sid] = uid
    # Update last_seen
    conn = get_db()
    conn.execute("UPDATE users SET last_seen=? WHERE id=?",
                 (datetime.utcnow().isoformat(), uid))
    conn.commit()
    conn.close()
    emit("user_online", {"user_id": uid}, broadcast=True)
    emit("online_list", {"users": list(online_users.keys())})

@socketio.on("disconnect")
def on_disconnect():
    sid = request.sid
    uid = socket_to_user.pop(sid, None)
    if uid:
        online_users.pop(uid, None)
        emit("user_offline", {"user_id": uid}, broadcast=True)
        conn = get_db()
        conn.execute("UPDATE users SET last_seen=? WHERE id=?",
                     (datetime.utcnow().isoformat(), uid))
        conn.commit()
        conn.close()

@socketio.on("join_room")
def on_join_room(data):
    join_room(data["room_id"])

@socketio.on("leave_room")
def on_leave_room(data):
    leave_room(data["room_id"])

@socketio.on("send_message")
def on_send_message(data):
    msg_id = str(uuid.uuid4())
    now = datetime.utcnow().isoformat()
    room_id      = data["room_id"]
    sender_id    = data["sender_id"]
    enc_content  = data["encrypted_content"]
    msg_type     = data.get("message_type", "text")

    conn = get_db()
    conn.execute("INSERT INTO messages VALUES (?,?,?,?,?,?)",
                 (msg_id, room_id, sender_id, enc_content, msg_type, now))
    sender = conn.execute("SELECT display_name FROM users WHERE id=?",
                          (sender_id,)).fetchone()
    conn.commit()
    conn.close()

    emit("new_message", {
        "id": msg_id,
        "room_id": room_id,
        "sender_id": sender_id,
        "sender_name": sender["display_name"] if sender else "?",
        "encrypted_content": enc_content,
        "message_type": msg_type,
        "created_at": now
    }, room=room_id)

# ── WebRTC signaling ───────────────────────────
def relay(event, data):
    """Relay to target user by user_id."""
    target = data.get("target")
    sid = online_users.get(target)
    if sid:
        emit(event, data, room=sid)

@socketio.on("call_request")    
def on_call_request(d):    relay("call_request", d)
@socketio.on("call_accept")     
def on_call_accept(d):     relay("call_accept", d)
@socketio.on("call_reject")     
def on_call_reject(d):     relay("call_reject", d)
@socketio.on("call_end")        
def on_call_end(d):        relay("call_end", d)
@socketio.on("webrtc_offer")    
def on_offer(d):           relay("webrtc_offer", d)
@socketio.on("webrtc_answer")   
def on_answer(d):          relay("webrtc_answer", d)
@socketio.on("webrtc_ice")      
def on_ice(d):             relay("webrtc_ice", d)

# ── Typing indicator ───────────────────────────
@socketio.on("typing")
def on_typing(data):
    emit("typing", data, room=data["room_id"], include_self=False)

@socketio.on("stop_typing")
def on_stop_typing(data):
    emit("stop_typing", data, room=data["room_id"], include_self=False)

# ──────────────────────────────────────────────
if __name__ == "__main__":
    init_db()
    print("\n" + "="*50)
    print("  AnonChat - E2EE Messaging Server")
    print("  http://localhost:5000")
    print("="*50 + "\n")
    socketio.run(app, host="0.0.0.0", port=5000, debug=False)
