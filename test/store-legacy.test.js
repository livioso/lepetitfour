import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp } from './support/kitchen.mjs';

// A kitchen from before the database: its state.json is imported once, and kept aside.
const home = tmp('lpf-legacy');
process.env.LPF_HOME = home;
const legacy = { seq: 7, nextTicket: 3, tasks: [{ id: 'order-12345', title: 'old', station: 'tickets', notes: [] }],
  chat: [{ at: '2026-01-01T00:00:00.000Z', with: 'chef', from: 'patron', text: 'hi' }], crew: { chef: { name: 'x', status: 'gone' } } };
fs.writeFileSync(path.join(home, 'state.json'), JSON.stringify(legacy));
const { Store } = await import('../src/store.js');
after(() => fs.rmSync(home, { recursive: true, force: true }));

test('state.json is imported into a new database and kept aside', () => {
  const s = new Store();
  assert.equal(s.state.seq, 7);
  assert.deepEqual(s.state.tasks, legacy.tasks);
  assert.equal(s.state.chat[0].text, 'hi');
  assert.deepEqual(s.state.schedules, [], 'what it did not have starts empty');
  assert.equal(fs.existsSync(path.join(home, 'state.json')), false);
  assert.equal(fs.existsSync(path.join(home, 'state.json.imported')), true);
  s.db.close();
});

test('the import is not repeated: the database is the state now', () => {
  fs.writeFileSync(path.join(home, 'state.json'), JSON.stringify({ ...legacy, tasks: [] }));
  const s = new Store();
  assert.deepEqual(s.state.tasks.map((t) => t.id), ['order-12345']);
  assert.equal(fs.existsSync(path.join(home, 'state.json')), true, 'a later state.json is left alone');
  s.db.close();
});
