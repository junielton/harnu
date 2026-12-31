# T545 E7: Choosing Antigravity in Harnu — Implementation Plan

> **Status:** approved by the operator, 2026-12-21.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With the experimental flag on, the operator can pick Antigravity CLI everywhere they pick Copilot:

- the New session dialog;
- the `+` client menu;
- Settings → Clients, which gives it a row, an install command and a capability matrix column;
- the Startup dialog, which shows only the launch fields Antigravity declares;
- an Antigravity tab in the config screen, which edits only Harnu-known keys of `~/.gemini/antigravity-cli/settings.json`, byte for byte.

Settings → Clients also names the global `hooks.json` Harnu writes, and says what state Harnu's group is in. A Scheduler worker on Antigravity is refused, with the reason.

**Architecture:** Mirrors D4, D5b and D5c (Copilot):

- `ANTIGRAVITY_CLIENT_STATICS.settings` gains a launch catalog (`launch-catalog.ts`) and a config descriptor (`config-descriptor.ts`). The generic `ClientLaunchForm`, `ClientConfigPane` and `ClientMatrix` render them with no Antigravity code in the renderer.
- The registry stops hiding Antigravity while it is off (`listedWhenOff` goes), and gets an `installedVersion`.
- The drift job downloads the vendor's settings schema and records its keys, so a dropped key shows up as drift.
- One provider-neutral addition carries the hook-file state to the renderer: `ClientInfo.hookFile`.

**Tech Stack:** TypeScript (Electron main, Vue 3 renderer), `jsonc-parser` (through `client-config-writer.ts`), GitHub Actions, vitest.

**Spec:** `docs/plans/2026-12-12-T545-E-antigravity-adapter.md` §E7, P-12. Mirrors `docs/plans/2026-12-10-T545-D2-D4-client-choice.md` (D4) and `docs/plans/2026-12-10-T545-D5-settings-parity.md` (D5b launch catalog, D5c config descriptor). ADR-0028 §5.13.

## Decisions recorded for this unit

Asked one at a time on 2026-12-21. The answers are the operator's.

| #    | Question                                                                                                            | Answer                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E7-1 | Antigravity has no `--mode` for "ask before each tool call". Offer an **Ask** posture?                              | **Yes, through `--settings`.** The `ask` posture launches with the one argument `--settings={"agentMode":"","toolPermission":"request-review"}`: default mode, every tool call reviewed. `--settings` is already declared. The contract test pins this exact argv.                                                                                                                                                    |
| E7-2 | Which `settings.json` keys does the config tab edit?                                                                | **A short, safe set.** Editable: `model`, `agentMode`, `toolPermission`, `notifications`, `showThinking`, `verbosity`, `colorScheme`, `editorMode`, `historySize`, `allowNonWorkspaceAccess`, `enableTerminalSandbox`. `permissions` and `trustedWorkspaces` are shown read-only in the raw block. Every other key is kept byte for byte and gets no row.                                                             |
| E7-3 | `agy` documents no key list in its help, so the drift job cannot see a key disappear. How should it watch the keys? | **The drift job fetches the schema.** It downloads `https://antigravity.google/schemas/v1/settings.json` and records its top-level property names as `surface.json` `configKeys`. A known key that disappears files `provider-break`. The contract test checks that every known key is in the committed `configKeys`. If the download fails (a 404 or any other error), the report says so and the job does not fail. |

## Evidence for P-12 (signed out, scratch `HOME`, 2026-12-21, `agy` 1.6.1)

The real `~/.gemini` was not touched. After each probe, `find ~/.gemini -newer <stamp>` printed nothing.

- **Launch flags, from `agy --help`:** `--add-dir` (repeatable), `--agent`, `--effort`, `--mode`, `--model`, `--sandbox`, `--project`, `--new-project`, `--log-file`, `--remote-agent`, `--remote-control`, `--hub`, `--hub-port`, `--server`, `--no-server`, `--settings`, `--dangerously-skip-permissions`, plus the session and print flags Harnu owns (listed under Task 1).
- **The parser is Go-style:**
  - `-model=x --version` printed the version: a single-dash long flag is read like the double-dash one.
  - `-cp` was refused (`flags provided but not defined: -cp`): short flags do not cluster.
  - `--conversation x` and `--conversation=x` are both accepted.
- **`--settings` is checked before sign-in,** so a signed-out run can test it:

  | Argument                                                    | Result                                                                                           |
  | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
  | `{"agentMode":"","toolPermission":"request-review"}` (E7-1) | accepted: the run went on to "Authentication required"                                           |
  | `{"bogusKey":1}`                                            | `Error: --settings: unknown setting "bogusKey"`                                                  |
  | `{"agentMode":"nope"}`                                      | `Error: --settings: invalid value for setting "agentMode": agentMode: unrecognized value "nope"` |
  | `{"hooks":{}}`                                              | `Error: --settings: unknown setting "hooks"`                                                     |
  | `[1]`                                                       | read as a file path: `Error: reading --settings file: open [1]: no such file or directory`       |

  Each of the eleven editable keys, `permissions` and `trustedWorkspaces`, with a valid value, was also accepted. The value checks are strict:
  - `{"colorScheme":"my-custom"}` → `invalid value for setting "colorScheme": colorScheme: unrecognized value "my-custom"`, although the schema allows a custom name. So the tab offers only the nine named schemes.
  - `{"historySize":-2}` → `value -2 is invalid (must be >= -1)`.
  - `{"notifications":"yes"}` → `invalid value "yes"`: types are checked too.
  - `{"effort":"low"}` → `unknown setting "effort"`: effort is a launch flag only, so the tab has no effort row.
  - `sharedServer` (used by E6's live check) is accepted.

  The full table is in `docs/studies/T545-E7-antigravity-settings-probe.md` (Task 4 commits it).

- **The settings file** is `~/.gemini/antigravity-cli/settings.json` (vendor settings page). Only non-default values are saved; the file is mode `0600`; unknown keys are kept. There is no workspace settings file.
- **The schema** (`https://antigravity.google/schemas/v1/settings.json`, HTTP 200, `application/json`, JSON Schema 2020-12, `additionalProperties: true`) has 42 top-level properties. The eleven editable keys, as it defines them:

  | Key                       | Type    | Values                                                             | Default          |
  | ------------------------- | ------- | ------------------------------------------------------------------ | ---------------- |
  | `agentMode`               | enum    | `""`, `accept-edits`, `auto`, `plan`                               | `auto`           |
  | `toolPermission`          | enum    | `request-review`, `proceed-in-sandbox`, `always-proceed`, `strict` | `request-review` |
  | `model`                   | string  |                                                                    | `""`             |
  | `notifications`           | boolean |                                                                    | `false`          |
  | `showThinking`            | boolean |                                                                    | `false`          |
  | `verbosity`               | enum    | `high`, `medium`, `low`                                            | `medium`         |
  | `colorScheme`             | string  | nine named schemes, or a custom name                               | `terminal`       |
  | `editorMode`              | enum    | `default`, `vim`                                                   | `default`        |
  | `historySize`             | integer | minimum -1                                                         | `2000`           |
  | `allowNonWorkspaceAccess` | boolean |                                                                    | `false`          |
  | `enableTerminalSandbox`   | boolean |                                                                    | `false`          |

- **Install commands** (vendor install page):
  - macOS and Linux: `curl -fsSL https://antigravity.google/cli/install.sh | bash`
  - Windows (PowerShell): `irm https://antigravity.google/cli/install.ps1 | iex`

## Global Constraints

- Branch `feat/T545-E7-antigravity-client-choice`, cut from `origin/integration/T545-track-d`, PR base `integration/T545-track-d`. Rebase, never merge. Never merge the PR.
- The flag stays off by default, and lifting it is not in this unit. With the flag off, Antigravity now shows a row with its switch (as Copilot does), but nothing reads or writes `~/.gemini`. The install check runs only `agy --version` with Harnu's sanitized environment (`runAgy`, cwd = home).
- No Antigravity literal in `src/renderer/` (`tests/agent-adapter-seam.test.ts`). The renderer reads everything through `ClientInfo`.
- The config tab writes only through `patchClientConfig`, and only keys in `descriptor.writable`. A save leaves every other byte of the file as it was.
- Harnu never writes `permissions` or `trustedWorkspaces`.
- Every new string goes in `en.json` and `pt-BR.json` together. Read `design.md` §6 Settings → Clients first. The copy follows §8: short labels without a trailing period, sentences with one.
- English only. `CHANGELOG.md`, `docs/user/settings.md`, `docs/user/automations.md`, `docs/user/scheduler.md`, and `docs/harnu-features.md` with a marker bump, all in this PR.

## Review Focus

1. **Extra arguments that sneak in a flag Harnu owns, in Go's single-dash form** (`-conversation=x`, `-settings={…}`, `-server`). These must be stripped exactly like the `--` forms (Task 1).
2. **A config file Antigravity wrote with values Harnu's catalog does not list** (a custom `colorScheme`, `agentMode: ""`). They must display, and a save of another key must leave them as they are (Task 3).
3. **The flag off at boot, with a marker on disk from an earlier on.** Now that Antigravity is listed while off, the row's install check must not start the adapter or touch `hooks.json`. E4's `onDisabled` cleanup still runs (Task 2).
4. **`agy` missing.** The row says "Not installed" and shows the install command for this platform. The switch can still be turned on. A launch with it on is refused `MISSING_CLI` with E3's copy (Task 2).
5. **A schema download that returns HTML** (a captive portal) or invalid JSON. The drift job must report "schema unavailable", not record zero keys and flag every key as removed (Task 4).

---

### Task 1: The launch catalog, the Ask posture, and extra arguments

**Files:**

- Create: `src/main/providers/antigravity/launch-catalog.ts`
- Modify: `src/main/providers/antigravity/launch-args.ts`:
  - `ANTIGRAVITY_POSTURES` becomes `['ask', 'accept-edits', 'auto', 'plan', 'bypass']`.
  - `POSTURE_FLAGS.ask` is `` `--settings=${ANTIGRAVITY_ASK_SETTINGS}` ``.
  - Export `ANTIGRAVITY_ASK_SETTINGS = '{"agentMode":"","toolPermission":"request-review"}'`.
  - Export `ANTIGRAVITY_POSTURE_FLAG: Record<Posture, string>`: `ask` → `--settings`; `accept-edits`, `auto`, `plan` → `--mode`; `bypass` → `--dangerously-skip-permissions`. Task 2's probe uses it.
  - After the posture flag and before `--prompt-interactive`, push `...buildCatalogArgs(ANTIGRAVITY_LAUNCH_CATALOG, req.options ?? {})`, then `...stripReserved(req.extraArgs?.map(goLongToDouble) ?? [], ANTIGRAVITY_LAUNCH_CATALOG.reservedFlags, ANTIGRAVITY_VALUE_SHORT_FLAGS)`.
  - Export `goLongToDouble(a: string): string`. It returns `'-' + a` when `a` matches `/^-[A-Za-z][A-Za-z0-9-]+(=.*)?$/` (one dash, two or more name characters). Otherwise it returns `a` unchanged.
- Modify: `src/main/providers/antigravity/adapter.ts`. `ANTIGRAVITY_CLIENT_STATICS.settings = { launch: ANTIGRAVITY_LAUNCH_CATALOG, config: antigravityConfigDescriptor() }` (Task 3 creates the descriptor, so in this task set `config` to a stub descriptor with `known: []`, `writable: []` and the real file path).
- Modify: `src/main/providers/antigravity/contract/contract.ts`. Add `--add-dir`, `--agent` and `--sandbox` to `ANTIGRAVITY_DECLARED_FLAGS`, each with `usedBy: 'providers/antigravity/launch-catalog.ts (T545 E7)'`. Change `--settings`'s `usedBy` to `` `${LAUNCH}: the ask posture, as one --settings=<ANTIGRAVITY_ASK_SETTINGS> argument (plan E7-1)` ``, importing nothing (write the words; the test pins the argv itself).
- Modify: `src/renderer/src/i18n/en.json` and `pt-BR.json`: `clientLaunch.antigravity.fields.<key>.label/.hint` for every row (copy below).
- Test: `tests/antigravity-launch-args.test.ts`, `tests/antigravity-launch-catalog.test.ts` (new), `tests/antigravity-contract.test.ts`.

**Interfaces:**

- Produces: `ANTIGRAVITY_LAUNCH_CATALOG: LaunchCatalog`, `ANTIGRAVITY_VALUE_SHORT_FLAGS = ['-i', '-r']`, `ANTIGRAVITY_ASK_SETTINGS`, `ANTIGRAVITY_POSTURE_FLAG`, `goLongToDouble`.
- The catalog. Its `row()` helper is the same as Copilot's, with `P = 'clientLaunch.antigravity.fields'`. `endpoints: false`, `eyebrowPrefix: 'clientLaunch.sections'`.

  | Section    | Row (`key`, type, field)                                                                                                                                                                              |
  | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `model`    | `model` text, `normalized: 'model'`                                                                                                                                                                   |
  | `model`    | `effort` select, `normalized: 'effort'`, options `none, low, medium, high, xhigh, max`                                                                                                                |
  | `model`    | `posture` select, `normalized: 'posture'`. Options `ask`, `accept-edits`, `auto`, `plan`, `bypass` (`danger: true`), each with `posture` equal to its value and `labelKey: 'clients.posture.<value>'` |
  | `context`  | `addDirs` list, `accumulate: true`, `flag: '--add-dir'`                                                                                                                                               |
  | `context`  | `agent` text, `flag: '--agent'`                                                                                                                                                                       |
  | `tools`    | `sandbox` bool, `flag: '--sandbox'`                                                                                                                                                                   |
  | `advanced` | `extraArgs` extra, `normalized: 'extraArgs'`                                                                                                                                                          |

- `reservedFlags`, in this order:
  - Harnu's own launch: `--conversation`, `-r`, `--resume`, `-c`, `--continue`, `--prompt-interactive`, `-i`, `--settings`, `--server`, `--no-server`.
  - Every mode that is not an interactive terminal session: `-p`, `--print`, `--prompt`, `--print-timeout`, `--output-format`, `--input-format`, `--json-schema`, `--hub`, `--hub-port`, `--remote-agent`, `--remote-control`.
  - The rest: `--version`, `--help`, `-h`.

- English copy (`hint` names the flag, as Copilot's does):

  | key | label | hint |
  | ----------- | ----------------- |
  | `model` | Model | --model — any model `agy models` lists. Empty uses Antigravity's default. |
  | `effort` | Effort | --effort — how long the model thinks before it answers. |
  | `posture` | Posture | Ask reviews each tool call, Accept edits and Auto approve more on their own (--mode), Plan plans first, Bypass approves everything. |
  | `addDirs` | Extra directories | --add-dir — more directories Antigravity may read and write, one per line. |
  | `agent` | Agent | --agent — the agent to start with (`agy agents` lists them). |
  | `sandbox` | Sandbox | --sandbox — run terminal commands with restrictions. |
  | `extraArgs` | Extra arguments | Passed to agy as they are. Flags Harnu sets itself are removed. |

  pt-BR: Translate each English string into `pt-BR.json` under the same key, using the words the existing `pt-BR.json` already uses for the same terms (CLAUDE.md, i18n).

  Before you write the pt-BR labels for the postures, check the existing `clients.posture.*` keys in `pt-BR.json` and use the same words.

- [ ] **Step 1: Write the failing tests.**
  - `launch-args`:
    - `{posture:'ask'}` gives argv `['--settings={"agentMode":"","toolPermission":"request-review"}']`. Pin it with an inline snapshot.
    - `{options:{addDirs:['/a','/b'], agent:'x', sandbox:true}}` gives `['--add-dir=/a','--add-dir=/b','--agent=x','--sandbox']`.
    - `extraArgs: ['--foo','-conversation=x','--settings','{}','-server','--hub-port','4400','-cp','bar']` gives `['--foo','-cp','bar']`. `-cp` is kept: `agy` will refuse it itself, and Harnu does not guess.
    - The order is `--conversation=`, `--model=`, `--effort=`, the posture flag, catalog arguments, extra arguments, `--prompt-interactive=`.
  - `launch-catalog`:
    - every row with a `flag` names a flag in `ANTIGRAVITY_DECLARED_FLAGS`;
    - every reserved flag that appears in the 1.5.30 or 1.6.1 help fixture is listed in that help;
    - every `labelKey` and `hintKey` exists in `en.json` and in `pt-BR.json`;
    - the posture options equal `ANTIGRAVITY_POSTURES`.
  - `contract`: `--add-dir`, `--agent` and `--sandbox` are declared.
- [ ] **Step 2: Run** `npx vitest run tests/antigravity-launch-args.test.ts tests/antigravity-launch-catalog.test.ts tests/antigravity-contract.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** as described under Files and Interfaces.
- [ ] **Step 4: Run** the same command, plus `tests/client-settings*.test.ts tests/i18n-parity*.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(T545 E7): Antigravity launch options, with an Ask posture through --settings`.

### Task 2: Listed while off, installed version, install command, resume command, hook-file state

**Files:**

- Modify: `src/main/adapter-registry.ts`:
  - Remove `listedWhenOff: false` and its comment from the Antigravity entry.
  - Add `installedVersion: () => resolveAntigravityVersion()`.
  - Keep the `listedWhenOff` field and its filter: they are provider-neutral and cost nothing.
  - In `clientInfos()`, add `hookFile: enabled && adapterExists(provider) ? (adapterFor(provider).hookFile?.() ?? null) : null`.
  - Export `clientChanged(): void` (it calls `notifyClientsChanged`).
- Modify: `src/main/providers/antigravity/cli.ts`. Add `export async function resolveAntigravityVersion(): Promise<string | null>`. It resolves the path, then reads the version, and returns null when there is no binary.
- Modify: `src/shared/agent-adapter.ts`:
  - Add `export type ClientHookFileState = 'installed' | 'missing' | 'disabled' | 'changed' | 'corrupt'`.
  - Add `export interface ClientHookFile { path: string; state: ClientHookFileState }`. `path` is shown with the home folder as `~`.
  - `AgentAdapter` gains the optional `hookFile?(): ClientHookFile | null`.
  - `AdapterContext` gains the optional `clientChanged?(): void`.
  - `ClientInfo` gains `hookFile: ClientHookFile | null`.
- Modify: `src/main/providers/antigravity/hook-file.ts`. `export type HookGroupState = ClientHookFileState`, so the shared type is the only definition.
- Modify: `src/main/adapter-router.ts`. Wire `clientChanged: () => clientChanged()` into each adapter's context.
- Modify: `src/main/providers/antigravity/adapter.ts`:
  - `hookFile()` returns null while `groupState` is null. Otherwise it returns `{ path: tildify(deps.hooks.hooksFile), state: groupState }`, where `tildify` replaces a leading `homedir()` with `~`.
  - Every place that sets `groupState` calls `ctx?.clientChanged?.()` when the value changed.
  - The statics:
    - `installCommand: antigravityInstallCommand(process.platform)`. Export `antigravityInstallCommand(platform: NodeJS.Platform): string`: `win32` gives `'irm https://antigravity.google/cli/install.ps1 | iex'`; any other platform gives `'curl -fsSL https://antigravity.google/cli/install.sh | bash'`.
    - `resumeCommand: 'agy --conversation={id}'`.
- Modify: `src/renderer/src/components/ClientsPane.vue`. Under the switch, when `c.enabled && c.hookFile`, show one line (`SettingHint`, `data-test="hook-file"`) with `t('clients.pane.hookFile.<state>', { path: c.hookFile.path })`. The `installed` line uses `text-text-3`; every other state uses `text-warning`.
- Modify: `design.md` §6 Settings → Clients, first, in the same commit: a client that writes a file outside Harnu shows one line naming it and its state, under the switch. `text-text-3` when Harnu's part is in place, `text-warning` otherwise. No new token.
- i18n, `clients.pane.hookFile` (en below; pt-BR: translate each English string into `pt-BR.json` under the same key, using the words the existing `pt-BR.json` already uses for the same terms (CLAUDE.md, i18n).):

  | state       | en                                                                                                                           |
  | ----------- | ---------------------------------------------------------------------------------------------------------------------------- |
  | `installed` | Harnu keeps one hook group, harnu, in {path}.                                                                                |
  | `disabled`  | You switched Harnu's hook group off in {path}, so approvals stay in the client.                                              |
  | `missing`   | Harnu's hook group is missing from {path}. Harnu writes it again at its next start; until then approvals stay in the client. |
  | `changed`   | Harnu's hook group in {path} was edited. Harnu writes it again at its next start; until then approvals stay in the client.   |
  | `corrupt`   | Harnu cannot read {path}, so it leaves the file alone and approvals stay in the client. Fix the file, then restart Harnu.    |

- Test: `tests/adapter-registry-experimental.test.ts`, `tests/antigravity-adapter.test.ts`, `tests/antigravity-cli.test.ts`, `tests/clients-pane.test.ts`.

- [ ] **Step 1: Write the failing tests.**
  - `adapter-registry-experimental`: rewrite the `antigravity behind the flag (hidden while off)` block. Its comment changes to "T545 E7: Antigravity is listed while off, like Copilot (D4)".
    - With the flag off, `clientInfos()` lists `['claude', 'copilot', 'antigravity']`, and the Antigravity row matches `{ experimental: true, enabled: false, hookFile: null }`.
    - With the flag off, `adapterExists('antigravity')` is still false, and `knownProviders()` still lacks it, so a launch is refused `CLIENT_DISABLED`.
    - With the flag off, `probeClientInstalled('antigravity')` calls the injected `installedVersion` once and never builds the adapter (spy on `make`).
    - Keep the "flag on" and "environment variable" tests, with `hookFile` added to the expected row.
  - `antigravity-adapter`:
    - `hookFile()` is null before `start()`.
    - After `start()` with a temp `hooks.json`, it is `{ path: <temp path>, state: 'installed' }`. Inject `homedir` through deps so `~` can be checked.
    - Setting `enabled: false` in the file, then `launch()`, gives `state: 'disabled'`, and `ctx.clientChanged` was called once.
  - `antigravity-adapter`:
    - `antigravityInstallCommand('win32')` and `('darwin')` equal the two commands above.
    - `ANTIGRAVITY_CLIENT_STATICS.resumeCommand === 'agy --conversation={id}'`.
  - `antigravity-cli`: `resolveAntigravityVersion` with a fake runner printing `1.6.1` gives `'1.6.1'`, and with no binary gives null.
  - `clients-pane`:
    - An enabled client with `hookFile: {path:'~/.gemini/config/hooks.json', state:'corrupt'}` renders `[data-test="hook-file"]` with the corrupt copy and the warning class.
    - `installed` renders without the warning class.
    - A client with `hookFile: null` renders no such line.
- [ ] **Step 2: Run** `npx vitest run tests/adapter-registry-experimental.test.ts tests/antigravity-adapter.test.ts tests/antigravity-cli.test.ts tests/clients-pane.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** as described under Files.
- [ ] **Step 4: Run** the same command, plus `tests/agent-adapter-seam.test.ts tests/client-matrix*.test.ts tests/client-choice*.test.ts tests/icon-button-labels.test.ts`, plus `npm run typecheck`. Expected: PASS. The matrix and the pickers need no change: they already list every `ClientInfo` that is enabled and has a manifest.
- [ ] **Step 5: Commit** `feat(T545 E7): Antigravity CLI in Settings → Clients, the client picker and the + menu`.

### Task 3: The config tab

**Files:**

- Create: `src/main/providers/antigravity/config-descriptor.ts`. It exports `antigravityConfigDescriptor(env = process.env, home = homedir()): ConfigDescriptor`.
  - `files: [{ id: 'settings', path: join(antigravityCliDir(env, home), 'settings.json'), format: 'json' }]`.
  - `groups: ['general', 'permissions', 'interface']`.
  - `ownedKeys: []`. `writable` is the `path` of every known key.
  - `key()` and `choices()` helpers as in Copilot's descriptor, with `P = 'clientConfig.antigravity.fields'`.
  - Known keys:

    | path                      | group         | type     | default            | options / limits                                                                                                                                                                                                                                                                                                              |
    | ------------------------- | ------------- | -------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
    | `model`                   | `general`     | `text`   | —                  |                                                                                                                                                                                                                                                                                                                               |
    | `agentMode`               | `permissions` | `select` | `'auto'`           | `{value:'', labelKey:'clientConfig.antigravity.options.agentModeDefault'}`, `accept-edits`, `auto`, `plan`                                                                                                                                                                                                                    |
    | `toolPermission`          | `permissions` | `select` | `'request-review'` | `request-review`, `proceed-in-sandbox`, `strict`, `{value:'always-proceed', danger:true}`                                                                                                                                                                                                                                     |
    | `allowNonWorkspaceAccess` | `permissions` | `toggle` | `false`            |                                                                                                                                                                                                                                                                                                                               |
    | `enableTerminalSandbox`   | `permissions` | `toggle` | `false`            |                                                                                                                                                                                                                                                                                                                               |
    | `notifications`           | `interface`   | `toggle` | `false`            |                                                                                                                                                                                                                                                                                                                               |
    | `showThinking`            | `interface`   | `toggle` | `false`            |                                                                                                                                                                                                                                                                                                                               |
    | `verbosity`               | `interface`   | `select` | `'medium'`         | `high`, `medium`, `low`                                                                                                                                                                                                                                                                                                       |
    | `colorScheme`             | `interface`   | `select` | `'terminal'`       | `terminal`, `adaptive`, `light`, `dark`, `tokyo night`, `solarized light`, `solarized dark`, `colorblind-friendly light`, `colorblind-friendly dark`. A select, not a text field: 1.6.1 refuses a name outside these (Evidence). A value already in the file that is not listed still shows, as SegmentedControl's extra pill |
    | `editorMode`              | `interface`   | `select` | `'default'`        | `default`, `vim`                                                                                                                                                                                                                                                                                                              |
    | `historySize`             | `interface`   | `number` | `2000`             | `min: -1`                                                                                                                                                                                                                                                                                                                     |

- Modify: `src/main/providers/antigravity/adapter.ts`. `settings.config = antigravityConfigDescriptor()` (this replaces Task 1's stub).
- Modify: `src/main/providers/antigravity/contract/contract.ts`. `ANTIGRAVITY_DECLARED_CONFIG_KEYS` becomes the eleven known keys (`usedBy: 'providers/antigravity/config-descriptor.ts (T545 E7)'`), then `agentMode` and `toolPermission` again with `usedBy` set to the ask posture, then `permissions` and `trustedWorkspaces` with `usedBy: 'providers/antigravity/config-descriptor.ts: shown read-only, never written (plan E7-2)'`. Remove the duplicates so each key appears once, with its uses joined by `; `. Update the comment above it: the keys are now compared with the schema's keys (Task 4).
- i18n, `clientConfig.antigravity` (en below; pt-BR: translate each English string into `pt-BR.json` under the same key, using the words the existing `pt-BR.json` already uses for the same terms (CLAUDE.md, i18n).):
  - `options.agentModeDefault`: en `Default`
  - `fields.<path>.label/.desc`:

    | path                      | en label                    | en desc                                                                                  |
    | ------------------------- | --------------------------- | ---------------------------------------------------------------------------------------- |
    | `model`                   | Model                       | The model new sessions start with. Empty uses Antigravity's default.                     |
    | `agentMode`               | Agent mode                  | How much Antigravity does on its own. Default asks most often; Plan plans before acting. |
    | `toolPermission`          | Tool permission             | When a tool call needs your review. Always proceed runs every call without asking.       |
    | `allowNonWorkspaceAccess` | Files outside the workspace | Let Antigravity read and write outside the folder it was started in.                     |
    | `enableTerminalSandbox`   | Terminal sandbox            | Run terminal commands with restrictions.                                                 |
    | `notifications`           | Notifications               | Desktop notifications when Antigravity needs you.                                        |
    | `showThinking`            | Show thinking               | Show the model's reasoning as it works.                                                  |
    | `verbosity`               | Verbosity                   | How much detail Antigravity shows about each step.                                       |
    | `colorScheme`             | Color scheme                | The colors of Antigravity's terminal interface.                                          |
    | `editorMode`              | Editor mode                 | Vim key bindings in the prompt.                                                          |
    | `historySize`             | History size                | How many prompts Antigravity remembers. -1 keeps them all.                               |

- Test: `tests/antigravity-config-descriptor.test.ts` (new; the round trip calls `patchClientConfig` from `src/main/client-config-writer.ts` directly, as `tests/client-config-writer.test.ts` does), `tests/antigravity-contract.test.ts`.

- [ ] **Step 1: Write the failing tests.**
  - `config-descriptor`:
    - With `{HOME:'/h'}`, `files[0].path` is `/h/.gemini/antigravity-cli/settings.json`.
    - `writable` equals the eleven paths. `permissions` and `trustedWorkspaces` are not writable.
    - Every key's `group` is in `groups`.
    - Every `labelKey`, `descKey` and option `labelKey` exists in both locales.
  - Round trip with `patchClientConfig` on a temp copy of a fixture `tests/fixtures/antigravity/settings.sample.json`. The fixture holds `{"$schema":…, "agentMode":"", "colorScheme":"my-scheme", "permissions":{"allow":["command(ls)"]}, "trustedWorkspaces":["/w"], "someFutureKey":1}`, 2-space indented, with a trailing newline. Setting `verbosity: 'low'` changes only that line: the file equals the original with one line inserted. Writing `permissions` is refused (the writer drops a path that is not writable).
  - `agentMode` set to `''` through the writer writes `"agentMode": ""`.
  - `contract`: every declared config key is in `snapshot.configKeys` (Task 4 adds them to the snapshot; until then this test fails: that is the intended order).
- [ ] **Step 2: Run** `npx vitest run tests/antigravity-config-descriptor.test.ts tests/antigravity-contract.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the descriptor and the declared keys.
- [ ] **Step 4: Run** `npx vitest run tests/antigravity-config-descriptor.test.ts`. Expected: PASS. The contract test stays red until Task 4.
- [ ] **Step 5: Commit** `feat(T545 E7): edit Antigravity's settings.json from Harnu, known keys only`.

### Task 4: The drift job reads the settings schema

**Files:**

- Create: `src/main/providers/antigravity/contract/settings-schema.ts`. `parseAntigravitySettingsSchema(text: string): string[] | null`.
  - It returns the sorted, de-duplicated keys of `properties`.
  - It returns null when the text is not JSON, has no `properties` object, or lists no keys. HTML, a 404 body and `{}` all give null.
- Modify: `src/main/providers/antigravity/contract/surface.ts`. `buildAntigravitySurface(input)` takes an optional `settingsSchema?: string`. It sets `configKeys` from it, or `null` when it is absent or unreadable.
- Modify: `scripts/provider-drift/antigravity-drift.ts`:
  - `capture` and `check` accept `--settings-schema <path>`.
  - Missing, unreadable or unparseable: `configKeys` is null, and `summary.md` gains the line `The settings schema could not be read (<reason>), so config keys were not compared.`, where `<reason>` is `not downloaded`, `not JSON` or `no properties`.
  - It never sets a failing exit code for that.
- Modify: `.github/workflows/provider-drift.yml`, job `probe-antigravity`. Before the check step, add a step `Download the settings schema`:
  ```bash
  code=$(curl -sS -o "$RUNNER_TEMP/agy-settings-schema.json" -w '%{http_code}' --max-time 30 https://antigravity.google/schemas/v1/settings.json || echo 000)
  echo "schema_http=$code" >> "$GITHUB_OUTPUT"
  [ "$code" = 200 ] || rm -f "$RUNNER_TEMP/agy-settings-schema.json"
  ```
  The step has `continue-on-error: true`. The check step passes `--settings-schema "$RUNNER_TEMP/agy-settings-schema.json"` only when the file exists.
- Create: `tests/fixtures/antigravity/settings-schema-v1.json`. Download it once with `curl -fsSL https://antigravity.google/schemas/v1/settings.json`; it is public vendor text. Recapture `src/main/providers/antigravity/contract/surface.json` with `--settings-schema` pointing at it, so `configKeys` holds the schema's 42 names.
- Test: `tests/antigravity-settings-schema.test.ts` (new), `tests/antigravity-contract.test.ts`, `tests/antigravity-drift-script.test.ts`.
- Create: `docs/studies/T545-E7-antigravity-settings-probe.md`. It holds the signed-out `--settings` table from the Evidence section above, the command used, and the `find ~/.gemini -newer` result.

- [ ] **Step 1: Write the failing tests.**
  - `settings-schema`:
    - The fixture gives 42 keys, sorted, including `agentMode` and `trustedWorkspaces`.
    - `'<html>…'`, `'{}'`, `'{"properties":[]}'` and `''` each give null.
  - `contract`:
    - `diffAntigravitySurface(snapshot, {...snapshot, version:'1.6.2', configKeys: snapshot.configKeys!.filter(k => k !== 'verbosity')})` has `removedDeclared` containing `{kind:'config', name:'verbosity'}`.
    - `configKeys: null` and `configKeys: []` give no config removal.
  - `drift-script`:
    - Run with `--settings-schema <a file holding "<html>">`: `summary.md` contains `could not be read (no properties)`, and the run's exit code is 0.
    - Run without the flag: `summary.md` contains `(not downloaded)`.
- [ ] **Step 2: Run** `npx vitest run tests/antigravity-settings-schema.test.ts tests/antigravity-contract.test.ts tests/antigravity-drift-script.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** as described under Files.
- [ ] **Step 4: Run** the same command, plus `npx vitest run tests/provider-drift*.test.ts`. Expected: PASS, including Task 3's contract test.
- [ ] **Step 5: Commit** `feat(T545 E7): the drift watcher compares Antigravity's settings keys with the vendor schema`.

### Task 5: Scheduler refusal, docs, local CI, PR

**Files:**

- Test: `tests/scheduler-client.test.ts`. Add `const antigravity: ClientForWorker = { displayName: 'Antigravity CLI', enabled: true, manifest: { ...ANTIGRAVITY_MANIFEST_DEFAULTS, cliVersion: '1.6.1' } as CapabilityManifest }`. Then:
  - `workerClientRefusal(w({ provider: 'antigravity', model: 'x', mode: 'observe' }), antigravity, CREATE)` gives `{ code: 'HEADLESS_NOT_SUPPORTED', message: 'Antigravity CLI cannot run an automation: Harnu has no headless run for it.' }`.
  - The same for `mode: 'act'` with `EDIT`.
  - Expected: PASS at once. The refusal exists since D6; this pins it for Antigravity. The main plan's "observe/act" wording is covered because `HEADLESS_NOT_SUPPORTED` is checked first.
- Docs:
  - `CHANGELOG.md`, `### Added`: "Antigravity CLI (experimental) can be picked in the New session dialog, the + menu and Settings → Clients, with its own launch options (including an Ask posture) and a settings tab for the keys Harnu knows. Settings → Clients names the hooks file Harnu edits and whether its group is in place."
  - `docs/user/settings.md`:
    - In the Antigravity paragraph: the row, the install commands, the hook-file line and what each state means.
    - In the launch-options section: Antigravity's fields, and that Ask uses `--settings` for that session only.
    - In the config section: the eleven keys; `permissions` and `trustedWorkspaces` are read-only; everything else in the file is kept.
  - `docs/user/automations.md`, section "Automations on another client (experimental)": Antigravity cannot run an automation; the refusal's wording.
  - `docs/user/scheduler.md`: one line pointing at that section.
  - `docs/harnu-features.md`, in the `create_session` paragraph's Antigravity sentence. Add that its `posture` may be `ask`, `accept-edits`, `auto`, `plan` or `bypass`, and that an automation on `antigravity` is refused `HEADLESS_NOT_SUPPORTED`. Also extend the automations paragraph's client list. Bump the marker (next number after the base's, today's date). The harnu-awareness skill rated this agent-facing: it changes the values an agent may pass to `create_session` and which automation it can create.
- [ ] Run `npx vitest run tests/scheduler-client.test.ts`. Expected: PASS.
- [ ] **Commit** `docs(T545 E7): Antigravity client choice in the user docs, the changelog and harnu-features`.
- [ ] Run the `local-ci` skill against `origin/integration/T545-track-d`. Fix every red gate. Rebase if behind.
- [ ] Push. `gh pr create --base integration/T545-track-d --title "T545 E7: Choose Antigravity CLI in Harnu"`. The body lists E7-1 to E7-3 and the P-12 evidence. Do not merge.

## Not in E7 (named)

- Lifting the experimental flag: the operator's decision, in its own PR.
- Writing `permissions` rules from the tab: E7-2 keeps them read-only.
- A tool policy at launch (`toolPolicy`): still refused by `launch-args.ts`. The manifest declares none.
- The Windows install path lookup: E10. E7 only shows the Windows install command.
