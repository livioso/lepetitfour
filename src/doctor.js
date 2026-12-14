// What the kitchen needs on this machine, checked: each thing found (and its
// version), or how to get it. `lpf doctor` prints it; plain `lpf` checks first.

import { execFileSync } from 'node:child_process';

const version = (cmd, args = ['--version']) => {
  try {
    const out = execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).toString();
    return out.match(/\d+\.\d+(\.\d+)?/)?.[0] || 'found';
  } catch { return null; }
};

const atLeast = (v, min) => {
  const [a, b] = [v, min].map((x) => x.split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return true;
};

// Every check: what it is, whether the kitchen cannot run without it, and how to get it.
export function checks(cfg = {}) {
  const node = process.versions.node;
  const claude = version('claude');
  const opencode = version('opencode');
  // No kitchen yet: either coding agent will do (the first run picks one).
  const harness = cfg.harness || (!claude && opencode ? 'opencode' : 'claude');
  const herdr = version('herdr');
  const out = (cmd, args) => { try { return execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).toString(); } catch { return ''; } };
  const herdrUp = herdr && /status:\s*running/.test(out('herdr', ['status', 'server']));
  const signedIn = claude && (() => { try { return JSON.parse(out('claude', ['auth', 'status'])).loggedIn !== false; } catch { return true; } })();
  const gh = version('gh');
  const ghAuth = gh ? (() => { try { execFileSync('gh', ['auth', 'status'], { stdio: 'ignore', timeout: 10_000 }); return true; } catch { return false; } })() : false;
  return [
    { name: 'Node.js', need: true, ok: atLeast(node, '22.13.0'), found: node, fix: 'Node 22.13 or newer: https://nodejs.org' },
    { name: 'git', need: true, ok: !!version('git'), found: version('git'), fix: 'https://git-scm.com/downloads' },
    { name: 'herdr', need: true, ok: !!herdrUp, found: herdr && (herdrUp ? herdr : `${herdr}, not running`),
      fix: herdr ? 'open herdr: run herdr in a terminal, and keep it open' : 'curl -fsSL https://releases.herdr.dev/app/install.sh | sh, then run herdr' },
    { name: 'Claude Code', need: harness === 'claude', ok: !!claude && signedIn, found: claude && (signedIn ? claude : `${claude}, not signed in`),
      fix: claude ? 'run claude, then /login' : 'curl -fsSL https://claude.ai/install.sh | bash', note: harness === 'claude' ? 'the coding agent' : 'optional: the other coding agent' },
    { name: 'opencode', need: harness === 'opencode', ok: !!opencode, found: opencode,
      fix: 'npm install -g opencode-ai', note: harness === 'opencode' ? 'the coding agent' : 'optional: the other coding agent' },
    { name: 'GitHub CLI', need: false, ok: gh && ghAuth, found: gh && (ghAuth ? gh : `${gh}, not signed in`),
      fix: gh ? 'gh auth login' : 'https://cli.github.com, then: gh auth login', note: 'optional: for draft PRs' },
  ];
}

// The coding agent a new kitchen starts with: Claude Code, or opencode when only it is here.
export const firstHarness = () => (!version('claude') && version('opencode') ? 'opencode' : 'claude');

// Prints the checks; true when nothing the kitchen needs is missing.
export function report(list) {
  for (const c of list) {
    const mark = c.ok ? '✓' : c.need ? '✗' : '·';
    console.log(`  ${mark} ${c.name}${c.found ? ` ${c.found}` : ''}${c.note ? `  (${c.note})` : ''}`);
    if (!c.ok) console.log(`      ${c.need ? 'needed' : 'to add it'}: ${c.fix}`);
  }
  return list.every((c) => c.ok || !c.need);
}
