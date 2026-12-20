// Briefs keep no {word}: every placeholder an ingredient may use is filled in,
// whatever the kitchen (one repository or a folder of them).
// An unfilled one broke order-cb3d6's brief.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp } from './support/kitchen.mjs';

let B, I;
const home = tmp('lpf-briefs');
before(async () => {
  process.env.LPF_HOME = home; // before the modules read it
  I = await import('../src/ingredients.js');
  B = await import('../src/briefs.js');
  I.seedKitchen();
  // An ingredient that uses every placeholder there is.
  const every = Object.keys(B.placeholders({ id: 'order-00000' }, { repo: '/r', base: 'main' })).map((k) => `{${k}}`).join(' ');
  fs.writeFileSync(path.join(I.KITCHEN, 'ingredients', 'every.md'), `---\nname: Every word\norder: 80\n---\nAll of them: ${every}\n`);
});

const left = (text) => [...new Set(text.match(/\{[a-z]\w*\}/g) || [])];

const kitchens = [
  { patron: 'Livio', parallel: 2, repo: '/code/shop', base: 'main' },
  { patron: 'Livio', parallel: 2, repo: '/code', folder: true },
];

test('a ticket with every ingredient: its brief keeps no {word}', () => {
  const ingredients = I.cookbook().ingredients.map((i) => i.id);
  assert.ok(ingredients.includes('every'));
  for (const cfg of kitchens) {
    const t = { id: 'order-00000', title: 'T', body: 'B', notes: [], ingredients };
    for (const base of [null, 'kitchen/order-11111']) {
      const brief = B.stoveBrief(t, cfg, [], base);
      assert.deepEqual(left(brief), [], cfg.folder ? 'folder' : 'repository');
      assert.match(brief, /All of them: kitchen\/order-00000 /);
    }
  }
});

test('a {word} that is not a placeholder stays as it is', () => {
  fs.writeFileSync(path.join(I.KITCHEN, 'ingredients', 'braces.md'), '---\nname: Braces\n---\nRun `node -e "({nope})"`.\n');
  const t = { id: 'order-00000', title: 'T', notes: [], ingredients: ['braces'] };
  assert.match(B.stoveBrief(t, kitchens[0]), /\(\{nope\}\)/);
  fs.rmSync(path.join(I.KITCHEN, 'ingredients', 'braces.md'));
});

test('the crew\'s briefs keep no {word}, except the placeholders the chef is taught', () => {
  const names = Object.keys(B.placeholders({ id: 'x' }, kitchens[0]));
  for (const cfg of kitchens) {
    for (const [who, brief] of Object.entries(B.crewBriefs)) {
      const text = brief(cfg);
      // Taught as `{word}`, in backticks, they are documentation, not left unfilled.
      const taught = text.replace(new RegExp(`\`\\{(${names.join('|')})\\}\``, 'g'), '');
      assert.deepEqual(left(taught), [], who);
    }
  }
  // And the chef is taught all of them.
  for (const k of names) assert.match(B.crewBriefs.chef(kitchens[0]), new RegExp(`\`\\{${k}\\}\``), k);
});
