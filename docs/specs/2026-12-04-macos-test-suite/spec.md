---
status: approved
tier: medium
---

# The test suite passes on macOS

## Problem

`npx vitest run` on macOS (Darwin 25.6, Apple Git 2.50.1), `main` @ 1412cd32, 2026-12-04 ends with
**96 failed out of 23,863 tests** in 43 files. Every failing file also fails when run alone, so the
failures are deterministic, not flaky. CI runs only on `ubuntu-latest` (`.github/workflows/ci.yml`),
so it stays green and nobody sees the failures until they run the suite on a Mac. Card BUG-1.

Reproduce: `npx vitest run --reporter=json --outputFile=/tmp/v.json`, then list the files whose
`status` is `failed`.

The failures come from seven causes. Most are test bugs: a test assumes Linux. Two are real product
bugs that show up on any symlinked folder (for example `~/code -> /Volumes/...`) on every platform.

| cause | what goes wrong                                                                                                                             | tests | side            |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----- | --------------- |
| A     | `os.tmpdir()` is `/var/folders/...` and `/var` is a symlink to `/private/var`; production realpaths one side of a comparison, not the other | ~75   | tests + product |
| B     | `GIT_SEQUENCE_EDITOR` uses GNU-only `sed -i s/^pick/edit/`; BSD sed fails, the rebase never stops                                           | 3     | tests           |
| C     | the niceness probe runs bare `nice`, which prints usage on BSD                                                                              | 2     | tests           |
| D     | `process.platform` is not pinned in tests that encode a platform rule                                                                       | 4     | tests           |
| E     | APFS is case-insensitive, so `exists(skills/Status)` is true when `skills/status` exists                                                    | 3     | tests           |
| F     | `readThreadCpu` reads Linux `/proc` and is null on macOS                                                                                    | 1     | tests           |
| G     | an `EPIPE` in the companion server test, and the client-identifier gate matching differently under Apple git                                | 2     | tests + gate    |

**The product bugs (cause A).**

- **A terminal or browser lease survives turning the read opt-in off on a symlinked folder.**
  `server.ts` grants a lease under the registry record's folder (`terminalLeases.grant(terminalId,
rec.folder, …)`, `browserLeases.grant(paneId, rec.folder, …)`), but `setUserProjectTerminalRead(…,
false)` and its browser twin in `src/main/user-projects.ts` call `revokeFolder(normalizedPath)`, the
  realpath. `revokeFolder` compares with `===`, so on a symlinked folder nothing is revoked, which
  breaks the T484 F5 contract ("closing the read door ends the write leases behind it"). The folder
  removal path (`revokeFolder(removedProject.path)`) has the same shape.
- **The ask-mode containment check is lexical.** `isWithinKnownRoots` in
  `src/main/mcp/permission-core.ts` normalizes but does not realpath. `knownRoots` are realpaths
  from projects.json; `call.folder` is whatever spelling the agent sent. A call naming a symlinked
  spelling of a known folder is refused `PATH_ESCAPE`. `src/main/mcp/real-paths.ts`
  (`realPathLookup`) already exists for this and is used by the handlers, not by the gate.

Request atoms:

- R-1 `npx vitest run` is green on macOS.
- R-2 It stays green on Linux CI, with no test silently skipped on Linux that ran before.
- R-3 Turning a folder's terminal or browser read opt-in off ends every lease in that folder, whatever
  spelling the lease was granted under.
- R-4 An ask-mode call that names a symlinked spelling of a known folder is judged on its real path.
- R-5 The two product fixes have regression tests that use a real symlinked folder, so Linux CI pins
  them.
- R-6 The client-identifier gate matches the same tokens on macOS and Linux, and stops firing on
  UUIDs without being narrowed in any other way.
- R-7 A macOS test job on every PR keeps this from drifting again (operator, 2026-12-04).

## Slices

### S-1 · A real tmpdir helper and the sweep (cause A, test side)

Add `tests/helpers/tmp.ts` exporting `realTmpdir()` (`realpathSync(tmpdir())`) and
`mkRealTmp(prefix)` (`mkdtempSync` under `realTmpdir()`, then `realpathSync` of the result). Sweep
every file listed under cause A on the card to build fixtures through the helper. Where a test pins
`/tmp` literally (spawn-runner), compare against `realpathSync('/tmp')`. Add a guard test
(`tests/no-bare-tmpdir.test.ts`) that fails on a new bare `tmpdir()` / `os.tmpdir()` call in `tests/`
outside the helper, with an allowlist for a test that needs the unresolved spelling on purpose
(S-3's symlink tests).

Then rerun the suite on macOS. A test that still fails with resolved paths is a product bug and moves
to S-3; record it in the Amendments table. canvas-watch "a write made the instant it resolves" is
expected to pass here; if it does not, it is investigated in S-4.

- depends-on: —
- substrate: worktree
- files-may-touch: `tests/helpers/tmp.ts`, `tests/no-bare-tmpdir.test.ts`, the cause-A test files
  named on the card
- produces: real-tmpdir-helper
- consumes: —
- acs: AC-1, AC-2

### S-2 · Portable tests (causes B to F)

- B: `tests/gc-operation.test.ts`, `tests/gc-detached-manual-real-git.test.ts` use
  `perl -i -pe 's/^pick/edit/'` as `GIT_SEQUENCE_EDITOR` (perl ships on macOS and on `ubuntu-latest`).
- C: eval-bakeoff-corpus and eval-bakeoff-round probe niceness with `ps -o nice= -p $$`, trimmed.
- D: keybindings-nav, keybindings-menu, browser-tab-strip and external-open-in-editor pin the platform
  per test, through an existing seam where one exists (`planEditorLaunch` takes a platform), else by
  stubbing `process.platform` with `Object.defineProperty` and restoring it in `afterEach`. Add a
  darwin mirror case where the rule differs on macOS.
- E: observe-skill-hooks asserts on the exact names `readdir` returns, not on `exists`.
- F: monitor-sampler-wiring mocks `readThreadCpu` so the case runs on every platform.

- depends-on: —
- substrate: worktree
- files-may-touch: the test files named above
- produces: portable-tests
- consumes: —
- acs: AC-3, AC-4

### S-3 · Leases and the gate follow the real path (cause A, product side)

- Leases: `server.ts` grants under the normalized real path of `rec.folder` (the same `normalizePath`
  `user-projects.ts` uses), so `revokeFolder` and `revokeUnder` compare like with like. This also
  fixes the folder-block path (`revokeUnder(normalizedPath)`, `user-projects.ts:471`), which has the
  same bug. The folder removal path revokes under the same spelling. If `realpath` fails at grant time
  (folder gone), the lease is stored under the normalized spelling, as `realPathLookup` does.
- Gate: the caller of `evaluateToolCall` (`src/main/mcp/plan-tool-call.ts`) resolves `call.folder` to
  its real path with `realPathLookup` before the containment and `isFolderDenied` checks; a path that
  does not resolve keeps its normalized spelling (the lookup's existing fallback), so a refusal of an
  unknown folder is unchanged. `evaluateToolCall` stays pure.
- Regression tests that create a real symlink (`fs.symlinkSync(realDir, linkDir)`) and use the link
  spelling on purpose: turning the terminal read opt-in off ends the lease; the same for the browser
  opt-in; folder removal ends both; an ask-mode call naming the link spelling of a known folder is not
  `PATH_ESCAPE`, and a link pointing outside every known root still is.
- `CHANGELOG.md` `### Fixed`: turning off "Let agents read terminals/browser panes I open" on a folder
  reached through a symlink now ends the agent's typing approval; agent calls naming such a folder are
  no longer refused as outside the workspace. `docs/user/` is not touched (no new surface; the docs
  already describe the intended behavior).

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/main/mcp/server.ts`, `src/main/mcp/plan-tool-call.ts`,
  `src/main/user-projects.ts`, `src/main/terminal-lease.ts`, `src/main/browser/lease.ts`,
  `tests/symlinked-folder-lease.test.ts`, `tests/symlinked-folder-gate.test.ts`, `CHANGELOG.md`
- produces: real-path-leases, real-path-gate
- consumes: real-tmpdir-helper, existing:realPathLookup
- acs: AC-5, AC-6, AC-7, AC-8

### S-4 · The last two (cause G)

- companion/server "transport-level refusals": find where the test writes after the server closed;
  await the close and attach an `error` handler on the socket so `EPIPE` is an expected outcome, not
  an unhandled error. No retries, no sleep.
- no-client-identifiers "lowercase branch slug": the hit (four hex letters, a dash, four digits) is two adjacent groups of a
  UUID in `scripts/dev/liveness-bench/results/before-ttr.jsonl`. Any UUID can produce such a hit, so
  allowlisting the prefix would only fix this one and let that prefix through everywhere. Instead, the
  gate removes every whole UUID (`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`,
  case-insensitive) from a line before the tracker-key patterns run. This is the one sanctioned
  exception to "never narrow a pattern" (operator, 2026-12-04): a UUID can never be a tracker key.
  The test's header comment and the CLAUDE.md gate paragraph say so, so the rule stays true. A token
  that only looks like part of a UUID (not a whole one) is still matched.
- Then move the match off `git grep -E`, whose `\b` handling differs between Apple git and the Linux
  build, to a JS-side regex over `git ls-files` + file contents, so the gate catches the same tokens
  on both platforms. Run the stricter gate on Linux and fix or allowlist anything new it finds.
- canvas-watch, only if it still fails after S-1.

- depends-on: S-1
- substrate: worktree
- files-may-touch: `tests/companion/server.test.ts`, `tests/no-client-identifiers.test.ts`,
  `CLAUDE.md` (the client-confidentiality gate paragraph only), `tests/canvas-watch*.test.ts`
- produces: cross-platform-identifier-gate
- consumes: —
- acs: AC-9, AC-10

### S-5 · A macOS test job on every PR

`.github/workflows/ci.yml` gains a `test-macos` job on `macos-latest`, on the same triggers as the
existing `test` job, that runs `npx vitest run`. It is a required check like `test`. The repo is
public, so macOS runner minutes are free; the cost is wall-clock time on each PR. The job lands last,
once the suite is green on macOS, so it never starts red.

- depends-on: S-1, S-2, S-3, S-4
- substrate: worktree
- files-may-touch: `.github/workflows/ci.yml`
- produces: macos-nightly
- consumes: —
- acs: AC-11

## Acceptance criteria

| id    | statement                                                                                                                            | proof                                                                      | refines/inherits | covers   |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- | ---------------- | -------- |
| AC-1  | Every cause-A test file passes on macOS and on Linux.                                                                                | run:npx vitest run (macOS and CI)                                          | —                | R-1, R-2 |
| AC-2  | A new bare `tmpdir()` call in `tests/` outside the helper fails the guard test.                                                      | test:tests/no-bare-tmpdir.test.ts::bans a bare tmpdir                      | —                | R-1      |
| AC-3  | The B to F test files pass on macOS and on Linux.                                                                                    | run:npx vitest run (macOS and CI)                                          | —                | R-1, R-2 |
| AC-4  | No test that ran on Linux before is skipped on Linux after.                                                                          | review: diff has no new `skipIf`/`runIf` that excludes linux               | —                | R-2      |
| AC-5  | Turning a symlinked folder's terminal read opt-in off ends a lease granted in it.                                                    | test:tests/mcp-terminal-write-gate.test.ts::terminal opt-in off ends lease | T484 F5          | R-3, R-5 |
| AC-6  | Turning a symlinked folder's browser read opt-in off, or removing the folder, ends its leases.                                       | test:tests/mcp-browser-lease.test.ts::browser opt-in off ends lease        | T484 F5          | R-3, R-5 |
| AC-7  | An ask-mode call naming the symlinked spelling of a known folder is not refused `PATH_ESCAPE`.                                       | test:tests/symlinked-folder-gate.test.ts::link spelling is within roots    | —                | R-4, R-5 |
| AC-8  | A call naming a symlink that points outside every known root is still refused `PATH_ESCAPE`.                                         | test:tests/symlinked-folder-gate.test.ts::link outside roots escapes       | —                | R-4, R-5 |
| AC-9  | The companion server transport-refusal test passes on macOS with no unhandled `EPIPE`.                                               | test:tests/companion/server.test.ts::transport-level refusals              | —                | R-1      |
| AC-10 | The identifier gate matches the same tokens on macOS and Linux, ignores whole UUIDs, and still flags a key-shaped token outside one. | test:tests/no-client-identifiers.test.ts (both platforms) + review of diff | CLAUDE.md gate   | R-6      |
| AC-11 | A `macos-latest` job runs the full suite on every PR, next to the Linux `test` job.                                                  | review: `.github/workflows/ci.yml` `test-macos` job                        | —                | R-7      |

## Amendments · Deviations

| date       | kind          | what changed                                                                                                                                                                                                                                                                                                                                                                                                                                                 | by          |
| ---------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| 2026-12-04 | decision      | Tier `standard` maps to the `medium` template (Problem, Slices, Acceptance criteria); the card holds the diagnosis, so no Open decisions section.                                                                                                                                                                                                                                                                                                            | spec author |
| 2026-12-04 | decision      | Order follows the card's plan: S-1 first and alone, because its rerun decides what is a product bug. S-2 can run in parallel with S-1. S-3 and S-4 wait on S-1.                                                                                                                                                                                                                                                                                              | spec author |
| 2026-12-04 | decision      | Leases are keyed by the normalized real path at grant time, not revoked under both spellings. A lease's folder is read only by `revokeUnder` and `revokeFolder` (checked in code), so the change reaches nothing else.                                                                                                                                                                                                                                       | operator    |
| 2026-12-04 | clarification | The gate fix resolves `call.folder` in the caller (`plan-tool-call.ts`) with the existing `realPathLookup`, keeping `evaluateToolCall` pure and disk-free, as `real-paths.ts` intends.                                                                                                                                                                                                                                                                       | spec author |
| 2026-12-04 | clarification | The browser-pane opt-in has the same bug as the terminal one (same `revokeFolder(normalizedPath)` vs `grant(…, rec.folder, …)` shape, checked in code), so S-3 fixes both.                                                                                                                                                                                                                                                                                   | spec author |
| 2026-12-04 | clarification | The product fixes need a `CHANGELOG.md` `### Fixed` entry but no `docs/harnu-features.md` or `docs/user/` change: no verb, ACK or grant semantics change, and the documented behavior is the one being restored.                                                                                                                                                                                                                                             | spec author |
| 2026-12-04 | clarification | `perl` is the sequence editor because it is on both macOS and `ubuntu-latest`; a `node -e` editor is the fallback if perl is ever missing.                                                                                                                                                                                                                                                                                                                   | spec author |
| 2026-12-04 | decision      | The identifier gate strips whole UUIDs before matching, instead of allowlisting `bffc` or excluding the bench file, so bench results stay scanned and new UUIDs never trip it. The CLAUDE.md gate paragraph records this as the one exception to never narrowing a pattern.                                                                                                                                                                                  | operator    |
| 2026-12-04 | decision      | The macOS job (S-5) runs on every PR as a required check in `ci.yml`, and is part of the done line.                                                                                                                                                                                                                                                                                                                                                          | operator    |
| 2026-12-04 | clarification | The per-cause test counts come from the card's diagnosis (a local, uncommitted report) and were not re-measured for this spec.                                                                                                                                                                                                                                                                                                                               | spec author |
| 2026-12-04 | deviation     | The lease regression cases live in the two real-pipeline harnesses, `tests/mcp-terminal-write-gate.test.ts` and `tests/mcp-browser-lease.test.ts` (describe "a folder reached through a symlink"), not in a new `tests/symlinked-folder-lease.test.ts`: a lease is granted only through `handleToolCall`'s Allow, and those files already stub exactly what that needs. AC-5 and AC-6 proofs point there. Each case was checked red with the grant reverted. | builder     |
| 2026-12-04 | deviation     | Operator terminals already store their folder resolved (`pty:create` calls `normalizeFolderPath`), so the terminal lease bug needs a registry record in another spelling; the regression cases register one directly. Browser panes store the folder as given (an agent's `browser_open`, the renderer's operator pane), so the browser bug was reachable as described.                                                                                      | builder     |
| 2026-12-04 | deviation     | The gate resolves the folder in `server.ts` (`realPathLookup` over the folder arguments) and passes the lookup to `planToolCall` as `realFolder`; `planToolCall` and `evaluateToolCall` stay pure. The audit keeps the spelling the agent sent. A block on the real path now also covers a link spelling. One end-to-end case in `tests/mcp-terminal-write-gate.test.ts` pins the wiring.                                                                    | builder     |
| 2026-12-04 | deviation     | The S-1 rerun found two product bugs the card had filed as cause A: Workspace GC case-folded paths on darwin in what it SHOWS and WALKS, not only in what it compares (`nestedWorktrees` in a reason, `resolveRealPaths` for the foreign-checkout walk and the bucket feed). Keys stay folded; the spelling is kept (`canonicalPathSpelling`). Six GC tests.                                                                                                 | builder     |
| 2026-12-04 | deviation     | canvas-watch "a write made the instant it resolves" fails on macOS with or without S-1: chokidar lists the file before FSEvents starts delivering, so a write in that moment has no event (a later one does). Fix in `canvas-watch.ts`: on darwin, fingerprint the file when the wait resolves and push a change the watcher missed after 500 ms.                                                                                                            | builder     |
| 2026-12-04 | deviation     | The sweep covered every bare `tmpdir()` in `tests/` (376 files), not only the cause-A files, so the guard test starts with an allowlist of two string-only uses. `tests/spec-check-cards.test.ts` failed only because this worktree's path contains "pass"; it now strips the checkout path before its verdict-word check.                                                                                                                                   | builder     |
| 2026-12-04 | deviation     | S-5 shards the macOS job in two (`test-macos`, no coverage); the Linux shards keep the thresholds.                                                                                                                                                                                                                                                                                                                                                           | builder     |
