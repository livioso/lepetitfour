// The kitchen's state lives in a SQLite database under ~/.lepetitfour
// (kitchen.db), through Node's own node:sqlite: no dependency to install. One
// process (the server) owns it. The kitchen works on the state in memory, and
// every change goes through save(), which writes what changed in one
// transaction and tells the listeners, so the browser hears of it at once.
//
// Tickets, crew, schedules, chat and the log are tables of their own, so the
// database can be read with any SQLite tool. A row keeps its whole object as
// JSON in `data`, beside the columns worth querying. Chat and the log only
// grow in the database: memory holds the recent part.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const HOME = process.env.LPF_HOME || path.join(os.homedir(), '.lepetitfour');
export const CONFIG = path.join(HOME, 'config.json');
export const DB = path.join(HOME, 'kitchen.db');
const LEGACY = path.join(HOME, 'state.json');

const CHAT_IN_MEMORY = 1000;
const LOG_IN_MEMORY = 200;

export function loadConfig() {
  if (!fs.existsSync(CONFIG)) return null;
  return JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
}

export function saveConfig(cfg) {
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2));
}

const empty = () => ({ seq: 0, nextTicket: 1, tasks: [], chat: [], crew: {}, read: {}, schedules: [], log: [] });

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta      (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS tasks     (id TEXT PRIMARY KEY, station TEXT, position REAL, title TEXT, created_at TEXT, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS crew      (id TEXT PRIMARY KEY, status TEXT, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS schedules (id TEXT PRIMARY KEY, enabled INTEGER, next_run TEXT, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS chat      (id INTEGER PRIMARY KEY, at TEXT, member TEXT, sender TEXT, text TEXT, files TEXT);
  CREATE TABLE IF NOT EXISTS log       (id INTEGER PRIMARY KEY, at TEXT, what TEXT);
  CREATE INDEX IF NOT EXISTS chat_member ON chat (member, id);
  CREATE INDEX IF NOT EXISTS tasks_station ON tasks (station);
`;

// The collections kept as keyed rows: how to find each one in the state, and
// the columns worth querying beside its JSON.
const KEYED = {
  tasks: { rows: (s) => s.tasks.map((t) => [t.id, t]), cols: ['station', 'position', 'title', 'created_at'],
    vals: (t) => [t.station, t.order ?? null, t.title, t.createdAt ?? null] },
  crew: { rows: (s) => Object.entries(s.crew), cols: ['status'], vals: (c) => [c.status ?? null] },
  schedules: { rows: (s) => s.schedules.map((x) => [x.id, x]), cols: ['enabled', 'next_run'], vals: (x) => [x.enabled ? 1 : 0, x.nextRun ?? null] },
};
const APPENDED = new Set(['chat', 'log']);

export class Store {
  constructor() {
    fs.mkdirSync(HOME, { recursive: true });
    this.db = new DatabaseSync(DB);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.db.exec(SCHEMA);
    // A message's timers (the chef's word on missed ones): a column added later.
    const cols = this.db.prepare('PRAGMA table_info(chat)').all().map((c) => c.name);
    if (!cols.includes('timers')) this.db.exec('ALTER TABLE chat ADD COLUMN timers TEXT');
    // A chef's question with its answers as buttons: a column added later.
    if (!cols.includes('choices')) this.db.exec('ALTER TABLE chat ADD COLUMN choices TEXT');
    this.written = { meta: new Map(), tasks: new Map(), crew: new Map(), schedules: new Map() };
    this.listeners = new Set();
    const fresh = !this.db.prepare('SELECT 1 FROM meta LIMIT 1').get();
    if (fresh && fs.existsSync(LEGACY)) {
      this.state = { ...empty(), ...JSON.parse(fs.readFileSync(LEGACY, 'utf8')) };
      this.write();
      fs.renameSync(LEGACY, `${LEGACY}.imported`);
    } else {
      this.state = this.load();
    }
  }

  load() {
    const s = empty();
    for (const { key, value } of this.db.prepare('SELECT key, value FROM meta').all()) {
      s[key] = JSON.parse(value);
      this.written.meta.set(key, value);
    }
    for (const name of Object.keys(KEYED)) {
      for (const { id, data } of this.db.prepare(`SELECT id, data FROM ${name}`).all()) {
        const obj = JSON.parse(data);
        if (name === 'crew') s.crew[id] = obj; else s[name].push(obj);
        this.written[name].set(id, data);
      }
    }
    s.chat = this.db.prepare('SELECT * FROM (SELECT * FROM chat ORDER BY id DESC LIMIT ?) ORDER BY id').all(CHAT_IN_MEMORY)
      .map((r) => ({ id: r.id, at: r.at, with: r.member, from: r.sender, text: r.text, ...(r.files ? { files: JSON.parse(r.files) } : {}), ...(r.timers ? { timers: JSON.parse(r.timers) } : {}), ...(r.choices ? { choices: JSON.parse(r.choices) } : {}) }));
    s.log = this.db.prepare('SELECT * FROM (SELECT * FROM log ORDER BY id DESC LIMIT ?) ORDER BY id').all(LOG_IN_MEMORY)
      .map((r) => ({ id: r.id, at: r.at, what: r.what }));
    return s;
  }

  // Writes what changed since the last write, in one transaction: rows whose
  // JSON differs, rows that are gone, new chat and log entries, and meta.
  write() {
    const s = this.state;
    this.db.exec('BEGIN');
    try {
      for (const [name, k] of Object.entries(KEYED)) {
        const seen = new Set();
        const upsert = this.db.prepare(`INSERT INTO ${name} (id, ${k.cols.join(', ')}, data) VALUES (?, ${k.cols.map(() => '?').join(', ')}, ?)
          ON CONFLICT (id) DO UPDATE SET ${k.cols.map((c) => `${c} = excluded.${c}`).join(', ')}, data = excluded.data`);
        for (const [id, obj] of k.rows(s)) {
          seen.add(id);
          const data = JSON.stringify(obj);
          if (this.written[name].get(id) === data) continue;
          upsert.run(id, ...k.vals(obj), data);
          this.written[name].set(id, data);
        }
        const del = this.db.prepare(`DELETE FROM ${name} WHERE id = ?`);
        for (const id of [...this.written[name].keys()]) if (!seen.has(id)) { del.run(id); this.written[name].delete(id); }
      }
      const chat = this.db.prepare('INSERT INTO chat (at, member, sender, text, files, timers, choices) VALUES (?, ?, ?, ?, ?, ?, ?)');
      const json = (x) => (x?.length ? JSON.stringify(x) : null);
      for (const m of s.chat) if (m.id == null) m.id = Number(chat.run(m.at, m.with, m.from, m.text, json(m.files), json(m.timers), json(m.choices)).lastInsertRowid);
      const log = this.db.prepare('INSERT INTO log (at, what) VALUES (?, ?)');
      for (const l of s.log) if (l.id == null) l.id = Number(log.run(l.at, l.what).lastInsertRowid);
      const meta = this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
      for (const [key, v] of Object.entries(s)) {
        if (KEYED[key] || APPENDED.has(key)) continue;
        const value = JSON.stringify(v ?? null);
        if (this.written.meta.get(key) === value) continue;
        meta.run(key, value);
        this.written.meta.set(key, value);
      }
      const unmeta = this.db.prepare('DELETE FROM meta WHERE key = ?');
      for (const key of [...this.written.meta.keys()]) if (!(key in s)) { unmeta.run(key); this.written.meta.delete(key); }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  save(what) {
    this.state.seq++;
    if (what) this.state.log.push({ at: new Date().toISOString(), what });
    this.write();
    // Memory keeps the recent part; the database keeps it all.
    if (this.state.log.length > LOG_IN_MEMORY) this.state.log = this.state.log.slice(-LOG_IN_MEMORY);
    if (this.state.chat.length > CHAT_IN_MEMORY) this.state.chat = this.state.chat.slice(-CHAT_IN_MEMORY);
    for (const fn of this.listeners) fn(this.state);
  }

  // Tells the board to look again, with nothing of the state changed (the ingredients did).
  touch() {
    for (const fn of this.listeners) fn(this.state);
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  task(id) {
    return this.state.tasks.find((t) => t.id === id);
  }
}
