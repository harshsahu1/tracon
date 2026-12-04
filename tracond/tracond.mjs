#!/usr/bin/env node
// tracond: watches your Terminal tabs and Claude Code sessions and serves the Tracon board to your iPad.
import http from 'node:http';
import { readFile, writeFile, mkdir, readdir, stat, open, rename, rm } from 'node:fs/promises';
import { watchFile } from 'node:fs';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { snapshot, typeInto, focusTab, readTab, openNew, shq } from './lib/terminal.mjs';
import { parseClaude, lastLines } from './lib/screen.mjs';
import { readTranscript, contextWindow, modelLabel } from './lib/transcript.mjs';
import { refresh as statsRefresh, summary as statsSummary, scanning as statsScanning } from './lib/stats.mjs';
import { configDirs } from './lib/accounts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI = path.resolve(HERE, '../ui');
const HOME = os.homedir();
const DIR = path.join(HOME, '.tracon');
const CONF = path.join(DIR, 'config.json');
const UPLOADS = path.join(DIR, 'uploads'); // images sent from the iPad, kept for 7 days
const PORT = +(process.env.TRACON_PORT || 7878);
const SLOT = 20_000, HIST = 29;
const RANK = { '.': 0, w: 1, r: 2, b: 3, e: 4, c: 5, x: 6 };
const strongest = (a, b) => (!a ? b : RANK[b] > RANK[a] ? b : a);
const tilde = p => (p ? p.replace(HOME, '~') : p);

/* ---------- config, pairing, auth ---------- */
// ~/.tracon/config.json holds { tokens: [{ hash, name, created }], access: 'lan' | 'tailscale' }.
// tracond re-reads it whenever it changes, so removing a device or changing access needs no restart.
let conf = { tokens: [], access: 'lan' };
const sha = s => createHash('sha256').update(String(s)).digest('hex');
async function loadConf() {
  let c = {};
  try { c = JSON.parse(await readFile(CONF, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') { console.log(`  Could not read ${tilde(CONF)} (${e.message}). Keeping the current settings.`); return; } }
  const before = conf.access;
  conf = { ...c, tokens: Array.isArray(c.tokens) ? c.tokens : [], access: c.access === 'tailscale' ? 'tailscale' : 'lan' };
  if (conf.access !== before) console.log(`  Access: ${conf.access === 'tailscale' ? 'only this Mac and devices on Tailscale' : 'this Mac, this network and Tailscale'}.`);
  // Close live boards whose device was removed, or that may no longer connect.
  for (const res of clients) if (!conf.tokens.some(x => x.hash === res.tokenHash) || !allowedPeer(res.socket)) res.end();
}
async function saveConf() {
  await mkdir(DIR, { recursive: true, mode: 0o700 });
  await writeFile(CONF + '.tmp', JSON.stringify(conf, null, 2), { mode: 0o600 });
  await rename(CONF + '.tmp', CONF); // atomic, so a reload never sees half a file
}
function tokenOf(req, url) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : url.searchParams.get('token') || '';
}
const authed = (req, url) => { const t = tokenOf(req, url); return !!t && conf.tokens.some(x => x.hash === sha(t)); };

let pair = null, lastCodeAt = 0;
function newCode() {
  pair = { code: String(randomInt(0, 1e6)).padStart(6, '0'), until: Date.now() + 15 * 60e3, fails: 0 };
  lastCodeAt = Date.now();
  console.log(`\n  Pairing code: ${pair.code}   (type it on the iPad, valid for 15 minutes)\n`);
  execFile('osascript', ['-e', `display notification "Pairing code ${pair.code}" with title "Tracon"`], () => {});
}

/* ---------- processes (tty -> claude pid, foreground command, start time, folder) ---------- */
function etimeMs(s) {
  const m = String(s).match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/);
  return m ? ((+(m[1] || 0) * 24 + +(m[2] || 0)) * 3600 + +m[3] * 60 + +m[4]) * 1000 : 0;
}
function psAll() {
  return new Promise(res => execFile('ps', ['-A', '-o', 'pid=,tty=,stat=,etime=,command='], { maxBuffer: 16e6 }, (e, out) => {
    const by = new Map();
    if (!e) for (const line of out.split('\n')) {
      const m = line.match(/^\s*(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.*)$/);
      if (!m || m[2] === '??') continue;
      if (!by.has(m[2])) by.set(m[2], []);
      by.get(m[2]).push({ pid: +m[1], stat: m[3], etime: etimeMs(m[4]), cmd: m[5] });
    }
    res(by);
  }));
}
const cwdCache = new Map();
function cwdOf(pid) {
  if (cwdCache.has(pid)) return Promise.resolve(cwdCache.get(pid));
  return new Promise(res => execFile('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], (e, out) => {
    const m = !e && out.match(/^n(.+)$/m);
    const v = m ? m[1] : null;
    cwdCache.set(pid, v); res(v);
  }));
}
const SHELL = /^(-?(zsh|bash|fish|sh)|login|ps)$/;
const pretty = cmd => { const [a0, ...rest] = cmd.split(' '); return [path.basename(a0), ...rest].join(' ').slice(0, 120); };

/* ---------- tab records ---------- */
const tabs = new Map();
const sessions = new Map(); // session id -> tty
let hookCount = 0, lastError = null;

function record(tty) {
  return { tty, isClaude: false, status: null, since: Date.now(), rib: Array(HIST).fill('.'), bucket: null, changed: new Map(),
    tool: null, toolAt: 0, task: null, report: null, session: null, info: null, cwd: null, pid: null, started: null, steps: [],
    parked: false, fails: [], squawk: null, muteUntil: 0, bodySig: '', bodyAt: Date.now(), screen: null, text: '' };
}
function doneAt(s, t) {
  const m = String(s).match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!m) return null;
  let h = +m[1] % 12; if (m[3] && m[3].toUpperCase() === 'PM') h += 12; if (!m[3]) h = +m[1];
  const d = new Date(t); d.setHours(h, +m[2], 0, 0);
  if (d.getTime() > t + 60e3) d.setDate(d.getDate() - 1);
  return d.getTime();
}

function updateClaude(r, t) {
  const sc = parseClaude(r.text);
  r.screen = sc;
  const prev = r.status;
  let st;
  if (sc.state === 'menu') st = 'hold';
  else if (sc.state === 'working') st = 'enr';
  else if (prev === 'enr' || prev === 'hold') st = 'land';
  else if (prev === 'land') st = r.parked || t - r.since > 45 * 60e3 ? 'park' : 'land';
  else if (prev === 'park') st = 'park';
  else {
    const at = sc.done ? doneAt(sc.done.at, t) : null;
    r.status = at && t - at < 20 * 60e3 ? 'land' : 'park';
    r.since = at || t;
    r.sinceUnknown = !at;
    return;
  }
  if (st !== prev) { r.status = st; r.since = t; r.sinceUnknown = false; if (st !== 'park') r.parked = false; if (st === 'enr' && prev !== 'hold') r.changed.clear(); }
  // Squawk 7600: working, but nothing on screen has changed for 10 minutes (spinner line ignored).
  const sig = r.text.split('\n').filter(l => !/…\s+\(|esc to interrupt/.test(l)).join('\n');
  if (sig !== r.bodySig) { r.bodySig = sig; r.bodyAt = t; }
  if (st === 'enr' && t - r.bodyAt > 10 * 60e3 && t > r.muteUntil && !r.squawk) {
    r.squawk = { code: '7600', text: 'No new output for 10 minutes while working', detail: sc.spinner ? `${sc.spinner.verb} (${sc.spinner.info})` : '', at: t };
  }
  if (st !== 'enr' && r.squawk && r.squawk.code === '7600') r.squawk = null;
}

function updateGround(r, procs, t) {
  const fg = (procs || []).filter(p => p.stat.includes('+') && !SHELL.test(path.basename(p.cmd.split(' ')[0])));
  const p = fg[0];
  r.status = p ? 'run' : 'idle';
  r.cmd = p ? pretty(p.cmd) : 'shell';
  r.started = p ? t - p.etime : null;
  if (p && !r.cwd) cwdOf(p.pid).then(c => { r.cwd = c; });
}

let polling = false;
async function poll() {
  if (polling) return;
  polling = true;
  try {
    const [snap, ps] = await Promise.all([snapshot(), psAll()]);
    const t = Date.now(), seen = new Set();
    for (const s of snap) {
      seen.add(s.tty);
      let r = tabs.get(s.tty);
      if (!r) { r = record(s.tty); tabs.set(s.tty, r); }
      r.win = s.win; r.text = s.text;
      const procs = ps.get(s.tty) || [];
      const claude = procs.find(p => /(^|\/)claude(\s|$)/.test(p.cmd) && !/--chrome-native-host/.test(p.cmd));
      const isClaude = !!claude || s.procs.includes('claude');
      if (isClaude !== r.isClaude) { Object.assign(r, record(s.tty), { win: s.win, text: s.text }); r.isClaude = isClaude; }
      if (isClaude) {
        if (claude && claude.pid !== r.pid) { r.pid = claude.pid; r.started = t - claude.etime; r.cwd = await cwdOf(claude.pid); }
        updateClaude(r, t);
        matchTranscript(r).catch(() => {});
        if (r.session && r.session.transcript) readTranscript(r.session.transcript).then(i => { if (i) r.info = i; }).catch(() => {});
      } else updateGround(r, procs, t);
    }
    for (const tty of [...tabs.keys()]) if (!seen.has(tty)) tabs.delete(tty);
    lastError = null;
    changed();
  } catch (e) {
    lastError = e.message;
    console.error('poll:', e.message);
  } finally { polling = false; }
}

setInterval(() => {
  for (const r of tabs.values()) {
    if (!r.isClaude) continue;
    const base = r.status === 'hold' ? 'w' : r.status === 'enr' ? 'r' : '.';
    r.rib.push(r.bucket ? strongest(r.bucket, base) : base);
    if (r.rib.length > HIST) r.rib.splice(0, r.rib.length - HIST);
    r.bucket = null;
  }
  changed();
}, SLOT);

/* ---------- find a session's transcript before its first hook event ---------- */
const slugOf = cwd => cwd.replace(/[^A-Za-z0-9]/g, '-');
async function readTail(p, n) {
  const st = await stat(p), len = Math.min(st.size, n), fh = await open(p, 'r'), buf = Buffer.alloc(len);
  try { await fh.read(buf, 0, len, st.size - len); } finally { await fh.close(); }
  return buf.toString('utf8');
}
const snip = text => { const m = String(text || '').match(/[A-Za-z0-9][A-Za-z0-9 ,.:;()-]{24,}/); return m ? m[0].slice(0, 48) : null; };
async function matchTranscript(r) {
  if (r.session || !r.cwd || !r.screen || Date.now() - (r.matchAt || 0) < 30e3) return;
  r.matchAt = Date.now();
  const probes = [r.screen.reply, r.screen.prompt].map(snip).filter(Boolean);
  if (!probes.length) return;
  // Each Claude Code account (~/.claude, ~/.claude-p2, …) keeps its own logs; look in all of them.
  const paths = [];
  for (const cfg of await configDirs()) {
    const dir = path.join(cfg, 'projects', slugOf(r.cwd));
    try { for (const f of await readdir(dir)) if (f.endsWith('.jsonl')) paths.push(path.join(dir, f)); } catch { /* none in this account */ }
  }
  if (!paths.length) return;
  const st = (await Promise.all(paths.map(p => stat(p).then(s => ({ p, m: s.mtimeMs }), () => null)))).filter(Boolean);
  const taken = new Set([...tabs.values()].filter(x => x !== r && x.session).map(x => x.session.transcript));
  const hits = [];
  for (const f of st.sort((a, b) => b.m - a.m).slice(0, 10)) {
    if (taken.has(f.p)) continue;
    const tail = await readTail(f.p, 384 * 1024).catch(() => '');
    if (probes.some(s => tail.includes(s))) hits.push(f.p);
  }
  if (hits.length === 1) {
    r.session = { id: path.basename(hits[0], '.jsonl'), transcript: hits[0], guessed: true };
    readTranscript(hits[0]).then(i => { if (i) { r.info = i; changed(); } }).catch(() => {});
  }
}

/* ---------- hook events from Claude Code ---------- */
const KIND = { Read: 'r', Grep: 'r', Glob: 'r', LS: 'r', WebFetch: 'r', WebSearch: 'r', Edit: 'e', Write: 'e', MultiEdit: 'e', NotebookEdit: 'e', Bash: 'b', BashOutput: 'b', Monitor: 'b' };
function target(name, i) {
  i = i || {};
  return String(i.command || i.file_path || i.notebook_path || i.pattern || i.url || i.query || i.path || i.description || i.prompt || '').split('\n')[0].slice(0, 200);
}
function trackChange(r, name, i) {
  if (!i) return;
  const n = s => (s ? String(s).split('\n').length : 0);
  const add = (f, a, d) => {
    const key = r.cwd && f.startsWith(r.cwd + '/') ? f.slice(r.cwd.length + 1) : tilde(f);
    const c = r.changed.get(key) || { a: 0, d: 0 };
    c.a += a; c.d += d; r.changed.delete(key); r.changed.set(key, c);
  };
  if (name === 'Edit') add(i.file_path, n(i.new_string), n(i.old_string));
  else if (name === 'MultiEdit') (i.edits || []).forEach(e => add(i.file_path, n(e.new_string), n(e.old_string)));
  else if (name === 'Write') add(i.file_path, n(i.content), 0);
}
/* Recent steps: the last tool calls of each session (and your prompts), shown on the iPad. */
const nLines = s => (s ? String(s).split('\n').length : 0);
function stepTarget(r, name, i) {
  i = i || {};
  const f = i.file_path || i.notebook_path;
  if (f) return r.cwd && f.startsWith(r.cwd + '/') ? f.slice(r.cwd.length + 1) : tilde(f);
  if (name === 'Grep' || name === 'Glob') return `${i.pattern || ''}${i.path ? ' in ' + tilde(i.path) : ''}`.slice(0, 160);
  return target(name, i).slice(0, 160);
}
function stepMeta(name, i, out) {
  i = i || {}; out = out || {};
  if (name === 'Edit') return `+${nLines(i.new_string)} −${nLines(i.old_string)}`;
  if (name === 'MultiEdit') { let a = 0, d = 0; for (const e of i.edits || []) { a += nLines(e.new_string); d += nLines(e.old_string); } return `+${a} −${d}`; }
  if (name === 'Write') return `+${nLines(i.content)}`;
  if (name === 'Read') return out.file && out.file.numLines ? `${out.file.numLines} lines` : '';
  if (name === 'Grep' || name === 'Glob') return out.numFiles != null ? `${out.numFiles} file${out.numFiles === 1 ? '' : 's'}` : '';
  if (name === 'Bash') return out.interrupted ? 'stopped' : '✓';
  return '';
}
function addStep(r, s) { r.steps.push(s); if (r.steps.length > 12) r.steps.shift(); }
const SYSTEM_PROMPT = /^\s*<(task-notification|system-reminder|local-command-|command-(name|message|args)|bash-(input|stdout|stderr)|user-memory-input)/;
function stepOf(r, id, name) {
  return (id && r.steps.find(s => s.id === id)) || [...r.steps].reverse().find(s => s.state === 'run' && s.tool === name) || null;
}

function onHook(j, tty) {
  hookCount++;
  if (!tty && sessions.has(j.session_id)) tty = sessions.get(j.session_id);
  if (!tty) return;
  sessions.set(j.session_id, tty);
  const r = tabs.get(tty);
  if (!r) return;
  r.session = { id: j.session_id, transcript: j.transcript_path, mode: j.permission_mode };
  if (j.cwd && !r.cwd) r.cwd = j.cwd;
  const t = Date.now(), name = j.tool_name;
  switch (j.hook_event_name) {
    case 'UserPromptSubmit':
      if (SYSTEM_PROMPT.test(String(j.prompt || ''))) break; // background-task notices, slash-command output: not your prompt
      r.task = String(j.prompt || '').slice(0, 300); r.fails = []; r.squawk = null;
      addStep(r, { id: 'p' + t, tool: 'You', target: String(j.prompt || '').replace(/\s+/g, ' ').trim().slice(0, 160), state: 'ok', meta: '', at: t });
      break;
    case 'PreToolUse':
      r.tool = { tool: name, target: target(name, j.tool_input), kind: KIND[name] || 'r' }; r.toolAt = t; r.bucket = strongest(r.bucket, KIND[name] || 'r');
      addStep(r, { id: j.tool_use_id || 't' + t, tool: name, target: stepTarget(r, name, j.tool_input), state: 'run', meta: '', at: t });
      break;
    case 'PostToolUse': {
      r.bucket = strongest(r.bucket, KIND[name] || 'r'); trackChange(r, name, j.tool_input); r.fails = [];
      if (r.squawk && r.squawk.code === '7700') r.squawk = null;
      const s = stepOf(r, j.tool_use_id, name);
      if (s) { s.state = 'ok'; s.meta = stepMeta(name, j.tool_input, j.tool_response); }
      break;
    }
    case 'PostToolUseFailure': {
      r.bucket = strongest(r.bucket, 'x');
      const s = stepOf(r, j.tool_use_id, name);
      if (s) { s.state = 'fail'; s.meta = 'failed'; }
      const key = `${name}: ${target(name, j.tool_input)}`;
      r.fails.push(key); if (r.fails.length > 5) r.fails.shift();
      const last3 = r.fails.slice(-3);
      if (last3.length === 3 && last3.every(k => k === key) && t > r.muteUntil) r.squawk = { code: '7700', text: 'Same command failed 3 times in a row', detail: key, at: t };
      break;
    }
    case 'PreCompact': case 'PostCompact': r.bucket = strongest(r.bucket, 'c'); break;
    case 'Stop': if (j.last_assistant_message) r.report = String(j.last_assistant_message).slice(0, 2000); break;
    case 'SessionEnd': r.session = null; break;
    default: break;
  }
  soon();
}

/* ---------- state for the iPad ---------- */
function holdOf(r) {
  const m = r.screen && r.screen.menu;
  if (!m) return null;
  const perm = /proceed\?/i.test(m.question) || /command|edit|write|fetch|read|tool|mcp|create|delete/i.test(m.kind);
  return { kind: perm ? 'perm' : 'ask', title: m.kind, detail: m.detail, desc: m.desc, question: m.question, options: m.options.map(o => o.text), selected: m.selected };
}
function publicState() {
  const t = Date.now(), list = [];
  for (const r of tabs.values()) {
    if (r.isClaude) {
      const info = r.info || {}, sc = r.screen || {};
      const ctx = info.contextTokens;
      const fuel = sc.ctxLeft != null ? sc.ctxLeft : ctx != null ? Math.max(0, Math.round(100 - (ctx / contextWindow(info.model)) * 100)) : null;
      const now = r.tool && t - r.toolAt < 90e3 ? r.tool : sc.tool ? { tool: sc.tool.split('(')[0], target: sc.tool.replace(/^[^(]*\(|\)$/g, ''), kind: KIND[sc.tool.split('(')[0]] || 'r' } : null;
      list.push({
        tty: r.tty, kind: 'claude', status: r.status, since: r.sinceUnknown ? (info.lastAt || null) : r.since, started: r.started,
        hold: r.status === 'hold' ? holdOf(r) : r.squawk ? { kind: 'sq', ...r.squawk } : null,
        folder: r.cwd ? path.basename(r.cwd) : null, cwd: tilde(r.cwd), branch: info.branch || null,
        model: modelLabel(info.model), ctxTokens: ctx == null ? null : ctx, fuel,
        task: r.task || info.lastPrompt || sc.prompt || null, title: info.title || null,
        now, spinner: sc.spinner || null, done: sc.done || null,
        report: r.report || info.lastText || sc.reply || null, mode: sc.mode || info.permissionMode || null, shells: sc.shells || 0,
        rib: [...r.rib, r.bucket || '.'], changed: [...r.changed].slice(-12).map(([p, v]) => ({ p, a: v.a, d: v.d })),
        screen: lastLines(r.text, 36), hooks: !!r.session,
        steps: r.steps.slice(-8).reverse().map(({ tool, target, state, meta, at }) => ({ tool, target, state, meta, at })),
      });
    } else {
      list.push({ tty: r.tty, kind: 'ground', status: r.status, cmd: r.cmd || 'shell', cwd: tilde(r.cwd), started: r.started, screen: lastLines(r.text, 30) });
    }
  }
  list.sort((a, b) => a.tty.localeCompare(b.tty, undefined, { numeric: true }));
  return { host: os.hostname().replace(/\.local$/, ''), hooks: hookCount, error: lastError, tabs: list };
}

const clients = new Set();
let pushTimer = null, lastBody = '';
function changed() { if (!pushTimer) pushTimer = setTimeout(push, 200); }
function push() {
  pushTimer = null;
  if (!clients.size) return;
  const body = JSON.stringify(publicState());
  if (body === lastBody) return;
  lastBody = body;
  const msg = `event: state\ndata: {"now":${Date.now()},"state":${body}}\n\n`;
  for (const res of clients) res.write(msg);
}
let soonTimer = null;
function soon(ms = 250) { clearTimeout(soonTimer); soonTimer = setTimeout(poll, ms); }
setInterval(() => { if (clients.size || Date.now() % 10_000 < 2000) poll(); }, 2000);
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 15_000);

/* ---------- actions from the iPad ---------- */
const UP = '\x1b[A', DOWN = '\x1b[B';
async function allowedDirs() {
  const dirs = new Set([...tabs.values()].filter(r => r.isClaude && r.cwd).map(r => r.cwd));
  for (const root of [path.join(HOME, 'Documents/repos')]) {
    try { for (const d of await readdir(root, { withFileTypes: true })) if (d.isDirectory() && !d.name.startsWith('.')) dirs.add(path.join(root, d.name)); } catch { /* none */ }
  }
  return [...dirs].sort();
}
async function act(b) {
  if (b.action === 'new') {
    const dirs = await allowedDirs();
    if (!dirs.includes(b.dir)) throw Object.assign(new Error('That folder is not on the list.'), { status: 400 });
    const model = ['opus', 'sonnet', 'haiku'].includes(b.model) ? ` --model ${b.model}` : '';
    const task = String(b.task || '').replace(/\s*\n\s*/g, ' ').trim().slice(0, 2000);
    const tty = await openNew(b.dir, `claude${model}${task ? ' ' + shq(task) : ''}`);
    soon(800);
    return { tty };
  }
  const r = tabs.get(b.tty);
  if (!r) throw Object.assign(new Error('That tab is gone.'), { status: 404 });
  switch (b.action) {
    case 'send': {
      const text = String(b.text || '').replace(/\s*\n\s*/g, ' ').trim().slice(0, 4000);
      const imgs = r.isClaude ? await imagePaths(b.images) : [];
      if (!text && !imgs.length) throw Object.assign(new Error('Nothing to send.'), { status: 400 });
      if (r.isClaude && r.screen && r.screen.state === 'menu') throw Object.assign(new Error('A menu is open in this tab. Pick an option first.'), { status: 409 });
      if (r.isClaude) {
        // Each image is pasted as its file path, the way dragging an image into Terminal does, so Claude Code
        // attaches it as [Image #n]. Claude Code 2.1.330 treats a long or pasted chunk as a paste and doesn't
        // send it on the Return that Terminal adds, so Return is pressed again on its own once the images are
        // attached. (If a short message already went, that Return lands on an empty prompt and does nothing.)
        const pastes = imgs.map(p => PASTE_START + p + PASTE_END).join('');
        const words = text || (imgs.length > 1 ? 'Have a look at these images.' : 'Have a look at this image.');
        await typeInto(r.tty, pastes + (pastes ? ' ' : '') + words);
        await sleep(imgs.length ? 700 + 400 * imgs.length : 350);
        await typeInto(r.tty, '');
      } else await typeInto(r.tty, text);
      r.parked = false;
      break;
    }
    case 'choose': {
      const sc = parseClaude(await readTab(r.tty));
      if (!sc.menu) throw Object.assign(new Error('The menu has closed.'), { status: 409 });
      const i = b.index | 0, opt = sc.menu.options[i];
      if (!opt) throw Object.assign(new Error('No such option.'), { status: 400 });
      if (b.expect && opt.text !== b.expect) throw Object.assign(new Error('The menu changed. Look again.'), { status: 409 });
      const d = i - sc.menu.selected;
      await typeInto(r.tty, d > 0 ? DOWN.repeat(d) : UP.repeat(-d));
      break;
    }
    case 'cancel': {
      // Ctrl-C closes a Claude menu or stops the current step. (Esc does not work here: Terminal always adds a
      // Return, and Esc+Return reads as Alt+Return.) Never twice in a row: a second Ctrl-C quits Claude.
      if (Date.now() - (r.cancelAt || 0) < 4000) throw Object.assign(new Error('Just sent one. Wait a moment.'), { status: 429 });
      const sc = parseClaude(await readTab(r.tty));
      if (sc.state !== 'menu' && sc.state !== 'working') throw Object.assign(new Error('Nothing to cancel in that tab.'), { status: 409 });
      r.cancelAt = Date.now();
      await typeInto(r.tty, '\x03');
      break;
    }
    case 'ctrlc': await typeInto(r.tty, '\x03'); break;
    case 'focus': await focusTab(r.tty); break;
    case 'park': r.parked = true; if (r.status === 'land') { r.status = 'park'; r.since = Date.now(); } break;
    case 'unsquawk': r.squawk = null; r.muteUntil = Date.now() + 5 * 60e3; break;
    default: throw Object.assign(new Error('Unknown action.'), { status: 400 });
  }
  soon(400);
  return { ok: true };
}

/* ---------- images sent from the iPad ---------- */
const PASTE_START = '\x1b[200~', PASTE_END = '\x1b[201~';
const sleep = ms => new Promise(res => setTimeout(res, ms));
const IMG = { 'image/jpeg': ['jpg', b => b[0] === 0xff && b[1] === 0xd8], 'image/png': ['png', b => b.slice(0, 4).toString('hex') === '89504e47'],
  'image/gif': ['gif', b => b.slice(0, 3).toString() === 'GIF'], 'image/webp': ['webp', b => b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP'] };
const UPLOAD_ID = /^\d{4}-\d{2}-\d{2}\/\d{6}-[0-9a-f]{6}\.(jpg|png|gif|webp)$/;
function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    const parts = []; let n = 0;
    req.on('data', c => {
      n += c.length;
      if (n > limit) { reject(Object.assign(new Error('That image is too big (15 MB at most).'), { status: 413 })); req.destroy(); }
      else parts.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}
async function saveUpload(req) {
  const kind = IMG[String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()];
  if (!kind) throw Object.assign(new Error('Send a JPEG, PNG, GIF or WebP image.'), { status: 415 });
  const buf = await readRaw(req, 15e6);
  if (buf.length < 12 || !kind[1](buf)) throw Object.assign(new Error('That file is not the image it says it is.'), { status: 400 });
  const d = new Date(), p2 = n => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const name = `${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}-${randomBytes(3).toString('hex')}.${kind[0]}`;
  await mkdir(path.join(UPLOADS, day), { recursive: true, mode: 0o700 });
  await writeFile(path.join(UPLOADS, day, name), buf, { mode: 0o600 });
  return { id: `${day}/${name}`, bytes: buf.length };
}
async function imagePaths(ids) {
  if (!Array.isArray(ids) || !ids.length) return [];
  if (ids.length > 6) throw Object.assign(new Error('Send at most 6 images at a time.'), { status: 400 });
  const out = [];
  for (const id of ids) {
    const p = path.join(UPLOADS, String(id));
    if (!UPLOAD_ID.test(String(id)) || !(await stat(p).catch(() => null))) throw Object.assign(new Error('An image is missing. Add it again.'), { status: 410 });
    out.push(p);
  }
  return out;
}
async function cleanUploads() {
  const cutoff = Date.now() - 7 * 864e5;
  try {
    for (const d of await readdir(UPLOADS)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(d + 'T23:59:59').getTime() < cutoff) await rm(path.join(UPLOADS, d), { recursive: true, force: true });
    }
  } catch { /* nothing uploaded yet */ }
}

/* ---------- ant farm: AI personas trying your site (../antfarm/antfarm.mjs) ---------- */
const FARM = path.join(DIR, 'antfarm');
const FARM_APP = path.join(HERE, '..', 'antfarm');
const FARM_ID = /^[\w-]{1,60}$/, FARM_FILE = /^[\w.-]{1,120}\.(png|jpe?g)$/i;
const farmErr = (status, m) => Object.assign(new Error(m), { status });
const farmLive = r => r.status === 'running' || r.status === 'grouping';
// Is a run's runner still going? Also checks the process really is antfarm.mjs, in case its id was reused.
const farmAlive = pid => new Promise(ok => {
  if (!Number.isInteger(pid) || pid <= 1) return ok(false);
  execFile('ps', ['-o', 'command=', '-p', String(pid)], (e, out) => ok(!e && /antfarm\.mjs/.test(out)));
});
async function farmLoad(id) {
  if (!FARM_ID.test(id)) throw farmErr(404, 'No such run.');
  const r = await readFile(path.join(FARM, id, 'run.json'), 'utf8').then(JSON.parse).catch(() => null);
  if (!r) throw farmErr(404, 'No such run.');
  if (farmLive(r) && !(await farmAlive(r.pid))) { // the runner died without saying so
    r.status = 'stopped';
    for (const p of r.personas) if (p.status !== 'done') p.status = 'stopped';
  }
  return r;
}
async function farmRuns() {
  let ids = [];
  try { ids = (await readdir(FARM)).filter(x => FARM_ID.test(x)); } catch { /* no runs yet */ }
  const runs = [];
  for (const id of ids) {
    try {
      const r = await farmLoad(id), outcomes = {};
      for (const p of r.personas) if (p.outcome) outcomes[p.outcome] = (outcomes[p.outcome] || 0) + 1;
      runs.push({ id: r.id, url: r.url, goal: r.goal, model: r.model, account: r.account || null, status: r.status, created: r.created, finished: r.finished, count: r.personas.length, done: r.personas.filter(p => p.status === 'done').length, outcomes });
    } catch { /* a run still starting */ }
  }
  return runs.sort((a, b) => b.created - a.created);
}
async function farmApi(req, res, url) {
  const q = url.searchParams;
  if (url.pathname === '/api/farm') {
    const installed = !!(await stat(path.join(FARM_APP, 'node_modules', '.bin', 'playwright-mcp')).catch(() => null));
    return send(res, 200, { runs: await farmRuns(), accounts: (await configDirs()).map(tilde), installed });
  }
  if (url.pathname === '/api/farm/run') {
    const r = await farmLoad(q.get('id') || ''), steps = {};
    for (const p of r.personas) { try { steps[p.id] = JSON.parse(await readFile(path.join(FARM, r.id, p.id, 'steps.json'), 'utf8')); } catch { steps[p.id] = []; } }
    return send(res, 200, { run: r, steps });
  }
  if (url.pathname === '/api/farm/shot') {
    const id = q.get('id') || '', p = q.get('p') || '', f = q.get('f') || '';
    if (!FARM_ID.test(id) || !FARM_ID.test(p) || !FARM_FILE.test(f)) throw farmErr(404, 'not found');
    const data = await readFile(path.join(FARM, id, p, f)).catch(() => null);
    if (!data) throw farmErr(404, 'not found');
    res.writeHead(200, { 'content-type': /\.png$/i.test(f) ? 'image/png' : 'image/jpeg', 'cache-control': 'private, max-age=86400' });
    return res.end(data);
  }
  if (req.method !== 'POST') throw farmErr(404, 'not found');
  const b = await readBody(req, 8192);
  if (url.pathname === '/api/farm/start') {
    const target = String(b.url || '').trim(), goal = String(b.goal || '').replace(/\s+/g, ' ').trim().slice(0, 400);
    if (!/^https?:\/\/[^\s/?#]+\S*$/i.test(target)) throw farmErr(400, 'Give a web address that starts with http:// or https://.');
    if (!goal) throw farmErr(400, 'Say what the personas should try to do.');
    if (!(await stat(path.join(FARM_APP, 'node_modules', '.bin', 'playwright-mcp')).catch(() => null))) throw farmErr(500, 'The ant farm isn’t installed on the Mac. Run npm install in Tracon/antfarm.');
    if ((await farmRuns()).some(farmLive)) throw farmErr(409, 'A run is already going. Stop it or wait for it to finish.');
    const dirs = await configDirs(), acct = dirs.find(x => tilde(x) === b.account) || dirs[0];
    const count = Math.min(8, Math.max(1, (b.count | 0) || 6)), model = ['sonnet', 'haiku', 'opus'].includes(b.model) ? b.model : 'sonnet';
    const d = new Date(), p2 = n => String(n).padStart(2, '0');
    const id = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
    await mkdir(path.join(FARM, id), { recursive: true });
    const log = await open(path.join(FARM, id, 'log.txt'), 'w');
    const argv = [path.join(FARM_APP, 'antfarm.mjs'), '--url', target, '--goal', goal, '--count', String(count), '--model', model, '--id', id, ...(acct ? ['--account', acct] : [])];
    spawn(process.execPath, argv, { detached: true, stdio: ['ignore', log.fd, log.fd] }).unref();
    await log.close();
    console.log(`  Ant farm ${id}: ${count} personas trying ${target}`);
    return send(res, 200, { id });
  }
  if (url.pathname === '/api/farm/stop') {
    const r = await farmLoad(String(b.id || ''));
    if (farmLive(r) && await farmAlive(r.pid)) process.kill(r.pid, 'SIGTERM'); // it marks the run stopped and ends its personas
    return send(res, 200, { ok: true });
  }
  if (url.pathname === '/api/farm/delete') {
    const r = await farmLoad(String(b.id || ''));
    if (farmLive(r)) throw farmErr(409, 'Stop the run before deleting it.');
    await rm(path.join(FARM, r.id), { recursive: true, force: true });
    return send(res, 200, { ok: true });
  }
  throw farmErr(404, 'not found');
}

/* ---------- HTTP ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
function send(res, code, obj) { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); }
function readBody(req, limit = 2e6) {
  return new Promise((resolve, reject) => {
    let n = 0; const parts = [];
    req.on('data', c => { n += c.length; if (n > limit) { reject(new Error('too big')); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
const isLocal = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);

/* ---------- who may connect ---------- */
// Always this Mac. Devices on Tailscale, when they arrive on this Mac's own Tailscale address. And, unless
// access is 'tailscale', devices on the local network. Public internet addresses never.
function v4(a) { const m = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a || ''); return m ? m.slice(1).map(Number) : null; }
function isLoop(a) { const v = v4(a); return a === '::1' || (!!v && v[0] === 127); }
function isTailnet(a) { const v = v4(a); return v ? v[0] === 100 && v[1] >= 64 && v[1] <= 127 : /^fd7a:115c:a1e0:/i.test(a || ''); }
function isLan(a) {
  const v = v4(a);
  if (!v) return /^(f[cd]|fe[89ab])/i.test(a || '');
  return v[0] === 10 || (v[0] === 172 && v[1] >= 16 && v[1] <= 31) || (v[0] === 192 && v[1] === 168) || (v[0] === 169 && v[1] === 254);
}
let tsAddrs = new Set(), tsAt = 0;
function myTailscaleAddrs() { // the addresses Tailscale gave this Mac (on its utun interface)
  if (Date.now() - tsAt > 10_000) {
    tsAt = Date.now();
    tsAddrs = new Set(Object.entries(os.networkInterfaces()).filter(([n]) => n.startsWith('utun'))
      .flatMap(([, as]) => as || []).map(a => a.address).filter(isTailnet));
  }
  return tsAddrs;
}
function allowedPeer(sock) {
  if (!sock) return false;
  const r = sock.remoteAddress, l = sock.localAddress;
  if (isLoop(r)) return true;
  if (isTailnet(r) && myTailscaleAddrs().has(l)) return true;
  return conf.access !== 'tailscale' && isLan(r);
}

const server = http.createServer(async (req, res) => {
  if (!allowedPeer(req.socket)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' });
    return res.end(conf.access === 'tailscale'
      ? "Tracon accepts connections only through Tailscale. Connect this device to Tailscale and open the Mac's Tailscale address.\n"
      : 'Tracon accepts connections only from this network and from Tailscale.\n');
  }
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/hook' && req.method === 'POST') {
      if (!isLocal(req) || req.headers['x-tracon-hook'] !== '1') return send(res, 403, { error: 'forbidden' });
      const j = await readBody(req);
      onHook(j, String(req.headers['x-tracon-tty'] || '').trim() || null);
      return send(res, 200, {});
    }
    if (url.pathname === '/api/pair/start' && req.method === 'POST') {
      if (!pair || Date.now() > pair.until) { if (Date.now() - lastCodeAt > 20e3) newCode(); }
      else if (Date.now() - lastCodeAt > 10e3) { lastCodeAt = Date.now(); execFile('osascript', ['-e', `display notification "Pairing code ${pair.code}" with title "Tracon"`], () => {}); }
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/pair' && req.method === 'POST') {
      const b = await readBody(req, 4096);
      if (!pair || Date.now() > pair.until) return send(res, 410, { error: 'Ask for a new code on the Mac.' });
      if (String(b.code || '').trim() !== pair.code) {
        if (++pair.fails >= 5) { pair = null; return send(res, 429, { error: 'Too many tries. Ask for a new code.' }); }
        return send(res, 401, { error: 'That code is not right.' });
      }
      const token = randomBytes(24).toString('base64url');
      conf.tokens.push({ hash: sha(token), name: String(b.name || 'iPad').slice(0, 40), created: new Date().toISOString() });
      await saveConf(); pair = null;
      console.log('  Paired a new device.');
      return send(res, 200, { token });
    }
    if (url.pathname.startsWith('/api/')) {
      if (!authed(req, url)) return send(res, 401, { error: 'Not paired.' });
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        res.write(`retry: 2000\nevent: state\ndata: {"now":${Date.now()},"state":${JSON.stringify(publicState())}}\n\n`);
        res.tokenHash = sha(tokenOf(req, url)); clients.add(res); soon(50);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (url.pathname === '/api/state') return send(res, 200, publicState());
      if (url.pathname === '/api/unpair' && req.method === 'POST') {
        const h = sha(tokenOf(req, url));
        conf.tokens = conf.tokens.filter(x => x.hash !== h); await saveConf();
        console.log('  Unpaired a device.');
        return send(res, 200, { ok: true });
      }
      if (url.pathname === '/api/folders') return send(res, 200, { dirs: (await allowedDirs()).map(d => ({ dir: d, label: tilde(d) })) });
      if (url.pathname === '/api/upload' && req.method === 'POST') return send(res, 200, await saveUpload(req));
      if (url.pathname.startsWith('/api/farm')) return await farmApi(req, res, url);
      if (url.pathname === '/api/stats') {
        // Read what's new in Claude Code's logs first (a few ms once the first scan is done).
        if (!statsScanning()) await statsRefresh().catch(e => console.error('stats:', e.message));
        return send(res, 200, statsSummary(url.searchParams.get('range') || 'today'));
      }
      if (url.pathname === '/api/act' && req.method === 'POST') {
        try { return send(res, 200, await act(await readBody(req))); }
        catch (e) { return send(res, e.status || 500, { error: e.message }); }
      }
      return send(res, 404, { error: 'not found' });
    }
    // the board itself
    let p = url.pathname === '/' ? '/index.html' : url.pathname;
    const file = path.resolve(UI, '.' + path.posix.normalize(p));
    if (!file.startsWith(UI + path.sep)) return send(res, 404, { error: 'not found' });
    const data = await readFile(file).catch(() => null);
    if (!data) return send(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(data);
  } catch (e) {
    if (!res.headersSent) send(res, e.status || 500, { error: e.message });
  }
});

await loadConf();
watchFile(CONF, { interval: 2000 }, (cur, prev) => { if (cur.mtimeMs !== prev.mtimeMs) loadConf(); });
cleanUploads(); setInterval(cleanUploads, 6 * 36e5);
// Usage stats: one scan of Claude Code's logs now (seconds the first time), then a light refresh each minute.
statsRefresh().catch(e => console.error('stats:', e.message));
setInterval(() => statsRefresh().catch(() => {}), 60e3);
// ./tracon.sh restart sends SIGUSR2. Exit code 75 tells tracond.command to start it again right away.
process.on('SIGUSR2', () => { console.log('\n  Restarting…'); process.exit(75); });
server.listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address);
  const lan = conf.access !== 'tailscale';
  console.log(`\n  Tracon is running. On the iPad, open one of:`);
  if (lan) console.log(`    http://${os.hostname().replace(/\.local$/, '')}.local:${PORT}`);
  for (const ip of ips) if (lan || isTailnet(ip)) console.log(`    http://${ip}:${PORT}${isTailnet(ip) ? '   (Tailscale)' : ''}`);
  if (!lan && !ips.some(isTailnet)) console.log(`    (Tailscale isn't connected yet. ./tracon.sh status shows the address once it is.)`);
  if (!conf.tokens.length) newCode();
  poll();
});
