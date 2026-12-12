---
status: approved
tier: complex
prd: docs/prds/automations.md
mockup: docs/design/automations/
card: T26
mission: mnt-e05b7a71
---

# Automations P5: events, and one GitHub reader for the app

## Problem

After phase 4 an automation starts only on a clock: _Every few minutes or hours_ or _On days and times_.
Everything the PRD wants it to react to (a review requested from you, a red check, a merged PR, a
session that stops, a step done, a card moved, a file changed) needs either a polling prompt that finds
nothing 96% of the time (PRD §2) or a person watching. The measured time from a review request to a
review started is up to 30 minutes (PRD §12).

The data is ready: `automations/types.ts` already stores every trigger and condition kind of the PRD,
`FolderState.seenKeys` exists for dedupe, and `events-core.ts` evaluates every condition kind. What is
missing is where events come from, and the engine path that turns an event into a run.

GitHub is the second half. Three full `gh pr list --state all` reads hit the same repo today, each with
its own fields and cache: the PR stack (`pr-stack.ts:278`, no cache on the canvas path, 60 s single
flight on the missions path `pr-stack.ts:308`), the review pane (`review-ipc.ts:203`, 30 min), and the
Cleanup scanner (`reaper/scanner-shell.ts:370`, limit 1000, 30 min on disk). Adding PR triggers on top
of that, one read per automation, would multiply the operator's spend. D-11 settled it: one reader for
the app, and phase 5 moves the existing readers onto it.

## Goals

- G-1 An automation can start on any event of PRD §6, and the run says why it ran (PRD AC-17).
- G-2 Events are never lost and never doubled: repeats are dropped, bursts join, a full queue waits
  (PRD AC-18, AC-22).
- G-3 Ten automations on one repo cost the same GitHub reads as one, and so do the PR stack, the
  review pane and the mission facts reading the same repo (PRD AC-19, D-11).
- G-4 Text written by strangers never reaches a prompt (PRD AC-21, §5.10 rule 1), and _Make changes_
  with a trigger strangers can cause needs people (PRD AC-11, §5.10 rules 2 and 3).
- G-5 A run never triggers an automation that listens to sessions (PRD AC-20, §5.10 rule 6).

**Non-goals:**

- NG-1 No workers. The _Do_ field's "start a worker" choice, `jobs-*`, wakes, `start_worker` and the
  60 s worker join are phase 6 (card T27). A stored `do.kind: 'worker'` stays as phase 3 left it.
- NG-2 No merge of equal automations across projects (PRD D-6): its own card, T56 (operator,
  2026-12-11).
- NG-3 No ideas (phase 7) and no bots (phase 8).
- NG-4 No events while Harnu is closed (PRD §13), except what GitHub still holds when it opens: see
  R-9.
- NG-5 No `gh event listen`, webhooks or relay (PRD §6).
- NG-6 The Cleanup scanner and the Cleanup remote facts (`gc/gc-remote-facts.ts`) keep their own
  reads. D-11 names automations, workers, missions, the PR stack and review; the scanner's read is a
  different shape (limit 1000 for merge history, a disk cache across restarts, a per-branch gap-fill)
  and moving it is its own risk. See D-3.
- NG-7 No new subject, group or section on the main screen. Subject defaults follow PRD §5.1.

## Slices

### Delivery shape

One mission, two milestones (operator, 2026-12-11, option A):

1. **Events reach automations** (S-1 to S-7). A new `github-reader.ts` that automations read through,
   local event sources, the engine path, trust, the verbs and the form. Proves PRD AC-17 to AC-22 for
   automations.
2. **The app reads GitHub once** (S-8 to S-11). The PR stack, the mission facts and the review pane
   move onto the reader, one PR each, so a regression in an existing screen stays in its own PR. Proves
   AC-19 for the whole app.

Each slice is one PR. Milestone 1 lands before milestone 2 starts; inside a milestone, slices follow
the dependency line in § Slices.

### The event

Every source emits the same shape (PRD §8.3), built in pure code so tests can feed it:

```ts
interface AutomationEvent {
  kind: Trigger['kind'] // 'pr' | 'issue' | 'session' | 'mission' | 'card' | 'file'
  on: string // the trigger's `on`, or 'changed' for a file
  folder: string // the project folder it belongs to
  /** What one queued run stands for: `pr:org/repo#418`, `session:<id>`, `card:T12`, `file:<path>`. */
  subject: string
  /** Dedupe key (R-3). */
  key: string
  /** The `Trigger:` line (R-6): ids, enum values, shas and valid logins only. */
  line: string
  /** Facts for conditions, never prose: login, branch, draft, labels, paths. */
  facts: ConditionContext
  at: number
}
```

`trust` is not stored on the event: `triggerTrust` (`events-core.ts:101`) derives it from the trigger.

### Sources

| Trigger                        | Source in Harnu                                                                                                                                                                                                                    | Delay     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `pr` review-requested, reply   | The reader's notifications poll (R-1): `reason` `review_requested`, and `mention` / `comment` / `author` on a PR you are part of                                                                                                   | 60 s      |
| `pr` opened, merged            | The difference between two shared PR reads of the repo                                                                                                                                                                             | 60–120 s  |
| `pr` check-red, check-green    | The same difference, on `statusCheckRollup`, only for open PRs (`mine: true` narrows to PRs whose author is you)                                                                                                                   | 60–120 s  |
| `pr` updated-after-review      | The same difference: `headRefOid` moved on a PR where your login has a review in `latestReviews` older than the new head                                                                                                           | 60–120 s  |
| `issue` opened                 | One conditional `repos/{o}/{r}/issues?since=…` read per repo with a live issue trigger                                                                                                                                             | 60 s      |
| `session` stopped/needs/failed | `addTaskEventObserver` (`detect/task-state-hub.ts:174`): _stops_ per D-4, `needs-input` and `failed` on the transition into them, minus sessions automations started (R-7). The reducer never emits `stopped` (`hook-state.ts:10`) | under 1 s |
| `mission` step-done            | The mission pass (`observeOpenMissions`, `mission-ipc.ts:232`) compares each step's state with the last pass and emits on a move into done. The first pass after boot sets the baseline and emits nothing                          | 60 s      |
| `card` moved                   | A board watch per project with a live card trigger. `roadmap-watcher.ts` watches one repo and is re-pointed by the Roadmap view, so the events get their own watcher on the same files; status from/to by diffing the parsed card  | 1 s       |
| `file`                         | One chokidar watch per named path, through its parent folder when it does not exist yet (PRD §10), 2 s debounce, `.git/` and `node_modules/` ignored                                                                               | 2 s       |

A source runs only while an enabled automation has a trigger that needs it, in an unpaused project.
Turning the last one off stops the watch or the poll within one beat.

### Rules

- **R-1 The reader** (`src/main/automations/github-reader.ts`, moved to `src/main/github-reader.ts` in
  S-8 when the rest of the app reads through it). Per repo root, single flight:
  - `prs(repo, { maxAgeMs })` returns the last good read of
    `gh pr list --state all --limit 100 --json <fields>` when it is younger than `maxAgeMs`, else
    reads. `<fields>` is the union of today's PR stack and review pane fields plus `latestReviews`
    (S-1 lists them). It keeps the previous read, so sources can diff.
  - `notifications()` is one app-wide read of `GET /notifications?all=true&participating=true&since=<cursor>`
    (read ones too, so a request opened on github.com before the poll still counts; dedupe stops
    repeats; builder check, 2026-12-11), with `If-Modified-Since` from the last answer and no faster than GitHub's `X-Poll-Interval`. A 304 costs
    nothing (PRD §16). It is filtered to repos with a live PR trigger.
  - `issues(repo)` is the same conditional pattern for one repo.
  - Polling: every 60 s for a repo a live trigger names (120 s when more than 10 repos are polled),
    5 min at `low`, none while reads are paused (`githubReadsPaused()`); the last read is served
    meanwhile and nothing is marked failed (PRD §10). A screen asking with a `maxAgeMs` the poll
    already satisfies costs nothing.
  - Every call goes through `runGh` with consumer `automations` (new `GhConsumer`) in milestone 1. In
    milestone 2 the shared PR read becomes consumer `reader`, and the per-screen calls that stay outside
    the reader keep their own names (D-2).
  - A repo with no GitHub remote, or a `gh` that is absent or signed out, is a fact the reader returns,
    not a throw. Signed out is the sign-in failure class of phase 1.
- **R-2 Match.** An event matches an automation when the automation is enabled, its project is
  `event.folder` and not paused there, and one of its triggers has the same `kind` and `on` (and `to`
  for a card, `path` for a file, `mine` for a PR).
- **R-3 Dedupe.** The key is `kind:subject:on:version`, where version is what makes a repeat a repeat:
  the head sha for PR events (`pr:org/repo#418:review-requested:4be1c02`), the check rollup state plus
  head sha for checks, the notification's `updated_at` for replies, the card's new status for a card,
  the file's mtime for a file, the hook's `ts` for a session. A key in the project's `seenKeys` (kept
  per automation and project) is dropped. `seenKeys` keeps every key younger than 14 days, up to 2,000,
  oldest out first, instead of phase 3's unused "last 200": a 50-PR burst with check changes must not
  push out keys that are still live (my call).
- **R-4 Join.** Events of one automation, project and `subject` inside 30 s of the first become one
  run (PRD §5.1 step 3, read per subject: D-1). Events on different PRs never join, so a 50-PR poll is
  50 runs, not one. The latest names it (`trigger.key`, `trigger.line`); the others go to `trigger.also`.
  The join window lives in memory; a quit inside it loses nothing that matters, because the next read
  emits again and the key was not yet marked seen.
- **R-5 Conditions, then queue.** Conditions are checked against `event.facts` when the join closes. A
  failed condition starts nothing and counts as _found nothing_ for the day (`skipReason: 'condition'`).
  A run that passes takes a free slot of the 2 (`MAX_CONCURRENT_TICKS`), or waits as pending. Every
  key the run stands for (its own and every one in `also`) is added to `seenKeys` when the run starts
  or is skipped, never earlier, so a restart does not fire the joined ones again (AC-7).
- **R-6 The trigger line.** The run's prompt gets one line before it, built only from enum values,
  `org/repo#n`, short shas, card ids and logins that match GitHub's login pattern:
  `Trigger: review requested · org/repo#418 · 4be1c02`. A title, body, branch name, label, file
  content or commit message never goes in it; a branch or label a condition needs is read for the
  condition and dropped. The run reads the PR itself, under its own permissions. The same line is
  stored on the run (`Run.trigger`, `types.ts:141`, written for the first time here) and shown in its
  history row.
- **R-7 Runs do not trigger sessions.** Every session an automation run starts (`SpawnOwner` kind
  `tick`, `companion/session-table.ts:26`) is recorded by session id when the companion spawn path first sees
  it (the owner holds a `workerId` and a random `runId`, `scheduler-shell.ts:855`, not the history's
  run id, so the engine cannot feed the set), and the session source drops events from those ids. Today nothing keyed by session id marks a tick
  (recon, 2026-12-11), so S-2 adds that set. Phase 6 adds wakes to the same set.
- **R-8 Queue.** Pending runs per automation and project are held per `subject`, at most one per
  subject: a new event on a subject already pending joins it (`also`), so one PR never queues twice,
  and 50 PRs queue 50 runs that start 2 at a time (PRD §10). Over 20 pending in one automation, the
  newest 5 stay queued and the rest wait behind one Needs-you row (R-11). This replaces phase 3's
  single `pending` slot; a stored single `pending` reads as a list of one. Clock triggers (and Run
  now) use the subject `clock`, so a `times` or `interval` automation still holds at most one pending
  run and a second due time is still skipped with `skipReason: 'queued'`, as today. See D-1.
- **R-9 Harnu was closed.** Notifications updated since the reader's last stored cursor still
  emit at boot (a review requested overnight starts its run when Harnu opens). PR-diff, session,
  mission, card and file events set a baseline on their first read and emit nothing. On the very first
  start of phase 5 the cursor is now, so old notifications never fire.
- **R-10 Trust.** _Make changes_ plus a trigger whose trust is `others` needs a _From these people_
  condition (`needsPeople`, `events-core.ts:123`, called for the first time here). The form will not
  save without it, and `create_automation` / `update_automation` refuse `TRIGGER_NEEDS_PEOPLE`. The
  people picker offers the repo's collaborators with push (D-12): one
  `repos/{o}/{r}/collaborators?permission=push` read per repo, cached a day, listed by name and
  editable. A `check-red` / `check-green` trigger with `mine: true` is trust `self`: PRD §6 says
  checks are written by others only "for other people's PRs". `triggerTrust` (`events-core.ts:101`)
  treats every PR trigger but `merged` as `others` today, so S-5 changes it.
- **R-11 Needs you.** New `NeedsKind` `many-events`: "{n} PRs at once. Run all, or only the newest 5?"
  with _Run all_ and _Only the newest 5_. Choosing either clears the row. The automation keeps running
  the 5 newest meanwhile.

### Verbs and form

- `create_automation` / `update_automation` accept every trigger kind (`AUTOMATION_TRIGGER_KINDS`,
  `mcp/validate.ts:1335`) and every condition kind. A PR or issue trigger in a project with no GitHub
  remote is refused `TRIGGER_NOT_AVAILABLE` with the reason. `TRIGGER_NEEDS_PEOPLE` as R-10.
- `list_automations` shows each run's `trigger.line`. `github_budget`'s `harnu.byConsumer` gains
  `automations` (and `reader` after S-8).
- The dialog's trigger list shows its four groups, as the mockup's `automation.html` draws them (PRD
  §7.14): Time, Sessions, Missions and board, Files / GitHub. Picking one that needs a detail (a path, a
  card column) turns the row into its small form in place. PR triggers in a project without GitHub are
  disabled with the reason (PRD §10). _Only if_ offers every condition kind; _From these people_ is a
  pill list from the collaborators read.
- Every new string in `en.json` and `pt-BR.json`, worded from PRD §7.15. Any size or token the mockup
  does not settle goes into `design.md` first.

### Slice order

Dependency line: S-1 → S-3; S-2 and S-3 → S-4 → S-5 → S-6 → S-7. Milestone 2: S-7 → S-8 → S-9, S-10 →
S-11.

### S-1 · The reader

`github-reader.ts` with `prs`, `notifications`, `issues` and the collaborators read, the polling rules
of R-1, the budget gate, consumer `automations`. Tests run on recorded `gh` answers, including a 304 and
a rate-limit stderr. First task: record what `gh api -i` gives for a 304 on `/notifications`, since `gh`
may exit non-zero on it; the reader treats either form as "nothing changed".

### S-2 · Local event sources

The session, mission, card and file sources, the tick session set of R-7, and the pure builders of
`AutomationEvent` in `events-core.ts`. Sources start and stop with live triggers.

### S-3 · GitHub event sources

The PR-diff source (opened, merged, check red/green, updated after review) and the notifications and
issues sources, R-9's cursor. Pure diff in `events-core.ts`, tested on pairs of recorded reads,
including a hostile title.

### S-4 · The engine takes events

R-2 to R-6 and R-8 in `engine-core.ts`: a new `PlanReason` `'event'`, events fed to `plan()` through
the same `engineStep` → `store.transact` path, `seenKeys` read and written, `Run.trigger` written, the
trigger line before the prompt, the per-subject queue and its migration from the single slot.

### S-5 · Trust and verbs

R-10, the verbs' trigger and condition kinds, `TRIGGER_NOT_AVAILABLE` for GitHub-less projects, R-11's
Needs-you row in main and in Your move. `docs/harnu-features.md` (marker bump),
`docs/user/agent-control.md`.

### S-6 · The form

The trigger list's groups and their small forms, the conditions, the people picker, the GitHub-less
reason, the run row's trigger line. `design.md` first for anything the mockup leaves open; copy in both
locales.

### S-7 · Milestone 1 in the app

PRD AC-17 to AC-22 checked in the running app (S-7 is the measurement, not new code),
`docs/user/automations.md`, `CHANGELOG.md`.

### S-8 · The PR stack reads through the reader

`fetchPrs` and `fetchPrsCached` (`pr-stack.ts:278`, `:308`) call `prs()`. Background reloads ask with
the reader's age; the manual refresh asks with `maxAgeMs: 0`. Consumer `reader` for the shared read.
The review threads query and the per-PR views stay as they are.

### S-9 · Mission facts read through the reader

`findPrsForWorktrees` and the roadmap PR watch (`roadmap-pr-watch.ts:108`) read `prs()`. The per-commit
CI runs and merge commit reads (`pr-stack.ts:655–776`) keep their caches and consumer `missions`.

### S-10 · The review pane reads through the reader

`fetchPrJson` (`review-ipc.ts:203`) reads `prs()`. Its 30 min cache goes; opening the pane serves what
the reader holds when it is fresh. Writes (`runGhStdin`) are unchanged.

### S-11 · One read in the whole app

AC-19 measured in the running app with the PR stack open, the review pane open, a mission with linked
PRs and 10 automations on one repo. Changelog.

## Acceptance criteria

Each is checked by a session that did not build it.

- [ ] AC-1 (PRD AC-17) A review requested from the operator on a repo with a _Review requested_
      automation starts its run within 2 minutes, and the run's history row and prompt start with
      `Trigger: review requested · org/repo#n · <sha>`.
- [ ] AC-2 (PRD AC-18) Three events on one PR for one automation and project within 30 s start one
      run whose `trigger.also` lists the other two; three events on three PRs start three runs.
- [ ] AC-3 (PRD AC-19, milestone 1) With 10 automations with PR triggers on one repo, the reader's
      `runGh` calls for that repo over 10 minutes equal those with 1 automation (test on recorded
      answers, and counted once in the app).
- [ ] AC-4 (PRD AC-20) A session started by an automation run that stops, fails or needs input starts
      no automation listening to sessions; an operator's session doing the same does.
- [ ] AC-5 (PRD AC-21) A PR whose title is the fixed hostile string of the test (instructions, a fake
      `Trigger:` line, a newline) starts a run whose prompt and stored run contain none of it.
- [ ] AC-6 (PRD AC-22) An event that arrives while 2 runs are going starts its run after them, and is
      not lost across a restart while it waits.
- [ ] AC-7 The same event read twice (two polls, a restart) starts one run.
- [ ] AC-8 50 PR events in one automation queue one run per PR, start 2 at a time, and over 20 raise
      exactly one _many-events_ row; _Only the newest 5_ leaves 5.
- [ ] AC-9 _Make changes_ with a PR trigger and no people cannot be saved in the form, and
      `create_automation` refuses it with `TRIGGER_NEEDS_PEOPLE`.
- [ ] AC-10 At budget `low` the reader polls every 5 minutes; while reads are paused it makes no call,
      serves the last read, and no automation is marked failed.
- [ ] AC-11 With the last event trigger turned off, its watch or poll stops within one beat.
- [ ] AC-12 (milestone 2, PRD AC-19 for the app) With the PR stack and the review pane open, a mission
      linked to PRs, and 10 automations on one repo, that repo gets one `gh pr list` per reader period.
- [ ] AC-13 The PR stack, the review pane and the mission facts show the same data as before their move
      (their existing tests pass unchanged, plus one test per screen that it reads through `prs()`).
- [ ] AC-14 Every new string is in both locale files; every new control has a label or tooltip.

## Open decisions

| Id  | Question                                                                                                                   | Recommendation                                                                                                                                   | Status                         |
| --- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| D-1 | PRD §5.1 says one pending run per automation and project; PRD §10 says one run per PR key when 50 PRs arrive. Which holds? | One run per PR: the join and the queue are per subject (R-4, R-8); clock triggers keep one slot                                                  | resolved 2026-12-11 (operator) |
| D-2 | How the shared read shows in `github_budget`'s per-consumer counts once several screens share it                           | A new consumer `reader` for the shared PR read; screens keep their own names for the calls they still make alone                                 | my call, 2026-12-11            |
| D-3 | Does the Cleanup scanner move onto the reader too?                                                                         | No (NG-6): D-11 does not name it, and its read is a different shape. A card after milestone 2 can revisit it once the reader has a history mode  | resolved 2026-12-11 (operator) |
| D-4 | What does "A session stops" fire on? The hook reducer never emits `stopped` (`hook-state.ts:10`)                           | Each turn's end: the `Stop` hook's move into `idle`, deduped by the hook's `ts`, operator sessions only (R-7). Not the process exit, not a close | resolved 2026-12-11 (operator) |

## Amendments · Deviations

| Date       | What                                                                                                                                                                                                                        |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-11 | Builder check: `stopped` source corrected (D-4), `observeOpenMissions` line, R-7's feed, notifications read with `all=true`, every joined key marked seen, `seenKeys` by age, `mine` checks are trust `self`, clock subject |
