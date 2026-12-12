// An open ticket's tabs, in a real browser: going from one to the next moves
// nothing sideways, whether the tab's content scrolls or not.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startKitchen, until } from './support/kitchen.mjs';
import { chrome, openPage } from './support/browser.mjs';

const skip = chrome() ? false : 'no Chrome on this machine';

describe('the tabs of a ticket', { skip, concurrency: false }, () => {
  let k, p, id;
  before(async () => {
    k = await startKitchen({ config: { parallel: 1 } });
    id = (await k.post('/api/tickets', { body: 'Fix the month' })).body.id;
    await until(async () => { const s = (await k.task(id)).agent?.status; return s && s !== 'starting'; }, { what: 'cooking' });
    // A report long enough to scroll; the order and the terminal are not.
    const dir = path.join(k.home, 'tasting', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'card.md'), 'The month has two digits now.\n\n'.repeat(60));
    const done = await k.lpf(['done', id, 'no-pr', 'The month has two digits.']);
    assert.equal(done.code, 0, done.err);
    p = await openPage(`${k.url}/#/needs/${id}/card`);
  });
  after(async () => { await p?.close(); await k?.stop(); });

  test('the content keeps its width and every tab its place', async () => {
    const at = {};
    for (const [tab, has] of [['card', '.dish .card p:nth-of-type(60)'], ['order', '.notes'], ['term', '.term']]) {
      await p.until(`!!document.querySelector('#detail .tabs [data-tab="${tab}"]')`, `the ${tab} tab`);
      await p.click(`#detail .tabs [data-tab="${tab}"]`);
      await p.until(`document.querySelector('#detail .tabs a.on')?.dataset.tab === '${tab}' && !!document.querySelector('#detail .body ${has}')`, `${tab} to open`);
      at[tab] = await p.eval(`(() => { const b = document.querySelector('#detail .body'); return { scrolls: b.scrollHeight > b.clientHeight,
        width: b.clientWidth, tabs: [...document.querySelectorAll('#detail .tabs [data-tab]')].map((a) => a.getBoundingClientRect().x) }; })()`);
    }
    assert.deepEqual([at.card.scrolls, at.order.scrolls], [true, false], 'one scrolls, one does not');
    for (const tab of ['order', 'term']) {
      assert.equal(at[tab].width, at.card.width, `${tab}: as wide as the report`);
      assert.deepEqual(at[tab].tabs, at.card.tabs, `${tab}: no tab moved`);
    }
  });
});
