import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tmp } from './support/kitchen.mjs';

// The store reads LPF_HOME when it is imported: set it first. (Each test file
// runs in a process of its own.)
const home = tmp('lpf-store');
process.env.LPF_HOME = home;
const { Store, loadConfig, saveConfig, DB, CONFIG } = await import('../src/store.js');
after(() => fs.rmSync(home, { recursive: true, force: true }));

const task = (id, x = {}) => ({ id, title: `title ${id}`, station: 'tickets', order: 1, notes: [], createdAt: '2026-12-08T10:00:00.000Z', ...x });

test('the home and its files', () => {
  assert.equal(DB, path.join(home, 'kitchen.db'));
  assert.equal(CONFIG, path.join(home, 'config.json'));
});

test('config: none, then saved and loaded', () => {
  assert.equal(loadConfig(), null);
  saveConfig({ repo: '/r', parallel: 3 });
  assert.deepEqual(loadConfig(), { repo: '/r', parallel: 3 });
  fs.rmSync(CONFIG);
});

test('a new store starts empty', () => {
  const s = new Store();
  assert.deepEqual(s.state.tasks, []);
  assert.deepEqual(s.state.chat, []);
  assert.deepEqual(s.state.crew, {});
  assert.deepEqual(s.state.schedules, []);
  assert.equal(s.state.seq, 0);
});

test('everything saved comes back from disk', () => {
  const s = new Store();
  s.state.tasks.push(task('order-aaaaa'), task('order-bbbbb', { station: 'stove', order: 2 }));
  s.state.crew.chef = { name: 'lpf-chef-1', status: 'idle' };
  s.state.schedules.push({ id: 'timer-11111', enabled: true, nextRun: '2026-12-09T08:00:00.000Z', title: 't' });
  s.state.chat.push({ at: '2026-12-08T10:00:00.000Z', with: 'chef', from: 'patron', text: 'hello', files: [{ name: 'a.png', path: '/x' }] });
  s.state.chat.push({ at: '2026-12-08T10:01:00.000Z', with: 'chef', from: 'chef', text: 'which?', choices: ['a', 'b'], timers: ['timer-11111'] });
  s.state.read.chef = 2;
  s.state.custom = { any: ['thing'] };
  s.save('a test wrote things');
  assert.equal(typeof s.state.chat[0].id, 'number', 'chat gets ids');
  assert.ok(s.state.chat[1].id > s.state.chat[0].id);
  assert.equal(s.state.log.at(-1).what, 'a test wrote things');
  assert.equal(s.state.seq, 1);

  const again = new Store();
  assert.deepEqual(again.state.tasks, s.state.tasks);
  assert.deepEqual(again.state.crew, s.state.crew);
  assert.deepEqual(again.state.schedules, s.state.schedules);
  assert.deepEqual(again.state.chat, s.state.chat);
  assert.deepEqual(again.state.read, { chef: 2 });
  assert.deepEqual(again.state.custom, { any: ['thing'] });
  assert.equal(again.state.log.at(-1).what, 'a test wrote things');
  again.db.close();
});

test('the columns are there to query', () => {
  const db = new DatabaseSync(DB);
  const row = db.prepare("SELECT station, position, title FROM tasks WHERE id = 'order-bbbbb'").get();
  assert.deepEqual({ ...row }, { station: 'stove', position: 2, title: 'title order-bbbbb' });
  assert.equal(db.prepare("SELECT enabled FROM schedules WHERE id = 'timer-11111'").get().enabled, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM chat').get().n, 2);
  db.close();
});

test('what is removed from the state is removed from disk', () => {
  const s = new Store();
  s.state.tasks = s.state.tasks.filter((t) => t.id !== 'order-aaaaa');
  delete s.state.crew.chef;
  s.state.schedules = [];
  delete s.state.custom;
  s.save();
  const again = new Store();
  assert.deepEqual(again.state.tasks.map((t) => t.id), ['order-bbbbb']);
  assert.deepEqual(again.state.crew, {});
  assert.deepEqual(again.state.schedules, []);
  assert.equal('custom' in again.state, false);
  again.db.close();
});

test('a change is written; an unchanged row is not rewritten', () => {
  const s = new Store();
  s.task('order-bbbbb').station = 'tasting';
  s.save();
  assert.equal(new Store().task('order-bbbbb').station, 'tasting');
  // Saving again with nothing changed leaves the same data.
  const before = new DatabaseSync(DB).prepare("SELECT data FROM tasks WHERE id = 'order-bbbbb'").get().data;
  s.save();
  assert.equal(new DatabaseSync(DB).prepare("SELECT data FROM tasks WHERE id = 'order-bbbbb'").get().data, before);
});

test('listeners hear each save and each touch, until they leave', () => {
  const s = new Store();
  let heard = 0;
  const off = s.onChange(() => heard++);
  s.save();
  s.touch();
  assert.equal(heard, 2);
  off();
  s.save();
  assert.equal(heard, 2);
});

test('task() finds by id', () => {
  const s = new Store();
  assert.equal(s.task('order-bbbbb').id, 'order-bbbbb');
  assert.equal(s.task('order-zzzzz'), undefined);
});

test('chat and log only grow on disk; memory keeps the recent part', () => {
  const s = new Store();
  for (let i = 0; i < 1005; i++) s.state.chat.push({ at: 'now', with: 'chef', from: 'patron', text: `m${i}` });
  s.save();
  assert.equal(s.state.chat.length, 1000);
  const db = new DatabaseSync(DB);
  assert.equal(db.prepare('SELECT count(*) AS n FROM chat').get().n, 1007);
  db.close();
  const again = new Store();
  assert.equal(again.state.chat.length, 1000);
  assert.equal(again.state.chat.at(-1).text, 'm1004');
});
