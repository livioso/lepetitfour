// Ingredients: how a ticket is cooked, step by step, as Markdown files in a
// git repository of their own (~/.lepetitfour/kitchen), so the patron, or the
// chef on the patron's word, can change them and see or undo every change.
//
//   ingredients/<id>.md   one step: frontmatter name, about, order, and
//                         optionally tasting (what the patron does when it is
//                         ready, "Review the PR"); the body is what the cook
//                         is told, with {branch} {base} {from} {ticket} {worktree} {tasting} {vault}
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
// The folder research notes are written to (by the cook) and read from (by the
// kitchen): the vault's Research folder, else ~/.lepetitfour/research.
export const researchDir = (cfg) => (cfg.vault ? path.join(cfg.vault, 'Research') : path.join(HOME, 'research'));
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
