// A new order by keys alone: # and the arrows name an order, Tab goes on to
// the choices, 1 to 9 pick them, ⌘↵ (Ctrl+Enter) queues it.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startKitchen } from './support/kitchen.mjs';
import { chrome, openPage } from './support/browser.mjs';

const skip = chrome() ? false : 'no Chrome on this machine';
const MOD = process.platform === 'darwin' ? 4 : 2; // ⌘ on a Mac, Ctrl elsewhere

describe('a new order by keys alone', { skip, concurrency: false }, () => {
  let k, p, older, newer;
  before(async () => {
    k = await startKitchen({ config: { parallel: 1 } });
    older = (await k.post('/api/tickets', { body: 'The older one' })).body;
    newer = (await k.post('/api/tickets', { body: 'The newer one' })).body;
    p = await openPage(`${k.url}/#/kitchen`);
    await p.until('!!document.querySelector("#board tr")', 'the board');
  });
  after(async () => { await p?.close(); await k?.stop(); });

  const marked = () => p.eval(`document.querySelector('#mentions [aria-selected="true"]')?.dataset.mention ?? null`);
  const tab = (shift = false) => p.key('Tab', { keyCode: 9, modifiers: shift ? 8 : 0 });
  const digit = (n) => p.key(String(n), { code: `Digit${n}`, keyCode: 48 + n });

  test('# lists the orders; ↓ and ↑ mark one, Tab names the marked one', async () => {
    await p.key('n', { code: 'KeyN', keyCode: 78 });
    await p.until(`document.activeElement === document.querySelector('#ticket-form textarea')`, 'the text, focused');
    await p.send('Input.insertText', { text: 'Follow up on #' });
    await p.until(`document.querySelectorAll('#mentions [data-mention]').length >= 2`, 'the list');
    assert.equal(await p.eval(`document.querySelector('#mentions .pick').getAttribute('role')`), 'listbox');
    const first = await marked();
    await p.key('ArrowDown', { keyCode: 40 });
    const second = await marked();
    assert.notEqual(second, first, 'down marks the next');
    await p.key('ArrowUp', { keyCode: 38 });
    assert.equal(await marked(), first, 'up, the one before');
    await p.key('ArrowUp', { keyCode: 38 });
    assert.equal(await marked(), await p.eval(`[...document.querySelectorAll('#mentions [data-mention]')].at(-1).dataset.mention`), 'and round to the last');
    await p.key('ArrowDown', { keyCode: 40 });
    await p.key('ArrowDown', { keyCode: 40 });
    await tab();
    assert.match(await p.eval(`document.querySelector('#ticket-form textarea').value`), new RegExp(`#${second} $`));
    assert.equal(await p.eval(`document.querySelectorAll('#mentions [data-mention]').length`), 0, 'the list closes');
    assert.ok([older.id, newer.id].includes(second));
  });

  test('Tab to the choices: each shows its number, and the number picks it', async () => {
    await tab();
    await p.until(`document.activeElement?.name === 'grade'`, 'on the models');
    assert.notEqual(await p.eval(`getComputedStyle(document.querySelector('#ticket-form [data-key="1"]'), '::after').display`), 'none', 'the numbers show');
    assert.equal(await p.eval(`getComputedStyle(document.querySelector('#ticket-form .form-keys')).visibility`), 'visible');
    const n = await p.eval(`document.querySelectorAll('#ticket-form [data-key]').length`);
    assert.equal(n, 3 + (await k.state()).cookbook.ingredients.length, 'three models, then the ingredients');
    await digit(2);
    assert.equal(await p.eval(`document.querySelector('[name=grade]:checked')?.value`), 'classic');
    assert.equal(await p.eval(`document.activeElement.value`), 'classic', 'focus goes with it');
    await digit(4);
    assert.equal(await p.eval(`document.querySelectorAll('[name=ingredient]:checked').length`), 1, 'the first ingredient');
    await digit(4);
    assert.equal(await p.eval(`document.querySelectorAll('[name=ingredient]:checked').length`), 0, 'again: off');
    await digit(9); // more than there are: nothing
    assert.equal(await p.eval(`document.querySelector('[name=grade]:checked')?.value`), 'classic');
  });

  test('typing a number in the text is just typing', async () => {
    await p.eval(`document.querySelector('#ticket-form textarea').focus()`);
    await digit(1);
    assert.equal(await p.eval(`document.querySelector('[name=grade]:checked')?.value`), 'classic');
    assert.equal(await p.eval(`getComputedStyle(document.querySelector('#ticket-form [data-key="1"]'), '::after').display`), 'none', 'no numbers while writing');
  });

  test('⌘↵ queues it, as ordered', async () => {
    const before = (await k.state()).state.tasks.length;
    await p.key('Enter', { keyCode: 13, modifiers: MOD });
    await p.until(`!document.querySelector('#new-ticket').open`, 'the form closes');
    const t = (await k.state()).state.tasks.at(-1);
    assert.equal((await k.state()).state.tasks.length, before + 1);
    assert.equal(t.grade, 'classic');
    assert.match(t.body, /^Follow up on #order-[0-9a-f]{5}/);
    assert.deepEqual(p.errors, []);
  });
});
