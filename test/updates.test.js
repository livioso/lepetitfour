// A newer Le Petit Four on npm: the kitchen asks a stand-in registry, and the
// board and the terminal say so.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { startKitchen, until, ROOT } from './support/kitchen.mjs';
import { chrome, openPage } from './support/browser.mjs';
import { newer } from '../src/updates.js';

const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const COMMAND = 'npm install -g lepetitfour@latest';

// A registry that answers what the test sets: a version, or null for trouble.
async function registry(latest) {
  const r = { latest, asked: [] };
  const server = http.createServer((req, res) => {
    r.asked.push(req.url);
    res.writeHead(r.latest ? 200 : 503, { 'content-type': 'application/json' });
    res.end(r.latest ? JSON.stringify({ latest: r.latest }) : 'down');
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  r.env = { LPF_REGISTRY: `http://127.0.0.1:${server.address().port}`, LPF_UPDATE_MS: '100' };
  r.stop = () => new Promise((ok) => { server.close(ok); server.closeAllConnections(); });
  return r;
}

test('newer: by number, releases only', () => {
  for (const [a, b] of [['1.0.10', '1.0.9'], ['1.1.0', '1.0.9'], ['2.0.0', '1.9.9']]) {
    assert.equal(newer(a, b), true, `${a} > ${b}`);
    assert.equal(newer(b, a), false, `${b} < ${a}`);
  }
  for (const a of ['1.0.9', '2.0.0-beta.1', 'x', '', undefined, '1.0.10; rm']) assert.equal(newer(a, '1.0.9'), false, String(a));
});

describe('the kitchen asks npm', () => {
  let r, k;
  before(async () => { r = await registry(version); k = await startKitchen({ env: r.env }); });
  after(async () => { await k?.stop(); await r?.stop(); });
  const update = async () => (await k.state()).kitchen.update;
  const askedAgain = async () => { const n = r.asked.length; await until(() => r.asked.length > n + 1, { what: 'npm asked again' }); };

  test('the newest already: nothing is said', async () => {
    await askedAgain();
    assert.equal(r.asked[0], '/-/package/lepetitfour/dist-tags');
    assert.equal(await update(), null);
  });
  test('a release while the kitchen is open: found, and said once in the terminal', async () => {
    r.latest = '99.0.0';
    await until(update, { what: 'the update' });
    assert.deepEqual(await update(), { version: '99.0.0', command: COMMAND });
    await askedAgain();
    assert.equal(k.output().split('99.0.0 is out').length - 1, 1);
  });
  test('npm in trouble: what was found stays, and the kitchen goes on', async () => {
    r.latest = null;
    await askedAgain();
    assert.equal((await update()).version, '99.0.0');
  });
  test('the release taken back: no longer said', async () => {
    r.latest = version;
    await until(async () => (await update()) === null, { what: 'the update to go' });
  });
});

test('"updates": false: npm is never asked', async () => {
  const r = await registry('99.0.0');
  const k = await startKitchen({ config: { updates: false }, env: r.env });
  try {
    await new Promise((ok) => setTimeout(ok, 500));
    assert.deepEqual(r.asked, []);
    assert.equal((await k.state()).kitchen.update, null);
  } finally { await k.stop(); await r.stop(); }
});

describe('the board', { skip: chrome() ? false : 'no Chrome on this machine' }, () => {
  let r, k, p;
  before(async () => { r = await registry(version); k = await startKitchen({ env: r.env }); p = await openPage(`${k.url}/#/kitchen`); });
  after(async () => { await p?.close(); await k?.stop(); await r?.stop(); });

  test('a newer one shows without a reload, and Settings says how to get it', async () => {
    await p.until('!!document.querySelector("#board tr")', 'the board');
    assert.equal(await p.eval('document.querySelector("#update").hidden'), true);
    r.latest = '99.0.0';
    await p.until('!document.querySelector("#update").hidden', 'the update to show');
    assert.equal(await p.text('#update'), '99.0.0 is fresh out!');
    assert.ok(await p.eval('!!document.querySelector("#update svg")'), 'with its icon');
    await p.click('#update');
    await p.until('!!document.querySelector("#update-how")', 'Settings');
    assert.equal(await p.text('#update-how code'), COMMAND);
    assert.deepEqual(p.errors, []);
  });
});
