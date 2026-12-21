import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HARNESSES, harness, startArgs } from '../src/harness.js';

test('the default is Claude Code', () => {
  const h = harness();
  assert.equal(h.id, 'claude');
  assert.equal(h.kind, 'claude');
  assert.deepEqual(h.grades, { simple: 'haiku', classic: 'sonnet', exquisite: 'opus' });
});

test('opencode by id', () => {
  const h = harness('opencode');
  assert.equal(h.id, 'opencode');
  assert.equal(h.briefInline, true);
  assert.equal(h.dialog, null);
  assert.equal(h.trust, null);
  assert.match(h.grades.simple, /^anthropic\//);
});

test('an unknown id falls back to Claude Code', () => {
  const h = harness('nope');
  assert.equal(h.id, 'claude');
  assert.equal(h.name, 'Claude Code');
});

test('overrides change fields of their own harness only', () => {
  const h = harness('claude', { claude: { args: ['--x'] }, opencode: { args: ['--y'] } });
  assert.deepEqual(h.args, ['--x']);
  assert.deepEqual(harness('opencode', { claude: { args: ['--x'] } }).args, []);
});

test('grades and env merge over the defaults', () => {
  const h = harness('claude', { claude: { grades: { simple: 'my-haiku' }, env: { A: '1' } } });
  assert.deepEqual(h.grades, { simple: 'my-haiku', classic: 'sonnet', exquisite: 'opus' });
  assert.deepEqual(h.env, { A: '1' });
  // The defaults themselves are not changed.
  assert.equal(HARNESSES.claude.grades.simple, 'haiku');
});

test('patterns given as strings become case-insensitive patterns', () => {
  const h = harness('claude', { claude: { usageLimit: 'out of juice', dialog: '' } });
  assert.ok(h.usageLimit instanceof RegExp);
  assert.ok(h.usageLimit.test('OUT OF JUICE'));
  assert.equal(h.dialog, null, 'an empty pattern turns it off');
});

test('the default patterns match what the agents say', () => {
  const c = harness('claude');
  assert.ok(c.usageLimit.test('Claude usage limit reached'));
  assert.ok(c.trust.test('Do you trust this folder?'));
  assert.ok(c.dialog.test('Press Esc to cancel'));
  assert.ok(!c.dialog.test('just text'));
  assert.ok(harness('opencode').usageLimit.test('Error 429: too many requests'));
});

test('startArgs: the harness flags, then the model', () => {
  assert.deepEqual(startArgs(harness('claude'), 'opus'), ['--permission-mode', 'auto', '--model', 'opus']);
  assert.deepEqual(startArgs(harness('opencode'), 'anthropic/x'), ['--model', 'anthropic/x']);
  assert.deepEqual(startArgs(harness('claude')), ['--permission-mode', 'auto'], 'no model, no flag');
});

test('startArgs: the effort, as each coding agent takes it', () => {
  assert.deepEqual(startArgs(harness('claude'), 'opus', 'high'), ['--permission-mode', 'auto', '--model', 'opus', '--effort', 'high']);
  assert.deepEqual(startArgs(harness('claude'), '', 'max'), ['--permission-mode', 'auto', '--effort', 'max'], 'an effort with no model');
  // opencode 1 skips a model it does not know, model#high among them, and every agent got the same model.
  assert.deepEqual(startArgs(harness('opencode'), 'anthropic/x', 'high'), ['--model', 'anthropic/x'], 'opencode: the model as it is, no effort');
  assert.deepEqual(startArgs(harness('opencode'), ''), [], "opencode, no model: opencode's own");
});
