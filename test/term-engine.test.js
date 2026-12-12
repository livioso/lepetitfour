// Emoji of several characters (⚠️ is two) on a terminal's screen, and then another
// screen in its place: the page went into an endless loop, in the terminal's engine
// (public/term-engine.js). Headless Chrome; skipped where there is none.
import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startKitchen, ticketAt, sleep } from './support/kitchen.mjs';
import { chrome, openPage } from './support/browser.mjs';

const skip = chrome() ? false : 'no Chrome on this machine';
const SCREEN = `\x1b[2J${Array.from({ length: 12 }, (_, i) => `\x1b[${i + 2};2H⚠️ check ${i + 1}`).join('')}`;
// A page in an endless loop answers nothing, not even with an error: give up on it.
const answers = (p, what, ms = 10_000) => {
  let timer;
  return Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`the page is stuck: ${what}`)), ms); })]).finally(() => clearTimeout(timer));
};

describe('a screen with emoji, then another', { skip }, () => {
  let k, p;
  const ids = [];
  before(async () => {
    k = await startKitchen({ config: { parallel: 3 }, herdr: { attachScreen: SCREEN } });
    for (const body of ['Login page', 'Invoice export', 'Search']) {
      const { id } = (await k.post('/api/tickets', { body })).body;
      await ticketAt(k, id, 'stove', (t) => t.agent && t.agent.status !== 'starting');
      await k.post('/api/report', { id, kind: 'done', text: 'Done: read it.' });
      await ticketAt(k, id, 'tasting');
      ids.push(id);
    }
  });
  afterEach(async () => { await p?.close(); p = null; });
  after(async () => { await k?.stop(); });

  test('the pass: from one terminal to the next, and back', async () => {
    p = await openPage(`${k.url}/#/needs/${ids[0]}/term`);
    for (const id of [...ids, ...ids]) {
      await answers(p.eval(`location.hash = '#/needs/${id}/term'`), `opening ${id}`);
      await answers(p.until(`document.querySelector('#detail .id-plain')?.textContent === '${id}' && document.querySelector('#detail .term-hint')?.textContent === 'attached'`, `the terminal of ${id}`), `at ${id}`);
      await sleep(300); // its screen is drawn
    }
    assert.deepEqual(p.errors, []);
  });

  test('the same terminal: attached again, then another size', async () => {
    p = await openPage(k.url);
    const text = await answers(p.eval(`(async () => {
      const G = await import('/vendor/ghostty/ghostty-web.js');
      const { loadEngine } = await import('/term-engine.js');
      const box = document.createElement('div'); document.body.append(box);
      const t = new G.Terminal({ cols: 120, rows: 40, ghostty: await loadEngine(G) });
      t.open(box);
      for (const [cols, rows] of [[97, 28], [134, 41], [60, 15], [120, 40]]) {
        t.write(${JSON.stringify(SCREEN)}); t.reset(); t.resize(cols, rows); t.write(${JSON.stringify(SCREEN)});
      }
      const line = t.wasmTerm.getLine(1).slice(0, 12).map((c) => String.fromCodePoint(c.codepoint || 32)).join('');
      t.dispose();
      return line;
    })()`), 'after a reset');
    assert.match(text, /⚠ +check 1/);
    assert.deepEqual(p.errors, []);
  });

  test('a closed terminal leaves nothing to the next: not its text, and not its memory', async () => {
    p = await openPage(k.url);
    const r = await answers(p.eval(`(async () => {
      const G = await import('/vendor/ghostty/ghostty-web.js');
      const { loadEngine } = await import('/term-engine.js');
      const seen = new Set(), texts = new Set();
      let size;
      for (let i = 0; i < 40; i++) {
        const t = (await loadEngine(G)).createTerminal(90 + i, 30 + (i % 9), { scrollbackLimit: 2000 });
        t.update();
        texts.add(t.getViewport().map((c) => String.fromCodePoint(c.codepoint || 32)).join('').trim());
        t.write('a line of the log ⚠️\\r\\n'.repeat(300)); t.update(); t.getViewport();
        seen.add(t.memory); size = t.memory.buffer.byteLength;
        t.free();
      }
      // Two at once (the chef's and a ticket's) do not share one; other colours get their own.
      const { createTerminal } = await loadEngine(G);
      const [a, b] = [createTerminal(80, 24, { scrollbackLimit: 2000 }), createTerminal(80, 24, { scrollbackLimit: 2000 })];
      const red = createTerminal(80, 24, { scrollbackLimit: 2000, bgColor: 0xff0000 });
      red.update();
      return { engines: seen.size, texts: [...texts], mb: size / 2 ** 20, apart: a.memory !== b.memory, bg: red.getColors().background };
    })()`), 'terminals one after the other', 20_000);
    assert.ok(r.engines <= 4, `${r.engines} engines for 40 terminals`);
    assert.deepEqual(r.texts, ['']);
    assert.ok(r.mb < 40, `${r.mb} MB`);
    assert.ok(r.apart);
    assert.deepEqual(r.bg, { r: 255, g: 0, b: 0 });
  });
});
