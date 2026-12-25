// Album Keluarga — website di GitHub Pages.
// Login pakai username + password; data disimpan ke Google Drive lewat
// backend Google Apps Script (lihat folder apps-script/).

const CFG = window.APP_CONFIG || {};
const SESSION_KEY = 'albumKeluarga.session';
const VIEW_KEY = 'albumKeluarga.view';
const GROUP_KEY = 'albumKeluarga.group';
const CHUNK = 4 * 1024 * 1024; // kelipatan 256 KB (syarat upload Google Drive)
const THUMB_BATCH = 24;

const LOOSE_ALBUM = { id: 'root', name: 'Tanpa album', loose: true };

const EXT_MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif',
  mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime', '3gp': 'video/3gpp',
  webm: 'video/webm', avi: 'video/x-msvideo', mkv: 'video/x-matroska',
};

const $ = (id) => document.getElementById(id);

const state = {
  token: null,
  me: null,
  albums: [],
  hasLooseFiles: false,
  album: null,
  path: [], // folder dari atas sampai folder yang dibuka
  folders: [], // folder di dalam folder yang dibuka
  files: [],
  nextPageToken: null,
  loading: false,
  uploading: false,
  filter: { type: 'all', user: '' },
  viewerUrl: null,
  viewing: null,
  thumbs: new Map(),
  selected: null, // Set berisi id file saat mode pilih aktif
  busy: false, // unduh/hapus massal sedang berjalan
};

// =====================================================================
// Panggilan ke backend (Apps Script)
// =====================================================================
class NeedLogin extends Error {
  constructor(msg) { super(msg || 'Sesi login berakhir, silakan masuk lagi'); this.needLogin = true; }
}

async function api(action, params = {}, { retries = 2 } = {}) {
  if (!CFG.API_URL || CFG.API_URL.startsWith('ISI_')) throw new Error('Aplikasi belum dikonfigurasi (API_URL di config.js).');
  const body = JSON.stringify({ action, token: state.token, ...params });
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      // Content-Type text/plain supaya tidak perlu preflight CORS
      const res = await fetch(CFG.API_URL, { method: 'POST', body, redirect: 'follow' });
      if (!res.ok) throw new Error(`Server error ${res.status}`);
      const data = await res.json();
      if (!data.ok) {
        if (data.needLogin) { clearSession(); throw new NeedLogin(data.error); }
        const err = new Error(data.error || 'Terjadi kesalahan');
        err.server = true;
        throw err;
      }
      return data;
    } catch (e) {
      if (e.needLogin || e.server) throw e;
      lastErr = e;
      if (attempt < retries) await sleep(800 * (attempt + 1));
    }
  }
  throw new Error(lastErr && /fetch|network|load/i.test(lastErr.message)
    ? 'Tidak bisa terhubung ke server. Cek koneksi internet.'
    : (lastErr && lastErr.message) || 'Gagal terhubung');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// =====================================================================
// Sesi login
// =====================================================================
function loadSession() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    if (s && s.token && s.user) { state.token = s.token; state.me = s.user; return true; }
  } catch { /* abaikan */ }
  return false;
}

function saveSession(token, user) {
  state.token = token;
  state.me = user;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ token, user }));
}

function clearSession() {
  state.token = null;
  state.me = null;
  localStorage.removeItem(SESSION_KEY);
}

function showLogin(message) {
  $('app').classList.add('hidden');
  $('viewer').classList.add('hidden');
  $('passDialog').classList.add('hidden');
  $('login').classList.remove('hidden');
  $('loginMsg').textContent = message || '';
  $('loginMsg').classList.toggle('hidden', !message);
}

async function doLogin(e) {
  e.preventDefault();
  const btn = $('loginBtn');
  btn.disabled = true;
  btn.textContent = 'Memeriksa…';
  try {
    const data = await api('login', {
      username: $('loginUser').value.trim().toLowerCase(),
      password: $('loginPass').value,
    });
    saveSession(data.token, data.user);
    $('loginPass').value = '';
    await startApp();
  } catch (err) {
    showLogin(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Lanjut sebagai Anwar Family';
  }
}

async function logout() {
  if (state.uploading && !confirm('Upload sedang berjalan. Tetap keluar?')) return;
  const token = state.token;
  clearSession();
  location.hash = '#/';
  showLogin();
  if (token) { try { await fetch(CFG.API_URL, { method: 'POST', body: JSON.stringify({ action: 'logout', token }) }); } catch { /* abaikan */ } }
}

function handleError(e, prefix) {
  if (e && e.needLogin) {
    showLogin('Sesi login berakhir. Silakan masuk lagi.');
    return;
  }
  alert((prefix ? prefix + ': ' : '') + (e && e.message ? e.message : e));
}

// =====================================================================
// Mulai aplikasi
// =====================================================================
let wired = false;

function boot() {
  $('loginForm').addEventListener('submit', doLogin);
  if (!CFG.API_URL || CFG.API_URL.startsWith('ISI_')) {
    showLogin('Aplikasi belum dikonfigurasi: isi API_URL di docs/config.js.');
    $('loginBtn').disabled = true;
    return;
  }
  if (loadSession()) startApp();
  else showLogin();
}

async function startApp() {
  $('login').classList.add('hidden');
  $('app').classList.remove('hidden');
  renderMe();

  if (!wired) {
    wired = true;
    $('addMemberForm').addEventListener('submit', addMember);
    $('shareLinkBtn').addEventListener('click', shareAppLink);
    $('newAlbumBtn').addEventListener('click', createAlbum);
    $('renameAlbumBtn').addEventListener('click', () => renameFolder(state.album));
    $('deleteAlbumBtn').addEventListener('click', () => deleteFolder(state.album));
    $('newFolderBtn').addEventListener('click', createFolder);
    $('passwordBtn').addEventListener('click', openPassDialog);
    $('passForm').addEventListener('submit', changePassword);
    $('passCancel').addEventListener('click', () => $('passDialog').classList.add('hidden'));
    $('backBtn').addEventListener('click', () => { location.hash = parentHash(); });
    $('fileInput').addEventListener('change', (e) => uploadFiles(e.target.files));
    $('typeFilter').addEventListener('change', (e) => { state.filter.type = e.target.value; renderFiles(); });
    $('userFilter').addEventListener('change', (e) => { state.filter.user = e.target.value; renderFiles(); });
    $('loadMore').addEventListener('click', () => loadFiles(false));
    $('logout').addEventListener('click', logout);
    $('viewBtn').addEventListener('click', () => {
      localStorage.setItem(VIEW_KEY, isListView() ? 'grid' : 'list');
      applyView();
    });
    applyView();
    $('groupSelect').value = groupMode();
    $('groupSelect').addEventListener('change', (e) => { localStorage.setItem(GROUP_KEY, e.target.value); renderFiles(); });
    $('selectBtn').addEventListener('click', () => setSelectMode(!state.selected));
    $('selectCancel').addEventListener('click', () => setSelectMode(false));
    $('selectAll').addEventListener('click', toggleSelectAll);
    $('bulkDownload').addEventListener('click', bulkDownload);
    $('bulkDelete').addEventListener('click', bulkDelete);
    $('closeViewer').addEventListener('click', closeViewer);
    $('viewer').addEventListener('click', (e) => { if (e.target.id === 'viewerBody') closeViewer(); });
    window.addEventListener('hashchange', route);
    window.addEventListener('beforeunload', (e) => {
      if (state.uploading || state.busy) { e.preventDefault(); e.returnValue = ''; }
    });
  }

  // Segarkan data akun (peran bisa berubah) tanpa menunggu
  api('me').then((d) => { saveSession(state.token, d.user); renderMe(); }).catch((e) => { if (e.needLogin) handleError(e); });

  await route();
}

function renderMe() {
  const me = state.me || {};
  $('myName').textContent = me.name || me.username || '';
  $('avatar').textContent = (me.name || me.username || '?').charAt(0).toUpperCase();
  $('manageBtn').classList.toggle('hidden', !isAdmin());
}

function isAdmin() {
  return !!(state.me && state.me.role === 'admin');
}

// URL: #/ = daftar album, #/album/<id> = isi album, #/akun = kelola akun
async function route() {
  if ($('app').classList.contains('hidden')) return;
  closeViewer();
  setSelectMode(false);
  const m = location.hash.match(/^#\/album\/([\w-]+)/);
  if (m) await openAlbum(m[1]);
  else if (location.hash === '#/akun' && isAdmin()) await showMembers();
  else await showAlbums();
}

function showView(id) {
  for (const v of ['albumsView', 'albumView', 'membersView']) {
    $(v).classList.toggle('hidden', v !== id);
  }
}

// =====================================================================
// Helper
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
  return '';
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(new Error('Gagal membaca file'));
    r.readAsDataURL(blob);
  });
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// =====================================================================
// Album
// =====================================================================
async function showAlbums() {
  state.album = null;
  document.title = 'Album Keluarga';
  showView('albumsView');
  setLoading(true);
  try {
    const data = await api('listAlbums');
    state.albums = data.albums || [];
    state.hasLooseFiles = !!data.hasLoose;
    renderAlbums();
  } catch (e) {
    handleError(e, 'Gagal memuat album');
  } finally {
    setLoading(false);
  }
}

function folderHash(folder) {
  return folder ? `#/album/${encodeURIComponent(folder.id)}` : '#/';
}

const parentHash = () => folderHash(state.path[state.path.length - 2]);

function canDeleteFolder(f) {
  return isAdmin() || f.createdBy === state.me.username;
}

function folderCard(a) {
  const card = document.createElement('div');
  card.className = 'album-card' + (a.loose ? ' loose' : '');

  const link = document.createElement('a');
  link.className = 'album-link';
  link.href = folderHash(a);
  const icon = document.createElement('div');
  icon.className = 'album-icon';
  icon.textContent = a.loose ? '🗂️' : '📁';
  const name = document.createElement('div');
  name.className = 'album-name';
  name.textContent = a.name;
  const meta = document.createElement('div');
  meta.className = 'album-meta';
  meta.textContent = a.loose ? 'Foto lama sebelum ada album' : formatDate(a.createdTime, false);
  link.append(icon, name, meta);
  card.appendChild(link);

  if (!a.loose) {
    const tools = document.createElement('div');
    tools.className = 'folder-tools';
    const add = (text, label, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ghost small';
      b.textContent = text;
      b.title = label;
      b.setAttribute('aria-label', `${label} ${a.name}`);
      b.addEventListener('click', fn);
      tools.appendChild(b);
    };
    add('✏️', 'Ganti nama', () => renameFolder(a));
    if (canDeleteFolder(a)) add('🗑️', 'Hapus folder', () => deleteFolder(a));
    card.appendChild(tools);
  }
  return card;
}

// Animasi masuk hanya saat halaman dibuka, bukan setiap kali digambar ulang
function animateIn(el) {
  el.classList.add('enter');
  clearTimeout(el.enterTimer);
  el.enterTimer = setTimeout(() => el.classList.remove('enter'), 900);
}

function renderAlbums() {
  const list = [...state.albums];
  if (state.hasLooseFiles) list.push(LOOSE_ALBUM);
  $('albumGrid').replaceChildren(...list.map(folderCard));
  animateIn($('albumGrid'));
  $('albumsEmpty').classList.toggle('hidden', list.length > 0);
}

function renderFolders() {
  $('folderGrid').replaceChildren(...state.folders.map(folderCard));
}

function renderCrumbs() {
  const nav = $('crumbs');
  const link = (text, folder) => {
    const a = document.createElement('a');
    a.href = folderHash(folder);
    a.textContent = text;
    return a;
  };
  nav.replaceChildren(link('Semua album', null));
  state.path.forEach((f, i) => {
    nav.append(' › ', i === state.path.length - 1 ? f.name : link(f.name, f));
  });
}

function cleanAlbumName(raw) {
  return String(raw || '').trim().replace(/\s+/g, ' ');
}

function askName(label, current) {
  const name = cleanAlbumName(prompt(label, current || ''));
  if (name.length > 100) { alert('Nama maksimal 100 karakter'); return ''; }
  return name;
}

async function createAlbum() {
  const name = askName('Nama album / dokumentasi?\nContoh: Liburan Bali Des 2026');
  if (!name) return;
  try {
    const { album } = await api('createAlbum', { name });
    state.albums.unshift(album);
    location.hash = folderHash(album);
  } catch (e) {
    handleError(e, 'Gagal membuat album');
  }
}

async function createFolder() {
  const parent = state.album;
  if (!parent || parent.loose) return;
  const name = askName(`Nama folder baru di dalam "${parent.name}"?\nContoh: Hari 1`);
  if (!name) return;
  try {
    const { album } = await api('createAlbum', { name, parentId: parent.id });
    if (state.album !== parent) return;
    state.folders.unshift(album);
    renderFolders();
    renderFiles();
  } catch (e) {
    handleError(e, 'Gagal membuat folder');
  }
}

async function renameFolder(folder) {
  if (!folder || folder.loose) return;
  const name = askName('Nama baru folder:', folder.name);
  if (!name || name === folder.name) return;
  try {
    const res = await api('renameAlbum', { id: folder.id, name });
    for (const f of [folder, ...state.albums, ...state.folders, ...state.path]) if (f.id === folder.id) f.name = res.album.name;
    if (!state.album) renderAlbums();
    else { setAlbumHeader(); renderFolders(); }
  } catch (e) {
    handleError(e, 'Gagal mengganti nama');
  }
}

async function deleteFolder(folder) {
  if (!folder || folder.loose) return;
  const isOpen = state.album && state.album.id === folder.id;
  let isi = 'Semua isinya (foto, video, dan folder di dalamnya) ikut terhapus.';
  if (isOpen && !state.files.length && !state.folders.length) isi = 'Folder ini kosong.';
  if (!confirm(`Hapus folder "${folder.name}"?\n\n${isi}\n\nDipindah ke Sampah Google Drive admin dan masih bisa dipulihkan dari sana selama 30 hari.`)) return;
  try {
    await api('deleteAlbum', { id: folder.id });
    state.albums = state.albums.filter((a) => a.id !== folder.id);
    state.folders = state.folders.filter((a) => a.id !== folder.id);
    if (isOpen) location.hash = parentHash();
    else if (!state.album) renderAlbums();
    else { renderFolders(); renderFiles(); }
  } catch (e) {
    handleError(e, 'Gagal menghapus folder');
  }
}

// =====================================================================
// Isi album
// =====================================================================
async function openAlbum(albumId) {
  showView('albumView');
  const loose = albumId === 'root';
  const known = [...state.folders, ...state.albums].find((a) => a.id === albumId);
  const album = loose ? LOOSE_ALBUM : { createdBy: '', name: '…', ...known, id: albumId };

  state.album = album;
  state.path = [...(known && state.path.length && state.folders.includes(known) ? state.path : []), album];
  state.folders = [];
  state.filter = { type: 'all', user: '' };
  state.animate = true;
  $('typeFilter').value = 'all';
  $('newFolderBtn').classList.toggle('hidden', loose);
  setAlbumHeader();
  renderFolders();
  $('grid').innerHTML = '';
  state.loading = false;
  await Promise.all([loadFiles(true), loose ? null : loadFolders(album)]);
}

// Folder di dalam folder ini, sekaligus jalur folder di atasnya
async function loadFolders(album) {
  try {
    const data = await api('listAlbums', { parentId: album.id });
    if (state.album !== album) return;
    const path = data.path || [];
    Object.assign(album, path[path.length - 1]);
    state.path = [...path.slice(0, -1), album];
    state.folders = data.albums || [];
    setAlbumHeader();
    renderFolders();
    animateIn($('folderGrid'));
    renderFiles();
  } catch (e) {
    if (state.album === album && !/tidak ditemukan/i.test(e.message)) handleError(e, 'Gagal memuat folder');
  }
}

function setAlbumHeader() {
  const album = state.album;
  $('albumTitle').textContent = album.name;
  document.title = `${album.name} · Album Keluarga`;
  $('albumActions').classList.toggle('hidden', !!album.loose);
  $('deleteAlbumBtn').classList.toggle('hidden', !canDeleteFolder(album));
  renderCrumbs();
}

async function loadFiles(reset) {
  if (state.loading || !state.album) return;
  const albumId = state.album.id;
  state.loading = true;
  $('loadMore').disabled = true;
  setLoading(true);
  if (reset) { state.files = []; state.nextPageToken = null; thumbTries.clear(); }

  try {
    const data = await api('listFiles', { albumId, pageToken: state.nextPageToken || undefined });
    if (!state.album || state.album.id !== albumId) return;
    for (const f of data.files || []) {
      state.files.push({ ...f, isVideo: String(f.mimeType).startsWith('video/') });
    }
    state.nextPageToken = data.nextPageToken || null;
  } catch (e) {
    if (/tidak ditemukan/i.test(e.message)) { alert('Album tidak ditemukan'); location.hash = '#/'; return; }
    handleError(e, 'Gagal memuat');
  } finally {
    state.loading = false;
    setLoading(false);
    $('loadMore').disabled = false;
    $('loadMore').classList.toggle('hidden', !state.nextPageToken);
    refreshUserFilter();
    renderFiles();
    waitForNewThumbs(albumId);
  }
}

function refreshUserFilter() {
  const select = $('userFilter');
  const current = state.filter.user;
  const people = new Map();
  for (const f of state.files) if (f.uploadedBy) people.set(f.uploadedBy, f.uploadedByName || f.uploadedBy);
  select.innerHTML = '<option value="">Semua pengunggah</option>';
  for (const [id, name] of people) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = name;
    select.appendChild(opt);
  }
  select.value = people.has(current) ? current : '';
  state.filter.user = select.value;
}

const isListView = () => localStorage.getItem(VIEW_KEY) === 'list';

function applyView() {
  $('grid').classList.toggle('list', isListView());
  $('viewBtn').textContent = isListView() ? '▦ Kotak' : '☰ List';
}

function visibleFiles() {
  return state.files.filter((f) =>
    (state.filter.type === 'all' || (state.filter.type === 'video') === f.isVideo) &&
    (!state.filter.user || f.uploadedBy === state.filter.user)
  );
}

const groupMode = () => localStorage.getItem(GROUP_KEY) || 'day';

// Urutan sumber tanggal: data kamera di dalam foto, nama file (mis. 20261224_172731.jpg), lalu tanggal upload
function takenDate(f) {
  if (f.takenAt) return new Date(f.takenAt); // tanpa zona = waktu setempat kamera
  const m = String(f.name).match(/(?:^|\D)(20\d{2})(\d{2})(\d{2})(?:[_-](\d{2})(\d{2})(\d{2}))?(?!\d)/);
  if (m) {
    const [y, mo, d, h, mi, s] = m.slice(1).map((x) => Number(x || 0));
    const date = new Date(y, mo - 1, d, h, mi, s);
    if (date.getMonth() === mo - 1 && date.getDate() === d && date <= new Date(Date.now() + 86400000)) return date;
  }
  return new Date(f.createdTime || 0);
}

function groupInfo(date, mode) {
  const y = date.getFullYear();
  const mo = date.getMonth();
  const d = date.getDate();
  if (mode === 'year') return { key: `${y}`, label: `${y}` };
  if (mode === 'month') return { key: `${y}-${mo}`, label: date.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' }) };
  const now = new Date();
  const daysAgo = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(y, mo, d)) / 86400000);
  const label = daysAgo === 0 ? 'Hari ini' : daysAgo === 1 ? 'Kemarin'
    : date.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', ...(y === now.getFullYear() ? {} : { year: 'numeric' }) });
  return { key: `${y}-${mo}-${d}`, label };
}

// Judul kelompok; diketuk = centang / lepas semua file di kelompok itu
function groupHeader(label, ids) {
  const head = document.createElement('button');
  head.type = 'button';
  head.className = 'group-head';
  head.ids = ids;
  const check = document.createElement('span');
  check.className = 'group-check';
  const name = document.createElement('b');
  name.textContent = label;
  const count = document.createElement('span');
  count.textContent = `${ids.length} file`;
  head.append(check, name, count);
  head.addEventListener('click', () => {
    if (state.busy) return;
    if (!state.selected) state.selected = new Set();
    const all = ids.every((id) => state.selected.has(id));
    for (const id of ids) state.selected[all ? 'delete' : 'add'](id);
    updateSelection();
  });
  return head;
}

function renderFiles() {
  const grid = $('grid');
  grid.innerHTML = '';
  const items = visibleFiles();
  // Yang tersembunyi oleh filter tidak boleh ikut terhapus/terunduh
  if (state.selected) {
    const shown = new Set(items.map((f) => f.id));
    for (const id of state.selected) if (!shown.has(id)) state.selected.delete(id);
  }

  const mode = groupMode();
  const sorted = items.map((f) => ({ f, date: takenDate(f) })).sort((a, b) => b.date - a.date);
  const groups = new Map();
  for (const { f, date } of sorted) {
    const { key, label } = groupInfo(date, mode);
    if (!groups.has(key)) groups.set(key, { label, entries: [] });
    groups.get(key).entries.push({ f, date });
  }
  const rows = [];
  for (const g of groups.values()) {
    rows.push({ head: groupHeader(g.label, g.entries.map((e) => e.f.id)) }, ...g.entries);
  }

  for (const { head, f, date } of rows) {
    if (head) { grid.appendChild(head); continue; }
    const tile = document.createElement('button');
    tile.className = 'tile';
    tile.title = f.name;
    tile.dataset.id = f.id;
    tile.addEventListener('click', () => {
      if (!state.selected) return openViewer(f);
      if (state.busy) return;
      if (!state.selected.delete(f.id)) state.selected.add(f.id);
      updateSelection();
    });

    const ph = document.createElement('div');
    ph.className = 'vid-placeholder';
    ph.textContent = f.isVideo ? '▶' : '🖼️';
    tile.appendChild(ph);

    const img = document.createElement('img');
    img.alt = '';
    img.style.display = 'none';
    tile.appendChild(img);
    const cached = state.thumbs.get(f.id);
    if (cached) { img.src = cached; img.style.display = ''; }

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

    // Keterangan untuk tampilan list
    const info = document.createElement('span');
    info.className = 'info';
    const title = document.createElement('b');
    title.textContent = f.name;
    const sub = document.createElement('span');
    sub.textContent = [f.isVideo ? '🎬 Video' : 'Foto', formatSize(f.size), f.uploadedByName].filter(Boolean).join(' · ');
    const when = document.createElement('span');
    when.textContent = formatDate(date.toISOString());
    info.append(title, sub, when);
    tile.appendChild(info);

    grid.appendChild(tile);
  }
  $('empty').classList.toggle('hidden', items.length > 0 || state.folders.length > 0 || state.loading);
  updateSelection();
  if (state.animate && items.length) { state.animate = false; animateIn(grid); }
  loadThumbs();
}

// =====================================================================
// Pilih banyak: unduh & hapus massal
// =====================================================================
function setSelectMode(on) {
  if (state.busy && on === false && state.album) return;
  state.selected = on ? new Set() : null;
  updateSelection();
}

function canDelete(f) {
  return isAdmin() || f.uploadedBy === state.me.username;
}

function selectedFiles() {
  return visibleFiles().filter((f) => state.selected && state.selected.has(f.id));
}

function updateSelection() {
  const on = !!state.selected;
  $('selectBar').classList.toggle('hidden', !on);
  $('albumView').classList.toggle('selecting', on);
  $('selectBtn').textContent = on ? '✕ Batal pilih' : '☑ Pilih';
  for (const head of $('grid').querySelectorAll('.group-head')) {
    const all = on && head.ids.every((id) => state.selected.has(id));
    head.classList.toggle('selected', all);
    head.querySelector('.group-check').textContent = all ? '✓' : '';
    head.setAttribute('aria-pressed', String(all));
  }
  for (const tile of $('grid').querySelectorAll('.tile')) {
    const picked = on && state.selected.has(tile.dataset.id);
    tile.classList.toggle('selected', picked);
    tile.setAttribute('aria-pressed', String(picked));
  }
  if (!on) return;
  const n = state.selected.size;
  const total = visibleFiles().length;
  $('selectCount').textContent = `${n} dipilih`;
  $('selectAll').textContent = n && n === total ? 'Kosongkan' : 'Pilih semua';
  $('selectAll').disabled = $('selectCancel').disabled = state.busy;
  $('bulkDownload').disabled = $('bulkDelete').disabled = state.busy || !n;
}

function toggleSelectAll() {
  const items = visibleFiles();
  const all = items.length && state.selected.size === items.length;
  state.selected = new Set(all ? [] : items.map((f) => f.id));
  updateSelection();
}

// Jalankan satu per satu; kembalikan daftar yang gagal
async function runBulk(files, label, work) {
  const status = $('uploadStatus');
  status.classList.remove('hidden');
  state.busy = true;
  updateSelection();
  if (window.AndroidApp) AndroidApp.keepAwake(true);
  const done = [];
  const failed = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    try {
      await work(f, (extra) => { status.textContent = `${label} (${i + 1}/${files.length}) ${f.name}${extra}`; });
      done.push(f);
    } catch (e) {
      if (e.needLogin) { handleError(e); break; }
      failed.push(`${f.name}: ${e.message}`);
    }
  }
  if (window.AndroidApp) AndroidApp.keepAwake(false);
  state.busy = false;
  return { done, failed };
}

function finishBulk(text, failed) {
  const status = $('uploadStatus');
  status.textContent = text;
  setTimeout(() => status.classList.add('hidden'), 8000);
  if (failed.length) alert(failed.join('\n'));
}

async function bulkDownload() {
  const files = selectedFiles();
  if (!files.length || state.busy) return;
  const { done, failed } = await runBulk(files, 'Mengunduh', async (f, show) => {
    show('');
    await saveFile(await fetchBlob(f, (pct) => show(` — ${pct}%`)), f.name);
    if (!window.AndroidApp) await sleep(800); // jeda agar browser tidak membuang unduhan
  });
  setSelectMode(false);
  const where = window.AndroidApp ? ' di Download/Album Keluarga' : '';
  finishBulk(`Selesai: ${done.length} file diunduh${where}${failed.length ? `, ${failed.length} gagal` : ''}.`, failed);
}

async function bulkDelete() {
  const picked = selectedFiles();
  const files = picked.filter(canDelete);
  if (state.busy || !picked.length) return;
  if (!files.length) { alert('Kamu hanya bisa menghapus file yang kamu upload sendiri.'); return; }
  const skipped = picked.length - files.length;
  const note = skipped ? `\n${skipped} file milik orang lain tidak ikut dihapus.` : '';
  if (!confirm(`Hapus ${files.length} foto/video?${note}\nFile akan masuk ke Sampah Google Drive admin.`)) return;
  const { done, failed } = await runBulk(files, 'Menghapus', async (f, show) => {
    show('');
    await api('deleteFile', { id: f.id });
  });
  const gone = new Set(done.map((f) => f.id));
  state.files = state.files.filter((f) => !gone.has(f.id));
  setSelectMode(false);
  refreshUserFilter();
  renderFiles();
  finishBulk(`Selesai: ${done.length} file dihapus${failed.length ? `, ${failed.length} gagal` : ''}.`, failed);
}

// Thumbnail diambil lewat server (file di Drive tetap privat), per kelompok
let thumbsBusy = false;
const thumbTries = new Map(); // supaya yang gagal dicoba lagi, tapi tidak tanpa henti
const MAX_THUMB_TRIES = 10; // total jeda ±1,5 menit

// Setelah upload, Drive butuh beberapa detik untuk membuat thumbnail: cek ulang berkala
let thumbTimer = null;
function waitForNewThumbs(albumId, attempt = 1) {
  clearTimeout(thumbTimer);
  if (attempt > 6 || !state.files.some((f) => !f.hasThumb)) return;
  thumbTimer = setTimeout(async () => {
    if (!state.album || state.album.id !== albumId) return;
    try {
      const data = await api('listFiles', { albumId });
      if (!state.album || state.album.id !== albumId) return;
      const ready = new Map((data.files || []).filter((f) => f.hasThumb).map((f) => [f.id, f]));
      let changed = false;
      for (const f of state.files) {
        const fresh = ready.get(f.id);
        if (!f.hasThumb && fresh) { f.hasThumb = true; f.takenAt = fresh.takenAt; changed = true; }
      }
      if (changed) renderFiles();
    } catch (e) {
      if (e.needLogin) return handleError(e);
    }
    waitForNewThumbs(albumId, attempt + 1);
  }, 4000 * attempt);
}
async function loadThumbs() {
  if (thumbsBusy) return;
  thumbsBusy = true;
  try {
    for (;;) {
      const albumId = state.album && state.album.id;
      const need = state.files
        .filter((f) => f.hasThumb && !state.thumbs.has(f.id) && (thumbTries.get(f.id) || 0) < MAX_THUMB_TRIES)
        .slice(0, THUMB_BATCH);
      if (!need.length) break;
      let data;
      try {
        data = await api('thumbs', { ids: need.map((f) => f.id), size: 400 }, { retries: 1 });
      } catch (e) {
        if (e.needLogin) return handleError(e);
        data = {};
      }
      for (const f of need) {
        const src = (data.thumbs || {})[f.id];
        if (src) state.thumbs.set(f.id, src);
        else thumbTries.set(f.id, (thumbTries.get(f.id) || 0) + 1);
      }
      if (need.every((f) => !state.thumbs.has(f.id))) await sleep(Math.min(15000, 2000 * (thumbTries.get(need[0].id) || 1)));
      if (!state.album || state.album.id !== albumId) continue;
      for (const f of need) {
        const src = state.thumbs.get(f.id);
        const tile = document.querySelector(`.tile[data-id="${CSS.escape(f.id)}"]`);
        if (src && tile) { const img = tile.querySelector('img'); img.src = src; img.style.display = ''; }
      }
    }
  } finally {
    thumbsBusy = false;
  }
}

// =====================================================================
// Viewer, unduh, hapus
// =====================================================================
async function fetchBlob(file, onProgress) {
  const parts = [];
  let offset = 0;
  let total = file.size || 0;
  let type = file.mimeType || '';
  do {
    const d = await api('download', { id: file.id, offset, length: CHUNK });
    const bytes = base64ToBytes(d.data);
    if (!bytes.length) break;
    parts.push(bytes);
    offset += bytes.length;
    total = d.total || total;
    if (onProgress && total) onProgress(Math.min(100, Math.round((offset / total) * 100)));
  } while (offset < total);
  return new Blob(parts, { type });
}

function setViewerProgress(text) {
  $('viewerProgress').textContent = text || '';
  $('viewerProgress').classList.toggle('hidden', !text);
}

function revokeViewerUrl() {
  if (state.viewerUrl) URL.revokeObjectURL(state.viewerUrl);
  state.viewerUrl = null;
}

async function getBlob(current, onProgress) {
  if (!current.blob) current.blob = await fetchBlob(current.file, onProgress);
  return current.blob;
}

function openViewer(f) {
  revokeViewerUrl();
  const body = $('viewerBody');
  body.innerHTML = '';
  setViewerProgress('');
  const current = { file: f, blob: null };
  state.viewing = current;
  const thumb = state.thumbs.get(f.id);

  if (f.isVideo) {
    const box = document.createElement('div');
    box.className = 'video-start';
    if (thumb) {
      const poster = document.createElement('img');
      poster.src = thumb;
      poster.alt = '';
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
    // Foto: tampilkan thumbnail dulu, lalu versi besar dari server
    const img = document.createElement('img');
    img.alt = f.name;
    if (thumb) img.src = thumb;
    body.appendChild(img);
    setViewerProgress('Memuat foto…');
    (async () => {
      try {
        let src = '';
        if (f.hasThumb) {
          const d = await api('thumbs', { ids: [f.id], size: 1600 });
          src = (d.thumbs || {})[f.id] || '';
        }
        if (!src) {
          const blob = await getBlob(current, (pct) => setViewerProgress(`Memuat foto… ${pct}%`));
          if (state.viewing !== current) return;
          revokeViewerUrl();
          state.viewerUrl = URL.createObjectURL(blob);
          src = state.viewerUrl;
        }
        if (state.viewing !== current) return;
        img.src = src;
        setViewerProgress('');
      } catch (e) {
        setViewerProgress('');
        if (e.needLogin) handleError(e);
      }
    })();
  }

  const parts = [f.name, formatDate(f.createdTime), formatSize(f.size), `oleh ${f.uploadedByName || '-'}`];
  $('viewerInfo').textContent = parts.filter(Boolean).join(' · ');
  $('downloadBtn').onclick = () => downloadFile(current);
  $('downloadBtn').disabled = false;
  $('deleteBtn').classList.toggle('hidden', !(isAdmin() || f.uploadedBy === state.me.username));
  $('deleteBtn').onclick = () => deleteFile(f);
  $('viewer').classList.remove('hidden');
}

async function downloadFile(current) {
  const btn = $('downloadBtn');
  btn.disabled = true;
  try {
    const blob = await getBlob(current, (pct) => setViewerProgress(`Mengunduh… ${pct}%`));
    await saveFile(blob, current.file.name);
    setViewerProgress(window.AndroidApp ? 'Tersimpan di folder Download/Album Keluarga.' : 'Selesai diunduh.');
  } catch (e) {
    setViewerProgress('');
    handleError(e, 'Gagal mengunduh');
  } finally {
    btn.disabled = false;
  }
}

async function saveFile(blob, name) {
  if (window.AndroidApp) return saveWithAndroidApp(blob, name); // di dalam APK Android
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function saveWithAndroidApp(blob, name) {
  const fail = () => new Error('Gagal menyimpan ke HP');
  if (!AndroidApp.beginSave(name, blob.type || '')) throw fail();
  const size = 512 * 1024;
  for (let offset = 0; offset < blob.size; offset += size) {
    if (!AndroidApp.writeChunk(await blobToBase64(blob.slice(offset, offset + size)))) throw fail();
  }
  if (!AndroidApp.endSave()) throw fail();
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
  if (!confirm(`Hapus "${f.name}"?\nFile akan masuk ke Sampah Google Drive admin.`)) return;
  try {
    await api('deleteFile', { id: f.id });
    state.files = state.files.filter((x) => x.id !== f.id);
    closeViewer();
    refreshUserFilter();
    renderFiles();
  } catch (e) {
    handleError(e, 'Gagal menghapus');
  }
}

// =====================================================================
// Upload: file dipotong 4 MB lalu dikirim ke server satu per satu
// =====================================================================
async function uploadOne(file, albumId, onProgress) {
  const mimeType = guessMime(file);
  if (!mimeType) throw new Error('Bukan foto atau video');
  if (!file.size) throw new Error('File kosong');

  const { uploadId } = await api('startUpload', { albumId, name: file.name, mimeType, size: file.size });
  onProgress(0);
  for (let offset = 0; offset < file.size; offset += CHUNK) {
    const data = await blobToBase64(file.slice(offset, Math.min(offset + CHUNK, file.size)));
    const res = await api('uploadChunk', { uploadId, offset, data });
    onProgress(Math.round((Math.min(offset + CHUNK, file.size) / file.size) * 100));
    if (res.done) return res.id;
  }
  throw new Error('Upload tidak selesai');
}

async function uploadFiles(fileList) {
  const files = [...fileList];
  if (!files.length || !state.album) return;

  const album = state.album;
  const status = $('uploadStatus');
  status.classList.remove('hidden');
  const setStatus = (t) => { status.textContent = t; };

  state.uploading = true;
  if (window.AndroidApp) AndroidApp.keepAwake(true);
  let ok = 0;
  const failed = [];

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const label = `(${i + 1}/${files.length}) ${f.name}`;
    try {
      await uploadOne(f, album.id, (pct) => setStatus(`Upload ke "${album.name}" ${label} — ${pct}%`));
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
  if (window.AndroidApp) AndroidApp.keepAwake(false);
  setStatus(`Selesai: ${ok} berhasil${failed.length ? `, ${failed.length} gagal` : ''} di "${album.name}".`);
  if (failed.length) alert(failed.join('\n'));
  $('fileInput').value = '';
  if (!state.token) { handleError(new NeedLogin()); return; }
  if (state.album && state.album.id === album.id) await loadFiles(true);
  // Kalau gagal, pesannya tetap tampil beserta alasannya supaya bisa di-screenshot
  if (failed.length) setStatus('Gagal upload: ' + failed.join('; '));
  else setTimeout(() => status.classList.add('hidden'), 8000);
}

// =====================================================================
// Ganti password sendiri
// =====================================================================
function openPassDialog() {
  $('oldPass').value = '';
  $('newPass').value = '';
  $('passMsg').classList.add('hidden');
  $('passDialog').classList.remove('hidden');
  setTimeout(() => $('oldPass').focus(), 50);
}

async function changePassword(e) {
  e.preventDefault();
  const btn = e.submitter;
  if (btn) btn.disabled = true;
  try {
    await api('changePassword', { oldPassword: $('oldPass').value, newPassword: $('newPass').value });
    $('passDialog').classList.add('hidden');
    alert('Password berhasil diganti.');
  } catch (err) {
    if (err.needLogin) return handleError(err);
    $('passMsg').textContent = err.message;
    $('passMsg').classList.remove('hidden');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// =====================================================================
// Kelola akun (khusus admin)
// =====================================================================
async function showMembers() {
  document.title = 'Kelola akun · Album Keluarga';
  showView('membersView');
  $('memberList').innerHTML = '';
  setLoading(true);
  try {
    renderMembers((await api('listUsers')).users || []);
  } catch (e) {
    handleError(e, 'Gagal memuat akun');
  } finally {
    setLoading(false);
  }
}

function renderMembers(users) {
  const list = $('memberList');
  list.innerHTML = '';
  for (const u of users) {
    const li = document.createElement('li');
    li.className = 'member';

    const avatar = document.createElement('div');
    avatar.className = 'member-avatar';
    avatar.textContent = (u.name || u.username).charAt(0).toUpperCase();
    li.appendChild(avatar);

    const info = document.createElement('div');
    info.className = 'member-info';
    const name = document.createElement('div');
    name.className = 'member-name';
    name.textContent = u.name;
    const sub = document.createElement('div');
    sub.className = 'member-sub';
    sub.textContent = `@${u.username} · ${u.role === 'admin' ? 'Admin' : 'Anggota'}`;
    info.appendChild(name);
    info.appendChild(sub);
    li.appendChild(info);

    const actions = document.createElement('div');
    actions.className = 'member-actions';
    const reset = document.createElement('button');
    reset.className = 'ghost small';
    reset.textContent = '🔑 Reset';
    reset.title = 'Ganti password akun ini';
    reset.addEventListener('click', () => resetPassword(u));
    actions.appendChild(reset);

    if (u.username !== state.me.username) {
      const rm = document.createElement('button');
      rm.className = 'ghost small danger-text';
      rm.textContent = 'Hapus';
      rm.addEventListener('click', () => removeMember(u));
      actions.appendChild(rm);
    }
    li.appendChild(actions);
    list.appendChild(li);
  }
}

async function addMember(e) {
  e.preventDefault();
  const btn = e.submitter || $('addMemberForm').querySelector('button[type=submit]');
  const name = $('memberName').value.trim();
  const username = $('memberUser').value.trim().toLowerCase();
  const password = $('memberPass').value;
  const role = $('memberAdmin').checked ? 'admin' : 'member';
  btn.disabled = true;
  try {
    await api('addUser', { name, username, password, role });
    $('addMemberForm').reset();
    renderMembers((await api('listUsers')).users || []);
    alert(`Akun dibuat.\n\nNama: ${name}\nUsername: ${username}\nPassword: ${password}\n\nKirim link aplikasi dan data login ini ke ${name}.`);
  } catch (err) {
    handleError(err, 'Gagal membuat akun');
  } finally {
    btn.disabled = false;
  }
}

async function resetPassword(u) {
  const password = prompt(`Password baru untuk ${u.name} (@${u.username}):`);
  if (password === null) return;
  if (password.length < 4) { alert('Password minimal 4 karakter'); return; }
  try {
    await api('resetPassword', { username: u.username, password });
    alert(`Password ${u.name} sudah diganti.`);
  } catch (err) {
    handleError(err, 'Gagal mengganti password');
  }
}

async function removeMember(u) {
  if (!confirm(`Hapus akun ${u.name} (@${u.username})?\nDia tidak bisa masuk lagi. Foto yang sudah dia upload tetap ada.`)) return;
  try {
    await api('removeUser', { username: u.username });
    renderMembers((await api('listUsers')).users || []);
  } catch (err) {
    handleError(err, 'Gagal menghapus akun');
  }
}

async function shareAppLink() {
  const url = location.origin + location.pathname;
  const text = 'Album Keluarga: buka link ini lalu masuk dengan username & password dari admin.';
  try {
    if (navigator.share) {
      await navigator.share({ title: 'Album Keluarga', text, url });
      return;
    }
    await navigator.clipboard.writeText(url);
    alert('Link disalin:\n' + url);
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    prompt('Salin link ini:', url);
  }
}

boot();
