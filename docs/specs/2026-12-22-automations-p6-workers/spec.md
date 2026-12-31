---
status: approved
tier: complex
prd: docs/prds/automations.md
mockup: docs/design/automations/
card: T27
---

# Automations P6: workers, hand off a PR and forget it

## Problem

A PR that is open still needs someone until it merges: a check turns red, a teammate asks for a
change, the base moves. Today the operator watches it, or an automation polls it with no memory of the
last run (PRD §3.3 counts 96 runs in two days against three useful wakes). Phases 4 and 5 shipped the
screen and the events. What is missing is the thing they were built for: a session with one goal that
sleeps with no process, wakes on an event, and is ended by Harnu when a fact is true.

PRD §3.2, §5.2, §7.7, §7.12, §7.15 and §8.1 to §8.5 are the source of truth for behaviour, layout and
copy. This spec fixes how it is built, what ships now, and where the operator's answers of 2026-12-22
change the PRD (listed under Amendments).

Request atoms (card T27):

- R-1 Hand a session's PR to a worker with goal, PR and brief already filled in (PRD AC-23).
- R-2 A worker sleeps with no process and wakes only on the events of its deal (PRD AC-24, AC-25).
- R-3 Its own push or comment never wakes it (PRD AC-26).
- R-4 Harnu ends it on a fact, with no model, also when the fact happened while closed (PRD AC-27).
- R-5 It stops at 7 days or 10 wakes and asks for more (PRD AC-28).
- R-6 A long conversation continues in a new session that knows the goal, the done and the open
  (PRD AC-29).
- R-7 _End it_ changes nothing on GitHub or in git (PRD AC-30).
- R-8 Sessions start and finish workers through `start_worker` and `finish_worker`; `create_worker`
  keeps meaning "automation".
- R-9 The screen, project views, sidebar, footer, Needs you and Your move show workers.
- R-10 Only collaborators with push access can wake a worker with a review or comment (operator).
- R-11 A worker shares its folder with other sessions: it waits its turn, and settles uncommitted
  changes with the other session by message instead of asking the operator (operator).

## Goals

- G-1 The operator hands off a PR in one dialog and hears from it only when it needs them or is done.
- G-2 No wake is lost: a wake with no window, no free slot or a busy folder waits on disk.
- G-3 No wake is wasted: bursts join, the operator's own activity and strangers' text wake nothing.
- G-4 A worker never commits, stashes or discards changes that are not its own.

**Non-goals:**

- NG-1 A mission step dispatched to its own session does not become a worker, so missions run as they
  do today: follow-up card (R-2, R-5; D-3).
- NG-2 The automation dialog's _Do → Start a worker_ stays hidden: follow-up card (R-8; D-3).
- NG-3 No ideas (phase 7) and no bots (phase 8) (R-9).
- NG-4 No waking with no window: wakes queue (R-2; PRD D-13).
- NG-5 No merge by a worker, no worker started by a worker or by an automation's run
  (R-4, R-8; PRD §13).
- NG-6 No list of extra people or review bots who may wake a worker (R-10).
- NG-7 No wake for "branch changed by {login}" (PRD §10). The PR read does not say who pushed. The
  worker fetches at every wake, and a red check or conflict the push causes wakes it anyway (R-2).

**Anti-goals:** the operator opens the screen every day to check on workers; a worker and a session
overwrite each other's work; two agents message each other in a loop.

## Slices

### The job

`WorkerJob` is PRD §8.1's type, in `src/main/automations/jobs-types.ts`, plus:

```ts
interface WorkerJobExtra {
  /** Wakes not delivered yet, oldest first. Survives a restart. */
  queue: {
    key: string
    /** `reply` and `no-answer` continue the wake that asked: they are not counted. */
    kind: 'event' | 'message' | 'reply' | 'no-answer'
    line: string
    at: number
    also?: string[]
    /** The body of a `message` or `reply`, at most `message_session`'s 4 KiB. */
    text?: string
  }[]
  /** Why the queue is not moving; the card's "now" line reads it. */
  waiting?: 'window' | 'slot' | 'folder' | 'usage-limit'
  seenKeys: { key: string; at: number }[]
  /** The uncommitted changes the worker itself made, never another session's (§ Sharing the folder). */
  tree?: { path: string; hash: string }[]
  /** The turn in progress: what was someone else's when it started. Gone when the turn ends. */
  turn?: { startedAt: number; foreign: { path: string; hash: string }[] }
  /** Changes of others it already asked about: not asked again while path and hash are the same. */
  asked?: { path: string; hash: string }[]
  /** An unanswered message to another session (§ Sharing the folder). */
  talk?: { sessionId: string; askedAt: number; sent: number }
  contextPercent?: number
}
```

Stored in `<userData>/workers.json` as `{ version: 1, jobs }` through the same queued, atomic writer as
`automations.json`; an unknown version opens read-only. A finished job is kept 90 days.

The state machine is pure (`jobs-core.ts`): `(job, input, now) → { job, effects }`. Inputs are events,
turn ends, a question asked or answered, messages, facts, operator actions, the 30 s beat and boot;
effects are start, wake, park, notice. Facts are judged before wakes, so a merge that arrives with a
comment ends the worker and wakes nothing.

### Ends when

| Kind      | The fact                                                                                             | Read from                   |
| --------- | ---------------------------------------------------------------------------------------------------- | --------------------------- |
| `pr`      | Merged; or closed, which ends it as "Closed, not merged"                                             | The shared reader's `prs()` |
| `checks`  | The branch's PR is green N times in a row; each count is a new completion, and any red resets it     | The same read               |
| `step`    | The step derives as done                                                                             | The mission pass of phase 5 |
| `card`    | The card's status is `done`                                                                          | The board watch of phase 5  |
| `confirm` | The operator presses **Yes, end it** after `finish_worker`; **Not yet** returns the worker to asleep | The operator                |

A PR that left both of the reader's lists while Harnu was closed is read once by number at boot.

### Wakes when

Workers are a second consumer of phase 5's sources. A live job adds its repo to the reader's demand, so
a worker and ten automations on one repo still cost one read (PRD AC-19).

| Wake               | Detected by                                                                                                                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Check turns red    | `prDiffEvents` on the job's PR                                                                                                                                                                                                                         |
| Conflict with base | `mergeable` moves to `CONFLICTING`, or the head of a conflicting PR moves; `UNKNOWN` is ignored and keeps the last known value                                                                                                                         |
| Review or comment  | When the PR's `updatedAt` moves, conditional reads of `pulls/{n}/reviews`, `pulls/{n}/comments` and `issues/{n}/comments`, through the reader's `rest()` and the page walk of `github-confirm.ts` (below). New ids are filtered by **Who may wake it** |
| A time of day      | The 30 s beat and `times-core.ts`                                                                                                                                                                                                                      |
| Step changes       | The mission pass                                                                                                                                                                                                                                       |
| No answer          | The 30 s beat, 15 minutes after `talk.askedAt` (§ Sharing the folder)                                                                                                                                                                                  |

**Every page is read.** `rest()` reads one page and these lists come oldest first, so S-2 exports the
page walk of `github-confirm.ts` and uses it for all three: the two comment lists with `since`, every page
by `next`, and the reviews from the last page back. A failed page fails the read, which is tried again on
the next poll and marks nothing as seen.

**Who may wake it (D-1, D-2).** The author of a review or comment must be in the repo's
`collaborators?permission=push` read and must not be the operator's own `gh` login. Everything under
that login, the worker's own work included, wakes nothing. When the collaborators cannot be read, no
comment wakes it and the detail screen says why; red checks and conflicts still do. An approval with no
body wakes nothing when only the merge is missing.

**The line** is ids, enum values, shas and logins that pass `safeToken` (PRD §5.2). Events within
30 s join into one wake (D-6). Events during a turn become one wake after it ends.

**Harnu was closed.** At boot each job's stored `facts` are compared with the first read. Finish facts
are judged first; what is left becomes at most one wake. A job that was working, or was in Needs
you for a question or a permission prompt, gets one wake, "Harnu was closed while you were working": its
process is gone, and the prompt with it. Its Needs you row closes and it asks again if it still needs to.

### One wake

1. Take the head of the queue when: the job is asleep, fewer than 2 workers are awake (a pool of its own,
   PRD D-4), a window is open, the usage limit is not reached, and no other session is working in the same
   folder. Otherwise set `waiting` and keep the queue.
2. If `wakeCount` has reached the limit, go to Needs you (`limit`) without waking. A `reply` or
   `no-answer` skips this step. The days are not checked here but on the 30 s beat and at boot, after the
   finish facts, so a quiet PR reaches its limit too; a worker that is working goes to Needs you when its
   turn ends. **Give it 5 more wakes** adds 5 wakes, and 2 days when the days ran out.
3. If `contextPercent` is over 60, start a new session from a summary (§ Brief and summary). Else deliver
   the line with `deliverUserTurn`, which resumes a parked session without selecting it. `WakeGesture`
   gains `worker-event`.
4. Count the wake (not a `reply` or `no-answer`) and remove it from the queue only when delivery answers
   `delivered`. A failed delivery stays queued and backs off as phase 1's transient failures do.
5. When the turn ends with nothing queued, record `contextPercent`, then park the session at once. A
   session the operator has on screen is parked when they leave it.

Three real failures in a row stop the worker. A pending permission prompt or question keeps its
process, because parking would discard it; it does not hold one of the 2 slots.

**A question** is a pending `AskUserQuestion` or `ExitPlanMode`. Harnu reads it with
`pendingHumanGate` (`your-move/source-gate.ts`), whose `PendingGate` gains the question's `options`. It looks
on the session's `needs-input` edge, and on the 30 s beat for each working worker whose transcript grew since
the last look, because the CLI does not raise that edge for every question. The worker goes to Needs you as
`worker-question` with the question and its options. The answer returns it to Working. The standing
instructions say to ask only this way: a question written in prose ends the turn like any other, and the
worker is parked.

A turn the operator types is not a wake and does not count. Worker sessions join `tick-sessions.ts`, so
they never fire a session trigger.

### Sharing the folder

A worker runs in a new session in the same folder as the session that handed it off, which stays open
(D-4). Two rules keep them apart.

**Turns.** A wake waits while another session in that exact folder is working, and the card says so.

**Uncommitted changes.** `tree` holds only the worker's own changes. Harnu takes `git status` when a turn
of the worker's session starts, whether a wake, a message or the operator started it, and keeps what is
not in `tree` as `turn.foreign`. A path joins `tree` only if it is not in `turn.foreign`, and either one
of the worker's file tools wrote it, or it changed during one of the worker's shell calls while no other
session worked in the folder. The writes come from phase 5's `run-ledger.ts`, which gains the worker's
turns. Everything else is someone else's, and stays so on every wake until it leaves `git status`. A path
of the worker's whose hash changed outside its turns is someone else's too.

**An interrupted turn.** The ledger is in memory only, so `tree` is written to disk after each file tool and
each shell call, not at the end of the turn. A turn cut off by Esc, a crash or closing Harnu keeps what it
had recorded. Only the changes of a shell call that never finished stay someone else's.

Before a wake, Harnu compares `git status` with the job's `tree`. Changes the
worker did not leave there add `· uncommitted changes · session <id>` to the line. The id is the
session that handed off, else the one most recently active in that folder. The worker's standing
instructions then say: message that session, ask whether it will commit, wants them left alone, or is
done with them, and end the turn.

- **Sending.** The worker calls `message_session`. Today that verb refuses a session the operator opened
  (`RECIPIENT_OPERATOR_OWNED`), which is the usual hand-off case. A call on a worker's credential may
  reach such a session when it is in the worker's exact folder, and nowhere else. A parked recipient is
  woken as today, but the wake keeps its origin. Today `session-host.ts` stamps a session with no recorded
  origin as `agent` on a background wake, which would open an operator's session to every agent. The wake
  keeps the origin `pty.ts` already holds, and an unknown one is `operator`. The message names the worker
  and its goal, and says it is not the operator.
- **Replying.** The other session answers with `message_session` to the worker's session id, given in the
  message. The reply wakes the worker as a continuation: it takes a slot but not one of the 10 wakes.
- **Where a reply waits.** `message_session` looks the recipient up in the job store first. For a live
  worker that is not working it wakes nothing: it stores the text in `queue`, answers
  `{ ok: true, queued: true }`, and step 1 of § One wake delivers it when a slot and the folder are free.
  The replying session is usually still working in that folder, so this is the normal path. A reply goes
  ahead of waiting events, and its text goes to the worker's inbox as `message_session` sends it today,
  never into the wake line. A message to a worker that is working is sent at once, as today, unless it has
  a question open or a `talk` is open: then it waits in the queue too. The transport does not say who sent
  a message, so while a `talk` is open the first message is the reply and closes it; with none open, a
  message is a normal wake and counts.
- **Bounds.** At most 2 messages per wake, its continuations included, and one open question at a time.
  The message is input to the other session, never permission: its own rules decide whether it commits.
- **No answer.** After 15 minutes with no reply stored, the beat closes the `talk` and queues a
  `no-answer` wake, `[harnu-wake] no answer · session <id>`. It takes a slot but not one of the 10 wakes.
  The worker then works around the changes, as it does at once when no session is left to ask. It asks the
  operator only when its fix needs those same files (D-7).
- **Asked once.** Changes it asked about go to `asked`. Later wakes still name them as not its own, but it
  does not ask about them again unless a path is new or its hash changed.

Whatever the answer, the worker commits only paths it changed itself, by name. It never runs
`git add -A`, `git stash`, `git checkout --` or `git reset --hard` over changes that are not its own.

### Brief and summary

One headless Haiku call (D-5), isolated like Your move's judge (`your-move/gate.ts`: no tools, no
settings, no MCP, prompt on stdin), over the tail of the transcript. It has two uses:

- **Hand-off.** The dialog opens at once with goal, finish and wakes. The brief shows a loading state,
  then fills in. Text the operator typed first is never replaced. Start does not wait for it.
- **Past 60%.** Before the fresh session starts, the call returns `done` and `open`. The first prompt is
  goal, deal, `done`, `open` and the wake line. The old session stays in the job's history.

If the call fails or takes over 60 s, plain facts are used: PR, branch, the last wakes and the last
assistant message. The summary is marked as written from a transcript, so it is context, not orders.

### Verbs

| Verb                             | Behaviour                                                                                                                                                            |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start_worker`                   | `{ folder, goal, finish, brief?, wakes?, limits?, sessionId? }`. Free, like `create_session`, because it has the same power. ACK `{ ok, workerId, state, waiting? }` |
| `finish_worker`                  | `{ workerId, summary }`. Only on that worker's credential and only for `confirm`. Files "Is it done?"; ends nothing                                                  |
| `list_workers`                   | Each row gains `kind: 'worker' \| 'automation'`; a worker row has goal, state, finish, wakes and `waiting`                                                           |
| `update_worker`, `delete_worker` | Accept a worker's id. `update_worker` may set goal, brief, wakes and limits. `delete_worker` ends a live worker and still always confirms                            |
| `message_session`                | The same-folder reach above, for a worker's credential only. To a live worker that is not working it answers `queued: true` and waits its turn                       |

Refusals: `WORKER_LIMIT` (5 live per starting session, 20 in all), `WORKER_EXISTS` with the first worker's
id (same PR), `WORKER_CANNOT_START_WORKER`, `RUN_CANNOT_START_WORKER` (any automation's run: the sessions
it starts hold no Harnu verbs, and a worker would), `NOT_A_CONFIRM_WORKER`.

A session a worker starts, with `create_session` or a card its manifest stamps, is withheld as a run's is
(`tick-sessions.ts`): it gets no Harnu config at its first spawn or at any resume, so it cannot start a worker
either. Today only a run's children are, and any other `create_session` child gets the full config when it is
resumed.

Each worker session holds a credential that names its job, minted as phase 5 mints a run's. An `observe`
run may only list.

### Screen

Layout, sizes, copy and motion are PRD §7.7, §7.12, §7.14, §7.15 and §7.16, already drawn in
`docs/design/automations/screens/worker.html` and `overview.html`. Not drawn, and added to `design.md`
and both locale files before use: the now-lines for `waiting: folder` ("Waiting for another session in
this folder") and for an open `talk` ("Asked another session about its uncommitted changes"), the
brief's loading state, and the note for unreadable collaborators.

Needs you gains the kinds `worker-question`, `worker-approval`, `worker-limit`, `worker-stopped` and
`worker-confirm`. Each is one Your move card through `source-automations.ts`; clearing one clears the
other. `source-gate.ts` skips worker sessions, so a question makes one card, not two. Finishing sends one
notice, unless GitHub's `merged_by` is the operator's login (PRD D-5).

### S-1 · The job store and state machine

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/automations/jobs-types.ts`, `src/main/automations/jobs-store.ts`,
  `src/main/automations/jobs-core.ts`, `tests/automations/jobs-core.test.ts`,
  `tests/automations/jobs-store.test.ts`
- produces: jobs-core
- consumes: existing:automations-store
- gated-by: D-6
- acs: AC-1, AC-2, AC-3, AC-4

### S-2 · Facts and wakes from the sources

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/main/automations/jobs-sources.ts`, `src/main/automations/events-core.ts`,
  `src/main/automations/github-sources.ts`, `src/main/automations/github-sources-wiring.ts`,
  `src/main/automations/github-confirm.ts`,
  `src/main/automations/event-sources.ts`, `src/main/automations/event-sources-wiring.ts`,
  `tests/automations/jobs-sources.test.ts`
- produces: jobs-events
- consumes: jobs-core, existing:github-reader, existing:event-sources
- acs: AC-5, AC-6, AC-7, AC-8, AC-9

### S-3 · Start, wake, park and end

- depends-on: S-2
- substrate: worktree
- files-may-touch: `src/main/automations/jobs-shell.ts`, `src/main/automations/jobs-ipc.ts`,
  `src/main/automations/tick-sessions.ts`, `src/main/hibernation.ts`, `src/main/pty.ts`,
  `src/main/index.ts`, `src/main/your-move/source-gate.ts`, `src/main/gc/bundle-core.ts`, `src/main/mcp/archive-session-core.ts`,
  `src/preload/index.ts`, `src/renderer/src/stores/command-dispatch.ts`,
  `tests/automations/jobs-shell.test.ts`
- produces: jobs-engine
- consumes: jobs-events, existing:user-turn-delivery, existing:session-park
- acs: AC-10, AC-11, AC-12, AC-13, AC-14, AC-15, AC-35, AC-36

### S-4 · Verbs and the worker credential

- depends-on: S-3
- substrate: worktree
- files-may-touch: `src/main/mcp/tool-catalog.ts`, `src/main/mcp/tool-handlers.ts`,
  `src/main/mcp/deny-hint.ts`, `src/main/mcp/server.ts`, `src/main/automations/tick-sessions.ts`,
  `src/main/pty.ts`, `docs/harnu-features.md`,
  `docs/user/agent-control.md`, `CHANGELOG.md`, `tests/automations/worker-verbs.test.ts`
- produces: worker-verbs
- consumes: jobs-engine, existing:run-credential
- acs: AC-16, AC-17, AC-18

### S-5 · Sharing the folder

- depends-on: S-4
- substrate: worktree
- files-may-touch: `src/main/automations/jobs-folder.ts`, `src/main/automations/jobs-shell.ts`,
  `src/main/automations/run-ledger.ts`, `src/main/pty.ts`, `src/renderer/src/lib/session-host.ts`,
  `tests/session-host.test.ts`,
  `src/main/mcp/tool-handlers.ts`, `src/main/mcp/tool-catalog.ts`, `docs/harnu-features.md`,
  `docs/user/agent-control.md`, `CHANGELOG.md`, `tests/automations/jobs-folder.test.ts`
- produces: folder-sharing
- consumes: jobs-engine, worker-verbs, existing:message-session
- gated-by: D-7
- acs: AC-19, AC-20, AC-21, AC-22, AC-23

### S-6 · Brief and summary

- depends-on: S-3
- substrate: worktree
- files-may-touch: `src/main/automations/jobs-summary.ts`, `src/main/automations/jobs-shell.ts`,
  `src/main/automations/jobs-ipc.ts`, `resources/automations/worker-summary-v1.md`,
  `tests/automations/jobs-summary.test.ts`
- produces: worker-summary
- consumes: jobs-engine, existing:headless-haiku
- acs: AC-24, AC-25

### S-7 · The Workers section, detail and Needs you

- depends-on: S-3
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/components/AutomationsView.vue`,
  `src/renderer/src/components/WorkerCard.vue`, `src/renderer/src/components/WorkerPath.vue`,
  `src/renderer/src/components/WorkerDetail.vue`, `src/renderer/src/components/AutomationsNeedsYou.vue`,
  `src/renderer/src/components/AutomationGroup.vue`, `src/renderer/src/components/AutomationsProject.vue`,
  `src/renderer/src/components/StatusFooter.vue`, `src/renderer/src/stores/workers.ts`,
  `src/renderer/src/lib/workers-view.ts`, `src/main/automations/needs-core.ts`,
  `src/main/your-move/source-automations.ts`, `src/main/your-move/source-gate.ts`, `src/renderer/src/i18n/en.json`,
  `src/renderer/src/i18n/pt-BR.json`, `docs/user/automations.md`, `CHANGELOG.md`, `CLAUDE.md`,
  `tests/automations/needs-core.test.ts`, `tests/workers-view.test.ts`
- produces: workers-screen
- consumes: jobs-engine
- acs: AC-26, AC-27, AC-28, AC-29

### S-8 · The dialog, the hand-off and the sidebar

- depends-on: S-6, S-7
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/components/WorkerDialog.vue`,
  `src/renderer/src/components/AutomationsView.vue`, `src/renderer/src/components/SessionMenu.vue`,
  `src/renderer/src/components/SidebarFolder.vue`, `src/renderer/src/lib/worker-form.ts`,
  `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `docs/user/automations.md`,
  `CHANGELOG.md`, `CLAUDE.md`, `tests/worker-form.test.ts`, `tests/sidebar-workers.test.ts`
- produces: worker-hand-off
- consumes: worker-summary, workers-screen
- acs: AC-30, AC-31, AC-32

### S-9 · Live check on a real PR

- depends-on: S-5, S-8
- substrate: session
- files-may-touch: `docs/specs/2026-12-22-automations-p6-workers/live-check.md`
- produces: —
- consumes: folder-sharing, worker-hand-off
- acs: AC-33, AC-34

## Acceptance criteria

| id    | statement                                                                                                                                                                                                                                                                                     | proof                                                                      | refines/inherits | covers        |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------------- | ------------- |
| AC-1  | Every transition of PRD §5.2's diagram holds, and a finish fact or End it reaches Finished from any state.                                                                                                                                                                                    | test:tests/automations/jobs-core.test.ts::state transitions                | —                | R-4           |
| AC-2  | With 10 wakes used, the next event gives Needs you and no 11th wake; "Give it 5 more wakes" lets the queued event through. With the days over and no event at all, the next beat gives Needs you.                                                                                             | test:tests/automations/jobs-core.test.ts::wake limit                       | PRD AC-28        | R-5           |
| AC-3  | Events inside the join time make one wake, and events during a turn make one wake after it.                                                                                                                                                                                                   | test:tests/automations/jobs-core.test.ts::joins events                     | —                | R-2           |
| AC-4  | The queue, seen keys and counts survive a restart, and an unknown file version opens read-only.                                                                                                                                                                                               | test:tests/automations/jobs-store.test.ts::round trip and version          | —                | R-2           |
| AC-5  | A red check on the PR gives exactly one line, holding only ids, enum values, shas and valid logins, with a hostile PR title in the fixture.                                                                                                                                                   | test:tests/automations/jobs-sources.test.ts::red check line                | PRD AC-25        | R-2           |
| AC-6  | A push, review or comment under the operator's login wakes nothing, whether the worker is awake or asleep.                                                                                                                                                                                    | test:tests/automations/jobs-sources.test.ts::own login never wakes         | PRD AC-26        | R-3           |
| AC-7  | A comment by a collaborator with push wakes it; one by anyone else, a review bot included, does not; with the collaborators unreadable, no comment does. A new one on the last of several pages wakes it too.                                                                                 | test:tests/automations/jobs-sources.test.ts::only collaborators wake       | —                | R-10          |
| AC-8  | Each of the five finish kinds ends on its fact and only then; a red check resets the count of `checks`.                                                                                                                                                                                       | test:tests/automations/jobs-sources.test.ts::finish facts                  | —                | R-4           |
| AC-9  | A worker and ten automations on one repo make one PR read per poll.                                                                                                                                                                                                                           | test:tests/automations/jobs-sources.test.ts::shares the read               | PRD AC-19        | R-2           |
| AC-10 | When its turn ends with nothing queued, the session is parked and no process of it is left.                                                                                                                                                                                                   | test:tests/automations/jobs-shell.test.ts::parks after its turn            | PRD AC-24        | R-2           |
| AC-11 | A PR merged while Harnu was closed ends the worker at boot with no `claude` spawn.                                                                                                                                                                                                            | test:tests/automations/jobs-shell.test.ts::merge while closed              | PRD AC-27        | R-4           |
| AC-12 | With no window, or 2 workers awake, a wake stays queued with its reason and is delivered once when that clears; a failed delivery is neither lost nor counted.                                                                                                                                | test:tests/automations/jobs-shell.test.ts::queued wakes                    | —                | R-2           |
| AC-13 | End it stops the process and runs no `git` or `gh` command that writes.                                                                                                                                                                                                                       | test:tests/automations/jobs-shell.test.ts::end it writes nothing           | PRD AC-30        | R-7           |
| AC-14 | A live worker's worktree is `in-use` to Cleanup, and archiving its session is refused with the way to End it.                                                                                                                                                                                 | test:tests/automations/jobs-shell.test.ts::protects its folder and session | —                | R-2           |
| AC-15 | A finish sends one notice, and none when `merged_by` is the operator's login.                                                                                                                                                                                                                 | test:tests/automations/jobs-shell.test.ts::finish notice                   | —                | R-4           |
| AC-16 | `start_worker` starts a worker, and refuses a 6th per session, a 21st in all, a second on one PR, and any call from a worker or an automation's run. A session a worker started has no Harnu verbs, also after a resume.                                                                      | test:tests/automations/worker-verbs.test.ts::start_worker                  | —                | R-8           |
| AC-17 | `finish_worker` files "Is it done?" only for a `confirm` worker on its own credential, and ends nothing.                                                                                                                                                                                      | test:tests/automations/worker-verbs.test.ts::finish_worker                 | —                | R-8           |
| AC-18 | `create_worker` still makes an automation, and `list_workers` rows carry `kind`.                                                                                                                                                                                                              | test:tests/automations/worker-verbs.test.ts::old verbs keep their meaning  | —                | R-8           |
| AC-19 | A wake waits while another session works in the same folder, and is delivered when that turn ends.                                                                                                                                                                                            | test:tests/automations/jobs-folder.test.ts::waits its turn                 | —                | R-11          |
| AC-20 | Changes the worker did not leave are named in the wake line with the session to ask; its own leftovers are not. Changes of others that stay uncommitted are still named as such on the next wake. What the worker changed in a turn the operator typed, or in one cut off, counts as its own. | test:tests/automations/jobs-folder.test.ts::foreign changes                | —                | R-11          |
| AC-21 | A worker's `message_session` reaches an operator's session in its exact folder, parked or live, and is refused for one anywhere else; other callers are refused as today, also after the worker's message woke that session from history.                                                     | test:tests/automations/jobs-folder.test.ts::message reach                  | —                | R-11          |
| AC-22 | A reply waits on disk while the folder or both slots are busy, then wakes the worker without using one of its 10 wakes; a third message in one wake is refused.                                                                                                                               | test:tests/automations/jobs-folder.test.ts::reply and bounds               | —                | R-11          |
| AC-23 | With no answer after 15 minutes, one uncounted wake tells the worker; then, or with nobody to ask, it leaves those changes alone, goes on, and does not ask about the same unchanged files again; it asks the operator only when its fix needs the same files.                                | test:tests/automations/jobs-folder.test.ts::no answer                      | —                | R-11          |
| AC-24 | Past 60% of context the next wake starts a new session whose first prompt holds the goal, the deal, what was done, what is open and the wake line; id, history and counts stay.                                                                                                               | test:tests/automations/jobs-summary.test.ts::fresh session                 | PRD AC-29        | R-6           |
| AC-25 | When the summary call fails or passes 60 s, the plain facts are used and the wake still happens.                                                                                                                                                                                              | test:tests/automations/jobs-summary.test.ts::fallback                      | —                | R-1, R-6      |
| AC-26 | The overview shows worker cards, the empty line and "Finished this week" as drawn.                                                                                                                                                                                                            | capture:automations/overview@workers                                       | —                | R-9           |
| AC-27 | The detail shows the six states of PRD §7.12 as drawn.                                                                                                                                                                                                                                        | capture:automations/worker@all-states                                      | —                | R-9           |
| AC-28 | Each of the five worker causes is one Needs you row and one Your move card. Solving the row closes the card; closing the card leaves the row.                                                                                                                                                 | test:tests/automations/needs-core.test.ts::worker rows                     | —                | R-9           |
| AC-29 | The project card, the project detail and the footer pill count workers; the pill reads "{n} working", and Needs you wins over it.                                                                                                                                                             | test:tests/workers-view.test.ts::counts                                    | —                | R-9           |
| AC-30 | "Hand off to a worker…" on a session whose branch has a PR opens the form with goal and PR at once and the brief when it arrives, never over typed text.                                                                                                                                      | test:tests/worker-form.test.ts::hand-off prefill                           | PRD AC-23        | R-1           |
| AC-31 | The form does not save without a finish target, and a PR that already has a worker links to that worker.                                                                                                                                                                                      | test:tests/worker-form.test.ts::validation                                 | —                | R-1           |
| AC-32 | Worker sessions are folded under "Show {n} workers" with a badge, and one that needs you does not unfold the row.                                                                                                                                                                             | test:tests/sidebar-workers.test.ts::folded by default                      | —                | R-9           |
| AC-33 | On a real PR, with the reader at its default 60 s poll, a slot free and the folder idle: a red check wakes the worker within 2 minutes, its fix does not wake it again, a merge ends it, and 24 hours asleep show no process and no tokens.                                                   | record:live-check                                                          | PRD AC-24..AC-27 | R-2, R-3, R-4 |
| AC-34 | In a real folder with an operator session holding uncommitted changes, the worker asks that session, gets an answer, and commits none of those changes.                                                                                                                                       | record:live-check                                                          | —                | R-11          |
| AC-35 | A pending `AskUserQuestion` gives Needs you with its text and options, keeps the process and holds no slot, also when the `needs-input` edge never came; the answer returns the worker to Working.                                                                                            | test:tests/automations/jobs-shell.test.ts::question                        | —                | R-9           |
| AC-36 | A worker that was working, or waiting on a question or a permission prompt, when Harnu closed gets exactly one wake at boot, and its old Needs you row is gone.                                                                                                                               | test:tests/automations/jobs-shell.test.ts::closed while busy               | —                | R-2           |

## Open decisions

| id  | question                                                                                                                                              | options                                                                                                                           | default               | status                                                         |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------- | -------------------------------------------------------------- |
| D-1 | Whose reviews and comments wake a worker (R-10)?                                                                                                      | collaborators with push; an editable list; anyone                                                                                 | collaborators         | resolved: collaborators with push only (2026-12-22)            |
| D-2 | How are the worker's comments told from the operator's (R-3)?                                                                                         | by time; not at all                                                                                                               | not at all            | resolved: all count as the operator's, none wakes (2026-12-22) |
| D-3 | Which starts ship now (R-8)?                                                                                                                          | New, hand-off and `start_worker`; plus automations; all                                                                           | the first             | resolved: the first (2026-12-22)                               |
| D-4 | Where does a handed-off worker run (R-11)?                                                                                                            | same folder, taking turns; own worktree; same session                                                                             | same folder           | resolved: same folder, sessions coordinate (2026-12-22)        |
| D-5 | Who writes the brief and the summary (R-1, R-6)?                                                                                                      | small-model call; plain facts; the session                                                                                        | small-model call      | resolved: small-model call (2026-12-22)                        |
| D-6 | How long do events join (R-2)? PRD §5.2 says 60 s, but a 60 s poll plus 60 s of joining already spends the 2 minutes of AC-25 before the wake starts. | 30 s, as automations do; 60 s with a looser AC-25                                                                                 | 30 s                  | resolved: 30 s (2026-12-22)                                    |
| D-7 | What if the other session never answers, or is gone (R-11)?                                                                                           | work around the changes, and ask the operator only when the fix needs those same files; always work around, and stop if it cannot | work around, then ask | resolved: work around, then ask (2026-12-22)                   |

## Amendments · Deviations

| date       | kind       | what changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | by     |
| ---------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 2026-12-22 | deviation  | PRD §5.2 "How one starts": mission steps and automations do not start workers in this phase (D-3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | author |
| 2026-12-22 | deviation  | PRD §5.2 states table: a worker waiting for a permission approval keeps its process, because parking would discard the prompt.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | author |
| 2026-12-22 | deviation  | PRD §10 "force-pushed by someone else" does not wake a worker (NG-7).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | author |
| 2026-12-22 | deviation  | `message_session` reaches an operator's session for one caller, a worker, in one place, its own folder. The operator asked for the coordination; the wider reach is this spec's way to do it and is approved with it.                                                                                                                                                                                                                                                                                                                                                                                                                   | author |
| 2026-12-22 | amendment  | PRD §5.2, §5.10, §8.3, §8.5, §10 and §14 (D-20 to D-25) are amended to match this spec, in the same PR.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | author |
| 2026-12-22 | assumption | The other session can reply only if it has Harnu's verbs. If it does not, that is "no answer" (D-7).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | author |
| 2026-12-22 | assumption | Paths under files-may-touch that do not exist yet are proposals.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | author |
| 2026-12-23 | amendment  | Review of PR #657: `tree` holds only the worker's own changes; the three comment reads walk every page; a wake keeps the recipient's origin; a run cannot call `start_worker`; the days are checked on the beat.                                                                                                                                                                                                                                                                                                                                                                                                                        | author |
| 2026-12-23 | amendment  | Review of PR #657: a pending `AskUserQuestion` is what makes `worker-question`, and it keeps its process like a permission prompt. PRD §5.2's states table says so too.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | author |
| 2026-12-23 | amendment  | Review of PR #657: a reply waits in the job's queue; no answer after 15 minutes is an uncounted wake, and the same unchanged files are asked about once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | author |
| 2026-12-23 | amendment  | Review of PR #657: the 2 minutes of AC-33 and PRD AC-25 are for the default poll with a slot and the folder free.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | author |
| 2026-12-23 | amendment  | Second review of PR #657: `tree` follows every turn of the worker's session and survives a cut-off one; a question is also looked for on the beat; the boot wake covers a worker waiting on a question or a permission; a worker's child sessions hold no Harnu verbs, also when resumed.                                                                                                                                                                                                                                                                                                                                               | author |
| 2026-12-24 | deviation  | Build of S-5: besides `· uncommitted changes · session <id>`, the line ends in `· already asked` when there is nothing new to ask about (or a question is open) and in `· no session to ask` when nobody is held in that folder.                                                                                                                                                                                                                                                                                                                                                                                                        | author |
| 2026-12-24 | amendment  | Review of S-5: a shell change is the worker's only if no other session worked anywhere in the same repository (the wake still waits for the exact folder only), the file changed since the call opened and nothing saw it unclaimed during the turn; a directory is never claimed, and a file that changes again stops being the worker's.                                                                                                                                                                                                                                                                                              | author |
| 2026-12-24 | amendment  | Review of S-5: while a `talk` is open the reply always waits in the queue and answers `queued: true`, also for a working worker (sent as its turn ends it was lost at the park, with no `no-answer` wake left). A message with no open talk is sent at once, as before. A worktree or repository nested in the worker's does not contest its shell changes.                                                                                                                                                                                                                                                                             | author |
| 2026-12-24 | deviation  | Build of S-6: the brief comes over `workers:brief` and says it is from a transcript; a transcript is read only from a known, unblocked folder. Also touched: `electron-builder.yml`, `your-move/gate.ts`, `preload/index.ts`.                                                                                                                                                                                                                                                                                                                                                                                                           | author |
| 2026-12-24 | deviation  | S-7: the ready answers of a question are text that cannot be pressed (PRD §7.12 draws buttons); nothing can answer a session from the screen, so it is answered in the session.                                                                                                                                                                                                                                                                                                                                                                                                                                                         | author |
| 2026-12-24 | deviation  | S-7: the approval row and strip do not name the command (PRD §5.4 "Wants to run `npm publish`"); the engine does not keep it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | author |
| 2026-12-24 | deviation  | S-7: **Review** on an approval opens the worker's session, not the Approval Inbox row (PRD §5.4).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | author |
| 2026-12-24 | deviation  | S-7: a stopped row says how many wakes failed, or that the folder is gone, not what failed (PRD §5.4 "Could not push to …").                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | author |
| 2026-12-24 | deviation  | S-7: now-lines, "What happened" and the project's worker rows are built from ids and enum words, so they name no check, review request or reply text that the mockup draws; a mission step shows as its id; a project's subtitle joins its two counts with "·", not "and".                                                                                                                                                                                                                                                                                                                                                              | author |
| 2026-12-24 | deviation  | S-7: **Stop** is not offered while a wake is still being sent, because it would do nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | author |
| 2026-12-24 | deviation  | S-7: the empty line has no **New worker** button until the dialog lands in S-8.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | author |
| 2026-12-24 | amendment  | Review of S-7: Your move's sources take no card for a live worker's session, whose Needs you row is its one card (AC-28). Also touched: `your-move/ipc.ts`, `your-move/core.ts`, `your-move-view.ts`, `YourMoveCard.vue`, `automations/ipc.ts`, `jobs-ipc.ts`, `jobs-shell.ts`, `worker-texts.ts`, `WorkersSection.vue`, `WorkerStatePill.vue`, `stores/automations.ts`, `automations-view.ts`, `harnu-features.md`.                                                                                                                                                                                                                    | author |
| 2026-12-24 | deviation  | S-8: the dialog is mounted once by `App.vue`, not by the takeover, so **Hand off to a worker…** opens over the session it was chosen on; **Start worker** then opens the takeover on the new worker's page. Also touched: `App.vue`, `stores/workers.ts`, `stores/sessions.ts`, `SidebarTreeFolder.vue`, `WorkersSection.vue`, `AutomationsNewMenu.vue` (new), `jobs-ipc.ts` (`sessionIds`, so past worker sessions fold too), `harnu-features.md`.                                                                                                                                                                                     | author |
| 2026-12-24 | deviation  | S-8: **Start worker** pressed while the brief is still being written makes a second model call: the start contract cannot take over the dialog's call, so the engine summarizes again at the first start.                                                                                                                                                                                                                                                                                                                                                                                                                               | author |
| 2026-12-24 | deviation  | S-8: the card target list offers the cards in progress or review only (the read that does not move an open board), and the PR list comes from the PR Stack read. No **Choose** list for a checks branch: it is typed, prefilled with the folder's branch.                                                                                                                                                                                                                                                                                                                                                                               | author |
| 2026-12-24 | deviation  | S-8: the dialog's **Wakes when** has no card-moved tick, and its time of day is fixed at every morning 09:00, as PRD §7.14 draws it; other times are set only through `start_worker`.                                                                                                                                                                                                                                                                                                                                                                                                                                                   | author |
| 2026-12-24 | deviation  | S-8: **Allowed to** also names the folder's startup permission mode, and with permission checks off shows a red note instead of "Approvals still come to you".                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | author |
| 2026-12-24 | deviation  | S-8 review: **Start worker** is disabled while the branch's PR is being read and no finish is chosen; a failed read, or one over 15 s, asks for a choice. The dialog reads GitHub again when the shared read has no PR for the branch.                                                                                                                                                                                                                                                                                                                                                                                                  | author |
| 2026-12-24 | deviation  | S-8 review: **Allowed to** and the `start_worker` confirm name the mode the launch would really use: Harnu's boot flags, else `permissions.defaultMode` from managed settings (with drop-ins), `--settings`, local (the main checkout's and the folder's), project and user settings, read as Claude Code 2.1.358 does (`auto` when none sets one; bypass and auto ignored in project and local files). Approvals are claimed only for a mode that asks. Server-managed and MDM policy are not read.                                                                                                                                    | author |
| 2026-12-24 | deviation  | S-8 review: a job carries `noBrief` when the user cleared the brief, so the engine writes none at any start.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | author |
| 2026-12-24 | deviation  | S-8 review: a `WORKER_EXISTS` answer keeps the dialog open with the note and the link.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | author |
| 2026-12-24 | deviation  | S-8 review: worker sessions never age out of the sidebar's session window; an archived one follows **Show archived** instead of the fold; a filter or a selected teammate draws the matching worker row. The folder ring counts folded workers on purpose.                                                                                                                                                                                                                                                                                                                                                                              | author |
| 2026-12-24 | deviation  | S-8 review: an untouched brief follows the form's PR (dropped and asked again when the PR changes); a cached PR found closed or merged gives the goal back and says so; no second GitHub read on the default branch.                                                                                                                                                                                                                                                                                                                                                                                                                    | author |
| 2026-12-24 | deviation  | Final review I-6: a boot with an agent (`--agent`, or an `agent` in a settings file that applies) or with `--bare` answers an unknown mode, also with a `--permission-mode`, and `--safe-mode` does without one: Claude Code 2.1.358 does not say which one wins. Skipped permissions stay bypass.                                                                                                                                                                                                                                                                                                                                      | author |
| 2026-12-24 | deviation  | Final review I-1: the detail names the startup mode of the folder as the dialog does (`allowedModel` in `workers-view.ts`), and says of a running session only that it may have started with another. A pending read says "Checking…" in both places; a warning stays until the next read lands.                                                                                                                                                                                                                                                                                                                                        | author |
| 2026-12-24 | amendment  | Final review I-2: while its folder is blocked for agents a worker is held (`waiting: 'blocked'`, said at once on the card and the page): starts, wakes, retries, Wake now and Try again wait uncounted and go on at the first beat after the unblock. The block is read again right before each hand-over, so one made during a summary holds too. A running turn, the finish facts, End it and the day limit are not affected. `startWorker` answers `FOLDER_NOT_ALLOWED`.                                                                                                                                                             | author |
| 2026-12-24 | amendment  | Final review I-3: a failed start, wake or turn shows on the card and the page with its next try (`retry` in the worker view). Two Needs you rows, one Your move card each: `worker-transient:<id>` once every try has failed for 24 hours (a sign-in or billing failure is one of them, since the engine retries it), and the shared `usage-limit` row, which a worker joins while its reset is over 5 hours away. The job stores `backoff.since`, `backoff.resetAt` and `limited`; a back-off stored before this has no `since`, so its 24 hours start at its next failure. **Try again** tries at once, once also past a known limit. | author |
| 2026-12-24 | deviation  | Final review I-3: a limit whose reset time neither the hook nor the usage reading gives has no 5 hour row; it is retried hourly and gets the 24 hour one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | author |
| 2026-12-24 | amendment  | S-9: `message_session` could reach no session on macOS: Claude Code 2.1.358 binds `/tmp/cc-socks/<pid>.sock`, which Harnu did not look at, on `main` too. AC-34 needs it, so `messaging-socket.ts` and `messaging.ts` are touched: the path is a third candidate, and a socket another user owns is never written to.                                                                                                                                                                                                                                                                                                                   |
| 2026-12-24 | amendment  | S-9: a worker's start in a folder the window does not know adds the folder and asks again, as `create_session` does. Before, it failed with `FOLDER_NOT_FOUND` at every try. A pinned folder is never added again, since that replaces its entry (alias, settings).                                                                                                                                                                                                                                                                                                                                                                     |
| 2026-12-24 | amendment  | S-9: a new session with no transcript and no known state 30 seconds after its start is taken to be at a prompt of its own ("Trust this folder?"), so the worker needs you, with the approval row, and its process stays. Before, it read as working and was dropped and started again into the same prompt. Any sign of life takes the row back, and the 2 minute rule goes on. No hook says this earlier: Claude Code takes no http hook for `SessionStart`.                                                                                                                                                                           |
| 2026-12-24 | amendment  | S-9: a session that never began a turn and saved nothing is forgotten when Harnu closes or on Stop, so the next wake starts a new one. Before, each wake tried to resume a conversation that did not exist. After a close, what the lost session had been handed is handed over again and uses no second wake.                                                                                                                                                                                                                                                                                                                          |
| 2026-12-25 | deviation  | AC-33: "24 hours asleep show no process and no tokens" is not proven. The worker was seen asleep, with no process and an unchanged transcript, for the 1 hour that was sampled; the Mac then restarted and the rest of the log was lost. The operator accepted this and asked for no second run.                                                                                                                                                                                                                                                                                                                                        |
| 2026-12-30 | amendment  | PR #690 review: what is queued when Stop is pressed is held (`held`) until something new happens. A process that dies in its turn without `SessionEnd` hands its wake over again, uncounted, as a failed turn. A message body always goes through the inbox, also with a new session; `sentTo` records which session took it, and a retry there first looks in its transcript.                                                                                                                                                                                                                                                          | author |
| 2026-12-30 | amendment  | PR #690 review: a conflict wakes once per head (`conflictSha`): `UNKNOWN` between two conflicting pushes hid the second one. A `checks` finish also ends when its PR is merged or closed; its PR number is kept (`prNumber`) so that is seen.                                                                                                                                                                                                                                                                                                                                                                                           | author |
| 2026-12-30 | amendment  | PR #690 review: a worker at a prompt before its first turn holds its folder, not its slot, since it can begin that turn at any moment.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | author |
| 2026-12-30 | amendment  | PR #690 review: Cleanup has a `workerHold` fact with its own reason, apart from `neverClean`. While `workers.json` cannot be read, the folders and sessions of every recorded worker session are held.                                                                                                                                                                                                                                                                                                                                                                                                                                  | author |
| 2026-12-30 | amendment  | PR #690 review: AC-28 is worded as built: solving the row closes the card, and closing the card leaves the row, since a card closed by hand does not remove the cause.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | author |
| 2026-12-30 | deviation  | PR #690 review: a folder whose startup settings name a custom endpoint gets the plain facts, never a model summary, which would send its transcript to the default account. An endpoint picked for one session only in the New session dialog is not known here.                                                                                                                                                                                                                                                                                                                                                                        | author |
| 2026-12-31 | amendment  | PR #690 review: Stop also closes an open question (`talk`), whose no-answer wake would have ended the hold; a late reply arrives as a plain message. A session lost with the PTY host sends `SessionEnd` like a closed one, so its turn ends only when its exit is known, or after 5 s: lost (`hostRestart`) hands the wake over again.                                                                                                                                                                                                                                                                                                 | author |
| 2026-12-31 | deviation  | PR #690 review: the plain facts are also used when `env.ANTHROPIC_BASE_URL` is set in the Claude Code settings that apply to the folder (managed, `--settings`, local with the main checkout's, project, user), or one of those files cannot be read.                                                                                                                                                                                                                                                                                                                                                                                   | author |
