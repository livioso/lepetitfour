// What the patron writes is not lost: by a key, a click beside, or a kitchen
// that does not answer.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startKitchen, until } from './support/kitchen.mjs';
import { chrome, openPage } from './support/browser.mjs';

const skip = chrome() ? false : 'no Chrome on this machine';
const body = 'document.querySelector("#ticket-form [name=body]").value';
const open = 'document.querySelector("#new-ticket").open';

describe('what is written stays', { skip, concurrency: false }, () => {
  let k, p, id;
  const review = () => p.eval(`localStorage.getItem('lpf-review-${id}')`);
  const draft = (text) => p.eval(`localStorage.setItem('lpf-review-${id}', JSON.stringify([{ quote: 'two digits', text: ${JSON.stringify(text)} }]))`);
  const silent = (on) => p.eval(on ? 'window.realFetch ??= fetch, window.fetch = (u, o) => (o?.method === "POST" ? Promise.reject(new TypeError("Failed to fetch")) : realFetch(u, o)), true' : 'window.fetch = realFetch, true');
  const mouse = async (x, y) => { for (const type of ['mousePressed', 'mouseReleased']) await p.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); };
  const cancel = async () => { await p.click('[data-wiz=cancel]'); await p.until(`!${open}`, 'the form to close'); };
  before(async () => {
    k = await startKitchen({ config: { parallel: 1 } });
    id = (await k.post('/api/tickets', { body: 'Fix the month' })).body.id;
    await until(async () => { const s = (await k.task(id)).agent?.status; return s && s !== 'starting'; }, { what: 'cooking' });
    fs.mkdirSync(path.join(k.home, 'tasting', id), { recursive: true });
    fs.writeFileSync(path.join(k.home, 'tasting', id, 'card.md'), 'The month has two digits now.');
    assert.equal((await k.lpf(['done', id, 'no-pr', 'Two digits.'])).code, 0);
    p = await openPage(`${k.url}/#/needs/${id}/card`);
    await p.until('!!document.querySelector(".dish .card p")', 'the report');
  });
  after(async () => { await p?.close(); await k?.stop(); });

  test('F takes the review comments along, as the button does', async () => {
    await draft('say it in the title');
    await p.key('f', { code: 'KeyF', keyCode: 70 });
    await p.until(open, 'the form');
    assert.match(await p.eval(body), /say it in the title/);
    await cancel();
  });

  test('a follow-up cancelled: another order leaves its comments alone', async () => {
    await draft('keep me');
    await p.click('#detail [data-act=follow-up]');
    await p.until(open, 'the form');
    await cancel();
    await p.click('[data-act=new-ticket]');
    await p.type('#ticket-form [name=body]', 'Something else');
    await p.click('[name=grade][value=simple]');
    await p.click('[data-wiz=queue]');
    await p.until('document.querySelector("#toast").textContent.includes("is queued")', 'queued');
    assert.match(await review(), /keep me/);
  });

  test('Esc and a click beside keep a form with something written; Cancel closes it', async () => {
    await p.click('[data-act=new-ticket]');
    await p.type('#ticket-form [name=body]', 'A long thought');
    await mouse(5, 5);
    assert.equal(await p.eval(open), true, 'a click beside');
    await p.key('Escape', { keyCode: 27 });
    assert.equal(await p.eval(open), true, 'Esc');
    assert.equal(await p.eval(body), 'A long thought');
    await cancel();
    await p.click('[data-act=new-ticket]');
    assert.equal(await p.eval(body), '', 'the next one starts empty');
    await mouse(5, 5);
    await p.until(`!${open}`, 'an empty one to close on a click beside');
  });

  test('a timer changed and not saved stays open too', async () => {
    await p.eval('location.hash = "#/schedule/new"');
    await p.until(open, 'the timer form');
    await p.eval('document.querySelector("#ticket-form [name=time]").value = "07:15"');
    await mouse(5, 5);
    assert.equal(await p.eval(open), true);
    await cancel();
  });

  test('the kitchen does not answer: the order and the word to the chef are still there', async () => {
    await p.click('[data-act=new-ticket]');
    await p.type('#ticket-form [name=body]', 'Not to be lost');
    await p.click('[name=grade][value=simple]');
    await silent(true);
    await p.click('[data-wiz=queue]');
    await p.until('document.querySelector("#toast").textContent.includes("does not answer")', 'the toast');
    assert.equal(await p.eval(open), true);
    assert.equal(await p.eval(body), 'Not to be lost');
    await silent(false);
    await cancel();
    await p.eval('location.hash = "#/crew"');
    await p.until('!document.querySelector("#view-crew").hidden', 'the chef');
    await silent(true);
    await p.type('#msg', 'Dear chef');
    await p.key('Enter', { keyCode: 13 });
    await p.until('document.querySelector("#msg").value === "Dear chef"', 'the message back in its field');
    await silent(false);
  });

  test('a setting changed and not saved stays when the kitchen changes', async () => {
    await p.eval('location.hash = "#/settings"');
    await p.until('!!document.querySelector("#settings-form")', 'Settings');
    await p.eval('document.querySelector("#settings-form [name=parallel]").value = "4"; document.activeElement?.blur(); window.oldForm = document.querySelector("#settings-form"); true');
    await k.post('/api/tickets', { body: 'the kitchen changes' });
    await p.until('document.querySelector("#settings-form") !== window.oldForm', 'Settings drawn again');
    assert.equal(await p.eval('document.querySelector("#settings-form [name=parallel]").value'), '4');
    await p.click('#settings-form [type=submit]');
    await p.until('document.querySelector("#toast").textContent.includes("Settings saved")', 'saved');
    await p.until('document.querySelector("#settings-form [name=parallel]").defaultValue === "4"', 'the saved value');
  });
});
