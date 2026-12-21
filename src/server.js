// The HTTP side of the kitchen, on 127.0.0.1 only: the board (static files),
// the state as a live stream (/api/events), and the calls the board and the
// `lpf` CLI make. Every write must carry the header `x-lpf: 1`: a browser page
// from elsewhere cannot set it without a preflight this server never allows,
// so no other site can move a ticket through the patron's browser.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Store, loadConfig } from './store.js';
import { cookbook, watchKitchen, tastingDir, saveIngredient, deleteIngredient } from './ingredients.js';
import { Kitchen, STATIONS, CREW } from './kitchen.js';
import { ROOT, PORT } from './paths.js';
import { Schedule, describe } from './schedule.js';
import { DB, CONFIG } from './store.js';
import * as Term from './term.js';
import { Updates, UPDATE } from './updates.js';

// Which Le Petit Four this is: the board shows it, and offers a reload when the kitchen runs a newer one.
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.webmanifest': 'application/manifest+json' };

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function body(req, limit = 64 << 20) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

export async function serve() {
  const cfg = loadConfig();
  if (!cfg) {
    console.error('No kitchen yet. Set one up first:  lpf init <path-to-repo>');
    process.exit(1);
  }
  const store = new Store();
  const k = new Kitchen(store, cfg);
  const sched = new Schedule(k);
  const updates = new Updates(VERSION, (v) => {
    if (v) console.log(`Le Petit Four ${v} is out (this is ${VERSION}). To update: ${UPDATE}, then restart the kitchen.`);
    store.touch();
  });

  const snapshot = () => ({
    state: store.state,
    stations: STATIONS,
    crew: CREW,
    schedules: sched.list.map((x) => ({ ...x, label: describe(x.when) })),
    cookbook: (({ ingredients, folder }) => ({ folder,
      ingredients: ingredients.map(({ id, name, about, tasting, body }) => ({ id, name, about, tasting, body })) }))(cookbook()),
    settings: { ...k.settings(), db: DB, config: CONFIG, url: `http://127.0.0.1:${PORT}` },
    kitchen: { repo: cfg.repo, folder: !!cfg.folder, name: path.basename(cfg.repo), base: cfg.base, parallel: k.cfg.parallel, capacity: { stove: k.cfg.parallel }, burners: k.burners(), grades: k.grades(), efforts: k.efforts(), harness: k.h.name, patron: k.patron, chef: k.cfg.chef !== false, version: VERSION, update: updates.latest && { version: updates.latest, command: UPDATE } },
  });

  const routes = {
    'POST /api/tickets': (b) => k.addTicket(b),
    'POST /api/tickets/order': (b) => k.reorder(b.ids || []),
    'POST /api/report': (b) => k.report(b.id, b.kind, b),
    'POST /api/crew/say': (b) => k.tellCrew(b.to || 'chef', b.text, b.files || []),
    'POST /api/crew/reply': (b) => k.crewSays(b.from, b.text, b.choices),
    'POST /api/crew/read': (b) => k.markRead(b.id),
    'POST /api/crew/start': (b) => k.ensureCrew(b.id || 'chef'),
    'POST /api/schedules': (b) => sched.save(b),
    'POST /api/schedules/run': (b) => sched.run(b.id),
    'POST /api/schedules/delete': (b) => sched.remove(b.id),
    'POST /api/schedules/seen': (b) => sched.seen(b.id),
    'POST /api/settings': (b) => k.updateSettings(b),
    'POST /api/ingredients': (b) => { const i = saveIngredient(b); store.touch(); return i; },
    'POST /api/ingredients/delete': (b) => { const r = deleteIngredient(b.id); store.touch(); return r; },
    'POST /api/resume': () => k.resumeAll(),
  };
  const taskRoutes = {
    reply: (id, b) => k.reply(id, b.words),
    served: (id) => k.served(id),
    feedback: (id, b) => k.feedback(id, b.words),
    restart: (id) => k.restart(id),
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, snapshot());
      if (req.method === 'GET' && url.pathname === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        const send = () => res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
        send();
        const off = store.onChange(send);
        const beat = setInterval(() => res.write(': beat\n\n'), 20_000);
        req.on('close', () => { off(); clearInterval(beat); });
        return;
      }
      let m;
      // A live terminal: attached to a ticket's agent, or the chef. Never any other pane.
      const holderOf = (who) => (who === 'chef' ? k.s.crew?.chef : k.store.task(who)?.agent);
      const agentOf = (who) => holderOf(who)?.name;
      if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/term\/([\w-]+)$/))) {
        const agent = agentOf(m[1]);
        if (!agent) return json(res, 404, { error: 'no agent there' });
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        const size = { cols: Number(url.searchParams.get('cols')) || 100, rows: Number(url.searchParams.get('rows')) || 30 };
        // Closed while it waits (another ticket opened): nothing to attach for.
        let gone = false;
        res.on('close', () => { gone = true; });
        await Term.named(agent, () => !gone && agentOf(m[1]) === agent && holderOf(m[1]).status === 'starting');
        if (gone) return;
        const detach = await Term.attach(agent, size, (e) => res.write(`data: ${JSON.stringify(e)}\n\n`))
          .catch((e) => { res.end(`data: ${JSON.stringify({ exit: -1, error: e.message })}\n\n`); return () => {}; });
        if (gone) return detach();
        res.on('close', detach);
        return;
      }
      if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/term\/([\w-]+)\/([\w-]+)$/))) {
        if (req.headers['x-lpf'] !== '1') return json(res, 403, { error: 'missing x-lpf header' });
        const agent = agentOf(m[1]);
        const b = JSON.parse((await body(req, 1 << 20)).toString() || '{}');
        if (b.cols) Term.resize(m[2], agent, Number(b.cols), Number(b.rows));
        if (b.data) Term.write(m[2], agent, String(b.data));
        return json(res, 200, { ok: true });
      }
      if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/tasks\/([\w-]+)$/))) return json(res, 200, await k.detail(m[1]));
      // A picture from a ticket's tasting folder. Written by an agent: served so
      // that nothing in it (an SVG's script) can run on the board.
      if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/tasks\/([\w-]+)\/tasting\/([\w.\-% ]+\.(?:png|jpe?g|gif|webp|svg))$/i))) {
        const p = path.join(tastingDir(m[1]), path.basename(decodeURIComponent(m[2])));
        if (!fs.existsSync(p)) return json(res, 404, { error: 'not found' });
        res.writeHead(200, { 'content-type': TYPES[path.extname(p).toLowerCase()], 'cache-control': 'no-store',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'x-content-type-options': 'nosniff' });
        return fs.createReadStream(p).pipe(res);
      }

      if (req.method === 'POST') {
        if (req.headers['x-lpf'] !== '1') return json(res, 403, { error: 'missing x-lpf header' });
        if (url.pathname === '/api/files') {
          const f = k.saveFile(url.searchParams.get('name') || 'file', await body(req));
          return json(res, 200, f);
        }
        const b = JSON.parse((await body(req, 1 << 20)).toString() || '{}');
        if (routes[`POST ${url.pathname}`]) return json(res, 200, (await routes[`POST ${url.pathname}`](b)) ?? { ok: true });
        if ((m = url.pathname.match(/^\/api\/tasks\/([\w-]+)\/(\w+)$/)) && taskRoutes[m[2]]) {
          return json(res, 200, (await taskRoutes[m[2]](m[1], b)) ?? { ok: true });
        }
        return json(res, 404, { error: 'no such call' });
      }

      if (req.method === 'GET') {
        const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        const p = path.join(ROOT, 'public', path.normalize(file));
        if (p.startsWith(path.join(ROOT, 'public')) && fs.existsSync(p) && fs.statSync(p).isFile()) {
          res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' });
          return fs.createReadStream(p).pipe(res);
        }
      }
      json(res, 404, { error: 'not found' });
    } catch (e) {
      json(res, e.status || 500, { error: e.message });
    }
  });

  server.on('error', (e) => {
    if (e.code !== 'EADDRINUSE') throw e;
    console.error(`Port ${PORT} is taken by another program. Open the kitchen on another port: LPF_PORT=4243 lpf`);
    process.exit(1);
  });
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`Le Petit Four is open: http://127.0.0.1:${PORT}  (kitchen: ${cfg.repo})`);
  });

  setInterval(() => k.watch().catch(() => {}), 4000);
  setInterval(() => k.tick(), 5000);
  // An ingredient changed by hand or by the chef shows on the board at once.
  watchKitchen(() => store.touch());
  setInterval(() => sched.tick().catch(() => {}), 30_000);
  sched.tick({ greet: true }).catch(() => {});
  // A merged PR is looked for every minute (LPF_MERGE_MS, for the tests).
  setInterval(() => k.watchMerges().catch(() => {}), Number(process.env.LPF_MERGE_MS) || 60_000);
  // A newer Le Petit Four on npm: asked on opening, and every hour after.
  if (cfg.updates !== false) updates.start();
  // Cleaning as you go: on opening, and every ten minutes after.
  k.tidy().catch(() => {});
  setInterval(() => k.tidy().catch(() => {}), 600_000);
  k.tick();
  if (cfg.chef !== false) {
    // A failed start says why in the chef's conversation, and is tried again on the next word.
    k.ensureCrew('chef').catch(() => {});
  }
}
