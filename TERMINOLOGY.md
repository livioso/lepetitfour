# Terminology

One concept, one word. Use these words in code comments, the board, the CLI, the briefs and the docs. When a word is listed under "Not", do not bring it back.

**The decision (6 Dec 2026): plain English inside.** The patron sees plain words on the board: Queued, Cooking, Ready, Done, and three statuses. The kitchen words (stove, tasting, served) stay as ids in the code and in the agents' briefs, where they do no harm. The nav is now plain English too (The pass, Kitchen, Chef, Settings). The French names are left only in the product's name, *Chef de cuisine* and *Mise en place*.

## People

| Word | Means | Not |
|---|---|---|
| **Patron** | The person who runs the kitchen and reviews the work. Briefs call them by `cfg.patron`, their name | user, owner, customer |
| **Chef** (Chef de cuisine) | The one standing agent the patron chats with: it writes tickets, answers questions, does research, keeps the timers | assistant, bot |
| **Cook** (line cook) | The agent that takes one ticket all the way | commis (its old name; `app.js` still maps it for old rows), worker, sub-agent |

## The work

| Word | Means | Not |
|---|---|---|
| **Ticket** | One piece of work, with an id like `order-3fa1c`. The board's button says *New order*, and the patron may say "order": it is the same thing (see Gaps) | task (the code's table is `tasks`: an id, not a word), job, issue |
| **Grade** | How fine it is cooked, so which model: **simple**, **classic**, **exquisite** | tier, size, model (the model is what a grade picks) |
| **Effort** | How hard a model thinks: **low** to **max**, set per grade and for the chef in Settings. Claude Code takes it as `--effort`; opencode takes none (a model's variant, `model#high`, is for `opencode run` only). Empty is the coding agent's default | thinking level, reasoning, variant (opencode's word) |
| **Ingredient** | One step a cook is told, a Markdown file in `~/.lepetitfour/kitchen/ingredients/` (Worktree, Draft PR, Research…). A ticket has none or several | recipe (removed), template, step |
| **Brief** | The file a cook or the chef reads first: what to do and how to report. Written by `src/briefs.js` | prompt, instructions |
| **Placeholder** | A `{word}` in an ingredient that the brief fills in: `{branch}` `{base}` `{from}` `{ticket}` `{worktree}` `{tasting}` | variable |
| **Callback** | The cook's two lines before it cooks: "I will … Done when …" (`lpf callback`) | plan, ack |
| **Report** | What the cook says when it is done: `lpf done`, and its card (`card.md` in the tasting folder) | summary, result |
| **Follow up** | A new ticket that builds on a done one (same branch, if it had one) | send back (removed), add to the order (removed), redo |
| **Round** | One pass of a cook over its ticket; a change asked for in review starts the next | iteration, attempt |
| **Restart** | The one button that gets a stuck cook going: tries again, carries on after a usage limit, or starts a new agent on the same branch | nudge, try again, start a new agent |
| **Timer** | Something the kitchen does at a set time: queue a ticket, or tell the chef something. Ids like `timer-3fa1c`. The code calls them schedules (`src/schedule.js`) | schedule (on the board), cron, routine, job |
| **Reminder** | A timer that has the chef remind the patron | alarm, notification |

## Where it is

| Word on the board | Id in the code | Means | Not |
|---|---|---|---|
| **Queued** | `tickets` | Waiting for a free cook, in the patron's order | backlog, rail (in the board), todo |
| **Cooking** | `stove` | A cook is on it | in progress, running, on the stove (in the board) |
| **Ready** | `tasting` | Done by the cook, waiting for the patron's review | tasting (in the board), review, kept warm |
| **Done** | `served` | The patron called it done, or its PR was merged | served (in the board), closed, trash, discarded (both folded into Done) |

## Status

Three, and only three (`public/app.js`, "Three words"):

| Word | Means | Not |
|---|---|---|
| **working** | Its cook is at it | idling, getting ready, waiting for a burner (those are reasons, not statuses) |
| **needs you** · *reason* | The patron must act: review, a prompt, a usage limit, could not start… The reason follows the dot | blocked, paused, stuck, snoozed |
| **done** | Nothing more to do | served, discarded |

## The board

| Word | Means | Not |
|---|---|---|
| **Board** | The web page `lpf serve` serves | dashboard, UI, app (except "install it as an app") |
| **The pass** | What needs the patron, first to last: the "needs you" filter of the kitchen | Le passe, inbox |
| **Kitchen** | Every ticket and timer, by where it is | La cuisine |
| **Mise en place** | The timers, at the top of the kitchen | Minuteurs, schedule |
| **Settings** | Agents at a time, the models and efforts per grade, the coding agent | Réglages, preferences |
| **Tasting card** | The cook's report, as the patron reads it (agents' word; the board shows it on the ticket) | |

## Gaps

Where the words in the repo still break this file:

- **Ticket and order** are two words for one thing: `lpf ticket` and the briefs say ticket; the board says *New order* and ids are `order-…`. Pick one.
- **Kitchen** means three things: the board's Kitchen view, the running server ("the kitchen is not open"), and the ingredients repository `~/.lepetitfour/kitchen`.
- **The landing page** (`docs/index.html`) still says *Le passe* and *La cuisine*.
- **Resume paused agents** is still in the sidebar (`public/index.html`), next to Restart, although 6 Dec decided on one Restart.
- Leftover names in code: the `.sendback` CSS class (it styles Follow up), the *Les réglages* comment in `public/style.css`, "discard" in a comment in `src/kitchen.js`.
