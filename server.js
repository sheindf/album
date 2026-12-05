require('dotenv').config();

const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { Readable } = require('stream');
const express = require('express');
const cookieSession = require('cookie-session');
const multer = require('multer');
const { google } = require('googleapis');

// ---------- Konfigurasi ----------
const PORT = Number(process.env.PORT || 3000);
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const FOLDER_ID = process.env.DRIVE_FOLDER_ID;
const SESSION_SECRET = process.env.SESSION_SECRET;
const ALLOWED_EMAILS = (process.env.ALLOWED_EMAILS || '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB || 2048);

const missing = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'DRIVE_FOLDER_ID', 'SESSION_SECRET']
  .filter((k) => !process.env[k]);
if (missing.length || ALLOWED_EMAILS.length === 0) {
  console.error('Konfigurasi .env belum lengkap:', [...missing, ...(ALLOWED_EMAILS.length ? [] : ['ALLOWED_EMAILS'])].join(', '));
  console.error('Lihat README.md bagian "Isi file .env".');
  process.exit(1);
}

// Server tidak menyimpan data apa pun secara permanen (cocok untuk hosting gratis
// yang disk-nya terhapus saat restart). Folder ini hanya untuk file upload sementara.
const TMP_DIR = path.join(os.tmpdir(), 'album-keluarga-uploads');
fs.mkdirSync(TMP_DIR, { recursive: true });

const SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'openid',
  'email',
  'profile',
];

const EXT_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.mov': 'video/quicktime',
  '.3gp': 'video/3gpp',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
};

// ---------- Enkripsi token (disimpan di cookie sesi milik tiap pengguna) ----------
const KEY = crypto.createHash('sha256').update(SESSION_SECRET).digest();

function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, enc].map((b) => b.toString('base64')).join('.');
}

function decrypt(value) {
  const [iv, tag, enc] = value.split('.').map((b) => Buffer.from(b, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

function userFromSession(session) {
  if (!session || !session.email || !session.rt) return null;
  if (!ALLOWED_EMAILS.includes(session.email)) return null;
  try {
    return {
      email: session.email,
      name: session.name,
      picture: session.picture,
      refreshToken: decrypt(session.rt),
    };
  } catch {
    return null; // cookie rusak atau SESSION_SECRET berubah
  }
}

// ---------- OAuth ----------
function makeOAuth() {
  return new google.auth.OAuth2(CLIENT_ID, CLIENT_SECRET, `${BASE_URL}/auth/google/callback`);
}

function oauthForUser(user) {
  const auth = makeOAuth();
  auth.setCredentials({ refresh_token: user.refreshToken });
  return auth;
}

// ---------- App ----------
const app = express();
app.set('trust proxy', 1);

app.use(
  cookieSession({
    name: 'sess',
    keys: [SESSION_SECRET],
    maxAge: 30 * 24 * 60 * 60 * 1000,
    httpOnly: true,
    sameSite: 'lax',
    secure: BASE_URL.startsWith('https://'),
  })
);

function requireUser(req, res, next) {
  const user = userFromSession(req.session);
  if (!user) {
    return res.status(401).json({ error: 'Belum login', needLogin: true });
  }
  req.user = user;
  req.auth = oauthForUser(user);
  next();
}

// Membungkus handler async agar error Google API dikirim sebagai respons yang rapi
function wrap(fn) {
  return (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch((err) => {
      console.error(err && err.message ? err.message : err);
      if (res.headersSent) return res.end();
      if (String(err && err.message).includes('invalid_grant')) {
        return res.status(401).json({ error: 'Sesi Google kedaluwarsa, silakan masuk lagi', needLogin: true });
      }
      if (err && err.status) {
        return res.status(err.status).json({ error: err.message });
      }
      const status = Number.isInteger(err.code) && err.code >= 400 && err.code < 600 ? err.code : 500;
      res.status(status).json({ error: 'Terjadi kesalahan di server' });
    });
}

function guessMime(name, givenMime) {
  const ext = path.extname(name || '').toLowerCase();
  if (EXT_MIME[ext]) return EXT_MIME[ext];
  if (givenMime && (givenMime.startsWith('image/') || givenMime.startsWith('video/'))) return givenMime;
  return null;
}

function safeUnlink(p) {
  fs.unlink(p, () => {});
}

const FOLDER_MIME = 'application/vnd.google-apps.folder';

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

// Album = subfolder langsung di dalam folder utama. "root" = file tanpa album.
// Mengembalikan ID folder Drive yang aman dipakai, atau error kalau bukan album keluarga.
async function resolveAlbum(drive, albumId) {
  if (!albumId || albumId === 'root') return FOLDER_ID;
  let meta;
  try {
    meta = await drive.files.get({ fileId: albumId, fields: 'id, mimeType, parents, trashed' });
  } catch {
    throw httpError(404, 'Album tidak ditemukan');
  }
  const f = meta.data;
  if (f.trashed || f.mimeType !== FOLDER_MIME || !(f.parents || []).includes(FOLDER_ID)) {
    throw httpError(404, 'Album tidak ditemukan');
  }
  return f.id;
}

// --- Login Google ---
app.get('/auth/google', (req, res) => {
  const url = makeOAuth().generateAuthUrl({
    access_type: 'offline', // supaya dapat refresh token
    prompt: 'consent',      // paksa refresh token muncul setiap login
    scope: SCOPES,
    include_granted_scopes: true,
  });
  res.redirect(url);
});

app.get('/auth/google/callback', async (req, res) => {
  try {
    if (req.query.error) {
      return res.status(400).type('text').send('Login dibatalkan.');
    }
    const oauth = makeOAuth();
    const { tokens } = await oauth.getToken(req.query.code);
    oauth.setCredentials(tokens);

    const { data } = await google.oauth2({ version: 'v2', auth: oauth }).userinfo.get();
    const email = (data.email || '').toLowerCase();

    if (!ALLOWED_EMAILS.includes(email)) {
      return res.status(403).type('text').send('Akun ini tidak terdaftar di album keluarga.');
    }

    if (!tokens.refresh_token) {
      return res.status(500).type('text').send('Google tidak memberi izin akses offline. Coba masuk lagi.');
    }
    req.session = {
      email,
      name: data.name || email,
      picture: data.picture || '',
      rt: encrypt(tokens.refresh_token),
    };
    res.redirect('/');
  } catch (err) {
    console.error(err);
    res.status(500).type('text').send('Gagal login: ' + err.message);
  }
});

app.post('/auth/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

// --- API ---
app.get('/api/me', requireUser, (req, res) => {
  res.json({ email: req.user.email, name: req.user.name, picture: req.user.picture });
});

const MEDIA_Q = "(mimeType contains 'image/' or mimeType contains 'video/')";

// Daftar album (subfolder), terbaru di atas
app.get(
  '/api/albums',
  requireUser,
  wrap(async (req, res) => {
    const drive = google.drive({ version: 'v3', auth: req.auth });
    const albums = [];
    let pageToken;
    do {
      const r = await drive.files.list({
        q: `'${FOLDER_ID}' in parents and trashed = false and mimeType = '${FOLDER_MIME}'`,
        fields: 'nextPageToken, files(id, name, createdTime, appProperties)',
        orderBy: 'createdTime desc',
        pageSize: 200,
        pageToken,
      });
      for (const f of r.data.files || []) {
        const props = f.appProperties || {};
        albums.push({
          id: f.id,
          name: f.name,
          createdTime: f.createdTime,
          createdByName: props.createdByName || props.createdBy || '',
        });
      }
      pageToken = r.data.nextPageToken;
    } while (pageToken);

    // Cek apakah ada foto/video lama yang belum masuk album mana pun
    const loose = await drive.files.list({
      q: `'${FOLDER_ID}' in parents and trashed = false and ${MEDIA_Q}`,
      fields: 'files(id)',
      pageSize: 1,
    });

    res.json({ albums, hasLooseFiles: (loose.data.files || []).length > 0 });
  })
);

// Buat album baru
app.post(
  '/api/albums',
  requireUser,
  express.json({ limit: '10kb' }),
  wrap(async (req, res) => {
    const name = String((req.body && req.body.name) || '').trim().replace(/\s+/g, ' ');
    if (!name) return res.status(400).json({ error: 'Nama album wajib diisi' });
    if (name.length > 100) return res.status(400).json({ error: 'Nama album maksimal 100 karakter' });

    const drive = google.drive({ version: 'v3', auth: req.auth });
    const r = await drive.files.create({
      requestBody: {
        name,
        mimeType: FOLDER_MIME,
        parents: [FOLDER_ID],
        appProperties: {
          createdBy: req.user.email,
          createdByName: String(req.user.name || '').slice(0, 40),
        },
      },
      fields: 'id, name, createdTime',
    });
    res.json({
      id: r.data.id,
      name: r.data.name,
      createdTime: r.data.createdTime,
      createdByName: req.user.name || req.user.email,
    });
  })
);

app.get(
  '/api/files',
  requireUser,
  wrap(async (req, res) => {
    const drive = google.drive({ version: 'v3', auth: req.auth });
    const parentId = await resolveAlbum(drive, req.query.album);

    const r = await drive.files.list({
      q: `'${parentId}' in parents and trashed = false and ${MEDIA_Q}`,
      fields:
        'nextPageToken, files(id, name, mimeType, size, createdTime, appProperties, videoMediaMetadata(durationMillis))',
      orderBy: 'createdTime desc',
      pageSize: 60,
      pageToken: req.query.pageToken || undefined,
    });

    const files = (r.data.files || []).map((f) => {
      const props = f.appProperties || {};
      const uploadedBy = props.uploadedBy || '';
      return {
        id: f.id,
        name: f.name,
        mimeType: f.mimeType,
        size: Number(f.size || 0),
        createdTime: f.createdTime,
        isVideo: f.mimeType.startsWith('video/'),
        durationMs: f.videoMediaMetadata ? f.videoMediaMetadata.durationMillis : null,
        uploadedBy,
        uploadedByName: props.uploadedByName || uploadedBy,
      };
    });

    res.json({ files, nextPageToken: r.data.nextPageToken || null });
  })
);

// Upload: file disimpan sementara di disk lalu dikirim ke Drive (aman untuk video besar)
const upload = multer({
  dest: TMP_DIR,
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 50 },
});

app.post(
  '/api/upload',
  requireUser,
  (req, res, next) =>
    upload.array('files', 50)(req, res, (err) => {
      if (err) {
        const tooBig = err.code === 'LIMIT_FILE_SIZE';
        return res
          .status(tooBig ? 413 : 400)
          .json({ error: tooBig ? `Ukuran satu file maksimal ${MAX_UPLOAD_MB} MB` : err.message });
      }
      next();
    }),
  wrap(async (req, res) => {
    const drive = google.drive({ version: 'v3', auth: req.auth });
    const results = [];

    let parentId;
    try {
      parentId = await resolveAlbum(drive, req.query.album);
    } catch (err) {
      (req.files || []).forEach((f) => safeUnlink(f.path));
      throw err;
    }

    for (const f of req.files || []) {
      const mime = guessMime(f.originalname, f.mimetype);
      if (!mime) {
        results.push({ name: f.originalname, ok: false, error: 'Bukan foto atau video' });
        safeUnlink(f.path);
        continue;
      }
      try {
        const r = await drive.files.create({
          requestBody: {
            name: f.originalname,
            parents: [parentId],
            // Batas Google: kunci + nilai appProperties maks. 124 byte, jadi nama dipotong
            appProperties: {
              uploadedBy: req.user.email,
              uploadedByName: String(req.user.name || '').slice(0, 40),
            },
          },
          media: { mimeType: mime, body: fs.createReadStream(f.path) },
          fields: 'id, name',
          uploadType: 'resumable',
        });
        results.push({ name: f.originalname, ok: true, id: r.data.id });
      } catch (err) {
        console.error('Upload gagal:', f.originalname, err.message);
        results.push({ name: f.originalname, ok: false, error: 'Gagal upload ke Google Drive' });
      } finally {
        safeUnlink(f.path);
      }
    }

    res.json({ results });
  })
);

// Stream file asli (mendukung Range supaya video bisa di-seek)
app.get(
  '/api/files/:id/content',
  requireUser,
  wrap(async (req, res) => {
    const drive = google.drive({ version: 'v3', auth: req.auth });
    const fileId = req.params.id;

    const headers = {};
    if (req.headers.range) headers.Range = req.headers.range;

    const r = await drive.files.get(
      { fileId, alt: 'media' },
      { responseType: 'stream', headers }
    );

    res.status(r.status);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      if (r.headers[h]) res.set(h, r.headers[h]);
    }

    if (req.query.download) {
      const meta = await drive.files.get({ fileId, fields: 'name' });
      res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(meta.data.name)}`);
    }

    r.data.on('error', () => res.destroy());
    r.data.pipe(res);
  })
);

// Thumbnail kecil untuk grid galeri
app.get(
  '/api/files/:id/thumb',
  requireUser,
  wrap(async (req, res) => {
    const drive = google.drive({ version: 'v3', auth: req.auth });
    const meta = await drive.files.get({ fileId: req.params.id, fields: 'thumbnailLink' });
    const link = meta.data.thumbnailLink;
    if (!link) return res.status(404).end();

    const t = await req.auth.getAccessToken();
    const token = typeof t === 'string' ? t : t.token;
    const url = link.replace(/=s\d+$/, '=s600').replace(/sz=s\d+/, 'sz=s600');

    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) return res.status(502).end();

    res.set('Content-Type', r.headers.get('content-type') || 'image/jpeg');
    res.set('Cache-Control', 'private, max-age=3600');
    Readable.fromWeb(r.body).pipe(res);
  })
);

// Hapus (dipindah ke Trash Google Drive). Hanya pengunggah yang boleh menghapus.
app.delete(
  '/api/files/:id',
  requireUser,
  wrap(async (req, res) => {
    const drive = google.drive({ version: 'v3', auth: req.auth });
    const fileId = req.params.id;
    const meta = await drive.files.get({ fileId, fields: 'appProperties' });
    const uploadedBy = (meta.data.appProperties || {}).uploadedBy;
    if (uploadedBy !== req.user.email) {
      return res.status(403).json({ error: 'Hanya pengunggah yang bisa menghapus file ini' });
    }
    await drive.files.update({ fileId, requestBody: { trashed: true } });
    res.json({ ok: true });
  })
);

app.get('/healthz', (req, res) => res.type('text').send('ok'));

// --- Frontend ---
app.use(express.static(path.join(__dirname, 'public')));

const server = app.listen(PORT, () => {
  console.log(`Album Keluarga berjalan di ${BASE_URL}`);
});
// Upload video besar bisa lama di koneksi seluler, jadi jangan diputus di tengah
server.requestTimeout = 0;
server.timeout = 0;
