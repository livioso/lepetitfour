# AGENTS.md

For the agents that build Le Petit Four. The words are in [TERMINOLOGY.md](TERMINOLOGY.md); the intent is in [the principles](docs/principles.html).

**When you correct an agent, add or tighten a check first.** A test that fails is better than a sentence in a brief, and a sentence is better than nothing. A rule enforced only by "Review" is a gap: say so below.

## Run it

- `npm test`: Node's own test runner, no build. Each test kitchen has its own temp home, a fake herdr and a fake gh, so nothing of the patron's is touched.
- `bin/lpf serve` (with `LPF_HOME` and `LPF_PORT` set, to keep it away from the patron's kitchen) runs the board.
- Node 22.5 or later. No dependency but `@lydell/node-pty`.

## Rules

| Rule | Enforced by |
|---|---|
| Never write in the patron's checkout: worktrees, scratch and cards go under `~/.lepetitfour/` | Every brief says so (`src/briefs.js`). Review |
| Tests never touch the patron's kitchen: a temp `LPF_HOME`, fake herdr and gh, no `LPF_*` from the agent running them | `test/support/kitchen.mjs` |
| Exact text (paths, links, ids) is built in code, never left to a prompt: a brief keeps no `{word}` | `test/briefs.test.js`; the Obsidian link of a research note in `noteOf` (`src/kitchen.js`) |
| An ingredient's placeholders are one list, `placeholders` in `src/briefs.js`; the chef is taught all of them | `test/briefs.test.js` |
| One word per concept, as in TERMINOLOGY.md. On the board: Queued, Cooking, Ready, Done | `test/terminology.test.js` (station names, retired words in the board and README). Review for the rest |
| Three statuses: working, needs you (with the reason), done | `public/app.js` ("Three words"). Review: no test |
| A cook calls back before it cooks (`lpf callback`) and reports once, at the end (`lpf done`) | `test/cli.test.js` "the agents report"; `test/server.test.js` "reports" |
| Only a ticket on the stove, or one at tasting reporting again, can report | `test/server.test.js` "a report on a done ticket is refused" |
| Only the patron, or a merged PR, moves a ticket to Done; a timer's ticket with nothing new may go quietly (`--quiet`) | `test/merge.test.js`; `test/cli.test.js` "lpf done --quiet" |
| A cook opens a draft PR and never merges it or marks it ready | The Draft PR ingredient's text. Review |
| Every write to the server carries `x-lpf: 1`; the board serves nothing outside `public/` | `test/server.test.js` "the guard", "nothing outside public/" |
| State changes go through `store.save()`; one process owns `kitchen.db` | `test/store.test.js` |
| Timers do not pause; a run missed while the kitchen was closed is skipped, not run late | `test/line.test.js`, `test/server.test.js` "timers" |
| The chef restarts by itself when its brief changes, never while working | `ensureCrew` in `src/kitchen.js`. Review: no test |
| Comments and texts in plain English, short sentences, the kitchen's words | Review |

## The principles: rules and gaps

The intent of each is on [docs/principles.html](docs/principles.html). Change an intent only with the patron's word on the exact text. **Gaps** are where the product breaks a rule today, said plainly.

### 1. Slowing down to speed up

*Run a few agents and review each one. New work waits until you catch up.*

- **Rules:** 1 to 12 agents at a time, 3 by default (`test/server.test.js` "agents at a time"). A ticket waiting at Ready holds its burner until it is done (`test/line.test.js` "a review that waits holds its burner"). Queued tickets start in the patron's order (`test/line.test.js` "one burner").
- **Gaps:** Timers queue tickets whatever is waiting. Nothing limits how many pile up in Queued.

### 2. Inspect and correct

*You check every result before it ships. Each agent shows what it did and how it tested it.*

- **Rules:** A cook's report goes to Ready, never to Done (`test/server.test.js` "done: to review"). The only exception is a timer's ticket with nothing new (`--quiet`), and it is refused with a PR. Pictures in a tasting card are served so nothing in them can run (`test/server.test.js`).
- **Gaps:** The chef does not check a card against its ingredients before the patron reads it (PR there and green? note linked?). The pass shows no live PR checks. The repo has no CI: `npm test` runs only where someone runs it. `--quiet` rests on the cook's judgement of "nothing new".

### 3. Open eyes and ears

*See every agent on one page: what it is doing, and when it needs you.*

- **Rules:** An order from anywhere shows on the board at once (`test/board.test.js` "an order from elsewhere"). The installed app's icon shows what needs the patron (`test/board.test.js`). Three statuses (`public/app.js`).
- **Gaps:** No test pins the three statuses. "Resume paused agents" sits in the sidebar beside Restart. `public/app.js` is 1,640 lines, and nothing caps a file's length.

### 4. Finishing actions

*Close each task: done, later or follow-up. Nothing sits half-finished, so you know what is left.*

- **Rules:** Done is the one way a ticket ends: its agent stops, its branch, notes and card stay (`test/server.test.js` "done"). Feedback on a done order becomes a follow-up (`test/server.test.js` "feedback on a done order"). A merged PR is Done (`test/merge.test.js`).
- **Gaps:** The intent still says "later", but Later is gone (`test/server.test.js` "later: is gone"). The text needs the patron's word.

### 5. Call and callback

*Before an agent starts, it says back what it will do and when it is done. You see it on the board, and can stop a wrong turn early.*

- **Rules:** Every cook's brief asks for `lpf callback` first. The callback is kept on the ticket and shown (`test/server.test.js` "call and callback").
- **Gaps:** Nothing checks that a cook called back before it reports done. The chef does not call back when it turns the patron's words into a ticket.

### 6. Cleaning as you go

*Each agent works in its own place and clears it when done. The kitchen closes what is left behind, so nothing piles up.*

- **Rules:** A ticket with a worktree works on `kitchen/<ticket>`, in a worktree of its own (`test/server.test.js` "the agent is told to read its brief"). On opening, the kitchen closes the herdr workspaces it left behind, and nothing else (`test/line.test.js`). A timer's run with nothing new goes straight to Done (`test/cli.test.js` "lpf done --quiet").
- **Gaps:** Worktrees are kept after Done (the cook's worktree skill makes and removes them), and nothing removes old ones. Nothing checks that an agent wrote only where it may.
