// The board's terminal: how an agent's colours sit on the kitchen's paper, and
// how the mouse goes to the agent. Pure functions, no page needed: the board
// (app.js) uses them, and the tests (test/term-colors.test.js) check them.

// The kitchen's light paper, with the 16 colours darkened to read on it, each 4.5:1 or more (any agent, any harness).
export const TERM_THEME = { background: '#FFFDF9', foreground: '#2F2A24', cursor: '#C2773A', cursorAccent: '#FFFDF9', selectionBackground: '#F6E6D6',
  black: '#2F2A24', red: '#B8432B', green: '#3F7A31', yellow: '#9A6A0B', blue: '#3A5C93', magenta: '#8A4A8C', cyan: '#2C7A7B', white: '#7D7266',
  brightBlack: '#6E655A', brightRed: '#C14F36', brightGreen: '#468137', brightYellow: '#976B0F', brightBlue: '#46689E', brightMagenta: '#9C5AA0', brightCyan: '#2F7E7F', brightWhite: '#6E655A' };

// Agents pick their colours for a dark terminal or a light one. On the kitchen's
// paper, any text colour too faint to read is darkened (WCAG 4.5:1). An agent made
// for a dark terminal (opencode) is turned over: its greys are inverted, so its
// darkest background is the paper, each lighter panel a step darker and warm like
// the board's, its white text the ink and its grey text the muted grey. Colours
// with a hue keep it: a dark one as a pale tint behind, a light one darkened to
// read. For any agent: it only reads the colour codes.
export const PAPER = [255, 253, 249];
export const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
export const XTERM = (n) => { // the 256-colour cube and greys, as RGB
  if (n < 232) { n -= 16; const v = (k) => (k ? 55 + k * 40 : 0); return [v(Math.floor(n / 36)), v(Math.floor(n / 6) % 6), v(n % 6)]; }
  const g = 8 + (n - 232) * 10; return [g, g, g];
};
export const mix = (c, to, t) => c.map((v, i) => Math.round(v + (to[i] - v) * t));
const tones = new Map();
export function readable(c) {
  const k = c.join();
  if (!tones.has(k)) { let o = c; for (let t = 0.1; contrast(o, PAPER) < 4.5 && t <= 1; t += 0.1) o = mix(c, [0, 0, 0], t); tones.set(k, o); }
  return tones.get(k);
}
export const INK = [47, 42, 36], MUTED = [140, 128, 115], PANEL = [226, 212, 192];
export const neutral = (c) => Math.max(...c) - Math.min(...c) < 28;
export const value = (c) => Math.max(...c) / 255;
export function lightBg(c) {
  if (lum(c) >= 0.35) return c;
  if (!neutral(c)) return mix(c, PAPER, 0.85);
  return mix(PAPER, PANEL, Math.min(1, Math.max(0, (value(c) - 0.04) / 0.22)));
}
// Dark text from an agent on a dark screen is drawing, not words (an edge, a
// shadow): it turns over with the backgrounds. Known once its first dark background shows.
export function lightFg(c, dark) {
  if (!neutral(c)) return readable(c);
  if (value(c) > 0.45) return readable(mix(INK, MUTED, (1 - value(c)) / 0.55));
  return dark && value(c) < 0.3 ? lightBg(c) : readable(c);
}
export function tameSgr(params, t) {
  const p = params.split(';');
  const out = [];
  for (let i = 0; i < p.length; i++) {
    if ((p[i] === '38' || p[i] === '48') && (p[i + 1] === '2' || p[i + 1] === '5')) {
      const rgb = p[i + 1] === '2' ? p.slice(i + 2, i + 5).map(Number) : (Number(p[i + 2]) >= 16 ? XTERM(Number(p[i + 2])) : null);
      if (!rgb) { out.push(...p.slice(i, i + 3)); i += 2; continue; }
      if (p[i] === '48' && neutral(rgb) && value(rgb) < 0.1) t.dark = true;
      const c = p[i] === '38' ? lightFg(rgb, t.dark) : lightBg(rgb);
      if (p[i] === '48') { const k = c.join(); (t.bgs ||= new Map()).set(k, (t.bgs.get(k) || 0) + 1); }
      out.push(p[i], '2', ...c);
      i += p[i + 1] === '2' ? 4 : 2;
      continue;
    }
    out.push(p[i]);
  }
  return out.join(';');
}
// A chunk may end inside a colour code: that piece waits for the next chunk.
// A whole code (private ones too, as \x1b[?2026l that ends a frame) never waits.
export function tame(t, data) {
  data = (t.rest || '') + data;
  const cut = data.lastIndexOf('\x1b');
  t.rest = '';
  if (cut >= 0 && data.length - cut < 40 && !/^\x1b\[[0-?]*[ -/]*[@-~]/.test(data.slice(cut)) && !/^\x1b[^[]/.test(data.slice(cut))) { t.rest = data.slice(cut); data = data.slice(0, cut); }
  const out = data.replace(/\x1b\[([0-9;]*)m/g, (m, ps) => (/(?:^|;)[34]8;/.test(ps) ? `\x1b[${tameSgr(ps, t)}m` : m));
  matchFrame(t);
  return out;
}
// The frame around the screen (its padding, the strip the cells do not fill)
// takes the background the agent paints most, so its screen has no edge of
// another white. An agent that paints none keeps the paper.
export function matchFrame(t) {
  if (!t.bgs || !t.el) return;
  let best = null, n = 0;
  for (const [k, c] of t.bgs) if (c > n) { best = k; n = c; }
  if (n < 20 || best === t.frame) return;
  t.frame = best;
  t.el.style.setProperty('--term-bg', `rgb(${best})`);
}

// --- the mouse, as a terminal sends it (SGR: \x1b[<button;col;row M, m to let go) ---

// The cell under the pointer, 1-based, inside the screen's rectangle.
export function cellAt(rect, x, y, cols, rows) {
  return [Math.min(cols, Math.max(1, Math.floor((x - rect.left) / rect.width * cols) + 1)),
    Math.min(rows, Math.max(1, Math.floor((y - rect.top) / rect.height * rows) + 1))];
}
// Alt and Ctrl held, as the button code carries them.
export const mouseMods = (e) => (e.altKey ? 8 : 0) + (e.ctrlKey ? 16 : 0);
export const sgrMouse = (b, c, up = false) => `\x1b[<${b};${c[0]};${c[1]}${up ? 'm' : 'M'}`;
// The wheel in steps: every 20 pixels (or a line, as 20) is one step, up (< 0)
// or down; what is left over waits for the next turn.
export function wheelSteps(acc, deltaY, deltaMode = 0) {
  acc += deltaMode === 1 ? deltaY * 20 : deltaY;
  const n = Math.trunc(acc / 20);
  return { n, acc: acc - n * 20 };
}
// The wheel's codes for n steps: 64 up, 65 down, at most 8 a turn.
export const wheelCodes = (n, mods, c) => Array.from({ length: Math.min(Math.abs(n), 8) }, () => sgrMouse((n < 0 ? 64 : 65) + mods, c)).join('');
