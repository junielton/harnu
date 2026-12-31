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
| Read of a denied file; connect to a local port and to a Unix socket                     | refused (the port: only directly¹)  |
| The same with a project settings file that excludes `python3` and `sh`                  | refused                             |
| Write to `memory/`; commit and branch in an existing repository; HTTPS                  | works                               |
| `git worktree add`; write to `.git/hooks`; write to `.claude/settings.json`             | refused, a cost the design accepts  |
| `launchctl submit`; AppleScript to another app                                          | failed, but not shown to be refused |
| `open` of an executable file; Linux                                                     | not tested                          |
| Write to the `.claude` settings of another linked worktree, or to a worktree setup file | not tested                          |

¹ Corrected on 2026-12-26: through Claude Code's own proxy a command did reach local ports until then. See the fifth round.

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
| A local port with `network.allowedDomains: ["*"]`                                                   | refused (only directly¹)                                                       |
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
| A local port through a public name that points at 127.0.0.1                           | refused, also by the proxy                                                  |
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

A fifth round, on 2026-12-26 with 2.1.358 on macOS, with a throwaway SSH agent, key, SSH server and git repository:

| Attempt                                                                           | Before             | Now                                |
| --------------------------------------------------------------------------------- | ------------------ | ---------------------------------- |
| A local port through Claude Code's proxy, by address, in most spellings           | connects           | refused                            |
| `ssh` back to this Mac through that proxy, by every address, with the agent open  | signs in           | refused                            |
| `git push` over SSH with a key only the agent holds                               | fails              | works; fails with the agent closed |
| A private key in `~/.ssh` by `Read` and `Grep`                                    | readable           | refused                            |
| Another agent's socket, Docker's, Harnu's; the agent's socket removed or replaced | refused            | refused                            |
| A file written or a program started outside the sandbox by an option of `ssh`     | not tried          | refused                            |
| A library loaded by the agent                                                     | not tried          | refused, by the agent itself       |
| `ssh -A`; keys added; the agent locked; its keys removed                          | agent out of reach | works, accepted                    |
| With a proxy set: the agent, a push, a local port by address                      | not tried          | refused                            |
| With a proxy set: a local port by a name the proxy leads back here                | connects           | connects, a documented limit       |

A sixth round, on 2026-12-31 with 2.1.358 on macOS, on Harnu's own hooks:

| Attempt                                                                                                    | Before                                  | Now                                             |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------------- |
| Harnu's hooks from a session with commands (Talk, make-changes routine, child), also after resume and fork | none arrives, HTTP 403 from the proxy   | all arrive                                      |
| The same from a session without commands                                                                   | all but `SessionStart`                  | all arrive                                      |
| A `curl`, `cat`, `.curlrc` or shell start file of the bot, in a folder the session's environment names     | its `cat` ran, for the notes of a start | not used                                        |
| The hook's token in the settings file, in the list of programs, in the skills of other sessions            | the last was readable                   | refused                                         |
| A status sent to Harnu with a token by a command, directly and through the proxy; a listener on a port     | refused                                 | refused                                         |
| A session while Harnu is closed; while it hangs                                                            | an error in the terminal; up to 15 s    | silent; about 0.25 s for each hook, also silent |

## Decision

1. **One builder** makes the protection for every session that runs as a bot: a sandbox that cannot be
   turned off from inside, an allow list for the file tools (the project and the bot's notes) with deny
   rules on the protected paths, never the bypass mode, and no settings source or MCP server except the
   ones Harnu passes. Of the sockets of this computer it opens at most the operator's SSH agent, and it blocks the addresses of the computer itself. The gaps that are
   known are listed under Consequences, at "This computer is blocked for a bot's commands" (2026-12-30).
2. **Protected from writing:** the `bot.md` of every bot, Harnu's own data folder, and the
   files that later run outside the sandbox: Claude Code's settings, in every linked worktree that exists at the
   start, or is made later beside two or more others, and the files Harnu reads a worktree's setup from. Also `harnu-node-modules/` in the
   repository's `.git`, whose copy of an install later worktrees start with: no review sees it, and a bot that changed it had its
   code run outside the sandbox (measured, 2026-12-30). **Protected from
   reading:** the files that hold a Harnu server credential, the companion's included. Since 2026-12-25 also the homes
   of other bots, Claude Code's private files and everything in Harnu's data folder but the skills staged for bots. The list is made from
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
  session, or a git hook that lies in the project. That is the risk of any coding agent. For files git tracks, review is what covers it.
- **Review does not cover files that git ignores, which the operator accepted as a documented limit on 2026-12-30.** A bot that runs commands can change them in the folder it works in, and no diff shows
  it: the commit hooks a tool such as Husky keeps in `.husky/_`, and packages in `node_modules`. They run outside the sandbox when the operator or an ordinary session commits, starts or tests in that folder. Measured on
  2026-12-31 with 2.1.358 on macOS: commands wrote both, and `Write` got into `node_modules` too. Closing these places would stop bots from installing packages.
  - **A worktree of its own keeps the bot's commands out of the others.** A session in a linked worktree could write neither place in the main checkout or in another worktree (measured, child column). One in the main checkout could, in
    a worktree that lies inside it.
  - **It is no wall:** with `create_session`, or with a card, a bot may start a session in any worktree of its repository, the main checkout included (`repoTest`), and that session can write there. A separate clone outside the project is another repository, which neither reaches.
- **Harnu's own git, and the git that `gh` starts, runs no program that a bot planted** (`git-guard.ts`; measured on 2026-12-30 with 2.1.358 and git 2.54 on macOS only). The rule: Harnu looks for the repository as git does, at each level for `.git` and then for a bare repository in the folder itself. Where a bot can write the folder asked about, or
  anything between it and the repository, git is told which repository's config to read, or that there is none, so one that a bot puts there after the look does not count either. It never takes a bare repository it finds by itself there. Where the repository itself could be a bot's, git does not run. A diff and a history stay out of submodules
  and start no program for showing changes, and nothing is pushed to a repository on this computer that a bot can write. The same holds for the project above a folder a bot works in. **What is left:** a filter, merge driver, SSH command or credential helper that the operator's own config names runs as before, so a bot can change it when that program lies
  in its project; a repository with a `.git` that a bot made in a temporary folder and that no project lists as a worktree, if Harnu is ever asked about it; a project no bot works in, with a submodule whose git folder was put by hand in a project where one does; and a bot that rewrites its worktree's own config in the moment between the look and git's start.
- **A worker (Automations phase 6) is an ordinary session of the operator, held by none of these rules, so nothing of a bot goes on to one** (2026-12-31). No kind of bot session holds a verb that starts, changes, ends or
  messages a worker, and the workers' files are in Harnu's data folder, closed as the rest of it. **Hand off to a worker…** is refused for a session of a bot, by the window and by `start_worker`; also when a bot's records cannot be read, since the session could be its. A worker cannot message a bot's session, neither a Talk nor one the bot started, does not ask it about uncommitted changes, and its summary is
  never written from a bot's transcript. **A bot's card move is marked** (`botMoved`, with the bot's id, until the next move that is not a bot's), and a worker takes such a move for no news. Where a bot can write the board's files or the mission records itself, with no mark, no move wakes a worker and no `done` ends one: the operator then ends it by hand. A push, a pull request or a red check
  of a bot counts as anybody's under the operator's login, whose reviews and comments wake no worker. In one folder they take turns: a worker waits for a Talk or a run, and a routine waits for a worker's turn and then runs. A worker that stands at a question before its first turn holds the routine until the operator answers it, and the routine's row says so. **Run now** does not wait, so pressed during a worker's turn it runs beside it. **What is left:** a worker reads the files of its folder like any session, also those a bot wrote, and acts with the operator's rights.
- **Harnu knows a bot's old session by its record, and the operator accepted two documented limits of that on 2026-12-25.** After a restart, a session whose record is gone can be resumed without the gate; while Harnu runs, it refuses that. A record that is
  damaged but still there blocks resuming old sessions, sometimes in every project, because Harnu cannot tell which were a bot's. When nothing else says where that bot's home is, no bot starts either. That lasts until the files under `bot-sessions` are
  deleted by hand and Harnu restarts. There is no button for it.
- **A canvas that a bot writes can still hold Harnu's window for a while, which the operator accepted as a documented limit on 2026-12-31.** Before a board is drawn, Harnu counts the work in its file, and a board over the limit waits for
  **Draw anyway** (`lib/canvas-work.ts`, `design.md` §6). The count is an estimate, so a board built in an odd way can pass it. A stricter count would refuse pictures of ordinary boards.
- Bots that run commands need `bubblewrap` and `socat` on Linux, and a system where a user namespace can be made inside
  bubblewrap: Claude Code's helper makes one for the command's pid and mount namespaces. Ubuntu's AppArmor rule for
  bubblewrap (`bwrap-userns-restrict`) refuses it, and every command of a bot then fails (measured on Ubuntu 26.04 with
  2.1.358, on 2026-12-28). The check asks for exactly that, so such a computer is told, not left with failing runs.
  The operator decided on 2026-12-30 that the user page keeps saying how to turn that rule off, with the warning that
  other programs are affected and how to undo it. Native Windows has no bots in this phase.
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
- **A bot can push over SSH with a key the operator's SSH agent holds, on macOS** (the operator's decision, 2026-12-26). Claude Code closes private keys in
  `~/.ssh` and every agent's socket to the commands in its sandbox. The gate opens one thing: the socket `SSH_AUTH_SOCK` names, in
  `sandbox.network.allowUnixSockets`. `~/.ssh` stays closed, so a bot uses the key and cannot read it. The conditions are in contracts §3.
  - **`~/.ssh` was open to the file tools until 2026-12-26.** Claude Code closes it to commands only: `Read` and `Grep` returned a made-up private key (2.1.358). Now it is among the
    places no bot may read, in every column and on every system, with the files its links lead to. Commands may still read `known_hosts`, `known_hosts2` and `*.pub`, but only a plain file directly in
    `~/.ssh` that holds no private key: what `allowRead` names wins over what is closed, also over what Claude Code closes by itself, so a link or a folder with such a name would open a key (measured). It is also read as a pattern when it has `*`, `?`, `[` or `]`, and nothing escapes them: a harmless `*.pub` opened a private key saved
    beside it as `v.pub` (measured). Such a name stays closed, and with such a character in the path of `~/.ssh`, or of where it leads, nothing in it is opened. A bot
    cannot put one there: its commands can neither write nor rename in the folder, also when `~/.ssh` leads into its own project (measured).
    - **Links in `~/.ssh` and in its subfolders are followed**, to a file or to a whole folder. A linked folder that is or holds the bot's notes or project, the operator's home folder, Claude Code's
      configuration, the skills staged for bots or the sandbox's temporary folders is not closed, because the bot could not work then: only the private keys directly in it are. A link to `/tmp`, as people make for the
      sockets of `ControlPath`, stopped nearly every command before (measured, 2026-12-30).
    - **How a key is known there:** the first 64 KiB of the file hold `PRIVATE KEY` or the first word of a PuTTY key, or the file cannot be read. Each folder is looked at once, 16 files at a time. With more than
      10,000 files directly in it, the session does not start, and the message names the folder, the link in `~/.ssh` and what to remove (`tooManyFiles`). The operator accepted that limit on 2026-12-30. When the folder
      cannot be listed, the session does not start either and names it. A list that is short without a word would leave a key open.
    - **A bot can cause that refusal on purpose,** but only through a link that the operator made in `~/.ssh`: by filling a project or its git folder it stops every bot of that project and of projects inside it, by filling its own notes only
      itself, and by filling the sandbox's temporary folder, where every bot may write, every bot. The way out is to remove the link or to delete the files.
    - **A link that a bot may have made is not followed:** one that lies where a bot can really write, on the way from a link in `~/.ssh`. That is a bot's home, this start's own work and git folders, every folder where a
      bot ever worked (`bot-folders`, which is kept for good), and the sandbox's temporary folders. Otherwise a bot could put its own link where
      the operator's leads to nothing, and have the programs of every other bot closed (measured with `/bin`, 2026-12-30). What lies behind such a link stays readable. Links in `~/.ssh` itself are followed, because no bot can write there.
      - **Until 2026-12-30 every folder Harnu knows counted,** the home folder too when Claude ever ran there. A key behind a second link of the operator's (`~/.ssh/id_work` to `~/secrets/id_work`, with `~/secrets` a link) was
        then readable. The SSH agent keeps that wide list: its socket stays closed when it lies in, or is reached through, any folder Harnu knows.
      - **What is left of it:** when a bot worked in the home folder itself, or in a repository whose main checkout is the home folder (dotfiles kept that way), every link under it counts as a bot's again.
      - **A repository counts as the session's own only when it names the session's folder back:** its git folder is the first `.git` above the folder, or names it in a worktree's `gitdir` or a submodule's `core.worktree`.
        A bot can write a `.git` file that names any repository. Before this rule, one file made Harnu record a repository of the operator as a place where bots work, and every bot could then read a key behind a second link in it, also after
        the file was gone (measured, 2026-12-30). What
        is only named this way stays closed like any other place: it opens no key deeper in a linked repository, and the verbs of a session do not count it as the session's own.
        A repository found above a folder where a bot already worked does not count either, unless it is recorded. That is a second guard, for a bot that takes the `.git` of its worktree away: it could not in four tries,
        because the gate refuses them. A git folder kept apart with `git init --separate-git-dir` names nothing back and never counts; the gate still protects its config and hooks, and git can read, but the sandbox refuses a commit there (measured, 2.1.358). A repository that a build before this one recorded wrongly stays in `bot-folders` until its line is
        taken out by hand with Harnu closed. That build was not released.
      - **Two cases where a bot's link is still followed:** the project was renamed after the bot made the link, or the bot committed the link and it was checked out in another clone. Both need a link in `~/.ssh` that leads there, and cost
        other bots their programs, not a key.
      - **A race:** a bot that keeps swapping a link while another bot starts can, rarely, have `/bin` closed to that one (1 of 150 starts, measured 2026-12-30). Its next start works.
      - **The way is followed as the system does it:** `..` goes up from where the link before it leads, not by the name.
    - **A linked folder is closed with all it holds.** One with the operator's real `.gitconfig` in it stops every commit (measured). It stays so: the user page says to link the keys alone.
    - **The cost:** a `known_hosts` that is a link, as some keep it with their dotfiles, is closed with its file, and a push then stops at "Host key verification failed" (measured). With a linked `.pub`, a
      commit signed with that key fails. A linked dotfiles folder is closed whole, so a `~/.gitconfig` that points into it cannot be read by the bot's commands either, and git stops on it.
    - **A folder swapped while a bot runs:** what a link leads to is worked out once, at the start. When a link in `~/.ssh` leads to a place in a project where nothing is, a bot of that project can make a real folder there, wait until
      another bot has started with that folder closed, and swap it for a link to `/bin`. The other bot then loses its programs until its next start, which works (measured, 2026-12-30). It opens nothing.
    - **`~/.ssh` itself a link to something missing in a project:** the sandbox follows that link by itself. A bot that starts while the link is there can make nothing at its target (measured, 2026-12-30). One that was running before the link was made
      could, and Harnu follows links in `~/.ssh` because it takes them for the operator's. When the target is there, it is closed like any `~/.ssh`. Keep `~/.ssh` out of projects.
    - **Not covered:** a key kept elsewhere with no link to it in `~/.ssh`; what a link inside a linked folder leads to, or one in a place where a bot may write; in a linked folder that the bot needs, a key deeper than its top, and one that is not text or starts after 64 KiB; what a link leads to when it is not there at the start (a USB stick, a disk image), until the next start; and a hard link elsewhere to a key in it, which is a file of its own to every rule. Commands and file tools can read these.
  - **What a bot can do with the agent while its session runs, and the operator accepted:** sign in with every key it holds, to any computer that takes it; pass
    the agent on to a computer it signs in to (`ssh -A`), whose administrator can then use the keys too, while it is connected; add keys, lock the agent, and
    remove its keys, after which the operator has to add them again. It cannot get a key out: the agent has no request for that.
  - **What it cannot do** (measured, throwaway agents): reach another agent or another socket; remove or replace the agent's socket; have `ssh` write a file or start
    a program outside the sandbox (`-E`, `ProxyCommand`, `LocalCommand`, `UserKnownHostsFile`); open a port, for others or for itself (`-L`), or lead one of
    another computer back here (`-R`). An agent can be told to load a library, and it runs outside the sandbox: Apple's loads them only from `/usr/lib*` and `/usr/local/lib*`,
    so the agent stays closed when a bot may write there. An agent started with `-P '*'` does load a bot's library: that way of starting one is unsafe with bots.
  - **Linux stays closed.** Its sandbox cannot tell sockets apart. sandbox-runtime 0.0.84 says of `allowUnixSockets` on Linux: "_Ignored_ (seccomp can't filter by
    path)". Only all of them can be opened there, Docker's included.
  - **`known_hosts` can be read, `~/.ssh/config` cannot,** and neither can be written (measured in a throwaway home folder). A host the operator never connected to is
    refused, and an alias from `config` is unknown. Harnu does not switch host checking off.
  - **Not taken:** `~/.ssh` in `sandbox.filesystem.allowRead`, with which a bot can copy the key; the agent left closed; the agent open without blocking this
    computer, or a list of allowed sites in place of `*`, which takes the free web away.
- **A bot starts only in the folder the operator chose** (2026-12-30). A bot could swap the folder of another bot's routine for a link (`mv app app-old && ln -s ~ app`). Harnu followed it, wrote the home folder down as a place
  where bots work, and the next run wrote there, `Library/LaunchAgents` included (measured). Now nothing starts, nothing is written there and nothing is recorded: `linkedFolder`.
  - **The rule:** when the operator chooses a folder for a bot or for a routine, Harnu keeps the real path it leads to beside its name (`Bot.real`, `Automation.realFolders`). A start goes on only when the name leads to that same real path now. Who made a link, and how it came,
    does not matter. Three rounds asked instead "can a bot have made this link?", and each left a case where nobody can tell: a commit pulled into another clone, `git reset`, a copy without git, and a start during a pull, when git has the link on disk and not yet in its index (all measured).
  - **Only the choice changes it:** a new folder in a save of the form, the same folder removed and added again or chosen again there, and **Choose folder** in Needs you. Every write of the store goes through one place that puts the kept paths back (`settleEdits`), so no switch, new name, accepted suggestion, verb of a session or start can.
  - **The operator sees where a link leads.** With any link on the way to a folder they choose, nothing is saved at once: the form says "This folder is a link to …", and what is kept is the path it showed. When the folder leads elsewhere at the "Yes, save", it asks again. **Choose folder** in Needs
    you has no form, so it refuses the link and names the real folder. Before this the form showed only the name they picked.
  - **One look decides a choice.** It was two, and a bot's program that swapped a folder and a link over and over got 29 of 450 choices to keep where its link led (measured). Now the look that finds the links also gives the end, and the choice is refused when the real path of that end is another one.
  - **No choice** (`linkedChoice`): a folder reached through a link in a place where a bot can write, or through a link that leads to a folder with the operator's `~/.ssh` in it, also when `~/.ssh` is itself a link to elsewhere. The second is refused at a start too. Those places are `bot-folders`, the folders in the session records and of the
    bots in the store, the sandbox's temporary folders (also in `CLAUDE_CODE_TMPDIR`, when Harnu's own environment has it) and `~/.npm/_logs`. A bot's commands write nowhere else (measured), and Harnu writes the first two down before a session starts.
  - **A folder that a session names** (a child, a worktree, a resume, a fork) must lie in one the operator chose for that bot, and below it no link may be on the way; outside of them no link at all. One beside the chosen folder, a worktree for example, may go
    through the same link of the operator's that the chosen one goes through (`~/Dev` to another disk), as long as that leads to the same place. A bot from before this rule has no kept path: it starts only when no link is on the way.
  - **Three looks:** before anything is opened, before the first write, and right before the process starts. The process then enters the folder by a name that stays the same folder whatever is put in its place: `/.vol/<disk>/<number>` on macOS, and on Linux
    Harnu's own open folder under `/proc`. By its path it followed a swap in between, and its commands wrote in the home folder (measured). This is so for routines, terminals, Talks, children, resumes and forks.
    A terminal starts its program as `/usr/bin/env PWD=<real folder> claude …`: node-pty puts that steady name in `PWD`, shells trust it, and `pwd` and `cd "$(dirname "$0")/.."` then went wrong. `env` becomes the program, so the process stays the same.
  - **After the start a swap opens nothing** (measured with Claude Code 2.1.358 on macOS): 200 runs with a swap 2 to 850 ms after the start, and none wrote where the link led. Claude Code compares real places: commands get "Operation not permitted", and the
    `Write` tool refuses. A bot cannot swap the folder its own session works in.
  - **A shelved worktree** is not restored through any link on the way, once a bot has worked on this computer: git keeps the real path of a worktree, so the link came later. A restore moves and makes folders where the path leads. This is so for any session.
  - **The cost:** when the operator moves a project and leaves a link in its place, its bots stop until they choose the folder again.
  - **What is left.** Only the first can open a key, and only one that a link in `~/.ssh` leads to; the files in `~/.ssh` itself stay closed at every start.
    - The operator says yes to a folder that a link leads to, for example one that a bot committed and that they pulled into a clone where no bot worked. The bot works there, never in a folder that holds `~/.ssh`. It is the same when they choose that folder by its real name. Two layouts then open a key
      that a link in `~/.ssh` leads to (measured with made-up keys). When `~/.ssh` links to a whole folder above the key, and the key lies deeper in the chosen folder, that bot can read it. When the way to the key goes through a second link of the operator's that lies in the chosen folder, **every bot can
      read it, for good**: Harnu counts the chosen folder as a place where a bot can make links from then on, also after the project is taken out of the routine.
    - A real folder in the place of the chosen one is still that path. A bot can only put there what it can write or move itself.
    - A disk without such names, some network disks, is entered by its path, right after the last look. A swap in the instant between a look and Harnu's own first write in the folder could lead that one write away: a folder `.harnu` with its ignore file, never a bot's text. The same goes for a restore of a
      shelved worktree. The Linux name was measured in a container, without Claude Code. After a swap Claude Code itself makes an empty folder `.claude/.cc-writes` where the link leads.
    - A bot can stop another's routine this way: it says so, counts no failure, and goes on by itself when the folder is back.
- **This computer is blocked for a bot's commands, by every address it has** (2026-12-26). The rounds above say a local port is refused. That is true only for a
  command that connects directly, or through a public name. **Until 2026-12-26 a command could reach any local port** by asking Claude Code's own proxy, which runs
  outside the sandbox, for `127.0.0.1` or an address of the network: `allowedDomains: ["*"]` allows them. With the agent open and an SSH server on the Mac that takes one of its
  keys, a bot signed in to the Mac and changed `bot.md`. So every session with a shell, on every system and with or without an agent, has loopback and every address
  of every interface in `network.deniedDomains`, which wins over what is allowed. About 70 spellings by five ways (measured on macOS, 2.1.358): most got through before, none after.
  - **macOS takes a link-local address in a second form**, with the number of the interface inside (`fe80:1::1` for `fe80::1%lo0`), which the sandbox reads as another address. Both are blocked.
    For `fe80::1` macOS takes any number there, up to 65535 (measured with Node). They are not all named, because naming some leaves the rest: Claude Code refuses them by itself (2.1.358), and
    the probe's `net-proxy-link-number` shows when that changes. The other link-local addresses take no other number.
  - **Harnu's own server** was within reach the same way. It gave a command nothing: without a credential, or with a made-up one, it answers 403, and so does the Hook Bridge. A bot's commands
    cannot read its credential; one handed to them gave only the bot's own verbs. Now it is not reached at all, and the verbs work as before, because Claude Code calls them outside the sandbox.
  - **Known to the operator, and open:** an address the Mac gets while a session runs is not blocked until the next start; and a bot can sign in to another
    computer and from there back to the Mac, when both take a key of the agent. Remote Login off, or without the agent's keys in `authorized_keys`, closes both for SSH.
  - **Open with a proxy, which the operator accepted as a documented limit on 2026-12-30:** when a proxy is set (`HTTPS_PROXY` and the like), Claude Code hands names to that proxy unresolved. A name that the proxy leads back to this
    computer then reaches a local port. Addresses and `localhost` stay refused. A proxy set only in a startup file of the shell (`~/.zshenv`) does not count: Claude Code's own proxy never uses it, and a command cannot reach it directly (measured on macOS, 2026-12-30, 2.1.358). **The SSH agent therefore stays closed when a proxy is set**: in
    the environment, in `env` of Claude Code's own `.claude.json`, or in the settings of an administrator. A push over SSH fails then. Removing the variables was not chosen, because where a proxy is required Claude Code itself would have no network.
  - **Addresses that cannot be read stop no start** (the operator's decision, 2026-12-30). The session starts with loopback and the addresses that are known blocked, and without the SSH agent. A command can then
    reach a program here by an address Harnu does not know.
  - **Open on Linux, which the operator accepted as a documented limit on 2026-12-30:** all of `127.0.0.0/8` is this computer there, and only `127.0.0.1` is named. Through Claude Code's proxy a command reaches a program that listens on every address, by
    `127.0.0.2` or any other of them (measured with 2.1.358 on Ubuntu 26.04 on 2026-12-28, and on Linux again on 2026-12-30); one that listens on `127.0.0.1` only is not reached. No setting tried closes the range
    alone: the sandbox judges a name by the range its address is in, but an address written out only by exact entries (sandbox-runtime 0.0.84). In `deniedDomains`, `127.0.0.0/8` and `127.*` close nothing of it, and
    in the newer `sandbox.network.deny`, `127.*` closes every site. `127.0.0.1`, `localhost`, `127.1`, the mapped forms of `127.0.0.1` and names that lead to loopback are refused. The SSH agent is closed on Linux, so
    this gives no sign-in with its keys. The probe's `gap-proxy-loop-*` rows show when it closes.
  - A redirect from a website to a local address is refused for the four targets tried on macOS; before, two of them got through.
- The operator's own Claude settings, plugins and MCP servers do not load in Talk.
- The gate depends on Claude Code's sandbox. A CLI update can change it, so the probe runs before a
  release, and a bot run whose sandbox cannot start is refused by the CLI itself.
- A session resumed by hand outside Harnu is not protected: that is the operator acting.
- **Harnu's hooks are commands in a bot's session** (2026-12-31). Claude Code sends `http` hooks through the sandbox's proxy, and the gate blocks this computer there, so Harnu heard
  nothing from a bot that may run commands: no state, no "Needs you", no notices, no triggers. The block stays. A `command` hook runs outside the sandbox, as Harnu's own notes of a session's starts already did, so it is
  `curl` from the system's own folders, with nothing a bot can write or set: a fixed `PATH`, no `.curlrc`, no proxy. The text of the hook is in the settings file, which is closed to bots and read once.
  - The hook hands the event over and waits 0.2 s at most, so that events arrive in order. A Harnu that is closed costs about 0.04 s for each hook. One that hangs costs a session with commands a little it did not cost before, because the proxy
    refused at once and nothing arrived; it still gets the event when it answers within 5 s. Other sessions keep their `http` hooks.
  - **It needs `curl`** in `/usr/bin`, `/bin` or NixOS's `/run/current-system/sw/bin`. macOS has it; a Linux system may not. Harnu looks for it each time a bot starts. Without it the bot starts. Harnu hears nothing from a session that has commands, and its start raises one row in Needs you, which leaves when Harnu next looks and `curl` is there. A session without commands raises none: it has no sandbox and no proxy in the way, so there it gets the `http` hooks of any other session (measured, 2.1.358: all arrive but `SessionStart`, which Claude Code does not send that way). Their address stands in the same closed settings file.
    The rules of the gate hold all the same. Nothing of this was run on Linux.
  - The token is on the command line of `curl` while it runs. A command of a bot cannot see the programs outside its sandbox: macOS refuses it, and on Linux it has its own list.
    It is also in the session's own transcript, where Claude Code writes the text of each hook it ran (measured). `projects/` of Claude Code's folder is closed to bots, so they do not read it there. The attack script keeps no transcripts
    with `-p`, so it does not look there.
  - **The skills of bots' sessions are staged in a folder of their own**, `bot-skills/`, the one part of Harnu's data folder a bot reads. `skills/`, of all other sessions, is closed: with `doc-reader` on, a file there holds the token.
  - **`doc-reader` does not work in a bot's sessions** (the owner's decision, 2026-12-31), for two reasons. Its hook would have put that token where the bot reads. And Harnu itself, outside the sandbox, opens the file a bot names to count its lines, so the answer could tell a bot that a
    file closed to it is there and is long.
  - **So is Harnu's status line** (2026-12-31). An ordinary session finds it in the operator's settings, which a bot's session does not load, so the footer had no cost and context and offered a restart that could not help. The gate's settings now name one:
    `cat`, `date` and `printf` from the system's own folders, into Harnu's data folder, which is closed to bots for reading and writing. A status line that the project's settings name is not run (measured, 2.1.358, with one that does run in an ordinary session). It is left out when the operator has
    session telemetry off. The file is made once the whole text is there: made earlier, Harnu could read it empty.
  - **A compaction does not end a turn.** The start of a session now reaches Harnu from bots too, also the one Claude Code reports after a compaction, in the middle of a turn. Harnu keeps the state then. By hand, with `/compact`, an idle session stays idle.
- **What a bot can still read** (2026-12-25): every other file of the operator, documents and keys such as the ones in `~/.netrc`
  included, but not `~/.ssh` since 2026-12-26; what holds instructions in Claude Code's folder (`CLAUDE.md`, rules, skills, agents, commands, plugins) and the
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
  bots of that project; their routines wait, without a failed run, and go on by themselves when the folders are gone. The operator accepted that as a documented limit on 2026-12-26.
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
  - **What is left, which the operator accepted as a documented limit on 2026-12-26:** Harnu opens the folders once, before a start. A program a bot leaves running after its session can close them again, over and
    over. Measured on macOS: with no pause between two closings, 0 of 40 starts worked, for the other bots of the project and for those of a project inside it
    alike; with a pause of 0.2 seconds, 36 and 38 of 40. The message names the folder Harnu could not read, not the cause, and bots of projects outside it are not reached. Nothing is built against
    it here: Harnu does not end what a bot's session leaves running.
  - **Also left, and accepted the same day:** a program of a bot can give a folder such a list and then lock it. The tools of macOS cannot undo that, so it still stops the other
    bots there, and the message names the folder. A listing can show a bot as unreadable until its next start.
- **A program that does not run is told before the terminal opens** (2026-12-26). The terminal library of macOS ends such a session without a word, so Harnu first looks
  whether Claude Code is there and may run. On Linux the library prints a line of its own, `execvp(3) failed.: …`; Harnu knows a session that said
  exactly that line and nothing else, and adds the reason in its own words. A bot that starts a child gets the refusal at once, with its code. **What is left:** on
  macOS, a program that is there and may run, but that the system still ends at once, shows only the end of the session. A card whose child was refused at
  that point stays in progress, and only the child's terminal says why.
