# Album Keluarga

Aplikasi web untuk menyimpan foto & video keluarga di Google Drive.
Link: https://sheindf.github.io/album/

## Cara kerja
- **Website** (`docs/`) di GitHub Pages — gratis.
- **Backend** (`apps-script/Code.gs`) di Google Apps Script milik pemilik Drive — gratis.
  Skrip berjalan atas nama pemilik Drive dan menyimpan file ke folder "Album Keluarga".
- Anggota keluarga **login dengan username + password** yang dibuat admin (tidak perlu akun Google).
- Album = subfolder di folder "Album Keluarga". File tetap privat; foto/video diambil lewat backend.

## Akun
- Akun admin awal: `admin` / `admin` — **segera ganti password** lewat tombol 🔑.
- Admin membuat, mereset password, dan menghapus akun di menu **👥 Kelola akun**.
- Anggota: lihat semua album, buat & ganti nama album, upload, hapus file/album miliknya sendiri.
- Admin: bisa menghapus file/album siapa saja (masuk Sampah Drive, bisa dipulihkan 30 hari).

## Mengubah backend
1. Edit `apps-script/Code.gs`, salin ke proyek Apps Script "Album Keluarga API".
2. Deploy → Manage deployments → ✏️ → Version: New version → Deploy (URL tetap sama).

URL Web App disimpan di `docs/config.js` (`API_URL`).
