const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { pipeline } = require('stream');
const zip = require('./zip');

const PORT = process.env.PORT || 3000;
const MAX_UPLOAD = 200 * 1024 * 1024;                          // 200 MB per file
const QUOTA = (+process.env.QUOTA_MB || 1024) * 1024 * 1024;   // storage per account (default 1 GB)
const MIN_PASSWORD = 4;
const USERNAME_RE = /^(?!\.)[\p{L}\p{M}\p{N}_.-]{2,32}$/u;          // becomes a folder name, so no slashes or dots at the start
const FRONT = path.join(__dirname, '../frontend');
const UPLOADS = path.join(__dirname, 'uploads');
const USERS_FILE = path.join(__dirname, 'users.json');
fs.mkdirSync(UPLOADS, { recursive: true });

// ---------- accounts ----------
// Passwords are stored as salted scrypt hashes, never in plain text.
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
}
function checkPassword(pw, stored) {
  const [alg, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'hex');
  const got = crypto.scryptSync(String(pw), salt, want.length);
  return crypto.timingSafeEqual(want, got);
}
function saveUsers() { fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2)); }

const users = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
// Convert any plain-text passwords from an older users.json
if (users.some(u => !String(u.password).startsWith('scrypt$'))) {
  for (const u of users) if (!String(u.password).startsWith('scrypt$')) u.password = hashPassword(u.password);
  saveUsers();
}
function createUser(username, password) {
  const user = { username, password: hashPassword(password), role: 'user', created: new Date().toISOString(), settings: {} };
  users.push(user);
  saveUsers();
  return user;
}

const sessions = new Map(); // session id -> user
const views = new Map();    // secret token -> file path (used by the player)

const TYPES = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4', ogv: 'video/ogg',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac',
  pdf: 'application/pdf', wasm: 'application/wasm', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf'
};
const ext = n => path.extname(n).slice(1).toLowerCase();

function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
const fail = (res, code, msg) => send(res, code, { error: msg });

function sidOf(req) {
  const m = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie || '');
  return m ? m[1] : null;
}
function session(req) {
  const sid = sidOf(req);
  return sid ? sessions.get(sid) || null : null;
}

// Make a file name safe so it can never leave its folder
function safeName(n) {
  n = path.basename(String(n || '').replace(/\\/g, '/')).replace(/[\x00-\x1f<>:"|?*]/g, '_').trim();
  if (!n || n.startsWith('.')) return null;
  const e = path.extname(n).slice(0, 20);
  let base = n.slice(0, n.length - path.extname(n).length);
  while (Buffer.byteLength(base + e) > 200) base = base.slice(0, -1);
  return base + e;
}

function userFile(owner, name) {
  if (!users.some(u => u.username === owner) || safeName(name) !== name) return null;
  const p = path.join(UPLOADS, owner, name);
  return fs.existsSync(p) && fs.statSync(p).isFile() ? p : null;
}

// Total bytes stored by one account
function usedBytes(username) {
  const dir = path.join(UPLOADS, username);
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir).reduce((sum, n) => {
    try { return sum + fs.statSync(path.join(dir, n)).size; } catch { return sum; }
  }, 0);
}

// Send a file with range support (needed for seeking in videos)
function stream(req, res, file, headers) {
  const size = fs.statSync(file).size;
  let start = 0, end = size - 1, code = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2]) && size) {
    if (m[1]) { start = +m[1]; if (m[2]) end = Math.min(+m[2], end); }
    else start = Math.max(0, size - +m[2]);
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    code = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  res.writeHead(code, { ...headers, 'Accept-Ranges': 'bytes', 'Content-Length': size ? end - start + 1 : 0 });
  if (!size || req.method === 'HEAD') return res.end();
  pipeline(fs.createReadStream(file, { start, end }), res, () => {});
}

// Uploaded code runs in a separate "sandbox" and cannot touch the site's login
function viewHeaders(name) {
  const type = TYPES[ext(name)] || 'application/octet-stream';
  const h = { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*',
    'Referrer-Policy': 'no-referrer' };
  if (type !== 'application/pdf') h['Content-Security-Policy'] = 'sandbox allow-scripts allow-forms allow-modals allow-pointer-lock';
  return h;
}

function serveView(req, res, parts) {
  const file = views.get(parts[1]);
  if (!file || !fs.existsSync(file)) return fail(res, 404, 'File not found');
  if (parts[2] === 'raw') return stream(req, res, file, viewHeaders(file));
  if (parts[2] === 'z') { // a file inside a ZIP
    const name = parts.slice(3).join('/');
    const entry = zip.list(file).find(e => e.name === name);
    if (!entry) return fail(res, 404, 'This file is not in the ZIP');
    try { res.writeHead(200, viewHeaders(name)); res.end(zip.extract(file, entry)); }
    catch { res.destroy(); }
    return;
  }
  fail(res, 404, 'Not found');
}

function upload(req, res, user, name) {
  name = safeName(name);
  if (!name) return fail(res, 400, 'Invalid file name');
  const len = +req.headers['content-length'] || 0;
  if (len > MAX_UPLOAD) return fail(res, 413, 'File is over 200 MB');
  const room = QUOTA - usedBytes(user.username);
  if (len > room) return fail(res, 413, 'Storage is full. Delete some files first');

  const dir = path.join(UPLOADS, user.username);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, '.' + crypto.randomBytes(8).toString('hex') + '.part');
  let got = 0, tooBig = false;
  req.on('data', c => {
    got += c.length;
    if (got > MAX_UPLOAD || got > room) { tooBig = true; req.destroy(); }
  });
  pipeline(req, fs.createWriteStream(tmp), err => {
    if (err) {
      fs.rm(tmp, { force: true }, () => {});
      if (!res.destroyed) fail(res, tooBig ? 413 : 500, tooBig ? 'File is too big or storage is full' : 'Upload failed');
      return;
    }
    // If a file with the same name exists, keep both
    const e = path.extname(name), base = name.slice(0, name.length - e.length);
    let final = name;
    for (let i = 2; fs.existsSync(path.join(dir, final)); i++) final = `${base} (${i})${e}`;
    fs.renameSync(tmp, path.join(dir, final));
    send(res, 200, { name: final, owner: user.username });
  });
}

function listFiles(user) {
  const owners = user.role === 'admin' ? users.map(u => u.username) : [user.username];
  return owners.flatMap(owner => {
    const dir = path.join(UPLOADS, owner);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(n => userFile(owner, n)).map(name => {
      const s = fs.statSync(path.join(dir, name));
      return { name, owner, size: s.size, time: s.mtimeMs };
    });
  }).sort((a, b) => b.time - a.time);
}

function body(req, cb) {
  let s = '';
  req.on('data', c => { s += c; if (s.length > 10000) req.destroy(); });
  req.on('end', () => { try { cb(JSON.parse(s)); } catch { cb({}); } });
}

const PAGES = {
  '/': 'index.html', '/index.html': 'index.html', '/styles.css': 'styles.css',
  '/script.js': 'script.js', '/logo.jpg': 'logo.jpg'
};

function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const route = req.method + ' ' + url.pathname;
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);

  if (parts[0] === 'view') return serveView(req, res, parts);

  // Sign in. A new username creates an account automatically.
  if (route === 'POST /api/login') return body(req, b => {
    // A leading @ is optional: "@zed" and "zed" are the same account
    const username = String(b.username || '').trim().replace(/^@+/, '').toLowerCase();
    const password = String(b.password || '');
    if (!USERNAME_RE.test(username)) return fail(res, 400, 'Username must be 2–32 characters: letters (any language), numbers, _ . or -');
    if (password.length < MIN_PASSWORD) return fail(res, 400, `Password must be at least ${MIN_PASSWORD} characters`);

    let user = users.find(u => u.username === username);
    const isNew = !user;
    if (user) {
      if (!checkPassword(password, user.password)) return fail(res, 401, 'Wrong username or password');
    } else {
      user = createUser(username, password);
    }
    const sid = crypto.randomBytes(24).toString('hex');
    sessions.set(sid, user);
    send(res, 200, { username: user.username, role: user.role, isNew }, undefined,
      { 'Set-Cookie': `sid=${sid}; HttpOnly; SameSite=Strict; Path=/` });
  });

  if (url.pathname.startsWith('/api/')) {
    const user = session(req);
    if (!user) return fail(res, 401, 'Please sign in first');
    const q = url.searchParams;
    if (route === 'GET /api/me') return send(res, 200, {
      username: user.username, role: user.role, used: usedBytes(user.username), quota: QUOTA,
      settings: user.settings || {}
    });
    // Each account keeps its own interface settings on the server
    if (route === 'PUT /api/settings') return body(req, b => {
      const s = user.settings || (user.settings = {});
      if (b.theme === 'light' || b.theme === 'dark') s.theme = b.theme;
      if (typeof b.autoplay === 'boolean') s.autoplay = b.autoplay;
      saveUsers();
      return send(res, 200, s);
    });
    if (route === 'POST /api/logout') {
      sessions.delete(sidOf(req));
      return send(res, 200, {});
    }
    if (route === 'GET /api/files') return send(res, 200, listFiles(user));
    if (route === 'PUT /api/upload') return upload(req, res, user, q.get('name'));

    const owner = q.get('owner') || user.username;
    const name = q.get('name');
    if (owner !== user.username && user.role !== 'admin') return fail(res, 403, 'Not allowed');
    const file = userFile(owner, name);
    if (!file) return fail(res, 404, 'File not found');

    if (route === 'GET /api/open') {
      let token = [...views].find(([, f]) => f === file)?.[0];
      if (!token) views.set(token = crypto.randomBytes(16).toString('hex'), file);
      let entries = null;
      if (ext(name) === 'zip') {
        try { entries = zip.list(file).filter(e => !e.name.endsWith('/')).map(e => e.name); } catch { entries = []; }
      }
      return send(res, 200, { token, entries });
    }
    if (route === 'GET /api/download') return stream(req, res, file, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()]/g, escape)}`
    });
    if (route === 'DELETE /api/file') {
      if (owner !== user.username) return fail(res, 403, 'You can only delete your own files');
      fs.unlinkSync(file);
      for (const [t, f] of views) if (f === file) views.delete(t);
      return send(res, 200, {});
    }
    return fail(res, 404, 'Not found');
  }

  const page = PAGES[url.pathname];
  if (!page) return fail(res, 404, 'Not found');
  stream(req, res, path.join(FRONT, page), { 'Content-Type': TYPES[ext(page)] });
}

http.createServer((req, res) => {
  try { handle(req, res); }
  catch (e) { console.error(e); if (!res.headersSent) fail(res, 500, 'Server error'); else res.destroy(); }
}).listen(PORT, () => {
  console.log(`\n  Open on this computer:  http://localhost:${PORT}`);
  Object.values(os.networkInterfaces()).flat()
    .filter(i => i && i.family === 'IPv4' && !i.internal)
    .forEach(i => console.log(`  On your phone (same Wi-Fi):  http://${i.address}:${PORT}`));
});
