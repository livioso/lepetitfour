// An order's changes, for the board to show and the patron to comment on.
// While its worktree is there: everything since the base, the agent's
// uncommitted edits and new files too, so the patron sees the code as it is
// being written. Once the worktree is gone: what its branch holds.
import { execFile } from 'node:child_process';

const git = (dir, args) => new Promise((resolve) =>
  execFile('git', ['-C', dir, ...args], { maxBuffer: 64 << 20, timeout: 30_000 }, (err, out) =>
    // git diff --no-index exits 1 when the files differ: that is an answer, not a failure.
    resolve({ ok: !err || err.code === 1, out: out || '' })));

const MAX_DIFF = 600_000; // characters: past this the board says it is cut
const MAX_NEW = 60; // new files shown in full; more are listed only
const MAX_NEW_SIZE = 200_000; // bytes, for one new file

// numstat: "<added>\t<deleted>\t<path>" (binary: "-\t-\t<path>"; a rename "old => new").
function numstat(text) {
  return text.split('\n').filter(Boolean).map((l) => {
    const [a, d, ...p] = l.split('\t');
    const file = p.join('\t').replace(/^(.*)\{(.*) => (.*)\}(.*)$/, '$1$3$4').replace(/^.* => /, '');
    return { file, add: a === '-' ? 0 : Number(a), del: d === '-' ? 0 : Number(d), binary: a === '-' };
  });
}

// What kind of change each file is, from the diff's own headers.
function kinds(diff) {
  const out = new Map();
  let file = null;
  for (const l of diff.split('\n')) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(l);
    if (m) { file = m[2]; out.set(file, 'modified'); continue; }
    if (!file) continue;
    if (l.startsWith('new file')) out.set(file, 'added');
    else if (l.startsWith('deleted file')) out.set(file, 'deleted');
    else if (l.startsWith('rename from')) out.set(file, 'renamed');
  }
  return out;
}

// { files: [{file, add, del, status, binary}], diff, commits, uncommitted, cut }
// or null when there is nothing to look at (no worktree, no branch).
export async function changes({ worktree, repo, branch, base }) {
  let dir, from, to, live = false;
  if (worktree && (await git(worktree, ['rev-parse', '--is-inside-work-tree'])).out.trim() === 'true') {
    dir = worktree; live = true;
    // From where the branch left the base: what the base did since is not the order's.
    from = (await git(dir, ['merge-base', base, 'HEAD'])).out.trim() || base;
  } else if (branch && (await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).out.trim()) {
    dir = repo;
    from = (await git(dir, ['merge-base', base, branch])).out.trim() || base;
    to = branch;
  } else return null;

  const range = to ? [from, to] : [from]; // with no "to": against the files as they are now
  const [diffR, statR, logR, statusR] = await Promise.all([
    git(dir, ['diff', '--no-color', '--no-ext-diff', '-M', ...range]),
    git(dir, ['diff', '--numstat', '-M', ...range]),
    git(dir, ['log', '--format=%h %s', `${from}..${to || 'HEAD'}`]),
    live ? git(dir, ['status', '--porcelain', '--untracked-files=all']) : { out: '' },
  ]);
  let diff = diffR.out;
  const files = numstat(statR.out);

  // New files the agent has not added yet: git diff leaves them out.
  if (live) {
    const fresh = (await git(dir, ['ls-files', '--others', '--exclude-standard'])).out.split('\n').filter(Boolean);
    for (const [i, f] of fresh.entries()) {
      if (i >= MAX_NEW) { files.push({ file: f, add: 0, del: 0, status: 'added', listed: true }); continue; }
      const r = await git(dir, ['diff', '--no-color', '--no-index', '--numstat', '--', '/dev/null', f]);
      const [a] = r.out.split('\t');
      const big = a === '-' || Number(a) * 80 > MAX_NEW_SIZE;
      files.push({ file: f, add: a === '-' ? 0 : Number(a), del: 0, status: 'added', binary: a === '-', listed: big });
      if (!big) diff += (await git(dir, ['diff', '--no-color', '--no-index', '--', '/dev/null', f])).out;
    }
  }

  const kind = kinds(diff);
  for (const f of files) f.status ||= kind.get(f.file) || 'modified';
  const uncommitted = statusR.out.split('\n').filter(Boolean).map((l) => l.slice(3).replace(/^.* -> /, ''));
  for (const f of files) if (uncommitted.includes(f.file)) f.uncommitted = true;
  const cut = diff.length > MAX_DIFF;
  return { files, diff: cut ? diff.slice(0, diff.lastIndexOf('\ndiff --git', MAX_DIFF) + 1 || MAX_DIFF) : diff, commits: logR.out.trim(), uncommitted: uncommitted.length > 0, cut };
}

// --- from the PRs ----------------------------------------------------------------------
// In a folder of repositories the agent makes its worktree where it likes, and
// the kitchen does not know it: what it changed is read from its PRs on GitHub
// instead (gh). Several PRs: one list, each file under its repository's name.

const gh = (args) => new Promise((resolve) =>
  execFile('gh', args, { maxBuffer: 64 << 20, timeout: 30_000 }, (err, out) => resolve({ ok: !err, out: out || '' })));

// Lines added and taken away, per file, counted from the diff itself.
function counted(diff) {
  const files = [];
  let f = null;
  for (const l of diff.split('\n')) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(l);
    if (m) { files.push(f = { file: m[2], add: 0, del: 0, binary: false }); continue; }
    if (!f) continue;
    if (/^Binary files .* differ$/.test(l)) f.binary = true;
    else if (l.startsWith('+') && !l.startsWith('+++ ')) f.add++;
    else if (l.startsWith('-') && !l.startsWith('--- ')) f.del++;
  }
  return files;
}

const repoName = (url) => /github\.com\/[^/]+\/([^/]+)\/pull\//.exec(url)?.[1] || 'pr';
// Its paths under the repository's name: a/src/x.js → a/shop/src/x.js.
const underRepo = (diff, name) => diff
  .replace(/^diff --git a\/(.+?) b\/(.+)$/gm, `diff --git a/${name}/$1 b/${name}/$2`)
  .replace(/^(---|\+\+\+) ([ab])\//gm, `$1 $2/${name}/`)
  .replace(/^(rename (?:from|to)) /gm, `$1 ${name}/`);

// gh is asked again at most every half minute: the board asks for an open ticket often.
const cache = new Map();
const FRESH_MS = 30_000;
async function onePr(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.value;
  const [d, c] = await Promise.all([
    gh(['pr', 'diff', url]),
    gh(['pr', 'view', url, '--json', 'commits', '--jq', '.commits[] | (.oid[0:7] + " " + .messageHeadline)']),
  ]);
  const value = d.ok ? { diff: d.out, commits: c.ok ? c.out.trim() : '' } : null;
  cache.set(url, { at: Date.now(), value });
  return value;
}

// The same shape as changes(), or null when no PR could be read (gh missing, signed out, gone).
export async function prChanges(prs) {
  const read = (await Promise.all(prs.map(async (url) => ({ url, r: await onePr(url) })))).filter((x) => x.r);
  if (!read.length) return null;
  const many = prs.length > 1;
  let diff = read.map(({ url, r }) => (many ? underRepo(r.diff, repoName(url)) : r.diff)).join('');
  const files = counted(diff);
  const kind = kinds(diff);
  for (const f of files) f.status = kind.get(f.file) || 'modified';
  const commits = read.map(({ url, r }) => (many ? r.commits.split('\n').filter(Boolean).map((l) => `${l} (${repoName(url)})`).join('\n') : r.commits)).filter(Boolean).join('\n');
  const cut = diff.length > MAX_DIFF;
  if (cut) diff = diff.slice(0, diff.lastIndexOf('\ndiff --git', MAX_DIFF) + 1 || MAX_DIFF);
  return { files, diff, commits, uncommitted: false, cut, fromPr: read.map((x) => x.url) };
}
