const $ = (id) => document.getElementById(id);

const LOOSE_ALBUM = { id: 'root', name: 'Tanpa album' };

const state = {
  me: null,
  albums: [],
  hasLooseFiles: false,
  album: null, // album yang sedang dibuka
  files: [],
  nextPageToken: null,
  loading: false,
  uploading: false,
  filter: { type: 'all', user: '' },
};

// ---------- Helper ----------
async function api(path, opts = {}) {
  const res = await fetch(path, { credentials: 'same-origin', ...opts });
  if (res.status === 401) {
    showLogin();
    throw new Error('Belum login');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

function showLogin() {
  $('app').classList.add('hidden');
  $('login').classList.remove('hidden');
}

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

// ---------- Init & navigasi ----------
// URL: #/ = daftar album, #/album/<id> = isi album (tombol Back di HP ikut berfungsi)
async function init() {
  try {
    state.me = await api('/api/me');
  } catch {
    showLogin();
    return;
  }

  $('login').classList.add('hidden');
  $('app').classList.remove('hidden');
  $('myName').textContent = state.me.name || state.me.email;
  if (state.me.picture) $('avatar').src = state.me.picture;

  $('newAlbumBtn').addEventListener('click', createAlbum);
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

  route();
}

async function route() {
  closeViewer();
  const m = location.hash.match(/^#\/album\/([\w-]+)/);
  if (m) {
    await openAlbum(m[1]);
  } else {
    await showAlbums();
  }
}

async function logout() {
  await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
  location.hash = '';
  location.reload();
}

// ---------- Daftar album ----------
async function loadAlbums() {
  const data = await api('/api/albums');
  state.albums = data.albums;
  state.hasLooseFiles = data.hasLooseFiles;
}

async function showAlbums() {
  state.album = null;
  $('albumView').classList.add('hidden');
  $('albumsView').classList.remove('hidden');
  setLoading(true);
  try {
    await loadAlbums();
    renderAlbums();
  } catch (e) {
    if (e.message !== 'Belum login') alert('Gagal memuat album: ' + e.message);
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
      : [formatDate(a.createdTime, false), a.createdByName].filter(Boolean).join(' · ');
    card.appendChild(meta);

    grid.appendChild(card);
  }

  $('albumsEmpty').classList.toggle('hidden', list.length > 0);
}

async function createAlbum() {
  const name = (prompt('Nama album / dokumentasi?\nContoh: Liburan Bali Des 2026') || '').trim();
  if (!name) return;
  try {
    const album = await api('/api/albums', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    state.albums.unshift(album);
    location.hash = `#/album/${encodeURIComponent(album.id)}`;
  } catch (e) {
    if (e.message !== 'Belum login') alert('Gagal membuat album: ' + e.message);
  }
}

// ---------- Isi album ----------
async function openAlbum(albumId) {
  $('albumsView').classList.add('hidden');
  $('albumView').classList.remove('hidden');

  let album = albumId === 'root' ? LOOSE_ALBUM : state.albums.find((a) => a.id === albumId);
  if (!album) {
    try {
      await loadAlbums();
    } catch { /* ditangani di loadFiles */ }
    album = state.albums.find((a) => a.id === albumId) || { id: albumId, name: 'Album' };
  }

  state.album = album;
  state.filter = { type: 'all', user: '' };
  $('typeFilter').value = 'all';
  $('albumTitle').textContent = album.name;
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
    const params = new URLSearchParams({ album: albumId });
    if (state.nextPageToken) params.set('pageToken', state.nextPageToken);
    const data = await api('/api/files?' + params);
    if (!state.album || state.album.id !== albumId) return; // pengguna sudah pindah album
    state.files.push(...data.files);
    state.nextPageToken = data.nextPageToken;
  } catch (e) {
    if (e.message !== 'Belum login') {
      alert('Gagal memuat: ' + e.message);
      if (/tidak ditemukan/i.test(e.message)) location.hash = '#/';
    }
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
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = '🎬 Video';
      tile.appendChild(badge);
    }

    const img = document.createElement('img');
    img.loading = 'lazy';
    img.alt = '';
    img.src = `/api/files/${encodeURIComponent(f.id)}/thumb`;
    img.onerror = () => { img.style.display = 'none'; };
    tile.appendChild(img);

    const cap = document.createElement('span');
    cap.className = 'caption';
    cap.textContent = f.uploadedByName || '';
    tile.appendChild(cap);

    grid.appendChild(tile);
  }

  $('empty').classList.toggle('hidden', items.length > 0 || state.loading);
}

// ---------- Viewer ----------
function openViewer(f) {
  const body = $('viewerBody');
  body.innerHTML = '';
  const src = `/api/files/${encodeURIComponent(f.id)}/content`;

  if (f.isVideo) {
    const v = document.createElement('video');
    v.controls = true;
    v.playsInline = true;
    v.preload = 'metadata';
    v.src = src;
    body.appendChild(v);
  } else {
    const img = document.createElement('img');
    img.alt = f.name;
    img.src = src;
    body.appendChild(img);
  }

  const parts = [f.name, formatDate(f.createdTime), formatSize(f.size), `oleh ${f.uploadedByName || '-'}`];
  $('viewerInfo').textContent = parts.filter(Boolean).join(' · ');
  $('downloadBtn').href = `${src}?download=1`;
  $('deleteBtn').classList.toggle('hidden', f.uploadedBy !== state.me.email);
  $('deleteBtn').onclick = () => deleteFile(f);
  $('viewer').classList.remove('hidden');
}

function closeViewer() {
  const v = $('viewerBody').querySelector('video');
  if (v) v.pause();
  $('viewerBody').innerHTML = '';
  $('viewer').classList.add('hidden');
}

async function deleteFile(f) {
  if (!confirm(`Hapus "${f.name}"?\nFile akan masuk ke Trash Google Drive.`)) return;
  try {
    await api(`/api/files/${encodeURIComponent(f.id)}`, { method: 'DELETE' });
    state.files = state.files.filter((x) => x.id !== f.id);
    closeViewer();
    refreshUserFilter();
    renderFiles();
  } catch (e) {
    alert(e.message);
  }
}

// ---------- Upload ----------
function uploadOne(file, albumId, onProgress) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append('files', file, file.name);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/upload?album=${encodeURIComponent(albumId)}`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* abaikan */ }
      const result = data.results && data.results[0];
      if (xhr.status >= 200 && xhr.status < 300 && result && result.ok) return resolve();
      if (xhr.status === 401) showLogin();
      reject(new Error(data.error || (result && result.error) || `Gagal (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Koneksi terputus'));
    xhr.send(fd);
  });
}

async function uploadFiles(fileList) {
  const files = [...fileList];
  if (!files.length || !state.album) return;

  const album = state.album;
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
      await uploadOne(f, album.id, (pct) => {
        setStatus(pct < 100
          ? `Upload ke "${album.name}" ${label} — ${pct}%`
          : `Upload ke "${album.name}" ${label} — menyimpan ke Drive...`);
      });
      ok++;
    } catch (e) {
      failed.push(`${f.name}: ${e.message}`);
    }
  }

  state.uploading = false;
  setStatus(`Selesai: ${ok} berhasil${failed.length ? `, ${failed.length} gagal` : ''} di "${album.name}".`);
  if (failed.length) alert(failed.join('\n'));

  $('fileInput').value = '';
  if (state.album && state.album.id === album.id) await loadFiles(true);
  setTimeout(() => status.classList.add('hidden'), 6000);
}

init();
