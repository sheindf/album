const $ = (id) => document.getElementById(id);

const state = {
  me: null,
  files: [],
  nextPageToken: null,
  loading: false,
  filter: { type: 'all', user: '' },
  current: null,
};

// ---------- Helper API ----------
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

function formatDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
}

function formatSize(bytes) {
  if (!bytes) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${units[i]}`;
}

// ---------- Init ----------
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

  $('fileInput').addEventListener('change', (e) => uploadFiles(e.target.files));
  $('typeFilter').addEventListener('change', (e) => { state.filter.type = e.target.value; renderAll(); });
  $('userFilter').addEventListener('change', (e) => { state.filter.user = e.target.value; renderAll(); });
  $('loadMore').addEventListener('click', () => loadFiles(false));
  $('logout').addEventListener('click', logout);
  $('closeViewer').addEventListener('click', closeViewer);
  $('viewer').addEventListener('click', (e) => { if (e.target.id === 'viewerBody') closeViewer(); });

  loadFiles(true);
}

async function logout() {
  await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
  location.reload();
}

// ---------- Memuat daftar ----------
async function loadFiles(reset) {
  if (state.loading) return;
  state.loading = true;
  $('loadMore').disabled = true;

  if (reset) {
    state.files = [];
    state.nextPageToken = null;
  }

  try {
    const qs = state.nextPageToken ? `?pageToken=${encodeURIComponent(state.nextPageToken)}` : '';
    const data = await api('/api/files' + qs);
    state.files.push(...data.files);
    state.nextPageToken = data.nextPageToken;
    refreshUserFilter();
    renderAll();
  } catch (e) {
    if (e.message !== 'Belum login') alert('Gagal memuat: ' + e.message);
  } finally {
    state.loading = false;
    $('loadMore').disabled = false;
    $('loadMore').classList.toggle('hidden', !state.nextPageToken);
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
  select.value = current;
}

function renderAll() {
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
    cap.textContent = `${f.uploadedByName || ''}`;
    tile.appendChild(cap);

    grid.appendChild(tile);
  }

  $('empty').classList.toggle('hidden', items.length > 0 || state.loading);
}

// ---------- Viewer ----------
function openViewer(f) {
  state.current = f;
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
  state.current = null;
}

async function deleteFile(f) {
  if (!confirm(`Hapus "${f.name}"?\nFile akan masuk ke Trash Google Drive.`)) return;
  try {
    await api(`/api/files/${encodeURIComponent(f.id)}`, { method: 'DELETE' });
    state.files = state.files.filter((x) => x.id !== f.id);
    closeViewer();
    refreshUserFilter();
    renderAll();
  } catch (e) {
    alert(e.message);
  }
}

// ---------- Upload ----------
function uploadOne(file, onProgress) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append('files', file, file.name);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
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
  if (!files.length) return;

  const status = $('uploadStatus');
  status.classList.remove('hidden');
  const setStatus = (t) => { status.textContent = t; };

  let ok = 0;
  const failed = [];

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const label = `(${i + 1}/${files.length}) ${f.name}`;
    try {
      await uploadOne(f, (pct) => {
        setStatus(pct < 100 ? `${label} — ${pct}%` : `${label} — menyimpan ke Drive...`);
      });
      ok++;
    } catch (e) {
      failed.push(`${f.name}: ${e.message}`);
    }
  }

  setStatus(`Selesai: ${ok} berhasil${failed.length ? `, ${failed.length} gagal` : ''}. Jangan tutup halaman saat upload.`);
  if (failed.length) alert(failed.join('\n'));

  $('fileInput').value = '';
  await loadFiles(true);
  setTimeout(() => status.classList.add('hidden'), 6000);
}

init();
