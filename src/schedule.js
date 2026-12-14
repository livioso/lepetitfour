import { randomBytes } from 'node:crypto';

// Scheduled tasks: something the kitchen does on its own at set times. A task
// either puts a ticket on the rail, or tells the chef something (and the chef
// answers in the chat, as always). Times are the machine's local time. A task that
// came due while the kitchen was closed (or the machine slept) is skipped, not
// run late: it waits for its next time.

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
// "On these days": a list of days. A timer from before ("weekly", one day) is the same with one.
const daysOf = (when) => (when.kind === 'weekly' ? [when.day || 'mon'] : when.days || []);
const DAY_NAMES = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
// How late a run may still start: the kitchen looks every 30 seconds.
const ON_TIME_MS = 2 * 60_000;

function at(base, hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(base);
  d.setHours(h, m, 0, 0);
  return d;
}

// The first time strictly after `after` the schedule comes due, or null if it never will again.
export function nextRun(when, after = new Date()) {
  const t = when.time || '09:00';
  if (when.kind === 'once') {
    const d = new Date(when.at);
    return d > after ? d : null;
  }
  if (when.kind === 'hours') {
    const step = Math.max(1, Number(when.every) || 1) * 3600_000;
    const start = at(after, t).getTime();
    const k = Math.floor((after.getTime() - start) / step) + 1;
    return new Date(start + k * step);
  }
  for (let i = 0; i < 8; i++) {
    const d = at(after, t);
    d.setDate(d.getDate() + i);
    if (d <= after) continue;
    const day = d.getDay();
    if (when.kind === 'daily') return d;
    if (when.kind === 'weekdays' && day >= 1 && day <= 5) return d;
    if ((when.kind === 'days' || when.kind === 'weekly') && daysOf(when).includes(DAYS[day])) return d;
  }
  return null;
}

export function describe(when) {
  const t = when.time || '09:00';
  if (when.kind === 'once') return `once, ${new Date(when.at).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
  if (when.kind === 'hours') return `every ${when.every || 1} h${when.every > 1 ? '' : 'our'}, from ${t}`;
  if (when.kind === 'daily') return `every day at ${t}`;
  if (when.kind === 'weekdays') return `weekdays at ${t}`;
  const days = ORDER.filter((d) => daysOf(when).includes(d)).map((d) => DAY_NAMES[d]);
  const list = days.length > 1 ? `${days.slice(0, -1).join(', ')} and ${days.at(-1)}` : days[0];
  return `every ${list} at ${t}`;
}

// "When" as one short line, for lpf (the chef's way to set a timer):
//   weekdays 09:00 · daily 18:30 · tue,thu 09:00 · every 4h from 08:00
//   once: in 2h · in 30m · 18:00 · tomorrow 09:00 · once 2026-12-24 09:00
// A repeating timer's time may be left out: 09:00.
export function parseWhen(text, now = new Date()) {
  const w = String(text || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const time = (x) => {
    if (x === undefined) return '09:00';
    if (!/^\d{1,2}:\d{2}$/.test(x)) throw bad(`"${x}" is not a time: a time looks like 09:00`);
    return x.padStart(5, '0');
  };
  const once = (d) => ({ kind: 'once', at: d.toISOString() });
  if (w[0] === 'once' && !/^\d{4}-/.test(w[1] || '')) w.shift(); // "once in 2h", "once 18:00"
  const [head, ...rest] = w;
  const rel = /^in$/.test(head) && /^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hours?|d|days?)?$/.exec(rest.join(''));
  if (rel) return once(new Date(now.getTime() + Number(rel[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[(rel[2] || 'm')[0]]));
  if (head === 'in') throw bad('in needs a length, like: in 2h, in 30m or in 1d');
  if (/^\d{1,2}:\d{2}$/.test(head || '') && !rest.length) {
    const d = at(now, time(head));
    if (d <= now) d.setDate(d.getDate() + 1);
    return once(d);
  }
  if (head === 'today' || head === 'tomorrow') {
    const d = at(now, time(rest[0]));
    if (head === 'tomorrow') d.setDate(d.getDate() + 1);
    if (d <= now) throw bad(`${text} has passed`);
    return once(d);
  }
  if (head === 'once') {
    const at = new Date(rest.join('T').replace(/T+/g, 'T'));
    if (Number.isNaN(at.getTime())) throw bad('once needs a date and time, like: once 2026-12-24 09:00');
    return { kind: 'once', at: at.toISOString() };
  }
  if (head === 'daily' || head === 'weekdays') return { kind: head, time: time(rest[0]) };
  if (head === 'every') {
    const m = /^(\d+)h?$/.exec(rest[0] || '');
    if (!m) throw bad('every needs a number of hours, like: every 4h from 08:00');
    const from = rest[1] === 'from' ? rest[2] : rest[1];
    return { kind: 'hours', every: Number(m[1]), time: time(from) };
  }
  const days = (head || '').split(',').map((d) => d.slice(0, 3));
  if (days.length && days.every((d) => DAYS.includes(d))) return { kind: 'days', days, time: time(rest[0]) };
  throw bad(`lpf does not understand when "${text}". Try: in 2h, 18:00, tomorrow 09:00, weekdays 09:00, daily 18:30, tue,thu 09:00, every 4h from 08:00, or once 2026-12-24 09:00`);
}

// A timer's last runs, the missed ones too, newest first: the board lists them in the timer.
const RUNS_KEPT = 5;
const note = (s, run) => { s.history = [run, ...(s.history || [])].slice(0, RUNS_KEPT); };

const when = (iso) => new Date(iso).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export class Schedule {
  constructor(kitchen) {
    this.k = kitchen;
    this.k.s.schedules ||= [];
    // Named like tickets (timer-3fa1c), timers from before too (they were s1, s2, …).
    const old = this.list.filter((s) => /^s\d+$/.test(s.id));
    for (const s of old) s.id = this.newId();
    delete this.k.s.nextSchedule;
    if (old.length) this.k.store.save(`the timers are named like tickets: ${this.list.map((s) => s.id).join(', ')}`);
    // Timers from when a reminder was a kind of its own: it is a message to the chef now.
    for (const s of this.list) if ('reminder' in s) { if (s.reminder) s.text = `Remind ${this.k.patron}: ${s.text}`; delete s.reminder; }
    // Timers are not paused any more (deleted, and added again later): one paused from
    // before is gone, and so is a one-off that ran. A missed one waits for the patron.
    const off = this.list.filter((s) => !s.enabled && !s.missed);
    if (off.length) {
      this.k.s.schedules = this.list.filter((s) => !off.includes(s));
      this.k.store.save(`timers no longer pause: deleted ${off.map((s) => s.id).join(', ')}`);
    }
  }

  get list() { return this.k.s.schedules; }

  newId() {
    let id;
    do id = `timer-${randomBytes(3).toString('hex').slice(0, 5)}`; while (this.list.some((x) => x.id === id));
    return id;
  }

  check(b) {
    if (!b.title?.trim()) throw bad('a scheduled task needs a name');
    if (!['ticket', 'tell'].includes(b.what)) throw bad('a scheduled task either writes a ticket or tells the chef');
    const to = b.what === 'tell' ? (b.to || 'chef') : null;
    if (to) this.k.member(to);
    if (!b.text?.trim() && b.what === 'tell') throw bad('what should the chef be told?');
    const w = b.when || {};
    if (!['once', 'daily', 'weekdays', 'days', 'hours'].includes(w.kind)) throw bad('when should it run?');
    if (w.kind !== 'once' && !/^\d{1,2}:\d{2}$/.test(w.time || '')) throw bad('a time looks like 09:00');
    if (w.kind === 'once' && !(new Date(w.at) > new Date())) throw bad('pick a time in the future');
    const days = [...new Set(w.days || [])];
    if (w.kind === 'days' && (!days.length || days.some((d) => !DAYS.includes(d)))) throw bad('pick at least one day');
    const grade = b.grade || 'simple';
    if (b.what === 'ticket' && !['simple', 'classic', 'exquisite'].includes(grade)) throw bad('a ticket is simple, classic or exquisite');
    return {
      title: b.title.trim(), what: b.what, to, text: (b.text || '').trim(),
      grade: b.what === 'ticket' ? grade : undefined,
      // A follow-up later: the ticket it follows, whose ingredients it is cooked with.
      follows: b.what === 'ticket' && b.follows ? String(b.follows) : undefined,
      // The ingredients its ticket is cooked with, as picked (none: an empty list); not given: the kitchen's own.
      ingredients: b.what === 'ticket' && Array.isArray(b.ingredients) ? b.ingredients.map(String) : undefined,
      when: { kind: w.kind, time: w.time, days: w.kind === 'days' ? ORDER.filter((d) => days.includes(d)) : undefined, every: Number(w.every) || undefined, at: w.at },
    };
  }

  save(b) {
    const fields = this.check(b);
    let s = b.id && this.list.find((x) => x.id === b.id);
    if (!s) {
      s = { id: this.newId(), enabled: true, createdAt: new Date().toISOString(), lastRun: null, lastResult: null, runs: 0 };
      this.list.push(s);
    }
    Object.assign(s, fields);
    s.missed = null;
    s.nextRun = s.enabled ? nextRun(s.when)?.toISOString() ?? null : null;
    this.k.store.save(`${b.by === 'chef' ? 'the chef' : 'the patron'} scheduled ${s.id}: ${s.title}`);
    return s;
  }

  find(id) {
    const s = this.list.find((x) => x.id === id);
    if (!s) throw Object.assign(new Error(`no scheduled task ${id}`), { status: 404 });
    return s;
  }

  remove(id) {
    this.find(id);
    this.k.s.schedules = this.list.filter((x) => x.id !== id);
    this.k.store.save();
  }

  async run(id) {
    const s = this.find(id);
    s.missed = null;
    let order;
    try {
      if (s.what === 'ticket') {
        const parent = s.follows && this.k.store.task(s.follows);
        const t = this.k.addTicket({ title: s.title, body: s.text, grade: s.grade || 'simple', by: `schedule ${s.id}`,
          ...(parent ? { ingredients: parent.ingredients } : s.ingredients ? { ingredients: s.ingredients } : {}) });
        order = t.id;
        s.lastResult = `queued ${t.id}`;
      } else {
        await this.k.tellCrew(s.to, `(${s.id}: ${s.title}) ${s.text}`, [], { from: 'kitchen', shown: `Timer: ${s.title}` });
        s.lastResult = `told the ${this.k.member(s.to).name.toLowerCase()}`;
      }
    } catch (e) {
      s.lastResult = `failed: ${e.message}`;
    }
    s.lastRun = new Date().toISOString();
    note(s, { at: s.lastRun, result: s.lastResult, ...(order ? { order } : {}) });
    s.runs++;
    s.nextRun = s.enabled ? nextRun(s.when)?.toISOString() ?? null : null;
    if (s.when.kind === 'once') s.enabled = false;
    // A one-off is gone once it has run (no pausing, so nothing to keep it for).
    if (s.when.kind === 'once' && !s.lastResult.startsWith('failed')) this.k.s.schedules = this.list.filter((x) => x !== s);
    this.k.store.save(`scheduled ${s.id} ran: ${s.lastResult}`);
    return s;
  }

  // greet: on opening, the chef also names the timers still missed from before.
  async tick({ greet = false } = {}) {
    const nowMs = Date.now();
    const missed = [];
    for (const s of [...this.list]) {
      if (!s.enabled || !s.nextRun || Date.parse(s.nextRun) > nowMs) continue;
      if (nowMs - Date.parse(s.nextRun) <= ON_TIME_MS) await this.run(s.id);
      else missed.push(this.skip(s));
    }
    const open = this.list.filter((s) => s.missed);
    if (missed.length || (greet && open.length)) this.tellMissed(open);
  }

  // Missed: no late run, and no queue of them: a repeating timer keeps only its
  // last missed time. The next run is the next time to come. The timer says so
  // until it runs again or the patron lets it go, and the chef tells the patron.
  skip(s) {
    const due = s.nextRun;
    s.missed = { at: due };
    s.lastResult = `missed ${when(due)}: skipped`;
    note(s, { at: due, missed: true });
    if (s.when.kind === 'once') { s.enabled = false; s.nextRun = null; }
    else s.nextRun = nextRun(s.when)?.toISOString() ?? null;
    this.k.store.save(`scheduled ${s.id} ${s.lastResult}`);
    return s;
  }

  seen(id) {
    const s = this.find(id);
    s.missed = null;
    if (s.when.kind === 'once' && !s.enabled) this.k.s.schedules = this.list.filter((x) => x !== s);
    this.k.store.save();
  }

  // The chef's word on missed timers: written by the kitchen, not the model, the
  // same every time. The board puts a button under it for each timer still missed.
  tellMissed(list) {
    const n = list.length;
    const line = (s) => `- **${s.title}**, due ${when(s.missed.at)}: ${s.what === 'ticket' ? `queues ${s.grade === 'exquisite' ? 'an' : 'a'} ${s.grade || 'simple'} ticket` : (s.to === 'chef' ? `a word for me: "${s.text}"` : `tells the ${this.k.member(s.to).name.toLowerCase()}: "${s.text}"`)}`;
    const text = `${n === 1 ? 'One timer' : `${n} timers`} came due while the kitchen was closed, and did not run:\n\n${list.map(line).join('\n')}\n\n`
      + (n === 1 ? 'Shall I run it now, or let it wait for its next time?' : 'For each: shall I run it now, or let it wait for its next time?');
    this.k.s.chat.push({ at: new Date().toISOString(), with: 'chef', from: 'chef', text, timers: list.map((s) => s.id) });
    this.k.store.save(`the chef named ${n} missed timer${n === 1 ? '' : 's'}`);
  }
}
