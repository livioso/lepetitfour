// Headless Chrome for a test, driven over the DevTools protocol (Node's own
// WebSocket, nothing installed). Its profile is a temp folder, thrown away.
// No Chrome on this machine (or LPF_NO_BROWSER set): chrome() is null and the
// board's tests skip.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { tmp, freePort, until, sleep, remove } from './kitchen.mjs';

const CANDIDATES = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
export const chrome = () => (process.env.LPF_NO_BROWSER ? null : CANDIDATES.find((p) => p && fs.existsSync(p)) || null);

// A computer has a mouse; a CI machine has none, and Chrome would say so (pointer: none).
const MOUSE = '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4';

// app: in a window of its own, as when the board is installed.
export async function openPage(url, { width = 1300, height = 800, app = false } = {}) {
  const dir = tmp('lpf-chrome');
  const port = await freePort();
  const proc = spawn(chrome(), ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${dir}`,
    `--remote-debugging-port=${port}`, `--window-size=${width},${height}`, ...(app ? [MOUSE, `--app=${url}`] : ['about:blank'])], { stdio: 'ignore' });
  const target = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page'),
    { what: 'Chrome to start' }).catch((e) => { proc.kill('SIGKILL'); throw e; });
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
  let n = 0;
  const pending = new Map();
  const errors = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(`${m.params.entry.text} ${m.params.entry.url || ''}`);
  });
  // Chrome gone, or no answer: the test fails, it does not wait forever.
  ws.addEventListener('close', () => { for (const [id, f] of pending) { pending.delete(id); f({ error: { message: 'the connection to Chrome closed' } }); } });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    if (ws.readyState !== WebSocket.OPEN) return reject(new Error(`${method}: the connection to Chrome is closed`));
    const id = ++n;
    const late = setTimeout(() => { pending.delete(id); reject(new Error(`${method}: no answer from Chrome in 30 s`)); }, 30_000);
    pending.set(id, (m) => (clearTimeout(late), m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');

  const page = {
    errors,
    send,
    // Runs an expression in the page (awaited), and gives its value back.
    async eval(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    until(expr, what = expr, timeout = 8000) { return until(() => page.eval(expr), { timeout, what }); },
    async goto(u) { await send('Page.navigate', { url: u }); await page.until('document.readyState === "complete"', 'the page to load'); },
    click(sel) { return page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('no ${sel.replace(/'/g, '')}'); el.click(); return true; })()`); },
    text(sel) { return page.eval(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`); },
    // Types into a field as a person would, so its input listeners hear it.
    async type(sel, text) {
      await page.eval(`document.querySelector(${JSON.stringify(sel)}).focus()`);
      await send('Input.insertText', { text });
    },
    async key(key, { code = key, keyCode, modifiers = 0 } = {}) {
      const k = { key, code, windowsVirtualKeyCode: keyCode, modifiers };
      await send('Input.dispatchKeyEvent', { type: 'keyDown', ...k });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
    },
    async close() {
      try { ws.close(); } catch {}
      // A page in an endless loop keeps Chrome from quitting: then it is made to.
      const force = setTimeout(() => proc.kill('SIGKILL'), 3000);
      proc.kill();
      await new Promise((r) => (proc.exitCode !== null || proc.signalCode !== null ? r() : proc.once('exit', r)));
      clearTimeout(force);
      await sleep(50);
      await remove(dir);
    },
  };
  await page.goto(url);
  return page;
}
