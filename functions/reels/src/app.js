import { downloadZip } from 'client-zip';
import { CATEGORIES, DISCARD, TREATMENTS } from './treatments.js';

// ---------- utilità ----------
const $ = (sel) => document.querySelector(sel);
const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
};
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignora */ } },
};
const fmtSize = (b) => (b > 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.ceil(b / 1e3)} KB`);
let toastTimer;
function toast(msg, ms = 3000) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => (t.hidden = true), ms);
}

// ---------- niente zoom su smartphone ----------
// iOS Safari ignora user-scalable=no: blocchiamo pinch e doppio tocco a mano.
for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
}
document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
// Il doppio tocco è già disattivato da touch-action nel CSS.

// ---------- API ----------
async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Errore ${res.status}`);
  return res.json();
}

// ---------- stato ----------
let items = [];
const byId = new Map();
const treatmentLabel = (id) => (id === DISCARD.id ? DISCARD.label : TREATMENTS.get(id)?.label || '');

const isDone = (it) => it.treatments.length > 0;
const isDiscarded = (it) => it.treatments.includes(DISCARD.id);
const displayName = (it) => it.title || it.name;
const extOf = (name) => (name.match(/\.[^.]+$/) || [''])[0];

// Aggiorna la lista mantenendo gli stessi oggetti (il feed aperto continua a puntarli).
async function loadItems() {
  const data = await api('/api/items');
  const fresh = new Set();
  const next = [];
  const added = [];
  for (const it of data.items) {
    fresh.add(it.id);
    const cur = byId.get(it.id);
    if (cur) {
      if (!cur.saving) { cur.treatments = it.treatments; cur.title = it.title; }
      if (!cur.thumbUrl && it.thumbUrl) cur.thumbUrl = it.thumbUrl;
      next.push(cur);
    } else { byId.set(it.id, it); next.push(it); added.push(it); }
  }
  for (const id of [...byId.keys()]) if (!fresh.has(id)) byId.delete(id);
  items = next;
  updateBadge();
  renderTitleSuggestions();
  if (currentTab === 'tag' && feedItems.length) {
    appendToFeed(added.filter(matches));
    for (let i = 0; i < feedItems.length; i++) renderSlideMeta(i);
    renderPicker();
  }
}
function updateBadge() {
  const todo = items.filter((i) => !isDone(i)).length;
  $('#todo-badge').textContent = todo ? String(todo) : '';
  if (currentTab === 'tag') buildFilterOptions();
  renderProgress();
}

// Avanzamento visibile a tutti, su ogni scheda.
function renderProgress() {
  const total = items.length;
  const done = items.filter(isDone).length;
  const discarded = items.filter(isDiscarded).length;
  const vids = items.filter((i) => i.kind === 'video');
  const pics = items.filter((i) => i.kind !== 'video');
  const pct = total ? Math.round((done / total) * 100) : 0;
  $('#progress-text').textContent = total ? `Smistati ${done} su ${total} (${pct}%)` : 'Nessun file caricato';
  const det = [];
  if (vids.length) det.push(`video ${vids.filter(isDone).length}/${vids.length}`);
  if (pics.length) det.push(`foto ${pics.filter(isDone).length}/${pics.length}`);
  if (discarded) det.push(`${discarded} scartati`);
  $('#progress-detail').textContent = det.join(' · ');
  $('#progress-fill').style.width = `${pct}%`;
}

// Suggerimenti per il nome del processo: i nomi già usati.
function renderTitleSuggestions() {
  const names = [...new Set(items.map((i) => i.title).filter(Boolean))].sort((x, y) => x.localeCompare(y));
  $('#title-list').replaceChildren(...names.map((n) => el('option', { value: n })));
}

// Ricarica ogni 30 s per vedere il lavoro degli altri.
setInterval(() => {
  if (document.visibilityState === 'visible') loadItems().catch(() => {});
}, 30_000);

// ---------- tabs ----------
let currentTab = null;
function showTab(name) {
  currentTab = name;
  for (const b of document.querySelectorAll('.tabs button')) b.classList.toggle('active', b.dataset.tab === name);
  for (const v of document.querySelectorAll('.view')) v.classList.toggle('active', v.id === `view-${name}`);
  if (name !== 'tag') pauseAll();
  if (name === 'tag') buildFeed();
  if (name === 'folders') renderFolders();
  if (name === 'upload') renderUploadSummary();
  store.set('reels-tab', name);
}
for (const b of document.querySelectorAll('.tabs button')) {
  b.addEventListener('click', async () => {
    if (b.dataset.tab !== 'upload') await loadItems().catch((e) => toast(e.message));
    showTab(b.dataset.tab);
  });
}

// ---------- CARICA ----------
const queue = [];
let running = 0;
const CONCURRENCY = 3;

function isMedia(file) {
  return /^(image|video)\//.test(file.type) || /\.(heic|heif|mov|mp4|m4v|jpe?g|png|webp|gif|avi|mkv|3gp)$/i.test(file.name);
}
function safeName(name) {
  const base = name.split(/[\\/]/).pop();
  return base.replace(/[^\w.\- ()À-ÿ]/g, '_').replace(/\s+/g, ' ').slice(-150) || 'file';
}
function newId() {
  const rnd = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => (b % 36).toString(36)).join('');
  return `${Date.now().toString(36)}-${rnd}`;
}

const EXT_TYPES = {
  mov: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/x-m4v', avi: 'video/x-msvideo', mkv: 'video/x-matroska',
  '3gp': 'video/3gpp', webm: 'video/webm', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif',
};
const typeOf = (file) => file.type || EXT_TYPES[file.name.split('.').pop().toLowerCase()] || 'application/octet-stream';

const failed = [];
let health = null; // null = non ancora verificato, true = ok

function enqueue(fileList) {
  const files = [...fileList].filter(isMedia);
  const skipped = fileList.length - files.length;
  if (skipped) toast(`${skipped} file ignorati (non sono foto o video)`);
  for (const file of files) {
    const bar = el('i');
    const state = el('span', { class: 'state', text: 'in coda' });
    const li = el('li', {}, el('span', { class: 'name', text: `${file.name} · ${fmtSize(file.size)}` }), state, el('div', { class: 'bar' }, bar));
    $('#queue').prepend(li);
    queue.push({ file, bar, state });
  }
  start();
}

// Prima di caricare controlla che il server sia configurato: se non lo è,
// mostra il motivo e lascia i file in coda invece di farli fallire tutti.
async function start() {
  if (health === true) return pump();
  if (health === 'checking') return;
  health = 'checking';
  showUploadAlert('');
  let h;
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    h = res.ok ? await res.json() : { ok: false, reason: res.status === 404 ? 'no-api' : 'http', error: `HTTP ${res.status}` };
  } catch (err) {
    h = { ok: false, reason: 'network', error: err.message };
  }
  if (h.ok) {
    health = true;
    if (h.corsError) console.warn('CORS non impostato automaticamente:', h.corsError);
    pump();
    return;
  }
  health = null;
  const msg = {
    'no-api': 'Le funzioni del server non rispondono. Su Vercel il progetto deve avere Root Directory = functions/reels e Framework = Other, poi Redeploy.',
    'no-env': `Mancano le chiavi di Cloudflare R2 su Vercel: ${(h.missing || []).join(', ')}. Aggiungile in Settings → Environment Variables e fai Redeploy.`,
    'write-failed': `Cloudflare R2 rifiuta la scrittura (${h.error}). Controlla che le chiavi e il nome del bucket su Vercel siano giusti, poi Redeploy.`,
  }[h.reason] || `Il server non risponde correttamente (${h.error || h.reason}).`;
  showUploadAlert(msg);
  for (const job of queue) job.state.textContent = 'in attesa (server non pronto)';
  renderUploadSummary();
}

function showUploadAlert(msg) {
  const box = $('#upload-alert');
  box.hidden = !msg;
  $('#upload-alert-text').textContent = msg;
}
$('#upload-retry-check').addEventListener('click', () => { health = null; start(); });

function pump() {
  while (running < CONCURRENCY && queue.length) {
    const job = queue.shift();
    running++;
    uploadOne(job).finally(() => { running--; pump(); renderUploadSummary(); });
  }
  renderUploadSummary();
}

async function getUploadUrl(pathname, file) {
  const res = await fetch('/api/upload', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pathname, contentType: typeOf(file), size: file.size }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.url) throw new Error(data.error || `HTTP ${res.status}`);
  return data.url;
}

// PUT diretto su R2 con barra di avanzamento.
function putFile(url, file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('content-type', typeOf(file));
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress((e.loaded / e.total) * 100); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300
      ? resolve()
      : reject(new Error(`archivio: HTTP ${xhr.status} ${(xhr.responseText.match(/<Message>(.*?)<\/Message>/) || [])[1] || ''}`.trim())));
    xhr.onerror = () => reject(new Error('rete o CORS del bucket non configurato'));
    xhr.send(file);
  });
}

async function uploadOne(job) {
  const { file, bar, state } = job;
  state.textContent = 'caricamento…';
  state.className = 'state';
  state.title = '';
  bar.style.width = '0';
  const id = newId();
  const pathname = `media/${id}/${safeName(file.name)}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const url = await getUploadUrl(pathname, file);
      await putFile(url, file, (pct) => {
        bar.style.width = `${pct}%`;
        state.textContent = `${Math.round(pct)}%`;
      });
      bar.style.width = '100%';
      state.textContent = 'caricato ✓';
      state.className = 'state ok';
      uploadedCount++;
      thumbFromFile(file).then((blob) => uploadThumb(id, blob));
      return;
    } catch (err) {
      if (attempt === 3) {
        state.textContent = `errore: ${err.message}`;
        state.title = err.message;
        state.className = 'state err';
        failed.push(job);
      } else {
        state.textContent = `riprovo (${attempt + 1}/3)…`;
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
  }
}
let uploadedCount = 0;
function renderUploadSummary() {
  const pending = queue.length + running;
  const parts = [];
  if (pending) parts.push(`${pending} in coda`);
  if (uploadedCount) parts.push(`${uploadedCount} caricati in questa sessione`);
  if (failed.length) parts.push(`${failed.length} non riusciti`);
  $('#upload-summary').textContent = parts.join(' · ');
  $('#retry-failed').hidden = !failed.length || pending > 0;
}
$('#retry-failed').addEventListener('click', () => {
  const jobs = failed.splice(0);
  for (const job of jobs) { job.state.textContent = 'in coda'; job.state.className = 'state'; queue.push(job); }
  health = null;
  start();
});

const drop = $('#drop');
$('#file-input').addEventListener('change', (e) => { enqueue(e.target.files); e.target.value = ''; });
$('#folder-input').addEventListener('change', (e) => { enqueue(e.target.files); e.target.value = ''; });
$('#pick-files').addEventListener('click', () => $('#file-input').click());
$('#pick-folder').addEventListener('click', () => $('#folder-input').click());
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', async (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const entries = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return enqueue(e.dataTransfer.files);
  const files = [];
  const walk = async (entry) => {
    if (entry.isFile) files.push(await new Promise((res, rej) => entry.file(res, rej)));
    else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const child of batch) await walk(child);
      }
    }
  };
  for (const entry of entries) await walk(entry);
  enqueue(files);
});
window.addEventListener('beforeunload', (e) => {
  if (queue.length + running) { e.preventDefault(); e.returnValue = ''; }
});

// ---------- anteprime ----------
// Fotogramma (video) o versione ridotta (foto) in JPEG, generata nel browser.
function drawThumb(source, w, h) {
  const scale = Math.min(1, 480 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}

async function thumbFromFile(file) {
  const url = URL.createObjectURL(file);
  try {
    if (/^image\//.test(typeOf(file))) {
      const img = new Image();
      img.src = url;
      await withTimeout(img.decode(), 10000);
      return await drawThumb(img, img.naturalWidth, img.naturalHeight);
    }
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    v.src = url;
    await withTimeout(new Promise((res, rej) => { v.onloadeddata = res; v.onerror = rej; }), 15000);
    if (!v.videoWidth) return null; // formato non leggibile da questo browser
    v.currentTime = Math.min(1, (v.duration || 2) / 3);
    await withTimeout(new Promise((res) => { v.onseeked = res; }), 8000);
    return await drawThumb(v, v.videoWidth, v.videoHeight);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function uploadThumb(id, blob) {
  if (!blob) return;
  try {
    const { url } = await api('/api/thumb', { id, size: blob.size });
    await fetch(url, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: blob });
  } catch { /* l'anteprima è facoltativa */ }
}

// Per i file caricati prima delle anteprime: la crea dal video mentre lo si guarda.
const thumbInFlight = new Set();
async function backfillThumb(it, video) {
  if (it.thumbUrl || thumbInFlight.has(it.id) || !video.videoWidth || !video.crossOrigin) return;
  thumbInFlight.add(it.id);
  try {
    const blob = await drawThumb(video, video.videoWidth, video.videoHeight);
    await uploadThumb(it.id, blob);
    it.thumbUrl = URL.createObjectURL(blob);
  } catch { /* canvas bloccato o rete: pazienza */ }
}

// ---------- CLASSIFICA (reels) ----------
const feed = $('#feed');
let feedItems = [];
let activeIndex = -1;
let soundOn = false;
let filter = 'all';
let pendingStartId = null;
let activeCat = CATEGORIES[0].id;

function buildFilterOptions() {
  const sel = $('#filter');
  const count = (fn) => items.filter(fn).length;
  sel.replaceChildren(
    el('option', { value: 'all', text: `Tutti (${items.length})` }),
    el('option', { value: 'todo', text: `Da smistare (${count((i) => !isDone(i))})` }),
    el('option', { value: 'done', text: `Già smistati (${count(isDone)})` }),
    el('option', { value: 'noname', text: `Senza nome processo (${count((i) => !i.title && !isDiscarded(i))})` }),
  );
  for (const c of CATEGORIES) {
    const g = el('optgroup', { label: c.label });
    for (const [id, label] of c.items) {
      const n = count((i) => i.treatments.includes(id));
      if (n) g.append(el('option', { value: `t:${id}`, text: `${label} (${n})` }));
    }
    if (g.children.length) sel.append(g);
  }
  const nd = count(isDiscarded);
  if (nd) sel.append(el('option', { value: `t:${DISCARD.id}`, text: `${DISCARD.label} (${nd})` }));
  if (![...sel.options].some((o) => o.value === filter)) filter = 'all';
  sel.value = filter;
}
$('#filter').addEventListener('change', (e) => { filter = e.target.value; buildFeed(); });

function matches(it) {
  if (filter === 'todo') return !isDone(it);
  if (filter === 'done') return isDone(it);
  if (filter === 'noname') return !it.title && !isDiscarded(it);
  if (filter.startsWith('t:')) return it.treatments.includes(filter.slice(2));
  return true;
}

let observer;
function buildFeed() {
  buildFilterOptions();
  pauseAll();
  feedItems = items.filter(matches);
  observer?.disconnect();
  feed.replaceChildren();
  activeIndex = -1;
  const empty = $('#feed-empty');
  if (!feedItems.length) {
    empty.hidden = false;
    empty.textContent = items.length
      ? (filter === 'todo' ? 'Tutto smistato 🎉  Puoi ricontrollare scegliendo un altro filtro in alto, o scaricare da "Cartelle".' : 'Nessun elemento con questo filtro.')
      : 'Nessun file ancora. Caricali dalla scheda "Carica".';
    renderPicker();
    $('#feed-pos').textContent = '';
    return;
  }
  empty.hidden = true;
  observer = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) setActive(Number(e.target.dataset.index));
  }, { root: feed, threshold: 0.6 });
  feedItems.forEach((it, i) => {
    const slide = el('div', { class: 'slide', 'data-index': i });
    observer.observe(slide);
    feed.append(slide);
  });
  // Si riparte dal primo file ancora da smistare: sopra restano quelli già
  // fatti, raggiungibili tornando indietro.
  let start = Math.max(0, feedItems.findIndex((i) => !isDone(i)));
  if (pendingStartId) {
    start = Math.max(0, feedItems.findIndex((i) => i.id === pendingStartId));
    pendingStartId = null;
  }
  feed.scrollTop = 0;
  if (start) feed.scrollTop = feed.children[start].offsetTop;
  setActive(start);
}

// File caricati da altri mentre si sta smistando: compaiono in fondo al feed.
function appendToFeed(list) {
  for (const it of list) {
    const i = feedItems.length;
    feedItems.push(it);
    const slide = el('div', { class: 'slide', 'data-index': i });
    observer?.observe(slide);
    feed.append(slide);
    if (Math.abs(i - activeIndex) <= 2) mountSlide(i);
  }
  if (list.length) $('#feed-pos').textContent = `${activeIndex + 1} / ${feedItems.length}`;
}

const cssUrl = (u) => `url("${String(u).replace(/["\\\n]/g, encodeURIComponent)}")`;

function setStatus(slide, kind, text) {
  const box = slide.querySelector('.status');
  if (!box) return;
  box.className = `status ${kind}`;
  box.replaceChildren();
  if (kind === 'loading') box.append(el('span', { class: 'spinner' }));
  if (text) box.append(el('span', { text }));
}

function makeVideo(it, slide, cors) {
  const v = el('video', { loop: true, playsinline: true, 'webkit-playsinline': true, preload: 'metadata', muted: !soundOn });
  if (cors) v.crossOrigin = 'anonymous';
  if (it.thumbUrl) v.poster = it.thumbUrl;
  v.muted = !soundOn;
  v.src = it.url;
  v.addEventListener('waiting', () => setStatus(slide, 'loading'));
  v.addEventListener('playing', () => setStatus(slide, 'hidden'));
  v.addEventListener('loadeddata', () => setStatus(slide, 'hidden'));
  v.addEventListener('canplay', () => setStatus(slide, 'hidden'));
  v.addEventListener('loadedmetadata', () => {
    // Audio senza immagine: il browser non sa decodificare il video (es. HEVC su Chrome/Windows).
    if (!v.videoWidth) unsupported(it, slide);
  });
  v.addEventListener('timeupdate', () => { if (v.currentTime > 0.4) backfillThumb(it, v); });
  v.addEventListener('error', () => {
    if (cors) { // CORS non ancora attivo: riprova senza anteprima automatica
      const plain = makeVideo(it, slide, false);
      v.replaceWith(plain);
      if (Number(slide.dataset.index) === activeIndex) plain.play().catch(() => {});
      return;
    }
    unsupported(it, slide);
  });
  v.addEventListener('click', () => {
    if (v.paused) { v.play().catch(() => {}); return; }
    soundOn = !soundOn;
    for (const x of feed.querySelectorAll('video')) x.muted = !soundOn;
    updateSoundButtons();
  });
  return v;
}

function unsupported(it, slide) {
  setStatus(slide, 'error', 'Questo browser non riesce a mostrare il video (formato HEVC/MOV). Prova da iPhone o Safari, oppure scaricalo.');
  const box = slide.querySelector('.status');
  box.append(el('a', { class: 'btn small', href: it.url, target: '_blank', rel: 'noopener', text: 'Apri il file' }));
}

function mountSlide(i) {
  const slide = feed.children[i];
  if (!slide || slide.dataset.mounted) return;
  slide.dataset.mounted = '1';
  const it = feedItems[i];
  const bg = el('div', { class: 'bg' });
  if (it.thumbUrl) bg.style.backgroundImage = cssUrl(it.thumbUrl);
  const status = el('div', { class: 'status loading' });
  slide.append(bg, status);
  setStatus(slide, 'loading');
  let media;
  if (it.kind === 'video') {
    media = makeVideo(it, slide, true);
  } else {
    media = el('img', { alt: displayName(it), decoding: 'async' });
    media.addEventListener('load', () => {
      setStatus(slide, 'hidden');
      if (!it.thumbUrl) bg.style.backgroundImage = cssUrl(it.url);
    });
    media.addEventListener('error', () => setStatus(slide, 'error', 'Questa foto non si può mostrare nel browser (es. HEIC). Scaricala per vederla.'));
    media.src = it.url;
  }
  slide.insertBefore(media, status);
  slide.append(el('div', { class: 'meta' }));
  if (it.kind === 'video') {
    slide.append(el('button', { class: 'sound', onclick: (e) => { e.stopPropagation(); slide.querySelector('video')?.click(); } }));
  }
  renderSlideMeta(i);
  updateSoundButtons();
}
function unmountSlide(i) {
  const slide = feed.children[i];
  if (!slide || !slide.dataset.mounted) return;
  const v = slide.querySelector('video');
  if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
  slide.replaceChildren();
  delete slide.dataset.mounted;
}
function renderSlideMeta(i) {
  const slide = feed.children[i];
  const meta = slide?.querySelector('.meta');
  if (!meta) return;
  const it = feedItems[i];
  meta.replaceChildren();
  const pills = el('div', { class: 'pills' });
  for (const t of it.treatments) {
    pills.append(el('span', { class: `tagpill${t === DISCARD.id ? ' discard' : ''}`, text: `✓ ${treatmentLabel(t)}` }));
  }
  if (it.treatments.length) meta.append(pills);
  if (it.title) meta.append(el('span', { class: 'ftitle', text: it.title }));
  meta.append(el('span', { class: 'fname', text: it.name }));
}
function updateSoundButtons() {
  for (const b of feed.querySelectorAll('.sound')) b.textContent = soundOn ? '🔊 audio' : '🔇 tocca per audio';
}
function pauseAll() {
  for (const v of feed.querySelectorAll('video')) v.pause();
}

function setActive(i) {
  if (i === activeIndex || i < 0 || i >= feedItems.length) return;
  if (document.activeElement === $('#title-input')) saveTitle();
  activeIndex = i;
  for (let k = 0; k < feedItems.length; k++) {
    if (Math.abs(k - i) <= 2) mountSlide(k);
    else unmountSlide(k);
  }
  feed.querySelectorAll('video').forEach((v) => {
    const k = Number(v.closest('.slide').dataset.index);
    v.preload = k === i || k === i + 1 ? 'auto' : 'metadata';
    if (k === i) { v.currentTime = 0; v.play().catch(() => {}); } else v.pause();
  });
  $('#feed-pos').textContent = `${i + 1} / ${feedItems.length}`;
  const first = feedItems[i].treatments.map((t) => TREATMENTS.get(t)).find((t) => t && t.category);
  if (first) activeCat = CATEGORIES.find((c) => c.label === first.category).id;
  renderPicker();
}

function renderPicker() {
  const it = feedItems[activeIndex];
  const sel = it?.treatments || [];
  const input = $('#title-input');
  if (document.activeElement !== input) input.value = it?.title || '';
  input.disabled = !it;
  $('#current-label').textContent = !it ? ''
    : sel.length ? `In ${sel.length} ${sel.length === 1 ? 'cartella' : 'cartelle'}: ${sel.map(treatmentLabel).join(', ')}`
      : 'Non ancora smistato · puoi sceglierne più di uno';
  $('#cat-tabs').replaceChildren(...CATEGORIES.map((c) => {
    const n = c.items.filter(([id]) => sel.includes(id)).length;
    return el('button', {
      class: c.id === activeCat ? 'active' : '',
      text: n ? `${c.label} · ${n}` : c.label,
      onclick: () => { activeCat = c.id; renderPicker(); },
    });
  }));
  const cat = CATEGORIES.find((c) => c.id === activeCat);
  $('#chips').replaceChildren(...cat.items.map(([id, label]) => el('button', {
    class: `chip${sel.includes(id) ? ' selected' : ''}`,
    text: sel.includes(id) ? `✓ ${label}` : label,
    disabled: !it,
    onclick: () => toggle(id),
  })));
  const d = $('#discard-btn');
  d.classList.toggle('selected', sel.includes(DISCARD.id));
  d.disabled = !it;
  $('#skip-btn').disabled = !it;
  $('#back-btn').disabled = !it || activeIndex <= 0;
}
$('#discard-btn').addEventListener('click', () => toggle(DISCARD.id));
$('#skip-btn').addEventListener('click', () => goTo(activeIndex + 1));
$('#back-btn').addEventListener('click', () => goTo(activeIndex - 1));

function goTo(i) {
  const slide = feed.children[i];
  if (slide) feed.scrollTo({ top: slide.offsetTop, behavior: 'smooth' });
  else toast('Fine della lista');
}

// Aggiunge o toglie una cartella. "Da scartare" esclude le altre (e viceversa).
async function setTreatment(it, treatment, on) {
  const prev = it.treatments.slice();
  if (!on) it.treatments = prev.filter((t) => t !== treatment);
  else if (treatment === DISCARD.id) it.treatments = [DISCARD.id];
  else it.treatments = [...prev.filter((t) => t !== DISCARD.id && t !== treatment), treatment];
  it.saving = true;
  refreshItem(it);
  try {
    const res = await api('/api/tag', { id: it.id, treatment, on });
    it.treatments = res.treatments;
  } catch (err) {
    it.treatments = prev;
    toast(`Non salvato: ${err.message}`);
  } finally {
    it.saving = false;
    refreshItem(it);
  }
}

function toggle(treatment) {
  const it = feedItems[activeIndex];
  if (!it) return;
  const on = !it.treatments.includes(treatment);
  setTreatment(it, treatment, on);
  if (on && treatment === DISCARD.id) setTimeout(() => goTo(activeIndex + 1), 300);
}

function refreshItem(it) {
  const i = feedItems.indexOf(it);
  if (i >= 0) renderSlideMeta(i);
  if (feedItems[activeIndex] === it) renderPicker();
  updateBadge();
  if (currentTab === 'folders') renderFolders();
}

// Nome del processo
async function setTitle(it, value) {
  const title = value.trim();
  if (title === (it.title || '')) return;
  const prev = it.title;
  it.title = title;
  it.saving = true;
  refreshItem(it);
  try {
    const res = await api('/api/name', { id: it.id, name: title });
    it.title = res.title;
    renderTitleSuggestions();
  } catch (err) {
    it.title = prev;
    toast(`Nome non salvato: ${err.message}`);
  } finally {
    it.saving = false;
    refreshItem(it);
  }
}
function saveTitle() {
  const it = feedItems[activeIndex];
  if (it) setTitle(it, $('#title-input').value);
}
$('#title-input').addEventListener('change', saveTitle);
$('#title-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); saveTitle(); e.target.blur(); }
});

document.addEventListener('keydown', (e) => {
  if (currentTab !== 'tag' || e.target.closest('input, select, textarea')) return;
  if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); goTo(activeIndex + 1); }
  if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); goTo(activeIndex - 1); }
});

// ---------- CARTELLE ----------
function folderGroups() {
  const groups = [];
  for (const c of CATEGORIES) {
    for (const [id] of c.items) groups.push({ id, cat: c.label, t: TREATMENTS.get(id) });
  }
  groups.push({ id: DISCARD.id, cat: 'ALTRO', t: TREATMENTS.get(DISCARD.id) });
  return groups;
}

const openFolders = new Set();
function renderFolders() {
  const root = $('#folders');
  const scroll = root.closest('.wrap').scrollTop;
  root.replaceChildren();
  const done = items.filter(isDone).length;
  $('#folders-summary').textContent = `${items.length} file · ${done} smistati · ${items.length - done} da smistare`;

  const todo = items.filter((i) => !isDone(i));
  if (todo.length) {
    root.append(el('div', { class: 'cat-title', text: 'DA SMISTARE' }));
    root.append(folderBlock('Da smistare', null, todo));
  }
  let lastCat = null;
  for (const g of folderGroups()) {
    if (g.cat !== lastCat) { root.append(el('div', { class: 'cat-title', text: g.cat })); lastCat = g.cat; }
    root.append(folderBlock(g.t.label, g.id, items.filter((i) => i.treatments.includes(g.id))));
  }
  root.closest('.wrap').scrollTop = scroll;
}

function folderBlock(title, treatmentId, list) {
  const key = treatmentId || '_todo';
  const size = list.reduce((s, i) => s + i.size, 0);
  const grid = el('div', { class: 'grid' });
  const summary = el('summary', {},
    el('span', { class: 'title', text: title }),
    el('span', { class: 'count', text: list.length ? `${list.length} file · ${fmtSize(size)}` : 'vuota' }),
  );
  if (list.length && treatmentId) {
    summary.append(
      el('button', { class: 'btn ghost small', text: 'Rivedi', onclick: (e) => { e.preventDefault(); openInFeed(`t:${treatmentId}`); } }),
      el('button', { class: 'btn small', text: 'Scarica ZIP', onclick: (e) => { e.preventDefault(); downloadFolder(treatmentId); } }),
    );
  }
  const details = el('details', { class: `folder${list.length ? '' : ' empty-folder'}` }, summary, grid);
  const fill = () => { if (details.open && !grid.children.length) grid.append(...list.map((it) => card(it, treatmentId))); };
  details.addEventListener('toggle', () => {
    if (details.open) openFolders.add(key); else openFolders.delete(key);
    fill();
  });
  if (openFolders.has(key) && list.length) { details.open = true; fill(); }
  return details;
}

function card(it, folderId) {
  let thumb;
  if (it.thumbUrl) thumb = el('img', { class: 'thumb', src: it.thumbUrl, loading: 'lazy', alt: displayName(it) });
  else if (it.kind === 'video') thumb = el('video', { class: 'thumb', src: `${it.url}#t=0.5`, preload: 'metadata', muted: true, playsinline: true });
  else thumb = el('img', { class: 'thumb', src: it.url, loading: 'lazy', alt: displayName(it) });
  const open = () => openInFeed(folderId ? `t:${folderId}` : 'todo', it.id);
  thumb.addEventListener('click', open);
  const badge = it.kind === 'video' ? el('span', { class: 'kind', text: '▶' }) : null;

  const title = el('input', { class: 'title-in', type: 'text', placeholder: 'Nome processo', list: 'title-list', maxlength: '120', enterkeyhint: 'done' });
  title.value = it.title || '';
  title.addEventListener('change', () => setTitle(it, title.value));
  title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); title.blur(); } });

  const others = it.treatments.filter((t) => t !== folderId);
  const where = el('span', { class: 'n', text: others.length ? `anche in: ${others.map(treatmentLabel).join(', ')}` : it.name, title: it.name });

  const acts = el('div', { class: 'acts' },
    el('button', { text: 'Cartelle', onclick: open }),
    el('a', { href: it.downloadUrl, text: 'Scarica' }),
  );
  if (folderId) {
    acts.append(el('button', { text: 'Togli', title: 'Togli da questa cartella', onclick: () => setTreatment(it, folderId, false) }));
  } else {
    acts.append(el('button', { class: 'del', text: 'Elimina', onclick: async () => {
      if (!confirm(`Eliminare definitivamente "${displayName(it)}"?`)) return;
      try {
        await api('/api/delete', { id: it.id });
        items = items.filter((x) => x !== it);
        byId.delete(it.id);
        updateBadge();
        renderFolders();
      } catch (err) { toast(err.message); }
    } }));
  }

  return el('div', { class: 'card' }, el('div', { class: 'thumb-wrap' }, thumb, badge), el('div', { class: 'info' }, title, where, acts));
}

function openInFeed(f, startId) {
  filter = f;
  pendingStartId = startId || null;
  showTab('tag');
}

// ---------- download ZIP ----------
function downloadName(it) {
  return it.title ? `${it.title}${extOf(it.name)}` : it.name;
}

async function pickTarget(filename) {
  if (window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: filename, types: [{ description: 'Archivio ZIP', accept: { 'application/zip': ['.zip'] } }] });
      return { handle };
    } catch (err) {
      if (err.name === 'AbortError') return null;
    }
  }
  return { fallback: true };
}

// entries: [{ it, folder }] — un file in più cartelle compare in ognuna.
async function buildZip(entriesList, filename) {
  if (!entriesList.length) return toast('Cartella vuota');
  const target = await pickTarget(filename); // da chiamare subito, durante il clic
  if (!target) return;
  let n = 0;
  const used = new Set();
  async function* entries() {
    for (const { it, folder } of entriesList) {
      const base = downloadName(it);
      let name = `${folder}/${base}`;
      for (let k = 2; used.has(name.toLowerCase()); k++) name = `${folder}/${base.replace(/(\.[^.]*)?$/, ` (${k})$1`)}`;
      used.add(name.toLowerCase());
      n++;
      toast(`Preparo lo ZIP… ${n}/${entriesList.length}`, 0);
      const res = await fetch(it.url);
      if (!res.ok) throw new Error(`Download fallito: ${it.name}`);
      yield { name, input: res, lastModified: new Date(it.uploadedAt) };
    }
  }
  try {
    const zip = downloadZip(entries());
    if (target.handle) {
      const writable = await target.handle.createWritable();
      await zip.body.pipeTo(writable);
    } else {
      const blob = await zip.blob();
      const a = el('a', { href: URL.createObjectURL(blob), download: filename });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    }
    toast(`ZIP pronto: ${entriesList.length} file`);
  } catch (err) {
    toast(`Errore ZIP: ${err.message}`, 6000);
  }
}

function downloadFolder(treatmentId) {
  const t = TREATMENTS.get(treatmentId);
  const list = items.filter((i) => i.treatments.includes(treatmentId)).map((it) => ({ it, folder: t.folder }));
  buildZip(list, `${t.folder}.zip`);
}
$('#zip-all').addEventListener('click', () => {
  const list = [];
  for (const g of folderGroups()) {
    if (g.id === DISCARD.id) continue;
    for (const it of items) if (it.treatments.includes(g.id)) list.push({ it, folder: g.t.folder });
  }
  buildZip(list, 'Trattamenti.zip');
});

// ---------- avvio ----------
(async () => {
  try {
    await loadItems();
  } catch (err) {
    toast(err.message, 6000);
  }
  const saved = store.get('reels-tab');
  showTab(['upload', 'tag', 'folders'].includes(saved) ? saved : items.length ? 'tag' : 'upload');
})();
