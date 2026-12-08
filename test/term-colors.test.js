// The board's terminal: an agent's colours on the kitchen's paper, and the
// mouse as a terminal sends it (public/term-colors.js).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  PAPER, INK, MUTED, TERM_THEME, lum, contrast, XTERM, mix, readable, neutral, value,
  lightBg, lightFg, tameSgr, tame, matchFrame, cellAt, mouseMods, sgrMouse, wheelSteps, wheelCodes,
} from '../public/term-colors.js';

const OPENCODE = fs.readFileSync(fileURLToPath(new URL('./fixtures/opencode-screen.bin', import.meta.url)), 'utf8');
const sgrs = (s) => [...s.matchAll(/\x1b\[([0-9;]*)m/g)].map((m) => m[1]);
const rgbOf = (ps, kind) => {
  const p = ps.split(';');
  const i = p.findIndex((x, j) => x === kind && p[j + 1] === '2');
  return i < 0 ? null : p.slice(i + 2, i + 5).map(Number);
};
const frame = () => { const set = {}; return { set, el: { style: { setProperty: (k, v) => { set[k] = v; } } } }; };

describe('the basics', () => {
  test('luminance: black 0, white 1', () => {
    assert.equal(lum([0, 0, 0]), 0);
    assert.ok(Math.abs(lum([255, 255, 255]) - 1) < 1e-9);
  });
  test('contrast: black on white is 21, a colour on itself is 1', () => {
    assert.ok(Math.abs(contrast([0, 0, 0], [255, 255, 255]) - 21) < 1e-6);
    assert.equal(contrast(PAPER, PAPER), 1);
  });
  test('contrast is the same either way round', () => {
    assert.equal(contrast(INK, PAPER), contrast(PAPER, INK));
  });
  test('mix: 0 keeps, 1 becomes the other, 0.5 is halfway', () => {
    assert.deepEqual(mix([0, 0, 0], [200, 100, 50], 0), [0, 0, 0]);
    assert.deepEqual(mix([0, 0, 0], [200, 100, 50], 1), [200, 100, 50]);
    assert.deepEqual(mix([0, 0, 0], [200, 100, 50], 0.5), [100, 50, 25]);
  });
  test('the 256-colour cube and greys', () => {
    assert.deepEqual(XTERM(16), [0, 0, 0]);
    assert.deepEqual(XTERM(196), [255, 0, 0]);
    assert.deepEqual(XTERM(231), [255, 255, 255]);
    assert.deepEqual(XTERM(232), [8, 8, 8]);
    assert.deepEqual(XTERM(255), [238, 238, 238]);
  });
  test('neutral: greys yes, a colour no', () => {
    assert.ok(neutral([128, 128, 128]));
    assert.ok(neutral([30, 32, 40]));
    assert.ok(!neutral([92, 156, 245]));
  });
  test('value: how light, from the brightest channel', () => {
    assert.equal(value([0, 0, 0]), 0);
    assert.equal(value([255, 10, 10]), 1);
  });
  test('the theme is the paper, with ink on it', () => {
    assert.equal(TERM_THEME.background, '#FFFDF9');
    assert.deepEqual(PAPER, [255, 253, 249]);
    assert.ok(contrast(INK, PAPER) > 12);
  });
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  test('the normal colours read on the paper (4.5:1); white is the muted grey', () => {
    for (const name of ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'brightBlack', 'brightBlue', 'brightMagenta', 'brightWhite', 'foreground']) {
      assert.ok(contrast(hex(TERM_THEME[name]), PAPER) >= 4.5, `${name} ${TERM_THEME[name]}`);
    }
  });
  test('no colour of the 16 is fainter than 3.5:1 on the paper', () => {
    for (const name of ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']) {
      for (const n of [name, `bright${name[0].toUpperCase()}${name.slice(1)}`]) assert.ok(contrast(hex(TERM_THEME[n]), PAPER) >= 3.5, `${n} ${TERM_THEME[n]}`);
    }
  });
});

describe('readable: any text colour reads on the paper', () => {
  test('one that reads already is kept', () => {
    assert.deepEqual(readable(INK), INK);
    assert.deepEqual(readable([0, 0, 0]), [0, 0, 0]);
  });
  test('a faint one is darkened to 4.5:1 at least', () => {
    for (const c of [[255, 255, 255], [250, 178, 131], [245, 167, 66], [200, 200, 200], [255, 255, 0], [0, 255, 255]]) {
      assert.ok(contrast(readable(c), PAPER) >= 4.5, String(c));
    }
  });
  test('darkened, a colour keeps its hue', () => {
    const [r, g, b] = readable([92, 156, 245]);
    assert.ok(b > g && g > r);
  });
  test('the same colour gives the same answer (it is remembered)', () => {
    assert.equal(readable([201, 202, 203]), readable([201, 202, 203]));
  });
});

describe('backgrounds: a dark terminal turned over', () => {
  test('opencode\'s darkest background becomes the paper itself', () => {
    assert.deepEqual(lightBg([10, 10, 10]), PAPER);
    assert.deepEqual(lightBg([0, 0, 0]), PAPER);
  });
  test('its lighter panels become warm steps darker than the paper', () => {
    const steps = [[30, 30, 30], [40, 40, 40], [67, 67, 67]].map(lightBg);
    let prev = lum(PAPER);
    for (const c of steps) {
      assert.ok(lum(c) < prev, `${c} darker than the step before`);
      assert.ok(c[0] >= c[1] && c[1] >= c[2], `${c} warm: red ≥ green ≥ blue`);
      prev = lum(c);
    }
  });
  test('the steps stay light: text still reads on them', () => {
    for (const c of [[30, 30, 30], [40, 40, 40], [67, 67, 67]]) assert.ok(contrast(INK, lightBg(c)) >= 7, String(c));
  });
  test('a light background (a light theme) is kept as it is', () => {
    for (const c of [[255, 255, 255], [250, 178, 131], [240, 240, 240]]) assert.deepEqual(lightBg(c), c);
  });
  test('a dark background with a hue becomes a pale tint of it', () => {
    const c = lightBg([20, 30, 90]);
    assert.ok(lum(c) > 0.6, 'pale');
    assert.ok(c[2] > c[0], 'still blue');
    const red = lightBg([90, 10, 10]);
    assert.ok(red[0] > red[2], 'still red');
  });
});

describe('text: turned over too, and always readable', () => {
  test('opencode\'s white text becomes the ink', () => {
    assert.deepEqual(lightFg([255, 255, 255]), INK);
  });
  test('its near-white text is near the ink', () => {
    assert.ok(contrast(lightFg([238, 238, 238]), PAPER) > 10);
  });
  test('its grey text becomes the muted grey, still readable, lighter than the ink', () => {
    const c = lightFg([128, 128, 128]);
    assert.ok(contrast(c, PAPER) >= 4.5);
    assert.ok(lum(c) > lum(INK));
    assert.ok(Math.abs(c[0] - MUTED[0]) < 40);
  });
  test('the order of greys is kept: lighter text stays the more important one', () => {
    assert.ok(lum(lightFg([255, 255, 255])) < lum(lightFg([150, 150, 150])));
  });
  test('every neutral text colour reads on the paper', () => {
    for (let v = 0; v <= 255; v += 5) {
      const c = lightFg([v, v, v], false);
      assert.ok(contrast(c, PAPER) >= 4.5, `grey ${v}`);
    }
  });
  test('dark text with no dark screen seen (a light theme) stays dark', () => {
    assert.deepEqual(lightFg([30, 30, 30], false), [30, 30, 30]);
    assert.deepEqual(lightFg([0, 0, 0], false), [0, 0, 0]);
  });
  test('dark text on a dark screen is drawing: it turns over with the backgrounds', () => {
    assert.deepEqual(lightFg([30, 30, 30], true), lightBg([30, 30, 30]));
    assert.deepEqual(lightFg([10, 10, 10], true), PAPER);
  });
  test('mid-dark text on a dark screen is still words: kept readable', () => {
    const c = lightFg([90, 90, 90], true);
    assert.ok(contrast(c, PAPER) >= 4.5);
  });
  test('a colour with a hue keeps it, and reads', () => {
    for (const c of [[92, 156, 245], [250, 178, 131], [78, 186, 101], [215, 119, 87]]) {
      const o = lightFg(c);
      assert.ok(contrast(o, PAPER) >= 4.5, String(c));
      const top = (x) => x.indexOf(Math.max(...x));
      assert.equal(top(o), top(c), `${c} keeps its strongest channel`);
    }
  });
});

describe('tameSgr: one colour code at a time', () => {
  test('a dark background code is rewritten to the paper', () => {
    const t = {};
    assert.equal(tameSgr('48;2;10;10;10', t), `48;2;${PAPER.join(';')}`);
  });
  test('a dark neutral background marks the screen dark', () => {
    const t = {};
    tameSgr('48;2;10;10;10', t);
    assert.equal(t.dark, true);
  });
  test('a coloured or light background does not', () => {
    const t = {};
    tameSgr('48;2;20;30;90', t);
    tameSgr('48;2;250;250;250', t);
    assert.ok(!t.dark);
  });
  test('backgrounds are counted, as they come out', () => {
    const t = {};
    tameSgr('48;2;10;10;10', t);
    tameSgr('48;2;10;10;10', t);
    tameSgr('48;2;30;30;30', t);
    assert.equal(t.bgs.get(PAPER.join()), 2);
    assert.equal(t.bgs.size, 2);
  });
  test('other attributes in the same code are kept, in place', () => {
    const t = {};
    const out = tameSgr('1;38;2;255;255;255;4', t);
    assert.equal(out, `1;38;2;${INK.join(';')};4`);
  });
  test('foreground and background in one code', () => {
    const t = {};
    const out = tameSgr('38;2;255;255;255;48;2;10;10;10', t);
    assert.equal(out, `38;2;${INK.join(';')};48;2;${PAPER.join(';')}`);
  });
  test('a 256-colour code becomes a true colour one', () => {
    const t = {};
    const out = tameSgr('38;5;196', t);
    assert.match(out, /^38;2;\d+;\d+;\d+$/);
    assert.ok(contrast(rgbOf(out, '38'), PAPER) >= 4.5);
  });
  test('the 16 basic colours by number are left to the theme', () => {
    assert.equal(tameSgr('38;5;1', {}), '38;5;1');
    assert.equal(tameSgr('48;5;0', {}), '48;5;0');
  });
});

describe('tame: a stream of output', () => {
  test('text without colour codes is untouched', () => {
    const t = {};
    assert.equal(tame(t, 'hello\r\nworld'), 'hello\r\nworld');
  });
  test('plain attributes and the 16 colours are untouched', () => {
    const s = '\x1b[1;31mred\x1b[0m \x1b[32mgreen\x1b[39m';
    assert.equal(tame({}, s), s);
  });
  test('cursor moves and other codes are untouched', () => {
    const s = '\x1b[2J\x1b[H\x1b[?25l\x1b[10;3H';
    assert.equal(tame({}, s), s);
  });
  test('Claude Code on a light theme: readable colours and no backgrounds are left alone', () => {
    const s = '\x1b[38;2;0;0;0mtext\x1b[38;2;44;122;57m⏺\x1b[39m';
    const t = frame();
    assert.equal(tame(t, s), s);
    assert.ok(!t.dark);
    assert.deepEqual(t.set, {});
  });
  test('a code split across two chunks waits, then comes out whole', () => {
    const t = {};
    const a = tame(t, 'abc\x1b[48;2;10');
    assert.equal(a, 'abc');
    assert.equal(t.rest, '\x1b[48;2;10');
    const b = tame(t, ';10;10mX');
    assert.equal(b, `\x1b[48;2;${PAPER.join(';')}mX`);
    assert.equal(t.rest, '');
  });
  test('a chunk ending in a lone escape waits for the rest', () => {
    const t = {};
    assert.equal(tame(t, 'abc\x1b'), 'abc');
    assert.equal(tame(t, '[0mdef'), '\x1b[0mdef');
  });
  test('a chunk ending with a whole code does not hold it back', () => {
    const t = {};
    assert.equal(tame(t, 'abc\x1b[0m'), 'abc\x1b[0m');
    assert.equal(t.rest, '');
  });
  test('a private code ending a chunk is not held back (the end of a frame paints now)', () => {
    for (const code of ['\x1b[?2026l', '\x1b[?25h', '\x1b[>4;1m', '\x1b[?1049h', '\x1b[2 q']) {
      const t = {};
      assert.equal(tame(t, `x${code}`), `x${code}`, JSON.stringify(code));
      assert.equal(t.rest, '');
    }
  });
  test('the recording comes out whole, nothing left waiting', () => {
    const t = {};
    tame(t, OPENCODE);
    assert.equal(t.rest, '');
  });
  test('the same output in any chunking gives the same result', () => {
    const whole = tame({}, OPENCODE);
    for (const size of [1, 7, 64, 333]) {
      const t = {};
      let out = '';
      for (let i = 0; i < OPENCODE.length; i += size) out += tame(t, OPENCODE.slice(i, i + size));
      out += t.rest || '';
      assert.equal(out, whole, `chunks of ${size}`);
    }
  });
});

describe('opencode, as it really draws (a recording)', () => {
  const t = frame();
  const out = tame(t, OPENCODE);
  const codes = sgrs(out);
  test('it is seen as a dark screen', () => assert.equal(t.dark, true));
  test('no dark background is left', () => {
    for (const ps of codes) {
      const bg = rgbOf(ps, '48');
      if (bg) assert.ok(lum(bg) >= 0.35, `background ${bg}`);
    }
  });
  test('every text colour reads on its paper', () => {
    for (const ps of codes) {
      const fg = rgbOf(ps, '38');
      if (fg && !(neutral(fg) && lum(fg) > 0.35)) assert.ok(contrast(fg, PAPER) >= 4.5, `text ${fg}`);
    }
  });
  test('its frame takes the paper, the background it paints most', () => {
    assert.equal(t.set['--term-bg'], `rgb(${PAPER.join(',')})`);
  });
  test('the text itself is unchanged', () => {
    const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
    assert.equal(strip(out), strip(OPENCODE));
  });
});

describe('matchFrame: the frame takes the agent\'s background', () => {
  const paint = (t, rgb, n) => { for (let i = 0; i < n; i++) tameSgr(`48;2;${rgb.join(';')}`, t); };
  test('fewer than 20 paints: the paper stays', () => {
    const t = frame();
    paint(t, [30, 30, 30], 19);
    matchFrame(t);
    assert.deepEqual(t.set, {});
  });
  test('20 paints: the frame takes it', () => {
    const t = frame();
    paint(t, [30, 30, 30], 20);
    matchFrame(t);
    assert.equal(t.set['--term-bg'], `rgb(${lightBg([30, 30, 30]).join(',')})`);
  });
  test('the most painted wins', () => {
    const t = frame();
    paint(t, [30, 30, 30], 25);
    paint(t, [10, 10, 10], 40);
    matchFrame(t);
    assert.equal(t.set['--term-bg'], `rgb(${PAPER.join(',')})`);
  });
  test('the same answer again sets nothing new', () => {
    const t = frame();
    paint(t, [10, 10, 10], 30);
    matchFrame(t);
    let calls = 0;
    t.el.style.setProperty = () => { calls++; };
    matchFrame(t);
    assert.equal(calls, 0);
  });
  test('no element, or nothing painted: nothing happens', () => {
    matchFrame({});
    matchFrame({ bgs: new Map([['1,2,3', 99]]) });
    const t = frame();
    matchFrame(t);
    assert.deepEqual(t.set, {});
  });
});

describe('the mouse, as a terminal sends it', () => {
  const rect = { left: 100, top: 50, width: 800, height: 400 };
  test('the cell under the pointer, from 1', () => {
    assert.deepEqual(cellAt(rect, 100, 50, 80, 20), [1, 1]);
    assert.deepEqual(cellAt(rect, 110, 70, 80, 20), [2, 2]);
    assert.deepEqual(cellAt(rect, 899, 449, 80, 20), [80, 20]);
  });
  test('outside the screen: the nearest edge cell', () => {
    assert.deepEqual(cellAt(rect, 0, 0, 80, 20), [1, 1]);
    assert.deepEqual(cellAt(rect, 2000, 2000, 80, 20), [80, 20]);
  });
  test('modifiers: Alt 8, Ctrl 16, both 24, Shift none', () => {
    assert.equal(mouseMods({}), 0);
    assert.equal(mouseMods({ altKey: true }), 8);
    assert.equal(mouseMods({ ctrlKey: true }), 16);
    assert.equal(mouseMods({ altKey: true, ctrlKey: true, shiftKey: true }), 24);
  });
  test('press with M, release with m', () => {
    assert.equal(sgrMouse(0, [7, 3]), '\x1b[<0;7;3M');
    assert.equal(sgrMouse(0, [7, 3], true), '\x1b[<0;7;3m');
    assert.equal(sgrMouse(2, [1, 1]), '\x1b[<2;1;1M');
  });
  test('a drag is 32 plus the button', () => {
    assert.equal(sgrMouse(32 + 0, [19, 3]), '\x1b[<32;19;3M');
  });
  test('the wheel: up is 64, down is 65, modifiers added', () => {
    assert.equal(wheelCodes(-1, 0, [13, 7]), '\x1b[<64;13;7M');
    assert.equal(wheelCodes(1, 0, [13, 7]), '\x1b[<65;13;7M');
    assert.equal(wheelCodes(-1, 16, [1, 1]), '\x1b[<80;1;1M');
  });
  test('the wheel: one code per step, at most 8 a turn', () => {
    assert.equal(wheelCodes(-3, 0, [1, 1]), '\x1b[<64;1;1M'.repeat(3));
    assert.equal(wheelCodes(50, 0, [1, 1]), '\x1b[<65;1;1M'.repeat(8));
    assert.equal(wheelCodes(0, 0, [1, 1]), '');
  });
  test('wheel steps: every 20 pixels is one', () => {
    assert.deepEqual(wheelSteps(0, -60), { n: -3, acc: 0 });
    assert.deepEqual(wheelSteps(0, 45), { n: 2, acc: 5 });
  });
  test('wheel steps: small trackpad moves add up', () => {
    let acc = 0, steps = 0;
    for (let i = 0; i < 10; i++) { const w = wheelSteps(acc, 4); acc = w.acc; steps += w.n; }
    assert.equal(steps, 2);
  });
  test('wheel steps: a line counts as 20 pixels', () => {
    assert.deepEqual(wheelSteps(0, 3, 1), { n: 3, acc: 0 });
  });
  test('wheel steps: turning back cancels what was gathered', () => {
    const a = wheelSteps(0, 15);
    assert.equal(a.n, 0);
    const b = wheelSteps(a.acc, -15);
    assert.deepEqual(b, { n: 0, acc: 0 });
  });
});
