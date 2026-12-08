import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checks, report, firstHarness } from '../src/doctor.js';
import { tmp } from './support/kitchen.mjs';

// Stand-ins for the programs doctor looks for, first on the PATH: each says
// what a test wants, or is missing (exits 127, as a shell does for "not found").
const dir = tmp('lpf-doctor');
const PATH = process.env.PATH;
const stand = (name, script) => { const p = path.join(dir, name); fs.writeFileSync(p, `#!/bin/sh\n${script}\n`); fs.chmodSync(p, 0o755); };
const missing = (name) => stand(name, 'exit 127');
const herdr = (running = true) => stand('herdr', `case "$1" in --version) echo "herdr 0.9.5";; status) echo "status: ${running ? 'running' : 'stopped'}";; esac`);
const claude = (loggedIn = true) => stand('claude', `case "$1" in --version) echo "2.1.339 (Claude Code)";; auth) echo '{"loggedIn": ${loggedIn}}';; esac`);
const opencode = () => stand('opencode', 'echo 1.19.6');
const gh = (signedIn = true) => stand('gh', `case "$1" in --version) echo "gh version 2.89.0";; auth) exit ${signedIn ? 0 : 1};; esac`);
const byName = (list) => Object.fromEntries(list.map((c) => [c.name, c]));
const quiet = (fn) => { const log = console.log; const lines = []; console.log = (...a) => lines.push(a.join(' ')); try { return [fn(), lines]; } finally { console.log = log; } };

beforeEach(() => {
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f));
  process.env.PATH = `${dir}:${PATH}`;
  herdr(); claude(); missing('opencode'); gh();
});
after(() => { process.env.PATH = PATH; fs.rmSync(dir, { recursive: true, force: true }); });

test('all there: every check passes, opencode optional', () => {
  const c = byName(checks());
  for (const n of ['Node.js', 'git', 'herdr', 'Claude Code', 'GitHub CLI']) assert.ok(c[n].ok, n);
  assert.equal(c.herdr.found, '0.9.5');
  assert.equal(c['Claude Code'].found, '2.1.339');
  assert.equal(c.opencode.ok, false);
  assert.equal(c.opencode.need, false);
  const [ok, lines] = quiet(() => report(checks()));
  assert.equal(ok, true);
  assert.ok(lines.some((l) => l.includes('✓ herdr 0.9.5')));
  assert.ok(lines.some((l) => l.includes('· opencode')));
});

test('herdr installed but not running: needed, with how to open it', () => {
  herdr(false);
  const c = byName(checks()).herdr;
  assert.equal(c.ok, false);
  assert.equal(c.need, true);
  assert.equal(c.found, '0.9.5, not running');
  assert.match(c.fix, /run herdr in a terminal/);
  assert.equal(quiet(() => report(checks()))[0], false);
});

test('herdr missing: the install command', () => {
  missing('herdr');
  const c = byName(checks()).herdr;
  assert.equal(c.ok, false);
  assert.match(c.fix, /releases\.herdr\.dev\/app\/install\.sh/);
});

test('Claude Code not signed in: needed, with /login', () => {
  claude(false);
  const c = byName(checks())['Claude Code'];
  assert.equal(c.ok, false);
  assert.equal(c.found, '2.1.339, not signed in');
  assert.match(c.fix, /\/login/);
  assert.equal(quiet(() => report(checks()))[0], false);
});

test('Claude Code missing, no opencode: needed, with the installer', () => {
  missing('claude');
  const c = byName(checks())['Claude Code'];
  assert.equal(c.ok, false);
  assert.equal(c.need, true);
  assert.match(c.fix, /claude\.ai\/install\.sh/);
  assert.equal(firstHarness(), 'claude');
});

test('only opencode: it is the coding agent, and the first run picks it', () => {
  missing('claude'); opencode();
  const c = byName(checks());
  assert.equal(c.opencode.need, true);
  assert.equal(c.opencode.ok, true);
  assert.equal(c['Claude Code'].need, false);
  assert.equal(quiet(() => report(checks()))[0], true);
  assert.equal(firstHarness(), 'opencode');
});

test('both agents: Claude Code first', () => {
  opencode();
  assert.equal(firstHarness(), 'claude');
});

test('a kitchen on opencode needs opencode, not Claude Code', () => {
  missing('claude');
  const c = byName(checks({ harness: 'opencode' }));
  assert.equal(c.opencode.need, true);
  assert.equal(c.opencode.ok, false);
  assert.equal(c['Claude Code'].need, false);
  assert.equal(quiet(() => report(checks({ harness: 'opencode' })))[0], false);
});

test('gh not signed in: optional, so still fine', () => {
  gh(false);
  const c = byName(checks())['GitHub CLI'];
  assert.equal(c.ok, false);
  assert.equal(c.need, false);
  assert.match(c.found, /not signed in/);
  assert.equal(c.fix, 'gh auth login');
  const [ok, lines] = quiet(() => report(checks()));
  assert.equal(ok, true);
  assert.ok(lines.some((l) => l.includes('to add it: gh auth login')));
});

test('gh missing: where to get it', () => {
  missing('gh');
  assert.match(byName(checks())['GitHub CLI'].fix, /cli\.github\.com/);
});

test('a broken auth answer from Claude Code counts as signed in', () => {
  stand('claude', 'case "$1" in --version) echo "2.1.0";; auth) echo "not json";; esac');
  assert.equal(byName(checks())['Claude Code'].ok, true);
});
