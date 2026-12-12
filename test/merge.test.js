// Served on merge: a ticket at tasting with a draft PR goes to Done as soon as
// the patron merges it (the kitchen asks gh; here every 300 ms, not a minute).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startKitchen, ticketAt, until, sleep } from './support/kitchen.mjs';

const PR = 'https://github.com/acme/app/pull/7';
const PR2 = 'https://github.com/acme/api/pull/12';
const kitchen = async (opts, fn) => {
  const k = await startKitchen({ ...opts, env: { LPF_MERGE_MS: '300' } });
  try { await fn(k); } finally { await k.stop(); }
};
// An order cooked and reported done with these PRs: it is at tasting.
async function tasting(k, prs) {
  const t = (await k.post('/api/tickets', { body: 'cook it' })).body;
  await ticketAt(k, t.id, 'stove', (x) => x.agent?.status && x.agent.status !== 'starting');
  const r = await k.post('/api/report', { id: t.id, kind: 'done', text: 'ready', prs });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await ticketAt(k, t.id, 'tasting');
  return t.id;
}
const asked = (k, url) => k.ghCalls().filter((c) => c[0] === 'pr' && c[1] === 'view' && c[2] === url).length;

describe('served on merge', { concurrency: true }, () => {
  test('an open PR stays at tasting; merged, it is served', () => kitchen({}, async (k) => {
    k.setPr(PR, 'OPEN');
    const id = await tasting(k, [PR]);
    await until(() => asked(k, PR) >= 2, { what: 'gh asked twice' });
    assert.equal((await k.task(id)).station, 'tasting');
    k.setPr(PR, 'MERGED');
    const t = await ticketAt(k, id, 'served');
    assert.ok(t.servedAt, 'when it was served');
  }));

  test('the PR the agent gave is kept on the ticket', () => kitchen({}, async (k) => {
    k.setPr(PR, 'OPEN');
    const id = await tasting(k, [PR]);
    const t = await k.task(id);
    assert.equal(t.pr, PR);
    assert.deepEqual(t.prs, [PR]);
  }));

  test('merged before the cook came back: its report waits to be read', () => kitchen({}, async (k) => {
    k.setPr(PR, `MERGED ${new Date(Date.now() - 60000).toISOString()}`);
    const id = await tasting(k, [PR]);
    const t = await ticketAt(k, id, 'tasting', (x) => x.merged);
    assert.ok(t.agent, 'its agent is still there');
    await sleep(700);
    assert.equal((await k.task(id)).station, 'tasting');
    await k.post(`/api/tasks/${id}/served`);
    await ticketAt(k, id, 'served');
  }));

  test('merged after the report, by the patron: served', () => kitchen({}, async (k) => {
    k.setPr(PR, 'OPEN');
    const id = await tasting(k, [PR]);
    k.setPr(PR, `MERGED ${new Date(Date.now() + 1000).toISOString()}`);
    await ticketAt(k, id, 'served');
  }));

  test('a closed PR is not merged: the ticket waits for the patron', () => kitchen({}, async (k) => {
    k.setPr(PR, 'CLOSED');
    const id = await tasting(k, [PR]);
    await until(() => asked(k, PR) >= 3, { what: 'gh asked' });
    assert.equal((await k.task(id)).station, 'tasting');
  }));

  test('a PR gh cannot see (no access, gone) changes nothing', () => kitchen({}, async (k) => {
    const id = await tasting(k, [PR]);
    await until(() => asked(k, PR) >= 3, { what: 'gh asked' });
    assert.equal((await k.task(id)).station, 'tasting');
  }));

  test('one PR per repository: served only when all are merged', () => kitchen({}, async (k) => {
    k.setPr(PR, 'MERGED');
    k.setPr(PR2, 'OPEN');
    const id = await tasting(k, [PR, PR2]);
    await until(() => asked(k, PR2) >= 2, { what: 'gh asked about the second' });
    assert.equal((await k.task(id)).station, 'tasting');
    k.setPr(PR2, 'MERGED');
    await ticketAt(k, id, 'served');
  }));

  test('the same PR given twice is asked about once a round', () => kitchen({}, async (k) => {
    k.setPr(PR, 'OPEN');
    const id = await tasting(k, [PR, PR]);
    assert.deepEqual((await k.task(id)).prs, [PR]);
  }));

  test('no PR: gh is never asked, the ticket waits for the patron', () => kitchen({}, async (k) => {
    const id = await tasting(k, undefined);
    await sleep(1200);
    assert.equal(k.ghCalls().filter((c) => c[0] === 'pr').length, 0);
    assert.equal((await k.task(id)).station, 'tasting');
  }));

  test('only http(s) links count as PRs', () => kitchen({}, async (k) => {
    const id = await tasting(k, ['#7', 'pull/7', 'javascript:alert(1)']);
    const t = await k.task(id);
    assert.ok(!t.pr && !t.prs, JSON.stringify(t.prs));
  }));

  test('the agent goes when its ticket is served on merge', () => kitchen({}, async (k) => {
    k.setPr(PR, 'OPEN');
    const id = await tasting(k, [PR]);
    const before = await k.task(id);
    assert.ok(before.agent?.name, 'an agent at tasting');
    k.setPr(PR, 'MERGED');
    await ticketAt(k, id, 'served');
    await until(async () => !(await k.task(id)).agent, { what: 'the agent to go' });
  }));

  test('the board hears of it: a note says it was merged', () => kitchen({}, async (k) => {
    k.setPr(PR, 'MERGED');
    const id = await tasting(k, [PR]);
    await ticketAt(k, id, 'served');
    const st = await k.state();
    const said = JSON.stringify(st);
    assert.match(said, new RegExp(`${id} was merged`));
  }));
});
