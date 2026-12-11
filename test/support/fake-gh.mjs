// A stand-in for the GitHub CLI: it knows only what the test wrote in
// FAKE_GH_STATE ({ prs: { <url>: 'OPEN' | 'MERGED' | 'CLOSED' } }), and logs
// every call to FAKE_GH_LOG. A PR it does not know is an error, as gh's is.
import fs from 'node:fs';

const args = process.argv.slice(2);
if (process.env.FAKE_GH_LOG) fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(args) + '\n');
const state = (() => { try { return JSON.parse(fs.readFileSync(process.env.FAKE_GH_STATE, 'utf8')); } catch { return { prs: {} }; } })();

if (args[0] === 'pr' && args[1] === 'view' && !args.includes('commits')) {
  const s = state.prs?.[args[2]];
  if (!s) { process.stderr.write(`GraphQL: Could not resolve to a PullRequest (${args[2]})\n`); process.exit(1); }
  process.stdout.write(args.includes('-q') ? `${s}\n` : JSON.stringify({ state: s }) + '\n');
  process.exit(0);
}
// A PR's diff and commits: FAKE_GH_STATE { diffs: { <url>: '<unified diff>' }, commits: { <url>: ['abc1234 msg'] } }.
if (args[0] === 'pr' && args[1] === 'diff') {
  const d = state.diffs?.[args[2]];
  if (d == null) { process.stderr.write(`could not find pull request diff (${args[2]})\n`); process.exit(1); }
  process.stdout.write(d);
  process.exit(0);
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('commits')) {
  process.stdout.write((state.commits?.[args[2]] || []).map((c) => `${c}\n`).join(''));
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') process.exit(state.auth ? 0 : 1);
process.exit(1);
