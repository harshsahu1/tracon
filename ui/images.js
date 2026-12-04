'use strict';
/* Images for Claude: tap the photo button, paste a screenshot or drop images onto the board. Each one is made
   smaller on this iPad (2000 px on the long side at most), uploaded to tracond straight away, and sent with
   your next message, where Claude Code shows it as [Image #1]. */

const TRAY = [];                      // { key, name, url, state: 'up' | 'ok' | 'err', pct, id, xhr }
const MAX_IMAGES = 6, MAX_EDGE = 2000;
let trayKey = 0;
const fileInput = $('#file');
const canAttach = s => !!s && !s.ground && !(s.state === 'hold' && s.kind !== 'sq');

function trayRender() {
  const el = $('#tray'), show = TRAY.length > 0 && canAttach(find(selId));
  el.hidden = !show;
  if (!show) return;
  const up = TRAY.filter(t => t.state === 'up').length, bad = TRAY.filter(t => t.state === 'err').length;
  const note = up ? `${up} still uploading · sent along with your message`
    : bad ? `${bad === 1 ? "One didn't" : bad + " didn't"} upload. Remove ${bad === 1 ? 'it' : 'them'} to send.`
    : 'Ready · sent along with your message';
  el.innerHTML = TRAY.map(t => `<div class="thumb ${t.state}" data-key="${t.key}"><img src="${t.url}" alt="${esc(t.name)}"><span class="bar"><i style="width:${t.pct}%"></i></span>`
    + `${t.state === 'err' ? '<span class="bad" aria-hidden="true">!</span>' : ''}<button type="button" class="tx" data-a="unimg" aria-label="Remove ${esc(t.name)}"><span>${I.x}</span></button></div>`).join('')
    + (TRAY.length < MAX_IMAGES ? `<button type="button" class="thumb add" data-a="addimg" aria-label="Add another image">${I.plus}</button>` : '')
    + `<div class="t-note"><b>${TRAY.length === 1 ? '1 image' : TRAY.length + ' images'}</b><span>${note}</span></div>`;
}
function trayBar(t) { const b = $(`#tray .thumb[data-key="${t.key}"] .bar i`); if (b) b.style.width = t.pct + '%'; }

function loadImage(file) {
  return new Promise((res, rej) => {
    const u = URL.createObjectURL(file), im = new Image();
    im.onload = () => { URL.revokeObjectURL(u); res(im); };
    im.onerror = () => { URL.revokeObjectURL(u); rej(new Error(`Couldn't read ${file.name || 'that image'}.`)); };
    im.src = u;
  });
}
// A copy for Claude, at most 2000 px on the long side. Small PNG, JPEG, GIF and WebP files go as they are;
// screenshots stay PNG so text stays sharp, photos (including HEIC) become JPEG.
async function shrink(file) {
  const type = (file.type || '').toLowerCase();
  let img;
  try { img = await createImageBitmap(file); } catch (e) { img = await loadImage(file); }
  const w = img.width || img.naturalWidth, h = img.height || img.naturalHeight;
  const k = Math.min(1, MAX_EDGE / Math.max(w, h));
  if (k === 1 && /^image\/(png|jpeg|gif|webp)$/.test(type) && file.size <= 3e6) { if (img.close) img.close(); return file; }
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  if (img.close) img.close();
  const png = type === 'image/png' && c.width * c.height <= 3.2e6;
  return new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error("Couldn't prepare that image."))), png ? 'image/png' : 'image/jpeg', 0.86));
}
function upload(t, blob) {
  const x = new XMLHttpRequest();
  t.xhr = x;
  x.open('POST', '/api/upload');
  x.setRequestHeader('authorization', 'Bearer ' + getToken());
  x.setRequestHeader('content-type', blob.type || 'image/jpeg');
  x.upload.onprogress = e => { if (e.lengthComputable) { t.pct = Math.max(4, Math.round((100 * e.loaded) / e.total)); trayBar(t); } };
  x.onload = () => {
    t.xhr = null;
    let j = {};
    try { j = JSON.parse(x.responseText); } catch (e) { /* not JSON */ }
    if (x.status === 200 && j.id) { t.state = 'ok'; t.id = j.id; t.pct = 100; }
    else { t.state = 'err'; toast(j.error || `The Mac answered ${x.status}.`); if (x.status === 401) { setToken(''); showPair(); } }
    trayRender();
  };
  x.onerror = () => { t.xhr = null; t.state = 'err'; toast("The image didn't reach your Mac."); trayRender(); };
  x.send(blob);
}
async function addFiles(list) {
  const s = find(selId);
  if (!canAttach(s)) { toast(s && s.ground ? 'Images go to Claude sessions, not plain terminal tabs.' : s ? 'Answer the question first, then add images.' : 'Pick a session first.'); return; }
  const files = [...list].filter(f => /^image\//i.test(f.type) || /\.(heic|heif|png|jpe?g|gif|webp)$/i.test(f.name || ''));
  if (!files.length) { toast('Only images can be sent.'); return; }
  const room = MAX_IMAGES - TRAY.length;
  if (room <= 0) { toast(`At most ${MAX_IMAGES} images per message.`); return; }
  if (files.length > room) toast(`Added ${room}. At most ${MAX_IMAGES} images per message.`);
  for (const f of files.slice(0, room)) {
    try {
      const blob = await shrink(f);
      const t = { key: ++trayKey, name: f.name || 'image', url: URL.createObjectURL(blob), state: 'up', pct: 4, id: null, xhr: null };
      TRAY.push(t);
      trayRender();
      upload(t, blob);
    } catch (e) { toast(e.message); }
  }
}
function removeImage(key) {
  const i = TRAY.findIndex(t => t.key === +key);
  if (i < 0) return;
  const [t] = TRAY.splice(i, 1);
  if (t.xhr) t.xhr.abort();
  if (t.url) URL.revokeObjectURL(t.url);
  trayRender();
}
const trayIds = () => TRAY.filter(t => t.state === 'ok').map(t => t.id);
const trayBusy = () => TRAY.some(t => t.state === 'up');
const trayBad = () => TRAY.some(t => t.state === 'err');
function trayClear() {
  for (const t of TRAY) { if (t.xhr) t.xhr.abort(); if (t.url) URL.revokeObjectURL(t.url); }
  TRAY.length = 0;
  trayRender();
}
function pickImages() {
  const s = find(selId);
  if (!canAttach(s)) { addFiles([]); return; }
  fileInput.click();
}

fileInput.addEventListener('change', () => { if (fileInput.files && fileInput.files.length) addFiles(fileInput.files); fileInput.value = ''; });
document.addEventListener('paste', e => {
  const files = [...((e.clipboardData && e.clipboardData.files) || [])].filter(f => /^image\//i.test(f.type));
  if (!files.length || sheetOpen) return;
  e.preventDefault();
  addFiles(files);
});
let dragDepth = 0;
const hasFiles = e => !!e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
window.addEventListener('dragenter', e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  const s = find(selId);
  $('#dropTo').textContent = canAttach(s) ? s.call : 'a Claude session (pick one first)';
  $('#drop').hidden = false;
});
window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('dragleave', e => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#drop').hidden = true; });
window.addEventListener('drop', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth = 0; $('#drop').hidden = true; addFiles(e.dataTransfer.files); });
