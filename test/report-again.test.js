import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startKitchen, ticketAt, until } from './support/kitchen.mjs';
const W = { timeout: 50000 };
const nudges = (k, n) => k.called('agent', 'prompt', n).filter((c) => /have not reported/.test(c[3]));
test('worked after review and did not report: asked once, then rests; a report clears it', async () => {
  const k = await startKitchen({ env: { LPF_REST_MS: '3000' } });
  try {
    const a = (await k.post('/api/tickets', { body: 'x' })).body;
    const t = await until(async () => { const x = await k.task(a.id); return x.agent?.status === 'idle' && x; }, { ...W, what: 'idle' });
    const n = t.agent.name, set = (s) => k.setHerdr((h) => { h.agents[n] = s; });
    const rested = () => until(async () => (await k.task(a.id)).agent.restedInReview, { ...W, what: 'rested' });
    await k.post('/api/report', { id: a.id, kind: 'done', text: 'one' });
    await rested(); set('working'); await ticketAt(k, a.id, 'stove'); set('idle');
    await until(() => nudges(k, n).length === 1, { ...W, what: 'the nudge' });
    assert.equal((await k.task(a.id)).station, 'stove');
    await until(async () => (await k.task(a.id)).station === 'tasting', { ...W, what: 'back in review' });
    assert.equal(nudges(k, n).length, 1, 'asked once'); assert.ok((await k.task(a.id)).unreported);
    await rested(); set('working'); await ticketAt(k, a.id, 'stove'); set('idle');
    await until(() => nudges(k, n).length === 2, { ...W, what: 'asked again in the next round' });
    set('working'); await k.post('/api/report', { id: a.id, kind: 'done', text: 'two' });
    const z = await k.task(a.id); assert.equal(z.station, 'tasting'); assert.equal(z.unreported, null);
  } finally { await k.stop(); }
});
