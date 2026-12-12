// Installed on a computer, the board does not zoom; in a browser's tab it does.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startKitchen } from './support/kitchen.mjs';
import { chrome, openPage } from './support/browser.mjs';

const skip = chrome() ? false : 'no Chrome on this machine';

describe('zooming', { skip, concurrency: false }, () => {
  let k, p;
  before(async () => { k = await startKitchen(); });
  after(async () => { await p?.close(); await k?.stop(); });
  const as = async (mode) => {
    await p?.close();
    p = await openPage(`${k.url}/#/kitchen`, { app: mode === 'standalone' });
    await p.until('!!document.querySelector("#board tr")', 'the board');
    assert.equal(await p.eval(`matchMedia('(display-mode: ${mode})').matches`), true, mode);
  };
  const pinch = async () => { await p.send('Input.synthesizePinchGesture', { x: 600, y: 350, scaleFactor: 1.8, gestureSourceType: 'mouse' }); return p.eval('visualViewport.scale'); };
  const stopped = (ev) => p.eval(`(() => { const e = ${ev}; document.querySelector('#board').dispatchEvent(e); return e.defaultPrevented; })()`);
  const key = (c) => `new KeyboardEvent('keydown', { key: '${c}', ${process.platform === 'darwin' ? 'metaKey' : 'ctrlKey'}: true, bubbles: true, cancelable: true })`;
  const gesture = `new Event('gesturestart', { bubbles: true, cancelable: true })`;

  test('installed: no pinch, no ⌘+ or ⌘-; ⌘0 and scrolling stay', async () => {
    await as('standalone');
    // A trackpad's pinch comes as a wheel with Ctrl. Chrome makes one up that way on a Mac only.
    if (process.platform === 'darwin') assert.equal(await pinch(), 1);
    assert.equal(await stopped(`new WheelEvent('wheel', { deltaY: 20, ctrlKey: true, bubbles: true, cancelable: true })`), true, 'a pinch');
    for (const c of ['+', '=', '-']) assert.equal(await stopped(key(c)), true, c);
    assert.equal(await stopped(gesture), true, "Safari's pinch");
    assert.equal(await stopped(key('0')), false, '0');
    assert.equal(await stopped(`new WheelEvent('wheel', { deltaY: 20, bubbles: true, cancelable: true })`), false, 'scrolling');
  });

  test('in a tab: zooming is the browser\'s', async () => {
    await as('browser');
    for (const c of ['+', '-', '0']) assert.equal(await stopped(key(c)), false, c);
    assert.equal(await stopped(gesture), false);
    assert.ok(await pinch() > 1.5);
  });
});
