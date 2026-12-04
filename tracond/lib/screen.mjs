// Reads the visible text of a Claude Code tab (v2.1 layout) and says what the session is doing:
// working, waiting in a menu (permission prompt, question, trust dialog) or idle at the prompt.
const RULE = /^\s*[─━]{20,}\s*$/;             // solid rule around the input box
const PANEL = /^\s*[─━▔▁]{20,}\s*$/;          // top edge of a panel or dialog
const DASH = /^\s*[╌┄]{20,}\s*$/;             // dashed rule around a command in a permission prompt
const MENU_FOOT = /(Esc to cancel|Enter to confirm|Enter to select)/;
// ✶ Schlepping… (7m 34s · ↓ 28.3k tokens), or since 2.1.330 often just ✳ Stewing…
const SPIN = /^\s?([·✢✳✶✻✽*])\s+(\S+…)(?:\s+\((.+)\))?\s*$/;
const DONE = /^\s?\S\s+(\S+) for ([^·]+?) · done ([^·]+?)(?: · (.+))?\s*$/; // ✻ Sautéed for 8s · done 6:05 AM · 1 shell…
const TOOL = /^⏺ [A-Z][A-Za-z]*\(/;                                    // ⏺ Bash(npm test)
const indentOf = l => l.search(/\S/);

export function parseClaude(text) {
  const lines = String(text || '').split('\n').map(l => l.replace(/\s+$/, ''));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const n = lines.length;
  const out = { state: 'idle', menu: null, spinner: null, done: null, reply: '', tool: '', prompt: '', mode: null, shells: 0, ctxLeft: null };

  let lastRule = -1;
  for (let i = n - 1; i >= 0; i--) if (RULE.test(lines[i])) { lastRule = i; break; }
  let boxTop = -1;
  for (let i = lastRule - 1; i >= Math.max(0, lastRule - 12); i--) if (RULE.test(lines[i])) { boxTop = i; break; }
  const footer = lastRule >= 0 ? lines.slice(lastRule + 1).join(' ') : '';
  const m1 = footer.match(/⏵⏵\s+(.+?) on\b/);
  out.mode = m1 ? m1[1].trim() : (/plan mode on/i.test(footer) ? 'plan mode' : null);
  out.shells = +((footer.match(/(\d+) shells?\b/) || [])[1] || 0);
  const cl = String(text).match(/Context left until auto-compact: (\d+)%/);
  if (cl) out.ctxLeft = +cl[1];

  // A menu is open when one of the last lines says "Esc to cancel" or "Enter to confirm".
  let mf = -1;
  for (let i = n - 1; i >= Math.max(0, n - 6); i--) if (MENU_FOOT.test(lines[i])) { mf = i; break; }
  if (mf >= 0) { const m = parseMenu(lines, mf); if (m) { out.state = 'menu'; out.menu = m; } }
  if (out.state !== 'menu' && /esc to interrupt/.test(footer)) out.state = 'working';

  // Latest spinner (working) or "done" marker, just above the input box.
  const bodyEnd = out.state === 'menu' ? out.menu.top : boxTop >= 0 ? boxTop : n;
  let marker = -1;
  for (let i = bodyEnd - 1; i >= Math.max(0, bodyEnd - 14); i--) {
    const L = lines[i];
    let m;
    if ((m = L.match(SPIN))) { out.spinner = { verb: m[2], info: m[3] || '' }; marker = i; if (out.state === 'idle') out.state = 'working'; break; }
    if ((m = L.match(DONE))) { out.done = { verb: m[1], took: m[2].trim(), at: m[3].trim(), extra: (m[4] || '').trim() }; marker = i; break; }
  }

  // Last thing Claude said, the last tool it used and the last prompt you sent.
  const stop = marker >= 0 ? marker : bodyEnd;
  for (let i = stop - 1; i >= Math.max(0, stop - 80); i--) {
    const L = lines[i];
    if (/^❯ /.test(L)) { out.prompt = L.slice(2).trim(); break; }
    if (!/^⏺ /.test(L)) continue;
    if (TOOL.test(L)) { if (!out.tool) out.tool = L.slice(2).trim(); continue; }
    if (/^⏺ (Compacted while idle|Conversation compacted|Interrupted|Update installed)/.test(L)) continue;
    if (!out.reply) {
      const parts = [L.slice(2).trim()];
      for (let j = i + 1; j < stop && parts.length < 10; j++) {
        const C = lines[j];
        if (!/^ {2}\S/.test(C) || /^\s+⎿/.test(C)) break;
        parts.push(C.trim());
      }
      out.reply = parts.join(' ');
    }
  }
  return out;
}

function parseMenu(lines, mf) {
  let sel = -1;
  for (let i = mf - 1; i >= Math.max(0, mf - 30); i--) if (/^\s*❯\s/.test(lines[i])) { sel = i; break; }
  if (sel < 0) return null;
  const c0 = lines[sel].indexOf('❯') + 2;          // where every option's text starts
  let start = sel, end = sel;
  for (let i = sel - 1; i >= 0; i--) { const L = lines[i]; if (!L.trim() || indentOf(L) < c0) break; start = i; }
  for (let i = sel + 1; i < mf; i++) { const L = lines[i]; if (!L.trim() || indentOf(L) < c0) break; end = i; }
  const options = [];
  for (let i = start; i <= end; i++) {
    const L = lines[i], ind = indentOf(L), isSel = i === sel;
    if (isSel || ind === c0) {
      const raw = (isSel ? L.slice(c0) : L.slice(ind)).trim();
      options.push({ text: raw.replace(/^\d+\.\s+/, ''), selected: isSel });
    } else if (options.length) options[options.length - 1].text += ' ' + L.trim();
  }
  const title = [];
  let top = start;
  for (let i = start - 1; i >= Math.max(0, start - 18); i--) {
    if (PANEL.test(lines[i]) || /^❯ /.test(lines[i])) break;
    title.unshift(lines[i].trim()); top = i;
  }
  const T = title.filter(Boolean);
  const dash = T.map((l, i) => (DASH.test(l) ? i : -1)).filter(i => i >= 0);
  const plain = T.filter(l => !DASH.test(l) && !/^Tip:/.test(l));
  return {
    top,
    kind: plain[0] || '',
    detail: dash.length >= 2 ? T.slice(dash[0] + 1, dash[1]).join('\n') : '',
    desc: (dash.length >= 2 ? T.slice(1, dash[0]) : plain.slice(1, -1)).filter(l => !/^Tip:/.test(l)).join(' '),
    question: plain.length > 1 ? plain[plain.length - 1] : '',
    options,
    selected: options.findIndex(o => o.selected),
    footer: lines[mf].trim(),
  };
}

// For tabs that are not Claude: the last few non-empty lines.
export function lastLines(text, k = 14) {
  return String(text || '').split('\n').map(l => l.replace(/\s+$/, '')).filter(l => l.trim()).slice(-k);
}
