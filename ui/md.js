'use strict';
/* A small, safe Markdown renderer for Claude's reports. Every piece of text is escaped first; only a few
   forms become HTML: paragraphs, headings, lists, quotes, code blocks, tables, bold, italics and links. */

function mdInline(src) {
  // Code spans stay literal; everything else is escaped, then bold, italics and http(s) links.
  return String(src).split(/(`[^`\n]+`)/g).map(part => {
    if (/^`[^`]+`$/.test(part)) return `<code>${esc(part.slice(1, -1))}</code>`;
    let h = esc(part);
    h = h.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>').replace(/__([^_]+?)__/g, '<strong>$1</strong>');
    h = h.replace(/(^|[\s(])\*(?![\s*])([^*\n]+?)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
    h = h.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    return h;
  }).join('');
}

const MD_LIST = /^\s*([-*+]|\d+[.)])\s+/;
const mdCells = row => row.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
const mdIsTable = (a, b) => /^\s*\|.*\|\s*$/.test(a || '') && /^\s*\|?\s*:?-{3,}/.test(b || '');
const mdStarts = (l, next) => /^\s*```/.test(l) || /^#{1,4}\s/.test(l) || /^\s*>/.test(l) || MD_LIST.test(l) || mdIsTable(l, next);

function md(src) {
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const L = lines[i];
    if (!L.trim()) { i++; continue; }
    let m;
    if (/^\s*```/.test(L)) {
      const buf = []; i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`);
    } else if ((m = L.match(/^#{1,4}\s+(.*)$/))) {
      out.push(`<h4>${mdInline(m[1])}</h4>`); i++;
    } else if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(L)) {
      out.push('<hr>'); i++;
    } else if (mdIsTable(L, lines[i + 1])) {
      const head = mdCells(L); i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(mdCells(lines[i++]));
      out.push(`<div class="md-table"><table><thead><tr>${head.map(c => `<th>${mdInline(c)}</th>`).join('')}</tr></thead>`
        + `<tbody>${rows.map(r => `<tr>${r.map(c => `<td>${mdInline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
    } else if (/^\s*>/.test(L)) {
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${md(buf.join('\n'))}</blockquote>`);
    } else if (MD_LIST.test(L)) {
      const ordered = /^\s*\d/.test(L), items = [];
      while (i < lines.length && (MD_LIST.test(lines[i]) || (items.length && /^\s{2,}\S/.test(lines[i])))) {
        if (MD_LIST.test(lines[i])) items.push(lines[i].replace(MD_LIST, '')); else items[items.length - 1] += ' ' + lines[i].trim();
        i++;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map(t => `<li>${mdInline(t)}</li>`).join('')}</${tag}>`);
    } else {
      const buf = [];
      while (i < lines.length && lines[i].trim() && (!buf.length || !mdStarts(lines[i], lines[i + 1]))) buf.push(lines[i++].trim());
      out.push(`<p>${mdInline(buf.join(' '))}</p>`);
    }
  }
  return out.join('');
}

// The same text as one plain line, for the session list.
function mdPlain(src) {
  return String(src || '')
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*|__/g, '')
    .replace(/(^|\s)\*(?!\s)([^*\n]+?)\*/g, '$1$2')
    .replace(/^\s*(#{1,4}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s*\|?\s*:?-{3,}.*$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
