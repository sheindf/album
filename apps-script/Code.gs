/**
 * Album Keluarga — backend Google Apps Script.
 *
 * Skrip ini berjalan atas nama pemilik Google Drive (saifuladzie01) dan menjadi
 * "server" gratis untuk website di GitHub Pages. Anggota keluarga login dengan
 * username + password yang dibuat admin; mereka tidak perlu akun Google.
 *
 * Deploy: Deploy → New deployment → Web app
 *   Execute as: Me      Who has access: Anyone
 */

// ID folder "Album Keluarga" di Google Drive
var FOLDER_ID = '1LW-iVXk9-8t7TWov46hf87f6rEPjUAOC';

// Akun admin pertama yang dibuat otomatis (ganti password setelah login!)
var DEFAULT_ADMIN = { username: 'admin', password: 'admin', name: 'Admin' };

var DRIVE = 'https://www.googleapis.com/drive/v3';
var UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
var FOLDER_MIME = 'application/vnd.google-apps.folder';
var MEDIA_Q = "(mimeType contains 'image/' or mimeType contains 'video/')";
var SESSION_DAYS = 30;
var HASH_ROUNDS = 100;
var MAX_CHUNK = 8 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Pintu masuk
// ---------------------------------------------------------------------------
function doGet() {
  return json_({ ok: true, app: 'Album Keluarga API' });
}

function doPost(e) {
  var out;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var action = String(req.action || '');
    if (action === 'login') {
      out = login_(req);
    } else {
      var user = auth_(req.token);
      var fn = ACTIONS[action];
      if (!fn) throw new Error('Aksi tidak dikenal');
      out = fn(req, user);
    }
    out = out || {};
    out.ok = true;
  } catch (err) {
    out = { ok: false, error: String(err && err.message || err), needLogin: !!(err && err.needLogin) };
  }
  return json_(out);
}

var ACTIONS = {
  me: function (req, user) { return { user: publicUser_(user) }; },
  logout: logout_,
  changePassword: changePassword_,
  listAlbums: listAlbums_,
  createAlbum: createAlbum_,
  renameAlbum: renameAlbum_,
  deleteAlbum: deleteAlbum_,
  listFiles: listFiles_,
  thumbs: thumbs_,
  download: download_,
  startUpload: startUpload_,
  uploadChunk: uploadChunk_,
  deleteFile: deleteFile_,
  listUsers: listUsers_,
  addUser: addUser_,
  removeUser: removeUser_,
  resetPassword: resetPassword_,
};

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function fail_(msg) { throw new Error(msg); }

// ---------------------------------------------------------------------------
// Akun & sesi
// ---------------------------------------------------------------------------
function props_() { return PropertiesService.getScriptProperties(); }

function loadUsers_() {
  var raw = props_().getProperty('users');
  if (raw) return JSON.parse(raw);
  // Pertama kali: buat akun admin bawaan
  var users = {};
  users[DEFAULT_ADMIN.username] = makeUser_(DEFAULT_ADMIN.username, DEFAULT_ADMIN.name, DEFAULT_ADMIN.password, 'admin');
  saveUsers_(users);
  return users;
}

function saveUsers_(users) { props_().setProperty('users', JSON.stringify(users)); }

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function makeUser_(username, name, password, role) {
  var salt = Utilities.getUuid();
  return { username: username, name: name, role: role, salt: salt, hash: hash_(salt, password), created: new Date().toISOString() };
}

function hash_(salt, password) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + password, Utilities.Charset.UTF_8);
  for (var i = 1; i < HASH_ROUNDS; i++) {
    bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes.concat(Utilities.newBlob(salt).getBytes()));
  }
  return Utilities.base64Encode(bytes);
}

function cleanUsername_(u) {
  u = String(u || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,30}$/.test(u)) fail_('Username 3–30 karakter: huruf kecil, angka, titik, - atau _');
  return u;
}

function checkPassword_(p) {
  p = String(p || '');
  if (p.length < 4) fail_('Password minimal 4 karakter');
  if (p.length > 100) fail_('Password terlalu panjang');
  return p;
}

function publicUser_(u) { return { username: u.username, name: u.name, role: u.role }; }

function login_(req) {
  var username = String(req.username || '').trim().toLowerCase();
  var password = String(req.password || '');
  var cache = CacheService.getScriptCache();
  var failKey = 'fail:' + username;
  var fails = Number(cache.get(failKey) || 0);
  if (fails >= 8) fail_('Terlalu banyak percobaan gagal. Coba lagi 15 menit lagi.');

  var users = withLock_(loadUsers_);
  var u = users[username];
  if (!u || hash_(u.salt, password) !== u.hash) {
    cache.put(failKey, String(fails + 1), 900);
    fail_('Username atau password salah');
  }
  cache.remove(failKey);

  var token = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
  props_().setProperty('sess:' + token, JSON.stringify({ u: username, exp: Date.now() + SESSION_DAYS * 864e5 }));
  if (Math.random() < 0.1) cleanupSessions_();
  return { token: token, user: publicUser_(u) };
}

function auth_(token) {
  var err = new Error('Sesi login berakhir, silakan masuk lagi');
  err.needLogin = true;
  if (!token || !/^[a-z0-9-]{40,100}$/i.test(String(token))) throw err;
  var raw = props_().getProperty('sess:' + token);
  if (!raw) throw err;
  var s = JSON.parse(raw);
  var u = loadUsers_()[s.u];
  if (!u || s.exp < Date.now()) {
    props_().deleteProperty('sess:' + token);
    throw err;
  }
  u.token = token;
  return u;
}

function logout_(req, user) {
  props_().deleteProperty('sess:' + user.token);
  return {};
}

function cleanupSessions_() {
  var all = props_().getProperties();
  var users = loadUsers_();
  for (var k in all) {
    if (k.indexOf('sess:') !== 0) continue;
    try {
      var s = JSON.parse(all[k]);
      if (s.exp < Date.now() || !users[s.u]) props_().deleteProperty(k);
    } catch (e) { props_().deleteProperty(k); }
  }
}

function dropSessionsOf_(username) {
  var all = props_().getProperties();
  for (var k in all) {
    if (k.indexOf('sess:') !== 0) continue;
    try { if (JSON.parse(all[k]).u === username) props_().deleteProperty(k); } catch (e) { /* abaikan */ }
  }
}

function changePassword_(req, user) {
  var newPass = checkPassword_(req.newPassword);
  return withLock_(function () {
    var users = loadUsers_();
    var u = users[user.username];
    if (hash_(u.salt, String(req.oldPassword || '')) !== u.hash) fail_('Password lama salah');
    users[user.username] = makeUser_(u.username, u.name, newPass, u.role);
    users[user.username].created = u.created;
    saveUsers_(users);
    return {};
  });
}

function requireAdmin_(user) {
  if (user.role !== 'admin') fail_('Hanya admin yang boleh melakukan ini');
}

function listUsers_(req, user) {
  requireAdmin_(user);
  var users = loadUsers_();
  var list = Object.keys(users).map(function (k) { return publicUser_(users[k]); });
  list.sort(function (a, b) { return (a.role === 'admin' ? 0 : 1) - (b.role === 'admin' ? 0 : 1) || a.name.localeCompare(b.name); });
  return { users: list };
}

function addUser_(req, user) {
  requireAdmin_(user);
  var username = cleanUsername_(req.username);
  var name = String(req.name || '').trim().replace(/\s+/g, ' ').slice(0, 40) || username;
  var password = checkPassword_(req.password);
  var role = req.role === 'admin' ? 'admin' : 'member';
  return withLock_(function () {
    var users = loadUsers_();
    if (users[username]) fail_('Username "' + username + '" sudah dipakai');
    if (Object.keys(users).length >= 50) fail_('Maksimal 50 akun');
    users[username] = makeUser_(username, name, password, role);
    saveUsers_(users);
    return { user: publicUser_(users[username]) };
  });
}

function removeUser_(req, user) {
  requireAdmin_(user);
  var username = String(req.username || '').toLowerCase();
  if (username === user.username) fail_('Tidak bisa menghapus akun sendiri');
  withLock_(function () {
    var users = loadUsers_();
    if (!users[username]) fail_('Akun tidak ditemukan');
    delete users[username];
    saveUsers_(users);
  });
  dropSessionsOf_(username);
  return {};
}

function resetPassword_(req, user) {
  requireAdmin_(user);
  var username = String(req.username || '').toLowerCase();
  var password = checkPassword_(req.password);
  withLock_(function () {
    var users = loadUsers_();
    var u = users[username];
    if (!u) fail_('Akun tidak ditemukan');
    users[username] = makeUser_(u.username, u.name, password, u.role);
    users[username].created = u.created;
    saveUsers_(users);
  });
  if (username !== user.username) dropSessionsOf_(username);
  return {};
}

// ---------------------------------------------------------------------------
// Google Drive (REST v3 dengan izin pemilik skrip)
// ---------------------------------------------------------------------------
function token_() { return ScriptApp.getOAuthToken(); }

function drive_(method, url, body, extraHeaders) {
  var opts = {
    method: method,
    headers: Object.assign({ Authorization: 'Bearer ' + token_() }, extraHeaders || {}),
    muteHttpExceptions: true,
    followRedirects: false,
  };
  if (body !== undefined) {
    opts.contentType = 'application/json';
    opts.payload = JSON.stringify(body);
  }
  var res = UrlFetchApp.fetch(url, opts);
  var code = res.getResponseCode();
  if (code >= 400) {
    var msg = '';
    try { msg = JSON.parse(res.getContentText()).error.message; } catch (e) { /* abaikan */ }
    var err = new Error(code === 404 ? 'Tidak ditemukan' : (msg || ('Drive error ' + code)));
    err.status = code;
    throw err;
  }
  return res;
}

function driveJson_(method, url, body) {
  var text = drive_(method, url, body).getContentText();
  return text ? JSON.parse(text) : {};
}

function qs_(params) {
  return Object.keys(params).filter(function (k) { return params[k] !== undefined && params[k] !== null && params[k] !== ''; })
    .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); }).join('&');
}

function cleanId_(id) {
  id = String(id || '');
  if (!/^[\w-]{10,100}$/.test(id)) fail_('ID tidak valid');
  return id;
}

var MAX_DEPTH = 10; // folder di dalam folder

// Telusuri induk sampai folder Album Keluarga. Hasil: daftar folder dari atas ke induk langsung, atau null
function ancestors_(parents) {
  var chain = [];
  var next = parents || [];
  for (var depth = 0; depth <= MAX_DEPTH && next.length; depth++) {
    if (next.indexOf(FOLDER_ID) >= 0) return chain;
    var p = driveJson_('get', DRIVE + '/files/' + next[0] + '?fields=id,name,parents,trashed,appProperties');
    if (p.trashed) return null;
    chain.unshift({ id: p.id, name: p.name, createdBy: (p.appProperties || {}).createdBy || '' });
    next = p.parents || [];
  }
  return null;
}

// Pastikan file/folder berada di dalam folder Album Keluarga
function getInFolder_(id, fields) {
  id = cleanId_(id);
  var f = driveJson_('get', DRIVE + '/files/' + id + '?' + qs_({ fields: 'id,trashed,parents,' + fields }));
  if (f.trashed) fail_('Tidak ditemukan');
  f.ancestors = ancestors_(f.parents);
  if (!f.ancestors) fail_('Tidak ditemukan');
  return f;
}

function albumParent_(albumId) {
  if (albumId === 'root') return FOLDER_ID;
  var f = getInFolder_(albumId, 'mimeType');
  if (f.mimeType !== FOLDER_MIME) fail_('Album tidak ditemukan');
  return f.id;
}

function cleanAlbumName_(name) {
  name = String(name || '').trim().replace(/\s+/g, ' ');
  if (!name) fail_('Nama album kosong');
  if (name.length > 100) fail_('Nama album maksimal 100 karakter');
  return name;
}

// Daftar folder di dalam parentId (kosong = halaman utama)
function listAlbums_(req) {
  var parentId = FOLDER_ID;
  var path = [];
  if (req.parentId && req.parentId !== 'root') {
    var here = getInFolder_(req.parentId, 'name,mimeType,appProperties');
    if (here.mimeType !== FOLDER_MIME) fail_('Album tidak ditemukan');
    parentId = here.id;
    path = here.ancestors.concat([{ id: here.id, name: here.name, createdBy: (here.appProperties || {}).createdBy || '' }]);
  }
  var albums = [];
  var pageToken;
  do {
    var data = driveJson_('get', DRIVE + '/files?' + qs_({
      q: "'" + parentId + "' in parents and trashed = false and mimeType = '" + FOLDER_MIME + "'",
      fields: 'nextPageToken, files(id, name, createdTime, appProperties)',
      orderBy: 'createdTime desc',
      pageSize: 200,
      pageToken: pageToken,
    }));
    (data.files || []).forEach(function (f) {
      var p = f.appProperties || {};
      albums.push({ id: f.id, name: f.name, createdTime: f.createdTime, createdBy: p.createdBy || '' });
    });
    pageToken = data.nextPageToken;
  } while (pageToken);

  var hasLoose = false;
  if (parentId === FOLDER_ID) {
    var loose = driveJson_('get', DRIVE + '/files?' + qs_({
      q: "'" + FOLDER_ID + "' in parents and trashed = false and " + MEDIA_Q,
      fields: 'files(id)',
      pageSize: 1,
    }));
    hasLoose = (loose.files || []).length > 0;
  }
  return { albums: albums, hasLoose: hasLoose, path: path };
}

function createAlbum_(req, user) {
  var name = cleanAlbumName_(req.name);
  var parentId = FOLDER_ID;
  if (req.parentId && req.parentId !== 'root') {
    var parent = getInFolder_(req.parentId, 'mimeType');
    if (parent.mimeType !== FOLDER_MIME) fail_('Album tidak ditemukan');
    if (parent.ancestors.length >= MAX_DEPTH - 1) fail_('Folder sudah terlalu dalam');
    parentId = parent.id;
  }
  var f = driveJson_('post', DRIVE + '/files?fields=id,name,createdTime', {
    name: name,
    mimeType: FOLDER_MIME,
    parents: [parentId],
    appProperties: { createdBy: user.username },
  });
  return { album: { id: f.id, name: f.name, createdTime: f.createdTime, createdBy: user.username } };
}

function renameAlbum_(req) {
  var name = cleanAlbumName_(req.name);
  var f = getInFolder_(req.id, 'mimeType');
  if (f.mimeType !== FOLDER_MIME) fail_('Album tidak ditemukan');
  var out = driveJson_('patch', DRIVE + '/files/' + f.id + '?fields=id,name', { name: name });
  return { album: { id: out.id, name: out.name } };
}

function deleteAlbum_(req, user) {
  var f = getInFolder_(req.id, 'mimeType,appProperties');
  if (f.mimeType !== FOLDER_MIME) fail_('Album tidak ditemukan');
  var by = (f.appProperties || {}).createdBy || '';
  if (user.role !== 'admin' && by !== user.username) fail_('Hanya admin atau pembuat album yang bisa menghapusnya');
  driveJson_('patch', DRIVE + '/files/' + f.id + '?fields=id', { trashed: true });
  return {};
}

// Waktu pengambilan foto dari data kamera (EXIF): "2026:12:22 16:27:16" -> "2026-12-22T16:27:16"
function takenAt_(f) {
  var t = (f.imageMediaMetadata && f.imageMediaMetadata.time) || '';
  var m = String(t).match(/^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  return m && m[1] > '1990' ? m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + m[6] : '';
}

function listFiles_(req) {
  var parent = albumParent_(String(req.albumId || ''));
  var data = driveJson_('get', DRIVE + '/files?' + qs_({
    q: "'" + parent + "' in parents and trashed = false and " + MEDIA_Q,
    fields: 'nextPageToken, files(id, name, mimeType, size, createdTime, appProperties, thumbnailLink, imageMediaMetadata(time))',
    orderBy: 'createdTime desc',
    pageSize: 60,
    pageToken: req.pageToken || undefined,
  }));
  var cache = CacheService.getScriptCache();
  var links = {};
  var files = (data.files || []).map(function (f) {
    var p = f.appProperties || {};
    if (f.thumbnailLink) links['th:' + f.id] = f.thumbnailLink;
    return {
      id: f.id, name: f.name, mimeType: f.mimeType, size: Number(f.size || 0), createdTime: f.createdTime,
      uploadedBy: p.uploadedBy || '', uploadedByName: p.uploadedByName || p.uploadedBy || '',
      hasThumb: !!f.thumbnailLink,
      takenAt: takenAt_(f),
    };
  });
  if (Object.keys(links).length) cache.putAll(links, 3 * 3600);
  return { files: files, nextPageToken: data.nextPageToken || null };
}

// Thumbnail diambil oleh server lalu dikirim sebagai data URL (file tetap privat)
function thumbs_(req) {
  var ids = (req.ids || []).slice(0, 30).map(cleanId_);
  var size = Math.max(100, Math.min(1600, Number(req.size) || 400));
  var cache = CacheService.getScriptCache();
  var links = cache.getAll(ids.map(function (id) { return 'th:' + id; }));
  var missing = ids.filter(function (id) { return !links['th:' + id]; });
  missing.forEach(function (id) {
    try {
      var f = getInFolder_(id, 'thumbnailLink');
      if (f.thumbnailLink) { links['th:' + id] = f.thumbnailLink; cache.put('th:' + id, f.thumbnailLink, 3 * 3600); }
    } catch (e) { /* lewati */ }
  });
  var want = ids.filter(function (id) { return links['th:' + id]; });
  var auth = 'Bearer ' + token_();
  var reqs = want.map(function (id) {
    return {
      url: links['th:' + id].replace(/=s\d+$/, '') + '=s' + size,
      headers: { Authorization: auth },
      muteHttpExceptions: true,
    };
  });
  var out = {};
  var res = reqs.length ? UrlFetchApp.fetchAll(reqs) : [];
  res.forEach(function (r, i) {
    if (r.getResponseCode() !== 200) return;
    var blob = r.getBlob();
    out[want[i]] = 'data:' + (blob.getContentType() || 'image/jpeg') + ';base64,' + Utilities.base64Encode(blob.getBytes());
  });
  return { thumbs: out };
}

// Unduh sebagian isi file (dipotong-potong supaya file besar tetap bisa)
function download_(req) {
  var id = cleanId_(req.id);
  var offset = Math.max(0, Number(req.offset) || 0);
  var length = Math.max(1, Math.min(MAX_CHUNK, Number(req.length) || 4 * 1024 * 1024));
  if (offset === 0 || req.check) getInFolder_(id, 'id');
  var res = drive_('get', DRIVE + '/files/' + id + '?alt=media', undefined, { Range: 'bytes=' + offset + '-' + (offset + length - 1) });
  var total = 0;
  var cr = res.getHeaders()['Content-Range'] || res.getHeaders()['content-range'] || '';
  var m = String(cr).match(/\/(\d+)$/);
  var bytes = res.getContent();
  if (m) total = Number(m[1]);
  else total = offset + bytes.length;
  return { data: Utilities.base64Encode(bytes), total: total, contentType: res.getHeaders()['Content-Type'] || '' };
}

function startUpload_(req, user) {
  var parent = albumParent_(String(req.albumId || ''));
  var name = String(req.name || 'file').slice(0, 200);
  var mime = String(req.mimeType || '');
  if (!/^(image|video)\//.test(mime)) fail_('Bukan foto atau video');
  var size = Number(req.size) || 0;
  if (size <= 0) fail_('File kosong');
  var res = drive_('post', UPLOAD + '/files?uploadType=resumable&fields=id', {
    name: name,
    parents: [parent],
    appProperties: { uploadedBy: user.username, uploadedByName: String(user.name || '').slice(0, 40) },
  }, { 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(size) });
  var location = res.getHeaders()['Location'] || res.getHeaders()['location'];
  if (!location) fail_('Gagal memulai upload');
  var uploadId = Utilities.getUuid();
  CacheService.getScriptCache().put('up:' + uploadId, JSON.stringify({ url: location, size: size, mime: mime, u: user.username }), 6 * 3600);
  return { uploadId: uploadId };
}

function uploadChunk_(req, user) {
  var info = JSON.parse(CacheService.getScriptCache().get('up:' + String(req.uploadId || '')) || 'null');
  if (!info || info.u !== user.username) fail_('Sesi upload tidak ditemukan, ulangi upload');
  var bytes = Utilities.base64Decode(String(req.data || ''));
  var offset = Number(req.offset) || 0;
  var end = offset + bytes.length - 1;
  if (!bytes.length || end >= info.size) fail_('Potongan file tidak valid');
  var res = UrlFetchApp.fetch(info.url, {
    method: 'put',
    contentType: info.mime,
    payload: bytes,
    headers: { 'Content-Range': 'bytes ' + offset + '-' + end + '/' + info.size },
    muteHttpExceptions: true,
    followRedirects: false,
  });
  var code = res.getResponseCode();
  if (code === 200 || code === 201) {
    CacheService.getScriptCache().remove('up:' + req.uploadId);
    return { done: true, id: JSON.parse(res.getContentText()).id };
  }
  if (code === 308) return { done: false };
  fail_('Upload gagal (' + code + ')');
}

function deleteFile_(req, user) {
  var f = getInFolder_(req.id, 'appProperties');
  var by = (f.appProperties || {}).uploadedBy || '';
  if (user.role !== 'admin' && by !== user.username) fail_('Hanya admin atau pengunggah yang bisa menghapus file ini');
  driveJson_('patch', DRIVE + '/files/' + f.id + '?fields=id', { trashed: true });
  return {};
}

// Jalankan sekali dari editor untuk memberi izin Google Drive ke skrip ini
function setup() {
  var folder = DriveApp.getFolderById(FOLDER_ID);
  loadUsers_();
  Logger.log('OK: folder "' + folder.getName() + '" bisa diakses. Akun admin siap.');
}
