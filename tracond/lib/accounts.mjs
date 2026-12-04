// The Claude Code folders on this Mac, one per account: ~/.claude, any ~/.claude-<name> (a second account
// run with CLAUDE_CONFIG_DIR=~/.claude-<name>), and CLAUDE_CONFIG_DIR itself if tracond was started with it.
// Each one that has a projects/ folder of session logs counts.
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

let cache = null, at = 0;
export async function configDirs() {
  if (cache && Date.now() - at < 60e3) return cache;
  const home = os.homedir(), found = new Set();
  try {
    for (const e of await readdir(home, { withFileTypes: true })) {
      if (e.isDirectory() && /^\.claude(-[\w.-]+)?$/.test(e.name)) found.add(path.join(home, e.name));
    }
  } catch { /* no home listing */ }
  if (process.env.CLAUDE_CONFIG_DIR) found.add(path.resolve(process.env.CLAUDE_CONFIG_DIR));
  const dirs = [];
  for (const d of found) {
    const s = await stat(path.join(d, 'projects')).catch(() => null);
    if (s && s.isDirectory()) dirs.push(d);
  }
  cache = dirs.sort();
  at = Date.now();
  return cache;
}

// Which account a log belongs to, by its folder: "~/.claude", "~/.claude-p2", …
export function accountOf(file) {
  const m = String(file).match(/[\\/](\.claude[^\\/]*)[\\/]projects[\\/]/);
  return '~/' + (m ? m[1] : '.claude');
}
