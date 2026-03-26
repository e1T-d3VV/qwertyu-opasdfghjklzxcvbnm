# 🔒 AnonChat — E2EE Anonymous Messaging

Web tabanlı, uçtan uca şifrelenmiş (E2EE), %100 anonim mesajlaşma uygulaması.

## Özellikler

| Özellik | Detay |
|---|---|
| 🔐 **E2EE** | ECDH P-256 anahtar değişimi + AES-256-GCM şifreleme |
| 🕵️ **Anonimlik** | UUID bazlı kimlik, telefon/e-posta yok |
| 🔑 **Şifre koruması** | Tek erişim şifresi ile giriş |
| 💬 **DM + Grup** | Birebir ve çok kişili şifreli gruplar |
| 🎙️ **Sesli arama** | WebRTC P2P sesli görüşme |
| 🖥️ **Ekran paylaşımı** | WebRTC ile gerçek zamanlı ekran aktarımı |
| 🌐 **Web tabanlı** | Tarayıcıda çalışır, kurulum gerekmez |

## Kurulum

```bash
# 1. Sanal ortam oluştur (isteğe bağlı ama önerilir)
python -m venv venv
source venv/bin/activate      # Windows: venv\Scripts\activate

# 2. Bağımlılıkları yükle
pip install -r requirements.txt

# 3. Uygulamayı başlat
python app.py
```

Tarayıcıda: **http://localhost:5000**

## Giriş

Şifre: `qqwweerr11223344556677p01`

## E2EE Mimarisi

```
Alice                    Server                   Bob
  |                         |                      |
  |-- ECDH KeyPair -------> |                      |
  |                         | <--- ECDH KeyPair ----|
  |                         |                      |
  |-- Get Bob's PubKey ---> |                      |
  | <-- Bob's PubKey ------ |                      |
  |                         |                      |
ECDH(Alice.priv, Bob.pub) = Shared Secret
  |                         |                      |
AES-256-GCM(Shared Secret, plaintext) = ciphertext
  |                         |                      |
  |-- ciphertext ---------> | ---- ciphertext ---> |
  |                         |                      |
                                   ECDH(Bob.priv, Alice.pub) = Shared Secret
                                   AES-256-GCM.decrypt(ciphertext) = plaintext
```

- **Özel anahtarlar** asla sunucudan ayrılmaz (sadece `localStorage`)
- **Sunucu** yalnızca şifreli içerik görür
- **Grup mesajları** rastgele AES grup anahtarı ile şifrelenir
- Her mesaj için benzersiz **IV (nonce)** kullanılır

## Teknolojiler

- **Backend:** Python / Flask + Flask-SocketIO + SQLite
- **Frontend:** Vanilla JS + Web Crypto API
- **Gerçek zamanlı:** Socket.IO (WebSocket)
- **Ses/Ekran:** WebRTC (STUN: Google)
- **Şifreleme:** ECDH P-256, AES-256-GCM (tarayıcı yerel)

## Güvenlik Notları

- Bu proje eğitim/demo amaçlıdır
- Üretim için TLS/HTTPS zorunludur
- Kendi STUN/TURN sunucunuzu kullanın
- Grup anahtarları için daha sağlam bir dağıtım mekanizması geliştirilebilir
