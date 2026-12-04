// Talks to macOS Terminal through its scripting interface (JavaScript for Automation).
// Reads every tab (tty, running processes, visible text) and types into a tab by tty.
import { execFile } from 'node:child_process';

function osa(script, timeout = 8000) {
  return new Promise((resolve, reject) => {
    execFile('osascript', ['-l', 'JavaScript', '-e', script], { timeout, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout.trim());
      // A short reason, never the whole script: this text ends up on the iPad.
      const why = err.killed ? 'Terminal is slow to answer' : (String(stderr || '').trim().split('\n').pop() || 'osascript failed').replace(/^.*execution error: /, '');
      reject(new Error(why.slice(0, 160)));
    });
  });
}

const SNAPSHOT = `
const T = Application('Terminal');
const g = (f, d) => { try { return f(); } catch (e) { return d; } };
const out = [];
if (T.running()) {
  const ws = T.windows();
  for (let wi = 0; wi < ws.length; wi++) {
    const w = ws[wi];
    const wid = g(() => w.id(), null);
    const tabs = g(() => w.tabs(), []) || [];
    for (let ti = 0; ti < tabs.length; ti++) {
      const t = tabs[ti];
      const tty = g(() => t.tty(), null);
      if (!tty) continue;
      out.push({ win: wid, tab: ti + 1, tty: tty.replace('/dev/', ''), busy: g(() => t.busy(), false),
        procs: g(() => t.processes(), []), text: g(() => t.contents(), '') });
    }
  }
}
JSON.stringify(out);`;

export async function snapshot() {
  const raw = await osa(SNAPSHOT, 20000); // reading every tab can take seconds when the Mac is busy
  return raw ? JSON.parse(raw) : [];
}

function findTab(tty) {
  return `
const T = Application('Terminal');
const want = ${JSON.stringify('/dev/' + tty)};
let hit = null;
const ws = T.windows();
for (let wi = 0; wi < ws.length && !hit; wi++) {
  let tabs = [];
  try { tabs = ws[wi].tabs() || []; } catch (e) { tabs = []; }
  for (let ti = 0; ti < tabs.length; ti++) {
    try { if (tabs[ti].tty() === want) { hit = { w: ws[wi], t: tabs[ti] }; break; } } catch (e) {}
  }
}`;
}

// Types text into the tab and presses Return (Terminal always adds the Return).
// Escape sequences work too: '\x1b[B' is the Down arrow, '\x1b' is Esc.
export async function typeInto(tty, text) {
  const r = await osa(`${findTab(tty)}
if (hit) T.doScript(${JSON.stringify(text)}, { in: hit.t });
hit ? 'ok' : 'missing';`);
  if (r !== 'ok') throw new Error(`No Terminal tab for ${tty}`);
}

// Brings the tab's window to the front on the Mac.
export async function focusTab(tty) {
  const r = await osa(`${findTab(tty)}
if (hit) { hit.t.selected = true; hit.w.index = 1; T.activate(); }
hit ? 'ok' : 'missing';`);
  if (r !== 'ok') throw new Error(`No Terminal tab for ${tty}`);
}

// Reads one tab's visible text (used right before choosing a menu option).
export async function readTab(tty) {
  return osa(`${findTab(tty)}
hit ? hit.t.contents() : '';`);
}

// Opens a new Terminal window in a folder and runs a command there.
export async function openNew(dir, command) {
  const cmd = `cd ${shq(dir)} && ${command}`;
  const r = await osa(`
const T = Application('Terminal');
const t = T.doScript(${JSON.stringify(cmd)});
delay(0.5);
t.tty().replace('/dev/', '');`);
  return r;
}

export function shq(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }
