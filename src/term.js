// A live terminal on the board: the board attaches to an agent's herdr pane
// the way a second tmux client does. Each open terminal runs its own
// `herdr agent attach` behind a pseudo-terminal: the agent's bytes go to the
// browser as they are, the browser's keys, clicks and size come back as they are.
// Closing the terminal detaches; the agent keeps running, at the size its
// pane has in herdr again (the board's size does not stay behind).

import crypto from 'node:crypto';
import { herdr, agents } from './herdr.js';

let pty;
// Prebuilt for macOS, Linux and Windows: nothing to compile when lpf is installed.
const loadPty = async () => (pty ||= (await import('@lydell/node-pty')).default);

const sessions = new Map(); // id -> { p, agent, cols, rows }

// A ticket has its pane a moment before herdr knows its agent by name (the name
// comes with `herdr agent start`). Attached in between, herdr answers
// agent_not_found: so while the agent starts, wait for its name first.
export async function named(agent, starting, { timeout = 15_000, every = 50 } = {}) {
  const end = Date.now() + timeout;
  while (starting() && Date.now() < end) {
    if ((await agents().catch(() => [])).some((a) => a.name === agent)) return;
    await new Promise((r) => setTimeout(r, every));
  }
}

// Why herdr ended an attach: the last line it prints ("server shut down" there
// is only this one connection). Null when it ended some other way. Only the very
// end counts: an agent's own screen can hold the same words.
export const endReason = (tail) => tail.match(/herdr: server shut down: ([^\r\n]*)\s*$/)?.[1].trim() || null;
const TAKEN = /taken over/;

// Attach to an agent by its herdr name: send(event) gets {id}, {data}, {again}
// (attached anew: what was drawn is stale), {exit, reason, taken}; returns a detach function.
export async function attach(agent, { cols = 100, rows = 30 } = {}, send) {
  const P = await loadPty();
  const id = crypto.randomUUID();
  const s = { p: null, agent, cols, rows };
  // The board tab in use takes the terminal: another tab (or herdr itself) that
  // held it lets go, and shows it detached, a click away from taking it back.
  const open = (retry) => {
    let tail = '';
    const p = s.p = P.spawn('herdr', ['agent', 'attach', agent, '--takeover'], {
      name: 'xterm-256color', cols: s.cols, rows: s.rows, cwd: process.cwd(),
      env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
    });
    p.onData((data) => { tail = (tail + data).slice(-500); send({ data }); });
    p.onExit(async ({ exitCode }) => {
      if (!sessions.has(id)) return send({ exit: exitCode });
      const reason = endReason(tail), taken = TAKEN.test(reason || '');
      if (reason && !taken) console.error(`${new Date().toISOString()} terminal of ${agent}: herdr ended it: ${reason}`);
      // Dropped with its agent still there: attach once more.
      if (reason && !taken && retry && (await agents().catch(() => [])).some((a) => a.name === agent)) {
        if (!sessions.has(id)) return;
        send({ again: true });
        try { return open(false); } catch { /* could not: it ends here */ }
      }
      sessions.delete(id);
      send({ exit: exitCode, ...(reason ? { reason, taken } : {}) });
    });
  };
  sessions.set(id, s);
  try { open(true); } catch (e) { sessions.delete(id); throw e; }
  send({ id });
  return async () => {
    if (!sessions.delete(id)) return;
    // Hand the agent back at its own size: the size of its pane in herdr's layout.
    try {
      const home = await homeSize(agent);
      if (home) { s.p.resize(home.cols, home.rows); await new Promise((r) => setTimeout(r, 200)); }
    } catch {}
    try { s.p.kill(); } catch {} // it may have ended by itself meanwhile
  };
}

// The size an agent's pane has in herdr's own layout.
async function homeSize(agent) {
  const a = (await agents()).find((x) => x.name === agent);
  if (!a?.pane_id) return null;
  const r = (await herdr(['pane', 'layout', '--pane', a.pane_id], { timeout: 5_000 })).layout?.panes?.find((x) => x.pane_id === a.pane_id)?.rect;
  return r?.width > 0 && r?.height > 0 ? { cols: r.width, rows: r.height } : null;
}

const session = (id, agent) => {
  const s = sessions.get(id);
  if (!s || s.agent !== agent) throw Object.assign(new Error('no such terminal'), { status: 404 });
  return s;
};
// What the patron typed in an agent's terminal and has not sent: a prompt from the
// kitchen would go out together with it. Typed in herdr itself, it is not seen here.
const drafts = new Set(); // agent names
export function typed(agent, data) {
  if (/^[\r\x03\x15]$/.test(data)) return void drafts.delete(agent); // Enter, Ctrl-C, Ctrl-U
  // The mouse, the arrows and the terminal's own answers are not words.
  const words = data.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[M[\s\S]{3}|\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1bO[\s\S]/g, '');
  if (/[^\x00-\x1f\x7f]/.test(words)) drafts.add(agent);
  if (words.endsWith('\r') && !data.includes('\x1b')) drafts.delete(agent);
}
export const unsent = (agent) => drafts.has(agent);
export const write = (id, agent, data) => { session(id, agent).p.write(data); typed(agent, data); };
export const resize = (id, agent, cols, rows) => {
  if (!(cols > 0 && rows > 0 && cols < 1000 && rows < 500)) return;
  const s = session(id, agent);
  Object.assign(s, { cols, rows });
  s.p.resize(cols, rows);
};
