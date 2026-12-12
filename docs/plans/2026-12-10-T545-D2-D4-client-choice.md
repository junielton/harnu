# T545 D2–D4: capability-driven hiding, `provider` on dispatch, and the client picker — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every feature above the adapter line reads the capability manifest of the session's client and hides itself or reads `unknown` when the flag is off (D2); an agent can start a session or dispatch a card on a chosen client (D3); and the operator can pick the client in the New session dialog, turn experimental clients on in Settings → Clients and read what each client gives up (D4).

**Architecture:** D2 brings Copilot's own sessions into the fleet model as provider-stamped rows, sends each client's probed manifest to the renderer, and makes every row of ADR-0028's feature-to-capability table read `capabilityGates()` at its decision point, in the main process and the renderer. D3 threads a `provider` from `create_session`, `submit_manifest` and the board's Dispatch down to the renderer's session creation and the PTY host's agent branch, refusing an unknown or disabled client before anything starts. D4 adds the "Run with" row, the "+" client menu, Settings → Clients with the capability matrix, a client icon on non-Claude sidebar rows and the per-folder default client, all generated from the same manifest data.

**Tech Stack:** TypeScript (Electron main, preload), Vue 3 + Pinia + Tailwind v4, vue-i18n, zod (MCP schemas), vitest, Copilot CLI 1.0.124.

**Spec:** `docs/specs/T545-agent-adapter-layer.md` (§5.4, §5.6, §5.12, §5.13, §5.14, §8 rows D2–D4), `docs/adr/0028-agent-adapter-seam.md` (§1, §8 "The feature-to-capability table", §9 and its Copilot column), `docs/plans/2026-12-09-T545-D1-copilot-adapter.md` (what D1 left to these units).

**Mission:** `mnt-c26088be`. D2 is step `stp-3` (this worker); D3 is `stp-4` and D4 is `stp-5` (the leader links them).

## Global Constraints

- **Branching (operator rule, binding):** one PR per unit, each `--base integration/T545-track-d`, never `main`. D2's branch is cut from `origin/integration/T545-track-d`; D3 stacks on D2, D4 on D3. Rebase, never merge. Never touch the integration branch. Draft PRs, never merged by the worker.
- The `experimentalClients` flag stays off by default. With it off, every Claude-only install behaves as on the integration branch today: no Copilot rows, no picker row (one client), no client icon, every gate of Claude's manifest on.
- **Seam rule** (`tests/agent-adapter-seam.test.ts`, all of `src/`): nothing outside `src/main/providers/` imports a provider directory or compares a provider id to a literal, renderer included. A feature asks `capabilityGates()` (`src/shared/capability-gates.ts`), never "is this Claude?".
- **Degradation rule** (RFC §5.6): a feature whose flag is off is hidden, refused with a reason, or reads `unknown`. Never a disabled control, never a guess (RFC §5.13: "a control that suggests it will work later is a small lie").
- **Runtime cost** (RFC §5.12): no main-thread task over 50 ms; no synchronous I/O after boot; probes only through `spawn-runner.ts` and cached per CLI version; listing is incremental (the adapter's `cursor`), never a scan of the whole store per call. Opening the New session dialog or Settings → Clients runs no process.
- Never write under `~/.copilot` or `~/.claude`. Live checks run in an isolated second instance (`docs/dev/live-verify-second-instance.md`) with a scratch `COPILOT_HOME`, using the D1 shim that restores the real `HOME` for keychain sign-in.
- "Client" is the user-facing word for an agent CLI. "Provider" in the renderer already means a custom endpoint (`lib/session-provider.ts`, `ClaudeBootForm.vue`), so no new UI copy says "provider" for a client. The dialog row is labelled "Run with" (RFC §5.14), never "agent".
- CLAUDE.md contracts per PR: `design.md` first for any UI; every visible string through `$t()` in **both** `en.json` and `pt-BR.json`; every icon-only control has `title` + `aria-label` (`tests/icon-button-labels.test.ts`); a dated `CHANGELOG.md` entry; `docs/user/` for a new top-level component, a new top-level `src/main/` file or a changed verb; `docs/harnu-features.md` with a marker bump (v176 → v177) for D3's verb change; English only; no client identifiers (`tests/no-client-identifiers.test.ts`).
- `/local-ci` passes before every push.

## Decisions for the operator

Each has a recommendation, and the plan is written to it. Answer only where you disagree.

- **D-1 Copilot's own sessions enter the fleet in D2.** D1 PR 4 shipped `listSessions` with no caller, so a Copilot session has no real row: it would vanish after a restart, and `create_session` (D3) could never report it materialized. Recommended: D2's Task 1 adds the adapter session source. Alternative: a separate PR before D2, which would push the mission's unit count to four.
- **D-2 How the renderer learns a client's capabilities.** Recommended: one request, `clients:list`, returning a `ClientInfo` per client Harnu ships (manifest included), plus a `clients:changed` push when a probe lands. The renderer computes gates with the same shared `capabilityGates()`. A row whose client is unknown or not loaded yet gets an all-off manifest, so it reads `unknown` and offers nothing rather than Claude's features.
- **D-3 Copilot sessions are never parked in this plan.** The manifest says `resume: true`, but the park policy parks only `claude-resume` PTYs (`fleet-policy.ts` `isParkable`). Parking Copilot needs a measured wake path, so it stays with D8. "Never parked" is the table's own degraded behaviour, so nothing is shown that is untrue.
- **D-4 A mission step cannot be dispatched to Copilot yet.** Copilot declares `mcpRegistration: 'none'`, so a step worker there could not reach its scoped verbs. Recommended: `create_session` with `missionId` and `submit_manifest` with `missionId` on a client whose `mcpVerbs` gate is off are refused `CLIENT_NO_MCP` before anything starts. A plain session (no mission) on Copilot is allowed.
- **D-5 Cards carry a client.** Recommended: a `provider` frontmatter field set through `create_card`/`update_card` (validated like `substrate`), overridden per entry by `submit_manifest`, and read by the board's Dispatch. For a non-Claude client the routing table is skipped: its model/effort rows name Claude models. Model and effort then come only from the manifest entry, else the client's own default. `dispatched-with` records the client.
- **D-6 Turning a client on or off applies after a restart.** D1 reads the flag once at boot. Settings → Clients writes `experimentalClients` and says "Applies after you restart Harnu." Live switching would mean tearing down a running adapter, which nothing needs yet.
- **D-7 The "Detected but unsupported" group runs no PATH probe.** It lists the CLIs the terminal-only tier already recognizes (the T544 detector's builtin ids, `codex` and `aider`), only while "Show other agent CLIs as Unmanaged" is on, with the Unmanaged badge. The list is informational, with no action.
- **D-8 Where a folder's client choice lives.** Recommended: the per-folder default is a `client` key in the folder scope of `claude-boot.json` (the Startup dialog already edits that scope). Last-used is a per-folder map in `localStorage` (`om2tab.lastClient`). Preselection: last-used, then the folder default, then Claude. `session.new` (⌘N) uses the folder default.
- **D-9 The sidebar client icon is a generic glyph, never a vendor logo.** Recommended: lucide `bot` at the row's icon size, with a tooltip naming the client ("Copilot CLI · experimental"). Vendor marks are a trademark question the project has not answered.
- **D-10 Launch options for a non-Claude client in D4.** Recommended: "Advanced — launch options" shows only the three fields the gates name (model from `modelChoices`, effort when `effortField` is on, posture from `postures`). The full generic form and per-client catalogs are D5.
- **D-11 "Copy resume command" for a non-Claude row.** Recommended: `ClientInfo.resumeCommand` is a template the adapter declares (`copilot --resume {id}`), or `null` when the client cannot resume, which hides the item. This replaces the hard-coded `claude --resume` for every row, Claude's template included.

## Unit PRs

| PR  | Unit                              | Tasks | Releasable because                                                                                                                  |
| --- | --------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------- |
| D2  | Capability-driven hiding          | 1–6   | With the flag off there are no Copilot rows and Claude's gates are all on, so nothing changes. With it on, rows only lose features. |
| D3  | `provider` on dispatch            | 7–10  | `provider` defaults to `claude`; existing calls are byte-identical.                                                                 |
| D4  | Client picker, Settings → Clients | 11–15 | The picker row appears only with two clients enabled.                                                                               |

## Review Focus

1. **A Copilot row opened when its manifest has not loaded yet** (first seconds after boot, before the probe): it must offer no Claude feature, with no fork, no "Promote to orchestrator" and no usage chips, and its dot reads `unknown`, not idle. Pinned in Task 2 (`gatesForSession` with no `ClientInfo` → all-off) and Task 3.
2. **A Copilot session started outside Harnu, in the user's own terminal**, appears under "Active elsewhere" (`externalSessions: 'all'`) and must be shown as `external`: never parked, armed or messaged, and its approvals are not Harnu's, because the operator's own `copilot` runs no Harnu hook (D1, Review Focus 2). Pinned in Task 1 (`owner: 'external'` for a listed session with no Harnu PTY) and Task 4.
3. **The flag turned off while Copilot rows exist from an earlier run**: the rows must not show, the adapter must not be built, and `create_session({ provider: 'copilot' })` is `CLIENT_DISABLED`. Pinned in Task 1 (source skips disabled clients) and Task 8.
4. **An agent passes Claude-only launch knobs to Copilot** (`bootOverride: { effort: 'max' }`, a Claude model alias such as `haiku`, a card routed to `sonnet`): never silently remapped. Effort is checked against the manifest, the routing table is skipped (D-5), and a model is passed through as free text for the client to reject in its own pane. Pinned in Tasks 8 and 9.
5. **A Copilot session's transcript path read by Claude-shaped code** (`fullPath` points at Copilot's `events.jsonl`): the preview, digest and transcript-truth readers must not parse it as a Claude JSONL. Pinned in Task 1 (`transcriptState` left unset when `transcriptTruth` is off) and Task 3 (preview reads no transcript line for such a row).

---

## PR D2 — Capability-driven hiding

### Task 1: Copilot's own sessions in the fleet

**Files:**

- Create: `src/main/adapter-sessions.ts`
- Modify: `src/main/fleet-model.ts` (a second source merged with `mergeSlugSessions(…, provider)`), `src/main/index.ts` (start it after `warmProviderManifests`)
- Test: `tests/adapter-sessions.test.ts`

**Interfaces:**

- Consumes: `knownProviders()`, `adapterFor()` (`adapter-registry.ts`); `AgentAdapter.listSessions({ cwd?, cursor? })`; `mergeSlugSessions(state, root, slugs, sessions, git, provider)`, `stampProvider`, `fleetKey` (`fleet-model-core.ts`); `encodePathToSlug` (`src/shared/claude-slug.ts`).
- Produces: `summaryToEntry(provider: ProviderId, s: SessionSummary, liveIds: ReadonlySet<string>, transcriptTruth: boolean): FleetSessionEntry` (pure); `startAdapterSessionSource(deps: AdapterSourceDeps): () => void`; `refreshAdapterSessions(provider: ProviderId): Promise<void>` (also called on `identity.bound` so a fresh launch lands at once).

- [ ] **Step 1: Write the failing tests**

```ts
it('maps a summary to a provider-stamped row under a synthesized slug', () => {
  const row = summaryToEntry(
    'copilot',
    { nativeId: ID, cwd: '/w/example-web', title: 'Fix', modifiedAt: 1000, resumable: true },
    new Set(),
    false
  )
  expect(row).toMatchObject({
    sessionId: ID,
    provider: 'copilot',
    projectPath: '/w/example-web',
    summary: 'Fix',
    owner: 'external'
  })
  expect(row.transcriptState).toBeUndefined()
})
it('marks a session Harnu launched as harnu-owned', () => {
  expect(summaryToEntry('copilot', SUMMARY, new Set([ID]), false).owner).toBe('harnu')
})
it('skips a client the flag leaves off and Claude (its own reader)', async () => {
  const listed = vi.fn()
  await runSourceOnce({ known: ['claude'], listSessions: listed })
  expect(listed).not.toHaveBeenCalled()
})
it('passes the previous cursor, so a refresh is incremental', async () => {
  /* second call receives cursor 'c1' */
})
it('lists only Harnu-launched sessions when externalSessions is none', async () => {
  /* external summaries dropped */
})
it('a refresh of copilot never drops a claude row with the same slug', () => {
  /* merge with provider partition */
})
```

- [ ] **Step 2: Run** `npx vitest run tests/adapter-sessions.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** The source runs for each `knownProviders()` entry whose adapter has `listSessions`, except the default provider (Claude has its own reader). It is triggered by a debounced 30 s timer (`unref`'d), by `identity.bound` for that provider and by `fleet:rescan`, with one refresh in flight per provider at a time. `owner` is `harnu` when the native id belongs to a live agent PTY (`pty.ts` agent route), otherwise `external`. With `externalSessions: 'none'` only `harnu` rows are kept. `fullPath` is the adapter's session folder. `transcriptState` is set only when `transcriptTruth` is on.
- [ ] **Step 4: Run** the test. Expected: PASS. Also run `npx vitest run tests/fleet-model*.test.ts tests/golden-corpus*.test.ts`: the snapshots do not move.
- [ ] **Step 5: Commit** `feat(T545 D2): Copilot's own sessions join the fleet as provider-stamped rows`.

### Task 2: Each client's manifest reaches the renderer

**Files:**

- Create: `src/main/clients-ipc.ts`, `src/renderer/src/stores/clients.ts`
- Modify: `src/main/adapter-registry.ts` (`clientInfos()`), `src/main/providers/claude/adapter.ts` and `src/main/providers/copilot/adapter.ts` (static `displayName`, `installCommand`, `resumeCommand` template), `src/shared/agent-adapter.ts` (`ClientInfo`), `src/preload/index.ts`, `src/renderer/src/stores/sessions.ts` (`Session.provider?: ProviderId`)
- Test: `tests/clients-ipc.test.ts`, `tests/clients-store.test.ts`

**Interfaces:**

- Produces, in `src/shared/agent-adapter.ts`:

```ts
export interface ClientInfo {
  provider: ProviderId
  displayName: string
  experimental: boolean
  /** The flag turned it on (always true for a non-experimental client). */
  enabled: boolean
  /** From the cached probe: null until probed, false when no CLI is installed. */
  installed: boolean | null
  cliVersion: string | null
  installCommand: string | null
  /** `{id}` stands for the native id; null when the client cannot resume. */
  resumeCommand: string | null
  manifest: CapabilityManifest
}
```

- `clientInfos(): Promise<ClientInfo[]>` (registry; reads the cached manifest and never builds a disabled experimental adapter, whose manifest comes from its static defaults); IPC `clients:list` → `ClientInfo[]`, push `clients:changed` after a probe; `window.api.clientsList()`, `window.api.onClientsChanged(cb)`.
- Renderer store `useClientsStore()`: `infos: ClientInfo[]`, `enabledClients: ComputedRef<ClientInfo[]>`, `gatesFor(provider: ProviderId | undefined): CapabilityGates`, `gatesForSession(s: Pick<Session, 'provider'>): CapabilityGates`, `infoFor(provider): ClientInfo | undefined`.
- `ALL_OFF_MANIFEST: CapabilityManifest` (`src/shared/capability-gates.ts`): every capability off, `launch.models: 'free-text'`, `postures: []`, `extensions: []`.

- [ ] **Step 1: Write the failing tests:** `gatesForSession({})` equals Claude's gates (a bare row is Claude); `gatesForSession({ provider: 'copilot' })` with no info loaded equals `capabilityGates(ALL_OFF_MANIFEST)`; with Copilot's info loaded, `fork.on === false` and `approvalInbox.on === true`; `clientInfos()` with the flag off lists Copilot with `enabled: false` and builds no Copilot adapter (spy on the factory); `resumeCommand` is `'copilot --resume {id}'` for Copilot and `'claude --resume {id}'` for Claude.
- [ ] **Step 2: Run** `npx vitest run tests/clients-ipc.test.ts tests/clients-store.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the types, the registry function, the IPC (`register*` pattern, called from `index.ts`), the preload methods and the store (loaded once in `App.vue`'s boot, refreshed on `clients:changed`).
- [ ] **Step 4: Run** the tests, then `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 D2): each client's manifest reaches the renderer`.

### Task 3: The renderer rows of the table

**Files:**

- Modify: `src/renderer/src/composables/useSessionActions.ts` (fork, restart/resume, copy resume command, orchestrator), `src/renderer/src/components/SessionMenu.vue`, `src/renderer/src/components/session-dot.ts` (`taskStateAfterRestart`), `src/renderer/src/components/SidebarFolder.vue` (`subagentChildren`), `src/renderer/src/components/StatusFooter.vue` + `src/renderer/src/lib/footer-telemetry.ts` (`usagePanels`, `statusLine`), `src/renderer/src/components/SessionPreview.vue` (a "Not available with {client}" line for `approvalInbox`, `environmentDoc`, `mcpVerbs`), `src/renderer/src/App.vue` (`session.fork` keybinding)
- Modify first: `design.md` §6 "Session preview" (the limits line: `--text-3`, one line, comma-separated, no new token)
- i18n: `sessionLimits.title`, `sessionLimits.approvalsInClient`, `sessionLimits.noEnvironmentDoc`, `sessionLimits.noMcpVerbs` in `en.json` and `pt-BR.json`
- Test: `tests/capability-hiding-renderer.test.ts`

**Interfaces:**

- Consumes: `useClientsStore().gatesForSession`, `infoFor` (Task 2).
- Produces: `sessionActionVisible(action, session, gates: CapabilityGates)` (the gates become a parameter, so the rule stays pure); `dotFor(…, signal, gates)` returns `'unknown'` where it returned `'idle'` when `taskStateAfterRestart` is off and no live signal has arrived; `resumeCommandFor(info: ClientInfo | undefined, nativeId: string): string | null`; `sessionLimits(gates, t): string[]`.

- [ ] **Step 1: Write the failing tests, one per row** (all against `capabilityGates(ALL_OFF_MANIFEST)` unless named):
  - fork hidden: `sessionActionVisible('fork', REAL_ROW, OFF)` is `false`;
  - resume: `sessionActionVisible('restart', …)` false and `resumeCommandFor` null when `resume` is off;
  - orchestrator: `sessionActionVisible('orchestrator', …)` false;
  - dot: `dotFor(null, 'live', undefined, undefined, undefined, OFF)` is `'unknown'`, and with a live `state.changed` signal it follows the signal;
  - subagents: `agentsOf` returns `[]` when `subagentChildren` is off, even if the row carries `agents`;
  - usage and status line: `footerSessionChips(tele, row, OFF)` holds no cost or context chip;
  - limits line: `sessionLimits(OFF, t)` names approvals-in-client, no environment doc and no MCP verbs; `sessionLimits(CLAUDE_GATES, t)` is `[]`;
  - Claude unchanged: for each of the above, Claude's gates give today's result.
- [ ] **Step 2: Run** `npx vitest run tests/capability-hiding-renderer.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** each decision point to read the gate. The preview reads no transcript line for a row whose `taskStateAfterRestart` is off (Review Focus 5).
- [ ] **Step 4: Run** the test, the existing `tests/session-actions*.test.ts`, `tests/session-dot*.test.ts`, `tests/footer-telemetry*.test.ts`, `tests/icon-button-labels.test.ts` and `npm run typecheck:web`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 D2): session menu, dot, footer and preview read the client's gates`.

### Task 4: The main-process rows of the table

**Files:**

- Modify: `src/main/mcp/tool-handlers.ts` (`orchestratorArmHandler`, `messageSessionHandler`), `src/main/index.ts` (`orchestratorGuard:arm` IPC), `src/main/hook-bridge.ts` (put `provider` on the `HookRequest`), `src/main/approval-parse.ts` (`HookRequest.provider?: ProviderId`), `src/main/sentinel-resolver.ts`
- Create: `src/main/session-gates.ts`
- Test: `tests/capability-hiding-main.test.ts`

**Interfaces:**

- Produces: `gatesForSessionId(id: string): CapabilityGates` (parses with `parseSessionId`, reads the cached manifest; an unknown or disabled provider gets `ALL_OFF_MANIFEST`); refusal codes `CLIENT_LACKS_CAPABILITY` (orchestrator arm, with "{client} cannot gate every tool call") and `RECIPIENT_CANNOT_RECEIVE` (`message_session`, with "{client} sessions cannot receive messages yet").

- [ ] **Step 1: Write the failing tests:** `orchestrator_arm` on a session whose `orchestratorGuard` is off returns `CLIENT_LACKS_CAPABILITY` and arms nothing; `message_session` to a Copilot session returns `RECIPIENT_CANNOT_RECEIVE` after the `sessionKnown` check and before any wake; the Sentinel resolver passes (`undefined`) for a request whose provider's `sentinelAutoDeny` is off and still denies for Claude; an agent PTY is never parkable (`isParkable('shell') === false`, pinned as D-3); the agent branch of `createPty` never asks the companion, bundled-skills, preamble or MCP providers (spy on each provider, launch with `agent`).
- [ ] **Step 2: Run** `npx vitest run tests/capability-hiding-main.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test and `tests/orchestrator-guard*.test.ts tests/message-session*.test.ts tests/sentinel*.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 D2): orchestrator arm, message_session and Sentinel read the client's gates`.

### Task 5: The table is complete

**Files:**

- Create: `tests/capability-table-consumers.test.ts`
- Modify: `docs/adr/0028-agent-adapter-seam.md` §8 (a "Read at" column naming each row's decision point)

**Interfaces:**

- Consumes: the `CapabilityGates` keys (Task 2's `ALL_OFF_MANIFEST` drives the flag-off cases).

- [ ] **Step 1: Write the test.** A `CONSUMERS` map from every `CapabilityGates` key to the file that reads it and the test that pins its flag-off case. It asserts three things: every key has an entry, each named file contains `.<key>` (a read of that gate), and each named test file exists. Rows with no consumer in this plan name their owning unit instead (`observeWorker`, `actWorker`: D6; `effortField`, `modelChoices`, `postures`: D4 Task 13; `environmentDoc`, `mcpVerbs`: Task 3's limits line, since nothing is delivered anyway; `bundledSkills`, `companionMod`, `modsAudit`: Task 4's agent-branch spy; `noSignalDeadlineMs`: `adapter-router-ipc.ts`). A key with neither fails.
- [ ] **Step 2: Run** it. Expected: PASS once Tasks 3–4 are in. Then add a fake key to `CapabilityGates` locally and confirm the test fails, then remove it.
- [ ] **Step 3: Commit** `test(T545 D2): every row of the feature-to-capability table has a consumer and a flag-off case`.

### Task 6: D2 docs and live check

**Files:** `CHANGELOG.md` (Changed: "With the experimental Copilot client on, its sessions show in the sidebar, and features it cannot support are hidden for its rows"), `docs/user/sessions.md` (a "Sessions of another client" section: what is hidden, and why the dot can read unknown), `docs/user/agent-control.md` (the two new refusals), `docs/harnu-features.md` (the two refusal codes on `orchestrator_arm` and `message_session`, marker v176 → v177; D3 then bumps to v178).

- [ ] **Step 1:** Write the docs.
- [ ] **Step 2: Live check** in the isolated instance with `HARNU_EXPERIMENTAL_CLIENTS=copilot` and a scratch `COPILOT_HOME`: start one Copilot session through `window.api.ptyCreate` over CDP (as in D1), and one `copilot` in a plain terminal. Both rows appear (one `harnu`, one `external`). Right-click each: no Fork, no Promote. The dot reads unknown before the first prompt. The footer shows no cost chip. `orchestrator_arm` on the Copilot id is refused. Screenshot the menu and the preview.
- [ ] **Step 3:** `/local-ci`, push, open the draft PR with `--base integration/T545-track-d`, `mission_link` it on `stp-3`, and `mission_settle_ac` each criterion checked, with its evidence.

---

## PR D3 — `provider` on `create_session` and card dispatch

### Task 7: The renderer and the PTY host launch a client for a row

**Files:**

- Modify: `src/renderer/src/stores/sessions.ts` (`createNewSession(path, override?, opts?: { provider?: ProviderId; … })` stamps `provider` on the synthetic), `src/renderer/src/components/spawn-spec.ts` (`resolveSpawnSpec`: a synthetic or real row of a client whose gates say it is not the default launches through `agent`), `src/renderer/src/components/TerminalPane.vue` (passes `agent` and `sessionKey` to `ptyCreate`), `src/main/pty.ts` (accept `sessionKey` with `agent`, and use it as the `harnuSessionId`, so `identity.bound` binds the renderer's own synthetic), `src/shared/agent-adapter.ts` (`LaunchRequest.prompt?: string`), `src/main/agent-launch.ts`, `src/main/providers/copilot/launch-args.ts` (`--interactive <prompt>`), `src/main/providers/copilot/contract/contract.ts` (declared usage gains `--interactive`)
- Test: `tests/spawn-spec-agent.test.ts`, `tests/copilot-launch-args.test.ts` (extend), `tests/pty-agent-session-key.test.ts`

**Interfaces:**

- Produces: `SpawnSpec.agent?: { provider: ProviderId; resumeNativeId?: string; model?: string; effort?: string; posture?: Posture; prompt?: string }`. The spec is `{ kind: 'shell', agent }` for a non-default client and unchanged for Claude.

- [ ] **Step 1: Write the failing tests:** a Copilot synthetic resolves to `{ kind: 'shell', agent: { provider: 'copilot', model, prompt } }`; a real Copilot row resolves to `agent.resumeNativeId === row.sessionId`; a Claude synthetic still resolves to `claude-new` (snapshot); `copilotLaunchArgs` with `prompt: 'hi'` ends with `['--interactive', 'hi']` and a prompt starting with `-` is still one value; `createPty({ agent, sessionKey: 'synthetic-abc' })` routes `identity.bound` with `harnuSessionId: 'synthetic-abc'` and registers the PTY under that key.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.** A prompt over the argv limit goes through the same spill path `pty.ts` uses for Claude, or is refused `PROMPT_TOO_LARGE` if Copilot has no file form (check `surface.json`; record which in the PR).
- [ ] **Step 4: Run** them, plus `tests/golden-corpus*.test.ts` (the Claude argv snapshots must not move). Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 D3): a row of another client launches through its adapter`.

### Task 8: `create_session` takes a `provider`

**Files:**

- Modify: `src/main/mcp/tool-catalog.ts` (`provider: z.string().min(1).optional()` with its description), `src/main/mcp/tool-handlers.ts` (`createSessionHandler`), `src/main/mcp/create-session-core.ts`, `src/main/mcp/agent-boot.ts` (effort checked against `effortField`), `src/renderer/src/stores/command-router.ts` (`session.create` passes `provider`)
- Test: `tests/create-session-provider.test.ts`

**Interfaces:**

- Produces: refusals, each before any reservation or dispatch: `UNKNOWN_PROVIDER` (no adapter: "Harnu has no client named "{p}". Known: claude, copilot"), `CLIENT_DISABLED` ("{client} is an experimental client and is off. The operator turns it on in Settings → Clients and restarts Harnu"), `CLIENT_NO_MCP` (`missionId` given and `mcpVerbs` off, D-4), `INVALID_BOOT_OVERRIDE` (`effort` given and `effortField` off). The ACK gains `provider` and a `qualifiedId` of `copilot:<id>`.

- [ ] **Step 1: Write the failing tests:** no `provider` → the dispatched payload is byte-identical to today's (snapshot); `provider: 'claude'` is the same as omitting it; each of the four refusals, with no reservation taken (`tryReserve` not called); `provider: 'copilot'` with the flag on dispatches `{ …, provider: 'copilot' }` and materializes when the fleet reports the row (fake `awaitMaterialization`), and the ACK carries `qualifiedId: 'copilot:<id>'`; a qualified id `copilot:<id>` in `sessionId` (the caller's own) still validates.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Refusals reuse `resolveAgentLaunch`'s checks (`adapterExists`, `isClientEnabled`) through a pure `checkClient(provider, { missionId, bootOverride }, deps)` in `create-session-core.ts`, so MCP and the board share one rule.
- [ ] **Step 4: Run** the test and `tests/create-session*.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 D3): create_session starts a session on a chosen client`.

### Task 9: Cards and `submit_manifest` carry a client

**Files:**

- Modify: `src/main/roadmap-core.ts` (card frontmatter `provider`, validated like `substrate`), `src/main/mcp/tool-catalog.ts` (`provider` on `create_card`/`update_card` `set` and on each `submit_manifest` entry), `src/main/manifest-drain.ts` + `src/main/manifest-drain-shell.ts` (pass `provider` to `session.dispatchCard`, skip routing for a non-default client), `src/main/routing-policy.ts` (`dispatched-with: copilot · model·effort`), `src/main/roadmap-ipc.ts` + the board's Dispatch in the renderer (read the card's `provider`, refusal as a `danger` toast), `src/renderer/src/stores/command-router.ts` (`session.dispatchCard`)
- Test: `tests/manifest-provider.test.ts`, `tests/roadmap-card-provider.test.ts`

**Interfaces:**

- Consumes: `checkClient` (Task 8).
- Produces: a manifest with any entry whose client is refused fails whole, naming the slug: `CLIENT_DISABLED: card "fix-login" asks for copilot, which is off`. The same for `UNKNOWN_PROVIDER` and `CLIENT_NO_MCP` (an entry with `missionId`).

- [ ] **Step 1: Write the failing tests:** a card with no `provider` drains exactly as today (routing applied, payload snapshot); an entry `provider: 'copilot'` overrides the card's; a Copilot dispatch skips the routing table and carries only the entry's model and effort; a refused entry refuses the batch before any card is stamped; `update_card set: { provider: 'nope' }` is refused `UNKNOWN_PROVIDER`; `provider` locks once a session is bound, like `substrate`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them and `tests/manifest-drain*.test.ts tests/roadmap*.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 D3): cards and submit_manifest dispatch on a chosen client`.

### Task 10: D3 docs and live check

**Files:** `docs/harnu-features.md` (the `provider` parameter on `create_session`, `submit_manifest` entries and cards; the four refusals; that a Copilot session has no Harnu MCP verbs and no environment doc, so it cannot report back with them; marker → v178), `docs/user/agent-control.md` ("Starting a session on another client"), `docs/user/roadmap-board.md` (the card's client), `CHANGELOG.md` (Added).

- [ ] **Step 1:** Run `/harnu-awareness` and write the docs to its rules.
- [ ] **Step 2: Live check:** from a Claude session in the isolated instance, call `create_session({ folder, provider: 'copilot', prePrompt: 'say hi' })`. Expected: `ok: true`, `qualifiedId: 'copilot:…'`, and the row is in the sidebar running the prompt. Then with the flag off, the same call returns `CLIENT_DISABLED`. Dispatch a card with `provider: 'copilot'` through `submit_manifest`.
- [ ] **Step 3:** `/local-ci`, push, draft PR `--base integration/T545-track-d` (stacked on D2's branch until D2 lands), and SendMessage "agnostic-work" with the PR link and what was checked.

---

## PR D4 — Client picker, Settings → Clients, the capability matrix

### Task 11: design.md first

**Files:** `design.md`: §6 "New session dialog" (the "Run with" row: a segmented control of client chips, shown only with two or more enabled clients, above the intro line; the "+" chip opening the client menu), §6 "Badges" (the "experimental" badge, the same shape as the Unmanaged badge, `--text-3` on `--surface`), §6 "Client menu" (new: three groups, Installed / Not installed with a copyable install command / Unmanaged), §6 "Settings dialog" → "Clients" (the list and the capability matrix: one column per client, one row per capability, `check` icon in `--green` for on, the `whenOff` text in `--text-3` for off), §6 "Sidebar" (the client icon, D-9), §6 "Startup dialog" (the default client field). No new token, radius or size: reuse the segmented control, `Badge`, `ToggleSwitch` and the existing table styles. If one is missing, add it to §9 and `themes.css` in this task.

- [ ] **Step 1:** Write the sections. **Step 2:** Commit `docs(design): client picker, client menu, Settings → Clients and the capability matrix`.

### Task 12: Turning a client on, and knowing it is installed

**Files:**

- Modify: `src/main/settings.ts` (`writeExperimentalClientsSetting(list)`, merged and atomic, keeping every other key), `src/main/clients-ipc.ts` (`clients:setEnabled(provider, on)`, which refuses an unknown or non-experimental id, and `clients:probe(provider)`, which runs the adapter's probe through the spawn runner on demand), `src/preload/index.ts`, `src/renderer/src/stores/clients.ts` (`setEnabled`, `pendingRestart: boolean`)
- Test: `tests/clients-set-enabled.test.ts`

**Interfaces:**

- Produces: `ClientInfo.enabled` reflects the boot value; `ClientInfo.enabledAfterRestart: boolean` (added to the Task 2 type) reflects the file.

- [ ] **Step 1: Write the failing tests:** turning Copilot on writes `experimentalClients: ['copilot']` and keeps the file's other keys byte for byte (fixture); turning it off removes it; `claude` and an unknown id are refused; `enabled` does not change before a restart and `enabledAfterRestart` does (D-6); `clients:probe` goes through `runFile` (spy) and updates `installed`.
- [ ] **Step 2–4:** Run, implement, run. Expected: FAIL then PASS.
- [ ] **Step 5: Commit** `feat(T545 D4): Settings can turn an experimental client on`.

### Task 13: The "Run with" row and the client menu

**Files:**

- Create: `src/renderer/src/components/ClientPicker.vue`, `src/renderer/src/components/ClientMenu.vue`, `src/renderer/src/lib/client-choice.ts`
- Modify: `src/renderer/src/components/NewSessionDialog.vue`, `src/renderer/src/stores/sessions.ts` (`session.new` uses the folder default), `src/renderer/src/stores/claudeBoot.ts` + `src/preload/index.ts` (`client` in the folder scope, D-8)
- i18n: `clients.runWith`, `clients.experimental`, `clients.menu.installed`, `clients.menu.notInstalled`, `clients.menu.unmanaged`, `clients.menu.add`, `clients.menu.copyInstall`, `clients.missing` ("Not available: {list}"), `clients.restartToApply`, `clients.launch.model`, `clients.launch.effort`, `clients.launch.posture`
- Test: `tests/client-choice.test.ts`, `tests/new-session-dialog-picker.test.ts`

**Interfaces:**

- Produces: `preselectClient(folder: string, enabled: ProviderId[], lastUsed: Record<string, ProviderId>, folderDefault?: ProviderId): ProviderId` (last-used, then the folder default, then the default provider, each only if enabled); `rememberClient(folder, provider)`; `missingFeatures(gates: CapabilityGates, t): string[]` (the hover list, read from the gates).

- [ ] **Step 1: Write the failing tests:** with one enabled client the dialog renders no "Run with" row (DOM check); with two it renders both chips, preselected per `preselectClient`; a last-used client that is now disabled falls back to the folder default; choosing Copilot and Start calls `createNewSession(path, override, { provider: 'copilot' })`; for Copilot the Advanced section shows model as free text, effort (Copilot declares it) and only the postures `ask`, `plan`, `bypass`, with no Claude boot form; the client menu lists Copilot under "Not installed" with its install command when `installed === false`; `missingFeatures` for Copilot names fork and usage; every chip and the "+" carry a label or `title` + `aria-label`.
- [ ] **Step 2–4:** Run, implement, run (plus `tests/icon-button-labels.test.ts` and `npm run typecheck:web`).
- [ ] **Step 5: Commit** `feat(T545 D4): pick the client in the New session dialog`.

### Task 14: Settings → Clients, the matrix, the sidebar icon

**Files:**

- Create: `src/renderer/src/components/ClientsPane.vue`, `src/renderer/src/components/ClientMatrix.vue`, `src/renderer/src/lib/client-matrix.ts`
- Modify: `src/renderer/src/components/SettingsDialog.vue` (a `clients` tab), `src/renderer/src/components/SidebarFolder.vue` (the client icon, D-9), `src/renderer/src/components/ClaudeBootDialog.vue` (the default client field)
- i18n: `settings.tabs.clients`, `clients.pane.*`, `clients.matrix.row.*` (one per row below), `clients.matrix.on`, `clients.icon.title`
- Test: `tests/client-matrix.test.ts`, `tests/clients-pane.test.ts`

**Interfaces:**

- Produces: `matrixRows(infos: ClientInfo[]): Array<{ key: MatrixRowKey; cells: Array<{ provider: ProviderId; on: boolean; whenOff?: WhenOff }> }>`, where `MatrixRowKey` covers approvalInbox, fork, resume, usagePanels, observeWorker, actWorker, messageSession, orchestratorGuard, sentinelAutoDeny, environmentDoc, mcpVerbs and activeElsewhere. Built only from `capabilityGates(info.manifest)`, so it cannot disagree with the behaviour (RFC §5.13).

- [ ] **Step 1: Write the failing tests:** `matrixRows` for Claude is all on; for Copilot it is off on fork, usage, messaging, environment doc, MCP verbs and act workers, and on for approvals, the orchestrator guard, Sentinel, observe workers and active elsewhere (the ADR's Copilot column); a fake manifest that flips one flag flips exactly one cell; the pane lists the groups and shows "Applies after you restart Harnu." after a toggle; a Claude row has no client icon and a Copilot row has one, with a tooltip.
- [ ] **Step 2–4:** Run, implement, run.
- [ ] **Step 5: Commit** `feat(T545 D4): Settings → Clients with the capability matrix`.

### Task 15: D4 docs, screenshots, PR

**Files:** `docs/user/sessions.md` (choosing a client), `docs/user/settings.md` (Settings → Clients and the matrix), `CHANGELOG.md` (Added), `CLAUDE.md` design-entity map (`ClientPicker.vue`, `ClientMenu.vue`, `ClientsPane.vue`, `ClientMatrix.vue`).

- [ ] **Step 1:** Write the docs.
- [ ] **Step 2: Live check** in the isolated instance: with only Claude, the dialog is unchanged (screenshot). Turn Copilot on in Settings → Clients and restart the instance. Screenshot the picker with both chips, the hover listing what is missing, the client menu and Settings → Clients with the matrix. Start a Copilot session from the dialog and confirm its row has the icon and runs.
- [ ] **Step 3:** `/local-ci`, push, draft PR `--base integration/T545-track-d`, SendMessage "agnostic-work" with the link, the screenshots' paths and what was checked.

## Out of scope (named so nobody builds it here)

Parking and waking Copilot sessions (D-3, D8); settings parity, the generic launch form and per-client config descriptors (D5); the Scheduler's `provider` and `observe` workers on Copilot (D6: the `observeWorker` and `actWorker` rows stay pinned by `tests/capability-gates.test.ts` until then); `deliverMessage` (D7); Harnu's environment doc and MCP server inside a Copilot session (the manifest says `none`); lifting the flag and the reference-fleet measurement (D8).
