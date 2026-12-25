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
   start, and the files Harnu reads a worktree's setup from. **Protected from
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
  and no longer does, and `gh` finds no sign-in. HTTPS as such, and a push over SSH with a key file, work as before. Claude Code itself
  still signs in from the keychain, because it asks outside the sandbox. The alternative was to leave Claude Code's sign-in readable by one command.
- The operator's own Claude settings, plugins and MCP servers do not load in Talk.
- The gate depends on Claude Code's sandbox. A CLI update can change it, so the probe runs before a
  release, and a bot run whose sandbox cannot start is refused by the CLI itself.
- A session resumed by hand outside Harnu is not protected: that is the operator acting.
- **What a bot can still read** (2026-12-25): every other file of the operator, documents and keys such as `~/.ssh`
  included; what holds instructions in Claude Code's folder (`CLAUDE.md`, rules, skills, agents, commands, plugins) and the
  places there no rule names, such as `shell-snapshots/`; Claude Code's temporary folder, with the images pasted into a session; what is committed to git, another
  bot's notes included; and a private file that appears under a new name while the session runs. Claude Code's setting
  that refuses all reads outside the project was not used: it breaks builds that need tools in the home folder.
- A bot cannot open its own old sessions, or a tool result so long that Claude Code put it in a file.
- The list makes `--settings` longer. With 60 worktrees and 1,000 projects it was 163 KB, and a session with one command took
  1.5 s instead of 0.6 s. macOS takes that. Linux allows 128 KiB for one argument, so there such a session would not start.
