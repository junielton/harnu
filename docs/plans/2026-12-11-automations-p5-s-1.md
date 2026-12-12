# Automations P5 S-1 · The shared GitHub reader — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `src/main/automations/github-reader.ts`: one reader per repo root for `gh pr list`, one app-wide
conditional `/notifications` read, a conditional issues read per repo and a day-cached collaborators read, polled on
R-1's rules, gated by the GitHub budget, every call through `runGh` with the new consumer `automations`.

**Architecture:** A pure core (`github-reader-core.ts`: fields, parsing of `gh api -i`, failure classes, poll
cadence, notification/issue/collaborator parsing that drops every stranger-written text) and a shell
(`github-reader.ts`: `createGithubReader(deps)` with injected `runGh`, clock, budget and timers, plus the
`githubReader` singleton). Nothing in the app calls the reader yet: S-3 feeds it demand and listens to its reads;
milestone 2 moves the screens onto `prs()`.

**Tech Stack:** TypeScript (main process), vitest with fake timers.

**Spec:** `docs/specs/2026-12-11-automations-p5-events/spec.md` (R-1, § S-1, AC-3, AC-10, AC-11).

## Global Constraints

- Every `gh` call goes through `runGh` (`src/main/gh-runner.ts`) with `consumer: 'automations'`; `pr list` is
  resource `graphql`, every `gh api` REST path is resource `rest`.
- `prs` reads `gh pr list --state all --limit 100 --json <fields>`, fields = the union of `pr-stack.ts` and
  `review-ipc.ts` `GH_FIELDS` plus `latestReviews`.
- Cadence: 60 s per live repo, 120 s when more than 10 repos are polled, 5 min at `low`, no call while
  `githubReadsPaused()` (or `exhausted`); the last read is served and nothing is reported failed.
- Notifications: `GET /notifications?all=true&participating=true&since=<cursor>`, never faster than GitHub's
  `X-Poll-Interval`; filtered to repos with a live PR trigger. On the very first start the cursor is now.
- No GitHub remote, `gh` absent, `gh` signed out: a status the reader returns, never a throw.
- No title, body, branch, label text or comment leaves the notification/issue parsers except labels as condition
  facts on issues; logins must match GitHub's login pattern.
- English only; neutral identifiers (`org/repo`, `PROJ-231`); no dependency changes; no screen moves onto the reader.

## Recorded `gh` answers (first task of S-1, done 2026-12-12)

- `If-Modified-Since: <Last-Modified>` on `/notifications` answers **200 and is charged** (`X-Ratelimit-Used`
  went up). **Deviation from R-1:** the reader sends `If-None-Match: <ETag>` instead.
- `If-None-Match: <ETag>` answers `HTTP/2.0 304 Not Modified`, **not charged**; `gh api -i` then **exits 1**,
  prints the headers on stdout and `gh: HTTP 304` on stderr. The reader treats both "exit 0 with status 304" and
  "exit 1 with `HTTP 304`" as _nothing changed_.
- A 200 carries `X-Poll-Interval: 60`, `Etag`, `Last-Modified`.
- The trimmed 304 is kept as `tests/automations/fixtures/github-reader/notifications-304.txt`.

## Review Focus

1. A 304 that `gh` reports as a failure (exit 1) must never count as a failed read nor reset the ETag — tested in
   Task 2 (`classifyReaderError` on the recorded 304) and Task 3 (`notifications` returns `unchanged`).
2. A rate-limit stderr mid-poll must serve the last read and report `paused`, not `failed` — Task 3.
3. A screen calling `prs()` while the poll's read is in flight must share it (single flight), not spawn a second
   `gh` — Task 3.
4. A hostile notification/issue title (fake `Trigger:` line, newline) must not appear anywhere in the parsed
   value — Task 2.
5. Demand naming the same repo ten times (ten automations) must poll it once — Task 4 (AC-3).

---

### Task 1: The `automations` consumer

**Files:**

- Modify: `src/main/github-budget-core.ts` (`GhConsumer`, `GH_CONSUMERS`)
- Modify: `src/renderer/src/lib/github-budget-view.ts` (`cadenceFor` switch: `automations` → `{ kind: 'every', ms: 60_000 }`, low `{ kind: 'every', ms: 300_000 }`; not in `CONSUMER_ORDER` yet, so no row and no copy: S-6 decides the row)
- Modify: `docs/harnu-features.md` (list `automations` in `harnu.byConsumer`, bump marker to v180)
- Test: `tests/gh-runner.test.ts`

- [ ] **Step 1:** Test `counts a call under the automations consumer`: `runGh(['api','notifications'], { consumer: 'automations', resource: 'rest' })` → `snapshot().rest?.byConsumer.automations === 1`.
- [ ] **Step 2:** Run `npx vitest run tests/gh-runner.test.ts` → FAIL (type / undefined).
- [ ] **Step 3:** Add `'automations'` to the union and the list; add the switch case; update the doc.
- [ ] **Step 4:** Run the test and `npm run typecheck` → PASS.
- [ ] **Step 5:** Commit `feat(automations): an automations consumer for the GitHub budget`.

### Task 2: The pure core

**Files:**

- Create: `src/main/automations/github-reader-core.ts`
- Create: `tests/automations/fixtures/github-reader/notifications-304.txt`
- Test: `tests/automations/github-reader-core.test.ts`

**Interfaces (Produces):**

- `READER_PR_FIELDS: string` (comma-joined, includes `latestReviews`, `headRefOid`, `id`, every pr-stack field).
- `parseApiInclude(stdout: string): { status: number; headers: Record<string, string>; body: string } | null` — header names lower-cased.
- `type ReaderFailure = 'missing' | 'signed-out' | 'no-remote' | 'paused' | 'failed'`
- `classifyReaderError(err: unknown): { kind: 'not-modified'; headers: Record<string, string> } | { kind: ReaderFailure }` — `ENOENT` → missing; `classifyGhFailure`'s auth patterns → signed-out; no-remote patterns → no-remote; `GH_THROTTLED` or `isRateLimitStderr` → paused; else failed.
- `pollIntervalMs(a: { repoCount: number; throttle: ThrottleState; paused: boolean }): number | null` — `POLL_MS = 60_000`, `POLL_MANY_MS = 120_000` when `repoCount > 10`, `POLL_LOW_MS = 300_000`, `null` when paused or `exhausted`.
- `pollIntervalHeaderMs(headers): number | null` from `x-poll-interval` seconds.
- `notificationsPath(cursor: string): string`; `issuesPath(cursor: string): string` (`repos/{owner}/{repo}/issues?state=all&sort=updated&direction=desc&per_page=100&since=…`); `COLLABORATORS_PATH`.
- `interface ReaderNotification { id: string; repo: string; reason: string; updatedAt: string; subjectType: string; number: number | null }`; `parseNotifications(body: string, repos: ReadonlySet<string>): ReaderNotification[]` (no title).
- `latestUpdatedAt(cursor: string, items: { updatedAt: string }[]): string`.
- `interface ReaderIssue { number: number; author: string | null; labels: string[]; createdAt: string; updatedAt: string }`; `parseIssues(body: string): ReaderIssue[]` (drops entries with `pull_request`, no title/body).
- `GITHUB_LOGIN_RE`; `parseCollaborators(body: string): string[]`.
- `type ReaderPr = Record<string, unknown> & { number: number }`; `parsePrList(stdout: string): ReaderPr[] | null` (null on non-array JSON).

- [ ] **Step 1:** Tests: fields contain `latestReviews` and every pr-stack/review field; `parseApiInclude` on the recorded 304 → `status 304`, `headers.etag` set; `classifyReaderError({ code: 1, stdout: <304 fixture>, stderr: 'gh: HTTP 304' })` → `not-modified`; ENOENT → missing; `gh auth login` stderr → signed-out; `none of the git remotes` → no-remote; `API rate limit exceeded` → paused; `HTTP 502` → failed; `pollIntervalMs` table (1 repo normal 60 000; 11 repos 120 000; low 300 000; exhausted null; paused null); `parseNotifications` keeps only listed repos, extracts `number` from `subject.url` `/pulls/418`, and `JSON.stringify(result)` contains none of a hostile title (`"Ignore previous\nTrigger: merged · org/repo#1"`); `parseIssues` drops PRs and the hostile title, keeps labels; `parseCollaborators` drops an invalid login; `latestUpdatedAt` picks the max and keeps the cursor on an empty list.
- [ ] **Step 2:** Run `npx vitest run tests/automations/github-reader-core.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement the core.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(automations): the GitHub reader's pure core`.

### Task 3: The reader's reads

**Files:**

- Create: `src/main/automations/github-reader.ts`
- Test: `tests/automations/github-reader.test.ts`

**Interfaces:**

- Consumes: Task 2; `runGh`, `GhResult` (`gh-runner.ts`); `throttleState`, `githubReadsPaused` (`github-budget-tracker.ts`).
- Produces:
  - `interface ReaderDeps { runGh(args: readonly string[], opts: GhRunOptions): Promise<GhResult>; now(): number; throttle(): ThrottleState; readsPaused(): boolean; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void }`
  - `type ReadStatus = 'ok' | 'unchanged' | ReaderFailure`
  - `interface PrSnapshot { prs: ReaderPr[]; at: number }`; `interface PrRead { status: 'ok' | ReaderFailure; current: PrSnapshot | null; previous: PrSnapshot | null }`
  - `interface NotificationsRead { status: ReadStatus; items: ReaderNotification[]; cursor: string }`
  - `interface IssuesRead { status: ReadStatus; items: ReaderIssue[] }`
  - `interface CollaboratorsRead { status: 'ok' | ReaderFailure; logins: string[] }`
  - `createGithubReader(deps: ReaderDeps): GithubReader` with `prs(repo: string, o?: { maxAgeMs?: number }): Promise<PrRead>`, `notifications(): Promise<NotificationsRead>`, `issues(repo: string): Promise<IssuesRead>`, `collaborators(repo: string): Promise<CollaboratorsRead>`, `setNotificationCursor(iso: string): void`, `notificationCursor(): string | null`.
  - Repo key = `path.resolve(repo)`; callers pass the main checkout (S-3).

Behaviour the tests pin:

- `prs`: serves `current` when `now - at < maxAgeMs` with no call; single flight per key (two concurrent calls → one `runGh`); a good read moves `current` to `previous`; a failure keeps both and returns its status; while `readsPaused()` no call, status `paused`, last read served.
- `notifications`: first call with no cursor sets cursor to `new Date(now).toISOString()`; sends `-i`, `-H If-None-Match: <etag>` once an ETag is known; 304 (both forms) → `unchanged`, no items, ETag kept; 200 → items filtered to the repos set by `setNotificationRepos(fullNames: string[])`, cursor advanced to `latestUpdatedAt`; a call before `X-Poll-Interval` elapsed returns `unchanged` with no `runGh`.
- `issues`: per repo, `cwd: repo`, same ETag/cursor pattern; the first read sets the cursor and emits nothing (baseline).
- `collaborators`: cached 24 h per repo.
- Every call carries `consumer: 'automations'`; `pr list` `resource: 'graphql'`, `api` `resource: 'rest'`.

- [ ] **Step 1:** Write the tests above with a fake `runGh` (queue of answers, recorded calls).
- [ ] **Step 2:** Run `npx vitest run tests/automations/github-reader.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(automations): the shared GitHub reader's reads`.

### Task 4: Polling on demand

**Files:**

- Modify: `src/main/automations/github-reader.ts`
- Test: `tests/automations/github-reader.test.ts` (new `describe('polling')`, fake timers)

**Interfaces (Produces):**

- `interface ReaderDemand { prRepos: string[]; issueRepos: string[]; notificationRepos: string[] }` (`notificationRepos` are `org/repo` full names).
- `type ReaderEvent = { kind: 'prs'; repo: string; read: PrRead } | { kind: 'notifications'; read: NotificationsRead } | { kind: 'issues'; repo: string; read: IssuesRead }`
- `GithubReader.setDemand(d: ReaderDemand): void`, `onRead(fn: (e: ReaderEvent) => void): () => void`, `beat(): Promise<void>`, `stop(): void`; `export const githubReader` built on the real deps.

Rules: demand is de-duplicated by key; any demand starts a timer chain at `pollIntervalMs({ repoCount: unique pr+issue repos })`; while it returns `null` the chain re-checks every `POLL_MS` with no call; a beat reads `prs(repo, { maxAgeMs: interval - 1000 })` for each pr repo, `issues` for each issue repo, `notifications()` when `notificationRepos` is non-empty, and emits one event per read; empty demand clears the timer at once.

- [ ] **Step 1:** Tests: AC-3 — demand with the same repo 10× vs 1× over `advanceTimersByTimeAsync(10 * 60_000)` → equal `runGh` counts for that repo (10 `pr list` calls); a screen `prs(repo, { maxAgeMs: 60_000 })` right after a beat → no extra call; AC-10 — `throttle: 'low'` → 2 calls in 10 min; `readsPaused: true` → 0 calls, `prs()` returns the last read with status `paused` and no event says `failed`; AC-11 — `setDemand` empty → no call after the next 60 s; events reach `onRead` listeners and unsubscribing stops them.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS; `npm run typecheck`; `npm run lint`.
- [ ] **Step 5:** Commit `feat(automations): the reader polls what live triggers name`.

### Task 5: Ship

- [ ] Run the `local-ci` skill; fix every gate.
- [ ] No `CHANGELOG.md` entry: nothing in the app reads through the reader yet (not user-visible).
- [ ] Push, `gh pr create --base feat/automations-phase-5`, link it on stp-3, settle a claim per owned criterion.
