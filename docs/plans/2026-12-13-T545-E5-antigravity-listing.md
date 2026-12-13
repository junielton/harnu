# T545 E5: Antigravity listing and liveness — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Harnu lists the Antigravity conversations it bound (D-11 (b), `externalSessions: 'none'`), tells a missing store from an unreadable one, and shows "no signal" on a session whose hooks never arrive after a submitted prompt, counted from the first Enter (D-4 (b)), never on an idle unprompted one.

**Architecture:** `session-store.ts` stats `brain/<id>/` for the ids Harnu bound, under a store root passed in. The adapter remembers the folder of each row it launched or resumed and joins it with the router's bindings (a new `AdapterContext.bindings()`), because `agy` keeps the folder only in its SQLite (P-10), which Harnu never reads. Liveness stays in the provider-neutral signal monitor: a manifest that says `liveness.countsFrom: 'first-prompt'` arms M at the first Enter written into the agent PTY (or at launch when the prompt rides in argv), not at spawn.

**Tech Stack:** TypeScript (Electron main), vitest, temp directories and `tests/fixtures/antigravity-home/`.

**Spec:** `docs/plans/2026-12-12-T545-E-antigravity-adapter.md` (E5, D-4, D-11; on the plan branch), ADR-0028 §5, E0 study P-7 and P-10.

## Global Constraints

- Branch `feat/T545-E5-antigravity-listing`, PR as draft against `integration/T545-track-d`; rebase, never merge.
- Never read `agy`'s SQLite; never resolve the real home in a test; the store root is a parameter.
- One async `stat` per known id in `sessionExists`; no synchronous I/O; no main-thread task over 50 ms.
- No `child_process` in the adapter; code outside `src/main/providers/` never names `antigravity`.
- M is provisional (30 s, ADR-0028 §5) until E4's ten cold launches; one named constant.
- CHANGELOG, `docs/user/sessions.md` + `troubleshooting.md`, English only, no client identifiers.
- E4 owns `normalizeHook`, the fold, `serializeDecision` and the hook files; E5 does not touch them.

## The deviation from the plan, for the leader

The plan puts "the boot watch" in `adapter.ts`, as Copilot's is. Copilot's watch works because its CLI writes a lock at spawn, so it can say `idle` early and the monitor's spawn clock never fires. `agy` writes nothing at spawn (P-7), and the generic monitor (`session-signal.ts`) arms M at `session.started`. An adapter-only watch therefore cannot stop an idle, unprompted Antigravity row from showing "no signal" after 30 s (ac-3's second half). Recommendation: keep the clock in the neutral monitor and let the manifest say where it starts (`liveness.countsFrom`), with the PTY write path telling the monitor about the first Enter. Its timer runs under owner `adapter:<provider>.boot-watch`, so E10 measures it under the name the plan gives. The alternative, a watch in the adapter, needs three seams (PTY → adapter, monitor opt-out, adapter → "no signal") instead of two.

## Review Focus

1. An Enter on agy's folder-trust prompt arms M: a false "no signal" until the next hook (accepted by D-4); test that a later hook clears it.
2. A launch whose prompt rides in argv (`--prompt-interactive`): no Enter is ever written, so M must start at launch.
3. A row bound while `brain/` does not exist yet: the row must still list (resumable false), or the synthetic never becomes real.
4. A resume (id known at spawn, `SessionStart` does not fire, P-9): M still counts from the first Enter.
5. Enters after the first, and after any hook: they never re-arm the clock.

---

### Task 1: `session-store.ts`: the store, read-only

**Files:** Create `src/main/providers/antigravity/session-store.ts`, `tests/antigravity-session-store.test.ts`, `tests/fixtures/antigravity-home/.gemini/antigravity-cli/brain/<two uuids>/.system_generated/logs/transcript.jsonl` (one scrubbed line each). Modify `paths.ts`: `antigravityBrainDir(env, home)`.

**Produces:**

- `antigravitySessionExists(root: string, id: string): Promise<boolean | 'unknown'>`: not a UUID → false; one `stat(join(root, id))`: dir → true; ENOENT/ENOTDIR → false; other error → `'unknown'`.
- `interface OwnedConversation { nativeId: string; cwd: string; boundAt: number }`
- `listAntigravitySessions(root: string, owned: readonly OwnedConversation[], req: { cwd?: string; cursor?: string; limit?: number }): Promise<{ sessions: SessionSummary[]; cursor: string }>`: `stat(root)` ENOENT → empty page ("none"); any other error → throws ("could not look"). Per owned id: dir → `modifiedAt` its mtime, `resumable: true`; missing → `boundAt`, `resumable: false`. Filter by `sameFolder`, newest first, Copilot's cursor scheme (`modifiedAt:id`), limit default 200. Sort under `withOwner(adapterOwner('antigravity','list'))`.

- [ ] Tests first: fixture root → both owned listed, resumable, mtime order; temp root without `brain` → `[]`; root made unreadable (`chmod 000`, skipped on win32 and as root) → listing rejects and `sessionExists` → `'unknown'`; missing id → false; non-UUID → false without a stat (spy on nothing, path traversal `../x` → false); owned id with no dir → listed, `resumable: false`, `modifiedAt: boundAt`; `cwd` filter; cursor pages.
- [ ] Run, see them fail; implement; run green; commit.

### Task 2: the adapter lists its own bound rows

**Files:** Modify `src/shared/agent-adapter.ts` (`AdapterContext.bindings?(): ReadonlyArray<{ harnuSessionId: string; nativeId: string }>`, this provider's only), `src/main/adapter-router-ipc.ts` (fill it from `adapterBindings()` filtered by provider), `src/main/providers/antigravity/adapter.ts`, `tests/antigravity-adapter.test.ts`.

**Interfaces:** `AntigravityAdapterDeps.storeRoot?: () => string` (default `antigravityBrainDir()`); `listSessions`, `sessionExists`, `release` on the adapter.

- The adapter keeps `rows: Map<harnuSessionId, { cwd, startedAt }>` from `launch` and `resume` (capped, oldest out, 4096 as the router's `BINDINGS_CAP`).
- `listSessions(req)` → `listAntigravitySessions(root, owned, req)` where `owned` = `ctx.bindings()` ∩ `rows`; no ctx or no bindings → empty page.
- `sessionExists(ref)` → no `nativeId` → false; else `antigravitySessionExists(root, ref.nativeId)`.
- `release(ref)` drops the row from `rows`.

- [ ] Tests: a resume then list → one summary with the launch's cwd; a new launch bound through `ctx.bindings` → listed; a binding for a row the adapter did not launch → not listed; after `release` → not listed; `sessionExists` without nativeId → false; the store root is a temp dir (no home). Fail, implement, green, commit.

### Task 3: M counts from the first prompt

**Files:** Modify `src/shared/agent-adapter.ts` (`liveness: { firstEventMs: number; countsFrom?: 'launch' | 'first-prompt' }`; `session.started` gains `promptSubmitted?: true`), `src/main/session-signal.ts`, `src/main/adapter-router.ts` (`livenessCountsFrom(provider)` beside `firstEventMs`), `src/main/adapter-router-ipc.ts`, `src/main/pty.ts`, `src/main/providers/antigravity/adapter.ts` + `contract/contract.ts`, ADR-0028 §5 (one line), `tests/session-signal-monitor.test.ts`, `tests/antigravity-adapter.test.ts`, a pty write test if one exists for `pty:write`, else the monitor seam test only.

**Interfaces:**

- `SignalMonitorDeps.countsFrom(provider): 'launch' | 'first-prompt'`; `SignalMonitor.noteSubmit(harnuSessionId: string): void`; module `noteSessionSubmit(harnuSessionId)`.
- `ANTIGRAVITY_FIRST_EVENT_MS = 30_000` (comment: ADR-0028 §5 provisional; E4's ten cold launches replace it).

- `session.started` of a `first-prompt` provider tracks the entry unarmed, unless `promptSubmitted`; `noteSubmit` arms it once, only if not heard and not armed; the timer runs under `adapterOwner(provider, 'boot-watch')`.
- `pty:write` and `writeHarnuBytes`: when the PTY is an agent's and the data holds `\r`, `noteSessionSubmit(rec.agent.harnuSessionId)`. One Map lookup already paid; nothing for shells.
- Antigravity's `launch` sets `promptSubmitted` when `req.prompt` is non-empty; the manifest says `countsFrom: 'first-prompt'`.

- [ ] Monitor tests (fake timers): first-prompt row, no submit, 10 × M → no "no signal"; submit then M → "no signal"; submit, hook, M → none; submit twice → one timer; `promptSubmitted` → armed at start; a `launch` provider unchanged (existing tests stay green); a later hook clears a "no signal" set after a trust-prompt Enter.
- [ ] Adapter test: manifest `countsFrom: 'first-prompt'`, `firstEventMs: ANTIGRAVITY_FIRST_EVENT_MS`; `launch` with a prompt emits `promptSubmitted: true`, without one does not.
- [ ] Fail, implement, green, commit.

### Task 4: docs and gates

- [ ] `CHANGELOG.md` (2026-12-13, Added): Antigravity rows Harnu started list under their folder; "no signal" counts from the first prompt.
- [ ] `docs/user/sessions.md` (Active elsewhere: Antigravity shows only sessions Harnu started, and why) and `docs/user/troubleshooting.md` ("no signal" on Antigravity starts at the first prompt).
- [ ] `docs/harnu-features.md`: no change unless the awareness gate asks (no verb, ACK or refusal changes).
- [ ] `/local-ci` against `origin/integration/T545-track-d`; draft PR; report to agnostic-work; `mission_log` and `mission_settle_ac` claims with evidence.
