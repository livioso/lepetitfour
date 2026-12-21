// Installed on a computer, the board's window keeps a size its layout fits in;
// in a browser's tab, the size is the browser's.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startKitchen, until } from './support/kitchen.mjs';
import { chrome, openPage } from './support/browser.mjs';

const skip = chrome() ? false : 'no Chrome on this machine';

describe('the window\'s size', { skip, concurrency: false }, () => {
  let k, p;
  before(async () => { k = await startKitchen(); });
  after(async () => { await p?.close(); await k?.stop(); });
  const open = async (app) => {
    await p?.close();
    p = await openPage(`${k.url}/#/kitchen`, { app });
    await p.until('!!document.querySelector("#board tr")', 'the board');
  };
  const resize = async (width, height) => {
    const { windowId } = await p.send('Browser.getWindowForTarget');
    await p.send('Browser.setWindowBounds', { windowId, bounds: { width, height } });
  };
  const size = () => p.eval('[outerWidth, outerHeight]');
  const page = () => p.eval('[innerWidth, innerHeight]');

  test('installed: made too small, it grows back until the page is 400 × 450', async () => {
    await open(true);
    await resize(260, 200);
    await until(async () => (await page()).join() === '400,450', { what: 'the window to grow back' });
    await resize(300, 600);
    await until(async () => (await size()).join() === '400,600', { what: 'only the width to grow back' });
  });

  test('installed: a size above the minimum is kept', async () => {
    await open(true);
    await resize(640, 520);
    await until(async () => (await size()).join() === '640,520', { what: 'the new size' });
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(await size(), [640, 520]);
  });

  // Chrome keeps a tab's window at least 500 wide by itself; the height is the test.
  test('in a tab: no minimum of ours', async () => {
    await open(false);
    await resize(500, 200);
    await until(async () => (await size()).join() === '500,200', { what: 'the small size' });
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(await size(), [500, 200]);
  });
});
