# Le Petit Four

Run a few coding agents at once and review their work. Built on [herdr](https://herdr.dev).

[Landing page](https://livioso.github.io/lepetitfour/) · [Principles](https://livioso.github.io/lepetitfour/principles.html)

<img src="docs/board.png" width="640" alt="The kitchen: timers, queued tickets, two agents at work, one ticket ready for review, and the done ones.">

## How it works

- **Kitchen:** every ticket and what its agent is doing: queued, cooking, ready for you, done.
- **The pass:** what waits on you. Each agent writes a short report with screenshots and proof; you call it done or follow up. Ask its agent for a change and it stays there, apart, with its report still open to read, until it reports again; then a line above the report says what changed.
- **Chef:** a chat with the chef de cuisine, an agent that turns your asks into tickets and keeps the timers.
- **Timers:** queue a ticket or remind you at set times.

Each ticket gets its own agent (Claude Code or opencode in a herdr pane), on its own branch and worktree. Three agents run at once by default (Settings); reviews that pile up hold the queue.

**Ingredients** say how a ticket is cooked, such as *Worktree*, *Draft PR* or *Research*. Each is a short Markdown file in `~/.lepetitfour/kitchen/ingredients/`. Edit them, add your own, or ask the chef.

## Run it

```sh
npm install -g lepetitfour
cd ~/Code/myrepo && lpf
```

Or let your coding agent do it: *Set up Le Petit Four for me: https://livioso.github.io/lepetitfour/install.md*

`lpf` checks what it needs (Node 22.13+, git, herdr, Claude Code or opencode; `gh` for PRs) and says how to get what is missing. Then it sets up the kitchen on the repository, opens it, and opens the board. `lpf doctor` runs the checks alone.

Once an hour the kitchen asks npm whether a newer version is out; the board then says so, and Settings how to get it. It never updates by itself. To stop asking, set `"updates": false` in `~/.lepetitfour/config.json` and restart.

Press `?` on the board for the keys.
