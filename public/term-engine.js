// The terminal's engine (ghostty-web 0.4.0, WebAssembly), clean for every screen.
// The engine takes the memory of a closed screen for the next one as it was left,
// and counts on it being empty: after a few emoji of several characters (⚠️, ✔️,
// 1️⃣) the next screen goes into an endless loop, and the whole page with it. So a
// screen that closes (a terminal's reset() closes one too) puts its engine's memory
// back to what it was with a new screen, and the next one starts there.
// Not a new engine each time: the browser is slow to take the old ones' memory
// back (17 MB for each ticket opened, up to 3 GB in Safari).

const FIRST = [80, 24]; // the size of that new screen; it then takes the size asked for
const TOO_BIG = 32 << 20; // an engine grown past this is let go (each screen grows it by about half a megabyte)

let compiled = null;
const compile = () => (compiled ||= fetch('/vendor/ghostty/ghostty-vt.wasm')
  .then((r) => { if (!r.ok) throw new Error(`its engine did not load (${r.status})`); return r.arrayBuffer(); })
  .then((bytes) => WebAssembly.compile(bytes))
  .catch((e) => { compiled = null; throw e; })); // tried again with the next terminal

let keys = null;
const idle = []; // engines whose screen is closed, their memory as new

// One engine, for one screen at a time, always with the same settings (scrollback, colours).
function start(G, module, settings) {
  const real = new WebAssembly.Instance(module, { env: { log() {} } }).exports;
  const bytes = () => new Uint8Array(real.memory.buffer);
  const engine = { settings };
  let screen = 0, fresh = null;
  const exports = { ...real,
    ghostty_terminal_new_with_config(cols, rows, config) {
      if (!fresh) {
        screen = real.ghostty_terminal_new_with_config(...FIRST, config);
        if (!screen) return 0;
        fresh = bytes().slice();
      }
      real.ghostty_terminal_resize(screen, cols, rows);
      return screen;
    },
    ghostty_terminal_free() {
      const now = bytes();
      if (now.length > TOO_BIG) return;
      now.set(fresh);
      now.fill(0, fresh.length);
      idle.push(engine);
    },
  };
  engine.ghostty = new G.Ghostty({ exports });
  return engine;
}

// What a Terminal takes as its `ghostty`. G: the ghostty-web module.
export async function loadEngine(G) {
  const module = await compile();
  return {
    createTerminal(cols, rows, config) {
      const settings = JSON.stringify(config), i = idle.findIndex((e) => e.settings === settings);
      const engine = i < 0 ? start(G, module, settings) : idle.splice(i, 1)[0];
      return engine.ghostty.createTerminal(cols, rows, config);
    },
    // Keys have no screen: one engine for all of them.
    createKeyEncoder: () => (keys ||= start(G, module)).ghostty.createKeyEncoder(),
  };
}
