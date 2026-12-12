# T545 D8: measure Copilot on the reference fleet, check Windows, lift the flag — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Before the Copilot client leaves the `experimentalClients` flag, (1) every job the Copilot adapter adds is measured on the reference fleet and the Claude path is shown to match today's numbers, with real figures in a committed report, (2) Copilot is made to work on Windows as far as a reading of the code shows, and a checklist lets the operator verify it on a Windows machine, and (3) the flag is lifted in a separate, final change, only on the operator's decision.

**Architecture:** The perf suite (T697) gains a machine-readable report (`PERF_REPORT=<file>`), a script that runs it N times at a pinned git ref and folds the medians, a Copilot session store in the reference fleet, and one case per Copilot job. Copilot's work runs under owners named `adapter:copilot.<job>` (contract P9), so the stall monitor names it in a live run on an isolated instance. The Windows work fixes what the code shows is missing (CLI resolution, the hook command, cwd matching) and adds a Windows CI job for the provider tests. The flag lift is a copy and default change only.

**Tech Stack:** TypeScript (Electron main), vitest (`vitest.perf.config.mts`), vite-node for scripts, PowerShell for the Windows hook, GitHub Actions `windows-latest`, Copilot CLI 1.0.124.

**Spec:** `docs/specs/T545-agent-adapter-layer.md` §5.12 (runtime cost), §8 (D8 row), §9 (Risks: Windows; provider count multiplies main-thread load), §10 item 13. `docs/dev/performance-contract.md` (P1, P3, P4, P8, P9, P11, P12, P13), `docs/dev/perf-suite.md`, `docs/dev/live-verify-second-instance.md`, `docs/adr/0028-agent-adapter-seam.md`.

**Mission:** `mnt-c26088be`, step `stp-9` ("Measure Copilot and check Windows before the flag"). Criteria: `ac-1` both clients measured, `ac-2` Claude matches today's numbers (a second session settles both), `ac-3` Windows end to end and `ac-4` the flag decision (the operator's), `ac-5` the measurement PR merged.

## Global Constraints

- **Branching (binding):** branch `feat/T545-D8-reference-fleet`, cut from `origin/integration/T545-track-d` at `384b1c0d`. Draft PRs only, `--base integration/T545-track-d`, never `main`. Rebase onto the integration branch, never merge. The worker never merges.
- **D7 dependency:** D7 (cross-client messaging, `stp-8`) is not merged. Tasks 1–8 are built now; Task 9 (the final measurement and the report) runs only after D7 is in `integration/T545-track-d` and this branch is rebased onto it.
- **Real numbers only.** Every figure in the report comes from a run recorded in the same commit (raw JSON beside it), with the git SHA, machine, OS and Node version. A number that was not measured is written "not measured", never estimated.
- **No threshold is raised to pass** (contract, "How to use this page"). A Copilot case that fails is fixed, or listed in `known-offenders.ts` with a card, and the flag stays down until the list is empty for Copilot.
- Never write under `~/.copilot` or `~/.claude`. Live runs use a generated `HOME`, a scratch `COPILOT_HOME`, an isolated Harnu instance (`--user-data-dir`, own CDP port) and `COPILOT_AUTO_UPDATE=false`. Only PIDs this work spawned are stopped.
- Seam rule (`tests/agent-adapter-seam.test.ts`): no provider literal compared outside `src/main/providers/`.
- CLAUDE.md contracts on each PR: `CHANGELOG.md`, `docs/user/` where user-visible, `docs/harnu-features.md` + marker bump where agent-facing (the Windows PR and the flag PR), `design.md` first for UI (the flag PR only), i18n keys in `en.json` and `pt-BR.json`. English only, no client identifiers. `/local-ci` against `origin/integration/T545-track-d` before review.
- Cannot be verified here: anything on Windows. This Mac (Apple M5 Pro, 64 GB, Darwin 25.6) runs the measurement; Windows facts are written as "unverified" until the operator's checklist run.

## What the code shows today (the inputs to this plan)

**Copilot's runtime jobs** (frequency from the code, cost to be measured):

| Job                       | Where                                                             | How often                                                                                                                     | Cost scales with                                                             | Perf case today                                         |
| ------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------- |
| Session listing           | `adapter-sessions.ts` → `copilot/session-store.ts` `listSessions` | every 30 s (`ADAPTER_SESSIONS_INTERVAL_MS`), on each Copilot `identity.bound`, on Rescan                                      | sessions in `$COPILOT_HOME/session-state` (cap 1,000 summarized, 16 at once) | none: `UNCOVERED` in `timer-coverage.perf.ts`           |
| Boot / first-prompt watch | `copilot/adapter.ts` `watchSession`                               | per launched session: every 250 ms until the lock appears (≤ 60 s), then every 1 s until the first prompt, then one 5 s check | live Copilot sessions Harnu launched                                         | none (a `setTimeout` chain, not seen by the timer gate) |
| Hook route + fold         | `hook-bridge.ts` `/agent/copilot/…` → `copilot/hook-events.ts`    | per hook event: two gates per tool call plus observation events                                                               | tool calls per second across live Copilot sessions                           | none                                                    |
| Capability probe          | `copilot/probe.ts`                                                | once per CLI version (P12)                                                                                                    | constant                                                                     | `tests/copilot-probe*.test.ts` (count, not time)        |
| Headless output parse     | `copilot/headless-output.ts`                                      | per Copilot automation run                                                                                                    | size of the run's JSONL                                                      | none                                                    |
| Message delivery (D7)     | not merged                                                        | per message                                                                                                                   | to read after D7 merges                                                      | none                                                    |

**Owners (P9):** no Copilot work runs under an `adapter:` owner. The listing's `setInterval` is `timer:refreshAllAdapterSessions`; the boot watch's `setTimeout` chain and the hook route have no owner, so a stall there is reported only by the watchdog's sampled stack. The contract says the ADR should fix the scheme; ADR-0028 does not.

**Windows** (read from the code; nothing was run):

1. `copilot/cli.ts` skips every lookup on `win32`, so `resolveCopilotPath()` is always `null` there and every launch throws `MISSING_CLI`. Copilot cannot start on Windows at all today.
2. The npm install puts `copilot.cmd` on PATH; it runs `npm-loader.js`, which spawns the native binary from `@github/copilot-win32-<arch>` (read from the 1.0.124 package on this Mac). ConPTY cannot start a `.cmd` (the reason `claude-cli.ts` `resolveWindowsExe` exists), and `runFile`/`spawnChild` use no shell, so the shim must be mapped to the native binary, as Claude's is. The binary's file name on Windows (`copilot.exe` is expected) is unverified.
3. The hook plugin's `hooks.json` gives each event only a `bash` command (`bash '<dir>/harnu-hook.sh' <event>`, curl inside). On a Windows machine without `bash` and `curl` on Copilot's PATH the hook cannot run. Whether Copilot then denies (gate exit non-zero, fail-closed) or skips the hook is unverified; either way approvals never reach the Inbox. Copilot's hook format has a `powershell` field per hook (vendor docs); Harnu writes none.
4. `session-store.ts` matches a session's folder with `s.cwd === req.cwd`; on Windows a drive letter's case or a slash direction can differ between Copilot's `workspace.yaml` and Harnu's folder.
5. The boot watch reads `inuse.<pid>.lock` files; whether Copilot writes them on Windows is unverified (if not, every Windows Copilot row stays "no signal").
6. The hook bridge is loopback TCP (`127.0.0.1`, ephemeral port), not a pipe, so it needs no Windows transport. The endpoint file is written `0600`, which restricts nothing on Windows; it lives under the per-user `%APPDATA%` profile, whose ACL is the protection. Named here, not changed.
7. Named pipes: only Claude's `message_session` peer socket would need one (`messaging-socket.ts` says Windows degrades to `PEER_NO_SOCKET`, pre-existing). Copilot declares `receivesMessages: false` today; what D7 adds is read after it merges (Task 9, step 1).
8. CI: every `ci.yml` job runs on `ubuntu-latest`. `release.yml` builds on `windows-latest` at tag time and runs no tests there. No `tests/copilot-*.test.ts` has a `win32` case.

## Decisions for the operator

Each has a recommendation, and the plan is written to it. Answer only where you disagree.

- **D-1 What "today's numbers" are.** Recommended: the perf suite on `origin/main` at the integration branch's merge base, `08ad7b35` (Tracks A to C, Claude behind the adapter, no Track D), against the integration tip after D7 with the flag off and with Copilot on. Each is run 5 times on this Mac with nothing else running in the suite's process, and the medians are compared. Alternative: a commit before T545 C2; rejected, because Track C's own perf effect was accepted when it merged and is not what D8 asks about.
- **D-2 What "matches" means for Claude.** Recommended: for every case present at both SHAs, the exact counters (filesystem calls, reads of fleet fields) are **equal** at both sizes, and the median reference-size cost is no more than `max(1.25 × baseline, baseline + 8 ms)` (8 ms is `NOISE_FLOOR_MS`). Every case also passes its own P1, CPU and P4 checks. A counter that differs fails `ac-2`, whatever the timing says.
- **D-3 The Copilot reference scale.** No real heavy Copilot fleet has been measured. Recommended: `REFERENCE_SCALE` gains `copilotSessions: 10_000` (the same as Claude's transcripts: a heavy user who moved all their work to Copilot, the worst case) and `copilotLive: 15` (the same as `liveSessions`), at 0.25x and 1x like every other dimension. The fixture writes `session-state/<id>/workspace.yaml`, an `events.jsonl` whose first line is `session.start` (shapes from the committed Copilot fixtures), and a stale lock in a few folders. The Claude cases run on a fixture whose Claude part is byte-identical to today's.
- **D-4 The adapter owner names (P9).** Recommended: `adapter:<provider>.<job>`, with jobs `list`, `boot-watch`, `hook:<event>`, `headless-parse`, and D7's `deliver`. Set in `stall-owner.ts` as one helper `adapterOwner(provider, job)`, written into ADR-0028 and contract P9. Claude's own work keeps its current owners (no rename, so its numbers stay comparable).
- **D-5 The live run's pass rule.** The perf suite runs in Node, not Electron; the stall monitor is the only measure of the real threads. Recommended: an isolated instance on a generated fleet `HOME` (Task 4), three runs of 15 minutes each per configuration (baseline build, integration flag off, integration Copilot on with 5 live Copilot sessions doing scripted tool calls). Pass: zero stalls of 50 ms or more owned by `adapter:copilot.*`, and the median main-thread busy share with Copilot on is no more than 1 percentage point above flag off. The figures and the stall log go in the report whatever they show.
- **D-6 Where the results live.** Recommended: `docs/studies/T545-D8-reference-fleet.md` (beside the A4 and A6 checks), with the raw run files under `docs/studies/T545-D8/` (`<config>-<n>.json`, a few KB each) and the exact commands. `docs/dev/performance-contract.md` P8 and P9 link to it and drop "the fixture is Claude-shaped today".
- **D-7 Pull requests.** Recommended: three drafts. (1) **The measurement PR** (Tasks 1–4, then Task 9 after D7): it opens now, stays draft until the final run is in, and is the one `ac-5` names. (2) **The Windows PR** (Tasks 5–8), independent of D7, can merge first. (3) **The flag PR** (Task 10), opened only after the operator settles `ac-3` and `ac-4`. The live run (Task 4, run in Task 9) lands with (1).
- **D-8 Copilot's Windows CLI lookup.** Recommended: mirror `claude-cli.ts`: `where.exe copilot` through `runFile`, prefer an `.exe` hit (a standalone or winget install), and map an npm `copilot.cmd` to the native binary of the `@github/copilot-win32-<process.arch>` package, looked up both nested (`@github/copilot/node_modules/@github/…`) and hoisted (`node_modules/@github/…`) under the shim's prefix. Never launch through `cmd.exe /c` or `npm-loader.js`. The binary's file name is a contract fact, recorded from the operator's Windows machine in the checklist (item W-2) and pinned in `copilot/contract/contract.ts`.
- **D-9 The Windows hook command.** Recommended: each hook entry gains a `powershell` command, `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "<dir>\harnu-hook.ps1" <event>`, and Harnu writes `harnu-hook.ps1`, a line-for-line twin of the bash script: drain stdin, read the endpoint file, `Invoke-WebRequest` to `127.0.0.1` with the same 10 s and 2 s limits, exit 2 on a failed gate, exit 0 and print nothing otherwise, never print the token. Windows PowerShell 5.1 ships with every supported Windows, so nothing is installed. The `bash` entry stays for macOS and Linux. Alternative: a Node hook script; rejected, because Copilot's native binary carries no `node` and the operator's PATH may have none.
- **D-10 Folder matching on Windows.** Recommended: compare through one shared `sameFolder(a, b)` that, on `win32` only, lower-cases the drive letter, turns `/` into `\` and drops a trailing separator; POSIX keeps the exact compare (no change on macOS and Linux). Reuse the normaliser in `gc/bundle-core.ts` if it is the same rule; otherwise move both to `src/shared/`.
- **D-11 Windows CI.** Recommended: a `windows` job in `ci.yml` on `windows-latest` (`npm ci --ignore-scripts`, then `vitest run` over an explicit list: `tests/copilot-*.test.ts`, the new `tests/copilot-cli-win32.test.ts`, `tests/copilot-hook-ps1.test.ts`, `tests/claude-cli*.test.ts`, `tests/hook-bridge-provider-route.test.ts`, `tests/session-folder-match.test.ts`). The real bash-script test skips where `bash` is absent; the PowerShell test runs the real `.ps1` against a local server there. It is required from the PR that adds it. The full suite on Windows, a Windows build per PR and a Windows e2e are out of scope (named in the report as missing).
- **D-12 How the operator gets a Windows build of this branch.** Recommended: from source on the Windows machine (`git clone`, checkout the branch, `npm ci`, `npm run build:unpack`), written step by step in the checklist. Alternative: a `workflow_dispatch` Windows build artifact; it changes `release.yml` and is not needed for one check.
- **D-13 What "lifting the flag" means.** Recommended: Copilot stops being **experimental**, not **opt-in**. Its client row loses the Experimental badge everywhere (picker, Settings → Clients, sidebar glyph tooltip, matrix, Automations), the copy stops saying "experimental", and the switch in Settings → Clients stays, **off by default**, so a Harnu user who happens to have Copilot installed sees no Copilot rows or 30-second listing until they turn it on. In code: the manifest (or a per-client constant in `experimental-clients.ts`) gains `stability: 'experimental' | 'stable'`; the badge reads it; the `experimentalClients` key keeps its name and meaning (the list of turned-on non-default clients), so nobody's saved choice changes. Antigravity and Codex stay experimental. Alternative: Copilot on by default whenever it is installed; rejected for this step, because it turns on a background listing of `~/.copilot` and new sidebar rows for users who never asked.
- **D-14 If Windows fails the checklist.** Recommended: the flag is lifted on macOS and Linux only; on `win32` Copilot keeps the Experimental badge and the copy names Windows as unverified, until a later checklist run passes. The operator decides at `ac-4`; this row only says the plan supports it (one `platform` condition on `stability`).

## Review Focus

1. **The comparison compares different things.** A case that exists only at one SHA, or a fixture whose Claude part changed with D-3, would make "Claude matches" meaningless. Pinned in Task 1 (the fold lists cases present at both SHAs and fails on a missing one) and Task 2 (a test that the Claude half of the fixture hashes the same with Copilot sessions added).
2. **A noisy machine produces a "regression".** Pinned in Task 1: 5 runs, medians, counters carry the verdict (D-2), and the report records load (`uptime`) before each run.
3. **A Copilot listing over 10,000 session folders summarizes 1,000 but reads every directory name**, which is linear but large. Pinned in Task 3 by the P4 counter check at both sizes; a failure is fixed, never floored.
4. **A Windows shim path with spaces or a non-ASCII user name** (`C:\Users\José Silva\AppData\Roaming\npm\copilot.cmd`). Pinned in Task 5 (resolution) and Task 6 (the `powershell -File` argument is quoted, the test uses such a path).
5. **The PowerShell hook prints the token or allows on failure.** Pinned in Task 6: the real `.ps1` against a local server that is down, never answers, answers 403, and answers a malformed body: a gate exits 2 every time, stderr never holds the token.

---

### Task 1: The perf suite writes what it measured; a script folds runs at a pinned SHA

**Files:**

- Modify: `tests/perf/support/run-cases.ts` (append each `CaseResult` as one JSON line to `process.env.PERF_REPORT` when set; nothing changes when unset)
- Create: `scripts/perf/reference-fleet.mjs` (runs `npm run test:perf` N times in a temporary worktree at `--ref`, with `PERF_REPORT`, then folds), `scripts/perf/fold-core.mjs` (pure: medians per case and size, and the D-2 comparison)
- Test: `tests/perf-report-fold.test.ts`

**Interfaces:**

- Produces: report line `{ id, thread, small: SizeResult, reference: SizeResult, fsGrowth, readsGrowth, growth, violations: string[] }`; `foldRuns(lines: CaseLine[][]): FoldedCase[]` (median `busyRunMs`, `cpuMs`, `costMs` per size; counters must be identical across runs or the fold throws `COUNTERS_UNSTABLE`); `compareClaude(base: FoldedCase[], next: FoldedCase[]): { id, verdict: 'match' | 'counter-differs' | 'slower' | 'missing', detail }[]` with the D-2 rule.
- CLI: `node scripts/perf/reference-fleet.mjs --ref <sha> --runs 5 --label <name> --out docs/studies/T545-D8/` writes `<label>-<n>.jsonl` and `<label>.folded.json`, records `git rev-parse`, `node -v`, `sw_vers`/`uname -a`, CPU model and `uptime` per run.

- [ ] **Step 1: Write the failing tests**: `foldRuns` takes medians of odd and even run counts; throws on counters that differ between runs; `compareClaude` returns `match` for equal counters and a cost within `max(1.25×, +8 ms)`, `counter-differs` for one more fs call, `slower` for 1.3× above the floor, `missing` for a case at one SHA only; `run-cases` writes nothing without `PERF_REPORT`.
- [ ] **Step 2: Run** `npx vitest run tests/perf-report-fold.test.ts`, expect FAIL.
- [ ] **Step 3: Implement.** The script makes its worktree under the scratch directory with `git worktree add --detach`, runs `npm ci --ignore-scripts` there, and removes the worktree at the end.
- [ ] **Step 4: Run** the test, expect PASS; run `npm run test:perf` once without `PERF_REPORT`, expect the same output as before.
- [ ] **Step 5: Baseline now** (D-1): `node scripts/perf/reference-fleet.mjs --ref 08ad7b35 --runs 5 --label baseline-main`. Commit the files and `mission_log` the folded table on `stp-9`.
- [ ] **Step 6: Commit** `test(T545 D8): the perf suite reports what it measured, and a script folds runs at a pinned commit`.

### Task 2: Copilot sessions in the reference fleet

**Files:**

- Modify: `tests/perf/support/scale-fixture.ts` (`ScaleSpec.copilotSessions`, `copilotLive`; `ScaleFixture.copilotHome`, `copilotSessionIds`, `copilotLiveIds`; D-3 shapes)
- Test: `tests/perf/scale-fixture-copilot.test.ts` (in the unit suite, small sizes)

- [ ] **Step 1: Write the failing tests**: at 0.01× the store has the expected folder count, each `workspace.yaml` parses with `parseWorkspaceYaml` and each `events.jsonl` head yields a `session.start` through the real `session-store.ts` reader; `listSessions` over it returns `min(n, 1000)` rows; the Claude part of the fixture (every path under `projectsRoot`, its bytes) hashes the same as a fixture built with `copilotSessions: 0` (Review Focus 1).
- [ ] **Step 2: Run**, expect FAIL. **Step 3: Implement.** **Step 4: Run**, expect PASS.
- [ ] **Step 5: Commit** `test(T545 D8): the reference fleet holds a Copilot session store`.

### Task 3: A perf case for every Copilot job, and named owners

**Files:**

- Modify: `tests/perf/cases.ts` (cases below), `tests/perf/timer-coverage.perf.ts` (`adapter-sessions.ts` moves from `UNCOVERED` to `COVERED`), `src/main/monitor/stall-owner.ts` (`adapterOwner`), `src/main/adapter-sessions.ts`, `src/main/providers/copilot/adapter.ts` (boot-watch tick), `src/main/hook-bridge.ts` (the `/agent/<provider>/` route), `src/main/providers/copilot/headless-output.ts` caller in the scheduler shell, `docs/adr/0028-agent-adapter-seam.md` (P9 scheme, one paragraph), `docs/dev/performance-contract.md` (P8, P9)
- Test: `tests/stall-owner-adapter.test.ts`, the perf cases themselves

**Interfaces:**

- Produces: `adapterOwner(provider: ProviderId, job: string): string` → `` `adapter:${provider}.${job}` ``; every Copilot job body runs inside `withOwner(adapterOwner(...), 'adapter', fn)` (new `OwnerKind` `'adapter'`).
- Cases (ids fixed): `main/adapter-sessions-refresh` (the real refresh over the fixture's Copilot store, through `summaryToEntry` and `apply`), `main/copilot-boot-watch` (every live Copilot session's watch through one tick of each phase, real `readdir`/`stat`), `main/copilot-hook-burst` (100 hook POST bodies per live session through the real route handler and fold, the bridge's HTTP layer stubbed), `main/copilot-headless-parse` (a 5 MB JSONL run output), `renderer/fleet-with-copilot-partition` (the existing store cases' `READS_PER_EVENT` check with a Copilot partition of `min(copilotSessions, 1000)` rows present).

- [ ] **Step 1: Write the failing tests**: `adapterOwner('copilot', 'list')` is `adapter:copilot.list`; a stall injected inside the refresh, the boot-watch tick and the hook route is attributed to that owner (through the stall monitor's test seam); Claude's owners are unchanged (`timer:…`, `ipc:…`).
- [ ] **Step 2: Run**, expect FAIL. **Step 3: Implement** the owners. **Step 4: Run**, expect PASS.
- [ ] **Step 5: Add the five cases**, run `npm run test:perf`. A case that breaks P1, CPU, P4 or the reads budget is fixed in this task (yield in a loop, bounded concurrency, no loop over the fleet); it is never floored. Record each fix in `mission_log`.
- [ ] **Step 6: Commit** `perf(T545 D8): every Copilot job has a perf case and runs under an adapter owner`.

### Task 4: A reference fleet on disk for a live run

**Files:**

- Create: `scripts/perf/materialize-fleet.mjs` (vite-node entry: builds the fixture at a given scale into `--out` and prints `HOME`, `COPILOT_HOME`, the main checkout path), `scripts/perf/live-run.md` (the exact live procedure, D-5)

- [ ] **Step 1:** Implement on top of `buildScaleFixture`; the output refuses a path under the real home's `.claude` or `.copilot` (exits non-zero, tested in `tests/perf-materialize-guard.test.ts`).
- [ ] **Step 2:** Write `live-run.md`: build (`npm run build:unpack`), launch the isolated instance with `HOME=<out>/home`, `COPILOT_HOME=<out>/copilot`, `--user-data-dir`, its own CDP port, `HARNU_EXPERIMENTAL_CLIENTS=copilot` for the "on" configuration; open 5 Copilot sessions through `create_session` with a scripted prompt that makes ~20 tool calls each (allowed through the Inbox by CDP), leave it 15 minutes, then copy `<userData>/stalls.jsonl` and the System Monitor aggregate (`monitor:sample`) into the run folder; stop only the PIDs started. Sign-in uses the A4/D1 shim that keeps a scratch `COPILOT_HOME`.
- [ ] **Step 3: Dry run** at 0.25× with the flag off, to prove the procedure; keep the files.
- [ ] **Step 4: Commit** `test(T545 D8): put the reference fleet on disk for a live stall-monitor run`.

### Task 5: Copilot's CLI is found on Windows (D-8)

**Files:** Modify `src/main/providers/copilot/cli.ts`, `src/main/providers/copilot/contract/contract.ts` (the Windows binary path, marked unverified until W-2); Test `tests/copilot-cli-win32.test.ts`

**Interfaces:** `resolveCopilotPath(deps?: { platform, where: () => Promise<string[]>, exists: (p) => Promise<boolean>, arch })`, `resolveCopilotWindowsExe(shimPath: string, arch: string, exists): Promise<string | null>`.

- [ ] **Step 1: Failing tests** (platform injected): a `where` hit ending `.exe` wins; `C:\Users\José Silva\AppData\Roaming\npm\copilot.cmd` maps to the nested native binary, then the hoisted one; a shim with neither returns `null` (never the `.cmd`); `darwin` and `linux` return exactly what they return today (characterization).
- [ ] **Step 2–4:** run FAIL, implement through `runFile` (no `child_process`, P11), run PASS.
- [ ] **Step 5: Commit** `fix(T545 D8): find the Copilot CLI on Windows, npm shim included`.

### Task 6: The hook runs on Windows (D-9)

**Files:** Modify `src/main/providers/copilot/hook-plugin.ts` (`COPILOT_HOOK_PS1`, a `powershell` field per hook, `harnu-hook.ps1` in `copilotPluginFiles`), `src/main/providers/copilot/contract/contract.ts` (declare the `powershell` hook field); Test `tests/copilot-hook-ps1.test.ts`, extend `tests/copilot-hook-plugin.test.ts`

- [ ] **Step 1: Failing tests**: `hooks.json` has both `bash` and `powershell` for every declared event, the `-File` path is double-quoted and survives a space and `'`; the `.ps1` text has no `$`-interpolated token in any output line. Where `pwsh` or `powershell` is on PATH (Windows CI; skipped elsewhere): the real script against a local server answers a gate with the server's reply; down, never answering, 403 and a malformed endpoint file each exit 2 within 12 s; an observation event exits 0 and prints nothing; stderr never contains the token (Review Focus 5).
- [ ] **Step 2–4:** FAIL, implement, PASS (on macOS the real-run cases skip; they run in Task 8's job).
- [ ] **Step 5: Commit** `fix(T545 D8): Harnu's Copilot hook runs under PowerShell on Windows`.

### Task 7: Folder matching survives Windows paths (D-10)

**Files:** Create `src/shared/same-folder.ts`; Modify `src/main/providers/copilot/session-store.ts`; Test `tests/session-folder-match.test.ts`

- [ ] **Step 1: Failing tests**: on `win32`, `c:\work\x` equals `C:\work\x\` and `C:/work/x`; on POSIX, `/work/X` does not equal `/work/x` (unchanged).
- [ ] **Step 2–4:** FAIL, implement, PASS. **Step 5: Commit** `fix(T545 D8): match a Copilot session's folder the Windows way on Windows`.

### Task 8: Windows CI, the checklist, and the Windows PR (D-11, D-12)

**Files:** Modify `.github/workflows/ci.yml` (the `windows` job); Create `docs/dev/windows-check-T545-copilot.md`; Modify `CHANGELOG.md` (`### Fixed`: Copilot on Windows), `docs/user/settings.md` (Windows note in Clients), `docs/harnu-features.md` only if an ACK or verb changed (expected: no).

The checklist (each item: what to do, what must happen, what to send back; screenshots go in `.harnu/evidence/mnt-c26088be/stp-9/windows/`):

- W-1 Build: clone, check out the branch, `npm ci`, `npm run build:unpack`, start `dist\win-unpacked\Harnu.exe`. Set `$env:COPILOT_HOME` to a scratch folder first.
- W-2 Install: `npm i -g @github/copilot@1.0.124`; send the output of `where.exe copilot` and `dir` of the `@github\copilot-win32-*` folder (pins the binary name, D-8). Repeat W-3 with a winget or standalone install if one exists.
- W-3 Settings → Clients shows Copilot CLI's version; turn it on; restart Harnu.
- W-4 Start a Copilot session from the client picker in a repo folder with a space in its path; trust the folder in Copilot's prompt. The row appears and its dot turns idle (proves lock files on Windows); send a screenshot.
- W-5 Approvals: ask Copilot to run a shell command. It parks in the Inbox as `copilot:<id>`; **Allow** runs it. Ask again; **Deny**: Copilot says it was denied in Harnu and nothing ran.
- W-6 Fail-closed: with a request parked, end Harnu from Task Manager. Copilot denies within ~10 s. Start Harnu again.
- W-7 Listing: start `copilot` in a plain PowerShell window in the same folder; its session shows in the sidebar within 30 s.
- W-8 Agent launch: from a Claude session, `create_session` with `provider: copilot` starts one.
- W-9 Automation: an `observe` automation on Copilot runs once and records `ok`.
- W-10 Messaging: whatever D7 ships for Copilot (filled in after D7 merges).
- W-11 Claude still works: a Claude session launches, an approval parks and is allowed.
- W-12 `%USERPROFILE%\.copilot` is unchanged (compare `dir /s` before and after).

- [ ] **Step 1:** Add the job; push; it must be green on `windows-latest` (the PowerShell hook test runs for real there).
- [ ] **Step 2:** Write the checklist with an "Unverified until this run" list: items 2–5 of "What the code shows", and the `powershell` hook field.
- [ ] **Step 3:** `/local-ci`; open the **Windows PR** as a draft on `integration/T545-track-d`; `mission_link` it on `stp-9`; `mission_set_blocker` on `stp-9` with `owner: operator`, `reason` "Run the Windows checklist on a Windows machine", so the operator's `ac-3` has its ask.

### Task 9: The final measurement, after D7 (D-1, D-2, D-5, D-6)

**Files:** Create `docs/studies/T545-D8-reference-fleet.md`, `docs/studies/T545-D8/*`; Modify `docs/dev/performance-contract.md` (P8, P9 link), `CHANGELOG.md` only if a user-visible fix landed in Task 3.

- [ ] **Step 1:** Rebase onto `origin/integration/T545-track-d` with D7 in. Read D7's delivery path; if it adds a job, add `main/copilot-deliver` to `cases.ts` with owner `adapter:copilot.deliver`, and fill checklist W-10.
- [ ] **Step 2:** `node scripts/perf/reference-fleet.mjs --ref HEAD --runs 5 --label integration-flag-off`, then `--label integration-copilot` with `HARNU_EXPERIMENTAL_CLIENTS=copilot` in the environment of the Copilot cases. Fold, compare against `baseline-main` (Task 1 step 5; rerun it if more than 7 days old or the machine changed).
- [ ] **Step 3:** The live run of Task 4, three configurations × 3 runs.
- [ ] **Step 4:** Write the report: machine, SHAs, commands; one table per configuration (case, busy run, CPU, cost, fs calls, reads, growth, verdict); the Claude comparison (every row `match`, or the failing ones named); the Copilot frequency table from "What the code shows" with the measured cost per run; the live stall counts by owner and busy share. Every number from the committed run files.
- [ ] **Step 5:** `mission_settle_ac` on `ac-1` and `ac-2` only if the report shows them true, with the report's path and the folded table as evidence; otherwise `mission_set_blocker` with what failed. `/local-ci`, rebase, push, mark the measurement PR ready for review, `SendMessage` the leader.

### Task 10: Lift the flag (separate PR, only after the operator settles `ac-3` and `ac-4`) (D-13, D-14)

**Files:** `design.md` first (Experimental badge section: it names no stable client; Clients pane row copy), `src/main/experimental-clients.ts` or the Copilot manifest (`stability`), `src/renderer/src/lib/client-choice.ts` and the components that render the badge (`ClientPicker.vue`, `ClientMenu.vue`, `ClientsPane.vue`, `ClientMatrix.vue`, `ClientLaunchScope.vue`, `AutomationRow.vue`), `en.json` and `pt-BR.json` (`clients.hint` and every string that calls Copilot experimental), `docs/user/settings.md` ("Experimental clients" section), `approval-inbox.md`, `agent-control.md`, `automations.md`, `roadmap-board.md`, `docs/harnu-features.md` (drop "experimental" for Copilot in `create_session`, ids, cards; marker bump), `CHANGELOG.md` (`### Changed`), spec §8 D8 row (shipped).

- [ ] **Step 1: Failing tests**: Copilot's manifest reads `stability: 'stable'` (or `'experimental'` on `win32` if D-14 applies); the badge helper returns no badge for a stable client; a fresh `settings.json` still has Copilot off; a saved `experimentalClients: ["copilot"]` still turns it on; Antigravity and Codex are still experimental.
- [ ] **Step 2–4:** FAIL, implement, PASS; live check in the isolated instance with screenshots of Clients, the picker and a Copilot row.
- [ ] **Step 5:** `/local-ci`; draft PR on `integration/T545-track-d`; `SendMessage` the leader.

## Out of scope (named so nobody builds it here)

- Running the full test suite, the production build or the e2e job on Windows per PR.
- Claude's own Windows gaps (the compact-summary hook's `curl`, `message_session` over a named pipe): pre-existing, not Copilot's, listed in the checklist's appendix.
- Measuring Antigravity or Codex; each gets its own measurement before its flag.
- Turning Copilot on by default for users who have it installed (D-13's alternative).
