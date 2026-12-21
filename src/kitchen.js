// The expediter: it runs the line. Tickets wait on the rail in the patron's
// order and are fired onto the stove while a burner is free. On the stove, one
// agent takes a ticket all the way: fix, test, screenshots, a draft PR with the
// proof, and the PR looked after until it is green. The steps are its brief,
// not stations: the kitchen hears from it once, when it thinks it is done, and
// the ticket goes to tasting, where the patron reviews the draft PR. Merged
// means served. An agent that stops without reporting is the patron's to see,
// at the pass.

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import * as H from './herdr.js';
import { HOME, loadConfig, saveConfig } from './store.js';
import { stoveBrief, crewBriefs, byTimer } from './briefs.js';
import { choose, seedKitchen, tastingDir, worktreeDir, scratchDir } from './ingredients.js';
import { HARNESSES, harness, startArgs } from './harness.js';
import os from 'node:os';
import { randomBytes, createHash } from 'node:crypto';
import { LPF, URL_BASE } from './paths.js';
import { changes, prChanges } from './changes.js';
import { unsent } from './term.js';

// What every agent's pane gets: where the kitchen is, and lpf on its PATH, so
// an agent can call it by name.
const agentEnv = (extra) => ({ ...extra, LPF_URL: URL_BASE, PATH: `${path.dirname(LPF)}:${process.env.PATH}` });

// label: the name of their herdr workspace, beside the tickets' (order-3fa1c …).
export const CREW = [
  { id: 'chef', name: 'Chef de cuisine', label: 'lpf-chef-de-cuisine', initials: 'C', about: 'the software cook: knows the code, researches, turns your asks into tickets, and keeps the line and its timers' },
];

export const STATIONS = [
  { id: 'tickets', name: 'Queued', who: 'waiting for an agent' },
  { id: 'stove', name: 'Cooking', who: 'agents at work', agent: true },
  { id: 'tasting', name: 'Ready', who: 'for your review', patron: true },
  { id: 'served', name: 'Done', who: 'finished' },
];
const STATION = Object.fromEntries(STATIONS.map((s) => [s.id, s]));

// How fine a ticket is cooked: the model its agent runs on, by the harness's
// names. Each harness has its own defaults (src/harness.js); Settings changes them.
export const GRADES = ['simple', 'classic', 'exquisite'];

// Grades and the staff's models are kept per harness in config.json
// ({ "claude": {...}, "opencode": {...} }), since a model's name means nothing
// to the other. A config from before keeps its plain values as Claude Code's.
const perHarness = (v) => (v && Object.values(v).some((x) => typeof x === 'string') ? { claude: v } : { ...v });

// How long an agent may stop before the pass calls the patron: idle (or done)
// without a report for two minutes; at a prompt (blocked) for twenty seconds,
// since auto mode often answers its own prompt in a few. herdr's word that an
// agent is gone counts on the second look, not the first.
const IDLE_NO_REPORT_MS = 120_000;
const BLOCKED_MS = 20_000;
const BACK_TO_REVIEW_MS = Number(process.env.LPF_REST_MS) || 30_000; // LPF_REST_MS: for the tests

const run = (cmd, args, opts = {}) =>
  new Promise((resolve) =>
    execFile(cmd, args, { maxBuffer: 32 << 20, timeout: 30_000, ...opts }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: stdout, err: stderr || err?.message })));

const now = () => new Date().toISOString();
// Start flags as typed: split on spaces, a quoted part kept whole.
const splitArgs = (s) => (String(s).match(/"[^"]*"|'[^']*'|\S+/g) || []).map((a) => a.replace(/^(["'])(.*)\1$/, '$2'));

export class Kitchen {
  constructor(store, cfg) {
    this.store = store;
    this.cfg = { parallel: 3, ...cfg };
    this.cfg.grades = perHarness(cfg.grades);
    this.cfg.models = perHarness(cfg.models);
    this.starting = new Set();
    this.arriving = new Map();
    this.patron = this.cfg.patron || os.userInfo().username;
    // Kitchens from before the crew had one chef and one chat.
    this.s.crew ||= {};
    this.s.read ||= {};
    if (this.s.chef) this.s.crew.chef = this.s.chef;
    delete this.s.chef;
    for (const c of this.s.chat) if (!c.with) { c.with = 'chef'; if (c.from === 'chef') c.from = 'chef'; }
    // Orders from when there were two grades: "simple" was the model "classic" is now.
    if (!this.s.threeGrades) {
      for (const t of this.s.tasks) if (t.grade === 'simple') t.grade = 'classic';
      this.s.threeGrades = true;
    }
    // Nothing is half-started when the kitchen opens: a start the last run did
    // not finish is gone, so it is started again (the stove) or on the next word (the staff).
    for (const c of Object.values(this.s.crew)) if (c.status === 'starting') c.status = 'gone';
    for (const t of this.s.tasks) {
      if (t.agent?.status !== 'starting') continue;
      if (t.agent.workspace) H.closeWorkspace(t.agent.workspace).catch(() => {});
      else if (t.agent.tab) H.closeTab(t.agent.tab).catch(() => {});
      t.agent = null;
    }
    // Kitchens from before the short line: everything past the stove waits for the patron's review.
    // There is no trash any more: what was discarded is done.
    for (const t of this.s.tasks) if (t.station === 'discarded') { t.station = 'served'; t.servedAt = t.discardedAt || t.movedAt; }
    for (const t of this.s.tasks) if (!STATION[t.station]) { t.station = 'tasting'; t.agent = null; t.needs = null; }
    // A start that failed after its ticket moved on left "could not start" on it: only the stove waits for a start.
    for (const t of this.s.tasks) if (t.station !== 'stove' && t.needs?.kind === 'error') t.needs = null;
    this.lastScreenCheck = new Map();
    fs.mkdirSync(path.join(HOME, 'briefs'), { recursive: true });
    fs.mkdirSync(path.join(HOME, 'files'), { recursive: true });
    seedKitchen();
  }

  get s() { return this.store.state; }

  // The settings the patron can change while the kitchen runs. They are
  // written to config.json and take effect at once: capacities at the next
  // tick, a model for the next agent started. The chef's research vault is
  // "vault" in config.json, not a setting here.
  updateSettings(b) {
    const bad = (m) => Object.assign(new Error(m), { status: 400 });
    const model = (m) => {
      const v = String(m || '').trim();
      if (v && !/^[\w.[\]:@/-]+$/.test(v)) throw bad(`"${v}" is not a model name`);
      return v;
    };
    const next = {};
    if (b.parallel !== undefined) {
      const n = Number(b.parallel);
      if (!Number.isInteger(n) || n < 1 || n > 12) throw bad('the stove takes 1 to 12 at a time');
      next.parallel = n;
    }
    if (b.startDelay !== undefined) {
      const n = b.startDelay === '' || b.startDelay === null ? 10 : Number(b.startDelay);
      if (!Number.isInteger(n) || n < 0 || n > 120) throw bad('the wait before an agent\'s first message is 0 to 120 seconds');
      next.startDelay = n === 10 ? undefined : n;
    }
    // A new harness starts from its own models: the form's are the old one's.
    const switching = b.harness !== undefined && b.harness !== this.h.id;
    if (switching) {
      if (!HARNESSES[b.harness]) throw bad(`lpf does not know the coding agent "${b.harness}"`);
      next.harness = b.harness;
    }
    // The coding agent's own options: start flags and the usage-limit text. Only what differs from lpf's defaults is kept.
    if (b.agent && !switching) {
      const id = this.h.id, base = HARNESSES[id], o = {};
      const args = splitArgs(b.agent.args ?? '');
      if (args.join('\u0000') !== base.args.join('\u0000')) o.args = args;
      if (b.agent.usageLimit !== undefined) {
        const v = String(b.agent.usageLimit).trim();
        try { new RegExp(v, 'i'); } catch (e) { throw bad(`the usage-limit text is not a pattern: ${e.message}`); }
        if (v !== base.usageLimit.source) o.usageLimit = v;
      }
      next.harnesses = { ...this.cfg.harnesses, [id]: o };
      if (!Object.keys(o).length) delete next.harnesses[id];
    }
    if (b.grades && !switching) {
      const mine = {};
      for (const g of GRADES) {
        const v = model(b.grades[g]);
        if (v && v !== this.h.grades[g]) mine[g] = v;
      }
      next.grades = { ...this.cfg.grades, [this.h.id]: mine };
    }
    if (b.models && !switching) {
      const mine = {};
      for (const [role, m] of Object.entries(b.models)) {
        if (!CREW.some((c) => c.id === role)) continue; // the chef's, and no one else's
        const v = model(m);
        if (v) mine[role] = v;
      }
      next.models = { ...this.cfg.models, [this.h.id]: mine };
    }
    // An effort per grade and for the chef, kept per harness like the models.
    // Empty is the harness's own default: no flag at all.
    if (b.efforts && !switching) {
      const mine = {};
      for (const [key, e] of Object.entries(b.efforts)) {
        if (!GRADES.includes(key) && !CREW.some((c) => c.id === key)) continue;
        const v = String(e || '').trim();
        if (v && !/^[\w-]+$/.test(v)) throw bad(`"${v}" is not an effort`);
        if (v) mine[key] = v;
      }
      next.efforts = { ...this.cfg.efforts, [this.h.id]: mine };
    }
    saveConfig({ ...loadConfig(), ...next });
    Object.assign(this.cfg, next);
    if (switching) {
      // What could not start is tried again, on the new coding agent.
      for (const t of this.s.tasks) if (t.needs?.kind === 'error') t.needs = null;
      const failed = Object.entries(this.s.crew).filter(([, c]) => c.status === 'failed' || c.status === 'gone').map(([id]) => id);
      if (this.cfg.chef !== false && !failed.includes('chef') && !this.s.crew.chef) failed.push('chef');
      for (const id of failed) if (id === 'chef' || this.s.crew[id]) this.ensureCrew(id).catch(() => {});
    }
    this.store.save(`the patron changed the settings${switching ? ` to ${this.h.name}` : ''}`);
    this.tick();
    return this.settings();
  }

  settings() {
    const h = this.h;
    return { parallel: this.cfg.parallel, startDelay: this.cfg.startDelay ?? 10, grades: this.grades(), models: this.cfg.models[h.id] || {}, efforts: this.efforts(),
      harness: h.id, harnessName: h.name, harnesses: Object.entries(HARNESSES).map(([id, x]) => ({ id, name: x.name })),
      modelNames: h.models, modelHint: h.modelHint, effortNames: h.efforts, effortHint: h.effortHint,
      agent: this.agentOptions(h), agentDefaults: this.agentOptions(HARNESSES[h.id]) };
  }

  // A harness's own options as the form shows them.
  agentOptions(h) {
    return { args: h.args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' '), usageLimit: h.usageLimit?.source || '' };
  }

  // The coding agent new agents run on; an agent keeps the one it started with.
  get h() { return harness(this.cfg.harness, this.cfg.harnesses); }
  hOf(holder) { return harness(holder?.harness || 'claude', this.cfg.harnesses); }
  grades() { return { ...this.h.grades, ...this.cfg.grades[this.h.id] }; }
  // How hard each grade's model (and the chef's) thinks; none set is the harness's default.
  // A coding agent that takes no effort (opencode) has none.
  efforts() { return this.h.efforts.length ? { ...this.cfg.efforts?.[this.h.id] } : {}; }
  say(holder, text) { return H.prompt(holder.name, text, this.hOf(holder)); }
  tasks(station) { return this.s.tasks.filter((t) => t.station === station); }

  must(id) {
    const t = this.store.task(id);
    if (!t) throw Object.assign(new Error(`no ticket ${id}`), { status: 404 });
    return t;
  }

  // --- tickets --------------------------------------------------------------

  addTicket({ title, body = '', grade = 'simple', by = 'patron', ingredients }) {
    // An order needs no title: it is named by its id, and the list shows the
    // start of what was asked. The chef and the timers may still give one.
    const first = ((body || '').split('\n').find((l) => l.trim()) || '').trim();
    title = title?.trim() || (first.length > 90 ? `${first.slice(0, 89)}…` : first);
    if (!title) throw Object.assign(new Error('say what to cook'), { status: 400 });
    if (!GRADES.includes(grade)) throw Object.assign(new Error('a ticket is simple, classic or exquisite'), { status: 400 });
    const how = choose({ ingredients });
    // A ticket that names an order (order-3fa1c) follows up on it: it gets that
    // order's context, and starts from its branch.
    const from = [...new Set((body || '').match(/\border-[0-9a-f]{5}\b/g) || [])].filter((x) => this.store.task(x));
    let id;
    do id = `order-${randomBytes(3).toString('hex').slice(0, 5)}`; while (this.store.task(id));
    const order = Math.max(0, ...this.tasks('tickets').map((t) => t.order ?? 0)) + 1;
    const t = { id, title, body: body.trim(), grade, station: 'tickets', order, notes: [], rounds: 0,
      createdAt: now(), movedAt: now(), by, needs: null, agent: null, worktree: null, pr: null, ...how, ...(from.length ? { from } : {}) };
    this.s.tasks.push(t);
    this.store.save(`${by} wrote ticket ${id} (${grade}${how.ingredients.length ? `, with ${how.ingredients.join(', ')}` : ''}): ${t.title}`);
    this.tick();
    return t;
  }

  reorder(ids) {
    ids.forEach((id, i) => { const t = this.store.task(id); if (t?.station === 'tickets') t.order = i + 1; });
    this.store.save('the patron reordered the tickets');
  }

  // --- moving tickets -------------------------------------------------------

  // Cleaning as you go: when the kitchen opens, it closes the herdr workspaces
  // it left behind. Only its own kind, by the label it gives them (a ticket's id
  // first, or a staff name) and only where it works (its repo, its worktrees),
  // and never one a ticket or the staff still holds. Other kitchens and the
  // patron's own workspaces are left alone.
  async tidy() {
    const [list, panes] = await Promise.all([H.workspaces(), H.panes()]);
    // An agent on its way has a workspace not yet written down: tidy another time.
    if (this.starting.size || this.arriving.size) return [];
    const held = new Set([
      ...this.s.tasks.flatMap((t) => [t.agent?.workspace, t.worktree?.workspace]),
      ...Object.values(this.s.crew).map((c) => c.workspace),
    ].filter(Boolean));
    const ours = (label) => /^order-[0-9a-f]{5}\b/.test(label || '') ? !!this.store.task(label.slice(0, 11)) : CREW.some((c) => c.label === label || c.name === label); // by name: from before they had a label
    const here = [this.cfg.repo, HOME].filter(Boolean).map((d) => fs.realpathSync.native(d));
    const inside = (dir) => { try { const d = fs.realpathSync.native(dir); return here.some((h) => d === h || d.startsWith(`${h}/`)); } catch { return false; } };
    const closed = [];
    for (const w of list) {
      if (held.has(w.workspace_id) || !ours(w.label)) continue;
      const mine = panes.filter((p) => p.pane_id.startsWith(`${w.workspace_id}:`));
      if (!mine.length || !mine.every((p) => inside(p.cwd))) continue;
      if (mine.some((p) => p.agent_status === 'working')) continue; // never one at work
      try { await H.herdr(['workspace', 'close', w.workspace_id]); } catch { continue; }
      closed.push(`${w.workspace_id} (${w.label})`);
    }
    if (closed.length) this.store.save(`the kitchen tidied up ${closed.length} workspace${closed.length > 1 ? 's' : ''} left behind: ${closed.join(', ')}`);
    return closed;
  }

  note(t, by, kind, text) {
    if (text?.trim()) t.notes.push({ at: now(), by, kind, text: text.trim() });
  }


  // Moving on stops the agent, except to review (its agent stays, for the patron
  // to talk to in its terminal) and back from review to the same agent.
  async move(t, station, what, { keep = false } = {}) {
    if (t.agent && !keep) await this.stopAgent(t);
    t.station = station;
    t.movedAt = now();
    t.needs = null;
    if (station === 'served') { t.servedAt = now(); await this.clearTable(t); }
    this.store.save(what);
    this.tick();
  }

  async stopAgent(t) {
    if (t.agent?.workspace) await H.closeWorkspace(t.agent.workspace);
    else if (t.agent?.tab) await H.closeTab(t.agent.tab);
    t.agent = null;
  }

  // Served or thrown out. Worktrees are the cook's own (its worktree skill
  // makes and removes them); lpf only closes a herdr workspace an older ticket left.
  async clearTable(t) {
    if (t.worktree?.workspace) await H.closeWorkspace(t.worktree.workspace);
  }

  // The stove agent's one report: done, with its draft PR (or its branch, in a
  // repository with no remote). Only a ticket on the stove can be done, so a
  // late report cannot move a ticket twice.
  async report(id, kind, a = {}) {
    const t = this.must(id);
    if (!['done', 'callback'].includes(kind)) throw Object.assign(new Error(`unknown report ${kind}`), { status: 400 });
    // A second report from review (asked for a change, it was quick) is welcome too.
    if (!['stove', 'tasting'].includes(t.station)) throw Object.assign(new Error(`${id} is not on the stove`), { status: 409 });
    // Call and callback: what the cook will do, said back before it cooks.
    if (kind === 'callback') {
      const text = String(a.text || '').trim().slice(0, 600);
      if (!text) throw Object.assign(new Error('say what you will do'), { status: 400 });
      t.callback = { text, at: now(), round: t.rounds };
      this.note(t, 'cook', 'callback', text);
      this.store.save(`${id}: the cook called back`);
      return t;
    }
    // One PR, or one per repository in a folder of them.
    const prs = [...(a.prs || []), a.pr].filter((u) => typeof u === 'string' && /^https?:\/\//.test(u));
    // Quiet: a timer's run with nothing new goes straight to Done, so the pass
    // only holds what needs the patron. Only a timer's ticket, and never with a PR.
    if (a.quiet) {
      if (!byTimer(t)) throw Object.assign(new Error(`${id} is not a timer's ticket: report it without --quiet, for the patron to review`), { status: 409 });
      if (prs.length) throw Object.assign(new Error('a PR is news: report it without --quiet'), { status: 400 });
      t.report = { text: a.text || '', at: now(), quiet: true };
      this.note(t, 'cook', 'done', [a.text, '(quietly: nothing new, so straight to Done)'].filter(Boolean).join('\n'));
      await this.move(t, 'served', `${id} is done, quietly: nothing new`);
      return t;
    }
    if (prs.length) { t.prs = [...new Set(prs)]; t.pr = t.prs[0]; }
    const tree = (t.ingredients || []).some((i) => i.startsWith('worktree'));
    const said = t.prs?.length ? t.prs.map((u) => `PR: ${u}`).join('\n') : tree ? 'No PR: the branch is ready.' : '';
    t.report = { text: a.text || '', at: now() };
    t.backFromReview = false;
    t.unreported = null;
    t.merged = false;
    if (t.agent) t.agent.restedInReview = false;
    this.note(t, 'cook', 'done', [said, a.text].filter(Boolean).join('\n'));
    if (t.station === 'tasting') { t.movedAt = now(); this.store.save(`${id} reported again`); }
    else await this.move(t, 'tasting', `${id} is done${t.pr ? `: ${t.prs.join(' ')}` : ''}; to tasting`, { keep: true });
    return t;
  }

  // A message to a ticket's agent, from the board.
  async reply(id, words) {
    const t = this.must(id);
    if (!t.agent?.name) throw Object.assign(new Error(`${id} has no agent`), { status: 409 });
    if (!words?.trim()) throw Object.assign(new Error('say something'), { status: 400 });
    this.note(t, 'patron', 'said', words);
    await this.say(t.agent, `The patron says: ${words}`);
    t.agent.idleSince = null;
    t.agent.idleNoReport = false;
    this.store.save(`the patron spoke to the agent on ${id}`);
  }

  // Done, from anywhere: the one way a ticket ends. Its agent stops; its
  // branch, notes and card stay.
  async served(id) {
    const t = this.must(id);
    if (t.station === 'served') return;
    await this.move(t, 'served', `${id} is done`);
  }

  // The patron's word on an order, wherever it is: on the rail it joins the
  // order for the agent that takes it; on the stove or at tasting it goes to
  // its agent at once. Something more on a done order is a follow-up ticket.
  async feedback(id, words) {
    const t = this.must(id);
    if (!words?.trim()) throw Object.assign(new Error('say something'), { status: 400 });
    if (['stove', 'tasting'].includes(t.station) && t.agent?.name && !['starting', 'gone'].includes(t.agent.status)) return this.reply(id, words);
    if (t.station === 'tickets' || t.station === 'stove') {
      this.note(t, 'patron', 'feedback', words);
      this.store.save(`the patron added to ${id}`);
      return t;
    }
    throw Object.assign(new Error(`${id} has no agent: follow up on it with a new ticket`), { status: 409 });
  }

  // Every agent paused by a usage limit carries on: the board's one button for
  // them all, once the limit has passed. The chef too.
  async resumeAll() {
    let resumed = 0;
    for (const a of [...this.s.tasks.map((t) => t.agent), ...Object.values(this.s.crew)]) {
      if (!a?.paused || !a.name) continue;
      await this.say(a, 'continue').catch(() => {});
      a.paused = false;
      resumed++;
    }
    if (resumed) this.store.save(`the patron resumed ${resumed} paused agent${resumed > 1 ? 's' : ''}`);
    return { resumed };
  }

  // Restart: one button that does the right thing. Could not start: try again.
  // Paused by a usage limit: carry on. Otherwise (gone, stuck, wrong turn): a
  // new agent goes on from the same branch, with the notes so far.
  async restart(id) {
    const t = this.must(id);
    if (t.needs?.kind === 'error') {
      t.needs = null;
      this.store.save(`trying ${id} again`);
      this.tick();
      return { did: 'retry' };
    }
    if (t.station !== 'stove') throw Object.assign(new Error(`${id} is not on the stove`), { status: 409 });
    if (t.agent?.paused) {
      await this.say(t.agent, 'continue').catch(() => {});
      t.agent.paused = false;
      this.store.save(`${id} carries on after the usage limit`);
      return { did: 'resume' };
    }
    const gone = t.agent?.status === 'gone';
    await this.stopAgent(t);
    this.note(t, 'kitchen', 'restart', `${gone ? 'The last agent was gone.' : `${this.patron} restarted it.`} A new agent goes on from the same branch: look at what is there before you start.`);
    this.store.save(`a new agent for ${id}`);
    this.tick();
    return { did: 'new' };
  }

  // --- firing and starting --------------------------------------------------

  burners() { return this.tasks('stove').length + this.tasks('tasting').filter((t) => t.agent).length; }

  tick() {
    if (this.ticking) { this.again = true; return; }
    this.ticking = true;
    this.fire()
      .catch((e) => console.error('expediter:', e))
      .finally(() => { this.ticking = false; if (this.again) { this.again = false; this.tick(); } });
  }

  async fire() {
    // Tickets go onto the stove in the patron's order while a burner is free.
    // A burner is one live agent: cooking, or waiting in review. Reviews that
    // pile up hold the rail: finish before you start.
    const rail = this.tasks('tickets').sort((a, b) => a.order - b.order);
    for (const t of rail) {
      if (this.burners() >= this.cfg.parallel) break;
      t.station = 'stove';
      t.movedAt = now();
      this.store.save(`fired ${t.id} onto the stove`);
    }
    // Every ticket on the stove has its agent, or is starting one.
    for (const t of this.tasks('stove')) {
      // A ticket whose start failed waits for the patron (discard, or retry).
      if (t.agent || t.needs || this.starting.has(t.id)) continue;
      this.starting.add(t.id);
      this.startStove(t)
        .catch(async (e) => {
          // Its workspace (or tab) is closed: a failed start leaves nothing open in herdr.
          await this.stopAgent(t).catch(() => {});
          t.agent = null;
          // Moved on while it started (Done, back to the queue): nothing waits for the patron.
          if (t.station === 'stove') t.needs = { kind: 'error', text: 'The cook could not start.', detail: e.message, at: now() };
          this.store.save(`could not start a line cook on ${t.id}`);
        })
        .finally(() => this.starting.delete(t.id));
    }
  }

  // A follow-up starts from the branch of the order it names, when that branch
  // is there: the work so far is in it. Otherwise, from the base.
  async baseFor(t) {
    for (const id of t.from || []) {
      const b = this.store.task(id)?.worktree?.branch;
      if (b && (await run('git', ['-C', this.cfg.repo, 'rev-parse', '--verify', '-q', `refs/heads/${b}`])).ok) return b;
    }
    return this.cfg.base;
  }

  // What a follow-up is told of the orders it names: each one's ask, what came of it, its branch and PRs.
  parentsOf(t) {
    return (t.from || []).map((id) => this.store.task(id)).filter(Boolean).map((p) => {
      const card = path.join(tastingDir(p.id), 'card.md');
      return { ...p, card: fs.existsSync(card) ? fs.readFileSync(card, 'utf8').slice(0, 20_000) : null };
    });
  }

  async startStove(t) {
    // lpf makes no worktrees: the cook starts in the repository (or the folder)
    // and makes its own, in the project's folder under ~/.lepetitfour. lpf notes the
    // branch and the place, so the board can show its changes and follow-ups start from it.
    const tree = (t.ingredients || []).some((i) => i.startsWith('worktree'));
    if (tree && !this.cfg.folder) t.worktree = { branch: t.worktree?.branch || `kitchen/${t.id}`, path: worktreeDir(this.cfg, t.id) };
    fs.mkdirSync(tastingDir(t.id), { recursive: true });
    fs.mkdirSync(scratchDir(this.cfg, t.id), { recursive: true });
    fs.mkdirSync(path.dirname(worktreeDir(this.cfg, t.id)), { recursive: true });
    t.runs = (t.runs || 0) + 1;
    // Unique across kitchens and restarts: herdr names are global.
    const name = `lpf-${t.id}-${t.runs}-${Date.now().toString(36).slice(-4)}`;
    const h = this.h;
    const model = this.grades()[t.grade || 'simple'];
    const effort = this.efforts()[t.grade || 'simple'] || null;
    const env = agentEnv({ ...h.env, LPF_TICKET: t.id });
    // In a folder, each agent has a herdr workspace of its own there, closed when it stops.
    const label = `${t.id} ${t.title}`.slice(0, 40);
    const tab = await H.createWorkspace({ cwd: this.cfg.repo, label, env });
    t.agent = { name, tab: tab.tab, pane: tab.pane, workspace: tab.workspace, harness: h.id, model, ...(effort ? { effort } : {}), startedAt: now(), status: 'starting' };
    this.store.save(`a line cook takes ${t.id} (${model}${effort ? `, ${effort} effort` : ''})`);
    const brief = path.join(HOME, 'briefs', `${name}.md`);
    const text = stoveBrief(t, this.cfg, this.parentsOf(t), t.worktree ? await this.baseFor(t) : null);
    fs.writeFileSync(brief, text);
    await H.startAgent({ name, pane: tab.pane, h, wait: this.cfg.startDelay ?? 10, args: startArgs(h, model, effort), firstPrompt: h.briefInline ? text : `Read ${brief} and follow it.` });
    if (t.agent?.name === name) { t.agent.status = 'working'; this.store.save(); }
  }

  // --- watching the floor ---------------------------------------------------

  // herdr says what each agent is doing; the kitchen keeps that on the ticket
  // so the board says "cooking", "stuck at a prompt" or "paused: usage limit"
  // instead of only "running".
  async watch() {
    let list;
    try { list = await H.agents(); } catch { return; }
    const byName = new Map(list.map((a) => [a.name, a]));
    let changed = false;
    const seen = async (holder, name) => {
      const a = byName.get(name);
      let status = a ? a.agent_status : 'gone';
      if (status === 'gone' && holder.status !== 'gone' && !holder.missedOnce) { holder.missedOnce = true; status = holder.status; }
      else if (status !== 'gone') holder.missedOnce = false;
      if (holder.status !== status) {
        // Stopped counts from when it stopped working: idle, done and blocked
        // are all stopped, and going from one to another does not start it again.
        if (status === 'working') holder.idleSince = null;
        else if (!holder.idleSince) holder.idleSince = now();
        holder.status = status;
        changed = true;
      }
      // A stopped agent's screen tells why: the usage limit, or a question.
      if (status !== 'working' && status !== 'gone') {
        const last = this.lastScreenCheck.get(name) || 0;
        if (Date.now() - last > 15_000) {
          this.lastScreenCheck.set(name, Date.now());
          const screen = await H.read(name, 25);
          const h = this.hOf(holder);
          const paused = !!h.usageLimit?.test(screen);
          if (holder.paused !== paused) { holder.paused = paused; changed = true; }
          await H.clearDialog(name, h);
        }
      } else if (holder.paused) { holder.paused = false; changed = true; }
      const idleLong = !!holder.idleSince && !holder.paused && status !== 'gone' && Date.now() - Date.parse(holder.idleSince) > (status === 'blocked' ? BLOCKED_MS : IDLE_NO_REPORT_MS);
      if (holder.idleNoReport !== idleLong) { holder.idleNoReport = idleLong; changed = true; }
    };
    for (const t of this.s.tasks) if (t.agent?.name && !this.starting.has(t.id)) { await seen(t.agent, t.agent.name); await this.followAgent(t); }
    for (const c of Object.values(this.s.crew)) if (c.name && c.status !== 'starting') await seen(c, c.name);
    if (changed) this.store.save();
  }

  // In review the ticket follows its agent. Told to change something, it works
  // again: back to cooking, the same agent. It reports again, back to review; or,
  // only asked a question, it answers and rests, and after a little the ticket
  // goes back to review by itself, once asked whether its report needs an update. An agent still finishing
  // its last words after reporting does not count: it must have rested in review first.
  async followAgent(t) {
    const a = t.agent;
    if (t.station === 'tasting') {
      if (a.status !== 'working') { a.restedInReview = true; return; }
      if (!a.restedInReview) return;
      a.restedInReview = false;
      a.askedToReport = false;
      t.backFromReview = true;
      await this.move(t, 'stove', `${t.id} is cooking again`, { keep: true });
    } else if (t.station === 'stove' && t.backFromReview && ['idle', 'done'].includes(a.status)
      && a.idleSince && Date.now() - Date.parse(a.idleSince) > BACK_TO_REVIEW_MS) {
      // It worked on what the patron said in its terminal and did not report: asked
      // once, so the report does not go stale. Nothing to add, and it rests as before.
      // Not while the patron has words there unsent: they would go out with it.
      if (!a.askedToReport && !a.paused && !unsent(a.name)) {
        a.askedToReport = true;
        a.idleSince = now();
        this.store.save(`${t.id}: asked its agent to bring the report up to date`);
        await this.say(a, `The kitchen (not ${this.patron}): you worked on ${this.patron}'s message and have not reported. If anything came of it (a change, a merge, a note, a finding, a decision), update ${tastingDir(t.id)}/card.md and run \`lpf done ${t.id} "what changed since your last report"\`. If it was only a quick question, do nothing.`).catch(() => {});
        return;
      }
      t.unreported = { at: t.movedAt };
      t.backFromReview = false;
      a.idleNoReport = false;
      await this.move(t, 'tasting', `${t.id} rests: back to review`, { keep: true });
    }
  }

  // A draft PR at tasting is served as soon as the patron merges it. Merged
  // before the cook came back (told to merge it, say), the cook's answer is not
  // read yet: the ticket stays, marked merged, until the patron says Done.
  async watchMerges() {
    for (const t of this.tasks('tasting')) {
      const prs = t.prs || (t.pr ? [t.pr] : []);
      if (!prs.length || t.merged) continue;
      const back = t.movedAt;
      let merged = true, last = '';
      for (const pr of prs) {
        const r = await run('gh', ['pr', 'view', pr, '--json', 'state,mergedAt', '-q', '.state + " " + (.mergedAt // "")'], { cwd: this.cfg.repo });
        const [state, at = ''] = r.out.trim().split(' ');
        if (!(r.ok && state === 'MERGED')) { merged = false; break; }
        if (at > last) last = at;
      }
      // While gh was asked, it may have gone back to cooking, or reported again.
      if (!merged || t.station !== 'tasting' || t.movedAt !== back) continue;
      if (last && Date.parse(last) < Date.parse(back)) { t.merged = true; this.store.save(`${t.id} was merged: its report waits for the patron`); }
      else await this.move(t, 'served', `${t.id} was merged: served`);
    }
  }


  // --- the crew -------------------------------------------------------------
  //
  // The crew is the kitchen's always-on agent: the chef de cuisine, in a herdr
  // workspace of its own at the repository, with one conversation with the
  // patron. It starts with the kitchen. Kept as a list, so another could join.

  member(id) {
    const m = CREW.find((c) => c.id === id);
    if (!m) throw Object.assign(new Error(`no crew member ${id}`), { status: 404 });
    return m;
  }

  // A crew member's brief as it would be written now, and its fingerprint.
  crewBrief(id) {
    const text = crewBriefs[id]({ ...this.cfg, patron: this.patron });
    return { text, hash: createHash('sha1').update(text).digest('hex').slice(0, 12) };
  }

  async ensureCrew(id) {
    const m = this.member(id);
    const c = this.s.crew[id];
    if (c?.name) {
      const live = (await H.agents().catch(() => [])).find((a) => a.name === c.name);
      // A brief changed since they came in (the kitchen's code, the settings):
      // they start afresh with the new one, when they are not in the middle of work.
      const stale = live && c.brief !== this.crewBrief(id).hash && live.agent_status !== 'working';
      if (live && !stale) return c;
      if (stale && !this.arriving.has(id)) {
        if (c.workspace) await H.closeWorkspace(c.workspace).catch(() => {});
        this.post(id, 'kitchen', `The ${m.name.toLowerCase()} has a new brief, and starts afresh with it.`);
      }
    }
    if (this.arriving.has(id)) return this.arriving.get(id);
    const h = this.h;
    let ws;
    const p = (async () => {
      const model = this.cfg.models[h.id]?.[id], effort = this.efforts()[id];
      ws = await H.createWorkspace({ cwd: this.cfg.repo, label: m.label, env: agentEnv({ ...h.env, LPF_ROLE: id, ...(this.cfg.vault ? { LPF_VAULT: this.cfg.vault } : {}) }) });
      const name = `lpf-${id}-${Date.now().toString(36)}`;
      this.s.crew[id] = { name, workspace: ws.workspace, pane: ws.pane, harness: h.id, status: 'starting', startedAt: now() };
      this.store.save(`the ${m.name.toLowerCase()} arrives`);
      const brief = path.join(HOME, 'briefs', `${name}.md`);
      fs.mkdirSync(scratchDir(this.cfg, id), { recursive: true });
      const { text, hash } = this.crewBrief(id);
      this.s.crew[id].brief = hash;
      fs.writeFileSync(brief, text);
      await H.startAgent({ name, pane: ws.pane, h, wait: this.cfg.startDelay ?? 10, args: startArgs(h, model, effort), firstPrompt: h.briefInline ? text : `Read ${brief} and follow it.` });
      this.s.crew[id].status = 'working';
      this.store.save();
      return this.s.crew[id];
    })();
    this.arriving.set(id, p);
    try {
      return await p;
    } catch (e) {
      // Not left "arriving": the start failed, most likely because the coding
      // agent is not installed. Writing again, or choosing another coding agent
      // in Settings, starts them afresh.
      if (ws?.workspace) await H.closeWorkspace(ws.workspace);
      this.s.crew[id] = { status: 'failed', harness: h.id, error: e.message, at: now() };
      // Not even a workspace: herdr is the trouble (not running, most likely), not the coding agent.
      this.post(id, 'kitchen', ws?.workspace
        ? `The ${m.name.toLowerCase()} could not start with ${h.name}: ${e.message}\n\nIs ${h.kind} installed and signed in on this machine? \`lpf doctor\` checks. Or choose the coding agent in Settings → Coding agent, then write again.`
        : `The ${m.name.toLowerCase()} could not start: herdr did not answer (${e.message}).\n\nIs herdr open? Run \`herdr\` in a terminal and keep it open, then write again. \`lpf doctor\` checks.`);
      this.store.save(`the ${m.name.toLowerCase()} could not start`);
      throw e;
    } finally {
      this.arriving.delete(id);
    }
  }

  post(withId, from, text, files) {
    this.s.chat.push({ at: now(), with: withId, from, text, ...(files?.length ? { files } : {}) });
    this.s.chat = this.s.chat.slice(-1000);
  }

  // From the patron, or from a timer: the chat shows a timer's word as the
  // kitchen's, not as the patron's.
  async tellCrew(id, text, files = [], { from = 'patron', shown = text } = {}) {
    const m = this.member(id);
    this.post(id, from, shown, files);
    this.markRead(id, false);
    this.store.save();
    if (!this.s.crew[id]?.name) {
      this.post(id, 'kitchen', `${m.name} is not in yet. Calling them in…`);
      this.store.save();
    }
    const c = await this.ensureCrew(id);
    const attach = files.length ? `\n(Attached files: ${files.map((f) => f.path).join(', ')})` : '';
    // Orders named in the message (#order-3fa1c): where each stands, so the chef can act on it.
    const named = [...new Set(text.match(/\border-[0-9a-f]{5}\b/g) || [])].map((x) => this.store.task(x)).filter(Boolean);
    const about = named.length ? `\n(Orders named: ${named.map((x) => `${x.id} "${x.title}", ${STATION[x.station]?.name.toLowerCase() || x.station}${x.pr ? `, ${x.pr}` : ''}`).join('; ')}. \`${LPF} show <order>\` shows one with its notes and tasting card.)` : '';
    const who = from === 'patron' ? this.patron : `The kitchen (not ${this.patron})`;
    const missed = id === 'chef' ? (this.s.schedules || []).filter((x) => x.missed) : [];
    const timers = missed.length ? `\n(Timers missed while the kitchen was closed, which you asked ${this.patron} about: ${missed.map((x) => `${x.id} "${x.title}"`).join(', ')}. Run one with \`${LPF} timer run <timer>\`, or let it go with \`${LPF} timer seen <timer>\`.)` : '';
    await this.say(c, `${who}: ${text}${attach}${about}${timers}\n\n(Answer ${this.patron} with ${LPF} say "...")`);
  }

  // The kitchen itself tells a crew member something (a missed timer): the
  // agent hears it and answers the patron; the patron sees only the answer.
  // With no chef in the kitchen, the patron reads it in the chat instead.
  async tellKitchen(id, text) {
    const m = this.member(id);
    if (id === 'chef' && this.cfg.chef === false) {
      this.post(id, 'kitchen', text);
      this.store.save(`the kitchen told the ${m.name.toLowerCase()}`);
      return;
    }
    const c = await this.ensureCrew(id);
    await this.say(c, `The kitchen (not ${this.patron}): ${text}\n\n(Answer ${this.patron} with ${LPF} say "...")`);
  }

  // The chef's word to the patron. With choices, it asks: the board shows them
  // as buttons under the message, and a click is the patron's answer.
  crewSays(id, text, choices) {
    const m = this.member(id || 'chef');
    const list = (Array.isArray(choices) ? choices : []).map((c) => String(c).trim()).filter(Boolean);
    if (list.length && (list.length < 2 || list.length > 4)) throw Object.assign(new Error('give 2 to 4 choices'), { status: 400 });
    if (list.some((c) => c.length > 80)) throw Object.assign(new Error('a choice is a short answer: 80 characters at most'), { status: 400 });
    this.post(m.id, m.id, text);
    if (list.length) this.s.chat.at(-1).choices = list;
    this.store.save(`${m.name} says something`);
  }

  // How far the patron has read each conversation, so the nav can count what is new.
  markRead(id, save = true) {
    this.s.read[id] = this.s.chat.filter((c) => c.with === id).length;
    if (save) this.store.save();
  }

  saveFile(name, bytes) {
    const safe = path.basename(name).replace(/[^\w.\- ]+/g, '_') || 'file';
    const p = path.join(HOME, 'files', `${Date.now().toString(36)}-${safe}`);
    fs.writeFileSync(p, bytes);
    return { name: safe, path: p, size: bytes.length };
  }

  // The research note a ticket's report names (YYMMDD_HHMM_slug.md), as a card:
  // a link to open it in Obsidian, then the note without its frontmatter.
  noteOf(t) {
    const said = t.notes.filter((n) => n.kind === 'done').map((n) => n.text).join('\n');
    const name = said.match(/\d{6}_\d{4}_[\w-]+\.md/g)?.at(-1);
    if (!name) return null;
    const dir = this.cfg.vault ? path.join(this.cfg.vault, 'Research') : path.join(HOME, 'research');
    const p = path.join(dir, name);
    if (!fs.existsSync(p)) return null;
    const text = fs.readFileSync(p, 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '').slice(0, 200_000);
    const open = this.cfg.vault ? `[Open in Obsidian](obsidian://open?path=${encodeURIComponent(p)})` : `\`${p}\``;
    return `${open}\n\n${text}`;
  }

  // --- what the patron reads on a card --------------------------------------

  who(t) {
    return STATION[t.station]?.who ?? 'someone';
  }

  async detail(id) {
    const t = this.must(id);
    const out = { task: t };
    // The changes: from the worktree as it is now (uncommitted too), or, once
    // it is gone, from its branch in the repository.
    // No worktree to read (in a folder of repositories the kitchen does not know it;
    // or it is cleaned away): its PRs say what changed.
    const prs = t.prs || (t.pr ? [t.pr] : []);
    const c = (!this.cfg.folder && t.worktree ? await changes({ worktree: t.worktree.path, repo: this.cfg.repo, branch: t.worktree.branch, base: this.cfg.base }) : null)
      || (prs.length ? await prChanges(prs) : null);
    if (c) {
      Object.assign(out, c);
      // The short form older boards read: a line per file, and a total.
      out.diffstat = c.files.length ? `${c.files.map((f) => ` ${f.file} | ${f.binary ? 'Bin' : `${f.add + f.del} ${'+'.repeat(Math.min(f.add, 30))}${'-'.repeat(Math.min(f.del, 30))}`}`).join('\n')}\n ${c.files.length} file${c.files.length > 1 ? 's' : ''} changed` : '';
    }
    if (t.agent?.name) out.screen = await H.read(t.agent.name, 40);
    // The tasting card the cook wrote, and the pictures beside it.
    const dir = tastingDir(t.id);
    if (fs.existsSync(dir)) {
      const card = path.join(dir, 'card.md');
      if (fs.existsSync(card)) out.card = fs.readFileSync(card, 'utf8').slice(0, 200_000);
      out.pictures = fs.readdirSync(dir).filter((f) => /\.(png|jpe?g|gif|webp|svg)$/i.test(f)).sort();
    }
    // No card, and a research note: the note is the dish (tickets from before cards).
    if (!out.card && t.ingredients?.includes('research-note')) out.card = this.noteOf(t);
    return out;
  }
}
