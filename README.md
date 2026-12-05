# Album Keluarga

Web app untuk menyimpan foto & video keluarga ke **Google Drive**. Setiap anggota masuk dengan akun Google masing-masing (Android atau iPhone tidak masalah, karena yang dipakai adalah akun Google di browser). Semua file masuk ke satu folder Drive bersama.

## Fitur

- Login Google per orang (hanya email yang terdaftar di `ALLOWED_EMAILS` yang bisa masuk)
- Upload banyak foto & video sekaligus (langsung dari galeri HP)
- Galeri dengan filter Foto / Video dan filter per pengunggah
- Putar video dengan bisa di-seek, lihat foto ukuran penuh
- Unduh file ke HP
- Hapus file (hanya oleh orang yang mengunggahnya; masuk Trash Drive)

---

## 1. Siapkan Google Cloud (sekali saja)

1. Buka <https://console.cloud.google.com> lalu buat **New Project**, misalnya `album-keluarga`.
2. Menu **APIs & Services → Library** → cari **Google Drive API** → **Enable**.
3. Menu **APIs & Services → OAuth consent screen**:
   - User type: **External** → Create.
   - Isi nama aplikasi dan email dukungan (email kamu).
   - Di bagian **Scopes**, tambahkan: `.../auth/drive`, `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`.
   - Di bagian **Test users**, tambahkan email Gmail kamu dan email Gmail istri.
   - Setelah jalan, klik **Publish app** (lihat catatan di bagian Troubleshooting soal token 7 hari).
4. Menu **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**.
   - **Authorized redirect URIs**: tambahkan `http://localhost:3000/auth/google/callback`
     (nanti saat online, tambahkan juga `https://domain-kamu/auth/google/callback`).
   - Simpan, lalu catat **Client ID** dan **Client secret**.

## 2. Siapkan folder Drive bersama

1. Di Google Drive (akun kamu), buat folder, misalnya **Album Keluarga**.
2. Klik kanan folder → **Share / Bagikan** → masukkan Gmail istri → beri akses **Editor**.
3. Buka folder itu, lihat URL: `https://drive.google.com/drive/folders/XXXXXXXX`. Salin bagian `XXXXXXXX` — itu `DRIVE_FOLDER_ID`.

> **Catatan kuota:** file yang diunggah tetap memakai kuota Google Drive **orang yang mengunggahnya**. Jadi foto dari HP istri memakai kuota Drive istri (15 GB gratis per akun). Video 4K bisa besar, pantau penyimpanan di Google One.

## 3. Isi file `.env`

Di dalam folder `shared-family-drive`, salin `.env.example` menjadi `.env`, lalu isi:

```powershell
Copy-Item .env.example .env
```

Buat `SESSION_SECRET` acak dengan:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Contoh isi `.env`:

```
GOOGLE_CLIENT_ID=123456-abc.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-xxxxx
DRIVE_FOLDER_ID=1AbCdEfGhIjKlMnOpQ
ALLOWED_EMAILS=email.kamu@gmail.com,email.istri@gmail.com
SESSION_SECRET=hasil-perintah-di-atas
BASE_URL=http://localhost:3000
PORT=3000
MAX_UPLOAD_MB=2048
```

## 4. Jalankan

Butuh **Node.js 18 atau lebih baru** (<https://nodejs.org>).

```powershell
cd shared-family-drive
npm install
npm start
```

Buka <http://localhost:3000> di laptop, lalu masuk dengan Google.

## 5. Agar bisa dipakai dari HP (di luar rumah)

`localhost` hanya bisa diakses dari komputer kamu. Untuk HP, aplikasi harus di-deploy ke server online yang punya HTTPS, misalnya **Render**, **Railway**, atau **Google Cloud Run**:

1. Upload folder ini ke repositori GitHub (jangan ikutkan `.env`, sudah ada di `.gitignore`).
2. Buat service baru di platform tersebut, set **start command** `npm start`, dan isi semua variabel dari `.env` di menu Environment.
3. Set `BASE_URL` ke alamat online (misalnya `https://album-keluarga.onrender.com`).
4. Tambahkan redirect URI `https://alamat-online/auth/google/callback` di Google Cloud Console (Credentials).
5. Buka alamat itu di HP Android dan iPhone, lalu masuk dengan Google.

Tip: di iPhone, buka di Safari → **Share → Add to Home Screen** supaya bisa dipakai seperti aplikasi.

---

## Troubleshooting

- **"Akun ini tidak terdaftar"** → email yang dipakai login belum ada di `ALLOWED_EMAILS`.
- **Muncul peringatan "Google hasn't verified this app"** → normal untuk aplikasi pribadi. Klik **Advanced → Go to ... (unsafe)** lalu lanjut. Istri juga harus melakukan ini sekali.
- **Harus login ulang tiap 7 hari** → aplikasi di status *Testing* membuat refresh token kedaluwarsa dalam 7 hari. Solusinya: di OAuth consent screen klik **Publish app**.
- **Data login hilang setelah server restart** (di platform gratis) → token disimpan di `data/users.json`. Di platform yang tidak punya disk permanen, cukup login ulang.
- **Upload video besar gagal** → cek `MAX_UPLOAD_MB`, dan jika di-deploy, cek batas ukuran request dari platform.
- **Foto HEIC tidak tampil di Android** → iPhone biasanya otomatis mengubah ke JPEG saat memilih dari Photos di Safari. Jika tetap HEIC, file tetap tersimpan dan bisa diunduh.

## Struktur proyek

```
server.js          # Backend: login Google, API Drive, upload, streaming video
public/index.html  # Halaman utama
public/app.js      # Logika galeri, upload, viewer
public/style.css   # Tampilan (mobile-first)
.env.example       # Contoh konfigurasi
```
