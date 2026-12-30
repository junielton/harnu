# T545 E10: Measure Antigravity, and the Windows code — Implementation Plan

> **Status:** approved by the operator, 2026-12-21.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:**

- Every Antigravity job (`list`, `boot-watch`, `hook:<event>`, plus the launch preparation) has a perf case on the reference fleet, runs under its owner `adapter:antigravity.<job>`, and is measured in a committed report.
- Antigravity has its Windows code: the CLI lookup, a PowerShell twin of the hook, folder matching through `sameFolder`, its home under `%USERPROFILE%`, and its tests in the Windows CI job.
- An operator checklist exists for the hands-on Windows run.
- Until that checklist has been run, the docs and the Settings → Clients row say Windows is unverified (D-13).

**Architecture:** Mirrors D8 Tasks 2, 3, 5–8 and 9 (`docs/plans/2026-12-11-T545-D8-measure-windows-flag.md`), reusing what D8 built:

- the perf report and fold scripts (`scripts/perf/reference-fleet.mjs`, `fold-core.mjs`);
- `adapterOwner`;
- `sameFolder`;
- the `windows` CI job;
- the shape of the Copilot PowerShell hook (`COPILOT_HOOK_PS1`).

One difference from Copilot: Antigravity's hook must **print** its deny and exit 0, because `agy` fails open on a hook error (E4).

**Tech Stack:** TypeScript (Electron main), vitest perf harness, PowerShell 5.1 (Windows PowerShell; also runs under `pwsh`), GitHub Actions `windows-latest`.

**Spec:** `docs/plans/2026-12-12-T545-E-antigravity-adapter.md` §E10, D-13, P-15. `docs/plans/2026-12-11-T545-D8-measure-windows-flag.md`. `docs/dev/performance-contract.md` (P1, P8, P9). `docs/dev/windows-check-T545-copilot.md`.

## Decisions recorded for this unit

| #     | Question                                                                                                        | Answer                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E10-1 | How does the hook run on Windows, where `agy` runs a `command` through `cmd.exe` (P-15) and cannot run a `.sh`? | **A PowerShell twin** (operator, 2026-12-21). On `win32` Harnu writes `harnu-hook.ps1`. It keeps the same contract: the nonce proof, the exact reply allow-list, and on any failure it prints a deny and exits 0. The group's command is `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "<dir>\harnu-hook.ps1" <Event>`. It mirrors Copilot's D8 twin, and is unit-tested by running the `.ps1` under `pwsh` on the Windows CI job. |
| E10-2 | The size of the Antigravity part of the reference fleet.                                                        | **Not asked: the main plan settles it** ("D8 D-3's worst case"). `antigravitySessions: 10_000` conversations Harnu has bound, `antigravityLive: 15`.                                                                                                                                                                                                                                                                                                      |
| —     | The hands-on Windows run, and the flag lift.                                                                    | **Out of this unit**, by the operator's request. The checklist is written here; someone with a Windows machine runs it later. The flag lift is the operator's decision, in its own PR.                                                                                                                                                                                                                                                                    |

**Amendment to E10-1 (2026-12-22, leader's delta 1 to step stp-5).** The group's command names
Windows PowerShell by its full path, `<SystemRoot>\System32\WindowsPowerShell\v1.0\powershell.exe`,
with the same arguments; the program is unchanged, only how it is found. **Why:** `cmd.exe` looks in
the current folder before `PATH`, so if `agy` on Windows started a hook in the workspace (unverified),
a bare `powershell` could run a project's own file, which could print an allow. The path is resolved
when the group is written, not left as `%SystemRoot%`, because an unset variable stays in the line as a
relative folder name. It is unquoted (`cmd /c` mangles a line that starts with a quote and holds more),
so a `SystemRoot` that is missing, not on a drive, or holding a space or a `cmd.exe` sign writes no
group, with a log line. Where Task 4 below says `powershell …`, read the full path.

## Global Constraints

- Branch `feat/T545-E10-antigravity-measure-windows`, cut from `origin/integration/T545-track-d` after E6 and E8 have merged into it (the main plan's ordering), PR base `integration/T545-track-d`. Rebase, never merge. Never merge the PR.
- A perf case that breaks P1, the CPU budget, P4 or the reads budget is never floored. **Stop and report the measured figures to the operator** with the case id, then fix it in this unit once they have answered. Choosing between a cache, a smaller page and a slower tick is the operator's decision.
- Claude's figures must not move: D8's `compareClaude` rule (counters equal, cost within `max(1.25×, +8 ms)`) against a fresh `baseline` run at the base commit.
- The Windows code changes nothing on macOS or Linux. Every `win32` branch takes `platform` as a parameter, so it is tested on every OS.
- The PowerShell script never puts the token in its output, never sends through a proxy, and never exits non-zero.
- No test resolves the real home, `%USERPROFILE%` or `%LOCALAPPDATA%`.
- English only. `CHANGELOG.md`, `docs/user/settings.md`, `docs/dev/performance-contract.md` and the new report and checklist, all in this PR. `docs/harnu-features.md` does not change: no verb, ACK or offer changes; the PR carries the `no-awareness` label.

## Review Focus

1. **A Windows user folder with a space or an apostrophe** (`C:\Users\José O'Neil\AppData\Roaming\Harnu\antigravity`). The group's command must still run the script. It is double-quoted for `cmd.exe`, and `-File` passes it to PowerShell whole (Task 4).
2. **A script path containing `%` or `"`.** `cmd.exe` expands `%NAME%` even inside double quotes, and `"` cannot be quoted at all. Harnu does not write the group then: the state reads `missing` with a log line naming the reason, and approvals stay in the client (Task 4).
3. **Harnu started from Git Bash on Windows, where `HOME` is set.** `agy` is a Go program and reads `%USERPROFILE%` on Windows (Go's `os.UserHomeDir`). Harnu must look for `.gemini` there too, not under `HOME` (Task 5).
4. **A body with non-ASCII text** (a file name in a tool call). PowerShell 5.1 reads stdin in the console code page unless told otherwise. The script must forward UTF-8 bytes unchanged (Task 4).
5. **The 10 000-conversation refresh.** It stats one folder per bound conversation every 30 s. If that breaks a budget, the operator chooses the fix (Global Constraints) (Task 2).

---

### Task 1: Antigravity conversations in the reference fleet

**Files:**

- Modify: `tests/perf/support/scale-fixture.ts`:
  - `ScaleSpec` gains `antigravitySessions: number` (conversations Harnu bound, each with its `brain/<id>/` folder) and `antigravityLive: number` (launched rows still held).
  - `REFERENCE_SCALE` gains `antigravitySessions: 10_000`, `antigravityLive: 15`.
  - `scaled()` gives `f(spec.antigravitySessions)` and `f(spec.antigravityLive, 3)`.
  - `FixtureOptions` gains `antigravity?: boolean`.
  - `ScaleFixture` gains `antigravityBrainRoot: string`, `antigravityOwned: OwnedConversation[]` and `antigravityLiveIds: string[]`.
  - Add `export const antigravityIdOf = (n: number): string`, a UUID built from `n` in the same way as `copilotIdOf`, but with the version nibble `4` and a different fixed middle (`-a000-4000-8000-`), so the two never collide.
  - `buildAntigravity(root, spec, folders)` makes `brain/<id>/` for each id, with one `overview.txt` of 64 bytes. Every 10th id is left out (the conversation was bound, but `agy` never wrote its folder). `boundAt` is `Date.UTC(2026, 11, 1, 9) + n * 1000`. `cwd` cycles through the fixture's folders. Live ids are the last `antigravityLive`.
  - Build it only with `{ antigravity: true }`. Otherwise the folder is empty and the arrays are `[]`.
- Test: create `tests/perf/scale-fixture-antigravity.test.ts`. It runs in the unit suite at `scaled(REFERENCE_SCALE, 0.01)`.

- [ ] **Step 1: Write the failing tests.**
  - The brain folder holds `antigravitySessions - floor((antigravitySessions + 9) / 10)` folders.
  - `listAntigravitySessions(root, owned, { limit: 1000 })` returns `min(present, 1000)` rows.
  - The Claude part of the fixture (every path and byte under `projectsRoot`) hashes the same as a fixture built without `{ antigravity: true }`, as D8's Copilot fixture test does.
  - `antigravityIdOf(0)` is not `copilotIdOf(0)`.
- [ ] **Step 2: Run** `npx vitest run tests/perf/scale-fixture-antigravity.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** as described under Files.
- [ ] **Step 4: Run** the same command, plus `npx vitest run tests/perf/scale-fixture-copilot.test.ts tests/perf/growth.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `test(T545 E10): the reference fleet holds Antigravity conversations`.

### Task 2: A perf case for every Antigravity job

**Files:**

- Create: `tests/perf/antigravity-cases.ts`, exporting `ANTIGRAVITY_MAIN_CASES: PerfCase[]`. Every case has `fixture: { antigravity: true }` and `thread: 'main'`.

  | id                                  | `describes`                                                                                                                        | Body                                                                                                                                                                                                                                                                                                                                              |
  | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `main/antigravity-sessions-refresh` | `Antigravity listing refresh (every 30 s): one stat per bound conversation, keeps ${MAX_SESSIONS} rows, swaps them into the fleet` | `refreshProviderSessions('antigravity', { providers: () => ['antigravity'], manifest: async () => ANTIGRAVITY_MANIFEST, list: (_p, req) => listAntigravitySessions(root, owned, req), liveNativeIds: () => live, apply })`, as Copilot's `refreshCase`. `ANTIGRAVITY_MANIFEST` is the defaults with `cliVersion: '1.6.1'`.                        |
  | `main/antigravity-boot-watch`       | `Antigravity first-event watch: every live launch armed at its first prompt and heard from its first hook`                         | A `createSignalMonitor` with real timers and `countsFrom: () => 'first-prompt'`. For each live id, observe `session.started` with `promptSubmitted: true`, then `identity.bound`, then one `state.changed` from a hook. Await until every entry is heard (10 s cap).                                                                              |
  | `main/antigravity-hook-burst`       | `100 Antigravity hook bodies per live session through the real route and fold`                                                     | For each live id, 100 bodies cycling `PreInvocation`, `PreToolUse`, `PostToolUse`, `PostInvocation`, `Stop`. Each is built from the E0 fixture of that event with `conversationId` replaced, wrapped as `{harnuRow, event}`, and sent through `routeAgentHook('antigravity', event, body, { normalizeHook: normalizeAntigravityHook }, onEvent)`. |
  | `main/antigravity-launch-prep`      | `Antigravity launch preparation: stamp check, hooks.json group check, argv`                                                        | For each live id, `adapter.launch(...)` over a temp `hooks.json` that holds Harnu's group plus 20 other groups (about 8 KB). The adapter gets a fake `runFile` that answers `--version` and `--help` from the 1.6.1 fixtures, so after the first launch the probe is a stamp check.                                                               |

- Modify: `tests/perf/cases.ts`. `ALL_CASES` becomes `[...MAIN_CASES, ...COPILOT_MAIN_CASES, ...ANTIGRAVITY_MAIN_CASES, ...RENDERER_CASES]`.
- Modify: `src/main/providers/antigravity/adapter.ts`. Wrap `spec()`'s body in `withOwner(adapterOwner(ANTIGRAVITY_PROVIDER_ID, 'launch'), 'job', …)`. The `list`, `hook:<event>` and `boot-watch` owners already exist (`session-store.ts`, `hook-bridge.ts`, `session-signal.ts`).
- Modify: `tests/perf/timer-coverage.perf.ts`, only if it lists `providers/antigravity/*` files as uncovered. Then move them to `COVERED`.
- Modify: `docs/dev/performance-contract.md`, P8/P9. Add the four ids and owners to the adapter table.
- Test: `tests/stall-owner-adapter.test.ts`. Add: a stall injected inside `listAntigravitySessions`, inside `routeAgentHook('antigravity', 'PreToolUse', …)` and inside the adapter's `spec()` is attributed to `adapter:antigravity.list`, `adapter:antigravity.hook:PreToolUse` and `adapter:antigravity.launch`.

- [ ] **Step 1: Write the failing owner tests** in `tests/stall-owner-adapter.test.ts`.
- [ ] **Step 2: Run** `npx vitest run tests/stall-owner-adapter.test.ts`. Expected: FAIL for `launch`; the other two may already pass.
- [ ] **Step 3: Implement** the `launch` owner.
- [ ] **Step 4: Run** it again. Expected: PASS.
- [ ] **Step 5: Add the four cases.** Run `npm run test:perf`. Expected: every case within its budgets. If one is not, stop and report as the Global Constraints say. Do not change a budget.
- [ ] **Step 6: Commit** `perf(T545 E10): every Antigravity job has a perf case and a named owner`.

### Task 3: The reference-fleet run and the report

**Files:**

- Create: `docs/studies/T545-E10/` (run files) and `docs/studies/T545-E10-reference-fleet.md` (the report).

- [ ] **Step 1:** `node scripts/perf/reference-fleet.mjs --ref origin/integration/T545-track-d --runs 5 --label baseline --out docs/studies/T545-E10`. This is the base without E10.
- [ ] **Step 2:** `node scripts/perf/reference-fleet.mjs --runs 5 --label integration-flag-off --out docs/studies/T545-E10`.
- [ ] **Step 3:** `node scripts/perf/reference-fleet.mjs --runs 5 --label integration-antigravity --env HARNU_EXPERIMENTAL_CLIENTS=antigravity --out docs/studies/T545-E10`.
- [ ] **Step 4:** `node scripts/perf/reference-fleet.mjs --compare docs/studies/T545-E10/baseline.folded.json docs/studies/T545-E10/integration-flag-off.folded.json`. Expected: every Claude row `match`. If one is not, stop and report it.
- [ ] **Step 5: Write the report**, from the committed files only:
  - the machine (`sw_vers`, CPU, `node -v`) and the SHAs;
  - the commands;
  - one table per configuration: case, busy run, CPU, cost, fs calls, reads, growth, verdict;
  - the Claude comparison;
  - one paragraph per Antigravity job: how often it runs (refresh: every 30 s; boot-watch: once per launch; hooks: per event; launch-prep: per launch) and its measured cost per run.
  - Say plainly that there is **no live stall-monitor run** for Antigravity. `agy`'s sign-in follows `HOME`, the live run's `HOME` is the fixture's, and nobody signs in (D-10). The perf cases run the real code over the real file layout.
- [ ] **Step 6: Commit** `docs(T545 E10): Antigravity measured on the reference fleet`.

### Task 4: The hook on Windows: a PowerShell twin

**Files:**

- Modify: `src/main/providers/antigravity/hook-script.ts`:
  - Add `export const ANTIGRAVITY_HOOK_PS1: string`, written for Windows PowerShell 5.1 (it also runs under `pwsh`), modelled on `COPILOT_HOOK_PS1`:
    - `$ErrorActionPreference = 'Stop'`, with the whole body in `try { … } catch { Fail }`.
    - `[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)` and the same for `OutputEncoding`. Then read stdin with `[Console]::In.ReadToEnd()`.
    - The event comes from `$args[0]`. The same event table as the bash script, including E6's `force_ask` and E8's `SessionStart` path if they have landed (read `hook-script.ts` on the rebased branch and mirror every case).
    - `$env:HARNU_ANTIGRAVITY_ROW` must match `^[A-Za-z0-9-]+$`. The endpoint file's first line must be `<port> <token>`, with digits and `[A-Za-z0-9-]` respectively.
    - The request is an `HttpWebRequest` to `http://127.0.0.1:<port>/agent/antigravity/<token>/<event>`, with `Proxy = $null`, `Timeout` and `ReadWriteTimeout` equal to the bash `max` in ms, a 16-byte nonce from `RandomNumberGenerator`, and the nonce header. The body is UTF-8 `{"harnuRow":"<row>","event":<stdin or null>}`.
    - The proof header must equal the nonce. Then the body is checked against the same allow-list and shape rules as the bash script, using `-ceq` and `-cmatch` with anchored patterns. For a deny's reason: once `\\` and `\"` are removed, there is no `"` left.
    - `Fail` writes `HARNU_UNREACHABLE_DENY` for a gate and `{}` otherwise, with `[Console]::Out.Write`, then `exit 0`. There is **no `exit 2`** anywhere.
    - The token is never written to stdout or stderr.
  - `writeAntigravityHookScript(dir, platform = process.platform)` also writes `harnu-hook.ps1` when `platform === 'win32'`, with the same atomic rename. It returns `{ sh: string; ps1: string | null }`. Update its callers.
- Modify: `src/main/providers/antigravity/hook-file.ts`:
  - `harnuHookGroup(scriptPath, platform = process.platform)`. On `win32`, the handler command is `` `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${ps1Path}" ${event}` ``, where `ps1Path` is `scriptPath` with `.sh` replaced by `.ps1`.
  - Export `unsafeForCmd(path: string): string | null`. It returns `'percent'` for `%` and `'quote'` for `"`, otherwise null. `ensureHarnuGroup` returns `'missing'` without writing when it is not null, and logs `` `[antigravity] not writing Harnu's hook group: the script path holds a ${reason} sign, which cmd.exe cannot pass` ``.
  - `checkHarnuGroup` compares against `harnuHookGroup(scriptPath, platform)`, so a group written on Windows reads `installed` on Windows.
- Modify: `src/main/providers/antigravity/hook-launch.ts`. Pass `process.platform` through `AntigravityHookDeps.platform` (default `process.platform`), so tests can inject `win32`.
- Create: `tests/antigravity-hook-ps1.test.ts`, modelled on `tests/copilot-hook-ps1.test.ts`, with the same `findPowerShell()`:
  - Always:
    - the text never contains `exit 2` and never contains `exit 1`;
    - no output line interpolates `$token`;
    - every allow-list body in the bash script appears in the `.ps1` (parse both, compare the lists).
  - With a PowerShell found, against a local server:
    - a gate answered `{"decision":"auto_approve"}` with the right proof prints exactly that;
    - a missing proof header, a closed port, a 403 and a malformed endpoint file each print a `deny` and exit 0, within 12 s;
    - a server that hangs prints a deny within 12 s;
    - an observation event prints `{}`;
    - a body with `"name":"naïve.txt"` reaches the server as the same UTF-8 bytes;
    - stderr never contains the token.
- Extend: `tests/antigravity-hook-file.test.ts`:
  - `harnuHookGroup('C:\\Users\\José O\'Neil\\AppData\\Roaming\\Harnu\\antigravity\\harnu-hook.sh', 'win32').PreToolUse[0].hooks[0].command` equals `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "C:\Users\José O'Neil\AppData\Roaming\Harnu\antigravity\harnu-hook.ps1" PreToolUse`.
  - `darwin` is unchanged (`bash '…/harnu-hook.sh' PreToolUse`). Pin it with an inline snapshot.
  - A `%` in the path: `ensureHarnuGroup` returns `'missing'`, and the file's bytes are unchanged.

- [ ] **Step 1: Write the failing tests** above.
- [ ] **Step 2: Run** `npx vitest run tests/antigravity-hook-ps1.test.ts tests/antigravity-hook-file.test.ts tests/antigravity-hook-script.test.ts`. Expected: FAIL. On macOS the real-run cases skip when no `pwsh` is installed; to run them locally, `brew install powershell`.
- [ ] **Step 3: Implement** as described under Files.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `fix(T545 E10): Harnu's Antigravity hook runs under PowerShell on Windows`.

### Task 5: The CLI and `.gemini` on Windows, and folder matching

**Files:**

- Modify: `src/main/providers/antigravity/cli.ts`. `AgyPathDeps` gains `localAppData?: string` (default `process.env.LOCALAPPDATA`) and uses its existing `exists`. On `win32`, after `where.exe` gives no `.exe`, `findAgyPath` tries `join(localAppData, 'agy', 'bin', 'agy.exe')` (the vendor's install folder). It never returns a `.cmd` or `.ps1`.
- Modify: `src/main/providers/antigravity/paths.ts`. `antigravityHome(env, home, platform = process.platform)`. On `win32` it uses `env.USERPROFILE` when it is non-empty, otherwise `home`, and never `env.HOME`. Every caller in `paths.ts` takes and passes `platform` too.
- Modify: `src/main/providers/antigravity/contract/contract.ts`. Add a comment block after `ANTIGRAVITY_DECLARED_FLAGS` recording the Windows facts and that they are unverified until checklist W-2 and W-4: the binary at `%LOCALAPPDATA%\agy\bin\agy.exe`, `.gemini` under `%USERPROFILE%`, hooks run through `cmd.exe`.
- Modify: `src/main/providers/antigravity/session-store.ts`. `listAntigravitySessions(root, owned, req, platform = process.platform)` passes `platform` to `sameFolder` instead of reading `process.platform`.
- Test: `tests/antigravity-cli-win32.test.ts` (new), `tests/antigravity-paths.test.ts` (new), `tests/antigravity-session-store.test.ts`.

- [ ] **Step 1: Write the failing tests.**
  - `cli`, platform injected:
    - a `where` hit ending `.exe` wins;
    - no hit, with `localAppData: 'C:\\Users\\a b\\AppData\\Local'` and `exists` true for the joined path, returns `C:\Users\a b\AppData\Local\agy\bin\agy.exe`;
    - a `where` hit that is only `agy.cmd` returns null;
    - `darwin` returns exactly what it returns today (characterization over the current common paths).
  - `paths`: `antigravityHome({ HOME: 'C:\\git-home', USERPROFILE: 'C:\\Users\\a' }, 'C:\\Users\\a', 'win32')` is `C:\Users\a\.gemini` (use `path.win32.join` in the test's expectation). On `darwin`, `HOME` still wins.
  - `session-store`: on `win32`, `req.cwd: 'c:\\work\\x'` matches an owned conversation with `cwd: 'C:\\work\\x\\'`. On `linux`, `/work/X` does not match `/work/x`.
- [ ] **Step 2: Run** `npx vitest run tests/antigravity-cli-win32.test.ts tests/antigravity-paths.test.ts tests/antigravity-session-store.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** as described under Files.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `fix(T545 E10): find agy and its .gemini folder on Windows, and match its folders the Windows way`.

### Task 6: Windows CI, "Windows unverified" in the row and the docs, the checklist

**Files:**

- Modify: `.github/workflows/ci.yml`, job `windows`. Add `tests/antigravity-` to the `npx vitest run` list. A test that runs the bash script (`tests/antigravity-hook-script.test.ts`) gets `describe.skipIf(process.platform === 'win32')` with the comment `// The .sh is never used on Windows; tests/antigravity-hook-ps1.test.ts covers the twin.` Every other Antigravity test must pass on `windows-latest`. Fix any that fails because of a hard-coded `/` by using `path.join` in the test, never by skipping it.
- Modify: `src/shared/agent-adapter.ts`. `ClientStatics` gains `unverifiedPlatforms?: readonly NodeJS.Platform[]`, and `ClientInfo` gains `unverifiedHere: boolean`.
- Modify: `src/main/adapter-registry.ts`. `clientInfos()` sets `unverifiedHere: f.statics.unverifiedPlatforms?.includes(process.platform) ?? false`.
- Modify: `src/main/providers/antigravity/adapter.ts`. `ANTIGRAVITY_CLIENT_STATICS.unverifiedPlatforms = ['win32']`, with the comment `// D-13: until docs/dev/windows-check-T545-antigravity.md has been run on Windows.`
- Modify: `design.md` §6 Settings → Clients, first, in the same commit. A client not yet checked on this OS shows one line under its version, `text-warning`. No new token.
- Modify: `src/renderer/src/components/ClientsPane.vue`. When `c.unverifiedHere`, show `t('clients.pane.unverifiedHere')` as a `SettingHint` with `text-warning` (`data-test="unverified-here"`).
- i18n (en below; pt-BR: translate each English string into `pt-BR.json` under the same key, using the words the existing `pt-BR.json` already uses for the same terms (CLAUDE.md, i18n).):
  - `clients.pane.unverifiedHere`: en `Not yet checked on this system. It may not work here.`
- Docs:
  - `docs/user/settings.md`, the Antigravity paragraph: "Antigravity CLI has not been checked on Windows yet. Harnu has the Windows code, but nobody has run it on a Windows machine, so it may not work there."
  - `CHANGELOG.md`, `### Fixed`: "Antigravity CLI (experimental) has its Windows code: Harnu finds `agy` in its Windows install folder, and its approval hook runs under PowerShell. It has not been checked on a Windows machine yet, and Settings → Clients says so on Windows."
- Checklist: `docs/dev/windows-check-T545-antigravity.md` was written in the plans PR, beside this plan. Read it against the code as built. Where a command, a copy string or a file name differs, correct the checklist in this task. Its items W-1 to W-12 stay.
- Test: `tests/clients-pane.test.ts`, `tests/adapter-registry-experimental.test.ts`.

- [ ] **Step 1: Write the failing tests.**
  - `adapter-registry-experimental`: with `process.platform` stubbed to `win32` (`vi.spyOn(process, 'platform', 'get')`), the Antigravity row has `unverifiedHere: true` and the Copilot row `false`. On `darwin` both are false.
  - `clients-pane`: `unverifiedHere: true` renders `[data-test="unverified-here"]` with the English copy.
- [ ] **Step 2: Run** `npx vitest run tests/adapter-registry-experimental.test.ts tests/clients-pane.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the field, the row line, the CI list and the docs, and correct the checklist where the code differs.
- [ ] **Step 4: Run** the same command, plus `npm run typecheck`, `npx vitest run tests/i18n-parity*.test.ts tests/icon-button-labels.test.ts`. Push the branch, and check that the `windows` job is green on `windows-latest`. If it is not, fix the failing test (Files, above) and push again.
- [ ] **Step 5: Commit** `feat(T545 E10): Antigravity's Windows checklist, and Windows named unverified until it runs`.

### Task 7: Local CI and the PR

- [ ] Run the `local-ci` skill against `origin/integration/T545-track-d`. Fix every red gate. Rebase if behind.
- [ ] Push. `gh pr create --base integration/T545-track-d --title "T545 E10: Measure Antigravity, and its Windows code" --label no-awareness`. The body links the report and the checklist, says the hands-on Windows run and the flag lift are not in this PR, and lists E10-1. Do not merge.

## Not in E10 (named)

- **The hands-on Windows run.** It needs someone with a Windows machine. `docs/dev/windows-check-T545-antigravity.md` (written in the plans PR) is what they run. Until then `unverifiedPlatforms: ['win32']` stays, and so does the docs' sentence. Removing both is a one-line change once the checklist passes.
- **Lifting the flag:** the operator's decision, in its own PR, later.
- **A live stall-monitor run for Antigravity:** it would need a signed-in `agy` under the fixture's `HOME` (Task 3, step 5).
