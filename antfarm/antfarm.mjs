#!/usr/bin/env node
// Ant farm: AI personas try your website in a real browser and report where they got stuck.
// Each persona is a headless Claude Code session (your existing login, no API key) that drives WebKit
// through the Playwright MCP server, says what it thinks before every step, and screenshots each page.
//
//   node antfarm.mjs --url https://example.com --goal "Find the price and start a free trial"
//                    [--count 6] [--model sonnet] [--parallel 2] [--account ~/.claude-p2]
//
// Results go to ~/.tracon/antfarm/<run id>/: run.json (personas, outcomes, findings) and, per persona,
// steps.json plus the screenshots. Tracon's Ant farm view reads them live while the run is going.
// SIGTERM stops a run: the personas still going are ended and the run is marked stopped.
import { spawn } from 'node:child_process';
import { mkdir, writeFile, rename } from 'node:fs/promises';
import { statSync, accessSync, constants as FS } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = os.homedir();
const ROOT = path.join(HOME, '.tracon', 'antfarm');
const MCP = path.join(HERE, 'node_modules', '.bin', 'playwright-mcp');
// Browser tools a real visitor doesn't have: running code, reading the console or network, resizing the phone…
const NOT_HUMAN = ['evaluate', 'run_code_unsafe', 'resize', 'close', 'console_messages', 'network_request', 'network_requests', 'emulate_media', 'file_upload', 'drop']
  .map(t => 'mcp__playwright__browser_' + t);
// Claude Code itself: on the PATH, or where its installers put it.
const CLAUDE = [process.env.CLAUDE_BIN, ...(process.env.PATH || '').split(':').filter(Boolean).map(d => path.join(d, 'claude')),
  path.join(HOME, '.local', 'bin', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude']
  .find(f => { try { return !!f && statSync(f).isFile() && (accessSync(f, FS.X_OK), true); } catch { return false; } }) || 'claude';

// Who tries the site. Mobile personas browse as an iPhone 15 in WebKit, desktop ones at 1280×800.
const PEOPLE = [
  { name: 'Priya', about: '34, runs a small bakery, checking this on her phone between customers', device: 'mobile', patience: 'low', budget: 'small, careful with money', tech: 'comfortable with apps, no time to read' },
  { name: 'Daniel', about: '41, CTO comparing vendors for his team, skeptical of marketing', device: 'desktop', patience: 'low', budget: 'company budget, wants clear pricing and security details', tech: 'expert' },
  { name: 'Margaret', about: '67, retired teacher with weak eyesight who reads every word slowly', device: 'desktop', patience: 'high', budget: 'modest', tech: 'unsure with websites, confused by jargon' },
  { name: 'Arjun', about: '21, college student, curious, no money to spend right now', device: 'mobile', patience: 'medium', budget: 'none', tech: 'very comfortable, skims everything' },
  { name: 'Sofia', about: '29, designer whose first language is Spanish and who takes words literally', device: 'mobile', patience: 'medium', budget: 'moderate', tech: 'comfortable' },
  { name: 'Chen', about: '45, careful researcher comparing this with alternatives before deciding', device: 'desktop', patience: 'high', budget: 'will pay for the right thing', tech: 'good' },
  { name: 'Rahul', about: '38, busy father using his phone with one hand while distracted', device: 'mobile', patience: 'low', budget: 'moderate', tech: 'average' },
  { name: 'Aisha', about: '24, has never used a product like this before', device: 'mobile', patience: 'medium', budget: 'small', tech: 'basic' },
];
const LIMIT = { low: 8, medium: 15, high: 25 }; // actions before they give up

/* ---------- arguments ---------- */
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args[a.slice(2)] = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : true;
}
if (!args.url || !args.goal || !/^https?:\/\//.test(args.url)) {
  console.log('Usage: node antfarm.mjs --url https://… --goal "what they should try to do" [--count 6] [--model sonnet] [--parallel 2] [--account ~/.claude-p2]');
  process.exit(2);
}

// Which Claude Code account the personas use: the main one (~/.claude) or another config folder.
const ENV = { ...process.env };
delete ENV.CLAUDECODE;
const tilde = s => String(s).replace(/^~(?=$|\/)/, HOME);
const cfg = path.resolve(tilde(args.account || ENV.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude')));
if (cfg === path.join(HOME, '.claude')) delete ENV.CLAUDE_CONFIG_DIR; else ENV.CLAUDE_CONFIG_DIR = cfg;

const p2 = n => String(n).padStart(2, '0');
const d = new Date();
const run = {
  id: args.id || `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`,
  url: args.url, goal: String(args.goal).slice(0, 400), model: args.model || 'sonnet',
  account: cfg.startsWith(HOME + path.sep) ? '~' + cfg.slice(HOME.length) : cfg, pid: process.pid,
  created: Date.now(), finished: null, status: 'running', findings: [], findTokens: 0, tokens: 0, personas: [],
};
const count = Math.min(PEOPLE.length, Math.max(1, +args.count || 6));
const parallel = Math.min(3, Math.max(1, +args.parallel || 2));
const dir = path.join(ROOT, run.id);
run.personas = PEOPLE.slice(0, count).map((p, i) => ({ id: `p${i + 1}-${p.name.toLowerCase()}`, ...p, limit: LIMIT[p.patience], status: 'waiting', outcome: null, reason: '', quotes: [], frictions: [], steps: 0, tokens: 0, started: null, finished: null }));

let saving = Promise.resolve();
const save = (file, obj) => (saving = saving.then(async () => { await writeFile(file + '.tmp', JSON.stringify(obj)); await rename(file + '.tmp', file); }).catch(() => {}));
const saveRun = () => {
  run.tokens = run.personas.reduce((n, p) => n + (p.tokens || 0), 0) + run.findTokens;
  return save(path.join(dir, 'run.json'), run);
};

/* ---------- stopping ---------- */
const children = new Set();
let queue = [], stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  queue = [];
  for (const c of children) { try { c.kill('SIGTERM'); } catch { /* already gone */ } }
  for (const p of run.personas) if (p.status !== 'done') { p.status = 'stopped'; p.finished = Date.now(); }
  run.status = 'stopped'; run.finished = Date.now();
  await saveRun();
  await saving;
  setTimeout(() => process.exit(130), 500); // give the sessions a moment to close their browsers
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

/* ---------- helpers ---------- */
// What the action was on: a link, a button, typed text… (short values only).
function brief(input) {
  const o = {};
  for (const [k, v] of Object.entries(input || {})) {
    if (typeof v === 'string' && k !== 'filename') o[k] = v.slice(0, 160);
    else if (typeof v === 'number' || typeof v === 'boolean') o[k] = v;
    else if (Array.isArray(v) && v.every(x => typeof x === 'string')) o[k] = v.join(', ').slice(0, 160);
  }
  return o;
}
const textOf = c => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => (x && x.type === 'text' ? x.text : '')).join('\n') : '');
// The JSON a reply ends with, even when words or a code fence come before it.
function jsonIn(text, open = '{', close = '}') {
  const s = String(text || ''), end = s.lastIndexOf(close);
  for (let i = s.indexOf(open); i >= 0 && i < end; i = s.indexOf(open, i + 1)) {
    try { return JSON.parse(s.slice(i, end + 1)); } catch { /* it starts further on */ }
  }
  return null;
}
const usageOf = u => (u ? (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.output_tokens || 0) : 0);

function claude(argv, cwd, onLine) {
  return new Promise(resolve => {
    const child = spawn(CLAUDE, argv, { cwd, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    let buf = '', err = '', over = false;
    const end = code => { if (over) return; over = true; children.delete(child); if (buf.trim()) onLine(buf, child); resolve({ code, err: err.slice(-2000) }); };
    child.stdout.on('data', c => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) onLine(l, child); } });
    child.stderr.on('data', c => { err += c; });
    child.on('error', e => { err += e.message; end(127); });
    child.on('close', code => end(code));
  });
}

/* ---------- one persona ---------- */
async function persona(p) {
  const pdir = path.join(dir, p.id);
  await mkdir(pdir, { recursive: true });
  const device = p.device === 'mobile' ? ['--device', 'iPhone 15'] : ['--viewport-size', '1280,800'];
  const mcpFile = path.join(pdir, 'mcp.json');
  await writeFile(mcpFile, JSON.stringify({ mcpServers: { playwright: { command: MCP, args: ['--browser', 'webkit', '--headless', '--isolated', '--output-dir', pdir, ...device] } } }));
  const who = `You are ${p.name}, ${p.about}. You are using a ${p.device === 'mobile' ? 'phone' : 'laptop'}. Budget: ${p.budget}. Tech comfort: ${p.tech}. Patience: ${p.patience}; you give up after about ${p.limit} actions if you aren't getting anywhere.`;
  const system = [
    'You are role-playing one real person trying a website for the first time. Stay in character the whole time.',
    who,
    `Your goal: ${run.goal}`,
    'Use only the browser tools. Take a screenshot each time a page loads or visibly changes, and judge the page by what the screenshot shows, the way a person sees it: notice when something is tiny, faint, further down the page or hard to tap.',
    'Before every action, write ONE short line in first person starting with "THINK:", saying what you notice and what you will try, the way people mutter to themselves (for example "THINK: I can\'t see a price anywhere, maybe under Plans?"). Be honest about confusion, doubt, slowness and annoyance. These are the person\'s own thoughts about the page, never about screenshots, snapshots or tools. Never invent things that are not on the page.',
    'If the goal needs a form, use made-up details (a name, name@example.com). Never enter a real password or a payment card, and never place an order or pay: stop just before that step and count it as reaching the goal if everything up to it worked.',
    'Stop when you reach the goal, when you would give up, or when the site is broken. Then reply with only this JSON:',
    '{"outcome":"success"|"gave_up"|"stuck"|"bug","reason":"one sentence","quotes":["your 2 or 3 most telling thoughts"],"frictions":[{"where":"page or element","issue":"what got in your way","severity":"high"|"medium"|"low"}]}',
  ].join('\n');
  const steps = [];
  let thought = '', finalText = '', calls = 0, killed = '', current = null;
  const perReply = new Map(); // tokens per model reply, counted as they come so a stopped run still knows its usage
  p.status = 'running'; p.started = Date.now(); saveRun();
  const timer = setTimeout(() => { killed = 'time'; if (current) current.kill('SIGTERM'); }, 12 * 60e3);
  const res = await claude([
    '-p', `Begin. Open ${run.url} and try to reach your goal.`,
    '--output-format', 'stream-json', '--verbose', '--model', run.model,
    '--tools', '', '--mcp-config', mcpFile, '--strict-mcp-config',
    '--allowedTools', 'mcp__playwright', '--disallowedTools', ...NOT_HUMAN,
    '--setting-sources', 'local', '--no-session-persistence',
    '--append-system-prompt', system,
  ], pdir, (line, child) => {
    current = child;
    let e;
    try { e = JSON.parse(line); } catch { return; }
    if (e.type === 'assistant' && e.message) {
      const used = usageOf(e.message.usage);
      if (e.message.id && used > (perReply.get(e.message.id) || 0)) {
        perReply.set(e.message.id, used);
        p.tokens = [...perReply.values()].reduce((n, x) => n + x, 0);
      }
      for (const c of e.message.content || []) {
        if (c.type === 'text' && c.text) {
          const t = c.text.match(/THINK:\s*([^\n]+)/g);
          if (t) thought = t.map(x => x.replace(/^THINK:\s*/, '').trim()).join(' ');
          finalText = c.text;
        } else if (c.type === 'tool_use') {
          if (!String(c.name).startsWith('mcp__playwright__')) continue;
          calls++;
          steps.push({ i: steps.length + 1, t: Date.now(), tool: String(c.name).replace(/^mcp__playwright__/, ''), input: brief(c.input), thought, id: c.id, ok: null, shot: null, url: null });
          thought = '';
          if (calls > p.limit * 3) { killed = 'patience'; child.kill('SIGTERM'); }
        }
      }
    } else if (e.type === 'user' && e.message) {
      for (const c of e.message.content || []) {
        if (c.type !== 'tool_result') continue;
        const s = steps.find(x => x.id === c.tool_use_id);
        if (!s) continue;
        const text = textOf(c.content);
        s.ok = !c.is_error;
        const shot = text.match(/[^\s"'()[\]]+\.(png|jpe?g)/i);
        if (shot) s.shot = path.basename(shot[0]);
        const url = text.match(/Page URL:\s*(\S+)/);
        if (url) s.url = url[1];
      }
      p.steps = steps.filter(s => s.tool !== 'browser_take_screenshot' && s.tool !== 'browser_snapshot').length;
      save(path.join(pdir, 'steps.json'), steps);
      saveRun();
    } else if (e.type === 'result') {
      finalText = e.result || finalText;
      p.tokens = usageOf(e.usage) || p.tokens; // Claude Code's own total for the session
    }
  });
  clearTimeout(timer);
  if (stopping) return;
  const v = jsonIn(finalText) || {};
  p.outcome = ['success', 'gave_up', 'stuck', 'bug'].includes(v.outcome) ? v.outcome : killed ? 'gave_up' : 'stuck';
  p.reason = String(v.reason || (killed === 'patience' ? 'Ran out of patience.' : killed === 'time' ? 'Took too long.' : res.code ? 'The session ended with an error.' : 'No verdict.')).slice(0, 300);
  p.quotes = (Array.isArray(v.quotes) ? v.quotes : []).map(q => String(q).replace(/^\s*THINK:\s*/i, '')).slice(0, 3);
  p.frictions = (Array.isArray(v.frictions) ? v.frictions : []).slice(0, 8).map(f => ({ where: String(f.where || '').slice(0, 120), issue: String(f.issue || '').slice(0, 300), severity: ['high', 'medium', 'low'].includes(f.severity) ? f.severity : 'medium' }));
  if (res.code && !steps.length) p.error = (res.err.trim().split('\n').pop() || `Claude Code exited with ${res.code}`).slice(0, 300);
  p.status = 'done'; p.finished = Date.now();
  await save(path.join(pdir, 'steps.json'), steps);
  saveRun();
  console.log(`  ${p.name}: ${p.outcome} after ${p.steps} steps. ${p.reason}`);
}

/* ---------- findings: everyone's frictions, grouped ---------- */
async function findings() {
  const done = run.personas.filter(p => p.status === 'done' && !p.error);
  if (!done.some(p => p.frictions.length || p.outcome !== 'success')) return; // nothing got in anyone's way
  const input = done.map(p => ({ name: p.name, about: p.about, outcome: p.outcome, reason: p.reason, quotes: p.quotes, frictions: p.frictions }));
  const prompt = `AI personas tried ${run.url} with the goal "${run.goal}". Here are their reports:\n${JSON.stringify(input)}\n\n`
    + 'Group their frictions into findings, most important first. Reply with only a JSON array: '
    + '[{"title":"one plain sentence","severity":"high"|"medium"|"low","personas":["names"],"quote":"one telling quote from them","fix":"one concrete fix"}]';
  let out = '';
  await claude(['-p', prompt, '--output-format', 'json', '--model', run.model, '--tools', '', '--strict-mcp-config', '--setting-sources', 'local', '--no-session-persistence'], dir, line => { out += line; });
  try {
    const j = JSON.parse(out);
    run.findTokens = usageOf(j.usage);
    const list = jsonIn(j.result, '[', ']') || [];
    run.findings = list.slice(0, 12).map(f => ({ title: String(f.title || ''), severity: ['high', 'medium', 'low'].includes(f.severity) ? f.severity : 'medium', personas: (f.personas || []).map(String), quote: String(f.quote || ''), fix: String(f.fix || '') }));
  } catch { run.findings = []; }
}

/* ---------- run ---------- */
async function main() {
  await mkdir(dir, { recursive: true });
  await saveRun();
  console.log(`Ant farm ${run.id}: ${count} personas trying ${run.url}\nGoal: ${run.goal}\nAccount: ${run.account}\nResults: ${dir}`);
  queue = [...run.personas];
  await Promise.all(Array.from({ length: parallel }, async () => { while (queue.length && !stopping) await persona(queue.shift()); }));
  if (stopping) return;
  run.status = 'grouping'; await saveRun();
  await findings();
  if (stopping) return;
  run.status = 'done'; run.finished = Date.now();
  await saveRun();
  await saving;
  const by = o => run.personas.filter(p => p.outcome === o).length;
  console.log(`Done: ${by('success')} reached the goal, ${by('gave_up')} gave up, ${by('stuck')} got stuck, ${by('bug')} hit a bug. ${run.findings.length} findings, ${run.tokens} tokens.`);
}
main();
