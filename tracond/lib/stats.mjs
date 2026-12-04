// Usage across all your Claude Code sessions and accounts, read from Claude Code's own logs
// (<each account's folder, e.g. ~/.claude or ~/.claude-p2>/projects/**/*.jsonl):
//   tokens       from each reply's usage, counted once per message (a reply is logged on several lines)
//   lines        added and removed, from the diff Claude Code stores with every edit (structuredPatch)
//   files        changed, prompts you sent, tool calls, and how long Claude worked (turn_duration)
// Each log is read once; after that only its new bytes. Totals are kept per log and per day in
// ~/.tracon/stats.json, so a restart doesn't re-read everything and history survives when Claude Code
// deletes old logs.
import { createReadStream } from 'node:fs';
import { readdir, stat, readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { modelLabel } from './transcript.mjs';
import { configDirs, accountOf } from './accounts.mjs';

const STORE = path.join(os.homedir(), '.tracon', 'stats.json');
const VERSION = 2; // 2: tokens counted per log line, as Claude Code counts them (plus `uniq`, each reply once)
const SYS = /^\s*<(task-notification|system-reminder|local-command-|command-(name|message|args)|bash-(input|stdout|stderr)|user-memory-input)/;
const p2 = n => String(n).padStart(2, '0');
const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
const hourKey = t => { const d = new Date(t); return `${dayKey(t)}T${p2(d.getHours())}`; };
const bucket = () => ({ in: 0, cw: 0, cr: 0, out: 0, uniq: 0, msgs: 0, a: 0, d: 0, files: [], prompts: 0, tools: {}, ms: 0, models: {} });

let db = { v: VERSION, files: {} };
let busy = false, lastScan = 0, loaded = false;
let claudeOwn = [];   // each account's lifetime total as Claude Code's own stats count it (stats-cache.json)
const progress = { done: 0, total: 0 };

/* ---------- reading the logs ---------- */
function isPrompt(m) {
  if (!m) return false;
  const c = m.content;
  if (typeof c === 'string') return !!c.trim() && !SYS.test(c);
  if (!Array.isArray(c) || c.some(x => x && x.type === 'tool_result')) return false;
  return c.some(x => x && x.type === 'text' && x.text && !SYS.test(x.text));
}
function dayOf(f, t) { const k = dayKey(t); return f.days[k] || (f.days[k] = bucket()); }
function hourAdd(f, t, add) {
  const k = hourKey(t), h = f.hours[k] || (f.hours[k] = { tok: 0, out: 0, a: 0, d: 0 });
  for (const [x, v] of Object.entries(add)) h[x] += v;
}

function take(f, line) {
  // Cheap checks first: most lines (attachments, snapshots, request blobs) don't matter here.
  const asst = line.includes('"type":"assistant"');
  const tur = !asst && line.includes('"toolUseResult"');
  const dur = !asst && !tur && line.includes('"turn_duration"');
  const user = !asst && !tur && !dur && line.includes('"type":"user"');
  if (!asst && !tur && !dur && !user) return;
  let j;
  try { j = JSON.parse(line); } catch { return; }
  const t = Date.parse(j.timestamp);
  if (!t) return;
  if (!f.proj && j.cwd) f.proj = path.basename(j.cwd);
  const b = dayOf(f, t);

  if (j.type === 'assistant' && j.message) {
    const m = j.message;
    for (const c of Array.isArray(m.content) ? m.content : []) if (c && c.type === 'tool_use' && c.name) b.tools[c.name] = (b.tools[c.name] || 0) + 1;
    const u = m.usage, id = m.id || j.requestId;
    if (!u || !id || m.model === '<synthetic>') return;
    const now = { in: u.input_tokens || 0, cw: u.cache_creation_input_tokens || 0, cr: u.cache_read_input_tokens || 0, out: u.output_tokens || 0 };
    const sum = now.in + now.cw + now.cr + now.out;
    if (!sum) return;
    // Claude Code's way: every log line adds its usage, so a reply written as 3 lines counts 3 times.
    b.in += now.in; b.cw += now.cw; b.cr += now.cr; b.out += now.out;
    const model = modelLabel(m.model) || m.model || 'Unknown';
    b.models[model] = (b.models[model] || 0) + sum;
    hourAdd(f, t, { tok: sum, out: now.out });
    // Each reply once (what the API actually processed), kept for comparison.
    let seen = f.ids.find(x => x.id === id);
    if (!seen) { seen = { id, t, tot: 0 }; f.ids.push(seen); if (f.ids.length > 80) f.ids.shift(); b.msgs++; }
    if (sum > seen.tot) { dayOf(f, seen.t).uniq += sum - seen.tot; seen.tot = sum; }
  } else if (j.type === 'system' && j.subtype === 'turn_duration') {
    b.ms += j.durationMs || 0;
  } else if (j.type === 'user') {
    const r = j.toolUseResult;
    if (r && typeof r === 'object' && !Array.isArray(r)) {
      if (!r.filePath || !(Array.isArray(r.structuredPatch) || r.type === 'create')) return;
      let a = 0, d = 0;
      for (const h of r.structuredPatch || []) for (const l of h.lines || []) { if (l[0] === '+') a++; else if (l[0] === '-') d++; }
      if (r.type === 'create' && !a && typeof r.content === 'string' && r.content) a = r.content.split('\n').length;
      if (!a && !d) return;
      b.a += a; b.d += d;
      if (!b.files.includes(r.filePath)) b.files.push(r.filePath);
      hourAdd(f, t, { a, d });
    } else if (!r && !j.isMeta && !j.isSidechain && !f.sub && isPrompt(j.message)) b.prompts++;
  }
}

// Reads the complete lines between what was read before and the file's current end.
function readNew(file, f, size) {
  return new Promise((resolve, reject) => {
    if (size <= f.offset) return resolve();
    const s = createReadStream(file, { start: f.offset, end: size - 1, highWaterMark: 1 << 20 });
    let carry = null;
    s.on('data', chunk => {
      const buf = carry ? Buffer.concat([carry, chunk]) : chunk;
      let start = 0, i;
      while ((i = buf.indexOf(10, start)) !== -1) {
        if (i > start) take(f, buf.toString('utf8', start, i));
        f.offset += i - start + 1; progress.done += i - start + 1;
        start = i + 1;
      }
      carry = start < buf.length ? buf.subarray(start) : null;
    });
    s.on('end', resolve);
    s.on('error', reject);
  });
}

// Claude Code keeps its own running totals per account. It adds up every line of its logs, and a reply is
// usually written as two or more lines, so its totals come out about twice what was actually processed.
// Shown beside Tracon's count (each reply once) so the two can be compared.
async function readClaudeOwn(dirs) {
  const out = [];
  for (const d of dirs) {
    try {
      const j = JSON.parse(await readFile(path.join(d, 'stats-cache.json'), 'utf8'));
      let total = 0;
      for (const m of Object.values(j.modelUsage || {})) total += (m.inputTokens || 0) + (m.outputTokens || 0) + (m.cacheReadInputTokens || 0) + (m.cacheCreationInputTokens || 0);
      if (total) out.push({ acct: '~/' + path.basename(d), total, through: j.lastComputedDate || null });
    } catch { /* this account has no stats cache */ }
  }
  return out;
}

async function listLogs(dir, depth = 0, out = []) {
  let ents = [];
  try { ents = await readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && depth < 3) await listLogs(p, depth + 1, out);
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

async function load() {
  loaded = true;
  try { const j = JSON.parse(await readFile(STORE, 'utf8')); if (j && j.v === VERSION && j.files) db = j; } catch { /* first run */ }
}
async function save() {
  // Hourly buckets only matter for the last two days.
  const keep = hourKey(Date.now() - 48 * 36e5);
  for (const f of Object.values(db.files)) for (const k of Object.keys(f.hours)) if (k < keep) delete f.hours[k];
  await mkdir(path.dirname(STORE), { recursive: true, mode: 0o700 });
  await writeFile(STORE + '.tmp', JSON.stringify(db), { mode: 0o600 });
  await rename(STORE + '.tmp', STORE);
}

// Reads whatever is new in every log. Safe to call often; only one runs at a time.
export async function refresh() {
  if (busy) return;
  busy = true;
  try {
    if (!loaded) await load();
    const dirs = await configDirs(), logs = [];
    for (const d of dirs) for (const p of await listLogs(path.join(d, 'projects'))) { const st = await stat(p).catch(() => null); if (st) logs.push([p, st.size]); }
    claudeOwn = await readClaudeOwn(dirs);
    progress.done = 0;
    progress.total = logs.reduce((n, [p, size]) => n + Math.max(0, size - ((db.files[p] && db.files[p].offset) || 0)), 0);
    let changed = false;
    for (const [p, size] of logs) {
      let f = db.files[p];
      if (f && size < f.offset) f = null; // the log was rewritten: count it again from the start
      if (!f) { f = db.files[p] = { offset: 0, proj: null, sub: p.includes(`${path.sep}subagents${path.sep}`), days: {}, hours: {}, ids: [] }; changed = true; }
      if (size > f.offset) { await readNew(p, f, size); changed = true; }
    }
    lastScan = Date.now();
    if (changed) await save();
  } finally { busy = false; }
}
export const scanning = () => busy;

/* ---------- what the iPad asks for ---------- */
const RANGES = { today: 1, '7d': 7, '30d': 30, all: 0 };
export function summary(range) {
  if (!(range in RANGES)) range = 'today';
  const now = Date.now(), today = dayKey(now);
  const from = RANGES[range] ? dayKey(now - (RANGES[range] - 1) * 864e5) : '0000-00-00';
  const T = { in: 0, cw: 0, cr: 0, out: 0, uniq: 0, msgs: 0, a: 0, d: 0, prompts: 0, ms: 0 };
  const files = new Set(), tools = {}, models = {}, projects = {}, accounts = {}, perDay = {};
  // Claude Code's saved lifetime totals stop at the day it last computed them; days after that come from the logs.
  const ownBy = Object.fromEntries(claudeOwn.map(c => [c.acct, c])), since = {};
  let sessions = 0, firstDay = today;
  for (const [file, f] of Object.entries(db.files)) {
    let active = false;
    const acct = accountOf(file);
    for (const [day, b] of Object.entries(f.days)) {
      if (day < from) continue;
      active = true;
      if (day < firstDay) firstDay = day;
      for (const k of Object.keys(T)) T[k] += b[k] || 0;
      for (const x of b.files) files.add(x);
      for (const [n, v] of Object.entries(b.tools)) tools[n] = (tools[n] || 0) + v;
      for (const [n, v] of Object.entries(b.models)) models[n] = (models[n] || 0) + v;
      const tok = b.in + b.cw + b.cr + b.out;
      const pr = projects[f.proj || 'Other'] || (projects[f.proj || 'Other'] = { tok: 0, out: 0, a: 0, d: 0 });
      pr.tok += tok; pr.out += b.out; pr.a += b.a; pr.d += b.d;
      const ac = accounts[acct] || (accounts[acct] = { tok: 0, out: 0, a: 0, d: 0 });
      ac.tok += tok; ac.out += b.out; ac.a += b.a; ac.d += b.d;
      if (!ownBy[acct] || !ownBy[acct].through || day > ownBy[acct].through) since[acct] = (since[acct] || 0) + tok;
      const pd = perDay[day] || (perDay[day] = { tok: 0, out: 0, a: 0, d: 0 });
      pd.tok += tok; pd.out += b.out; pd.a += b.a; pd.d += b.d;
    }
    if (active && !f.sub) sessions++;
  }
  // The time series: by hour for today, by day otherwise (days without activity count as zero).
  const series = [];
  if (range === 'today') {
    for (let h = 0; h < 24; h++) series.push({ k: `${today}T${p2(h)}`, tok: 0, out: 0, a: 0, d: 0 });
    for (const f of Object.values(db.files)) for (const [k, v] of Object.entries(f.hours)) {
      const s = k.startsWith(today) ? series[+k.slice(11, 13)] : null;
      if (s) { s.tok += v.tok; s.out += v.out; s.a += v.a; s.d += v.d; }
    }
  } else {
    const start = range === 'all' ? firstDay : from;
    for (let t = Date.parse(start + 'T12:00:00'); dayKey(t) <= today; t += 864e5) {
      const k = dayKey(t);
      series.push({ k, ...(perDay[k] || { tok: 0, out: 0, a: 0, d: 0 }) });
    }
  }
  const sorted = (o, n) => Object.entries(o).sort((x, y) => y[1] - x[1]).slice(0, n);
  return {
    range, updated: lastScan, scanning: busy, progress: progress.total ? progress.done / progress.total : 1,
    tokens: { total: T.in + T.cw + T.cr + T.out, in: T.in, cw: T.cw, cr: T.cr, out: T.out }, replies: T.msgs,
    lines: { added: T.a, removed: T.d, files: files.size },
    prompts: T.prompts, toolCalls: Object.values(tools).reduce((n, v) => n + v, 0), workMs: T.ms, sessions,
    tools: sorted(tools, 8).map(([name, n]) => ({ name, n })),
    models: sorted(models, 6).map(([name, tok]) => ({ name, tok })),
    projects: Object.entries(projects).sort((x, y) => y[1].tok - x[1].tok).slice(0, 10).map(([name, v]) => ({ name, ...v })),
    accounts: Object.entries(accounts).sort((x, y) => y[1].tok - x[1].tok).map(([name, v]) => ({ name, ...v })),
    uniq: T.uniq,
    // All time, as Claude Code's own stats count it: its saved totals plus everything logged since.
    claude: range === 'all' && claudeOwn.length ? (() => {
      const accts = Object.keys({ ...ownBy, ...accounts }).map(a => ({ acct: a, total: (ownBy[a] ? ownBy[a].total : 0) + (since[a] || 0), through: ownBy[a] ? ownBy[a].through : null }));
      return { total: accts.reduce((n, a) => n + a.total, 0), through: claudeOwn.map(c => c.through).filter(Boolean).sort()[0] || null, accounts: accts.sort((x, y) => y.total - x.total) };
    })() : null,
    series,
  };
}
