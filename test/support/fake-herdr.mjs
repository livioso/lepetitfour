#!/usr/bin/env node
// A stand-in for herdr's CLI, for the tests: it answers what src/herdr.js asks,
// in herdr's JSON shapes, and starts nothing. Its state (the agents and their
// status, what should fail) is a JSON file the test reads and writes
// (FAKE_HERDR_STATE); every call is appended to FAKE_HERDR_LOG.
import fs from 'node:fs';

const STATE = process.env.FAKE_HERDR_STATE;
const LOG = process.env.FAKE_HERDR_LOG;
const args = process.argv.slice(2);
const cmd = args.slice(0, 2).join(' ');

// One writer at a time: the kitchen calls herdr from several places at once.
const lock = `${STATE}.lock`;
let until = Date.now() + 5000;
const take = () => { while (true) { try { fs.mkdirSync(lock); break; } catch { if (Date.now() > until) break; } } };
take();
const done = (code = 0) => { try { fs.rmdirSync(lock); } catch {} process.exit(code); };

let s = { n: 0, agents: {}, fail: [] };
try { s = { ...s, ...JSON.parse(fs.readFileSync(STATE, 'utf8')) }; } catch {}
const save = () => fs.writeFileSync(STATE, JSON.stringify(s));
if (LOG) fs.appendFileSync(LOG, `${JSON.stringify(args)}\n`);
const ok = (result = {}) => { process.stdout.write(JSON.stringify({ result })); save(); done(0); };
const fail = (code, message) => { process.stderr.write(JSON.stringify({ error: { code, message } })); save(); done(1); };

if (args[0] === '--version') { process.stdout.write('herdr 0.9.5\n'); done(0); }
if (cmd === 'status server') { process.stdout.write(s.down ? 'status: stopped\n' : 'status: running\nversion: 0.9.5\n'); done(0); }
if (s.fail.includes(cmd)) fail('test', `${cmd} failed (test)`);
// Fails, but only after a while (ms), as a slow start that gives up: others go on meanwhile.
if (s.failAfter?.[cmd]) {
  try { fs.rmdirSync(lock); } catch {}
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s.failAfter[cmd]);
  process.stderr.write(JSON.stringify({ error: { code: 'test', message: `${cmd} failed (test)` } }));
  process.exit(1);
}

switch (cmd) {
  case 'workspace create': {
    const w = `w${++s.n}`;
    ok({ workspace: { workspace_id: w }, root_pane: { pane_id: `${w}:p1`, tab_id: `${w}:t1`, workspace_id: w } });
    break;
  }
  case 'tab create': {
    const t = `t${++s.n}`;
    ok({ tab: { tab_id: t }, root_pane: { pane_id: `${t}:p1` } });
    break;
  }
  case 'workspace close': case 'tab close': ok(); break;
  case 'workspace list': ok({ workspaces: s.workspaces || [] }); break;
  case 'pane list': ok({ panes: s.panes || [] }); break;
  case 'pane layout': ok({ layout: { panes: [] } }); break;
  case 'agent list':
    ok({ agents: Object.entries(s.agents).map(([name, status]) => ({ name, agent_status: status, pane_id: `p-${name}` })) });
    break;
  case 'agent start':
    // A start that takes a while (ms): until then, herdr does not know the name.
    if (s.startAfter) {
      try { fs.rmdirSync(lock); } catch {}
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s.startAfter);
      until = Date.now() + 5000;
      take();
      s = { ...s, ...JSON.parse(fs.readFileSync(STATE, 'utf8')) };
    }
    s.agents[args[2]] = s.startStatus || 'idle'; ok(); break;
  case 'agent prompt': case 'agent send-keys': ok(); break;
  // A test agent has no screen to attach to: say so, and stay open as attach does.
  case 'agent attach':
    if (!s.agents[args[2]]) fail('agent_not_found', `agent target ${args[2]} not found`);
    // Attaches that herdr ends at once, each with its reason.
    if (s.endAttach?.length) { process.stdout.write(`herdr: server shut down: ${s.endAttach.shift()}\r\n`); save(); done(1); }
    try { fs.rmdirSync(lock); } catch {} process.stdout.write(s.attachScreen ?? 'A test agent: there is no live terminal behind it.\r\n'); setInterval(() => {}, 1 << 30); break;
  case 'agent read': process.stdout.write(s.screen ?? `the screen of ${args[2]}\n`); done(0); break;
  default: fail('unknown', `the fake herdr does not know: ${args.join(' ')}`);
}
