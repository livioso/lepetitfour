// The kitchen end to end: the real server (bin/lpf serve) over HTTP, with
// herdr faked. Tickets, the expediter, reports, the patron's words, restarts,
// timers, settings, the chef's chat, files and the static board.
import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startKitchen, ticketAt, until } from './support/kitchen.mjs';

let k;
before(async () => { k = await startKitchen({ config: { parallel: 12 } }); });
after(async () => { await k?.stop(); });
// Each test leaves the line clear: what it ordered is done, so the burners are free.
afterEach(async () => {
  const s = await k.state();
  await Promise.all(s.state.tasks.filter((t) => t.station !== 'served').map((t) => k.post(`/api/tasks/${t.id}/served`)));
});

const order = async (body, x = {}) => {
  const r = await k.post('/api/tickets', { body, ...x });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const cooking = (id) => ticketAt(k, id, 'stove', (t) => t.agent?.status && t.agent.status !== 'starting');
const prompts = (name) => k.called('agent', 'prompt', name).map((c) => c[3]);

describe('the guard', () => {
  test('a write without x-lpf is refused', async () => {
    const r = await k.api('POST', '/api/tickets', { body: 'x' }, { header: false });
    assert.equal(r.status, 403);
    assert.match(r.body.error, /x-lpf/);
  });
  test('a terminal write without x-lpf is refused', async () => {
    const r = await k.api('POST', '/api/term/chef/abc', { data: 'x' }, { header: false });
    assert.equal(r.status, 403);
  });
  test('reads need no header', async () => {
    assert.equal((await k.api('GET', '/api/state', undefined, { header: false })).status, 200);
  });
  test('an unknown call', async () => {
    const r = await k.post('/api/nothing-here');
    assert.equal(r.status, 404);
    assert.equal(r.body.error, 'no such call');
  });
  test('an unknown ticket action', async () => {
    const t = await order('a ticket for an unknown action');
    assert.equal((await k.post(`/api/tasks/${t.id}/explode`)).status, 404);
  });
});

describe('the snapshot', () => {
  test('state, stations, crew, cookbook, settings and kitchen', async () => {
    const s = await k.state();
    assert.deepEqual(s.stations.map((x) => x.id), ['tickets', 'stove', 'tasting', 'served']);
    assert.deepEqual(s.crew.map((c) => c.id), ['chef']);
    assert.ok(Array.isArray(s.state.tasks));
    assert.ok(Array.isArray(s.schedules));
    const ids = s.cookbook.ingredients.map((i) => i.id);
    for (const id of ['worktree', 'pr', 'research']) assert.ok(ids.includes(id), id);
    assert.equal(s.kitchen.repo, k.repo);
    assert.equal(s.kitchen.base, 'main');
    assert.equal(s.kitchen.parallel, 12);
    assert.equal(s.kitchen.chef, false, 'a test kitchen has no chef: the board offers none');
    assert.deepEqual(s.kitchen.grades, { simple: 'haiku', classic: 'sonnet', exquisite: 'opus' });
    assert.equal(s.kitchen.harness, 'Claude Code');
    assert.equal(s.kitchen.patron, 'tester');
    assert.equal(s.settings.parallel, 12);
    assert.equal(s.settings.harness, 'claude');
    assert.equal(s.settings.url, k.url);
  });
  test('the live stream sends the snapshot at once', async () => {
    const ctl = new AbortController();
    const res = await fetch(`${k.url}/api/events`, { signal: ctl.signal });
    assert.equal(res.headers.get('content-type'), 'text/event-stream');
    const reader = res.body.getReader();
    let text = '';
    while (!text.includes('\n\n')) text += new TextDecoder().decode((await reader.read()).value);
    ctl.abort();
    assert.ok(JSON.parse(text.replace(/^data: /, '').trim()).state);
  });
});

describe('ordering', () => {
  test('an order with nothing in it is refused', async () => {
    for (const body of ['', '   ', '\n\n']) {
      const r = await k.post('/api/tickets', { body });
      assert.equal(r.status, 400);
      assert.equal(r.body.error, 'say what to cook');
    }
  });
  test('a grade that does not exist is refused', async () => {
    const r = await k.post('/api/tickets', { body: 'x', grade: 'deluxe' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /simple, classic or exquisite/);
  });
  test('simple by default; the title is the first line', async () => {
    const t = await order('\n  Fix the month on invoices  \nmore detail here');
    assert.equal(t.grade, 'simple');
    assert.equal(t.title, 'Fix the month on invoices');
    assert.equal(t.body, 'Fix the month on invoices  \nmore detail here');
    assert.match(t.id, /^order-[0-9a-f]{5}$/);
    assert.equal(t.by, 'patron');
    assert.deepEqual(t.ingredients, []);
    assert.equal(t.tasting, 'Read the report');
  });
  test('a long first line is cut at 90', async () => {
    const t = await order('x'.repeat(120));
    assert.equal(t.title.length, 90);
    assert.ok(t.title.endsWith('…'));
  });
  test('a title given is kept', async () => {
    const t = await order('the body', { title: 'My title' });
    assert.equal(t.title, 'My title');
  });
  test('ingredients: the known ones, in the cookbook order, and what tasting is', async () => {
    const t = await order('with things', { ingredients: ['pr', 'nonsense', 'worktree'] });
    assert.deepEqual(t.ingredients, ['worktree', 'pr']);
    assert.equal(t.tasting, 'Review the PR');
  });
  test('naming an order makes a follow-up of it; an unknown one does not', async () => {
    const first = await order('the first');
    const t = await order(`go on with #${first.id} and order-00000, and ${first.id} again`);
    assert.deepEqual(t.from, [first.id]);
  });
  test('each grade starts its agent on its model', async () => {
    for (const [grade, model] of [['simple', 'haiku'], ['classic', 'sonnet'], ['exquisite', 'opus']]) {
      const t = await order(`a ${grade} one`, { grade });
      const c = await cooking(t.id);
      assert.equal(c.agent.model, model);
      const start = k.called('agent', 'start', c.agent.name)[0];
      assert.ok(start, 'herdr was asked to start it');
      const args = start.slice(start.indexOf('--') + 1);
      assert.deepEqual(args, ['--permission-mode', 'auto', '--model', model]);
      assert.equal(start[start.indexOf('--kind') + 1], 'claude');
    }
  });
  test('the agent is told to read its brief, which is written', async () => {
    const t = await order('read the brief please', { ingredients: ['worktree', 'pr'] });
    const c = await cooking(t.id);
    const p = prompts(c.agent.name)[0];
    const file = p.match(/^Read (.+\.md) and follow it\.$/)[1];
    const brief = fs.readFileSync(file, 'utf8');
    assert.match(brief, /read the brief please/);
    assert.match(brief, new RegExp(`kitchen/${t.id}`), 'its branch');
    assert.equal(c.worktree.branch, `kitchen/${t.id}`);
    assert.ok(fs.existsSync(path.join(k.home, 'tasting', t.id)), 'its tasting folder');
  });
  test('it starts in a workspace of its own, at the repository, with lpf on its PATH', async () => {
    const t = await order('where am I');
    const c = await cooking(t.id);
    const create = k.calls().find((x) => x[0] === 'workspace' && x[1] === 'create' && x.includes(`${t.id} where am I`));
    assert.ok(create, 'a workspace labelled with the ticket');
    assert.equal(create[create.indexOf('--cwd') + 1], k.repo);
    const env = create.filter((_, i) => create[i - 1] === '--env');
    assert.ok(env.includes(`LPF_TICKET=${t.id}`));
    assert.ok(env.some((e) => e.startsWith('LPF_URL=')));
    assert.ok(c.agent.workspace);
  });
});

describe('reports', () => {
  test('an unknown report is refused', async () => {
    const t = await order('report kinds');
    await cooking(t.id);
    const r = await k.post('/api/report', { id: t.id, kind: 'finished' });
    assert.equal(r.status, 400);
  });
  test('a report for an unknown ticket', async () => {
    assert.equal((await k.post('/api/report', { id: 'order-00000', kind: 'done' })).status, 404);
  });
  test('call and callback: what the cook will do, said back', async () => {
    const t = await order('callback please');
    await cooking(t.id);
    assert.equal((await k.post('/api/report', { id: t.id, kind: 'callback', text: '  ' })).status, 400);
    const r = await k.post('/api/report', { id: t.id, kind: 'callback', text: 'I will fix it. Done when the test passes.' });
    assert.equal(r.status, 200);
    const x = await k.task(t.id);
    assert.equal(x.callback.text, 'I will fix it. Done when the test passes.');
    assert.equal(x.callback.round, 0);
    assert.equal(x.notes.at(-1).kind, 'callback');
    assert.equal(x.station, 'stove', 'a callback does not move it');
  });
  test('done: to review, with its PRs, and its agent kept', async () => {
    const t = await order('ship it', { ingredients: ['worktree', 'pr'] });
    const c = await cooking(t.id);
    const r = await k.post('/api/report', { id: t.id, kind: 'done', prs: ['https://github.com/acme/shop/pull/1', 'not a url', 'https://github.com/acme/api/pull/2'], text: 'Tested with npm test.' });
    assert.equal(r.status, 200);
    const x = await k.task(t.id);
    assert.equal(x.station, 'tasting');
    assert.deepEqual(x.prs, ['https://github.com/acme/shop/pull/1', 'https://github.com/acme/api/pull/2']);
    assert.equal(x.pr, 'https://github.com/acme/shop/pull/1');
    assert.equal(x.report.text, 'Tested with npm test.');
    assert.match(x.notes.at(-1).text, /PR: https:\/\/github.com\/acme\/shop\/pull\/1\nPR: https:\/\/github.com\/acme\/api\/pull\/2\nTested with npm test\./);
    assert.equal(x.agent.name, c.agent.name, 'the same agent stays for the patron');
  });
  test('done with a worktree and no PR says the branch is ready', async () => {
    const t = await order('branch only', { ingredients: ['worktree'] });
    await cooking(t.id);
    await k.post('/api/report', { id: t.id, kind: 'done', text: 'ok' });
    assert.match((await k.task(t.id)).notes.at(-1).text, /No PR: the branch is ready\./);
  });
  test('a second report from review stays in review', async () => {
    const t = await order('twice');
    await cooking(t.id);
    await k.post('/api/report', { id: t.id, kind: 'done', text: 'one' });
    await k.post('/api/report', { id: t.id, kind: 'done', text: 'two' });
    const x = await k.task(t.id);
    assert.equal(x.station, 'tasting');
    assert.equal(x.report.text, 'two');
  });
  test('a report on a done ticket is refused', async () => {
    const t = await order('late report');
    await cooking(t.id);
    await k.post(`/api/tasks/${t.id}/served`);
    const r = await k.post('/api/report', { id: t.id, kind: 'done' });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /not on the stove/);
  });
});

describe("the patron's words", () => {
  test('to a live agent: said in its terminal, and noted', async () => {
    const t = await order('talk to me');
    const c = await cooking(t.id);
    const r = await k.post(`/api/tasks/${t.id}/feedback`, { words: 'Use the other file.' });
    assert.equal(r.status, 200);
    assert.ok(prompts(c.agent.name).includes('The patron says: Use the other file.'));
    const x = await k.task(t.id);
    assert.equal(x.notes.at(-1).kind, 'said');
    assert.equal(x.notes.at(-1).by, 'patron');
  });
  test('reply: the same, and nothing said is refused', async () => {
    const t = await order('reply to me');
    const c = await cooking(t.id);
    assert.equal((await k.post(`/api/tasks/${t.id}/reply`, { words: '  ' })).status, 400);
    assert.equal((await k.post(`/api/tasks/${t.id}/reply`, { words: 'hi' })).status, 200);
    assert.ok(prompts(c.agent.name).includes('The patron says: hi'));
  });
  test('reply to a ticket with no agent is refused', async () => {
    const t = await order('no agent yet');
    await cooking(t.id);
    await k.post(`/api/tasks/${t.id}/served`);
    const r = await k.post(`/api/tasks/${t.id}/reply`, { words: 'hello?' });
    assert.equal(r.status, 409);
  });
  test('feedback on a done order: follow up with a new ticket instead', async () => {
    const t = await order('done already');
    await cooking(t.id);
    await k.post(`/api/tasks/${t.id}/served`);
    const r = await k.post(`/api/tasks/${t.id}/feedback`, { words: 'one more thing' });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /new ticket/);
  });
  test('feedback with nothing in it is refused', async () => {
    const t = await order('empty words');
    assert.equal((await k.post(`/api/tasks/${t.id}/feedback`, { words: '' })).status, 400);
  });
});

describe('done', () => {
  test('done stops its agent and closes its workspace', async () => {
    const t = await order('finish me');
    const c = await cooking(t.id);
    assert.equal((await k.post(`/api/tasks/${t.id}/served`)).status, 200);
    const x = await k.task(t.id);
    assert.equal(x.station, 'served');
    assert.equal(x.agent, null);
    assert.ok(x.servedAt);
    assert.ok(k.called('workspace', 'close', c.agent.workspace).length);
  });
  test('done twice is fine', async () => {
    const t = await order('done twice');
    await k.post(`/api/tasks/${t.id}/served`);
    assert.equal((await k.post(`/api/tasks/${t.id}/served`)).status, 200);
  });
  test('done on an unknown ticket', async () => {
    assert.equal((await k.post('/api/tasks/order-00000/served')).status, 404);
  });
});

describe('later', () => {
  test('is gone: no reminder, the ticket stays where it is', async () => {
    const t = await order('no later');
    const r = await k.post(`/api/tasks/${t.id}/later`, { at: new Date(Date.now() + 3600e3).toISOString() });
    assert.equal(r.status, 404);
    assert.notEqual((await k.task(t.id)).station, 'served');
    assert.equal((await k.state()).schedules.filter((x) => /Remind me|Follow up/.test(x.title)).length, 0);
  });
});

describe('restart', () => {
  test('a new agent goes on from the same ticket', async () => {
    const t = await order('restart me');
    const c = await cooking(t.id);
    const r = await k.post(`/api/tasks/${t.id}/restart`);
    assert.deepEqual(r.body, { did: 'new' });
    const x = await ticketAt(k, t.id, 'stove', (y) => y.agent && y.agent.name !== c.agent.name && y.agent.status !== 'starting');
    assert.equal(x.runs, 2);
    assert.match(x.agent.name, new RegExp(`^lpf-${t.id}-2-`));
    assert.ok(k.called('workspace', 'close', c.agent.workspace).length, 'the old one is closed');
    assert.match(x.notes.at(-1).text, /tester restarted it/);
  });
  test('a restart off the stove is refused', async () => {
    const t = await order('in review');
    await cooking(t.id);
    await k.post('/api/report', { id: t.id, kind: 'done' });
    assert.equal((await k.post(`/api/tasks/${t.id}/restart`)).status, 409);
  });
});

describe('the chef', () => {
  test('a word from the chef shows in the chat; a question with 2 to 4 answers', async () => {
    assert.equal((await k.post('/api/crew/reply', { from: 'chef', text: 'Hello.' })).status, 200);
    let s = await k.state();
    assert.equal(s.state.chat.at(-1).text, 'Hello.');
    assert.equal(s.state.chat.at(-1).from, 'chef');
    assert.equal((await k.post('/api/crew/reply', { from: 'chef', text: 'Which?', choices: ['One', ' Two '] })).status, 200);
    s = await k.state();
    assert.deepEqual(s.state.chat.at(-1).choices, ['One', 'Two']);
  });
  test('one answer, five answers or a long one are refused', async () => {
    assert.equal((await k.post('/api/crew/reply', { from: 'chef', text: 'q', choices: ['only'] })).status, 400);
    assert.equal((await k.post('/api/crew/reply', { from: 'chef', text: 'q', choices: ['a', 'b', 'c', 'd', 'e'] })).status, 400);
    assert.equal((await k.post('/api/crew/reply', { from: 'chef', text: 'q', choices: ['a', 'b'.repeat(81)] })).status, 400);
  });
  test('an unknown crew member', async () => {
    assert.equal((await k.post('/api/crew/reply', { from: 'sommelier', text: 'hi' })).status, 404);
  });
  test('read marks the whole conversation read', async () => {
    await k.post('/api/crew/read', { id: 'chef' });
    const s = await k.state();
    assert.equal(s.state.read.chef, s.state.chat.filter((c) => c.with === 'chef').length);
  });
  test('the patron writes: the chef is called in and hears it, with the orders named', async () => {
    const t = await order('an order to name');
    const r = await k.post('/api/crew/say', { to: 'chef', text: `What about #${t.id}?` });
    assert.equal(r.status, 200);
    const s = await k.state();
    assert.ok(s.state.chat.some((c) => c.from === 'patron' && c.text === `What about #${t.id}?`));
    const chef = s.state.crew.chef;
    assert.match(chef.name, /^lpf-chef-/);
    assert.ok(k.called('workspace', 'create').some((c) => c[c.indexOf('--label') + 1] === 'lpf-chef-de-cuisine'), 'its workspace is named as the kitchen\'s');
    const said = prompts(chef.name);
    assert.match(said[0], /^Read .+\.md and follow it\.$/, 'first its brief');
    const msg = said.find((p) => p.startsWith('tester: What about'));
    assert.ok(msg, said.join('\n'));
    assert.match(msg, new RegExp(`Orders named: ${t.id} "an order to name"`));
    assert.match(msg, /Answer tester with .*lpf say/);
  });
});

describe('timers', () => {
  const daily = { title: 'Daily', what: 'tell', text: 'Plan the day', when: { kind: 'daily', time: '09:00' } };
  test('what a timer must have', async () => {
    const bad = [
      [{ ...daily, title: ' ' }, /needs a name/],
      [{ ...daily, what: 'dance' }, /either writes a ticket or tells the chef/],
      [{ ...daily, text: '' }, /what should the chef be told/],
      [{ ...daily, when: { kind: 'sometimes' } }, /when should it run/],
      [{ ...daily, when: { kind: 'daily', time: '9am' } }, /a time looks like 09:00/],
      [{ ...daily, when: { kind: 'once', at: '2020-01-01T00:00:00Z' } }, /pick a time in the future/],
      [{ ...daily, when: { kind: 'days', days: [], time: '09:00' } }, /pick at least one day/],
      [{ ...daily, when: { kind: 'days', days: ['mon', 'xyz'], time: '09:00' } }, /pick at least one day/],
      [{ ...daily, what: 'ticket', grade: 'huge' }, /simple, classic or exquisite/],
      [{ ...daily, to: 'sommelier' }, /no crew member/],
    ];
    for (const [b, re] of bad) {
      const r = await k.post('/api/schedules', b);
      assert.ok(r.status >= 400, JSON.stringify(b));
      assert.match(r.body.error, re);
    }
  });
  test('saved, with its next run and label; edited in place', async () => {
    const r = await k.post('/api/schedules', daily);
    assert.equal(r.status, 200);
    const x = r.body;
    assert.match(x.id, /^timer-/);
    assert.equal(x.enabled, true);
    assert.equal(x.to, 'chef');
    assert.ok(Date.parse(x.nextRun) > Date.now());
    const s = await k.state();
    assert.equal(s.schedules.find((y) => y.id === x.id).label, 'every day at 09:00');
    const e = await k.post('/api/schedules', { ...daily, id: x.id, title: 'Renamed', when: { kind: 'days', days: ['fri', 'mon'], time: '08:00' } });
    assert.equal(e.body.id, x.id);
    assert.equal(e.body.title, 'Renamed');
    assert.deepEqual(e.body.when.days, ['mon', 'fri'], 'days in week order');
    assert.equal((await k.state()).schedules.filter((y) => y.id === x.id).length, 1);
  });
  test('a ticket timer: simple unless said; no grade on a word to the chef', async () => {
    const r = await k.post('/api/schedules', { title: 'Deps', what: 'ticket', text: 'Update deps', when: { kind: 'weekdays', time: '07:00' } });
    assert.equal(r.body.grade, 'simple');
    assert.equal(r.body.to, null);
    assert.equal((await k.post('/api/schedules', daily)).body.grade, undefined);
  });
  test('no pausing: the route is gone', async () => {
    const x = (await k.post('/api/schedules', daily)).body;
    assert.equal((await k.post('/api/schedules/toggle', { id: x.id })).status, 404);
  });

  test('run now: a ticket timer queues its ticket', async () => {
    const x = (await k.post('/api/schedules', { title: 'Nightly', what: 'ticket', text: 'Run the nightly check', grade: 'exquisite', when: { kind: 'daily', time: '23:00' } })).body;
    const r = (await k.post('/api/schedules/run', { id: x.id })).body;
    assert.match(r.lastResult, /^queued order-/);
    assert.equal(r.runs, 1);
    assert.ok(r.lastRun);
    const id = r.lastResult.split(' ')[1];
    const t = await k.task(id);
    assert.equal(t.title, 'Nightly');
    assert.equal(t.grade, 'exquisite');
    assert.equal(t.by, `schedule ${x.id}`);
  });
  test('a timer cooks its ticket with the ingredients picked for it; none picked: none', async () => {
    const at = new Date(Date.now() + 3600e3).toISOString();
    const x = (await k.post('/api/schedules', { title: 'With', what: 'ticket', text: 'with ingredients', ingredients: ['worktree'], when: { kind: 'once', at } })).body;
    assert.deepEqual(x.ingredients, ['worktree']);
    const t = await k.task((await k.post('/api/schedules/run', { id: x.id })).body.lastResult.split(' ')[1]);
    assert.deepEqual(t.ingredients, ['worktree']);
    const y = (await k.post('/api/schedules', { title: 'None', what: 'ticket', text: 'no ingredients', ingredients: [], when: { kind: 'once', at } })).body;
    const u = await k.task((await k.post('/api/schedules/run', { id: y.id })).body.lastResult.split(' ')[1]);
    assert.deepEqual(u.ingredients, []);
  });
  test('a follow-up timer cooks with the ingredients of the order it follows', async () => {
    const parent = await order('the parent', { ingredients: ['worktree', 'pr'] });
    const at = new Date(Date.now() + 3600e3).toISOString();
    const x = (await k.post('/api/schedules', { title: 'Again', what: 'ticket', follows: parent.id, text: `#${parent.id}: again`, when: { kind: 'once', at } })).body;
    const r = (await k.post('/api/schedules/run', { id: x.id })).body;
    const t = await k.task(r.lastResult.split(' ')[1]);
    assert.deepEqual(t.ingredients, ['worktree', 'pr']);
    assert.deepEqual(t.from, [parent.id]);
    assert.equal((await k.state()).schedules.find((y) => y.id === x.id), undefined, 'a once timer is gone once it has run');
  });
  test('run now: a word to the chef; a once one is gone after', async () => {
    const at = new Date(Date.now() + 3600e3).toISOString();
    const x = (await k.post('/api/schedules', { ...daily, title: 'Remind', when: { kind: 'once', at } })).body;
    const r = (await k.post('/api/schedules/run', { id: x.id })).body;
    assert.equal(r.lastResult, 'told the chef de cuisine');
    const s = await k.state();
    assert.equal(s.schedules.find((y) => y.id === x.id), undefined);
    assert.ok(s.state.chat.some((c) => c.from === 'kitchen' && c.text === 'Timer: Remind'));
  });
  test('seen and delete', async () => {
    const x = (await k.post('/api/schedules', daily)).body;
    assert.equal((await k.post('/api/schedules/seen', { id: x.id })).status, 200);
    assert.equal((await k.post('/api/schedules/delete', { id: x.id })).status, 200);
    assert.equal((await k.state()).schedules.find((y) => y.id === x.id), undefined);
    assert.equal((await k.post('/api/schedules/delete', { id: x.id })).status, 404);
    assert.equal((await k.post('/api/schedules/run', { id: 'timer-00000' })).status, 404);
  });
});

describe('settings', () => {
  const config = () => JSON.parse(fs.readFileSync(path.join(k.home, 'config.json'), 'utf8'));
  test('agents at a time: 1 to 12', async () => {
    for (const p of [0, 13, 2.5, 'many']) assert.equal((await k.post('/api/settings', { parallel: p })).status, 400, String(p));
    const r = await k.post('/api/settings', { parallel: 11 });
    assert.equal(r.status, 200);
    assert.equal(r.body.parallel, 11);
    assert.equal(config().parallel, 11);
    assert.equal((await k.state()).kitchen.parallel, 11);
    await k.post('/api/settings', { parallel: 12 });
  });
  test('the wait before the first message: 0 to 120, 10 when cleared', async () => {
    assert.equal((await k.post('/api/settings', { startDelay: 121 })).status, 400);
    assert.equal((await k.post('/api/settings', { startDelay: -1 })).status, 400);
    assert.equal((await k.post('/api/settings', { startDelay: 30 })).body.startDelay, 30);
    assert.equal((await k.post('/api/settings', { startDelay: '' })).body.startDelay, 10);
    await k.post('/api/settings', { startDelay: 0 });
    assert.equal(config().startDelay, 0);
  });
  test('a model per grade: a name, kept per harness; one like the default is not kept', async () => {
    assert.equal((await k.post('/api/settings', { grades: { simple: 'bad name!' } })).status, 400);
    const r = await k.post('/api/settings', { grades: { simple: 'claude-haiku-5-5', classic: 'sonnet', exquisite: '' } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.grades, { simple: 'claude-haiku-5-5', classic: 'sonnet', exquisite: 'opus' });
    assert.deepEqual(config().grades, { claude: { simple: 'claude-haiku-5-5' } });
    const t = await order('on the new model');
    assert.equal((await cooking(t.id)).agent.model, 'claude-haiku-5-5');
    await k.post('/api/settings', { grades: { simple: 'haiku' } });
  });
  test('an effort per grade and for the chef: kept per harness, given to the agent', async () => {
    assert.equal((await k.post('/api/settings', { efforts: { simple: 'very high!' } })).status, 400);
    const r = await k.post('/api/settings', { efforts: { simple: 'high', classic: '', chef: 'max', sommelier: 'low' } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.efforts, { simple: 'high', chef: 'max' });
    assert.deepEqual(config().efforts, { claude: { simple: 'high', chef: 'max' } });
    assert.ok(r.body.effortNames.includes('xhigh'));
    assert.deepEqual((await k.state()).kitchen.efforts, { simple: 'high', chef: 'max' });
    const t = await order('thinking hard');
    const c = await cooking(t.id);
    assert.equal(c.agent.effort, 'high');
    const start = k.called('agent', 'start', c.agent.name)[0];
    assert.deepEqual(start.slice(start.indexOf('--model')), ['--model', 'haiku', '--effort', 'high']);
    await k.post('/api/settings', { efforts: { simple: '', chef: '' } });
    assert.deepEqual(config().efforts, { claude: {} });
  });
  test("the chef's model", async () => {
    const r = await k.post('/api/settings', { models: { chef: 'opus', sommelier: 'x' } });
    assert.deepEqual(r.body.models, { chef: 'opus' });
  });
  test('the start flags and the usage-limit text', async () => {
    assert.equal((await k.post('/api/settings', { agent: { usageLimit: '(' } })).status, 400);
    const r = await k.post('/api/settings', { agent: { args: '--permission-mode auto --verbose "two words"', usageLimit: 'out of tokens' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.agent.args, '--permission-mode auto --verbose "two words"');
    assert.deepEqual(config().harnesses.claude.args, ['--permission-mode', 'auto', '--verbose', 'two words']);
    const back = await k.post('/api/settings', { agent: { args: '--permission-mode auto', usageLimit: r.body.agentDefaults.usageLimit } });
    assert.equal(config().harnesses?.claude, undefined, 'back to the defaults: nothing kept');
    assert.equal(back.body.agent.args, '--permission-mode auto');
  });
  test('an unknown coding agent is refused; switching starts from its own models', async () => {
    assert.equal((await k.post('/api/settings', { harness: 'emacs' })).status, 400);
    const r = await k.post('/api/settings', { harness: 'opencode' });
    assert.equal(r.status, 200);
    assert.equal(r.body.harness, 'opencode');
    assert.match(r.body.grades.simple, /^anthropic\//);
    // An effort saved for opencode's grades (as #20's Settings let one be) is not put on its model.
    await k.post('/api/settings', { efforts: { simple: 'high', exquisite: 'max' } });
    const t = await order('on opencode');
    const c = await cooking(t.id);
    assert.equal(c.agent.harness, 'opencode');
    const start = k.called('agent', 'start', c.agent.name)[0];
    // Each grade its own model, as it is: opencode 1 skips one it does not know (model#high).
    assert.equal(start[start.indexOf('--model') + 1], r.body.grades.simple);
    assert.equal(c.agent.model, r.body.grades.simple);
    assert.equal(c.agent.effort, undefined, 'opencode takes no effort');
    assert.deepEqual(r.body.effortNames, []);
    // The bug this guards: every grade spawned on the same model.
    const t2 = await order('on opencode, exquisite', { grade: 'exquisite' });
    const c2 = await cooking(t2.id);
    const start2 = k.called('agent', 'start', c2.agent.name)[0];
    assert.equal(start2[start2.indexOf('--model') + 1], r.body.grades.exquisite);
    assert.notEqual(r.body.grades.exquisite, r.body.grades.simple);
    assert.equal(c2.agent.model, r.body.grades.exquisite);
    assert.equal(start[start.indexOf('--kind') + 1], 'opencode');
    // opencode is given its brief itself, not a file to read.
    assert.match(prompts(c.agent.name)[0], /on opencode/);
    await k.post('/api/settings', { harness: 'claude' });
    assert.equal((await k.state()).settings.harness, 'claude');
  });
});

describe('a ticket in detail', () => {
  test('the ticket, its screen, its card and pictures', async () => {
    const t = await order('detail me');
    await cooking(t.id);
    const dir = path.join(k.home, 'tasting', t.id);
    fs.writeFileSync(path.join(dir, 'card.md'), '**Done.** ![a](a.png)');
    fs.writeFileSync(path.join(dir, 'b.png'), 'png');
    fs.writeFileSync(path.join(dir, 'a.png'), 'png');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'not a picture');
    const d = (await k.api('GET', `/api/tasks/${t.id}`)).body;
    assert.equal(d.task.id, t.id);
    assert.match(d.screen, /the screen of lpf-/);
    assert.equal(d.card, '**Done.** ![a](a.png)');
    assert.deepEqual(d.pictures, ['a.png', 'b.png']);
  });
  test('its changes, from its branch', async () => {
    const t = await order('with changes', { ingredients: ['worktree'] });
    const c = await cooking(t.id);
    const { execFileSync } = await import('node:child_process');
    const g = (...a) => execFileSync('git', ['-C', k.repo, ...a], { stdio: 'ignore' });
    g('checkout', '-q', '-b', c.worktree.branch);
    fs.writeFileSync(path.join(k.repo, 'month.js'), 'export const month = (d) => d.getMonth() + 1;\n');
    g('add', 'month.js');
    g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'Fix the month');
    g('checkout', '-q', 'main');
    const d = (await k.api('GET', `/api/tasks/${t.id}`)).body;
    assert.match(d.diffstat, /month\.js \| 1 \+/);
    assert.match(d.diff, /\+export const month/);
    assert.match(d.commits, /Fix the month/);
  });
  test('an unknown ticket', async () => {
    const r = await k.api('GET', '/api/tasks/order-00000');
    assert.equal(r.status, 404);
    assert.match(r.body.error, /no ticket order-00000/);
  });
  test('a picture from tasting: served so nothing in it can run', async () => {
    const t = await order('pictures');
    const dir = path.join(k.home, 'tasting', t.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'x.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const r = await k.api('GET', `/api/tasks/${t.id}/tasting/x.svg`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/svg+xml');
    assert.match(r.headers.get('content-security-policy'), /sandbox/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await k.api('GET', `/api/tasks/${t.id}/tasting/missing.png`)).status, 404);
    assert.equal((await k.api('GET', `/api/tasks/${t.id}/tasting/notes.txt`)).status, 404);
  });
});

describe('files', () => {
  test('a file is kept under its safe name, never outside the files folder', async () => {
    const res = await fetch(`${k.url}/api/files?name=${encodeURIComponent('../../evil name$.txt')}`, { method: 'POST', headers: { 'x-lpf': '1' }, body: 'hello' });
    const f = await res.json();
    assert.equal(res.status, 200);
    assert.equal(f.name, 'evil name_.txt');
    assert.equal(f.size, 5);
    assert.equal(path.dirname(f.path), path.join(k.home, 'files'));
    assert.equal(fs.readFileSync(f.path, 'utf8'), 'hello');
  });
});

describe('the board', () => {
  test('the page, its script and styles', async () => {
    for (const [p, type] of [['/', 'text/html; charset=utf-8'], ['/app.js', 'text/javascript'], ['/style.css', 'text/css']]) {
      const r = await fetch(k.url + p);
      assert.equal(r.status, 200, p);
      assert.equal(r.headers.get('content-type'), type, p);
    }
  });
  test('nothing outside public/', async () => {
    for (const p of ['/../package.json', '/..%2fpackage.json', '/%2e%2e/%2e%2e/package.json', '/src/server.js', '/nope.html']) {
      const r = await fetch(k.url + p);
      assert.equal(r.status, 404, p);
    }
  });
});

describe('changes from the PRs, in a folder of repositories', () => {
  const SHOP = 'https://github.com/acme/shop/pull/7', API = 'https://github.com/acme/api/pull/3';
  const diff = (file, plus, minus) => `diff --git a/${file} b/${file}\nindex 1111111..2222222 100644\n--- a/${file}\n+++ b/${file}\n@@ -1,2 +1,2 @@\n${minus.map((l) => `-${l}`).join('\n')}\n${plus.map((l) => `+${l}`).join('\n')}\n`;
  let f;
  before(async () => {
    f = await startKitchen({ config: { folder: true }, gh: {
      diffs: { [SHOP]: diff('src/cart.js', ['a', 'b'], ['c']), [API]: `${diff('README.md', ['new'], [])}diff --git a/logo.png b/logo.png\nnew file mode 100644\nBinary files /dev/null and b/logo.png differ\n` },
      commits: { [SHOP]: ['abc1234 Fix the cart'], [API]: ['def5678 Say so'] },
    } });
  });
  after(async () => { await f?.stop(); });
  const done = async (prs) => {
    const t = (await f.post('/api/tickets', { body: `ship ${prs.length}`, ingredients: ['worktree', 'pr'] })).body;
    await ticketAt(f, t.id, 'stove', (x) => x.agent?.status && x.agent.status !== 'starting');
    await f.post('/api/report', { id: t.id, kind: 'done', prs, text: 'ok' });
    return (await f.api('GET', `/api/tasks/${t.id}`)).body;
  };

  test('one PR: its files, counted, its diff and commits, said to be from the PR', async () => {
    const d = await done([SHOP]);
    assert.equal(d.task.worktree, null, 'the kitchen knows no worktree here');
    assert.deepEqual(d.files.map(({ file, add, del, status }) => [file, add, del, status]), [['src/cart.js', 2, 1, 'modified']]);
    assert.match(d.diff, /^diff --git a\/src\/cart\.js b\/src\/cart\.js/);
    assert.equal(d.commits, 'abc1234 Fix the cart');
    assert.deepEqual(d.fromPr, [SHOP]);
    assert.match(d.diffstat, /1 file changed/);
    await f.post(`/api/tasks/${d.task.id}/served`);
  });

  test('two PRs: one list, each file under its repository', async () => {
    const d = await done([SHOP, API]);
    assert.deepEqual(d.files.map(({ file, status, binary }) => [file, status, binary]),
      [['shop/src/cart.js', 'modified', false], ['api/README.md', 'modified', false], ['api/logo.png', 'added', true]]);
    assert.match(d.diff, /^--- a\/shop\/src\/cart\.js$/m);
    assert.match(d.diff, /^\+\+\+ b\/api\/README\.md$/m);
    assert.equal(d.commits, 'abc1234 Fix the cart (shop)\ndef5678 Say so (api)');
    await f.post(`/api/tasks/${d.task.id}/served`);
  });

  test('a PR gh cannot read: no changes, and no error', async () => {
    const d = await done(['https://github.com/acme/gone/pull/1']);
    assert.equal(d.files, undefined);
    assert.equal(d.diff, undefined);
  });
});

describe('ingredients, edited on the board', () => {
  test('one is changed, one added, one deleted: each a commit, what else its file says kept', async () => {
    const before = (await k.state()).cookbook;
    const pr = before.ingredients.find((i) => i.id === 'pr');
    const r = await k.post('/api/ingredients', { id: 'pr', name: 'Draft PR', about: pr.about, tasting: 'Review the PR', body: 'Open a draft PR.\nLink the ticket.' });
    assert.equal(r.status, 200);
    let book = (await k.state()).cookbook;
    const changed = book.ingredients.find((i) => i.id === 'pr');
    assert.equal(changed.body, 'Open a draft PR.\nLink the ticket.');
    assert.match(fs.readFileSync(path.join(book.folder, 'ingredients', 'pr.md'), 'utf8'), /^order: 50$/m, 'its order is kept');

    const added = (await k.post('/api/ingredients', { name: 'Run the tests', body: 'Run them on {branch}.' })).body;
    assert.equal(added.id, 'run-the-tests');
    book = (await k.state()).cookbook;
    assert.equal(book.ingredients.at(-1).id, 'run-the-tests', 'a new one comes last');

    assert.equal((await k.post('/api/ingredients', { name: '  ' })).status, 400);
    assert.equal((await k.post('/api/ingredients', { id: '../x', name: 'x' })).status, 404);

    await k.post('/api/ingredients/delete', { id: 'run-the-tests' });
    assert.ok(!(await k.state()).cookbook.ingredients.some((i) => i.id === 'run-the-tests'));
    const log = execFileSync('git', ['-C', book.folder, 'log', '--format=%s']).toString();
    assert.match(log, /Removed ingredient: Run the tests\nNew ingredient: Run the tests\nChanged: Draft PR/);
    await k.post('/api/ingredients', { id: 'pr', name: pr.name, about: pr.about, tasting: pr.tasting, body: pr.body });
  });
});
