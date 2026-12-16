'use strict';

/* TextDrop: send text between browsers over a direct WebRTC data channel.
 *
 * Pairing: every device in room "amber-otter-4821" first tries to register the
 * PeerJS ID "textdrop-v1-amber-otter-4821" on the free PeerJS broker. The first
 * device gets it and becomes the room's host. Later devices get "unavailable-id",
 * register with a random ID instead, and connect to the host. The host relays
 * messages between guests, so rooms with more than two devices also work.
 * The broker only passes connection info. Message text goes peer-to-peer (DTLS-encrypted)
 * and is never stored anywhere except this tab's sessionStorage.
 */

const ID_PREFIX = 'textdrop-v1-';
const ROOM_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEARTBEAT_MS = 4000;
const DEAD_AFTER_MS = 12000;
const GUEST_CONNECT_TIMEOUT_MS = 20000;
const MAX_TEXT_BYTES = 25 * 1024 * 1024;
const MAX_HISTORY = 200;
const PEER_OPTS = { debug: 0 }; // 0: hide PeerJS's own logging ("ID is taken" is expected, see above)

const WORDS_A = ['amber', 'azure', 'brave', 'brisk', 'calm', 'clever', 'cosmic', 'crisp',
  'dusty', 'eager', 'fancy', 'fuzzy', 'gentle', 'giant', 'golden', 'happy',
  'hidden', 'icy', 'jolly', 'keen', 'lucky', 'lunar', 'mellow', 'misty',
  'noble', 'olive', 'pale', 'plucky', 'polar', 'proud', 'quick', 'quiet',
  'rapid', 'rosy', 'rusty', 'sandy', 'shiny', 'silent', 'silver', 'sleepy',
  'smooth', 'snowy', 'solar', 'spicy', 'steady', 'stormy', 'sunny', 'swift',
  'tidy', 'tiny', 'velvet', 'vivid', 'warm', 'wild', 'windy', 'witty',
  'young', 'zesty', 'bold', 'coral', 'dapper', 'frosty', 'lively', 'mighty'];
const WORDS_B = ['otter', 'falcon', 'badger', 'beaver', 'bison', 'cobra', 'condor', 'coyote',
  'crane', 'dingo', 'dolphin', 'eagle', 'ferret', 'gecko', 'heron', 'ibis',
  'jackal', 'koala', 'lemur', 'lynx', 'magpie', 'marmot', 'moose', 'narwhal',
  'ocelot', 'orca', 'osprey', 'panda', 'parrot', 'pelican', 'penguin', 'puffin',
  'quokka', 'rabbit', 'raven', 'robin', 'salmon', 'seal', 'shark', 'sloth',
  'sparrow', 'squid', 'stoat', 'swan', 'tapir', 'tiger', 'toucan', 'turtle',
  'walrus', 'weasel', 'whale', 'wombat', 'yak', 'zebra', 'bobcat', 'cougar',
  'donkey', 'finch', 'gopher', 'hornet', 'iguana', 'kiwi', 'llama', 'mantis'];

const $ = (id) => document.getElementById(id);
const els = {
  home: $('home'), room: $('room'),
  createBtn: $('create-btn'), joinForm: $('join-form'), joinInput: $('join-input'), joinError: $('join-error'),
  codeBtn: $('code-btn'), status: $('status'), statusText: $('status-text'),
  meBtn: $('me-btn'), clearBtn: $('clear-btn'), leaveBtn: $('leave-btn'),
  log: $('log'), empty: $('empty'), emptyLink: $('empty-link'), emptyCode: $('empty-code'), messages: $('messages'),
  input: $('input'), autocopy: $('autocopy'), composerInfo: $('composer-info'),
  pasteSendBtn: $('paste-send-btn'), sendBtn: $('send-btn'),
  toast: $('toast'), dropOverlay: $('drop-overlay'),
};

/* ───────── State ───────── */
let room = null;          // current room code
let peer = null;          // current Peer instance
let role = null;          // 'host' | 'guest' | null
let generation = 0;       // bumps on every (re)connect so stale callbacks bail out
let retryTimer = null;
let retryDelay = 1500;
let heartbeatTimer = null;
let guestTimeout = null;
const conns = new Map();  // peerId -> { conn, name, lastSeen }
let history = [];         // [{ id, dir: 'in'|'out', text, ts, from, delivered }]
const seenIds = new Set();
let pendingCopy = null;
let unread = 0;
let saveTimer = null;

/* ───────── Utilities ───────── */
function randInt(n) {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] % n;
}

function newRoomCode() {
  const num = String(randInt(10000)).padStart(4, '0');
  return `${WORDS_A[randInt(WORDS_A.length)]}-${WORDS_B[randInt(WORDS_B.length)]}-${num}`;
}

function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Accepts "Amber Otter 4821", "amber-otter-4821" or a full link with #code. */
function normalizeRoom(raw) {
  let s = String(raw || '').trim();
  const hash = s.indexOf('#');
  if (hash !== -1) s = s.slice(hash + 1);
  try { s = decodeURIComponent(s); } catch { /* keep as-is */ }
  s = s.toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return s.length >= 3 && s.length <= 48 && ROOM_RE.test(s) ? s : null;
}

function roomLink(code) {
  return `${location.origin}${location.pathname}#${code}`;
}

function guessDeviceName() {
  const ua = navigator.userAgent;
  const os = /Windows/.test(ua) ? 'Windows'
    : /iPhone|iPad/.test(ua) ? 'iPhone'
    : /Android/.test(ua) ? 'Android'
    : /CrOS/.test(ua) ? 'ChromeOS'
    : /Mac OS X|Macintosh/.test(ua) ? 'Mac'
    : /Linux/.test(ua) ? 'Linux' : 'Device';
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /OPR\//.test(ua) ? 'Opera'
    : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari' : '';
  return browser ? `${os} · ${browser}` : os;
}

function deviceName() {
  return localStorage.getItem('td:name') || guessDeviceName();
}

function cleanName(n) {
  return typeof n === 'string' && n.trim() ? n.trim().slice(0, 40) : 'Other device';
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function textStats(text) {
  const bytes = new TextEncoder().encode(text).length;
  const lines = text === '' ? 0 : text.split('\n').length;
  return `${lines} line${lines === 1 ? '' : 's'} · ${formatBytes(bytes)}`;
}

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

let toastTimer = null;
function toast(msg, { error = false, ms = 2600 } = {}) {
  els.toast.textContent = msg;
  els.toast.classList.toggle('error', error);
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, ms);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for browsers or contexts without the async clipboard API.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
    return ok;
  }
}

function flashCopied(btn, label = 'Copy') {
  btn.textContent = 'Copied ✓';
  btn.classList.add('copied');
  setTimeout(() => { btn.textContent = label; btn.classList.remove('copied'); }, 1400);
}

/* ───────── Status ───────── */
function setStatus(state, text) {
  els.status.dataset.state = state;
  els.statusText.textContent = text;
}

function refreshStatus() {
  const open = [...conns.values()];
  if (open.length) {
    const names = open.map((c) => c.name).join(', ');
    setStatus('connected', `Connected to ${names}`);
  } else if (role === 'host') {
    setStatus('waiting', 'Waiting for the other computer…');
  }
  updateSendState();
}

function updateSendState() {
  const hasText = els.input.value.length > 0;
  els.sendBtn.disabled = !hasText;
  els.composerInfo.textContent = hasText ? textStats(els.input.value) : '';
}

/* ───────── Connection management ───────── */
function teardown() {
  generation++;
  clearTimeout(retryTimer);
  clearTimeout(guestTimeout);
  clearInterval(heartbeatTimer);
  retryTimer = guestTimeout = heartbeatTimer = null;
  for (const { conn } of conns.values()) {
    try { conn.close(); } catch { /* ignore */ }
  }
  conns.clear();
  if (peer) {
    try { peer.destroy(); } catch { /* ignore */ }
    peer = null;
  }
  role = null;
}

function scheduleRetry(reason) {
  if (!room) return;
  teardown();
  setStatus('connecting', reason || 'Reconnecting…');
  const delay = retryDelay;
  retryDelay = Math.min(retryDelay * 1.6, 10000);
  retryTimer = setTimeout(connect, delay);
}

function connect() {
  teardown();
  if (!room) return;
  const gen = generation;
  setStatus('connecting', 'Connecting to the pairing server…');

  const p = new Peer(ID_PREFIX + room, PEER_OPTS);
  peer = p;
  wirePeer(p, gen);

  p.on('open', () => {
    if (gen !== generation) return;
    role = 'host';
    retryDelay = 1500;
    startHeartbeat(gen);
    refreshStatus();
  });
}

function joinAsGuest(gen) {
  if (gen !== generation) return;
  const p = new Peer(PEER_OPTS);
  peer = p;
  wirePeer(p, gen);
  setStatus('connecting', 'Found the room, connecting to the other computer…');

  p.on('open', () => {
    if (gen !== generation) return;
    role = 'guest';
    const conn = p.connect(ID_PREFIX + room, {
      reliable: true,
      metadata: { name: deviceName() },
    });
    wireConn(conn, gen);
    startHeartbeat(gen);
    guestTimeout = setTimeout(() => {
      if (gen === generation && conns.size === 0) {
        scheduleRetry("Couldn't reach the other computer. Retrying…");
      }
    }, GUEST_CONNECT_TIMEOUT_MS);
  });
}

function wirePeer(p, gen) {
  p.on('connection', (conn) => {
    if (gen !== generation) { conn.close(); return; }
    wireConn(conn, gen);
  });

  p.on('disconnected', () => {
    // Lost the broker connection (sleep, network blip). Open data channels keep
    // working; reconnecting just lets new devices find us again.
    if (gen !== generation || p.destroyed) return;
    setTimeout(() => {
      if (gen === generation && !p.destroyed && p.disconnected) {
        try { p.reconnect(); } catch { /* error handler deals with it */ }
      }
    }, 1000);
  });

  p.on('error', (err) => {
    if (gen !== generation) return;
    const type = err && err.type;
    console.warn('[TextDrop] peer error:', type, err);
    switch (type) {
      case 'unavailable-id':
        // Someone else already hosts this room, so join as a guest.
        teardown();
        joinAsGuest(generation);
        break;
      case 'peer-unavailable':
        // The host left between our ID check and connect. Try again, maybe as host.
        scheduleRetry('The other computer left. Reconnecting…');
        break;
      case 'browser-incompatible':
        teardown();
        setStatus('error', 'This browser does not support WebRTC data channels.');
        break;
      case 'network':
      case 'server-error':
      case 'socket-error':
      case 'socket-closed':
        scheduleRetry("Can't reach the pairing server. Retrying…");
        break;
      default:
        scheduleRetry('Connection problem. Retrying…');
    }
  });
}

function wireConn(conn, gen) {
  conn.on('open', () => {
    if (gen !== generation) { conn.close(); return; }
    clearTimeout(guestTimeout);
    const name = cleanName(conn.metadata && conn.metadata.name);
    conns.set(conn.peer, { conn, name, lastSeen: Date.now() });
    retryDelay = 1500;
    safeSend(conn, { t: 'hello', name: deviceName() });
    refreshStatus();
  });

  conn.on('data', (data) => {
    if (gen !== generation) return;
    handleData(conn, data);
  });

  const onGone = () => {
    if (gen !== generation) return;
    if (!conns.delete(conn.peer) && role === 'host') return;
    if (role === 'guest') {
      scheduleRetry('The other computer disconnected. Reconnecting…');
    } else {
      refreshStatus();
    }
  };
  conn.on('close', onGone);
  conn.on('error', (e) => { console.warn('[TextDrop] connection error:', e); onGone(); });
}

function safeSend(conn, obj) {
  try {
    if (conn.open) { conn.send(obj); return true; }
  } catch (e) {
    console.warn('[TextDrop] send failed:', e);
  }
  return false;
}

function startHeartbeat(gen) {
  clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => {
    if (gen !== generation) return;
    const now = Date.now();
    for (const [id, c] of conns) {
      if (now - c.lastSeen > DEAD_AFTER_MS) {
        console.warn('[TextDrop] no heartbeat from', id, '- dropping');
        conns.delete(id);
        try { c.conn.close(); } catch { /* ignore */ }
        if (role === 'guest') { scheduleRetry('Lost the other computer. Reconnecting…'); return; }
        refreshStatus();
      } else {
        safeSend(c.conn, { t: 'ping' });
      }
    }
  }, HEARTBEAT_MS);
}

/* ───────── Protocol ───────── */
function handleData(conn, data) {
  if (!data || typeof data !== 'object') return;
  const entry = conns.get(conn.peer);
  if (entry) entry.lastSeen = Date.now();

  switch (data.t) {
    case 'hello':
      if (entry) { entry.name = cleanName(data.name); refreshStatus(); }
      break;
    case 'ping':
      break;
    case 'ack':
      if (typeof data.id === 'string') markDelivered(data.id);
      break;
    case 'msg': {
      if (typeof data.id !== 'string' || typeof data.text !== 'string') return;
      safeSend(conn, { t: 'ack', id: data.id });
      if (seenIds.has(data.id)) return;
      const msg = {
        id: data.id,
        dir: 'in',
        text: data.text,
        ts: Date.now(),
        from: cleanName(data.from || (entry && entry.name)),
      };
      // Host relays to any other guests in the room.
      if (role === 'host') {
        for (const [id, c] of conns) if (id !== conn.peer) safeSend(c.conn, data);
      }
      addMessage(msg, true);
      onIncoming(msg);
      break;
    }
  }
}

function sendText(text) {
  if (!text) return false;
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > MAX_TEXT_BYTES) {
    toast(`That's ${formatBytes(bytes)}. The limit is ${formatBytes(MAX_TEXT_BYTES)}.`, { error: true });
    return false;
  }
  const open = [...conns.values()].filter((c) => c.conn.open);
  if (!open.length) {
    toast('Not connected yet. Open the room link on the other computer first.', { error: true, ms: 3500 });
    return false;
  }
  const msg = { id: uid(), dir: 'out', text, ts: Date.now(), from: deviceName(), delivered: false };
  const wire = { t: 'msg', id: msg.id, text, from: msg.from };
  let sent = 0;
  for (const c of open) if (safeSend(c.conn, wire)) sent++;
  if (!sent) {
    toast('Sending failed. Try again in a moment.', { error: true });
    return false;
  }
  addMessage(msg, true);
  return true;
}

/* ───────── Messages UI ───────── */
function addMessage(msg, fresh) {
  seenIds.add(msg.id);
  history.push(msg);
  if (history.length > MAX_HISTORY) {
    const removed = history.splice(0, history.length - MAX_HISTORY);
    for (const r of removed) {
      const li = els.messages.querySelector(`[data-id="${CSS.escape(r.id)}"]`);
      if (li) li.remove();
    }
  }
  const nearBottom = els.log.scrollHeight - els.log.scrollTop - els.log.clientHeight < 120;
  els.messages.appendChild(renderMessage(msg, fresh));
  els.empty.hidden = true;
  if (nearBottom || msg.dir === 'out') els.log.scrollTop = els.log.scrollHeight;
  saveHistory();
}

function renderMessage(msg, fresh) {
  const li = document.createElement('li');
  li.className = `msg ${msg.dir}${fresh ? ' fresh' : ''}`;
  li.dataset.id = msg.id;

  const head = document.createElement('div');
  head.className = 'msg-head';

  const from = document.createElement('span');
  from.className = 'msg-from';
  from.textContent = msg.dir === 'out' ? 'You' : msg.from;

  const meta = document.createElement('span');
  meta.className = 'msg-meta';
  meta.textContent = `${formatTime(msg.ts)} · ${textStats(msg.text)}`;

  head.append(from, meta);

  if (msg.dir === 'out') {
    const st = document.createElement('span');
    st.className = `msg-state ${msg.delivered ? 'done' : 'pending'}`;
    st.textContent = msg.delivered ? '✓ delivered' : 'sending…';
    head.append(st);
  }

  const actions = document.createElement('div');
  actions.className = 'msg-actions';

  const wrapBtn = document.createElement('button');
  wrapBtn.type = 'button';
  wrapBtn.className = 'btn btn-ghost btn-small';
  wrapBtn.textContent = 'Wrap';
  wrapBtn.title = 'Toggle line wrapping';
  wrapBtn.addEventListener('click', () => li.classList.toggle('wrap'));

  const expandBtn = document.createElement('button');
  expandBtn.type = 'button';
  expandBtn.className = 'btn btn-ghost btn-small';
  expandBtn.textContent = 'Expand';
  expandBtn.hidden = true;
  expandBtn.addEventListener('click', () => {
    const on = li.classList.toggle('expanded');
    expandBtn.textContent = on ? 'Collapse' : 'Expand';
  });

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'btn btn-small';
  copyBtn.textContent = 'Copy';
  copyBtn.addEventListener('click', async () => {
    if (await copyText(msg.text)) flashCopied(copyBtn);
    else toast('Copy failed. Select the text and press Ctrl+C.', { error: true });
  });

  actions.append(wrapBtn, expandBtn, copyBtn);
  head.append(actions);

  const body = document.createElement('pre');
  body.className = 'msg-body';
  body.textContent = msg.text; // never innerHTML: this is untrusted text from another device

  li.append(head, body);

  requestAnimationFrame(() => {
    if (body.scrollHeight > body.clientHeight + 4) expandBtn.hidden = false;
  });
  return li;
}

function markDelivered(id) {
  const msg = history.find((m) => m.id === id && m.dir === 'out');
  if (!msg || msg.delivered) return;
  msg.delivered = true;
  const st = els.messages.querySelector(`[data-id="${CSS.escape(id)}"] .msg-state`);
  if (st) { st.className = 'msg-state done'; st.textContent = '✓ delivered'; }
  saveHistory();
}

function renderHistory() {
  els.messages.replaceChildren(...history.map((m) => renderMessage(m, false)));
  els.empty.hidden = history.length > 0;
  els.log.scrollTop = els.log.scrollHeight;
}

function onIncoming(msg) {
  if (document.hidden) {
    unread++;
    document.title = `(${unread}) New text · TextDrop`;
  }
  if (!els.autocopy.checked) return;
  navigator.clipboard.writeText(msg.text).then(
    () => { pendingCopy = null; toast(`Copied incoming text (${textStats(msg.text)})`); },
    () => {
      // Without focus or a recent click, browsers block clipboard writes.
      // Copy on the next click or focus instead.
      pendingCopy = msg.text;
      toast('New text arrived. Click anywhere on the page to copy it.', { ms: 4000 });
    },
  );
}

function flushPendingCopy() {
  if (pendingCopy == null) return;
  const text = pendingCopy;
  navigator.clipboard.writeText(text).then(() => {
    if (pendingCopy === text) pendingCopy = null;
    toast(`Copied incoming text (${textStats(text)})`);
  }, () => { /* still blocked, so wait for a real click */ });
}

/* ───────── History (sessionStorage only: this tab, cleared when it closes) ───────── */
function historyKey() { return `td:history:${room}`; }

function loadHistory() {
  history = [];
  seenIds.clear();
  try {
    const raw = sessionStorage.getItem(historyKey());
    if (raw) history = JSON.parse(raw).filter((m) => m && typeof m.text === 'string' && typeof m.id === 'string');
  } catch { history = []; }
  for (const m of history) seenIds.add(m.id);
}

function saveHistory() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!room) return;
    let list = history;
    while (true) {
      try {
        sessionStorage.setItem(historyKey(), JSON.stringify(list));
        return;
      } catch {
        if (list.length <= 1) { sessionStorage.removeItem(historyKey()); return; }
        list = list.slice(Math.ceil(list.length / 2)); // over quota: keep the newer half
      }
    }
  }, 300);
}

/* ───────── Screens ───────── */
function enterRoom(code) {
  room = code;
  document.title = 'TextDrop';
  els.home.hidden = true;
  els.room.hidden = false;
  els.codeBtn.textContent = code;
  els.emptyLink.textContent = roomLink(code);
  els.emptyCode.textContent = code;
  els.meBtn.textContent = `You: ${deviceName()}`;
  loadHistory();
  renderHistory();
  retryDelay = 1500;
  connect();
  updateSendState();
  els.input.focus();
}

function showHome() {
  teardown();
  room = null;
  els.room.hidden = true;
  els.home.hidden = false;
  els.joinError.hidden = true;
  document.title = 'TextDrop';
}

function route() {
  const code = normalizeRoom(location.hash);
  if (code) {
    if (code !== room) enterRoom(code);
  } else {
    showHome();
  }
}

/* ───────── Events ───────── */
els.createBtn.addEventListener('click', () => { location.hash = newRoomCode(); });

els.joinForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const code = normalizeRoom(els.joinInput.value);
  if (!code) {
    els.joinError.textContent = 'That doesn\'t look like a room code. It should look like "amber-otter-4821".';
    els.joinError.hidden = false;
    return;
  }
  els.joinInput.value = '';
  location.hash = code;
});

els.leaveBtn.addEventListener('click', () => {
  if (room) sessionStorage.removeItem(historyKey());
  history = [];
  location.hash = '';
});

els.clearBtn.addEventListener('click', () => {
  history = [];
  els.messages.replaceChildren();
  els.empty.hidden = false;
  saveHistory();
});

els.meBtn.addEventListener('click', () => {
  const name = prompt('Name this device (the other computer sees this):', deviceName());
  if (name === null) return;
  const clean = name.trim().slice(0, 40);
  if (clean) localStorage.setItem('td:name', clean); else localStorage.removeItem('td:name');
  els.meBtn.textContent = `You: ${deviceName()}`;
  for (const c of conns.values()) safeSend(c.conn, { t: 'hello', name: deviceName() });
});

for (const btn of [els.codeBtn, els.emptyLink]) {
  btn.addEventListener('click', async () => {
    if (await copyText(roomLink(room))) toast('Room link copied');
  });
}

function doSend() {
  if (sendText(els.input.value)) {
    els.input.value = '';
    autosize();
    updateSendState();
  }
  els.input.focus();
}

els.sendBtn.addEventListener('click', doSend);

els.input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    doSend();
  }
});

function autosize() {
  els.input.style.height = 'auto';
  els.input.style.height = `${els.input.scrollHeight + 2}px`;
}
els.input.addEventListener('input', () => { autosize(); updateSendState(); });

els.pasteSendBtn.addEventListener('click', async () => {
  let text;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    toast('The browser blocked reading the clipboard. Paste with Ctrl+V, then press Ctrl+Enter.', { error: true, ms: 4000 });
    els.input.focus();
    return;
  }
  if (!text) { toast('Your clipboard is empty.'); return; }
  sendText(text);
});

els.autocopy.checked = localStorage.getItem('td:autocopy') === '1';
els.autocopy.addEventListener('change', () => {
  localStorage.setItem('td:autocopy', els.autocopy.checked ? '1' : '0');
  if (!els.autocopy.checked) pendingCopy = null;
});

document.addEventListener('pointerdown', flushPendingCopy, true);
window.addEventListener('focus', flushPendingCopy);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { unread = 0; document.title = 'TextDrop'; }
});

/* Drag & drop a text file into the composer. */
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!room || !e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
  dragDepth++;
  els.dropOverlay.hidden = false;
});
window.addEventListener('dragleave', () => {
  if (--dragDepth <= 0) { dragDepth = 0; els.dropOverlay.hidden = true; }
});
window.addEventListener('dragover', (e) => { if (room) e.preventDefault(); });
window.addEventListener('drop', async (e) => {
  if (!room) return;
  e.preventDefault();
  dragDepth = 0;
  els.dropOverlay.hidden = true;
  const file = e.dataTransfer && e.dataTransfer.files[0];
  if (!file) return;
  if (file.size > MAX_TEXT_BYTES) { toast('That file is too big.', { error: true }); return; }
  const text = await file.text();
  els.input.value = els.input.value ? `${els.input.value}\n${text}` : text;
  autosize();
  updateSendState();
  els.input.focus();
  toast(`Loaded ${file.name}. Press Ctrl+Enter to send.`);
});

window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', () => { if (peer) peer.destroy(); });

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* offline install is optional */ });
}

route();
