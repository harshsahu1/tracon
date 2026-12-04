'use strict';
/* Tracon live data: connects to tracond on your Mac, turns each Terminal tab into a strip,
   and sends what you tap back to the Mac. */

const $ = (q, el = document) => el.querySelector(q);
const $$ = (q, el = document) => Array.from(el.querySelectorAll(q));
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const short = (t, n) => { t = String(t || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const SEC = 1e3, MIN = 6e4, HR = 36e5, DAY = 864e5;
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
const LABEL = { hold: 'WAITING', land: 'LANDED', enr: 'WORKING', park: 'IDLE' };
const SQ_WHY = {
  '7700': 'Tracon flags a session when the same command fails 3 times in a row. It keeps running and using context until you step in.',
  '7600': 'Tracon flags a session that shows no new output for 10 minutes while it is working.',
};

let skew = 0;                         // Mac clock minus iPad clock
const now = () => Date.now() + skew;
let selId = null, scoping = false, wantSel = null;
let host = '', hookCount = 0, macError = null;
const S = [];                         // Claude sessions
const G = [];                         // other tabs ("ground")
const find = id => S.find(s => s.id === id) || G.find(g => g.id === id) || null;

function dur(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 3600) return `${Math.floor(s / 60)}:${pad(s % 60)}`;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  if (h < 24) return `${h}h ${pad(m)}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
function durShort(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 3600) return `${Math.floor(s / 60)}:${pad(s % 60)}`;
  const h = Math.floor(s / 3600);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// Folder code for callsigns: billing-api -> BIA, docs -> DOC, MyApp -> MYA.
function codeOf(folder) {
  if (!folder) return 'TTY';
  const w = folder.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean);
  const c = w.length > 1 ? w[0].slice(0, 2) + w[1][0] : w[0].slice(0, 3);
  return c.toUpperCase().padEnd(3, 'X');
}
const typeOf = m => (m ? m.replace(/^(\w)\w*\s+(\d+)(?:\.(\d+))?.*/, (x, a, b, c) => a.toUpperCase() + b + (c || '')) : '—');

/* ---------- token ---------- */
function getToken() { try { return localStorage.getItem('tracon.token') || ''; } catch (e) { return ''; } }
function setToken(t) { try { if (t) localStorage.setItem('tracon.token', t); else localStorage.removeItem('tracon.token'); } catch (e) { /* storage blocked */ } }

async function api(path, body) {
  const r = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + getToken() },
    body: body ? JSON.stringify(body) : undefined,
  });
  let j = {};
  try { j = await r.json(); } catch (e) { /* empty */ }
  if (r.status === 401) { setToken(''); showPair(); }
  if (!r.ok) throw new Error(j.error || `The Mac answered ${r.status}`);
  return j;
}
async function act(body, okMsg) {
  try { await api('/api/act', body); if (okMsg) toast(okMsg); }
  catch (e) { toast(e.message); }
}

/* ---------- live state ---------- */
function toFlight(t, prev) {
  const s = {
    id: t.tty, tty: t.tty, repo: t.folder || t.tty, cwd: t.cwd, branch: t.branch, model: t.model, type: typeOf(t.model),
    state: t.status || 'park', kind: null, req: null, ask: null, sq: null,
    since: t.since, start: t.started, title: t.title,
    task: t.task || t.title || (t.report || t.status === 'enr' ? `Session in ${t.folder || t.tty}` : 'No prompt yet'),
    report: t.report || '', fuel: t.fuel, ctx: t.ctxTokens, mode: t.mode, hooks: t.hooks, shells: t.shells,
    rib: t.rib || [], changed: t.changed || [], term: t.screen || [], spinner: t.spinner, done: t.done, steps: t.steps || [],
    act: t.now ? { tool: t.now.tool, target: t.now.target, kind: t.now.kind || 'r' }
      : t.spinner ? { tool: t.spinner.verb.replace('…', ''), target: t.spinner.info, kind: 'r' } : { tool: '', target: '', kind: 'r' },
    fresh: prev ? prev.fresh : 0,
  };
  const h = t.hold;
  if (h && h.kind === 'sq') { s.state = 'hold'; s.kind = 'sq'; s.sq = { code: h.code, text: h.text, detail: h.detail }; s.since = h.at || s.since; }
  else if (h && s.state === 'hold') {
    s.kind = h.kind;
    if (h.kind === 'perm') s.req = { tool: h.title || 'Permission', cmd: h.detail || '', why: h.desc || '', q: h.question, options: h.options, selected: h.selected };
    else s.ask = { q: h.question || h.title, title: h.title, desc: h.desc, opts: h.options, selected: h.selected };
  }
  if (s.state === 'hold' && (!prev || prev.state !== 'hold')) s.fresh = Date.now();
  return s;
}

function applyState(st) {
  host = st.host; hookCount = st.hooks; macError = st.error;
  const before = new Map(S.map(s => [s.id, s]));
  const flights = st.tabs.filter(t => t.kind === 'claude').map(t => toFlight(t, before.get(t.tty)));
  const n = {};
  flights.forEach(s => { const c = codeOf(s.repo); n[c] = (n[c] || 0) + 1; s.call = `${c} ${n[c]}`; });
  for (const s of flights) {
    const p = before.get(s.id);
    if (p && p.state !== 'hold' && s.state === 'hold' && s.id !== selId) toast(`${s.call} needs you`);
  }
  S.length = 0; S.push(...flights);
  G.length = 0;
  for (const t of st.tabs) if (t.kind === 'ground') {
    G.push({ id: t.tty, ground: true, tty: t.tty, cmd: t.cmd, where: t.cwd ? t.cwd.split('/').pop() || t.cwd : 'home', start: t.started,
      state: t.status === 'run' ? 'run' : 'idle', note: t.status === 'run' ? `Running ${t.cmd}` : 'An idle shell. Type a command below to run it in this tab.', lines: t.screen || [] });
  }
  if (wantSel && find(wantSel)) { selId = wantSel; wantSel = null; }   // a link like ?s=ttys003 opens that tab
  if (!find(selId)) { const first = S.filter(s => s.state === 'hold')[0] || S[0] || G[0]; selId = first ? first.id : null; }
  queue(true, true);
}

/* ---------- what you can do (each one becomes keystrokes in that Terminal tab) ---------- */
function allow(s) {
  if (!s || s.state !== 'hold' || s.kind !== 'perm') return;
  act({ action: 'choose', tty: s.tty, index: 0, expect: s.req.options[0] }, `${s.call}: ${short(s.req.options[0], 40)}`);
}
function deny(s) {
  if (!s || s.state !== 'hold') return;
  if (s.kind === 'sq') return interrupt(s);
  const opts = (s.req && s.req.options) || (s.ask && s.ask.opts) || [];
  const i = opts.findIndex(o => /^no\b/i.test(o));
  if (i >= 0) act({ action: 'choose', tty: s.tty, index: i, expect: opts[i] }, `${s.call}: ${short(opts[i], 40)}`);
  else act({ action: 'cancel', tty: s.tty }, `Cancelled the menu in ${s.call}`);
}
function answer(s, i) {
  if (!s || s.state !== 'hold' || s.kind === 'sq') return;
  const opts = (s.req && s.req.options) || (s.ask && s.ask.opts) || [];
  if (opts[i] == null) return;
  act({ action: 'choose', tty: s.tty, index: i, expect: opts[i] }, `${s.call}: ${short(opts[i], 44)}`);
}
function interrupt(s) { if (s && !s.ground) act({ action: 'cancel', tty: s.tty }, `Stopped ${s.call}`); }
function letGo(s) { if (s) act({ action: 'unsquawk', tty: s.tty }, `${s.call} continues. Tracon flags it again if it keeps failing.`); }
function summarize(s) { if (s) act({ action: 'cancel', tty: s.tty }).then(() => setTimeout(() => api('/api/act', { action: 'send', tty: s.tty, text: 'Summarize what is failing and what you tried.' }).catch(e => toast(e.message)), 1800)); }
function send(s, text) {
  if (!s || s.ground) return;
  const v = String(text || '').trim();
  if (!v) return;
  if (s.state === 'hold' && s.kind !== 'sq') { toast('Pick one of the options first.'); return; }
  act({ action: 'send', tty: s.tty, text: v }, `Sent to ${s.call}`);
}
// A message with images: they were uploaded already; tracond pastes them into the prompt as [Image #n].
async function sendRich(s, text, images) {
  if (!s || s.ground) return false;
  try {
    await api('/api/act', { action: 'send', tty: s.tty, text, images });
    const n = images.length;
    toast(n ? `Sent ${n === 1 ? 'an image' : n + ' images'} to ${s.call}` : `Sent to ${s.call}`);
    return true;
  } catch (e) { toast(e.message); return false; }
}
function park(s) { if (s && s.state === 'land') act({ action: 'park', tty: s.tty }, `${s.call} marked as reviewed`); }
function focusMac(s) { if (s) act({ action: 'focus', tty: s.tty }, `${s.tty} is in front on your Mac`); }
function groundStop(g) { if (g && g.ground) act({ action: 'ctrlc', tty: g.tty }, `Sent Ctrl-C to ${g.tty}`); }
function groundSend(g, v) { if (g && g.ground) act({ action: 'send', tty: g.tty, text: v }, `Typed into ${g.tty}`); }

/* ---------- connection ---------- */
let es = null;
// How this iPad reaches the Mac, from the address it opened.
function via() {
  const h = location.hostname;
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return 'on this Mac';
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) || /\.ts\.net$/.test(h) || (!h.includes('.') && !h.includes(':'))) return 'via Tailscale';
  return 'on Wi-Fi';
}
function setConn(kind, text) {
  const c = $('#conn');
  c.className = 'conn' + (kind === 'on' ? ' on' : kind === 'off' ? ' off' : '');
  $('#connName').textContent = text;
  $('#connVia').textContent = kind === 'on' ? via() : '';
}
function connect() {
  const m = location.hash.match(/^#token=([\w-]+)/);
  if (m) { setToken(m[1]); try { history.replaceState(null, '', location.pathname); } catch (e) { /* not allowed */ } }
  const tok = getToken();
  if (!tok) { setConn('off', 'Not paired'); showPair(); return; }
  if (/[?&]once=1/.test(location.search)) {   // one-shot load, used for screenshots
    fetch('/api/state', { headers: { authorization: 'Bearer ' + tok } }).then(r => r.json()).then(st => { applyState(st); setConn('on', st.host); });
    return;
  }
  if (es) es.close();
  setConn('wait', 'Connecting…');
  es = new EventSource('/api/events?token=' + encodeURIComponent(tok));
  es.addEventListener('state', e => {
    const m = JSON.parse(e.data);
    skew = m.now - Date.now();
    applyState(m.state);
    setConn(m.state.error ? 'wait' : 'on', m.state.error ? short(m.state.error, 40) : m.state.host);
    $('#conn').title = m.state.error ? `Your Mac says: ${m.state.error}. The list may be a few seconds old.` : 'Connected to your Mac';
  });
  es.onerror = async () => {
    setConn('wait', 'Reconnecting…');
    try {
      const r = await fetch('/api/state', { headers: { authorization: 'Bearer ' + tok } });
      if (r.status === 401) { es.close(); setToken(''); setConn('off', 'Not paired'); showPair(); }
    } catch (err) { setConn('off', 'Mac not reachable'); }
  };
}
