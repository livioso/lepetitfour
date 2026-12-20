// A throwaway kitchen for a test: a temp home, a temp git repository, the fake
// herdr and gh (it answers from a file the test sets) first on the PATH, and the real server
// (bin/lpf serve) on a free port. npm is never asked: a test that needs an answer sets LPF_REGISTRY. Nothing of the patron's own is touched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const LPF = path.join(ROOT, 'bin', 'lpf');

export const tmp = (name = 'lpf-test') => fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));

export function gitRepo(dir, branch = 'main') {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' });
  g('init', '-q', '-b', branch);
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'first');
  return dir;
}

export const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// A bin folder with stand-ins: the fake herdr and gh, and an open that does nothing.
export function fakeBin(dir) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'herdr'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(ROOT, 'test/support/fake-herdr.mjs')}" "$@"\n`);
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(ROOT, 'test/support/fake-gh.mjs')}" "$@"\n`);
  fs.writeFileSync(path.join(bin, 'open'), '#!/bin/sh\nexit 0\n');
  fs.writeFileSync(path.join(bin, 'xdg-open'), '#!/bin/sh\nexit 0\n');
  for (const f of fs.readdirSync(bin)) fs.chmodSync(path.join(bin, f), 0o755);
  return bin;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Removes a temp folder something may still be writing to; never throws. Not
// rmSync's own retries: on Node 22 they block every other test, for up to 46 s.
export async function remove(dir) {
  for (let i = 0; i < 30; i++) {
    try { return await fs.promises.rm(dir, { recursive: true, force: true }); } catch { await sleep(100); }
  }
}

// Waits until fn() is truthy (it may be async), or fails after the timeout.
export async function until(fn, { timeout = 30000, every = 50, what = 'the condition' } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what}${last instanceof Error ? `: ${last.message}` : ''}`);
}

export async function startKitchen({ config = {}, herdr = {}, gh = {}, env: extraEnv = {}, state } = {}) {
  const dir = tmp('lpf-kitchen');
  const home = path.join(dir, 'home');
  const repo = gitRepo(path.join(dir, 'repo'));
  fs.mkdirSync(home, { recursive: true });
  const bin = fakeBin(dir);
  const port = await freePort();
  const stateFile = path.join(dir, 'herdr.json');
  const logFile = path.join(dir, 'herdr.log');
  fs.writeFileSync(stateFile, JSON.stringify({ n: 0, agents: {}, fail: [], ...(typeof herdr === 'function' ? herdr({ repo, home }) : herdr) }));
  fs.writeFileSync(logFile, '');
  const ghFile = path.join(dir, 'gh.json');
  const ghLog = path.join(dir, 'gh.log');
  fs.writeFileSync(ghFile, JSON.stringify({ prs: {}, ...gh }));
  fs.writeFileSync(ghLog, '');
  const cfg = { repo, base: 'main', folder: false, parallel: 2, chef: false, startDelay: 0, patron: 'tester', ...config };
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(cfg, null, 2));
  // A kitchen from before: its state, imported on start as an old state.json is.
  if (state) fs.writeFileSync(path.join(home, 'state.json'), JSON.stringify(state));
  // Not the agent's own: run from a cook's pane, LPF_TICKET and LPF_ROLE would
  // make every lpf call in the tests a cook's or the chef's.
  const { LPF_TICKET, LPF_ROLE, LPF_VAULT, ...outer } = process.env;
  const env = { ...outer, PATH: `${bin}:${process.env.PATH}`, LPF_HOME: home, LPF_PORT: String(port), LPF_URL: `http://127.0.0.1:${port}`,
    FAKE_HERDR_STATE: stateFile, FAKE_HERDR_LOG: logFile, FAKE_GH_STATE: ghFile, FAKE_GH_LOG: ghLog,
    LPF_REGISTRY: 'http://127.0.0.1:9', ...extraEnv };
  const proc = spawn(process.execPath, [LPF, 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  proc.stdout.on('data', (d) => { output += d; });
  proc.stderr.on('data', (d) => { output += d; });
  const url = `http://127.0.0.1:${port}`;

  const k = {
    dir, home, repo, bin, port, url, env, proc,
    output: () => output,
    async api(method, p, body, { header = true } = {}) {
      const res = await fetch(url + p, { method, headers: { 'content-type': 'application/json', ...(header ? { 'x-lpf': '1' } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      let json; try { json = JSON.parse(text); } catch { json = text; }
      return { status: res.status, body: json, headers: res.headers };
    },
    post(p, body = {}) { return k.api('POST', p, body); },
    async state() { return (await k.api('GET', '/api/state')).body; },
    async task(id) { return (await k.state()).state.tasks.find((t) => t.id === id); },
    herdr() { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); },
    // Under the fake herdr's own lock, so neither loses the other's write.
    setHerdr(fn) {
      const lock = `${stateFile}.lock`;
      const end = Date.now() + 5000;
      while (true) { try { fs.mkdirSync(lock); break; } catch { if (Date.now() > end) break; } }
      try { const s = k.herdr(); fn(s); fs.writeFileSync(stateFile, JSON.stringify(s)); } finally { try { fs.rmdirSync(lock); } catch {} }
    },
    calls() { return fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); },
    // The fake gh: what each PR is (OPEN, MERGED, CLOSED), and what was asked of it.
    setPr(url, state) { const g = JSON.parse(fs.readFileSync(ghFile, 'utf8')); g.prs[url] = state; fs.writeFileSync(ghFile, JSON.stringify(g)); },
    ghCalls() { return fs.readFileSync(ghLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); },
    called(...prefix) { return k.calls().filter((c) => prefix.every((p, i) => c[i] === p)); },
    // The CLI, as a patron or an agent runs it, against this kitchen.
    lpf(args, extraEnv = {}) {
      return new Promise((resolve) => {
        const p = spawn(process.execPath, [LPF, ...args], { env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        p.stdout.on('data', (d) => { out += d; });
        p.stderr.on('data', (d) => { err += d; });
        p.on('close', (code) => resolve({ code, out, err }));
      });
    },
    async stop() {
      if (proc.exitCode === null) { proc.kill(); await new Promise((r) => proc.once('exit', r)); }
      // What it started (git, herdr calls) may still be writing for a while: retry,
      // and a temp folder left behind is not a failed test.
      await remove(dir);
    },
  };
  // Not open in time: stop the server too, or the test run waits on it forever.
  try { await until(async () => (await fetch(`${url}/api/state`)).ok, { what: 'the kitchen to open' }); }
  catch (e) { await k.stop(); throw new Error(`${e.message}\n${output}`); }
  return k;
}

// Waits for a ticket to reach a station (and, optionally, more).
export const ticketAt = (k, id, station, extra = () => true) =>
  until(async () => { const t = await k.task(id); return t?.station === station && extra(t) && t; }, { what: `${id} at ${station}` });
