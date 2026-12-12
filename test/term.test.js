// The board's live terminal, attached while its agent is still starting: the
// ticket has its pane before herdr knows the agent's name (src/term.js).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startKitchen, until, sleep } from './support/kitchen.mjs';
import { endReason, typed, unsent } from '../src/term.js';

let k;
before(async () => { k = await startKitchen({ config: { parallel: 12 }, herdr: { startAfter: 600 } }); });
after(async () => { await k?.stop(); });

const justPlaced = async (body) => {
  const { id } = (await k.post('/api/tickets', { body })).body;
  return until(async () => { const t = await k.task(id); return t?.agent?.pane && t; }, { what: 'the ticket to have its pane', every: 10 });
};
// What the board's EventSource hears, until the terminal says something.
async function hear(id, signal, enough = /"data"|"exit"/) {
  const res = await fetch(`${k.url}/api/term/${id}?cols=80&rows=24`, { signal });
  let text = '';
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    text += chunk;
    if (enough.test(text)) return text;
  }
  return text;
}

test('opened before herdr knows the agent: it waits, and shows no agent_not_found', async () => {
  const t = await justPlaced('opened at once');
  assert.equal(t.agent.status, 'starting');
  const stop = new AbortController();
  const text = await hear(t.id, stop.signal);
  stop.abort();
  assert.doesNotMatch(text, /agent_not_found|"exit"/);
  assert.match(text, /A test agent/);
});

test('closed while it waits: nothing is attached', async () => {
  const t = await justPlaced('opened and closed');
  const stop = new AbortController();
  const heard = hear(t.id, stop.signal).catch(() => {});
  await sleep(150);
  stop.abort();
  await heard;
  await until(async () => (await k.task(t.id)).agent.status !== 'starting', { what: 'the agent to start' });
  await sleep(300);
  assert.equal(k.called('agent', 'attach', t.agent.name).length, 0);
});

const started = async (body) => {
  const t = await justPlaced(body);
  return until(async () => { const x = await k.task(t.id); return x.agent.status !== 'starting' && x; }, { what: 'the agent to start' });
};
const GONE = 'terminal attach failed: terminal t1 not found';

test('dropped while its agent is there: attached again by itself, and logged', async () => {
  const t = await started('dropped once');
  k.setHerdr((s) => { s.endAttach = [GONE]; });
  const stop = new AbortController();
  const text = await hear(t.id, stop.signal, /A test agent|"exit"/);
  stop.abort();
  assert.match(text, /"again":true/);
  assert.match(text, /A test agent/);
  assert.doesNotMatch(text, /"exit"/);
  assert.match(k.output(), /herdr ended it: terminal attach failed/);
});

test('dropped twice: it stops there, and says why', async () => {
  const t = await started('dropped twice');
  k.setHerdr((s) => { s.endAttach = [GONE, GONE, GONE]; });
  const text = await hear(t.id, undefined, /"exit"/);
  k.setHerdr((s) => { s.endAttach = []; });
  assert.equal(k.called('agent', 'attach', t.agent.name).length, 2);
  assert.match(text, /"reason":"terminal attach failed: terminal t1 not found","taken":false/);
});

test('taken over by another window: not taken back by itself', async () => {
  const t = await started('taken over');
  k.setHerdr((s) => { s.endAttach = ['terminal attach taken over']; });
  const text = await hear(t.id, undefined, /"exit"/);
  assert.equal(k.called('agent', 'attach', t.agent.name).length, 1);
  assert.match(text, /"taken":true/);
});

test("herdr's reason is its last line, not the same words on an agent's screen", () => {
  assert.equal(endReason('x\r\nherdr: server shut down: terminal attach taken over\r\n'), 'terminal attach taken over');
  assert.equal(endReason('herdr: server shut down: quoted by the agent\r\nmore of its screen'), null);
});

test('words typed and not sent are known; keys, the mouse and pastes told apart', () => {
  const after = (...keys) => { typed('a', '\r'); for (const x of keys) typed('a', x); return unsent('a'); };
  assert.equal(after('h', 'i'), true);
  assert.equal(after('h', 'i', '\r'), false);
  assert.equal(after('hi\r'), false);
  assert.equal(after('h', '\x03'), false);
  assert.equal(after('\x1b[A', '\x1b[<0;10;5M', '\x1b[I', '\x1b[?1;2c', '\x1b]11;rgb:ff/ff/ff\x07'), false);
  assert.equal(after('\x1b[200~a paste\r\x1b[201~'), true);
  assert.equal(after('h', '\x1b[A'), true, 'an arrow does not send it');
});
