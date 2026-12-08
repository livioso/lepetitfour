// The board in a real browser (headless Chrome), against a throwaway kitchen:
// it loads clean, the new order form walks its four steps, and the board
// follows the kitchen live. Skipped where no Chrome is found.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startKitchen, ticketAt, until } from './support/kitchen.mjs';
import { chrome, openPage } from './support/browser.mjs';

const skip = chrome() ? false : 'no Chrome on this machine';
const step = (p) => p.eval('Number(document.querySelector("#ticket-form").dataset.step)');
const stepOf = step;
const shown = (p, sel) => p.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return !!el && !el.hidden && el.getClientRects().length > 0; })()`);
const toast = (p, text) => p.until(`(document.querySelector('#toast')?.textContent || '').includes(${JSON.stringify(text)})`, `the toast "${text}"`);

describe('the board', { skip, concurrency: false }, () => {
  let k, p;
  before(async () => {
    k = await startKitchen();
    p = await openPage(`${k.url}/#/kitchen`);
    await p.until('!!document.querySelector("#board tr")', 'the board to render');
  });
  after(async () => { await p?.close(); await k?.stop(); });

  test('it loads with no errors, the terminal module too', async () => {
    assert.deepEqual(p.errors, []);
    const loaded = await p.eval(`performance.getEntriesByType('resource').some((r) => r.name.endsWith('/term-colors.js'))`);
    assert.ok(loaded, 'term-colors.js was fetched');
  });

  test('Settings says which Le Petit Four runs; no reload offered while it is the same', async () => {
    const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    await p.eval('location.hash = "#/settings"');
    await p.until('!!document.querySelector("#settings-pane #version")', 'Settings');
    assert.equal(await p.text('#settings-pane #version'), `Le Petit Four ${version}`);
    assert.equal(await p.eval('document.querySelectorAll("#version").length'), 1, 'only there');
    assert.equal(await p.eval('document.querySelector("#new-version").hidden'), true);
    await p.eval('location.hash = "#/kitchen"');
    await p.until('!!document.querySelector("#board tr")', 'back to the board');
  });

  test('the stations are on the board, with the new order button', async () => {
    const text = await p.text('#board');
    assert.match(text, /New order ticket/);
    assert.match(text, /Done/);
  });

  test('an empty kitchen says where to begin: the first order (no chef here, so no chef link)', async () => {
    assert.match(await p.text('.first-order'), /What should it cook first\?/);
    assert.ok(await shown(p, '.first-order [data-act=new-ticket]'));
    assert.equal(await p.eval('!!document.querySelector(".first-order a[href=\'#/chef\']")'), false);
  });

  test('the new order form opens on step 1, What', async () => {
    await p.click('[data-act=new-ticket]');
    await p.until('document.querySelector("#new-ticket").open', 'the form to open');
    assert.equal(await step(p), 1);
    assert.equal(await p.eval('document.activeElement?.name'), 'body');
    assert.ok(!(await shown(p, '[data-wiz=back]')));
    assert.ok(await shown(p, '[data-wiz=cancel]'));
  });

  test('with nothing said, Next stays on What', async () => {
    await p.click('[data-wiz=next]');
    assert.equal(await step(p), 1);
    await toast(p, 'Say what should be cooked first');
  });

  test('said, it goes on to Ingredients, then Grade', async () => {
    await p.type('#ticket-form [name=body]', 'Fix the **login** page\n\nIt loops after a bad password.');
    await p.click('[data-wiz=next]');
    assert.equal(await step(p), 2);
    assert.ok(await shown(p, '[data-wiz=back]'));
    await p.click('[data-wiz=next]');
    assert.equal(await step(p), 3);
  });

  test('no model is picked for the patron', async () => {
    assert.equal(await p.eval('document.querySelectorAll("#ticket-form [name=grade]:checked").length'), 0);
    assert.equal(await p.eval('document.querySelectorAll("#ticket-form [name=grade]").length'), 3);
  });

  test('with no model, Review is refused: it stays on Grade', async () => {
    await p.click('[data-go="4"]');
    assert.equal(await step(p), 3);
    await toast(p, 'Pick a model');
  });

  test('a model picked, Review shows what will be queued', async () => {
    await p.click('#ticket-form [name=grade][value=classic]');
    await p.click('[data-wiz=next]');
    assert.equal(await step(p), 4);
    const review = await p.text('#ticket-review');
    assert.match(review, /Fix the login page/);
    assert.match(review, /Classic/i);
    assert.ok(await shown(p, '[data-wiz=queue]'));
    assert.ok(!(await shown(p, '[data-wiz=next]')));
  });

  test('Back goes back a step, and the steps in the header go anywhere', async () => {
    await p.click('[data-wiz=back]');
    assert.equal(await step(p), 3);
    await p.click('[data-go="1"]');
    assert.equal(await step(p), 1);
    assert.match(await p.eval('document.querySelector("#ticket-form [name=body]").value'), /login/, 'what was said is kept');
    await p.click('[data-go="4"]');
    assert.equal(await step(p), 4);
  });

  test('Queue it: the order is on the board, with its grade', async () => {
    await p.click('[data-wiz=queue]');
    await p.until('!document.querySelector("#new-ticket").open', 'the form to close');
    await toast(p, 'is queued');
    const t = (await k.state()).state.tasks.find((x) => x.title.includes('Fix the **login** page') || x.title.includes('login'));
    assert.ok(t, 'the kitchen has it');
    assert.equal(t.grade, 'classic');
    assert.equal(t.title, 'Fix the **login** page');
    await p.until(`!!document.querySelector('#board tr[data-open="${t.id}"]')`, 'its row');
  });

  test('with an order on the board, where to begin is gone', async () => {
    await p.until('!document.querySelector(".first-order")', 'the welcome to leave');
  });

  test('opened again, the form starts fresh', async () => {
    await p.click('[data-act=new-ticket]');
    await p.until('document.querySelector("#new-ticket").open');
    assert.equal(await step(p), 1);
    assert.equal(await p.eval('document.querySelector("#ticket-form [name=body]").value'), '');
    assert.equal(await p.eval('document.querySelectorAll("#ticket-form [name=grade]:checked").length'), 0);
    await p.click('[data-wiz=cancel]');
    await p.until('!document.querySelector("#new-ticket").open', 'the form to close');
  });

  test('N opens the form from the board, Escape closes it', async () => {
    await p.eval('document.activeElement?.blur()');
    await p.key('n', { code: 'KeyN', keyCode: 78 });
    await p.until('document.querySelector("#new-ticket").open', 'N to open the form');
    await p.key('Escape', { keyCode: 27 });
    await p.until('!document.querySelector("#new-ticket").open', 'Escape to close it');
  });

  test('Next stays under the mouse from step to step, and Queue it takes its place', async () => {
    await p.click('[data-act=new-ticket]');
    await p.until('document.querySelector("#new-ticket").open', 'the form');
    await p.type('#ticket-form [name=body]', 'next, next, next');
    // A kitchen with many ingredients: step 2 is the tallest.
    await p.eval(`(() => { const box = document.querySelector('#ingredient-pick'); const c = box.querySelector('label'); for (let i = 0; i < 10; i++) { const x = c.cloneNode(true); x.querySelector('input').value = 'extra-' + i; box.append(x); } return true; })()`);
    const at = (sel) => p.eval(`(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return [Math.round(r.top), Math.round(r.right), Math.round(r.left)]; })()`);
    const first = await at('[data-wiz=next]');
    for (const step of [2, 3]) {
      await p.click('[data-wiz=next]');
      assert.equal(await stepOf(p), step);
      assert.deepEqual(await at('[data-wiz=next]'), first, `step ${step}`);
    }
    await p.eval('document.querySelector(".grade-cards input").click()');
    await p.click('[data-wiz=next]');
    const [top, right, left] = await at('[data-wiz=queue]');
    assert.equal(top, first[0]); assert.equal(right, first[1]);
    assert.ok(left <= first[2], 'where Next was, Queue it is');
    await p.key('Escape', { keyCode: 27 });
    await p.until('!document.querySelector("#new-ticket").open', 'the form to close');
  });

  test('an order from elsewhere (the CLI, an agent) shows up live', async () => {
    const t = (await k.post('/api/tickets', { body: 'Made from the outside' })).body;
    await p.until(`!!document.querySelector('#board tr[data-open="${t.id}"]')`, 'the new row, without a reload');
  });

  test('a row clicked opens its ticket beside the board', async () => {
    const t = (await k.state()).state.tasks.find((x) => x.title === 'Made from the outside');
    await p.click(`#board tr[data-open="${t.id}"]`);
    await p.until(`location.hash.includes(${JSON.stringify(t.id)})`, 'the route to the ticket');
    await p.until('!document.querySelector("#detail").hidden', 'the side pane');
    assert.match(await p.text('#detail'), /Made from the outside/);
  });

  test('cooking: its agent shows on the board, with a Terminal tab', async () => {
    const t = (await k.state()).state.tasks.find((x) => x.title === 'Made from the outside');
    await ticketAt(k, t.id, 'stove', (x) => x.agent?.pane);
    await p.until(`[...document.querySelectorAll('#detail [data-tab]')].some((a) => a.dataset.tab === 'term')`, 'the Terminal tab');
  });

  test('served on the board, it leaves for Done', async () => {
    const t = (await k.state()).state.tasks.find((x) => x.title === 'Made from the outside');
    await k.post(`/api/tasks/${t.id}/served`);
    await ticketAt(k, t.id, 'served');
    await p.until(`(() => { const r = document.querySelector('#board tr[data-open="${t.id}"]'); return r?.closest('tbody')?.querySelector('tr.group th')?.textContent.trim().startsWith('Done'); })()`, 'the row under Done');
  });

  test('installable as an app: Chrome finds no reason not to, and the icons are there', async () => {
    const { installabilityErrors } = await p.send('Page.getInstallabilityErrors');
    assert.deepEqual(installabilityErrors, []);
    const { url, errors, data } = await p.send('Page.getAppManifest');
    assert.match(url, /\/manifest\.webmanifest$/);
    assert.deepEqual(errors, []);
    assert.equal(JSON.parse(data).display, 'standalone');
    for (const f of ['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png', 'icon.svg']) {
      const r = await fetch(`${k.url}/${f}`);
      assert.equal(r.status, 200, f);
    }
    assert.equal((await fetch(`${k.url}/manifest.webmanifest`)).headers.get('content-type'), 'application/manifest+json');
  });

  test('installed as an app, its icon carries what needs the patron, and nothing when nothing does', async () => {
    await p.eval('window.__badges = []; navigator.setAppBadge = (n) => (window.__badges.push(n), Promise.resolve()); navigator.clearAppBadge = () => (window.__badges.push(0), Promise.resolve()); true');
    const a = (await k.post('/api/tickets', { body: 'for the badge' })).body;
    await until(async () => (await k.task(a.id)).agent?.status === 'idle' || (await k.task(a.id)).agent?.status === 'working', { what: 'cooking' });
    await k.post('/api/report', { id: a.id, kind: 'done', text: 'done' });
    await p.until('window.__badges.at(-1) >= 1', 'a badge');
    const summary = await p.eval('Number(document.querySelector("#summary .filter.pass b").textContent)');
    assert.equal(await p.eval('window.__badges.at(-1)'), summary, 'the same number as "needs you"');
    for (const t of (await k.api('GET', '/api/state')).body.state.tasks.filter((x) => x.station !== 'served')) await k.post(`/api/tasks/${t.id}/served`);
    await p.until('window.__badges.at(-1) === 0', 'the badge cleared');
  });

  test('no errors along the way', () => {
    assert.deepEqual(p.errors, []);
  });
});
