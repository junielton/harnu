---
status: approved
tier: complex
prd: docs/prds/automations.md
mockup: docs/design/automations/
---

# Automations P3: same screen, better rules

## Problem

A Scheduler worker today is one prompt, one folder and one number: it runs every `everyMinutes`
minutes, forever (`src/main/scheduler-core.ts`, `nextRunAt` = last run + interval). Three things the
PRD measured follow from that shape (PRD §2, §5.9):

- A job that matters at a time of day ("plan my morning at 08:30 on weekdays") has to run every few
  minutes and check the clock in its prompt. The assistant of PRD §5.9 answered "skip" in most of its
  runs for that reason.
- A laptop that sleeps through 08:30 never catches up. That assistant missed whole mornings and
  Sundays.
- The same prompt in five repos is five workers, five histories and five copies to edit.

The engine also drops work: when 2 ticks are already running, a due worker is skipped
(`MAX_CONCURRENT_TICKS`, `dueWorkers`), and nothing in the scheduler reacts to the computer waking up.

Phase 3 changes the data and the rules under today's screen. The new screen and the name are phase 4;
events are phase 5.

Request atoms, from PRD §5.1, §5.7, §5.10, §8.1, §8.2, §8.5 and §11:

- R-1 Every current worker becomes an automation with the same id, name, prompt, folder, cadence, mode, model, limits, notices, history and on/off state. No behaviour changes on the day of the update.
- R-2 `schedulers.json` is copied, not rewritten; a previous Harnu can still open its own file. The new file is `automations.json`, with a version, written by the existing queued atomic writer.
- R-3 A time trigger can be _on days and times_: any days of the week, up to 12 times a day, in the computer's time zone, with the clock-change rules of §5.1.
- R-4 _If missed_ is run once when Harnu opens (the most recent missed time, if under 12 hours late or before its next time) or skip. Default: run once for days and times, skip for intervals.
- R-5 An automation runs in 1 to 20 projects, with one history; each project keeps its own last run and its own failures.
- R-6 _Only if_: 0 to 8 conditions, all must hold, evaluated by Harnu with no model. A run whose conditions fail starts no process and the day's count goes up by one.
- R-7 When 2 runs are already going, a due run waits in a queue (at most 1 pending per automation and project) instead of being skipped.
- R-8 _Make changes_ plus a trigger others can cause needs a "from these people" condition; the verb refuses it with `TRIGGER_NEEDS_PEOPLE`.
- R-9 Sessions get `create_automation`, `list_automations`, `update_automation` and `delete_automation`; `create_worker` keeps its meaning and answers with a `deprecated` line; `list_workers` rows gain `kind`.
- R-10 Same screen, better rules: today's Scheduler form edits the new fields.

## Goals

- G-1 A job that matters at a time of day starts at that time, from a trigger, with no run spent checking the clock.
- G-2 A computer that slept through a time runs it once when it wakes, never twice.
- G-3 One prompt for N projects is one automation to edit.
- G-4 A due run is never lost to the cap of 2; it waits.
- G-5 The update is invisible on its first day: every worker keeps its schedule and its history, and an older Harnu still opens its file.

**Non-goals:**

- NG-1 No new screen, no cards, no Needs you section, no rename of visible "Scheduler" copy (phase 4, PRD §5.8). Today's takeover and form gain fields.
- NG-2 No event triggers, no GitHub reader, no 30-second event join, no dedupe keys (phase 5). Only the two clock triggers fire.
- NG-3 No conditions beyond "only between these hours" in the engine and the form (D-1). The other kinds exist in the data model and the pure core only.
- NG-4 No form or verb refusal for `TRIGGER_NEEDS_PEOPLE` (D-2). Phase 3 ships the pure rule; phase 5 enforces it with the first trigger others can cause.
- NG-5 No workers that end, no `start_worker`, no `finish_worker`, no bots, no ideas (phases 6 to 8). `subject`, `origin` and `ownerBot` are stored, not shown.
- NG-6 No merge of equal workers across projects into one automation (PRD D-6, after phase 4).
- NG-7 No change to how a run is spawned (`tickArgv`), its tool allowlist, its timeout, or the run file format beyond new optional fields.

**Anti-goals:** a run that fires twice for one missed time; a time that runs twice on the day the clock
goes back; a migration that writes `schedulers.json`; a pause in one project that stops the others; a
queue that grows without bound.

### Design

#### Data

`src/main/automations/types.ts` holds the PRD §8.1 types: `Automation`, `Trigger`, `Condition`, `Origin`,
`Subject`, the `perFolder` record, and the new optional `Run` fields. Phase 3 stores every trigger and
condition kind the PRD names, so the file never changes shape again in phases 4 and 5, but the engine
fires only `interval` and `times`, and evaluates only `hours` (D-1). A stored trigger the engine cannot
fire yet is kept and ignored; the form and the verbs do not offer it.

Phase 1's `paused` (card T1) moves into `perFolder[folder].paused`, and `failureStreak` into
`perFolder[folder].failureStreak`. A pause in one project leaves the others running. `paused.why`
widens to `'sign-in' | 'failures' | 'transient' | 'folder-gone'`; phase 1's `normalizePause` learns the
new value instead of dropping it.

`runOnBoot` stays a field of `Automation` (in More), beyond PRD §8.1, because today's workers use it and
R-1 forbids a change on update day. A project that `runOnBoot` starts at boot is not checked again by
_If missed_ at that boot, so one boot never starts two runs for the same automation and project.

`automations.json` also carries `pendingNetworkNotice`, the notice owed by the BUG-166 heal, which today
lives in `schedulers.json`.

#### Files

| File                                   | Content                                                                    |
| -------------------------------------- | -------------------------------------------------------------------------- |
| `<userData>/automations.json`          | `{ version: 1, automations, unmigrated?, pendingNetworkNotice? }`          |
| `<userData>/scheduler-runs/<id>.jsonl` | Unchanged place and format; new optional `folder`, `trigger`, `skipReason` |
| `<userData>/schedulers.json`           | Read once to migrate, never written again                                  |

`bots` joins the file in phase 8; `workers.json` in phase 6. An unknown `version` opens read-only with a
message, and every save is refused until the operator updates Harnu.

**Migration** (`src/main/automations/migrate.ts`) runs on the first boot without `automations.json`,
from the workers as `loadWorkersForBoot` reads them, with the BUG-166 heal applied to the migrated copy
only. Nothing writes `schedulers.json` again: every `saveWorkers` and `persistWorkers` call is removed or
pointed at the automations store. For each worker: `everyMinutes` → `{ kind: 'interval', everyMinutes }`,
`folder` → `folders: [folder]`, `failureStreak` and phase 1's `paused` → `perFolder[folder]`,
`origin: { by: 'migrated' }`, a guessed `subject` (`upkeep`, or `alerts` for an old watchdog), `ifMissed`
per D-5, `runOnBoot` and every other field copied. A worker with `mode: 'steward'` (retired) is not
migrated: it goes to `unmigrated` with the reason `steward-retired`, and `retireStewardsOnBoot` becomes a
no-op over the new store. The migration is idempotent: a second run with `automations.json` present does
nothing. One entry that fails to parse goes to `unmigrated` with its raw JSON and the error; the rest
migrate. A worker that is off stays off.

#### Due instants

Every rule below counts **due instants**, never beats. An interval trigger's instants are
`lastRunAt + k · period`; a `times` trigger's instants are its slots. A slot is consumed exactly once per
project: by a run that starts, by a condition skip, by a queue drop, or by _If missed_. Consuming a slot
advances `perFolder[folder].lastRunAt` to that instant. No rule writes a run line per beat.

#### Times

`src/main/automations/times-core.ts` is pure and takes the time zone as an argument:

- `nextTime(trigger, after, tz)`: the next instant of `times` after `after`.
- `missedTime(trigger, lastRunAt, now, tz)`: the most recent scheduled instant in `(lastRunAt, now]`, or
  none.
- `shouldCatchUp(missed, next, now, ifMissed)`: run once if `ifMissed` is `run-once` and the missed time
  is under 12 hours late or `next` has not come yet; otherwise nothing.
- A local time that does not exist (spring forward) runs at the next minute that does. A local time that
  happens twice (fall back) runs once, at its first occurrence. A clock that jumps back never repeats a
  time whose instant is not after `lastRunAt`.

The beat starts a slot only if it is at most 60 seconds late (two beats). An older slot, whatever woke
the computer and in whatever order the beat and the `resume` event arrive, goes only through
`missedTime` and `shouldCatchUp`, so _Skip it_ never runs it.

An interval trigger misses when the computer slept past more than one whole period. `run-once` runs it at
the next beat, which is today's behaviour; `skip` sets its next instant to one period after the wake.

#### Engine

The decisions live in a pure core, `src/main/automations/engine-core.ts`:
`plan(automations, state, now, tz, running)` returns the runs to start, the slots to consume as skipped
(with their `skipReason`) and the pending runs to keep. `scheduler-shell.ts` keeps its 30-second beat and
its cap of 2 running ticks, calls `plan` on every beat, on `powerMonitor` `resume` and at boot, and only
spawns, writes and notifies. The engine ACs run against `plan`.

- **Due** is computed per automation and project: an automation in 3 folders is 3 due checks, 3
  `lastRunAt` values and 3 runs, each with `run.folder` set. `lastRunAt` is seeded at boot from the last
  run (started or skipped) of that folder. Running ticks are keyed by automation and folder.
- **Wake and boot:** `resume` and app start run the _If missed_ check once for every enabled automation
  and project, after `runOnBoot` and before the next beat.
- **Conditions** are evaluated after due and before spawning. A failing one consumes the slot, starts no
  process and appends one run with `status: 'skipped'`, `skipReason: 'condition'` and no duration. The
  next beat writes nothing for that slot. The day's count is the number of these lines in the run history; the row shows nothing more (D-6).
- **Queue:** a due slot that finds 2 ticks going is kept as `perFolder[folder].pending` (at most one) and
  starts at the next free slot, oldest pending first. A new due instant of the same project while one is
  pending is consumed with one `skipped` run, `skipReason: 'queued'`; nothing is written while the
  pending run simply waits.
- **Failures:** phase 1's classes and back-off apply per project. The third real failure in a row pauses
  that project only.
- **Folder gone:** the project is paused with `why: 'folder-gone'` instead of disabling the whole
  automation, and keeps running in its other projects. The pause clears by itself on the first beat that
  finds the folder again, or when the operator removes that project.

#### Trust

`src/main/automations/events-core.ts` holds the pure parts phase 5 will extend:

- `evaluateConditions(conditions, context)`: every kind of §8.1 against a context; a condition whose data
  the context lacks fails, so a stored event condition never lets a clock run through by accident.
- `triggerTrust(trigger)`: `self` or `others`, per the "Who writes it" column of PRD §6. `interval`,
  `times`, `session`, `mission`, `card` and `file` are `self`; `pr` (all but `merged`) and `issue` are
  `others`; `pr` `merged` is `self` (repo members).
- `needsPeople(automation)`: `mode === 'act'`, a trigger with trust `others`, and no `people` condition.

Phase 3 calls `needsPeople` nowhere outside its tests (D-2).

#### Window to main

New request channels, per PRD §8.4: `automations:list`, `:get`, `:save`, `:delete`, `:setEnabled`,
`:runNow`, `:stopRun`, `:runs`, and one push, `automations:changed`, at most one every 250 ms with the
changed items only. `:runNow` and `:stopRun` take an optional `folder`: without it, `runNow` runs every
project once and `stopRun` stops every running project. `automations:list` gives each project its
`nextRunAt`, computed in main with `times-core`, so the renderer never computes a next time itself.

Until S-4 merges, S-3 feeds the engine and the `scheduler:*` channels a `Worker` projection of each
automation (its one folder, its interval trigger). Only migrated automations exist then, and each has
exactly one of each, so the projection is lossless. The `scheduler:*` channels stay until phase 4
removes the old screen. Today's renderer moves to `automations:*` in S-5.

The phase 2 review of old watchdogs (`src/main/scheduler-ipc.ts`, `src/main/your-move/source-watchdogs.ts`)
reads the automations store from S-3 on, one row per automation with its `folders`, so it never lists a
removed watchdog and its offer still closes when none is left.

#### Form

Today's `SchedulerWorkerDetail.vue` gains, in the PRD §5.1 order and with no change to the takeover's
layout:

- **When:** _Every few minutes or hours_ (today's field) or _On days and times_ (7 day toggles, then 1 to
  12 times as `HH:MM`).
- **Only if:** one optional row, _Only between these hours_ (from, to; may cross midnight).
- **In:** 1 to 20 projects, through the existing folder combobox, one chip per project. A paused project
  shows its reason on its chip.
- **If missed** (in More): _Run once when Harnu opens_ or _Skip it_.

The takeover keeps grouping rows by folder (T590): an automation in 3 projects shows one row under each
of its 3 folders, each with that project's next time, pause and running state. Opening any of them edits
the one automation. Up next (`SchedulerUpNext.vue`) reads `nextRunAt` per project from main.

`design.md` §6 gains the day toggles, the time list and the project chips before the code (CLAUDE.md
design contract). Every string goes through `$t()` in `en.json` and `pt-BR.json`.

#### For sessions (MCP)

| Verb                | Phase 3                                                                                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_automation` | New. `name`, `prompt`, `folders` (1..20), `triggers` (`interval` or `times`), optional `conditions` (`hours`), `mode`, `ifMissed`, and today's optional fields |
| `list_automations`  | New. Today's `list_workers` row, plus `triggers`, `folders`, `conditions`, `ifMissed` and per-project `paused` and `nextRunAt`                                 |
| `update_automation` | New. `{ id, set }`, the same merge as `update_worker`                                                                                                          |
| `delete_automation` | New. Always confirms, like `delete_worker`                                                                                                                     |
| `create_worker`     | Unchanged meaning: it makes an automation. Its answer gains `deprecated: "use create_automation"`                                                              |
| `list_workers`      | Each row gains `kind: 'automation'`                                                                                                                            |
| `update_worker`     | Works on automations by id; `everyMinutes` edits the interval trigger, and is refused `NOT_AN_INTERVAL` on an automation without one                           |

The gates are today's worker gates: `mode: 'act'` and `allowNetwork: true` always confirm on create and
update, and so does any change to `prompt` or `systemPrompt`; delete always confirms. The folder gate
judges every folder: on create, each of `folders`; on update or delete by id, every folder the
automation already has, plus any folder `set.folders` adds. One blocked folder refuses the whole call
with `FOLDER_NOT_ALLOWED`, naming it (PRD §5.10 rule 7). A trigger or condition kind phase 3 does not run
is refused `TRIGGER_NOT_AVAILABLE` or `CONDITION_NOT_AVAILABLE`, naming the kinds that are.

## Slices

### S-1 · Days and times, and missed runs

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/automations/times-core.ts`, `tests/automations/times-core.test.ts`
- produces: times-core
- consumes: —
- gated-by: —
- acs: AC-1, AC-2, AC-3

### S-2 · Conditions and trust

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/automations/types.ts`, `src/main/automations/events-core.ts`, `tests/automations/events-core.test.ts`
- produces: automation-types, conditions-core, trust-rule
- consumes: —
- gated-by: D-1, D-2
- acs: AC-6, AC-7

### S-3 · The automations store and the migration

- depends-on: S-2
- substrate: worktree
- files-may-touch: `src/main/automations/store.ts`, `src/main/automations/migrate.ts`, `src/main/automations/ipc.ts`, `src/main/scheduler-shell.ts`, `src/main/scheduler-store.ts`, `src/main/scheduler-failure-core.ts`, `src/main/scheduler-ipc.ts`, `src/main/your-move/source-watchdogs.ts`, `src/main/index.ts`, `src/preload/index.ts`, `tests/automations/migrate.test.ts`, `tests/automations/store.test.ts`, `tests/scheduler-store.test.ts`, `tests/scheduler-store-load-guard.test.ts`, `tests/scheduler-network-migration.test.ts`, `tests/scheduler/watchdog-review.test.ts`
- produces: automations-store, automations-ipc, worker-projection
- consumes: automation-types, existing:scheduler-store, existing:atomic-write, existing:watchdog-review
- gated-by: D-5
- acs: AC-4, AC-5, AC-17

### S-4 · The engine runs automations

- depends-on: S-1, S-2, S-3
- substrate: worktree
- files-may-touch: `src/main/automations/engine-core.ts`, `src/main/scheduler-shell.ts`, `src/main/scheduler-core.ts`, `src/main/scheduler-failure-core.ts`, `src/main/automations/store.ts`, `src/main/automations/ipc.ts`, `tests/automations/engine-core.test.ts`, `tests/scheduler-core.test.ts`, `tests/scheduler-failure-core.test.ts`, `tests/perf/timer-coverage.perf.ts`
- produces: automations-engine
- consumes: times-core, conditions-core, automations-store, worker-projection, existing:scheduler-failure-core
- gated-by: D-5, D-6
- acs: AC-8, AC-9, AC-10, AC-11, AC-12

### S-5 · Today's form edits the new rules

- depends-on: S-3, S-4
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/components/SchedulerWorkerDetail.vue`, `src/renderer/src/components/SchedulerWorkerRow.vue`, `src/renderer/src/components/SchedulerView.vue`, `src/renderer/src/components/SchedulerUpNext.vue`, `src/renderer/src/components/scheduler-format.ts`, `src/renderer/src/components/scheduler-list.ts`, `src/renderer/src/stores/scheduler.ts`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `docs/user/scheduler.md`, `CHANGELOG.md`, `tests/scheduler-renderer-store.test.ts`, `tests/scheduler-format.test.ts`, `tests/scheduler-list.test.ts`, `tests/scheduler/automation-form.test.ts`
- produces: automation-form
- consumes: automations-ipc, automations-engine
- gated-by: D-6
- acs: AC-13, AC-15

### S-6 · Automation verbs for sessions

- depends-on: S-3, S-5
- substrate: worktree
- files-may-touch: `src/main/mcp/tool-catalog.ts`, `src/main/mcp/tool-handlers.ts`, `src/main/mcp/plan-tool-call.ts`, `src/main/mcp/plan-input.ts`, `src/main/mcp/validate.ts`, `src/main/mcp/server.ts`, `src/main/scheduler-shell.ts`, `docs/harnu-features.md`, `docs/user/agent-control.md`, `CHANGELOG.md`, `tests/mcp-automation-verbs.test.ts`, `tests/mcp-create-worker-handler.test.ts`
- produces: automation-verbs
- consumes: automations-store, conditions-core
- gated-by: D-3
- acs: AC-14, AC-16

S-1 and S-2 can run in parallel. S-6 comes after S-5 so that an automation an agent creates with days and
times, or several projects, always shows on the screen.

## Acceptance criteria

| id    | statement                                                                                                                                                                                                                                                                                                                                   | proof                                                                           | refines/inherits | covers   |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------- | -------- |
| AC-1  | `nextTime` gives the next weekday 08:30 from any instant of the week, handles up to 12 times a day in any order, and refuses 13 times, an empty day list and a malformed `HH:MM`.                                                                                                                                                           | test:tests/automations/times-core.test.ts::next time                            | —                | R-3      |
| AC-2  | A weekday 08:30 automation asleep until 10:00 runs once at 10:00; asleep until the next day's 08:31 it runs once, not twice; 13 hours late with its next time passed it does not run; with _Skip it_ it never runs a missed time.                                                                                                           | test:tests/automations/times-core.test.ts::missed                               | PRD AC-9         | R-4      |
| AC-3  | In a time zone with daylight saving, a time inside the spring gap runs at the next existing minute, a time in the autumn overlap runs once, and a clock moved back by an hour does not repeat a time already run.                                                                                                                           | test:tests/automations/times-core.test.ts::clock                                | —                | R-3      |
| AC-4  | Every stored worker appears as an automation with equal id, name, prompt, cadence, mode, model, effort, limits, notices, `runOnBoot`, history and on/off state; `schedulers.json` is byte-identical after boot, also when the BUG-166 heal applies; a second boot changes nothing; one broken entry and every steward land in `unmigrated`. | test:tests/automations/migrate.test.ts::migrates                                | PRD AC-8         | R-1, R-2 |
| AC-5  | An `automations.json` with an unknown `version` opens read-only, every save is refused with a message, and the file is not touched.                                                                                                                                                                                                         | test:tests/automations/store.test.ts::unknown version                           | —                | R-2      |
| AC-6  | `hours` holds inside its window and fails outside it, also across midnight; every other condition kind fails when the context lacks its data.                                                                                                                                                                                               | test:tests/automations/events-core.test.ts::conditions                          | —                | R-6      |
| AC-7  | `triggerTrust` matches PRD §6 for every trigger kind, and `needsPeople` is true exactly for `act` with an `others` trigger and no `people` condition.                                                                                                                                                                                       | test:tests/automations/events-core.test.ts::trust                               | PRD AC-11        | R-8      |
| AC-8  | An automation whose `hours` condition fails starts no process, appends one `skipped` run with `skipReason: 'condition'`, the run history shows it, and the next 10 beats write nothing more for that slot.                                                                                                                                  | test:tests/automations/engine-core.test.ts::condition fails                     | PRD AC-10        | R-6      |
| AC-9  | With a fake clock, a weekday 08:30 automation whose computer resumes at 10:00 starts exactly one run at the resume and none at the next beat, whichever of the two comes first; with _Skip it_ it starts none.                                                                                                                              | test:tests/automations/engine-core.test.ts::resume                              | PRD AC-9         | R-4      |
| AC-10 | One automation in 3 projects starts one run per project with its own `run.folder` and `lastRunAt`; three real failures in one project pause that project only, and the other two keep running; a project whose folder is gone pauses and resumes when the folder returns.                                                                   | test:tests/automations/engine-core.test.ts::per project                         | —                | R-5      |
| AC-11 | With 2 ticks running, a due slot waits and starts when a tick ends; while it waits no run line is written; a new due instant of the same project is consumed with one `queued` skip.                                                                                                                                                        | test:tests/automations/engine-core.test.ts::queue                               | —                | R-7      |
| AC-12 | A migrated interval worker runs at the same instants before and after the update, including the first beat after a sleep; a migrated `runOnBoot` worker starts once at boot, not twice.                                                                                                                                                     | test:tests/automations/engine-core.test.ts::unchanged                           | —                | R-1      |
| AC-13 | Today's form saves and reloads _On days and times_, _Only between these hours_, 1 to 20 projects and _If missed_ unchanged, refuses 21 projects and 13 times, shows an automation in 3 projects under each of its folders, and every new string exists in both locale files.                                                                | test:tests/scheduler/automation-form.test.ts::round trip                        | —                | R-10     |
| AC-14 | `create_automation` with `times` and 2 folders makes one automation; `act` or network confirms; a blocked folder in `folders` or added by `set.folders`, an event trigger and a non-`hours` condition are refused by name; `create_worker` answers `deprecated`; `list_workers` rows carry `kind`.                                          | test:tests/mcp-automation-verbs.test.ts::verbs                                  | —                | R-9      |
| AC-15 | `CHANGELOG.md` and `docs/user/scheduler.md` describe days and times, _If missed_, projects and the hours condition.                                                                                                                                                                                                                         | script:node scripts/ci/changelog-gate.mjs && node scripts/ci/user-docs-gate.mjs | —                | R-10     |
| AC-16 | `docs/harnu-features.md` documents the automation verbs with its marker bumped, and `docs/user/agent-control.md` describes them.                                                                                                                                                                                                            | script:node scripts/ci/awareness-gate.mjs && node scripts/ci/user-docs-gate.mjs | —                | R-9      |
| AC-17 | After the migration, the old-watchdog review lists watchdogs from the automations store with their folders, and its offer closes when none is left.                                                                                                                                                                                         | test:tests/scheduler/watchdog-review.test.ts::reads automations                 | —                | R-1      |

## Open decisions

| id  | question                                                                                                                                                                                    | options                                                                                                                                                                                | default | status                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------ |
| D-1 | Most conditions read event data only phase 5 brings. Which conditions does phase 3 evaluate (R-6)?                                                                                          | (a) store every kind and evaluate them in a pure core, but the engine and form offer only `hours`; (b) only the `hours` type exists; (c) all of them now, never matching until phase 5 | (a)     | resolved (a), 2026-12-06 |
| D-2 | With only clock triggers, nothing others can cause exists in phase 3. When does AC-11 of the PRD ship (R-8)?                                                                                | (a) the pure rule and its tests now, the form and verb refusal in phase 5; (b) fully now, accepting event triggers as data to refuse them; (c) all of it in phase 5                    | (a)     | resolved (a), 2026-12-06 |
| D-3 | Do the automation verbs ship in phase 3 (R-9)?                                                                                                                                              | (a) yes, one slice with the docs; (b) in phase 4, with the screen                                                                                                                      | (a)     | resolved (a), 2026-12-06 |
| D-4 | Phase 3 builds on phase 1 (#467) and phase 2 (#486). How are its slices based?                                                                                                              | (a) dispatch from `main` once both have merged; (b) stack now on an integration point of both                                                                                          | (a)     | resolved (a), 2026-12-06 |
| D-5 | The PRD defaults _If missed_ to skip for intervals, but R-1 says nothing changes on update day, and today an overdue interval worker runs at the next beat. What do migrated intervals get? | (a) migrated intervals get `run-once` (today's behaviour), new ones default to `skip`; (b) every interval gets `skip`, so a migrated worker no longer runs on wake                     | (a)     | resolved (a), 2026-12-06 |
| D-6 | Where does today's screen show the day's "found nothing" count (R-6), before the phase 4 cards exist?                                                                                       | (a) on the worker row's second line, "N found nothing today", only when N > 0; (b) only in the run history, as skipped runs                                                            | (a)     | resolved (b), 2026-12-06 |

## Amendments · Deviations

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | by          |
| ---------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| 2026-12-06 | amendment | PRD AC-11 is split: its pure rule (`triggerTrust`, `needsPeople`) ships in phase 3 as AC-7; the form's refusal and `TRIGGER_NEEDS_PEOPLE` move to phase 5, where the first trigger others can cause arrives (D-2).                                                                                                                                                                                                                                                                                                                                                                      | operator    |
| 2026-12-06 | amendment | PRD §10 "A project folder is deleted or moved" is met in phase 3 by a per-project pause with `why: 'folder-gone'` that clears when the folder returns; its Needs-you row and the Remove it here · Choose folder actions are phase 4.                                                                                                                                                                                                                                                                                                                                                    | leader      |
| 2026-12-06 | amendment | `Automation` keeps `runOnBoot` and `automations.json` keeps `pendingNetworkNotice`, beyond PRD §8.1 and §8.2, so that nothing changes on update day (R-1).                                                                                                                                                                                                                                                                                                                                                                                                                              | leader      |
| 2026-12-06 | amendment | Retired stewards (`mode: 'steward'`) are not migrated; they land in `unmigrated` with the reason `steward-retired`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | leader      |
| 2026-12-06 | review    | A cold review found 15 gaps (per-beat skip lines, _Skip it_ racing the beat, missing files in S-3, S-5 and S-6, `runOnBoot`, the BUG-166 heal, stewards, multi-project rows and gates, an untestable engine proof, a split docs AC); all fixed in this revision.                                                                                                                                                                                                                                                                                                                        | leader      |
| 2026-12-06 | card      | S-1 → T12-automations-p3-s-1-days-and-times-and-missed-runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | bookkeeping |
| 2026-12-06 | card      | S-2 → T13-automations-p3-s-2-conditions-and-trust                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | bookkeeping |
| 2026-12-06 | card      | S-3 → T14-automations-p3-s-3-the-automations-store-and-the-migration                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | bookkeeping |
| 2026-12-06 | card      | S-4 → T15-automations-p3-s-4-the-engine-runs-automations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | bookkeeping |
| 2026-12-06 | card      | S-5 → T16-automations-p3-s-5-today-s-form-edits-the-new-rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | bookkeeping |
| 2026-12-06 | card      | S-6 → T17-automations-p3-s-6-automation-verbs-for-sessions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | bookkeeping |
| 2026-12-08 | card      | commit 0 → T18-land-the-phase-3-spec-on-its-own-branch                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | bookkeeping |
| 2026-12-08 | decision  | The 12-hour catch-up rule stays as written: composed with `missedTime`, _Run once_ runs the most recent missed time even when over 12 hours late, as long as the time after it has not come (S-1 finding 1).                                                                                                                                                                                                                                                                                                                                                                            | operator    |
| 2026-12-08 | amendment | `retireStewardsOnBoot` writes nothing to the automations store, but on the boot that migrates it still removes the set-aside stewards' history and hooks and raises its notice (S-3).                                                                                                                                                                                                                                                                                                                                                                                                   | leader      |
| 2026-12-08 | deviation | S-3 also touched `docs/user/scheduler.md` (the "older Harnu" paragraph), `CHANGELOG.md`, three worker-handler/steward tests retargeted to `automations.json`, and new `tests/helpers/stored-workers.ts`, `tests/automations/ipc.test.ts`.                                                                                                                                                                                                                                                                                                                                               | leader      |
| 2026-12-08 | review    | PRD §6 counts only other people's PRs as `others` for check red/green; S-2 follows the spec and treats `mine: true` as `others` too.                                                                                                                                                                                                                                                                                                                                                                                                                                                    | leader      |
| 2026-12-08 | amendment | S-4 settled seven engine choices the spec left open (leader-accepted): an interval miss needs the engine away and more than two periods since `lastRunAt`; a project whose own run is still going keeps interval due-at-end and queues a times slot; `runOnBoot` still starts past the cap of 2, 5 s apart; only a beat calls a folder gone; multi-project Run now queues past the cap (dropped on restart); a waiting run re-checks its conditions; new interval automations get `ifMissed: skip` (R-4).                                                                               | leader      |
| 2026-12-08 | deviation | S-4 also touched `CHANGELOG.md`, `docs/user/scheduler.md`, `src/main/automations/migrate.ts` (per-project record), and retargeted `tests/automations/ipc.test.ts`, `tests/automations/migrate.test.ts`, `tests/scheduler-run-outcome.test.ts`, `tests/scheduler/watchdog-review.test.ts`; `dueWorkers`/`nextRunAt` moved into the engine.                                                                                                                                                                                                                                               | leader      |
| 2026-12-08 | amendment | S-5: form order follows PRD §5.1 (Folder became _In_ under Schedule; _Run on boot_ moved under the disclosure, renamed _Advanced_ → _More_); _If missed_ shows each kind's default until picked; a new worker with no known folder opens the folder picker; countdowns of 48 h or more read in days.                                                                                                                                                                                                                                                                                    | leader      |
| 2026-12-08 | deviation | S-5 also touched `src/main/scheduler-shell.ts` and `src/main/scheduler-core.ts` (pinning now writes the pin on the automation; `pinWorker`/`unpinWorker` generic), new `tests/helpers/automation-api.ts`, and retargeted scheduler/footer/mission-old-surfaces test stubs.                                                                                                                                                                                                                                                                                                              | leader      |
| 2026-12-08 | deviation | S-6 also touched `tests/mcp-tool-catalog.test.ts`, `tests/mcp-plan-input-seam.test.ts` and five doc-marker pin tests (v173 → v174). `list_workers` keeps listing interval automations only (first folder); `list_automations` covers the rest, and `update_worker` on a days-and-times automation refuses `NOT_AN_INTERVAL`.                                                                                                                                                                                                                                                            | leader      |
| 2026-12-08 | review    | Known gaps left for a follow-up card: main's `assertValid` does not cap times at 12 (the form and the S-6 verbs do); the read-only refusal through the verbs is covered by code reading, not a test; the _Notify me_ hint still says a worker "disables itself".                                                                                                                                                                                                                                                                                                                        | leader      |
| 2026-12-09 | decision  | T25 item 4 (the _Notify me_ hint still says a worker "disables itself") is won't-fix: the hint is `scheduler.settings.notifyHint`, drawn only by `SchedulerWorkerDetail.vue`, which phase 4 S-8 deletes with the old screen; the new dialog writes its own copy under `automations.*`.                                                                                                                                                                                                                                                                                                  | leader      |
| 2026-12-09 | decision  | T25 item 5 (the red strip reads "Not saved." for a refused Run now or Stop) is won't-fix: the strip is `SchedulerView.vue`'s and `saveError` is `stores/scheduler.ts`'s, both deleted by phase 4 S-8 (its `stores/automations.ts` replaces them). A fix here would only add a modify/delete conflict to the stack.                                                                                                                                                                                                                                                                      | leader      |
| 2026-12-09 | review    | T25 items 1, 2, 3, 6 and 7 are closed with tests on `feat/automations-phase-3-gaps`: `assertValid` caps times at 12 and checks `HH:MM` (it reuses `MAX_TIMES` and `HHMM` from `times-core.ts`, now exported); the read-only refusal and the event-trigger refusal are driven through the verb handlers by name; a delete of an automation the window read at boot is named in `removed` (`automations:list` records what the window holds); `list_workers` says in its description and in `docs/harnu-features.md` (now v175) that it lists interval automations by their first folder. | leader      |
