---
status: approved
tier: complex
prd: docs/prds/automations.md
mockup: docs/design/automations/
---

# Automations P2: missions watched by Harnu

## Problem

Open missions are watched today by `delivery-watchdog` workers: a Scheduler worker in `observe` mode,
created by `orchestrate-delivery`, that starts a fresh `claude` process about every 30 minutes to read
`mission_list`, `mission_get`, `get_session` and `list_worktrees` and decide whether anything is stuck.
On the measured install (PRD §2, 2026-11-24 to 2026-12-03):

- session-made watchdogs ran 3,410 times and sent 1,496 notices for 1 real action;
- 816 of the 1,256 runs a day came from workers that sessions created;
- 10 watchdogs kept checking a mission that was already closed, about 480 runs a day.

Everything a watchdog reads, Harnu's main process already holds. The mission observer
(`src/main/missions/observer.ts`) makes a pass over every open mission every 60 seconds with no model,
and the fleet snapshot carries every linked session's `taskState`, `hibernated`, `inflight` and
`lastTransitionAt`. The watchdog is a model reading what Harnu could compute.

Request atoms, from PRD §5.6 and §5.7:

- R-1 The existing mission observer gets the three rules: stalled, pushed with no PR, waiting for you.
- R-2 Each finding raises one notice, keyed so the same situation never repeats.
- R-3 The check stops when the mission closes.
- R-4 The notice goes to Your move and to the mission's own next-step card.
- R-5 `delivery-watchdog` stays as a skill for other uses; `orchestrate-delivery` stops creating a worker for it.
- R-6 Old watchdogs keep running after the update until the operator decides; one review offers to remove them, all ticked, and nothing is removed without a click.

## Goals

- G-1 A stalled or parked step reaches the operator within about a minute of crossing the line, with no `claude` process started.
- G-2 A finding is said once. It is said again only when the situation changes.
- G-3 A closed mission costs nothing.
- G-4 New missions get no watchdog worker; old ones can be removed in one reviewed click.

**Non-goals:**

- NG-1 No new screen. The review of old watchdogs is a dialog over the existing Scheduler takeover (R-6). The Needs you section of the new Automations screen is phase 4.
- NG-2 No automatic action on a finding: Harnu never wakes, messages or dispatches a session because a step stalled (R-1).
- NG-3 No removal of the `delivery-watchdog` skill or its staging (R-5).
- NG-4 No change to the Scheduler's run engine or `schedulers.json` (R-6). Phase 1 (card T1) owns failures and the `notify` key.

**Anti-goals:** a finding that repeats on every pass; a notice for a healthy step that is merely long; a git
probe per worktree per minute on a repo with dozens of worktrees; any write to a mission record from the
watch rules.

### Design

#### The findings

One pure module, `src/main/missions/watch.ts`, takes a mission record, its derived step states, the
linked sessions' states and the worktree probes, plus `now`, and returns the findings. It reads no file,
runs no process and has no clock of its own.

| Finding     | Rule                                                                                                                                                                                                                                                                                                                      | Key                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| **Stalled** | A step in state `running` whose linked sessions are all quiet: none `working`, none `hibernated`, none `inflight`, none with a parked approval, and the newest `lastTransitionAt` (or transcript `modified`, whichever is later) is over 60 minutes old. A step with no `session` link is judged by the leader's session. | `<missionId>/<stepId>:stalled@<newest>` |
| **Parked**  | A step not `done` whose `worktree` link has at least one commit past its base, a clean tree, no `pr` link after the pass's own PR attach, and no linked session `working` or `inflight`.                                                                                                                                  | `<missionId>/<stepId>:no-pr@<head sha>` |

- A parked session is not a stall: it resumes when selected. A session with an Approval Inbox row is waiting on the operator, which the inbox already says.
- `<newest>` is the ISO time the rule read, so any new activity changes the key and a later stall is new.
- The parked key is the head SHA: a new commit makes it new; the same pushed branch never repeats.
- A step can be both stalled and parked; both are reported, the parked one first (it names the action).
- Waiting for you (the PRD's third rule) adds nothing new (D-1): an operator blocker is already an `unblock` item in the waiting list, and the renderer's cue re-nudges it at 30 minutes and 1, 2 and 4 hours. The spec relies on both.

#### Where the inputs come from

- **Missions:** the pass already reads every open record (`observeV4Records` in `src/main/mission-ipc.ts`). The watch runs inside that pass, after the PR attach, so a PR the pass just found already counts. Which records it reads is D-3.
- **Sessions:** the same fleet rows `get_session` builds (`buildFleetSnapshot`, `src/main/mcp/fleet-snapshot.ts`), filtered to the mission's linked ids.
- **Worktrees:** a probe of only the worktrees linked to a step that is not `done` and holds no `pr` link: `git status --porcelain`, `git rev-parse HEAD`, and the commit count past the merge base with the repo's default branch. A worktree is probed at most once every 5 minutes (`WATCH_PROBE_MIN_MS`), and again sooner only when its `HEAD` or index file changed. A missing path is skipped, never an error.

#### Where a finding goes

- **The waiting list.** `waitingListV4` (`src/main/missions/waiting.ts`) gains two kinds, `stalled` and `parked`, built from the findings the observer holds for that mission. They rank after `unblock` and before `accept`. Because the dropdown's `next`, Your move's one mission card and `mission_get` all read that list, R-4 is met without a second channel. The item's `ask` names the step and the action ("Step "Ship the importer" is pushed with no PR: dispatch the shipper"); the wording lives in `waiting.ts` like every other item.
- **One Activity notice per new key**, through the same `notify.push` command the `notify` verb uses, deep-linked to the mission's leader. Several new keys in one pass and one folder make one notice that leads with the count.
- **The ledger.** A new key is recorded as one observed row (kind `watch`, ref = the key) in the mission's ledger (`src/main/missions/ledger-store.ts`). This row is what makes "said once" survive a restart: a key that already has a row raises no notice. An older Harnu drops a row of an unknown kind on read, so the file stays readable by it.
- The current findings are held in memory per mission and replaced on every pass. A mission that is not in the pass (closed, or its folder gone) has none, so its items leave the waiting list and its Your move card closes as `source-resolved` (R-3).

#### Old watchdogs

- **Found** by their prompt: it starts with `/harnu:delivery-watchdog` or `/capy:delivery-watchdog` after leading space. Their mode and author do not matter.
- **Kept running.** Nothing in this phase pauses, edits or removes them.
- **Offered once.** When at least one is found and the operator has not answered the offer, one Your move card of kind `go_no_go` is filed (`automations.update.row`: "{n} old delivery watchdogs are no longer needed"). Its action opens the review dialog; "Keep them" closes the card and records the answer so it is not filed again. The card opens a dialog over the Scheduler takeover (D-2).
- **The dialog** lists each watchdog with its folder, its cadence, its runs in the last 7 days and whether its folder still has an open mission ("all missions closed" when not). Every row is ticked. **Remove {n}** deletes exactly the ticked ones through the Scheduler's existing delete path; **Keep them** removes nothing. A watchdog sweeps a whole folder, not one mission, so "its mission" means its folder's open missions.

#### The skills

- `orchestrate-delivery` drops step 3 ("A watchdog on the Scheduler") and its `Heartbeat` line says Harnu watches the mission itself.
- `delivery-watchdog` keeps working. Its description gains one sentence: Harnu's observer already raises stalled and parked steps, so this skill is for a sweep the operator asks for by hand.

## Slices

### S-1 · The watch rules

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/missions/watch.ts`, `tests/missions/watch.test.ts`
- produces: watch-rules
- consumes: existing:mission-step-state, existing:fleet-snapshot
- gated-by: D-1
- acs: AC-1, AC-2, AC-3

### S-2 · The observer runs the rules and says each finding once

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/main/mission-ipc.ts`, `src/main/missions/watch-probe.ts`, `src/main/missions/ledger-store.ts`, `src/main/mission-ledger.ts`, `tests/missions/watch-pass.test.ts`, `tests/missions/watch-probe.test.ts`
- produces: watch-findings, watch-notices
- consumes: watch-rules, existing:mission-observer, existing:notify-push, existing:mission-ledger
- gated-by: D-3
- acs: AC-4, AC-5, AC-6

### S-3 · Findings in the waiting list, Your move and `mission_get`

- depends-on: S-2
- substrate: worktree
- files-may-touch: `src/main/missions/waiting.ts`, `src/main/your-move/source-mission.ts`, `src/renderer/src/lib/mission-pane-view.ts`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `docs/harnu-features.md`, `docs/user/missions.md`, `CHANGELOG.md`, `tests/missions/waiting.test.ts`, `tests/your-move/source-mission.test.ts`
- produces: watch-waiting-items
- consumes: watch-findings, existing:mission-waiting-list, existing:your-move-mission-source
- acs: AC-7, AC-8, AC-12

### S-4 · Skills stop creating watchdogs

- depends-on: S-3
- substrate: session
- files-may-touch: `resources/skills/skills/orchestrate-delivery/SKILL.md`, `resources/skills/skills/delivery-watchdog/SKILL.md`, `docs/user/bundled-skills.md`, `docs/harnu-features.md`
- produces: —
- consumes: watch-waiting-items
- acs: AC-9

### S-5 · Review old watchdogs

- depends-on: S-2
- substrate: worktree
- files-may-touch: `src/main/scheduler-core.ts`, `src/main/scheduler-ipc.ts`, `src/main/your-move/source-watchdogs.ts`, `src/preload/index.ts`, `src/renderer/src/components/SchedulerView.vue`, `src/renderer/src/components/WatchdogReviewDialog.vue`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`, `docs/user/scheduler.md`, `CHANGELOG.md`, `tests/scheduler/watchdog-review.test.ts`
- produces: watchdog-review
- consumes: existing:scheduler-store, existing:your-move-queue
- gated-by: D-2
- acs: AC-10, AC-11

## Acceptance criteria

| id    | statement                                                                                                                                                                               | proof                                                                                  | refines/inherits | covers   |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------- | -------- |
| AC-1  | A running step whose linked sessions are all quiet for 61 minutes is stalled; one `working`, `hibernated`, `inflight` or approval-holding session, or 59 minutes, makes it not stalled. | test:tests/missions/watch.test.ts::stalled                                             | —                | R-1      |
| AC-2  | A step with commits past its base, a clean tree, no `pr` link and nobody working is parked; a dirty tree, a `pr` link or a working session makes it not parked.                         | test:tests/missions/watch.test.ts::parked                                              | —                | R-1      |
| AC-3  | The same situation gives the same key on every pass; new session activity or a new commit gives a new key.                                                                              | test:tests/missions/watch.test.ts::keys                                                | —                | R-2      |
| AC-4  | A step quiet for 61 minutes raises exactly one notice over 10 passes and across a restart, with no `claude` process started.                                                            | test:tests/missions/watch-pass.test.ts::one notice                                     | PRD AC-5         | R-1, R-2 |
| AC-5  | After a mission closes, the next pass reads no session or worktree for it, its findings are gone, and its Your move card closes as `source-resolved`.                                   | test:tests/missions/watch-pass.test.ts::closed mission                                 | PRD AC-6         | R-3      |
| AC-6  | A linked worktree is probed at most once in 5 minutes unless its `HEAD` or index changed, and a worktree path that is gone is skipped.                                                  | test:tests/missions/watch-probe.test.ts::bounded                                       | —                | R-1      |
| AC-7  | `stalled` and `parked` items rank after `unblock` and before `accept`, and Your move files them as the mission's one card.                                                              | test:tests/missions/waiting.test.ts::watch items                                       | —                | R-4      |
| AC-8  | `mission_get`'s `waiting` carries the new kinds, and `docs/harnu-features.md` says so with its marker bumped.                                                                           | script:node scripts/ci/awareness-gate.mjs                                              | —                | R-4      |
| AC-9  | `orchestrate-delivery` no longer tells a session to create a watchdog worker; `delivery-watchdog` is still bundled and stageable.                                                       | script:! grep -n "create_worker" resources/skills/skills/orchestrate-delivery/SKILL.md | —                | R-5      |
| AC-10 | After the update the old watchdogs still exist and still run. Only the dialog's Remove button removes them, and only the ticked ones.                                                   | test:tests/scheduler/watchdog-review.test.ts::only ticked                              | PRD AC-7         | R-6      |
| AC-11 | The offer is filed once; Keep them closes it and it is not filed again.                                                                                                                 | test:tests/scheduler/watchdog-review.test.ts::offered once                             | —                | R-6      |
| AC-12 | `CHANGELOG.md` and `docs/user/missions.md` describe the native watch, and `docs/user/scheduler.md` the review.                                                                          | record:changelog                                                                       | —                | R-4, R-6 |

## Open decisions

| id  | question                                                                                                                                                                                                                 | options                                                                                                                                                                | default | status                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------ |
| D-1 | The PRD's third rule, an operator blocker older than 2 hours, is already an `unblock` item in the waiting list, and the renderer's cue re-nudges it at 30 minutes and 1, 2 and 4 hours. Does phase 2 add anything (R-1)? | (a) nothing new: the rule is met by the existing item and cue, and the spec says so; (b) one extra Activity notice at 2 hours, keyed `<missionId>/<blockerId>:waiting` | (a)     | resolved (a), 2026-12-04 |
| D-2 | Where does the old-watchdog review live before the Automations screen exists (R-6)?                                                                                                                                      | (a) a Your move card that opens a dialog over the Scheduler takeover; (b) no offer until phase 4, watchdogs just keep running                                          | (a)     | resolved (a), 2026-12-04 |
| D-3 | Which missions does the watch read (R-1)? The observer's write leg touches only v4 records, but the watch never writes the record.                                                                                       | (a) every open record, v4 and the converted view of an older one; (b) v4 records only                                                                                  | (a)     | resolved (a), 2026-12-04 |

## Amendments · Deviations

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                                                                                                | by          |
| ---------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| 2026-12-06 | card      | S-1 → T6-automations-p2-s-1-the-mission-watch-rules-stalled-parked                                                                                                                                                                                                                                                                                                                          | bookkeeping |
| 2026-12-06 | card      | S-2 → T7-automations-p2-s-2-the-mission-observer-runs-the-watch-rules                                                                                                                                                                                                                                                                                                                       | bookkeeping |
| 2026-12-06 | card      | S-3 → T8-automations-p2-s-3-stalled-and-parked-steps-in-the-waiting-list                                                                                                                                                                                                                                                                                                                    | bookkeeping |
| 2026-12-06 | card      | S-4 → T9-automations-p2-s-4-orchestrate-delivery-stops-creating-watchdog                                                                                                                                                                                                                                                                                                                    | bookkeeping |
| 2026-12-06 | card      | S-5 → T10-automations-p2-s-5-review-and-remove-old-delivery-watchdogs                                                                                                                                                                                                                                                                                                                       | bookkeeping |
| 2026-12-06 | deviation | S-2 also touched `src/main/index.ts` (wires the watch notifier to `notify.push`), `CHANGELOG.md`, `tests/mission-view-ipc.test.ts` (split to match D-3 (a)) and the two ledger tests' kind lists (new `watch` row). A stall is judged from the transcript's last-modified time, not `lastTransitionAt`, which nothing records; an in-memory value would break "said once" across a restart. | leader      |
| 2026-12-06 | deviation | S-3 also touched `src/main/mission-ipc.ts` (registers the findings reader), `src/main/mission-cue.ts` (both kinds standing: one chime, no re-nudge), `MissionDropdownNext.vue` (eyebrow colour), `design.md` (kind table rows) and the tests that pinned the old rank and the v169 marker. It extended S-2's CHANGELOG bullet instead of adding one.                                        | leader      |
| 2026-12-06 | deviation | S-4 also touched `CHANGELOG.md`, `resources/skills/CATALOG.md` (the watchdog's row), `tests/skill-orchestrate-delivery-v4.test.ts` (assertion inverted) and five marker-pin tests (v171). The "run by hand" sentence went into `delivery-watchdog`'s one-sentence description, as this spec asks, and its catalog row.                                                                      | leader      |
| 2026-12-06 | deviation | S-5 also touched `src/main/your-move/core.ts`, `src/main/your-move/hygiene.ts`, `src/renderer/src/lib/your-move-view.ts`, `YourMoveCard.vue`, `src/main/index.ts`, a dialog characterization test row and `tests/perf/timer-coverage.perf.ts` (the new interval).                                                                                                                           | leader      |
