#!/usr/bin/env node
// Adds Tracon's hook to ~/.claude/settings.json (or removes it with --remove).
// Makes a dated backup first and leaves every other setting as it was.
import { readFile, writeFile, copyFile, chmod } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), 'hook.sh');
const FILE = path.join(os.homedir(), '.claude', 'settings.json');
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Notification',
  'PermissionRequest', 'Stop', 'PreCompact', 'PostCompact', 'SessionEnd'];
const remove = process.argv.includes('--remove');

let text = '{}';
try { text = await readFile(FILE, 'utf8'); } catch { /* no settings yet */ }
const settings = JSON.parse(text || '{}');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
try { await copyFile(FILE, `${FILE}.tracon-backup-${stamp}`); } catch { /* nothing to back up */ }

const ours = g => (g.hooks || []).some(h => h.command === HOOK);
settings.hooks = settings.hooks || {};
let changed = 0;
for (const ev of EVENTS) {
  const groups = settings.hooks[ev] || [];
  const kept = groups.filter(g => !ours(g));
  if (!remove) kept.push({ hooks: [{ type: 'command', command: HOOK, async: true, timeout: 5 }] });
  if (kept.length !== groups.length || !remove) changed++;
  if (kept.length) settings.hooks[ev] = kept; else delete settings.hooks[ev];
}
if (!Object.keys(settings.hooks).length) delete settings.hooks;
await chmod(HOOK, 0o755);
await writeFile(FILE, JSON.stringify(settings, null, 2) + '\n');
console.log(remove ? `Removed Tracon's hook from ${FILE}` : `Added Tracon's hook to ${EVENTS.length} events in ${FILE}`);
console.log(`Backup: ${FILE}.tracon-backup-${stamp}`);
