# T545 D6: the Scheduler's `provider` field — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Scheduler worker can run on a chosen client. Workers gain `provider` (absent reads as `claude`), every existing worker keeps its exact `claude -p` command line, and Copilot CLI can run `observe` workers through its exact `--available-tools` allowlist.

**Architecture:** The tick stops building a Claude argv in the shell. `scheduler-core.ts` describes a tick as a neutral `TickPlan` (prompt, model, effort, mode, the observe allowlist in neutral tool names, Harnu's MCP server, staged dirs). The worker's adapter turns the plan into a `ProcessSpec` through `runHeadless`, and parses stdout through `parseHeadlessOutput`. The Claude adapter's translation is today's `tickArgv`, unchanged; the Copilot adapter gains its first headless run. Create and update refuse what a client cannot do, from `capabilityGates()` and a new `validateModel` on the adapter.

**Tech Stack:** TypeScript (Electron main, preload), Vue 3 + Pinia + Tailwind v4, vue-i18n, zod (MCP schemas), vitest, Copilot CLI 1.0.124.

**Spec:** `docs/specs/T545-agent-adapter-layer.md` (§5.4, §5.9, §10 items 11 and 12), `docs/adr/0028-agent-adapter-seam.md` (§4 `runHeadless` / `parseHeadlessOutput`, §8 the `observe` and `act` worker rows, §9 the Copilot column), `docs/studies/T545-A4-copilot-cli-checks.md` (checks 7 and 8).

**Mission:** `mnt-c26088be`, step `stp-7` ("Run Scheduler workers on a chosen client"). One PR, draft, base `integration/T545-track-d`.

## Global Constraints

- **Branching (binding):** branch `feat/T545-D6-scheduler-provider`, cut from `origin/integration/T545-track-d`. One draft PR, `--base integration/T545-track-d`, never `main`. Rebase onto the integration branch, never merge. The worker never merges.
- **No behaviour change for existing workers** (spec §5.9). A worker with no `provider`, or `provider: 'claude'`, spawns the same binary with a byte-identical argv and the same environment as on the integration branch today, and its `Run` record is field-for-field the same. `schedulers.json` is not migrated.
- **`model` is a per-provider string, validated by the adapter, refused at create and update, never remapped** (spec §5.9). Validation never runs on load or at tick time, so no stored worker is ever refused after the fact.
- **`observe` only where `capabilityGates(m).observeWorker` is on** (`headless`, `toolRestriction: 'allowlist'`, `toolRestrictionExact`). **`act` only where `actWorker` is on** (Claude only, spec §10 item 12). Both gates already exist in `src/shared/capability-gates.ts`; D6 is their reader.
- **Seam rule** (`tests/agent-adapter-seam.test.ts`): nothing outside `src/main/providers/` imports a provider directory or compares a provider id to a literal. The scheduler asks `adapterFor()` and `capabilityGates()`, never "is this Claude?".
- The `experimentalClients` flag stays off by default. With it off, `provider` can only be `claude` and nothing visible changes.
- Never write under `~/.copilot` or `~/.claude`. Live Copilot runs use a scratch `COPILOT_HOME` and an isolated Harnu instance (`docs/dev/live-verify-second-instance.md`), with `COPILOT_AUTO_UPDATE=false`.
- "Client" is the user-facing word for an agent CLI (D2–D4 plan). The MCP field is `provider`, as on `create_session`.
- CLAUDE.md contracts: `design.md` first for any UI; every visible string through `$t()` in **both** `en.json` and `pt-BR.json`; a dated `CHANGELOG.md` entry; `docs/user/scheduler.md` and `docs/user/agent-control.md`; `docs/harnu-features.md` with its marker bumped (v178 → v179 at the time of writing; bump from whatever the integration branch holds when the PR opens). English only, no client identifiers. `/local-ci` against `origin/integration/T545-track-d` before review.

## Decisions for the operator

Each has a recommendation, and the plan is written to it. Answer only where you disagree.

- **D-1 How a tick reaches the adapter.** `HeadlessRequest.flags` is in the provider's own syntax today ("no second provider runs headless yet"); D6 is that second provider, so the neutral vocabulary arrives now. Recommended: `HeadlessRequest` gains an optional `tick?: TickPlan` (mutually exclusive with `flags`), built by a pure `tickPlan(worker, ctx)` in `scheduler-core.ts`. The Claude adapter translates it with today's `tickArgv` logic, refactored to read the plan (`claudeTickArgv(plan)`, kept in `scheduler-core.ts` beside `OBSERVE_TOOLS` because the cleanup advisor narrows it). The other five headless callers keep `flags` and do not move. Alternative: a per-provider `tickArgv` switch in the shell, which breaks the seam rule.
- **D-2 Claude workers are stored without the field.** Recommended: `provider` is written only when it is not the default client, so a store of Claude workers round-trips byte for byte and an older Harnu reading a downgraded file sees nothing new. Load reads a missing field as `DEFAULT_SESSION_PROVIDER`. A Copilot worker read by an older Harnu would run as Claude with a Copilot model; the older Harnu is pre-D6 and has no flag, so that only happens on a downgrade with Copilot workers present. Accepted and named in the CHANGELOG.
- **D-3 What "the adapter validates the model" means.** Both manifests say `models: 'free-text'`, so there is no list to check against. Recommended: an optional `validateModel?(model: string): { ok: true } | { ok: false; reason: string }` on `AgentAdapter`. Claude accepts what it accepts today (any non-empty string up to 64 characters), so no Claude create or update changes. Copilot refuses Claude's aliases (`haiku`, `sonnet`, `opus`, `opusplan`, `default`), anything not shaped like a model id (`^[a-z0-9][a-z0-9.:-]{0,63}$`), and accepts `auto`. An adapter with no `validateModel` accepts any non-empty string.
- **D-4 No default model for a non-Claude worker.** `newWorker`'s `haiku` is a Claude alias; carrying it to Copilot would be the silent remap the spec forbids. Recommended: `create_worker` with a non-default `provider` and no `model` is refused `MODEL_REQUIRED`, naming `auto` and an example id. `update_worker` that changes `provider` must set `model` in the same call, for the same reason. `effort` keeps its `low` default: both clients accept it.
- **D-5 The Copilot observe command line.** Recommended, from A4 check 7 (the configuration that was proven exact): `copilot -p <prompt> --model <m> --reasoning-effort <e> --output-format json --no-ask-user --no-auto-update --yolo --disable-builtin-mcps --available-tools <list> [--additional-mcp-config @<file>]`, with `COPILOT_AUTO_UPDATE=false` in the env. The list is `view,grep,glob,skill`, plus `web_fetch` only with `allowNetwork: true`, plus `harnu-<verb>` for each verb in `OBSERVE_ALLOW_VERBS` when the control server is up. `--yolo` is safe only because the allowlist is exact; the contract pins both, so a release that changes either fails CI. The prompt goes as one `--prompt=<text>` argument, so a prompt starting with a dash is never read as a flag.
- **D-6 Copilot ticks get Harnu's read verbs.** The manifest says `mcpRegistration: 'none'` because D1 registers nothing for interactive sessions. A headless tick is a different launch: Recommended: the tick passes the same observer-scoped MCP config through `--additional-mcp-config @<file>` (a file, never inline, because it carries the observer token). A live check in Task 3 decides whether Claude's file format is accepted as is (both use `mcpServers` with `type: "http"`); if not, the observer writer gains a Copilot format. Without the verbs a Copilot observe worker could not even `notify`. The manifest field stays as it is for interactive sessions.
- **D-7 What a Copilot tick does not get.** Recommended, each named in the docs: no Harnu bundled skills staged (a Claude `--plugin-dir` layout; a `/skill` mention on a Copilot worker resolves to nothing, and the existing `warning` in the ACK says so); no companion mod (Claude-only extension); no Hook Bridge injection (Harnu's Copilot hook plugin routes approvals to the Inbox, which a headless tick must never do); no `systemPrompt` (Copilot has no flag for it: a worker with one is refused `SYSTEM_PROMPT_NOT_SUPPORTED`). `--no-custom-instructions` is **not** passed: a Claude tick still reads `CLAUDE.md`, so a Copilot tick reads `AGENTS.md`, for parity.
- **D-8 A tick whose client is off or missing.** A Copilot worker whose client was turned off in Settings → Clients after it was created, or whose CLI is not installed, records a `skipped` run with the reason ("Copilot CLI is off. Turn it on in Settings → Clients.") and does not count toward the three-failure pause. Recommended over erroring, because the operator's switch is not a failure of the worker.
- **D-9 Run records from a non-Claude tick.** `runFromResult` parses Claude's result JSON and stays as it is for Claude. Recommended: `HeadlessResult` gains optional `numTurns`, `costUsd`, `terminalReason` and `denials`; the Claude parser fills them so `runFromResult` can be expressed over `parseHeadlessOutput` with an equal `Run` (characterization test), and a Copilot run leaves what it cannot read at zero. Copilot's JSONL shape is captured live in Task 3 and committed as a fixture; the parser is written to that fixture, never guessed.
- **D-10 The Scheduler UI gets no client picker in D6.** The form's model field, the effort list and the `act` mode all assume Claude; a picker would need per-client model guidance (D5's settings parity) to avoid offering choices that are refused on save. Recommended: a read-only "Runs with Copilot CLI" line in the worker detail and a client glyph in the row (the D4 sidebar glyph, lucide `bot`, with its tooltip), shown only for a non-default client, so a worker an agent created on Copilot is never mistaken for a Claude one. The form keeps the worker's `provider` on save, and a save whose model the client refuses shows the refusal inline. A picker is a follow-up after D5.
- **D-11 `update_worker` may change `provider`.** Recommended: yes, under D-4's rule (model in the same `set`), and it is re-gated: moving an `act` worker to Copilot is refused `ACT_NOT_SUPPORTED`. A provider change runs free; it never raises risk the way `mode: 'act'` does, because every non-Claude worker is `observe`.

## Refusals (one list, used by create, update and the UI save)

| Code                          | When                                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------------ |
| `UNKNOWN_PROVIDER`            | `provider` names no client Harnu ships (same code as `create_session`, `agent-launch.ts`). |
| `CLIENT_DISABLED`             | The client exists but `experimentalClients` does not name it.                              |
| `HEADLESS_NOT_SUPPORTED`      | The client's manifest says `headless: false` (terminal-only and not-yet-wired clients).    |
| `OBSERVE_NOT_SUPPORTED`       | `mode: 'observe'` and the `observeWorker` gate is off.                                     |
| `ACT_NOT_SUPPORTED`           | `mode: 'act'` and the `actWorker` gate is off.                                             |
| `MODEL_REQUIRED`              | D-4.                                                                                       |
| `MODEL_NOT_RECOGNIZED`        | `validateModel` refused; the message is the adapter's `reason`.                            |
| `SYSTEM_PROMPT_NOT_SUPPORTED` | D-7.                                                                                       |

Each refusal leaves the store untouched (checked before any mutation, like `assertStoreLoaded`).

## Review Focus

1. **A store written before D6, with 40-odd Claude workers, loaded and saved by D6:** the file must not change by a byte, and every tick's argv must be the same. Pinned in Task 1 (round-trip) and Task 2 (characterization over every worker shape).
2. **An agent creates a Copilot worker with `model: 'haiku'`, or with no model:** refused, never quietly run with a Claude alias or a default the operator did not pick. Pinned in Task 4.
3. **Copilot's allowlist stops being exact in a new release** (a tool name changes, `--available-tools` grows a default): the tick would run with `--yolo` and more tools. Pinned in Task 3: the contract declares `--available-tools` and `--yolo` together, the surface snapshot fails on a change, and `probe()` turns `toolRestrictionExact` off when the flag is gone, which refuses new observe workers and skips ticks of existing ones (Task 5).
4. **The client is turned off while a Copilot worker is enabled:** ticks are `skipped` with the reason, the worker is not paused or disabled, and turning the client back on resumes it. Pinned in Task 5.
5. **A prompt or a model starting with `-`:** never parsed as a flag on either client. Pinned in Task 3 (`--prompt=` form, model validated) and Task 2 (Claude's `--` separator unchanged).

---

### Task 1: `provider` on the worker, absent reads as the default

**Files:**

- Modify: `src/main/scheduler-core.ts` (`Worker.provider?: ProviderId`), `src/main/scheduler-store.ts` (parse and serialize)
- Test: `tests/scheduler-store.test.ts`

**Interfaces:**

- Produces: `Worker.provider?: ProviderId`; `workerProvider(w: Pick<Worker, 'provider'>): ProviderId` (missing → `DEFAULT_SESSION_PROVIDER`).

- [ ] **Step 1: Write the failing tests**: `it('reads a worker with no provider as the default client')`; `it('round-trips a store of default-client workers byte for byte')` (parse a fixture written by today's serializer, serialize, `expect(out).toBe(fixture)`); `it('writes provider only for a non-default client')`; `it('keeps an unknown provider string as stored')` (it is refused at tick time, never rewritten on load).
- [ ] **Step 2: Run `npx vitest run tests/scheduler-store.test.ts`**, expect the new cases to fail.
- [ ] **Step 3: Implement** the field, `workerProvider`, and the parse/serialize rule of D-2.
- [ ] **Step 4: Run the tests**, expect PASS.
- [ ] **Step 5: Commit** `feat(T545 D6): workers carry a provider; absent reads as the default client`.

### Task 2: A neutral `TickPlan`, and Claude's command line unchanged

**Files:**

- Modify: `src/shared/agent-adapter.ts` (`TickPlan`, `HeadlessRequest.tick`, optional `HeadlessResult` fields of D-9, `validateModel?`), `src/main/scheduler-core.ts` (`tickPlan`, `claudeTickArgv`), `src/main/providers/claude/adapter.ts` (`runHeadless` reads `tick`; `parseClaudeHeadlessOutput` fills the new fields)
- Test: `tests/scheduler-argv.test.ts` (unchanged assertions must still pass), new `tests/scheduler-tick-characterization.test.ts`

**Interfaces:**

- Produces:
  - `interface TickPlan { prompt: string; model: string; effort: string; mode: 'observe' | 'act'; builtIns: NeutralTool[]; denyBuiltIns: NeutralTool[]; mcp?: { configPath: string; allowVerbs: readonly string[]; denyVerbs: readonly string[] }; systemPrompt?: string; pluginDirs: string[]; hookSettingsJson?: string }` with `type NeutralTool = 'read' | 'grep' | 'glob' | 'skill' | 'web-fetch' | …` (the deny list's names too, so Claude's `--disallowedTools` stays exact).
  - `tickPlan(worker: Worker, ctx: TickContext): TickPlan` (pure).
  - `claudeTickArgv(plan: TickPlan): string[]`, and `tickArgv(worker, ctx)` kept as `claudeTickArgv(tickPlan(worker, ctx))` for `gc/opinion-core.ts`.

- [ ] **Step 1: Write the characterization test first, against today's `tickArgv`**: a table of worker shapes (observe/act × allowNetwork × systemPrompt × carryLastResult × legacy skill mention × each `TickContext` field present/absent, plus a prompt equal to `--dangerously-skip-permissions`), each argv committed as an inline snapshot. Commit it before any refactor: `test(T545 D6): pin every Claude tick argv before the move`.
- [ ] **Step 2: Add `it('Claude runHeadless with a tick plan returns today\'s argv and binary')`** through `createClaudeAdapter` with a stub `resolveCommand`: `spec.args` equals the snapshot, `spec.env` is `{}`. And `it('parseHeadlessOutput then toRun equals runFromResult')` over the scheduler's existing stdout fixtures.
- [ ] **Step 3: Run**, expect the new cases to fail.
- [ ] **Step 4: Implement** `TickPlan`, `tickPlan`, `claudeTickArgv`, the adapter branch, the parser fields.
- [ ] **Step 5: Run** both test files and `tests/scheduler-argv.test.ts`, `tests/headless-argv-characterization.test.ts`, `tests/agent-adapter-seam.test.ts`; expect PASS with no snapshot change.
- [ ] **Step 6: Commit** `refactor(T545 D6): a tick is a neutral plan; Claude's argv is unchanged`.

### Task 3: Copilot's headless run

**Files:**

- Create: `src/main/providers/copilot/headless-args.ts`, `tests/fixtures/copilot/print-json-1.0.124.jsonl` (captured live), `tests/copilot-headless.test.ts`
- Modify: `src/main/providers/copilot/adapter.ts` (`runHeadless`, `parseHeadlessOutput`, `validateModel`, manifest `headless: true`), `src/main/providers/copilot/contract/contract.ts` (declare `--prompt`, `--output-format`, `--no-ask-user`, `--yolo`, `--disable-builtin-mcps`, `--additional-mcp-config`; `--available-tools` now used, gating `toolRestriction`/`toolRestrictionExact` with `--yolo`), `src/main/providers/copilot/probe.ts` (turn `headless` off when `--prompt` or `--output-format` is gone)
- Test: `tests/copilot-headless.test.ts`, `tests/copilot-contract.test.ts`

**Interfaces:**

- Consumes: `TickPlan` (Task 2).
- Produces: `copilotTickArgs(plan: TickPlan): string[]`; `COPILOT_OBSERVE_TOOL_NAMES: Record<NeutralTool, string | null>` (`read→view`, `grep→grep`, `glob→glob`, `skill→skill`, `web-fetch→web_fetch`, others `null`); `copilotMcpToolName(server, verb) = \`${server}-${verb}\``; `parseCopilotHeadlessOutput(stdout: string): HeadlessResult`; `validateCopilotModel(model: string)`.

- [ ] **Step 1: Live capture (scratch `COPILOT_HOME`, isolated Harnu, nothing under `~/.copilot`)**: run D-5's command once with a one-line prompt and `claude-haiku-4.5`, a stub MCP config in Claude's format (D-6), and once with an unknown tool name. Record: the JSONL lines (scrubbed, committed as the fixture), whether the MCP file loaded, `session.tool_baseline` (exactly the list), and whether `skill` and `web_fetch` are the right names. Write the result into the PR description and `mission_log`.
- [ ] **Step 2: Write the failing tests**: `copilotTickArgs` for observe without MCP (`--available-tools view,grep,glob,skill`), with MCP (`…,harnu-memory_read,…,harnu-notify`, `--additional-mcp-config @<path>`), with `allowNetwork` (`web_fetch` added); a plan with `mode: 'act'`, a `systemPrompt`, or a plugin dir throws (the shell never sends one, Task 4 refuses it first); a prompt `--yolo` lands as `--prompt=--yolo`; every flag in the argv is declared in the contract; `parseCopilotHeadlessOutput(fixture)` gives `ok: true` with the reply text; a truncated fixture gives `unparseable`; `validateCopilotModel` accepts `auto` and `gpt-5.1`, refuses `haiku`, `-x`, and a 65-character id.
- [ ] **Step 3: Run**, expect FAIL.
- [ ] **Step 4: Implement**; `runHeadless` returns `{ command, args, cwd, env: { COPILOT_AUTO_UPDATE: 'false' }, secretEnv: [] }` and throws the adapter's `MISSING_CLI` when no binary resolves.
- [ ] **Step 5: Run** the Copilot test files, expect PASS. Regenerate nothing in `surface.json` unless the help fixture changed.
- [ ] **Step 6: Commit** `feat(T545 D6): Copilot CLI runs headless under its exact tool allowlist`.

### Task 4: One refusal rule for create, update and the UI save

**Files:**

- Modify: `src/main/scheduler-core.ts` (`workerClientRefusal`), `src/main/scheduler-shell.ts` (`createWorkerForAgent`, `updateWorkerForAgent`, the `scheduler:save` handler), `tests/capability-table-consumers.test.ts` (the `observeWorker` and `actWorker` rows move from `owner: 'D6'` to `file: 'src/main/scheduler-core.ts'`, `test: 'tests/scheduler-client.test.ts'`), `docs/adr/0028-agent-adapter-seam.md` (§8 "Read at" for both rows)
- Test: `tests/scheduler-client.test.ts`

**Interfaces:**

- Produces: `workerClientRefusal(w: Worker, client: { enabled: boolean; manifest: CapabilityManifest; validateModel?: AgentAdapter['validateModel'] } | null, change: { providerChanged: boolean; modelSet: boolean; isCreate: boolean }): { code: WorkerClientRefusalCode; message: string } | null` (pure; `null` client = unknown provider); `class WorkerClientRefusedError` with `code`, and `isWorkerClientRefused(err)`.

- [ ] **Step 1: Write the failing tests**, one per row of the Refusals table, using the fake adapter's manifest; plus: `it('accepts every shape of today\'s Claude workers')` (the 43-worker mix from spec §5.9); `it('never runs on load or at tick time')` (a stored Copilot worker with `haiku` still loads); `it('refuses before any mutation')` (the cache and the file unchanged after a refused update).
- [ ] **Step 2: Run**, expect FAIL.
- [ ] **Step 3: Implement**, reading gates through `capabilityGates()` only, and the client's enabled state and adapter through `adapter-registry.ts`.
- [ ] **Step 4: Run** `tests/scheduler-client.test.ts`, `tests/capability-table-consumers.test.ts`, `tests/agent-adapter-seam.test.ts`; expect PASS.
- [ ] **Step 5: Commit** `feat(T545 D6): refuse a worker its client cannot run, at create and update`.

### Task 5: The tick spawns through the adapter

**Files:**

- Modify: `src/main/scheduler-shell.ts` (`startTick`, `completeTick` parsing), `src/main/mcp-config` writer only if Task 3's live check refused Claude's format
- Test: `tests/scheduler-shell-tick.test.ts` (new, with `spawnChild` and `adapterFor` injected)

**Interfaces:**

- Consumes: `tickPlan` (Task 2), `runHeadless` / `parseHeadlessOutput` (Tasks 2, 3), `workerClientRefusal`'s gates (Task 4).

- [ ] **Step 1: Write the failing tests**: a default-client worker spawns `spec.command` with today's argv and today's env (the `tickEnv` result merged over an empty `spec.env`), and a missing Claude binary records today's exact error text; a Copilot worker spawns `copilot` with `COPILOT_AUTO_UPDATE=false` merged into `tickEnv`; a Copilot tick gets no companion plan, no staged plugin dir and no hook settings (D-7); a worker whose client is off, not installed, or whose gate is now off records a `skipped` run with the reason and leaves `failureStreak` unchanged (D-8); the `Run` from a Copilot fixture has the reply as `result` and zero tokens.
- [ ] **Step 2: Run**, expect FAIL.
- [ ] **Step 3: Implement**: resolve the adapter from `workerProvider(worker)`, check the gates, build the plan, `runHeadless`, spawn, parse through the adapter.
- [ ] **Step 4: Run** the scheduler test files, expect PASS.
- [ ] **Step 5: Commit** `feat(T545 D6): a tick runs on its worker's client`.

### Task 6: The MCP verbs carry `provider`

**Files:**

- Modify: `src/main/mcp/tool-catalog.ts` (`create_worker` gains `provider?: string`; `update_worker`'s `set` gains `provider`; descriptions name D-4 and the refusals), `src/main/mcp/tool-handlers.ts` (map `WorkerClientRefusedError` to its code; `list_workers` rows and both ACKs carry `provider`), `src/main/scheduler-shell.ts` (`AgentWorkerRow.provider`)
- Test: `tests/mcp-worker-verbs.test.ts` (or the existing worker-verb test file; extend, do not fork)

- [ ] **Step 1: Write the failing tests**: `create_worker` without `provider` stores no field and the ACK says `provider: 'claude'`; with `provider: 'copilot'` and the flag off → `CLIENT_DISABLED`; on and `mode: 'act'` → `ACT_NOT_SUPPORTED`; on, observe, no model → `MODEL_REQUIRED`; on, observe, `model: 'auto'` → created, born enabled; `update_worker` `set: { provider: 'copilot' }` without `model` → `MODEL_REQUIRED`; `list_workers` rows carry `provider`; `forceConfirmFor` unchanged (a provider change alone never confirms, D-11).
- [ ] **Step 2: Run**, expect FAIL. **Step 3: Implement.** **Step 4: Run**, expect PASS.
- [ ] **Step 5: Commit** `feat(T545 D6): create_worker, update_worker and list_workers carry provider`.

### Task 7: The Scheduler shows a worker's client (D-10)

**Files:**

- Modify: `design.md` first (§6 Scheduler worker row and detail: the client glyph and the "Runs with" line, reusing the D4 glyph spec), `src/renderer/src/components/SchedulerWorkerRow.vue`, `src/renderer/src/components/SchedulerWorkerDetail.vue`, the scheduler store (keep `provider` through the form's save; show a save refusal inline), `src/renderer/src/i18n/en.json` and `pt-BR.json` (`scheduler.runsWith`, `scheduler.clientRefused.*`)
- Test: `tests/scheduler-worker-client-view.test.ts` (pure view helper), `tests/icon-button-labels.test.ts` (unchanged, must pass)

- [ ] **Step 1: Write the failing tests** for a pure `workerClientLabel(worker, clients): { name: string } | null` (null for the default client, so a Claude-only install renders exactly as today) and for the store keeping `provider` on save.
- [ ] **Step 2: Run**, expect FAIL. **Step 3: Implement** after the `design.md` edit. **Step 4: Run** the tests and `npm run typecheck`, expect PASS.
- [ ] **Step 5: Live check** in the isolated instance: a Copilot worker created over MCP shows the glyph and the line; a Claude worker looks as before (screenshots in the PR).
- [ ] **Step 6: Commit** `feat(T545 D6): the Scheduler shows which client a worker runs on`.

### Task 8: Docs, live run, PR

**Files:** `docs/harnu-features.md` (Scheduler section: `provider` on the three verbs, the refusals, D-4, D-7; marker bump), `docs/user/scheduler.md` and `docs/user/agent-control.md`, `CHANGELOG.md` (`## 2026-12-10`, `### Added`), `docs/specs/T545-agent-adapter-layer.md` §5.9 (one line: shipped in D6, with what a Copilot tick does not get).

- [ ] **Step 1:** Write the docs; run `/harnu-awareness` for the features doc.
- [ ] **Step 2: Live end to end** in the isolated instance with a scratch `COPILOT_HOME`: an observe Copilot worker with `runOnBoot` ticks, calls `harnu-notify`, and a `Run` lands with its reply; the same worker asked to run `bash` reports it unavailable and no shell ran (`session.tool_baseline` checked); a Claude worker's tick argv in the audit equals the pre-D6 one. Record the evidence with `mission_log` on `stp-7`.
- [ ] **Step 3:** `/local-ci` against `origin/integration/T545-track-d`; fix every gate.
- [ ] **Step 4:** Rebase onto `origin/integration/T545-track-d`, push, open the **draft** PR with `--base integration/T545-track-d`; `mission_link` it on `stp-7`; `SendMessage` the leader.

## Out of scope (named so nobody builds it here)

- `act` workers on any non-Claude client (spec §10 item 12).
- A client picker in the Scheduler form, and per-client model lists (after D5).
- Staging Harnu's bundled skills, the companion mod or the Hook Bridge into a Copilot tick.
- Moving the other five headless callers (Your move judge, `/usage`, usage chat, auto-namer, cleanup advisor) off `flags`.
- Antigravity or OpenCode 2 workers: their manifests refuse `observe` today, and the refusal path covers them.
