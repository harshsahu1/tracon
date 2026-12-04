'use strict';
/* Tracon: pairing, sheets, actions, swipes, keys, the composer and start-up. */

/* ---------- sheets ---------- */
let sheetOpen = false, sheetLocked = false;
function openSheet(title, body, wire, locked = false) {
  $('#sheetTitle').textContent = title;
  $('#sheetBody').innerHTML = body;
  $('#scrim').hidden = false; sheetOpen = true; sheetLocked = locked;
  $('#sheetX').hidden = locked;
  if (wire) wire();
  setTimeout(() => { const f = $('#sheetBody').querySelector('input:not([type=checkbox]), textarea, select'); if (f) f.focus(); }, 60);
}
function closeSheet(force) { if (sheetLocked && !force) return; $('#scrim').hidden = true; sheetOpen = false; sheetLocked = false; }
$('#scrim').addEventListener('click', e => { if (e.target.id === 'scrim') closeSheet(); });

// iPad Safari says it is a Mac; a touch screen gives it away.
const deviceName = () => (/iPad/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent)) ? 'iPad'
  : /iPhone/.test(navigator.userAgent) ? 'iPhone' : 'Browser');

function showPair() {
  if (sheetOpen && sheetLocked) return;
  openSheet('Pair with your Mac', `
    <form id="pairForm" class="field" autocomplete="off">
      <p class="lede">Tracon needs a one-time code from your Mac. Tap <b>Show code on Mac</b>: a notification with the code appears there, and it is also printed where tracond runs.</p>
      <div class="btns"><button class="btn" type="button" id="pairAsk">Show code on Mac</button></div>
      <label class="lbl" for="pairCode">Code</label>
      <input id="pairCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000">
      <p class="err" id="pairErr" hidden></p>
      <div class="btns"><button class="btn primary" type="submit">Pair</button></div>
    </form>`, () => {
    const err = m => { const e = $('#pairErr'); e.textContent = m; e.hidden = !m; };
    $('#pairAsk').addEventListener('click', async () => {
      try { await fetch('/api/pair/start', { method: 'POST' }); err(''); toast('Look at your Mac for the code.'); }
      catch (e) { err('The Mac did not answer. Is tracond running?'); }
    });
    $('#pairForm').addEventListener('submit', async e => {
      e.preventDefault();
      const code = $('#pairCode').value.replace(/\D/g, '');
      if (code.length !== 6) { err('The code has 6 digits.'); return; }
      try {
        const r = await fetch('/api/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: deviceName() }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.token) { err(j.error || 'That did not work. Try again.'); return; }
        setToken(j.token); closeSheet(true); toast('Paired'); connect();
      } catch (x) { err('The Mac did not answer. Is tracond running?'); }
    });
  }, true);
}

const INFO = `
<p class="lede">Every Terminal tab on your Mac shows up here. Claude sessions are sorted by what they need from you, and whatever you tap is typed into that tab, as if you were at the keyboard.</p>
<h3>The list</h3>
<dl class="dl">
  <dt>Needs you</dt><dd>A question or a permission prompt is open. Answer it right on the card, or swipe a permission card right to allow, left to deny.</dd>
  <dt>Ready for review</dt><dd>Finished and waiting for you. Swipe right to say continue, left to mark it reviewed.</dd>
  <dt>Working</dt><dd>Busy now: what it is doing and for how long.</dd>
  <dt>Idle</dt><dd>Waiting for your next message.</dd>
  <dt>Ring</dt><dd>How much of the context window is left before Claude compacts the conversation.</dd>
</dl>
<h3>Images</h3>
<p class="lede">Tap the photo button beside the message box, paste a screenshot, or drop images onto the board. They are made smaller on this iPad, sent to your Mac, and added to your next message as [Image #1], [Image #2] and so on.</p>
<h3>Ant farm</h3>
<p class="lede">AI personas, each a different kind of person, try one thing on your site in a real browser on your Mac and think out loud. You get where they got stuck, grouped into findings with fixes, and a replay of every visit. Each persona is a Claude Code session, so runs count toward your Claude Code usage.</p>
<h3>How it works</h3>
<ol class="info-list">
  <li>tracond on your Mac reads your Terminal tabs every 2 seconds, and Claude Code reports each step to it through hooks.</li>
  <li>It flags trouble: the same command failing 3 times in a row, or no new output for 10 minutes while working.</li>
  <li>Answers are keystrokes. Picking an option moves the menu with the arrow keys and presses Return; a message is typed and sent.</li>
</ol>
<h3>Keys</h3>
<dl class="dl">
  <dt>↑ ↓ or J K</dt><dd>Move between sessions</dd>
  <dt>A · D</dt><dd>Allow · deny</dd>
  <dt>1 to 9</dt><dd>Pick that option</dd>
  <dt>R · I</dt><dd>Write a message · add images</dd>
  <dt>N · S · B</dt><dd>Next one that needs you · radar · message several</dd>
  <dt>U · F</dt><dd>Usage · ant farm</dd>
</dl>
<div class="btns"><button class="btn sm" type="button" data-a="unpair">Unpair this iPad</button></div>`;
function openInfo() { openSheet('How Tracon works', INFO); }

function openBroadcast() {
  const C = { hold: 'var(--amber-t)', land: 'var(--green-t)', enr: 'var(--blue-t)', park: 'var(--t3)' };
  const rows = order().filter(s => !s.ground).map(s => {
    const blocked = s.state === 'hold' && s.kind !== 'sq';
    return `<label class="bc-row" for="bc-${s.id}"><input type="checkbox" id="bc-${s.id}" value="${s.id}"${s.state === 'land' ? ' checked' : ''}${blocked ? ' disabled' : ''}>`
      + `<b>${esc(s.call)}</b><span>${esc(s.task)}</span><em style="--c:${C[s.state]}">${pillText(s)}</em></label>`;
  }).join('');
  openSheet('Message several sessions', `
    <p class="lede">Send the same message to several sessions at once. The ones ready for review are picked for you; a session waiting on a question can't take a message.</p>
    <form id="bcForm" class="field" autocomplete="off">
      <div class="bc-list">${rows || '<p class="empty">No Claude sessions.</p>'}</div>
      <label class="lbl" for="bcText">Message</label>
      <textarea id="bcText" rows="3">Commit your work with a clear message, then stop.</textarea>
      <div class="btns"><button type="button" class="btn sm" data-fill="Run the tests and tell me the result.">Run tests</button><button type="button" class="btn sm" data-fill="Write a three-line summary of where you are.">Summary</button><button type="button" class="btn sm" data-fill="Commit your work with a clear message, then stop.">Commit and stop</button></div>
      <div class="btns"><button type="submit" class="btn primary">Send to <span id="bcN">0</span></button></div>
    </form>`, () => {
    const f = $('#bcForm');
    const count = () => { $('#bcN').textContent = f.querySelectorAll('input:checked').length; };
    f.addEventListener('change', count); count();
    f.addEventListener('click', e => { const b = e.target.closest('[data-fill]'); if (b) $('#bcText').value = b.dataset.fill; });
    f.addEventListener('submit', e => {
      e.preventDefault();
      const v = $('#bcText').value.trim(), ids = $$('input:checked', f).map(i => i.value);
      if (!v || !ids.length) { toast('Pick at least one session and write a message.'); return; }
      ids.forEach(id => send(find(id), v));
      closeSheet();
      toast(`Sent to ${ids.length} session${ids.length > 1 ? 's' : ''}`);
    });
  });
}

async function openNew() {
  let dirs = [];
  try { dirs = (await api('/api/folders')).dirs; } catch (e) { toast(e.message); return; }
  const opts = dirs.map(d => `<option value="${esc(d.dir)}">${esc(d.label)}</option>`).join('');
  openSheet('New session', `
    <form id="nfForm" class="field" autocomplete="off">
      <label class="lbl" for="nfRepo">Folder</label><select id="nfRepo">${opts}</select>
      <label class="lbl" for="nfTask">Task</label><textarea id="nfTask" rows="3" placeholder="What should Claude do?"></textarea>
      <label class="lbl" for="nfModel">Model</label><select id="nfModel"><option value="">Your default</option><option value="opus">Opus</option><option value="sonnet">Sonnet</option><option value="haiku">Haiku</option></select>
      <p class="hint">This opens a new Terminal window on your Mac in that folder and starts Claude with your task. You can send images once it has started.</p>
      <div class="btns"><button type="submit" class="btn primary">Start</button></div>
    </form>`, () => {
    $('#nfForm').addEventListener('submit', async e => {
      e.preventDefault();
      const task = $('#nfTask').value.trim();
      if (!task) { toast('Write a task first.'); return; }
      try {
        const r = await api('/api/act', { action: 'new', dir: $('#nfRepo').value, task, model: $('#nfModel').value });
        closeSheet(); toast(`Started in ${r.tty}`);
        setTimeout(() => { if (find(r.tty)) select(r.tty, true); }, 2500);
      } catch (x) { toast(x.message); }
    });
  });
}

/* ---------- actions ---------- */
// A quick reply takes along any images that are ready in the tray.
async function quick(s, text) {
  if (!s || s.ground) return;
  if (TRAY.length) {
    if (trayBusy()) { toast('Images are still uploading. Try again in a moment.'); return; }
    if (await sendRich(s, text, trayIds())) trayClear();
    return;
  }
  send(s, text);
}
function doAct(name, s, el) {
  switch (name) {
    case 'allow': return allow(s);
    case 'deny': return deny(s);
    case 'open': return s && select(s.id, true);
    case 'ans': return answer(s, +el.dataset.i);
    case 'summ': return summarize(s);
    case 'int': return interrupt(s);
    case 'let': return letGo(s);
    case 'q': return quick(s, el.dataset.q);
    case 'park': return park(s);
    case 'mac': return focusMac(s);
    case 'close': return closePane();
    case 'ctrlc': return groundStop(s);
    case 'tab': tab = el.dataset.tab; return renderPane(true);
    case 'gtoggle':
      groundOpen = !groundOpen;
      try { localStorage.setItem('tracon.ground', groundOpen ? '1' : '0'); } catch (e) { /* storage blocked */ }
      return renderRack();
    case 'addimg': return pickImages();
    case 'unimg': return removeImage(el.closest('.thumb').dataset.key);
    case 'next': return next();
    case 'scope': return setScope(!scoping);
    case 'usage': return setView(view === 'usage' ? 'list' : 'usage');
    case 'farm': return setView(view === 'farm' ? 'list' : 'farm');
    case 'all': return openBroadcast();
    case 'new': return openNew();
    case 'info': return openInfo();
    case 'x': return closeSheet();
    case 'unpair': api('/api/unpair', {}).catch(() => {}).finally(() => { setToken(''); closeSheet(true); if (es) es.close(); showPair(); }); return;
  }
}
document.addEventListener('click', e => {
  if (suppressClick) { suppressClick = false; e.preventDefault(); e.stopPropagation(); return; }
  const a = e.target.closest('[data-a]');
  if (a) { e.preventDefault(); const holder = a.closest('[data-id]'); doAct(a.dataset.a, find(holder ? holder.dataset.id : selId), a); return; }
  const row = e.target.closest('.row[data-id]');
  if (row) { select(row.dataset.id, true); return; }
  const bay = e.target.closest('[data-bay]');
  if (bay) {
    if (view !== 'list') setView('list');
    requestAnimationFrame(() => { const b = document.getElementById('sec-' + bay.dataset.bay); if (b) b.scrollIntoView({ block: 'start', behavior: REDUCED ? 'auto' : 'smooth' }); });
  }
}, true);

/* ---------- swipe a permission card or a finished session ---------- */
const TH = 90;
rack.addEventListener('pointerdown', e => {
  if (e.button > 0) return;
  const b = e.target.closest('button');
  if (b && !b.matches('.row, .n-head')) return;
  const st = e.target.closest('.swipe');
  if (!st) return;
  const s = find(st.dataset.id);
  if (!s || !swipeLabels(s)) return;
  drag = { st, sf: st.querySelector('.sf'), s, id: e.pointerId, x0: e.clientX, y0: e.clientY, dx: 0, on: false };
});
rack.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
  if (!drag.on) {
    if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { drag = null; return; }
    if (Math.abs(dx) < 12) return;
    drag.on = true; drag.st.classList.add('dragging', 'live');
    try { drag.st.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  }
  const lim = drag.st.clientWidth * 0.6, x = Math.max(-lim, Math.min(lim, dx));
  drag.dx = x;
  drag.sf.style.transform = `translateX(${x}px)`;
  drag.st.classList.toggle('drag-r', x > 0); drag.st.classList.toggle('drag-l', x < 0);
  drag.st.classList.toggle('arm', Math.abs(x) > TH);
});
function endDrag(e) {
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag; drag = null;
  if (!d.on) return;
  suppressClick = true; setTimeout(() => { suppressClick = false; }, 80);
  const fire = e.type === 'pointerup' && Math.abs(d.dx) > TH;
  d.st.classList.remove('live');
  d.sf.style.transform = fire ? `translateX(${d.dx > 0 ? 110 : -110}%)` : '';
  setTimeout(() => {
    d.st.classList.remove('dragging', 'drag-r', 'drag-l', 'arm');
    if (fire) {
      const s = d.s, right = d.dx > 0;
      if (s.state === 'hold' && s.kind === 'perm') (right ? allow(s) : deny(s));
      else if (s.state === 'land') (right ? send(s, 'continue') : park(s));
    }
    queue(true, false);
  }, fire ? 200 : 280);
}
rack.addEventListener('pointerup', endDrag);
rack.addEventListener('pointercancel', endDrag);

/* ---------- keys ---------- */
document.addEventListener('keydown', e => {
  const field = e.target.closest && e.target.closest('input, textarea, select');
  if (e.key === 'Escape') {
    if (sheetOpen) closeSheet(); else if (field) e.target.blur(); else if (app.classList.contains('pane-open')) closePane();
    return;
  }
  if (field || sheetOpen || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const s = find(selId);
  if (k === 'ArrowDown' || k === 'j') { e.preventDefault(); move(1); }
  else if (k === 'ArrowUp' || k === 'k') { e.preventDefault(); move(-1); }
  else if (k === 'a') allow(s);
  else if (k === 'd') deny(s);
  else if (k === 'r' || k === '/') { e.preventDefault(); if (narrow.matches) openPane(); msg.focus(); }
  else if (k === 'i') pickImages();
  else if (k === 'n') next();
  else if (k === 's') setScope(!scoping);
  else if (k === 'u') setView(view === 'usage' ? 'list' : 'usage');
  else if (k === 'f') setView(view === 'farm' ? 'list' : 'farm');
  else if (k === 'b') openBroadcast();
  else if (k === '?') openInfo();
  else if (/^[1-9]$/.test(k) && s && s.state === 'hold' && s.kind !== 'sq') answer(s, +k - 1);
});

/* ---------- composer ---------- */
const msg = $('#msg');
function grow() { msg.style.height = 'auto'; msg.style.height = Math.min(140, Math.max(52, msg.scrollHeight + 2)) + 'px'; }
let sending = false;
async function submitMsg() {
  const s = find(selId);
  if (!s || sending) return;
  const v = msg.value.trim();
  if (s.ground) { if (v) { groundSend(s, v); msg.value = ''; grow(); } return; }
  if (s.state === 'hold' && s.kind !== 'sq') { toast('Pick one of the options first.'); return; }
  if (trayBusy()) { toast('Images are still uploading. Send again in a moment.'); return; }
  if (trayBad()) { toast("Remove the image that didn't upload, then send."); return; }
  const ids = trayIds();
  if (!v && !ids.length) return;
  sending = true;
  const ok = await sendRich(s, v, ids);
  sending = false;
  if (ok) { msg.value = ''; grow(); trayClear(); }
}
$('#compose').addEventListener('submit', e => { e.preventDefault(); submitMsg(); });
msg.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submitMsg(); } });
msg.addEventListener('input', grow);
$('#ptt').addEventListener('click', () => { msg.focus(); toast('Tap the mic on the iPad keyboard to dictate.'); });

/* ---------- times ---------- */
function uiTick() {
  for (const el of $$('[data-t]', rack)) {
    const holder = el.closest('[data-id]'), s = holder && find(holder.dataset.id);
    if (!s || s.ground) continue;
    el.textContent = whenText(s);
    el.classList.toggle('late', late(s));
  }
  const s = find(selId);
  if (s && !s.ground) {
    const w = pdyn.querySelector('[data-w]');
    if (w && s.since != null) w.textContent = (s.state === 'hold' ? (s.kind === 'sq' ? 'For ' : 'Waiting ') : '') + human(now() - s.since);
    const u = pdyn.querySelector('[data-up]');
    if (u && s.start) u.textContent = human(now() - s.start);
  }
  for (const el of $$('[data-at]', pdyn)) el.textContent = human(now() - +el.dataset.at);
}

/* ---------- start ---------- */
{ // ?s=ttys003&tab=terminal opens that tab on that view
  const q = new URLSearchParams(location.search);
  if (/^ttys\d+$/.test(q.get('s') || '')) wantSel = q.get('s');
  if (['summary', 'terminal', 'changes'].includes(q.get('tab'))) tab = q.get('tab');
}
renderRack();
renderPane(true);
if (viewOfHash() !== 'list') setView(viewOfHash(), false);
uiTick();
setInterval(uiTick, 1000);
connect();
