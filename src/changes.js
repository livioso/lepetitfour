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
