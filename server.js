require('dotenv').config();

const path = require('path');
const fs = require('fs');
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

const DATA_DIR = path.join(__dirname, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const TMP_DIR = path.join(__dirname, 'tmp');
fs.mkdirSync(DATA_DIR, { recursive: true });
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

// ---------- Penyimpanan token (dienkripsi) ----------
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

function readUsers() {
  if (!fs.existsSync(USERS_FILE)) return {};
  return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8') || '{}');
}

function writeUsers(users) {
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));
}

function getUser(email) {
  const u = readUsers()[email];
  if (!u) return null;
  return {
    email,
    name: u.name,
    picture: u.picture,
    refreshToken: u.refreshToken ? decrypt(u.refreshToken) : null,
  };
}

function saveUser(email, { name, picture, refreshToken }) {
  const users = readUsers();
  const prev = users[email] || {};
  users[email] = {
    name,
    picture,
    refreshToken: refreshToken ? encrypt(refreshToken) : prev.refreshToken,
  };
  writeUsers(users);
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
  const email = req.session && req.session.email;
  const user = email ? getUser(email) : null;
  if (!user || !user.refreshToken) {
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

    saveUser(email, { name: data.name, picture: data.picture, refreshToken: tokens.refresh_token });
    req.session.email = email;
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

app.get(
  '/api/files',
  requireUser,
  wrap(async (req, res) => {
    const drive = google.drive({ version: 'v3', auth: req.auth });
    const users = readUsers();

    const r = await drive.files.list({
      q: `'${FOLDER_ID}' in parents and trashed = false and (mimeType contains 'image/' or mimeType contains 'video/')`,
      fields:
        'nextPageToken, files(id, name, mimeType, size, createdTime, appProperties, videoMediaMetadata(durationMillis))',
      orderBy: 'createdTime desc',
      pageSize: 60,
      pageToken: req.query.pageToken || undefined,
    });

    const files = (r.data.files || []).map((f) => {
      const uploadedBy = (f.appProperties && f.appProperties.uploadedBy) || '';
      return {
        id: f.id,
        name: f.name,
        mimeType: f.mimeType,
        size: Number(f.size || 0),
        createdTime: f.createdTime,
        isVideo: f.mimeType.startsWith('video/'),
        durationMs: f.videoMediaMetadata ? f.videoMediaMetadata.durationMillis : null,
        uploadedBy,
        uploadedByName: (users[uploadedBy] && users[uploadedBy].name) || uploadedBy,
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
            parents: [FOLDER_ID],
            appProperties: { uploadedBy: req.user.email },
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

// --- Frontend ---
app.use(express.static(path.join(__dirname, 'public')));

const server = app.listen(PORT, () => {
  console.log(`Album Keluarga berjalan di ${BASE_URL}`);
});
// Upload video besar bisa lama di koneksi seluler, jadi jangan diputus di tengah
server.requestTimeout = 0;
server.timeout = 0;
