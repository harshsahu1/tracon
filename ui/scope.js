'use strict';
/* Scope view: every session is a target on a radar. The rings say what it needs
   (holding at the center, then landed, en route, parked) and each folder gets a sector. */

const Scope = (() => {
  const wrap = document.getElementById('scopewrap');
  const cvs = document.getElementById('scope');
  const ctx = cvs.getContext('2d');
  const RING = { hold: 0.27, land: 0.52, enr: 0.76, park: 0.94 };
  const RING_LABEL = { hold: 'NEEDS YOU', land: 'REVIEW', enr: 'WORKING', park: 'IDLE' };
  const pos = new Map();
  let W = 1, H = 1, dpr = 1, raf = 0, last = 0, on = false, sweep = -Math.PI / 2, P = null;

  function palette() {
    if (P) return P;
    const cs = getComputedStyle(document.documentElement);
    const g = n => cs.getPropertyValue(n).trim();
    P = { bg: g('--scope'), ph: g('--phosphor'), amber: g('--s-amber'), green: g('--s-green'), cyan: g('--s-cyan'), red: g('--s-red'), dim: g('--s-dim') };
    return P;
  }
  const resetPalette = () => { P = null; };
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', resetPalette);
  new MutationObserver(resetPalette).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  function rgba(hex, a) {
    let h = hex.replace('#', '');
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    const n = parseInt(h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  function size() {
    const r = wrap.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = Math.max(1, r.width); H = Math.max(1, r.height);
    cvs.width = Math.round(W * dpr); cvs.height = Math.round(H * dpr);
  }

  function layout() {
    const cx = W / 2, cy = H / 2 + 4;
    const R = Math.max(70, Math.min(W, H) / 2 - 44);
    const repos = [...new Set(S.map(s => s.repo))].sort((a, b) => a.localeCompare(b));
    const span = (Math.PI * 2) / repos.length;
    const tg = new Map();
    repos.forEach((repo, k) => {
      const list = S.filter(s => s.repo === repo).sort((a, b) => a.call.localeCompare(b.call, undefined, { numeric: true }));
      list.forEach((s, i) => {
        tg.set(s.id, { a: -Math.PI / 2 + k * span + ((i + 1) / (list.length + 1)) * span, r: R * RING[s.state], i });
      });
    });
    return { cx, cy, R, repos, span, tg };
  }

  function color(s, p) {
    if (s.state === 'hold') return s.kind === 'sq' ? p.red : p.amber;
    if (s.state === 'land') return p.green;
    if (s.state === 'enr') return p.cyan;
    return p.dim;
  }

  function draw(t) {
    const p = palette();
    const { cx, cy, R, repos, span, tg } = layout();
    const mono = '"B612 Mono", ui-monospace, Menlo, monospace';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = p.bg; ctx.fillRect(0, 0, W, H);

    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
    glow.addColorStop(0, rgba(p.ph, 0.1)); glow.addColorStop(1, rgba(p.ph, 0.015));
    ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();

    // sector lines
    ctx.save(); ctx.setLineDash([2, 6]); ctx.lineWidth = 1; ctx.strokeStyle = rgba(p.ph, 0.2);
    repos.forEach((_, k) => {
      const a = -Math.PI / 2 + k * span;
      ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * R * 0.12, cy + Math.sin(a) * R * 0.12);
      ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); ctx.stroke();
    });
    ctx.restore();

    // rings
    for (const st of Object.keys(RING)) {
      ctx.strokeStyle = rgba(p.ph, st === 'hold' ? 0.4 : 0.2); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(cx, cy, R * RING[st], 0, Math.PI * 2); ctx.stroke();
    }
    ctx.strokeStyle = rgba(p.ph, 0.5); ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();

    // bearing ticks
    for (let d = 0; d < 360; d += 5) {
      const a = ((d - 90) * Math.PI) / 180, len = d % 30 === 0 ? 9 : d % 10 === 0 ? 5 : 2.5;
      ctx.strokeStyle = rgba(p.ph, d % 30 === 0 ? 0.6 : 0.28);
      ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
      ctx.lineTo(cx + Math.cos(a) * (R - len), cy + Math.sin(a) * (R - len)); ctx.stroke();
    }

    // ring labels, centered on the ring at north
    ctx.font = `9px ${mono}`; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    for (const st of Object.keys(RING)) { ctx.fillStyle = rgba(p.ph, 0.42); ctx.fillText(RING_LABEL[st], cx, cy - R * RING[st] - 3); }

    // sector labels: the folder code, outside the rim
    ctx.font = `700 11px ${mono}`; ctx.textBaseline = 'middle';
    repos.forEach((repo, k) => {
      const a = -Math.PI / 2 + (k + 0.5) * span, c = Math.cos(a);
      ctx.textAlign = c > 0.3 ? 'left' : c < -0.3 ? 'right' : 'center';
      ctx.fillStyle = rgba(p.ph, 0.75);
      ctx.fillText(codeOf(repo), cx + c * (R + 12), cy + Math.sin(a) * (R + 14));
    });

    // sweep
    if (!REDUCED) {
      const steps = 26;
      for (let i = 0; i < steps; i++) {
        const a1 = sweep - i * 0.028, a0 = a1 - 0.03;
        ctx.fillStyle = rgba(p.ph, 0.13 * (1 - i / steps));
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, a0, a1); ctx.closePath(); ctx.fill();
      }
      ctx.strokeStyle = rgba(p.ph, 0.8); ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(sweep) * R, cy + Math.sin(sweep) * R); ctx.stroke();
    }

    // you, at the center
    ctx.strokeStyle = rgba(p.ph, 0.75); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(cx - 6, cy); ctx.lineTo(cx + 6, cy); ctx.moveTo(cx, cy - 6); ctx.lineTo(cx, cy + 6); ctx.stroke();
    ctx.font = `9px ${mono}`; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = rgba(p.ph, 0.7);
    ctx.fillText('YOU', cx, cy + 9);

    // targets
    for (const s of S) {
      const g = tg.get(s.id); if (!g) continue;
      let q = pos.get(s.id);
      if (!q) { q = { a: g.a, r: g.r, trail: [] }; pos.set(s.id, q); }
      const k = REDUCED ? 1 : 0.06, before = q.r;
      q.r += (g.r - q.r) * k; q.a += (g.a - q.a) * k;
      if (Math.abs(before - q.r) > 0.35) { q.trail.push([q.a, q.r]); if (q.trail.length > 16) q.trail.shift(); }
      else if (q.trail.length && Math.random() < 0.06) q.trail.shift();
      const x = cx + Math.cos(q.a) * q.r, y = cy + Math.sin(q.a) * q.r;
      q.x = x; q.y = y;

      const col = color(s, p);
      let d = (sweep - q.a) % (Math.PI * 2); if (d < 0) d += Math.PI * 2;
      const lit = REDUCED ? 0.6 : Math.exp(-d * 1.6);
      const blink = s.state === 'hold' ? (s.kind === 'sq' ? (Math.floor(t / 350) % 2 ? 1 : 0.3) : 0.6 + 0.4 * Math.sin(t / 320)) : 1;
      const al = Math.min(1, (s.state === 'park' ? 0.35 : 0.62) + lit * 0.5) * blink;

      q.trail.forEach((tp, i) => {
        ctx.fillStyle = rgba(col, 0.1 + (i / q.trail.length) * 0.25);
        ctx.beginPath(); ctx.arc(cx + Math.cos(tp[0]) * tp[1], cy + Math.sin(tp[0]) * tp[1], 1.5, 0, Math.PI * 2); ctx.fill();
      });

      ctx.fillStyle = rgba(col, al); ctx.strokeStyle = rgba(col, al); ctx.lineWidth = 1.6;
      if (s.state === 'hold') { ctx.beginPath(); ctx.moveTo(x, y - 7); ctx.lineTo(x + 7, y); ctx.lineTo(x, y + 7); ctx.lineTo(x - 7, y); ctx.closePath(); ctx.fill(); }
      else if (s.state === 'land') ctx.fillRect(x - 4.5, y - 4.5, 9, 9);
      else if (s.state === 'enr') { ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.stroke(); ctx.beginPath(); ctx.arc(x, y, 1.6, 0, Math.PI * 2); ctx.fill(); }
      else { ctx.beginPath(); ctx.arc(x, y, 2.6, 0, Math.PI * 2); ctx.fill(); }
      if (s.kind === 'sq' && !REDUCED) {
        const ring = 8 + ((t / 40) % 14);
        ctx.strokeStyle = rgba(col, Math.max(0, 0.6 - (ring - 8) / 24)); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(x, y, ring, 0, Math.PI * 2); ctx.stroke();
      }
      if (s.id === selId) { ctx.strokeStyle = rgba(p.cyan, 0.95); ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x, y, 12, 0, Math.PI * 2); ctx.stroke(); }

      // data block on a leader line; neighbours alternate up and down
      const dir = Math.cos(q.a) >= 0 ? 1 : -1, up = g.i % 2 === 0 ? -1 : 1;
      const lx = x + dir * 14, ly = y + up * 13;
      ctx.strokeStyle = rgba(col, Math.max(0.4, al * 0.8)); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x + dir * 6, y + up * 6); ctx.lineTo(lx, ly); ctx.stroke();
      ctx.textAlign = dir > 0 ? 'left' : 'right';
      ctx.textBaseline = up < 0 ? 'bottom' : 'top';
      const tx = lx + dir * 3;
      ctx.font = `700 12px ${mono}`; ctx.fillStyle = rgba(col, Math.max(0.6, al));
      ctx.fillText(s.call, tx, up < 0 ? ly - 11 : ly);
      ctx.font = `10px ${mono}`; ctx.fillStyle = rgba(p.ph, 0.72);
      ctx.fillText(`${s.fuel == null ? "—" : Math.round(s.fuel)}  ${s.since == null ? '—' : durShort(now() - s.since)}`, tx, up < 0 ? ly : ly + 14);
    }
  }

  function frame(t) {
    if (!on) return;
    const dt = last ? Math.min(80, t - last) : 16; last = t;
    if (!REDUCED) sweep += (dt / 4200) * Math.PI * 2;
    draw(t);
    raf = requestAnimationFrame(frame);
  }

  cvs.addEventListener('pointerdown', e => {
    const r = cvs.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    let best = null, bd = 30 * 30;
    for (const s of S) {
      const q = pos.get(s.id); if (!q || q.x == null) continue;
      const d = (q.x - x) ** 2 + (q.y - y) ** 2;
      if (d < bd) { bd = d; best = s; }
    }
    if (best) select(best.id, true);
  });

  new ResizeObserver(() => { if (on) size(); }).observe(wrap);

  return {
    start() { on = true; size(); last = 0; cancelAnimationFrame(raf); raf = requestAnimationFrame(frame); },
    stop() { on = false; cancelAnimationFrame(raf); },
  };
})();
