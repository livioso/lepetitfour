// The board on the patron's phone, over Tailscale. Off until turned on in
// Settings. It listens on this machine's Tailscale address alone, never on the
// Wi-Fi's, and lets a request in only when all of these hold:
//
//   1. Tailscale says it comes from a device of the same account as this one
//      (not a shared or a tagged one);
//   2. it carries the session that device was given for a one-time code. The
//      code is shown in Settings on this machine, as a QR code: it works once,
//      for five minutes, and five wrong tries end it.
//
// The sessions are kept, hashed, in ~/.lepetitfour/phone.json.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { HOME } from './store.js';
import { ROOT, PORT } from './paths.js';

const FILE = path.join(HOME, 'phone.json');
const PHONE_PORT = Number(process.env.LPF_PHONE_PORT || PORT);
const CODE_MS = 5 * 60_000;
const TRIES = 5;
const SESSION_DAYS = 30;
const WHOIS_MS = 60_000;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I, L, O, 0, 1: it may be typed by hand
const COOKIE = 'lpf_phone';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const cookieOf = (req) => new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(req.headers.cookie || '')?.[1];

// The CLI on the PATH, or the one inside the Mac app.
const CLIS = process.env.LPF_TAILSCALE ? [process.env.LPF_TAILSCALE]
  : ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'];
async function tailscale(...args) {
  for (const cli of CLIS) {
    const r = await new Promise((resolve) => execFile(cli, args, { timeout: 5000, maxBuffer: 16 << 20 }, (err, out) => resolve({ err, out })));
    if (r.err?.code === 'ENOENT') continue;
    if (r.err) throw fail('Tailscale did not answer. Is it running?');
    return JSON.parse(r.out);
  }
  throw fail('Tailscale is not installed on this machine.');
}

export class Phone {
  // handle: the board's own request handler. onChange: the board draws again.
  constructor(handle, onChange) {
    this.handle = handle;
    this.onChange = onChange;
    this.saved = { on: false, devices: [], ...(fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : {}) };
    this.server = null;
    this.self = null;      // { ip, user, hosts }
    this.problem = '';
    this.code = null;      // { hash, until, tries }
    this.seen = new Map(); // address -> { at, who }: what Tailscale said of it
    this.open = new Map(); // device id -> its responses still open (the live streams)
    this.busy = Promise.resolve();
  }

  save() {
    fs.writeFileSync(FILE, JSON.stringify(this.saved, null, 2), { mode: 0o600 });
    fs.chmodSync(FILE, 0o600);
    this.onChange();
  }

  live() {
    return this.saved.devices.filter((d) => Date.parse(d.until) > Date.now());
  }

  // What Settings shows. Never the code, nor a session.
  view() {
    return { on: this.saved.on, url: this.server ? this.url() : null, problem: this.problem,
      pairing: !!this.code && this.code.until > Date.now(),
      devices: this.live().map(({ id, name, pairedAt, until }) => ({ id, name, pairedAt, until })) };
  }

  url() { return `http://${this.self.ip}:${PHONE_PORT}`; }

  // One start or stop at a time.
  sync() {
    this.busy = this.busy.then(() => (this.saved.on ? this.start() : this.stop())).catch(() => {});
    return this.busy;
  }

  async set(on) {
    this.saved.on = !!on;
    if (!on) this.code = null;
    this.save();
    await this.sync();
    this.onChange();
    if (on && !this.server) throw fail(this.problem);
    return this.view();
  }

  // Also run every half minute: Tailscale may come up after the kitchen, or change its address.
  async start() {
    const before = this.problem;
    try {
      const s = await tailscale('status', '--json');
      const ip = s.TailscaleIPs?.find((x) => x.includes('.'));
      if (s.BackendState !== 'Running' || !ip) throw fail('Tailscale is not connected on this machine.');
      if (s.Self.Tags?.length) throw fail('This machine is tagged in Tailscale, so it has no account to compare the phone with.');
      if (this.server && this.self.ip !== ip) await this.stop();
      const dns = (s.Self.DNSName || '').replace(/\.$/, '');
      if (this.self && this.self.user !== s.Self.UserID) this.seen.clear();
      this.self = { ip, user: s.Self.UserID, hosts: [ip, dns, dns.split('.')[0]].filter(Boolean).map((h) => `${h}:${PHONE_PORT}`) };
      if (!this.server) await this.listen(ip);
      this.problem = '';
    } catch (e) {
      this.problem = e.status ? e.message : `The phone's address could not be opened: ${e.message}`;
      if (this.server) await this.stop();
    }
    if (this.problem !== before) this.onChange();
  }

  listen(ip) {
    const server = http.createServer((req, res) => this.answer(req, res).catch((e) => {
      if (!res.headersSent) this.refuse(res, e.status || 500, e.status ? e.message : 'something went wrong');
      else res.destroy();
    }));
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(PHONE_PORT, ip, () => {
        server.off('error', reject);
        server.on('error', () => {});
        this.server = server;
        resolve();
      });
    });
  }

  async stop() {
    const server = this.server;
    this.server = null;
    if (!this.saved.on) this.problem = '';
    if (!server) return;
    await new Promise((r) => { server.close(r); server.closeAllConnections(); });
  }

  // A new one-time code; the one before it no longer works.
  newCode() {
    if (!this.server) throw fail(this.problem || 'Turn it on first.');
    const code = Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
    this.code = { hash: hash(code), until: Date.now() + CODE_MS, tries: 0 };
    this.onChange();
    // After the #: a browser does not send that part, so it is in no log.
    return { code: `${code.slice(0, 4)}-${code.slice(4)}`, url: `${this.url()}/#code=${code}`, until: new Date(this.code.until).toISOString() };
  }

  forget(id) {
    this.saved.devices = this.saved.devices.filter((d) => d.id !== id);
    for (const res of this.open.get(id) || []) res.destroy();
    this.save();
    return this.view();
  }

  // Who is at the other end, if it is a device of the patron's own account.
  async whois(req) {
    const addr = req.socket.remoteAddress.replace(/^::ffff:/, '');
    const known = this.seen.get(addr);
    if (known && Date.now() - known.at < WHOIS_MS) return known.who;
    const w = await tailscale('whois', '--json', `${addr}:${req.socket.remotePort}`).catch(() => null);
    const own = w?.Node?.StableID && !w.Node.Tags?.length && w.Node.User === this.self?.user && w.UserProfile?.ID === this.self?.user;
    const who = own ? { node: w.Node.StableID, name: w.Node.ComputedName || 'phone' } : null;
    if (who) this.seen.set(addr, { at: Date.now(), who });
    return who;
  }

  refuse(res, status, error) {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' });
    res.end(JSON.stringify({ error }));
  }

  async answer(req, res) {
    // Another site's name pointed at this address (DNS rebinding) stops here.
    if (!this.self?.hosts.includes(String(req.headers.host).toLowerCase())) return this.refuse(res, 403, 'not this address');
    const who = await this.whois(req);
    if (!who) return this.refuse(res, 403, 'only devices of the same Tailscale account');
    const { pathname } = new URL(req.url, 'http://x');
    if (req.method === 'POST' && pathname === '/api/phone/pair') return this.pair(req, res, who);

    const token = cookieOf(req);
    const h = token && hash(token);
    const device = h && this.live().find((d) => d.node === who.node && same(d.hash, h));
    if (!device) {
      if (req.method === 'GET' && pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' });
        return fs.createReadStream(path.join(ROOT, 'public', 'pair.html')).pipe(res);
      }
      return this.refuse(res, 401, 'this device is not paired');
    }
    // Pairing and unpairing are done at the machine itself.
    if (pathname.startsWith('/api/phone')) return this.refuse(res, 403, 'only on the machine the kitchen runs on');
    const open = this.open.get(device.id) || this.open.set(device.id, new Set()).get(device.id);
    open.add(res);
    res.on('close', () => open.delete(res));
    res.setHeader('x-frame-options', 'DENY');
    return this.handle(req, res);
  }

  async pair(req, res, who) {
    if (req.headers['x-lpf'] !== '1') return this.refuse(res, 403, 'missing x-lpf header');
    let text = '';
    for await (const c of req) { text += c; if (text.length > 1000) return this.refuse(res, 413, 'too large'); }
    let given = '';
    try { given = String(JSON.parse(text).code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); } catch {}
    const c = this.code;
    if (!c || c.until < Date.now()) return this.refuse(res, 403, 'No code is waiting. Show a new one in Settings on your computer.');
    if (!same(hash(given), c.hash)) {
      c.tries++;
      if (c.tries >= TRIES) { this.code = null; this.onChange(); }
      return this.refuse(res, 403, this.code ? 'That is not the code.' : 'Too many tries. Show a new code in Settings on your computer.');
    }
    this.code = null; // once
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    this.saved.devices = [...this.live().filter((d) => !(d.node === who.node && d.hash === hash(cookieOf(req) || ''))),
      { id: crypto.randomBytes(4).toString('hex'), name: who.name, node: who.node, hash: hash(token), pairedAt: new Date(now).toISOString(), until: new Date(now + SESSION_DAYS * 86400_000).toISOString() }];
    this.save();
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store',
      'set-cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}` });
    res.end('{"ok":true}');
  }
}
