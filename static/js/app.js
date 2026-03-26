/**
 * AnonChat - Main Application
 * Orchestrates auth, E2EE, messaging, WebRTC.
 */

const App = (() => {
  // ──────────────────────────────────────────
  // State
  // ──────────────────────────────────────────
  const state = {
    userId: null,
    displayName: null,
    keyPair: null,
    publicKeyB64: null,
    socket: null,
    users: {},           // id -> user object
    rooms: {},           // id -> room object
    activeRoomId: null,
    sharedKeys: {},      // roomId -> CryptoKey
    groupKeys: {},       // roomId -> CryptoKey
    typingTimers: {},
    token: null,
    unread: {}           // roomId -> count
  };

  // ──────────────────────────────────────────
  // Bootstrap
  // ──────────────────────────────────────────
  async function init() {
    // Check if already logged in
    const savedToken = sessionStorage.getItem("ac_token");
    if (savedToken) {
      state.token = savedToken;
      await _loadIdentity();
      await _connect();
    } else {
      UI.showScreen("login");
    }
  }

  async function login(password) {
    const res = await _api("/api/auth", "POST", { password });
    if (!res.success) throw new Error(res.error || "Hatalı şifre");
    state.token = res.token;
    sessionStorage.setItem("ac_token", res.token);
    await _loadIdentity();
    await _connect();
  }

  async function _loadIdentity() {
    // Get or create userId
    state.userId = localStorage.getItem("ac_user_id");
    if (!state.userId) {
      state.userId = crypto.randomUUID();
      localStorage.setItem("ac_user_id", state.userId);
    }

    state.displayName = localStorage.getItem("ac_display_name") || `Anon-${state.userId.slice(0,8)}`;

    // Get or generate key pair
    state.keyPair = await Crypto.loadKeys(state.userId);
    if (!state.keyPair) {
      const kp = await Crypto.generateKeyPair();
      const { pub } = await Crypto.saveKeys(state.userId, kp);
      state.keyPair = { publicKey: kp.publicKey, privateKey: kp.privateKey, pubB64: pub };
    }
    state.publicKeyB64 = state.keyPair.pubB64;

    // Register with server
    await _api("/api/register", "POST", {
      user_id: state.userId,
      display_name: state.displayName,
      public_key: state.publicKeyB64
    });
  }

  async function _connect() {
    // Load users and rooms
    await _fetchUsers();
    await _fetchRooms();

    // Connect socket
    state.socket = io({ transports: ["websocket"] });
    state.socket.on("connect", () => {
      state.socket.emit("identify", { user_id: state.userId });
    });

    _bindSocketEvents();

    // Init WebRTC
    WebRTCManager.init(state.socket, state.userId, _onCallStateChange);

    UI.showScreen("main");
    UI.renderSidebar();
    UI.updateUserInfo();
  }

  // ──────────────────────────────────────────
  // Data fetching
  // ──────────────────────────────────────────
  async function _fetchUsers() {
    const users = await _api("/api/users");
    state.users = {};
    users.forEach(u => { state.users[u.id] = u; });
  }

  async function _fetchRooms() {
    const rooms = await _api(`/api/rooms?user_id=${state.userId}`);
    state.rooms = {};
    rooms.forEach(r => { state.rooms[r.id] = r; });
  }

  async function _getOrDeriveDmKey(roomId) {
    if (state.sharedKeys[roomId]) return state.sharedKeys[roomId];
    const room = state.rooms[roomId];
    if (!room) return null;
    const other = room.members.find(m => m.id !== state.userId);
    if (!other || !other.public_key) return null;
    const theirPub = await Crypto.importPublicKey(other.public_key);
    const key = await Crypto.deriveSharedKey(state.keyPair.privateKey, theirPub);
    state.sharedKeys[roomId] = key;
    return key;
  }

  async function _getOrDecryptGroupKey(roomId) {
    if (state.groupKeys[roomId]) return state.groupKeys[roomId];
    const room = state.rooms[roomId];
    if (!room) return null;
    const encKeyJson = room.encrypted_group_key;
    const creatorId = room.creator_id || room.created_by;
    if (!encKeyJson) return null;

    let creatorPub;
    if (creatorId === state.userId) {
      // We are the creator; encrypted for us using our own derived key
      // (we encrypted it using ECDH(ourPriv, ourPub) — store plain key)
      try {
        const stored = localStorage.getItem(`ac_gk_${roomId}`);
        if (stored) {
          state.groupKeys[roomId] = await Crypto.importGroupKey(stored);
          return state.groupKeys[roomId];
        }
      } catch {}
      return null;
    }

    const creator = state.users[creatorId];
    if (!creator || !creator.public_key) return null;
    creatorPub = await Crypto.importPublicKey(creator.public_key);
    try {
      const key = await Crypto.decryptGroupKey(state.keyPair.privateKey, creatorPub, encKeyJson);
      state.groupKeys[roomId] = key;
      return key;
    } catch {
      return null;
    }
  }

  async function _getRoomKey(roomId) {
    const room = state.rooms[roomId];
    if (!room) return null;
    return room.type === "group"
      ? await _getOrDecryptGroupKey(roomId)
      : await _getOrDeriveDmKey(roomId);
  }

  // ──────────────────────────────────────────
  // Rooms
  // ──────────────────────────────────────────
  async function openOrCreateDmRoom(peerId) {
    // Check if DM room already exists
    const existing = Object.values(state.rooms).find(r =>
      r.type === "direct" &&
      r.members.length === 2 &&
      r.members.some(m => m.id === state.userId) &&
      r.members.some(m => m.id === peerId)
    );
    if (existing) {
      await openRoom(existing.id);
      return;
    }

    const peer = state.users[peerId];
    if (!peer) return;

    // Create room
    const theirPub = await Crypto.importPublicKey(peer.public_key);
    const sharedKey = await Crypto.deriveSharedKey(state.keyPair.privateKey, theirPub);

    // For DMs we don't need an encrypted group key (we derive on the fly)
    const res = await _api("/api/rooms", "POST", {
      type: "direct",
      name: "",
      created_by: state.userId,
      members: [
        { user_id: state.userId },
        { user_id: peerId }
      ]
    });

    await _fetchRooms();
    state.sharedKeys[res.room_id] = sharedKey;
    await openRoom(res.room_id);
  }

  async function createGroup(name, memberIds) {
    if (!name.trim()) return;

    // Generate group AES key
    const groupKey = await Crypto.generateGroupKey();
    const groupKeyB64 = await Crypto.exportGroupKey(groupKey);

    // Store our own group key in localStorage
    const roomMembers = [];

    for (const mid of [state.userId, ...memberIds]) {
      if (mid === state.userId) {
        // For ourselves: store plain key in localStorage, use dummy enc value
        localStorage.setItem(`ac_gk_PLACEHOLDER`, groupKeyB64);
        roomMembers.push({
          user_id: mid,
          encrypted_group_key: "__SELF__",
          creator_id: state.userId
        });
      } else {
        const member = state.users[mid];
        if (!member || !member.public_key) continue;
        const memberPub = await Crypto.importPublicKey(member.public_key);
        const encKey = await Crypto.encryptGroupKeyForMember(
          state.keyPair.privateKey,
          memberPub,
          groupKey
        );
        roomMembers.push({
          user_id: mid,
          encrypted_group_key: encKey,
          creator_id: state.userId
        });
      }
    }

    const res = await _api("/api/rooms", "POST", {
      type: "group",
      name: name.trim(),
      created_by: state.userId,
      members: roomMembers
    });

    // Fix our localStorage key now that we know room_id
    const selfKey = localStorage.getItem("ac_gk_PLACEHOLDER");
    if (selfKey) {
      localStorage.setItem(`ac_gk_${res.room_id}`, selfKey);
      localStorage.removeItem("ac_gk_PLACEHOLDER");
    }
    state.groupKeys[res.room_id] = groupKey;

    await _fetchRooms();
    await openRoom(res.room_id);
  }

  // ──────────────────────────────────────────
  // Messaging
  // ──────────────────────────────────────────
  async function openRoom(roomId) {
    state.activeRoomId = roomId;
    const room = state.rooms[roomId];
    if (!room) return;

    // Join socket room
    state.socket.emit("join_room", { room_id: roomId });

    // Clear unread
    state.unread[roomId] = 0;

    // Load and decrypt messages
    const msgs = await _api(`/api/rooms/${roomId}/messages`);
    const key = await _getRoomKey(roomId);

    const decrypted = [];
    for (const msg of msgs) {
      const text = key
        ? await Crypto.decryptMessage(key, msg.encrypted_content)
        : "🔐 [Anahtar bulunamadı]";
      decrypted.push({ ...msg, text });
    }

    UI.renderRoom(room, decrypted);
    UI.renderSidebar();
  }

  async function sendMessage(text) {
    if (!text.trim() || !state.activeRoomId) return;
    const key = await _getRoomKey(state.activeRoomId);
    if (!key) { UI.showToast("Şifreleme anahtarı bulunamadı", "error"); return; }

    const encrypted = await Crypto.encryptMessage(key, text.trim());
    state.socket.emit("send_message", {
      room_id: state.activeRoomId,
      sender_id: state.userId,
      encrypted_content: encrypted,
      message_type: "text"
    });
  }

  function sendTyping(isTyping) {
    if (!state.activeRoomId) return;
    state.socket.emit(isTyping ? "typing" : "stop_typing", {
      room_id: state.activeRoomId,
      user_id: state.userId,
      user_name: state.displayName
    });
  }

  // ──────────────────────────────────────────
  // Socket events
  // ──────────────────────────────────────────
  function _bindSocketEvents() {
    const s = state.socket;

    s.on("user_online",  ({ user_id }) => {
      if (state.users[user_id]) {
        state.users[user_id].online = true;
        UI.updateUserStatus(user_id, true);
      }
    });

    s.on("user_offline", ({ user_id }) => {
      if (state.users[user_id]) {
        state.users[user_id].online = false;
        UI.updateUserStatus(user_id, false);
      }
    });

    s.on("online_list", ({ users }) => {
      users.forEach(uid => {
        if (state.users[uid]) state.users[uid].online = true;
      });
      UI.renderSidebar();
    });

    s.on("new_message", async (msg) => {
      // Decrypt and render if active room
      if (msg.room_id === state.activeRoomId) {
        const key = await _getRoomKey(msg.room_id);
        const text = key
          ? await Crypto.decryptMessage(key, msg.encrypted_content)
          : "🔐 [Anahtar bulunamadı]";
        UI.appendMessage({ ...msg, text });
      } else {
        // Unread badge
        state.unread[msg.room_id] = (state.unread[msg.room_id] || 0) + 1;
        UI.updateUnread(msg.room_id, state.unread[msg.room_id]);
        _playNotification();
      }
    });

    s.on("typing", ({ user_id, user_name, room_id }) => {
      if (room_id === state.activeRoomId && user_id !== state.userId) {
        UI.showTyping(user_name);
        clearTimeout(state.typingTimers[user_id]);
        state.typingTimers[user_id] = setTimeout(() => UI.hideTyping(), 3000);
      }
    });

    s.on("stop_typing", ({ user_id }) => {
      clearTimeout(state.typingTimers[user_id]);
      UI.hideTyping();
    });
  }

  // ──────────────────────────────────────────
  // Call state handler
  // ──────────────────────────────────────────
  function _onCallStateChange(callState, call) {
    UI.updateCallOverlay(callState, call);
  }

  // ──────────────────────────────────────────
  // Helpers
  // ──────────────────────────────────────────
  function _playNotification() {
    try {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.1, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
      osc.start(); osc.stop(ctx.currentTime + 0.3);
    } catch {}
  }

  async function _api(url, method = "GET", body = null) {
    const opts = {
      method,
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin"
    };
    if (body) opts.body = JSON.stringify(body);
    const res = await fetch(url, opts);
    return res.json();
  }

  function changeDisplayName(name) {
    if (!name.trim()) return;
    state.displayName = name.trim();
    localStorage.setItem("ac_display_name", state.displayName);
    _api("/api/register", "POST", {
      user_id: state.userId,
      display_name: state.displayName,
      public_key: state.publicKeyB64
    });
    UI.updateUserInfo();
  }

  function logout() {
    sessionStorage.removeItem("ac_token");
    state.socket?.disconnect();
    UI.showScreen("login");
  }

  return {
    state,
    init,
    login,
    openRoom,
    openOrCreateDmRoom,
    createGroup,
    sendMessage,
    sendTyping,
    changeDisplayName,
    logout
  };
})();
