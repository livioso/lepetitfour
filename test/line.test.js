// The line over time: the expediter's limit, and what the kitchen does on
// herdr's word about each agent (it looks every 4 seconds). Each test has a
// kitchen of its own, and they run side by side.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startKitchen, ticketAt, until } from './support/kitchen.mjs';

const WATCH = { timeout: 15000 };
const kitchen = async (opts, fn) => { const k = await startKitchen(opts); try { await fn(k); } finally { await k.stop(); } };
const order = async (k, body, x = {}) => (await k.post('/api/tickets', { body, ...x })).body;
const cooking = (k, id) => ticketAt(k, id, 'stove', (t) => t.agent?.status && t.agent.status !== 'starting');

describe('the line', { concurrency: 3 }, () => {
  test('one burner: the second order waits, in the order the patron gives', () => kitchen({ config: { parallel: 1 } }, async (k) => {
    const a = await order(k, 'first');
    await cooking(k, a.id);
    const b = await order(k, 'second');
    const c = await order(k, 'third');
    assert.equal((await k.task(b.id)).station, 'tickets');
    assert.ok((await k.task(b.id)).order < (await k.task(c.id)).order);
    assert.equal((await k.state()).kitchen.burners, 1);
    // The patron puts the third first.
    await k.post('/api/tickets/order', { ids: [c.id, b.id, 'order-00000', a.id] });
    assert.equal((await k.task(c.id)).order, 1);
    assert.equal((await k.task(b.id)).order, 2);
    assert.equal((await k.task(a.id)).order, a.order, 'only the rail is reordered');
    // The first is done: the third goes on.
    await k.post(`/api/tasks/${a.id}/served`);
    await cooking(k, c.id);
    assert.equal((await k.task(b.id)).station, 'tickets');
  }));

  test('a review that waits holds its burner; done frees it', () => kitchen({ config: { parallel: 1 } }, async (k) => {
    const a = await order(k, 'to review');
    await cooking(k, a.id);
    await k.post('/api/report', { id: a.id, kind: 'done', text: 'ok' });
    const b = await order(k, 'waits for the review');
    assert.equal((await k.task(a.id)).station, 'tasting');
    assert.equal((await k.task(b.id)).station, 'tickets');
    await k.post(`/api/tasks/${a.id}/served`);
    await cooking(k, b.id);
  }));

  test('more agents at a time in Settings fires the rail at once', () => kitchen({ config: { parallel: 1 } }, async (k) => {
    const a = await order(k, 'a');
    await cooking(k, a.id);
    const b = await order(k, 'b');
    await k.post('/api/settings', { parallel: 2 });
    await cooking(k, b.id);
  }));

  test('on the rail, the patron adds to the order for the agent that takes it', () => kitchen({ config: { parallel: 1 } }, async (k) => {
    const a = await order(k, 'busy');
    await cooking(k, a.id);
    const b = await order(k, 'later one');
    const r = await k.post(`/api/tasks/${b.id}/feedback`, { words: 'also check the footer' });
    assert.equal(r.status, 200);
    const t = await k.task(b.id);
    assert.equal(t.notes.at(-1).kind, 'feedback');
    assert.equal(t.notes.at(-1).text, 'also check the footer');
  }));

  test('a cook that cannot start waits for the patron; Restart tries again', () => kitchen({ herdr: { fail: ['agent start'] } }, async (k) => {
    const a = await order(k, 'will not start');
    const t = await until(async () => { const x = await k.task(a.id); return x.needs?.kind === 'error' && x; }, { what: 'the start to fail' });
    assert.equal(t.needs.text, 'The cook could not start.');
    assert.match(t.needs.detail, /agent start failed/);
    assert.equal(t.agent, null);
    assert.ok(k.called('workspace', 'close', 'w1').length, 'its workspace is closed, not left open');
    k.setHerdr((s) => { s.fail = []; });
    assert.deepEqual((await k.post(`/api/tasks/${a.id}/restart`)).body, { did: 'retry' });
    const c = await cooking(k, a.id);
    assert.equal(c.needs, null);
  }));

  test('Done while it starts, then the start fails: it stays done, and nothing waits for the patron', () => kitchen({ herdr: { failAfter: { 'agent start': 1500 } } }, async (k) => {
    const a = await order(k, 'moved on');
    await until(async () => (await k.task(a.id)).agent?.status === 'starting', { what: 'starting' });
    await k.post(`/api/tasks/${a.id}/served`);
    // The start gives up 1.5 s in, after the move.
    await until(async () => k.called('agent', 'start').length, { what: 'the start' });
    await new Promise((r) => setTimeout(r, 2500));
    const t = await k.task(a.id);
    assert.equal(t.station, 'served');
    assert.equal(t.needs, null, 'no "could not start" on a done ticket');
    assert.equal(t.agent, null);
  }));

  test('timers no longer pause: one paused before is deleted on start; a missed one stays', () => kitchen({
    state: { seq: 1, nextTicket: 1, chat: [], crew: {}, tasks: [], schedules: [
      { id: 'timer-0a0a1', title: 'paused', what: 'tell', to: 'chef', text: 'x', when: { kind: 'daily', time: '09:00' }, enabled: false, nextRun: null, missed: null, runs: 0 },
      { id: 'timer-0a0a2', title: 'missed once', what: 'tell', to: 'chef', text: 'x', when: { kind: 'once', at: '2026-01-01T09:00:00.000Z' }, enabled: false, nextRun: null, missed: { at: '2026-01-01T09:00:00.000Z' }, runs: 0 },
      { id: 'timer-0a0a3', title: 'on', what: 'tell', to: 'chef', text: 'x', when: { kind: 'daily', time: '09:00' }, enabled: true, nextRun: new Date(Date.now() + 86400e3).toISOString(), missed: null, runs: 0 },
    ] },
  }, async (k) => {
    assert.deepEqual((await k.state()).schedules.map((x) => x.id).sort(), ['timer-0a0a2', 'timer-0a0a3']);
  }));

  test('a done ticket left with "could not start" (by an older kitchen) is cleared on start; one on the stove keeps it', () => kitchen({
    config: { parallel: 1 },
    state: { seq: 3, nextTicket: 3, chat: [], crew: {}, tasks: [
      { id: 'order-0d0e1', title: 'done', station: 'served', notes: [], needs: { kind: 'error', text: 'The cook could not start.' }, agent: null },
      { id: 'order-0d0e2', title: 'stove', station: 'stove', notes: [], needs: { kind: 'error', text: 'The cook could not start.' }, agent: null },
    ] },
  }, async (k) => {
    assert.equal((await k.task('order-0d0e1')).needs, null);
    assert.equal((await k.task('order-0d0e2')).needs?.kind, 'error');
  }));

  test('herdr says the agent rests: the board says so, with since when', () => kitchen({}, async (k) => {
    const a = await order(k, 'rest');
    const t = await until(async () => { const x = await k.task(a.id); return x.agent?.status === 'idle' && x; }, { ...WATCH, what: 'idle' });
    assert.ok(Date.parse(t.agent.idleSince) <= Date.now());
    k.setHerdr((s) => { s.agents[t.agent.name] = 'working'; });
    await until(async () => { const x = await k.task(a.id); return x.agent.status === 'working' && x.agent.idleSince === null; }, { ...WATCH, what: 'working again' });
  }));

  test('a usage limit on its screen: paused; Restart carries on', () => kitchen({ herdr: { screen: 'Claude usage limit reached. Resets at 5pm.' } }, async (k) => {
    const a = await order(k, 'limited');
    const t = await until(async () => { const x = await k.task(a.id); return x.agent?.paused && x; }, { ...WATCH, what: 'paused' });
    assert.deepEqual((await k.post(`/api/tasks/${a.id}/restart`)).body, { did: 'resume' });
    assert.ok(k.called('agent', 'prompt', t.agent.name).some((c) => c[3] === 'continue'));
    assert.equal((await k.task(a.id)).agent.paused, false);
  }));

  test('Resume paused agents: every paused one carries on, and only those', () => kitchen({ herdr: { screen: 'Claude usage limit reached. Resets at 5pm.' } }, async (k) => {
    const a = await order(k, 'limited one');
    const t = await until(async () => { const x = await k.task(a.id); return x.agent?.paused && x; }, { ...WATCH, what: 'paused' });
    assert.deepEqual((await k.post('/api/resume')).body, { resumed: 1 });
    assert.ok(k.called('agent', 'prompt', t.agent.name).some((c) => c[3] === 'continue'));
    assert.equal((await k.task(a.id)).agent.paused, false);
  }));

  test('Resume with nothing paused does nothing', () => kitchen({}, async (k) => {
    assert.deepEqual((await k.post('/api/resume')).body, { resumed: 0 });
  }));

  test('told to change something in review, it cooks again: back to Cooking', () => kitchen({}, async (k) => {
    const a = await order(k, 'review loop');
    const t = await until(async () => { const x = await k.task(a.id); return x.agent?.status === 'idle' && x; }, { ...WATCH, what: 'idle' });
    await k.post('/api/report', { id: a.id, kind: 'done', text: 'done' });
    // It must rest in review first (a look of the watch), then work again.
    await until(async () => (await k.task(a.id)).agent.restedInReview, { ...WATCH, what: 'rested in review' });
    k.setHerdr((s) => { s.agents[t.agent.name] = 'working'; });
    const back = await ticketAt(k, a.id, 'stove', (x) => x.backFromReview);
    assert.equal(back.agent.name, t.agent.name, 'the same agent');
    // It reports again: to review.
    await k.post('/api/report', { id: a.id, kind: 'done', text: 'again' });
    assert.equal((await k.task(a.id)).station, 'tasting');
  }));

  test('an agent herdr no longer knows is gone, on the second look; Restart says so', () => kitchen({}, async (k) => {
    const a = await order(k, 'vanish');
    const t = await cooking(k, a.id);
    k.setHerdr((s) => { delete s.agents[t.agent.name]; });
    await until(async () => (await k.task(a.id)).agent.status === 'gone', { timeout: 20000, what: 'gone' });
    assert.deepEqual((await k.post(`/api/tasks/${a.id}/restart`)).body, { did: 'new' });
    const x = await ticketAt(k, a.id, 'stove', (y) => y.agent && y.agent.name !== t.agent.name);
    assert.match(x.notes.at(-1).text, /The last agent was gone/);
  }));

  test('on opening, the kitchen closes what it left behind, and nothing else', () => kitchen({
    herdr: ({ repo }) => ({
      workspaces: [
        { workspace_id: 'wChef', label: 'Chef de cuisine' },
        { workspace_id: 'wNew', label: 'lpf-chef-de-cuisine' },
        { workspace_id: 'wBusy', label: 'Chef de cuisine' },
        { workspace_id: 'wAway', label: 'Chef de cuisine' },
        { workspace_id: 'wMine', label: 'my own work' },
        { workspace_id: 'wGone', label: 'order-abcde a ticket no longer here' },
      ],
      panes: [
        { pane_id: 'wChef:p1', cwd: repo, agent_status: 'idle' },
        { pane_id: 'wNew:p1', cwd: repo, agent_status: 'idle' },
        { pane_id: 'wBusy:p1', cwd: repo, agent_status: 'working' },
        { pane_id: 'wAway:p1', cwd: '/', agent_status: 'idle' },
        { pane_id: 'wMine:p1', cwd: repo, agent_status: 'idle' },
        { pane_id: 'wGone:p1', cwd: repo, agent_status: 'idle' },
      ],
    }),
  }, async (k) => {
    const log = await until(async () => {
      const text = (await k.state()).state.log.map((l) => l.what).join('\n');
      return /tidied up/.test(text) && text;
    }, { what: 'the tidy' });
    assert.match(log, /tidied up 2 workspaces left behind: wChef \(Chef de cuisine\), wNew \(lpf-chef-de-cuisine\)/);
    assert.deepEqual(k.called('workspace', 'close').map((c) => c[2]), ['wChef', 'wNew']);
  }));
});
