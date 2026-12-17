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

1. **Events reach automations** (S-1 to S-7, plus S-12 and S-13, added after S-1 and S-2 merged). A new `github-reader.ts` that automations read through,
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
  /** Facts for conditions, never prose: login, author, branch, draft, labels, paths. */
  facts: ConditionContext
  at: number
}
```

`trust` is not stored on the event: `triggerTrust` (`events-core.ts:101`) derives it from the trigger.

### Sources

| Trigger                        | Source in Harnu                                                                                                                                                                                                                                                                      | Delay     |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| `pr` review-requested, reply   | The reader's notifications poll (R-1): `reason` `review_requested`, and `mention` / `comment` / `author` on a PR you are part of. A notification is only a hint: R-12 confirms it with one read before it becomes an event                                                           | 60 s      |
| `pr` opened, merged            | The difference between two shared PR reads of the repo (both of R-1's lists)                                                                                                                                                                                                         | 60–120 s  |
| `pr` check-red, check-green    | The same difference, on `statusCheckRollup`, only for open PRs (`mine: true` narrows to PRs whose author is you)                                                                                                                                                                     | 60–120 s  |
| `pr` updated-after-review      | The same difference: `headRefOid` moved on a PR where your login has a review in `latestReviews` older than the new head                                                                                                                                                             | 60–120 s  |
| `issue` opened                 | One conditional `repos/{o}/{r}/issues?since=…` read per repo with a live issue trigger                                                                                                                                                                                               | 60 s      |
| `session` stopped/needs/failed | `addTaskEventObserver` (`detect/task-state-hub.ts:174`): _stops_ per D-4, `needs-input` and `failed` on the transition into them, minus sessions automations started (R-7). The reducer never emits `stopped` (`hook-state.ts:10`)                                                   | under 1 s |
| `mission` step-done            | The mission pass (`observeOpenMissions`, `mission-ipc.ts:232`) compares each step's state with the last pass and emits on a move into done. The first pass after boot sets the baseline and emits nothing                                                                            | 60 s      |
| `card` moved                   | A board watch per project with a live card trigger. `roadmap-watcher.ts` watches one repo and is re-pointed by the Roadmap view, so the events get their own watcher on the same files; status from/to by diffing the parsed card; the move's version is the card file's mtime (R-3) | 1 s       |
| `file`                         | One chokidar watch per named path, through its parent folder when it does not exist yet (PRD §10), 2 s debounce, `.git/` and `node_modules/` ignored. The path must stay inside the project (below)                                                                                  | 2 s       |

A source runs only while an enabled automation has a trigger that needs it, in an unpaused project.
Turning the last one off stops the watch or the poll within one beat.

**A file path stays inside the project.** A `file` trigger's `path` is relative to the project and
stays inside it once `.` and `..` are resolved. An absolute path, a `..` that climbs out, or a path
whose real path (symlinks followed) leaves the project is refused: the form will not save it,
`create_automation` / `update_automation` refuse it with `BAD_ARGS`, and the source starts no watch
for a stored one that fails the check (it is skipped; the other watches still start). An observe-mode
create runs without a confirm, so this check is the only gate.

**Who caused it** (`facts.login`, what the `people` condition checks). The notifications payload
names no actor, so each kind says where its login comes from:

| Event                                                             | `facts.login`                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pr` opened, merged, check-red, check-green, updated-after-review | The PR's `author.login` from `prs()`                                                                                                                                                                                                                             |
| `pr` review-requested                                             | The requester: `review_requester.login` of the newest `review_requested` entry naming you in `repos/{o}/{r}/issues/{n}/events` (R-12's read). The PR's `author.login` from `prs()` goes in `facts.author`                                                        |
| `pr` reply                                                        | The author of that comment or review: `user.login` of each new comment or review body not yours in `pulls/{n}/comments`, `issues/{n}/comments` or `pulls/{n}/reviews` (R-12's read; one event each). The PR's `author.login` from `prs()` goes in `facts.author` |
| `issue` opened                                                    | The issue's `user.login`                                                                                                                                                                                                                                         |
| `session`, `mission`, `card`, `file`                              | None: these are local, their trust is `self`, and no `people` gate applies                                                                                                                                                                                       |

An event whose login cannot be read (the read failed, the account is gone) carries no login, so a
`people` condition does not pass and the run does not start.

**A request or a reply checks two people** (D-6, resolved 2026-12-13: operator confirmed). A review request and a reply each have
someone who acted (the requester, the commenter) and someone who wrote the PR. For those two kinds the
`people` condition passes only when both `facts.login` and `facts.author` are on its list, so a
teammate asking for your review on a stranger's PR, or a teammate replying on one, never lets a _Make
changes_ run act on stranger-written content. Your own login always passes the author half, whether
or not the list names you: on your own PR `facts.author` is you, and a teammate's reply there must
start the run without you adding yourself (the picker offers you, but nothing adds you). The other PR
kinds already check the author. R-12's reads (stp-16) carry `facts.author` and the `people` check
applies it.

**What each condition reads.** A condition is offered only where its fact exists:

| Condition                   | Fact                                           | Offered on                     |
| --------------------------- | ---------------------------------------------- | ------------------------------ |
| `people`                    | `facts.login` (above)                          | `pr`, `issue`                  |
| `labels`, `branch`, `draft` | the PR's or issue's own fields from the reader | `pr` (`labels` on `issue` too) |
| `paths`                     | the changed paths of the file event            | `file` only                    |
| `hours`                     | the clock                                      | every trigger                  |

`paths` on a PR trigger and `failed-times` are not offered in phase 5: the PR read has no `files`
(adding it would make every 100-PR read far heavier) and nothing counts failures per PR yet. The form
does not list them for those triggers, and the verbs refuse them with `CONDITION_NOT_AVAILABLE`, naming
the reason. A later card can add a per-PR files read and a failure count.

### Rules

- **R-1 The reader** (`src/main/automations/github-reader.ts`). It stays there even though the PR stack,
  the mission facts, the card watch and the review pane all read through it: a move would only change
  imports (decided by the operator on 2026-12-17, see the mission log). Per repo root, single flight:
  - `prs(repo, { maxAgeMs })` returns the last good read when it is younger than `maxAgeMs`, else
    reads. A read is two lists with the same `--json <fields>`: `gh pr list --state open --limit 200`
    (every open PR, so an old one still emits check, merged and updated-after-review events; this repo
    had 45 open on 2026-12-13, 23 of them outside the newest 100) and
    `gh pr list --state all --limit 100` (the newest, for opened and merged). A PR that was open in the
    last read and is in neither list now is read once by number (`gh pr view <n> --json <fields>`) so
    its merge or close is not missed. `<fields>` is the union of today's PR stack and review pane fields
    plus `latestReviews` (S-1 lists them). It keeps the previous read, so sources can diff.
  - `notifications()` is one app-wide read of `GET /notifications?all=true&participating=true&since=<cursor>`
    (read ones too, so a request opened on github.com before the poll still counts; dedupe stops
    repeats; builder check, 2026-12-11), with `If-Modified-Since` from the last answer and no faster than GitHub's `X-Poll-Interval`. A 304 costs
    nothing (PRD §16). It is filtered to repos with a live PR trigger. The cursor (`since` and `If-Modified-Since`) advances only after every event of that answer has been evaluated: written to the pending queue (R-4), marked seen because its conditions failed (R-5), or held as an unconfirmed hint (R-12). A quit between the read and the write reads the same notifications again.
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
  the head sha for opened, merged and updated-after-review, read from `prs()`, the id of the
  `review_requested` event R-12 read for a review request (so a re-request with no new commit is a new
  event: `pr:org/repo#418:review-requested:39195909878`), the check rollup state plus
  head sha for checks, the comment or review id R-12 read for replies, the card file's mtime for a card move (so review → in progress → review is two moves),
  the file's mtime for a file, the hook's `ts` for a session. A key in the project's `seenKeys` (kept
  per automation and project) is dropped. `seenKeys` keeps every key younger than 14 days, up to 2,000,
  oldest out first, instead of phase 3's unused "last 200": a 50-PR burst with check changes must not
  push out keys that are still live (my call).
- **R-4 Join.** Events of one automation, project and `subject` inside 30 s of the first become one
  run (PRD §5.1 step 3, read per subject: D-1). Events on different PRs never join, so a 50-PR poll is
  50 runs, not one. The latest names it (`trigger.key`, `trigger.line`); the others go to `trigger.also`.
  An event is written to the project's pending queue (R-8) as it arrives, with the join's `closesAt`, not held in memory: the diff, session, mission, card and file sources set a baseline on their first read after boot (R-9) and would never emit it again. At boot a joining entry whose `closesAt` has passed closes at once. Keys are still marked seen only when the run starts or is skipped (R-5).
- **R-5 Conditions, then queue.** The fact conditions (`people`, `labels`, `branch`, `draft`, `paths`, `failed-times`) are checked against each event's own `facts` as it arrives, before it joins (R-4): an event that fails them joins nothing and its key is marked seen at once, so a bot comment after a teammate's reply drops the bot's event and keeps the teammate's. `hours` is checked when the join closes. The fact conditions apply to event runs only; a clock run (and Run now) checks `hours` alone, so a _Make changes_ automation with a PR trigger and a clock trigger still runs on the clock (D-5). That is safe for R-10: a clock run is not caused by anyone else. A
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
- **R-7 Runs do not trigger sessions.** The session source drops events from every session an
  automation run caused, held in one set keyed by session id (`automations/tick-sessions.ts`),
  persisted 0600 under `userData` the way `mcp/scoped-sessions.ts` keeps its store, so a restart forgets
  none:
  - The run itself. The engine mints the run's session id, passes it with `--session-id`, and notes it
    in the set before the spawn, so this holds whether or not the companion mod is on or loads. When
    the companion is on it also feeds the set when a `/clear` re-keys the binding.
  - Sessions the run starts. Today a _Make changes_ tick connects with the shared `harnu.mcp.json`
    (`tickMcpConfigFor`, `scheduler-shell.ts`), which does not say which run is calling. Each _Make
    changes_ run instead gets a scoped credential of its own: a new `run` role in `mcp/scope.ts`, beside
    `worker`, `verifier` and `observer`, minted per run and naming the automation, the project and the
    run's session id, written to the run's own 0600 `--mcp-config` the way an observe tick already gets
    its `observer` credential. The role holds every verb the shared config gives an act tick today, so
    what a run may do does not change. A `create_session` made on that credential notes the new
    session id in the same set, synthetic id first and the real id when it materializes. A session
    started that way gets no Harnu MCP config of its own (an agent-controlled spawn never does), so it
    cannot start a third. An _Observe_ run's `observer` credential cannot call those verbs, so it needs
    nothing. S-12 mints the credential.
  - Cards a run dispatches. A drained card spawns as `spawnedBy: 'agent'` without `agentControlled`, so
    today a card that is not a mission step's work gets the shared `harnu.mcp.json` (`pty.ts`, the last
    branch of the MCP config). A `submit_manifest` made on a run's credential therefore records the run
    on every card it stamps (`dispatchedBy`, written by the server beside `approved`, refused by
    `update_card` like it), since the drain may spawn the card much later or after a restart. A stamp
    from a manifest submitted without a run credential removes `dispatchedBy`, so a card a run once
    stamped and a normal session submits again drains like any other card. The drain
    (`manifest-drain-shell.ts`) leaves a note for that spawn the way it already does for a step card,
    and `pty:create` then withholds `harnu.mcp.json`, keeps a step card's own step credential (it holds
    no verb that starts a session), and notes the session id it minted in the set.
  - Resumes. A `claude-resume` gets back only a step's scope (`pty.ts` asks `scopedSessionFor`), and the
    renderer's resume spec carries no `agentControlled` (`spawn-spec.ts`), so a drained card or a
    `create_session` child that is parked, paused or outlives a restart would come back with the shared
    `harnu.mcp.json`. The set therefore records, per session id, that its config is withheld, the way
    `rememberScopedSession` records a step's scope: `pty:create` gives a `claude-resume` of a session in
    the set no `harnu.mcp.json`, keeps a step card's step credential, and the session stays in the set,
    so what it starts is still noted and its turns are still dropped. These withhold records live apart
    from the run ids: the run ids keep the 1,000-entry cap `tick-sessions.ts` has today (the oldest
    leaves first; a run's own session is never resumed by Harnu), while a withhold record is never
    evicted by count. It leaves only when its session's transcript is gone (checked when the store
    loads), since nothing can resume that session any more.
  - Sessions a run messages. A `message_session` sent on a run's credential marks the recipient for one
    turn: every session event of its first turn that starts after the send is dropped, the
    `needs-input` and `failed` that fire as the state starts inside the turn as well as the stop that
    ends it (D-4). The mark lapses when that turn ends, in a stop or a failure, however long the turn
    runs. The 10 minutes (my call) count only while no turn has started: a recipient that is busy or
    never takes the message loses the mark then, and a turn that started inside them keeps it until it
    ends. The native `SendMessage` names no run, so an act run
    does not get it: the run's argv adds it to `--disallowedTools` (an act tick has no deny list today,
    `scheduler-core.ts`). S-12 does both.

  Phase 6 adds wakes to the same set.

- **R-8 Queue.** Pending runs per automation and project are held per `subject`, at most one per
  subject: a new event on a subject already pending joins it (`also`), so one PR never queues twice,
  and 50 PRs queue 50 runs that start 2 at a time (PRD §10). Over 20 pending in one automation, the
  newest 5 stay queued and the rest wait behind one Needs-you row (R-11). This replaces phase 3's
  single `pending` slot; a stored single `pending` reads as a list of one. Clock triggers (and Run
  now) use the subject `clock`, so a `times` or `interval` automation still holds at most one pending
  run and a second due time is still skipped with `skipReason: 'queued'`, as today. See D-1. An
  unconfirmed hint (R-12) is not in this queue: it holds no subject's slot, does not count toward the
  20, and a confirmed check-red on the same PR queues as if the hint were not there.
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
- **R-12 A notification is confirmed by one read.** Only when a live automation listens to that
  `on` in that repo:
  - `review-requested`: `repos/{o}/{r}/issues/{n}/events?per_page=100`. GitHub answers oldest first and
    ignores `direction` (checked on this repo, 2026-12-13), so the newest entry is at the end of the
    last page: when the first answer's `Link` header names a `rel="last"` page, the reader reads that
    page, and the page before it while the page in hand holds no `review_requested` entry naming you
    and its first entry is still after the cursor. GitHub writes one entry per reviewer, so a team or a
    bot requested after you does not hide your request: the reader takes the newest entry that names
    you (`requested_reviewer.login`) or a team you are in (`requested_team.slug`, against one
    `user/teams` read cached a day). The event is real when there is one created after the cursor; its
    `review_requester.login` is the login and its id is the version (R-3). The head sha for the trigger
    line comes from `prs()`.
  - `reply`: `repos/{o}/{r}/pulls/{n}/comments?since=<cursor>` (inline review comments and their
    replies), `repos/{o}/{r}/issues/{n}/comments?since=<cursor>` (the conversation) and
    `repos/{o}/{r}/pulls/{n}/reviews` (review bodies, which neither comments list holds: on #560,
    2026-12-13, the issue comments list is empty while three reviews have a body), each following `Link`
    to its last page; the reviews list has no `since`, so it is walked back like the events list. Not
    `subject.latest_comment_url`: for an inline reply it holds the PR itself or nothing (checked on this
    repo, 2026-12-13: none of the last 50 notifications points at a review comment). `since` matches on
    `updated_at` and includes its own second, so the reader keeps every new item that is not yours and
    is after the cursor by its own time: an inline comment by its review's `submitted_at`, from the
    reviews list it already read (a comment in a pending review keeps the `created_at` of when it was
    written, 36 minutes before the submit on cli/cli#15223, while its `updated_at` moves to the submit);
    a comment with no `pull_request_review_id` by its `created_at`; a review with a non-empty body by
    its `submitted_at`. A review still pending (no `submitted_at`) is skipped. Each one
    is its own event, with its `user.login` as the login and its id as the version (R-3), and its
    conditions are checked on its own before it joins (R-5), so a bot comment after a teammate's reply
    does not hide the reply. An old comment edited since is not a reply (its time is before the
    cursor), and a notification moved by a push, a label or an empty review finds nothing.

  All are conditional reads through `runGh` (consumer `automations`), cached by URL for the poll
  period; the cursor is the notifications cursor this poll read from. A failed read (an error, a 5xx,
  a rate-limit answer) keeps the hint, marked unconfirmed, in a list of its own, with the cursor it was
  read with, and the next poll retries the read over that same window. The list is held on disk beside
  the notifications cursor and written in the same write (stp-16), and a hint stays in it only while a
  live automation of its repo listens to its `on`. An unconfirmed hint is not in the joinable queue (R-8): it never starts a
  run, joins nothing and holds no subject's slot. When the read confirms it, its events enter R-4 and
  R-5 like any new event, and the join window opens then. A hint still unconfirmed 24 hours after it
  arrived is dropped alone, with one line in the reader's log: no key is marked seen and nothing
  pending or joined on that PR changes. The notifications cursor still advances, since the hint is held
  on disk (R-1).

### Verbs and form

- `create_automation` / `update_automation` accept every trigger kind (`AUTOMATION_TRIGGER_KINDS`,
  `mcp/validate.ts:1335`) and the condition kinds § What each condition reads offers: `failed-times`,
  and `paths` on an automation with a PR trigger, are refused `CONDITION_NOT_AVAILABLE` with the
  reason. A PR or issue trigger in a project with no GitHub
  remote is refused `TRIGGER_NOT_AVAILABLE` with the reason. `TRIGGER_NEEDS_PEOPLE` as R-10.
- `list_automations` shows each run's `trigger.line`. `github_budget`'s `harnu.byConsumer` gains
  `automations` (and `reader` after S-8).
- The dialog's trigger list shows its four groups, as the mockup's `automation.html` draws them (PRD
  §7.14): Time, Sessions, Missions and board, Files / GitHub. Picking one that needs a detail (a path, a
  card column) turns the row into its small form in place. PR triggers in a project without GitHub are
  disabled with the reason (PRD §10). _Only if_ offers only what § What each condition reads offers for
  the chosen triggers, so never `failed-times`, and `paths` not with a PR trigger; _From these people_
  is a pill list from the collaborators read.
- Every new string in `en.json` and `pt-BR.json`, worded from PRD §7.15. Any size or token the mockup
  does not settle goes into `design.md` first.

### Slice order

Dependency line: S-1 → S-3; S-2 and S-3 → S-4 → S-5 → S-6 → S-7. Added on the phase 5 branch after
S-1 and S-2 merged, numbered after S-11 so no slice is renumbered: S-2 → S-12 → S-7, and S-3 → S-13 →
S-7 (S-13 lands after S-3 because both change the reader's PR read). Milestone 2: S-7 → S-8 → S-9,
S-10 → S-11.

Every slice carries its own `CHANGELOG.md` entry and the `docs/user` and `docs/harnu-features.md` changes its code needs, in the same PR (CLAUDE.md). The slices below name them.

### S-1 · The reader

`github-reader.ts` with `prs`, `notifications`, `issues` and the collaborators read, the polling rules
of R-1, the budget gate, consumer `automations`. It merged with the `--state all` list only; S-13
adds the open list and the by-number read. Tests run on recorded `gh` answers, including a 304 and
a rate-limit stderr. First task: record what `gh api -i` gives for a 304 on `/notifications`, since `gh`
may exit non-zero on it; the reader treats either form as "nothing changed". `github_budget` gains the `automations` consumer here, so this slice updates `docs/harnu-features.md` (marker bump) and adds a `CHANGELOG.md` line.

### S-2 · Local event sources

The session, mission, card and file sources, the tick session set of R-7, and the pure builders of
`AutomationEvent` in `events-core.ts`. Sources start and stop with live triggers. R-7's set and the file path check. `CHANGELOG.md` line.

### S-3 · GitHub event sources

The PR-diff source (opened, merged, check red/green, updated after review) and the notifications and
issues sources, R-9's cursor. Pure diff in `events-core.ts`, tested on pairs of recorded reads,
including a hostile title. R-12's reads. `CHANGELOG.md` line.

### S-4 · The engine takes events

R-2 to R-6 and R-8 in `engine-core.ts`: a new `PlanReason` `'event'`, events fed to `plan()` through
the same `engineStep` → `store.transact` path, `seenKeys` read and written, `Run.trigger` written, the
trigger line before the prompt, the per-subject queue and its migration from the single slot. `CHANGELOG.md` line.

### S-5 · Trust and verbs

R-10, the verbs' trigger and condition kinds, `TRIGGER_NOT_AVAILABLE` for GitHub-less projects, R-11's
Needs-you row in main and in Your move. `docs/harnu-features.md` (marker bump),
`docs/user/agent-control.md`. `CHANGELOG.md` line.

### S-6 · The form

The trigger list's groups and their small forms, the conditions, the people picker, the GitHub-less
reason, the run row's trigger line. `design.md` first for anything the mockup leaves open; copy in both
locales. `docs/user/automations.md` for the form, `CHANGELOG.md` line.

### S-7 · Milestone 1 in the app

PRD AC-17 to AC-22 checked in the running app (S-7 is the measurement, not new code),
anything the measurement finds wrong in `docs/user/automations.md`.

### S-8 · The PR stack reads through the reader

`fetchPrs` and `fetchPrsCached` (`pr-stack.ts:278`, `:308`) call `prs()`. Background reloads ask with
the reader's age; the manual refresh asks with `maxAgeMs: 0`. Consumer `reader` for the shared read.
The review threads query and the per-PR views stay as they are. `github_budget` gains the `reader` consumer: `docs/harnu-features.md` (marker bump), `CHANGELOG.md` line.

### S-9 · Mission facts read through the reader

`findPrsForWorktrees` and the roadmap PR watch (`roadmap-pr-watch.ts:108`) read `prs()`. The per-commit
CI runs and merge commit reads (`pr-stack.ts:655–776`) keep their caches and consumer `missions`. `CHANGELOG.md` line.

### S-10 · The review pane reads through the reader

`fetchPrJson` (`review-ipc.ts:203`) reads `prs()`. Its 30 min cache goes; opening the pane serves what
the reader holds when it is fresh. Writes (`runGhStdin`) are unchanged. `CHANGELOG.md` line.

### S-11 · One read in the whole app

AC-19 measured in the running app with the PR stack open, the review pane open, a mission with linked
PRs and 10 automations on one repo. Changelog.

### S-12 · A run's own credential

Milestone 1, after S-2. The `run` role of R-7 in `mcp/scope.ts`: minted per _Make changes_ run by the
engine (`tickMcpConfigFor` in `scheduler-shell.ts` writes its 0600 `--mcp-config` instead of pointing
at `harnu.mcp.json`), recognised by `mcp/server.ts`, holding every verb an act tick holds today.
`create_session` and the `submit_manifest` drain note the session they start in `tick-sessions.ts` when
the caller holds a `run` credential: the manifest stamps `dispatchedBy` on its cards, and the drain's
spawn of such a card withholds `harnu.mcp.json`; a stamp without a run credential removes
`dispatchedBy`. The set is persisted and a `claude-resume` of a session in it withholds
`harnu.mcp.json` too; the withhold records are kept apart from the capped run ids and leave only when
their transcript is gone. A `message_session` on the credential marks the recipient's next turn (its
`needs-input`, `failed` and stop, held until that turn ends; the 10 minutes run only before it starts), and an act run's argv denies `SendMessage` (R-7). Act runs no longer
hold the full toolset, so this slice updates `docs/harnu-features.md` (the `mode: 'act'` line, marker
bump) and `docs/user/automations.md` (_Make changes_ has every tool but `SendMessage`). Tests: a session
a run starts, directly or through a drained card, that stops, fails or needs input fires no session
trigger, also after it is resumed and after 1,000 later runs; a card a normal session submits again after a run drains with the
shared config; the turn a run's message causes fires none, a `needs-input` inside it included, also
when it runs past 10 minutes or starts late but inside them; an
operator's session does (AC-4). `CHANGELOG.md` line.

### S-13 · The reader reads every open PR

Milestone 1, after S-3. S-1 merged with one list (`gh pr list --state all --limit 100`,
`github-reader.ts`), and S-3 diffs that list. This slice brings `prs()` up to R-1: the second list
(`--state open --limit 200`) with the same fields, the two merged into one read, and the by-number
`gh pr view <n>` for a PR that was open in the last read and is in neither list now. Tests on recorded
answers with an open PR outside the newest 100 that goes red, and one that drops out of both lists
merged. `CHANGELOG.md` line.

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
- [ ] AC-4 (PRD AC-20) A session started by an automation run (with `create_session` or a manifest it
      submitted) that stops, fails or needs input starts no automation listening to sessions, nor does
      the turn a run's `message_session` causes; an operator's session doing the same does.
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
- [x] AC-12 (milestone 2, PRD AC-19 for the app) With the PR stack and the review pane open, a mission
      linked to PRs, and 10 automations on one repo, that repo gets one read (both `gh pr list` calls) per reader period.
      Measured in the app, 2026-12-17: 11 reads (22 calls) in 12 min, the same with 1 automation; 7 in 8.3 min of reopening both views; never under 59 s apart.
- [ ] AC-13 The PR stack, the review pane and the mission facts show the same data as before their move
      (their existing tests pass unchanged, plus one test per screen that it reads through `prs()`).
- [ ] AC-14 Every new string is in both locale files; every new control has a label or tooltip.

## Open decisions

| Id  | Question                                                                                                                                                                                          | Recommendation                                                                                                                                                                                     | Status                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| D-1 | PRD §5.1 says one pending run per automation and project; PRD §10 says one run per PR key when 50 PRs arrive. Which holds?                                                                        | One run per PR: the join and the queue are per subject (R-4, R-8); clock triggers keep one slot                                                                                                    | resolved 2026-12-11 (operator)           |
| D-2 | How the shared read shows in `github_budget`'s per-consumer counts once several screens share it                                                                                                  | A new consumer `reader` for the shared PR read; screens keep their own names for the calls they still make alone                                                                                   | my call, 2026-12-11                      |
| D-3 | Does the Cleanup scanner move onto the reader too?                                                                                                                                                | No (NG-6): D-11 does not name it, and its read is a different shape. A card after milestone 2 can revisit it once the reader has a history mode                                                    | resolved 2026-12-11 (operator)           |
| D-4 | What does "A session stops" fire on? The hook reducer never emits `stopped` (`hook-state.ts:10`)                                                                                                  | Each turn's end: the `Stop` hook's move into `idle`, deduped by the hook's `ts`, operator sessions only: not a run's own session nor one a run started (R-7). Not the process exit, not a close    | resolved 2026-12-11 (operator)           |
| D-5 | Conditions are ANDed over the whole automation. What does a _Make changes_ automation with a PR trigger and a clock trigger do, when the forced `people` condition can never pass on a clock run? | Fact conditions apply to event runs only; a clock run checks `hours` alone (R-5). No per-trigger conditions, no refused mix                                                                        | resolved 2026-12-13 (operator)           |
| D-6 | For a review request and a reply, whose login does the `people` condition check: the one who acted, the PR's author, or both?                                                                     | Both: `facts.login` (the requester or commenter) and `facts.author` must be on the list, so a _Make changes_ run never acts on a PR a stranger wrote. Your own login always passes the author half | resolved 2026-12-13 (operator confirmed) |

## Amendments · Deviations

| Date       | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-11 | Builder check: `stopped` source corrected (D-4), `observeOpenMissions` line, R-7's feed, notifications read with `all=true`, every joined key marked seen, `seenKeys` by age, `mine` checks are trust `self`, clock subject                                                                                                                                                                                                                                                                                                          |
| 2026-12-13 | Review on #560: login source per event kind, R-12 confirms a notification with one read, conditions offered only where their fact exists (`paths` on PRs and `failed-times` not in phase 5), open PRs read in full, the join is written to the pending queue and the cursor waits for it, card moves versioned by mtime, R-7 covers the run's own id without the companion and the sessions a run starts, file paths stay in the project, docs per slice, D-5                                                                        |
| 2026-12-13 | Second review on #560: replies confirmed from the PR's review and issue comments, not `latest_comment_url`; the issue events read from its last page; an unconfirmed hint stays pending and is retried for up to 24 h; a review request versioned by its event id; requests and replies check the PR's author too (D-6, proposed); each _Make changes_ run gets its own credential (S-12); the open-PR list and the by-number read get their own slice (S-13); the verbs and the form match the conditions table; AC-12 counts reads |
| 2026-12-13 | Third review on #560: a request names you in its own entry, so the newest one naming you counts; review bodies are read too and every new comment or review is its own event, checked before it joins; unconfirmed hints wait outside the joinable queue and are dropped alone; your own login passes the author half of D-6; cards a run dispatches through a manifest get no shared config, a run's `message_session` marks the recipient's next turn and act runs lose `SendMessage` (S-12)                                       |
| 2026-12-13 | Fourth review on #560: an inline comment is judged by its review's `submitted_at`; the run set is persisted and a resumed session in it keeps its config withheld; a stamp without a run credential clears `dispatchedBy`; a messaged turn drops `needs-input` and `failed` too; S-12 names the `docs/harnu-features.md` and `docs/user` updates                                                                                                                                                                                     |
| 2026-12-13 | Fifth review on #560: a messaged turn keeps its mark until it ends, and the 10 minutes count only before it starts; withhold records are kept apart from the capped run ids and leave only when their transcript is gone                                                                                                                                                                                                                                                                                                             |
| 2026-12-13 | stp-16 (R-12 built): D-6 confirmed by the operator; unconfirmed hints are held on disk beside the notifications cursor, in the same write, not per automation in its project state (a hint is matched to automations only once it is an event); a reply's version names its list (`inline-<id>`, `comment-<id>`, `review-<id>`), since the three lists have separate id spaces                                                                                                                                                       |
