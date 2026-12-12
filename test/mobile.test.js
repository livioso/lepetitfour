// The board on a phone (headless Chrome, its screen and touch emulated): the pass
// shows its list or a ticket, never both; every place is named; and the new order
// fits the screen. Skipped where no Chrome is found.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startKitchen, ticketAt, until } from './support/kitchen.mjs';
import { chrome, openPage } from './support/browser.mjs';

const skip = chrome() ? false : 'no Chrome on this machine';
const shown = (p, sel) => p.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return !!el && el.checkVisibility() && el.getClientRects().length > 0; })()`);
const screen = (p, width, height) => p.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
// What can be tapped but is (partly) off the screen's sides.
const cutOff = (p, scope) => p.eval(`[...document.querySelector(${JSON.stringify(scope)}).querySelectorAll('button, a, select, textarea, input + span')]
  .filter((e) => { const r = e.getBoundingClientRect(); return e.checkVisibility() && r.width && (r.left < -1 || r.right > innerWidth + 1); })
  .map((e) => e.textContent.trim() || e.name)`);

describe('the board on a phone', { skip, concurrency: false }, () => {
  let k, p, a, b;
  before(async () => {
    k = await startKitchen();
    const ready = async (body) => {
      const { id } = (await k.post('/api/tickets', { body })).body;
      await ticketAt(k, id, 'stove', (t) => t.agent && t.agent.status !== 'starting');
      await k.post('/api/report', { id, kind: 'done', text: 'Done: read it.' });
      await ticketAt(k, id, 'tasting');
      return id;
    };
    a = await ready('A first order with a title that is long enough to need more than one line on a phone');
    b = await ready('A second order');
    p = await openPage(`${k.url}/#/kitchen`);
    await screen(p, 390, 700);
    await p.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await p.until('!!document.querySelector("#board tr")', 'the board to render');
  });
  after(async () => { await p?.close(); await k?.stop(); });

  test('every place is on the bar, with its name; no keys are shown', async () => {
    const names = await p.eval(`[...document.querySelectorAll('.side .new-order, .side .nav-item')].filter((e) => e.checkVisibility())
      .map((e) => [...e.querySelectorAll('span:not(.nav-icon, .badge)')].filter((s) => s.checkVisibility()).map((s) => s.textContent).join())`);
    assert.deepEqual(names.sort(), ['Chef', 'Kitchen', 'New order', 'Settings', 'The pass']);
    assert.deepEqual(await cutOff(p, '.side'), []);
    assert.equal(await shown(p, 'kbd.k'), false);
  });

  test('the pass opens on its list, the whole width', async () => {
    await p.click('a[data-nav="needs"]');
    await p.until(`!!document.querySelector('#pass-list [data-open="${a}"]')`, 'the pass');
    assert.equal(await p.eval('location.hash'), '#/needs', 'no ticket opened by itself');
    assert.equal(await p.eval('document.querySelector("#view-pass .list").offsetWidth'), 390);
    assert.equal(await shown(p, '#pass-pane'), false);
  });

  test('a ticket takes the place of the list, and Back brings it back', async () => {
    await p.click(`#pass-list [data-open="${a}"]`);
    await p.until('document.querySelector("#detail").checkVisibility()', 'the ticket');
    assert.equal(await p.eval('document.querySelector("#detail").offsetWidth'), 390);
    assert.equal(await shown(p, '#pass-list'), false);
    assert.deepEqual(await cutOff(p, '#detail'), []);
    assert.ok(await shown(p, '.drawer-close .back'));
    assert.ok(await shown(p, 'a[data-nav="settings"]'), 'the bar stays');
    await p.click('.drawer-close');
    await p.until('document.querySelector("#pass-list").checkVisibility()', 'the list again');
    assert.equal(await shown(p, '#detail'), false);
  });

  test('a ticket that newly needs the patron does not push the list away', async () => {
    const { id } = (await k.post('/api/tickets', { body: 'A third order' })).body;
    // Both agents are in review: one is done, so that the third gets its place.
    await k.post(`/api/tasks/${b}/served`);
    await ticketAt(k, id, 'stove', (t) => t.agent && t.agent.status !== 'starting');
    await k.post('/api/report', { id, kind: 'done', text: 'Done too.' });
    await p.until(`!!document.querySelector('#pass-list [data-open="${id}"]')`, 'it is listed');
    assert.equal(await p.eval('location.hash'), '#/needs');
    assert.ok(await shown(p, '#pass-list'));
    await k.post(`/api/tasks/${id}/served`);
  });

  test('the new order fits a small phone: each model can be picked, Queue it is in sight', async () => {
    await screen(p, 320, 568);
    await p.click('.new-order');
    await p.until('document.querySelector("#new-ticket").open', 'the form');
    assert.deepEqual(await cutOff(p, '#new-ticket'), []);
    const inSight = (sel) => p.eval(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()`);
    assert.ok(await inSight('[data-wiz=queue]'));
    assert.ok(await p.eval('parseFloat(getComputedStyle(document.querySelector("#ticket-form textarea")).fontSize) >= 16'), 'an iPhone does not zoom in');
    // What is missing is said where it can be seen: over the form, not under it.
    await p.click('[data-wiz=queue]');
    await p.until('document.querySelector("#toast").textContent.includes("Say what should be cooked")', 'the toast');
    assert.ok(await p.eval('(() => { const t = document.querySelector("#toast"), r = t.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === t; })()'));
    await p.eval('document.querySelector("#new-ticket").close()');
  });

  test('the timer form fits too, its days on one line', async () => {
    await p.eval('location.hash = "#/schedule/new"');
    await p.until('document.querySelector("#new-ticket").open', 'the form');
    await p.eval('(() => { const s = document.querySelector("#ticket-form [name=kind]"); s.value = "days"; s.dispatchEvent(new Event("change", { bubbles: true })); })()');
    assert.deepEqual(await cutOff(p, '#new-ticket'), []);
    assert.equal(await p.eval('new Set([...document.querySelectorAll(".day span")].map((d) => d.getBoundingClientRect().top)).size'), 1);
    await p.eval('document.querySelector("#new-ticket").close()');
  });

  test('with nothing waiting, the pass says so', async () => {
    await screen(p, 390, 700);
    await k.post(`/api/tasks/${a}/served`);
    await p.eval('location.hash = "#/needs"');
    await p.until('document.querySelector("#view-pass .up-to-date")?.checkVisibility()', 'up to date');
    assert.deepEqual(await cutOff(p, '#view-pass'), []);
  });

  test('no errors along the way', () => {
    assert.deepEqual(p.errors, []);
  });
});
