// Album Keluarga — berjalan sepenuhnya di browser.
// Login lewat Google Identity Services, data langsung dibaca/ditulis ke Google Drive.

const CFG = window.APP_CONFIG || {};
const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const SCOPES = `${DRIVE_SCOPE} openid email profile`;
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const MEDIA_Q = "(mimeType contains 'image/' or mimeType contains 'video/')";
const FILE_FIELDS =
  'id, name, mimeType, size, createdTime, appProperties, thumbnailLink, webViewLink';
const TOKEN_KEY = 'albumKeluarga.token';
const ME_KEY = 'albumKeluarga.me';
const ADMIN_KEY = 'albumKeluarga.admin';

const LOOSE_ALBUM = { id: 'root', name: 'Tanpa album' };

const EXT_MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif',
  mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime', '3gp': 'video/3gpp',
  webm: 'video/webm', avi: 'video/x-msvideo', mkv: 'video/x-matroska',
};

const $ = (id) => document.getElementById(id);

const state = {
  me: null,
  albums: [],
  hasLooseFiles: false,
  album: null,
  files: [],
  nextPageToken: null,
  loading: false,
  uploading: false,
  filter: { type: 'all', user: '' },
  viewerUrl: null,
};

// =====================================================================
// Login (Google Identity Services, token berlaku ±1 jam)
// =====================================================================
let tokenClient = null;
let tokenWaiter = null;

class NeedLogin extends Error {
  constructor() { super('Perlu masuk lagi'); this.needLogin = true; }
}

function waitForGis() {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    (function check() {
      if (window.google && google.accounts && google.accounts.oauth2) return resolve();
      if (Date.now() - started > 15000) return reject(new Error('Gagal memuat layanan login Google. Cek koneksi internet.'));
      setTimeout(check, 100);
    })();
  });
}

function initTokenClient() {
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: CFG.CLIENT_ID,
    scope: SCOPES,
    callback: (resp) => tokenWaiter && tokenWaiter.ok(resp),
    error_callback: (err) => tokenWaiter && tokenWaiter.fail(err),
  });
}

function requestToken(prompt) {
  return new Promise((resolve, reject) => {
    tokenWaiter = {
      ok(resp) {
        if (resp.error) return reject(new Error(resp.error_description || resp.error));
        if (!google.accounts.oauth2.hasGrantedAllScopes(resp, DRIVE_SCOPE)) {
          return reject(new Error('Akses Google Drive belum diizinkan. Masuk lagi dan centang izin Google Drive.'));
        }
        const token = {
          access_token: resp.access_token,
          expires_at: Date.now() + (Number(resp.expires_in || 3600) - 120) * 1000,
        };
        localStorage.setItem(TOKEN_KEY, JSON.stringify(token));
        resolve(token);
      },
      fail(err) {
        const type = err && err.type;
        reject(new Error(type === 'popup_closed' ? 'Jendela login ditutup.' :
          type === 'popup_failed_to_open' ? 'Popup login diblokir browser. Izinkan popup lalu coba lagi.' :
          (err && err.message) || 'Login gagal'));
      },
    };
    const me = storedMe();
    const opts = { prompt };
    if (me && prompt !== 'select_account') opts.login_hint = me.email;
    tokenClient.requestAccessToken(opts);
  });
}

function validToken() {
  try {
    const t = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null');
    if (t && t.access_token && t.expires_at > Date.now()) return t;
  } catch { /* abaikan */ }
  return null;
}

function storedMe() {
  try { return JSON.parse(localStorage.getItem(ME_KEY) || 'null'); } catch { return null; }
}

function clearSession(keepMe) {
  localStorage.removeItem(TOKEN_KEY);
  if (!keepMe) { localStorage.removeItem(ME_KEY); localStorage.removeItem(ADMIN_KEY); }
}

// Pemanggil Drive API dengan token pengguna
async function gfetch(url, opts = {}) {
  const token = validToken();
  if (!token) throw new NeedLogin();
  const res = await fetch(url, {
    ...opts,
    headers: { ...(opts.headers || {}), Authorization: `Bearer ${token.access_token}` },
  });
  if (res.status === 401) {
    clearSession(true);
    throw new NeedLogin();
  }
  if (!res.ok) {
    let msg = '';
    try { const d = await res.json(); msg = d.error && d.error.message; } catch { /* abaikan */ }
    const err = new Error(msg || `Error ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

async function gjson(url, opts) {
  const res = await gfetch(url, opts);
  return res.json();
}

function q(params) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) p.set(k, v);
  return p.toString();
}

// =====================================================================
// Tampilan login
// =====================================================================
function showLogin(message) {
  $('app').classList.add('hidden');
  $('viewer').classList.add('hidden');
  $('login').classList.remove('hidden');
  const me = storedMe();
  $('loginBtn').textContent = me ? `Lanjutkan sebagai ${me.name || me.email}` : 'Masuk dengan Google';
  $('switchAccountBtn').classList.toggle('hidden', !me);
  $('loginMsg').textContent = message || '';
  $('loginMsg').classList.toggle('hidden', !message);
}

async function doLogin(prompt) {
  $('loginBtn').disabled = true;
  try {
    await requestToken(prompt);
    const info = await gjson('https://www.googleapis.com/oauth2/v3/userinfo');
    const me = { email: (info.email || '').toLowerCase(), name: info.name || info.email, picture: info.picture || '' };
    localStorage.setItem(ME_KEY, JSON.stringify(me));

    // Pastikan akun ini punya akses ke folder keluarga
    try {
      await gjson(`${DRIVE}/files/${encodeURIComponent(CFG.FOLDER_ID)}?fields=id`);
    } catch (e) {
      if (e.status === 404 || e.status === 403) {
        clearSession(true);
        showLogin(`Akun ${me.email} belum punya akses ke folder Album Keluarga. Minta pemilik folder membagikannya (sebagai Editor), lalu coba lagi.`);
        return;
      }
      throw e;
    }

    await startApp();
  } catch (e) {
    showLogin(e.message);
  } finally {
    $('loginBtn').disabled = false;
  }
}

async function logout() {
  const t = validToken();
  if (t) { try { google.accounts.oauth2.revoke(t.access_token, () => {}); } catch { /* abaikan */ } }
  clearSession(false);
  location.hash = '#/';
  showLogin();
}

// Tangani error umum: perlu login lagi atau tampilkan pesan
function handleError(e, prefix) {
  if (e && e.needLogin) {
    showLogin('Sesi login berakhir (berlaku sekitar 1 jam). Tekan tombol di atas untuk lanjut.');
    return;
  }
  alert((prefix ? prefix + ': ' : '') + (e && e.message ? e.message : e));
}

// =====================================================================
// Mulai aplikasi
// =====================================================================
let wired = false;

async function boot() {
  if (!CFG.CLIENT_ID || CFG.CLIENT_ID.startsWith('ISI_')) {
    showLogin('Aplikasi belum dikonfigurasi: isi CLIENT_ID di docs/config.js.');
    $('loginBtn').disabled = true;
    return;
  }

  $('loginBtn').addEventListener('click', () => doLogin(''));
  $('switchAccountBtn').addEventListener('click', () => { clearSession(false); doLogin('select_account'); });

  try {
    await waitForGis();
    initTokenClient();
  } catch (e) {
    showLogin(e.message);
    return;
  }

  if (validToken() && storedMe()) {
    await startApp();
  } else {
    showLogin();
  }
}

async function startApp() {
  state.me = storedMe();
  $('login').classList.add('hidden');
  $('app').classList.remove('hidden');
  $('myName').textContent = state.me.email.split('@')[0];
  if (state.me.picture) $('avatar').src = state.me.picture;
  updateAdminUi();

  if (!wired) {
    wired = true;
    $('addMemberForm').addEventListener('submit', addMember);
    $('shareLinkBtn').addEventListener('click', shareAppLink);
    $('newAlbumBtn').addEventListener('click', createAlbum);
    $('manageBtn').addEventListener('click', () => {
      if (isAdmin()) location.hash = '#/akun';
      else openAdminDialog();
    });
    $('adminForm').addEventListener('submit', adminLogin);
    $('adminCancel').addEventListener('click', closeAdminDialog);
    $('adminLogoutBtn').addEventListener('click', adminLogout);
    $('renameAlbumBtn').addEventListener('click', renameAlbum);
    $('deleteAlbumBtn').addEventListener('click', deleteAlbum);
    $('backBtn').addEventListener('click', () => { location.hash = '#/'; });
    $('fileInput').addEventListener('change', (e) => uploadFiles(e.target.files));
    $('typeFilter').addEventListener('change', (e) => { state.filter.type = e.target.value; renderFiles(); });
    $('userFilter').addEventListener('change', (e) => { state.filter.user = e.target.value; renderFiles(); });
    $('loadMore').addEventListener('click', () => loadFiles(false));
    $('logout').addEventListener('click', logout);
    $('closeViewer').addEventListener('click', closeViewer);
    $('viewer').addEventListener('click', (e) => { if (e.target.id === 'viewerBody') closeViewer(); });
    window.addEventListener('hashchange', route);
    window.addEventListener('beforeunload', (e) => {
      if (state.uploading) { e.preventDefault(); e.returnValue = ''; }
    });
  }

  await route();
}

// URL: #/ = daftar album, #/album/<id> = isi album (tombol Back HP ikut berfungsi)
async function route() {
  if ($('app').classList.contains('hidden')) return;
  closeViewer();
  const m = location.hash.match(/^#\/album\/([\w-]+)/);
  if (m) await openAlbum(m[1]);
  else if (location.hash === '#/akun' && isAdmin()) await showMembers();
  else await showAlbums();
}

function isAdminEmail() {
  return !!(state.me && CFG.ADMIN_EMAIL && state.me.email === CFG.ADMIN_EMAIL.toLowerCase());
}

// Admin = akun ADMIN_EMAIL, atau siapa saja yang sudah login admin (username + password)
function isAdmin() {
  return isAdminEmail() || localStorage.getItem(ADMIN_KEY) === '1';
}

function updateAdminUi() {
  const admin = isAdmin();
  $('manageBtn').textContent = admin ? '👥 Kelola akun' : '🔐 Admin';
  $('adminLogoutBtn').classList.toggle('hidden', !admin || isAdminEmail());
}

// =====================================================================
// Login admin (username + password)
// =====================================================================
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function openAdminDialog() {
  $('adminUser').value = '';
  $('adminPass').value = '';
  $('adminMsg').classList.add('hidden');
  $('adminDialog').classList.remove('hidden');
  setTimeout(() => $('adminUser').focus(), 50);
}

function closeAdminDialog() {
  $('adminDialog').classList.add('hidden');
}

async function adminLogin(e) {
  e.preventDefault();
  const user = $('adminUser').value.trim().toLowerCase();
  const hash = await sha256Hex($('adminPass').value);
  const ok = user === String(CFG.ADMIN_USERNAME || '').toLowerCase()
    && hash === String(CFG.ADMIN_PASSWORD_SHA256 || '').toLowerCase();
  if (!ok) {
    $('adminMsg').textContent = 'Username atau password salah.';
    $('adminMsg').classList.remove('hidden');
    $('adminPass').value = '';
    return;
  }
  localStorage.setItem(ADMIN_KEY, '1');
  closeAdminDialog();
  updateAdminUi();
  location.hash = '#/akun';
}

function adminLogout() {
  localStorage.removeItem(ADMIN_KEY);
  updateAdminUi();
  location.hash = '#/';
}

// Tampilkan satu halaman, sembunyikan yang lain
function showView(id) {
  for (const v of ['albumsView', 'albumView', 'membersView']) {
    $(v).classList.toggle('hidden', v !== id);
  }
}

// =====================================================================
// Helper umum
// =====================================================================
function formatDate(iso, withTime = true) {
  if (!iso) return '';
  const opts = withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' };
  return new Date(iso).toLocaleString('id-ID', opts);
}

function formatSize(bytes) {
  if (!bytes) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${units[i]}`;
}

function setLoading(on) {
  $('loading').classList.toggle('hidden', !on);
}

function guessMime(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (EXT_MIME[ext]) return EXT_MIME[ext];
  if (file.type && (file.type.startsWith('image/') || file.type.startsWith('video/'))) return file.type;
  return null;
}

function sizedThumb(link, size) {
  if (!link) return '';
  return link.replace(/=s\d+$/, `=s${size}`);
}

function parentIdFor(albumId) {
  return albumId === 'root' ? CFG.FOLDER_ID : albumId;
}

// =====================================================================
// Album
// =====================================================================
async function loadAlbums() {
  const albums = [];
  let pageToken;
  do {
    const data = await gjson(`${DRIVE}/files?` + q({
      q: `'${CFG.FOLDER_ID}' in parents and trashed = false and mimeType = '${FOLDER_MIME}'`,
      fields: 'nextPageToken, files(id, name, createdTime, appProperties)',
      orderBy: 'createdTime desc',
      pageSize: 200,
      pageToken,
    }));
    for (const f of data.files || []) {
      const p = f.appProperties || {};
      albums.push({ id: f.id, name: f.name, createdTime: f.createdTime, createdBy: p.createdBy || '', createdByName: p.createdByName || '' });
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  const loose = await gjson(`${DRIVE}/files?` + q({
    q: `'${CFG.FOLDER_ID}' in parents and trashed = false and ${MEDIA_Q}`,
    fields: 'files(id)',
    pageSize: 1,
  }));

  state.albums = albums;
  state.hasLooseFiles = (loose.files || []).length > 0;
}

async function showAlbums() {
  state.album = null;
  document.title = 'Album Keluarga';
  showView('albumsView');
  setLoading(true);
  try {
    await loadAlbums();
    renderAlbums();
  } catch (e) {
    handleError(e, 'Gagal memuat album');
  } finally {
    setLoading(false);
  }
}

function renderAlbums() {
  const grid = $('albumGrid');
  grid.innerHTML = '';

  const list = [...state.albums];
  if (state.hasLooseFiles) list.push({ ...LOOSE_ALBUM, loose: true });

  for (const a of list) {
    const card = document.createElement('a');
    card.className = 'album-card' + (a.loose ? ' loose' : '');
    card.href = `#/album/${encodeURIComponent(a.id)}`;

    const icon = document.createElement('div');
    icon.className = 'album-icon';
    icon.textContent = a.loose ? '🗂️' : '📁';
    card.appendChild(icon);

    const name = document.createElement('div');
    name.className = 'album-name';
    name.textContent = a.name;
    card.appendChild(name);

    const meta = document.createElement('div');
    meta.className = 'album-meta';
    meta.textContent = a.loose
      ? 'Foto lama sebelum ada album'
      : formatDate(a.createdTime, false);
    card.appendChild(meta);

    grid.appendChild(card);
  }

  $('albumsEmpty').classList.toggle('hidden', list.length > 0);
}

async function createAlbum() {
  const raw = prompt('Nama album / dokumentasi?\nContoh: Liburan Bali Des 2026') || '';
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name) return;
  if (name.length > 100) { alert('Nama album maksimal 100 karakter'); return; }
  try {
    const f = await gjson(`${DRIVE}/files?fields=id,name,createdTime`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        mimeType: FOLDER_MIME,
        parents: [CFG.FOLDER_ID],
        appProperties: {
          createdBy: state.me.email,
          createdByName: String(state.me.name || '').slice(0, 40),
        },
      }),
    });
    state.albums.unshift({ id: f.id, name: f.name, createdTime: f.createdTime, createdBy: state.me.email, createdByName: state.me.name });
    location.hash = `#/album/${encodeURIComponent(f.id)}`;
  } catch (e) {
    handleError(e, 'Gagal membuat album');
  }
}

function cleanAlbumName(raw) {
  return String(raw || '').trim().replace(/\s+/g, ' ');
}

async function renameAlbum() {
  const album = state.album;
  if (!album || album.id === 'root') return;
  const name = cleanAlbumName(prompt('Nama baru album:', album.name));
  if (!name || name === album.name) return;
  if (name.length > 100) { alert('Nama album maksimal 100 karakter'); return; }
  try {
    const f = await gjson(`${DRIVE}/files/${encodeURIComponent(album.id)}?fields=id,name`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    album.name = f.name;
    const cached = state.albums.find((a) => a.id === album.id);
    if (cached) cached.name = f.name;
    $('albumTitle').textContent = f.name;
    document.title = `${f.name} · Album Keluarga`;
  } catch (e) {
    handleError(e, 'Gagal mengganti nama album');
  }
}

async function deleteAlbum() {
  const album = state.album;
  if (!album || album.id === 'root') return;
  const count = state.files.length;
  const more = state.nextPageToken ? '+' : '';
  const isi = count ? `\n\nAlbum ini berisi ${count}${more} foto/video yang ikut terhapus.` : '';
  if (!confirm(`Hapus album "${album.name}"?${isi}\n\nAlbum dipindah ke Sampah Google Drive pemiliknya dan masih bisa dipulihkan dari sana selama 30 hari.`)) return;
  try {
    await gfetch(`${DRIVE}/files/${encodeURIComponent(album.id)}?fields=id`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
    state.albums = state.albums.filter((a) => a.id !== album.id);
    location.hash = '#/';
  } catch (e) {
    if (e.status === 403) {
      alert('Album ini hanya bisa dihapus oleh orang yang membuatnya' + (album.createdBy ? ` (${album.createdBy})` : '') + '.');
      return;
    }
    handleError(e, 'Gagal menghapus album');
  }
}

// =====================================================================
// Isi album
// =====================================================================
async function openAlbum(albumId) {
  showView('albumView');

  let album = albumId === 'root' ? LOOSE_ALBUM : state.albums.find((a) => a.id === albumId);
  if (!album) {
    try {
      const f = await gjson(`${DRIVE}/files/${encodeURIComponent(albumId)}?fields=id,name,mimeType,parents,trashed,appProperties`);
      if (f.trashed || f.mimeType !== FOLDER_MIME || !(f.parents || []).includes(CFG.FOLDER_ID)) {
        throw new Error('Album tidak ditemukan');
      }
      album = { id: f.id, name: f.name, createdBy: (f.appProperties || {}).createdBy || '' };
    } catch (e) {
      handleError(e.status === 404 ? new Error('Album tidak ditemukan') : e);
      if (!e.needLogin) location.hash = '#/';
      return;
    }
  }

  state.album = album;
  state.filter = { type: 'all', user: '' };
  $('typeFilter').value = 'all';
  $('albumTitle').textContent = album.name;
  $('albumActions').classList.toggle('hidden', !!album.loose || album.id === 'root');
  $('deleteAlbumBtn').classList.toggle('hidden', !(isAdmin() || album.createdBy === state.me.email));
  document.title = `${album.name} · Album Keluarga`;
  $('grid').innerHTML = '';
  state.loading = false; // permintaan album sebelumnya diabaikan lewat cek albumId
  await loadFiles(true);
}

async function loadFiles(reset) {
  if (state.loading || !state.album) return;
  const albumId = state.album.id;
  state.loading = true;
  $('loadMore').disabled = true;
  setLoading(true);

  if (reset) {
    state.files = [];
    state.nextPageToken = null;
  }

  try {
    const data = await gjson(`${DRIVE}/files?` + q({
      q: `'${parentIdFor(albumId)}' in parents and trashed = false and ${MEDIA_Q}`,
      fields: `nextPageToken, files(${FILE_FIELDS})`,
      orderBy: 'createdTime desc',
      pageSize: 60,
      pageToken: state.nextPageToken || undefined,
    }));
    if (!state.album || state.album.id !== albumId) return; // pengguna sudah pindah album
    for (const f of data.files || []) {
      const p = f.appProperties || {};
      state.files.push({
        id: f.id,
        name: f.name,
        mimeType: f.mimeType,
        size: Number(f.size || 0),
        createdTime: f.createdTime,
        isVideo: f.mimeType.startsWith('video/'),
        thumbnailLink: f.thumbnailLink || '',
        webViewLink: f.webViewLink || '',
        uploadedBy: p.uploadedBy || '',
        uploadedByName: p.uploadedByName || p.uploadedBy || '',
      });
    }
    state.nextPageToken = data.nextPageToken || null;
  } catch (e) {
    handleError(e, 'Gagal memuat');
  } finally {
    state.loading = false;
    setLoading(false);
    $('loadMore').disabled = false;
    $('loadMore').classList.toggle('hidden', !state.nextPageToken);
    refreshUserFilter();
    renderFiles();
  }
}

function refreshUserFilter() {
  const select = $('userFilter');
  const current = state.filter.user;
  const people = new Map();
  for (const f of state.files) {
    if (f.uploadedBy) people.set(f.uploadedBy, f.uploadedByName);
  }
  select.innerHTML = '<option value="">Semua pengunggah</option>';
  for (const [email, name] of people) {
    const opt = document.createElement('option');
    opt.value = email;
    opt.textContent = name;
    select.appendChild(opt);
  }
  select.value = people.has(current) ? current : '';
  state.filter.user = select.value;
}

function renderFiles() {
  const grid = $('grid');
  grid.innerHTML = '';

  const items = state.files.filter((f) =>
    (state.filter.type === 'all' || (state.filter.type === 'video') === f.isVideo) &&
    (!state.filter.user || f.uploadedBy === state.filter.user)
  );

  for (const f of items) {
    const tile = document.createElement('button');
    tile.className = 'tile';
    tile.title = f.name;
    tile.addEventListener('click', () => openViewer(f));

    if (f.isVideo) {
      const ph = document.createElement('div');
      ph.className = 'vid-placeholder';
      ph.textContent = '▶';
      tile.appendChild(ph);
    }

    if (f.thumbnailLink) {
      const img = document.createElement('img');
      img.loading = 'lazy';
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.src = sizedThumb(f.thumbnailLink, 400);
      img.onerror = () => { img.style.display = 'none'; };
      tile.appendChild(img);
    } else if (!f.isVideo) {
      const ph = document.createElement('div');
      ph.className = 'vid-placeholder';
      ph.textContent = '🖼️';
      tile.appendChild(ph);
    }

    if (f.isVideo) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = '🎬 Video';
      tile.appendChild(badge);
    }

    const cap = document.createElement('span');
    cap.className = 'caption';
    cap.textContent = f.uploadedByName || '';
    tile.appendChild(cap);

    grid.appendChild(tile);
  }

  $('empty').classList.toggle('hidden', items.length > 0 || state.loading);
}

// =====================================================================
// Viewer, unduh, hapus
// =====================================================================
// Mengunduh isi file asli dari Drive sebagai Blob, dengan progres
async function fetchBlob(fileId, onProgress) {
  const res = await gfetch(`${DRIVE}/files/${encodeURIComponent(fileId)}?alt=media`);
  const total = Number(res.headers.get('content-length')) || 0;
  const type = res.headers.get('content-type') || '';
  if (!res.body || !total) return res.blob();
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (onProgress) onProgress(Math.min(100, Math.round((got / total) * 100)));
  }
  return new Blob(chunks, { type });
}

function setViewerProgress(text) {
  $('viewerProgress').textContent = text || '';
  $('viewerProgress').classList.toggle('hidden', !text);
}

function revokeViewerUrl() {
  if (state.viewerUrl) URL.revokeObjectURL(state.viewerUrl);
  state.viewerUrl = null;
}

function openViewer(f) {
  revokeViewerUrl();
  const body = $('viewerBody');
  body.innerHTML = '';
  setViewerProgress('');
  const current = { file: f, blob: null };
  state.viewing = current;

  if (f.isVideo) {
    // Video diunduh dulu dari Drive (butuh login), baru diputar
    const box = document.createElement('div');
    box.className = 'video-start';
    if (f.thumbnailLink) {
      const poster = document.createElement('img');
      poster.referrerPolicy = 'no-referrer';
      poster.src = sizedThumb(f.thumbnailLink, 1200);
      poster.alt = '';
      poster.onerror = () => { poster.style.display = 'none'; };
      box.appendChild(poster);
    }
    const play = document.createElement('button');
    play.className = 'btn primary big play-btn';
    play.textContent = `▶ Putar video${f.size ? ` (${formatSize(f.size)})` : ''}`;
    play.addEventListener('click', async () => {
      play.disabled = true;
      try {
        const blob = await getBlob(current, (pct) => { play.textContent = `Memuat video… ${pct}%`; });
        if (state.viewing !== current) return;
        revokeViewerUrl();
        state.viewerUrl = URL.createObjectURL(blob);
        const v = document.createElement('video');
        v.controls = true;
        v.playsInline = true;
        v.autoplay = true;
        v.src = state.viewerUrl;
        body.innerHTML = '';
        body.appendChild(v);
      } catch (e) {
        play.disabled = false;
        play.textContent = '▶ Coba putar lagi';
        handleError(e, 'Gagal memuat video');
      }
    });
    box.appendChild(play);
    body.appendChild(box);
  } else {
    // Foto: tampilkan versi besar dari Drive (cepat), atau unduh asli kalau tidak ada
    const img = document.createElement('img');
    img.alt = f.name;
    img.referrerPolicy = 'no-referrer';
    const loadOriginal = async () => {
      try {
        setViewerProgress('Memuat foto…');
        const blob = await getBlob(current, (pct) => setViewerProgress(`Memuat foto… ${pct}%`));
        if (state.viewing !== current) return;
        revokeViewerUrl();
        state.viewerUrl = URL.createObjectURL(blob);
        img.src = state.viewerUrl;
        setViewerProgress('');
      } catch (e) {
        setViewerProgress('');
        handleError(e, 'Gagal memuat foto');
      }
    };
    if (f.thumbnailLink) {
      img.onerror = () => { img.onerror = null; loadOriginal(); };
      img.src = sizedThumb(f.thumbnailLink, 1600);
    } else {
      loadOriginal();
    }
    body.appendChild(img);
  }

  const parts = [f.name, formatDate(f.createdTime), formatSize(f.size), `oleh ${f.uploadedByName || '-'}`];
  $('viewerInfo').textContent = parts.filter(Boolean).join(' · ');
  $('downloadBtn').onclick = () => downloadFile(current);
  $('downloadBtn').disabled = false;
  $('openDriveBtn').href = f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`;
  $('deleteBtn').classList.toggle('hidden', f.uploadedBy !== state.me.email);
  $('deleteBtn').onclick = () => deleteFile(f);
  $('viewer').classList.remove('hidden');
}

async function getBlob(current, onProgress) {
  if (!current.blob) current.blob = await fetchBlob(current.file.id, onProgress);
  return current.blob;
}

async function downloadFile(current) {
  const btn = $('downloadBtn');
  btn.disabled = true;
  try {
    const blob = await getBlob(current, (pct) => setViewerProgress(`Mengunduh… ${pct}%`));
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = current.file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    setViewerProgress('Selesai diunduh.');
  } catch (e) {
    setViewerProgress('');
    handleError(e, 'Gagal mengunduh');
  } finally {
    btn.disabled = false;
  }
}

function closeViewer() {
  const v = $('viewerBody').querySelector('video');
  if (v) v.pause();
  $('viewerBody').innerHTML = '';
  $('viewer').classList.add('hidden');
  state.viewing = null;
  revokeViewerUrl();
}

async function deleteFile(f) {
  if (!confirm(`Hapus "${f.name}"?\nFile akan masuk ke Trash Google Drive.`)) return;
  try {
    await gfetch(`${DRIVE}/files/${encodeURIComponent(f.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
    state.files = state.files.filter((x) => x.id !== f.id);
    closeViewer();
    refreshUserFilter();
    renderFiles();
  } catch (e) {
    handleError(e, 'Gagal menghapus');
  }
}

// =====================================================================
// Upload langsung dari HP ke Google Drive (resumable upload)
// =====================================================================
async function uploadOne(file, parentId, onProgress) {
  const mime = guessMime(file);
  if (!mime) throw new Error('Bukan foto atau video');

  // 1) Buka sesi upload di Drive
  const init = await gfetch(`${UPLOAD}/files?uploadType=resumable&fields=id`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mime,
      'X-Upload-Content-Length': String(file.size),
    },
    body: JSON.stringify({
      name: file.name,
      parents: [parentId],
      // Batas Google: kunci + nilai appProperties maks. 124 byte
      appProperties: {
        uploadedBy: state.me.email,
        uploadedByName: String(state.me.name || '').slice(0, 40),
      },
    }),
  });
  const sessionUrl = init.headers.get('location');
  if (!sessionUrl) throw new Error('Gagal memulai upload');

  // 2) Kirim isi file dengan progres
  await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', sessionUrl);
    xhr.setRequestHeader('Content-Type', mime);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => (xhr.status === 200 || xhr.status === 201)
      ? resolve()
      : reject(new Error(`Gagal upload (${xhr.status})`));
    xhr.onerror = () => reject(new Error('Koneksi terputus'));
    xhr.send(file);
  });
}

async function uploadFiles(fileList) {
  const files = [...fileList];
  if (!files.length || !state.album) return;

  if (!validToken()) {
    $('fileInput').value = '';
    handleError(new NeedLogin());
    return;
  }

  const album = state.album;
  const parentId = parentIdFor(album.id);
  const status = $('uploadStatus');
  status.classList.remove('hidden');
  const setStatus = (t) => { status.textContent = t; };

  state.uploading = true;
  let ok = 0;
  const failed = [];

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const label = `(${i + 1}/${files.length}) ${f.name}`;
    try {
      await uploadOne(f, parentId, (pct) => {
        setStatus(`Upload ke "${album.name}" ${label} — ${pct}%`);
      });
      ok++;
    } catch (e) {
      if (e.needLogin) {
        failed.push(`${f.name}: sesi login berakhir`);
        failed.push(...files.slice(i + 1).map((x) => `${x.name}: belum diupload`));
        break;
      }
      failed.push(`${f.name}: ${e.message}`);
    }
  }

  state.uploading = false;
  setStatus(`Selesai: ${ok} berhasil${failed.length ? `, ${failed.length} gagal` : ''} di "${album.name}". Jangan tutup halaman saat upload.`);
  if (failed.length) alert(failed.join('\n'));

  $('fileInput').value = '';
  if (!validToken()) {
    handleError(new NeedLogin());
    return;
  }
  if (state.album && state.album.id === album.id) await loadFiles(true);
  setTimeout(() => status.classList.add('hidden'), 8000);
}

// =====================================================================
// Kelola akun (khusus admin): anggota = orang yang diberi akses ke folder Drive
// =====================================================================
const ROLE_LABEL = {
  owner: 'Pemilik (admin)',
  organizer: 'Pengelola',
  fileOrganizer: 'Pengelola',
  writer: 'Anggota, bisa upload',
  commenter: 'Hanya lihat',
  reader: 'Hanya lihat',
};

async function showMembers() {
  document.title = 'Kelola akun · Album Keluarga';
  showView('membersView');
  $('memberList').innerHTML = '';
  setLoading(true);
  try {
    renderMembers(await loadMembers());
  } catch (e) {
    handleError(e, 'Gagal memuat anggota');
  } finally {
    setLoading(false);
  }
}

async function loadMembers() {
  const data = await gjson(`${DRIVE}/files/${encodeURIComponent(CFG.FOLDER_ID)}/permissions?` + q({
    fields: 'permissions(id, type, role, emailAddress, displayName, photoLink)',
    pageSize: 100,
  }));
  const order = { owner: 0, organizer: 1, fileOrganizer: 1, writer: 2, commenter: 3, reader: 3 };
  return (data.permissions || [])
    .filter((p) => p.type === 'user' || p.type === 'group')
    .sort((a, b) => (order[a.role] ?? 9) - (order[b.role] ?? 9) ||
      String(a.displayName || a.emailAddress).localeCompare(String(b.displayName || b.emailAddress)));
}

function renderMembers(members) {
  const list = $('memberList');
  list.innerHTML = '';
  for (const p of members) {
    const li = document.createElement('li');
    li.className = 'member';

    const avatar = document.createElement('div');
    avatar.className = 'member-avatar';
    if (p.photoLink) {
      const img = document.createElement('img');
      img.src = p.photoLink;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      avatar.appendChild(img);
    } else {
      avatar.textContent = (p.displayName || p.emailAddress || '?').charAt(0).toUpperCase();
    }
    li.appendChild(avatar);

    const info = document.createElement('div');
    info.className = 'member-info';
    const name = document.createElement('div');
    name.className = 'member-name';
    name.textContent = p.displayName || p.emailAddress;
    const sub = document.createElement('div');
    sub.className = 'member-sub';
    sub.textContent = [p.emailAddress, ROLE_LABEL[p.role] || p.role].filter(Boolean).join(' · ');
    info.appendChild(name);
    info.appendChild(sub);
    li.appendChild(info);

    const isSelf = (p.emailAddress || '').toLowerCase() === state.me.email;
    if (p.role !== 'owner' && !isSelf) {
      const rm = document.createElement('button');
      rm.className = 'ghost small danger-text';
      rm.textContent = 'Hapus';
      rm.addEventListener('click', () => removeMember(p));
      li.appendChild(rm);
    }
    list.appendChild(li);
  }
  if (!members.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'Belum ada anggota.';
    list.appendChild(li);
  }
}

async function addMember(e) {
  e.preventDefault();
  const input = $('memberEmail');
  const email = input.value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    alert('Format email tidak valid.');
    return;
  }
  const btn = e.submitter || $('addMemberForm').querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    const existing = await loadMembers();
    if (existing.some((p) => (p.emailAddress || '').toLowerCase() === email)) {
      alert(`${email} sudah menjadi anggota.`);
      return;
    }
    await gfetch(`${DRIVE}/files/${encodeURIComponent(CFG.FOLDER_ID)}/permissions?` + q({
      sendNotificationEmail: 'false',
      fields: 'id',
    }), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'user', role: 'writer', emailAddress: email }),
    });
    input.value = '';
    renderMembers(await loadMembers());
    alert(`${email} berhasil ditambahkan.\nKirim link aplikasi ke dia, lalu minta masuk dengan akun Google tersebut.`);
  } catch (err) {
    if (err.needLogin) return handleError(err);
    const notGoogle = err.status === 400 && /notif|google account|not.*valid/i.test(err.message);
    alert(notGoogle
      ? `${email} sepertinya bukan akun Google. Pakai alamat Gmail atau akun Google.`
      : 'Gagal menambah anggota: ' + err.message);
  } finally {
    btn.disabled = false;
  }
}

async function removeMember(p) {
  const who = p.displayName || p.emailAddress;
  if (!confirm(`Hapus ${who} dari Album Keluarga?\nDia tidak bisa membuka album lagi. Foto yang sudah dia upload tetap ada.`)) return;
  try {
    await gfetch(`${DRIVE}/files/${encodeURIComponent(CFG.FOLDER_ID)}/permissions/${encodeURIComponent(p.id)}`, {
      method: 'DELETE',
    });
    renderMembers(await loadMembers());
  } catch (err) {
    handleError(err, 'Gagal menghapus anggota');
  }
}

async function shareAppLink() {
  const url = location.origin + location.pathname;
  const text = 'Album Keluarga: buka link ini lalu masuk dengan akun Google kamu.';
  try {
    if (navigator.share) {
      await navigator.share({ title: 'Album Keluarga', text, url });
      return;
    }
    await navigator.clipboard.writeText(url);
    alert('Link disalin:\n' + url);
  } catch (e) {
    if (e && e.name === 'AbortError') return; // pengguna menutup menu bagikan
    prompt('Salin link ini:', url);
  }
}

boot();
