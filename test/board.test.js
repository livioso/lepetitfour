// The board in a real browser (headless Chrome), against a throwaway kitchen:
// it loads clean, the new order form (one page) queues an order, and the board
// follows the kitchen live. Skipped where no Chrome is found.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startKitchen, ticketAt, until } from './support/kitchen.mjs';
import { chrome, openPage } from './support/browser.mjs';

const skip = chrome() ? false : 'no Chrome on this machine';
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

  test('the new order form opens on one page: the text in focus, the model and the ingredients beside', async () => {
    await p.click('[data-act=new-ticket]');
    await p.until('document.querySelector("#new-ticket").open', 'the form to open');
    assert.equal(await p.eval('document.activeElement?.name'), 'body');
    assert.ok(await shown(p, '#grade-pick'));
    assert.ok(await shown(p, '#ingredient-pick input + span'));
    assert.ok(await shown(p, '[data-wiz=cancel]'));
    assert.ok(await shown(p, '[data-wiz=queue]'), 'Queue it, always there');
    assert.equal(await p.eval('document.querySelectorAll(".wiz-steps, .wiz-step, [data-wiz=next]").length'), 0, 'no steps, no Next');
  });

  test('with nothing said, Queue it is refused, and says why', async () => {
    await p.click('[data-wiz=queue]');
    await toast(p, 'Say what should be cooked first');
    assert.ok(await p.eval('document.querySelector("#new-ticket").open'));
  });

  test('no model is picked for the patron', async () => {
    assert.equal(await p.eval('document.querySelectorAll("#ticket-form [name=grade]:checked").length'), 0);
    assert.equal(await p.eval('document.querySelectorAll("#grade-pick [name=grade]").length'), 3);
  });

  test('said, but no model: refused, and the model is in focus', async () => {
    await p.type('#ticket-form [name=body]', 'Fix the **login** page\n\nIt loops after a bad password.');
    await p.click('[data-wiz=queue]');
    await toast(p, 'Pick a model');
    assert.equal(await p.eval('document.activeElement?.name'), 'grade');
    assert.ok(await p.eval('document.querySelector("#new-ticket").open'));
  });

  test('the text grows with what is written, from a few lines', async () => {
    const h = () => p.eval('document.querySelector("#ticket-form [name=body]").getBoundingClientRect().height');
    const before = await h();
    assert.ok(before < 110, `small to begin with (${before}px)`);
    await p.type('#ticket-form [name=body]', '\nmore\nand more\nand more\nand more');
    await p.eval('document.querySelector("#ticket-form [name=body]").dispatchEvent(new Event("input", { bubbles: true })); true');
    assert.ok(await h() > before, 'taller');
    await p.eval('const t = document.querySelector("#ticket-form [name=body]"); t.value = t.value.split("\\n").slice(0, 3).join("\\n"); true');
  });

  test('ticking an ingredient does not change its size', async () => {
    const w = () => p.eval('document.querySelector("#ingredient-pick span").getBoundingClientRect().width');
    const before = await w();
    await p.click('#ingredient-pick input');
    assert.equal(await w(), before);
    await p.click('#ingredient-pick input');
  });

  test('picked looks picked; in focus looks otherwise', async () => {
    await p.click('#grade-pick [value=classic]');
    const look = (sel) => p.eval(`(() => { const s = getComputedStyle(document.querySelector('${sel}')); return [s.backgroundColor, s.outlineStyle]; })()`);
    const [pickedBg] = await look('#grade-pick [value=classic] + span');
    await p.eval('document.querySelector("#ingredient-pick input").focus(); true');
    await p.key('Tab'); await p.key('Tab', { modifiers: 8 }); // by the keyboard, so it is :focus-visible
    const [focusBg, focusOutline] = await look('#ingredient-pick input + span');
    assert.notEqual(focusBg, pickedBg, 'focus is not a fill');
    assert.notEqual(focusOutline, 'none', 'focus is a ring');
  });

  test('Queue it: the order is on the board, with its grade', async () => {
    await p.click('#grade-pick [value=classic]');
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

  test('⌘↵ queues it from the text', async () => {
    await p.click('[data-act=new-ticket]');
    await p.until('document.querySelector("#new-ticket").open', 'the form');
    await p.type('#ticket-form [name=body]', 'quick one');
    await p.click('#grade-pick [value=simple]');
    await p.eval('document.querySelector("#ticket-form [name=body]").focus(); true');
    await p.key('Enter', { keyCode: 13, modifiers: 4 });
    await p.until('!document.querySelector("#new-ticket").open', 'the form to close');
    await toast(p, 'is queued');
    const q = await until(async () => (await k.state()).state.tasks.find((x) => x.title === 'quick one'), { what: 'the order' });
    await k.post(`/api/tasks/${q.id}/served`); // out of the way: the kitchen has two places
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
    const summary = await p.eval('Number(document.querySelector("#summary .filter[data-f=needs] b").textContent)');
    assert.equal(await p.eval('window.__badges.at(-1)'), summary, 'the same number as "needs you"');
    for (const t of (await k.api('GET', '/api/state')).body.state.tasks.filter((x) => x.station !== 'served')) await k.post(`/api/tasks/${t.id}/served`);
    await p.until('window.__badges.at(-1) === 0', 'the badge cleared');
  });

  test('# in a new order lists the orders, in sight: not cut off by the form', async () => {
    await p.goto(`${k.url}/#/kitchen`);
    await p.until('!!document.querySelector("#board tr[data-open]")', 'an order on the board');
    await p.key('n');
    await p.until('document.querySelector("#new-ticket").open', 'the form');
    await p.type('#ticket-form textarea', 'as in #');
    await p.eval('document.querySelector("#ticket-form textarea").dispatchEvent(new Event("input", { bubbles: true })); true');
    await p.until('!!document.querySelector("#mentions [data-mention]")', 'the list');
    // Every entry is where a click lands on it, inside the form.
    const seen = await p.eval(`[...document.querySelectorAll('#mentions [data-mention]')].every((b) => { const r = b.getBoundingClientRect(); const f = document.querySelector('#new-ticket').getBoundingClientRect();
      return r.top >= f.top && r.bottom <= f.bottom && document.elementFromPoint(r.left + 20, r.top + r.height / 2)?.closest('[data-mention]') === b; })`);
    assert.ok(seen, 'each entry in sight');
    await p.key('Escape');
    await p.eval('document.querySelector("#new-ticket").open && document.querySelector("#new-ticket").close(); true');
  });

  test('⇧N writes a new timer in the same form as an order, with when and what it does', async () => {
    await p.goto(`${k.url}/#/kitchen`);
    await p.until('!!document.querySelector("#summary b")', 'the board');
    assert.match(await p.text('#board .prep-foot'), /⇧N/);
    assert.equal(await p.eval('!!document.querySelector(\'[data-nav="schedule"]\')'), false, 'no Timers page in the nav');
    await p.key('N', { code: 'KeyN', keyCode: 78, modifiers: 8 });
    await p.until('document.querySelector("#new-ticket").open && document.querySelector("#ticket-form").dataset.mode === "timer"', 'the form, for a timer');
    assert.equal(await p.text('#form-title'), 'New timer');
    assert.ok(await shown(p, '.when-pick'));
    assert.ok(await shown(p, '#grade-pick'));
    // A word to the chef has no model, no ingredients.
    await p.click('[name=what][value=tell]');
    assert.ok(!(await shown(p, '#grade-pick')));
    await p.click('[name=what][value=ticket]');
    await p.type('#ticket-form [name=body]', 'Update the dependencies\n\nAnd run the tests.');
    await p.click('#grade-pick [value=classic]');
    await p.click('#ingredient-pick input[value=worktree]');
    await p.eval('const f = document.querySelector("#ticket-form"); f.kind.value = "daily"; f.kind.dispatchEvent(new Event("change", { bubbles: true })); f.time.value = "07:30"; true');
    await p.click('[data-wiz=queue]');
    await p.until('!document.querySelector("#new-ticket").open', 'the form to close');
    await toast(p, 'Timer set');
    const x = (await k.state()).schedules.find((y) => y.title === 'Update the dependencies');
    assert.ok(x, 'the timer, named by its first line');
    assert.deepEqual([x.what, x.grade, x.ingredients, x.when.kind, x.when.time], ['ticket', 'classic', ['worktree'], 'daily', '07:30']);
  });

  test('a timer in Mise en place opens in the form, as it is; Save keeps the change', async () => {
    const x = (await k.state()).schedules.find((y) => y.title === 'Update the dependencies');
    await p.until(`!!document.querySelector('#board [data-schedule="${x.id}"]')`, 'its row');
    await p.click(`#board [data-schedule="${x.id}"] td.title`);
    await p.until('document.querySelector("#new-ticket").open', 'the form');
    assert.match(await p.text('#form-title'), /Timer: Update the dependencies/);
    assert.equal(await p.eval('document.querySelector("#ticket-form [name=body]").value'), x.text);
    assert.equal(await p.eval('document.querySelector("#grade-pick [value=classic]").checked'), true);
    assert.equal(await p.eval('document.querySelector("#ingredient-pick [value=worktree]").checked'), true);
    assert.ok(await shown(p, '.timer-acts [data-act=run-schedule]'));
    await p.eval('document.querySelector("#ticket-form").time.value = "08:15"; true');
    await p.click('[data-wiz=queue]');
    await p.until('!document.querySelector("#new-ticket").open', 'the form to close');
    const y = (await k.state()).schedules.find((z) => z.id === x.id);
    assert.equal(y.when.time, '08:15');
    assert.equal(y.title, 'Update the dependencies', 'the same name: the text did not change');
  });

  test('a link to a timer (#/schedule/<id>) opens it in the form, over the kitchen', async () => {
    const x = (await k.state()).schedules.find((y) => y.title === 'Update the dependencies');
    await p.goto(`${k.url}/#/schedule/${x.id}`);
    await p.until(`document.querySelector("#new-ticket").open && document.querySelector("#ticket-form").dataset.id === "${x.id}"`, 'the timer in the form');
    assert.equal(await p.eval('location.hash'), '#/kitchen');
    await p.key('Escape', { keyCode: 27 });
  });

  test('New order, first in the sidebar, opens the form', async () => {
    await p.until('!document.querySelector("#new-ticket").open', 'closed');
    await p.click('.side .new-order');
    await p.until('document.querySelector("#new-ticket").open && document.querySelector("#ticket-form").dataset.mode === "ticket"', 'the order form');
    assert.equal(await p.text('#form-title'), 'New order ticket');
    assert.ok(!(await shown(p, '.when-pick')), 'no when for an order');
    await p.key('Escape', { keyCode: 27 });
  });

  test('told to change something in review, it stays on the pass, apart and not counted, its report still there', async () => {
    const a = (await k.post('/api/tickets', { body: 'Rework me' })).body;
    const t = await until(async () => { const x = await k.task(a.id); return x.agent?.status === 'idle' && x; }, { timeout: 15000, what: 'idle' });
    await k.post('/api/report', { id: a.id, kind: 'done', text: 'The first report.' });
    await p.goto(`${k.url}/#/needs/${a.id}`);
    await p.until(`!!document.querySelector('#pass-list .k-review[data-open="${a.id}"]')`, 'waiting on the pass');
    const waiting = await p.text('#pass-count');
    await until(async () => (await k.task(a.id)).agent.restedInReview, { timeout: 15000, what: 'rested in review' });
    k.setHerdr((s) => { s.agents[t.agent.name] = 'working'; });
    await p.until(`!!document.querySelector('#pass-list .k-rework[data-open="${a.id}"]')`, 'being reworked, on the pass', 15000);
    assert.equal(await p.eval(`!!document.querySelector('#pass-list .k-review[data-open="${a.id}"]')`), false, 'listed once');
    assert.notEqual(await p.text('#pass-count'), waiting, 'not counted as waiting');
    assert.match(await p.text('#detail .dish'), /working on your feedback[\s\S]*The first report\./);
    assert.ok(await shown(p, '#detail .dish.reviewing'), 'still open to comments');
    // Nothing waits: the pass does not open it by itself.
    await p.goto(`${k.url}/#/kitchen`);
    await p.click('a[data-nav="needs"]');
    await p.until(`!!document.querySelector('#pass-list .k-rework[data-open="${a.id}"]')`, 'the pass');
    assert.equal(await p.eval('location.hash'), '#/needs');
    // Its agent stuck at a prompt or gone is an ask, and it is listed once, there.
    k.setHerdr((s) => { delete s.agents[t.agent.name]; });
    await p.until(`!!document.querySelector('#pass-list .k-idle[data-open="${a.id}"]')`, 'an ask: its agent is gone', 20000);
    assert.equal(await p.eval(`document.querySelectorAll('#pass-list [data-open="${a.id}"]').length`), 1);
    k.setHerdr((s) => { s.agents[t.agent.name] = 'working'; });
    await p.until(`!!document.querySelector('#pass-list .k-rework[data-open="${a.id}"]')`, 'at work again', 15000);
    // It reports again: it waits for the patron, with the new report.
    await k.post('/api/report', { id: a.id, kind: 'done', text: 'The second report.' });
    await p.until(`!!document.querySelector('#pass-list .k-review[data-open="${a.id}"]')`, 'waiting again');
    // And above the report, when it was updated and what changed.
    await p.click(`#pass-list [data-open="${a.id}"]`);
    await p.until(`/^Updated .*The second report\\.$/.test(document.querySelector('#detail .dish > .updated p')?.textContent)`, 'what changed, above the report');
    // Sent back once more: the one line says it is being worked on, until it reports.
    k.setHerdr((s) => { s.agents[t.agent.name] = 'idle'; });
    await until(async () => (await k.task(a.id)).agent.restedInReview, { timeout: 15000, what: 'rested in review again' });
    k.setHerdr((s) => { s.agents[t.agent.name] = 'working'; });
    await p.until(`!!document.querySelector('#detail .dish > .rework-note')`, 'being reworked again', 15000);
    assert.equal(await p.eval(`!!document.querySelector('#detail .dish > .updated')`), false);
    await k.post('/api/report', { id: a.id, kind: 'done', text: 'The third report.' });
    await p.until(`/^Updated .*The third report\\.$/.test(document.querySelector('#detail .dish > .updated p')?.textContent)`, 'the third, above the report');
    assert.equal(await p.eval(`!!document.querySelector('#detail .dish > .rework-note')`), false);
    assert.match(await p.text('#detail .dish > .updated details'), /1 earlier.*The second report\./s);
    assert.equal(await p.eval(`!!document.querySelector('#pass-list .k-rework')`), false);
    await k.post(`/api/tasks/${a.id}/served`);
  });

  test('no errors along the way', () => {
    // A terminal opened, or sent a key or its size, just as its agent goes finds it gone: the board lets that go.
    const late = /status of 404 .*\/api\/term\/[\w-]+(\/[\w-]+|\?\S*)$/;
    assert.deepEqual(p.errors.filter((e) => !late.test(e.trim())), []);
  });
});
