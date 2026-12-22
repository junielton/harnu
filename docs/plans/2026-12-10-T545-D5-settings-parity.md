# T545 D5: settings parity — each client's own launch and config settings — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Startup settings (global, folder, New session) and the config tab render from data each adapter declares: normalized launch fields gated by the manifest, a per-client launch catalog under "<client> options", and a per-client config descriptor. Claude looks and behaves exactly as today; Copilot gets its own catalog and descriptor.

**Architecture:** One shared vocabulary (`src/shared/client-settings.ts`) describes a launch form (normalized fields plus catalog rows, each row naming the flag it becomes) and a config descriptor (files, format, known keys, Harnu-owned keys, writable paths). Each adapter ships its own as pure data under `src/main/providers/<id>/`; the renderer receives it on `ClientInfo.settings` from the existing `clients:list`, and the main process enforces writes and builds argv from the same object, so the renderer never holds a copy that could drift. `ClaudeBootForm.vue` and `ClaudeConfigPane.vue` become generic renderers (`ClientLaunchForm.vue`, `ClientConfigPane.vue`) fed by that data; Claude's data is today's `SECTIONS` and `SETTINGS_CATALOG` moved verbatim, pinned by DOM and argv characterization tests written before the move.

**Tech Stack:** TypeScript (Electron main, preload), Vue 3 + Pinia + Tailwind v4, vue-i18n, vitest (+ `@vue/test-utils`), Copilot CLI 1.0.124.

**Spec:** `docs/specs/T545-agent-adapter-layer.md` §5.13 (scope), §5.4, §5.11 (owned writes, out-of-range read-only, declared usage), §5.12 (cost); `docs/adr/0028-agent-adapter-seam.md` §4 (`LaunchRequest`), §8 (the table rows "Model and effort fields", "Permission posture field", "Config tab"), §9 (`launch` in the manifest); `docs/plans/2026-12-10-T545-D2-D4-client-choice.md` (D-6, D-8, D-10: what D4 left to this unit).

**Mission:** `mnt-c26088be`, step `stp-6` ("Show each client's own launch and config settings").

## Global Constraints

- **Branching (operator rule, binding):** every PR is a draft with `--base integration/T545-track-d`, never `main`; the stack's second and third branches are cut from the previous one. Rebase onto `origin/integration/T545-track-d`, never merge. The worker never merges.
- **Claude unchanged:** with only Claude enabled, every screen this plan touches renders the same DOM, writes the same bytes to `claude-boot.json` and `~/.claude/settings.json`, and builds the same argv as on the integration branch today. The characterization tests of Task 1 are the gate and are never edited to pass.
- **Seam rule** (`tests/agent-adapter-seam.test.ts`): nothing outside `src/main/providers/` imports a provider directory or compares a provider id to a literal, renderer included. The renderer reads catalogs and descriptors only from `ClientInfo.settings`.
- **Degradation rule** (RFC §5.13): a field the adapter does not declare, or whose gate is off, is **hidden**, never shown disabled. A posture is never mapped to a near one: an option is shown only if the adapter declares it **and** its posture is in the probed `launch.postures`.
- **Owned writes only** (RFC §5.11): a config write touches only paths in the descriptor's `writable` set; every other byte of the file is preserved. A descriptor's Harnu-owned keys are shown read-only. A client whose installed version is outside its tested range (`withinTestedRange: false`) is read-only, with "<client> X, tested up to Y".
- **Runtime cost** (RFC §5.12): catalogs and descriptors are static data sent once with `clients:list`. A provider's config file is read and written asynchronously, only while its pane is open; nothing watches it. No synchronous fs call; no new probe.
- **Never write under `~/.copilot` or `~/.claude` in a test or a live check.** Tests use temp dirs through the path helpers' `env`/`home` parameters; the live check uses an isolated instance (`docs/dev/live-verify-second-instance.md`) and a scratch `COPILOT_HOME`.
- "Client" is the user-facing word (D4's Global Constraint); no new copy says "provider".
- CLAUDE.md contracts per PR: `design.md` first for UI; every string in both `en.json` and `pt-BR.json`; `title` + `aria-label` on icon-only controls; a dated `CHANGELOG.md` entry for each user-visible PR; `docs/user/` for a new top-level component or main file; English only; no client identifiers. `/local-ci` against base `origin/integration/T545-track-d` before every push.

## Decisions for the operator

Each has a recommendation, and the plan is written to it. Answer only where you disagree.

- **D-1 Three stacked PRs, not one.** Recommended: **D5a** (the vocabulary, Claude moved behind it, generic renderers; no visible change), **D5b** (launch parity: Copilot's catalog, per-client Startup defaults, the New session dialog), **D5c** (config parity: Copilot's descriptor, its writer, the drift check of its known keys). D5a can be rejected or merged on "is Claude identical" alone, which is the hardest review question; the other two are each one screen. Alternative: one PR, about 2,500 lines.
- **D-2 Where per-client launch defaults are stored.** Recommended: the same `claude-boot.json`, with Claude at its current top-level keys (the file stays byte-identical for a Claude-only user) and another client under `clients.<id>.global` and `clients.<id>.folders[<folderKey>]`, written by the same atomic writer. The value is a `ClientLaunchConfig` (a flat record of catalog keys), validated in main against that client's catalog: an unknown key is dropped, never written. Alternative: a second file, which would need its own lock and migration for no gain.
- **D-3 How a posture is shown.** Recommended: the posture field's options are declared by the adapter as `{ value, posture, labelKey? }`, where `value` is what is stored and `posture` is the Harnu posture it is, or `null` for a client-only mode. Claude declares today's six raw modes in today's order (`manual`→ask, `acceptEdits`→accept-edits, `auto`, `bypassPermissions`→bypass, `dontAsk`→`null`, `plan`), shown as mono tokens exactly as today; Copilot declares `ask`, `plan`, `bypass` with the posture labels D4 already uses. An option whose `posture` the probe turned off is hidden; a `null` option shows only while the adapter declares it. `read-only` stays off both forms, as today (it is a worker posture, not a launch choice).
- **D-4 Copilot's launch catalog ("Copilot CLI options").** Recommended, small and every flag added to `COPILOT_DECLARED_FLAGS` so the contract test and drift watcher cover it: `--add-dir` (list), `--agent` (text), `--experimental`/`--no-experimental` (on/off), `--no-custom-instructions` (on), `--disable-builtin-mcps` (on), `--log-level` (select of the values `copilot --help` lists). The normalized tool fields map to `--allow-tool` / `--deny-tool` (A4 showed Harnu's `preToolUse` still fires and denies under `--allow-tool`, so the guard holds). Everything else goes through Extra arguments. Not offered: `--autopilot`/`--mode` (a second posture control), `--yolo`/`--allow-all-*` (covered by the bypass posture), `--additional-mcp-config` (Copilot's `mcpRegistration` is `none` until a later unit).
- **D-5 Extra arguments get a per-client denylist.** Recommended: the catalog declares `reservedFlags`; main strips them authoritatively (Claude keeps `claude-args.ts#DENYLISTED_FLAGS`, moved into its catalog unchanged) and the form warns live, as today. Copilot reserves `--session-id`, `--resume`, `-r`, `--continue`, `--plugin-dir`, `-p`, `--prompt`, `-i`, `--interactive`, `--acp`, `--connect`, `--output-format`, `--no-auto-update`, `--help`, `-h`, `--version`, `-v`. Today Copilot gets no extra arguments at all, so this is new reach, bounded by the denylist.
- **D-6 How the settings screens choose a client.** Recommended: with one client enabled, Settings → Startup, the folder's Startup options and the "Claude config" tab are unchanged. With two or more, each shows the same client segmented control D4 uses ("Run with" style chips) at its top, and the config tab is relabelled "Client config". A client whose manifest has no config descriptor is not a chip there (the ADR's "Tab absent"). The New session dialog replaces D4's three-field block (D4's D-10) with the generic form for the chosen client, inheriting that client's global ⊕ folder defaults.
- **D-7 Copilot's config descriptor.** Recommended: one file, `$COPILOT_HOME/settings.json` (JSON), the user-level settings `copilot help config` documents. `config.json` (trusted folders, Copilot's own state) is not shown. Known keys, typed: `model` (text), `effortLevel` (select), `defaultPermissionMode` (select: `manual`, `assisted`, `allow-all`, with `allow-all` marked danger), `theme`, `banner` (select), `beep`, `notifications`, `includeCoAuthoredBy`, `memory`, `renderMarkdown`, `autoUpdate` (on/off; its row notes that Harnu passes `--no-auto-update` for its own sessions). Harnu-owned keys: none (Harnu's hooks reach Copilot through `--plugin-dir`, never this file). `hooks` and every unknown key render read-only in the raw block and are never writable.
- **D-8 Byte-for-byte preservation, and a new dependency.** Recommended: Copilot writes go through `jsonc-parser`'s `modify` + `applyEdits` (Microsoft, MIT, no dependencies, pinned exact), which edits only the text span of the changed key: every other byte, comment and blank line stays. A file that does not parse is read-only with the reason, never rewritten. Claude keeps today's writer (`claude-settings.ts`: parse, patch, atomic write with backup) so its behaviour is unchanged; moving Claude to the span editor is a follow-up card, not this unit. Alternative: write through `copilot config <key> <value>` via the spawn runner, which hands formatting to the vendor but cannot set `logLevel` and costs a process per change.
- **D-9 The known keys are Copilot's declared usage.** Recommended (D5c): the Copilot surface snapshot gains `configKeys`, parsed from `copilot help config` (the backticked names), and the contract test checks every known key of the descriptor is in it; the drift watcher reports a removed one as `provider-break`. Claude publishes no config schema, so its catalog is not drift-checked (as today). Alternative: leave the drift link to a later unit, which the spec's "one artifact does two jobs" argues against.
- **D-10 No agent-facing change.** Recommended: `create_session`'s `bootOverride` keeps its D3 shape. A Copilot session an agent starts now inherits the folder's Copilot defaults, as a Claude one inherits Claude's: that is the same rule, not a new verb, so `docs/harnu-features.md` is untouched and D5b's PR carries the `no-awareness` label if the gate asks. `LaunchRequest` gains `options?: ClientLaunchConfig`, amended in ADR-0028 §4 in D5b.

## Unit PRs

| PR  | Unit                                            | Tasks | Releasable because                                                                                               |
| --- | ----------------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------- |
| D5a | Vocabulary, Claude behind it, generic renderers | 1–4   | Only Claude's data moves; the characterization tests prove the DOM, the stored bytes and the argv are identical. |
| D5b | Launch parity for Copilot                       | 5–8   | Copilot rows exist only with the `experimentalClients` flag on; with one client every screen is unchanged.       |
| D5c | Config parity for Copilot                       | 9–12  | The Copilot chip in the config tab appears only with the flag on; writes are allowlisted and span-only.          |

## Review Focus

1. **A Copilot `settings.json` with comments, trailing commas or a key order Copilot wrote**: a Harnu edit of `theme` must leave every other byte identical, comments included. Pinned in Task 10 (fixture with a comment, a trailing comma and CRLF line endings; whole-file diff is one span).
2. **A probe that turned a posture off after the operator saved it as a folder default** (Copilot drops `--plan` in a new release): the form hides the option, and the launch must not pass the stale value or map it to another; it launches with no posture flag and logs the drop. Pinned in Task 6 (`resolveClientLaunch` with a saved `plan` and a manifest without it).
3. **A Claude-only install opens every touched screen**: no client chip, no "Client config" label, no "Claude Code options" heading, no extra DOM. Pinned in Task 1's snapshots and re-run in Tasks 4, 8 and 12.
4. **Copilot installed outside the tested range** (1.0.125 while the range is 1.0.124): the config pane is read-only with "Copilot CLI 1.0.125, tested up to 1.0.124", writes are refused in main even if the renderer sends one, and launch settings still apply (reads and the terminal keep working, RFC §5.11). Pinned in Task 10 and Task 11.
5. **A saved folder default naming a key a later catalog removed, or a value of the wrong type** (hand-edited `claude-boot.json`): it is ignored on read and never reaches argv, and the next save drops it. Pinned in Task 5 (`sanitizeClientLaunchConfig`).

---

## PR D5a — the vocabulary, Claude behind it, generic renderers

### Task 1: Characterize today's Claude screens and argv (before any move)

**Files:**

- Create: `tests/claude-settings-characterization.test.ts`, `tests/__snapshots__/claude-settings-characterization.test.ts.snap`

- [ ] **Step 1: Write the tests.** Mount `ClaudeBootForm.vue` in scopes `global`, `folder` (with an `inherited` config) and `session` and snapshot `wrapper.html()`; mount `ClaudeConfigPane.vue` with a fixture settings object that has a catalog key, a nested `permissions.allow`, `hooks`, `statusLine` and an unknown key, and snapshot it; mount `NewSessionDialog.vue` with one client and Advanced open and snapshot it. Pin `ALLOWED_SETTINGS_PATHS` as a sorted array, and `buildClaudeArgs` for a config that sets every `SECTIONS` field once (argv array snapshot).
- [ ] **Step 2: Run** `npx vitest run tests/claude-settings-characterization.test.ts`. Expected: PASS, snapshots written.
- [ ] **Step 3: Commit** `test(T545 D5): characterize Claude's launch form, config pane and argv`.

### Task 2: The shared vocabulary

**Files:**

- Create: `src/shared/client-settings.ts`
- Modify: `src/shared/agent-adapter.ts` (`ClientStatics.settings: ClientSettings | null`), `src/shared/capability-gates.ts` (`toolFields: Gate`)
- Test: `tests/client-settings.test.ts`

**Interfaces:**

- Produces:
  - `type LaunchFieldType = 'text' | 'textarea' | 'list' | 'select' | 'bool' | 'extra'`
  - `type NormalizedField = 'model' | 'effort' | 'posture' | 'instructions' | 'mcp' | 'toolAllow' | 'toolDeny' | 'extraArgs'`
  - `interface LaunchRow { key: string; type: LaunchFieldType; normalized?: NormalizedField; options?: Array<{ value: string; posture?: Posture | null; labelKey?: string; danger?: boolean }>; suggestions?: string[]; negatable?: boolean; danger?: boolean; accumulate?: boolean; flag?: string; negFlag?: string; labelKey: string; hintKey?: string }`
  - `interface LaunchSection { eyebrow: string; rows: LaunchRow[] }`
  - `interface LaunchCatalog { sections: LaunchSection[]; reservedFlags: string[] }`
  - `type ClientLaunchConfig = Record<string, string | boolean | string[]>`
  - `interface ConfigKeyDef` = today's `SettingDef` (same fields), plus `danger?: boolean`
  - `interface ConfigDescriptor { files: Array<{ id: string; path: string; format: 'json' | 'toml' | 'yaml' }>; groups: string[]; known: ConfigKeyDef[]; ownedKeys: string[]; writable: string[] }`
  - `interface ClientSettings { launch: LaunchCatalog; config: ConfigDescriptor | null }`
  - `visibleLaunchSections(settings: ClientSettings, gates: CapabilityGates): LaunchSection[]` — drops a normalized row whose gate is off (`effort` ← `effortField`, `instructions` ← `environmentDoc`, `mcp` ← `mcpVerbs`, `toolAllow`/`toolDeny` ← a new gate `toolFields` = `toolRestriction !== 'none'`, added to `capabilityGates()` with its row in `tests/capability-table-consumers.test.ts`), filters posture options to `posture === null || gates.postures.includes(posture)`, and drops a section left empty.

- [ ] **Step 1: Write the failing tests:** a catalog with an `effort` row and gates with `effortField.on === false` loses that row, not disables it; a posture option `plan` disappears when `gates.postures` lacks it and a `posture: null` option stays; a section whose rows all drop is gone; a row with no `normalized` is never dropped by gates.
- [ ] **Step 2–4:** Run (FAIL), implement, run (PASS).
- [ ] **Step 5: Commit** `feat(T545 D5): the launch-catalog and config-descriptor vocabulary`.

### Task 3: Claude's data moves behind its adapter

**Files:**

- Create: `src/main/providers/claude/launch-catalog.ts` (today's `SECTIONS`, `DENYLISTED_FLAGS` as `reservedFlags`, the accumulate keys as `accumulate: true`, each row's `flag` from `claude-args.ts`), `src/main/providers/claude/config-descriptor.ts` (today's `SETTINGS_CATALOG`, `knownTopLevelKeys`' owned keys, `writable` = today's allowlist, path from `claudeSettingsPath()`)
- Modify: `src/main/providers/claude/adapter.ts` (statics carry `settings`), `src/main/claude-settings.ts` (`ALLOWED_SETTINGS_PATHS` built from the descriptor's `writable`), `src/main/clients-ipc.ts` (unchanged shape; `settings` rides `ClientInfo`), `src/renderer/src/components/claude-config-catalog.ts` (keeps `getAtPath`, `knownTopLevelKeys(descriptor)`, `catalogPaths(descriptor)`; the catalog constant is gone)
- Test: `tests/claude-settings-descriptor.test.ts`; existing `tests/claude-config-catalog.test.ts`, `tests/claude-settings-allowlist.test.ts` move to read the descriptor

- [ ] **Step 1: Write the failing tests:** the descriptor's `writable` equals Task 1's pinned allowlist; every `known` path is in `writable` and no `ownedKeys` path is; the catalog's `reservedFlags` equals `DENYLISTED_FLAGS`; every row key is a `ClaudeBootConfig` key; the posture row's options are D-3's six in today's order with their postures.
- [ ] **Step 2–4:** Run, move the data, run. Task 1 still PASSES untouched.
- [ ] **Step 5: Commit** `refactor(T545 D5): Claude's launch catalog and config descriptor live with its adapter`.

### Task 4: The generic renderers

**Files:**

- Create: `src/renderer/src/components/ClientLaunchForm.vue` (the body of `ClaudeBootForm.vue`, iterating `visibleLaunchSections(...)` instead of `SECTIONS`; Claude's endpoint picker stays a slot the Claude chip fills, as it is part of Claude's "model" section today), `src/renderer/src/components/ClientConfigPane.vue` (the body of `ClaudeConfigPane.vue`, reading `descriptor` and calling `clientSettings:read/patch(provider, …)`)
- Modify: `ClaudeBootForm.vue` and `ClaudeConfigPane.vue` become thin wrappers that pass the default client's `ClientInfo.settings` (kept so every caller and the design-entity map stay valid), `src/main/claude-settings-ipc.ts` (`clientSettings:read`/`:patch` taking a provider; `claudeSettings:*` stay as aliases until D5c's caller moves), `src/preload/index.ts`, `CLAUDE.md` (design-entity map rows)
- Test: Task 1 unchanged; `tests/client-launch-form.test.ts` (a fake catalog renders its rows; a hidden normalized row is absent from the DOM)

- [ ] **Step 1: Write the failing test** for the fake catalog.
- [ ] **Step 2–4:** Run, implement, run, plus Task 1, `tests/icon-button-labels.test.ts`, `npm run typecheck`.
- [ ] **Step 5:** `/local-ci` against `origin/integration/T545-track-d`; commit `refactor(T545 D5): one launch form and one config pane, fed by the adapter`; push; draft PR D5a. No CHANGELOG entry (no visible change), stated in the PR body.

## PR D5b — launch parity for Copilot

### Task 5: design.md first, and the per-client store

**Files:**

- Modify: `design.md` §6 "Claude Boot" (renamed "Launch options": the client chips at the top with two or more clients, the "<client> options" section heading, the rule that an undeclared field is hidden), §6 "New session dialog" (Advanced shows the chosen client's form), §6 "Startup dialog". No new token.
- Modify: `src/main/claude-boot.ts` (`getClientConfig(provider, scope, folder?)`, `setClientConfig(...)`, `getResolvedClientConfig(provider, folder)`; the default client reads and writes today's top-level keys), `src/main/claude-config.ts` IPC (`clientBoot:get/set/getResolved`), `src/preload/index.ts`, `src/renderer/src/stores/claudeBoot.ts`
- Create: `sanitizeClientLaunchConfig(catalog: LaunchCatalog, raw: unknown): ClientLaunchConfig` in `src/shared/client-settings.ts`
- Test: `tests/client-boot-store.test.ts`

- [ ] **Step 1: Write the failing tests:** saving Copilot's global config writes `clients.copilot.global` and leaves Claude's top-level keys byte-identical (fixture file diff); a Claude-only file round-trips byte-identical; an unknown key, a list where a bool is due, or a posture value the catalog does not declare is dropped on read and on save (Review Focus 5); resolved = global ⊕ folder, with `accumulate` rows concatenated as Claude's are.
- [ ] **Step 2–4:** Run, implement, run.
- [ ] **Step 5: Commit** `feat(T545 D5): launch defaults per client in the Startup file`.

### Task 6: Copilot's launch catalog and argv

**Files:**

- Create: `src/main/providers/copilot/launch-catalog.ts` (D-4 rows, D-5 `reservedFlags`; posture options D-3)
- Modify: `src/main/providers/copilot/contract/contract.ts` (declare `--add-dir`, `--agent`, `--experimental`, `--no-experimental`, `--no-custom-instructions`, `--disable-builtin-mcps`, `--log-level`, `--allow-tool`, `--deny-tool`), `src/main/providers/copilot/launch-args.ts` (`options` and `extraArgs` applied through the catalog: `buildCatalogArgs(catalog, options)`, reserved flags stripped), `src/shared/agent-adapter.ts` + `docs/adr/0028-agent-adapter-seam.md` §4 (`LaunchRequest.options?: ClientLaunchConfig`, D-10), `src/main/agent-launch.ts` (`resolveAgentLaunch` resolves global ⊕ folder ⊕ one-shot and passes `options`, `extraArgs`, posture)
- Test: `tests/copilot-launch-catalog.test.ts`; `tests/copilot-contract.test.ts` (existing: every catalog flag is declared and in `surface.json`)

**Interfaces:**

- Produces: `buildCatalogArgs(catalog: LaunchCatalog, options: ClientLaunchConfig): string[]` (pure, in `src/shared/client-settings.ts`), `stripReserved(args: string[], reserved: string[]): string[]`.

- [ ] **Step 1: Write the failing tests:** `addDirs: ['a','b']` → `--add-dir a --add-dir b`; `experimental: false` → `--no-experimental`; `toolAllow: ['shell(git)']` → `--allow-tool shell(git)`; extra args `--resume x --foo` → `--foo` only; a saved `plan` posture with a manifest whose postures lack `plan` launches with no posture flag (Review Focus 2); the argv uses only declared flags; Claude's argv snapshot from Task 1 is unchanged.
- [ ] **Step 2–4:** Run, implement, run.
- [ ] **Step 5: Commit** `feat(T545 D5): Copilot CLI's launch options and extra arguments`.

### Task 7: The screens pick a client

**Files:**

- Modify: `src/renderer/src/components/SettingsDialog.vue` (Startup tab: client chips with two or more clients, D-6), `ClaudeBootDialog.vue` (the folder form follows the chip; D4's default-client row stays), `NewSessionDialog.vue` (Advanced renders `ClientLaunchForm` for the chosen client, inheriting its resolved config; D4's three-field block and `clientOverride` go), `src/renderer/src/lib/client-choice.ts` (`clientLaunchFields` removed or reduced to what is still read)
- i18n: `clientLaunch.optionsHeading` ("{client} options"), `clientLaunch.chooseClient`, the Copilot row labels and hints (`clientLaunch.copilot.*`), in `en.json` and `pt-BR.json`
- Test: `tests/new-session-dialog-picker.test.ts` (updated: the Copilot form shows model, effort, ask/plan/bypass, the Copilot options section and extra arguments, and no Claude-only row), `tests/settings-startup-clients.test.ts`

- [ ] **Step 1: Write the failing tests:** with one client the Startup tab and folder dialog render Task 1's snapshot; with two, a chip row appears and choosing Copilot shows "Copilot CLI options" and no Chrome/IDE rows; Start passes the one-shot `ClientLaunchConfig` for Copilot; every chip has a label.
- [ ] **Step 2–4:** Run, implement, run (plus icon labels and `typecheck:web`).
- [ ] **Step 5: Commit** `feat(T545 D5): Startup settings and the New session dialog follow the chosen client`.

### Task 8: D5b docs, live check, PR

**Files:** `docs/user/claude-boot.md` (launch options per client), `docs/user/sessions.md`, `CHANGELOG.md` (Added: "Copilot CLI sessions take their own launch options: global, per folder and per session"), `CLAUDE.md` design-entity map.

- [ ] **Step 1:** Write the docs.
- [ ] **Step 2: Live check** in the isolated instance with a scratch `COPILOT_HOME` and `HARNU_EXPERIMENTAL_CLIENTS=copilot`: Claude-only screenshots first (unchanged); then set a Copilot folder default (`--add-dir`, plan posture), start a Copilot session and read its argv from `ps`; screenshot the three screens.
- [ ] **Step 3:** `/local-ci`, push, draft PR D5b, SendMessage "agnostic-work".

## PR D5c — config parity for Copilot

### Task 9: design.md, and Copilot's descriptor

**Files:**

- Modify: `design.md` §6 "Claude config tab" (generalized: client chips with two or more clients, the read-only out-of-range line, the "Owned by Harnu" read-only rows)
- Create: `src/main/providers/copilot/config-descriptor.ts` (D-7; the path from `copilotHome()`)
- Test: `tests/copilot-config-descriptor.test.ts`: every `known` path is `writable`; `hooks` is neither `known` nor `writable`; `ownedKeys` is empty; the path honours `COPILOT_HOME`.

- [ ] Steps: test, run, implement, run, commit `feat(T545 D5): Copilot CLI's config descriptor`.

### Task 10: The span writer

**Files:**

- Modify: `package.json` (`jsonc-parser`, exact version, D-8), `src/main/claude-settings-ipc.ts` → the `clientSettings:read/patch` handlers pick the writer by descriptor (`claude-settings.ts` for the default client as today; `client-config-writer.ts` for the others)
- Create: `src/main/client-config-writer.ts` (`readClientConfig(file)`, `patchClientConfig(file, writable, patch, { readOnly })`: lock per path, atomic rename, `.backup`, span edits through `jsonc-parser`)
- Test: `tests/client-config-writer.test.ts`

- [ ] **Step 1: Write the failing tests:** fixture with a comment, a trailing comma, CRLF and an unknown nested object: setting `theme` changes exactly one span and every other byte is equal (Review Focus 1); unsetting a key removes only it; a path outside `writable` (`hooks.preToolUse`) is refused; an unparseable file is read-only and untouched; `readOnly` (out-of-range) refuses every write (Review Focus 4); temp dirs only, never `homedir()`.
- [ ] **Step 2–4:** Run, implement, run.
- [ ] **Step 5: Commit** `feat(T545 D5): edit a client's config one key at a time, keeping every other byte`.

### Task 11: The config tab follows the client

**Files:**

- Modify: `SettingsDialog.vue` (the tab is "Client config" with two or more clients that have a descriptor; chips; D-6), `ClientConfigPane.vue` (read-only banner `clientConfig.outOfRange` "{client} {version}, tested up to {max}" when `withinTestedRange` is false)
- i18n: `settings.tabs.clientConfig`, `clientConfig.outOfRange`, `clientConfig.copilot.fields.*`, both locales
- Test: `tests/client-config-pane.test.ts`

- [ ] **Step 1: Write the failing tests:** one client → Task 1's config-pane snapshot and the "Claude config" label; two → chips, Copilot's typed rows and the raw block with `hooks` read-only; out of range → no editable control and the banner.
- [ ] **Step 2–4:** Run, implement, run.
- [ ] **Step 5: Commit** `feat(T545 D5): the config tab shows each client's own settings`.

### Task 12: Known keys as declared usage, docs, PR

**Files:** `src/main/providers/contract/surface-core.ts` + `src/main/providers/copilot/contract/surface.ts` (`configKeys` from `copilot help config`), `surface.json` (regenerated from 1.0.124 under a scratch `COPILOT_HOME`), `tests/copilot-contract.test.ts` (every known key is in `configKeys`), the drift report (a removed key is `provider-break`, D-9); `docs/user/settings.md` (Client config), `CHANGELOG.md`.

- [ ] **Step 1:** Tests, run, implement, run.
- [ ] **Step 2: Live check:** in the isolated instance with a scratch `COPILOT_HOME` holding a seeded `settings.json` (with a comment), change `theme` from the pane and `diff` the file (one line); screenshot the tab with both chips.
- [ ] **Step 3:** `/local-ci`, push, draft PR D5c, `mission_link` the three PRs on `stp-6`, SendMessage "agnostic-work".

## Out of scope (named so nobody builds it here)

Antigravity and Codex adapters and their catalogs; Harnu's environment doc and MCP server inside a Copilot session (their normalized fields stay hidden while the manifest says `none`); moving Claude's config writer to the span editor (D-8 follow-up); TOML and YAML writers (the descriptor names the format; no shipped client needs one yet); a status-line or telemetry source for Copilot (RFC §5.13 "Telemetry", a separate unit); the Scheduler's `provider` (D6).
