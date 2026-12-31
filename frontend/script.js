const $ = id => document.getElementById(id);
const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v0.26.4/full/';

const KINDS = {
  image: ['🖼️', 'Images', 'png jpg jpeg gif webp svg bmp ico avif'],
  video: ['🎬', 'Videos', 'mp4 webm mov m4v ogv mkv 3gp avi'],
  audio: ['🎵', 'Audio', 'mp3 wav ogg m4a aac flac'],
  web: ['🌐', 'Web', 'html htm zip'],
  code: ['💻', 'Code', 'js mjs py'],
  doc: ['📄', 'Text', 'pdf txt md json csv css java c cpp h php xml yml yaml log sh sql ts kt go rs rb ini'],
  other: ['📦', 'Other', '']
};
const ext = n => n.includes('.') ? n.split('.').pop().toLowerCase() : '';
const kind = n => Object.keys(KINDS).find(k => KINDS[k][2].split(' ').includes(ext(n))) || 'other';
const sizeText = b => b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(1) + ' KB' : (b / 1048576).toFixed(1) + ' MB';
const query = f => `owner=${encodeURIComponent(f.owner)}&name=${encodeURIComponent(f.name)}`;
const same = (a, b) => a && b && a.owner === b.owner && a.name === b.name;

let me = null, files = [], current = null, filter = 'all', run = 0;
const settings = () => (me && me.settings) || {};

function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => $('toast').classList.remove('show'), 2500);
}
async function api(url, options) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && me) showLogin();
  if (!res.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}

// ---------- sign in ----------
function showLogin() { stop(); me = null; current = null; $('app').hidden = true; $('login').hidden = false; }
async function showApp(user) {
  me = user;
  $('login').hidden = true; $('app').hidden = false;
  $('who').textContent = '👤 @' + me.username;
  message('🎞️', 'Upload a file or pick one from the list');
  $('title').textContent = 'No file selected';
  await refresh();
}
$('loginForm').onsubmit = async e => {
  e.preventDefault();
  $('loginError').textContent = '';
  try {
    const user = await api('/api/login', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target))) });
    e.target.reset();
    await showApp(user);
    if (user.isNew) toast(`Account created. Welcome, ${user.username}!`);
  } catch (err) { $('loginError').textContent = err.message; }
};
$('logout').onclick = async () => { await api('/api/logout', { method: 'POST' }).catch(() => {}); showLogin(); };

// ---------- theme and autoplay (saved per account on the server) ----------
document.documentElement.dataset.theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
function applySettings() {
  const s = settings();
  if (s.theme) document.documentElement.dataset.theme = s.theme;
  $('auto').checked = s.autoplay !== false;
}
async function saveSetting(change) {
  me.settings = { ...settings(), ...change };
  await api('/api/settings', { method: 'PUT', body: JSON.stringify(change) }).catch(() => {});
}
$('theme').onclick = () => {
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  saveSetting({ theme: t });
};
$('auto').onchange = () => saveSetting({ autoplay: $('auto').checked });

// ---------- file list ----------
async function refresh() {
  const [info, list] = await Promise.all([api('/api/me'), api('/api/files')]);
  me = info; files = list;
  applySettings();
  $('storage').textContent = `Storage: ${sizeText(info.used)} of ${sizeText(info.quota)} used`;
  render();
}
function shown() {
  const q = $('search').value.toLowerCase();
  return files.filter(f => (filter === 'all' || kind(f.name) === filter) && f.name.toLowerCase().includes(q));
}
function render() {
  $('filters').replaceChildren(...[['all', 'All'], ...Object.entries(KINDS).map(([k, v]) => [k, v[1]])].map(([k, label]) =>
    el('button', { textContent: label, className: k === filter ? 'on' : '', onclick: () => { filter = k; render(); } })));
  const items = shown().map(f => {
    const btn = (text, title, cls, fn) => el('button', { textContent: text, title, className: cls,
      onclick: e => { e.stopPropagation(); fn(); } });
    const li = el('li', { className: same(f, current) ? 'on' : '', onclick: () => open(f, $('auto').checked) },
      el('span', { className: 'icon', textContent: KINDS[kind(f.name)][0] }),
      el('div', { className: 'info' },
        el('div', { className: 'name', textContent: f.name, title: f.name }),
        el('div', { className: 'muted', textContent: sizeText(f.size) + (me.role === 'admin' ? ' • ' + f.owner : '') })),
      btn('▶', 'Play', 'play', () => open(f, true)));
    if (f.owner === me.username) li.append(btn('🗑', 'Delete', '', () => remove(f)));
    return li;
  });
  $('list').replaceChildren(...(items.length ? items : [el('li', { className: 'empty', textContent: 'No files yet' })]));
}
$('search').oninput = render;

async function remove(f) {
  if (!confirm(`Delete "${f.name}"?`)) return;
  try {
    await api('/api/file?' + query(f), { method: 'DELETE' });
    if (same(f, current)) { stop(); current = null; $('title').textContent = 'No file selected'; $('player').classList.remove('open'); }
    await refresh();
    toast('Deleted');
  } catch (e) { toast(e.message); }
}

// ---------- upload ----------
function send(file, label) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', '/api/upload?name=' + encodeURIComponent(file.name));
    x.upload.onprogress = e => {
      const p = e.lengthComputable ? Math.round(e.loaded / e.total * 100) : 0;
      $('fill').style.width = p + '%';
      $('progressText').textContent = `${label} ${file.name} — ${p}%`;
    };
    x.onload = () => {
      let d = {}; try { d = JSON.parse(x.responseText); } catch {}
      x.status === 200 ? resolve(d) : reject(new Error(d.error || 'Upload failed'));
    };
    x.onerror = () => reject(new Error('Upload failed'));
    x.send(file);
  });
}
async function uploadAll(list) {
  const all = [...list];
  if (!all.length) return;
  let last;
  $('progress').hidden = false;
  for (let i = 0; i < all.length; i++) {
    try {
      if (all[i].size > 200 * 1048576) throw new Error(all[i].name + ': over 200 MB');
      last = await send(all[i], `(${i + 1}/${all.length})`);
    } catch (e) { toast(e.message); }
  }
  $('progress').hidden = true;
  await refresh();
  if (!last) return;
  toast('Uploaded ✔');
  const f = files.find(x => same(x, last));
  if (f) open(f, $('auto').checked);
}
$('picker').onchange = e => { uploadAll(e.target.files).finally(() => e.target.value = ''); };
['dragenter', 'dragover'].forEach(n => addEventListener(n, e => { e.preventDefault(); $('drop').classList.add('over'); }));
['dragleave', 'drop'].forEach(n => addEventListener(n, e => { e.preventDefault(); $('drop').classList.remove('over'); }));
addEventListener('drop', e => { if (me) uploadAll(e.dataTransfer.files); });

// ---------- player ----------
function message(icon, text, extra) {
  $('stage').replaceChildren(el('div', { className: 'msg' },
    el('div', { className: 'icon', textContent: icon }), el('div', { textContent: text }), ...(extra ? [extra] : [])));
}
function buttons(running) {
  $('start').disabled = !current || running;
  $('stop').disabled = !running;
  $('restart').disabled = $('download').disabled = !current;
  $('prev').disabled = $('next').disabled = shown().length < 2;
}
function open(f, autostart) {
  stop();
  current = f;
  $('title').textContent = f.name;
  $('player').classList.add('open');
  render();
  if (autostart) start();
  else { message(KINDS[kind(f.name)][0], 'Press "▶ Play"'); buttons(false); }
}
function stop() {
  run++;
  $('stage').querySelectorAll('video,audio').forEach(m => { m.pause(); m.removeAttribute('src'); m.load(); });
  if (current) message('⏹️', 'Stopped. Press "▶ Play" to start again'); else $('stage').replaceChildren();
  buttons(false);
}

function frame(props) {
  const f = el('iframe', { allowFullscreen: true, title: current.name });
  f.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-pointer-lock');
  return Object.assign(f, props);
}
function media(tag, url) {
  const m = el(tag, { src: url, controls: true, playsInline: true });
  m.onerror = () => { if (m.getAttribute('src')) message('⚠️', 'This format does not play in the browser. Download it with ⬇'); };
  // If the browser blocks autoplay, the user has to press play on the video
  m.play().catch(() => {});
  return m;
}

// JS and Python run in a separate thread, so an endless loop can still be stopped
function codeRunner(code, isPython, input) {
  const worker = `
    const out = (...a) => postMessage(a.map(x => { try { return typeof x === 'object' ? JSON.stringify(x, null, 2) : String(x); } catch { return String(x); } }).join(' '));
    console.log = console.info = console.warn = console.error = out;
    onmessage = async ({ data }) => {
      try {
        if (data.python) {
          out('⏳ Starting Python (needs internet)...');
          importScripts(data.base + 'pyodide.js');
          const py = await loadPyodide({ indexURL: data.base });
          const lines = data.input.split('\\n');
          py.setStdin({ stdin: () => lines.length ? lines.shift() : null });
          py.setStdout({ batched: out }); py.setStderr({ batched: out });
          await py.loadPackagesFromImports(data.code);
          await py.runPythonAsync(data.code);
        } else {
          await (0, eval)(data.code);
        }
        out('✔ Done');
      } catch (e) { out('✖ ' + (e && e.message || e)); }
    };`;
  const data = JSON.stringify({ code, python: isPython, base: PYODIDE, input, worker }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html><meta charset="utf-8"><body style="margin:0;background:#000;color:#fff">
<pre id="o" style="white-space:pre-wrap;padding:14px;font:14px/1.6 monospace"></pre><script>
const d = ${data};
const w = new Worker(URL.createObjectURL(new Blob([d.worker], { type: 'text/javascript' })));
let n = 0;
w.onmessage = e => { if (++n <= 2000) o.append(e.data + '\\n'); };
w.onerror = e => o.append('✖ ' + e.message + '\\n');
w.postMessage(d);
<\/script>`;
}

function csvTable(text) {
  const rows = text.split(/\r?\n/).filter(Boolean).slice(0, 500);
  return el('table', {}, ...rows.map(r => el('tr', {},
    ...(r.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).slice(0, r.endsWith(',') ? undefined : -1)
      .map(c => el('td', { textContent: c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"') })))));
}

async function start() {
  if (!current) return;
  stop();
  const mine = run, f = current, stage = $('stage'), k = kind(f.name), e = ext(f.name);
  message('⏳', 'Starting...');
  buttons(true);
  try {
    const { token, entries } = await api('/api/open?' + query(f));
    if (mine !== run) return;
    const url = `/view/${token}/raw`;
    const text = async () => {
      if (f.size > 2 * 1048576) throw new Error('This text file is too large (over 2 MB). Please download it.');
      const t = await (await fetch(url)).text();
      return t;
    };

    if (k === 'image') stage.replaceChildren(el('img', { src: url, alt: f.name }));
    else if (k === 'video') stage.replaceChildren(media('video', url));
    else if (k === 'audio') stage.replaceChildren(el('div', { className: 'disc', textContent: '🎵' }), media('audio', url));
    else if (e === 'html' || e === 'htm') stage.replaceChildren(frame({ src: url }));
    else if (e === 'pdf') stage.replaceChildren(
      el('div', { className: 'bar-top' }, el('button', { className: 'btn primary', textContent: 'Open PDF in new tab', onclick: () => window.open(url, '_blank', 'noopener') })),
      el('iframe', { src: url, title: f.name }));
    else if (e === 'zip') showZip(token, entries);
    else if (e === 'js' || e === 'mjs' || e === 'py') {
      const code = await text();
      if (mine !== run) return;
      const py = e === 'py';
      const box = el('textarea', { rows: 2, placeholder: 'If the code uses input(), type one line per input here, then press ▶' });
      let view = frame({ srcdoc: codeRunner(code, py, '') });
      const again = () => { const v = frame({ srcdoc: codeRunner(code, py, box.value) }); view.replaceWith(v); view = v; };
      stage.replaceChildren(...(py && code.includes('input(') ?
        [el('div', { className: 'bar-top' }, box, el('button', { className: 'btn primary', textContent: '▶', onclick: again }))] : []), view);
    }
    else if (k === 'doc') {
      let t = await text();
      if (mine !== run) return;
      if (e === 'json') { try { t = JSON.stringify(JSON.parse(t), null, 2); } catch {} }
      stage.replaceChildren(e === 'csv' ? csvTable(t) : el('pre', { textContent: t }));
    }
    else message('📦', `.${e || '?'} files can't be played in the browser. Download it with ⬇`);
  } catch (err) {
    if (mine === run) { message('⚠️', err.message); buttons(false); }
  }
}

// If the ZIP has an index.html, the whole website runs
function showZip(token, entries) {
  const pages = entries.filter(n => /\.html?$/i.test(n) && !n.startsWith('__MACOSX'))
    .sort((a, b) => (/(^|\/)index\.html?$/i.test(b) - /(^|\/)index\.html?$/i.test(a)) || a.split('/').length - b.split('/').length);
  if (!pages.length) return message('🗜️', 'This ZIP has no HTML file. Files inside:',
    el('pre', { textContent: entries.slice(0, 200).join('\n') || 'Could not read' }));
  const src = n => `/view/${token}/z/` + n.split('/').map(encodeURIComponent).join('/');
  const view = frame({ src: src(pages[0]) });
  const pick = el('select', { onchange: () => view.src = src(pick.value) },
    ...pages.map(n => el('option', { value: n, textContent: n })));
  $('stage').replaceChildren(...(pages.length > 1 ? [el('div', { className: 'bar-top' }, pick)] : []), view);
}

function step(d) {
  const list = shown();
  if (!list.length) return;
  const i = list.findIndex(f => same(f, current));
  open(list[(i + d + list.length) % list.length], $('auto').checked);
}
$('start').onclick = start;
$('stop').onclick = stop;
$('restart').onclick = start;
$('prev').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('close').onclick = () => { stop(); $('player').classList.remove('open'); };
$('download').onclick = () => { if (current) location.href = '/api/download?' + query(current); };
$('full').onclick = () => {
  if (document.fullscreenElement) return document.exitFullscreen();
  const s = $('stage');
  s.requestFullscreen ? s.requestFullscreen() : toast('Fullscreen is not supported on this device');
};

buttons(false);
api('/api/me').then(showApp).catch(showLogin);
