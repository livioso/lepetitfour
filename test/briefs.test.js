// The brief a cook gets must hold no placeholder left unfilled: a literal {vault}
// sends the cook to write its note in a folder called "{vault}".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp } from './support/kitchen.mjs';

// HOME is read when store.js loads, so point it at a temp kitchen first.
const home = tmp('lpf-briefs');
process.env.LPF_HOME = home;
fs.mkdirSync(path.join(home, 'kitchen', 'ingredients'), { recursive: true });
const PLACEHOLDERS = ['branch', 'base', 'from', 'ticket', 'worktree', 'tasting', 'vault'];
fs.writeFileSync(path.join(home, 'kitchen', 'ingredients', 'all.md'),
  `---\nname: All\nabout: every placeholder\norder: 1\n---\n${PLACEHOLDERS.map((p) => `${p}=\`{${p}}\``).join(' ')}\n`);

const { stoveBrief } = await import('../src/briefs.js');
const { researchDir } = await import('../src/ingredients.js');

const ticket = { id: 'order-abc', title: 'T', body: 'B', notes: [], ingredients: ['all'] };
const base = { repo: '/r', base: 'main', folder: false, patron: 'tester' };

test('no {placeholder} is left in a brief, without a vault', () => {
  const brief = stoveBrief(ticket, base);
  assert.doesNotMatch(brief, /\{[a-z]+\}/);
  assert.ok(brief.includes(`vault=\`${path.join(home, 'research')}\``), brief);
});

test('no {placeholder} is left in a brief, with a vault', () => {
  const brief = stoveBrief(ticket, { ...base, vault: '/v/Vault' });
  assert.doesNotMatch(brief, /\{[a-z]+\}/);
  assert.ok(brief.includes('vault=`/v/Vault/Research`'), brief);
});

test('researchDir is the one folder notes are written to and read from', () => {
  assert.equal(researchDir({ vault: '/v' }), '/v/Research');
  assert.equal(researchDir({}), path.join(home, 'research'));
});
