// Konfigurasi Album Keluarga.
// Dua nilai ini BUKAN rahasia: Client ID memang dipakai terbuka di browser,
// dan folder hanya bisa dibuka oleh akun Google yang diberi akses ke folder itu.
window.APP_CONFIG = {
  // Google Cloud Console > Google Auth Platform > Clients > "Album Keluarga Web"
  CLIENT_ID: '215486991589-1oa1jrs1hbjmdeo9rjuvleo5j76per7j.apps.googleusercontent.com',

  // ID folder "Album Keluarga" di Google Drive (bagian setelah /folders/ pada URL)
  FOLDER_ID: '1LW-iVXk9-8t7TWov46hf87f6rEPjUAOC',

  // Akun Google ini otomatis jadi admin (tanpa perlu login admin)
  ADMIN_EMAIL: 'saifuladzie01@gmail.com',

  // Login admin di menu "🔐 Admin". Password disimpan sebagai hash SHA-256, bukan teks asli.
  // Untuk ganti password: buka https://emn178.github.io/online-tools/sha256.html,
  // ketik password baru, lalu tempel hasilnya di bawah.
  ADMIN_USERNAME: 'admin',
  ADMIN_PASSWORD_SHA256: '8c6976e5b5410415bde908bd4dee15dfb167a9c873fc4bb8a81f6f2ab448a918',
};
