/**
 * AnonChat - UI Module
 * All DOM manipulation, rendering, and user interactions.
 */

const UI = (() => {
  let typingVisible = false;

  // ──────────────────────────────────────────
  // Screens
  // ──────────────────────────────────────────
  function showScreen(name) {
    document.querySelectorAll(".screen").forEach(s => s.classList.remove("active"));
    document.getElementById(`screen-${name}`)?.classList.add("active");
    if (name === "main") {
      document.getElementById("msg-input")?.focus();
    }
  }

  // ──────────────────────────────────────────
  // Sidebar rendering
  // ──────────────────────────────────────────
  function renderSidebar() {
    _renderRoomList();
    _renderUserList();
  }

  function _renderRoomList() {
    const el = document.getElementById("room-list");
    if (!el) return;
    const rooms = Object.values(App.state.rooms);
    if (!rooms.length) {
      el.innerHTML = '<div class="empty-hint">Henüz konuşma yok</div>';
      return;
    }
    el.innerHTML = rooms.map(r => {
      const isActive = r.id === App.state.activeRoomId;
      const unread = App.state.unread[r.id] || 0;
      const name = _roomName(r);
      const other = r.type === "direct"
        ? r.members.find(m => m.id !== App.state.state?.userId)
        : null;
      const isOnline = other ? App.state.users[other?.id]?.online : false;
      return `
        <div class="room-item ${isActive ? "active" : ""}" onclick="UI.selectRoom('${r.id}')">
          <div class="room-avatar ${r.type === 'group' ? 'group' : ''} ${isOnline ? 'online' : ''}">
            ${r.type === 'group' ? '<span class="material-symbols-rounded">groups</span>' : _initials(name)}
          </div>
          <div class="room-info">
            <div class="room-name">${_escape(name)}</div>
            <div class="room-preview">${r.type === 'group' ? `${r.members.length} üye` : (isOnline ? 'Çevrimiçi' : 'Çevrimdışı')}</div>
          </div>
          ${unread > 0 ? `<div class="unread-badge">${unread > 99 ? '99+' : unread}</div>` : ''}
        </div>`;
    }).join("");
  }

  function _renderUserList() {
    const el = document.getElementById("user-list");
    if (!el) return;
    const users = Object.values(App.state.users)
      .filter(u => u.id !== App.state.userId)
      .sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0));

    if (!users.length) {
      el.innerHTML = '<div class="empty-hint">Başka kullanıcı yok</div>';
      return;
    }
    el.innerHTML = users.map(u => `
      <div class="user-item" onclick="App.openOrCreateDmRoom('${u.id}')">
        <div class="user-avatar ${u.online ? 'online' : ''}">
          ${_initials(u.display_name)}
        </div>
        <div class="user-info">
          <div class="user-name">${_escape(u.display_name)}</div>
          <div class="user-id-small">${u.id.slice(0,12)}…</div>
        </div>
        <div class="status-dot ${u.online ? 'online' : 'offline'}"></div>
      </div>`).join("");
  }

  // ──────────────────────────────────────────
  // Chat area
  // ──────────────────────────────────────────
  function renderRoom(room, messages) {
    const name = _roomName(room);
    const other = room.type === "direct"
      ? room.members.find(m => m.id !== App.state.userId)
      : null;
    const isOnline = other ? App.state.users[other?.id]?.online : false;

    // Header
    document.getElementById("chat-header-name").textContent = name;
    const statusEl = document.getElementById("chat-header-status");
    if (room.type === "direct") {
      statusEl.textContent = isOnline ? "Çevrimiçi" : "Çevrimdışı";
      statusEl.className = `chat-status ${isOnline ? "online" : ""}`;
    } else {
      statusEl.textContent = `${room.members.length} üye`;
      statusEl.className = "chat-status";
    }

    // Show/hide call buttons for DMs only
    const callBtns = document.getElementById("call-buttons");
    if (callBtns) callBtns.style.display = room.type === "direct" ? "flex" : "none";

    // Render messages
    const messagesEl = document.getElementById("messages");
    if (!messages.length) {
      messagesEl.innerHTML = `
        <div class="empty-chat">
          <span class="material-symbols-rounded">lock</span>
          <p>Bu konuşma uçtan uca şifrelidir.</p>
          <p class="hint">Sunucu mesajları göremez.</p>
        </div>`;
    } else {
      messagesEl.innerHTML = messages.map(m => _buildMessage(m)).join("");
    }
    _scrollToBottom();

    // Show chat area
    document.getElementById("chat-placeholder").style.display = "none";
    document.getElementById("chat-area").style.display = "flex";

    // Store peer for call buttons
    if (room.type === "direct" && other) {
      document.getElementById("btn-call")?.setAttribute("data-peer", other.id);
      document.getElementById("btn-call")?.setAttribute("data-peer-name", other.display_name);
      document.getElementById("btn-screen")?.setAttribute("data-peer", other.id);
      document.getElementById("btn-screen")?.setAttribute("data-peer-name", other.display_name);
    }
  }

  function appendMessage(msg) {
    const messagesEl = document.getElementById("messages");
    const emptyChat = messagesEl.querySelector(".empty-chat");
    if (emptyChat) emptyChat.remove();
    messagesEl.insertAdjacentHTML("beforeend", _buildMessage(msg));
    _scrollToBottom();
  }

  function _buildMessage(msg) {
    const isMine = msg.sender_id === App.state.userId;
    const time = _formatTime(msg.created_at);
    const name = isMine ? "Sen" : _escape(msg.sender_name);
    return `
      <div class="message ${isMine ? "mine" : "theirs"}">
        ${!isMine ? `<div class="msg-avatar">${_initials(msg.sender_name)}</div>` : ""}
        <div class="msg-body">
          ${!isMine ? `<div class="msg-sender">${name}</div>` : ""}
          <div class="msg-bubble">${_escape(msg.text || "")}</div>
          <div class="msg-time">${time} <span class="material-symbols-rounded lock-icon">lock</span></div>
        </div>
      </div>`;
  }

  // ──────────────────────────────────────────
  // Status updates
  // ──────────────────────────────────────────
  function updateUserStatus(userId, online) {
    // Update sidebar
    renderSidebar();
    // Update chat header if this is active DM
    const room = App.state.rooms[App.state.activeRoomId];
    if (room?.type === "direct") {
      const other = room.members.find(m => m.id !== App.state.userId);
      if (other?.id === userId) {
        const statusEl = document.getElementById("chat-header-status");
        if (statusEl) {
          statusEl.textContent = online ? "Çevrimiçi" : "Çevrimdışı";
          statusEl.className = `chat-status ${online ? "online" : ""}`;
        }
      }
    }
  }

  function updateUnread(roomId, count) {
    // Re-render sidebar to show badge
    renderSidebar();
  }

  function updateUserInfo() {
    document.getElementById("my-display-name").textContent = App.state.displayName || "";
    const uid = App.state.userId || "";
    document.getElementById("my-user-id").textContent = uid ? `${uid.slice(0,16)}…` : "";
  }

  // ──────────────────────────────────────────
  // Typing indicator
  // ──────────────────────────────────────────
  function showTyping(name) {
    const el = document.getElementById("typing-indicator");
    if (el) { el.textContent = `${name} yazıyor…`; el.style.display = "block"; }
  }
  function hideTyping() {
    const el = document.getElementById("typing-indicator");
    if (el) el.style.display = "none";
  }

  // ──────────────────────────────────────────
  // Call overlay
  // ──────────────────────────────────────────
  function updateCallOverlay(callState, call) {
    const overlay = document.getElementById("call-overlay");
    const incoming = document.getElementById("call-incoming");
    const active = document.getElementById("call-active");

    if (callState === "idle") {
      overlay.style.display = "none";
    } else if (callState === "incoming") {
      overlay.style.display = "flex";
      incoming.style.display = "flex";
      active.style.display = "none";
      document.getElementById("incoming-caller-name").textContent = call?.peerName || "?";
      document.getElementById("incoming-call-type").textContent =
        call?.type === "screen" ? "📺 Ekran paylaşımı" :
        call?.type === "video" ? "📹 Video arama" : "🎙️ Sesli arama";
    } else if (callState === "calling" || callState === "connected") {
      overlay.style.display = "flex";
      incoming.style.display = "none";
      active.style.display = "flex";
      document.getElementById("call-peer-name").textContent = call?.peerName || "?";
      document.getElementById("call-status-text").textContent =
        callState === "calling" ? "Aranıyor…" : "Görüşme devam ediyor";
    }
  }

  // ──────────────────────────────────────────
  // Modals
  // ──────────────────────────────────────────
  function showGroupModal() {
    const modal = document.getElementById("modal-group");
    if (!modal) return;
    // Build member checkboxes
    const list = document.getElementById("group-member-list");
    const users = Object.values(App.state.users).filter(u => u.id !== App.state.userId);
    list.innerHTML = users.map(u => `
      <label class="member-check">
        <input type="checkbox" value="${u.id}">
        <div class="member-check-avatar">${_initials(u.display_name)}</div>
        <div>
          <div class="member-check-name">${_escape(u.display_name)}</div>
          <div class="user-id-small">${u.id.slice(0,12)}…</div>
        </div>
      </label>`).join("");
    modal.style.display = "flex";
    document.getElementById("group-name-input").focus();
  }

  function hideGroupModal() {
    document.getElementById("modal-group").style.display = "none";
  }

  function showProfileModal() {
    document.getElementById("modal-profile").style.display = "flex";
    document.getElementById("profile-name-input").value = App.state.displayName || "";
    document.getElementById("profile-user-id").textContent = App.state.userId || "";
    document.getElementById("profile-pub-key").textContent = (App.state.publicKeyB64 || "").slice(0, 64) + "…";
  }

  function hideProfileModal() {
    document.getElementById("modal-profile").style.display = "none";
  }

  // ──────────────────────────────────────────
  // Toast notifications
  // ──────────────────────────────────────────
  function showToast(msg, type = "info") {
    const container = document.getElementById("toast-container");
    const toast = document.createElement("div");
    toast.className = `toast toast-${type}`;
    const icons = { info: "info", success: "check_circle", warning: "warning", error: "error" };
    toast.innerHTML = `<span class="material-symbols-rounded">${icons[type] || "info"}</span> ${_escape(msg)}`;
    container.appendChild(toast);
    setTimeout(() => toast.classList.add("show"), 10);
    setTimeout(() => {
      toast.classList.remove("show");
      setTimeout(() => toast.remove(), 300);
    }, 3500);
  }

  // ──────────────────────────────────────────
  // Select room
  // ──────────────────────────────────────────
  function selectRoom(roomId) {
    App.openRoom(roomId);
  }

  // ──────────────────────────────────────────
  // Search
  // ──────────────────────────────────────────
  function filterUsers(query) {
    const q = query.toLowerCase();
    document.querySelectorAll(".user-item").forEach(el => {
      const name = el.querySelector(".user-name")?.textContent.toLowerCase() || "";
      el.style.display = name.includes(q) ? "" : "none";
    });
  }

  // ──────────────────────────────────────────
  // Helpers
  // ──────────────────────────────────────────
  function _roomName(room) {
    if (room.type === "group") return room.name || "Grup";
    const other = room.members.find(m => m.id !== App.state.userId);
    return other ? (App.state.users[other.id]?.display_name || other.display_name) : "DM";
  }

  function _initials(name) {
    if (!name) return "?";
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return name.slice(0, 2).toUpperCase();
  }

  function _escape(str) {
    if (!str) return "";
    return str.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
              .replace(/"/g,"&quot;").replace(/'/g,"&#x27;");
  }

  function _formatTime(iso) {
    if (!iso) return "";
    const d = new Date(iso + (iso.endsWith("Z") ? "" : "Z"));
    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    if (isToday) {
      return d.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
    }
    return d.toLocaleDateString("tr-TR", { day: "2-digit", month: "2-digit" }) +
           " " + d.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
  }

  function _scrollToBottom() {
    const el = document.getElementById("messages");
    if (el) el.scrollTop = el.scrollHeight;
  }

  return {
    showScreen,
    renderSidebar,
    renderRoom,
    appendMessage,
    updateUserStatus,
    updateUnread,
    updateUserInfo,
    showTyping,
    hideTyping,
    updateCallOverlay,
    showGroupModal,
    hideGroupModal,
    showProfileModal,
    hideProfileModal,
    showToast,
    selectRoom,
    filterUsers
  };
})();
