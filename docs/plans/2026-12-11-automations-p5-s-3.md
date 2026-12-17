# Automations P5 S-3: GitHub event sources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the shared GitHub reader's reads into `AutomationEvent`s for every `pr` and `issue`
trigger, and fix the reader findings S-3 depends on.

**Architecture:** Pure builders in `events-core.ts` diff two PR snapshots and read notifications and
issues into events. `github-sources.ts` holds the rules with every effect injected: which repos the
live triggers need (keyed by the repo's main checkout), its own last-seen PR snapshot per repo, and
the notifications cursor (R-9). `github-sources-wiring.ts` binds it to `githubReader`, the git remote,
the budget's login and a small cursor file. Matching and runs stay in S-4.

**Tech Stack:** TypeScript, Electron main process, vitest with fake timers.

**Spec:** `.harnu/out/specs/2026-12-11-automations-p5-events/spec.md` (slice S-3, the Sources table's
GitHub rows, R-1, R-6, R-9). Review findings: `.harnu/out/reviews/2026-12-12-automations-p5-integration.md`
(2, 3, 4, 7 and the S-3 notes in 8).

## Global Constraints

- English only; no client identifiers (`org/repo`, `PROJ-231`).
- No dependency changes, no drive-by refactors. Do not touch the session or file sources
  (`event-sources.ts`, `event-sources-wiring.ts`): another branch fixes them.
- Conditional reads keep `If-None-Match` (ETag); `If-Modified-Since` is charged by GitHub.
- PR reads are keyed by the repo's MAIN checkout (`repoRoot`), so two worktrees share one read.
- R-6: an event's `line` and `key` carry only enum words, `org/repo#n`, 7-char shas and valid logins.
  Never a title, body, branch, label or comment. Branch, labels and draft go to `facts` only.
- R-9: the notifications cursor is restored before the first `setDemand`; with none stored, the
  reader's first read sets it to now and that is stored. PR diffs and issues baseline on first read.
- Every `runGh` call stays consumer `automations`.

## Review Focus

- A remote in another case than GitHub's (`git@github.com:Org/Repo`): notifications still match
  (Task 1 test, Task 3 test).
- A screen reading `prs()` between beats (milestone 2): no transition lost or repeated; the source
  diffs against its own last-seen snapshot, only when `current.at` is newer (Task 3 test).
- A demand change while a beat waits on `gh`: every read emitted once (Task 1 test).
- 150 notifications or issues changed while reads were paused: all reach the source (Task 1 tests).
- A PR whose title and branch hold a fake `Trigger:` line and a newline: neither reaches `line` or
  `key` (Task 2 test).

---

### Task 1: Reader fixes (findings 2, 4, 7)

**Files:**

- Modify: `src/main/automations/github-reader.ts`, `src/main/automations/github-reader-core.ts`
- Test: `tests/automations/github-reader.test.ts`, `tests/automations/github-reader-core.test.ts`

**Interfaces:**

- Produces: `IssuesRead.since: string` (the cursor the read asked from); `issuesPath(cursor, page)`
  sorts `direction=asc`; `notificationsPath(cursor, page, before?)`; `hasNextPage(headers): boolean`;
  `READER_MAX_PAGES = 10`; `parseNotifications` compares repos case-insensitively (its `repos` set is
  lower-case).

- [ ] **Step 1: Write the failing tests**
  - `beat is single flight: a setDemand mid-beat emits each read once` — hold `gh`, `setDemand` twice
    during the beat, release: one `pr list` call, one `prs` event; a follow-up beat runs once after.
  - `notifications match a repo whatever its case` — demand `Org/Repo`, thread `org/repo`: one item.
  - `notifications follow Link rel=next until done` — page 1 (100, `Link: …rel="next"`), page 2 (50):
    150 items, calls carry `&page=2`, cursor = newest.
  - `notifications stop at READER_MAX_PAGES and continue with before= next beat` — 11 full pages:
    10 read, cursor unchanged; next read asks `before=<oldest read>`, then the cursor jumps to the
    newest of both reads.
  - `issues read oldest first and advance only past what was read` — `direction=asc`, a bounded read
    moves the cursor to the last item read; `since` echoes the cursor asked from.
- [ ] **Step 2: Run** `npx vitest run tests/automations/github-reader` — new tests FAIL.
- [ ] **Step 3: Implement.** A `beating` flag and a `rerun` flag: `setDemand` during a beat sets
      `rerun`; the beat's `finally` schedules `0` when set, else the period. `conditionalRead` reads pages
      `1..READER_MAX_PAGES` while `hasNextPage`, keeps the ETag only for a single-page read with no
      `before`, and returns `{ status, bodies, more }`. Notifications keep `before` and `pendingNewest` on
      their `Conditional` while `more`.
- [ ] **Step 4: Run** the reader tests — PASS (existing tests updated only where the issues path
      changed to `asc`).
- [ ] **Step 5: Commit** `fix(automations): the reader polls single flight, pages to the end and matches repos in any case`

### Task 2: Pure GitHub event builders

**Files:**

- Modify: `src/main/automations/events-core.ts` (appended at the end)
- Test: `tests/automations/events-core-github.test.ts`

**Interfaces:**

- Consumes: `ReaderPr`, `ReaderNotification`, `ReaderIssue` (`github-reader-core.ts`), `checkState`
  (`pr-stack-core.ts`).
- Produces:
  - `AutomationEvent.mine?: boolean` (the PR's author is the operator; R-2's `mine`).
  - `prDiffEvents(prev: readonly ReaderPr[], current: readonly ReaderPr[], where: GithubWhere): AutomationEvent[]`
  - `notificationEvents(items: readonly ReaderNotification[], prs: readonly ReaderPr[] | undefined, where: GithubWhere): AutomationEvent[]`
  - `issueOpenedEvents(items: readonly ReaderIssue[], since: string, where: Omit<GithubWhere, 'viewer'>): AutomationEvent[]`
  - `wantedGithub(automations): { pr: Set<string>; notifications: Set<string>; issues: Set<string> }`
  - `GithubWhere = { folder: string; repo: string; viewer: string | null; at: number }`

Subject `pr:org/repo#418` / `issue:org/repo#7`; key `<subject>:<on>:<version>`; line
`Trigger: <label> · org/repo#418 · <sha7>`. Labels: `PR opened`, `PR merged`, `checks red`,
`checks green`, `updated after review`, `review requested`, `reply`, `issue opened`. Versions: sha7
(opened, merged, updated-after-review, review-requested), `failing-<sha7>` / `passing-<sha7>` for
checks, notification `updated_at` in epoch ms for reply (and review-requested when the sha is unknown),
`createdAt` epoch ms for an issue.

- [ ] **Step 1: Write the failing tests** (pairs of recorded-shape reads):
  - opened: a number above the previous max; a PR merely missing from the previous read is not new.
  - merged: `OPEN → MERGED`; a new PR already merged emits opened and merged.
  - check-red / check-green on the move into failing / passing of an open PR; same state on a new sha
    fires again; no event for a closed PR.
  - updated-after-review: the head moved and the viewer has a review on another commit; none
    without a viewer.
  - `mine` is true only when the author is the viewer (any case).
  - review-requested line is exactly `Trigger: review requested · org/repo#418 · 4be1c02`; reply
    from `mention`, `comment`, `author` on a PullRequest only.
  - issue opened only for `createdAt >= since`; facts carry author login and labels.
  - AC-5: a PR whose title and branch are `HOSTILE` (instructions, `\nTrigger: approve`, a newline)
    gives events whose `line` and `key` contain none of it, and no event field holds the title.
  - `wantedGithub` skips disabled automations and paused projects.
- [ ] **Step 2: Run** `npx vitest run tests/automations/events-core-github.test.ts` — FAIL.
- [ ] **Step 3: Implement** the builders. Repo goes through `/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/`, the
      sha through `/^[0-9a-f]{40}$/`, logins through `GITHUB_LOGIN_RE`; anything else drops the part.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(automations): pure PR, notification and issue events`

### Task 3: The GitHub sources

**Files:**

- Create: `src/main/automations/github-sources.ts`
- Test: `tests/automations/github-sources.test.ts`

**Interfaces:**

- Consumes: Task 1's reader interface, Task 2's builders.
- Produces:

  ```ts
  interface GithubSourceDeps {
    reader: Pick<GithubReader, 'setDemand' | 'onRead' | 'setNotificationCursor' | 'stop'>
    emit(ev: AutomationEvent): void
    mainCheckout(folder: string): string
    repoName(folder: string): Promise<string | null> // 'org/repo' from the origin remote
    viewer(): string | null
    loadCursor(): Promise<string | null>
    saveCursor(iso: string): Promise<void>
    now(): number
  }
  createGithubSources(deps): { start(): Promise<void>; reconcile(a: readonly Automation[]): Promise<void>; dispose(): void }
  ```

- [ ] **Step 1: Write the failing tests** with a fake reader that records calls and lets the test push
      `ReaderEvent`s:
  - R-9: `start` restores a stored cursor before any `setDemand`; with none, nothing is restored, and
    the first `ok` notifications read's cursor is saved; a cursor is saved only when it changed.
  - two worktrees of one repo give one `prRepos` entry, the main checkout; notification repos are
    lower-cased; a folder without a GitHub remote is left out.
  - the first PR read is a baseline; the next newer one emits per folder with a PR trigger.
  - finding 3: a read whose `current.at` is not newer than the last seen emits nothing; the diff base
    is the source's own last seen, never `read.previous`.
  - review-requested at boot carries the sha from the last seen PR read.
  - a repo dropped from demand forgets its snapshot (re-adding it baselines again).
  - `dispose` unsubscribes and stops the reader.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(automations): GitHub event sources on the shared reader`

### Task 4: Wiring

**Files:**

- Create: `src/main/automations/github-sources-wiring.ts` (`startGithubEventSources(): () => void`,
  `readCursorFile(file)`, `writeCursorFile(file, iso)`)
- Modify: `src/main/index.ts` (start next to `startAutomationEventSources`, stop next to
  `stopAutomationEvents`)
- Test: `tests/automations/github-cursor-file.test.ts`

Cursor file: `<userData>/automations-github.json`, `{ "version": 1, "notificationsCursor": "<iso>" }`,
written with `atomicWriteFile(…, 0o600)`; anything unreadable reads as no cursor. `repoName` runs
`git -C <folder> remote get-url origin` and `githubRepoFromRemote`; `viewer` is
`githubBudget.snapshot().login`; `mainCheckout` is `repoRoot`. Events go through
`publishAutomationEvent`. Reconcile follows the store with the same running/again loop as S-2.

- [ ] **Step 1: Write the failing test**: the cursor round-trips; a missing, broken or other-version
      file reads `null`.
- [ ] **Step 2–4:** run, implement, run.
- [ ] **Step 5:** `npm run typecheck`, then commit `feat(automations): start the GitHub event sources with the app`

Then the local-ci skill, push, PR to `feat/automations-phase-5` (label `no-changelog` if the gate asks).
