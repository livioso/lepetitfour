// The board on the patron's phone: who gets in over Tailscale, and who does
// not. Tailscale is faked; its address here is 127.0.0.1 on a port of its own.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { startKitchen, tmp, freePort, ROOT } from './support/kitchen.mjs';
import { chrome, openPage } from './support/browser.mjs';

const ME = 7, OTHER = 8;
const device = (x = {}) => ({ Node: { StableID: 'nPhone', ComputedName: 'iphone', User: ME, ...x }, UserProfile: { ID: x.User ?? ME } });
const status = (x = {}) => ({ BackendState: 'Running', TailscaleIPs: ['127.0.0.1', 'fd7a::1'], Self: { UserID: ME, DNSName: 'mac.tail.ts.net.', ...x } });

let k, dir, port, base, fake;
// Turned off and on again, the kitchen forgets what Tailscale told it of an address only after a minute:
// each test that changes who is calling starts a kitchen of its own.
async function start(answers = {}) {
  dir = tmp('lpf-tailscale');
  port = await freePort();
  base = `http://127.0.0.1:${port}`;
  fake = path.join(dir, 'state.json');
  setTailscale(answers);
  const cli = path.join(dir, 'tailscale');
  fs.writeFileSync(cli, `#!/bin/sh\nexec "${process.execPath}" "${path.join(ROOT, 'test/support/fake-tailscale.mjs')}" "$@"\n`, { mode: 0o755 });
  k = await startKitchen({ env: { LPF_TAILSCALE: cli, FAKE_TAILSCALE_STATE: fake, LPF_PHONE_PORT: String(port) } });
}
const setTailscale = (x = {}) => fs.writeFileSync(fake, JSON.stringify({ status: status(), whois: device(), ...x }));
const stop = async () => { await k?.stop(); fs.rmSync(dir, { recursive: true, force: true }); };

const ask = (p, { method = 'GET', body, cookie, lpf = true, host } = {}) => new Promise((resolve, reject) => {
  const req = http.request(base + p, { method, headers: { ...(lpf ? { 'x-lpf': '1' } : {}), ...(cookie ? { cookie } : {}), ...(host ? { host } : {}) } }, (res) => {
    let text = '';
    res.on('data', (d) => { text += d; }).on('end', () => resolve({ status: res.statusCode, text, headers: res.headers }));
  });
  req.on('error', reject);
  req.end(body && JSON.stringify(body));
});
const pair = (code, x) => ask('/api/phone/pair', { method: 'POST', body: { code }, ...x });
const newCode = async () => (await k.post('/api/phone/code')).body;
const paired = async () => (await pair((await newCode()).code)).headers['set-cookie'][0].split(';')[0];
const view = async () => (await k.state()).settings.phone;

describe('a phone of the same account', { concurrency: false }, () => {
  before(() => start());
  after(stop);
  beforeEach(async () => { await k.post('/api/phone', { on: true }); });

  test('off until turned on; off again, nothing listens', async () => {
    await k.post('/api/phone', { on: false });
    await assert.rejects(ask('/'));
    assert.equal((await k.post('/api/phone/code')).status, 400);
    const r = await k.post('/api/phone', { on: true });
    assert.equal(r.body.url, base);
    assert.equal((await ask('/')).status, 200);
  });

  test('not paired: the pairing page, and nothing else', async () => {
    assert.match((await ask('/')).text, /one-time code/);
    for (const p of ['/api/state', '/api/events', '/api/term/chef', '/app.js', '/index.html']) assert.equal((await ask(p)).status, 401, p);
    assert.equal((await ask('/api/tickets', { method: 'POST', body: { body: 'x' } })).status, 401);
    assert.equal((await ask('/api/state', { cookie: 'lpf_phone=made-up' })).status, 401);
  });

  test('the code lets it in, once', async () => {
    const { code, url } = await newCode();
    assert.equal(url, `${base}/#code=${code.replace('-', '')}`);
    const r = await pair(code.toLowerCase());
    assert.equal(r.status, 200);
    assert.match(r.headers['set-cookie'][0], /HttpOnly; SameSite=Lax/);
    const cookie = r.headers['set-cookie'][0].split(';')[0];
    assert.equal((await ask('/api/state', { cookie })).status, 200);
    assert.match((await ask('/', { cookie })).text, /app\.js/);
    assert.equal((await pair(code)).status, 403, 'a second time');
  });

  test('a new code ends the one before it; five wrong tries end it', async () => {
    const first = await newCode();
    const second = await newCode();
    assert.equal((await pair(first.code)).status, 403);
    for (let i = 0; i < 4; i++) await pair('WRONG');
    assert.equal((await pair(second.code)).status, 403);
    assert.equal((await view()).pairing, false);
  });

  test('a code cannot be tried without x-lpf', async () => {
    assert.equal((await pair((await newCode()).code, { lpf: false })).status, 403);
  });

  test('neither the code nor a session is on the board, or readable on disk', async () => {
    const { code } = await newCode();
    const state = JSON.stringify(await k.state());
    assert.ok(!state.includes(code) && !state.includes(code.replace('-', '')));
    const token = (await paired()).split('=')[1];
    const file = path.join(k.home, 'phone.json');
    assert.ok(!fs.readFileSync(file, 'utf8').includes(token));
    assert.ok(!JSON.stringify(await k.state()).includes('"hash"'));
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  });

  test('a paired phone cannot pair others, sign out or turn it off', async () => {
    const cookie = await paired();
    for (const p of ['/api/phone', '/api/phone/code', '/api/phone/forget']) assert.equal((await ask(p, { method: 'POST', body: {}, cookie })).status, 403, p);
  });

  test('signed out: its live stream ends, and it is out', async () => {
    const cookie = await paired();
    const ended = new Promise((resolve) => http.get(`${base}/api/events`, { headers: { cookie } }, (res) => {
      res.once('data', async () => { for (const d of (await view()).devices) await k.post('/api/phone/forget', { id: d.id }); });
      res.on('error', () => {}).on('close', resolve);
    }));
    await ended;
    assert.equal((await ask('/api/state', { cookie })).status, 401);
    assert.deepEqual((await view()).devices, []);
  });

  test('another host name (DNS rebinding) is refused; the Tailscale name is not', async () => {
    assert.equal((await ask('/', { host: `evil.example:${port}` })).status, 403);
    assert.equal((await ask('/', { host: `mac.tail.ts.net:${port}` })).status, 200);
  });
});

describe('anyone else', { concurrency: false }, () => {
  const cases = { 'another account': device({ User: OTHER }), 'a tagged device': device({ Tags: ['tag:server'] }), 'an address Tailscale does not know (the Wi-Fi)': null };
  for (const [name, whois] of Object.entries(cases)) {
    test(`${name}: refused, even with the right code`, async () => {
      await start({ whois });
      try {
        await k.post('/api/phone', { on: true });
        assert.equal((await ask('/')).status, 403);
        assert.equal((await pair((await newCode()).code)).status, 403);
        assert.deepEqual((await view()).devices, []);
      } finally { await stop(); }
    });
  }

  test("a session taken to another device of the account does not work there", async () => {
    await start();
    try {
      await k.post('/api/phone', { on: true });
      const cookie = await paired();
      const file = path.join(k.home, 'phone.json');
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).devices[0].node, 'nPhone');
      // The same address, now another device: asked again once the account's answer changes.
      setTailscale({ whois: device({ StableID: 'nOther' }), status: status({ UserID: OTHER }) });
      await k.post('/api/phone', { on: true });
      setTailscale({ whois: device({ StableID: 'nOther' }) });
      await k.post('/api/phone', { on: true });
      assert.equal((await ask('/api/state', { cookie })).status, 401);
    } finally { await stop(); }
  });

  test('Tailscale not connected: Settings says so, and nothing listens', async () => {
    await start({ status: { ...status(), BackendState: 'Stopped' } });
    try {
      const r = await k.post('/api/phone', { on: true });
      assert.match(r.body.error, /not connected/);
      assert.match((await view()).problem, /not connected/);
      await assert.rejects(ask('/'));
    } finally { await stop(); }
  });
});

describe('in the browser', { skip: chrome() ? false : 'no Chrome on this machine', concurrency: false }, () => {
  let p, phone;
  before(() => start());
  after(async () => { await p?.close(); await phone?.close(); await stop(); });

  test('turn it on, show the code, and the phone is in by its link', async () => {
    p = await openPage(`${k.url}/#/settings`);
    await p.until('!!document.querySelector("[data-act=phone-on]")', 'the Phone section');
    await p.click('[data-act=phone-on]');
    await p.until('!!document.querySelector("[data-act=phone-code]")', 'it to be on');
    await p.click('[data-act=phone-code]');
    await p.until('!!document.querySelector(".phone-code .qr svg")', 'the QR code');
    const code = (await p.text('.phone-code .code')).replace('-', '');
    phone = await openPage(`${base}/#code=${code}`, { width: 390, height: 844 });
    await phone.until('!!document.querySelector("#board tr")', 'the board on the phone');
    assert.ok(!(await phone.eval('location.href')).includes(code), 'the code is out of the address');
    await p.until('!document.querySelector(".phone-code") && /iphone/.test(document.querySelector("#phone").textContent)', 'the code gone, the phone listed');
    assert.deepEqual(p.errors, []);
  });

  test('signed out, the phone is back at the pairing page', async () => {
    await p.click('[data-act=phone-forget]');
    await phone.until('!!document.querySelector("input[name=code]")', 'the pairing page', 15000);
  });
});
