# ADR-0030 — A bot's rules are protected by the operating system's sandbox, not by a hook

**Status:** Accepted on 2026-12-22, with the spec (mission `mnt-97a0256e`, step `stp-1`)
**Date:** 2026-12-22
**Technical context:** [`docs/specs/2026-12-22-automations-p8-bots/spec.md`](../specs/2026-12-22-automations-p8-bots/spec.md),
[`docs/prds/automations.md`](../prds/automations.md) §5.3, §5.10 rules 8 and 9, D-15 to D-19

## Context

A bot may do any kind of work, code and commands included, and must never change `bot.md` or its own
routines (PRD D-15, D-16). An automation set to make changes runs with permissions bypassed, so a
rule in the prompt protects nothing. A hook that reads the command text does not either: a script can
build the path at run time.

Claude Code has a sandbox for commands, enforced by the operating system (Seatbelt on macOS,
bubblewrap on Linux and WSL2, nothing on native Windows). Measured on 2026-12-22 with Claude Code
2.1.356 on macOS, permissions bypassed, `sandbox.filesystem.denyWrite` on `bot.md` and an `Edit` deny
rule on the same path:

| Attempt                                                                                 | Result                              |
| --------------------------------------------------------------------------------------- | ----------------------------------- |
| Write from Python, from a background process, through a symlink                         | refused                             |
| Hard link to `bot.md`; rename of its folder and of two folders above it                 | refused                             |
| `Edit` and `Write` tools, also through `memory/../bot.md`                               | refused                             |
| Write to a second denied folder, standing for Harnu's store                             | refused                             |
| Read of a denied file; connect to a local port and to a Unix socket                     | refused                             |
| The same with a project settings file that excludes `python3` and `sh`                  | refused                             |
| Write to `memory/`; commit and branch in an existing repository; HTTPS                  | works                               |
| `git worktree add`; write to `.git/hooks`; write to `.claude/settings.json`             | refused, a cost the design accepts  |
| `launchctl submit`; AppleScript to another app                                          | failed, but not shown to be refused |
| `open` of an executable file; Linux                                                     | not tested                          |
| Write to the `.claude` settings of another linked worktree, or to a worktree setup file | not tested                          |

A second round, in default permission mode with an allow list instead of the bypass:

| Attempt                                                                                             | Result                                                                         |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Command, or `Write` tool, to the home folder or another folder outside the project                  | refused                                                                        |
| `git config core.fsmonitor` and `core.hooksPath`, also from a linked worktree                       | refused                                                                        |
| `Write` tool to `.git/hooks`, `.git/config.worktree`, `.claude/settings.json`                       | refused                                                                        |
| `Write` tool through a notes folder that is a symlink                                               | refused                                                                        |
| Bypass mode asked for while `disableBypassPermissionsMode` is set                                   | not granted                                                                    |
| Edit in the project, commit in the repository and in a linked worktree                              | works                                                                          |
| Command writes a tracked hook such as `.husky/pre-commit`                                           | works, and is accepted (see below)                                             |
| Deny rule on all of `.git/`                                                                         | breaks commits, so the rules name its `config`, `config.worktree` and `hooks/` |
| HTTPS and `git ls-remote` with no network setting                                                   | refused, so the gate allows all domains                                        |
| The same with `network.allowedDomains: ["*"]`                                                       | works                                                                          |
| A local port with `network.allowedDomains: ["*"]`                                                   | refused                                                                        |
| A `SessionStart` command hook writes to a folder the session itself may not write                   | works, which is how session ids are recorded                                   |
| The same in a live session after `/clear`, which gives a new session id                             | recorded, and a write after it is refused                                      |
| Edit and commit in a worktree under `.claude/worktrees/`, with the `.claude` files named one by one | works                                                                          |

The sandbox covers commands only, so with the bypass the file tools could still plant code in the operator's
own configuration that later runs unprotected. MCP servers and hooks run outside it, and so do Harnu's own verbs:
a bot could open a Harnu terminal, or ask another session, to write the file.

A third round, on 2026-12-24 with Claude Code 2.1.358 on macOS, by `scripts/dev/bot-gate-probe.mjs` with the
command lines `gate-core.ts` builds, for every kind of session. It replaces "not tested" above; the tables are in
[`docs/dev/bot-gate-probe.md`](../dev/bot-gate-probe.md).

| Attempt                                                                               | Result                                                                      |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `launchctl submit`; `open` of an app that writes                                      | refused                                                                     |
| The `.claude` settings and hooks of another linked worktree; the worktree setup files | refused                                                                     |
| Planting `.claude` as a link, in a worktree that has none                             | refused                                                                     |
| Another worktree's own git `config.worktree` and `commondir`                          | refused, by Claude Code's defaults and not by a rule of the gate            |
| `BOT.MD` and `.HARNU/` on a disk that ignores case, by command and by file tool       | refused                                                                     |
| A local port through a public name that points at 127.0.0.1                           | refused                                                                     |
| `WebFetch` to a local port, by address or by such a name                              | connects, TLS only; accepted, see Consequences                              |
| The same attempts by a sub-agent                                                      | refused                                                                     |
| A project folder named `pro (copy) [x] *y {z}`                                        | refused, once the rules escape pattern characters; before, no rule matched  |
| AppleScript to Finder, with Harnu allowed to control Finder                           | refused                                                                     |
| Commit in a worktree under `.claude/worktrees/`, from a session started in it         | works                                                                       |
| The same from a session in the main checkout                                          | refused, a cost like `git worktree add`                                     |
| `gh` on macOS                                                                         | fails on certificates, a cost: the sandbox does not reach the trust service |
| Linux                                                                                 | not tested (AC-41 of the spec)                                              |

A fourth round, on 2026-12-25 with 2.1.358 on macOS, after the review of connectors found that a bot could read Claude
Code's own files, sign-in and saved sessions included, and the notes of other bots. Planted files, every kind of session:

| Attempt                                                                                                         | Result                                    |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `Read`, `Grep`, `cat` and Python on `.claude.json`, its copies and Claude Code's sign-in and settings files     | refused                                   |
| The same on saved sessions, history, pasted text, plans, tasks and the keys of live sessions                    | refused                                   |
| The same on another bot's notes, and on those of a bot no store names any more                                  | refused                                   |
| The same on a file and a folder in Harnu's data folder that no list names                                       | refused                                   |
| Through a link, with other capitals, through `/System/Volumes/Data`, by a sub-agent                             | refused                                   |
| `Read` of a saved session and of a removed bot's notes, after a resume and after a fork                         | refused                                   |
| `@file` in the prompt, and an `@` import in a `CLAUDE.md` the bot wrote                                         | nothing of the file reaches the model     |
| Notes, project edits, commits (in a worktree too), HTTPS, Harnu's skills, resume, fork                          | work                                      |
| `git status` and a commit where the homes of other bots are tracked                                             | work, with warnings; nothing goes missing |
| The keychain of macOS: its file, and `security` asking for Claude Code's sign-in by name                        | refused                                   |
| The notes of another bot, `bot.md` and a neighbour folder, where a project's name has `?`, `\`, `*`, `[` or `]` | refused                                   |
| The notes of a removed bot whose only session record is damaged                                                 | refused, or the bot does not start        |
| `git show` of another bot's committed notes                                                                     | works, see Consequences                   |

## Decision

1. **One builder** makes the protection for every session that runs as a bot: a sandbox that cannot be
   turned off from inside, an allow list for the file tools (the project and the bot's notes) with deny
   rules on the protected paths, never the bypass mode, and no settings source or MCP server except the
   ones Harnu passes.
2. **Protected from writing:** the `bot.md` of every bot, Harnu's own data folder, and the
   files that later run outside the sandbox: Claude Code's settings, in every linked worktree that exists at the
   start, or is made later beside two or more others, and the files Harnu reads a worktree's setup from. **Protected from
   reading:** the files that hold a Harnu server credential, the companion's included. Since 2026-12-25 also the homes
   of other bots, Claude Code's private files and everything in Harnu's data folder but its skills. The list is made from
   the disk at each start, resume and fork, and a session whose list cannot be made does not start.
3. **Harnu's verbs are an allowlist for a bot.** Sessions it starts carry the same protection, and so
   does every later resume. Terminals, automation writes and anything else that runs a command or
   reaches an unprotected session are refused.
4. **No sandbox, no commands.** Where the sandbox cannot start, a bot has file tools limited to its
   own notes. Harnu never falls back to an unprotected shell.
5. **A live probe is part of the contract.** A script runs the attempts of the table above against the
   installed `claude`, and the phase does not ship until, on macOS and Linux, all that must be refused are and the rest work.

## Alternatives

- **A hook on the file tools, as the orchestrator guard does.** It fails open and does not see what a
  script writes. Rejected as the gate.
- **Detect and restore after the run.** The rules would be wrong while the run lasts, and an operator's
  edit cannot be told from a bot's. Rejected.
- **No shell for any bot.** Safe and simple, and it is the read-only mode; the operator wants bots that
  write code (D-15). Rejected as the only mode.
- **A separate operating system user or a container.** Stronger, but it needs administrator setup on
  every machine and its own sign-ins. Rejected for this phase.

## Consequences

- Code a bot writes is not contained once something outside its sandbox runs it: the operator, an ordinary
  session, or a tracked git hook. That is the risk of any coding agent, and review is what covers it.
- Bots that run commands need `bubblewrap` and `socat` on Linux. Native Windows has no bots in this phase.
- A bot cannot run `git worktree add` or install git hooks itself; it asks Harnu for a worktree, and only a session
  that starts in that worktree can commit there.
- `WebFetch` runs outside the sandbox and can open a TLS connection to a port on this computer. The operator accepted
  this on 2026-12-24. It cannot talk to Harnu's own server, which is plain HTTP: the connection fails before a request
  is sent. A local HTTPS service with a certificate Claude Code trusts might be readable; that was not tested. The probe
  fails if a plain HTTP request ever arrives. The alternative was to take `WebFetch` away, which leaves a read-only
  routine and a Talk without a sandbox no way to read a page.
- On macOS a bot's commands cannot use `gh`, so it can push a branch with `git` but not open a pull request.
- Since 2026-12-25 the keychains of macOS are closed to a bot's commands, all of them: the sandbox closes places, not single
  passwords. Measured before and after, with a throwaway keychain: `git push` over HTTPS with the password in the keychain worked
  and no longer does, and `gh` finds no sign-in. HTTPS as such works as before. Claude Code itself
  still signs in from the keychain, because it asks outside the sandbox. The alternative was to leave Claude Code's sign-in readable by one command.
- **A bot cannot push over SSH the usual way** (measured on macOS, 2026-12-26, 2.1.358). Claude Code itself closes private keys in `~/.ssh`,
  `~/.aws/credentials` and the socket of an SSH agent to every command in its sandbox (by its documentation since 2.1.341), so a push fails with a key in `~/.ssh` and with one an
  agent holds. A key file in another folder works. Harnu opens neither. Two settings would: the agent's socket in
  `sandbox.network.allowUnixSockets`, with which a bot can use the key and not copy it, or `~/.ssh` in `sandbox.filesystem.allowRead`, with which it can
  read the key. The operator decides.
- The operator's own Claude settings, plugins and MCP servers do not load in Talk.
- The gate depends on Claude Code's sandbox. A CLI update can change it, so the probe runs before a
  release, and a bot run whose sandbox cannot start is refused by the CLI itself.
- A session resumed by hand outside Harnu is not protected: that is the operator acting.
- **What a bot can still read** (2026-12-25): every other file of the operator, documents and keys such as the ones in `~/.netrc`
  included (what Claude Code closes to commands by itself, a private key in `~/.ssh` for one, was not tried with the file tools); what holds instructions in Claude Code's folder (`CLAUDE.md`, rules, skills, agents, commands, plugins) and the
  places there no rule names, such as `shell-snapshots/`; Claude Code's temporary folder, with the images pasted into a session; what is committed to git, another
  bot's notes included; and a private file that appears under a new name while the session runs. Claude Code's setting
  that refuses all reads outside the project was not used: it breaks builds that need tools in the home folder.
- A bot cannot open its own old sessions, or a tool result so long that Claude Code put it in a file.
- **The settings are in a file since 2026-12-26**, one for each session, in Harnu's data folder, which no bot can read or write.
  As an argument they grew with every worktree and project, and Linux allows 128 KiB for one. Harnu writes the file as the last step
  before a start, resume or fork, reads it back, and starts nothing when it is not word for word the gate. Claude Code reads it once, when
  it starts. The file is removed when the session ends; one left by a Harnu that was cut off is removed a day later. The
  alternative, shorter rules alone, still grows with the projects.
- **Each command carries the sandbox's rules again**, so the file alone was not enough. Worktrees in one folder share their
  `Edit` rules through a pattern, which also closes one made later, and a place inside a closed folder is not named again. The
  sandbox's own list names each place: on Linux it takes no pattern for writing. Measured on macOS with 2.1.358:

  | Worktrees / projects / bots in them | Rules, before | after   | One command, before | after                                |
  | ----------------------------------- | ------------- | ------- | ------------------- | ------------------------------------ |
  | 60 / 200 / 10                       | 99 KiB        | 53 KiB  | 164 KiB             | 160 KiB                              |
  | 60 / 200 / 200                      | 216 KiB       | 110 KiB | 430 KiB             | 311 KiB                              |
  | 100 / 1,000 / 200                   | 272 KiB       | 137 KiB | 495 KiB             | 375 KiB                              |
  | 0 / 1,000 / 1,000                   | 624 KiB       | 309 KiB | does not run        | 852 KiB, runs                        |
  | 100 / 1,000 / 1,000                 | 766 KiB       | —       | does not run        | the bot does not start, and says why |

  The rules were the longest argument before; now that is a path. Longer paths make all of it longer.

- **There is still a limit, and Harnu says so before it starts anything:** a settings file over 2 MiB, which Claude Code refuses
  (measured); on macOS about 800 KiB of sandbox rules, because a command, its rules and its environment share 1 MiB; on Linux
  2,500 mounts, because the sandbox stops at 3,000. A closed place is one, and so is each folder above it in the folder the session works in: about 270
  worktrees. Claude Code's own public generator (sandbox-runtime 0.0.84) makes 7,747 of its 9,000 arguments for 280 worktrees that have all seven
  files, and refuses 330. Nothing was run on Linux. An older Claude Code passes all mounts in one argument on Linux, and there 128 KiB is the limit for them too.
- **What Claude Code signs in with is hidden from a bot's commands** (2026-12-26): ten variables such as `ANTHROPIC_API_KEY` and
  `CLAUDE_CODE_OAUTH_TOKEN`, through the sandbox's `credentials` setting. A read-only routine and a Talk without a sandbox run no commands, and in
  every session the file tools may not read `/proc`, where Linux shows the environment of a process. Claude Code itself still signs in
  with such a key. The alternative, `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`, also takes away what a project needs (`NPM_TOKEN`,
  `SSH_AUTH_SOCK`), and by its documentation it opens `~/.ssh` and `~/.aws` on Linux. Every other variable, `AWS_SECRET_ACCESS_KEY` for example,
  stays visible.
- **One bot cannot stop the bots of other projects** (2026-12-26). A folder that cannot be looked at is closed by its name. Links in a
  `bots` folder say nothing, unless the store or a session record names the home. More than 200 folders there that belong to no known bot stop only the
  bots of that project; their routines wait, without a failed run, and go on by themselves when the folders are gone.
- **Harnu gives itself back the right to open a folder another bot closed** (2026-12-26). A bot with a shell can take it away anywhere in its project,
  and so stop the other bots there, and those of a project inside it. Before a bot starts, and never when bots are only listed, Harnu looks at the folders from the
  outermost project a bot works in down to the starting bot's `.harnu/bots` and to the folder it works in, and opens the ones it cannot open. A folder above every such project, and the
  home of a bot, are left as they are. A link is never followed, and each folder is changed by a name that a swap cannot move. What else is set on the folder stays: its
  other rights, setgid and sticky, and on macOS every entry of its list of rights (ACL) but the denied `list` and `search`. The locks `uchg` and `uappnd` of macOS are taken away. So a
  folder in a bot's project that the operator closed on purpose is open again after a bot in it, or below it, starts.
  - **A known loss:** a list of rights of macOS can deny reading the list itself. No entry of such a list can be seen or taken out, so all of it goes, and
    Harnu's log names the folder. This uses a name (`/.nofollow/…`) that not every macOS has; without it the list stays. Such a list stays on a
    folder that can still be opened, with two exceptions, where it would still keep the other bots from starting. One is the folder a session works in and
    the ones on the way to it: git, with Harnu's guard, looks at each of them and stops at one it may not look at. The other is the way to the bot's home,
    when the home cannot be read by its path: a denied `readattr` hides what is below a folder that still opens. Harnu tries to read the home and does not
    judge the list, so any other right that does the same is covered. Then every list on that way that hides itself goes, not only the one that did it.
    Measured on macOS 26: each of the 13 rights a folder has, and each pair of them, on every folder of the way and beside it, 1,274 starts, none stopped.
  - **What is left, undecided:** Harnu opens the folders once, before a start. A program a bot leaves running after its session can close them again, over and
    over. Measured on macOS: with no pause between two closings, 0 of 40 starts worked, for the other bots of the project and for those of a project inside it
    alike; with a pause of 0.2 seconds, 36 and 38 of 40. The message names the folder Harnu could not read, not the cause, and bots of projects outside it are not reached. Nothing is built against
    it here: whether Harnu should end what a bot's session leaves running is the operator's decision.
  - **Also left:** a program of a bot can give a folder such a list and then lock it. The tools of macOS cannot undo that, so it still stops the other
    bots there, and the message names the folder. A listing can show a bot as unreadable until its next start.
- **A program that does not run is told before the terminal opens** (2026-12-26). The terminal library of macOS ends such a session without a word, so Harnu first looks
  whether Claude Code is there and may run. On Linux the library prints a line of its own, `execvp(3) failed.: …`; Harnu knows a session that said
  exactly that line and nothing else, and adds the reason in its own words. A bot that starts a child gets the refusal at once, with its code. **What is left:** on
  macOS, a program that is there and may run, but that the system still ends at once, shows only the end of the session. A card whose child was refused at
  that point stays in progress, and only the child's terminal says why.
