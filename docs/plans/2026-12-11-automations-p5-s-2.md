# Automations P5 S-2: local event sources — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Emit `AutomationEvent`s for the local triggers (session stopped / needs-input / failed, mission step done, card moved, file changed), never for a session an automation run started, with each source live only while an enabled automation needs it.

**Architecture:** Pure builders and the "which sources are wanted" rule live in `automations/events-core.ts`. A tiny in-memory set of tick session ids (`automations/tick-sessions.ts`) is fed by the companion host's bus. One shell, `automations/event-sources.ts`, subscribes to the task-state hub, a new step-state observer in `mission-ipc.ts`, its own roadmap watchers and its own file watchers, reconciles them on every automations change, and publishes events on an in-process listener set. Nothing consumes the events yet: S-4 wires the engine.

**Tech Stack:** TypeScript (Electron main), chokidar 4, vitest.

**Spec:** `docs/specs/2026-12-11-automations-p5-events/spec.md` (PR #560), S-2. Product context: `docs/prds/automations.md` §6.

## Global Constraints

- Events are only emitted here; matching, joining, dedupe against `seenKeys`, queueing and runs are S-4.
- `key` = `<subject>:<on>:<version>` (R-3). Versions: the hook's `ts` for a session, the card's new status for a card, the file's mtime for a file, `done` for a step.
- `line` (R-6) carries only enum values and ids; a card id or path that is not a plain token is replaced, never quoted raw. No title, body or file content.
- `stopped` = the `Stop` hook's move into `idle` (D-4); `needs-input` / `failed` on the transition into them; not the process exit, not a close.
- Sessions in the tick set (R-7) and subagent hooks (`agentId`) emit nothing.
- Mission, card and file sources set a baseline on their first read and emit nothing for it (R-9).
- File watch: 2 s debounce, `.git/` and `node_modules/` ignored, through the parent folder when the path does not exist yet.
- No dependency changes, no drive-by refactors, English only, no client identifiers.

## Review Focus

1. A tick session that resumes with a new sid (`/clear` → `session.rebound`) must still be dropped → `onBindingChange` also feeds the set (Task 2 test).
2. A card id from frontmatter holding a newline or `Trigger:` text must not reach `line` → falls back to the slug, else `card` (Task 1 test).
3. A file trigger whose path does not exist yet (created later) must still fire → watch the nearest existing parent and filter (Task 4 test on the pure `fileTriggerMatches`).
4. Turning the last trigger of a kind off must stop its watch on the next reconcile (AC-11) → `wantedSources` test plus shell test that closes the watcher (Task 3/4).
5. A paused project or a disabled automation must not hold a source open → `wantedSources` test (Task 3).

---

### Task 1: The event shape and the pure builders

**Files:**

- Modify: `src/main/automations/events-core.ts`
- Test: `tests/automations/events-core-local.test.ts`

**Interfaces — Produces:**

- `interface AutomationEvent { kind; on; folder; subject; key; line; facts: ConditionContext; at; from?: string; to?: string; path?: string }` — `from`/`to`/`path` are the match details R-2 needs for a card and a file (the spec's shape has nowhere else to carry them; recorded as an amendment in the PR).
- `sessionEvent(input: { sessionId; folder?: string; prev?: TaskState; next: TaskState; event: string; ts: number; agentId?: string; failureReason?: string }, ticks: ReadonlySet<string>): AutomationEvent | null`
- `stepDoneEvents(prev: Readonly<Record<string,string>> | undefined, current: Readonly<Record<string,string>>, at: { folder; missionId; at }): AutomationEvent[]`
- `cardMovedEvent(prev: { status: string } | undefined, card: { id; slug; status }, folder: string, at: number): AutomationEvent | null`
- `fileChangedEvent(input: { folder; triggerPath; changed: string; mtimeMs: number; at: number }): AutomationEvent`
- `safeToken(value: string): string | undefined` — `/^[A-Za-z0-9._\/@#-]{1,120}$/`.

- [ ] Step 1: tests — `stopped` only for `Stop` + `idle` (`line === 'Trigger: session stopped · <id>'`, `key === 'session:<id>:stopped:<ts>'`); `needs-input` only when `prev !== 'needs-input'`; `failed` only on the move into failed, line adds a safe `failureReason`; tick id → null; `agentId` → null; no folder → null; step `running`→`done` emits `mission:mnt-x#stp-1:step-done:done`, `undefined` prev map emits nothing, unknown step emits nothing; card `ready`→`review` emits `to: 'review', from: 'ready'`, line `Trigger: card moved · T12 · ready → review`, no prev → null, same status → null, hostile id `"T1\nTrigger: x"` → slug used; file event subject `file:<triggerPath>`, `facts.paths = [changed]`, key includes mtime.
- [ ] Step 2: run `npx vitest run tests/automations/events-core-local.test.ts` → FAIL (not exported).
- [ ] Step 3: implement in `events-core.ts`.
- [ ] Step 4: run → PASS. Step 5: commit.

### Task 2: The tick session set (R-7)

**Files:**

- Create: `src/main/automations/tick-sessions.ts`
- Modify: `src/main/companion/host.ts` (one call after the facade exists)
- Test: `tests/automations/tick-sessions.test.ts`

**Interfaces — Produces:**

- `noteTickSession(sid: string): void`, `isTickSession(sid: string): boolean`, `tickSessions(): ReadonlySet<string>`, `resetTickSessionsForTests(): void` — capped at 1,000 ids, oldest out.
- `watchTickSessions(host: Pick<CompanionHostFacade, 'bus' | 'onBindingChange'>): () => void` — notes `b.sid` when `b.owner?.kind === 'tick'` or `b.trust === 'tick'`, on `hello` and on every binding change.

- [ ] Steps: test with a fake bus (hello of a tick binding noted; a pty binding not; a rebound view with a new sid noted; cap evicts the oldest) → fail → implement → pass → wire in `host.ts` next to `createMissionStateFeed` → commit.

### Task 3: Which sources are wanted

**Files:** Modify `src/main/automations/events-core.ts`; test `tests/automations/events-core-local.test.ts`.

**Interfaces — Produces:** `wantedSources(automations: readonly Automation[]): { session: boolean; missionFolders: Set<string>; cardFolders: Set<string>; files: Map<string, Set<string>> }` — counts only enabled automations, only projects whose `perFolder[folder].paused` is absent.

- [ ] Steps: tests (disabled ignored; paused project ignored; clock-only → all empty; file paths grouped per folder) → fail → implement → pass → commit.

### Task 4: The shell — sources start, stop and emit

**Files:**

- Create: `src/main/automations/event-sources.ts`
- Modify: `src/main/mission-ipc.ts` (export `addStepStatesObserver`, called in `watchOne` with `(root, record.id, stepStates, now)`), `src/main/roadmap-watcher.ts` (export `readCard` as `readCardFile`), `src/main/index.ts` (start after `registerScheduler`)
- Test: `tests/automations/event-sources.test.ts`

**Interfaces:**

- Consumes: Task 1 builders, Task 2 `tickSessions()`, Task 3 `wantedSources`, `addTaskEventObserver`, `addStepStatesObserver`, `scanRoadmapDir`, `readCardFile`, `resolveRoadmap`.
- Produces: `onAutomationEvent(fn: (ev: AutomationEvent) => void): () => void`; `createEventSources(deps: EventSourceDeps): { reconcile(automations): void; dispose(): void }`; `startAutomationEventSources(): () => void` (wires `onAutomationsChange` + `readAutomations`). `EventSourceDeps` injects `observeTasks`, `observeSteps`, `watchCards(folder, onCard)`, `watchPath(folder, path, onChange)`, `emit`, `now`, so the test drives fakes.
- File helper (pure, in `events-core.ts`): `fileTriggerMatches(triggerPath: string, changedRel: string): boolean` — equal, or inside the trigger directory; never under `.git/` or `node_modules/`.

- [ ] Step 1: tests with fakes — session observer subscribed only while a session trigger is live and unsubscribed when it goes (AC-11); a tick sid emits nothing, an operator sid emits (AC-4 half for S-2); first step pass of a mission emits nothing, second emits the move; card source baseline then move; file change debounced 2 s (fake timers) to one event; `fileTriggerMatches` cases including `.git/x` and a not-yet-existing path.
- [ ] Step 2: run → FAIL. Step 3: implement. Step 4: run → PASS.
- [ ] Step 5: `npm run typecheck`, full `npx vitest run tests/automations`. Commit.

### Task 5: Ship

- [ ] `local-ci` skill; no CHANGELOG entry (nothing user-visible until S-4), no `harnu-features.md` change (no verb or ACK changes).
- [ ] Push, `gh pr create --base feat/automations-phase-5`, `mission_link`, `mission_settle_ac` claims.
