// Ingredients: how a ticket is cooked, step by step, as Markdown files in a
// git repository of their own (~/.lepetitfour/kitchen), so the patron, or the
// chef on the patron's word, can change them and see or undo every change.
//
//   ingredients/<id>.md   one step: frontmatter name, about, order, and
//                         optionally tasting (what the patron does when it is
//                         ready, "Review the PR"); the body is what the cook
//                         is told, with {branch} {base} {from} {ticket} {worktree} {tasting}
//                         (see placeholders in briefs.js)
//
// A "worktree…" ingredient is also mechanical: with one, the cook works on a
// branch of its own; without it, it works in the repository and changes no code.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { HOME } from './store.js';

export const KITCHEN = path.join(HOME, 'kitchen');
// Each ticket's tasting folder: the card the cook writes for the patron, and its pictures.
export const tastingDir = (id) => path.join(HOME, 'tasting', id);
// What the agents write for a project, never in its checkout: a ticket's
// worktree, and each one's scratch folder (drafts, notes, a ticket's or a
// message's text before it is sent).
export const projectDir = (cfg) => path.join(HOME, 'projects', path.basename(cfg.repo));
export const worktreeDir = (cfg, id) => path.join(projectDir(cfg), 'worktrees', id);
export const scratchDir = (cfg, who) => path.join(projectDir(cfg), 'scratch', who);

const SEED = {
  'ingredients/worktree.md': `---
name: Worktree
about: its own branch, in a worktree
order: 10
---
Work in a git worktree at \`{worktree}\`, on branch \`{branch}\` from \`{from}\`.
`,
  'ingredients/pr.md': `---
name: Draft PR
about: a draft PR, with how it was tested
order: 50
tasting: Review the PR
---
Open a draft PR against \`{base}\` that says how you tested it. Never merge it.
`,
  'ingredients/research.md': `---
name: Research
about: an answer with sources, no code changed
order: 70
tasting: Read the report
---
Answer it with sources (file:line, links). Change no code.
`,
};

const git = (...args) => execFileSync('git', ['-C', KITCHEN, ...args], { stdio: 'pipe' }).toString();

// The first time: the default ingredients, committed, so every later change shows.
export function seedKitchen() {
  if (fs.existsSync(path.join(KITCHEN, 'ingredients'))) return;
  for (const [file, text] of Object.entries(SEED)) {
    fs.mkdirSync(path.dirname(path.join(KITCHEN, file)), { recursive: true });
    fs.writeFileSync(path.join(KITCHEN, file), text);
  }
  try {
    if (!fs.existsSync(path.join(KITCHEN, '.git'))) git('init', '-q');
    git('add', '-A');
    git('-c', 'user.name=Le Petit Four', '-c', 'user.email=kitchen@lepetitfour.local', 'commit', '-q', '-m', 'The kitchen\'s first ingredients');
  } catch {} // without git the files still work; the history is what is lost
}

// Frontmatter of the simplest kind: "key: value" lines, and [a, b] lists.
function parse(text) {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text.replace(/\r\n/g, '\n'));
  const meta = {};
  if (!m) return { meta, body: text.trim() };
  for (const line of m[1].split('\n')) {
    const kv = /^(\w[\w-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const v = kv[2].trim();
    meta[kv[1]] = /^\[.*\]$/.test(v) ? v.slice(1, -1).split(',').map((x) => x.trim()).filter(Boolean) : v;
  }
  return { meta, body: m[2].trim() };
}

function readDir(dir) {
  const full = path.join(KITCHEN, dir);
  if (!fs.existsSync(full)) return [];
  return fs.readdirSync(full).filter((f) => f.endsWith('.md')).map((f) => {
    const { meta, body } = parse(fs.readFileSync(path.join(full, f), 'utf8'));
    return { id: f.slice(0, -3), name: meta.name || f.slice(0, -3), about: meta.about || '', order: Number(meta.order) || 999, meta, body };
  }).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

// Read fresh each time: they are a few small files, and may change at any moment.
export function cookbook() {
  const ingredients = readDir('ingredients').map(({ id, name, about, order, meta, body }) => ({ id, name, about, order, tasting: meta.tasting || '', body }));
  return { ingredients, folder: KITCHEN };
}

// What a new ticket is cooked with: the ingredients ticked, maybe none. What
// the patron does when it is ready: the last of them that says, or read the report.
export function choose({ ingredients } = {}) {
  const book = cookbook();
  const list = book.ingredients.filter((i) => (Array.isArray(ingredients) ? ingredients : []).includes(i.id));
  return { ingredients: list.map((i) => i.id), tasting: list.filter((i) => i.tasting).at(-1)?.tasting || 'Read the report' };
}

// The steps of a ticket's brief, in the ingredients' order, numbered.
export function stepsFor(t, fill) {
  const picked = cookbook().ingredients.filter((i) => t.ingredients.includes(i.id) && i.body);
  return picked.map((i, n) => `${n + 1}. ${fill(i.body).replace(/\n/g, '\n   ')}`).join('\n');
}

// A change made by hand or by the chef shows on the board at once.
export function watchKitchen(onChange) {
  let timer;
  try {
    fs.watch(KITCHEN, { recursive: true }, (_, file) => {
      if (String(file || '').startsWith('.git')) return;
      clearTimeout(timer);
      timer = setTimeout(onChange, 300);
    });
  } catch {}
}

// --- changed on the board ------------------------------------------------------------
// The patron edits an ingredient in Settings: its file is written, and committed,
// so every change can be seen and undone in the kitchen's git history.

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const line = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
const fileOf = (id) => path.join(KITCHEN, 'ingredients', `${id}.md`);

function commit(message) {
  try {
    git('add', '-A', 'ingredients');
    git('-c', 'user.name=Le Petit Four', '-c', 'user.email=kitchen@lepetitfour.local', 'commit', '-q', '-m', message);
  } catch {} // nothing changed, or no git: the file is what counts
}

// A new one is named from its name: "Run the tests" → run-the-tests (run-the-tests-2, …).
function newId(name) {
  const base = line(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'ingredient';
  let id = base;
  for (let n = 2; fs.existsSync(fileOf(id)); n++) id = `${base}-${n}`;
  return id;
}

export function saveIngredient({ id, name, about, tasting, body } = {}) {
  name = line(name);
  if (!name) throw bad('an ingredient needs a name');
  const fresh = !id;
  if (fresh) id = newId(name);
  else if (!/^[\w-]+$/.test(id) || !fs.existsSync(fileOf(id))) throw bad(`no ingredient ${id}`, 404);
  // What the file says besides (its order, keys of the chef's own) is kept as it was.
  const old = fresh ? { meta: {} } : parse(fs.readFileSync(fileOf(id), 'utf8'));
  const order = fresh ? Math.max(0, ...cookbook().ingredients.map((i) => i.order).filter((o) => o < 999)) + 10 : old.meta.order;
  const meta = { ...old.meta, name, about: line(about), order, tasting: line(tasting) };
  const head = Object.entries(meta).filter(([, v]) => v !== '' && v != null)
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? `[${v.join(', ')}]` : v}`).join('\n');
  fs.mkdirSync(path.dirname(fileOf(id)), { recursive: true });
  fs.writeFileSync(fileOf(id), `---\n${head}\n---\n${String(body ?? '').replace(/\r\n/g, '\n').trim()}\n`);
  commit(`${fresh ? 'New ingredient' : 'Changed'}: ${name}`);
  return cookbook().ingredients.find((i) => i.id === id);
}

export function deleteIngredient(id) {
  if (!/^[\w-]+$/.test(String(id)) || !fs.existsSync(fileOf(id))) throw bad(`no ingredient ${id}`, 404);
  const { name } = cookbook().ingredients.find((i) => i.id === id);
  fs.rmSync(fileOf(id));
  commit(`Removed ingredient: ${name}`);
  return { ok: true };
}
