// Reads the end of a Claude Code transcript (~/.claude/projects/<folder>/<session>.jsonl) for
// the model, how much context the conversation uses, the last prompt and the session title.
import { open, stat } from 'node:fs/promises';

const cache = new Map(); // path -> { mtimeMs, size, info }

export async function readTranscript(path, tailBytes = 512 * 1024) {
  let st;
  try { st = await stat(path); } catch { return null; }
  const hit = cache.get(path);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.info;

  const n = Math.min(st.size, tailBytes);
  const fh = await open(path, 'r');
  const buf = Buffer.alloc(n);
  try { await fh.read(buf, 0, n, st.size - n); } finally { await fh.close(); }
  const lines = buf.toString('utf8').split('\n');
  if (n < st.size) lines.shift(); // first line may be cut

  const info = { model: null, contextTokens: null, lastPrompt: null, title: null, permissionMode: null, branch: null, lastText: null, lastAt: null, updatedAt: st.mtimeMs };
  for (const line of lines) {
    if (!line) continue;
    let j;
    try { j = JSON.parse(line); } catch { continue; }
    if ((j.type === 'assistant' || j.type === 'user') && j.timestamp) { const ts = Date.parse(j.timestamp); if (ts) info.lastAt = ts; }
    if (j.type === 'assistant' && j.message) {
      const u = j.message.usage;
      if (u) info.contextTokens = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
      if (j.message.model) info.model = j.message.model;
      if (j.gitBranch) info.branch = j.gitBranch;
      const text = (j.message.content || []).filter(c => c && c.type === 'text').map(c => c.text).join(' ').trim();
      if (text) info.lastText = text;
    } else if (j.type === 'last-prompt' && j.lastPrompt) info.lastPrompt = j.lastPrompt;
    else if (j.type === 'custom-title' && j.customTitle) info.title = j.customTitle;
    else if (j.type === 'permission-mode' && j.permissionMode) info.permissionMode = j.permissionMode;
  }
  cache.set(path, { mtimeMs: st.mtimeMs, size: st.size, info });
  return info;
}

// Context window by model id. Claude Code's 5.x models run with a 1M window.
export function contextWindow(model) {
  if (!model) return 1_000_000;
  if (/-5(-\d)?\b|fable|mythos|\[1m\]/.test(model)) return 1_000_000;
  return 200_000;
}

export function modelLabel(model) {
  if (!model) return null;
  const m = model.match(/claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d+))?/);
  if (!m) return model;
  const name = m[1][0].toUpperCase() + m[1].slice(1);
  return `${name} ${m[2]}${m[3] ? '.' + m[3] : ''}`;
}
