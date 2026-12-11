// The words of TERMINOLOGY.md, where a check can hold them: the stations' names
// on the board, and no retired word on the board or in the README.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp, ROOT } from './support/kitchen.mjs';

process.env.LPF_HOME = tmp('lpf-words'); // before kitchen.js reads it
const { STATIONS } = await import('../src/kitchen.js');

test('the stations, in plain English: Queued, Cooking, Ready, Done', () => {
  assert.deepEqual(STATIONS.map((s) => [s.id, s.name]), [['tickets', 'Queued'], ['stove', 'Cooking'], ['tasting', 'Ready'], ['served', 'Done']]);
});

test('no retired word on the board or in the README', () => {
  const retired = ['Le passe', 'La cuisine', 'Trash', 'Snooze', 'Nudge', 'kept warm', 'commis', 'recipe', 'Send back', 'sendback'];
  for (const file of ['public/index.html', 'README.md']) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const w of retired) assert.ok(!text.toLowerCase().includes(w.toLowerCase()), `${file} says "${w}" (see TERMINOLOGY.md)`);
  }
});
