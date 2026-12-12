// Stands in for the tailscale CLI: answers from a file the test sets.
// { status: {…}, whois: {…} | null }
import fs from 'node:fs';
const s = JSON.parse(fs.readFileSync(process.env.FAKE_TAILSCALE_STATE, 'utf8'));
const answer = s[process.argv[2]];
if (!answer) { console.error('peer not found'); process.exit(1); }
console.log(JSON.stringify(answer));
