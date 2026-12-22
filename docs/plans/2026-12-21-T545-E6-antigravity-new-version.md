# T545 E6: Antigravity survives a new version — Implementation Plan

> **Status:** approved by the operator, 2026-12-21.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When `agy` replaces itself with a version Harnu has not tested, Harnu notices at the next launch and says so ("Installed · 1.6.1, tested up to 1.5.30"). It never allows a tool call whose hook body it cannot read: that call goes back to Antigravity's own prompt (`force_ask`), the client reads "approvals in the client" until a body parses again, and the first such body of a version raises one Activity notice. The hook group stays in place and the config tab goes read-only. Every Harnu launch is standalone (`--no-server`). A signed-in re-check of the behaviour pins on 1.6.1 raises the tested range if they hold.

**Architecture:** Runtime half of the main plan's "Release cadence" (layers 1 to 3, and the changelog part of 6). Most of the work is in `src/main/providers/antigravity/`: the probe gains a detailed result, the hook reader gains pinned shapes, and the adapter tracks an "unreadable" state. The host side stays provider-neutral. `HookSource` gains an optional reply for a body the adapter cannot read. `AdapterContext` gains `manifestChanged` and `notice`, which the router wires to the registry and to the existing `notify.push` path. The renderer reads the version through `ClientInfo.manifest`, which it already receives.

**Tech Stack:** TypeScript (Electron main, Vue 3 renderer), bash, vitest.

**Spec:** `docs/plans/2026-12-12-T545-E-antigravity-adapter.md`: "Release cadence", D-8, D-10, §E6. Also `docs/adr/0028-agent-adapter-seam.md` §9–§10 and `docs/studies/T545-E0-antigravity-probes.md`.

## Decisions recorded for this unit

Asked one at a time on 2026-12-21. The answers are the operator's.

| #    | Question                                                                                                                                                                                  | Answer                                                                                                                                                                                                                                                                                                                               |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| E6-1 | The operator's `agy` updated itself to **1.6.1** (2026-12-21 09:25), a minor version past the tested 1.5.30. Re-check the pins?                                                           | **Yes, in E6.** Task 7 re-checks the eight behaviour pins on 1.6.1 with the operator's signed-in `agy`, only with their yes for that run (D-10). If every pin holds, `max` becomes `1.6.1` and the snapshot and fixtures move to 1.6.1. If one fails, the range stays at 1.5.30 and the failure is recorded.                         |
| E6-2 | 1.6.0 added a shared local CLI server (`Shared Server` = off / attach / auto-start; `--server`, `--no-server`). A session that runs inside that server might lose Harnu's hook variables. | **Pass `--no-server`.** It is declared in the contract, and every Harnu launch and resume passes it while the installed help lists it. A help that no longer lists it drops the argument, never the launch. Task 7's signed-in run also checks that, with `Shared Server` set to `auto-start`, a Harnu launch still binds and gates. |

## Evidence gathered for this plan (signed out, scratch HOME, 2026-12-21)

The real `~/.gemini` was not touched. Afterwards `find ~/.gemini -newer <start stamp>` printed nothing, and the binary's sha256 was unchanged (`dac8e754…`).

- `agy --version` → `1.6.1`. The help pages differ from the `1.5.30` fixtures. Top level gains `--hub`, `--hub-port`, `--no-server`, `--server`, and the subcommands `agentview` and `server`. Nothing declared is gone. `conversations list --help`, `mcp add --help` and `plugin validate --help` print the top-level help, both on 1.6.1 and in the committed 1.5.30 fixtures, so they are not evidence of a change.
- Changelog 1.5.31 → 1.6.1 (`agy changelog`), entries that touch Harnu's contract:
  - 1.6.1 runs Agent Plugins 1.1.0 `hooks.json` files: `SessionStart`, `PreToolUse`, `PostToolUse`, `Stop`, `UserPromptSubmit`.
  - 1.5.32 fixed `-i/--prompt-interactive` sending its prompt before trust and resume finish.
  - 1.5.32 stopped startup rewriting a valid `settings.json`.
  - 1.5.31 changed a model family's default effort.
  - 1.6.0 added the shared server (above).
  - No entry changes the `PreToolUse` decision table.
- The hooks doc the CLI ships (strings of the 1.6.1 binary) still documents `decision`: `allow` (default), `deny`, `ask`, `force_ask`. `auto_approve` is no longer documented there. It is still parsed: a 1.6.x changelog fix names "a `PreToolUse` hook returning `auto_approve`". Pin `reply-table` is re-checked in Task 7.
- `SessionStart` output: `{"injectSteps":[{"systemMessage":{"systemMessage":"…"}}]}` (E8 uses this).

## Global Constraints

- Branch `feat/T545-E6-antigravity-new-version`, cut from `origin/integration/T545-track-d`, PR base `integration/T545-track-d`. Rebase, never merge. Never merge the PR.
- With the flag off, nothing changes. The new host hooks (`manifestChanged`, `notice`, `unreadableReply`) are optional and do nothing for Claude and Copilot.
- No provider literal outside `src/main/providers/` (`tests/agent-adapter-seam.test.ts`). No `child_process` in an adapter. No synchronous I/O after boot.
- **Never an allow Harnu did not decide.** A `PreToolUse` body that fails its pinned shape gets `{"decision":"force_ask"}` (the vendor's "always prompt the user") and never reaches `askOperator`.
- The hook script's gate branch accepts exactly one more body, `{"decision":"force_ask"}`. Any other new body still fails closed (deny).
- No test reads or writes the real `~/.gemini`. The only run that touches it is Task 7, and only with the operator's explicit yes for that run (D-10).
- English only. `CHANGELOG.md`, `docs/user/`, and `docs/harnu-features.md` with a marker bump, all in this PR. Every new UI string goes in `en.json` and `pt-BR.json` together.

## Review Focus

1. **A body that parses as JSON but whose `toolCall` is a string, or whose `args` is an array.** It must be refused like a missing field, never half-read into an Inbox row (Task 2).
2. **The first readable `PreToolUse` after an unreadable one.** The registry's cached manifest must already read `answersApprovals: true` when `askOperator` checks it, or that call silently falls to `{}`. The fix is the synchronous `manifestChanged` (Task 3).
3. **Many unreadable bodies in a burst, from one version.** Exactly one Activity notice, also across a restart (the version list is persisted), and no write per body (Task 4).
4. **A body Harnu cannot attribute** (no `conversationId`, no `harnuRow`, no `cwd`). It still gets `force_ask` for a gate, and the notice either finds a folder or waits for the next body. It never posts with an empty folder (Task 4).
5. **`--no-server` on a 1.5.30 `agy`**, whose help does not list it. The flag must not be passed, and the launch must still succeed (Task 1).

---

### Task 1: `--no-server`, and the probe's detailed result

**Files:**

- Modify: `src/main/providers/antigravity/contract/contract.ts`. Add to `ANTIGRAVITY_DECLARED_FLAGS`: `{ flag: '--no-server', usedBy: \`${LAUNCH}: every Harnu launch and resume runs standalone, never inside a shared CLI server (plan E6-2)\` }`. No gate: a missing flag only stops it being passed.
- Modify: `src/main/providers/antigravity/probe.ts`. Add `probeDetailed(defaults): Promise<{ manifest: CapabilityManifest; missing: readonly string[] | null }>`. `missing` holds the names of the declared items the installed help lacks, or null when the probe failed. `probe(defaults)` becomes `(await probeDetailed(defaults)).manifest`. Same caching: no extra process.
- Modify: `src/main/providers/antigravity/launch-args.ts`. `antigravityLaunchArgs(start, req, opts: { standalone: boolean } = { standalone: false })`. When `opts.standalone`, push `--no-server` **first** (before `--conversation`).
- Modify: `src/main/providers/antigravity/adapter.ts`. `spec()` calls `prober.probeDetailed`. It passes `standalone: missing !== null && !missing.includes('--no-server')`.
- Test: `tests/antigravity-launch-args.test.ts`, `tests/antigravity-probe.test.ts`, `tests/antigravity-adapter.test.ts`, `tests/antigravity-contract.test.ts`.

**Interfaces:**

- Produces: `AntigravityProber.probeDetailed(defaults: ManifestDefaults): Promise<{ manifest: CapabilityManifest; missing: readonly string[] | null }>`, and `antigravityLaunchArgs(start, req, opts?: { standalone: boolean })`.

- [ ] **Step 1: Write the failing tests.**
  - `launch-args`: `antigravityLaunchArgs({kind:'new'}, {harnuSessionId:'r', cwd:'/w', model:'m'}, {standalone:true})` equals `['--no-server','--model=m']`. The resume form starts `['--no-server','--conversation=<uuid>']`. Without `opts` there is no `--no-server`.
  - `probe`: with a help text that lists `--no-server`, `probeDetailed(...).missing` is `[]`. With the 1.5.30 help fixture, `missing` equals `['--no-server']` and the manifest is unchanged (no gate turned off). A failed `readVersion` gives `missing: null`.
  - `adapter`: a launch whose prober help lists `--no-server` puts `--no-server` in `spec.args[0]`. A prober using the 1.5.30 help puts no `--no-server` and still returns a spec.
  - `contract`: every flag `antigravityLaunchArgs` can emit is declared. Extend the existing table with `--no-server`.
- [ ] **Step 2: Run** `npx vitest run tests/antigravity-launch-args.test.ts tests/antigravity-probe.test.ts tests/antigravity-adapter.test.ts tests/antigravity-contract.test.ts`. Expected: FAIL (no `probeDetailed`, no `standalone` option).
- [ ] **Step 3: Implement** as described under Files. `contractFingerprint()` changes because a flag was added, so every machine re-probes once. That is intended.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 E6): Harnu's Antigravity launches run standalone with --no-server`.

### Task 2: Pinned hook shapes, and `force_ask` for a gate Harnu cannot read

**Files:**

- Modify: `src/main/providers/antigravity/hook-events.ts`
- Modify: `src/main/hook-source.ts`. `HookSource` gains `unreadableReply?(event: string): string | null`.
- Modify: `src/main/hook-bridge.ts`. In `handleAgentHook`, `if (!handled) return respond(200, hooks.unreadableReply?.(event) ?? '{}')`. `agentHooksFor` and the `hooks` argument type now include `unreadableReply`, which stays optional.
- Modify: `src/main/providers/antigravity/hook-script.ts`. The gate branch's `case "$out" in` gains `'{"decision":"force_ask"}'` beside `'{}'|'{"decision":"auto_approve"}'`.
- Test: `tests/antigravity-hook-events.test.ts`, `tests/hook-bridge-provider-route.test.ts`, `tests/antigravity-hook-script.test.ts`.

**Interfaces:**

- Produces:
  - `ANTIGRAVITY_FORCE_ASK = '{"decision":"force_ask"}'`.
  - `checkAntigravityShape(event: string, ev: Record<string, unknown>): string | null` returns the path of the first field that fails, or null.
  - `antigravityUnreadableReply(event: string): string | null` returns `ANTIGRAVITY_FORCE_ASK` for `PreToolUse` and null otherwise.
  - `normalizeAntigravityHook` returns null whenever `checkAntigravityShape` fails.
- The pinned shapes (from the E0 fixtures in `tests/fixtures/antigravity/1.5.30/hooks/`):

  | Event                                             | Required                                                                                              |
  | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
  | every event                                       | `conversationId`: a UUID string                                                                       |
  | `PreToolUse`                                      | `toolCall`: an object; `toolCall.name`: a non-empty string; `toolCall.args`: an object (not an array) |
  | `PostToolUse`                                     | `toolCall`: an object; `toolCall.name`: a non-empty string                                            |
  | `Stop`                                            | `fullyIdle`: a boolean                                                                                |
  | `SessionStart`, `PreInvocation`, `PostInvocation` | nothing beyond `conversationId`                                                                       |

  An event name outside the declared six passes no shape check. Leave it as today: normalized, and it folds to nothing.

- [ ] **Step 1: Write the failing tests.**
  - `hook-events`: for each E0 fixture body (`baseline.*.json`), `checkAntigravityShape` is null.
  - `checkAntigravityShape('PreToolUse', …)` returns `'toolCall'` (missing), `'toolCall'` (a string), `'toolCall.name'` (missing or `''`), and `'toolCall.args'` (missing, or `[]`). `('Stop', {conversationId:U})` returns `'fullyIdle'`. `('PreToolUse', {conversationId:'x', …})` returns `'conversationId'`.
  - `normalizeAntigravityHook` returns null for each of those.
  - `antigravityUnreadableReply('PreToolUse')` equals `'{"decision":"force_ask"}'`. `antigravityUnreadableReply('Stop')` is null.
  - `hook-bridge-provider-route`: a fake provider whose `normalizeHook` returns null and whose `unreadableReply` returns `'{"decision":"force_ask"}'`. A POST to `/agent/<p>/<token>/PreToolUse` answers 200 with that body, `askOperator` is never called (a spy), and no bridge event is emitted. With no `unreadableReply` the answer stays `{}` (Claude and Copilot do not change).
  - `hook-script`: a server answering `{"decision":"force_ask"}` with the right proof header. The script prints exactly that and exits 0. A server answering `{"decision":"ask"}` gets the deny (the allow-list is exact).
- [ ] **Step 2: Run** `npx vitest run tests/antigravity-hook-events.test.ts tests/hook-bridge-provider-route.test.ts tests/antigravity-hook-script.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** In `normalizeAntigravityHook`, call `checkAntigravityShape(event, ev)` right after the `ev` object is found, and return null on a failure. The adapter (Task 3) wires `unreadableReply: antigravityUnreadableReply`.
- [ ] **Step 4: Run** the same command, plus `tests/copilot-hook-events.test.ts tests/agent-adapter-seam.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 E6): a hook body Harnu cannot read is asked in Antigravity, never allowed`.

### Task 3: "Approvals in the client" while bodies are unreadable, and a version change reaches the registry

**Files:**

- Modify: `src/shared/agent-adapter.ts`. `AdapterContext` gains:
  - `manifestChanged?(manifest: CapabilityManifest): void`: the adapter's manifest is now this. The host records it synchronously.
  - `notice?(n: AdapterNotice): void`: used in Task 4. Declare the type here:
    `export interface AdapterNotice { folderPath: string; title: string; description: string; kind: 'warning'; sessionId?: string; titleKey?: string; descriptionKey?: string; params?: Record<string, string | number> }`.
- Modify: `src/main/adapter-registry.ts`. Add `export function recordManifest(provider: ProviderId, manifest: CapabilityManifest): void`: the body of `probeManifest` after the `await` (set `probed`, notify on a change). `probeManifest` calls it.
- Modify: `src/main/adapter-router.ts` (`startAdapterRouter`). Add `manifestChanged: (m) => recordManifest(provider, m)` to each adapter's context.
- Modify: `src/main/providers/antigravity/adapter.ts`:
  - Keep `lastManifest: CapabilityManifest | null`, set by `manifest()` and `spec()`.
  - Keep `unreadableGate = false`.
  - `overrides(m)` applies, in order: the group-not-installed override (existing), then `unreadableGate ? { answersApprovals: false, toolCallGate: 'none' }`.
  - `spec()` calls `ctx?.manifestChanged?.(overrides(m))` after its probe. A binary replaced in place therefore shows its new version in Settings → Clients at the next launch.
  - `normalizeHook` becomes a wrapper around `normalizeAntigravityHook`. On a `PreToolUse` that returns null, if `!unreadableGate`, it sets the flag and calls `manifestChanged(overrides(lastManifest))`. On a `PreToolUse` that parses, if `unreadableGate`, it clears the flag and calls the same. A null `lastManifest` skips the call.
  - Add `unreadableReply: antigravityUnreadableReply`.
- Test: `tests/antigravity-adapter.test.ts`, `tests/adapter-registry-experimental.test.ts`, `tests/adapter-router.test.ts`.

**Interfaces:**

- Consumes: Task 2's `antigravityUnreadableReply`, `normalizeAntigravityHook`.
- Produces: `recordManifest(provider, manifest)`, `AdapterContext.manifestChanged`, `AdapterContext.notice`, `AdapterNotice`.

- [ ] **Step 1: Write the failing tests.**
  - `adapter`, with a fake ctx that records `manifestChanged` calls and the group installed:
    - After one `launch`, the last recorded manifest has `cliVersion` equal to the fake prober's version.
    - The stamp then changes (the fake `stamp` returns a new value and `readVersion` returns `1.6.1`). The next `launch` records `cliVersion: '1.6.1'` and `withinTestedRange: false`.
  - `adapter`: `normalizeHook('PreToolUse', {harnuRow:'r', event:{conversationId:U, toolCall:'x'}})` returns null, and the recorded manifest reads `answersApprovals: false, toolCallGate: 'none'`. A second unreadable body records nothing new (still one call). A readable `PreToolUse` then records `answersApprovals: true, toolCallGate: 'per-call'`. A readable or unreadable `Stop` never changes the gate.
  - `adapter`: `unreadableReply('PreToolUse')` equals `'{"decision":"force_ask"}'`.
  - `adapter-registry`: after `recordManifest('copilot', m)` with the flag on, `clientInfos()` returns `m` for Copilot, synchronously, and the change listener is called once. The same manifest again calls no listener.
  - `adapter-router`: the context given to a fake adapter's `start` has a `manifestChanged` that reaches `recordManifest`.
- [ ] **Step 2: Run** `npx vitest run tests/antigravity-adapter.test.ts tests/adapter-registry-experimental.test.ts tests/adapter-router.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** as described under Files.
- [ ] **Step 4: Run** the same command, plus `tests/capability-gates*.test.ts tests/provider-approvals*.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 E6): unreadable Antigravity approvals go back to the client until a body parses`.

### Task 4: One Activity notice per version

> Changed by the verification of E6 (2026-12-21): the version is the sending session's (an unknown one is named as unknown), and the copy no longer says approvals moved.

**Files:**

- Modify: `src/main/providers/antigravity/adapter.ts`. On an unreadable body (any event, not only `PreToolUse`), call `noteUnreadable(event, body)`:
  - The version is the one the row `harnuRow` names was launched with. Unknown: the notice says so, is deduped for this run only, and is not persisted.
  - The version is already in `noticedVersions`: return.
  - The folder is the body's `event.cwd` (a non-empty string), else the cwd of the row `harnuRow` names (`rows`), else the cwd of the most recently remembered row. None: return, without marking the version.
  - `sessionId` is the row id when `harnuRow` named a remembered row.
  - Call `ctx.notice({ folderPath, title, description, kind: 'warning', titleKey: 'clients.notice.unreadableHookTitle', descriptionKey: 'clients.notice.unreadableHookDescription', params: { client: 'Antigravity CLI', version, tested } })`, where `title` and `description` are the English strings below. With no version, `titleKey` is `clients.notice.unreadableHookTitleUnknown` and `params` has no `version`.
  - Add the version to `noticedVersions`, and persist it when `deps.hooks` is set: `<scriptDir>/noticed-versions.json`, `{"versions":[…]}`, the newest 20, written with tmp + rename, mode `0600`. Read it once, lazily, at the first unreadable body.
  - Log each unreadable body as one counted line, never with the body: `[antigravity] unreadable <event> hook from <version> (<count> so far): <failing field>`.
- Modify: `src/main/adapter-router.ts`. `startAdapterRouter`'s `host` gains `notice?(provider: ProviderId, n: AdapterNotice): void`, and the context's `notice` forwards to it.
- Modify: `src/main/adapter-router-ipc.ts`. Pass `notice: (_p, n) => adapterNoticeSink?.(n)`, and add `export function setAdapterNoticeSink(fn: ((n: AdapterNotice) => unknown) | null): void`.
- Modify: `src/main/index.ts`. `setAdapterNoticeSink((n) => cmdBridge.bridge.dispatch('notify.push', n))`, next to `setReviewMoveNotifier`.
- Modify: `src/renderer/src/stores/command-router.ts`. Widen `NOTICE_KEY_PATTERN` to `/^(scheduler|clients)\.notice\.[A-Za-z]+$/`.
- Modify: `src/renderer/src/i18n/en.json` and `pt-BR.json`, under `clients.notice` (en below; pt-BR: translate each English string into `pt-BR.json` under the same key, using the words the existing `pt-BR.json` already uses for the same terms (CLAUDE.md, i18n).):
  - `unreadableHookTitle`: en `Harnu could not read a hook from {client} {version}`
  - `unreadableHookTitleUnknown`: en `Harnu could not read a hook from {client}, version unknown`
  - `unreadableHookDescription`: en `Harnu was tested up to {tested}. Any tool call Harnu cannot read is asked in {client} itself.`
- Test: `tests/antigravity-adapter.test.ts`; create `tests/command-router-notice-keys.test.ts` (no test covers `noticeI18nOf` today; export it from `command-router.ts` for the test).

- [ ] **Step 1: Write the failing tests** (fake ctx, temp `scriptDir`):
  - 50 unreadable bodies from version `1.6.1` make exactly one `ctx.notice` call. Its `folderPath` is the body's `cwd`, its `params.version` is `'1.6.1'`, and its `kind` is `'warning'`.
  - A new adapter on the same `scriptDir` (a restart) makes no notice for `1.6.1`. After the version changes to `1.6.2`, it makes one.
  - A body with no `cwd` and an unknown `harnuRow` uses the latest remembered row's cwd. With no row at all there is no notice, and a later body with a `cwd` sends one.
  - `noticed-versions.json` keeps the newest 20 and has mode `0600`.
  - The log line never contains the body's text (pass a body containing a marker string and assert it is absent).
  - `noticeI18nOf({titleKey:'clients.notice.unreadableHookTitle', …})` keeps the key. `'clients.other.x'` is still dropped.
- [ ] **Step 2: Run** `npx vitest run tests/antigravity-adapter.test.ts` and the notice-key test. Expected: FAIL.
- [ ] **Step 3: Implement** as described under Files.
- [ ] **Step 4: Run** those tests, plus `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 E6): one Activity notice when an Antigravity version sends hooks Harnu cannot read`.

### Task 5: "Tested up to" in Settings → Clients and on the session's hover

**Files:**

- Modify: `design.md` §6 Settings dialog → Clients, the row's detail line. Add that an installed client outside its tested range shows `Installed · {version}, tested up to {max}` in `text-warning`. Do this first, in the same commit. No new token: the `text-warning` class already exists.
- Modify: `src/renderer/src/components/ClientsPane.vue`. In `detail(c)`, when `c.manifest && c.cliVersion && !c.manifest.withinTestedRange && c.manifest.testedRange.max`, return `t('clients.pane.versionUntested', { version: c.cliVersion, max: c.manifest.testedRange.max })`. The `SettingHint` gets `class="text-warning"` in that case (`data-test="version-untested"`).
- Modify: `src/renderer/src/lib/session-limits.ts`. Add `export function untestedVersionLine(info: Pick<ClientInfo, 'displayName' | 'cliVersion' | 'manifest'> | undefined, t: (key: string, p?: Record<string, unknown>) => string): string | null`, which returns the line under the same condition and null otherwise.
- Modify: `src/renderer/src/components/SessionPreview.vue`. Under the limits line, render `untestedVersionLine(clients.infoFor(session.provider), t)` when it is not null, as a `text-text-3` line of the same size.
- i18n (en below; pt-BR: translate each English string into `pt-BR.json` under the same key, using the words the existing `pt-BR.json` already uses for the same terms (CLAUDE.md, i18n).):
  - `clients.pane.versionUntested`: en `Installed · {version}, tested up to {max}`
  - `sessionLimits.untested`: en `{client} {version}, tested up to {max}`
- Test: create `tests/session-limits.test.ts`; extend the existing `tests/clients-pane.test.ts` (mount it as that file already does).

- [ ] **Step 1: Write the failing tests.**
  - `untestedVersionLine` returns `'Antigravity CLI 1.6.1, tested up to 1.5.30'` (with a `t` that interpolates the English strings) for `withinTestedRange: false`. It returns null for `true`, for `cliVersion: null`, and for `manifest: null`.
  - `ClientsPane`: a client with `cliVersion: '1.6.1'` and a manifest out of range renders `[data-test="version-untested"]` with `Installed · 1.6.1, tested up to 1.5.30`. An in-range client renders `Installed · 1.5.30` with no warning class.
- [ ] **Step 2: Run** those tests. Expected: FAIL.
- [ ] **Step 3: Implement** as described under Files.
- [ ] **Step 4: Run** those tests, plus `npm run typecheck:web` and `npx vitest run tests/i18n-parity*.test.ts tests/icon-button-labels.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 E6): Settings and the session hover say which version a client was tested up to`.

### Task 6: Out of range keeps the hook group and makes the config tab read-only; changelog excerpt in the drift report

**Files:**

- Test only, for the first half (characterization): `tests/antigravity-adapter.test.ts` and `tests/claude-settings-ipc.test.ts` (or the file that tests `configReadOnly`).
- Create: `src/main/providers/antigravity/contract/changelog.ts` with `changelogSince(changelog: string, from: string, terms: readonly string[]): Array<{ version: string; lines: string[] }>`.
  - The changelog is `agy changelog`'s text: `x.y.z:` headers at column 0, `· ` bullets under each.
  - Keep each version strictly newer than `from` (`compareAntigravityVersions`).
  - Within it, keep the bullets that contain a term, case-insensitively.
- Modify: `scripts/provider-drift/antigravity-drift.ts` (`runCheck`). After `summary.md` is written, append `## Release notes since {snapshot.version} that may change Harnu's contract`, then one `### {version}` per kept version and its bullets, each cut to 400 characters with `…`. Append nothing when the list is empty. The terms are `hook`, `permission`, `settings.json`, `--settings`, `decision`, and every declared flag (`ANTIGRAVITY_DECLARED_FLAGS.map(f => f.flag)`).
- Create: `tests/fixtures/antigravity/changelog-1.6.1-excerpt.txt`. Take the 1.6.1, 1.6.0, 1.5.32, 1.5.31 and 1.5.30 sections of `agy changelog` on 1.6.1, captured signed out with a scratch `HOME`. The vendor changelog is public text, so no scrub is needed.
- Test: `tests/antigravity-changelog.test.ts`, `tests/antigravity-drift-script.test.ts`.

- [ ] **Step 1: Write the failing tests.**
  - `adapter`: with a prober whose version is `1.6.1` and the range `1.5.30–1.5.30`, `start()` still writes the group (the temp `hooks.json` holds the `harnu` key), and `launch()` still sets `HARNU_ANTIGRAVITY_ENDPOINT`.
  - `configReadOnly({ enabled: true, manifest: { …, withinTestedRange: false } })` is true.
  - `changelogSince(fixture, '1.5.30', ['hook'])` returns versions `['1.6.1', '1.6.0', '1.5.32', '1.5.31']` in that order, only bullets that mention "hook", and nothing from 1.5.30. `changelogSince(fixture, '1.6.1', ['hook'])` is `[]`. An empty changelog gives `[]`.
  - The drift script test: with a fake binary whose changelog is the fixture, `summary.md` contains `## Release notes since 1.5.30` and the 1.6.1 Agent Plugins bullet.
- [ ] **Step 2: Run** `npx vitest run tests/antigravity-changelog.test.ts tests/antigravity-drift-script.test.ts tests/antigravity-adapter.test.ts`. Expected: the changelog tests FAIL. The characterization tests should already PASS; if one fails, stop and report it: it is a bug against D-8, not something to fix silently.
- [ ] **Step 3: Implement** `changelog.ts` and the summary append.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 E6): the Antigravity drift report quotes the release notes that may change the contract`.

### Task 7: Signed-in re-check of the behaviour pins on 1.6.1 (operator's yes required)

**Needs the operator's explicit yes for this run (D-10).** It runs against their real, signed-in `agy` and touches `~/.gemini`. Do not start it on the strength of the plan's approval. Ask in the session, naming the files it writes and how they are restored, and wait for the yes.

**Files:**

- Create: `docs/dev/live-check-T545-E6-antigravity.md`, the runbook below, written out in full like `docs/dev/live-check-T545-E4-antigravity.md`. It needs the same "What it writes, and how it is undone" table and the same "Processes" table.
- Create, after the run: `docs/studies/T545-E6-antigravity-1.6.1-pins.md`. It holds one row per pin (pass or fail, with the evidence), the shared-server result, the version before and after, and the sha256 checks.
- If every pin passes:
  - Modify `ANTIGRAVITY_TESTED_RANGE` to `{ min: '1.5.30', max: '1.6.1' }` and `ANTIGRAVITY_TESTED_VERSION` to `'1.6.1'`.
  - Recapture `contract/surface.json` with `npx vite-node scripts/provider-drift/antigravity-drift.ts -- capture --bin <scratch copy of agy>`, under a scratch `HOME`.
  - Add `tests/fixtures/antigravity/1.6.1/` (the help pages, captured signed out).
  - Fix any test that pinned `1.5.30` as the maximum.
  - If one pin fails, change none of these and record the failure in the study.

**The runbook's steps** (write each as a command block in the doc):

0. Baseline under `$S` (this session's scratchpad):
   - `agy --version`; `shasum -a 256 ~/.local/bin/agy`;
   - byte copies plus sha256 of `~/.gemini/config/hooks.json` and `~/.gemini/antigravity-cli/settings.json`;
   - `agy conversations list --limit 200`;
   - `ls -laR ~/.gemini/config`;
   - the isolated `userData` with `hook-prefs.json` = `{"enabled": false}`.
1. Build and start an isolated Harnu: `--user-data-dir=$S/userData`, CDP port `9333`, `HARNU_EXPERIMENTAL_CLIENTS=antigravity`, renderer served from `out/renderer` on `:5174` (`docs/dev/live-verify-second-instance.md`). Record the PIDs.
2. **Pins**, each in a scratch workspace `$S/ws-<pin>`, through `window.api` over CDP as in E4's `drive.mjs`:
   - `auto-approve-grants-past-policy`, `deny-blocks-before-execution`, `auto-approve-overrides-ask-rule`: E4 steps 4–5, unchanged.
   - `session-start-on-first-prompt` and `no-session-start-on-resume`: a launch without a prompt (no hook until Enter), then a resume (no `SessionStart` at the bridge, only `PreInvocation`).
   - `session-start-inject-steps`: a workspace `.agents/hooks.json` in `$S/ws-inject` whose `SessionStart` command prints `{"injectSteps":[{"systemMessage":{"systemMessage":"HARNU-PIN-MARKER"}}]}`. Ask the model "What does the system message say?"; it must quote the marker.
   - `pre-tool-use-fails-open`: the E0 failure matrix, rows 1–4, in print mode (`agy -p`), workspace hooks only.
   - `reply-table`: workspace hook replies `{}`, `{"decision":"auto_approve"}`, `{"decision":"deny","reason":"x"}`, `{"decision":"force_ask"}`. Record what `agy` does for each: runs, runs, blocked with "x", prompts.
3. **Shared server (E6-2):** set `"sharedServer": "auto-start"` in the real `settings.json` (it is restored in step 5). The key name was checked signed out: `agy --settings='{"sharedServer":"auto-start"}'` is accepted by 1.6.1. Launch a session from the isolated Harnu. The row must bind (`antigravity:<id>`), and one `run_command` call must appear in Needs you. Record `agy server status` before and after; run `agy server stop` only if this run started it (compare with the `status` from before).
4. **`--no-server` on resume:** resume the conversation from step 3 from Harnu. It must bind at launch and gate one call.
5. Stop and restore:
   - stop only the recorded PIDs;
   - restore both files from their byte copies, and check the sha256 matches;
   - remove the conversations this run created, by id (`brain/<id>/`, `conversations/<id>.db`, `presence/<id>.lock`); `agy conversations list` must then equal the baseline;
   - list anything else new under `~/.gemini` (`find ~/.gemini -newer $S/start-marker`) in the study, and leave logs and caches;
   - record `agy --version` again (it may have updated itself: say so).

- [ ] **Step 1:** Write `docs/dev/live-check-T545-E6-antigravity.md` and commit it: `docs(T545 E6): live-check runbook for the 1.6.1 pins and the shared server`.
- [ ] **Step 2:** Ask the operator for their yes for this run. Name `~/.gemini/config/hooks.json` and `~/.gemini/antigravity-cli/settings.json`, and say both are restored byte for byte. Wait.
- [ ] **Step 3:** With the yes, run it. Write the study.
- [ ] **Step 4:** If every pin passes, raise the range as described under Files and run `npx vitest run tests/antigravity-*.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 E6): Antigravity CLI tested up to 1.6.1 (pins re-checked signed in)`. If a pin failed, use `docs(T545 E6): 1.6.1 fails pin <id>; the tested range stays at 1.5.30`.

### Task 8: Docs, local CI, PR

- [ ] `CHANGELOG.md`, under `## 2026-12-21` (or the day it lands), `### Changed`:
  - "Antigravity CLI (experimental): when Antigravity updates itself to a version Harnu has not tested, Settings → Clients and the session's hover say "tested up to …", Antigravity's settings become read-only in Harnu, and Harnu's hooks keep working."
  - "A tool call whose hook Harnu cannot read is asked in Antigravity's own prompt instead of the Approval Inbox, and the first one of a version raises one Activity notice."
  - "Sessions Harnu starts always run standalone, never inside Antigravity's shared server."
- [ ] `docs/user/approval-inbox.md`, section "Antigravity CLI sessions (experimental)". Add a paragraph: a call Harnu cannot read is asked in Antigravity, never allowed; the notice; "approvals in the client" until a readable call arrives.
- [ ] `docs/user/settings.md`, the Antigravity paragraph. Explain "tested up to", read-only settings, and that the hook group stays.
- [ ] `docs/harnu-features.md`. In the Antigravity sentence of the `create_session` paragraph, after "with no answer it falls to Antigravity's own rules", add: "A tool call whose hook Harnu cannot read never reaches Needs you: Antigravity asks in its own prompt." Bump the marker to the next number after the one on `origin/integration/T545-track-d` when you rebase, with today's date. The harnu-awareness skill rated this agent-facing: it changes where an agent should tell the operator to answer.
- [ ] Run the `local-ci` skill against `origin/integration/T545-track-d`. Fix every red gate. Rebase if behind.
- [ ] Push. Open the PR with base `integration/T545-track-d`: `gh pr create --base integration/T545-track-d --title "T545 E6: Antigravity survives a new version"`. The body lists the decisions E6-1 and E6-2, Task 7's result (or "waiting for the operator's yes"), and the live-check doc. Do not merge.

## Not in E6 (named)

- Quoting the release notes inside Settings → Clients' "tested up to" line: the drift report quotes them (Task 6). The UI line stays one short sentence.
- A setting to block untested versions (D-8 (b)): only if the operator asks.
- The Settings → Clients row for Antigravity itself, and the hook-file copy: E7.
