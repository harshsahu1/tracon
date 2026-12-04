'use strict';
/* Tracon UI: the session list, the selected session's panel (Summary, Terminal, Changes), the render queue,
   selection, the radar switch and the toast. */

const app = $('#app'), rack = $('#rack'), scopewrap = $('#scopewrap'), pdyn = $('#pdyn');
const narrow = matchMedia('(max-width: 900px)');

/* ---------- icons (stroked, on a 24px grid) ---------- */
const svg = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${d}</svg>`;
const I = {
  check: svg('<path d="M5 12.5l4.2 4.2L19 7"/>', ' stroke-width="2.2"'),
  q: svg('<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.4 2.3c-.7.3-1 .8-1 1.5v.4M12 16.8v.2"/>'),
  shield: svg('<path d="M12 3l7 3v5c0 4.4-3 8.2-7 10-4-1.8-7-5.6-7-10V6z"/>'),
  alert: svg('<path d="M12 4 2.8 19.5h18.4z"/><path d="M12 10v4.5M12 17.3v.2"/>'),
  act: svg('<path d="M3 12h4l2.5-6 5 12 2.5-6H21"/>', ' stroke-width="2.2"'),
  moon: svg('<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>'),
  mac: svg('<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19h20"/>'),
  branch: svg('<circle cx="6" cy="18" r="2.2"/><circle cx="6" cy="6" r="2.2"/><circle cx="18" cy="8" r="2.2"/><path d="M6 8.2v7.6M18 10.2c0 4-4.5 5-10.2 6.6"/>'),
  model: svg('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>'),
  stop: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>',
  chev: svg('<path d="M9 6l6 6-6 6"/>'),
  back: svg('<path d="M15 5l-7 7 7 7"/>', ' stroke-width="2.2"'),
  chevD: svg('<path d="M6 9l6 6 6-6"/>'),
  term: svg('<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 9l3 3-3 3M12.5 15H17"/>'),
  file: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>', ' stroke-width="2.2"'),
  x: svg('<path d="M6 6l12 12M18 6L6 18"/>', ' stroke-width="3.4"'),
  plus: svg('<path d="M12 5v14M5 12h14"/>', ' stroke-width="2"'),
};

/* ---------- words, times, colors ---------- */
const ST = {
  ask: { label: 'Needs your answer', chip: 'need' }, perm: { label: 'Needs permission', chip: 'need' }, sq: { label: 'Needs a look', chip: 'alert' },
  land: { label: 'Ready for review', chip: 'land' }, enr: { label: 'Working', chip: 'enr' }, park: { label: 'Idle', chip: 'park' },
};
const stOf = s => ST[s.state === 'hold' ? s.kind : s.state] || ST.park;
const pillText = s => stOf(s).label;
const cap = t => (t ? t.charAt(0).toUpperCase() + t.slice(1) : '');
const firstLine = t => String(t || '').split('\n')[0];
const baseName = p => String(p || '').split('/').filter(Boolean).pop() || String(p || '');

function human(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h' + (h < 10 && m % 60 ? ' ' + (m % 60) + 'm' : '');
  return Math.floor(h / 24) + 'd';
}
const sinceMs = s => (s.since == null ? null : now() - s.since);
function whenText(s) {
  const d = sinceMs(s);
  if (d == null) return '—';
  if (s.state === 'hold') return (s.kind === 'sq' ? 'For ' : 'Waiting ') + human(d);
  if (s.state === 'land') return human(d) + ' ago';
  return human(d);
}
const late = s => s.state === 'hold' && s.kind !== 'sq' && sinceMs(s) > 5 * MIN;

// Each project gets its own muted tile color, like an airline's tail.
const TILES = [['#3A2E4D', '#DCCBF5'], ['#1E3A38', '#BDE8E0'], ['#22304D', '#C8D7F8'], ['#37381F', '#E6E5B5'], ['#4A2B20', '#F3CFC0'], ['#3D2433', '#F2C6DD'], ['#203A2A', '#C3EBCF'], ['#33302A', '#E8DDC8']];
function tileColors(repo) { let h = 7; for (const c of String(repo || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0; return TILES[h % TILES.length]; }
function tileHTML(s, size = '', dot = true) {
  const [bg, ink] = tileColors(s.repo), [code, num] = String(s.call || '').split(' ');
  const d = dot ? `<span class="dot d-${s.state === 'hold' && s.kind === 'sq' ? 'sq' : s.state}"></span>` : '';
  return `<span class="tile ${size}" style="--tb:${bg};--ti:${ink}" aria-hidden="true"><b>${esc(code)}</b><i>${esc(num || '')}</i>${d}</span>`;
}
function ringHTML(s) {
  const f = s.fuel, c = f == null ? 'transparent' : f < 15 ? 'var(--red)' : f < 30 ? 'var(--amber)' : 'var(--t2b)';
  const dash = f == null ? 0 : ((50.27 * f) / 100).toFixed(1);
  return `<span class="ring" title="Context left"><svg viewBox="0 0 20 20" aria-hidden="true"><circle class="trk" cx="10" cy="10" r="8"/><circle class="val" cx="10" cy="10" r="8" style="stroke:${c};stroke-dasharray:${dash} 60"/></svg>${f == null ? '—' : f + '%'}</span>`;
}
const VERB = { Read: 'Reading', Edit: 'Editing', MultiEdit: 'Editing', Write: 'Writing', NotebookEdit: 'Editing', Bash: 'Running', Grep: 'Searching for', Glob: 'Finding', WebFetch: 'Reading', WebSearch: 'Searching the web for', Task: 'Running an agent:', Agent: 'Running an agent:', TodoWrite: 'Planning' };
// A shell command without its leading VAR=value settings and "cd somewhere &&", for the list.
function bareCmd(c) {
  const full = String(c || '').trim();
  const bare = full.replace(/^(\s*[A-Za-z_]\w*=("[^"]*"|'[^']*'|[^\s$`]+)\s+)+/, '').replace(/^cd\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;)\s*/, '').trim();
  return /^[A-Za-z.\/~]/.test(bare) ? bare : full; // when in doubt, the whole command
}
function nowLine(s) {
  const a = s.act || {};
  if (a.tool && VERB[a.tool]) {
    const t = /^(Read|Edit|MultiEdit|Write|NotebookEdit)$/.test(a.tool) ? baseName(a.target) : a.tool === 'Bash' ? bareCmd(a.target) : a.target;
    return `${VERB[a.tool]} ${t || ''}`.trim();
  }
  if (s.spinner) return `${s.spinner.verb}${s.spinner.info ? ' ' + s.spinner.info : ''}`;
  return a.tool ? `${a.tool} ${a.target || ''}`.trim() : 'Working';
}

/* ---------- ordering ---------- */
function inBay(st) {
  const L = S.filter(s => s.state === st);
  if (st === 'hold') return L.sort((a, b) => (a.kind === 'sq') - (b.kind === 'sq') || a.since - b.since);
  if (st === 'land') return L.sort((a, b) => b.since - a.since);
  return L.sort((a, b) => a.call.localeCompare(b.call, undefined, { numeric: true }));
}
const order = () => [...inBay('hold'), ...inBay('land'), ...inBay('enr'), ...inBay('park'), ...G];
const swipeLabels = s => (s.state === 'hold' && s.kind === 'perm' ? ['Allow', 'Deny'] : s.state === 'land' ? ['Continue', 'Mark reviewed'] : null);
const optsOf = s => (s.req && s.req.options) || (s.ask && s.ask.opts) || [];

/* ---------- the list ---------- */
let groundOpen = false;
try { groundOpen = localStorage.getItem('tracon.ground') === '1'; } catch (e) { /* storage blocked */ }

function needHTML(s) {
  let q, body;
  if (s.kind === 'ask') {
    const o = s.ask.opts || [];
    q = s.ask.q || s.ask.title || 'Claude has a question';
    body = `<div class="n-acts">${o.slice(0, 2).map((t, i) => `<button type="button" class="opt-q" data-a="ans" data-i="${i}"><kbd>${i + 1}</kbd><span>${esc(t)}</span></button>`).join('')}`
      + `${o.length > 2 ? '<button type="button" class="opt-more" data-a="open">More</button>' : ''}</div>`;
  } else if (s.kind === 'perm') {
    q = s.req.tool || 'Needs permission';
    body = `${s.req.cmd ? `<code class="n-cmd">${esc(firstLine(s.req.cmd))}</code>` : ''}<div class="n-acts"><button type="button" class="btn primary" data-a="allow">Allow</button><button type="button" class="btn" data-a="deny">Deny</button><span class="hint">or swipe right to allow</span></div>`;
  } else {
    q = s.sq.text;
    body = `${s.sq.detail ? `<code class="n-cmd">${esc(s.sq.detail)}</code>` : ''}<div class="n-acts"><button type="button" class="btn" data-a="summ">Stop and summarize</button><button type="button" class="btn" data-a="let">Let it continue</button></div>`;
  }
  const perm = s.kind === 'perm';
  return `<article class="need k-${s.kind}${s.id === selId ? ' sel' : ''}${perm ? ' swipe' : ''}" data-id="${s.id}">`
    + (perm ? '<div class="under" aria-hidden="true"><span class="u-l">Allow</span><span class="u-r">Deny</span></div>' : '')
    + `<div class="sf"><button type="button" class="n-head" data-a="open">${tileHTML(s)}<span class="n-txt"><span class="n-meta"><b>${esc(s.call)}</b><span>${esc(s.repo)}</span>`
    + `<em data-t${late(s) ? ' class="late"' : ''}>${whenText(s)}</em></span><span class="n-q">${esc(q)}</span></span></button>${body}</div></article>`;
}
function rowHTML(s) {
  const line = s.state === 'enr'
    ? `<span class="r-now">${I.act}<span>${esc(nowLine(s))}</span></span>`
    : `<span class="r-line">${esc(short(mdPlain(s.report), 240) || 'Waiting for your next prompt.')}</span>`;
  const row = `<button type="button" class="row sf${s.id === selId ? ' sel' : ''}" data-id="${s.id}">${tileHTML(s)}<span class="r-txt"><span class="r-task">${esc(s.task)}</span>${line}</span>`
    + `<span class="r-side"><span class="r-when" data-t>${whenText(s)}</span>${ringHTML(s)}</span></button>`;
  return s.state === 'land' ? `<div class="swipe" data-id="${s.id}"><div class="under" aria-hidden="true"><span class="u-l">Continue</span><span class="u-r">Mark reviewed</span></div>${row}</div>` : row;
}
function idleHTML(s) {
  return `<button type="button" class="row idle${s.id === selId ? ' sel' : ''}" data-id="${s.id}">${tileHTML(s, 'sm', false)}<span class="r-task">${esc(s.task)}</span><span class="r-when" data-t>${whenText(s)}</span>${ringHTML(s)}</button>`;
}
function groundRowHTML(g) {
  const st = g.state === 'run' ? `Running${g.start ? ' ' + human(now() - g.start) : ''}` : 'Idle';
  return `<button type="button" class="row gnd${g.id === selId ? ' sel' : ''}" data-id="${g.id}"><span class="tile sm t-gnd" aria-hidden="true">${I.term}</span><span class="r-txt"><span class="r-cmd">${esc(g.cmd)}</span><span class="r-sub">${esc(g.tty)} · ${esc(g.where)}</span></span><span class="g-state ${g.state}">${st}</span></button>`;
}
const secHead = (title, n) => `<h2 class="sec-h">${title}<b>${n}</b><i></i></h2>`;
function renderRack() {
  let h = '';
  if (!S.length && !G.length) h = '<p class="empty">Waiting for your Mac…</p>';
  else {
    const H = inBay('hold');
    h += `<section class="sec s-hold" id="sec-hold">${secHead('Needs you', H.length)}${H.length ? H.map(needHTML).join('') : `<p class="clear">${I.check}Nothing needs you right now.</p>`}</section>`;
    for (const [st, title, empty] of [['land', 'Ready for review', 'Nothing to review.'], ['enr', 'Working', 'Nothing is running.']]) {
      const L = inBay(st);
      h += `<section class="sec s-${st}" id="sec-${st}">${secHead(title, L.length)}${L.length ? `<div class="group">${L.map(rowHTML).join('')}</div>` : `<p class="empty">${empty}</p>`}</section>`;
    }
    const P = inBay('park');
    h += `<section class="sec s-park" id="sec-park">${secHead('Idle', P.length)}${P.length ? `<div class="group">${P.map(idleHTML).join('')}</div>` : '<p class="empty">No idle sessions.</p>'}</section>`;
    if (G.length) {
      h += `<section class="sec s-gnd"><button type="button" class="sec-h" data-a="gtoggle" aria-expanded="${groundOpen}">Other terminals<b>${G.length}</b><i></i>${I.chevD}</button>`
        + `${groundOpen ? `<div class="group">${G.map(groundRowHTML).join('')}</div>` : ''}</section>`;
    }
  }
  const y = rack.scrollTop;
  rack.innerHTML = h;
  rack.scrollTop = y;
  $('#scopeGround').innerHTML = G.length ? '<span>Other terminals:</span>' + G.map(g => `<span><i class="sy" style="${g.state === 'run' ? '' : 'opacity:.35'}"></i>${esc(g.tty.replace('ttys', 's'))} ${esc(short(g.cmd, 28))}</span>`).join('') : '';
  renderCounts();
}
function renderCounts() {
  const c = { hold: 0, land: 0, enr: 0, park: 0 };
  for (const s of S) c[s.state]++;
  $('#counts').innerHTML = (c.hold
    ? `<button type="button" class="cnt need" data-bay="hold"><i></i><b>${c.hold}</b><span>${c.hold === 1 ? 'needs you' : 'need you'}</span></button>`
    : `<span class="cnt clear">${I.check}All clear</span>`)
    + `<button type="button" class="cnt" data-bay="land" aria-label="${c.land} to review"><i class="d-land"></i><b>${c.land}</b><span class="w">to review</span></button>`
    + `<button type="button" class="cnt" data-bay="enr" aria-label="${c.enr} working"><i class="d-enr"></i><b>${c.enr}</b><span class="w">working</span></button>`
    + `<button type="button" class="cnt" data-bay="park" aria-label="${c.park} idle"><i></i><b>${c.park}</b><span class="w">idle</span></button>`;
  document.title = c.hold ? `(${c.hold}) Tracon` : 'Tracon';
}

/* ---------- the selected session ---------- */
let tab = 'summary', paneSig = '', paneFor = '';
const MODES = { default: 'Asks first', acceptEdits: 'Accepts edits', plan: 'Plan mode', bypassPermissions: 'Bypass permissions', auto: 'Auto mode' };
const modeText = m => (m ? MODES[m] || cap(m) : '');
const chipHTML = s => { const st = stOf(s); return `<span class="chip st-${st.chip}"><i></i>${st.label}</span>`; };

function metaHTML(s) {
  return [
    s.branch && `<span class="mchip">${I.branch}${esc(s.branch)}</span>`,
    s.model && `<span class="mchip">${I.model}${esc(s.model)}</span>`,
    s.mode && `<span class="mchip">${esc(modeText(s.mode))}</span>`,
    s.title && s.title !== s.task && `<span class="mchip">${esc(short(s.title, 40))}</span>`,
    `<span class="mchip mono">${esc(s.tty)}</span>`,
    s.start && `<span class="mchip">Up <span data-up>${human(now() - s.start)}</span></span>`,
    s.shells ? `<span class="mchip">${s.shells} shell${s.shells > 1 ? 's' : ''} running</span>` : '',
  ].filter(Boolean).join('');
}
function ctxHTML(s) {
  if (s.fuel == null) return `<div class="p-ctx none">Context use shows after this session's next step${s.hooks ? '' : ' (no hook event from it yet)'}.</div>`;
  const used = s.ctx != null ? ` · ${Math.round(s.ctx / 1000)}k tokens used` : '';
  return `<div class="p-ctx"><span>Context</span><span class="bar${s.fuel < 15 ? ' low' : s.fuel < 30 ? ' mid' : ''}"><i style="width:${s.fuel}%"></i></span><b>${s.fuel}% left${used}</b></div>`;
}
function tabsHTML(s) {
  const T = [['summary', 'Summary'], ['terminal', 'Terminal']];
  if (!s.ground) T.push(['changes', s.changed.length ? `Changes · ${s.changed.length}` : 'Changes']);
  return `<div class="tabs" role="tablist" aria-label="Views of this session">${T.map(([k, l]) => `<button type="button" role="tab" aria-selected="${tab === k}" class="${tab === k ? 'on' : ''}" data-a="tab" data-tab="${k}">${l}</button>`).join('')}</div>`;
}
const optsHTML = opts => `<div class="opts">${opts.map((o, i) => `<button type="button" class="opt${i === 0 ? ' first' : ''}" data-a="ans" data-i="${i}"><kbd>${i + 1}</kbd><span>${esc(o)}</span>${I.chev}</button>`).join('')}</div>`;

function needCard(s) {
  const d = sinceMs(s), w = `<span class="c-w" data-w>${d == null ? '' : (s.kind === 'sq' ? 'For ' : 'Waiting ') + human(d)}</span>`;
  const foot = `<p class="c-foot">Your choice is typed into <span class="mono">${esc(s.tty)}</span> on your Mac, the same as picking it there.</p>`;
  if (s.kind === 'ask') {
    const a = s.ask;
    return `<section class="card c-need"><div class="c-h"><span class="c-ic">${I.q}</span><span class="c-k">Question</span>${w}</div>`
      + `<div><h2 class="c-q">${esc(a.q || a.title || 'Claude has a question')}</h2>${a.desc ? `<p class="c-p" style="margin-top:6px">${esc(a.desc)}</p>` : ''}</div>`
      + optsHTML(a.opts || []) + foot + '</section>';
  }
  if (s.kind === 'perm') {
    const r = s.req;
    return `<section class="card c-need"><div class="c-h"><span class="c-ic">${I.shield}</span><span class="c-k">Permission</span>${w}</div>`
      + `<h2 class="c-q">${esc(r.tool || 'Allow this?')}</h2>${r.cmd ? `<pre class="c-cmd">${esc(r.cmd)}</pre>` : ''}${r.why ? `<p class="c-p">${esc(r.why)}</p>` : ''}${r.q ? `<p class="c-p">${esc(r.q)}</p>` : ''}`
      + optsHTML(r.options || []) + foot + '</section>';
  }
  return `<section class="card c-sq"><div class="c-h"><span class="c-ic">${I.alert}</span><span class="c-k">Looks stuck</span>${w}</div>`
    + `<h2 class="c-q">${esc(s.sq.text)}</h2>${s.sq.detail ? `<pre class="c-cmd">${esc(s.sq.detail)}</pre>` : ''}<p class="c-p">${SQ_WHY[s.sq.code] || ''}</p>`
    + '<div class="btns"><button type="button" class="btn primary" data-a="summ">Stop and summarize</button><button type="button" class="btn" data-a="int">Interrupt</button><button type="button" class="btn" data-a="let">Let it continue</button></div></section>';
}
const RIB_K = { '.': 'o', r: 'r', e: 'e', b: 'b', x: 'x', w: 'w', c: 'c' };
function nowCard(s) {
  const a = s.act || {}, sp = s.spinner;
  const r = (s.rib || []).slice(-30);
  while (r.length < 30) r.unshift('.');
  return `<section class="card c-now"><div class="c-h"><span class="c-ic">${I.act}</span><span class="c-k">Working now</span><button type="button" class="btn danger" data-a="int">${I.stop}Interrupt</button></div>`
    + `<div class="now-line"><span class="now-tool">${esc(a.tool || 'Working')}</span><span class="now-tgt">${esc(a.target || '')}</span></div>`
    + (sp ? `<p class="now-spin">${esc(sp.verb)}${sp.info ? ' · ' + esc(sp.info) : ''}</p>` : '')
    + `<div><div class="act-h"><span>Activity, last 10 minutes</span><span>now</span></div><div class="rib">${r.map((c, i) => `<i class="k-${RIB_K[c] || 'o'}${i === 29 ? ' now' : ''}"></i>`).join('')}</div>`
    + '<div class="legend"><span><i></i>Reading</span><span><i class="k-e"></i>Editing</span><span><i class="k-b"></i>Commands</span><span><i class="k-x"></i>Errors</span><span><i class="k-w"></i>Waiting for you</span></div></div></section>';
}
function reportCard(s) {
  const land = s.state === 'land', d = s.done, ago = sinceMs(s);
  const line = d ? `Finished in ${esc(d.took)} · ${esc(d.at)}` : land || ago == null ? '' : `Idle for ${human(ago)}`;
  return `<section class="card c-rep${land ? ' land' : ''}"><div class="c-h"><span class="c-ic">${land ? I.check : I.moon}</span><span class="c-k">${land ? 'Report' : 'Last report'}</span><span class="c-w">${line}</span></div>`
    + `<div class="md">${s.report ? md(s.report) : '<p>Waiting for your next prompt.</p>'}</div>`
    + (d && d.extra ? `<div class="extra">${esc(cap(d.extra))}.</div>` : '') + '</section>';
}
function changesCard(s, full) {
  const C = s.changed.slice().reverse();
  if (!C.length) return '<p class="empty">No file changes in this task yet.</p>';
  const A = C.reduce((n, c) => n + c.a, 0), D = C.reduce((n, c) => n + c.d, 0), max = Math.max(1, ...C.map(c => c.a + c.d));
  const rows = (full ? C : C.slice(0, 3)).map(c => `<div class="file">${I.file}<span class="fp" title="${esc(c.p)}">${esc(c.p)}</span><span class="plus">+${c.a}</span><span class="minus">−${c.d}</span>`
    + `<span class="fbar"><i style="width:${Math.round((64 * c.a) / max)}px"></i><i style="width:${Math.round((64 * c.d) / max)}px"></i></span></div>`).join('');
  return `<section class="card c-chg"><div class="chg-h"><b>${C.length} file${C.length > 1 ? 's' : ''} changed${full ? ' in this task' : ''}</b><span class="plus">+${A}</span><span class="minus">−${D}</span>`
    + `${full ? '' : '<button type="button" class="btn sm" data-a="tab" data-tab="changes">See all changes</button>'}</div>${rows}</section>`;
}
const STEP_K = { Read: 'r', Grep: 'r', Glob: 'r', LS: 'r', WebFetch: 'r', WebSearch: 'r', Edit: 'e', MultiEdit: 'e', Write: 'e', NotebookEdit: 'e', Bash: 'b', BashOutput: 'b', You: 'y', Task: 'v', Agent: 'v' };
function stepsCard(s) {
  return `<section class="steps"><h3>Recent steps</h3>${s.steps.map(x => {
    const meta = x.state === 'fail' ? '<em class="bad">failed</em>' : x.meta ? `<em class="${x.meta === '✓' ? 'ok' : ''}">${esc(x.meta)}</em>` : '';
    return `<div class="step${x.tool === 'You' ? ' you' : ''}"><i class="k-${STEP_K[x.tool] || 'r'}${x.state === 'run' ? ' run' : ''}"></i><b>${esc(x.tool)}</b><span title="${esc(x.target)}">${esc(x.target)}</span>${meta}<small data-at="${x.at}">${human(now() - x.at)}</small></div>`;
  }).join('')}</section>`;
}
function termHTML(lines) {
  return lines.map(l => {
    if (/^[\s─━╌┄▔▁]+$/.test(l) && /[─━╌┄▔▁]{8,}/.test(l)) return '<span class="d">────────</span>';
    const lab = l.match(/^\s*[─━╌┄▔▁]{6,}\s+(.{1,40}?)\s+[─━╌┄▔▁]+\s*$/);
    if (lab) return `<span class="d">──── ${esc(lab[1])} ──</span>`;
    let c = '';
    if (/^\s+⎿\s+(FAIL|Error|SyntaxError|Type error)/.test(l)) c = 'x';
    else if (/^⏺ [A-Z][A-Za-z]*\(/.test(l)) c = 't';
    else if (/^\s+⎿/.test(l) || /^\s*⏵⏵/.test(l)) c = 'm';
    else if (/^\s?[·✢✳✶✻✽*]\s/.test(l)) c = 's';
    else if (/^❯ /.test(l)) c = 'p';
    else if (/❯/.test(l)) c = 'y';
    return c ? `<span class="${c}">${esc(l)}</span>` : esc(l);
  }).join('\n');
}
const termCard = s => `<section class="term"><div class="term-h"><i></i><b>Live</b><span class="mono">${esc(s.tty)}</span><span class="sp"></span><span>The same screen as the Terminal tab on your Mac</span></div><pre class="tty">${termHTML((s.ground ? s.lines : s.term) || [])}</pre></section>`;

function bodyHTML(s) {
  if (tab === 'terminal') return termCard(s);
  if (tab === 'changes') return changesCard(s, true);
  let h = s.state === 'hold' ? needCard(s) : s.state === 'enr' ? nowCard(s) : reportCard(s);
  if (s.state === 'land' && s.changed.length) h += changesCard(s, false);
  if (s.steps.length) h += stepsCard(s);
  return h;
}
// On narrow screens the panel covers the list; this takes you back to it.
const backHTML = () => `<button type="button" class="p-back" data-a="close">${I.back}Sessions</button>`;
function flightPane(s) {
  return `<header class="p-head">${backHTML()}<div class="p-top">${tileHTML(s, 'lg', false)}<div class="p-id"><div class="p-line"><b>${esc(s.call)}</b><span>${esc(s.repo)}</span>${chipHTML(s)}</div>`
    + `<h1 class="p-title" title="${esc(s.task)}">${esc(s.task)}</h1></div><div class="p-btns">`
    + `${s.state === 'land' ? `<button type="button" class="btn" data-a="park">${I.check}Mark reviewed</button>` : ''}`
    + `<button type="button" class="btn" data-a="mac">${I.mac}Show on Mac</button></div></div>`
    + `<div class="p-meta">${metaHTML(s)}</div>${ctxHTML(s)}</header>${tabsHTML(s)}<div class="p-body" id="pbody">${bodyHTML(s)}</div>`;
}
function groundPane(g) {
  const run = g.state === 'run';
  const sum = `<section class="card"><div class="c-h"><span class="c-ic">${I.term}</span><span class="c-k">Terminal tab</span><span class="c-w">${run ? 'Running' : 'Idle'}</span></div>`
    + `<p class="c-p">${esc(g.note)}</p><p class="c-p">This tab isn't a Claude session. Tracon mirrors its screen, and what you send below runs here, exactly as if you typed it on the Mac.</p>`
    + `${run ? '<div class="btns"><button type="button" class="btn danger" data-a="ctrlc">Interrupt (Ctrl-C)</button></div>' : ''}</section>`;
  return `<header class="p-head">${backHTML()}<div class="p-top"><span class="tile lg t-gnd" aria-hidden="true">${I.term}</span><div class="p-id"><div class="p-line"><b>${esc(g.tty)}</b><span>${esc(g.where)}</span><span class="chip${run ? ' st-run' : ''}"><i></i>${run ? 'Running' : 'Idle'}</span></div>`
    + `<h1 class="p-title mono">${esc(g.cmd)}</h1></div><div class="p-btns"><button type="button" class="btn" data-a="mac">${I.mac}Show on Mac</button></div></div>`
    + `<div class="p-meta"><span class="mchip mono">${esc(g.tty)}</span>${run && g.start ? `<span class="mchip">Up ${human(now() - g.start)}</span>` : ''}</div></header>`
    + `${tabsHTML(g)}<div class="p-body" id="pbody">${tab === 'terminal' ? termCard(g) : sum}</div>`;
}
// What the panel shows. It is redrawn only when this changes, so reading and scrolling are not disturbed.
function paneKey(s) {
  if (s.ground) return [s.id, tab, s.state, s.cmd, s.start, tab === 'terminal' ? s.lines.join('\n') : s.note].join('|');
  const parts = [s.id, tab, s.state, s.kind, s.fuel, s.ctx, s.model, s.branch, s.mode, s.task, s.title, s.shells, s.start, s.hooks, s.changed.length];
  if (tab === 'terminal') parts.push(s.term.join('\n'));
  else if (tab === 'changes') parts.push(JSON.stringify(s.changed));
  else parts.push(JSON.stringify([s.req, s.ask, s.sq, s.report, s.done, s.act, s.spinner, s.rib.slice(-30), s.steps.map(x => x.at + x.state + x.meta), s.state === 'land' ? s.changed : 0]));
  return parts.join('|');
}
function renderPane(force) {
  const s = find(selId);
  if (!s) { pdyn.innerHTML = '<div class="p-empty">Pick a session to see it here.</div>'; paneSig = ''; paneFor = ''; setComposer(null); return; }
  if (s.ground && tab === 'changes') tab = 'summary';
  const key = paneKey(s);
  if (!force && key === paneSig) return;
  const old = $('#pbody'), same = paneFor === s.id + tab;
  const y = old && same ? old.scrollTop : 0;
  const atEnd = !old || old.scrollHeight - old.scrollTop - old.clientHeight < 40;
  pdyn.dataset.id = s.id;
  pdyn.innerHTML = s.ground ? groundPane(s) : flightPane(s);
  const body = $('#pbody');
  body.scrollTop = tab === 'terminal' && (atEnd || !same) ? body.scrollHeight : y;
  paneSig = key; paneFor = s.id + tab;
  setComposer(s);
}
function setComposer(s) {
  const hold = !!s && !s.ground && s.state === 'hold' && s.kind !== 'sq';
  $('#qchips').hidden = !s || !!s.ground || hold;
  $('#crow').hidden = !s || hold;
  $('#locked').hidden = !hold;
  $('#addImg').hidden = !s || !!s.ground;
  if (hold) $('#lockText').textContent = s.kind === 'perm' ? 'Allow or deny above. Claude is paused until you decide.' : 'Pick an answer above. Typing opens again once Claude has it.';
  $('#msg').placeholder = !s ? 'Message…' : s.ground ? `Type a command for ${s.tty}…` : `Message ${s.call}…`;
  if (typeof trayRender === 'function') trayRender();
}

/* ---------- render queue (held while a finger is down, so taps never miss) ---------- */
let qRack = false, qPane = false, qOn = false, pDown = false, drag = null, suppressClick = false;
function queue(r, p) { qRack = qRack || r; qPane = qPane || p; if (!qOn) { qOn = true; requestAnimationFrame(flush); } }
function flush() {
  qOn = false;
  if (pDown || drag) { setTimeout(() => queue(false, false), 150); return; }
  if (qRack) renderRack();
  if (qPane) renderPane();
  qRack = qPane = false;
}
document.addEventListener('pointerdown', e => { if (e.target.closest('.list, .pane')) pDown = true; }, true);
const pUp = () => { if (pDown) { pDown = false; setTimeout(() => queue(false, false), 0); } };
window.addEventListener('pointerup', pUp, true);
window.addEventListener('pointercancel', pUp, true);

/* ---------- selection ---------- */
function select(id, user) {
  const s = find(id);
  if (!s) return;
  if (selId !== id && s.state === 'hold' && s.kind !== 'sq') tab = 'summary';
  selId = id;
  $$('.need.sel, .row.sel', rack).forEach(el => el.classList.remove('sel'));
  const el = rack.querySelector(`.need[data-id="${id}"], .row[data-id="${id}"]`);
  if (el) { el.classList.add('sel'); if (user && !scoping) el.scrollIntoView({ block: 'nearest', behavior: REDUCED ? 'auto' : 'smooth' }); }
  renderPane(true);
  if (user && narrow.matches) openPane();
}
function move(d) { const L = order(); if (!L.length) return; let i = L.findIndex(x => x.id === selId); i = i < 0 ? 0 : (i + d + L.length) % L.length; select(L[i].id, true); }
function next() {
  const H = inBay('hold'), pool = H.length ? H : inBay('land');
  if (!pool.length) { toast('Nothing needs you right now.'); return; }
  const i = pool.findIndex(s => s.id === selId);
  select(pool[(i + 1) % pool.length].id, true);
}
// Opening a session on a narrow screen adds a history step, so Safari's back gesture closes it again.
let paneHist = false;
function openPane() {
  if (app.classList.contains('pane-open')) return;
  app.classList.add('pane-open'); $('#pscrim').hidden = false;
  try { history.pushState({ tracon: 'pane' }, ''); paneHist = true; } catch (e) { paneHist = false; }
}
function closePane(fromHistory) {
  if (!app.classList.contains('pane-open')) return;
  app.classList.remove('pane-open'); $('#pscrim').hidden = true;
  const pushed = paneHist;
  paneHist = false;
  if (pushed && fromHistory !== true) { try { history.back(); } catch (e) { /* not allowed */ } }
}
window.addEventListener('popstate', () => closePane(true));
$('#pscrim').addEventListener('click', () => closePane());

/* ---------- views: the list, the radar, usage ---------- */
let wake = null, view = 'list';
async function keepAwake(on) {
  try {
    if (on && !wake && 'wakeLock' in navigator) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); }
    else if (!on && wake) { await wake.release(); wake = null; }
  } catch (e) { wake = null; }
}
function setView(v, write = true) {
  if (!['list', 'scope', 'usage', 'farm'].includes(v)) v = 'list';
  const wide = v === 'usage' || v === 'farm';
  view = v; scoping = v === 'scope';
  rack.hidden = v !== 'list'; scopewrap.hidden = v !== 'scope'; $('#usagewrap').hidden = v !== 'usage'; $('#farmwrap').hidden = v !== 'farm';
  $('#pane').hidden = wide;                     // usage and the ant farm take the whole width
  if (wide) closePane(true);
  $('#bScope').setAttribute('aria-pressed', String(v === 'scope'));
  $('#bUsage').setAttribute('aria-pressed', String(v === 'usage'));
  $('#bFarm').setAttribute('aria-pressed', String(v === 'farm'));
  if (v === 'scope') Scope.start(); else Scope.stop();
  if (typeof Usage !== 'undefined') { if (v === 'usage') Usage.start(); else Usage.stop(); }
  if (typeof Farm !== 'undefined') { if (v === 'farm') Farm.start(); else Farm.stop(); }
  keepAwake(v === 'scope');
  if (write) { try { history.replaceState(history.state, '', v === 'list' ? '#list' : '#' + v); } catch (e) { /* not allowed */ } }
  if (v === 'list') queue(true, false);
}
const setScope = (on, write = true) => setView(on ? 'scope' : 'list', write);
const viewOfHash = () => ({ '#scope': 'scope', '#usage': 'usage', '#farm': 'farm' }[location.hash] || 'list');
window.addEventListener('hashchange', () => setView(viewOfHash(), false));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && scoping) keepAwake(true); });

/* ---------- toast ---------- */
let toastT = 0;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg; el.hidden = false; el.classList.remove('out');
  clearTimeout(toastT);
  toastT = setTimeout(() => { el.classList.add('out'); setTimeout(() => { el.hidden = true; }, 260); }, 2800);
}
