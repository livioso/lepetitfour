// Is there a newer Le Petit Four on npm? The kitchen asks on opening and every
// hour, and the board and the terminal say so. Nothing is installed by itself.
// Offline, or npm has trouble: nothing is said, and it is asked again in an hour.
// `"updates": false` in config.json: npm is never asked.

const REGISTRY = process.env.LPF_REGISTRY || 'https://registry.npmjs.org';
const EVERY = Number(process.env.LPF_UPDATE_MS) || 3_600_000;
export const UPDATE = 'npm install -g lepetitfour@latest';

// Releases only (1.2.3): anything else, a pre-release too, is never newer.
export function newer(a, b) {
  const [x, y] = [a, b].map((v) => /^(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number));
  if (!x || !y) return false;
  const i = x.findIndex((n, j) => n !== y[j]);
  return i >= 0 && x[i] > y[i];
}

export class Updates {
  // found: told once about each newer version.
  constructor(version, found = () => {}) {
    this.version = version;
    this.found = found;
    this.latest = null; // the newer version, or null when this is the newest
  }

  async check() {
    const res = await fetch(`${REGISTRY}/-/package/lepetitfour/dist-tags`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`npm answered ${res.status}`);
    const { latest } = await res.json();
    const next = newer(latest, this.version) ? latest : null;
    if (next === this.latest) return;
    this.latest = next;
    this.found(next);
  }

  start() {
    const ask = () => this.check().catch(() => {});
    ask();
    setInterval(ask, EVERY);
  }
}
