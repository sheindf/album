# Album Keluarga

Web app untuk menyimpan foto & video keluarga ke **Google Drive**. Semuanya gratis dan tidak butuh server maupun kartu kredit:

- **Penyimpanan:** Google Drive milik pemilik folder, ditambah kuota masing-masing pengunggah.
- **Hosting:** GitHub Pages (file statis di folder `docs/`).
- **Login:** akun Google masing-masing, dijalankan langsung di browser HP (Android atau iPhone).

## Fitur

- Login Google per orang. Hanya akun yang diberi akses ke folder Drive yang bisa melihat isinya.
- **Album per dokumentasi**: buat album (misalnya "Liburan Bali Des 2026") langsung dari HP. Setiap album menjadi subfolder di folder Drive utama.
- Upload banyak foto & video sekaligus dari galeri HP, langsung ke Google Drive dengan progres.
- Galeri dengan filter Foto / Video dan filter per pengunggah.
- Lihat foto, putar video, unduh ke HP, atau buka di aplikasi Google Drive.
- Hapus file (hanya oleh orang yang mengunggahnya; file masuk Trash Drive).

## Cara kerja

```
HP (browser) ──login Google──► token akses (±1 jam)
     │
     └── Google Drive API ──► folder "Album Keluarga"
                                 ├── Liburan Bali Des 2026/
                                 ├── Lebaran 2027/
                                 └── ...
```

Tidak ada server. Halaman di GitHub Pages hanya berisi HTML/JS. Semua data langsung dibaca dan ditulis ke Google Drive memakai akun Google orang yang sedang login.

## Konfigurasi (`docs/config.js`)

| Nilai | Isi |
|-------|-----|
| `CLIENT_ID` | Client ID dari Google Cloud → Google Auth Platform → Clients → "Album Keluarga Web" |
| `FOLDER_ID` | ID folder "Album Keluarga" di Drive (bagian setelah `/folders/` di URL) |

Keduanya bukan rahasia. **Client secret tidak dipakai** dan tidak boleh ditaruh di repo ini.

## Setup Google Cloud (sudah dilakukan untuk project `album-keluarga`)

1. Google Drive API diaktifkan.
2. Google Auth Platform → Audience: External, status *Testing*, dengan test users.
3. Clients → "Album Keluarga Web" (Web application) → **Authorised JavaScript origins**: `https://sheindf.github.io`

## Menambah anggota keluarga (istri, anak)

Untuk setiap Gmail baru:

1. **Google Cloud** → Google Auth Platform → **Audience** → **Test users** → *Add users* → masukkan Gmail-nya.
2. **Google Drive** → klik kanan folder **Album Keluarga** → **Bagikan** → masukkan Gmail yang sama → beri akses **Editor**.

Setelah itu mereka buka alamat aplikasi dan tekan **Masuk dengan Google**.

## Hosting di GitHub Pages

Repo → **Settings → Pages** → Source: *Deploy from a branch* → Branch `main`, folder `/docs` → Save.
Alamat aplikasi: `https://sheindf.github.io/album/`

## Catatan

- **Muncul "Google hasn't verified this app"** → normal untuk aplikasi pribadi. Klik **Advanced → Go to Album Keluarga (unsafe)**, lalu centang izin Google Drive.
- **Diminta "Lanjutkan" setelah sekitar 1 jam** → token login Google di browser memang berlaku sekitar 1 jam. Tekan tombolnya sekali, dan biasanya langsung masuk tanpa mengetik password.
- **Video** diunduh dulu sebelum diputar. Untuk video besar, tombol **Buka di Drive** biasanya lebih cepat karena diputar langsung oleh Google Drive.
- **Jangan tutup halaman saat upload** sedang berjalan.
- **iPhone:** pakai Safari biasa. Kalau dipasang ke Home Screen dan login gagal, buka lewat Safari.
- **Kuota:** file memakai kuota Google Drive orang yang mengunggahnya.

## Struktur proyek

```
docs/index.html  # Halaman utama
docs/app.js      # Login Google, album, upload, galeri (semua di browser)
docs/style.css   # Tampilan (mobile-first)
docs/config.js   # CLIENT_ID dan FOLDER_ID
```
