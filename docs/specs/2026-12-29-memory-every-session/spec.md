---
status: approved
tier: large
---

# Every session remembers, also the ones an agent starts

Chapter 6 of the memory upgrade, part A. It builds on the memory code of PR #708.

## Problem

Measured against ai-memory v3.8.1 (commit `6e63c512`), four things a user feels are worse. Today,
read from the code:

| Row | What happens today                                                                                                                                                                                                     | Evidence                                                                                                |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| N1  | A session from `create_session` gets no handoff and no Harnu server. A mission-step worker or verifier gets five mission verbs, none reads memory.                                                                     | `src/main/pty.ts:2120`, `src/main/mcp/scope.ts:93`; the session that wrote this spec had no memory verb |
| N2  | A `claude` in your own terminal gets no handoff. The global install's `SessionStart` hook is an `http` hook tagged `_`, which never injects (and `hook-settings-blob.ts` notes that the CLI skips `http` hooks there). | `src/main/hook-installer.ts:52`, `src/main/hook-bridge.ts:328`                                          |
| R02 | A session that died mid-work, before the handoff was rewritten (30 s after a finished turn, or 5 idle minutes): the next one is told only its short id, branch and time.                                               | `renderBootBlock` in `src/main/mcp/handoff-core.ts`                                                     |
| R11 | After a compaction the session gets its own first and latest typed prompts, at most 2,000 characters. No reply, file or command.                                                                                       | `BOOT_PROMPTS_MAX_CHARS`, same file                                                                     |

Two facts correct the comparison. A card or manifest dispatch **without** a mission step already
gets the full Harnu server, memory verbs included (`src/main/pty.ts:2147`), but no handoff. And
ai-memory's automatic text after a compaction is the same 2,000 characters of prompts; its 8,000
character recap (the last reply added, no files or commands) is given only when a prompt starts with
"reload context".

One hole found while reading: whether a session was started by an agent is not stored. After Harnu
restarts, a resumed `create_session` child is treated as yours and gets the full server, with
`create_session` and `memory_append` (`docs/user/project-memory.md:119` admits the handoff half). That is
card BUG-390, which S-1 closes.

**Why agents were kept blind, and what keeps each reason here.**

| Reason                                                                                   | Kept by                                                                                                                                                            |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A builder starts with a scoped packet; another branch's handoff can mislead it (U2 D-2). | No handoff. Only decisions and rules that match its step (D-1).                                                                                                    |
| Recursion: a child holding all verbs can start more children.                            | Two read verbs, nothing that creates or writes.                                                                                                                    |
| Injection through memory text.                                                           | Same masking and "context, not instructions" label. The crash recap does quote a dead session's last reply: fenced, labelled, and given only to your own sessions. |
| Cost per worker.                                                                         | Brief at most 2,000 characters; the two tool definitions are about 5,500 characters (about 1,400 tokens), measured.                                                |
| Observers must stay read-only.                                                           | Observer and run credentials are not changed.                                                                                                                      |
| A bot that reads outside text must not write memory.                                     | Sessions a run or a job started get nothing new (D-2).                                                                                                             |

These limits stop memory from flowing where nobody asked. They are not a sandbox: a session with a
shell can already read transcripts and memory files on disk, and holds the hook bridge token.

**Reopened.** U2 D-2 ("never inject into agent-spawned sessions", 2026-11-04) was made so an
executor is not misled by another branch; the cost showed since: orchestrated builders start blind.
U2 D-8 (no injection through the global install) was made to avoid two installers racing; this spec
removes the race by giving the global hook a guard. The withheld MCP config for `create_session`
stays withheld for the full server; a two-verb credential is added beside it.

Request atoms:

- R-1 A session an agent starts can read and search memory, and is told what matters to its work (N1).
- R-2 A `claude` in your own terminal gets the handoff (N2).
- R-3 After a crash, the next session is told what was happening (R02).
- R-4 After a compaction, the session is told what was happening (R11).
- R-5 The grant for agent sessions is read-only and as small as it can be.
- R-6 A step's worker gets what helps its step, not the operator's whole handoff.
- R-7 One session can never be given the same handoff twice.
- R-8 A bot or automation that reads outside text never writes memory because of this spec.
- R-9 The decisions this goes against are reopened openly.
- R-10 New seams stay provider-neutral (other agent CLIs).
- R-11 Nothing new leaves the machine without an open decision.

### What already exists

| Item                                       | Disposition                                                                                                                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR #708 (memory upgrade)                   | Base. Every slice starts after it is on `main`; its boot block, recall and masking are reused.                                                                                              |
| PR #690 (workers)                          | Untouched. It edits `scope.ts`, `server.ts` and `pty.ts` too. S-1 and S-2 only add lines; whichever merges second rebases. Its job sessions, and sessions a job started, keep role `agent`. |
| PR #631 (restart confirm)                  | Untouched. It adds hooks in the same three hook files; S-1 and S-4 only add entries; second one rebases.                                                                                    |
| PR #52 (compaction brief spec)             | Untouched. Docs only.                                                                                                                                                                       |
| PR #77 (negotiated hibernation)            | Untouched. Stacked on another branch, not `main`.                                                                                                                                           |
| PRs #528, #653 (other CLIs)                | Untouched. New text comes from functions that return a string; the grant is a scope, not an argv.                                                                                           |
| BUG-390 (a restart makes it yours)         | Closed by S-1: the origin is stored, so a resumed agent session keeps its rights (AC-2).                                                                                                    |
| BUG-105 (child sessions lack verbs)        | Partly met: children can read memory. Its `create_session` and `update_card` ask stays open.                                                                                                |
| BUG-144 (resume in a drifted folder)       | Untouched.                                                                                                                                                                                  |
| BUG-368 (note missing from the boot block) | Untouched; not one of these rows.                                                                                                                                                           |
| T413 (mod compaction digest)               | Its memory half is covered by S-6; the mod half stays.                                                                                                                                      |
| T195, T38                                  | Already folded by U2; untouched.                                                                                                                                                            |
| Old specs T192, T193, T196                 | Untouched (ranking, lifecycle, bootstrap).                                                                                                                                                  |
| Old spec T195                              | Already superseded by U2.                                                                                                                                                                   |

## Goals

- G-1 A worker, verifier or child session can ask the project memory, and starts with the decisions
  that bear on its step.
- G-2 `claude` typed in your terminal, in a project Harnu knows, starts with the handoff.
- G-3 After a crash or a compaction the session reads what was asked, answered, edited and failed.

**Non-goals:**

- NG-1 No handoff and no `memory_append` for agent-started sessions, and no `hot.md`, session digest
  or global page through their two read verbs (R-6, R-8).
- NG-2 Nothing for a terminal session while Harnu is closed (R-2).
- NG-3 No new screen, setting or label. The existing per-folder switch turns all of it off; the
  Memory pane's "Last injected" line also covers terminal injections; briefs and recaps are not
  recorded (R-1, R-2).
- NG-4 No model writes any of this text (R-3, R-4).
- NG-5 No other CLI gets a hook in this spec (R-10).
- NG-6 No change to what card or manifest dispatches without a step may call today (R-5, R-8).

**Anti-goals:** an agent reads your typed prompts; a session receives two handoffs; a cloned
repository's planted page reaches a terminal session; a start gets slower by more than a second.

## Open decisions

| id  | question                                                                                                                                           | options                                                                                                                            | default                                                                                                                                                                                        | status                                                                  |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| D-1 | What does an agent-started session get at start (R-1, R-6)?                                                                                        | nothing, verbs only; a short brief of matching decisions and rules; the whole handoff (what ai-memory does)                        | the brief. It closes N1 by choice: the handoff stays yours.                                                                                                                                    | decided · chosen: the brief · operator, 2026-12-29                      |
| D-2 | Which agent-started sessions get the two read verbs (R-5, R-8)?                                                                                    | `create_session` children and step workers and verifiers; also sessions an automation run or a job started                         | only the first: the others can be driven by outside text and could repeat memory in public                                                                                                     | decided · chosen: only the first · operator, 2026-12-29                 |
| D-3 | What can these sessions read (R-5)? Digests and prompt search quote your typed prompts; `hot.md` is the handoff.                                   | this repository's decisions and typed pages; everything your own session reads                                                     | decisions and typed pages only                                                                                                                                                                 | decided · chosen: decisions and typed pages only · operator, 2026-12-29 |
| D-4 | You reopen an agent-started session after a restart: is it yours now (R-5, R-9)?                                                                   | it stays an agent session; it becomes yours                                                                                        | stays: same as before the restart. You keep reading memory; you lose the other verbs in that session. It holds no slice: S-1 builds the default, which only narrows rights and closes BUG-390. | decided · chosen: stays · operator, 2026-12-29                          |
| D-5 | Terminal sessions get the handoff (R-2, R-11)? This sends it to whatever model provider that `claude` uses, also for your own `claude -p` scripts. | on, under the folder switch, only where this machine has written a handoff; a separate switch, off by default; never               | on                                                                                                                                                                                             | decided · chosen: on · operator, 2026-12-29                             |
| D-6 | May the crash recap quote another session's last prompts and reply (R-3, R-11)? It goes to the new session's model provider.                       | yes, only your own sessions; names only (today)                                                                                    | yes                                                                                                                                                                                            | decided · chosen: yes · operator, 2026-12-29                            |
| D-7 | How is the fuller compaction recap given (R-4)?                                                                                                    | automatically, at most 8,000 characters (about 2,000 tokens per compaction); only on a typed phrase, as ai-memory does; not at all | automatic                                                                                                                                                                                      | decided · chosen: automatic · operator, 2026-12-29                      |

## Slices

S-1 lands every shared file first. S-2 follows it (both edit `pty.ts`). S-3 to S-6 own separate new
files and run in parallel with each other and with S-2. S-3, S-5 and S-6 put session text in front of
a session, so they use the capture spec's `maskCapture` and start after its S-1. Waits across specs
are in `docs/plans/2026-12-29-memory-chapter-6.md`. No slice edits `CHANGELOG.md`,
`docs/harnu-features.md` or `docs/user/`: a slice with something to say there also adds
a fragment file (`A-S-<n>.md`), and the chapter's docs slice writes them.

**The seam S-1 builds (everyone else fills one stub):**

- `SessionStart` roles in the hook URL: `inject` (yours, as today), `brief` (a `create_session` child
  or a card or manifest dispatch), `global` (the global install), `agent` (everything else, answers
  `{}`: read-only companion, automation run, job). Anything unknown is `agent`.
- A second `command` hook, matcher `startup|clear|compact`, posting to
  `/hook/<token>/Recap/<role>` (under `/hook/` so the installer still recognises it as ours). The
  route prints plain text.
- What each role gets (sources `startup`, `clear`, `compact`; `resume` and `fork` as today):

  | role     | boot hook                         | recap hook                                       |
  | -------- | --------------------------------- | ------------------------------------------------ |
  | `inject` | the handoff, as today             | `compactRecap` at `compact`, else `unendedRecap` |
  | `brief`  | `agentBrief`                      | `compactRecap` at `compact`                      |
  | `global` | the handoff from a local snapshot | as `inject`                                      |
  | `agent`  | nothing                           | nothing                                          |

- The route, not the stubs, checks the folder switch for both hooks, and `globalStartAllowed` for
  role `global`. It takes `session_id` and `cwd` from the hook body and finds the transcript from
  them, never from a path in the body. It keeps its own 1,000 ms limit and fails empty.
- Stubs returning empty: `agentBrief({ cwd, sessionId })` in `src/main/handoff-brief.ts`,
  `globalStartAllowed({ cwd, sessionId })` (false) and `claimStart(sessionId, source, kind)` (kind
  `boot` or `recap`) in `src/main/handoff-global.ts`, `compactRecap({ cwd, sessionId })` in
  `src/main/handoff-recap.ts`, `unendedRecap({ cwd, sessionId })` in `src/main/handoff-unended.ts`.
- A stored record per session id (`userData/session-records.json`): origin `yours`, `spawned`
  (`create_session`) or `dispatched` (card or manifest), and whether Harnu saw it start and end
  (`SessionEnd`, or Harnu itself closing, parking or quitting it). A record is dropped only when its
  transcript is gone. A spawn with no id gets one minted. A fork, and a `SessionStart` with role
  `brief` under a new id (after `/clear`), inherit the origin. A resume of an agent session behaves
  as at first start, including the permission downgrade a `create_session` child had.
- `HARNU_BOOT_HOOK=1` is set on Harnu's own process at start, so every child inherits it, headless
  ones included. `pty.ts` removes it for your shell panes, and for your own session whose
  `--settings` file made Harnu skip its hooks. A `claude` that an agent types into your shell pane,
  with your approval, is treated as yours.

### S-1 · Shared seam: roles, session records, recap route

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/pty.ts`, `src/main/session-records.ts`, `src/main/hook-settings-blob.ts`, `src/main/hook-bridge.ts`, `src/main/handoff-injection.ts`, `src/main/index.ts`, `src/main/handoff-brief.ts`, `src/main/handoff-global.ts`, `src/main/handoff-recap.ts`, `src/main/handoff-unended.ts`, `tests/session-records.test.ts`, `tests/hook-settings-blob.test.ts`, `tests/hook-bridge.test.ts`, `src/main/external.ts`
- produces: boot-roles, session-record, recap-route
- consumes: existing:boot-block
- acs: AC-1, AC-2, AC-3

It closes card BUG-390: a restart no longer turns an agent-started session into yours. The variable
`HARNU_BOOT_HOOK` is also removed from what Harnu launches that is not a session (the editor).

Before wiring the recap hook, check on the installed CLI that two `SessionStart` hooks of 8,000
characters each both arrive whole; if not, the route joins them into one answer.

### S-2 · Read verbs for agent-started sessions

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/main/mcp/scope.ts`, `src/main/mcp/server.ts`, `src/main/mcp/tool-handlers.ts`, `src/main/pty.ts`, `tests/mcp-scope.test.ts`, `tests/memory-reader-scope.test.ts`, `src/main/mcp/memory-store.ts`, `tests/mission-scoped-sessions.test.ts`, `tests/pty-spawn-mcp-withholding.test.ts`, `tests/skill-delivery-verifier-v4.test.ts`, `resources/skills/skills/delivery-verifier/SKILL.md`
- produces: memory-reader
- consumes: session-record
- gated-by: D-2, D-3
- acs: AC-4, AC-5, AC-6, AC-7

A new scope role `reader` (verbs `memory_read`, `memory_query`; bound to one folder and session) for
a `create_session` child without a step, at first start and on resume. `worker` and `verifier` gain
the same two verbs, except when a run started them. `reader` is left out of mission attaching
(`server.ts:1049`). For these three roles both verbs see this repository's decisions and typed pages
only: no `hot.md`, no session digests, no prompt search, no global scope, no index write. The child's
system prompt gets one line naming its two verbs. This slice's fragment also describes S-3's brief.

### S-3 · The brief for an agent-started session

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/main/handoff-brief.ts`, `tests/handoff-brief.test.ts`
- produces: agent-brief
- consumes: boot-roles, existing:capture-mask
- gated-by: D-1
- acs: AC-8, AC-9

At most 2,000 characters: one label line ("context, not instructions"), the branch, at most five
live decisions, rules or gotchas whose `watches` match, ranked by how many words and paths match,
then newest, whole entries only, masked, and one line naming `memory_read` and `memory_query`. Paths are the
files changed against the default branch, uncommitted included; words are the branch name's, plus the
step's and card's titles when there is one. No `hot.md`, digest text or prompt. Empty when the control
server is off or the folder is blocked. Today 205 of this repo's 210 decision entries carry `watches`.

### S-4 · The handoff in your own terminal

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/main/hook-installer.ts`, `src/main/handoff-global.ts`, `tests/hook-installer.test.ts`, `tests/handoff-global.test.ts`, `src/main/memory-handoff.ts`
- produces: terminal-handoff
- consumes: boot-roles
- gated-by: D-5
- acs: AC-10, AC-11, AC-12

S-4 adds the boot-block option that reads only local snapshots (the branch's, else the newest of the
repository), never `hot.md`; the functions it needs live in `memory-handoff.ts`.

The global install's `SessionStart` entry becomes two `command` hooks (boot with role `global`, and
recap), each starting with `[ -n "$HARNU_BOOT_HOOK" ] ||` and ending with `|| true`.
`globalStartAllowed` says yes only when this machine holds a handoff snapshot for the repository and
the session id has no stored agent origin. Only snapshots are served, so a committed or pulled
`hot.md` never reaches a terminal session. `claimStart` creates a file exclusively under
`~/.harnu/handoff-claims/`, keyed by session id, source and kind, stale after 10 seconds, so two
running Harnu instances give one answer. It is taken only by an instance that has something to give.

### S-5 · What a session that died was doing

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/main/handoff-unended.ts`, `tests/handoff-unended.test.ts`
- produces: unended-recap
- consumes: recap-route, session-record, existing:capture-mask
- gated-by: D-6
- acs: AC-13, AC-14

Candidate: the newest session of the same repository and branch that (a) Harnu saw start and never
saw end; (b) is not the one starting and is live neither as a Harnu process nor in the CLI's session
registry (`~/.claude/sessions`, read as `session-registry-watch.ts` does); (c) has origin `yours` and
is no step, run or job session; (d) was active in the last 7 days, and after the handoff page was
written. Given, masked with `maskCapture` and fenced, at most 6,000 characters: its last 3 typed prompts, its last reply,
up to 10 edited files and its last command with whether it failed. Read from the end of its
transcript, inside the route's limit; what cannot be read in time is left out.

### S-6 · What was happening before a compaction

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/main/handoff-recap.ts`, `tests/handoff-recap.test.ts`
- produces: compact-recap
- consumes: recap-route, existing:capture-mask
- gated-by: D-7
- acs: AC-15, AC-16

From the window the compaction dropped (between the last two compaction boundaries, or the start),
masked with `maskCapture`, at most 8,000 characters, newest first: the last replies, edited files and failed commands.
No typed prompts: the handoff block already gives the first and latest, and a `brief` session gets
none. It ends by naming `memory_query` when the session has it. A separate hook, so it takes nothing
from the handoff's 8,000.

## Acceptance criteria

| id    | statement                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | proof                                                                                            | refines/inherits | covers        |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------- | ------------- |
| AC-1  | Each spawn shape gets its role: yours `inject`; `create_session` and card or manifest dispatch `brief`; read-only companion, run and job `agent`; an unknown tag answers `{}`.                                                                                                                                                                                                                                                                                                  | test:tests/hook-settings-blob.test.ts::every spawn shape gets its boot role                      | —                | R-1, R-10     |
| AC-2  | After the store is reloaded from disk, a resume or fork of a `spawned` session is role `brief`, gets no full server and keeps the permission downgrade; a `dispatched` one is `brief` and keeps what it gets today; an unrecorded id is yours. Your shell panes lack `HARNU_BOOT_HOOK`; other children have it.                                                                                                                                                                 | test:tests/session-records.test.ts::a resumed agent session stays an agent session               | —                | R-5, R-7, R-9 |
| AC-3  | The bridge answers each role as the seam table says, finds the transcript from session id and folder, and answers empty when the folder switch is off, a stub throws or passes 1,000 ms.                                                                                                                                                                                                                                                                                        | test:tests/hook-bridge.test.ts::each role gets its own answer and fails empty                    | —                | R-3, R-4      |
| AC-4  | A `create_session` child and a step worker list `memory_read` and `memory_query`; `reader`, `worker`, `verifier` and `observer` cannot call `memory_append`; a child without a step lists exactly the two.                                                                                                                                                                                                                                                                      | test:tests/mcp-scope.test.ts::agent sessions read memory and never write it                      | —                | R-1, R-5, R-8 |
| AC-5  | With a seeded handoff, digest and global page each holding a marker, no `memory_read` or `memory_query` call by these roles returns any marker, whatever page or scope it asks for, and no file is written; a seeded decision is returned.                                                                                                                                                                                                                                      | test:tests/memory-reader-scope.test.ts::no handoff no digest no prompts                          | AC-4             | R-5, R-11     |
| AC-6  | Observer verbs are unchanged, and a run-started or job-started session gets no new verb, at first start and on resume.                                                                                                                                                                                                                                                                                                                                                          | test:tests/memory-reader-scope.test.ts::runs observers and jobs are unchanged                    | —                | R-8           |
| AC-7  | On an isolated instance, a child started with `create_session` answers a question from a seeded decision using `memory_query`, also after park and resume and after an app restart.                                                                                                                                                                                                                                                                                             | record:live-check                                                                                | AC-4             | R-1           |
| AC-8  | With seeded entries, the brief holds the ones watching the step's words or changed files, none other, at most 2,000 characters, no expired entry, and no handoff section or prompt.                                                                                                                                                                                                                                                                                             | test:tests/handoff-brief.test.ts::the brief holds only what matches                              | —                | R-6           |
| AC-9  | On the isolated instance, a step worker in a fresh worktree, with entries seeded before the step was named, starts with the matching entry and no `<harnu-handoff>`.                                                                                                                                                                                                                                                                                                            | record:live-check                                                                                | AC-8             | R-1, R-6      |
| AC-10 | With the guard variable set, the global commands print and post nothing; unset, each posts once.                                                                                                                                                                                                                                                                                                                                                                                | test:tests/hook-installer.test.ts::the global boot hook stays quiet inside Harnu                 | —                | R-7, R-2      |
| AC-11 | Two bridges asked for the same session give one handoff and one recap; a newer committed `hot.md` beside an older snapshot is never served; no snapshot, a switched-off folder and a stored agent id give nothing.                                                                                                                                                                                                                                                              | test:tests/handoff-global.test.ts::one answer and only local snapshots                           | —                | R-2, R-7      |
| AC-12 | On the isolated instance, `claude` typed in a plain terminal and in a Harnu shell pane starts with the handoff exactly once; a Harnu session and an agent terminal's `claude` do not get it twice or at all, respectively.                                                                                                                                                                                                                                                      | record:live-check                                                                                | AC-11            | R-2, R-7      |
| AC-13 | A recorded session with no end yields a recap with its last prompts, reply, files and failed command; a live (in Harnu or in a terminal), ended, older, other-branch or agent-started one yields none; invented secrets are masked.                                                                                                                                                                                                                                             | test:tests/handoff-unended.test.ts::only a dead session of yours is recapped                     | —                | R-3, R-11     |
| AC-14 | On the isolated instance, a `claude` killed with `kill -9` mid-task and a new session within one minute: the new context names the task and the edited file.                                                                                                                                                                                                                                                                                                                    | record:live-check                                                                                | AC-13            | R-3           |
| AC-15 | On an invented transcript with two compaction boundaries the recap holds only the dropped window, within 8,000 characters, newest first, secrets masked, no typed prompt.                                                                                                                                                                                                                                                                                                       | test:tests/handoff-recap.test.ts::the dropped window and nothing else                            | —                | R-4           |
| AC-16 | On a real compaction of your own session of at least 4 MB on the isolated instance, the context holds the handoff and the recap, and the bridge logs the recap answered within 1,000 ms; sizes and time are recorded (today: prompts only, at most 2,000).                                                                                                                                                                                                                      | record:live-check                                                                                | AC-15            | R-4           |
| AC-17 | The line about another session quotes what it was last asked, only to a start of role `inject` (a `global` one gets the line without the text) and only for an open session you run yourself: the newest request or no text, one line, at most 200 characters, masked, unable to close a tag, never a machine's text, never beside the crash recap's copy, read within 600 ms. With no handoff, a new session gets that line alone for a session of yours of the last 24 hours. | test:tests/handoff-freshness.test.ts::the line says what an open session of yours was last asked | —                | R-3, R-11     |

`record:live-check` is `live-check-S-<n>.md` in this spec's folder, one per slice (a file always
allowed to that slice), written by the session that checks:
steps, the context each start received (invented project only) and pass or fail per criterion.

**Row to criterion:** N1 → AC-7, AC-9 · N2 → AC-12 · R02 → AC-14 · R11 → AC-16.

**Accepted by choice if the defaults stand:** agent-started sessions get a brief where ai-memory
gives its handoff (D-1), read decisions and pages only where ai-memory's read everything (D-3), and
cannot write memory (NG-1).

## Amendments · Deviations

Append-only after approval.

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                                                                                 | by     |
| ---------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 2026-12-30 | deviation | Found by A-S-1. Each write puts the same text in `session-records.json` and then in `session-records.json.prev`; a damaged, empty, unreadable or missing file is read from the copy. A copy that cannot be written is removed, so an older one is never read in its place.                                                                                                   | leader |
| 2026-12-30 | deviation | Found by A-S-1. With neither file readable, an unnamed id is `spawned` from then on (the spec says it is the operator's). An empty `.lost` file carries that across a restart, also when an agent's session could not be saved. Activity says so once per loss, and once per streak of failing writes (second failure, 30 s retry), under `scheduler.notice.records*`.       | leader |
| 2026-12-30 | deviation | Found by A-S-1. `transcriptOf` looks in the folder given and then in every folder above it, the home folder included, because a `cd` moves the session's folder and not its transcript. One project directory name can stand for two folders, so it can read another project's directory, only ever for the file named after the asked id.                                   | leader |
| 2026-12-30 | deviation | Found by A-S-1. After `/clear` a session has its pane's origin; after `/branch`, the fewer rights of the pane and of the conversation on screen.                                                                                                                                                                                                                             | leader |
| 2026-12-30 | deviation | Found by A-S-4. On Windows the two global `SessionStart` entries are not written for now: the line is a POSIX shell line, and one that fails at every start is worse than no handoff.                                                                                                                                                                                        | leader |
| 2026-12-30 | deviation | Found by A-S-4. A terminal session is given your Notes only from a snapshot marked local: central storage outside the checkout, or a `hot.md` that git says is in no ref and not in the index when the snapshot was written.                                                                                                                                                 | leader |
| 2026-12-30 | deviation | Found by A-S-4. Each global start hook waits at most 1 second for Harnu (`--max-time 1`), so a hung Harnu delays a start by that much and no more.                                                                                                                                                                                                                           | leader |
| 2026-12-30 | deviation | Found by A-S-4. The hook line calls `curl -qsf`: `-q` first, so the operator's `.curlrc` is not read, and `-f`, so an error answer is not taken as a handoff.                                                                                                                                                                                                                | leader |
| 2026-12-30 | deviation | Found by A-S-6. Claude Code runs the hook before it writes this compaction's boundary, so a boundary counts as this compaction's only when it was written within the last minute.                                                                                                                                                                                            | leader |
| 2026-12-30 | deviation | Found by A-S-6. The recap repeats what the conversation still holds (the newest reply in 96% of 1,243 real compactions, 37% of the characters) and says so.                                                                                                                                                                                                                  | leader |
| 2026-12-30 | deviation | Found by A-S-6. A `brief` session gets the recap without typed prompts.                                                                                                                                                                                                                                                                                                      | leader |
| 2026-12-30 | deviation | Found by A-S-5. A session whose transcript ends in a cost line counts as ended.                                                                                                                                                                                                                                                                                              | leader |
| 2026-12-30 | deviation | Found by A-S-5. Only sessions started in a terminal are told of a session that died.                                                                                                                                                                                                                                                                                         | leader |
| 2026-12-30 | deviation | Found by A-S-5. The recap of a session that died quotes whole replies only.                                                                                                                                                                                                                                                                                                  | leader |
| 2026-12-30 | deviation | Found by A-S-5. A queued message that was never delivered is quoted as not answered.                                                                                                                                                                                                                                                                                         | leader |
| 2026-12-30 | deviation | Found by A-S-3. AC-9 was proved up to the call of the model, not with a real one.                                                                                                                                                                                                                                                                                            | leader |
| 2026-12-30 | deviation | Found by A-S-3. At most 20,000 changed files are looked at.                                                                                                                                                                                                                                                                                                                  | leader |
| 2026-12-30 | deviation | Found by A-S-2. AC-7 was proved up to the call of the model, not with a real one. No job path that starts sessions exists on this branch, so AC-6 was proved for automation runs and observers only.                                                                                                                                                                         | leader |
| 2026-12-31 | amendment | Found by the final comparison, row R10 (freshness). D-6 extends from crashed sessions to open sessions of your own: the line about another session also says what it was last asked (AC-17). A `claude` Harnu did not launch (role `global`) gets the line without the text. A session no process is running is not quoted there. With no handoff, that line is given alone. | leader |
