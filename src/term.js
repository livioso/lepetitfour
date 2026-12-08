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

const sessions = new Map(); // id -> { p, send }

// Attach to an agent by its herdr name: send(event) gets {id}, {data}, {exit}; returns a detach function.
export async function attach(agent, { cols = 100, rows = 30 } = {}, send) {
  const P = await loadPty();
  const id = crypto.randomUUID();
  // The board tab in use takes the terminal: another tab (or herdr itself) that
  // held it lets go, and shows it detached, a click away from taking it back.
  const p = P.spawn('herdr', ['agent', 'attach', agent, '--takeover'], {
    name: 'xterm-256color', cols, rows, cwd: process.cwd(),
    env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  });
  sessions.set(id, { p, agent });
  send({ id });
  p.onData((data) => send({ data }));
  p.onExit(({ exitCode }) => { sessions.delete(id); send({ exit: exitCode }); });
  return async () => {
    if (!sessions.delete(id)) return;
    // Hand the agent back at its own size: the size of its pane in herdr's layout.
    try {
      const home = await homeSize(agent);
      if (home) { p.resize(home.cols, home.rows); await new Promise((r) => setTimeout(r, 200)); }
    } catch {}
    p.kill();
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
  return s.p;
};
export const write = (id, agent, data) => session(id, agent).write(data);
export const resize = (id, agent, cols, rows) => {
  if (cols > 0 && rows > 0 && cols < 1000 && rows < 500) session(id, agent).resize(cols, rows);
};
