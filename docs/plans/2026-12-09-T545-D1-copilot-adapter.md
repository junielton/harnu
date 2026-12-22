# T545 D1: the Copilot CLI adapter, behind a flag — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Harnu can launch and resume a Copilot CLI session in a PTY, route its tool calls through the existing hook bridge to the Approval Inbox (deny when Harnu's side fails), fold its hooks into a task state, and list Copilot's own sessions, all behind an experimental flag that is off by default.

**Architecture:** A second adapter in `src/main/providers/copilot/`, reached only through `adapter-registry.ts`. Launches are process specs the PTY host spawns. Harnu's hook config is a plugin directory Harnu owns and passes with `--plugin-dir` on its own launches only; its hooks run one constant script that reads the bridge's port and token from a file Harnu writes, and the bridge gains a provider route that normalizes Copilot's payloads, runs the existing resolver chain and answers in Copilot's shape. Listing reads `~/.copilot/session-state/<id>/`.

**Tech Stack:** TypeScript (Electron main), vitest, bash (the hook script), Copilot CLI 1.0.124.

**Spec:** `docs/specs/T545-agent-adapter-layer.md` (§5, §8 row D1, §9), `docs/adr/0028-agent-adapter-seam.md` (§1–§5, §8, §9), `docs/studies/T545-A4-copilot-cli-checks.md` (binding).

**Mission:** `mnt-c26088be`, step `stp-2`.

## Global Constraints

- **Branching (operator rule, spec §8, 2026-12-09):** every unit is its own PR with `--base integration/T545-track-d` (draft PR #528 carries that branch to `main`), never against `main`. Each unit branch is cut from `origin/integration/T545-track-d` and kept level by rebasing onto it, never by merging. The dispatching session rebases the integration branch onto `main`. Every unit is releasable with the flag off, and the worker never merges.
- The flag is off by default. With it off, Harnu behaves byte for byte as on `main`: no Copilot factory in the registry, no plugin directory written, the provider route answers 404.
- Code outside `src/main/providers/` never imports a provider directory and never compares a provider id to a string literal (`tests/agent-adapter-seam.test.ts`).
- An adapter never spawns and never imports `child_process` (P11); probes go through `spawn-runner.ts`. No synchronous I/O after boot; no main-thread task over 50 ms (§5.12).
- Approval hooks use the **`command`** handler, never `http` (A4). The hook script fails closed: any failure to reach Harnu exits non-zero, which Copilot reads as deny. It must exit before Copilot's own hook timeout, because a timed-out hook lets the call run.
- Nothing is ever written under `~/.copilot`. Live checks use an isolated `COPILOT_HOME`. `COPILOT_AUTO_UPDATE=false` and `--no-auto-update` on every launch Harnu makes (§9).
- A reused `--session-id` resumes instead of failing: `launch` only ever passes a freshly minted id.
- The bridge token is a secret: never in argv, never in `ProcessSpec.env`, never logged. The endpoint file is mode `0600`.
- Tested version `1.0.124`; `testedRange` `{ min: '1.0.124', max: '1.0.124' }`.
- MCP tool names are normalized to `<server>-<tool>` (the `preToolUse` and `--available-tools` spelling) before they reach the resolver chain; `permissionRequest`'s `<server>/<tool>` is rewritten.
- CLAUDE.md contracts per PR: `CHANGELOG.md` entry; `docs/user/` when a top-level `src/main/` file or user-visible behaviour lands; `docs/harnu-features.md` + marker bump when a verb's accepted ids or an ACK changes; English only; no client identifiers; `design.md` first for any UI (none planned).
- `/local-ci` passes before every push.

## Decisions for the operator

Each has a recommendation; the plan is written to it. Answer only where you disagree.

- **D-1 Where the flag lives.** Recommended: a key in Harnu's `settings.json`, `experimentalClients: string[]` (`["copilot"]` turns Copilot on), read once at boot by a new `src/main/experimental-clients.ts`, plus an override `HARNU_EXPERIMENTAL_CLIENTS=copilot` for development and the live check. No UI in D1: the Settings → Clients toggle is D4. A restart applies a change. `sanitizePatch` keeps the key on a renderer save (allowlisted to known provider ids).
- **D-2 How a Copilot session is started for the end-to-end check.** Recommended: no UI entry in D1. `window.api.ptyCreate({ provider: 'copilot', cwd })` is driven over CDP in the isolated second instance (`docs/dev/live-verify-second-instance.md`); the terminal output is read with `onPtyData` and typed with `ptyWrite`, and the Inbox row is the real one. The picker is D4. If you want a visible "New Copilot session" item now, that is a minimal D4 hook and I will ask before building it.
- **D-3 Where Harnu's hook config lives.** Recommended: a plugin directory under `<userData>/copilot/harnu-plugin/`, passed with `--plugin-dir` on Harnu's launches only. Probed today on 1.0.124 with an isolated `COPILOT_HOME`: the plugin's `hooks/hooks.json` loaded without a trust prompt and its `preToolUse` deny blocked a `touch` that `--allow-tool 'shell(touch)'` had allowed. It never writes to `~/.copilot`, so a session you start yourself is never gated. The env gate A4 asks for is kept as a second guard.

## Unit PRs

| PR  | Unit                     | Tasks | Releasable because                                                                   |
| --- | ------------------------ | ----- | ------------------------------------------------------------------------------------ |
| 1   | Flag, contract, manifest | 1–3   | Adds a probed manifest and the drift slot; nothing launches.                         |
| 2   | Launch and resume        | 4–5   | A flagged launch runs Copilot with its own prompts; no Harnu hooks yet.              |
| 3   | Hooks and approvals      | 6–10  | Adds the hook config, the bridge route, the state fold and the Inbox; fails closed.  |
| 4   | Listing and identity     | 11–12 | Adds `listSessions`, `sessionExists`, `release`; not wired into the sidebar (D2/D3). |

PR 3's end-to-end check (Task 10) settles stp-2's `ac-1` and `ac-2` claims.

## Review Focus

1. **Harnu's side is down while a Copilot session runs** (the bridge closed, Harnu crashed and left a stale endpoint file, or the port now belongs to another process): every gated call must be denied, and quickly. Expected: the script exits non-zero within `HOOK_CURL_MAX_TIME_S` (10 s), well under the hook's `timeoutSec` (60 s), so Copilot denies instead of timing out into an allow. Pinned in Task 7.
2. **The operator's own `copilot`** in a terminal Harnu did not launch: never gated, never slowed. Expected: the plugin is not on its argv; and if the script runs anyway without `HARNU_COPILOT_ENDPOINT`, it exits 0 and prints nothing. Pinned in Task 7.
3. **A repository with `disableAllHooks: true`** in its Copilot settings silently disables plugin hooks, so Harnu's approvals do not run there. Expected: the launch logs a warning naming the folder and the session's approvals fall back to Copilot's own prompt; it is never presented as gated. Pinned in Task 5 (detection) and documented in `docs/user/`.
4. **MCP tool names with a dash in the server name** (`my-server/do_thing` vs `my-server-do_thing`): both events must show the same tool in the Inbox. Expected: `/` becomes `-` once, the reverse is never attempted. Pinned in Task 6.
5. **Token exposure**: the endpoint file is world-readable, or the token lands in `ProcessSpec.env`, argv or a log line. Expected: file mode `0600`, `env` holds only the file path, the script never echoes the token. Pinned in Tasks 5 and 7.

---

## PR 1 — Flag, contract, manifest

### Task 1: The experimental-clients flag

**Files:**

- Create: `src/main/experimental-clients.ts`
- Modify: `src/main/settings.ts` (`SettingsData`, `sanitizePatch`), `src/main/adapter-registry.ts`
- Test: `tests/experimental-clients.test.ts`, `tests/adapter-registry.test.ts` (extend or create)

**Interfaces:**

- Produces: `loadExperimentalClients(read: () => Promise<unknown>, env?: NodeJS.ProcessEnv): Promise<void>`, `isClientEnabled(provider: ProviderId): boolean` (sync, from the cache; false before load), `resetExperimentalClientsForTests(): void`. Registry: `registerExperimentalFactory(provider, factory)` is internal; `knownProviders()` lists `copilot` only when `isClientEnabled('copilot')` is true at the call (the literal lives in `providers/copilot/adapter.ts` as `COPILOT_PROVIDER_ID`).

- [ ] **Step 1: Write the failing tests**
  - `isClientEnabled is false before load and for an empty settings file`
  - `settings experimentalClients ["copilot"] enables copilot only` → `isClientEnabled(COPILOT_PROVIDER_ID) === true`, `isClientEnabled('opencode') === false`
  - `HARNU_EXPERIMENTAL_CLIENTS=copilot enables it with no settings key`
  - `an unknown or malformed entry is ignored` (`experimentalClients: 'copilot'`, `[1]`, `['../x']` → nothing enabled)
  - `sanitizePatch keeps experimentalClients entries that are provider ids and drops the rest`
  - registry: `knownProviders() is ['claude'] with the flag off and includes 'copilot' with it on`; `adapterFor('copilot') throws with the flag off`
- [ ] **Step 2: Run them, expect FAIL** — `npx vitest run tests/experimental-clients.test.ts tests/adapter-registry.test.ts`
- [ ] **Step 3: Implement.** Load at boot from `index.ts` before `startAdapterRouter`; `startAdapterRouter(knownProviders(), …)` then starts Copilot only when on. Provider id rule `^[a-z][a-z0-9-]*$`.
- [ ] **Step 4: Run, expect PASS**
- [ ] **Step 5: `docs/user/settings.md`** — a short "Experimental clients" section: what the key does, that it needs a restart, that Copilot is experimental. CHANGELOG `### Added` line. `docs/harnu-features.md`: one sentence that `copilot:<id>` is accepted only while the experimental Copilot client is on; bump the marker.
- [ ] **Step 6: Commit** `feat(T545 D1): experimental-clients flag, off by default`

### Task 2: Copilot's contract directory

**Files:**

- Create: `src/main/providers/copilot/contract/{README.md,contract.ts,surface.ts,surface.json,drift-report.ts}`
- Create: `scripts/provider-drift/copilot-drift.ts`; Modify: `.github/workflows/provider-drift.yml` (a second `probe` job for `@github/copilot@latest`, its own artifact, same `report` job pattern), `docs/dev/provider-drift.md`
- Test: `tests/copilot-contract.test.ts`

**Interfaces:**

- Produces: `COPILOT_TESTED_VERSION = '1.0.124'`, `COPILOT_TESTED_RANGE`, `type CopilotGate`, `COPILOT_DECLARED_FLAGS: readonly DeclaredFlag[]`, `COPILOT_DECLARED_COMMANDS`, `COPILOT_DECLARED_HOOK_EVENTS` (all `listed: false`: Copilot's help names no hook event list, so they are observation only, §5.11), `COPILOT_BEHAVIOUR_PINS` (the A4 results that contradict the vendor page: check 3 silent drop, check 5 fail-closed http; plus today's plugin-dir probe), `parseCopilotHelp(text: string): { options: string[]; commands: string[]; topics: string[] }`, `diffCopilotSurface(...)`.
- Declared flags (each with `usedBy` and `gates`): `--session-id` (`mintsSessionId`), `--resume` (`resume`), `--plugin-dir` (`answersApprovals`, `toolCallGate`), `--available-tools` (`toolRestriction`, `toolRestrictionExact`), `--model`, `--reasoning-effort` (`launch.effort`), `--plan` (`launch.postures`), `--allow-all` (`launch.postures`), `--no-auto-update`. Commands: `plugin list`. Hook events: `sessionStart`, `sessionEnd`, `userPromptSubmitted`, `preToolUse`, `permissionRequest`, `postToolUse`, `agentStop`.

- [ ] **Step 1: Write the failing tests**
  - `every declared listed flag and command is in surface.json`
  - `parseCopilotHelp reads the 1.0.124 help` (fixture `contract/fixtures/help-1.0.124.txt`) → contains `--session-id`, `--plugin-dir`, `--available-tools`; commands contain `plugin`; does not contain `-h` duplicates of `--help`
  - `a removed declared flag is reported as a break` (`diffCopilotSurface` of a surface without `--plugin-dir` → `{ broken: ['--plugin-dir'] }`)
  - `the argv the adapter builds uses only declared flags` (added in Task 4; leave a `it.todo` here)
- [ ] **Step 2: Run, expect FAIL**
- [ ] **Step 3: Implement**; generate `surface.json` with `npx vite-node scripts/provider-drift/copilot-drift.ts -- snapshot --bin $(which copilot)` (isolated `COPILOT_HOME`, `COPILOT_AUTO_UPDATE=false`).
- [ ] **Step 4: Run, expect PASS**
- [ ] **Step 5: Commit** `feat(T545 D1): Copilot contract and drift watcher slot`

### Task 3: The probed manifest and the adapter shell

**Files:**

- Create: `src/main/providers/copilot/{adapter.ts,probe.ts,paths.ts}`
- Modify: `src/main/adapter-registry.ts` (register the Copilot factory behind the flag)
- Test: `tests/copilot-adapter.test.ts`

**Interfaces:**

- Produces: `COPILOT_PROVIDER_ID = 'copilot'`, `COPILOT_MANIFEST_DEFAULTS`, `createCopilotAdapter(deps?: CopilotAdapterDeps): AgentAdapter & HookSource`, `copilotHome(): string` (`$COPILOT_HOME` or `~/.copilot`, path arithmetic only), `createCopilotProber(deps)` keyed `copilot` in `providerProbeStore`, `parseCopilotVersion(stdout): string | null` (`GitHub Copilot CLI 1.0.124.` → `1.0.124`).
- Manifest defaults: `mintsSessionId: true`, `resume: true`, `fork: false` (TUI only), `transcriptTruth: false`, `usage: 'none'`, `toolRestriction: 'allowlist'`, `toolRestrictionExact: true`, `toolCallGate: 'per-call'`, `instructionInjection: 'none'` and `mcpRegistration: 'none'` (D1 applies neither; a later unit flips them when it does, so the manifest never lies), `headless: false` (D6), `answersApprovals: true`, `externalSessions: 'all'`, `receivesMessages: false`, `subagents: 'none'`, `liveness.firstEventMs: 30_000` (replaced by Task 10's measurement), `launch: { models: 'free-text', effort: true, postures: ['ask', 'plan', 'bypass'] }`, `extensions: []`.

- [ ] **Step 1: Write the failing tests**
  - `probe with no CLI returns the defaults with cliVersion null and every gated capability off`
  - `probe of 1.0.124 is within the tested range`; `probe of 1.0.125 is outside it` (`withinTestedRange: false`)
  - `probe switches answersApprovals and toolCallGate off when --plugin-dir is gone from help`
  - `probe runs the help pages once per CLI version` (second call with the same version: zero `runHelp` calls)
  - `the adapter has no fork, answerApproval, applyToolPolicy, deliverMessage or runHeadless`
- [ ] **Step 2: Run, expect FAIL**
- [ ] **Step 3: Implement.** `launch`/`resume` throw `not implemented until PR 2` in this PR; `foldHook` returns `[]` until PR 3.
- [ ] **Step 4: Run, expect PASS**; also `tests/agent-adapter-seam.test.ts`
- [ ] **Step 5: CHANGELOG line** (folded into Task 1's entry), `/local-ci`, push, open PR 1 against `integration/T545-track-d`, `mission_link` it to stp-2, SendMessage "agnostic-work".

---

## PR 2 — Launch and resume

### Task 4: Process specs

**Files:**

- Modify: `src/main/providers/copilot/adapter.ts`
- Test: `tests/copilot-adapter.test.ts`, `tests/copilot-contract.test.ts` (resolve the `it.todo`)

**Interfaces:**

- Produces: `type CopilotSessionStart = { kind: 'new'; nativeId: string } | { kind: 'resume'; nativeId: string }`, `copilotLaunchArgs(start, req: LaunchRequest, hooks: { pluginDir: string } | null): string[]`. `ProcessSpec.env` = `{ COPILOT_AUTO_UPDATE: 'false' }` plus, when `hooks` is given, `HARNU_COPILOT_ENDPOINT: <endpoint file path>`; `secretEnv: []`.
- Argv: new → `['--session-id', id, '--no-auto-update', ...]`; resume → `['--resume', id, '--no-auto-update', ...]`; then `--plugin-dir <dir>` when hooks are on (PR 3), `--model`, `--reasoning-effort`, posture (`plan` → `--plan`, `bypass` → `--allow-all`, `ask` → nothing), then `extraArgs`.

- [ ] **Step 1: Write the failing tests**
  - `launch mints: args start with --session-id <id> and emit session.started then identity.bound`
  - `launch without a nativeId throws` (Copilot always gets a minted id: a reused one would resume)
  - `launch refuses a nativeId whose session-state folder exists` (`sessionStateExists` dep → true → throws `already exists`)
  - `resume passes --resume <id>`
  - `a non-uuid id throws`
  - `posture read-only, accept-edits and auto throw` (not in `launch.postures`)
  - `req.instructions, req.mcp and req.toolPolicy throw` (declared `none` in D1)
  - `spec.env holds COPILOT_AUTO_UPDATE=false and never a token`
  - contract: `the argv the adapter builds uses only declared flags`
- [ ] **Step 2: Run, expect FAIL**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run, expect PASS**
- [ ] **Step 5: Commit** `feat(T545 D1): Copilot launch and resume process specs`

### Task 5: The PTY host spawns a provider's spec

**Files:**

- Create: `src/main/agent-launch.ts` (provider-neutral: flag check, adapter call, `disableAllHooks` detection)
- Modify: `src/main/pty.ts` (`PtyCreateOptions.provider?: ProviderId`; an early branch before the `claude-*` path), `src/preload/index.ts` (pass `provider` through)
- Test: `tests/agent-launch.test.ts`

**Interfaces:**

- Consumes: `adapterFor`, `isClientEnabled`, `copilotLaunchArgs` via the adapter.
- Produces: `resolveAgentLaunch(opts: { provider: ProviderId; cwd: string; harnuSessionId: string; resumeNativeId?: string; model?: string; effort?: string; posture?: Posture }, deps): Promise<{ spec: ProcessSpec; nativeId: string; hooksDisabledByRepo: boolean }>`. Throws `CLIENT_DISABLED` when the flag is off, `UNKNOWN_PROVIDER` otherwise unknown. `repoDisablesHooks(cwd): Promise<boolean>` reads `.github/copilot/settings.json` and `.claude/settings.json` (async, tolerant, `disableAllHooks === true`).
- PTY record: spawned with `kind: 'shell'` semantics for fleet policy (never parked in D1), no `sessionKey`; it keeps `{ provider, harnuSessionId, nativeId }` so exit routes `session.ended` through the router (which releases the binding and cancels the session's approvals).

- [ ] **Step 1: Write the failing tests**
  - `flag off: resolveAgentLaunch throws CLIENT_DISABLED and calls no adapter`
  - `flag on: returns the adapter's spec and a minted uuid`
  - `resume passes the native id through`
  - `a repo with disableAllHooks true sets hooksDisabledByRepo and logs one warning naming the folder`
  - `the spawn env is the sanitized base merged with spec.env` (no `process.env` copied into the spec)
  - `the PTY's exit routes session.ended for copilot:<id>`
- [ ] **Step 2: Run, expect FAIL**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run, expect PASS**; full `npm run typecheck`
- [ ] **Step 5: Live check (no hooks yet):** isolated second instance with `HARNU_EXPERIMENTAL_CLIENTS=copilot` and `COPILOT_HOME=<scratch>`; `ptyCreate({ provider: 'copilot', cwd })` over CDP; Copilot's TUI starts; `<scratch>/session-state/<minted id>/` appears.
- [ ] **Step 6:** `docs/user/` (top-level `agent-launch.ts`): extend the Experimental clients section with "how a Copilot session starts and what it does not do yet". CHANGELOG line. `/local-ci`, push, PR 2 against `integration/T545-track-d`, `mission_link`, SendMessage.

---

## PR 3 — Hooks and approvals

### Task 6: Copilot's hook payloads in Harnu's words

**Files:**

- Create: `src/main/providers/copilot/hook-events.ts`
- Modify: `src/main/hook-source.ts` (add the optional normalizer and serializer to `HookSource`)
- Test: `tests/copilot-hook-events.test.ts`

**Interfaces:**

- Produces on `HookSource` (optional members, Claude keeps its bridge path): `normalizeHook?(event: string, body: Record<string, unknown>): NormalizedHook | null` and `serializeDecision?(gate: 'PreToolUse' | 'PermissionRequest', decision: HookDecision | null): string`.
- `NormalizedHook = { sessionId: string; event: string; gate?: 'PreToolUse' | 'PermissionRequest'; body: Record<string, unknown> }`, where `body` carries Claude's field names (`session_id`, `tool_name`, `tool_input`, `cwd`) so `parseHookRequest` and `parseApprovalBody` work unchanged.
- `normalizeMcpToolName(name: string): string` — `a/b` → `a-b`; anything else unchanged.
- Fold: `sessionStart` → `idle` (+ `session.started` is already emitted at launch), `userPromptSubmitted` → `working`, `preToolUse`/`postToolUse` → `working`, `permissionRequest` → `needs-input`, `agentStop` → `idle`, `sessionEnd` → `session.ended { reason: 'completed' }`; an unknown event → one `state.changed: 'unknown'`-free sign of life (no state move, tolerant reader).
- Serialize: `PreToolUse` deny → `{"permissionDecision":"deny","permissionDecisionReason":…}`, allow → `{"permissionDecision":"allow"}`; `PermissionRequest` allow/deny → `{"behavior":"allow"}` / `{"behavior":"deny","message":…}`; `null` → `{}` (Copilot's own prompt asks).

- [ ] **Step 1: Write the failing tests** (fixtures copied from A4's logged payloads, scrubbed)
  - `normalizes preToolUse: toolName, toolArgs object or JSON string, to tool_name and tool_input`
  - `normalizes permissionRequest: toolInput to tool_input, stub/stub_ping to stub-stub_ping`
  - `my-server/do_thing and my-server-do_thing normalize to the same name`
  - `a body without sessionId normalizes to null`
  - `the fold maps each event to its state` (table test over the seven events)
  - `serializes allow and deny for both gates in Copilot's shape`; `null serializes to {}`
- [ ] **Step 2: Run, expect FAIL**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run, expect PASS**
- [ ] **Step 5: Commit** `feat(T545 D1): Copilot hook normalizer, state fold and decision shape`

### Task 7: The constant hook script and the Harnu-owned plugin

**Files:**

- Create: `src/main/providers/copilot/hook-plugin.ts` (the plugin's files as data), `resources/copilot/harnu-hook.sh` (or the same text emitted by `hook-plugin.ts`; pick whichever `electron-builder` packages without a new `extraResources` rule)
- Create: `src/main/hook-endpoint-file.ts` (provider-neutral: write `{ port, token }` at `0600` when the bridge listens, remove it on close)
- Modify: `src/main/hook-bridge.ts` (call the endpoint writer; write the plugin only when `isClientEnabled('copilot')` via the registry)
- Test: `tests/copilot-hook-script.test.ts` (runs the real script with `bash` against a local test server), `tests/hook-endpoint-file.test.ts`

**Interfaces:**

- Produces: `writeHookEndpoint(dir, { port, token }): Promise<string>` (returns the path), `removeHookEndpointSync(path)`, `copilotPluginFiles(scriptPath): Record<string, string>` (`plugin.json`, `hooks/hooks.json`), `HOOK_CURL_MAX_TIME_S = 10`, `HOOK_TIMEOUT_SEC = 60`.
- `hooks.json`: every declared event, `type: 'command'`, `bash: "\"$COPILOT_HOOK_DIR/../harnu-hook.sh\" <event>"`, `timeoutSec: 60`.
- The script, in order: if `HARNU_COPILOT_ENDPOINT` is unset → `exit 0`, print nothing. Read port and token from the file; missing or malformed → `exit 2`. `curl -sS --fail --max-time 10 -X POST --data-binary @- http://127.0.0.1:$port/agent/copilot/$token/$event`; any curl failure → `exit 2`. Print the body; `exit 0`. Never echo the token.

- [ ] **Step 1: Write the failing tests**
  - `no HARNU_COPILOT_ENDPOINT: exits 0 with empty stdout, makes no request`
  - `endpoint file missing: exits non-zero`
  - `nothing listening on the port: exits non-zero within 11 s`
  - `a server that never answers: exits non-zero within 11 s` (the 60 s `timeoutSec` is never reached)
  - `a 403 or 404: exits non-zero`
  - `a 200 with a decision: prints it and exits 0`
  - `stdout and stderr never contain the token`
  - `the endpoint file is written 0600 and removed on close`
  - `hooks.json timeoutSec exceeds the curl max time by at least 30 s`
- [ ] **Step 2: Run, expect FAIL**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run, expect PASS**
- [ ] **Step 5: Commit** `feat(T545 D1): Harnu-owned Copilot plugin with a fail-closed hook`

### Task 8: The bridge's provider route

**Files:**

- Modify: `src/main/hook-bridge.ts` (route `POST /agent/<provider>/<token>/<event>`), `src/main/detect/task-state-hub.ts` (ingest with a provider; key Copilot state by address `copilot:<id>`)
- Test: `tests/hook-bridge-provider-route.test.ts`

**Interfaces:**

- Consumes: `normalizeHook`, `serializeDecision` (Task 6) through `adapterFor(provider)`; `isDispatchable`, `parseHookRequest`, `runResolvers` unchanged.
- Behaviour: same Host/Origin/token guards as `/hook`. Unknown or disabled provider → 404. A provider without `normalizeHook` → 404. Observation: `ingest({ … , provider })`. Dispatch: only for `gate` set; the request's `sessionId` is the address (`copilot:<uuid>`), so `cancelApprovalsFor(address)` on `session.ended` matches. Resolver error → `{}` for observation events, and **`{}` for a gate too** (Copilot's own prompt then asks: Harnu did not fail open into an allow). A 5xx is never sent: the script reads non-2xx as deny.

- [ ] **Step 1: Write the failing tests**
  - `flag off: /agent/copilot/... answers 404`
  - `bad token: 403`; `non-loopback Host: 403`
  - `sessionStart is ingested under copilot:<id> and answers {}`
  - `preToolUse with the responder off answers {}`
  - `preToolUse with the Inbox parking and the operator denying answers {"permissionDecision":"deny",…}`
  - `permissionRequest allowed answers {"behavior":"allow"}`
  - `the parked wire names copilot:<id> and the normalized tool name`
  - `session.ended for copilot:<id> cancels its parked approvals`
  - `the Claude /hook route is unchanged` (existing bridge tests stay green)
- [ ] **Step 2: Run, expect FAIL**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run, expect PASS**
- [ ] **Step 5: Commit** `feat(T545 D1): provider route on the hook bridge for Copilot`

### Task 9: Launch with the plugin

**Files:**

- Modify: `src/main/agent-launch.ts`, `src/main/providers/copilot/adapter.ts`
- Test: `tests/agent-launch.test.ts`

- [ ] **Step 1: Write the failing tests**
  - `with the bridge listening: argv has --plugin-dir <userData>/copilot/harnu-plugin and env HARNU_COPILOT_ENDPOINT`
  - `with the bridge not listening: the launch still starts, without the plugin, and logs that approvals stay in Copilot`
  - `the operator's own copilot is untouched: nothing under COPILOT_HOME or ~/.copilot is written` (fs spy over the launch)
- [ ] **Step 2–4:** fail, implement, pass
- [ ] **Step 5: Commit** `feat(T545 D1): Copilot launches carry Harnu's hook plugin`

### Task 10: End-to-end check, liveness measurement, docs

- [ ] **Step 1: Live check** in an isolated second instance (`--user-data-dir=<scratch>/harnu-verify`, `HARNU_EXPERIMENTAL_CLIENTS=copilot`, `COPILOT_HOME=<scratch>/copilot-home`, responder active and the folder's ramp on). Start a Copilot session over CDP; ask it to `touch a.txt`. Record:
  - the Inbox shows the approval with `bash`/`touch a.txt`; **Allow** → the file appears; a second call, **Deny** → Copilot prints the denial and the file does not appear;
  - an MCP call (the A4 stub server via `extraArgs: ['--additional-mcp-config', '@stub.json']`) shows `stub-stub_ping` in the Inbox for both events;
  - **bridge killed:** close the bridge (`closeHookBridge` over CDP), ask for another `touch`: Copilot denies it ("hook" failure), the file does not appear, within 11 s;
  - the task state moves working → needs-input → idle.
  - Screenshots and the console log saved under `<scratch>`; nothing under `~/.copilot` changed (file-by-file mtime check as A4 did).
- [ ] **Step 2: Liveness.** Ten cold launches, launch → first `sessionStart` hook; set `liveness.firstEventMs` to 3 × p99 rounded up to 5 s, floor 5 s, ceiling 60 s (ADR-0028 §5); note it is one machine, provisional until D8.

  **Outcome (2026-12-09, one machine, 1.0.124):** an interactive session, the way Harnu launches it, sends no hook and writes no `events.jsonl` until the operator's first prompt (the log lands ~250 ms and the first hook ~80 ms after Enter; the log is otherwise only flushed at exit). What it does at spawn, signed in or not, is claim `session-state/<id>/` with an `inuse.<pid>.lock`, which it drops at exit. So the adapter's first event is a boot signal: a new lock → `idle`. The hooks' own deadline counts from the first prompt, as ADR-0028 counts Antigravity's: once the log appears or grows while the lock is held, no hook within 5 s → `unknown`. Spawn → lock, ten launches each: signed in through Harnu's PTY, median 1.13 s, max 1.19 s; signed out under a pty, median 2.37 s, max 2.43 s. 3 × (2.43 s + the 250 ms poll) rounds up to 10 s, so `firstEventMs` is 10 s. The lock is undocumented, so the contract pins it (`COPILOT_SESSION_LOCK`) and the drift watcher checks it on every release. Checked live: idle past M shows nothing; a CLI that never starts shows "no signal"; `disableAllHooks` plus a prompt shows `unknown`; closing a session leaves nothing behind.

- [ ] **Step 3: Docs.** `docs/user/approval-inbox.md`: Copilot approvals, the deny-when-Harnu-is-down rule, `disableAllHooks`. CHANGELOG. `docs/harnu-features.md` only if an agent can now see a Copilot approval or state through a verb (`get_session` on `copilot:<id>`); bump if so.
- [ ] **Step 4:** `/local-ci`, push, PR 3 against `integration/T545-track-d`, `mission_link`, `mission_settle_ac` claims on `ac-1` and `ac-2` with the recorded evidence, SendMessage.

---

## PR 4 — Listing and identity

### Task 11: `listSessions` from `session-state`

**Files:**

- Create: `src/main/providers/copilot/session-store.ts`
- Modify: `src/main/providers/copilot/adapter.ts`
- Test: `tests/copilot-session-store.test.ts` (fixture tree under `tests/fixtures/copilot-home/`)

**Interfaces:**

- Produces: `readWorkspaceYaml(text: string): { id?: string; cwd?: string; name?: string; updatedAt?: number }` (top-level scalars only, tolerant: no YAML dependency), `listCopilotSessions(root: string, req: { cwd?: string; cursor?: string; limit?: number }): Promise<{ sessions: SessionSummary[]; cursor: string }>`.
- Source of truth per session folder: `workspace.yaml` for `id`, `cwd`, `name`; `events.jsonl`'s first line (`session.start`, `data.context.cwd`) when `workspace.yaml` is missing; `modifiedAt` = `events.jsonl` mtime; `resumable` = `events.jsonl` exists. Never derives state (§9). Sorted newest first; `cursor` is the last `modifiedAt:id` returned; `limit` default 200. Async I/O only; reads at most the first 4 KiB of `events.jsonl`.

- [ ] **Step 1: Write the failing tests**
  - `lists the fixture sessions newest first with cwd, title and modifiedAt`
  - `filters by cwd`
  - `pages with cursor and limit`
  - `a folder without workspace.yaml falls back to session.start`
  - `a folder with neither is skipped, not an error`
  - `a missing root returns an empty page` and `an unreadable root throws` (a caller must tell "none" from "could not look")
  - `a 50 MB events.jsonl costs one 4 KiB read` (read spy)
- [ ] **Step 2–4:** fail, implement, pass
- [ ] **Step 5: Commit** `feat(T545 D1): list Copilot sessions from session-state`

### Task 12: `sessionExists` and `release`

- [ ] **Step 1: Tests:** `sessionExists is true when session-state/<id>/events.jsonl exists, false when not, unknown when the root cannot be read`; `release does nothing and resolves`.
- [ ] **Step 2–4:** fail, implement, pass
- [ ] **Step 5:** CHANGELOG (internal; one line only if anything shows), `/local-ci`, push, PR 4 against `integration/T545-track-d`, `mission_link`, SendMessage.

## Out of scope (named so nobody builds it here)

Capability-driven hiding (D2), `provider` on `create_session` and dispatch (D3), the client picker and Settings → Clients (D4), settings parity (D5), the Scheduler and `observe` workers on Copilot (D6), messaging (D7), the reference-fleet measurement and lifting the flag (D8), Harnu's environment doc and MCP server inside a Copilot session (manifest says `none` until a later unit), fork (Copilot has no fork flag), usage and subagents.
