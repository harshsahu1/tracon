'use strict';
/* Usage: tokens used, lines added and removed, and Claude's working time, across every session. Live while the
   screen is open: it asks tracond every 5 seconds, and tracond reads what's new in Claude Code's logs. */

const Usage = (() => {
  const wrap = $('#usagewrap'), body = $('#uBody'), tip = $('#uTip');
  // Validated (dataviz validator, dark, on the card surface #161A20): blue, orange, aqua, yellow; blue <-> red.
  const C = { blue: '#3987e5', orange: '#d95926', aqua: '#199e70', yellow: '#c98500', red: '#e66767' };
  const RANGES = [['today', 'Today'], ['7d', '7 days'], ['30d', '30 days'], ['all', 'All time']];
  let range = 'today', data = null, sig = '', timer = 0, on = false, tips = [], shownTotal = 0, anim = 0;
  try { range = localStorage.getItem('tracon.range') || 'today'; } catch (e) { /* storage blocked */ }
  if (!RANGES.some(r => r[0] === range)) range = 'today';

  const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
  const C1 = n => compact.format(n || 0);
  const full = n => Math.round(n || 0).toLocaleString();
  const plural = (n, one, many = one + 's') => `${full(n)} ${n === 1 ? one : many}`;
  const hours = ms => { const m = Math.round((ms || 0) / 6e4); if (m < 60) return m + 'm'; const h = Math.floor(m / 60); return h >= 100 ? h + 'h' : `${h}h ${m % 60}m`; };
  const dayName = k => { const d = new Date(k + 'T12:00:00'); return `${d.getDate()} ${d.toLocaleString('en', { month: 'short' })}`; };
  const slotName = k => (range === 'today' ? `${k.slice(11, 13)}:00 – ${String((+k.slice(11, 13) + 1) % 24).padStart(2, '0')}:00` : dayName(k));
  const axisName = (k, i) => (range === 'today' ? k.slice(11, 13) : dayName(k));
  const periodWord = () => ({ today: 'today', '7d': 'in the last 7 days', '30d': 'in the last 30 days', all: 'in all of Claude Code’s logs' }[range]);

  /* ---------- tooltips: the value leads, the label follows; built with textContent ---------- */
  const tipAdd = (title, rows) => { tips.push({ title, rows }); return tips.length - 1; };
  let lifted = null;
  function showTip(el, x, y) {
    const t = tips[+el.dataset.tip];
    if (!t) return;
    tip.textContent = '';
    t.rows.forEach((r, i) => { const e = document.createElement(i ? 'span' : 'b'); e.textContent = r; tip.appendChild(e); });
    const cap = document.createElement('small'); cap.textContent = t.title; tip.appendChild(cap);
    tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.max(8, Math.min(innerWidth - w - 8, x - w / 2)) + 'px';
    tip.style.top = (y - h - 14 < 8 ? y + 18 : y - h - 14) + 'px';
    if (lifted) lifted.classList.remove('hov');
    const svg = el.closest('svg');
    lifted = svg ? svg.querySelector(`[data-bar="${el.dataset.bar}"]:not(.hit)`) : el;
    if (lifted) lifted.classList.add('hov');
  }
  function hideTip() { tip.hidden = true; if (lifted) { lifted.classList.remove('hov'); lifted = null; } }
  wrap.addEventListener('pointerover', e => { const el = e.target.closest('[data-tip]'); if (el) showTip(el, e.clientX, e.clientY); });
  wrap.addEventListener('pointermove', e => { const el = e.target.closest('[data-tip]'); if (el && !tip.hidden) showTip(el, e.clientX, e.clientY); });
  wrap.addEventListener('pointerout', e => { if (!e.relatedTarget || !e.relatedTarget.closest || !e.relatedTarget.closest('[data-tip]')) hideTip(); });
  wrap.addEventListener('focusin', e => { const el = e.target.closest('[data-tip]'); if (el) { const r = el.getBoundingClientRect(); showTip(el, r.left + r.width / 2, r.top); } });
  wrap.addEventListener('focusout', hideTip);
  wrap.addEventListener('scroll', hideTip, true);

  /* ---------- charts (plain SVG, measured to the card's width) ---------- */
  function niceMax(v) {
    if (!(v > 0)) return 1;
    const e = Math.pow(10, Math.floor(Math.log10(v))), f = v / e;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * e;
  }
  // A bar with a 4px rounded data end and a square end on the baseline.
  function barPath(x, y, w, h, up) {
    const r = Math.min(4, w / 2, h);
    return up
      ? `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`
      : `M${x},${y}V${y + h - r}Q${x},${y + h} ${x + r},${y + h}H${x + w - r}Q${x + w},${y + h} ${x + w},${y + h - r}V${y}Z`;
  }
  const svgOpen = (W, H, label) => `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">`;
  function frame(el) {
    const W = Math.max(260, Math.floor(el.clientWidth)), H = 200, L = 48, R = 6, T = 10, B = 26;
    return { W, H, L, R, T, B, pw: W - L - R, ph: H - T - B };
  }
  function xTicks(f, s) {
    const n = s.length, band = f.pw / n, every = range === 'today' ? 6 : Math.max(1, Math.ceil(n / Math.max(2, Math.floor(f.pw / 70))));
    let g = '';
    s.forEach((x, i) => { if (i % every === 0) g += `<text x="${f.L + i * band + band / 2}" y="${f.H - 7}" class="ax" text-anchor="middle">${esc(axisName(x.k, i))}</text>`; });
    return g;
  }
  function columns(el, s) {
    const f = frame(el), n = s.length, band = f.pw / n, bw = Math.max(2, Math.min(24, band - 2));
    const max = niceMax(Math.max(0, ...s.map(x => x.tok)));
    let g = '', bars = '', hits = '';
    for (const k of [0, 0.5, 1]) {
      const y = f.T + f.ph - k * f.ph;
      g += `<line x1="${f.L}" x2="${f.W - f.R}" y1="${y}" y2="${y}" class="${k ? 'gl' : 'bl'}"/><text x="${f.L - 8}" y="${y + 4}" class="ax" text-anchor="end">${C1(max * k)}</text>`;
    }
    s.forEach((x, i) => {
      const bx = f.L + i * band + (band - bw) / 2, h = x.tok ? Math.max(2, Math.round((f.ph * x.tok) / max)) : 0;
      if (h) bars += `<path d="${barPath(bx, f.T + f.ph - h, bw, h, true)}" fill="${C.blue}" data-bar="${i}"/>`;
      const t = tipAdd(slotName(x.k), [`${full(x.tok)} tokens`, `${C1(x.out)} written by Claude`]);
      hits += `<rect class="hit" x="${f.L + i * band}" y="${f.T}" width="${band}" height="${f.ph}" data-tip="${t}" data-bar="${i}" tabindex="0" aria-label="${esc(slotName(x.k))}: ${full(x.tok)} tokens"/>`;
    });
    el.innerHTML = svgOpen(f.W, f.H, `Tokens ${periodWord()}`) + g + xTicks(f, s) + bars + hits + '</svg>';
  }
  function diverging(el, s) {
    const f = frame(el), n = s.length, band = f.pw / n, bw = Math.max(2, Math.min(24, band - 2)), half = f.ph / 2, mid = f.T + half;
    const max = niceMax(Math.max(1, ...s.map(x => Math.max(x.a, x.d))));
    let g = '', bars = '', hits = '';
    for (const k of [1, 0, -1]) {
      const y = mid - k * half;
      g += `<line x1="${f.L}" x2="${f.W - f.R}" y1="${y}" y2="${y}" class="${k ? 'gl' : 'bl'}"/><text x="${f.L - 8}" y="${y + 4}" class="ax" text-anchor="end">${k > 0 ? '+' : k < 0 ? '−' : ''}${C1(max * Math.abs(k))}</text>`;
    }
    s.forEach((x, i) => {
      const bx = f.L + i * band + (band - bw) / 2;
      const ha = x.a ? Math.max(2, Math.round((half * x.a) / max)) : 0, hd = x.d ? Math.max(2, Math.round((half * x.d) / max)) : 0;
      if (ha) bars += `<path d="${barPath(bx, mid - ha, bw, ha, true)}" fill="${C.blue}" data-bar="${i}"/>`;
      if (hd) bars += `<path d="${barPath(bx, mid, bw, hd, false)}" fill="${C.red}" data-bar="${i}"/>`;
      const t = tipAdd(slotName(x.k), [`+${full(x.a)} added · −${full(x.d)} removed`, `${x.a - x.d >= 0 ? '+' : '−'}${full(Math.abs(x.a - x.d))} lines net`]);
      hits += `<rect class="hit" x="${f.L + i * band}" y="${f.T}" width="${band}" height="${f.ph}" data-tip="${t}" data-bar="${i}" tabindex="0" aria-label="${esc(slotName(x.k))}: ${full(x.a)} lines added, ${full(x.d)} removed"/>`;
    });
    el.innerHTML = svgOpen(f.W, f.H, `Lines added and removed ${periodWord()}`) + g + xTicks(f, s) + bars + hits + '</svg>';
  }
  function drawCharts() {
    if (!data) return;
    const a = body.querySelector('[data-chart="tok"]'), b = body.querySelector('[data-chart="lines"]');
    if (a) columns(a, data.series);
    if (b) diverging(b, data.series);
  }

  // Horizontal bars: the name, a bar, and the value at its tip (all in text colors; the bar carries the color).
  function hbars(rows, value, tipRows, extra) {
    if (!rows.length) return '<p class="u-none">Nothing yet.</p>';
    const max = Math.max(...rows.map(value)) || 1;
    return `<div class="hbars">${rows.map(r => {
      const v = value(r), t = tipAdd(r.name, tipRows(r));
      return `<div class="hrow" data-tip="${t}" tabindex="0"><span class="hl">${esc(r.name)}</span><span class="ht"><span class="hb" style="width:${Math.max(1.5, (100 * v) / max)}%"></span></span><span class="hv">${esc(C1(v))}</span>${extra ? `<span class="hx">${extra(r)}</span>` : ''}</div>`;
    }).join('')}</div>`;
  }

  /* ---------- the screen ---------- */
  function renderRange() {
    $('#uRange').innerHTML = RANGES.map(([k, l]) => `<button type="button" class="${k === range ? 'on' : ''}" aria-pressed="${k === range}" data-range="${k}">${l}</button>`).join('');
  }
  function renderLive() {
    const el = $('#uLive');
    if (!data) { el.innerHTML = '<i></i>Connecting…'; return; }
    el.innerHTML = data.scanning && data.progress < 0.99 ? `<i class="busy"></i>Reading Claude Code’s logs… ${Math.round(data.progress * 100)}%` : '<i></i>Live';
  }
  function render() {
    tips = [];
    hideTip();
    if (!data) { body.innerHTML = '<p class="u-none">Reading Claude Code’s logs…</p>'; return; }
    const d = data, T = d.tokens, L = d.lines;
    if (!T.total && !L.added && !L.removed && !d.prompts) {
      body.innerHTML = `<section class="u-card"><p class="u-none">No Claude Code activity ${periodWord()}.</p></section>`;
      return;
    }
    // All time uses Claude Code's own saved totals; the split by kind comes from the logs, scaled to match.
    const big = d.claude ? d.claude.total : T.total, k = T.total ? big / T.total : 1;
    const parts = [['Written by Claude', T.out * k, C.blue], ['New input', T.in * k, C.orange], ['Cache writes', T.cw * k, C.aqua], ['Cache reads', T.cr * k, C.yellow]];
    const seg = parts.map(([n, v, c]) => {
      if (!v) return '';
      const s = v / big, pct = s >= 0.1 ? Math.round(s * 100) + '%' : (s * 100).toFixed(s < 0.01 ? 2 : 1) + '%';
      const t = tipAdd(n, [`${full(v)} tokens`, `${pct} of all tokens`]);
      return `<span class="sb" style="flex:${(s * 1000).toFixed(3)} 1 0;background:${c}" data-tip="${t}" tabindex="0" aria-label="${n}: ${full(v)} tokens, ${pct}">${s >= 0.12 ? pct : ''}</span>`;
    }).join('');
    const net = L.added - L.removed;
    const acc = d.claude
      ? d.claude.accounts.map(a => { const l = (d.accounts || []).find(x => x.name === a.acct) || {}; return { name: a.acct, tok: a.total, a: l.a || 0, d: l.d || 0 }; })
      : (d.accounts || []);
    const table = d.series.filter(x => x.tok || x.a || x.d).map(x => `<tr><td>${esc(slotName(x.k))}</td><td>${full(x.tok)}</td><td>${full(x.out)}</td><td>${full(x.a)}</td><td>${full(x.d)}</td></tr>`).join('');
    body.innerHTML = `
      <section class="u-card u-hero">
        <div class="u-h"><span class="t-l">Tokens ${periodWord()}</span><span class="t-s">${plural(d.replies, 'reply', 'replies')}</span></div>
        <div class="hero-n"><b id="uHero">${C1(shownTotal || big)}</b><span>${full(big)} tokens</span></div>
        <div class="segbar" role="group" aria-label="Where the tokens went">${seg}</div>
        <div class="u-legend">${parts.map(([n, v, c]) => `<span><i style="background:${c}"></i>${n} <b>${C1(v)}</b></span>`).join('')}</div>
        <p class="t-s">Most tokens are cache reads: Claude re-reading the conversation so far, which costs a small fraction of new input.</p>
        <p class="t-s u-note">${d.claude ? `Claude Code’s own count: its saved stats${d.claude.through ? ` through ${esc(dayName(d.claude.through))}` : ''}, plus everything logged since.` : 'Counted the way Claude Code counts.'} Counting each reply only once, which is what the API actually processed, gives <b>${C1(d.uniq)}</b>.</p>
      </section>
      <div class="u-tiles">
        <section class="u-card"><span class="t-l">Lines changed</span><b class="t-v">+${full(L.added)} <span class="minus-v">−${full(L.removed)}</span></b><span class="t-s">${plural(L.files, 'file')} · ${net >= 0 ? '+' : '−'}${full(Math.abs(net))} net</span></section>
        <section class="u-card"><span class="t-l">Claude worked</span><b class="t-v">${hours(d.workMs)}</b><span class="t-s">${plural(d.toolCalls, 'tool call')}</span></section>
        <section class="u-card"><span class="t-l">Your prompts</span><b class="t-v">${full(d.prompts)}</b><span class="t-s">across ${plural(d.sessions, 'session')}</span></section>
      </div>
      <div class="u-grid2">
        <section class="u-card"><div class="u-h"><span class="t-l">${range === 'today' ? 'Tokens by hour' : 'Tokens by day'}</span></div><div class="chart" data-chart="tok"></div></section>
        <section class="u-card"><div class="u-h"><span class="t-l">Lines added and removed</span><span class="u-key"><span><i style="background:${C.blue}"></i>Added</span><span><i style="background:${C.red}"></i>Removed</span></span></div><div class="chart" data-chart="lines"></div></section>
      </div>
      <div class="u-grid3">
        ${acc.length > 1 ? `<section class="u-card"><span class="t-l">By account</span>${hbars(acc, r => r.tok, r => [`${full(r.tok)} tokens`, `+${full(r.a)} −${full(r.d)} lines`], r => `+${esc(C1(r.a))} −${esc(C1(r.d))}`)}</section>` : ''}
        <section class="u-card"><span class="t-l">By project</span>${hbars(d.projects, r => r.tok, r => [`${full(r.tok)} tokens`, `+${full(r.a)} −${full(r.d)} lines`], r => `+${esc(C1(r.a))} −${esc(C1(r.d))}`)}</section>
        <section class="u-card"><span class="t-l">By model</span>${hbars(d.models, r => r.tok, r => [`${full(r.tok)} tokens`, `${T.total ? ((100 * r.tok) / T.total).toFixed(1) : 0}% of all tokens`])}</section>
        <section class="u-card"><span class="t-l">Most used tools</span>${hbars(d.tools, r => r.n, r => [plural(r.n, 'call'), d.toolCalls ? `${((100 * r.n) / d.toolCalls).toFixed(1)}% of tool calls` : ''])}</section>
      </div>
      <details class="u-card u-table"><summary>The numbers as a table</summary>
        <div class="md-table"><table><thead><tr><th>${range === 'today' ? 'Hour' : 'Day'}</th><th>Tokens</th><th>Written by Claude</th><th>Lines added</th><th>Lines removed</th></tr></thead><tbody>${table || '<tr><td colspan="5">No activity.</td></tr>'}</tbody></table></div>
      </details>`;
    drawCharts();
    countTo(big);
  }
  // The big number counts up to the new total when it grows.
  function countTo(target) {
    const el = $('#uHero');
    cancelAnimationFrame(anim);
    if (!el) return;
    const from = shownTotal && shownTotal < target ? shownTotal : target;
    shownTotal = target;
    if (from === target || REDUCED) { el.textContent = C1(target); return; }
    const t0 = performance.now();
    const step = t => { const k = Math.min(1, (t - t0) / 700), v = from + (target - from) * (1 - Math.pow(1 - k, 3)); el.textContent = C1(v); if (k < 1) anim = requestAnimationFrame(step); };
    anim = requestAnimationFrame(step);
  }

  async function load() {
    try {
      const d = await api('/api/stats?range=' + encodeURIComponent(range));
      if (d.range !== range) return;
      data = d;
      renderLive();
      const s = JSON.stringify({ ...d, updated: 0, progress: 0 });
      if (s !== sig) { sig = s; render(); }
    } catch (e) { $('#uLive').textContent = e.message; }
  }
  wrap.addEventListener('click', e => {
    const b = e.target.closest('[data-range]');
    if (!b || b.dataset.range === range) return;
    range = b.dataset.range;
    try { localStorage.setItem('tracon.range', range); } catch (x) { /* storage blocked */ }
    data = null; sig = ''; shownTotal = 0;
    renderRange(); renderLive(); render(); load();
  });
  let rz = 0;
  window.addEventListener('resize', () => { if (on && data) { clearTimeout(rz); rz = setTimeout(() => { tips = tips.slice(0); drawCharts(); }, 120); } });

  return {
    start() {
      if (on) return;
      on = true;
      renderRange(); renderLive(); render(); load();
      timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 5000);
    },
    stop() { on = false; clearInterval(timer); hideTip(); },
  };
})();
