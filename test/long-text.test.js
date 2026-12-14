// Long text never pushes a button out of reach: a ticket's title, the new order and
// timer forms, the comment box. And a timer lists its last runs, with their orders.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startKitchen } from './support/kitchen.mjs';
import { chrome, openPage } from './support/browser.mjs';

const skip = chrome() ? false : 'no Chrome on this machine';
const long = Array.from({ length: 60 }, (_, i) => `Line ${i + 1}: what should be cooked, and how we know it is done.`).join('\n');
// Whole in the window, and what a click in its middle lands on.
const reach = (p, sel) => p.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); const r = e.getBoundingClientRect();
  return r.width > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth && e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })()`);

describe('long text', { skip, concurrency: false }, () => {
  let k, p, timer;
  const size = (width, height) => p.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  before(async () => {
    k = await startKitchen({ config: { parallel: 0 } });
    timer = (await k.post('/api/schedules', { title: 'Check the PRs', what: 'ticket', text: long, grade: 'simple', when: { kind: 'daily', time: '09:00' } })).body;
    p = await openPage(`${k.url}/#/kitchen`);
    await p.until('!!document.querySelector("tr.timer")', 'the board');
  });
  after(async () => { await p?.close(); await k?.stop(); });

  for (const [what, title] of [['of many words', 'a title that goes on and on '.repeat(40)], ['without a break', `https://example.com/${'nobreak'.repeat(60)}`]]) {
    test(`a title ${what}: the panel closes, its tabs stay in sight`, async () => {
      const t = (await k.post('/api/tickets', { title, body: 'x', grade: 'simple' })).body;
      for (const [w, h] of [[1300, 800], [1000, 500], [390, 700]]) {
        await size(w, h);
        await p.eval(`location.hash = '#/kitchen/${t.id}'`);
        await p.until(`document.querySelector('#detail').dataset.for === '${t.id}' && !document.querySelector('#detail').hidden`, 'the ticket');
        assert.ok(await reach(p, '#detail .drawer-close'), `close, ${w}x${h}`);
        assert.ok(await reach(p, '#detail .tabs a'), `tabs, ${w}x${h}`);
        assert.ok(await p.eval(`(() => { const d = document.querySelector('#detail'); return d.scrollWidth <= d.clientWidth; })()`), `nothing beside it, ${w}x${h}`);
        assert.ok(await reach(p, '#detail [data-act=whole-title]'), `Show all, ${w}x${h}`);
        await p.click('#detail [data-act=whole-title]');
        assert.ok(await reach(p, '#detail .drawer-close'), `close, the title whole, ${w}x${h}`);
        assert.ok(await reach(p, '#detail .tabs a'), `tabs, the title whole, ${w}x${h}`);
        await p.click('#detail [data-act=whole-title]');
        await p.click('#detail .drawer-close');
        await p.until('document.querySelector("#detail").hidden', 'the panel to close');
      }
    });
  }

  test('the new order and the timer: their buttons stay in sight', async () => {
    for (const [w, h] of [[1300, 800], [1300, 620], [1000, 500], [1000, 380], [390, 700]]) {
      await size(w, h);
      await p.click('[data-act=new-ticket]');
      await p.type('#ticket-form [name=body]', long);
      assert.ok(await reach(p, '[data-wiz=queue]'), `Queue it, ${w}x${h}`);
      assert.ok(await reach(p, '[data-wiz=cancel]'), `Cancel, ${w}x${h}`);
      await p.eval('document.querySelector("#new-ticket").close()');
      await p.click('tr.timer td.title');
      for (const b of ['[data-wiz=queue]', '[data-wiz=cancel]', '[data-act=delete-schedule]', '.timer-acts [data-act=run-schedule]']) assert.ok(await reach(p, b), `the timer's ${b}, ${w}x${h}`);
      await p.eval('document.querySelector("#new-ticket").close()');
    }
    await size(1300, 800);
  });

  test('a timer lists its runs; the order it queued opens from there, and names the timer', async () => {
    await p.click('tr.timer td.title');
    assert.match(await p.text('#timer-runs'), /None yet/);
    await p.eval('document.querySelector("#new-ticket").close()');
    const ran = (await k.post('/api/schedules/run', { id: timer.id })).body;
    const order = ran.history[0].order;
    assert.match(order, /^order-/);
    await p.until(`document.querySelector('#board').textContent.includes('${order}')`, 'the order on the board');
    await p.click('tr.timer td.title');
    assert.equal(await p.eval('document.querySelectorAll("#timer-runs li").length'), 1);
    await p.click('#timer-runs a');
    await p.until(`document.querySelector('#detail').dataset.for === '${order}'`, 'the order');
    assert.equal(await p.eval('document.querySelector("#new-ticket").open'), false);
    assert.ok(await p.eval(`!!document.querySelector('#detail a[href="#/schedule/${timer.id}"]')`), 'a link back to the timer');
    assert.deepEqual(p.errors, []);
  });
});

test('missed runs are kept with the rest, newest first', async () => {
  const day = 86400e3, due = new Date(Date.now() - day).toISOString();
  const k = await startKitchen({ state: { seq: 1, nextTicket: 1, chat: [], crew: {}, tasks: [], log: [], read: {}, schedules: [
    { id: 'timer-0a0a1', title: 'Deps', what: 'ticket', text: 'Update deps', grade: 'simple', enabled: true, runs: 0, nextRun: due, when: { kind: 'daily', time: '09:00' } }] } });
  try {
    const x = (await k.state()).schedules[0];
    assert.deepEqual(x.history, [{ at: due, missed: true }]);
    const y = (await k.post('/api/schedules/run', { id: x.id })).body;
    assert.equal(y.history.length, 2);
    assert.equal(y.history[1].missed, true);
    for (let i = 0; i < 5; i++) await k.post('/api/schedules/run', { id: x.id });
    assert.equal((await k.state()).schedules[0].history.length, 5, 'the last five');
  } finally { await k.stop(); }
});
