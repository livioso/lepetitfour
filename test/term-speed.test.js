// The board's terminal draws quickly (public/term-speed.js), and draws the
// same: the real ghostty-web in headless Chrome, with and without it.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { blank, midFrame } from '../public/term-speed.js';
import { startKitchen } from './support/kitchen.mjs';
import { chrome, openPage } from './support/browser.mjs';

const skip = chrome() ? false : 'no Chrome on this machine';

describe('which cells draw nothing', () => {
  const cell = (o) => ({ codepoint: 32, grapheme_len: 0, hyperlink_id: 0, flags: 0, ...o });
  test('a space and an empty cell, in bold too', () => {
    assert.ok(blank(cell()));
    assert.ok(blank(cell({ codepoint: 0 })));
    assert.ok(blank(cell({ flags: 1 })));
  });
  test('not a letter, an underlined or struck space, a link, a joined character', () => {
    for (const o of [{ codepoint: 65 }, { flags: 4 }, { flags: 8 }, { hyperlink_id: 1 }, { grapheme_len: 1 }]) assert.ok(!blank(cell(o)), JSON.stringify(o));
  });
});

test('a frame in pieces is on its way until its end', () => {
  assert.equal(midFrame(false, 'a'), false);
  assert.equal(midFrame(false, '\x1b[?2026ha'), true);
  assert.equal(midFrame(true, 'b'), true);
  assert.equal(midFrame(true, 'c\x1b[?2026l'), false);
  assert.equal(midFrame(false, '\x1b[?2026ha\x1b[?2026l'), false);
  assert.equal(midFrame(true, '\x1b[?2026l\x1b[?2026hb'), true);
});

describe('in the browser', { skip, concurrency: false }, () => {
  let k, p;
  before(async () => {
    k = await startKitchen();
    p = await openPage(`${k.url}/#/kitchen`);
    await p.eval(`(async () => {
      const G = await import('/vendor/ghostty/ghostty-web.js'); await G.init();
      const { speedUp } = await import('/term-speed.js');
      window.make = (quick) => {
        const el = document.createElement('div'); document.body.append(el);
        const term = new G.Terminal({ cols: 40, rows: 12, fontSize: 13, cursorBlink: false, scrollback: 100 });
        term.open(el); if (quick) speedUp(term);
        cancelAnimationFrame(term.animationFrameId); // the tests draw by hand
        term.draw = () => term.renderer.render(term.wasmTerm, false, term.viewportY, term, 0);
        term.picture = () => term.canvas.toDataURL();
        return term;
      };
    })()`);
  });
  after(async () => { await p?.close(); await k?.stop(); });

  test('the picture is the same, pixel for pixel: styles, wide and joined characters, scrolled back', async () => {
    const r = await p.eval(`(() => {
      const [a, b] = [make(false), make(true)];
      const text = '\\x1b[1mbold\\x1b[0m \\x1b[3mitalic\\x1b[0m \\x1b[4munder  line\\x1b[0m \\x1b[9mst ruck\\x1b[0m\\r\\n'
        + '\\x1b[7m inverse \\x1b[0m \\x1b[48;2;200;220;240m panel   \\x1b[0m\\r\\n日本 e\\u0301 👩‍🚀\\r\\n\\x1b[2mfaint\\x1b[0m';
      const out = [];
      const same = (what) => { a.draw(); b.draw(); out.push([what, a.picture() === b.picture()]); };
      for (const t of [a, b]) t.write(text); same('first');
      for (const t of [a, b]) t.write('\\x1b[2;3Hchanged'); same('a row changed');
      for (const t of [a, b]) t.write(Array.from({ length: 40 }, (_, i) => '\\r\\nline ' + i).join('')); same('scrolled');
      for (const t of [a, b]) t.scrollLines(-5); same('scrolled back');
      for (const t of [a, b]) { t.reset(); t.write('after a reset'); } same('reset');
      const empty = make(false); empty.draw(); out.push(['not just empty', a.picture() !== empty.picture()]);
      return out;
    })()`);
    for (const [what, ok] of r) assert.ok(ok, what);
  });

  test('the screen is read once a frame, whatever changed', async () => {
    const reads = await p.eval(`[false, true].map((quick) => {
      const t = make(quick); t.draw();
      let n = 0; const v = t.wasmTerm.getViewport; t.wasmTerm.getViewport = function () { n++; return v.call(this); };
      t.write(Array.from({ length: 12 }, (_, y) => '\\x1b[' + (y + 1) + ';1Hrow ' + y).join('')); t.draw();
      return n;
    })`);
    assert.ok(reads[0] >= 12, `the library alone reads it for every row (${reads[0]}): no longer so, term-speed.js can go`);
    assert.equal(reads[1], 1);
  });

  test('the echo of a key is drawn at once, a whole frame at a time; other output waits', async () => {
    const r = await p.eval(`(() => {
      const t = make(true); t.draw(); let n = 0; const d = t.renderer.render; t.renderer.render = function (...a) { n++; return d.apply(this, a); };
      const out = []; const step = (f) => { n = 0; f(); out.push(n); };
      step(() => t.write('agent'));
      step(() => { t.input('x', true); t.write('x'); });
      step(() => t.write('more'));
      step(() => { t.input('y', true); t.write('\\x1b[?2026hhalf'); });
      step(() => t.write('whole\\x1b[?2026l'));
      return out;
    })()`);
    assert.deepEqual(r, [0, 1, 0, 0, 1]);
  });

  test('on a zoomed page, a terminal at rest does not start over on every frame', async () => {
    await p.send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 800, deviceScaleFactor: 1.8, mobile: false });
    const r = await p.eval(`(() => {
      const t = make(true); t.draw(); let n = 0; const z = t.renderer.resize; t.renderer.resize = function (...a) { n++; return z.apply(this, a); };
      for (let i = 0; i < 5; i++) t.draw();
      return { ratio: devicePixelRatio, n, width: t.canvas.width === 40 * t.renderer.getMetrics().width * 2 };
    })()`);
    await p.send('Emulation.clearDeviceMetricsOverride');
    assert.ok(Math.abs(r.ratio - 1.8) < 0.01);
    assert.equal(r.n, 0);
    assert.ok(r.width, 'drawn at 2, sharp');
  });
});
