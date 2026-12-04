'use strict';
/* Ant farm: AI personas try your site in a real browser and report where they got stuck. Here you start a run,
   watch it live, read the grouped findings (and send one to a Claude session to fix), and replay each
   persona's visit screen by screen with what they were thinking. The runs live on the Mac in ~/.tracon/antfarm. */

const Farm = (() => {
  const wrap = $('#farmwrap'), body = $('#fBody');
  // Outcomes are states, so they wear the board's status colors, always with a label beside them.
  const OUT = { success: ['Reached the goal', 'var(--green)'], gave_up: ['Gave up', 'var(--amber)'], stuck: ['Got stuck', 'var(--orange)'], bug: ['Hit a bug', 'var(--red)'] };
  const ORDER = ['success', 'gave_up', 'stuck', 'bug'];
  const SEV = { high: 'High', medium: 'Medium', low: 'Low' };
  let runs = [], accounts = [], installed = true, cur = null, detail = null, loaded = false;
  let timer = 0, on = false, sigRuns = '', sigRun = '', armed = '', armT = 0;
  try { cur = localStorage.getItem('tracon.farm') || null; } catch (e) { /* storage blocked */ }

  const host = u => { try { return new URL(u).host; } catch (e) { return u; } };
  const when = t => new Date(t).toLocaleString('en', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const tok = n => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n || 0));
  const live = r => r.status === 'running' || r.status === 'grouping';
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const shotUrl = (pid, f) => `/api/farm/shot?id=${encodeURIComponent(detail.run.id)}&p=${encodeURIComponent(pid)}&f=${encodeURIComponent(f)}&token=${encodeURIComponent(getToken())}`;
  function statusText(r, done, count) {
    if (r.status === 'done') return `Finished ${when(r.finished || r.created)}`;
    if (r.status === 'stopped') return 'Stopped before finishing';
    if (r.status === 'grouping') return 'Grouping what they found…';
    return `Running: ${done} of ${count} done`;
  }
  const outChip = (p, runStatus) => {
    const o = p.outcome ? OUT[p.outcome] : null;
    const word = o ? o[0] : p.status === 'running' ? 'Trying now…' : p.status === 'stopped' || runStatus === 'stopped' ? 'Stopped' : 'Waiting';
    return `<span class="chip f-out${p.status === 'running' ? ' busy' : ''}"${o ? ` style="--oc:${o[1]}"` : ''}><i></i>${word}</span>`;
  };

  /* ---------- the view ---------- */
  function outcomeBar(counts, total) {
    const rest = total - ORDER.reduce((n, o) => n + (counts[o] || 0), 0);
    const label = ORDER.map(o => `${OUT[o][0]}: ${counts[o] || 0}`).join(', ') + (rest > 0 ? `, not finished: ${rest}` : '');
    return `<div class="segbar f-seg" role="img" aria-label="${label}">`
      + ORDER.filter(o => counts[o]).map(o => `<span class="sb" style="flex:${counts[o]} 1 0;background:${OUT[o][1]}" title="${OUT[o][0]}: ${counts[o]}"></span>`).join('')
      + (rest > 0 ? `<span class="sb f-wait" style="flex:${rest} 1 0" title="Not finished: ${rest}"></span>` : '') + '</div>'
      + `<div class="u-legend">${ORDER.map(o => `<span><i style="background:${OUT[o][1]}"></i>${OUT[o][0]} <b>${counts[o] || 0}</b></span>`).join('')}`
      + (rest > 0 ? `<span><i class="f-wait"></i>Not finished <b>${rest}</b></span>` : '') + '</div>';
  }
  const runCard = r => `<button type="button" class="f-run${r.id === cur ? ' on' : ''}" data-farm-run="${esc(r.id)}"${r.id === cur ? ' aria-current="true"' : ''}>`
    + `<span class="f-run-h"><b>${esc(host(r.url))}</b>${live(r) ? '<span class="f-live"><i></i>Live</span>' : ''}</span>`
    + `<span class="f-run-g">${esc(r.goal)}</span>`
    + `<em>${r.status === 'done' ? `${r.outcomes.success || 0} of ${r.count} reached the goal` : esc(statusText(r, r.done, r.count))} · ${esc(when(r.created))}</em></button>`;

  function mainHTML() {
    if (!installed) return `<section class="u-card"><h2 class="f-goal">The ant farm isn’t installed on your Mac yet</h2><p class="t-s">Run <code>npm install</code> in the Tracon/antfarm folder, then <code>npx playwright install webkit</code>.</p></section>`;
    if (!runs.length) {
      return `<section class="u-card f-intro"><h2 class="f-goal">Send AI personas through your site</h2>`
        + '<p class="t-s">Each persona is a different kind of person, like a bakery owner on her phone between customers, a skeptical CTO, or a retired teacher with weak eyesight. Each one tries to do one thing on your site in a real browser on your Mac, thinking out loud as they go.</p>'
        + '<ol class="f-how"><li><b>They try it.</b> Two at a time, each in its own browser, as an iPhone or a laptop.</li><li><b>You see where they got stuck.</b> Their problems are grouped into findings, worst first, with a fix for each.</li><li><b>You replay any visit</b> screen by screen, with what they were thinking, and send a finding to a Claude session to fix.</li></ol>'
        + `<div class="btns"><button type="button" class="btn primary" data-farm="new">Start the first run</button></div></section>`;
    }
    if (!detail || detail.run.id !== cur) return '<p class="u-none">Loading…</p>';
    const r = detail.run, n = r.personas.length, counts = {};
    for (const p of r.personas) if (p.outcome) counts[p.outcome] = (counts[p.outcome] || 0) + 1;
    const done = r.personas.filter(p => p.status === 'done').length;
    const tokens = r.personas.reduce((t, p) => t + (p.tokens || 0), 0) + (r.findTokens || 0);
    const acts = live(r)
      ? '<button type="button" class="btn sm" data-farm="stop">Stop the run</button>'
      : `<button type="button" class="btn sm" data-farm="again">Run again</button><button type="button" class="btn sm${armed === r.id ? ' danger' : ''}" data-farm="delete">${armed === r.id ? 'Tap again to delete' : 'Delete'}</button>`;
    const head = `<section class="u-card"><div class="u-h"><span class="t-l">${esc(statusText(r, done, n))}</span>`
      + `<span class="t-s">${plural(n, 'persona', 'personas')} · ${esc(r.model)}${r.account ? ' · ' + esc(r.account) : ''}${tokens ? ` · ${tok(tokens)} tokens` : ''}</span></div>`
      + `<h2 class="f-goal">${esc(r.goal)}</h2><a class="f-url" href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url)}</a>`
      + outcomeBar(counts, n) + `<div class="btns">${acts}</div></section>`;
    const finds = r.findings && r.findings.length
      ? r.findings.map((f, i) => `<article class="f-find"><div class="f-fh"><span class="chip sev-${f.severity}"><i></i>${SEV[f.severity]}</span>`
        + `<span class="t-s">${f.personas.length ? `${f.personas.length} of ${n}: ${esc(f.personas.join(', '))}` : ''}</span></div>`
        + `<b class="f-ft">${esc(f.title)}</b>${f.quote ? `<q>${esc(f.quote)}</q>` : ''}${f.fix ? `<p class="t-s"><b>Fix:</b> ${esc(f.fix)}</p>` : ''}`
        + `<div class="btns"><button type="button" class="btn sm" data-farm-fix="${i}">Send to a Claude session</button></div></article>`).join('')
      : `<p class="u-none">${r.status === 'done' ? 'Nothing got in anyone’s way.' : r.status === 'stopped' ? 'The run stopped before their problems were grouped.' : 'Findings appear once every persona has finished.'}</p>`;
    const people = r.personas.map(p => {
      const [bg, ink] = tileColors(p.name);
      const line = p.quotes && p.quotes[0] ? `<q>${esc(p.quotes[0])}</q>` : p.error ? `<span class="t-s">${esc(p.error)}</span>` : p.reason ? `<span class="t-s">${esc(p.reason)}</span>` : '';
      return `<button type="button" class="f-person" data-farm-p="${esc(p.id)}" aria-label="${esc(p.name)}: replay the visit">`
        + `<span class="f-top"><span class="f-ava" style="background:${bg};color:${ink}">${esc(p.name[0])}</span><span class="f-pt"><b>${esc(p.name)}</b><span>${esc(p.about)}</span></span></span>`
        + `<span class="f-meta">${outChip(p, r.status)}<span class="t-s">${p.device === 'mobile' ? 'iPhone' : 'Laptop'} · ${plural(p.steps, 'step', 'steps')}</span></span>`
        + line + (p.reason && p.quotes && p.quotes[0] ? `<span class="t-s f-why">${esc(p.reason)}</span>` : '') + '</button>';
    }).join('');
    return head + `<section class="u-card"><span class="t-l">Findings</span>${finds}</section>`
      + `<div class="f-sec"><span class="t-l">The personas</span><span class="t-s">Tap one to replay the visit</span></div><div class="f-people">${people}</div>`;
  }

  function render() {
    body.innerHTML = '<div class="f-bar"><div class="f-title"><h1>Ant farm</h1><p class="t-s">AI personas try your site in a real browser and tell you where they got stuck.</p></div>'
      + `<span class="sp"></span>${installed ? `<button type="button" class="btn primary pill" data-farm="new">${I.plus}New run</button>` : ''}</div>`
      + (runs.length ? `<div class="f-grid"><nav class="f-runs" aria-label="Runs">${runs.map(runCard).join('')}</nav><div class="f-main">${mainHTML()}</div></div>` : loaded ? mainHTML() : '<p class="u-none">Loading…</p>');
  }

  /* ---------- replay one persona's visit ---------- */
  // What they did, in words: "Typed “Buy flour” into the new to-do box".
  const qt = t => `“${t}”`;
  function actText(s) {
    const i = s.input || {}, el = i.element || '';
    switch (s.tool) {
      case 'browser_navigate': return `Opened ${i.url || 'a page'}`;
      case 'browser_click': return `Tapped ${el || 'something'}`;
      case 'browser_type': return `Typed ${qt(i.text || '')}${el ? ` into ${el}` : ''}`;
      case 'browser_press_key': return `Pressed ${i.key || 'a key'}`;
      case 'browser_select_option': return `Chose ${i.values || 'an option'}${el ? ` in ${el}` : ''}`;
      case 'browser_hover': return `Hovered over ${el || 'something'}`;
      case 'browser_navigate_back': return 'Went back';
      case 'browser_wait_for': return i.text ? `Waited for ${qt(i.text)}` : i.textGone ? `Waited for ${qt(i.textGone)} to go away` : i.time ? `Waited ${i.time}s` : 'Waited a moment';
      case 'browser_fill_form': return 'Filled in a form';
      case 'browser_drag': return `Dragged ${i.startElement || 'something'} to ${i.endElement || 'somewhere'}`;
      case 'browser_tabs': return 'Switched tabs';
      case 'browser_find': return `Searched the page for ${qt(i.text || i.query || i.pattern || '')}`;
      case 'browser_handle_dialog': return i.accept === false ? 'Dismissed a pop-up' : 'Accepted a pop-up';
      default: return s.tool.replace(/^browser_/, '').replace(/_/g, ' ');
    }
  }
  // One frame per action, showing the screenshot taken after it; a thought written before a screenshot moves to the next action.
  function frames(steps) {
    const out = [];
    let last = null, carry = '';
    steps.forEach((s, i) => {
      if (!/^browser_/.test(s.tool)) return; // Claude Code's own tool loading, not something the persona did
      if (s.tool === 'browser_take_screenshot' || s.tool === 'browser_snapshot') { if (s.shot) last = s.shot; if (s.thought) carry = s.thought; return; }
      const next = steps.slice(i + 1).find(x => x.shot);
      out.push({ thought: s.thought || carry, act: actText(s), shot: next ? next.shot : last, ok: s.ok !== false });
      carry = '';
    });
    return out;
  }
  function replay(pid) {
    const r = detail && detail.run, p = r && r.personas.find(x => x.id === pid);
    if (!p) return;
    const F = frames(detail.steps[pid] || []);
    if (!F.length) { toast(p.status === 'waiting' ? `${p.name} hasn’t started yet.` : p.status === 'running' ? `${p.name} hasn’t taken a step yet.` : 'Nothing to replay.'); return; }
    let k = 0;
    openSheet(`${p.name}’s visit`, `<div class="f-replay">`
      + `<div class="f-rh">${outChip(p, r.status)}<span class="t-s">${p.device === 'mobile' ? 'iPhone' : 'Laptop'} · ${esc(p.about)}</span></div>`
      + `<div class="f-frame${p.device === 'mobile' ? ' phone' : ''}"><img id="fImg" alt=""><span class="f-noshot" id="fNo" hidden>No screenshot for this step</span></div>`
      + `<div class="f-prog" aria-hidden="true"><i id="fProg"></i></div>`
      + `<div class="f-cap"><span class="t-l" id="fStep"></span><p class="f-think" id="fThink"></p><p class="f-act" id="fAct"></p></div>`
      + `<div class="btns f-nav"><button type="button" class="btn" id="fPrev">Back</button><button type="button" class="btn primary" id="fNext">Next</button></div>`
      + (p.reason ? `<p class="t-s f-verdict"><b>${esc(p.outcome ? OUT[p.outcome][0] : 'So far')}:</b> ${esc(p.reason)}</p>` : '') + '</div>', () => {
      const img = $('#fImg');
      const show = () => {
        const f = F[k];
        $('#fStep').textContent = `Step ${k + 1} of ${F.length}`;
        $('#fThink').textContent = f.thought ? `“${f.thought}”` : '';
        $('#fThink').hidden = !f.thought;
        $('#fAct').textContent = f.act + (f.ok ? '' : ' (that didn’t work)');
        $('#fProg').style.width = `${((k + 1) / F.length) * 100}%`;
        if (f.shot) { img.src = shotUrl(pid, f.shot); img.alt = `What ${p.name} saw after: ${f.act}`; }
        img.hidden = !f.shot; $('#fNo').hidden = !!f.shot;
        $('#fPrev').disabled = k === 0;
        $('#fNext').textContent = k === F.length - 1 ? 'Done' : 'Next';
        const nx = F[k + 1];
        if (nx && nx.shot) new Image().src = shotUrl(pid, nx.shot); // ready before the tap
      };
      const go = dlt => { const n = k + dlt; if (n < 0) return; if (n >= F.length) { closeSheet(); return; } k = n; show(); };
      $('#fPrev').addEventListener('click', () => go(-1));
      $('#fNext').addEventListener('click', () => go(1));
      img.addEventListener('click', e => go(e.offsetX < img.clientWidth / 3 ? -1 : 1));
      const keys = e => {
        if (!sheetOpen || !document.body.contains(img)) { document.removeEventListener('keydown', keys); return; }
        if (e.key === 'ArrowRight') { e.preventDefault(); go(1); } else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
      };
      document.addEventListener('keydown', keys);
      show();
    });
  }

  /* ---------- send a finding to a Claude session ---------- */
  function sendFinding(i) {
    const r = detail && detail.run, f = r && r.findings[i];
    if (!f) return;
    const text = `AI personas tried ${r.url} with the goal "${r.goal}" and found a problem: ${f.title}`
      + `${f.quote ? ` One of them said: "${f.quote}"` : ''}${f.fix ? ` Suggested fix: ${f.fix}` : ''} Please find where this comes from in the code and fix it.`;
    const C = { hold: 'var(--amber-t)', land: 'var(--green-t)', enr: 'var(--blue-t)', park: 'var(--t3)' };
    const list = order().filter(s => !s.ground);
    if (!list.length) { toast('No Claude sessions are open on the Mac.'); return; }
    const rows = list.map(s => { // nothing picked for you: a fix request belongs in the session for that site's code
      const blocked = s.state === 'hold' && s.kind !== 'sq';
      return `<label class="bc-row" for="ff-${s.id}"><input type="radio" name="ffs" id="ff-${s.id}" value="${s.id}"${blocked ? ' disabled' : ''}>`
        + `<b>${esc(s.call)}</b><span>${esc(s.task)}</span><em style="--c:${C[s.state]}">${pillText(s)}</em></label>`;
    }).join('');
    openSheet('Send to Claude', `<form id="ffForm" class="field">`
      + `<label class="lbl" for="ffText">Message</label><textarea id="ffText" rows="6">${esc(text)}</textarea>`
      + `<span class="lbl">Session</span><div class="bc-list">${rows}</div>`
      + `<div class="btns"><button type="submit" class="btn primary">Send</button></div></form>`, () => {
      $('#ffForm').addEventListener('submit', e => {
        e.preventDefault();
        const id = ($('input[name=ffs]:checked') || {}).value, t = $('#ffText').value.trim(), s = id && find(id);
        if (!s) { toast('Pick the session working on this site.'); return; }
        if (!t) return;
        send(s, t); closeSheet();
      });
    });
  }

  /* ---------- start, stop, delete ---------- */
  function newRun(from) {
    const last = from || runs[0];
    const pickAcct = accounts.length > 1
      ? `<label class="lbl" for="nrAcct">Claude Code account</label><select id="nrAcct">${accounts.map(a => `<option value="${esc(a)}"${last && last.account === a ? ' selected' : ''}>${esc(a)}</option>`).join('')}</select>`
      : '';
    openSheet(from ? 'Run it again' : 'New ant farm run', `<form id="nrForm" class="field" autocomplete="off">`
      + `<label class="lbl" for="nrUrl">Web address</label><input id="nrUrl" type="text" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="https://" value="${last ? esc(last.url) : ''}">`
      + `<label class="lbl" for="nrGoal">What should they try to do?</label><textarea id="nrGoal" rows="3" placeholder="Find the price and start a free trial">${last ? esc(last.goal) : ''}</textarea>`
      + `<div class="f-two"><div class="field"><label class="lbl" for="nrCount">Personas</label><select id="nrCount"><option value="3">3, quick</option><option value="6" selected>6</option><option value="8">All 8</option></select></div>`
      + `<div class="field"><label class="lbl" for="nrModel">Model</label><select id="nrModel"><option value="sonnet">Sonnet</option><option value="haiku">Haiku, lighter</option><option value="opus">Opus</option></select></div></div>`
      + pickAcct
      + '<p class="hint">Each persona is a Claude Code session on your Mac, so a run counts toward that account’s Claude Code usage. Two go at a time and each takes a minute or two. Sites running on your Mac, like http://localhost:3000, work too.</p>'
      + '<div class="btns"><button type="submit" class="btn primary">Start</button></div></form>', () => {
      if (last && last.count) $('#nrCount').value = String([3, 6, 8].includes(last.count) ? last.count : 6);
      if (last && last.model) $('#nrModel').value = last.model;
      $('#nrForm').addEventListener('submit', async e => {
        e.preventDefault();
        let url = $('#nrUrl').value.trim();
        const goal = $('#nrGoal').value.trim();
        if (url && !/^https?:\/\//i.test(url)) url = (/^(localhost|127\.|10\.|192\.168\.|\[?::1)/i.test(url) ? 'http://' : 'https://') + url;
        if (!url) { toast('Give the web address to try.'); return; }
        if (!goal) { toast('Say what they should try to do.'); return; }
        try {
          const r = await api('/api/farm/start', { url, goal, count: +$('#nrCount').value, model: $('#nrModel').value, account: $('#nrAcct') ? $('#nrAcct').value : undefined });
          closeSheet(); toast('Started. The personas are on their way.');
          pick(r.id);
        } catch (x) { toast(x.message); }
      });
    });
  }
  async function stopRun() {
    try { await api('/api/farm/stop', { id: cur }); toast('Stopping the run…'); setTimeout(load, 1200); } catch (e) { toast(e.message); }
  }
  async function deleteRun() {
    const id = cur;
    if (armed !== id) { // a second tap deletes
      armed = id; render(); clearTimeout(armT);
      armT = setTimeout(() => { if (armed === id) { armed = ''; render(); } }, 4000);
      return;
    }
    armed = '';
    try { await api('/api/farm/delete', { id }); toast('Run deleted.'); cur = null; detail = null; sigRun = ''; load(); } catch (e) { toast(e.message); }
  }

  /* ---------- loading ---------- */
  function pick(id) {
    cur = id; detail = null; sigRun = ''; armed = '';
    try { localStorage.setItem('tracon.farm', id); } catch (e) { /* storage blocked */ }
    render(); load();
  }
  async function load() {
    try {
      const r = await api('/api/farm');
      runs = r.runs || []; accounts = r.accounts || []; installed = r.installed !== false;
      if (!runs.some(x => x.id === cur)) { cur = runs.length ? runs[0].id : null; detail = null; sigRun = ''; }
      let changed = !loaded;
      loaded = true;
      const s1 = JSON.stringify(r);
      if (s1 !== sigRuns) { sigRuns = s1; changed = true; }
      if (cur) {
        const d = await api('/api/farm/run?id=' + encodeURIComponent(cur)), s2 = JSON.stringify(d);
        if (s2 !== sigRun && d.run.id === cur) { sigRun = s2; detail = d; changed = true; }
      }
      if (changed && on) render();
    } catch (e) { if (on) toast(e.message); }
  }
  wrap.addEventListener('click', e => {
    const t = e.target.closest('[data-farm], [data-farm-run], [data-farm-p], [data-farm-fix]');
    if (!t) return;
    const a = t.dataset.farm;
    if (a === 'new') newRun();
    else if (a === 'again') newRun(detail && { ...detail.run, count: detail.run.personas.length });
    else if (a === 'stop') stopRun();
    else if (a === 'delete') deleteRun();
    else if (t.dataset.farmRun) pick(t.dataset.farmRun);
    else if (t.dataset.farmP) replay(t.dataset.farmP);
    else if (t.dataset.farmFix) sendFinding(+t.dataset.farmFix);
  });

  return {
    start() {
      if (on) return;
      on = true; render(); load();
      timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 3000);
    },
    stop() { on = false; clearInterval(timer); },
  };
})();
