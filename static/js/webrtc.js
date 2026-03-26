/**
 * AnonChat - WebRTC Module
 * Handles P2P voice calls and screen sharing via SocketIO signaling.
 */

const WebRTCManager = (() => {
  const ICE_SERVERS = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun2.l.google.com:19302" }
  ];

  let pc = null;            // RTCPeerConnection
  let localStream = null;   // microphone stream
  let screenStream = null;  // screen capture stream
  let currentCall = null;   // { peerId, peerName, type }
  let socket = null;
  let myUserId = null;
  let onCallStateChange = null;

  function init(socketInstance, userId, stateCallback) {
    socket = socketInstance;
    myUserId = userId;
    onCallStateChange = stateCallback;
    _bindSocketEvents();
  }

  // ──────────────────────────────────────────
  // Initiate outgoing call
  // ──────────────────────────────────────────
  async function startCall(peerId, peerName, withVideo = false) {
    if (currentCall) {
      UI.showToast("Zaten bir görüşmedesiniz", "warning");
      return;
    }
    currentCall = { peerId, peerName, type: withVideo ? "video" : "audio", isInitiator: true };
    socket.emit("call_request", {
      target: peerId,
      caller_id: myUserId,
      caller_name: App.state.displayName,
      call_type: withVideo ? "video" : "audio"
    });
    _triggerStateChange("calling");
  }

  async function startScreenShare(peerId, peerName) {
    if (currentCall) {
      // Add screen share to existing call
      await _addScreenShare();
      return;
    }
    currentCall = { peerId, peerName, type: "screen", isInitiator: true };
    socket.emit("call_request", {
      target: peerId,
      caller_id: myUserId,
      caller_name: App.state.displayName,
      call_type: "screen"
    });
    _triggerStateChange("calling");
  }

  function acceptCall() {
    if (!currentCall) return;
    socket.emit("call_accept", {
      target: currentCall.peerId,
      callee_id: myUserId
    });
    _initPeerConnection(false);
  }

  function rejectCall() {
    if (!currentCall) return;
    socket.emit("call_reject", {
      target: currentCall.peerId,
      callee_id: myUserId
    });
    _cleanup();
    _triggerStateChange("idle");
  }

  function endCall() {
    if (!currentCall) return;
    socket.emit("call_end", {
      target: currentCall.peerId,
      caller_id: myUserId
    });
    _cleanup();
    _triggerStateChange("idle");
  }

  function toggleMute() {
    if (!localStream) return false;
    const track = localStream.getAudioTracks()[0];
    if (track) {
      track.enabled = !track.enabled;
      return !track.enabled; // returns true if muted
    }
    return false;
  }

  function toggleScreenShare() {
    if (screenStream) {
      _stopScreenShare();
      return false;
    } else {
      _addScreenShare();
      return true;
    }
  }

  // ──────────────────────────────────────────
  // Private: peer connection
  // ──────────────────────────────────────────
  async function _initPeerConnection(isInitiator) {
    pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

    // Get local audio
    try {
      localStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: false
      });
      localStream.getTracks().forEach(t => pc.addTrack(t, localStream));
    } catch (e) {
      UI.showToast("Mikrofona erişilemiyor: " + e.message, "error");
    }

    // Get screen if type is screen
    if (currentCall?.type === "screen") {
      await _addScreenShare();
    }

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        socket.emit("webrtc_ice", {
          target: currentCall.peerId,
          candidate: e.candidate
        });
      }
    };

    pc.ontrack = (e) => {
      const remoteAudio = document.getElementById("remote-audio");
      const remoteVideo = document.getElementById("remote-video");
      if (e.track.kind === "audio" && remoteAudio) {
        remoteAudio.srcObject = e.streams[0];
      }
      if (e.track.kind === "video" && remoteVideo) {
        remoteVideo.srcObject = e.streams[0];
        remoteVideo.style.display = "block";
        document.getElementById("call-overlay-screen")?.classList.add("has-video");
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") {
        _triggerStateChange("connected");
      } else if (["failed", "disconnected", "closed"].includes(pc.connectionState)) {
        endCall();
      }
    };

    if (isInitiator) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit("webrtc_offer", {
        target: currentCall.peerId,
        offer,
        caller_id: myUserId
      });
    }
  }

  async function _addScreenShare() {
    try {
      screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: { cursor: "always" },
        audio: false
      });
      if (pc) {
        screenStream.getTracks().forEach(t => {
          pc.addTrack(t, screenStream);
          t.onended = () => _stopScreenShare();
        });
        // Renegotiate
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socket.emit("webrtc_offer", {
          target: currentCall.peerId,
          offer,
          caller_id: myUserId,
          renegotiate: true
        });
      }
      // Show local screen preview
      const localVideo = document.getElementById("local-video");
      if (localVideo) {
        localVideo.srcObject = screenStream;
        localVideo.style.display = "block";
      }
      UI.showToast("Ekran paylaşımı başladı", "success");
    } catch (e) {
      if (e.name !== "NotAllowedError") {
        UI.showToast("Ekran paylaşımı başlatılamadı", "error");
      }
    }
  }

  function _stopScreenShare() {
    if (screenStream) {
      screenStream.getTracks().forEach(t => t.stop());
      screenStream = null;
      const localVideo = document.getElementById("local-video");
      if (localVideo) localVideo.style.display = "none";
    }
  }

  function _cleanup() {
    if (localStream) { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
    if (screenStream) { screenStream.getTracks().forEach(t => t.stop()); screenStream = null; }
    if (pc) { pc.close(); pc = null; }
    currentCall = null;
    const ra = document.getElementById("remote-audio");
    const rv = document.getElementById("remote-video");
    if (ra) ra.srcObject = null;
    if (rv) { rv.srcObject = null; rv.style.display = "none"; }
  }

  function _triggerStateChange(state) {
    if (onCallStateChange) onCallStateChange(state, currentCall);
  }

  // ──────────────────────────────────────────
  // Socket event handlers
  // ──────────────────────────────────────────
  function _bindSocketEvents() {
    socket.on("call_request", async (data) => {
      if (currentCall) {
        socket.emit("call_reject", { target: data.caller_id });
        return;
      }
      currentCall = {
        peerId: data.caller_id,
        peerName: data.caller_name,
        type: data.call_type,
        isInitiator: false
      };
      _triggerStateChange("incoming");
    });

    socket.on("call_accept", async () => {
      await _initPeerConnection(true);
    });

    socket.on("call_reject", () => {
      UI.showToast(`${currentCall?.peerName} aramayı reddetti`, "warning");
      _cleanup();
      _triggerStateChange("idle");
    });

    socket.on("call_end", () => {
      UI.showToast("Görüşme sona erdi", "info");
      _cleanup();
      _triggerStateChange("idle");
    });

    socket.on("webrtc_offer", async (data) => {
      if (!pc) await _initPeerConnection(false);
      await pc.setRemoteDescription(new RTCSessionDescription(data.offer));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit("webrtc_answer", {
        target: data.caller_id,
        answer
      });
    });

    socket.on("webrtc_answer", async (data) => {
      if (pc && pc.signalingState !== "stable") {
        await pc.setRemoteDescription(new RTCSessionDescription(data.answer));
      }
    });

    socket.on("webrtc_ice", async (data) => {
      if (pc && data.candidate) {
        try { await pc.addIceCandidate(new RTCIceCandidate(data.candidate)); }
        catch (e) { /* ignore stale candidates */ }
      }
    });
  }

  return {
    init,
    startCall,
    startScreenShare,
    acceptCall,
    rejectCall,
    endCall,
    toggleMute,
    toggleScreenShare,
    get currentCall() { return currentCall; }
  };
})();
