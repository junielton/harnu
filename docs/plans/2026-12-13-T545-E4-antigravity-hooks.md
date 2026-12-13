# T545 E4: Antigravity hooks, approvals and identity — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An Antigravity session Harnu launches sends its tool calls to the Approval Inbox through one env-gated `harnu` group in the global `hooks.json`. Allow and Deny are obeyed, a gated call is denied when Harnu cannot answer, the row binds to `antigravity:<conversationId>` from the first hook, and an `agy` Harnu did not start is untouched.

**Architecture:** Mirrors D1 PR 3 (Copilot) on the same hook bridge provider route. Three new pure-ish files under `src/main/providers/antigravity/`: the hook script text (`hook-script.ts`), the group writer and checker over `hooks.json` (`hook-file.ts`, through `jsonc-parser` span edits), and the translators (`hook-events.ts`: `normalizeHook`, fold, `serializeDecision`). `hook-launch.ts` puts them together for the adapter. Every function that touches `hooks.json` takes the file path as a parameter, so tests only ever use temp directories.

**Tech Stack:** TypeScript (Electron main), `jsonc-parser`, bash, vitest.

**Spec:** `docs/plans/2026-12-12-T545-E-antigravity-adapter.md` §E4 (on the plan branch), D-1, D-5, D-6, D-7, D-10; `docs/adr/0028-agent-adapter-seam.md`; E0 study and fixtures `tests/fixtures/antigravity/1.5.30/hooks/`.

## Global Constraints

- The flag is off by default. With it off, and with no marker saying Harnu wrote the group before, nothing reads or writes `~/.gemini`.
- `hooks.json` is touched only through `hook-file.ts`. Harnu edits only its `harnu` key, through `jsonc-parser` span edits; every other byte stays the same. It writes no `.backup` and no other file under `~/.gemini`. It refuses a file it cannot parse.
- The script **never exits non-zero**. A gate Harnu cannot answer prints `{"decision":"deny","reason":…}` and exits 0. Any other event that fails prints nothing and exits 0. Without both Harnu variables it prints `{}` and exits 0 at once.
- The script's curl stops after `HOOK_CURL_MAX_TIME_S` = 10 s for a gate and 2 s for an observation event. The group's `timeout` is 15 (seconds).
- The token never appears in argv, `ProcessSpec.env`, logs or script output. The endpoint file stays `0600` (the existing `hook-endpoint-file.ts`).
- Variables: `HARNU_ANTIGRAVITY_ROW` (E3, row id) and `HARNU_ANTIGRAVITY_ENDPOINT` (new, the endpoint file path).
- D-5 replies: Allow → `{"decision":"auto_approve"}`. Deny → `{"decision":"deny","reason":<reason or "Denied in Harnu">}`. No decision → `{}`.
- `toolCallGate` stays `'none'` (D-7) until the live check passes. `answersApprovals` turns on, gated on the group check.
- No test resolves the real home. No live `agy` run until the operator's yes arrives through agnostic-work.
- English only. CHANGELOG, `docs/user/`, and `docs/harnu-features.md` with a marker bump, all in this PR.

## Review Focus

1. **The `hooks.json` belongs to someone else**: other groups, comments, CRLF or a trailing comma must survive byte for byte when Harnu adds or removes its own group (Task 2).
2. **The operator switched Harnu's group off** (`"enabled": false`): Harnu must not switch it back on, and must report "approvals in the client" (Tasks 2, 4).
3. **A stdin that is empty or not JSON**, or a row id with odd characters: the script must still exit 0 and never build broken JSON or let shell code in (Task 1).
4. **`agy` sessions resumed in a folder with its own `.agents/hooks.json`** fire every event twice (E0, P-9). The second copy has no Harnu variable only if the operator's hook ran it. Harnu's own copy must stay idempotent per event (Task 3: the fold carries no state between events).
5. **The flag goes off while Harnu-launched sessions are running**: removing the group ungates them. Removal happens only when the operator saves the flag off, or at the next boot (Task 5).

---

### Task 1: The hook script

**Files:**

- Create: `src/main/providers/antigravity/hook-script.ts`
- Test: `tests/antigravity-hook-script.test.ts` (runs the real script with `bash` against a local `http` server, like `tests/copilot-hook-script.test.ts`)

**Interfaces:**

- Produces: `ANTIGRAVITY_HOOK_SCRIPT: string`, `ANTIGRAVITY_HOOK_EVENTS: readonly string[]` (from `ANTIGRAVITY_DECLARED_HOOK_EVENTS`), `ANTIGRAVITY_GATE_EVENTS = ['PreToolUse']`, `HOOK_CURL_MAX_TIME_S = 10`, `HOOK_OBSERVE_MAX_TIME_S = 2`, `HOOK_GROUP_TIMEOUT_S = 15`, `HARNU_ANTIGRAVITY_ENDPOINT_ENV = 'HARNU_ANTIGRAVITY_ENDPOINT'`, `writeAntigravityHookScript(dir: string): Promise<string>` (returns the script's path; idempotent; atomic rename, like `writeCopilotPlugin`).

- [ ] **Step 1: Write the failing tests.** Each test checks `code === 0`.
  - No `HARNU_ANTIGRAVITY_ROW` or no endpoint variable → stdout `{}` in under 500 ms, with no request to the server.
  - Server replies 200 `{"decision":"auto_approve"}` → the script prints exactly that. The request goes to `/agent/antigravity/<token>/PreToolUse` with body `{"harnuRow":"<row>","event":<stdin bytes>}`, and `JSON.parse` of the body round-trips the E0 `baseline.PreToolUse.json`.
  - PreToolUse with no endpoint file, a malformed file, a closed port, a 403, a 500, or a server that hangs → stdout parses to `{decision:'deny'}`, exit 0. The hang case finishes in under 11 s.
  - Stop under the same failures → empty stdout, exit 0. The hang case finishes in under 3 s.
  - An unknown event → `{}`, exit 0.
  - Empty stdin → the body's `event` is `null`.
  - A row id with `"` or `$(…)` in it → the script makes no request and fails as above (a deny for a gate). The id must match `[A-Za-z0-9-]+`.
  - The token never appears in stdout or stderr.
- [ ] **Step 2: Run** `npx vitest run tests/antigravity-hook-script.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the script, modelled on `COPILOT_HOOK_SCRIPT`. It reads all of stdin into a variable first (`body="$(cat)"`), so it never leaves a closed pipe. It builds the wrapped body with `printf '{"harnuRow":"%s","event":%s}'` after validating the row. The `fail` path prints the deny for a gate and exits 0, never 2.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 E4): Antigravity hook script answers deny by output, never by exit code`.

### Task 2: The `harnu` group in `hooks.json`

**Files:**

- Create: `src/main/providers/antigravity/hook-file.ts`
- Modify: `src/main/client-config-writer.ts`: `patchClientConfig` gains `opts.backup?: boolean` (default `true`, so D5 does not change). The hook file passes `false`.
- Test: `tests/antigravity-hook-file.test.ts` (`mkdtemp` only)

**Interfaces:**

- Consumes: `patchClientConfig`, `readClientConfig`; `ANTIGRAVITY_HOOK_EVENTS`, `HOOK_GROUP_TIMEOUT_S` (Task 1).
- Produces:
  - `HARNU_HOOK_GROUP = 'harnu'`
  - `harnuHookGroup(scriptPath: string): Record<string, unknown>`. The vendor's schema: `{ PreToolUse: [{ matcher: '*', hooks: [entry] }], PostToolUse: [same], SessionStart: [entry], PreInvocation: [entry], PostInvocation: [entry], Stop: [entry] }`, where `entry = { type: 'command', command: "bash '<script>' <Event>", timeout: 15 }`.
  - `type HookGroupState = 'installed' | 'missing' | 'disabled' | 'changed' | 'corrupt'`
  - `checkHarnuGroup(hooksFile: string, scriptPath: string): Promise<HookGroupState>`
  - `ensureHarnuGroup(hooksFile, scriptPath): Promise<HookGroupState>`. It writes when the group is missing or changed. It leaves a `disabled` group alone and does not touch a `corrupt` file. It returns the state after the call.
  - `removeHarnuGroup(hooksFile): Promise<'removed' | 'absent' | 'corrupt'>`

- [ ] **Step 1: Write the failing tests:**
  - A missing file is created as `{ "harnu": … }`, with no `.backup`.
  - A file holding another group, a `//` comment, CRLF and a trailing comma: after `ensure`, every byte outside the `harnu` value is unchanged (compare the text with the `harnu` span cut out), and after `remove` the file equals the original exactly.
  - A second `ensure` does not rewrite the file (same mtime and bytes).
  - A group with `"enabled": false` → `ensure` returns `'disabled'` and the bytes are unchanged.
  - Invalid JSON → `'corrupt'`, bytes unchanged, for both `ensure` and `remove`.
  - A hand-edited group → `check` returns `'changed'` and `ensure` restores it.
  - A script path with a space and a `'` is quoted correctly: running the group's command with `sh -c` runs the script.
- [ ] **Step 2: Run** `npx vitest run tests/antigravity-hook-file.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `check` compares the parsed group with `harnuHookGroup(scriptPath)`, ignoring an `enabled: true` key. Writes go through `patchClientConfig(path, ['harnu'], { set: { harnu: group } }, { backup: false })` (and `unset: ['harnu']` to remove).
- [ ] **Step 4: Run** the test and `npx vitest run tests/client-config-writer*.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 E4): write and check Harnu's own group in Antigravity's hooks.json`.

### Task 3: `normalizeHook`, the fold, `serializeDecision`

**Files:**

- Create: `src/main/providers/antigravity/hook-events.ts`
- Test: `tests/antigravity-hook-events.test.ts` (the E0 fixtures)

**Interfaces:**

- Produces:
  - `normalizeAntigravityHook(event: string, body: Record<string, unknown>): NormalizedHook | null`
  - `createAntigravityHookFold(): { fold(input: HookInput): AdapterEvent[]; forget(id: string): void }`
  - `serializeAntigravityDecision(gate, decision: HookDecision | null): string`
  - `STOP_NOT_IDLE_EVENT = 'StopNotIdle'`

- [ ] **Step 1: Write the failing tests:**
  - Wrapped `baseline.PreToolUse.json` with `harnuRow: 'row-1'` gives `sessionId` set to the conversationId, `harnuSessionId: 'row-1'`, `gate: 'PreToolUse'`, and `body` equal to `{ session_id: 'antigravity:16c5…', tool_name: 'run_command', tool_input: { CommandLine: 'touch done.txt', … }, cwd: '/tmp/agy-probe/ws/baseline' }`.
  - An unwrapped body (no `harnuRow`) normalizes the same way, with no `harnuSessionId`.
  - A missing or non-UUID `conversationId` → `null`. A non-string `harnuRow` is ignored.
  - `Stop` with `fullyIdle: true` keeps the event `Stop`. With `fullyIdle: false`, or with the field absent, the event becomes `StopNotIdle`.
  - Fold: `SessionStart`, `PreInvocation` and `PreToolUse` → `state.changed working`. `Stop` → `idle`. `PostToolUse`, `PostInvocation`, `StopNotIdle` and unknown events → `[]`.
  - Serialize:
    - Allow → `{"decision":"auto_approve"}`.
    - Deny with a reason → `{"decision":"deny","reason":"r"}`.
    - Deny without a reason → reason `"Denied in Harnu"`.
    - `null`, or any other decision → `{}`.
    - `by` never appears in the output.
- [ ] **Step 2: Run** `npx vitest run tests/antigravity-hook-events.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, modelled on `providers/copilot/hook-events.ts`. The fold sees only `HookInput`, so `fullyIdle` travels in the event name.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 E4): translate Antigravity hooks for the bridge and the fold`.

### Task 4: The adapter wires it: write at start, check at launch, gate in the manifest

**Files:**

- Create: `src/main/providers/antigravity/hook-launch.ts`
- Modify: `src/main/providers/antigravity/adapter.ts` (only `start`, `spec`, `probe`, and the new `HookSource` methods. E5 owns `listSessions`, `sessionExists`, `release` and the boot watch.)
- Modify: `src/main/providers/antigravity/contract/contract.ts` (the `usedBy` text only)
- Test: `tests/antigravity-adapter.test.ts` (extend), `tests/hook-bridge-provider-route.test.ts` (extend)

**Interfaces:**

- Consumes: Tasks 1 to 3; `currentHookEndpoint()`.
- Produces:
  - `AntigravityHookDeps { hooksFile: string; scriptDir: string; markerFile: string; endpoint: () => string | null }`, injected through `AntigravityAdapterDeps.hooks`. The defaults are `antigravityHooksFile()` and `<userData>/antigravity/…`.
  - `prepareAntigravityHooks(deps): Promise<HookGroupState>`: writes the script, runs `ensureHarnuGroup`, and writes the marker `{ hooksFile }` once the group is installed.
  - `antigravityHookEnv(deps): Promise<Record<string,string>>`: `{ HARNU_ANTIGRAVITY_ENDPOINT }` only when `checkHarnuGroup` is `'installed'` and the bridge listens; otherwise `{}`, with one log line.
- Manifest: `answersApprovals` defaults to `true`. `probe()` returns it as `false` when the last group state is not `'installed'`, so `capability-gates` reads "approvals in the client". `toolCallGate` stays `'none'`.

- [ ] **Step 1: Write the failing tests** (fake deps, temp dirs):
  - `start()` writes the group and the marker.
  - `launch()` with the group installed puts `HARNU_ANTIGRAVITY_ENDPOINT` in `spec.env`, and no token appears anywhere in the spec.
  - With the group `disabled`, `missing` or `corrupt`: no endpoint variable, `probe().answersApprovals === false`, and the launch still succeeds.
  - The adapter is a `HookSource` (`isHookSource`).
  - Bridge route: a PreToolUse body for `/agent/antigravity/<token>/PreToolUse` with a resolver that allows → 200 `{"decision":"auto_approve"}`. A resolver that denies → a `deny` with its reason. The first hook carrying `harnuRow` → the router emits `identity.bound { harnuSessionId: row, nativeId: conversationId }`.
- [ ] **Step 2: Run** `npx vitest run tests/antigravity-adapter.test.ts tests/hook-bridge-provider-route.test.ts tests/returned-id-binding.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** those tests plus `tests/agent-adapter-seam.test.ts` and `tests/capability-gates*.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 E4): Antigravity sessions Harnu launches ask the Approval Inbox`.

### Task 5: Remove the group when the flag goes off

**Files:**

- Modify: `src/main/adapter-registry.ts`. `Factory` gains `onDisabled?: () => Promise<void>`. Add `export function clientDisabled(id): Promise<void>` and `cleanupDisabledClients(): Promise<void>`, both provider-neutral.
- Modify: `src/main/clients-ipc.ts` (call `clientDisabled` for each id the saved list drops) and the boot path after `loadExperimentalClients` (call `cleanupDisabledClients`).
- Antigravity `onDisabled`: read the marker. When there is none, return without touching `~/.gemini`. Otherwise run `removeHarnuGroup(marker.hooksFile)`, then delete the marker.
- Test: `tests/antigravity-hook-removal.test.ts`. With the flag off and no marker, no file is touched (a spy on the fs deps). With a marker, the group is removed and the bytes equal the original. A `corrupt` file keeps the marker and is left alone.

Steps as above (test → fail → implement → pass → commit `feat(T545 E4): turning Antigravity off removes Harnu's hook group`).

### Task 6: Docs, local CI, draft PR, live-check script

- [ ] Update `CHANGELOG.md` (Added, 2026-12-13).
- [ ] Update `docs/user/approval-inbox.md`: Antigravity approvals; a deny when Harnu cannot answer; Allow is `auto_approve` and overrides Antigravity's own `ask` rules; the global file Harnu edits and when.
- [ ] Update `docs/user/settings.md` (the flag writes and removes the group).
- [ ] Update `docs/harnu-features.md`: `antigravity:<id>` rows and their approvals, with a marker bump.
- [ ] Add the live-check script to `docs/dev/live-check-T545-E4-antigravity.md`.
- [ ] `/local-ci` against `origin/integration/T545-track-d`; rebase if behind.
- [ ] Open a draft PR with base `integration/T545-track-d`.
- [ ] `mission_log` the progress and send agnostic-work the PR link and the live-check script. Then wait for the operator's yes.

## Not in E4 (named)

- `force_ask` for a PreToolUse body Harnu cannot read, and the drift notice: E6 (release cadence, layer 3). Until then such a body is answered `{}`, so `agy`'s own rules apply.
- The Settings → Clients copy that names the file and shows a `corrupt` state: E7, which adds Antigravity to that screen. E4 exposes the state through `HookGroupState` and the manifest.
- `toolCallGate: 'per-call'` (Sentinel): a follow-up commit after the live check passes (D-7).
- The plugin route of D-1: only if the live check shows plugin hooks behave the same. Otherwise the `harnu` group, as answered.
