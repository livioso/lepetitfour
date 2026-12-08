// A stand-in for the GitHub CLI: it knows only what the test wrote in
// FAKE_GH_STATE ({ prs: { <url>: 'OPEN' | 'MERGED' | 'CLOSED' } }), and logs
// every call to FAKE_GH_LOG. A PR it does not know is an error, as gh's is.
import fs from 'node:fs';

const args = process.argv.slice(2);
if (process.env.FAKE_GH_LOG) fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(args) + '\n');
const state = (() => { try { return JSON.parse(fs.readFileSync(process.env.FAKE_GH_STATE, 'utf8')); } catch { return { prs: {} }; } })();

if (args[0] === 'pr' && args[1] === 'view') {
  const s = state.prs?.[args[2]];
  if (!s) { process.stderr.write(`GraphQL: Could not resolve to a PullRequest (${args[2]})\n`); process.exit(1); }
  process.stdout.write(args.includes('-q') ? `${s}\n` : JSON.stringify({ state: s }) + '\n');
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') process.exit(state.auth ? 0 : 1);
process.exit(1);
