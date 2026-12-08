// herdr is the kitchen's floor: every agent runs in a herdr pane. This file is
// the only place that speaks to herdr, through its CLI, which answers JSON
// ({"result": ...} or {"error": {code, message}}) except for terminal reads,
// which answer plain text.

import { execFile } from 'node:child_process';

export class HerdrError extends Error {
  constructor(args, code, message) {
    super(`herdr ${args.slice(0, 2).join(' ')}: ${message}`);
    this.code = code;
  }
}

export function herdr(args, { timeout = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('herdr', args, { timeout, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
      // herdr answers JSON on stdout, but an error on stderr with a non-zero exit.
      let parsed;
      for (const text of [stdout, stderr]) {
        try { parsed = JSON.parse(text); break; } catch { /* not JSON */ }
      }
      if (!parsed) {
        if (err) return reject(new HerdrError(args, 'exec', (stderr || err.message).trim()));
        return resolve(stdout);
      }
      if (parsed.error) return reject(new HerdrError(args, parsed.error.code, parsed.error.message));
      resolve(parsed.result);
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function createWorkspace({ cwd, label, env = {} }) {
  const args = ['workspace', 'create', '--cwd', cwd, '--label', label, '--no-focus'];
  for (const [k, v] of Object.entries(env)) args.push('--env', `${k}=${v}`);
  const r = await herdr(args);
  return { workspace: r.workspace?.workspace_id ?? r.root_pane.workspace_id, pane: r.root_pane.pane_id, tab: r.root_pane.tab_id };
}

export async function createTab({ workspace, cwd, label, env = {} }) {
  const args = ['tab', 'create', '--workspace', workspace, '--cwd', cwd, '--label', label, '--no-focus'];
  for (const [k, v] of Object.entries(env)) args.push('--env', `${k}=${v}`);
  const r = await herdr(args);
  return { tab: r.tab.tab_id, pane: r.root_pane.pane_id };
}

export const read = (target, lines = 60) => herdr(['agent', 'read', target, '--lines', String(lines)], { timeout: 10_000 }).catch(() => '');
export const sendKeys = (target, ...keys) => herdr(['agent', 'send-keys', target, ...keys]);
export const closeTab = (tab) => herdr(['tab', 'close', tab]).catch(() => {});
export const closeWorkspace = (ws) => herdr(['workspace', 'close', ws]).catch(() => {});

export const workspaces = async () => (await herdr(['workspace', 'list'], { timeout: 10_000 })).workspaces ?? [];
export const panes = async () => (await herdr(['pane', 'list'], { timeout: 10_000 })).panes ?? [];

export async function agents() {
  const r = await herdr(['agent', 'list'], { timeout: 10_000 });
  return r.agents ?? [];
}

// What an agent's screen says, and what to press, depend on its harness
// (src/harness.js): each call that reads a screen is given it.

// A dialog over the prompt eats what is sent next: the trust question is
// answered, any other dialog dismissed, where the harness has them.
export async function clearDialog(name, h) {
  if (!h?.dialog && !h?.trust) return false;
  const screen = (await read(name, 15)).split('\n').slice(-15).join('\n');
  if (h.trust?.test(screen)) return answerTrust(name, h);
  if (!h.dialog?.test(screen)) return false;
  await sendKeys(name, 'Escape');
  await sleep(600);
  return true;
}

// Every prompt clears a dialog first, so what is sent reaches the agent.
export async function prompt(target, text, h) {
  await clearDialog(target, h).catch(() => {});
  return herdr(['agent', 'prompt', target, text]);
}

export async function answerTrust(name, h) {
  if (!h?.trust) return false;
  const screen = await read(name, 30);
  if (!h.trust.test(screen)) return false;
  await sendKeys(name, ...h.trustKeys);
  return true;
}

// Starts the harness's agent in a pane and gives it its first prompt once it is ready.
// wait: seconds to give the agent after herdr marks it ready, before its first
// prompt: an agent can show its prompt before it takes input (loading plugins,
// servers). Settings, "startDelay" in config.json; 10 unless set.
export async function startAgent({ name, pane, h, args = [], firstPrompt, wait = 10 }) {
  try {
    await herdr(['agent', 'start', name, '--kind', h.kind, '--pane', pane, '--timeout', '60000', '--', ...args], { timeout: 90_000 });
  } catch (e) {
    if (e.code !== 'agent_not_ready') throw e;
    // Blocked during startup: most likely the trust question.
    if (!(await answerTrust(name, h))) throw e;
  }
  for (let i = 0; i < 30; i++) {
    const a = (await agents()).find((x) => x.name === name);
    if (a && (a.agent_status === 'idle' || a.agent_status === 'done')) break;
    if (a && a.agent_status === 'blocked') await answerTrust(name, h);
    await sleep(1000);
  }
  if (wait > 0) await sleep(wait * 1000);
  if (firstPrompt) await prompt(name, firstPrompt, h);
}
