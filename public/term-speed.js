// What makes the board's terminal quick: three changes to how the vendored
// ghostty-web 0.4.0 draws, made from outside, so the vendored file stays as it
// is published. Upstream knows all three; once a release has them, this file
// can go:
// - https://github.com/coder/ghostty-web/pull/191 (the screen is read once a frame)
// - https://github.com/coder/ghostty-web/issues/198 (a zoomed page draws all the time)
// - https://github.com/coder/ghostty-web/pull/179 (the echo of a key is drawn at once)

const UNDERLINE = 4, STRIKETHROUGH = 8; // ghostty-web's cell flags

// Does this cell draw anything over its background?
export const blank = (c) => (c.codepoint === 0 || c.codepoint === 32) && !c.grapheme_len && !c.hyperlink_id && !(c.flags & (UNDERLINE | STRIKETHROUGH));

// Is a frame still on its way after this piece? An agent marks where a frame
// starts (\x1b[?2026h) and ends (\x1b[?2026l); it can come in several pieces.
export function midFrame(before, data) {
  const start = data.lastIndexOf('\x1b[?2026h'), end = data.lastIndexOf('\x1b[?2026l');
  return start < 0 && end < 0 ? before : start > end;
}

// Call once, after term.open().
export function speedUp(term) {
  const r = term.renderer;

  // getLine() reads the whole screen to give one row, and a frame asks for
  // every row it draws. Within one frame the screen does not change: read it
  // once. Scrolled back, rows come from the history too: left as it was.
  const render = r.render;
  r.render = function (screen, force, viewportY = 0, ...rest) {
    // The canvas has whole pixels: at a ratio of 1.8 its size never matches what
    // the library expects, and it would start over on every frame. Read here, so
    // a zoom or another display is followed.
    r.devicePixelRatio = Math.ceil(window.devicePixelRatio || 1);
    if (viewportY > 0) return render.call(r, screen, force, viewportY, ...rest);
    let cells = null;
    screen.getLine = (y) => {
      const { cols, rows } = screen.getDimensions();
      if (y < 0 || y >= rows) return null;
      cells ||= screen.getViewport();
      return cells.slice(y * cols, (y + 1) * cols);
    };
    try { return render.call(r, screen, force, viewportY, ...rest); } finally { delete screen.getLine; } // the class's own again
  };

  // Most of a screen is blank: no glyph to draw there.
  const text = r.renderCellText;
  r.renderCellText = function (c, x, y) { if (r.hoveredLinkRange || !blank(c)) text.call(r, c, x, y); };

  // What comes back after a key is drawn at once, not on the browser's next
  // frame; whole frames only. The rest is drawn once a frame, as before.
  let typed = false, mid = false;
  term.onData(() => { typed = true; });
  const write = term.write;
  term.write = function (data, done) {
    write.call(term, data, done);
    if (typeof data === 'string') mid = midFrame(mid, data);
    if (!typed || mid) return;
    typed = false;
    r.render(term.wasmTerm, false, term.viewportY, term, term.scrollbarOpacity);
  };
}
