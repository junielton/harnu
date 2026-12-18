---
status: draft
tier: large
---

# Keep an automation run from starting its own automation again

## Problem

Automations phase 5 (`docs/specs/2026-12-11-automations-p5-events/`) lets a file, card or mission
trigger start a run. The key of each event carries a version. For a file or a card, that version is the
file's mtime (`events-core.ts`: `<subject>:<on>:<version>`). For a step, it is its move into done. A
_Make changes_ run that writes a file its own automation watches therefore gives the next event a fresh
key. That event queues a new run, which writes again, and so on until the operator turns it off. A run
that moves a card or settles the last criterion of a step its own automation watches does the same.

Session events already have a guard. `tick-sessions.ts` keeps every session a run started (R-7), and
`sessionEvent` drops their events. File, card and mission events have no author, so that guard does not
reach them. Phase 5 shipped only a warning: the `automations.form.selfTriggerHint` line under **When**,
the matching `design.md` §6 paragraph, and a bullet in `docs/user/automations.md`. This card replaces
the warning with a real guard.

Request atoms (card T90):

- R-1 A Make changes run that edits a file its own automation watches does not start that automation
  again.
- R-2 The same holds for a card the run moves and a step the run changes.
- R-3 A change by anyone else in the same window still starts the automation.
- R-4 The operator can see when the guard drops an event.
- R-5 Remove the documented limit (hint, design.md, user docs) once the guard ships.
- R-6 Decide whether the guard covers observe runs too.

## Goals

- G-1 A run's own writes never restart its own automation, whatever wrote them: a file tool, a shell
  command, a board verb or a mission verb.
- G-2 Other people's changes, and other automations' runs, still start it. The guard is per
  automation, not per project.
- G-3 A dropped event shows in the project's history as a skipped run with its own reason, never
  silently.

**Non-goals:**

- NG-1 No guard against loops between two automations (A's run starts B, B's run starts A). Chains
  between automations are a feature; a cycle across them is a follow-up (D-3) (R-1).
- NG-2 No change to the session source's R-7 guard, which already works (R-2).
- NG-3 No new control in the automation dialog: the guard is always on and has no switch (R-5).

**Anti-goals:** the guard swallows an operator's own edit made while no run is writing; or the loop
still happens, only more slowly (one extra run per restart, per debounce, and so on).

## Design

### Attribution: the run ledger

Harnu keeps a **run ledger**: one entry for each write a run made, `{ automationId, folder, absPath,
mtimeMs, at }`. It also keeps one interval for each shell call a run made, `{ automationId, folder,
from, to }`. Each run session maps to its run: the engine mints the run's session id before the spawn
and knows its automation and project. `tick-sessions.ts` gains that map beside its set. Sessions a run
started on its own credential (S-12, the withheld records) map to the same run. Hooks from a run's
subagents carry the parent session id, so they count as the run's.

The ledger is fed from three places:

1. **File tools.** The Hook Bridge's `PostToolUse` of `Edit`, `Write`, `MultiEdit` and `NotebookEdit`
   from a run session `stat`s the tool's `file_path` and records its `mtimeMs`.
2. **Shell calls.** A `PreToolUse` of `Bash` from a run session opens an interval at `from`, and the
   matching `PostToolUse` closes it at `to`. A call that never closes (the run was killed) closes at
   the run's end.
3. **Harnu verbs on a run credential.** `move_card`, `update_card`, `create_card`, `archive_card` and
   `memory_append` write a card file. Each records the file's `mtimeMs` after the write, with the
   automation the credential names. `mission_settle_ac` from a run credential, or from a run session,
   records `{ missionId, stepId, criterionId }` instead (see Missions).

### Judgment

An event for automation A in project P is **the run's own** when any of these holds:

- **file, card:** a ledger entry of A in P has the same `absPath` and the same `mtimeMs` as the event.
  A later write by anyone else gives the file a new mtime, so it no longer matches and the run starts
  (R-3).
- **file, card, shell write:** the event's `mtimeMs` falls inside a shell interval of A in P, widened
  by 1 s on each side for filesystem mtime granularity. This is the only part judged by time; D-1
  holds it.
- **mission `step-done`:** the criterion whose settling moved the step into done was settled by a run
  of A, as the ledger records. A step that moved into done because of a fact Harnu read (a PR merged,
  CI green) is no run's own and starts the run.

An event of A in P is never matched against B's ledger. A run of B that edits A's file starts A (G-2).

### Hold, so a late hook cannot lose the race

A file event leaves the source `FILE_DEBOUNCE_MS` (2 s) after the change. A hook usually arrives
before that, but nothing guarantees it. So `admitEvent` **holds** an event of A in P that arrives
while a run of A in P is live. Held events are persisted in the queue like any other queued run
(`hold: <runKey>`), and `plan()` never starts a held entry. When that run ends, Harnu waits a tail of
`FILE_DEBOUNCE_MS + 1 s` and then judges every held entry against the ledger:

- an entry that is the run's own is marked seen and recorded as a skipped run with `skipReason:
'own-run'`;
- every other entry loses its hold and goes on as an ordinary queued run (subject joins, the 20-event
  rule, slots).

An event that arrives after the tail is judged at admission, against the same ledger. Ledger entries
of a finished run are kept for 10 minutes after the run ends, then dropped. A later event with the
same path and mtime cannot happen, because no change means no event.

**Restart:** the ledger lives in memory. After a restart, a held entry whose run is gone, and that no
ledger can judge, loses its hold and starts a run (it fails open). That run records a ledger of its
own, so this costs at most one extra run per restart, never a loop.

### Which runs

The guard applies to every run, observe included (R-6). An observe run cannot write files or call the
writing verbs, so it never fills a ledger and nothing changes for it. A per-mode branch would be one
more rule to keep true for no effect.

### What the operator sees

A dropped event becomes a skipped run in the project's history, like the `condition` and `queued`
skips. It has the event's `Trigger:` line and the reason "Its own run made this change" (en and pt-BR;
the wording is set in `design.md` §8 first). It counts in the 14-day bars as a skip, never as a run or
a failure. `list_automations`'s `lastRun` shows it as it shows the other skips. No notification fires
for it, whatever `notifyOn` says.

## Slices

### S-1 · The run ledger

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/automations/run-ledger.ts`, `src/main/automations/tick-sessions.ts`,
  `src/main/automations/event-sources-wiring.ts`, the Hook Bridge's PostToolUse/PreToolUse dispatch,
  the handlers of `move_card`/`update_card`/`create_card`/`archive_card`/`memory_append`/
  `mission_settle_ac` (only to call the ledger), `tests/automations/run-ledger.test.ts`
- produces: run-ledger
- consumes: existing:tick-sessions, existing:hook-bridge, existing:run-credential
- gated-by: D-1
- acs: AC-1, AC-2, AC-3

### S-2 · Hold, judge, and the own-run skip

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/main/automations/engine-core.ts`, `src/main/automations/events-core.ts`,
  `src/main/automations/types.ts`, `src/main/automations/event-sources.ts`,
  `src/renderer/src/lib/automations-view.ts`, `src/renderer/src/components/AutomationDetail.vue`,
  `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`,
  `tests/automations/engine-core.test.ts`, `tests/automations/events-core.test.ts`
- produces: own-run-guard
- consumes: run-ledger
- acs: AC-4, AC-5, AC-6, AC-7, AC-8, AC-9

### S-3 · Retire the documented limit

- depends-on: S-2
- substrate: session
- files-may-touch: `src/renderer/src/components/AutomationDialog.vue`,
  `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`,
  `docs/user/automations.md`, `docs/harnu-features.md`, `docs/user/agent-control.md`, `CHANGELOG.md`
- produces: —
- consumes: own-run-guard
- acs: AC-10, AC-11

## Acceptance criteria

| id    | statement                                                                                                                                                      | proof                                                                     | refines/inherits | covers   |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------- | -------- |
| AC-1  | A file tool write from a run session, or from its subagent or a session it started, adds a ledger entry naming that run's automation, project, path and mtime. | test:tests/automations/run-ledger.test.ts::records file tool writes       | —                | R-1      |
| AC-2  | A shell call from a run session adds an interval from its PreToolUse to its PostToolUse, or to the run's end when it never closes.                             | test:tests/automations/run-ledger.test.ts::records shell intervals        | —                | R-1      |
| AC-3  | A card or mission verb called on a run credential records its write, or the criterion it settled, under that run's automation.                                 | test:tests/automations/run-ledger.test.ts::records verb writes            | —                | R-2      |
| AC-4  | A file event whose path and mtime match a ledger entry of its own automation starts no run and is recorded as a skip with reason `own-run`.                    | test:tests/automations/engine-core.test.ts::own file write is skipped     | AC-1             | R-1, R-4 |
| AC-5  | A card moved, or a step made done, by a run of the automation that watches it starts no run of that automation.                                                | test:tests/automations/engine-core.test.ts::own card and step are skipped | AC-3             | R-2      |
| AC-6  | An event that arrives while its automation's run is live in that project is held, never started, until that run ends and the tail passes.                      | test:tests/automations/engine-core.test.ts::holds events during own run   | —                | R-1      |
| AC-7  | An operator's write to the same file after the run's write (another mtime) still starts the automation, and so does a write by another automation's run.       | test:tests/automations/engine-core.test.ts::other writers still start it  | AC-4             | R-3      |
| AC-8  | A step that moves into done from a fact Harnu read (a PR merged) still starts the automation while one of its runs is live.                                    | test:tests/automations/engine-core.test.ts::fact step-done still starts   | AC-5             | R-3      |
| AC-9  | The project history shows an own-run skip with its Trigger line and "Its own run made this change", in en and pt-BR, and sends no notification.                | capture:automations/project@own-run-skip                                  | AC-4             | R-4      |
| AC-10 | The selfTriggerHint key, its design.md paragraph and the user-docs bullet are gone, and the user docs say a run's own changes do not restart its automation.   | script:! grep -rq selfTriggerHint src design.md docs/user                 | —                | R-5      |
| AC-11 | CHANGELOG has an entry for the guard and harnu-features.md says a run's own changes do not restart its automation, with its marker bumped.                     | record:changelog                                                          | —                | R-5      |

## Open decisions

| id  | question                                                                                                                                        | options                                    | default         | status                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | --------------- | ----------------------------------------- |
| D-1 | Are files changed during a run's shell call attributed to the run? An operator edit in the same seconds would then be swallowed too (R-1, R-3). | shell intervals; file tools and verbs only | shell intervals | resolved: shell intervals (2026-12-18)    |
| D-2 | Is the tail after a run's end `FILE_DEBOUNCE_MS + 1 s` (3 s), or longer for slow disks (R-1)?                                                   | 3 s; 10 s                                  | 3 s             | resolved: 3 s (2026-12-18)                |
| D-3 | Should a later card guard against cycles across automations (A starts B starts A)? (NG-1)                                                       | follow-up card; never                      | follow-up card  | resolved: follow-up card T93 (2026-12-18) |

## Assumptions

- **Path and tier.** The card's prompt left the artifact path blank. I wrote the spec at
  `docs/specs/2026-12-18-automation-self-trigger-guard/spec.md` (the template's convention). Its tier is
  `large`, because the open decisions need that tier's sections. The `## Design` and `## Assumptions`
  sections fall outside the gate's whitelist. The gate skips a `draft` spec, so the draft passes;
  before approval, fold Design into Problem/Slices and move Assumptions to Amendments, or widen the
  whitelist.
- **The base is the phase-5 branch.** All code facts here come from `origin/feat/automations-phase-5`
  at `278e8809` (`events-core.ts`, `event-sources.ts`, `engine-core.ts` `admitEvent`/`plan`,
  `tick-sessions.ts`), not from `main`. The PR targets that branch unless it has merged into main by
  then.
- **Hooks reach Harnu for run sessions: amended, see A-1.** The draft assumed they did. They do
  not: see Amendments.
- **mtime is the identity of a write.** File and card events already carry `mtimeMs` and key on it.
  Two writes with the same mtime to one path (two writes in the same millisecond, one the run's, one
  the operator's) count as one. I take that risk.
- **The run credential names its automation.** An act run's credential "names the run", so a verb
  handler can look up the automation and project behind it.
- **A step-done event can name the criterion that closed it.** The mission record keeps who settled
  each criterion, so the mission source can tell which settle moved a step into done. If a step can
  move into done with no settle, for example on a fact alone, that step-done is not the run's own.
- **Fail open after a restart.** The ledger lives in memory. A lost ledger costs one extra run, never a
  dropped operator event. Persisting the ledger would only save that one run.
- **The guard applies to every mode.** Observe runs cannot fill a ledger, so it does nothing for them
  (R-6).
- **A skip is not a failure.** An own-run skip never counts toward the third-failure pause and never
  notifies.
- **Session events are out of scope.** The session source keeps its R-7 guard unchanged.

## Amendments

- **A-1 (2026-12-18) · Run sessions carry their own tool hooks.** Checked before S-1: a run session
  spawns with `--setting-sources ''`, so the global install (with its `PreToolUse '*'`) never loads,
  and the inline blob it gets (`hook-settings-blob.ts`) holds only `PostToolUse` for `Bash`, tagged
  `pr_create`. No `PreToolUse` and no file-tool `PostToolUse` reaches the Hook Bridge from a run.
  Decision (operator, 2026-12-18): Harnu adds a run-only hook set, `PreToolUse` for `Bash` and
  `PostToolUse` for `Edit|Write|MultiEdit|NotebookEdit|Bash`, to the blob of an automation run's own
  session and of every session a run started (the withheld sessions, spawned through `pty.ts`).
  Operator sessions keep the narrow blob, so their hook traffic does not change. S-1's
  files-may-touch gains `src/main/hook-settings-blob.ts`, `src/main/scheduler-core.ts`,
  `src/main/scheduler-shell.ts` and `src/main/pty.ts` (only to pick the run blob).
- **A-2 (2026-12-18) · A step-done event cannot loop.** Its key is `<subject>:step-done:done`, with no
  version, so one step fires at most once. The mission attribution (AC-5) still stops that one run,
  but it guards one extra run, not a loop.
- **A-3 (2026-12-18) · A step-done event names its closer.** The mission record stamps each settled
  criterion `settled: { at, by }`. A step whose criteria are all settled, with no fact criterion, carries
  the session of its latest settle (`stepClosers`) as a `settle` probe; the ledger counts it as the run's
  own when that session is the run's or one the run started. A step with a fact criterion carries no
  probe, because a fact has no time: it is never held and always starts the run (AC-8 holds by
  construction). The verb `mission_settle_ac` is not hooked: the record already says who settled.
- **A-4 (2026-12-18) · Verbs record an interval, not a file.** A board or memory verb called on a run
  credential (`create_card`, `update_card`, `move_card`, `archive_card`, `memory_append`,
  `submit_manifest`) runs inside an interval of that run, judged like a shell interval, so no verb
  handler needs to know which file it wrote. Wrapped once in `mcp/server.ts`, not per handler.
