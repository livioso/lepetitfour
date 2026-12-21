// The board: views behind a side nav. Chef (internally `crew`: the conversation with the
// chef de cuisine), and the kitchen (the line; filtered, what waits on the patron).
// It holds no state of its own: the server streams the whole kitchen on every
// change (/api/events), and render() draws it. The notification comes after
// the draw, so what it announces is already on screen.

import { marked } from './vendor/marked.js';
import DOMPurify from './vendor/purify.js';
import { TERM_THEME, tame, cellAt, mouseMods, sgrMouse, wheelSteps, wheelCodes } from './term-colors.js';
import { speedUp } from './term-speed.js';
import { loadEngine } from './term-engine.js';

const $ = (s, el = document) => el.querySelector(s);

// Chat messages are Markdown (GitHub's flavour: lists, code, tables, links),
// rendered with marked and cleaned by DOMPurify, so a message can format but
// never run anything. Links open in a new tab.
marked.setOptions({ gfm: true, breaks: true });
// A link put in backticks by mistake (`[name](url)`, or a bare `https://…`) is
// still a link: a code span that holds only that is drawn as the link.
const unescapeHtml = (x) => x.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
// A task list's box ([x] done, [ ] not) is drawn as a mark, green when done:
// a disabled checkbox is grey, and reads as "not available" more than "done".
marked.use({ renderer: { checkbox({ checked }) { return `<span class="check${checked ? ' on' : ''}" aria-label="${checked ? 'done' : 'not done'}"></span>`; } } });
marked.use({ renderer: { codespan(token) {
  const raw = unescapeHtml(typeof token === 'string' ? token : token.text).trim();
  if (/^\[[^\]\n]+\]\([^)\s]+\)$/.test(raw)) return marked.parseInline(raw);
  if (/^https?:\/\/\S+$/.test(raw)) return marked.parseInline(`<${raw}>`);
  return false;
} } });
DOMPurify.addHook('afterSanitizeAttributes', (n) => { if (n.tagName === 'A') { n.setAttribute('target', '_blank'); n.setAttribute('rel', 'noopener'); } });
const md = (text) => DOMPurify.sanitize(marked.parse(String(text ?? '')));
// The same message as plain words, for one-line previews.
const plain = (text) => { const d = document.createElement('div'); d.innerHTML = md(text); return d.textContent.replace(/\s+/g, ' ').trim(); };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let K = null;              // the latest snapshot: { state, stations, crew, kitchen }
let route = { view: 'kitchen', id: null };
let timerToOpen = null; // a timer to open in the form, once the board is drawn
let needsOnly = false; // the kitchen shows only what needs the patron
const tabOf = new Map(); // the tab each ticket is open on
let showOnly = null; // or one count of the summary line: scheduled, working, queued, done
// Mac and Windows: the same keys, each labelled as its keyboard says (⌘ or Ctrl).
const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const MOD = MAC ? '⌘' : 'Ctrl ';
// No room for the list and a ticket side by side: the pass shows one or the other (style.css, the same width).
const onePane = matchMedia('(max-width: 900px)');
let lastCount = null;      // what waited on the patron (asks + unread) at the last draw
let lastBadge = null;      // the count on the app's icon, when it is installed
let pending = [];          // files attached to the next message
let dragging = null;       // the ticket being dragged on the rail
const details = new Map(); // ticket id -> its last fetched detail (diff, screen)

// A phone's keyboard. iOS lays it over the page: 100dvh stays the whole screen, and only
// visualViewport says what is still seen. While it is up, the board is as high as that
// (style.css: html.kb), and the field in use is brought into sight. Android resizes the
// page itself (index.html: interactive-widget). Zoomed in by hand: left alone.
const vv = window.visualViewport;
const seenHeight = () => (vv && vv.scale < 1.01 ? vv.height : innerHeight);
function fitKeyboard() {
  if (!vv || vv.scale > 1.01) return;
  const root = document.documentElement, up = root.clientHeight - vv.height > 120;
  const changed = up !== root.classList.contains('kb') || (up && root.style.getPropertyValue('--seen') !== `${vv.height}px`);
  if (changed) { root.classList.toggle('kb', up); root.style.setProperty('--seen', `${vv.height}px`); }
  if (!up) return;
  if (scrollY || vv.offsetTop) scrollTo(0, 0); // iOS pushed the page up to show the field: it fits now
  if (!changed) return;
  if (!pop.hidden) pop.style.top = `${Math.max(8, Math.min(parseFloat(pop.style.top), vv.height - pop.offsetHeight - 8))}px`;
  const el = document.activeElement, term = el?.closest('.term');
  if (el === wiz.elements.body) growText(el);
  if (el?.id === 'msg') $('#messages').scrollTop = $('#messages').scrollHeight; // the newest stays by the field
  if (term) term.scrollIntoView({ block: 'end' }); else if (el !== document.body) el?.scrollIntoView({ block: 'nearest' });
}
vv?.addEventListener('resize', fitKeyboard);
vv?.addEventListener('scroll', fitKeyboard);

// Installed on a computer, the board is an app: it does not zoom. A pinch comes as
// a wheel with Ctrl (Chrome) or as a gesture (Safari); then there are ⌘+ and ⌘-
// (Ctrl elsewhere). ⌘0 stays, to come back from a zoom kept from before. In a
// browser's tab, and on a phone, zooming is the browser's own.
const isApp = () => matchMedia('(display-mode: standalone) and (pointer: fine)').matches;
const noZoom = (e) => { if (isApp()) e.preventDefault(); };
addEventListener('wheel', (e) => { if (e.ctrlKey) noZoom(e); }, { capture: true, passive: false });
for (const g of ['gesturestart', 'gesturechange']) addEventListener(g, noZoom, { capture: true, passive: false });
addEventListener('keydown', (e) => { if ((MAC ? e.metaKey : e.ctrlKey) && !e.altKey && ['+', '=', '-', '_'].includes(e.key)) noZoom(e); }, true);

// Installed on a computer, the board's window is never smaller than the phone's
// layout needs: made smaller, it grows back. A manifest cannot say a minimum size.
// In a browser's tab, the size is the browser's. As a resize starts, Chrome may still
// give the window's old outer size (resizeBy adds to it too): so the page's own size
// is measured, and the window's frame (its title bar) is added, as it was at load.
const MIN_PAGE = { width: 400, height: 450 };
const frame = { width: outerWidth - innerWidth, height: outerHeight - innerHeight };
function keepMinSize() {
  if (!isApp() || (innerWidth >= MIN_PAGE.width && innerHeight >= MIN_PAGE.height)) return;
  resizeTo(Math.max(innerWidth, MIN_PAGE.width) + frame.width, Math.max(innerHeight, MIN_PAGE.height) + frame.height);
}
addEventListener('resize', () => setTimeout(keepMinSize)); // Chrome ignores a resize asked for in the middle of one
keepMinSize();

async function post(path, body) {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-lpf': '1' }, body: JSON.stringify(body || {}) })
    .catch((e) => { toast('The kitchen does not answer: nothing was sent. Try again in a moment.'); throw e; });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) { toast(out.error || `Something went wrong (${res.status})`); throw new Error(out.error); }
  return out;
}

function toast(text) {
  const t = $('#toast');
  // An open dialog covers the page: the toast goes in it, to be seen.
  (document.querySelector('dialog[open]') || document.body).append(t);
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 3500);
}

// "4m ago", but "just now".
const agoText = (iso) => (ago(iso) === 'just now' ? 'just now' : `${ago(iso)} ago`);
const ago = (iso) => {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d`;
};
const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// --- routes: #/crew (the chef), #/kitchen, #/kitchen/order-3fa1c/report, #/needs (the kitchen, filtered) ---

function parseRoute() {
  const h = location.hash;
  if (/^#t\d+$/.test(h)) return { view: 'kitchen', id: h.slice(1) };
  const [, view, id, tab] = h.match(/^#\/(crew|needs|decide|kitchen|schedule|settings)(?:\/([\w-]+)(?:\/(\w+))?)?/) || [];
  // #/kitchen/order-3fa1c/changes: a ticket open on one of its tabs.
  if (id && tab) tabOf.set(id, tab);
  // #/needs is the kitchen filtered to what needs the patron (#/decide: the old pass).
  needsOnly = view === 'needs' || view === 'decide';
  // The timers are in the kitchen (Mise en place): #/schedule/<id>, a link to one, opens it there.
  if (view === 'schedule') { timerToOpen = id || null; return { view: 'kitchen', id: null }; }
  if (needsOnly) return { view: 'kitchen', id: id || null };
  return { view: view || 'kitchen', id: id || null };
}
function go(view, id) {
  const tab = view === 'kitchen' && id && tabOf.get(id);
  const h = `#/${view === 'kitchen' && needsOnly ? 'needs' : view}${id ? `/${id}` : ''}${tab && tab !== 'card' ? `/${tab}` : ''}`;
  if (location.hash !== h) history.pushState(null, '', h);
  route = { view, id };
  render();
}
addEventListener('popstate', () => {
  const was = route.view === 'kitchen' && needsOnly;
  route = parseRoute();
  showOnly = null;
  if (route.view === 'kitchen' && needsOnly && !route.id && !was) openFirst = true;
  render();
});
// The pass opens straight onto the first ticket that needs the patron: by the
// nav, by 1, on arrival. Closing it (Esc) leaves the list, as asked. With room for
// one of the two only (a phone), it opens on the list.
let openFirst = false;
document.addEventListener('click', (e) => {
  if (e.target.closest?.('a[data-nav="kitchen"]')) { showOnly = null; if (location.hash === '#/kitchen') { e.preventDefault(); render(); } return; }
  if (!e.target.closest?.('a[data-nav="needs"]')) return;
  showOnly = null;
  openFirst = true;
  if (location.hash === '#/needs') { e.preventDefault(); render(); }
}, true);

// --- what a ticket is doing, in words ------------------------------------------

const hhmm = (iso) => { const d = new Date(iso); const same = d.toDateString() === new Date().toDateString();
  return d.toLocaleString([], same ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', hour: '2-digit', minute: '2-digit' }); };

// Reviewed once, and its agent works on the patron's feedback: on the stove again
// (the server's word for it is backFromReview), its last report still good to read.
const reworking = (t) => t.station === 'stove' && !!t.backFromReview;

function statusOf(t) {
  // Three words: working, needs you (and why), done.
  const needs = (why) => ({ dot: 'needs', text: `needs you · ${why}` });
  if (t.needs?.kind === 'error') return needs('could not start');
  // "Review the PR" reads "review the PR": only its first letter goes small.
  if (t.station === 'tasting') return needs(t.tasting ? t.tasting[0].toLowerCase() + t.tasting.slice(1) : 'review');
  // Done is done, even while its agent is still being closed.
  if (t.station === 'served') return { dot: 'idle', text: `done · ${agoText(t.servedAt)}` };
  const a = t.agent;
  if (!a) return { dot: '', text: 'queued' };
  if (a.paused) return needs('usage limit');
  if (a.status === 'gone') return needs('agent gone');
  if (a.idleNoReport) return needs(`${a.status === 'blocked' ? 'at a prompt' : 'idle'} ${ago(a.idleSince || a.startedAt)}`);
  if (reworking(t)) return { dot: 'working', text: `reworking · ${ago(t.movedAt)}` };
  return { dot: 'working', text: `working · ${ago(a.startedAt)}` };
}

// --- what waits on the patron ----------------------------------------------------
//
// Orders at tasting (a draft PR to review), and agents that have gone quiet
// without reporting or could not start.

const asks = () => allAsks();

const kindLabel = (a) => (a.kind === 'idle' && a.t.agent?.status === 'gone' ? 'Agent gone' : a.kind === 'review' ? (a.t.tasting || 'Review') : { error: 'Could not start', idle: 'Idling' }[a.kind]);

function allAsks() {
  const out = [];
  for (const t of K.state.tasks) {
    if (t.station === 'tasting') out.push({ kind: 'review', t, at: t.movedAt });
    else if (t.needs?.kind === 'error') out.push({ kind: 'error', t, at: t.needs.at });
    else if (t.agent && (t.agent.idleNoReport || t.agent.status === 'gone')) out.push({ kind: 'idle', t, at: t.agent.idleSince || t.agent.startedAt });
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

// Reworked after a review: they keep a place on the pass, below what waits, but
// are not counted, since nothing is asked of the patron. One whose agent is stuck
// is an ask like any other, and is listed there instead.
function reworks() {
  const asked = new Set(asks().map((a) => a.t.id));
  return K.state.tasks.filter((t) => reworking(t) && !asked.has(t.id)).sort((a, b) => Date.parse(a.movedAt) - Date.parse(b.movedAt));
}
const lastWord = (t) => t.notes.filter((n) => n.kind === 'done').at(-1)?.text.split('\n').at(-1) || '';

const askLine = ({ kind, t }) => (kind === 'review' ? (lastWord(t) || 'Done: review it.') : kind === 'error' ? t.needs.text : `The agent ${t.agent.status === 'gone' ? 'is gone' : `has been quiet for ${ago(t.agent.idleSince || t.agent.startedAt)}`}.`);

const thread = (id) => K.state.chat.filter((m) => m.with === id);
const unread = (id) => thread(id).slice(K.state.read?.[id] || 0).filter((m) => m.from !== 'patron').length;

// --- a ticket in full ---------------------------------------------------------------

// --- reviewing: comments on the diff's lines and on the tasting card, kept as a
// draft (in this browser) until the patron sends them all back at once.

const comments = (id) => { try { return JSON.parse(localStorage.getItem(`lpf-review-${id}`)) || []; } catch { return []; } };
const saveComments = (id, list) => { list.length ? localStorage.setItem(`lpf-review-${id}`, JSON.stringify(list)) : localStorage.removeItem(`lpf-review-${id}`); render(); };
const commentHtml = (c, i) => `<div class="rc" data-edit-comment="${i}"><div class="rc-text">${md(c.text)}</div><span class="rc-acts"><button>Edit</button><button data-rm-comment="${i}">Delete</button></span></div>`;
// Said from the follow-up's side: the card is the earlier order's, not the new cook's own.
const whereOf = (c, id) => (c.file ? `\`${c.file}:${c.line}\`${c.code ? ` (\`${c.code.trim().slice(0, 120)}\`)` : ''}` : c.picture ? `the picture \`${c.picture}\` in ${id}'s tasting card` : `${id}'s tasting card, at "${c.quote.slice(0, 200)}"`);
// What the cook is told: every comment, where it is, and the patron's overall word.
const reviewText = (list, overall, id) => [
  list.length ? `Review comments on ${id}:\n\n${list.map((c) => `- ${whereOf(c, id)}: ${c.text.replace(/\n/g, '\n  ')}`).join('\n')}` : '',
  overall.trim(),
].filter(Boolean).join('\n\n');

// Which files the patron has looked at, per ticket (in this browser), and
// which are folded. A file that changes again is unviewed: its key is its size.
const viewedOf = (id) => { try { return JSON.parse(localStorage.getItem(`lpf-viewed-${id}`)) || {}; } catch { return {}; } };
const folded = new Map(); // ticket id -> Map of file -> folded by hand (true) or unfolded (false)
const fileKey = (f) => `${f.add}/${f.del}`;
const STATUS = { added: 'new', deleted: 'deleted', renamed: 'renamed' }; // said by its name; a changed file needs no word

// The diff, a section per file: its header (fold, name, counts, viewed) stays
// at the top while its lines scroll. Each line has its old and new number, and
// with id a + to comment on it.
function diffHtml(diff, id, files = []) {
  if (!diff && !files.length) return '<div class="empty">No changes yet.</div>';
  const list = id ? comments(id) : [];
  const info = new Map(files.map((f) => [f.file, f]));
  const viewed = id ? viewedOf(id) : {};
  const fold = folded.get(id) || new Map();
  const parts = [];
  let cur = null, oldN = 0, newN = 0;
  for (const l of diff.split('\n')) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(l);
    if (m) { cur = { file: m[2], lines: [] }; parts.push(cur); continue; }
    if (!cur || /^(index |\+\+\+ |--- |new file|deleted file|similarity|rename |old mode|new mode|Binary |dissimilarity)/.test(l)) continue;
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(l);
    if (h) { oldN = +h[1]; newN = +h[2]; cur.lines.push(`<div class="hunk"><span class="no"></span><span class="no"></span><span class="code">${esc(h[3].trim() ? `⋯ ${h[3].trim()}` : '⋯')}</span></div>`); continue; }
    if (l === '' || l.startsWith('\\')) continue;
    const kind = l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : '';
    const o = kind === 'add' ? '' : oldN, n = kind === 'del' ? '' : newN;
    const line = kind === 'del' ? oldN : newN, side = kind === 'del' ? '-' : '+';
    if (kind !== 'add') oldN++;
    if (kind !== 'del') newN++;
    cur.lines.push({ line, side, code: l.slice(1) || ' ', html: `<div class="ln ${kind}"${id ? ` data-line="${line}" data-file="${esc(cur.file)}" data-side="${side}"` : ''}><span class="no">${o}</span><span class="no">${n}</span>${id ? '<button class="cmt" title="Comment on this line">+</button>' : ''}<span class="code">${esc(l.slice(1)) || ' '}</span></div>` });
  }
  // Each comment under its line. The agent may have moved that line since: then
  // where the same code is now, or, when it is gone, at the top of its file.
  const lost = [];
  list.forEach((c, i) => {
    if (!c.file) return;
    const part = parts.find((x) => x.file === c.file);
    const same = (part?.lines || []).filter((x) => x.side === c.side && (c.code === undefined || x.code === c.code));
    const at = same.find((x) => x.line === c.line) || (same.length === 1 ? same[0] : null);
    if (at) at.html += commentHtml(c, i);
    else (part ? (part.lost ||= []) : lost).push(`<div class="rc-was">${part ? '' : `${esc(c.file)} `}on a line that has changed since: <code>${esc((c.code || `line ${c.line}`).trim())}</code></div>${commentHtml(c, i)}`);
  });
  // Files with no lines to show (binary, too big, only listed) still get their header.
  for (const f of files) if (!parts.some((x) => x.file === f.file)) parts.push({ file: f.file, lines: [`<div class="empty">${f.binary ? 'A binary file.' : f.status === 'deleted' ? 'Deleted.' : 'Too big to show here.'}</div>`] });
  return lost.join('') + parts.map(({ file, lines, lost: gone = [] }) => {
    const f = info.get(file) || {};
    const seen = viewed[file] === fileKey(f);
    const shut = fold.has(file) ? fold.get(file) : seen;
    const n = list.filter((c) => c.file === file).length;
    return `<section class="dfile${shut ? ' shut' : ''}" data-dfile="${esc(file)}">
      <header class="dhead"><button class="fold" data-fold="${esc(file)}" title="${shut ? 'Show' : 'Hide'} its changes">${shut ? '▸' : '▾'}</button>
        <span class="path">${esc(file)}</span>${STATUS[f.status] ? `<span class="st">${STATUS[f.status]}</span>` : ''}
        ${n ? `<span class="pill">${n} comment${n > 1 ? 's' : ''}</span>` : ''}
        <span class="counts">${f.add ? `<b class="plus">+${f.add}</b>` : ''}${f.del ? ` <b class="minus">−${f.del}</b>` : ''}</span>
        ${id ? `<label class="viewed"><input type="checkbox" data-viewed="${esc(file)}" data-key="${fileKey(f)}"${seen ? ' checked' : ''}> Viewed</label>` : ''}</header>
      <div class="dbody">${gone.join('')}${lines.map((x) => x.html ?? x).join('')}</div></section>`;
  }).join('');
}

// What feedback does, by where the order is.
const FEEDBACK = {
  tickets: ['Add to the order…', 'Add'],
  stove: ['Message the agent…', 'Send'],
};

// An order's PRs: one, or one per repository in a folder of them.
const prsOf = (t) => t.prs || (t.pr ? [t.pr] : []);
const repoOf = (url) => url.match(/github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/)?.slice(1).join(' #') || 'PR';

// The tasting card: the page the cook wrote for the patron, with its pictures
// served from the ticket's tasting folder. Links open beside the board; an
// Obsidian link opens the note in the vault.
const cardMd = (text) => {
  const el = document.createElement('div');
  // Links may be web, mail or Obsidian ones. The rule is DOMPurify's own, with
  // obsidian: added: DOMPurify tests most attributes with it, not only links, so
  // a plain value (type="checkbox") must pass too, or it is dropped.
  el.innerHTML = DOMPurify.sanitize(marked.parse(text), { ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|obsidian):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i });
  for (const a of el.querySelectorAll('a')) { a.target = '_blank'; a.rel = 'noopener'; }
  drawIn(el);
  return el.innerHTML;
};

// Mermaid diagrams in rendered Markdown: drawn once each, kept, so a redraw shows them at once.
function drawIn(el) {
  for (const code of el.querySelectorAll('pre > code.language-mermaid')) {
    const src = code.textContent, drawn = diagrams.get(src);
    if (drawn === undefined) drawDiagram(src);
    if (typeof drawn === 'string') { const div = document.createElement('div'); div.className = 'diagram'; div.innerHTML = drawn; code.parentElement.replaceWith(div); }
    else if (drawn?.error) code.parentElement.insertAdjacentHTML('afterend', `<p class="muted small">This diagram could not be drawn: ${esc(drawn.error)}</p>`);
  }
}
// Chat Markdown, with its diagrams.
const chatMd = (text) => { const el = document.createElement('div'); el.innerHTML = md(text); drawIn(el); return el.innerHTML; };

// Mermaid diagrams are drawn by Pele (vendor/pele.js), loaded only when a card has one.
const diagrams = new Map();
let peleLoad = null;
function drawDiagram(src) {
  diagrams.set(src, null);
  peleLoad ||= new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = '/vendor/pele.js';
    s.onload = () => ok(window.pele);
    s.onerror = () => no(new Error('the diagram renderer did not load'));
    document.head.append(s);
  });
  peleLoad.then((pele) => diagrams.set(src, pele.render(src).svg))
    .catch((e) => diagrams.set(src, { error: String(e?.message || e).split('\n')[0] }))
    .finally(() => render());
}

// Reported more than once: when, and what changed, in a quiet line above the report.
// The cook says it itself, in the words it reported with; earlier ones are folded.
function updatedHtml(t) {
  // While it is reworked, the line above says so and from when the report is: one at a time.
  if (reworking(t)) return '';
  const said = t.notes.filter((n) => n.kind === 'done');
  const words = (n) => n.text.split('\n').filter((l) => !/^(PR: |No PR: the branch is ready\.$)/.test(l)).join('\n').replace(/^No PR: the branch is ready\.\s*/, '');
  if (said.length < 2) return '';
  const [last, ...before] = said.slice(1).reverse();
  return `<div class="updated"><p><b>Updated ${hhmm(last.at)}</b>${esc(words(last))}</p>
    ${before.length ? `<details><summary>${before.length} earlier</summary>${before.map((n) => `<p><b>${hhmm(n.at)}</b>${esc(words(n))}</p>`).join('')}</details>` : ''}</div>`;
}

function dishHtml(t, d) {
  const src = (f) => `/api/tasks/${t.id}/tasting/${encodeURIComponent(f)}`;
  let card = d?.card || t.report?.text || t.notes.filter((n) => n.kind === 'done').at(-1)?.text || '';
  // Every picture is part of the card: those it does not show yet, at its end.
  const rest = (d?.pictures || []).filter((f) => !card.includes(f) && !card.includes(encodeURIComponent(f)));
  if (rest.length) card += `\n\n${rest.map((f) => `![${f}](${encodeURIComponent(f)})`).join('\n\n')}`;
  // A picture named by its file in the folder is served from there.
  card = card.replace(/(!\[[^\]]*\]\()(?!https?:|data:|\/api\/)<?([^)\s>]+)>?(\))/g, (_, a, f, c) => `${a}${src(decodeURIComponent(f).split('/').pop())}${c}`)
    // Obsidian's callouts and [[links]], as plain Markdown.
    .replace(/^(>[ \t]*)\[!(\w+)\][+-]?[ \t]*/gm, (_, q, k) => `${q}**${k.toUpperCase()}** `)
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b || a);
  if (!card) return '<div class="empty">No report.</div>';
  const review = t.station === 'tasting' || reworking(t);
  const onCard = review ? comments(t.id).map((c, i) => [c, i]).filter(([c]) => !c.file) : [];
  return `<section class="dish${review ? ' reviewing' : ''}" data-id="${t.id}">${updatedHtml(t)}<div class="card md">${cardMd(card)}</div>
    ${onCard.length ? `<div class="card-comments">${onCard.map(([c, i]) => `<div class="quote">${c.picture ? `picture <b>${esc(c.picture)}</b>` : `“${esc(c.quote.slice(0, 160))}${c.quote.length > 160 ? '…' : ''}”`}</div>${commentHtml(c, i)}`).join('')}</div>` : ''}
    ${review ? sendHtml(t, 'Message the agent, or select text to comment on it') : ''}
</section>`;
}

// The changes: the files and their diff, nothing else, to read and comment on.
// While the agent works they are live (its uncommitted edits too); comments go to it.
const reviewNote = new Map(); // ticket id -> what the patron writes to go with the comments (kept across redraws)
const canReview = (t) => ['stove', 'tasting'].includes(t.station);
const agentHears = (t) => !!t.agent?.name && !['starting', 'gone'].includes(t.agent.status);
// The one place feedback is sent from, at the foot of the report and of the changes:
// a word to the agent, the comments, or both.
const touch = matchMedia('(hover: none)');
function sendHtml(t, hint) {
  const n = comments(t.id).length, many = `${n} comment${n > 1 ? 's' : ''}`;
  if (!agentHears(t)) return n ? `<p class="muted small">${many} drafted. Its agent has stopped: Follow up sends them with a new order.</p>` : '';
  return `<div class="review-send"><textarea rows="1" data-review-note="${t.id}" placeholder="${n ? 'Add a message (optional)' : hint}">${esc(reviewNote.get(t.id) || '')}</textarea><button class="btn small${n ? ' primary' : ''}" data-act="send-review" data-id="${t.id}" title="Send to the agent (${MOD}↵)">${n ? `Send ${many}` : 'Send'}</button></div>`;
}
function changesHtml(t, d) {
  if (!d) return '<div class="empty">Loading…</div>';
  const files = d.files || [];
  if (!files.length && !d.diff) return `<div class="empty">${t.station === 'stove' ? 'No changes yet: they show here as the agent writes them.' : 'No changes on its branch.'}</div>`;
  const id = canReview(t) ? t.id : null;
  const send = id ? sendHtml(t, touch.matches ? 'Message the agent, or tap a line' : 'Message the agent, or comment on a line with +') : '';
  return `<div class="changes">
    ${files.length > 1 ? `<button class="fold-all" data-act="fold-all" data-id="${t.id}">Fold or unfold all</button>` : ''}
    <div class="diff${id ? ' review' : ''}">${diffHtml(d.diff || '', id, files)}</div>
    ${d.cut ? '<p class="muted small">The diff is long: the rest is cut here.</p>' : ''}
    ${send}
  </div>`;
}

// At tasting and served, and while it is reworked, a ticket is read in tabs:
// card, changes, the order, terminal.

function fullHtml(t, d) {
  const acts = [];
  const prs = prsOf(t);
  for (const u of prs) acts.push(`<a class="btn${t.merged ? '' : ' good'}" href="${esc(u)}" target="_blank" rel="noopener">${prs.length > 1 ? `${t.merged ? 'Merged:' : 'Review'} ${esc(repoOf(u))}` : t.merged ? 'The merged PR' : 'Review the draft PR'}</a>`);
  const fb = FEEDBACK[t.station];
  // The order and its notes, one list: the order first, as the patron wrote it,
  // then every note after it; what came of it (branch, PR, follow-ups) below.
  const noteLi = (by, text, html = false) => `<li><div class="by">${by}</div><div class="text${html ? ' md' : ''}">${html ? text : esc(text)}</div></li>`;
  const when = agoText;
  const orderHtml = `<ul class="notes">${t.body ? noteLi(`${linkOrders(esc(who(t.by || 'patron')))} · ordered · ${orderedLine(t)} · ${when(t.createdAt)}`, md(linkNamed(t.body)), true) : ''}${t.notes.map((n) => noteLi(`${esc(who(n.by))} · ${esc(n.kind)} · ${when(n.at)}`, n.text)).join('')}</ul>${factsHtml(t, true)}`;
  const nav = (tabs, tab) => `<nav class="tabs">${tabs.map(([k, label]) => `<a class="${k === tab ? 'on' : ''}" href="#/${needsOnly ? 'needs' : 'kitchen'}/${t.id}/${k}" data-tab="${k}" data-id="${t.id}"><span class="lbl" data-label="${label}">${label}</span></a>`).join('')}</nav>`;
  const pick = (tabs, first = tabs[0][0]) => { const tab = tabOf.get(t.id); return tabs.some(([k]) => k === tab) ? tab : first; };
  const nFiles = (d?.diffstat || '').split('\n').length - 1;
  // Changes only when there are some: a research ticket, or one not yet committed, has none to show.
  const changesTab = nFiles > 0 || d?.diff || prsOf(t).length > 1 ? [['changes', `Changes${nFiles > 0 ? ` · ${nFiles}` : ''}`]] : [];
  if (['tasting', 'served'].includes(t.station) || reworking(t)) {
    const tabs = [['card', 'Report'], ...changesTab, ['order', 'Order'], ...(t.agent?.pane ? [['term', 'Terminal']] : [])];
    const tab = pick(tabs);
    const body = { card: () => dishHtml(t, d), changes: () => changesHtml(t, d), term: () => termSlot(t.id), order: () => orderHtml }[tab]();
    return { nav: nav(tabs, tab), body: `<div class="full" style="display:flex;flex-direction:column;gap:14px">
      ${acts.length ? `<div class="actions">${acts.join('')}</div>` : ''}
      ${reworking(t) ? troubleHtml(t) : ''}
      ${body}</div>` };
  }
  // On the rail and on the stove, the same tabs: the changes so far, the order
  // and its notes, and its terminal (or what its screen last showed), which is
  // where it opens while it cooks.
  const live = t.agent?.pane && t.agent.status !== 'gone';
  const tabs = [...(d?.diffstat ? changesTab : []), ['order', 'Order'], ...(live || d?.screen ? [['term', 'Terminal']] : [])];
  const tab = pick(tabs, live || d?.screen ? 'term' : 'order');
  const line = fb && !t.agent?.pane ? `<div class="feedback line"><textarea rows="1" placeholder="${fb[0]}"></textarea><button class="btn primary small" data-act="feedback" data-id="${t.id}">${fb[1]}</button></div>` : '';
  const body = { term: () => (live ? termSlot(t.id) : `<pre class="screen">${esc(d.screen.trimEnd())}</pre>`), changes: () => changesHtml(t, d), order: () => `${orderHtml}${line}` }[tab]();
  return { nav: nav(tabs, tab), body: `<div class="full" style="display:flex;flex-direction:column;gap:14px">
    ${acts.length ? `<div class="actions">${acts.join('')}</div>` : ''}
    ${troubleHtml(t)}
    ${body}
  </div>` };
}

// A model's name can be long (provider/family-version-date…): its last part,
// cut short with … when it has to be, and the whole name on hover.
// Who wrote it, by the kitchen's names now: the line cook was once the commis.
const who = (by) => (by === 'commis' ? 'cook' : by);
const modelName = (m) => String(m || '').split('/').pop().replace(/^[^-]*\./, ''); // us.anthropic.claude-… → claude-…
const modelTag = (m) => (m ? `<span class="model" title="${esc(m)}">${esc(modelName(m))}</span>` : '');
const effortTag = (e) => (e ? ` <span class="muted" title="Effort: how hard the model thinks">${esc(e)} effort</span>` : '');

// How it was ordered, in a few words: grade and model, and its ingredients.
function orderedLine(t) {
  const grade = t.grade || 'simple';
  const model = t.agent?.model || K.kitchen.grades?.[grade] || '';
  const effort = t.agent ? t.agent.effort : K.kitchen.efforts?.[grade];
  const names = (t.ingredients || []).map((i) => K.cookbook.ingredients.find((x) => x.id === i)?.name || i).join(', ');
  return [esc(grade) + (model ? ` ${modelTag(model)}` : '') + effortTag(effort), names ? esc(names) : ''].filter(Boolean).join(' · ');
}

// The order at a glance: how it is cooked, by whom, where it went. Short: without
// what the ordered line already says.
function factsHtml(t, short = false) {
  const link = (id) => `<a href="#/kitchen/${id}">${esc(id)}</a>`;
  const names = (ids) => ids.map((i) => K.cookbook.ingredients.find((x) => x.id === i)?.name || i).join(', ');
  const grade = t.grade || 'simple';
  const model = t.agent?.model || K.kitchen.grades?.[grade] || '';
  const later = K.state.tasks.filter((x) => x.from?.includes(t.id));
  const when = (iso) => (iso ? `${new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} <span class="muted">(${ago(iso)}${ago(iso) === 'just now' ? '' : ' ago'})</span>` : '');
  const rows = [
    short ? null : ['Ingredients', t.ingredients?.length ? esc(names(t.ingredients)) : ''],
    short ? null : ['Grade', `${esc(grade[0].toUpperCase() + grade.slice(1))}${model ? ` <span class="muted">· ${modelTag(model)}</span>` : ''}${effortTag(t.agent ? t.agent.effort : K.kitchen.efforts?.[grade])}`],
    short ? null : ['Ordered', `${when(t.createdAt)}${t.by ? ` by ${linkOrders(esc(who(t.by)))}` : ''}`],
    t.rounds ? ['Sent back', `${t.rounds} time${t.rounds > 1 ? 's' : ''}`] : null,
    t.runs > 1 ? ['Started', `${t.runs} times`] : null,
    t.worktree?.branch ? ['Branch', `<code>${esc(t.worktree.branch)}</code>`] : null,
    t.worktree?.path ? ['Worktree', `<code>${esc(t.worktree.path)}</code>`] : null,
    prsOf(t).length ? ['PR', prsOf(t).map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(repoOf(u))}</a>`).join(', ')] : null,
    t.from?.length ? ['Follows up on', t.from.map(link).join(', ')] : null,
    later.length ? ['Followed up by', later.map((x) => `${link(x.id)} <span class="muted">${esc(x.title)}</span>`).join(', ')] : null,
  ].filter((r) => r && r[1]);
  return rows.length ? `<dl class="facts">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>` : '';
}

// A ticket's header: what can be done with it, always in reach (the header stays at the top).
function headActs(t, more = '') {
  const b = [];
  if (t.station === 'tasting') {
    b.push(`<button class="btn small primary" data-act="served" data-id="${t.id}" title="Done (D)">Done<kbd class="k">D</kbd></button>`);
  }
  const n = agentHears(t) && canReview(t) ? 0 : comments(t.id).length; // its agent hears: they are sent from the bar
  if (t.station !== 'tickets') b.push(`<button class="btn small${n ? ' sendback' : ''}" data-act="follow-up" data-id="${t.id}" title="Follow up (F)">Follow up${n ? ` · ${n} comment${n > 1 ? 's' : ''}` : ''}<kbd class="k">F</kbd></button>`);
  if (['tickets', 'stove'].includes(t.station)) b.push(`<button class="btn small ghost" data-act="served" data-id="${t.id}" title="Stops its agent; the branch stays">Done</button>`);
  const html = b.filter(Boolean).join('') + more;
  return html ? `<div class="head-acts">${html}</div>` : '';
}

// A stove ticket in trouble says so, above its terminal: could not start (and
// why), or its agent is gone. Restart does what is needed.
function troubleHtml(t) {
  if (t.needs?.kind === 'error') {
    return `<div class="ask-box error"><span class="kind">Could not start</span><div class="q">${esc(t.needs.text)}</div>
      ${t.needs.detail ? `<details class="muted small"><summary>Why</summary><pre class="screen">${esc(t.needs.detail)}</pre></details>` : ''}
      <div class="actions"><button class="btn primary" data-act="restart" data-id="${t.id}">Restart</button></div></div>`;
  }
  if (t.agent?.status === 'gone') {
    return `<div class="ask-box error"><span class="kind">The agent is gone</span><div class="q">Its pane is closed. Restart picks up on the same branch.</div>
      <div class="actions"><button class="btn primary" data-act="restart" data-id="${t.id}">Restart</button></div></div>`;
  }
  return '';
}

async function fetchDetail(id) {
  const d = await fetch(`/api/tasks/${id}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (d) details.set(id, d);
  return d;
}

// Redraw a pane without losing what the patron is typing in it, or where it was scrolled.
function keepInputs(el, html) {
  const typed = [...el.querySelectorAll('textarea')].map((x) => [x.closest('[class]')?.className, x.value, !x.closest('[hidden]')]);
  const top = el.scrollTop;
  const was = document.activeElement, at = was?.matches('textarea') && el.contains(was) ? [was.selectionStart, was.selectionEnd] : null;
  const nth = at && !pop.contains(was) ? [...el.querySelectorAll('textarea')].filter((x) => !pop.contains(x)).indexOf(was) : -1;
  const writing = el.contains(pop);
  if (writing) { typed.splice([...el.querySelectorAll('textarea')].indexOf(pop.querySelector('textarea')), 1); document.body.append(pop); }
  el.innerHTML = html;
  el.querySelectorAll('textarea').forEach((x, i) => {
    const [, value, shown] = typed[i] || [];
    if (value && !x.dataset.reviewNote) x.value = value; // the note is drawn with its own words
  });
  if (writing && popFor) placePop();
  const back = nth >= 0 ? [...el.querySelectorAll('textarea')].filter((x) => !pop.contains(x))[nth] : at && popFor ? pop.querySelector('textarea') : null;
  if (back) { back.focus({ preventScroll: true }); back.setSelectionRange(...at); }
  el.scrollTop = top;
}

// --- the views ------------------------------------------------------------------------

function renderNav() {
  // Each grade says its model, in the new ticket dialog (the timer form draws its own).
  for (const el of document.querySelectorAll('#new-ticket [data-model]')) { const m = K.kitchen.grades[el.dataset.model] || ''; el.textContent = modelName(m); el.title = m; }
  // The pass is the kitchen filtered to what needs the patron (#/needs).
  const here = route.view === 'kitchen' && needsOnly ? 'needs' : route.view;
  for (const a of document.querySelectorAll('[data-nav]')) a.classList.toggle('on', a.dataset.nav === here);
  const n = asks().length;
  const u = unread('chef');
  const badge = (id, v) => { const b = $(id); b.hidden = !v; b.textContent = v; };
  // The pass rings with what needs the patron (missed timers too).
  badge('#badge-needs', n + K.schedules.filter((x) => x.missed).length);
  badge('#badge-crew', u);
  // the kitchen counts what is open: queued, cooking and ready.
  badge('#badge-kitchen', K.state.tasks.filter((t) => ['tickets', 'stove', 'tasting'].includes(t.station)).length);
  const paused = K.state.tasks.some((t) => t.agent?.paused) || Object.values(K.state.crew || {}).some((c) => c.paused);
  $('#resume').hidden = !paused;
  document.title = `${n + u ? `(${n + u}) ` : ''}Le Petit Four`;
}

function presence(id) {
  const c = K.state.crew?.[id];
  if (!c) return { cls: 'gone', text: 'not in', long: 'Not in yet: send a message to call them in.' };
  if (c.status === 'starting') return { cls: 'working', text: 'arriving', long: 'Putting on the apron…' };
  if (c.status === 'failed') return { cls: 'blocked', text: 'could not start', long: `Could not start: ${c.error}. Check Settings → Coding agent, then write again.` };
  if (c.paused) return { cls: 'paused', text: 'paused', long: 'Paused: the usage limit is reached. Resume when it resets.' };
  // Working shows in the chat (the chef is working…): in the header the chef is simply here.
  if (c.status === 'gone') return { cls: 'gone', text: 'gone', long: 'Left the kitchen. Send a message to call them back.' };
  if (c.status === 'blocked') return { cls: 'blocked', text: 'stuck', long: 'Stuck at a prompt in herdr.' };
  return { cls: 'idle', text: 'here', long: `In the kitchen since ${clock(c.startedAt)}.` };
}

function renderCrew() {
  const m = K.crew[0]; // the chef de cuisine: the one to talk to
  const p = presence(m.id);
  $('#crew-head').innerHTML = `<div style="flex:1"><div class="row"><h2>${esc(m.name)}</h2><span class="pill ${p.cls}">${p.text}</span></div>${p.cls === 'idle' ? '' : `<p class="sub">${esc(p.long)}</p>`}</div>`;
  $('#msg').placeholder = `Write to the ${m.name.toLowerCase()}…  (paste or drop files)`;
  const box = $('#messages');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  const msgs = thread(m.id);
  const html = (msgs.length ? msgs.map((x) => `<div class="msg ${x.from === 'patron' ? 'patron' : x.from === 'kitchen' ? 'kitchen' : 'crew md'}">${x.from === 'kitchen' ? esc(x.text.replace(/^⏰ timer-[0-9a-f]+: /, 'Timer: ')) : x.from === 'patron' ? `<div class="md">${chatMd(linkNamed(x.text))}</div>` : chatMd(linkNamed(x.text))}${x.timers ? timerActs(x) : ''}${x.choices ? choiceActs(x, msgs) : ''}${x.files?.length ? `<div class="files">Attached: ${x.files.map((f) => esc(f.name)).join(', ')}</div>` : ''}${x.from === 'kitchen' ? '' : `<span class="when">${x.from === 'patron' ? esc(K.kitchen.patron) : esc(m.name)} · ${clock(x.at)}</span>`}</div>`).join('')
    : `<div class="msg kitchen">No messages yet.</div>`)
    // The working line always has its place: shown or not, the conversation does not move.
    + `<div class="typing"${K.state.crew?.[m.id]?.status === 'working' ? '' : ' style="visibility:hidden"'}>${esc(m.name)} is working…</div>`;
  // Drawn again only when it changed: a redraw must not move what is being read.
  if (box.drawn !== html) { box.innerHTML = html; box.drawn = html; }
  if (atBottom || renderCrew.last !== m.id) box.scrollTop = box.scrollHeight;
  renderCrew.last = m.id;
  // Reading the conversation is what makes it read.
  if (unread(m.id) && !document.hidden) post('/api/crew/read', { id: m.id }).catch(() => {});
}

// A cloche on a plate, the dish already served: line art in the kitchen's colours.
const UP_TO_DATE = `<div class="up-to-date">
  <svg viewBox="0 0 240 170" aria-hidden="true">
    <ellipse cx="120" cy="150" rx="92" ry="9" fill="#EFE6D8"/>
    <path d="M28 132 H212" stroke="#C9BBA6" stroke-width="3" stroke-linecap="round"/>
    <path d="M44 132 C44 82 78 52 120 52 C162 52 196 82 196 132" fill="#FFFDF9" stroke="#C2773A" stroke-width="3" stroke-linejoin="round"/>
    <path d="M62 112 C66 90 82 74 102 68" fill="none" stroke="#F2E3D2" stroke-width="5" stroke-linecap="round"/>
    <circle cx="120" cy="44" r="8" fill="#FFFDF9" stroke="#C2773A" stroke-width="3"/>
    <circle cx="178" cy="46" r="17" fill="#E4F1DE"/>
    <path d="M170 46 l6 6 l11 -12" fill="none" stroke="#4B8B3B" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M44 34 l3 -8 M36 42 l-8 -3 M52 30 l5 -6" stroke="#F2C14E" stroke-width="2.5" stroke-linecap="round"/>
  </svg>
  <h2>You're up to date</h2>
  <button class="btn primary" data-act="new-ticket">New order ticket<kbd class="k">N</kbd></button>
  <p class="more"><button class="linkish" data-act="all-tickets">Show all tickets</button> · <a href="#/crew">Talk to the chef</a></p>
</div>`;


// --- settings ------------------------------------------------------------------------

const STAFF = [['chef', 'Chef de cuisine']];

function renderSettings() {
  // Drawn again whenever the kitchen changes: what is changed here and not saved yet stays.
  const was = (el) => (el.options ? [...el.options].find((o) => o.defaultSelected)?.value : el.defaultValue);
  const changed = [...($('#settings-form')?.elements || [])].filter((el) => el.name && el.value !== was(el)).map((el) => [el.name, el.value]);
  const pane = $('#settings-pane');
  // Not under the patron's typing: the form is drawn again only when they are not in it.
  if (pane.contains(document.activeElement) && document.activeElement.matches('input, select, textarea')) return;
  if (pane.querySelector('.ing-edit[data-dirty]')) return;
  const S = K.settings;
  const row = (label, hint, control) => `<label class="set-row"><span class="set-l">${label}${hint ? `<small>${hint}</small>` : ''}</span>${control}</label>`;
  const fact = (label, v) => `<div class="set-row"><span class="set-l">${label}</span><code class="set-v" title="${esc(v)}">&lrm;${esc(v)}&lrm;</code></div>`;
  const num = (name, v, min, max) => `<input class="set-num" type="number" name="${name}" min="${min}" max="${max}" value="${v}">`;
  // A model, and beside it how hard it thinks: its effort (empty: the coding agent's default).
  const model = (name, key, label, v, ph = '') => row(label, '', `<span class="set-pair">
    <input class="set-in" name="${name}" list="model-names" placeholder="${esc(ph)}" value="${esc(v || '')}" spellcheck="false">
    <input class="set-in effort" ${S.effortNames.length ? '' : 'hidden'} name="effort-${key}" list="effort-names" placeholder="default" value="${esc(S.efforts[key] || '')}" spellcheck="false" aria-label="${label}: effort" title="Effort: how hard the model thinks"></span>`);
  pane.innerHTML = `<header class="pane-head"><div style="flex:1"><h2>Settings</h2>
      <p class="sub">Saved changes apply at once; a new model or effort, from the next agent started.</p>
      ${K.kitchen.update ? `<p class="sub" id="update-how"><b>${esc(K.kitchen.update.version)} is fresh out of the oven!</b> Run <code>${esc(K.kitchen.update.command)}</code> <button class="btn small" type="button" data-act="copy-update">Copy</button>, then restart the kitchen.</p>` : ''}</div></header>
    <form class="settings" id="settings-form">
      <section class="set"><h3>Kitchen</h3>
        <div class="set-card">${K.kitchen.folder ? fact('Folder', K.kitchen.repo) : fact('Repository', K.kitchen.repo) + fact('Base branch', K.kitchen.base)}</div>
        <p class="set-hint">To cook elsewhere, run <code>lpf init &lt;repo&gt;</code> and restart.</p>
      </section>
      <section class="set"><h3>Agents</h3>
        <div class="set-card">
          ${row('Coding agent', 'Running agents keep theirs', `<select name="harness">${S.harnesses.map((x) => `<option value="${x.id}" ${x.id === S.harness ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`)}
          ${row('At once', 'Cooking and in review', num('parallel', K.kitchen.parallel, 1, 12))}
          ${row('First message after', 'Seconds, for an agent slow to take input', num('startDelay', S.startDelay ?? 10, 0, 120))}
        </div>
      </section>
      <section class="set"><h3>Models</h3>
        <datalist id="model-names">${S.modelNames.map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
        <datalist id="effort-names">${(S.effortNames || []).map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
        <div class="set-card">
          ${model('grade-simple', 'simple', 'Simple', S.grades.simple)}
          ${model('grade-classic', 'classic', 'Classic', S.grades.classic)}
          ${model('grade-exquisite', 'exquisite', 'Exquisite', S.grades.exquisite)}
          ${STAFF.map(([id, who]) => model(`model-${id}`, id, esc(who), S.models[id], `${S.harnessName}'s default`)).join('')}
        </div>
        <p class="set-hint">${esc(S.modelHint)}. A ticket's grade picks its agent's model.${S.effortNames.length ? `<br>
          Beside it, the effort (how hard the model thinks): ${esc(S.effortHint)}. Empty is ${esc(S.harnessName)}'s default.` : ''}</p>
      </section>
      <details class="set adv"><summary><h3>Advanced</h3></summary>
        <div class="set-card">
          ${row('Start flags', '', `<input class="set-in mono" name="agent-args" value="${esc(S.agent.args)}" placeholder="none" spellcheck="false">`)}
          ${row('Usage limit looks like', "A pattern on the agent's screen", `<input class="set-in mono" name="agent-usage" value="${esc(S.agent.usageLimit)}" spellcheck="false">`)}
        </div>
        ${JSON.stringify(S.agent) !== JSON.stringify(S.agentDefaults) ? '<p class="set-hint"><button class="btn small ghost" type="button" data-act="default-agent">Back to the defaults</button></p>' : ''}
      </details>
      <div class="actions"><button class="btn primary" type="submit">Save</button></div>
    </form>
    <section class="set settings-more"><h3>Ingredients</h3>
      <div class="set-card">${K.cookbook.ingredients.map(ingredientHtml).join('')}${ingredientHtml(null)}</div>
      <p class="set-hint">What the cook is told, step by step, for each ingredient ticked on an order. Every change is kept in the kitchen's git history.</p>
    </section>
    <div class="settings-more">
      <footer class="set-about">
        <span id="version">Le Petit Four ${esc(K.kitchen.version || '')}</span>
        <dl><dt>Settings</dt><dd title="${esc(S.config)}">&lrm;${esc(S.config)}&lrm;</dd><dt>Database</dt><dd title="${esc(S.db)}">&lrm;${esc(S.db)}&lrm;</dd><dt>Ingredients</dt><dd title="${esc(K.cookbook.folder)}">&lrm;${esc(K.cookbook.folder)}&lrm;</dd><dt>Board</dt><dd>${esc(S.url)}</dd></dl>
      </footer>
    </div>`;
  for (const [name, value] of changed) $('#settings-form').elements[name].value = value;
}

// The ingredients, each opening into its editor; the last row makes a new one.
// Open ones stay open, and one being edited is not drawn over, as the board updates.
const ingOpen = new Set();
const NEW_ING = '+new';
function ingredientHtml(i) {
  const id = i ? i.id : NEW_ING;
  const v = i || { name: '', about: '', tasting: '', body: '' };
  return `<details class="ingredient${i ? '' : ' new'}" data-ing="${esc(id)}" ${ingOpen.has(id) ? 'open' : ''}>
    <summary>${i ? `<b>${esc(i.name)}</b><span>${esc(i.about)}</span>` : '<span class="add">+ New ingredient</span>'}</summary>
    <form class="ing-edit" data-ing="${esc(id)}">
      <div class="ing-grid">
        <label>Name <input name="name" value="${esc(v.name)}" placeholder="Run the tests" required></label>
        <label>In a few words <input name="about" value="${esc(v.about)}" placeholder="shown beside it on an order"></label>
      </div>
      <label>What the cook is told
        <textarea name="body" rows="${Math.min(12, Math.max(3, (v.body.match(/\n/g) || []).length + 2))}" spellcheck="false" placeholder="Run the whole test suite before you say it is ready.">${esc(v.body)}</textarea>
        <small>Markdown. Filled in for each ticket: <code>{ticket}</code> <code>{branch}</code> <code>{base}</code> <code>{from}</code> <code>{worktree}</code></small></label>
      <label>Your part, once it is ready <input name="tasting" value="${esc(v.tasting)}" placeholder="Read the report">
        <small>Shown on the pass ("needs you: review the PR"), and the cook writes its report for it.</small></label>
      <div class="ing-acts">
        ${i ? `<button class="btn small ghost danger" type="button" data-act="delete-ingredient" data-id="${esc(id)}">Delete</button>` : ''}
        <span style="flex:1"></span>
        <button class="btn small ghost" type="button" data-act="cancel-ingredient" data-id="${esc(id)}">Cancel</button>
        <button class="btn small primary" type="submit">${i ? 'Save' : 'Add'}<kbd class="k">⌘↵</kbd></button>
      </div>
    </form>
  </details>`;
}
document.addEventListener('toggle', (e) => {
  const d = e.target.closest?.('details[data-ing]');
  if (!d) return;
  if (d.open) { ingOpen.add(d.dataset.ing); d.querySelector('input[name=name]')?.[d.classList.contains('new') ? 'focus' : 'blur'](); }
  else ingOpen.delete(d.dataset.ing);
}, true);
document.addEventListener('input', (e) => { const f = e.target.closest?.('.ing-edit'); if (f) f.dataset.dirty = '1'; });
document.addEventListener('keydown', (e) => {
  const f = e.target.closest?.('.ing-edit');
  if (f && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); f.requestSubmit(); }
  if (f && e.key === 'Escape') { e.preventDefault(); closeIngredient(f.dataset.ing); }
});
function closeIngredient(id) {
  ingOpen.delete(id);
  const f = document.querySelector(`.ing-edit[data-ing="${CSS.escape(id)}"]`);
  if (f) { delete f.dataset.dirty; f.reset(); f.closest('details').open = false; }
  renderSettings();
}
document.addEventListener('submit', async (e) => {
  const f = e.target.closest('.ing-edit');
  if (!f) return;
  e.preventDefault();
  const id = f.dataset.ing;
  const v = (n) => f.elements[n].value;
  const saved = await post('/api/ingredients', { id: id === NEW_ING ? undefined : id, name: v('name'), about: v('about'), tasting: v('tasting'), body: v('body') });
  delete f.dataset.dirty;
  ingOpen.delete(id);
  document.activeElement?.blur();
  toast(id === NEW_ING ? `${saved.name} is in the kitchen` : `${saved.name} saved`);
  K.cookbook.ingredients = id === NEW_ING ? [...K.cookbook.ingredients, saved] : K.cookbook.ingredients.map((x) => (x.id === id ? saved : x));
  renderSettings();
});

document.addEventListener('submit', async (e) => {
  const f = e.target.closest('#settings-form');
  if (!f) return;
  e.preventDefault();
  const v = (n) => f.elements[n].value;
  await post('/api/settings', {
    harness: v('harness'),
    agent: { args: v('agent-args'), usageLimit: v('agent-usage') },
    parallel: v('parallel'), startDelay: v('startDelay'), grades: { simple: v('grade-simple'), classic: v('grade-classic'), exquisite: v('grade-exquisite') },
    models: Object.fromEntries(STAFF.map(([id]) => [id, v(`model-${id}`)])),
    efforts: Object.fromEntries(['simple', 'classic', 'exquisite', ...STAFF.map(([id]) => id)].map((k) => [k, v(`effort-${k}`)])),
  });
  document.activeElement?.blur();
  $('#settings-form')?.reset(); // what was typed is saved: nothing to keep over the kitchen's own values
  toast('Settings saved.');
});

// --- the schedule ---------------------------------------------------------------------

const DAYS = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']];
const when = (iso) => (iso ? new Date(iso).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const doesWhat = (x) => (x.what === 'ticket' ? `Queues ${x.grade === 'exquisite' ? 'an' : 'a'} ${x.grade || 'simple'} ticket`
  : 'Tells the chef');
const missedLine = (x) => `missed ${when(x.missed.at)}`;

// Line icons for the timers, in the text's colour.
const svg = (d, fill = false) => `<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><g fill="${fill ? 'currentColor' : 'none'}" stroke="${fill ? 'none' : 'currentColor'}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${d}</g></svg>`;
const ICON = {
  clock: svg('<circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.5"/>'),
  missed: svg('<circle cx="8" cy="8" r="6"/><path d="M3.8 12.2l8.4-8.4"/>'),
  paused: svg('<path d="M6 4.5v7M10 4.5v7"/>'),
  ticket: svg('<path d="M2.5 4.5h11v2.2a1.3 1.3 0 0 0 0 2.6v2.2h-11V9.3a1.3 1.3 0 0 0 0-2.6z"/><path d="M9.5 5v6" stroke-dasharray="1 1.6"/>'),
  tell: svg('<path d="M3 3.5h10a.5.5 0 0 1 .5.5v6a.5.5 0 0 1-.5.5H8l-3 2.5v-2.5H3a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5z"/>'),
  // A petit four with a cherry: a new Le Petit Four.
  cake: svg('<path d="M2.5 8h11v5.5h-11z"/><path d="M2.5 8c0 2.4 2.75 2.4 2.75.4 0 2.4 2.75 2.4 2.75 0 0 2.4 2.75 2.4 2.75 0 0 2 2.75 2 2.75-.4"/><circle cx="8" cy="5.6" r="1.9"/><path d="M8.3 3.7c.2-1.2.9-1.9 2-2.2"/>'),
  play: svg('<path d="M5.5 3.8v8.4L12.3 8z"/>', true),
};
// When a timer runs next, near first: "in 25m", "in 3h 10m", or its day and time.
const soon = (iso) => {
  const m = Math.round((Date.parse(iso) - Date.now()) / 60000);
  if (m < 1) return 'any moment';
  if (m < 60) return `in ${m}m`;
  if (m < 24 * 60) return `in ${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`;
  return hhmm(iso);
};

// Mise en place: the timers, before the rail. Missed first (all of them), then the
// next three to run, unless opened.
const PREP_SHOWN = 3;
function prepHtml(only, all = false) {
  // Every timer (the Timers page is gone: here is where they are), paused ones last.
  const list = K.schedules.filter((x) => (only ? x.missed : true))
    .sort((a, b) => (!!b.missed - !!a.missed) || (!!(b.enabled && b.nextRun) - !!(a.enabled && a.nextRun)) || (Date.parse(a.nextRun || 0) - Date.parse(b.nextRun || 0)));
  const late = list.filter((x) => x.missed).length;
  const shown = all || opened.has('prep') ? list : list.slice(0, late + PREP_SHOWN);
  const rows = shown.map((x) => {
    const status = x.missed
      ? `<span class="t-missed">${ICON.missed} <s>${esc(hhmm(x.missed.at))}</s> missed</span>`
      : x.enabled && x.nextRun ? `<span class="t-next" title="${esc(when(x.nextRun))}">${ICON.clock} ${esc(soon(x.nextRun))}</span>`
      : `<span class="muted">${ICON.paused} paused</span>`;
    return `<tr class="timer ${x.missed ? 'late' : ''}" data-schedule="${x.id}">
      <td class="id">${esc(x.id)}</td>
      <td class="title"><span class="t-what" title="${esc(doesWhat(x))}">${x.what === 'tell' ? ICON.tell : ICON.ticket}</span>${esc(x.title)} <span class="muted small">${esc(x.label)}</span></td>
      <td class="status"><span class="t-acts"><button class="run-now" data-act="run-schedule" data-id="${x.id}" title="Run now">${ICON.play}<span>Run</span></button>${x.missed ? `<button class="run-now quiet" data-act="let-timers" data-ids="${x.id}">${x.when.kind === 'once' ? 'Skip' : 'Next time'}</button>` : ''}</span><span class="t-when">${status}</span></td></tr>`;
  }).join('');
  const more = !all && list.length > late + PREP_SHOWN
    ? `<button class="add-row" data-act="toggle-group" data-id="prep">${opened.has('prep') ? 'Show fewer' : `Show all ${list.length}`}</button>` : '';
  return `<tbody class="prep"><tr class="group"><th colspan="3">Mise en place <span class="muted">· scheduled · ${list.length}</span></th></tr>${rows}
    ${only ? '' : `<tr class="add"><td></td><td colspan="2"><span class="prep-foot"><button class="add-row" data-act="new-schedule">+ New timer<kbd class="k">⇧N</kbd></button>${more}</span></td></tr>`}</tbody>`;
}

// Under the chef's word on missed timers: a button for each one still missed.
// The chef asks with its answers: buttons under its question while it waits;
// once answered, the answer given stays marked.
function choiceActs(x, msgs) {
  const after = msgs.slice(msgs.indexOf(x) + 1);
  const reply = after.find((c) => c.from === 'patron');
  if (reply || after.some((c) => c.from !== 'kitchen')) {
    return `<div class="choices answered">${x.choices.map((c) => `<span class="choice${reply?.text === c ? ' on' : ''}">${esc(c)}</span>`).join('')}</div>`;
  }
  return `<div class="choices">${x.choices.map((c, i) => `<button class="btn small ${i ? '' : 'primary'}" data-act="choose" data-to="${esc(x.with)}" data-text="${esc(c)}">${esc(c)}</button>`).join('')}</div>`;
}

function timerActs(m) {
  const last = K.state.chat.findLast((c) => c.timers);
  if (last && last !== m && last.at !== m.at) return '';
  const left = m.timers.map((id) => K.schedules.find((x) => x.id === id)).filter((x) => x?.missed);
  if (!left.length) return '<div class="msg-acts done">Handled.</div>';
  // One line each, the patron's choice: run it now, or let it wait for its next
  // time (a one-off has none: skip it).
  return `<div class="msg-acts">${left.map((x) => `<div class="ma-row"><span class="ma-name">${x.what === 'tell' ? ICON.tell : ICON.ticket} ${esc(x.title)}</span>
    <button class="btn small primary" data-act="run-timers" data-ids="${x.id}">${ICON.play} Run now</button>
    <button class="btn small ghost" data-act="let-timers" data-ids="${x.id}">${x.when.kind === 'once' ? 'Skip' : 'Next time'}</button></div>`).join('')}</div>`;
}


// The line as rows: every station in line order, always, empty or not. The
// rail is in firing order and can be dragged; the stove and tasting say how
// many places are free.
// The end of the line, Done, shows its newest few, and ten more at a time.
const SHOWN = 5;
const MORE = 10;
const opened = new Set();
const extra = new Map(); // a group's id -> how many more than SHOWN are on show
const GROUPS = () => K.stations;

// Finishing actions: why queued tickets wait. An agent in review holds its
// place, so a pass full of reviews stops new starts; the line says so.
function waitWhy(queued) {
  const { parallel, burners } = K.kitchen;
  if (!queued || burners < parallel) return '';
  const review = K.state.tasks.filter((t) => t.station === 'tasting' && t.agent).length;
  const all = parallel === 1 ? 'the one agent' : `all ${parallel} agents`;
  if (!review) return `${all} at work`;
  return `${review === parallel ? all : `${review} of ${parallel} agents`} wait${review === 1 && parallel === 1 ? 's' : ''} for your review: finish one to start the next`;
}

// only: the ids to show (the "needs you" filter); groups with none of them are left out.
function listHtml(only = null) {
  const prep = showOnly === 'scheduled' ? prepHtml(false, true) : showOnly === 'needs' ? (K.schedules.some((x) => x.missed) ? prepHtml(true) : '') : showOnly ? '' : only && !K.schedules.some((x) => x.missed) ? '' : prepHtml(!!only);
  return `<table class="lines"><colgroup><col class="c-id"><col><col class="c-status"></colgroup>${prep}${showOnly === 'scheduled' ? '' : GROUPS().map((st) => {
    let here = K.state.tasks.filter((t) => t.station === st.id);
    if (only) { here = here.filter((t) => only.has(t.id)); if (!here.length) return ''; }
    if (st.id === 'tickets') here.sort((a, b) => a.order - b.order);
    const total = here.length;
    const ended = st.id === 'served';
    if (ended) {
      const at = (t) => Date.parse(t.servedAt || t.movedAt);
      here.sort((a, b) => at(b) - at(a));
      here = here.slice(0, SHOWN + (extra.get(st.id) || 0));
    }
    const count = `${total}`;
    const rows = here.map((t) => {
      const s = statusOf(t);
      return `<tr class="${t.needs ? 'needs' : ''} ${t.id === route.id ? 'on' : ''}" data-open="${t.id}" ${st.id === 'tickets' ? `draggable="true" data-drag="${t.id}"` : ''}>
        <td class="id">${esc(t.id)}</td><td class="title"><span class="tl"><span class="tt" title="${esc(t.title)}">${esc(t.title)}</span>${t.grade && t.grade !== 'simple' ? `<span class="pill grade-${t.grade}">${t.grade}</span>` : ''}${t.rounds ? `<span class="muted small">round ${t.rounds + 1}</span>` : ''}</span>${st.id === 'stove' && t.callback?.round === t.rounds ? `<span class="row-cb">${esc(t.callback.text)}</span>` : ''}</td>
        <td class="status"><i class="dot ${s.dot}"></i> ${esc(s.text)}</td></tr>`;
    }).join('');
    const empty = !here.length && st.id !== 'tickets' ? '<tr class="none"><td></td><td colspan="2">nothing here</td></tr>' : '';
    const add = st.id === 'tickets' && !only ? '<tr class="add"><td></td><td colspan="2"><button class="add-row" data-act="new-ticket">+ New order ticket<kbd class="k">N</kbd></button></td></tr>' : '';
    const more = ended && (!only || showOnly === 'done') && total > SHOWN
      ? `<tr class="add"><td></td><td colspan="2">${here.length < total ? `<button class="add-row" data-act="more-group" data-id="${st.id}" data-n="${here.length - SHOWN + MORE}">Show ${Math.min(MORE, total - here.length)} more <span class="muted">· ${total - here.length} left</span></button>` : ''}${here.length > SHOWN ? `${here.length < total ? ' · ' : ''}<button class="add-row" data-act="more-group" data-id="${st.id}" data-n="0">Show fewer</button>` : ''}</td></tr>` : '';
    return `<tbody class="${st.id === 'tickets' ? 'tickets' : ''}"><tr class="group"><th colspan="3">${esc(st.name)} <span class="muted">${[st.id === 'tickets' ? waitWhy(total) : st.who, count].filter(Boolean).map((x) => ` · ${esc(x)}`).join('')}</span></th></tr>${rows}${empty}${add}${more}</tbody>`;
  }).join('')}</table>`;
}

// Filtered to what needs the patron, a ticket dealt with (done) makes
// way for the next one in the list (or the one before, if it was last); null
// when none is left. Undefined when not filtering, or the ticket is not open.
function nextNeed(id) {
  if (!needsOnly || route.view !== 'kitchen' || route.id !== id) return undefined;
  const ids = asks().map((a) => a.t.id);
  const i = ids.indexOf(id);
  return (i < 0 ? ids[0] : ids[i + 1] || ids[i - 1]) || null;
}

// At the pass with no ticket open, one that newly needs the patron opens by
// itself (0 → 1 most of all). An open ticket is never taken away.
let needSeen = null;
function autoOpen() {
  const ids = asks().map((a) => a.t.id);
  const fresh = needSeen ? ids.filter((id) => !needSeen.has(id)) : [];
  needSeen = new Set(ids);
  if (route.view !== 'kitchen' || !needsOnly || route.id || !fresh.length || onePane.matches) return;
  route = { view: 'kitchen', id: fresh[0] };
  history.replaceState(null, '', `#/needs/${fresh[0]}`);
}

// The pass, as an inbox: oldest first, each with why it waits. Missed timers too
// (they open on the Timers page). Below them, apart, what is being reworked.
function renderPass() {
  const list = asks();
  const again = reworks();
  const missed = K.schedules.filter((x) => x.missed);
  $('#pass-count').textContent = list.length + missed.length ? `${list.length + missed.length} waiting` : '';
  $('#pass-list').innerHTML = list.map((a) => `<div class="li k-${a.kind} ${a.t.id === route.id ? 'on' : ''}" data-open="${a.t.id}">
      <span class="txt"><span class="top"><span class="name">${esc(a.t.title)}</span><span class="when">${esc(ago(a.at))}</span></span>
        <span class="kind">${esc(kindLabel(a))}</span><span class="preview">${esc(askLine(a))}</span></span></div>`).join('')
    + missed.map((x) => `<div class="li k-idle" data-schedule="${x.id}"><span class="txt"><span class="top"><span class="name">${esc(x.title)}</span></span>
        <span class="kind">Missed timer</span><span class="preview">${esc(missedLine(x))}</span></span></div>`).join('')
    || '<div class="empty" style="padding:6px 18px">Nothing waits for you.</div>';
  if (again.length) $('#pass-list').innerHTML += `<h3 class="list-group">Being reworked</h3>` + again.map((t) => `<div class="li k-rework ${t.id === route.id ? 'on' : ''}" data-open="${t.id}">
      <span class="txt"><span class="top"><span class="name">${esc(t.title)}</span><span class="when">${esc(ago(t.movedAt))}</span></span>
        <span class="kind"><i class="dot working"></i> On your feedback</span><span class="preview">${esc(lastWord(t))}</span></span></div>`).join('');
  $('#pass-empty').innerHTML = list.length + missed.length ? '<div class="empty-pane">Pick one on the left.</div>' : UP_TO_DATE;
}

function renderKitchen() {
  const c = (id) => K.state.tasks.filter((t) => t.station === id).length;
  // As the rows say it: an agent on its order, not waiting on the patron.
  const isWorking = (t) => statusOf(t).dot === 'working';
  const working = K.state.tasks.filter(isWorking).length;
  const paused = K.state.tasks.filter((t) => t.agent?.paused).length;
  const missed = K.schedules.filter((x) => x.missed).length;
  const needs = asks().length + missed;
  const scheduled = K.schedules.filter((x) => x.enabled && x.nextRun).length;
  // Each count is a filter: a link to only those, again to show everything.
  const pick = (f, n, words, act = 'show-only', on = showOnly === f) => (n || on || f === 'needs'
    ? `<button class="filter${on ? ' on' : ''}" data-act="${act}" data-f="${f}" title="${on ? 'Show everything' : `Show only ${words}`}"><b>${n}</b> ${words}</button>`
    : `<b>${n}</b> ${words}`);
  const parts = [pick('scheduled', scheduled, 'scheduled'), pick('working', working, 'working'), pick('queued', c('tickets'), 'queued'),
    pick('needs', needs, needs === 1 ? 'needs you' : 'need you'), pick('done', c('served'), 'done')];
  if (paused) parts.push(`<b style="color:var(--tomato)">${paused} paused (usage limit)</b>`);
  $('#summary').innerHTML = parts.join(' · ');
  // Filtered to what needs the patron: with nothing, the quiet "up to date" page.
  const ids = (f) => new Set(K.state.tasks.filter(f).map((t) => t.id));
  const only = needsOnly || showOnly === 'needs' ? new Set(asks().map((a) => a.t.id))
    : showOnly === 'working' ? ids(isWorking)
    : showOnly === 'queued' ? ids((t) => t.station === 'tickets')
    : showOnly === 'done' ? ids((t) => t.station === 'served')
    : showOnly ? new Set() : null;
  const none = showOnly && showOnly !== 'scheduled' && !only.size && !(showOnly === 'needs' && missed);
  // A new kitchen, no ticket yet: where to begin, above the empty line.
  const first = !K.state.tasks.length && !needsOnly && !showOnly
    ? `<div class="first-order"><h2>The kitchen is open. What should it cook first?</h2>
      <p>Write an order in a sentence or two. An agent takes it and brings it back for your review.</p>
      <p><button class="btn primary" data-act="new-ticket">Write the first order<kbd class="k">N</kbd></button>${K.kitchen.chef ? ' <a class="btn" href="#/crew">Or ask the chef</a>' : ''}</p></div>` : '';
  // A filter with nothing in it: said plainly, where the list would be, and the way back.
  const NONE = { needs: 'Nothing needs you right now.', working: 'No agent is working right now.', queued: 'Nothing is queued.', done: 'Nothing is done yet.' };
  if (!dragging) $('#board').innerHTML = none
    ? `<div class="empty-filter">${esc(NONE[showOnly] || `Nothing ${showOnly} right now.`)} <button class="link" data-act="show-only" data-f="${esc(showOnly)}">Show everything</button></div>`
    : first + listHtml(only);
  if (needsOnly) renderPass();
  renderDrawer();
}

// The open ticket, beside the list. The close button is drawn once and kept,
// and the rest is drawn again only when it changed: the panel is refreshed
// every few seconds while an agent cooks, and a click on an element replaced
// between press and release is lost.
let drawn = { head: '', body: '' };
const DRAWER_VIEWS = ['kitchen'];
let titleOpen = null; // the ticket whose long title is shown whole
// "Show all" is there only when the title has more than its two lines.
function fitTitle() {
  const box = $('#detail .head-title'), h = box?.querySelector('h2');
  if (h) box.querySelector('button').hidden = !box.classList.contains('all') && h.scrollHeight <= h.clientHeight + 2;
}
addEventListener('resize', fitTitle);
function renderDrawer() {
  const el = $('#detail');
  const id = DRAWER_VIEWS.includes(route.view) ? route.id : null;
  const t = id && K.state.tasks.find((x) => x.id === id);
  // At the pass the ticket is in the page, beside the list (as a timer is); in the kitchen it slides in.
  const home = needsOnly ? $('#pass-pane') : $('.page');
  if (el.parentElement !== home) { home.append(el); el.classList.toggle('docked', needsOnly); }
  $('#pass-empty').hidden = !!t;
  if (!t) { el.hidden = true; el.dataset.for = ''; mountTerms(); return; }
  if (!el.querySelector('.drawer-close')) {
    el.innerHTML = '<button class="icon drawer-close" data-act="close-detail" title="Close (Esc)" aria-label="Back to the list"><span class="x">✕</span><span class="back">‹ Back</span></button><header></header><div class="body"></div>';
    drawn = { head: '', body: '' };
  }
  const st = statusOf(t);
  // The tabs are part of the header: they stay in reach as the ticket scrolls.
  const { nav, body } = fullHtml(t, details.get(t.id));
  // Where it stands and what can be done are a line of their own, with the close button:
  // a title, however long, is under them, two lines of it until it is opened.
  const all = titleOpen === t.id;
  const head = `<span class="head-status muted small"><i class="dot ${st.dot}"></i> ${esc(st.text)} · <span class="id-plain">${esc(t.id)}</span></span>${headActs(t)}
      <div class="head-title${all ? ' all' : ''}"><h2>${esc(t.title)}</h2><button class="link" data-act="whole-title" data-id="${t.id}" aria-expanded="${all}" hidden>${all ? 'Show less' : 'Show all'}</button></div>${nav}`;
  const bodyEl = el.querySelector('.body');
  if (el.dataset.for !== id) { drawn = { head: '', body: '' }; bodyEl.innerHTML = ''; }
  if (head !== drawn.head) el.querySelector('header').innerHTML = drawn.head = head;
  if (body !== drawn.body) { keepInputs(bodyEl, body); drawn.body = body; }
  if (el.dataset.for !== id) bodyEl.scrollTop = 0;
  el.dataset.for = id;
  el.hidden = false;
  fitTitle();
  if (!details.has(id)) fetchDetail(id).then(() => route.id === id && renderDrawer());
}

function render() {
  if (!K) return;
  queueMicrotask(settlePop);
  const shown = route.view === 'kitchen' && needsOnly ? 'pass' : route.view;
  for (const v of ['crew', 'kitchen', 'pass', 'settings']) $(`#view-${v}`).hidden = shown !== v;
  renderNav();
  if (route.view === 'crew') renderCrew();
  if (route.view === 'settings') renderSettings();
  autoOpen();
  if (route.view === 'kitchen') renderKitchen();
  else $('#detail').hidden = true;
  if (openFirst && route.view === 'kitchen') {
    openFirst = false;
    const first = needsOnly && !route.id && !onePane.matches && asks()[0]?.t.id;
    if (first) { route = { view: 'kitchen', id: first }; history.replaceState(null, '', `#/needs/${first}`); renderKitchen(); }
  }
  mountTerms();
  if (timerToOpen !== null) { const id = timerToOpen; timerToOpen = null; history.replaceState(null, '', '#/kitchen'); openTimer(id === 'new' ? null : id); }

  // After the draw: the notification announces what is now on screen.
  const count = asks().length + unread('chef');
  if (lastCount !== null && count > lastCount && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    new Notification('Le Petit Four', { body: 'Something is waiting for you.', silent: true });
  }
  lastCount = count;
  // Installed as an app: "needs you" on its icon (the taskbar, the Dock), the
  // same number as the board's summary. None: no badge.
  const needs = asks().length + K.schedules.filter((x) => x.missed).length;
  if (needs !== lastBadge && navigator.setAppBadge) {
    (needs ? navigator.setAppBadge(needs) : navigator.clearAppBadge()).catch(() => {});
    lastBadge = needs;
  }
}

// The open ticket's diff and live screen are fetched again every few seconds.
setInterval(async () => {
  if (document.hidden || !K) return;
  const id = DRAWER_VIEWS.includes(route.view) ? route.id : null;
  if (!id) return;
  await fetchDetail(id);
  if (DRAWER_VIEWS.includes(route.view)) renderDrawer();
  settlePop();
  mountTerms();
}, 4000);

// --- a live terminal: attached to the agent's herdr pane --------------------------------
//
// Like a second tmux client: the server runs `herdr agent attach` for each open
// terminal; Ghostty's terminal (WebAssembly) draws the bytes, and sends back the
// keys, clicks and the size the browser gives it. Closing it detaches.

const termSlot = (who) => `<div class="term-slot" data-term="${esc(who)}"></div>`;
const terms = new Map(); // who (ticket id or "chef") -> its live terminal
let ghostty = null;
const loadGhostty = () => (ghostty ||= import('/vendor/ghostty/ghostty-web.js'));
// A board tab in the background lets its terminals go; back in front, it takes them again.
document.addEventListener('visibilitychange', () => mountTerms());

// Put every live terminal in its place after a draw; close those no longer shown.
// A slot in a hidden panel or view (a closed ticket, another page) is not shown.
function mountTerms() {
  const shown = new Set();
  for (const slot of document.querySelectorAll('.term-slot[data-term]')) {
    if (slot.closest('[hidden]') || document.hidden) continue;
    const who = slot.dataset.term;
    shown.add(who);
    const t = terms.get(who) || openTerm(who);
    if (t.el.parentElement !== slot) {
      slot.replaceChildren(t.el);
      if (t.focused) t.term?.focus();
      t.fit?.fit();
    }
  }
  for (const [who, t] of terms) if (!shown.has(who)) { t.close(); terms.delete(who); }
}

function openTerm(who) {
  const el = document.createElement('div');
  el.className = 'term';
  el.innerHTML = '<div class="term-bar"><span class="dot"></span><span class="term-title">Terminal</span><span class="term-hint"></span><button class="term-big" title="Full screen">⤢</button></div><div class="term-screen"></div>';
  const t = { who, el, box: el.querySelector('.term-screen'), hint: el.querySelector('.term-hint'), term: null, fit: null, sid: null, focused: false, queue: Promise.resolve(), over: new AbortController() };
  el.addEventListener('focusin', () => { t.focused = true; el.classList.add('on'); });
  el.addEventListener('focusout', () => { t.focused = false; el.classList.remove('on'); });
  el.querySelector('.term-big').addEventListener('click', (e) => {
    e.stopPropagation();
    el.classList.toggle('big');
    e.currentTarget.textContent = el.classList.contains('big') ? '⤡' : '⤢';
    requestAnimationFrame(() => { t.fit?.fit(); t.term?.focus(); });
  });
  // Keys and sizes go in order, one request after the other.
  const post = (body) => { if (t.sid) t.queue = t.queue.then(() => fetch(`/api/term/${encodeURIComponent(who)}/${t.sid}`,
    { method: 'POST', headers: { 'content-type': 'application/json', 'x-lpf': '1' }, body: JSON.stringify(body) }).catch(() => {})); };
  const state = (live, hint) => { el.classList.toggle('gone', !live); t.hint.textContent = hint; };
  // A reset alone leaves the old screen's rows drawn: erase them too.
  const wipe = () => { t.term.reset(); t.term.write('\x1b[2J\x1b[H'); };
  const attach = () => {
    t.es?.close();
    if (t.used) t.term.reset(); // a new terminal is empty already
    t.used = true;
    state(true, 'attaching…');
    t.es = new EventSource(`/api/term/${encodeURIComponent(who)}?cols=${t.term.cols}&rows=${t.term.rows}`);
    t.es.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id) { t.sid = m.id; state(true, 'attached'); post({ cols: t.term.cols, rows: t.term.rows }); }
      if (m.data) t.term.write(tame(t, m.data));
      if (m.again) wipe();
      if ('exit' in m) {
        t.es.close(); t.sid = null;
        // herdr's own words for it ("server shut down") alarm for nothing: say what it is.
        if (m.reason) { wipe(); t.term.write(m.taken ? 'This terminal is open in another window.\r\nClick to take it back.' : `herdr ended this connection: ${m.reason}.\r\nClick to attach again.`); }
        state(false, m.error || (m.taken ? 'open in another window · click to take it back' : 'detached · click to attach again'));
      }
    };
    t.es.onerror = () => { t.es.close(); t.sid = null; state(false, 'detached · click to attach again'); };
  };
  el.addEventListener('mousedown', () => { if (!t.sid && t.term && !t.closed) attach(); });
  loadGhostty().then(async (G) => {
    const engine = await loadEngine(G);
    if (t.closed) return;
    t.term = new G.Terminal({ ghostty: engine, fontSize: 13, fontFamily: getComputedStyle(document.body).getPropertyValue('--mono').trim() || 'monospace',
      cursorBlink: false, cursorStyle: 'bar', scrollback: 2000, theme: TERM_THEME });
    t.fit = new G.FitAddon();
    t.term.loadAddon(t.fit);
    t.term.open(t.box);
    speedUp(t.term);
    t.fit.fit();
    t.fit.observeResize();
    t.term.onData((data) => post({ data }));
    // The mouse goes to the agent, as in any terminal: herdr asks for it, and
    // the agent scrolls on the wheel (Claude Code keeps its history itself:
    // there are no lines above the screen to scroll to) and takes clicks and
    // drags. Shift held, a drag selects text here instead. The library would
    // turn the wheel into arrow keys (the prompt history) and drop the clicks.
    const cell = (e) => {
      const r = t.box.querySelector('canvas')?.getBoundingClientRect();
      return r ? cellAt(r, e.clientX, e.clientY, t.term.cols, t.term.rows) : null;
    };
    const mods = mouseMods;
    const sgr = (b, c, up = false) => post({ data: sgrMouse(b, c, up) });
    const mouse = () => t.sid && t.term.hasMouseTracking();
    let wheel = 0;
    t.term.attachCustomWheelEventHandler((e) => {
      if (!mouse()) return t.term.wasmTerm?.isAlternateScreen?.() ?? false;
      const c = cell(e);
      if (!c) return true;
      const w = wheelSteps(wheel, e.deltaY, e.deltaMode);
      wheel = w.acc;
      if (w.n) post({ data: wheelCodes(w.n, mods(e), c) });
      return true;
    });
    let held = -1, last = '';
    t.box.addEventListener('mousedown', (e) => {
      if (!mouse() || e.shiftKey || e.button > 2) return;
      const c = cell(e);
      if (!c) return;
      e.preventDefault(); e.stopPropagation();
      t.term.focus();
      held = e.button; last = c.join();
      sgr(held + mods(e), c);
    }, true);
    window.addEventListener('mousemove', (e) => {
      if (held < 0 || t.closed) return;
      const c = cell(e);
      if (!c || c.join() === last) return;
      last = c.join();
      sgr(32 + held + mods(e), c);
    }, { signal: t.over.signal });
    window.addEventListener('mouseup', (e) => {
      if (held < 0 || t.closed) return;
      const c = cell(e) || last.split(',').map(Number);
      sgr(held + mods(e), c, true);
      held = -1;
    }, { signal: t.over.signal });
    t.term.onResize(({ cols, rows }) => post({ cols, rows }));
    attach();
  }).catch((e) => { t.box.textContent = `The terminal could not load: ${e.message}`; });
  t.close = () => {
    t.closed = true; t.es?.close(); t.fit?.dispose(); t.term?.dispose();
    // What still listens on the page would keep the closed terminal in memory: ours, and one the library leaves behind.
    t.over.abort();
    if (t.term) document.removeEventListener('mouseup', t.term.handleMouseUp);
  };
  terms.set(who, t);
  return t;
}

// --- the composer ------------------------------------------------------------------------

function renderAttachments() {
  $('#attachments').innerHTML = pending.map((f, i) => `<span class="chip">${esc(f.name)}<button type="button" data-rm="${i}">✕</button></span>`).join('');
}

async function addFiles(files) {
  for (const file of files) {
    const res = await fetch(`/api/files?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'x-lpf': '1' }, body: file });
    if (res.ok) pending.push(await res.json()); else toast(`Could not attach ${file.name}`);
  }
  renderAttachments();
}

async function send() {
  const text = $('#msg').value.trim();
  if (!text && !pending.length) return;
  const files = pending;
  $('#msg').value = ''; pending = []; renderAttachments();
  try { await post('/api/crew/say', { to: route.id || 'chef', text: text || '(see the attached files)', files }); } catch {
    // Not sent (post says why): back in the field, before what was typed since.
    $('#msg').value = [text, $('#msg').value].filter(Boolean).join('\n');
    pending = [...files, ...pending]; renderAttachments();
  }
}

// --- events -----------------------------------------------------------------------------------

document.addEventListener('click', () => { if (!menu.hidden) setTimeout(closeMenu); }, true);
document.addEventListener('click', async (e) => {
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) { e.preventDefault(); tabOf.set(tabBtn.dataset.id, tabBtn.dataset.tab); return go('kitchen', tabBtn.dataset.id); }
  const setFold = (file, shut) => { const id = $('#detail').dataset.for, m = folded.get(id) || new Map(); m.set(file, shut); folded.set(id, m); };
  const fold = e.target.closest('[data-fold]');
  if (fold) { setFold(fold.dataset.fold, !fold.closest('.dfile').classList.contains('shut')); return render(); }
  const act = e.target.closest('[data-act]');
  if (act) {
    e.stopPropagation();
    const id = act.dataset.id, A = act.dataset.act;
    const box = act.closest('.ask-box, .full');
    if (A === 'new-ticket') return openTicket();
    if (A === 'reload') return location.reload();
    if (A === 'fold-all') { // all folded: opens them all
      const all = [...document.querySelectorAll('[data-dfile]')], shut = all.some((x) => !x.classList.contains('shut'));
      folded.set(id, new Map(all.map((x) => [x.dataset.dfile, shut])));
      return render();
    }
    if (A === 'choose') { act.disabled = true; return post('/api/crew/say', { to: act.dataset.to || 'chef', text: act.dataset.text }); }
    if (A === 'needs-filter') { needsOnly = !needsOnly; showOnly = null; return go('kitchen', route.id); }
    if (A === 'show-only') { showOnly = showOnly === act.dataset.f ? null : act.dataset.f; needsOnly = false; return go('kitchen', route.id); }
    if (A === 'all-tickets') { needsOnly = false; return go('kitchen'); }
    if (A === 'follow-up') return followUp(id);
    if (A === 'open') return go('kitchen', id);
    if (A === 'copy-update') { await navigator.clipboard?.writeText(K.kitchen.update?.command || '').catch(() => {}); return toast('Copied the command'); }
    if (A === 'copy-id') { await navigator.clipboard?.writeText(id).catch(() => {}); return toast(`Copied ${id}`); }
    if (A === 'more-group') { +act.dataset.n ? extra.set(id, +act.dataset.n) : extra.delete(id); return render(); }
    if (A === 'toggle-group') { opened.has(id) ? opened.delete(id) : opened.add(id); return render(); }
    if (A === 'cancel-ingredient') return closeIngredient(act.dataset.id);
    if (A === 'delete-ingredient') {
      const i = K.cookbook.ingredients.find((x) => x.id === act.dataset.id);
      if (!confirm(`Delete the ingredient “${i?.name || act.dataset.id}”? Orders that have it are cooked without it. (It stays in the kitchen's git history.)`)) return;
      await post('/api/ingredients/delete', { id: act.dataset.id });
      ingOpen.delete(act.dataset.id);
      K.cookbook.ingredients = K.cookbook.ingredients.filter((x) => x.id !== act.dataset.id);
      const f = document.querySelector(`.ing-edit[data-ing="${CSS.escape(act.dataset.id)}"]`); if (f) delete f.dataset.dirty;
      renderSettings();
      return toast(`${i?.name || 'It'} is gone`);
    }
    if (A === 'default-agent') {
      const f = $('#settings-form').elements, d = K.settings.agentDefaults;
      f['agent-args'].value = d.args; f['agent-usage'].value = d.usageLimit;
      return toast('Defaults put back: Save to keep them.');
    }
    if (A === 'whole-title') { titleOpen = titleOpen === id ? null : id; return renderDrawer(); }
    if (A === 'new-schedule') return openTimer();
    if (A === 'run-schedule') { const s = await post('/api/schedules/run', { id }); return toast(`${s.title}: ${s.lastResult}`); }
    if (A === 'run-timers') { const ids = act.dataset.ids.split(','); for (const x of ids) await post('/api/schedules/run', { id: x }); return toast(ids.length > 1 ? `Ran ${ids.length} timers` : 'Ran it'); }
    if (A === 'let-timers') { for (const x of act.dataset.ids.split(',')) await post('/api/schedules/seen', { id: x }); return toast('It waits for its next time'); }
    if (A === 'seen-schedule') { await post('/api/schedules/seen', { id }); $('#timer-missed').hidden = true; return; }
    if (A === 'delete-schedule') { if (confirm('Delete this timer?')) { await post('/api/schedules/delete', { id }); $('#new-ticket').close(); toast('Timer deleted'); } return; }
    if (A === 'close-detail') return go(route.view);
    act.disabled = true;
    try {
      if (A === 'send-review') {
        const list = comments(id);
        const note = (reviewNote.get(id) || '').trim();
        if (!list.length && !note) { $(`[data-review-note="${id}"]`)?.focus(); return; }
        await post(`/api/tasks/${id}/feedback`, { words: reviewText(list, reviewNote.get(id) || '', id) });
        // Only what was sent goes: what was written while it was on its way stays.
        if ((reviewNote.get(id) || '').trim() === note) reviewNote.delete(id);
        const sent = list.map((c) => JSON.stringify(c));
        saveComments(id, comments(id).filter((c) => { const i = sent.indexOf(JSON.stringify(c)); if (i >= 0) sent.splice(i, 1); return i < 0; }));
        return toast(list.length ? `Sent ${list.length} comment${list.length > 1 ? 's' : ''} to the agent.` : 'Told the agent.');
      }
      if (A === 'feedback') {
        const ta = act.closest('.feedback').querySelector('textarea');
        const was = K.state.tasks.find((x) => x.id === id)?.station;
        // At tasting, feedback goes through the chef: it sends the order back, or follows up.
        if (was === 'tasting') {
          if (!ta.value.trim()) return toast('Say what to tell the chef.');
          await post('/api/crew/say', { to: 'chef', text: `#${id} ${ta.value.trim()}` });
          ta.value = '';
          return toast('Told the chef. The answer is in Chef.');
        }
        await post(`/api/tasks/${id}/feedback`, { words: ta.value });
        ta.value = '';
        toast(was === 'stove' ? 'Told the agent.' : 'Added to the order.');
      }
      if (A === 'reply') { await post(`/api/tasks/${id}/reply`, { words: box.querySelector('textarea').value }); toast('Sent to the agent.'); }
      if (A === 'served') {
        const after = nextNeed(id);
        await post(`/api/tasks/${id}/served`); localStorage.removeItem(`lpf-review-${id}`); toast(`${id} is done`);
        if (after !== undefined) go('kitchen', after);
      }
      if (A === 'restart') { const r = await post(`/api/tasks/${id}/restart`); toast({ retry: `Trying ${id} again`, resume: `${id} carries on`, new: `A new agent takes ${id}` }[r.did] || 'Restarted'); }
    } finally { act.disabled = false; render(); }
    return;
  }
  const sc = e.target.closest('[data-schedule]');
  if (sc && !e.target.closest('[data-act]')) return openTimer(sc.dataset.schedule);
  const open = e.target.closest('[data-open]');
  if (open && !e.target.closest('a')) return go(DRAWER_VIEWS.includes(route.view) ? route.view : 'kitchen', open.dataset.open);
  // A click beside the open ticket closes it.
  if (DRAWER_VIEWS.includes(route.view) && route.id && !e.target.closest('#detail, dialog, .toast') && e.target.closest('.page')) return go(route.view);
  const rm = e.target.closest('[data-rm]');
  if (rm) { pending.splice(Number(rm.dataset.rm), 1); renderAttachments(); }
});

// --- a ticket's menu: right-click a row, as in Linear; F follows up on the row under the mouse --

const menu = document.createElement('div');
menu.className = 'row-menu'; menu.hidden = true;
document.body.append(menu);
let hoverId = null;
document.addEventListener('mouseover', (e) => { hoverId = e.target.closest?.('tr[data-open]')?.dataset.open || null; });
document.addEventListener('contextmenu', (e) => {
  const row = e.target.closest('tr[data-open]');
  if (!row) return;
  e.preventDefault();
  const t = K.state.tasks.find((x) => x.id === row.dataset.open);
  const item = (act, label, key = '') => `<button data-act="${act}" data-id="${t.id}"><span>${label}</span><kbd>${key}</kbd></button>`;
  menu.innerHTML = [
    item('open', 'Open', '↵'),
    t.station !== 'tickets' ? item('follow-up', 'Follow up', 'F') : '',
    t.station !== 'served' ? item('served', 'Done') : '',
    '<hr>', item('copy-id', `Copy ${t.id}`),
  ].join('');
  showMenu(e.clientX, e.clientY);
});
function showMenu(x, y) {
  menu.hidden = false;
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8))}px`;
}
const closeMenu = () => { menu.hidden = true; };
addEventListener('scroll', closeMenu, true);
addEventListener('blur', closeMenu);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !menu.hidden) { e.stopImmediatePropagation(); return closeMenu(); }
  if (e.target.closest('input, textarea, select, .term') || document.querySelector('dialog[open]') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'f' || e.key === 'F') {
    const id = (route.view === 'kitchen' && hoverId) || route.id;
    const t = id && K.state.tasks.find((x) => x.id === id);
    if (t && t.station !== 'tickets') { e.preventDefault(); e.stopImmediatePropagation(); followUp(t.id); }
  }
}, true);

// --- commenting ---------------------------------------------------------------------------
//
// One small box, outside the redrawn pages so a redraw never loses what is typed:
// it opens at a diff line (its +), at text selected in the card, or at a picture.

const pop = document.createElement('div');
pop.className = 'comment-pop'; pop.hidden = true;
pop.innerHTML = `<div class="what muted small"></div><textarea rows="3" placeholder="Your comment (Markdown is fine). ${MOD}↵ adds it."></textarea>
  <div class="row end"><a class="open-pic small" target="_blank" rel="noopener" hidden>Open the picture</a><button class="btn small ghost" data-pop="cancel">Cancel</button><button class="btn small primary" data-pop="add">Add comment</button></div>`;
document.body.append(pop);
let popFor = null; // { id, comment, index? }
const selBtn = document.createElement('button');
selBtn.className = 'btn small sel-comment'; selBtn.textContent = 'Comment'; selBtn.hidden = true;
document.body.append(selBtn);

// Under its line, pushing the code down, not over it. Its line gone meanwhile: at
// the top of its file. No diff on screen any more: what is written is kept as a comment.
function placePop() {
  const { comment: c, index } = popFor;
  for (const x of document.querySelectorAll('.ln.on, .rc.editing')) x.classList.remove('on', 'editing');
  const card = index === undefined ? null : document.querySelector(`.diff [data-edit-comment="${index}"]`);
  const file = document.querySelector(`.diff [data-dfile="${CSS.escape(c.file)}"]`);
  if (!file) return; // settlePop keeps it
  const same = [...file.querySelectorAll(`.ln[data-side="${c.side}"]`)].filter((x) => x.querySelector('.code').textContent === c.code);
  const ln = same.find((x) => Number(x.dataset.line) === c.line) || (same.length === 1 ? same[0] : null);
  pop.classList.add('inline');
  ln?.classList.add('on');
  if (card) { card.classList.add('editing'); card.after(pop); } else if (ln) ln.after(pop); else file.querySelector('.dbody').prepend(pop);
}
function openPop(at, id, comment, index) {
  popFor = { id, comment, index };
  if (comment.file) {
    pop.hidden = false; pop.style.left = pop.style.top = '';
    pop.querySelector('.open-pic').hidden = true;
    pop.querySelector('[data-pop=add]').textContent = index === undefined ? 'Add comment' : 'Save';
    const ta = pop.querySelector('textarea');
    ta.value = comment.text || '';
    placePop();
    ta.focus({ preventScroll: true });
    return pop.scrollIntoView({ block: 'nearest' });
  }
  document.body.append(pop); pop.classList.remove('inline');
  const r = at.getBoundingClientRect ? at.getBoundingClientRect() : at; // an element, or a rectangle
  pop.hidden = false;
  pop.querySelector('.what').textContent = comment.file ? `${comment.file}:${comment.line}` : comment.picture ? `The picture ${comment.picture}` : `“${comment.quote.slice(0, 120)}${comment.quote.length > 120 ? '…' : ''}”`;
  const pic = pop.querySelector('.open-pic');
  pic.hidden = !comment.picture;
  if (comment.picture) pic.href = `/api/tasks/${id}/tasting/${encodeURIComponent(comment.picture)}`;
  pop.querySelector('[data-pop=add]').textContent = index === undefined ? 'Add comment' : 'Save';
  const ta = pop.querySelector('textarea');
  ta.value = comment.text || '';
  // Placed last: its height is known only with its words in.
  pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`;
  pop.style.top = `${r.bottom + 6 + pop.offsetHeight > innerHeight ? Math.max(8, r.top - pop.offsetHeight - 6) : r.bottom + 6}px`;
  ta.focus();
}
function closePop() {
  pop.hidden = true; popFor = null;
  for (const x of document.querySelectorAll('.ln.on, .rc.editing')) x.classList.remove('on', 'editing');
}
function addFromPop() {
  const text = pop.querySelector('textarea').value.trim();
  if (!popFor) return;
  const list = comments(popFor.id);
  if (popFor.index !== undefined) { if (text) list[popFor.index].text = text; else list.splice(popFor.index, 1); } else if (text) list.push({ ...popFor.comment, text });
  const { id } = popFor;
  closePop(); // first: the redraw must not place it again
  saveComments(id, list);
}
// Elsewhere is clicked: an empty box closes, and words are never thrown away.
const popHasWords = () => !!popFor && pop.querySelector('textarea').value.trim() !== (popFor.comment.text || '').trim();
// The box is needed elsewhere, or its comments are sent: what is written in it becomes a comment first.
const keepPop = () => (popHasWords() && pop.querySelector('textarea').value.trim() ? addFromPop() : closePop());
pop.addEventListener('click', (e) => { const b = e.target.closest('[data-pop]'); if (b) (b.dataset.pop === 'add' ? addFromPop() : closePop()); });
pop.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); addFromPop(); }
  if (e.key === 'Escape') { e.preventDefault(); popHasWords() ? pop.querySelector('textarea').blur() : closePop(); } // as in every field: the text stays
});
// Its diff is gone from the screen (another ticket or tab, its file folded): what was written is kept.
function settlePop() { if (popFor?.comment.file && !(pop.offsetParent && pop.closest('.diff'))) keepPop(); }
const reviewIdOf = (el) => el.closest('.dish.reviewing')?.dataset.id || el.closest('#detail')?.dataset.for;

// The line's +, a picture, or a comment to change.
document.addEventListener('click', (e) => {
  // The + or the line's number; by touch, the whole line (a + that shows on hover never shows).
  const plus = e.target.closest(touch.matches ? '.diff.review .ln' : '.diff.review .ln :is(.cmt, .no)');
  if (plus && getSelection().isCollapsed) {
    let ln = plus.closest('.ln'); const id = reviewIdOf(ln);
    if (ln.classList.contains('on')) return pop.querySelector('textarea').focus(); // already writing here
    if (popHasWords()) { // still writing on another line: that comment is added, as it is
      const { file, line, side } = ln.dataset;
      keepPop();
      ln = document.querySelector(`.ln[data-file="${CSS.escape(file)}"][data-line="${line}"][data-side="${side}"]`);
      if (!ln) return;
    }
    return openPop(ln, id, { file: ln.dataset.file, line: Number(ln.dataset.line), side: ln.dataset.side, code: ln.querySelector('.code')?.textContent ?? '' });
  }
  if (!pop.contains(e.target) && e.target.closest('.dish.reviewing img, [data-rm-comment], [data-edit-comment], [data-act=send-review], [data-act=follow-up]')) {
    const at = e.target.closest('[data-edit-comment]')?.dataset.editComment, rm = e.target.closest('[data-rm-comment]');
    const img = e.target.closest('img')?.getAttribute('src');
    if (popHasWords()) {
      keepPop(); // redrawn: what was clicked is another element now, the same comment or picture
      const now = rm ? document.querySelector(`[data-rm-comment="${at}"]`) : at !== undefined ? document.querySelector(`[data-edit-comment="${at}"]`) : img ? [...document.querySelectorAll('.dish.reviewing img')].find((x) => x.getAttribute('src') === img) : null;
      if (now) { e.preventDefault(); e.stopPropagation(); return now.click(); }
    } else if (popFor) closePop();
  }
  const img = e.target.closest('.dish.reviewing img');
  if (img && !e.target.closest('.diagram')) {
    e.preventDefault();
    const file = img.dataset.file || decodeURIComponent(img.getAttribute('src').split('/').pop());
    return openPop(img, reviewIdOf(img), { picture: file });
  }
  const rm = e.target.closest('[data-rm-comment]');
  if (rm) { const id = reviewIdOf(rm), list = comments(id); list.splice(Number(rm.dataset.rmComment), 1); return saveComments(id, list); }
  const ed = e.target.closest('[data-edit-comment]');
  if (ed && !e.target.closest('a')) { const id = reviewIdOf(ed), i = Number(ed.dataset.editComment); return openPop(ed, id, comments(id)[i], i); }
  if (!pop.hidden && !e.target.closest('.comment-pop, .sel-comment') && !popHasWords()) closePop();
}, true);

// Text selected in the card: a Comment button beside it.
let selQuote = null;
document.addEventListener('mouseup', () => setTimeout(() => {
  const s = getSelection(), text = s.toString().trim();
  const card = s.rangeCount && s.anchorNode && (s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement).closest('.dish.reviewing .card');
  if (!text || !card) { selBtn.hidden = true; return; }
  const r = s.getRangeAt(0).getBoundingClientRect();
  selQuote = { id: reviewIdOf(card), quote: text, rect: r };
  selBtn.hidden = false;
  selBtn.style.left = `${Math.min(r.right, innerWidth - 100)}px`;
  selBtn.style.top = `${r.bottom + 4}px`;
}));
selBtn.addEventListener('mousedown', (e) => e.preventDefault());
selBtn.addEventListener('click', () => {
  selBtn.hidden = true;
  if (selQuote) { keepPop(); openPop(selQuote.rect, selQuote.id, { quote: selQuote.quote }); }
  getSelection().removeAllRanges();
});
addEventListener('scroll', () => { selBtn.hidden = true; }, true);


// An order named in a text (order-3fa1c) links to it.
const linkOrders = (html) => html.replace(/\b(order|timer)-[0-9a-f]{5}\b/g, (id, kind) => (kind === 'order'
  ? (K.state.tasks.some((t) => t.id === id) ? `<a href="#/kitchen/${id}">${id}</a>` : id)
  : (K.schedules.some((x) => x.id === id) ? `<a href="#/schedule/${id}">${id}</a>` : id)));

// # names an order, in the new ticket and in the chat with the chef: typing
// # lists the orders worth naming (on the rail, on the stove, at tasting, or
// served in the last week), newest first; a click, Tab or Enter names it.
// In the chat, the timers too.
const MENTION = { '#ticket-form textarea': '#mentions', '#msg': '#msg-mentions' };
const named = (text) => [...new Set(text.match(/\border-[0-9a-f]{5}\b/g) || [])].map((id) => K.state.tasks.find((t) => t.id === id)).filter(Boolean);
function mentionable(q, timers = false) {
  const week = Date.now() - 7 * 86400_000;
  const hit = (x) => !q || `${x.id} ${x.title}`.toLowerCase().includes(q);
  const orders = K.state.tasks.filter((t) => (t.station !== 'served' || Date.parse(t.servedAt || t.movedAt) > week) && hit(t))
    .sort((a, b) => Date.parse(b.movedAt) - Date.parse(a.movedAt))
    .map((t) => ({ id: t.id, title: t.title, where: K.stations.find((s) => s.id === t.station)?.name || '' }));
  const clocks = timers ? K.schedules.filter(hit).map((x) => ({ id: x.id, title: x.title, where: x.label || 'Timer' })) : [];
  // A query that reads like a timer puts the timers first.
  return (/^t/.test(q) ? [...clocks, ...orders] : [...orders, ...clocks]).slice(0, 7);
}
function showMentions(ta) {
  const box = $(MENTION[Object.keys(MENTION).find((sel) => ta.matches(sel))]);
  const at = /(?:^|\s)#([\w-]*)$/.exec(ta.value.slice(0, ta.selectionStart));
  const pick = at ? mentionable(at[1].toLowerCase(), ta.matches('#msg')) : [];
  const follows = ta.matches('#ticket-form textarea') ? named(ta.value) : [];
  box.innerHTML = pick.length ? `<div class="pick">${pick.map((t) => `<button type="button" data-mention="${t.id}"><b>${t.id}</b> ${esc(t.title)} <span class="muted">${esc(t.where)}</span></button>`).join('')}</div>` : '';
  // The ticket's follow-up line has a place of its own, always there: nothing below it moves.
  if (ta.matches('#ticket-form textarea')) {
    $('#follows').innerHTML = follows.length
      ? `Follows up on ${follows.map((t) => `<b>${t.id}</b> ${esc(t.title)}${t.worktree?.branch ? ' (starts from its branch)' : ''}`).join(', ')}`
      : 'Type # to follow up on an order.';
  }
}
function nameOrder(ta, id) {
  const end = ta.selectionStart, start = ta.value.slice(0, end).lastIndexOf('#');
  ta.value = `${ta.value.slice(0, start)}#${id} ${ta.value.slice(end)}`;
  ta.focus(); ta.selectionStart = ta.selectionEnd = start + id.length + 2;
  showMentions(ta);
}
const mentionField = (el) => el?.matches?.(Object.keys(MENTION).join(', ')) && el;
document.addEventListener('input', (e) => { if (mentionField(e.target)) showMentions(e.target); });
// What goes with the review comments: kept while the diff is drawn again.
document.addEventListener('input', (e) => { const id = e.target.dataset?.reviewNote; if (id) reviewNote.set(id, e.target.value); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || !e.target.dataset?.reviewNote) return;
  e.preventDefault();
  e.target.closest('.review-send').querySelector('button').click();
});
// A file marked viewed folds away; changed again, it is unviewed by itself (its key is its size).
document.addEventListener('change', (e) => {
  const file = e.target.dataset?.viewed;
  if (file === undefined) return;
  const id = $('#detail').dataset.for, v = viewedOf(id);
  if (e.target.checked) v[file] = e.target.dataset.key; else delete v[file];
  localStorage.setItem(`lpf-viewed-${id}`, JSON.stringify(v));
  folded.get(id)?.delete(file);
  render();
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-mention]');
  if (b) nameOrder($(Object.keys(MENTION).find((sel) => $(MENTION[sel]).contains(b))), b.dataset.mention);
});
// With the list open, Tab or Enter names the first order, Escape closes it; before the composer's Enter sends.
document.addEventListener('keydown', (e) => {
  const ta = mentionField(e.target);
  const first = ta && $(MENTION[Object.keys(MENTION).find((sel) => ta.matches(sel))]).querySelector('[data-mention]');
  if (!first) return;
  if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); e.stopImmediatePropagation(); nameOrder(ta, first.dataset.mention); }
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); first.closest('.mentions').innerHTML = ''; }
}, true);

// An order or timer named in a chat message links to it.
const linkNamed = (text) => String(text ?? '').replace(/#?\b((order|timer)-[0-9a-f]{5})\b/g, (m, id, kind) => (kind === 'order'
  ? (K.state.tasks.some((t) => t.id === id) ? `[#${id}](#/kitchen/${id})` : m)
  : (K.schedules.some((x) => x.id === id) ? `[#${id}](#/schedule/${id})` : m)));

let followFrom = null; // the order whose review comments the open new ticket carries
// A dialog closes on a click outside it, on its backdrop: one that starts and
// ends there (a selection dragged out of the text does not close it).
let downOn = null;
document.addEventListener('pointerdown', (e) => { downOn = e.target; }, true);
document.addEventListener('click', (e) => {
  const d = e.target;
  if (!(d instanceof HTMLDialogElement) || !d.open || downOn !== d) return;
  const r = d.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) { if (d.id !== 'new-ticket' || !keepsForm()) d.close('cancel'); }
});

// A picture in a report opens large, over everything; a click or Esc closes it.
document.addEventListener('click', (e) => {
  const img = e.target.closest?.('.dish img');
  if (img) {
    e.preventDefault();
    const z = $('#zoom');
    z.querySelector('img').src = img.currentSrc || img.src;
    z.querySelector('img').alt = img.alt;
    return z.showModal();
  }
  if (e.target.closest?.('#zoom')) $('#zoom').close();
});

// A new ticket, on one page: what, which model, the ingredients. It starts
// empty every time: nothing left from one cancelled before. A timer is the same
// form, with when it runs and what it does: a ticket, or a word to the chef.
const wiz = $('#ticket-form');
const wizBody = () => wiz.elements.body.value.trim();
const isTimer = () => wiz.dataset.mode === 'timer';
// Ready: something said, and (for a ticket) a model picked. Not: where it lacks, saying so.
function wizReady() {
  if (!wizBody()) { wiz.elements.body.focus(); toast('Say what should be cooked first'); return false; }
  const ticket = !isTimer() || wiz.elements.what.value === 'ticket';
  if (ticket && !wiz.querySelector('[name=grade]:checked')) { wiz.querySelector('[name=grade]').focus(); toast('Pick a model'); return false; }
  return true;
}
// Most orders are a line or two: the text starts small and grows with what is written.
// It stops where the form would no longer fit the window: the buttons stay in sight. In
// a window too low even for that, the form scrolls above them (.tight). On a phone the
// form is the whole screen, and scrolls always.
const growText = (ta) => {
  const form = $('#new-ticket');
  form.classList.remove('tight');
  ta.style.height = 'auto';
  const want = Math.min(ta.scrollHeight + 2, seenHeight() * 0.45);
  if (!form.open || matchMedia('(max-width: 640px)').matches) { ta.style.height = `${want}px`; return; }
  const { top } = form.getBoundingClientRect(); // it opens a little below the window's top
  const room = seenHeight() - 12 - top - (form.offsetHeight - ta.offsetHeight);
  ta.style.height = `${Math.max(Math.min(want, room), 72)}px`;
  form.classList.toggle('tight', form.offsetHeight > seenHeight() - 12 - top);
  form.style.setProperty('--top', `${top}px`);
};
addEventListener('resize', () => { if ($('#new-ticket').open) growText(wiz.elements.body); });
wiz.elements.body.addEventListener('input', (e) => growText(e.target));
// Only the rows that apply: a timer's when and does; a ticket's model and ingredients
// (not for a word to the chef); of when, only the fields its kind uses.
function syncWiz() {
  const timer = isTimer(), tell = timer && wiz.elements.what.value === 'tell';
  wiz.querySelectorAll('.timer-only').forEach((el) => { if (el.id !== 'timer-missed') el.hidden = !timer; });
  wiz.querySelectorAll('.ticket-only').forEach((el) => (el.hidden = tell));
  const kind = wiz.elements.kind.value;
  wiz.querySelectorAll('[data-kind]').forEach((el) => (el.hidden = !el.dataset.kind.split(' ').includes(kind)));
  wiz.elements.body.placeholder = tell ? 'What to tell the chef: Remind me to …, or a job for the chef.' : "What should be cooked? Roughly where, and how we'll know it's done.";
}
wiz.addEventListener('change', (e) => { if (e.target.matches('[name=kind], [name=what]')) { syncWiz(); growText(wiz.elements.body); } });
// A follow-up takes the review comments along; queued, they are gone from the order.
function followUp(id) {
  keepPop(); // a comment still being written goes along
  const list = comments(id);
  openTicket(`#${id}: ${list.length ? `\n\n${reviewText(list, '', id)}` : ''}`);
  if (list.length) followFrom = id;
}
// What the form held when it opened. Esc or a click beside it does not throw
// away what was written since: Cancel does.
let asOpened = '';
const inForm = () => JSON.stringify(isTimer() ? [...new FormData(wiz)] : wiz.elements.body.value);
function keepsForm() {
  if (inForm() === asOpened) return false;
  toast('Not sent yet. Cancel throws it away.');
  return true;
}
$('#new-ticket').addEventListener('cancel', (e) => { if (e.target === e.currentTarget && keepsForm()) e.preventDefault(); });
function openTicket(prefill = '', mode = 'ticket') {
  followFrom = null;
  wiz.reset();
  wiz.dataset.mode = mode;
  wiz.dataset.id = '';
  $('#form-title').textContent = mode === 'timer' ? 'New timer' : 'New order ticket';
  wiz.querySelector('[data-wiz=ok]').textContent = mode === 'timer' ? 'Set the timer' : 'Queue it';
  wiz.querySelector('.timer-acts').hidden = true;
  $('#timer-missed').hidden = true;
  $('#timer-runs').hidden = true;
  $('#new-ticket').classList.remove('with-runs');
  $('#follows').textContent = '';
  $('#ingredient-pick').innerHTML = K.cookbook.ingredients.map((i) => `<label title="${esc(i.about || '')}"><input type="checkbox" name="ingredient" value="${i.id}"><span>${esc(i.name)}</span></label>`).join('')
    || '<span class="muted small">None in the cookbook yet.</span>';
  wiz.querySelector('.days').innerHTML = DAYS.map(([v, l]) => `<label class="day"><input type="checkbox" name="days" value="${v}"><span>${l.slice(0, 3)}</span></label>`).join('');
  wiz.elements.kind.value = 'weekdays';
  syncWiz();
  $('#new-ticket').showModal();
  for (const k of document.querySelectorAll('[data-mod-key]')) k.textContent = `${MOD}↵`;
  const ta = wiz.elements.body;
  if (prefill) { ta.value = prefill; ta.selectionStart = ta.selectionEnd = prefill.length; }
  growText(ta);
  ta.focus();
  showMentions(ta);
  asOpened = inForm();
}
// A timer's last runs, newest first: the order each one queued (a link), or that it was
// missed. Runs from before the kitchen kept them are known by the orders they queued.
function runsHtml(x) {
  const kept = x.history || [];
  const before = K.state.tasks.filter((t) => t.by === `schedule ${x.id}` && !kept.some((r) => r.order === t.id)).map((t) => ({ at: t.createdAt, order: t.id }));
  const runs = [...kept, ...before].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 5);
  const row = (r) => {
    const t = r.order && K.state.tasks.find((y) => y.id === r.order);
    const at = `<span class="at">${esc(when(r.at))}</span>`;
    if (r.missed) return `<li><i class="dot needs"></i><b class="t-missed">Missed</b>${at}</li>`;
    if (!t) return `<li><i class="dot"></i><b>${esc(r.result || r.order)}</b>${at}</li>`;
    const st = statusOf(t);
    return `<li><a href="#/kitchen/${t.id}" data-run-order><i class="dot ${st.dot}"></i><b class="id-plain">${t.id}</b><span class="st">${esc(st.text)}</span>${at}</a></li>`;
  };
  return `<h3>Last runs</h3>${runs.length ? `<ul>${runs.map(row).join('')}</ul>` : '<p class="muted small">None yet.</p>'}`;
}
// An order in that list opens in the kitchen: the form closes, unless something in it is not saved.
$('#timer-runs').addEventListener('click', (e) => {
  if (!e.target.closest('[data-run-order]') || e.metaKey || e.ctrlKey) return;
  if (keepsForm()) e.preventDefault(); else $('#new-ticket').close();
});
// A timer in the form: a new one, or one to change (and run, or delete: no pausing).
function openTimer(id) {
  const x = id && K.schedules.find((s) => s.id === id);
  openTicket(x?.text || '', 'timer');
  if (!x) return;
  wiz.dataset.id = x.id;
  $('#form-title').textContent = `Timer: ${x.title}`;
  wiz.querySelector('[data-wiz=ok]').textContent = 'Save';
  // One from before ("weekly", one day) opens as "on these days" with that day ticked.
  const w = x.when.kind === 'weekly' ? { ...x.when, kind: 'days', days: [x.when.day || 'mon'] } : x.when;
  const f = wiz.elements;
  f.kind.value = w.kind;
  for (const c of wiz.querySelectorAll('[name=days]')) c.checked = (w.days || []).includes(c.value);
  if (w.every) f.every.value = w.every;
  if (w.time) f.time.value = w.time;
  if (w.at) f.at.value = new Date(new Date(w.at).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  wiz.querySelector(`[name=what][value=${x.what === 'tell' ? 'tell' : 'ticket'}]`).checked = true;
  if (x.grade) wiz.querySelector(`[name=grade][value=${x.grade}]`).checked = true;
  for (const c of wiz.querySelectorAll('[name=ingredient]')) c.checked = (x.ingredients || []).includes(c.value);
  const acts = wiz.querySelector('.timer-acts');
  acts.hidden = false;
  for (const b of acts.querySelectorAll('[data-act]')) b.dataset.id = x.id;
  const m = $('#timer-missed');
  m.hidden = !x.missed;
  if (x.missed) m.innerHTML = `${esc(missedLine(x)).replace(/^m/, 'M')}: the kitchen was closed. <button type="button" class="btn small" data-act="seen-schedule" data-id="${x.id}">Got it</button>`;
  $('#timer-runs').innerHTML = runsHtml(x);
  $('#timer-runs').hidden = false;
  $('#new-ticket').classList.add('with-runs');
  syncWiz();
  growText(f.body);
  asOpened = inForm();
}
// A timer's name: the first line of what it says, plainly (a name changed only when the text is).
const titleOf = (text) => (text.split('\n').find((l) => l.trim()) || '').replace(/^[#>*\-\s]+/, '').replace(/[*_`]/g, '').trim().slice(0, 80);
async function saveTimer() {
  const f = wiz.elements, kind = f.kind.value;
  const x = K.schedules.find((s) => s.id === wiz.dataset.id);
  const text = f.body.value.trim();
  const body = { id: x?.id, title: x && x.text.trim() === text ? x.title : titleOf(text), what: f.what.value, to: 'chef', text,
    grade: wiz.querySelector('[name=grade]:checked')?.value, ingredients: [...wiz.querySelectorAll('[name=ingredient]:checked')].map((c) => c.value),
    when: { kind, time: f.time.value, days: [...wiz.querySelectorAll('[name=days]:checked')].map((c) => c.value), every: f.every.value,
      at: kind === 'once' && f.at.value ? new Date(f.at.value).toISOString() : undefined } };
  const s = await post('/api/schedules', body);
  $('#new-ticket').close();
  toast(s.nextRun ? `Timer set: next ${when(s.nextRun)}` : 'Timer saved');
}
// By keys alone: Tab from choice to choice, Space or Enter picks one, ⌘↵
// (Ctrl+Enter) queues it.
wiz.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    return wizReady() && wiz.requestSubmit(wiz.querySelector('[data-wiz=queue]'));
  }
  if (e.key === 'Enter' && e.target.matches('input[type=checkbox], input[type=radio]')) { e.preventDefault(); e.target.click(); }
});
wiz.addEventListener('submit', async (e) => {
  if (e.submitter?.value !== 'ok') return;
  e.preventDefault(); // closed once the kitchen has it: on a refusal it stays open (post says why)
  if (!wizReady() || wiz.dataset.sending) return;
  wiz.dataset.sending = '1'; // once, however often it is pressed
  try {
    if (isTimer()) return await saveTimer();
    const f = new FormData(wiz);
    const t = await post('/api/tickets', { body: f.get('body'), grade: f.get('grade'), ingredients: f.getAll('ingredient') });
    if (followFrom) { localStorage.removeItem(`lpf-review-${followFrom}`); followFrom = null; render(); }
    $('#new-ticket').close();
    toast(`${t.id} is queued`);
    wiz.reset();
  } catch {} finally { delete wiz.dataset.sending; }
});

$('#resume').addEventListener('click', async () => { const r = await post('/api/resume'); toast(`Resumed ${r.resumed} agent(s).`); });
$('#composer').addEventListener('submit', (e) => { e.preventDefault(); send(); });
$('#msg').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
$('#file').addEventListener('change', (e) => { addFiles([...e.target.files]); e.target.value = ''; });
// Pasting files (a Finder copy, a screenshot) attaches them, rather than pasting their names.
$('#msg').addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) { e.preventDefault(); addFiles(files); }
});
const composer = $('#composer');
composer.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); composer.classList.add('drop'); } });
composer.addEventListener('dragleave', () => composer.classList.remove('drop'));
composer.addEventListener('drop', (e) => { e.preventDefault(); composer.classList.remove('drop'); addFiles([...e.dataTransfer.files]); });

// --- the keys -------------------------------------------------------------------------------
//
// Arranging spaces, perfecting movements: every move within reach, the same key
// in the same place everywhere. Places on the numbers, the list on j/k, what to
// do with a ticket on its first letter, and Esc always takes one step back.
// This table is the one truth: it drives the keys and the sheet (?).

const sel = (q) => document.querySelector(q);
const inDrawer = (q) => sel(`#detail:not([hidden]) ${q}`);
const press = (el) => { if (!el) return false; el.click(); return true; };
// Up and down the list that is on screen: tickets in the kitchen, or timers.
function step(by) {
  if (route.view === 'crew') return false;
  const [attr, view] = ['data-open', 'kitchen'];
  const ids = [...document.querySelectorAll(`.page [${attr}]`)].map((r) => r.getAttribute(attr)).filter((x, i, a) => a.indexOf(x) === i);
  if (!ids.length) return false;
  const i = ids.indexOf(route.id);
  const to = i < 0 ? ids[by > 0 ? 0 : ids.length - 1] : ids[Math.max(0, Math.min(ids.length - 1, i + by))];
  if (to !== route.id) go(view, to);
  document.querySelector(`.page [${attr}="${to}"]`)?.scrollIntoView({ block: 'nearest' });
  return true;
}
function tabStep(by) {
  const tabs = [...document.querySelectorAll('#detail:not([hidden]) .tabs [data-tab]')];
  if (!tabs.length) return false;
  const i = tabs.findIndex((b) => b.classList.contains('on'));
  return press(tabs[(i + by + tabs.length) % tabs.length]);
}
// Into the open ticket's terminal: its tab first, at the pass.
function intoTerm() {
  const id = route.id;
  if (!id) return false;
  if (!terms.get(id) && !press(inDrawer('[data-tab="term"]'))) return false;
  const focus = (n) => { const t = terms.get(id); if (t?.term) return t.term.focus(); if (n) setTimeout(() => focus(n - 1), 100); };
  focus(20);
  return true;
}
const ticketOpen = () => route.view === 'kitchen' && !!route.id;

const KEYS = [
  ['Places', [
    ['1', 'The pass: the first that needs you', () => { needsOnly = true; showOnly = null; openFirst = true; go('kitchen'); }],
    ['2', 'Kitchen: every ticket', () => { needsOnly = false; showOnly = null; go('kitchen'); }],
    ['3', 'Chef', () => go('crew')],
    [',', 'Settings', () => go('settings')],
  ]],
  ['In the list', [
    ['j', 'next', () => step(1)],
    ['k', 'previous', () => step(-1)],
    ['Esc', 'close what is open, one step back', null],
  ]],
  ['On the open ticket', [
    ['d', 'Done (when ready for review)', () => ticketOpen() && press(inDrawer('[data-act="served"].primary'))],
    ['f', 'Follow up, with your comments', null], // its own handler: it also works on the row under the mouse
    ['t', 'into its terminal', () => ticketOpen() && intoTerm()],
    ['r', 'its report', () => ticketOpen() && press(inDrawer('.tabs [data-tab="card"]'))],
    ['c', 'its changes (the code)', () => ticketOpen() && press(inDrawer('.tabs [data-tab="changes"]'))],
    ['o', 'its order and notes', () => ticketOpen() && press(inDrawer('.tabs [data-tab="order"]'))],
    ['[', 'previous tab', () => ticketOpen() && tabStep(-1)],
    [']', 'next tab', () => ticketOpen() && tabStep(1)],
  ]],
  ['Write', [
    ['n', 'a new ticket', () => openTicket()],
    ['⇧N', 'a new timer', () => openTimer()],
    ['m', 'a message to the chef', () => { go('crew'); setTimeout(() => $('#msg').focus()); }],
    [`${MOD}↵`, 'send, add, save', null],
    ['Esc', 'leave the field (the text stays)', null],
  ]],
  ['In a terminal', [
    ['t', 'go in (on the open ticket)', null],
    ['Ctrl ]', 'come out: Esc belongs to the agent', null],
  ]],
  ['', [['?', 'these keys', () => toggleKeys()]]],
];
const keyOf = (e) => (e.key === 'Escape' ? 'Esc' : e.shiftKey && /^[A-Z]$/.test(e.key) ? `⇧${e.key}` : e.key);

function toggleKeys() {
  let d = $('#keys');
  if (!d) {
    d = document.createElement('dialog');
    d.id = 'keys';
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
    document.body.append(d);
  }
  if (d.open) return d.close();
  d.innerHTML = `<h2>Keys</h2><div class="keys-grid">${KEYS.filter(([g]) => g).map(([group, list]) => `<section><h3>${esc(group)}</h3>${list.map(([k, what]) => `<div class="key-row"><kbd>${esc(k)}</kbd><span>${esc(what)}</span></div>`).join('')}</section>`).join('')}</div>`;
  d.showModal();
}

document.addEventListener('keydown', (e) => {
  // A terminal keeps every key, Esc too; Ctrl+] comes out of it.
  // By the key or by its place (right of P), so it works on every layout.
  if (e.ctrlKey && (e.key === ']' || e.code === 'BracketRight') && e.target.closest('.term')) { e.preventDefault(); e.stopImmediatePropagation(); return document.activeElement?.blur(); }
  if (e.target.closest('.term')) return;
  // Esc leaves a field; what was typed stays.
  if (e.key === 'Escape' && e.target.closest('input, textarea, select') && !e.target.closest('dialog, .comment-pop')) { e.target.blur(); return; }
  if (e.target.closest('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]:not(#keys)') || !pop.hidden) return;
  // Option (Mac) or AltGr (Windows: Ctrl+Alt) is how some layouts type [ ] , ?:
  // a symbol counts with them; a letter or digit with a modifier is someone else's.
  if (e.metaKey || ((e.ctrlKey || e.altKey) && /^[\p{L}\p{N}]$/u.test(e.key)) || (e.ctrlKey && !e.altKey)) return;
  if ($('#keys')?.open && e.key !== '?') return; // the sheet: Esc or ? closes it
  if (e.key === 'Escape') { if (DRAWER_VIEWS.includes(route.view) && route.id) go(route.view); return; }
  const k = keyOf(e);
  for (const [, list] of KEYS) for (const [key, , run] of list) {
    if (key !== k || !run) continue;
    if (run() !== false) { e.preventDefault(); return; }
  }
});

// Drag tickets on the rail into the order you want them cooked.
document.addEventListener('dragstart', (e) => {
  const c = e.target.closest?.('[data-drag]');
  if (!c) return;
  dragging = c.dataset.drag;
  c.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
});
document.addEventListener('dragover', (e) => {
  if (!dragging) return;
  const over = e.target.closest?.('tbody.tickets');
  if (!over) return;
  e.preventDefault();
  document.querySelectorAll('.drop-before').forEach((x) => x.classList.remove('drop-before'));
  [...over.querySelectorAll('[data-drag]')].find((c) => e.clientY < c.getBoundingClientRect().top + c.offsetHeight / 2)?.classList.add('drop-before');
});
document.addEventListener('drop', async (e) => {
  if (!dragging || !e.target.closest?.('tbody.tickets')) return;
  e.preventDefault();
  const rail = $('tbody.tickets');
  const ids = [...rail.querySelectorAll('[data-drag]')].map((c) => c.dataset.drag).filter((id) => id !== dragging);
  const before = rail.querySelector('.drop-before')?.dataset.drag;
  ids.splice(before ? ids.indexOf(before) : ids.length, 0, dragging);
  dragging = null;
  await post('/api/tickets/order', { ids });
});
document.addEventListener('dragend', () => { dragging = null; document.querySelectorAll('.dragging, .drop-before').forEach((x) => x.classList.remove('dragging', 'drop-before')); render(); });

// --- live ----------------------------------------------------------------------------------------

route = parseRoute();
let boardVersion = null;
function connect() {
  const es = new EventSource('/api/events');
  es.onopen = () => { $('#live').className = 'live on'; };
  es.onmessage = (e) => {
    const first = !K;
    K = JSON.parse(e.data);
    // The version this board was loaded with; a kitchen restarted on another one offers a reload.
    if (first) boardVersion = K.kitchen.version;
    const newer = K.kitchen.version && K.kitchen.version !== boardVersion;
    $('#new-version').hidden = !newer;
    if (newer) $('#new-version').textContent = `Reload for ${K.kitchen.version}`;
    // A newer one on npm: Settings says how to get it. Not beside the reload, which comes first.
    const update = !newer && K.kitchen.update;
    $('#update').hidden = !update;
    if (update) $('#update').innerHTML = `${ICON.cake}<span>${esc(update.version)} is fresh out!</span>`;
    // With nothing chosen yet, open where the patron is needed.
    if (first && !location.hash) { needsOnly = asks().length > 0; openFirst = needsOnly; route = { view: 'kitchen', id: null }; history.replaceState(null, '', needsOnly ? '#/needs' : '#/kitchen'); }
    else if (first && route.view === 'kitchen' && needsOnly && !route.id) openFirst = true;
    // With nothing chosen yet, open where the patron is needed.
    render();
  };
  es.onerror = () => { $('#live').className = 'live off'; };
}
connect();
// Ages ("cooking · 4m") move on even when nothing happens.
setInterval(() => { if (K && !dragging) render(); }, 30_000);
if ('Notification' in window && Notification.permission === 'default') {
  document.addEventListener('click', () => Notification.requestPermission(), { once: true });
}
