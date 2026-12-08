// An order's changes (src/changes.js), on a real repository and worktree:
// committed, uncommitted and new files while it cooks; its branch once the
// worktree is gone.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmp } from './support/kitchen.mjs';
import { changes } from '../src/changes.js';

const dir = tmp('lpf-changes');
const repo = path.join(dir, 'repo');
const tree = path.join(dir, 'tree');
const g = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const byFile = (c) => Object.fromEntries(c.files.map((f) => [f.file, f]));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

before(() => {
  fs.mkdirSync(repo, { recursive: true });
  g(repo, 'init', '-q', '-b', 'main');
  write(path.join(repo, 'src/month.js'), 'export const month = (d) => d.getMonth();\n');
  write(path.join(repo, 'old.txt'), 'goes away\n');
  write(path.join(repo, 'name.txt'), 'a file that is renamed\nwith a few lines\nso git sees it\n');
  g(repo, 'add', '.');
  g(repo, 'commit', '-q', '-m', 'first');
  g(repo, 'worktree', 'add', '-q', '-b', 'kitchen/order-1', tree);
});

describe('while it cooks: the worktree as it is now', () => {
  test('nothing done yet: no files, no diff', async () => {
    const c = await changes({ worktree: tree, repo, branch: 'kitchen/order-1', base: 'main' });
    assert.deepEqual(c.files, []);
    assert.equal(c.diff, '');
    assert.equal(c.uncommitted, false);
  });

  test('a commit, an edit not committed, a new file not added, a deletion, a rename: all of it', async () => {
    write(path.join(tree, 'src/month.js'), 'export const month = (d) => d.getMonth() + 1;\n');
    g(tree, 'commit', '-q', '-am', 'Fix the month');
    write(path.join(tree, 'src/month.js'), 'export const month = (d) => d.getMonth() + 1;\nexport const year = (d) => d.getFullYear();\n');
    write(path.join(tree, 'src/fresh/new.js'), 'export const fresh = true;\n');
    fs.rmSync(path.join(tree, 'old.txt'));
    g(tree, 'mv', 'name.txt', 'renamed.txt');
    const c = await changes({ worktree: tree, repo, branch: 'kitchen/order-1', base: 'main' });
    const f = byFile(c);
    assert.deepEqual(f['src/month.js'], { file: 'src/month.js', add: 2, del: 1, binary: false, status: 'modified', uncommitted: true });
    assert.equal(f['src/fresh/new.js'].status, 'added');
    assert.equal(f['src/fresh/new.js'].add, 1);
    assert.equal(f['src/fresh/new.js'].uncommitted, true, 'a new file in a new folder is not committed either');
    assert.equal(f['old.txt'].status, 'deleted');
    assert.equal(f['renamed.txt'].status, 'renamed');
    assert.equal(c.uncommitted, true);
    assert.match(c.diff, /\+export const year/, 'the edit not committed');
    assert.match(c.diff, /\+export const fresh = true;/, 'the new file, not added yet');
    assert.match(c.commits, /Fix the month/);
  });

  test("what the base did since the branch left it is not the order's", async () => {
    write(path.join(repo, 'base-only.js'), 'x\n');
    g(repo, 'add', 'base-only.js');
    g(repo, 'commit', '-q', '-m', 'on main meanwhile');
    const c = await changes({ worktree: tree, repo, branch: 'kitchen/order-1', base: 'main' });
    assert.ok(!byFile(c)['base-only.js']);
    assert.doesNotMatch(c.diff, /base-only/);
  });

  test('a new binary file is listed, not shown', async () => {
    fs.writeFileSync(path.join(tree, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 0]));
    const c = await changes({ worktree: tree, repo, branch: 'kitchen/order-1', base: 'main' });
    assert.equal(byFile(c)['logo.png'].binary, true);
    fs.rmSync(path.join(tree, 'logo.png'));
  });
});

describe('once the worktree is gone: its branch', () => {
  test('what was committed on the branch, nothing else', async () => {
    g(tree, 'add', '-A');
    g(tree, 'commit', '-q', '-m', 'The rest');
    g(repo, 'worktree', 'remove', '--force', tree);
    const c = await changes({ worktree: tree, repo, branch: 'kitchen/order-1', base: 'main' });
    const f = byFile(c);
    assert.deepEqual(Object.keys(f).sort(), ['old.txt', 'renamed.txt', 'src/fresh/new.js', 'src/month.js']);
    assert.equal(c.uncommitted, false);
    assert.match(c.commits, /The rest\n.*Fix the month/);
  });

  test('no worktree and no branch: nothing to show', async () => {
    assert.equal(await changes({ worktree: path.join(dir, 'none'), repo, branch: 'kitchen/nope', base: 'main' }), null);
    assert.equal(await changes({ repo, base: 'main' }), null);
  });
});
