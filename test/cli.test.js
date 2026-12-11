// lpf, the one command, as the patron and the agents run it, against a test kitchen.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startKitchen, ticketAt, tmp, gitRepo, freePort, ROOT, LPF } from './support/kitchen.mjs';

let k;
before(async () => {
  k = await startKitchen({ config: { parallel: 12 } });
  // Claude Code, signed in, for lpf's checks: a stand-in, never the real one.
  fs.writeFileSync(path.join(k.bin, 'claude'), '#!/bin/sh\ncase "$1" in --version) echo "2.1.339 (Claude Code)";; auth) echo \'{"loggedIn": true}\';; esac\n');
  fs.writeFileSync(path.join(k.bin, 'opencode'), '#!/bin/sh\nexit 127\n');
  fs.chmodSync(path.join(k.bin, 'claude'), 0o755);
  fs.chmodSync(path.join(k.bin, 'opencode'), 0o755);
});
after(async () => { await k?.stop(); });

const lpf = (...args) => k.lpf(args);
const idOf = (out) => out.match(/order-[0-9a-f]{5}|timer-[0-9a-f]{5}/)[0];

test('lpf --version, -v and version say which Le Petit Four this is', async () => {
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  for (const a of ['--version', '-v', 'version']) assert.equal(execFileSync(process.execPath, [LPF, a], { encoding: 'utf8' }).trim(), `lpf ${version}`);
});

describe('tickets', () => {
  test('lpf ticket: simple, no ingredients, by the patron', async () => {
    const r = await lpf('ticket', 'Fix the footer', 'It overlaps on mobile.');
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^Ticket order-[0-9a-f]{5} is on the rail: Fix the footer\n$/);
    const t = await k.task(idOf(r.out));
    assert.equal(t.grade, 'simple');
    assert.equal(t.body, 'It overlaps on mobile.');
    assert.equal(t.by, 'patron');
    assert.deepEqual(t.ingredients, []);
  });
  test('--classic, --exquisite and --with, in any order', async () => {
    const r = await lpf('ticket', '--exquisite', 'Big change', '--with', 'worktree, pr', 'the details');
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /, with worktree, pr: Big change/);
    const t = await k.task(idOf(r.out));
    assert.equal(t.grade, 'exquisite');
    assert.deepEqual(t.ingredients, ['worktree', 'pr']);
    assert.equal(t.body, 'the details');
    assert.equal((await k.task(idOf((await lpf('ticket', 'Mid', '--classic')).out))).grade, 'classic');
  });
  test('who wrote it: a cook, or the chef', async () => {
    const cook = await k.lpf(['ticket', 'From a cook'], { LPF_TICKET: 'order-00001' });
    assert.equal((await k.task(idOf(cook.out))).by, 'cook');
    const chef = await k.lpf(['ticket', 'From the chef'], { LPF_ROLE: 'chef' });
    assert.equal((await k.task(idOf(chef.out))).by, 'chef');
  });
  test('no title: how to use it', async () => {
    const r = await lpf('ticket');
    assert.equal(r.code, 1);
    assert.match(r.err, /usage: lpf ticket "title"/);
  });
  test('lpf list: each station and its tickets', async () => {
    const id = idOf((await lpf('ticket', 'Listed one')).out);
    await ticketAt(k, id, 'stove', (t) => t.agent);
    const r = await lpf('list');
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^Queued \(\d+\)/m);
    assert.match(r.out, /^Cooking \(\d+\)/m);
    assert.match(r.out, /^Ready \(\d+\)/m);
    assert.match(r.out, /^Done: \d+/m);
    assert.match(r.out, new RegExp(`${id}  Listed one  \\[`));
  });
  test('lpf list --since 7d shows what was done; a bad --since is refused', async () => {
    const id = idOf((await lpf('ticket', 'Done this week')).out);
    await k.post(`/api/tasks/${id}/served`);
    const r = await lpf('list', '--since', '7d');
    assert.match(r.out, /Done: \d+, \d+ in the last 7 days/);
    assert.match(r.out, new RegExp(`${id}  Done this week`));
    const bad = await lpf('list', '--since', 'soon');
    assert.equal(bad.code, 1);
    assert.match(bad.err, /--since 7d/);
  });
  test('lpf show: one ticket and its notes, # or not', async () => {
    const id = idOf((await lpf('ticket', 'Show me', 'All of it', '--with', 'worktree')).out);
    await ticketAt(k, id, 'stove', (t) => t.agent?.status && t.agent.status !== 'starting');
    await k.post(`/api/tasks/${id}/feedback`, { words: 'a note' });
    for (const ref of [id, `#${id}`]) {
      const r = await lpf('show', ref);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, new RegExp(`^${id}  Show me\\nat: stove\\nwith: worktree\\nbranch: kitchen/${id}`));
      assert.match(r.out, /All of it/);
      assert.match(r.out, /- patron \(said\): a note/);
    }
    const none = await lpf('show', 'order-00000');
    assert.equal(none.code, 1);
    assert.match(none.err, /no ticket order-00000/);
  });
});

describe('the agents report', () => {
  test('lpf callback, then lpf done with PRs', async () => {
    const id = idOf((await lpf('ticket', 'Report back')).out);
    await ticketAt(k, id, 'stove', (t) => t.agent);
    const cb = await lpf('callback', id, 'I will fix it.', 'Done when it passes.');
    assert.equal(cb.code, 0, cb.err);
    assert.match(cb.out, /Called back/);
    assert.equal((await k.task(id)).callback.text, 'I will fix it. Done when it passes.');
    const done = await lpf('done', id, 'https://github.com/acme/shop/pull/7', 'https://github.com/acme/api/pull/8', 'Fixed; npm test passes.');
    assert.equal(done.code, 0, done.err);
    assert.match(done.out, /Reported: done/);
    const t = await k.task(id);
    assert.equal(t.station, 'tasting');
    assert.deepEqual(t.prs, ['https://github.com/acme/shop/pull/7', 'https://github.com/acme/api/pull/8']);
    assert.equal(t.report.text, 'Fixed; npm test passes.');
  });
  test('lpf done no-pr', async () => {
    const id = idOf((await lpf('ticket', 'No PR')).out);
    await ticketAt(k, id, 'stove', (t) => t.agent);
    assert.equal((await lpf('done', id, 'no-pr', 'Answered.')).code, 0);
    const t = await k.task(id);
    assert.equal(t.report.text, 'Answered.');
    assert.equal(t.prs, undefined);
  });
  test('lpf done --quiet: a timer\'s run with nothing new goes straight to Done', async () => {
    const timer = idOf((await lpf('timer', 'daily 07:00', 'ticket', 'Standup')).out);
    const id = (await lpf('timer', 'run', timer)).out.match(/order-[0-9a-f]{5}/)[0];
    const cooking = await ticketAt(k, id, 'stove', (t) => t.agent);
    const brief = fs.readFileSync(path.join(k.home, 'briefs', `${cooking.agent.name}.md`), 'utf8');
    assert.match(brief, new RegExp(`lpf done ${id} --quiet`), 'its brief says how');
    const r = await lpf('done', id, '--quiet', 'Nothing new since yesterday.');
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /done, quietly/);
    const t = await k.task(id);
    assert.equal(t.station, 'served', 'not to the pass');
    assert.equal(t.report.quiet, true);
    assert.match(t.notes.at(-1).text, /Nothing new since yesterday\.\n\(quietly/);
    assert.equal(t.agent, null, 'its agent is gone');
    await lpf('timer', 'delete', timer);
  });
  test('lpf done --quiet: refused for the patron\'s own ticket, and with a PR', async () => {
    const id = idOf((await lpf('ticket', 'Mine')).out);
    await ticketAt(k, id, 'stove', (t) => t.agent);
    const mine = await lpf('done', id, '--quiet', 'Nothing.');
    assert.equal(mine.code, 1);
    assert.match(mine.err, /not a timer's ticket/);
    const brief = fs.readFileSync(path.join(k.home, 'briefs', `${(await k.task(id)).agent.name}.md`), 'utf8');
    assert.doesNotMatch(brief, /--quiet/, 'only a timer\'s cook is told');
    const timer = idOf((await lpf('timer', 'daily 07:00', 'ticket', 'Nightly')).out);
    const t2 = (await lpf('timer', 'run', timer)).out.match(/order-[0-9a-f]{5}/)[0];
    await ticketAt(k, t2, 'stove', (t) => t.agent);
    const withPr = await lpf('done', t2, '--quiet', 'https://github.com/acme/shop/pull/9', 'Fixed it.');
    assert.equal(withPr.code, 1);
    assert.match(withPr.err, /a PR is news/);
    assert.equal((await k.task(t2)).station, 'stove');
    assert.equal((await k.task(id)).station, 'stove');
    await lpf('timer', 'delete', timer);
  });
  test('how to use them, and the kitchen saying no', async () => {
    assert.match((await lpf('done')).err, /usage: lpf done/);
    assert.match((await lpf('callback', 'order-00000')).err, /usage: lpf callback/);
    const queued = await lpf('done', 'order-00000', 'no-pr', 'x');
    assert.equal(queued.code, 1);
    assert.match(queued.err, /no ticket order-00000/);
  });
  test('lpf say: the chef to the patron, with answers as buttons', async () => {
    const r = await lpf('say', 'Shall', 'I?', '--choices', 'Yes', 'No');
    assert.equal(r.code, 0, r.err);
    const m = (await k.state()).state.chat.at(-1);
    assert.equal(m.from, 'chef');
    assert.equal(m.text, 'Shall I?');
    assert.deepEqual(m.choices, ['Yes', 'No']);
    const one = await lpf('say', 'Q', '--choices', 'Only');
    assert.equal(one.code, 1);
    assert.match(one.err, /2 to 4 choices/);
  });
  test('lpf tell: a word to the chef', async () => {
    const r = await lpf('tell', 'chef', 'Look', 'at', 'the', 'logs');
    assert.equal(r.code, 0, r.err);
    assert.ok((await k.state()).state.chat.some((c) => c.from === 'patron' && c.text === 'Look at the logs'));
  });
});

describe('timers', () => {
  test('lpf timer … ticket: a timer that queues a ticket', async () => {
    const r = await lpf('timer', 'weekdays 09:00', 'ticket', 'Update deps', 'Run npm outdated', '--exquisite');
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^Timer timer-[0-9a-f]{5} is set: Update deps\. Next: /);
    const x = (await k.state()).schedules.find((s) => s.id === idOf(r.out));
    assert.equal(x.what, 'ticket');
    assert.equal(x.grade, 'exquisite');
    assert.deepEqual(x.when, { kind: 'weekdays', time: '09:00' });
  });
  test('lpf timer … tell: a timer that tells the chef', async () => {
    const r = await lpf('timer', 'every 4h from 08:00', 'tell', 'Check CI', 'Look at the CI runs');
    assert.equal(r.code, 0, r.err);
    const x = (await k.state()).schedules.find((s) => s.id === idOf(r.out));
    assert.equal(x.what, 'tell');
    assert.equal(x.text, 'Look at the CI runs');
    assert.equal(x.label, 'every 4 h, from 08:00');
  });
  test('a when it does not understand, and a timer that is neither', async () => {
    const r = await lpf('timer', 'whenever', 'ticket', 'X');
    assert.equal(r.code, 1);
    assert.match(r.err, /does not understand when "whenever"/);
    const u = await lpf('timer', 'daily', 'dance', 'X');
    assert.equal(u.code, 1);
    assert.match(u.err, /usage: lpf timer/);
  });
  test('lpf remind: a reminder through the chef', async () => {
    const r = await lpf('remind', 'in 2h', 'Call the bakery');
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^Reminder timer-[0-9a-f]{5} is set for /);
    const x = (await k.state()).schedules.find((s) => s.id === idOf(r.out));
    assert.equal(x.text, 'Remind the patron: Call the bakery');
    assert.equal(x.when.kind, 'once');
    assert.equal((await lpf('remind', 'in 2h')).code, 1);
  });
  test('lpf timers, and run, seen and delete; no pausing', async () => {
    const id = idOf((await lpf('timer', 'daily 07:00', 'ticket', 'Morning check')).out);
    let r = await lpf('timers');
    assert.match(r.out, new RegExp(`${id}  Morning check  \\[on\\]\\n   every day at 07:00: puts a simple ticket on the rail; next `));
    assert.notEqual((await lpf('timer', 'pause', id)).code, 0, 'no pausing: delete it, add it again later');
    r = await lpf('timer', 'run', id);
    assert.match(r.out, new RegExp(`Ran ${id}: queued order-`));
    assert.match((await lpf('timer', 'seen', id)).out, /no longer marked missed/);
    assert.match((await lpf('timer', 'delete', id)).out, new RegExp(`Deleted ${id}`));
    const gone = await lpf('timer', 'run', id);
    assert.equal(gone.code, 1);
    assert.match(gone.err, new RegExp(`${id}`));
    assert.match((await lpf('timer', 'run')).err, /usage: lpf timer run <timer>/);
  });
});

describe('the patron at the terminal', () => {
  test('help, and an unknown command', async () => {
    const help = await lpf('--help');
    assert.equal(help.code, 0);
    assert.match(help.out, /^lpf: Le Petit Four/);
    assert.match(help.out, /lpf doctor/);
    const what = await lpf('bake');
    assert.equal(what.code, 1);
    assert.match(what.out, /For the patron:/);
  });
  test('a kitchen that is not open says how to open it', async () => {
    const port = await freePort();
    const r = await k.lpf(['list'], { LPF_PORT: String(port), LPF_URL: `http://127.0.0.1:${port}` });
    assert.equal(r.code, 1);
    assert.match(r.err, /the kitchen is not open at .* \(start it with: lpf serve\)/);
  });
  test('lpf doctor: 0 when all is there, 1 when herdr is not running', async () => {
    const ok = await lpf('doctor');
    assert.equal(ok.code, 0, ok.out);
    assert.match(ok.out, /✓ herdr 0\.9\.5/);
    assert.match(ok.out, /✓ Claude Code 2\.1\.339/);
    k.setHerdr((s) => { s.down = true; });
    try {
      const down = await lpf('doctor');
      assert.equal(down.code, 1);
      assert.match(down.out, /✗ herdr 0\.9\.5, not running/);
      // Plain lpf stops at the checks.
      const plain = await lpf();
      assert.equal(plain.code, 1);
      assert.match(plain.err, /install what is needed above/);
    } finally { k.setHerdr((s) => { s.down = false; }); }
  });
  test('plain lpf, with the kitchen open: says so and opens the board', async () => {
    const r = await lpf();
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /The kitchen is already open: http:\/\/127\.0\.0\.1:/);
  });
});

describe('lpf init', () => {
  const init = async (args, home) => {
    const r = await k.lpf(['init', ...args], { LPF_HOME: home });
    const file = path.join(home, 'config.json');
    return { ...r, cfg: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null };
  };
  test('finds the base branch itself: master', async () => {
    const dir = tmp('lpf-init');
    const repo = gitRepo(path.join(dir, 'r'), 'master');
    const r = await init([repo], path.join(dir, 'h'));
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /\(base master\), 3 burners/);
    assert.equal(r.cfg.base, 'master');
    assert.equal(r.cfg.parallel, 3);
    assert.equal(r.cfg.folder, false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  test('--base and --parallel as given; settings already there are kept', async () => {
    const dir = tmp('lpf-init');
    const repo = gitRepo(path.join(dir, 'r'), 'main');
    const home = path.join(dir, 'h');
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ harness: 'opencode', repo: '/old' }));
    const r = await init([repo, '--base', 'main', '--parallel', '5'], home);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.cfg.repo, repo);
    assert.equal(r.cfg.parallel, 5);
    assert.equal(r.cfg.harness, 'opencode');
    const missing = await init([repo, '--base', 'nope'], home);
    assert.equal(missing.code, 1);
    assert.match(missing.err, /not a git repository with a branch nope/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  test('a folder of repositories', async () => {
    const dir = tmp('lpf-init');
    fs.mkdirSync(path.join(dir, 'all'));
    const r = await init([path.join(dir, 'all'), '--folder'], path.join(dir, 'h'));
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /on the folder /);
    assert.equal(r.cfg.folder, true);
    assert.equal(r.cfg.base, null);
    const none = await init([path.join(dir, 'nothing'), '--folder'], path.join(dir, 'h2'));
    assert.equal(none.code, 1);
    assert.match(none.err, /there is no folder/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  test('not a repository, or nothing given', async () => {
    const dir = tmp('lpf-init');
    const r = await init([dir], path.join(dir, 'h'));
    assert.equal(r.code, 1);
    assert.match(r.err, /is not a git repository/);
    const u = await init([], path.join(dir, 'h'));
    assert.equal(u.code, 1);
    assert.match(u.err, /usage: lpf init <repo>/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
