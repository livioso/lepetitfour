# Set up Le Petit Four

You are a coding agent, and your user wants Le Petit Four on this machine. Le Petit Four runs a few coding agents at once on one of their git repositories, each in a herdr pane, and shows them all on one board in the browser. Follow these steps in order. Check before you install: skip what is already there.

## Rules

- Ask before you install anything system-wide (Node, herdr, a coding agent, gh). Say what and how, then wait for a yes.
- Never use `sudo`. If a step seems to need it, stop and tell the user.
- Do not change the user's repository. Setting up only writes to `~/.lepetitfour`.
- Some steps are the user's to do (signing in, keeping herdr open). Tell them exactly what to run, then wait and check again.

## 1. Check the machine

Run `node --version`. It must be 22.13 or newer. If not, ask the user how they install Node (nvm, Homebrew, or https://nodejs.org) and help them.

Then install Le Petit Four, and let it check the rest:

```sh
npm install -g lepetitfour
lpf doctor
```

`lpf doctor` lists each thing the kitchen needs with ✓ or ✗, and for each ✗ the exact fix. Work through every ✗, then run `lpf doctor` again until nothing needed is missing. What it may ask for:

- **herdr**, the terminal the agents run in: `curl -fsSL https://releases.herdr.dev/app/install.sh | sh`. It must be running: the user runs `herdr` in a terminal and keeps it open. `herdr status server` says `status: running` when it is.
- **A coding agent:** Claude Code, signed in (`claude`, then `/login`), or opencode (`npm install -g opencode-ai`). One is enough.
- **GitHub CLI**, optional, for draft pull requests: `gh auth login`.

## 2. Choose the repository

Ask the user which git repository the kitchen should work on. Then set it up:

```sh
lpf init <path-to-the-repository>
```

It finds the base branch by itself; add `--base <branch>` to choose another. One kitchen works on one repository. For a folder of repositories: `lpf init <folder> --folder`.

## 3. Open the kitchen

The kitchen is a server that keeps running. It is best in a terminal the user can see. Ask the user to run this in a new terminal tab, or a herdr tab, and keep it open:

```sh
lpf
```

It checks again, opens the kitchen and opens the board at http://127.0.0.1:4242. If you must start it yourself, run it in the background so it outlives your session, and open the board:

```sh
nohup lpf serve > ~/.lepetitfour/serve.log 2>&1 &
lpf open
```

If port 4242 is taken, use another: `LPF_PORT=4243 lpf`.

## 4. Hand over

Check that it answers: `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4242/` prints `200`. Then tell the user, in a few lines:

- The board is at http://127.0.0.1:4242.
- To start: press `N` on the board to write an order, or ask the chef (Chef in the menu), who turns asks into orders.
- `?` on the board shows the keys. `lpf doctor` checks the machine again at any time.
