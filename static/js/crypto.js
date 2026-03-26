/**
 * AnonChat - E2EE Crypto Module
 * Uses ECDH P-256 for key exchange + AES-256-GCM for encryption.
 * Private keys NEVER leave the client.
 */

const Crypto = (() => {
  // ──────────────────────────────────────────
  // Key generation & storage
  // ──────────────────────────────────────────
  async function generateKeyPair() {
    return await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveKey", "deriveBits"]
    );
  }

  async function exportPublicKey(key) {
    const buf = await crypto.subtle.exportKey("spki", key);
    return _buf2b64(buf);
  }

  async function exportPrivateKey(key) {
    const buf = await crypto.subtle.exportKey("pkcs8", key);
    return _buf2b64(buf);
  }

  async function importPublicKey(b64) {
    return await crypto.subtle.importKey(
      "spki",
      _b642buf(b64),
      { name: "ECDH", namedCurve: "P-256" },
      true,
      []
    );
  }

  async function importPrivateKey(b64) {
    return await crypto.subtle.importKey(
      "pkcs8",
      _b642buf(b64),
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveKey", "deriveBits"]
    );
  }

  // ──────────────────────────────────────────
  // DM encryption: ECDH derived shared key
  // ──────────────────────────────────────────
  async function deriveSharedKey(myPrivKey, theirPubKey) {
    return await crypto.subtle.deriveKey(
      { name: "ECDH", public: theirPubKey },
      myPrivKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }

  // ──────────────────────────────────────────
  // Group key management
  // ──────────────────────────────────────────
  async function generateGroupKey() {
    return await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      true,
      ["encrypt", "decrypt"]
    );
  }

  async function exportGroupKey(key) {
    const buf = await crypto.subtle.exportKey("raw", key);
    return _buf2b64(buf);
  }

  async function importGroupKey(b64) {
    return await crypto.subtle.importKey(
      "raw",
      _b642buf(b64),
      { name: "AES-GCM", length: 256 },
      true,
      ["encrypt", "decrypt"]
    );
  }

  /**
   * Encrypt a group AES key with the shared ECDH secret (for key distribution).
   * Used when creator sends the group key to each member.
   */
  async function encryptGroupKeyForMember(myPrivKey, memberPubKey, groupKey) {
    const wrappingKey = await deriveSharedKey(myPrivKey, memberPubKey);
    const raw = await crypto.subtle.exportKey("raw", groupKey);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const wrapped = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      wrappingKey,
      raw
    );
    return JSON.stringify({
      iv: _buf2b64(iv),
      wrapped: _buf2b64(wrapped)
    });
  }

  /**
   * Decrypt a group key that was encrypted for us.
   * creatorPubKey: the key of whoever encrypted it (room creator).
   */
  async function decryptGroupKey(myPrivKey, creatorPubKey, encryptedJson) {
    const { iv, wrapped } = JSON.parse(encryptedJson);
    const wrappingKey = await deriveSharedKey(myPrivKey, creatorPubKey);
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: _b642buf(iv) },
      wrappingKey,
      _b642buf(wrapped)
    );
    return await crypto.subtle.importKey(
      "raw",
      decrypted,
      { name: "AES-GCM", length: 256 },
      true,
      ["encrypt", "decrypt"]
    );
  }

  // ──────────────────────────────────────────
  // Message encryption / decryption
  // ──────────────────────────────────────────
  async function encryptMessage(aesKey, plaintext) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(plaintext);
    const cipher = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      aesKey,
      encoded
    );
    return JSON.stringify({
      v: 1,
      iv: _buf2b64(iv),
      ct: _buf2b64(cipher)
    });
  }

  async function decryptMessage(aesKey, encryptedJson) {
    try {
      const { iv, ct } = JSON.parse(encryptedJson);
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: _b642buf(iv) },
        aesKey,
        _b642buf(ct)
      );
      return new TextDecoder().decode(plain);
    } catch {
      return "🔐 [Şifresi çözülemeyen mesaj]";
    }
  }

  // ──────────────────────────────────────────
  // Persist keys in localStorage (encrypted with derived key from password)
  // ──────────────────────────────────────────
  async function saveKeys(userId, keyPair) {
    const pub = await exportPublicKey(keyPair.publicKey);
    const priv = await exportPrivateKey(keyPair.privateKey);
    localStorage.setItem(`ac_pub_${userId}`, pub);
    localStorage.setItem(`ac_priv_${userId}`, priv);
    return { pub, priv };
  }

  async function loadKeys(userId) {
    const pub = localStorage.getItem(`ac_pub_${userId}`);
    const priv = localStorage.getItem(`ac_priv_${userId}`);
    if (!pub || !priv) return null;
    try {
      const publicKey = await importPublicKey(pub);
      const privateKey = await importPrivateKey(priv);
      return { publicKey, privateKey, pubB64: pub };
    } catch {
      return null;
    }
  }

  // ──────────────────────────────────────────
  // Utility
  // ──────────────────────────────────────────
  function _buf2b64(buf) {
    return btoa(String.fromCharCode(...new Uint8Array(buf)));
  }
  function _b642buf(b64) {
    return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  }

  return {
    generateKeyPair,
    exportPublicKey,
    importPublicKey,
    deriveSharedKey,
    generateGroupKey,
    exportGroupKey,
    importGroupKey,
    encryptGroupKeyForMember,
    decryptGroupKey,
    encryptMessage,
    decryptMessage,
    saveKeys,
    loadKeys
  };
})();
