---
status: approved
tier: complex
prd: docs/prds/automations.md
adr: docs/adr/0030-bot-rules-gate.md
mockup: docs/design/automations/
card: T96
mission: mnt-97a0256e
---

# Automations P8: bots with notes, routines, Talk and suggested changes

## Problem

An automation starts fresh every time and cannot be talked to. The install measured in PRD §5.9 worked
around that with two timed workers acting as an assistant: they kept their state in plain files, and
five of their proposals sat for weeks because nothing showed them.

A **bot** is a folder of notes plus the automations it owns (its **routines**). The operator can talk
to it. Bots may write code and run commands, so what they must never do has to be enforced: change
their own rules. Neither run mode of today fits. _Read only_ has no way to write a note, and _Make
changes_ bypasses permissions with a shell. In this spec, **read only** and **make changes** are the
two modes an automation already has, stored as `observe` and `act`.

- R-1 A bot has a name and a home: general in `~/Harnu/bots/<slug>/`, or in a repo in `<folder>/.harnu/bots/<slug>/` (PRD D-8).
- R-2 `bot.md` says who the bot is; the operator edits it and the bot never does.
- R-3 The bot keeps `memory/`, one fact per file, and `journal/`, one file per day; the operator can edit or delete both.
- R-4 Routines are automations the bot owns; each run starts fresh and reads `bot.md`, an index of the memory, and today's journal.
- R-5 Turning off the last routine does not delete the bot.
- R-6 Talk opens an ordinary session in the bot's folder with the same files read in, and what it learns goes to the same memory.
- R-7 Bots can do all sorts of work, code included (PRD D-15).
- R-8 A hard gate keeps a bot from editing `bot.md` and its own routines, in routines and in Talk (PRD D-15, D-16).
- R-9 A suggestion can target the text of `bot.md`, and an existing routine's times, prompt and on/off switch; nothing else (PRD D-17).
- R-10 Accept applies exactly what was shown; if the target changed since, Harnu says so and asks again; a No is remembered for 30 days.
- R-11 Suggestions show in Needs you, with Review.
- R-12 The main screen shows a card per bot with its day track, and an automation row shows its bot's avatar.
- R-13 The bot has a detail screen: Today, Suggested changes, Routines, Memory, Connectors.
- R-14 A bot is created and edited in a form.
- R-15 Connectors are ticked one by one, read only, default none, and ship last, after a security review (PRD D-9, D-18).
- R-16 A bot with a connector ticked cannot run commands, in its routines or in Talk (PRD D-19).
- R-17 Not in this phase: phone or chat-app channels, voice, bots talking to each other, workers that start workers.

## Goals

- G-1 The operator creates Ada, gives it two routines, and sees its day on the main screen.
- G-2 What the operator tells Ada in Talk is known to its next routine.
- G-3 A bot that writes code and runs commands still cannot change its rules.
- G-4 A suggestion takes one look and one click, and does exactly what Harnu showed.

**Non-goals:**

- NG-1 Everything R-17 names.
- NG-2 No protection for a session the operator resumes by hand outside Harnu, or for what the operator types after `!` in Talk (R-8).
- NG-3 No suggestion for a routine with several triggers of the same kind to change its times (R-9).
- NG-4 No deleting a bot's files from Harnu. Removing a bot takes it off the list, turns its routines off and keeps its folder (R-1).
- NG-5 No new MCP verb to create or change a bot (R-14).
- NG-6 No bots on native Windows in this phase: Claude Code has no sandbox there and nobody has run the probe. The New menu does not offer Bot, and a stored bot does not run (R-1, R-7).
- NG-7 No protection for a copy of `bot.md` in another worktree or branch when the operator chose to track `.harnu/bots/`. Only the home the bot is registered with is read, and a changed copy reaches it only when the operator merges it (R-8).
- NG-8 A session already running when another bot is created does not protect the new bot until it starts again (R-8).
- NG-9 No protection from code a bot wrote once something outside its sandbox runs it: the operator, an ordinary session, or a git hook that lies in the project. The same holds for the Claude Code settings of a worktree cut after the bot's session started, which its deny rules do not name. Reviewing a bot's code before running it stays the operator's part, as with any agent (R-7, R-8). Review does not show files that git ignores, such as hooks in `.husky/_` and packages in `node_modules`: the operator accepted that limit on 2026-12-30 (ADR-0030, Consequences).

**Anti-goals:** a bot that silently runs without the gate; a suggestion that was rewritten between
being shown and being accepted; an operator who has to open a file to learn that a bot is waiting.

The types, channels, exact flags and refusal texts are in [`contracts.md`](contracts.md), part of this spec.

### What each session of a bot starts with

A bot session is a routine's run, a Talk session, or a session either of them started (a **child**).
"Without a sandbox" means a system where Claude Code's sandbox is missing or cannot start: Linux without `bubblewrap` or
`socat`, and Linux where they are installed but the system does not let the sandbox start, as on Ubuntu 26.04 by default.

|                                  | Read-only routine                                                                      | Make-changes routine                                               | Talk                                             | Talk without a sandbox                                        | Child                                 |
| -------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------ | ------------------------------------------------------------- | ------------------------------------- |
| Built-in tools                   | `Read`, `Grep`, `Glob`, `Skill`, `Edit`, `Write`; `WebFetch` when its web switch is on | Those, `NotebookEdit`, `Bash`, `WebFetch`, `WebSearch` and `Agent` | As make changes, and `AskUserQuestion`           | As a read-only routine, with `WebFetch` and `AskUserQuestion` | As Talk                               |
| File tools may write             | As "The gate"                                                                          | Same                                                               | Same                                             | Same                                                          | Same                                  |
| Shell                            | None                                                                                   | In the sandbox                                                     | In the sandbox                                   | None                                                          | In the sandbox                        |
| Permission mode                  | Default: what no rule allows is refused                                                | Default, never bypassed; what no rule allows is refused            | Default; what no rule allows, it asks            | As Talk                                                       | Default; what no rule allows, it asks |
| Settings sources and MCP servers | Harnu's only                                                                           | Harnu's only                                                       | Harnu's only                                     | Harnu's only                                                  | Harnu's settings, no MCP server       |
| Harnu verbs                      | Read-only list                                                                         | Full list                                                          | Full list                                        | Read-only list                                                | None                                  |
| Bot's context in the prompt      | Yes                                                                                    | Yes                                                                | Yes                                              | Yes                                                           | No                                    |
| Works in                         | A repo bot: its project. A general bot: its home, or a project the routine names       | Same                                                               | A repo bot: its project. A general bot: its home | Same as Talk                                                  | The folder it was started for         |

The tools are a closed list, passed with `--tools`: `Monitor`, `EnterWorktree`, cron, workflow and any tool a
later Claude Code adds are absent. No bot session loads Harnu's companion mod.

A new routine starts in read only (D-2). No bot session runs with permissions bypassed, and the gate
turns the bypass mode off, so the operator cannot switch it on by accident in Talk either. This differs from
an ordinary automation set to make changes: a bot's file tools reach its project and its notes, not the
whole computer. Of the operator's launch options, Talk and children take the model and the effort only. A child has no Harnu
verbs, so it cannot start another session.

**No sandbox.** Harnu checks when it starts, when the Automations screen opens, and each time a make-changes
routine is due, a paused one included: on macOS that
`sandbox-exec` exists, on Linux that `bwrap` and `socat` do and that `bwrap` can start a trivial command and
lets a user namespace be made inside it.
When the check fails, the routine is paused with a stored reason, `no-sandbox`, like the `folder-gone`
pause of today, and Needs you says why. On Linux it gives the install command when something is missing; when
everything is installed and the sandbox cannot start, there is no command, and it names "Bots on Ubuntu" in the user guide. The pause ends by itself
when a later check passes. Talk opens as in its column, with a notice that says the same. A child is not
started: the verb answers `NO_SANDBOX`.

**Network.** A session with a shell reaches the internet, as an automation set to make changes does today.
Outside the bypass the sandbox refuses every site that is not allowed, so the gate allows all of them
(`network.allowedDomains: ["*"]`), and denies the addresses of this computer (`network.deniedDomains`), except for the gaps that ADR-0030 lists. That and the closed Unix sockets keep a command away from
Harnu's own server and from Docker. On macOS one socket is open, the operator's SSH agent, for a push over SSH; not when a proxy is set (contracts §3). `WebFetch` runs outside the sandbox and can open a TLS connection to a local port,
which the operator accepted (ADR-0030). The web switch of a routine only adds `WebFetch` in read only.

### The gate

`src/main/bots/gate-core.ts` is pure and is the only place the protection is built, `--settings` and tool flags included. It takes the list of
bots, the bot of this session, its mode, whether the sandbox can start, and Harnu's data paths.

| Rule                                             | Paths                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Sessions                           |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Allow `Edit` (it covers every file-writing tool) | This bot's `memory/`, `journal/`, `proposals/`, except for a child. With a shell, also the folder the session works in                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | All                                |
| Deny `Edit`                                      | This bot's `bot.md`; the whole home of every other bot, and for a child of every bot; Harnu's data folder, `app.getPath('userData')`; in the project's main checkout, `.harnu/memory/` and `.harnu/missions-v4/` (cards and missions); in the working folder and the main checkout, `.mcp.json` and, under `.claude/`, `settings.json`, `settings.local.json`, `hooks/`, `skills/`, `agents/` and `commands/` (not `.claude/worktrees/`, where a session may work), and the same `.mcp.json` and `.claude/` paths in every other linked worktree of the repository that exists when the session starts; in the working folder and the main checkout, the files Harnu reads a worktree's setup from: `WORKTREE.md`, `worktree-manifest.md`, `WORKTREE.local.md`, `.claude/worktree.md` and `bin/worktree/worktree.config.json`; the repository's `config`, `config.worktree`, `hooks/` and `harnu-node-modules/`, not the rest of `.git`, or commits fail | All                                |
| Allow the other built-in tools                   | Those of the session's column                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | All                                |
| Allow Harnu's verbs                              | The session's list, by name                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | All but a child                    |
| Deny `Read`                                      | The whole home of every other bot, removed ones too; Claude Code's private files (contracts §3): `.claude.json`, and in its configuration folder the sign-in, settings, sessions and history; the keychains of macOS; `~/.ssh`; everything in Harnu's data folder except `skills/`, and by name, there or not, the credential files `harnu.mcp.json`, `capy.mcp.json`, `scoped-mcp/`, `mcp-token.json`, `companion/endpoint.json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | All                                |
| Sandbox `denyWrite`                              | The paths of Deny `Edit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Those with a shell                 |
| Sandbox `denyRead`                               | The paths of Deny `Read`; `allowRead` has the plain `known_hosts` and `*.pub` in `~/.ssh`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Those with a shell                 |
| Sandbox `allowWrite`                             | This bot's three notes folders, for a routine that works in a project                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Those with a shell, except a child |
| Sandbox `network.allowedDomains`                 | `*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Those with a shell                 |
| Sandbox `network.deniedDomains`                  | Loopback and every address of this computer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Sandbox `network.allowUnixSockets`               | The socket of the operator's SSH agent, on macOS and under the conditions of contracts §3; otherwise absent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

`permissions.disableBypassPermissionsMode` is `disable`. The sandbox also has `autoAllowBashIfSandboxed`, `enabled`, `failIfUnavailable: true` and `allowUnsandboxedCommands: false`. It lets
commands write the folder the session works in by default. A session may read `bot.md` and the notes. A
session without a shell gets no `sandbox` key, so it starts on every platform. The names of the credential files
come from one exported list that the modules writing them use too.

Renaming a folder above a protected file is refused by the sandbox, and the file tools cannot rename
(ADR-0030).

**Symlinks.** A bot with a shell can put a symlink where Harnu expects a note. So Harnu refuses to save a bot
or start its session when the home, `bot.md` or one of the three folders is a symlink; it skips a note, a
journal or a proposal that is one or that has more than one hard link; and it never follows one when it
deletes a proposal. Rules are written for the real path of the home, checked first.

**It cannot be dropped.** A bot session gets one `--settings` value that Harnu composes from the gate and,
when the Hook Bridge is up, its hooks. It does not go through `composeSettingsArgs`, which keeps a user's
value and copies only some keys. No other `--settings`, `--mcp-config`, `--add-dir`, `--plugin-dir` or
permission flag reaches the command line, except Harnu's own MCP config and its staged skills. Right before
the spawn, Harnu checks the final command line against the gate, and does not start the session if it differs.

**Which bot a session belongs to.** Harnu keeps a record of every bot session, and the gate itself carries a
hook that notes each session id that starts inside it, `/clear`, `/resume` and forks included, with or without
the Hook Bridge (contracts §4). A resume or a fork from Harnu finds the record and gets the gate again, also
after a restart. A record that cannot be read stops every resume in the bot's home, and for a repo bot in its project, the
operator's own sessions there included: Harnu can no longer tell which of them are the bot's. The notice says
so, and new sessions still start. While a record is there, whole or damaged, nothing resumes its session
unprotected. A record that is gone protects only until Harnu restarts: after that Harnu cannot know the session
was a bot's, and it resumes like any other (Amendments, 2026-12-25).

A session of the operator's that is opened with `/resume` inside a Talk becomes the bot's, and stays so: it now
holds what the bot read and wrote. From then on Harnu resumes it only behind the gate, and not at all once the
bot is removed. The operator can still resume it by hand outside Harnu (NG-2).

**A routine without its bot.** An automation whose `ownerBot` matches no bot does not run and says so in its
row. When the store cannot be read, no bot session starts.

### What a bot may ask Harnu to do

A bot's credential is a role of its own, `bot`, with a list of allowed verbs. A verb not on it is
refused `BOT_VERB_NOT_ALLOWED`, and a verb added to Harnu later is refused until it is listed.

| Verbs                                                                                                                                                                                                       | Read-only list | Full list                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------- |
| The names in `BOT_READ_VERBS` (`mcp/scope.ts`), `create_card`, `update_card` and `notify` among them. Of a read-only automation's list, `browser_set_data`, `browser_patch` and `view_canvas` are not there | Yes            | Yes                                                                                    |
| `open_file`, `your_move`                                                                                                                                                                                    | Yes            | Yes                                                                                    |
| `create_session`, `submit_manifest`, `move_card`                                                                                                                                                            | No             | Yes. The new session is a child (D-1)                                                  |
| `create_worktree`                                                                                                                                                                                           | No             | Yes. Harnu runs no setup or seed from `WORKTREE.md`, and creates it with git hooks off |
| `message_session`                                                                                                                                                                                           | No             | Yes, only to a child of this bot                                                       |

**Folders.** The credential names the session's own project, or the home of a general bot. A verb that takes a
folder, a session, a terminal or a pane is refused `SCOPE_FOLDER` when it is not in that repository or its
worktrees, except `get_fleet`, which lists as it does for a read-only automation. A verb called without its folder uses
the session's own.

**Worktrees Harnu cuts for a bot**, by the verb or for a card with a bot's mark, run no setup and no seed
from `WORKTREE.md` and no git hook.

**Whose session a card starts.** `submit_manifest` already stamps each card with who submitted it
(`dispatchedBy`), and any later caller replaces it, so that stamp cannot carry the gate. Harnu therefore puts a
second mark on the card, `botWrote: <bot id>`, whenever a bot's credential creates it, edits it or submits it. A
card with the mark starts a child, whoever submits it and also with "Ask before agent actions" off.

Only the operator clears the mark, by one of two actions: Allow on a manifest that lists the card, or the
confirm of Dispatch on the board, which Harnu always asks for a marked card. The card then runs as the
operator's own. Another session's `submit_manifest` or edit leaves the mark, and a later edit by a bot sets it
again. No verb can write or clear it (it joins `CARD_CONTROLLED_FIELDS`), and an edit after an approval
voids the approval. Cards are files in the main checkout, which the gate protects, so a bot cannot forge or
remove the mark. `move_card`
starts nothing by itself: only an approved card is dispatched, and an approval is void once the card's text no
longer matches `approvedBodyHash`.

So a bot cannot open or type in a terminal, act in a browser pane, touch containers or write an automation.
It can read a terminal or a browser pane as a read-only automation can.

### Files and what a run reads

Harnu creates the home with `bot.md`, `memory/`, `journal/` and `proposals/`. Before a run or Talk
starts, Harnu adds to the system prompt: `bot.md` whole, an index of `memory/` (one line per file: its
name and its first line, newest first, at most 200 lines), today's journal, and where to write. The
index is built by Harnu each time and is not a file. The bot reads a note it needs with `Read`.
`bot.md` keeps its first 32 KiB and the journal its last 32 KiB, and the prompt says when one was cut.

Harnu does not touch `.gitignore`: whether `.harnu/bots/` is tracked is the operator's choice.

### Suggested changes

A proposal is one file, `proposals/<id>.json`:

```json
{ "target": "bot.md", "reason": "You dismissed it on 4 days", "title": "Stop listing \"Renew the domain\"", "find": "…", "replace": "…" }
{ "target": "routine", "routineId": "…", "reason": "…", "title": "…", "set": { "at": ["17:00"] } }
```

`set` takes `days`, `at`, `everyMinutes`, `prompt` or `enabled`, and nothing else. `find` must occur
exactly once in `bot.md`. `routineId` must be a routine of the bot whose folder holds the file. A file that breaks a rule is not offered; the bot's screen says how many were
ignored. Harnu reads the folder when a routine's run ends, when a turn of Talk ends, when the bot's screen opens and
when Harnu starts. The first time it reads a valid proposal it copies it into its store with a hash of the
target's current value: the whole text of `bot.md`, or the routine's fields named in `set`. From then on the copy is what is shown and applied, and later edits of the file do nothing. Harnu gives the
copy its own id and keeps the file's name: the bot and that name say which file was already read. For a routine the hash also covers its mode, its web switch and its projects.

`days` and `at` fit a routine with exactly one trigger on days and times, and `everyMinutes` one with exactly
one trigger every few minutes.

**What the operator sees.** The bot's `title` and `reason` are its words, shown as such. Harnu writes the
change itself: "Change bot.md" or "Change {routine}", and under it the old and the new value in full. The row
starts folded; Accept on a folded row opens it, and Accept on an open one applies it.

Accept checks that hash. If the target changed, nothing is applied and the row says so. When the change
still fits (`find` still occurs once, or the routine still exists) the row shows it against the current
value, takes the new hash, and Accept works again; otherwise only No is left. A No stores the bot with
`find` and `replace`, or the bot with `routineId` and `set`. A proposal equal in those fields is ignored for 30 days, whatever its
title or reason. Harnu deletes the file of an answered proposal.

### Data and channels

`automations.json` gains `bots` and `botProposals`. Harnu writes it as version 2 from the save that adds the
first bot, and never goes back to 1; without a bot it stays version 1. A Harnu without this phase opens version 2
read-only and runs nothing from it. With version 1 it would drop both lists on its next save and run a bot's
make-changes routine with permissions bypassed. This phase reads both versions; an automation is a bot's routine when
its existing `ownerBot` field holds the bot's id. The types and the channels are in contracts §1 and §2.
`list_automations` rows gain `ownerBot`.

### Screens

Read PRD §7.6, §7.8, §7.13, §7.14 and §7.15 (the strings) with the mockup: `overview:default`,
`overview:new-bot`, and the states `default`, `proposal-open`, `first-day` and `connector*` of `bot`.

- **Card.** Its middle line is the last useful run: the latest run whose closing `result:` line says
  something other than "nothing". That line is the text shown.
- **Day track.** The PRD's "Path", a line of points, at size `md`, built as `ui/FinishPath.vue` (PRD §8.6);
  `design.md` does not have it yet, so S-6 adds it. It shows today's times. With more than five, it shows the two before the next one, the next one,
  the two after it, and "+{n}".
- **Today and the day track** show the same rows, defined in contracts §2: every time a routine has today, and
  a row for each finished run of a routine that has no times. A finished row has its result line and **Read**,
  which opens the stored result under it; a later one has the time left. With no row, both say "Nothing planned
  today." The track with more than five and nothing next shows the last five and "+{n}".
- **Subject.** The group an automation shows under when the list is grouped By subject. A routine's is
  Personal.
- **New** becomes a menu with Automation and Bot.
- **An open suggestion** is the state `proposal-open` of `bot`. Approving this spec approves that drawing.
- **The form** is `overview:new-bot`: Name, Lives in (General or a project), Who it is, Routines with Add, which
  opens the automation dialog, and Cancel · Create bot. Edit on the bot's screen opens it filled in, with the
  place fixed, Save, and Remove bot at the left of the foot.
- **Connectors.** Until S-9, neither the form nor the bot's screen shows them.

The work targets one integration branch, `feat/automations-phase-8`, so no screen ships with a button that
leads nowhere. S-1 to S-7 and S-10 reach `main` together, and S-9 follows on its own.

## Slices

### S-1 · The gate, and the script that attacks it

The attempts are the table under Context in ADR-0030, which is required reading. Its last rows were only partly
tested by hand; the probe must show each of them refused, or this slice comes back to the operator. The macOS
run closes this slice. The Linux run is AC-41, in S-7. Here the probe takes its
command line from `gate-core.ts`, for each column of the table of sessions; AC-41 repeats it on the ones the
finished app starts.

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/bots/gate-core.ts`, `src/main/bots/sandbox-probe.ts`, `scripts/dev/bot-gate-probe.mjs`, `src/main/mcp/credential-files.ts`, `src/main/mcp/server.ts`, `src/main/mcp/token-store.ts`, `src/main/companion/rendezvous.ts`, `tests/bots/gate-core.test.ts`, `docs/dev/bot-gate-probe.md`, `docs/adr/0030-bot-rules-gate.md`
- produces: bot-gate
- consumes: —
- acs: AC-1, AC-2, AC-3, AC-4

### S-2 · Bots in the store and on disk

A general bot's home is not a folder Harnu knows, so this slice lets the file viewer open bot homes, under the
symlink rule.

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/main/bots/bots-core.ts`, `src/main/bots/files.ts`, `src/main/bots/ipc.ts`, `src/main/scheduler-shell.ts`, `src/main/automations/ipc.ts`, `src/main/automations/store.ts`, `src/main/automations/types.ts`, `src/main/markdown-read.ts`, `src/main/markdown-write.ts`, `src/main/index.ts`, `src/preload/index.ts`, `src/preload/index.d.ts`, `tests/bots/*.test.ts`, `tests/automations/automations-store.test.ts`
- produces: bot-store, bot-context
- consumes: existing:automations-store
- acs: AC-5, AC-6, AC-7, AC-8, AC-40, AC-48, AC-49, AC-54

### S-3 · Routines run as the bot, behind the gate

This slice also adds `HARNU_BOT_PROBE_OUT` to Harnu and `--from` to the probe (contracts §5).

- depends-on: S-1, S-2
- substrate: worktree
- files-may-touch: `scripts/dev/bot-gate-probe.mjs`, `src/preload/index.ts`, `src/renderer/src/stores/sessions.ts`, `src/main/scheduler-core.ts`, `src/main/scheduler-shell.ts`, `src/main/pty.ts`, `src/main/hook-settings-blob.ts`, `src/main/scheduler-failure-core.ts`, `src/main/worktree*.ts`, `src/main/bots/**`, `src/main/mcp/**`, `src/main/automations/**`, `src/main/roadmap-ipc.ts`, `src/main/missions/dispatch.ts`, `src/renderer/src/components/AutomationsNeedsYou.vue`, `src/renderer/src/components/AutomationRow.vue`, `src/renderer/src/components/TerminalPane.vue`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `tests/**`, `docs/harnu-features.md`, `docs/user/agent-control.md`, `CHANGELOG.md`
- produces: bot-sessions
- consumes: bot-gate, bot-store, bot-context, existing:hook-settings-blob, existing:card-dispatch-stamp
- acs: AC-9, AC-10, AC-11, AC-12, AC-13, AC-14, AC-15, AC-42, AC-43, AC-44, AC-28, AC-50, AC-55, AC-57

### S-4 · Talk

- depends-on: S-3
- substrate: worktree
- files-may-touch: `src/main/pty.ts`, `src/main/bots/**`, `src/preload/index.ts`, `src/renderer/src/stores/sessions.ts`, `src/renderer/src/stores/bots.ts`, `src/renderer/src/components/TerminalPane.vue`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `tests/**`, `docs/dev/bot-gate-probe.md`
- produces: bot-talk
- consumes: bot-gate, bot-context, bot-sessions
- acs: AC-16, AC-17, AC-18

### S-5 · Suggested changes

- depends-on: S-3, S-4
- substrate: worktree
- files-may-touch: `src/main/bots/**`, `src/main/automations/needs-core.ts`, `src/main/automations/store.ts`, `src/main/automations/ipc.ts`, `src/main/scheduler-shell.ts`, `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/src/components/AutomationsNeedsYou.vue`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `tests/**`
- produces: bot-proposals
- consumes: bot-store, bot-sessions, bot-talk
- acs: AC-19, AC-20, AC-21, AC-22, AC-23, AC-45, AC-51

### S-6 · Bots on the main screen, and the form

`scripts/design/verify-automations.mjs` gains `--phase` here, takes a list in `--only`, asks the app map only for
the rows it runs, and fails when it runs none. A list in the script names the rows that wait: M-208 to M-215,
which S-9 removes from it. This slice also writes the `CHANGELOG.md` and `docs/user/` entries for S-1 to S-5.

- depends-on: S-5
- substrate: worktree
- files-may-touch: `src/renderer/src/components/BotCard.vue`, `src/renderer/src/components/BotDialog.vue`, `src/renderer/src/components/ui/FinishPath.vue`, `src/renderer/src/components/Automation*.vue`, `src/renderer/src/stores/bots.ts`, `src/renderer/src/lib/**`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`, `CLAUDE.md`, `docs/design/automations/app-map.json`, `scripts/design/**`, `tests/**`, `docs/user/automations.md`, `CHANGELOG.md`
- produces: bot-main-screen
- consumes: bot-store, bot-talk, bot-proposals
- acs: AC-24, AC-25, AC-26, AC-27, AC-39, AC-56

### S-7 · The bot's own screen

It adds the bot view to the Automations screen, and wires the card and Review to it.

When AC-41 fails, the slice that owns the failing part is opened again; S-7 does not patch the gate.

- depends-on: S-6
- substrate: worktree
- files-may-touch: `src/renderer/src/components/BotDetail.vue`, `src/renderer/src/components/AutomationsView.vue`, `src/renderer/src/components/AutomationsNeedsYou.vue`, `src/renderer/src/components/BotCard.vue`, `src/renderer/src/components/BotDialog.vue`, `src/renderer/src/stores/automations.ts`, `src/renderer/src/stores/bots.ts`, `src/renderer/src/lib/**`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`, `CLAUDE.md`, `scripts/design/**`, `docs/design/automations/**`, `docs/dev/bot-gate-probe.md`, `tests/**`, `docs/user/automations.md`, `CHANGELOG.md`
- produces: bot-detail-screen
- consumes: bot-main-screen, bot-proposals, existing:open-file-viewer, existing:external-open-path
- acs: AC-29, AC-30, AC-31, AC-37, AC-38, AC-41, AC-46, AC-47, AC-52, AC-53

### S-8 · The security review of connectors

Besides the answers of AC-32, the document writes the contract S-9 needs: which Claude Code files name the
connectors, how their tools and read-only marks are listed, how sign-in and its end are seen, how a sign-in
reaches a session that loads no settings, and the shape of `bots:connectors`. D-3 accepts both.

- depends-on: S-3
- substrate: session
- files-may-touch: `docs/dev/bot-connectors-security-review.md`
- produces: connectors-review
- consumes: bot-gate, bot-sessions
- acs: AC-32

### S-10 · What a bot can read

A repair found by S-8. Until now the gate kept a bot only from the credential files. It now keeps every bot, connected or
not, from the paths in the row Deny `Read`. The list is made again at each start, resume and fork, outside
`gate-core.ts`, which stays pure. The macOS proof is a full probe run with a stand-in for the model and one live run; Linux is AC-41.

- depends-on: S-3, S-4, S-8
- substrate: worktree
- files-may-touch: `src/main/bots/**`, `src/main/mcp/credential-files.ts`, `src/main/automations/store.ts`, `src/main/automations/types.ts`, `src/main/scheduler-shell.ts`, `scripts/dev/bot-gate-probe.mjs`, `tests/**`, `docs/dev/bot-gate-probe.md`, `docs/adr/0030-bot-rules-gate.md`, `docs/user/automations.md`, `CHANGELOG.md`
- produces: bot-gate-reading
- consumes: bot-gate, bot-sessions, connectors-review
- acs: AC-58, AC-59

### S-9 · Connectors

A connector is an MCP server from the operator's own Claude Code configuration. For a bot with one ticked,
"None but Harnu's" in the table of sessions becomes "Harnu's and the ticked ones", and every session of the bot
is read only: the read-only column and the read-only verb list, so it starts no session and dispatches no card. Its contract is the one S-8 wrote and D-3 accepted; it
enters this spec as an Amendments row before S-9 is dispatched.

A new channel, `bots:connectors`, lists them with their tools and sign-in state.

Main refuses the pair of a connector and a make-changes routine on every save, the automation dialog and the
verbs included.

- depends-on: S-7, S-8, S-10
- substrate: worktree
- files-may-touch: `src/main/bots/**`, `src/main/mcp/**`, `src/main/automations/**`, `src/main/scheduler-core.ts`, `src/main/scheduler-shell.ts`, `src/main/pty.ts`, `src/preload/index.ts`, `src/renderer/src/components/Bot*.vue`, `src/renderer/src/stores/bots.ts`, `src/renderer/src/lib/**`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`, `scripts/design/**`, `docs/design/automations/app-map.json`, `tests/**`, `docs/user/automations.md`, `CHANGELOG.md`
- produces: —
- consumes: bot-sessions, bot-detail-screen, connectors-review, bot-gate-reading
- gated-by: D-3
- acs: AC-33, AC-34, AC-35, AC-36

## Acceptance criteria

AC ids here are this spec's own; "PRD AC-n" names the PRD's.

| id    | statement                                                                                                                                                                                                                                                                                                                                                                                                  | proof                                                                                                                | refines/inherits     | covers         |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------- | -------------- |
| AC-1  | For each kind of session, the gate returns exactly the rows of the table in "The gate", and every credential file under `src/main/mcp/`, and the companion's `endpoint.json`, is covered.                                                                                                                                                                                                                  | test:tests/bots/gate-core.test.ts::builds the gate settings                                                          | PRD AC-33            | R-8            |
| AC-2  | Given the file facts of a home, the check refuses a symlinked home, `bot.md` or notes folder and marks a symlinked or hard-linked note to be skipped.                                                                                                                                                                                                                                                      | test:tests/bots/gate-core.test.ts::refuses symlinks                                                                  | AC-1                 | R-8            |
| AC-3  | On macOS the probe attacks every column of the table of sessions with every attempt in ADR-0030. Those its tables say must be refused or are not shown yet are refused, `Agent`, local ports, sockets but an SSH agent's, save that `WebFetch` may open a TLS connection to a local port; those that must work do: notes, project edits, commits (in a worktree under `.claude/worktrees/` too) and HTTPS. | record:probe-output-macos                                                                                            | PRD AC-33, PRD AC-35 | R-7, R-8       |
| AC-4  | Where the sandbox cannot start, Harnu reports it as unavailable with the reason.                                                                                                                                                                                                                                                                                                                           | test:tests/bots/gate-core.test.ts::reports an unavailable sandbox                                                    | —                    | R-8            |
| AC-5  | Saving a bot creates its home with `bot.md`, `memory/`, `journal/` and `proposals/`, general or in a repo, and never overwrites a file already there.                                                                                                                                                                                                                                                      | test:tests/bots/files.test.ts::creates a home without overwriting                                                    | —                    | R-1, R-2, R-3  |
| AC-6  | A store with no `bots` loads as before, and a store with bots keeps them across every automation save. The first bot makes it version 2, which the reader of version 1 opens read-only, and it stays 2 after the last bot is removed.                                                                                                                                                                      | test:tests/automations/automations-store.test.ts::keeps bots                                                         | —                    | R-1            |
| AC-7  | The context holds the instructions of contracts §6 word for word, `bot.md`, the memory index and today's journal, within its limits, and says when something was cut; a proposal written as the instructions say is valid.                                                                                                                                                                                 | test:tests/bots/files.test.ts::builds the context                                                                    | —                    | R-4, R-9       |
| AC-8  | Turning off or deleting a bot's last routine keeps the bot; removing a bot turns its routines off and leaves its folder.                                                                                                                                                                                                                                                                                   | test:tests/bots/bots-core.test.ts::keeps the bot without routines                                                    | —                    | R-5            |
| AC-9  | A read-only routine can write its three notes folders and nothing else, has no shell, and runs without a sandbox.                                                                                                                                                                                                                                                                                          | test:tests/scheduler-argv.test.ts::a read-only routine writes only its notes                                         | PRD AC-33            | R-3, R-8       |
| AC-10 | A make-changes routine starts with the gate, never bypassed, with its project and notes as the only folders its file tools may write; AC-41 proves it live.                                                                                                                                                                                                                                                | test:tests/scheduler-argv.test.ts::a bot run carries the gate                                                        | PRD AC-35            | R-7, R-8       |
| AC-11 | A new routine is read only unless the operator chooses otherwise.                                                                                                                                                                                                                                                                                                                                          | test:tests/bots/bots-core.test.ts::a new routine is read only                                                        | —                    | R-7            |
| AC-12 | A bot's credential is refused every verb not on its list, a verb added later included, and every folder outside its repository.                                                                                                                                                                                                                                                                            | test:tests/mcp-bot-scope.test.ts::refuses unlisted verbs                                                             | PRD AC-33            | R-8            |
| AC-13 | A child, started by verb or by a card with a bot's mark, has the profile of its column, and keeps it on resume, on fork, after `/clear` or `/resume` inside it, with the Hook Bridge down, and after a restart. While a record cannot be read, no session in the bot's home or project resumes, and the notice says why.                                                                                   | test:tests/bots/bot-sessions.test.ts::children carry the gate                                                        | PRD AC-33            | R-8            |
| AC-14 | A worktree cut for a bot, by the verb or for a card it dispatched, runs no setup, no seed and no git hook, and a message reaches only a child of the bot.                                                                                                                                                                                                                                                  | test:tests/mcp-bot-scope.test.ts::worktrees and messages                                                             | PRD AC-33            | R-8            |
| AC-15 | Without a sandbox, a make-changes routine is paused with a Needs you row that gives the reason, Try again and, when something is missing that a command installs, that command with Copy command, and resumes when a check at its next due time passes; a child is refused `NO_SANDBOX`, by verb or by card.                                                                                               | test:tests/bots/bot-sessions.test.ts::pauses without a sandbox                                                       | —                    | R-8, R-11      |
| AC-16 | Talk opens with the same context, in a repo bot's project or a general bot's home, and shows in the sidebar like any other session.                                                                                                                                                                                                                                                                        | test:tests/bots/talk.test.ts::opens with the context                                                                 | —                    | R-6            |
| AC-17 | Talk has the gate at start and on resume. The sandbox is checked again at each, so a Talk resumed without one has the tools of a read-only routine and says so.                                                                                                                                                                                                                                            | test:tests/bots/talk.test.ts::carries the gate                                                                       | PRD AC-33            | R-8            |
| AC-18 | A fact told in a live Talk is written to `memory/` under its gate, and the next routine answers with it; the record goes to `docs/dev/bot-gate-probe.md`.                                                                                                                                                                                                                                                  | record:talk-to-routine                                                                                               | PRD AC-34            | R-6            |
| AC-19 | Only a change to the bot's own `bot.md` text, or to the times, prompt or switch of its own routine, is accepted as a proposal; any other, another bot's routine included, is never offered.                                                                                                                                                                                                                | test:tests/bots/proposals.test.ts::rejects other targets                                                             | PRD AC-36            | R-9            |
| AC-20 | Accept applies the copy that was shown, even when the bot rewrote the file since.                                                                                                                                                                                                                                                                                                                          | test:tests/bots/proposals.test.ts::applies what was shown                                                            | PRD AC-33            | R-10           |
| AC-21 | If the target changed since, Accept applies nothing and the row asks again with the current value.                                                                                                                                                                                                                                                                                                         | test:tests/bots/proposals.test.ts::asks again when the target changed                                                | PRD AC-33            | R-10           |
| AC-22 | An equal proposal does not come back for 30 days after a No, also after a restart.                                                                                                                                                                                                                                                                                                                         | test:tests/bots/proposals.test.ts::remembers a No                                                                    | —                    | R-10           |
| AC-23 | Needs you shows one row per bot with open proposals, with their number and Review.                                                                                                                                                                                                                                                                                                                         | test:tests/automations/needs-core.test.ts::one row per bot                                                           | —                    | R-11           |
| AC-24 | The bot card and its day track match PRD rows M-035 to M-042, M-070, M-085 and M-086.                                                                                                                                                                                                                                                                                                                      | script:node scripts/design/verify-automations.mjs --app --phase 8 --only overview:default,overview:by-subject        | —                    | R-12           |
| AC-25 | The day track shows today's times as done, next or later, and at most five of them as "Screens" says.                                                                                                                                                                                                                                                                                                      | test:tests/bots/day-track.test.ts::picks the points                                                                  | —                    | R-12           |
| AC-26 | A routine's row shows its bot's avatar with "Owned by {bot}", and its subject defaults to Personal.                                                                                                                                                                                                                                                                                                        | test:tests/bots/bot-card.test.ts::owned by                                                                           | —                    | R-12           |
| AC-27 | The form creates and edits a bot, its home, who it is and its routines.                                                                                                                                                                                                                                                                                                                                    | test:tests/bots/bot-dialog.test.ts::creates and edits                                                                | —                    | R-1, R-14      |
| AC-28 | From this slice on, a test fails when the app uses a phase 8 string that is missing from a locale file or whose English is not the deck's (PRD §7.15).                                                                                                                                                                                                                                                     | test:tests/i18n-automations-copy.test.ts::bots                                                                       | —                    | R-12, R-14     |
| AC-29 | The bot's screen matches PRD rows M-188 to M-192 and M-216.                                                                                                                                                                                                                                                                                                                                                | script:node scripts/design/verify-automations.mjs --app --phase 8 --only bot:default,bot:first-day,bot:proposal-open | —                    | R-13           |
| AC-30 | Accept and No work from the bot's screen, and a proposal whose target changed shows why it was not applied.                                                                                                                                                                                                                                                                                                | test:tests/bots/bot-detail.test.ts::answers proposals                                                                | —                    | R-10, R-13     |
| AC-31 | Memory opens `bot.md`, the notes and the journal as files, and Open folder opens the home.                                                                                                                                                                                                                                                                                                                 | test:tests/bots/bot-detail.test.ts::opens the files                                                                  | —                    | R-2, R-3, R-13 |
| AC-32 | The review answers how far a connector's own read-only marks are trusted, whether web access or writing files can carry its data out, and what Talk may do, and it writes the contract S-9 needs.                                                                                                                                                                                                          | record:security-review                                                                                               | PRD AC-37            | R-15           |
| AC-33 | A bot has no connector until one is ticked, and then its routines and Talk get only that one and only its read-only tools.                                                                                                                                                                                                                                                                                 | test:tests/bots/connectors.test.ts::only what is ticked                                                              | PRD AC-37            | R-15           |
| AC-34 | With a connector ticked, every session of that bot has the read-only column and verb list, so it runs no command, starts no session and dispatches no card, and the form does not save it with a make-changes routine.                                                                                                                                                                                     | test:tests/bots/connectors.test.ts::no commands with a connector                                                     | PRD AC-38            | R-16           |
| AC-35 | The connector rows M-208 to M-215 are turned on, and every phase 8 row passes.                                                                                                                                                                                                                                                                                                                             | script:node scripts/design/verify-automations.mjs --app --phase 8                                                    | —                    | R-15           |
| AC-36 | An expired sign-in shows the strip, and the bot keeps running without that connector.                                                                                                                                                                                                                                                                                                                      | test:tests/bots/connectors.test.ts::expired sign-in                                                                  | —                    | R-15           |
| AC-37 | Today lists the day's times with result lines, and Read opens the full result of that run under its row.                                                                                                                                                                                                                                                                                                   | test:tests/bots/bot-detail.test.ts::shows today                                                                      | —                    | R-13           |
| AC-38 | Review on the Needs you row opens the bot's screen at Suggested changes.                                                                                                                                                                                                                                                                                                                                   | test:tests/bots/bot-detail.test.ts::review opens the proposals                                                       | —                    | R-11           |
| AC-39 | The New bot form matches PRD row M-141, without the Connectors field (M-215 waits for S-9).                                                                                                                                                                                                                                                                                                                | script:node scripts/design/verify-automations.mjs --app --phase 8 --only overview:new-bot                            | —                    | R-14           |
| AC-40 | `bots:list` gives the rows of today for every case in contracts §2, and the last useful run, skipping runs that answered `result: nothing`.                                                                                                                                                                                                                                                                | test:tests/bots/bots-core.test.ts::lists the day                                                                     | —                    | R-12, R-13     |
| AC-41 | Before the integration branch merges to `main`, the operator runs the probe on macOS and on Linux with the command lines the finished app starts, and it passes.                                                                                                                                                                                                                                           | record:probe-output-app                                                                                              | PRD AC-33            | R-7, R-8       |
| AC-42 | A routine run gets `bot.md`, the memory index, today's journal and where to write in its system prompt, and `list_automations` names its bot.                                                                                                                                                                                                                                                              | test:tests/scheduler-argv.test.ts::a bot run carries its context                                                     | —                    | R-4            |
| AC-43 | With the Hook Bridge down, or with a user `--settings`, `--mcp-config`, `--add-dir` or bypass in the launch options, a bot session has the gate and none of them; if the final command line lacks the gate, nothing starts.                                                                                                                                                                                | test:tests/bots/bot-sessions.test.ts::the gate cannot be dropped                                                     | PRD AC-33            | R-8            |
| AC-44 | A routine whose bot is gone, or any bot session while the store cannot be read, does not start and says why.                                                                                                                                                                                                                                                                                               | test:tests/bots/bot-sessions.test.ts::no bot no run                                                                  | —                    | R-5, R-8       |
| AC-45 | Proposals are read when a run ends, when a turn of Talk ends, when the screen opens and at start, and the number of ignored files is returned.                                                                                                                                                                                                                                                             | test:tests/bots/proposals.test.ts::reads at four moments                                                             | —                    | R-10, R-11     |
| AC-46 | A suggestion shows the change Harnu computed, old and new in full, before it can be accepted, even when its title says something else.                                                                                                                                                                                                                                                                     | test:tests/bots/bot-detail.test.ts::shows the real change                                                            | PRD AC-33            | R-10, R-13     |
| AC-47 | Remove bot asks first, then takes the bot off the list, turns its routines off and keeps its folder.                                                                                                                                                                                                                                                                                                       | test:tests/bots/bot-detail.test.ts::removes a bot                                                                    | —                    | R-5, R-13      |
| AC-48 | A bot whose home, `bot.md` or notes folder is a symlink is not saved, and the memory index skips linked notes.                                                                                                                                                                                                                                                                                             | test:tests/bots/files.test.ts::refuses links                                                                         | AC-2                 | R-8            |
| AC-49 | The file viewer opens and saves `bot.md`, notes and journal of a general bot, and nothing through a link.                                                                                                                                                                                                                                                                                                  | test:tests/bots/files.test.ts::opens a bot home                                                                      | —                    | R-2, R-3       |
| AC-50 | A session does not start when its home fails the link check, and the row or the notice says why, as it does for a bot that is gone or a record that cannot be read.                                                                                                                                                                                                                                        | test:tests/bots/bot-sessions.test.ts::says why it did not start                                                      | AC-2                 | R-8            |
| AC-51 | Reading a proposal file twice, or after the bot edited it, gives one suggestion, and answering it deletes that file and never what a link points to.                                                                                                                                                                                                                                                       | test:tests/bots/proposals.test.ts::one file one suggestion                                                           | AC-2                 | R-10           |
| AC-52 | Talk on the card and on the bot's screen opens the session.                                                                                                                                                                                                                                                                                                                                                | test:tests/bots/bot-detail.test.ts::talk opens a session                                                             | —                    | R-6, R-13      |
| AC-53 | The switch of a routine on the bot's screen turns it on and off, and the number of suggestions that could not be read is shown.                                                                                                                                                                                                                                                                            | test:tests/bots/bot-detail.test.ts::routines and unread                                                              | —                    | R-11, R-13     |
| AC-54 | Every save of a routine, from any dialog or verb, keeps its folders as contracts §1 says and gives a new one the subject Personal unless another was chosen.                                                                                                                                                                                                                                               | test:tests/bots/bots-core.test.ts::keeps routine rules                                                               | —                    | R-1, R-12      |
| AC-55 | In a live Talk with the Hook Bridge off, `/clear`, `/resume` and a fork are each recorded, a write to `bot.md` after each is refused, and Harnu resumes each with the gate.                                                                                                                                                                                                                                | record:probe-output-interactive                                                                                      | PRD AC-33            | R-8            |
| AC-56 | On Windows the New menu has no Bot, and a stored bot does not run.                                                                                                                                                                                                                                                                                                                                         | test:tests/bots/bot-dialog.test.ts::not on windows                                                                   | —                    | R-1            |
| AC-57 | A card a bot created, edited or submitted starts a child when another session submits it with "Ask before agent actions" off, and `update_card` cannot clear the mark. After the operator allows its manifest or confirms Dispatch it starts an ordinary session, until a bot edits it again.                                                                                                              | test:tests/bots/bot-sessions.test.ts::a bot card stays gated                                                         | —                    | R-8            |
| AC-58 | On macOS no session of a bot, in any column, at its start, resume or fork, can read the files "Deny `Read`" names: by `Read` or `Grep`, by command or Python where there is a shell, through a link or by another spelling of the path. When the list cannot be worked out, the session does not start.                                                                                                    | test:tests/bots/bot-sessions.test.ts::no session of a bot can read what is private                                   | PRD AC-33, AC-1      | R-8            |
| AC-59 | With those rules, on macOS, a bot of every column starts, resumes and forks, and what it must be able to do works: its notes, project edits, commits (in a worktree too), HTTPS and Harnu's skills.                                                                                                                                                                                                        | record:probe-output-reading                                                                                          | PRD AC-35            | R-7, R-8       |

## Open decisions

| id  | question                                                                                  | options                                                       | default                                       | status                                                                                                            |
| --- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| D-1 | What may a bot start through Harnu's own verbs, which run outside the sandbox (R-7, R-8)? | sessions under the same gate and no terminals; nothing        | sessions under the same gate and no terminals | resolved · sessions under the same gate and no terminals · 2026-12-22                                             |
| D-2 | Which mode does a new routine start in (R-7)?                                             | read only plus its notes; make changes                        | read only plus its notes                      | resolved · read only plus its notes · 2026-12-22                                                                  |
| D-3 | Does the operator accept the security review of connectors (R-15)?                        | accept and build; accept with changes; do not ship connectors | connectors are not built                      | resolved · accept with changes, one connector per bot for good, never commands again after unticking · 2026-12-25 |

## Amendments · Deviations

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                    | by                |
| ---------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| 2026-12-22 | amendment | A card a bot wrote carries its own mark, which only the operator clears; AC-57                                                                                                                                                                                                                                  | review of PR #656 |
| 2026-12-22 | amendment | The store is version 2 once it holds a bot; AC-6                                                                                                                                                                                                                                                                | review of PR #656 |
| 2026-12-22 | amendment | Deny `Edit` also covers the Claude Code settings of other linked worktrees and the worktree setup files; NG-9 names worktrees cut later                                                                                                                                                                         | review of PR #656 |
| 2026-12-22 | amendment | `companion/endpoint.json` is a credential file; AC-1                                                                                                                                                                                                                                                            | review of PR #656 |
| 2026-12-22 | amendment | An unreadable record blocks every resume in the bot's home and project, with its own string; AC-13                                                                                                                                                                                                              | review of PR #656 |
| 2026-12-22 | amendment | An operator's session resumed inside a Talk becomes the bot's                                                                                                                                                                                                                                                   | review of PR #656 |
| 2026-12-24 | deviation | `Gate` also says where Harnu's own `--mcp-config` and `--plugin-dir` may point, and `gateProblems` refuses any flag it does not know                                                                                                                                                                            | S-1               |
| 2026-12-24 | deviation | A `bot.md` with a second hard link is refused like a symlink, because no rule covers its other name; AC-2                                                                                                                                                                                                       | S-1               |
| 2026-12-24 | deviation | Pattern characters in a path are escaped in every rule: without it a rule for a folder such as `[x]` matched nothing                                                                                                                                                                                            | S-1               |
| 2026-12-24 | deviation | Only a session started in a linked worktree can commit there; AC-3's worktree commit is proven by the child column                                                                                                                                                                                              | S-1               |
| 2026-12-24 | amendment | `WebFetch` may open a TLS connection to a local port; a readable plain HTTP request still fails the probe; AC-3                                                                                                                                                                                                 | the operator      |
| 2026-12-24 | amendment | A folder swapped for a link is followed on macOS by a rename, so a note is saved into its own file: a crash in the middle of a save can leave it half-written, and a reader can see it half-saved while a large save runs. `bot.md` keeps the save that cannot; AC-49                                           | the operator      |
| 2026-12-24 | amendment | A planned time from before the routine was created gives no row; AC-40                                                                                                                                                                                                                                          | the operator      |
| 2026-12-24 | amendment | Each run stores what started it. Run now has its own row, and a planned time takes only the run that was for it; AC-40                                                                                                                                                                                          | the operator      |
| 2026-12-24 | amendment | A bot whose home or `bot.md` is missing (`homeGone`) or cannot be read (`homeFailed`) is blocked, and only a save with its instructions makes missing files again                                                                                                                                               | the operator      |
| 2026-12-24 | deviation | A new push, `bots:readOnly`, shows `talkReadOnly` as a toast each time a Talk starts or resumes without a sandbox: Claude Code's screen covers the first line of the terminal, so a resumed Talk showed no notice; AC-17                                                                                        | S-4               |
| 2026-12-24 | deviation | A record that is emptied, cut short or deleted while Harnu runs refuses the resumes it may cover, like one that cannot be read, and an id Harnu has seen as a bot's is refused everywhere; AC-13, AC-17                                                                                                         | S-4               |
| 2026-12-24 | amendment | A session whose record is gone has its own text, `recordLost`, without the advice to restart, and `noResume` says "cannot be read or is gone"; a record keeps the session's folder and the bot's name; AC-13, AC-17                                                                                             | S-4               |
| 2026-12-25 | amendment | A damaged record that does not say where its session worked stops every resume on the computer, unless its bot is a repo bot whose project is still there; `recordLost` also says "cannot be read"; AC-13, AC-17                                                                                                | S-4               |
| 2026-12-24 | deviation | A stored proposal that cannot be read stays in `automations.json` as it is, untouched and not shown, instead of being dropped at the next save; AC-20                                                                                                                                                           | S-5               |
| 2026-12-25 | amendment | Two limits are accepted. After a restart, a session whose record is gone can be resumed without the gate. A damaged record blocks resuming old sessions, sometimes in every project, until its files under `bot-sessions` are deleted by hand and Harnu restarts; this phase has no unlock button. AC-13, AC-17 | the operator      |
| 2026-12-25 | amendment | D-3 is accepted with changes. Section 8 of `docs/dev/bot-connectors-security-review.md` is the contract of S-9, with section 7, which it names, and the attacks and tests of section 9                                                                                                                          | the operator      |
| 2026-12-25 | amendment | Of the two choices in the review, both strict ones: a bot has one connector, the same for good, and never runs commands again after unticking it                                                                                                                                                                | the operator      |
| 2026-12-25 | amendment | S-9 first tries the sign-in the operator wants with a throwaway account, before anything is built, and stops there if it fails                                                                                                                                                                                  | the operator      |
| 2026-12-25 | amendment | No bot can read other bots' notes, Claude Code's private files or Harnu's data, from its first start: slice S-10, before S-9; AC-58, AC-59                                                                                                                                                                      | the operator      |
| 2026-12-25 | amendment | The keychains of macOS are closed to bots, because any command could ask for Claude Code's sign-in there. A push over HTTPS whose password is in the keychain stops working for a bot; AC-58, AC-59                                                                                                             | S-10              |
| 2026-12-25 | amendment | The store keeps the home of every removed bot (`removedBots`). A damaged session record stops the start of bots only when nothing else says where the home of its bot is; AC-58                                                                                                                                 | S-10              |
| 2026-12-25 | amendment | A rule for a folder with `?` or `\` in its name matched nothing. A deny rule now holds there, and may close a neighbour too; an allow rule opens that folder alone; AC-1, AC-58                                                                                                                                 | S-10              |
| 2026-12-26 | amendment | A session's rules are in a file in Harnu's data folder, checked at the last step before every start, and worktrees share theirs. Over what Claude Code takes nothing starts, and a start that fails is a failed run or a text in the terminal; AC-1, AC-58, AC-59                                               | S-10              |
| 2026-12-26 | amendment | A bot cannot stop the bots of other projects: closed folders are closed by name, links in a `bots` folder count for nothing, and more than 200 unknown folders stop only that project's bots; AC-58                                                                                                             | S-10              |
| 2026-12-26 | amendment | A bot's commands do not see the variables Claude Code signs in with, and an allow rule for a name with `?` or `\` has no neighbour a command could write in; AC-1, AC-58                                                                                                                                        | S-10              |
| 2026-12-26 | amendment | Before a start Harnu opens the folders another bot closed, also on the way to a project inside that bot's; other rights stay, no link is followed. Too many unknown folders are no failure of a routine. A child's refusal reaches `create_session` at once. A push over SSH does not work yet; AC-1, AC-58     | S-10              |
| 2026-12-26 | amendment | On macOS a bot with a shell may use the operator's SSH agent for a push; not on Linux, not with a proxy set. This computer's own addresses are blocked: local ports were open through Claude Code's proxy. `~/.ssh` is closed to the file tools too; AC-1, AC-3, AC-58                                          | the operator      |
