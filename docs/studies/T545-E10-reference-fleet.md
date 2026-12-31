# T545 E10: Antigravity on the reference fleet

Measured 2026-12-22 with the perf suite (`npm run test:perf`, T697) against the reference fleet, five runs per configuration, medians. Within one run, each figure in the tables is the best of up to 25 repeats after a warm-up (the harness keeps the repeat with the smallest busy run), so these are not typical-case figures. Contract: `docs/dev/performance-contract.md`.

## Result

- **Every Antigravity job is inside both limits** in the median of five: busy run under 50 ms and CPU under 250 ms. That includes the three own-session ledger jobs, measured after the study in their own section.
- **Every Claude case matches the baseline** (table below).
- **One case fails in every run, the baseline included:** `cold-boot.perf.ts` (p99 event-loop delay, limit 50 ms). Medians: baseline 523 ms, flag off 505 ms, flag env set 579 ms. The performance contract records that it fails on this machine and passes on CI.
- **The app with the flag on was not measured against the app with it off.** These are perf-suite figures, not figures of the running app.
- **There is no live stall-monitor run for Antigravity.** `agy`'s sign-in follows `HOME`, the live run's `HOME` is the fixture's, and nobody signs in (D-10). The perf cases run the real code over the real file layout.

## Machine and commits

- Apple M1 Pro, 8 cores, 16 GiB, macOS 27.2.1 (arm64), node v23.9.0 (`.nvmrc` says 22).
- Baseline: `9b768eed`, the tip of `feat/T545-E-runbook-fixes`, which this unit is stacked on. It replaces the plan's `origin/integration/T545-track-d`.
- Integration: `d8a04809` (`d8a0480952b24cb174c9211e271abe96d9aebcfd`). Both trees clean.
- The suite ran with a scratch `HOME`, under `caffeinate -i`.

## Commands

Run files went to a scratch directory and were copied to `docs/studies/T545-E10/`.

```bash
node scripts/perf/reference-fleet.mjs --ref 9b768eed --runs 5 --label baseline --out <scratch>
node scripts/perf/reference-fleet.mjs --runs 5 --label integration-flag-off --out <scratch>
node scripts/perf/reference-fleet.mjs --runs 5 --label integration-antigravity --env HARNU_EXPERIMENTAL_CLIENTS=antigravity --out <scratch>
node scripts/perf/reference-fleet.mjs --ref 9b768eed --runs 1 --label baseline-replacement --out <scratch>
node scripts/perf/reference-fleet.mjs --compare docs/studies/T545-E10/baseline.folded.json docs/studies/T545-E10/integration-flag-off.folded.json
```

**The third configuration measures the same code as the second.** Nothing in the perf suite reads `HARNU_EXPERIMENTAL_CLIENTS`; its cases build the adapters directly. Read the two as ten runs of one tree, not as flag off against flag on.

## Runs

| Configuration           | Run | Start    | End      | Load before | Load after | Cold boot p99 ms | Counts            |
| ----------------------- | --- | -------- | -------- | ----------- | ---------- | ---------------- | ----------------- |
| baseline                | 1   | 11:02:11 | 11:04:16 | 4.5         | 10.7       | 584              | **no, discarded** |
| baseline                | 2   | 11:04:17 | 11:06:12 | 10.1        | 21.0       | 473              | yes               |
| baseline                | 3   | 11:06:13 | 11:08:20 | 21.0        | 40.6       | 516              | yes               |
| baseline                | 4   | 11:08:20 | 11:10:22 | 43.7        | 17.3       | 540              | yes               |
| baseline                | 5   | 11:10:22 | 11:12:28 | 18.0        | 31.0       | 523              | yes               |
| integration-flag-off    | 1   | 11:12:30 | 11:14:56 | 29.5        | 30.7       | 527              | yes               |
| integration-flag-off    | 2   | 11:14:56 | 11:17:15 | 30.7        | 19.8       | 467              | yes               |
| integration-flag-off    | 3   | 11:17:15 | 11:19:44 | 18.3        | 28.9       | 469              | yes               |
| integration-flag-off    | 4   | 11:19:45 | 11:22:16 | 27.6        | 37.5       | 562              | yes               |
| integration-flag-off    | 5   | 11:22:16 | 11:24:47 | 37.5        | 27.4       | 505              | yes               |
| integration-antigravity | 1   | 11:24:47 | 11:27:20 | 27.4        | 37.7       | 540              | yes               |
| integration-antigravity | 2   | 11:27:21 | 11:29:56 | 35.4        | 37.3       | 605              | yes               |
| integration-antigravity | 3   | 11:29:57 | 11:32:34 | 36.5        | 40.5       | 603              | yes               |
| integration-antigravity | 4   | 11:32:34 | 11:35:08 | 40.5        | 23.1       | 569              | yes               |
| integration-antigravity | 5   | 11:35:08 | 11:37:43 | 21.4        | 32.3       | 579              | yes               |
| baseline-replacement    | 1   | 11:38:13 | 11:40:28 | 20.8        | 20.5       | 631              | yes               |

- **Discarded:** baseline run 1. It overlapped a full lint and typecheck run by another session's push (about 11:00:30 to 11:03, as reported by the delivery's leader). Its figures are kept in `baseline-1-discarded.jsonl`; its only failure was the cold boot. `baseline-replacement` took its place, right after the last run.
- The 16 cold-boot lines are in `cold-boot.txt`; the load samples are in `load-sampler.txt` and `load-sampler-replacement.txt` (time, load averages, then `name:pid:cpu` for each process over 50%).
- `baseline.folded.json` holds baseline runs 2 to 5 and the replacement, folded with `foldRuns` from `scripts/perf/fold-core.mjs` (the tool's own first fold included run 1).
- **Load was high** and reached 52 in samples taken every 15 s. Above 50% CPU the samples show: one `node` process per run that starts and ends with it (taken to be the suite's own: the sampler recorded names and ids, not command lines), a few short-lived `node` processes (two of them in the discarded run), system daemons (`fseventsd` in most samples, `opendirectoryd`, `ecosystemd` and others), OrbStack, the Harnu app, a browser, an updater and a `claude` process. I do not know why the load is so much higher than that CPU use. No `agy` appeared (a short one could be missed). The baseline runs saw lower load than the later ones.
- No sleep in `pmset -g log` between the first run and the last.

## Baseline (`9b768eed`)

Cost is what the growth and budget checks use: wall time for a synchronous call, CPU time for async work.

| Case                              | Busy run ms | CPU ms | Cost ms | fs calls | Reads | Growth (linear 4x) | Verdict                         |
| --------------------------------- | ----------- | ------ | ------- | -------- | ----- | ------------------ | ------------------------------- |
| `main/adapter-sessions-refresh`   | 6.2         | 89.4   | 89.4    | 3801     | 0     | 1.7x fs            | pass                            |
| `main/copilot-boot-watch`         | 0.0         | 4.5    | 4.5     | 45       | 0     | -                  | pass                            |
| `main/copilot-first-listing`      | 11.9        | 1569.6 | 1569.6  | 51001    | 0     | 4.0x fs            | pass (boot work: busy run only) |
| `main/copilot-headless-parse`     | 6.6         | 6.4    | 6.4     | 0        | 0     | -                  | pass                            |
| `main/copilot-hook-burst`         | 2.0         | 1.8    | 1.8     | 0        | 0     | -                  | pass                            |
| `main/hibernation-mission-owners` | 0.0         | 0.3    | 0.2     | 2        | 0     | -                  | pass                            |
| `main/main-checkout-root`         | 0.0         | 0.2    | 0.2     | 0        | 0     | -                  | pass                            |
| `main/your-move-gate-tick`        | 3.9         | 77.0   | 77.0    | 1001     | 0     | 4.0x fs            | pass                            |
| `main/your-move-mid-turn-sweep`   | 1.1         | 72.0   | 72.0    | 1001     | 0     | 4.0x fs            | pass                            |
| `renderer/nest-by-lineage`        | 0.0         | 0.3    | 0.3     | 0        | 2363  | 4.0x reads         | pass                            |
| `renderer/palette-closed`         | 0.0         | 0.6    | 0.6     | 0        | 11    | -                  | pass                            |
| `renderer/partition-shelved`      | 2.0         | 1.8    | 1.8     | 0        | 1121  | 4.0x reads         | pass                            |
| `renderer/store-attention`        | 0.0         | 0.3    | 0.3     | 0        | 1     | -                  | pass                            |
| `renderer/store-supervision-load` | 1.4         | 0.8    | 0.8     | 0        | 4     | -                  | pass                            |
| `renderer/zones-and-repo-groups`  | 0.0         | 0.5    | 0.5     | 0        | 2864  | 5.1x reads         | pass                            |
| `renderer/zones-with-copilot`     | 0.0         | 0.6    | 0.6     | 0        | 3843  | 2.5x reads         | pass                            |

## Flag off (`d8a04809`)

| Case                                | Busy run ms | CPU ms | Cost ms | fs calls | Reads | Growth (linear 4x) | Verdict                         |
| ----------------------------------- | ----------- | ------ | ------- | -------- | ----- | ------------------ | ------------------------------- |
| `main/adapter-sessions-refresh`     | 6.8         | 94.5   | 94.5    | 3801     | 0     | 1.7x fs            | pass                            |
| `main/antigravity-boot-watch`       | 0.0         | 0.1    | 0.1     | 0        | 0     | -                  | pass                            |
| `main/antigravity-hook-burst`       | 9.5         | 9.3    | 9.3     | 0        | 0     | -                  | pass                            |
| `main/antigravity-hook-check`       | 0.0         | 0.2    | 0.2     | 0        | 0     | -                  | pass                            |
| `main/antigravity-launch-prep`      | 1.5         | 5.7    | 5.7     | 30       | 0     | -                  | pass                            |
| `main/antigravity-sessions-refresh` | 8.5         | 175.9  | 175.9   | 10003    | 0     | 4.0x fs            | pass                            |
| `main/copilot-boot-watch`           | 0.0         | 4.8    | 4.8     | 45       | 0     | -                  | pass                            |
| `main/copilot-first-listing`        | 10.8        | 1519.0 | 1519.0  | 51001    | 0     | 4.0x fs            | pass (boot work: busy run only) |
| `main/copilot-headless-parse`       | 6.6         | 6.4    | 6.4     | 0        | 0     | -                  | pass                            |
| `main/copilot-hook-burst`           | 2.1         | 1.9    | 1.9     | 0        | 0     | -                  | pass                            |
| `main/hibernation-mission-owners`   | 0.0         | 0.2    | 0.2     | 2        | 0     | -                  | pass                            |
| `main/main-checkout-root`           | 0.0         | 0.2    | 0.2     | 0        | 0     | -                  | pass                            |
| `main/your-move-gate-tick`          | 4.3         | 75.9   | 75.9    | 1001     | 0     | 4.0x fs            | pass                            |
| `main/your-move-mid-turn-sweep`     | 1.1         | 73.2   | 73.2    | 1001     | 0     | 4.0x fs            | pass                            |
| `renderer/nest-by-lineage`          | 0.0         | 0.3    | 0.3     | 0        | 2363  | 4.0x reads         | pass                            |
| `renderer/palette-closed`           | 0.0         | 0.9    | 0.9     | 0        | 11    | -                  | pass                            |
| `renderer/partition-shelved`        | 2.0         | 1.8    | 1.8     | 0        | 1121  | 4.0x reads         | pass                            |
| `renderer/store-attention`          | 0.0         | 0.3    | 0.3     | 0        | 1     | -                  | pass                            |
| `renderer/store-supervision-load`   | 1.5         | 0.8    | 0.8     | 0        | 4     | -                  | pass                            |
| `renderer/zones-and-repo-groups`    | 0.0         | 0.5    | 0.5     | 0        | 2864  | 5.1x reads         | pass                            |
| `renderer/zones-with-copilot`       | 0.0         | 0.6    | 0.6     | 0        | 3843  | 2.5x reads         | pass                            |

## Flag env set (`d8a04809`, `HARNU_EXPERIMENTAL_CLIENTS=antigravity`)

| Case                                | Busy run ms | CPU ms | Cost ms | fs calls | Reads | Growth (linear 4x) | Verdict                         |
| ----------------------------------- | ----------- | ------ | ------- | -------- | ----- | ------------------ | ------------------------------- |
| `main/adapter-sessions-refresh`     | 6.2         | 96.9   | 96.9    | 3801     | 0     | 1.7x fs            | pass                            |
| `main/antigravity-boot-watch`       | 0.0         | 0.1    | 0.1     | 0        | 0     | -                  | pass                            |
| `main/antigravity-hook-burst`       | 9.5         | 9.4    | 9.3     | 0        | 0     | -                  | pass                            |
| `main/antigravity-hook-check`       | 0.0         | 0.2    | 0.2     | 0        | 0     | -                  | pass                            |
| `main/antigravity-launch-prep`      | 1.4         | 5.7    | 5.7     | 30       | 0     | -                  | pass                            |
| `main/antigravity-sessions-refresh` | 9.1         | 174.7  | 174.7   | 10003    | 0     | 4.0x fs            | pass                            |
| `main/copilot-boot-watch`           | 0.0         | 5.1    | 5.1     | 45       | 0     | -                  | pass                            |
| `main/copilot-first-listing`        | 11.9        | 1521.3 | 1521.3  | 51001    | 0     | 4.0x fs            | pass (boot work: busy run only) |
| `main/copilot-headless-parse`       | 6.6         | 6.4    | 6.5     | 0        | 0     | -                  | pass                            |
| `main/copilot-hook-burst`           | 2.1         | 1.9    | 1.9     | 0        | 0     | -                  | pass                            |
| `main/hibernation-mission-owners`   | 0.0         | 0.3    | 0.2     | 2        | 0     | -                  | pass                            |
| `main/main-checkout-root`           | 0.0         | 0.2    | 0.2     | 0        | 0     | -                  | pass                            |
| `main/your-move-gate-tick`          | 4.2         | 78.4   | 78.4    | 1001     | 0     | 4.0x fs            | pass                            |
| `main/your-move-mid-turn-sweep`     | 1.1         | 73.0   | 73.0    | 1001     | 0     | 4.0x fs            | pass                            |
| `renderer/nest-by-lineage`          | 0.0         | 0.3    | 0.3     | 0        | 2363  | 4.0x reads         | pass                            |
| `renderer/palette-closed`           | 0.0         | 0.8    | 0.8     | 0        | 11    | -                  | pass                            |
| `renderer/partition-shelved`        | 2.0         | 1.9    | 1.8     | 0        | 1121  | 4.0x reads         | pass                            |
| `renderer/store-attention`          | 0.0         | 0.3    | 0.3     | 0        | 1     | -                  | pass                            |
| `renderer/store-supervision-load`   | 1.4         | 0.8    | 0.8     | 0        | 4     | -                  | pass                            |
| `renderer/zones-and-repo-groups`    | 0.0         | 0.6    | 0.6     | 0        | 2864  | 5.1x reads         | pass                            |
| `renderer/zones-with-copilot`       | 0.0         | 0.6    | 0.6     | 0        | 3843  | 2.5x reads         | pass                            |

## Claude comparison (baseline against flag off)

A case matches when its exact counters are equal at both sizes and its median cost is at most the larger of 1.25 x baseline and baseline + 8 ms.

| Case                              | Verdict | Detail                                                                   |
| --------------------------------- | ------- | ------------------------------------------------------------------------ |
| `main/adapter-sessions-refresh`   | match   | cost 89.4 -> 94.5 ms (limit 111.7), fs 3801 -> 3801, reads 0 -> 0        |
| `main/copilot-boot-watch`         | match   | cost 4.5 -> 4.8 ms (limit 12.5), fs 45 -> 45, reads 0 -> 0               |
| `main/copilot-first-listing`      | match   | cost 1569.6 -> 1519.0 ms (limit 1962.0), fs 51001 -> 51001, reads 0 -> 0 |
| `main/copilot-headless-parse`     | match   | cost 6.4 -> 6.4 ms (limit 14.4), fs 0 -> 0, reads 0 -> 0                 |
| `main/copilot-hook-burst`         | match   | cost 1.8 -> 1.9 ms (limit 9.8), fs 0 -> 0, reads 0 -> 0                  |
| `main/hibernation-mission-owners` | match   | cost 0.2 -> 0.2 ms (limit 8.2), fs 2 -> 2, reads 0 -> 0                  |
| `main/main-checkout-root`         | match   | cost 0.2 -> 0.2 ms (limit 8.2), fs 0 -> 0, reads 0 -> 0                  |
| `main/your-move-gate-tick`        | match   | cost 77.0 -> 75.9 ms (limit 96.3), fs 1001 -> 1001, reads 0 -> 0         |
| `main/your-move-mid-turn-sweep`   | match   | cost 72.0 -> 73.2 ms (limit 90.0), fs 1001 -> 1001, reads 0 -> 0         |
| `renderer/nest-by-lineage`        | match   | cost 0.3 -> 0.3 ms (limit 8.3), fs 0 -> 0, reads 2363 -> 2363            |
| `renderer/palette-closed`         | match   | cost 0.6 -> 0.9 ms (limit 8.6), fs 0 -> 0, reads 11 -> 11                |
| `renderer/partition-shelved`      | match   | cost 1.8 -> 1.8 ms (limit 9.8), fs 0 -> 0, reads 1121 -> 1121            |
| `renderer/store-attention`        | match   | cost 0.3 -> 0.3 ms (limit 8.3), fs 0 -> 0, reads 1 -> 1                  |
| `renderer/store-supervision-load` | match   | cost 0.8 -> 0.8 ms (limit 8.8), fs 0 -> 0, reads 4 -> 4                  |
| `renderer/zones-and-repo-groups`  | match   | cost 0.5 -> 0.5 ms (limit 8.5), fs 0 -> 0, reads 2864 -> 2864            |
| `renderer/zones-with-copilot`     | match   | cost 0.6 -> 0.6 ms (limit 8.6), fs 0 -> 0, reads 3843 -> 3843            |

## The Antigravity jobs

Figures are at reference scale (10,000 bound conversations, 15 live), flag off / flag env set.

**Listing refresh** (`main/antigravity-sessions-refresh`). Runs every 30 s, and again when a conversation is bound. It probes the binary and `hooks.json`, asks one `stat` per bound conversation in batches of 1,000, and swaps 1,000 rows into the fleet. Per run: busy 8.5 / 9.1 ms, CPU 175.9 / 174.7 ms, 10,003 fs calls, growing linearly. The app keeps at most 4,096 bound conversations (`OWN_LEDGER_CAP`), so 10,000 is above what it can reach today.

**First-event watch** (`main/antigravity-boot-watch`). Once per launch. For all 15 live launches together: busy 0.0 / 0.0 ms, CPU 0.1 / 0.1 ms, no fs call.

**Hook burst** (`main/antigravity-hook-burst`). Once per hook event. The case sends 1,515 events (a `SessionStart` with the environment document and 100 hook bodies for each live session): busy 9.5 / 9.5 ms, CPU 9.3 / 9.4 ms for all of them, about 6 µs of CPU each. It leaves out the HTTP server and the approval queue.

**Launch preparation** (`main/antigravity-launch-prep`). Once per launch. For all 15 live launches together: busy 1.5 / 1.4 ms, CPU 5.7 / 5.7 ms, 30 fs calls.

**Hook self-check** (`main/antigravity-hook-check`). On Windows, once per app run. PowerShell is stubbed, so this is Harnu's own part only: busy 0.0 / 0.0 ms, CPU 0.2 / 0.2 ms. What PowerShell itself costs on Windows is not measured.

## The own-session ledger (measured after the study)

Three jobs of the own-session ledger had no case when the 15 runs were taken. Their cases were added, their work was given owner names (`df36261c`), and the three were then run five times alone on the same machine (2026-12-22 12:01 to 12:02, `HARNU_EXPERIMENTAL_CLIENTS` unset):

```
PERF_REPORT=<file> npx vitest run -c vitest.perf.config.mts tests/perf/scale.perf.ts \
  -t 'main/antigravity-(ledger-load|boot-prune|ledger-note):'
```

At the ledger's cap of 4,096 conversations, medians of the five runs; no run reported a violation:

| Case                           | Busy run, ms (limit 50) | CPU, ms (limit 250) | At a quarter of the cap (busy / CPU, ms) |
| ------------------------------ | ----------------------- | ------------------- | ---------------------------------------- |
| `main/antigravity-boot-prune`  | 27.3 (25.5 to 28.2)     | 69.8                | 6.6 / 15.1                               |
| `main/antigravity-ledger-load` | 2.4                     | 2.3                 | 0 / 0.8                                  |
| `main/antigravity-ledger-note` | 1.7                     | 2.4                 | 0 / 1.0                                  |

The boot check issues its 4,096 `stat` calls at once and stays inside the limit, so it was not batched. Its filesystem calls grow with the conversations (1,024, then 4,096).

The load average rose from 4 to 17 during these runs: the samples show the vitest worker itself, `fseventsd` (the fixtures' file creation) and `OrbStack` in two samples (`load-sampler-ledger.txt`). Raw lines are in `ledger-1.jsonl` to `ledger-5.jsonl`. These owner names changed `own-session-ledger.ts` only, which no case of the 15 runs runs.

## After the review of #653 (2026-12-30)

On one CI run the listing refresh spent 284 ms of CPU (limit 250) and the boot check held the thread 79 ms (limit 50); a re-run of the same code passed. Both jobs were made cheaper and no threshold moved:

- **Listing refresh:** it remembers the folder times of the last listing. Each refresh reads the store's folder names once, then asks one `stat` for each of the newest 1,000 conversations, a tenth of the rest, and any it holds no time for. An old conversation's time can lag by up to ten refreshes; a new or deleted folder shows at once.
- **Boot check:** batches of 500 with a pause between them, instead of 4,096 checks at once.
- **First listing after start:** it still asks about every conversation, so it has a case of its own, judged by its busy run like Copilot's.

One run on the same machine, at reference scale. The figures before are the medians above:

| Case                                | Busy run, ms (before) | CPU, ms (before) | fs calls (before) |
| ----------------------------------- | --------------------- | ---------------- | ----------------- |
| `main/antigravity-sessions-refresh` | 7.9 (8.5)             | 37 (175.9)       | 1,699 (10,003)    |
| `main/antigravity-boot-prune`       | 2.2 (27.3)            | 47 (69.8)        | 4,096 (4,096)     |
| `main/antigravity-first-listing`    | 7.3 (no case)         | 129 (no case)    | 9,001 (no case)   |

## Every Antigravity job that grows with conversations, rows or folders

A _row_ is a launched session whose process is still running: when the process ends, or Harnu parks the session, what the adapter, the router and the signal monitor held for the row is dropped. So the per-row jobs grow with running sessions, not with every launch of the day (the adapter's map is also capped at 4,096). The fleet lists at most 1,000 of a client's conversations.

| Job                                                      | When                               | Grows with                     | Perf case, or why it has none                                                                                                                            |
| -------------------------------------------------------- | ---------------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Listing refresh, with the swap into the fleet            | every 30 s, and on bind            | kept conversations             | `antigravity-sessions-refresh`                                                                                                                           |
| Ledger read                                              | at start                           | kept conversations             | `antigravity-ledger-load`                                                                                                                                |
| Boot check of kept conversations (`prune`)               | at start                           | kept conversations             | `antigravity-boot-prune`                                                                                                                                 |
| Ledger save, and its `ids` and `entries` copies          | per new conversation               | kept conversations             | `antigravity-ledger-note` (the refresh case is handed a ready set)                                                                                       |
| First-event watch                                        | per launch                         | rows                           | `antigravity-boot-watch`                                                                                                                                 |
| Launch preparation                                       | per launch                         | rows (one map)                 | `antigravity-launch-prep`                                                                                                                                |
| Hook route and fold                                      | per event                          | rows (map lookups)             | `antigravity-hook-burst`                                                                                                                                 |
| Rows and bindings walked while listing                   | per refresh                        | rows                           | None: one pass over the running rows. The refresh case has no bindings, so not measured.                                                                 |
| Latest row's folder for an unreadable hook               | per unreadable hook                | rows                           | None: one copy of the row list, only when a body names no row and no folder. Not measured.                                                               |
| `adapter:bindings` reply                                 | per window load                    | rows                           | None: one map over the bindings. Not measured.                                                                                                           |
| Sidebar computeds over the listed rows                   | per fleet change                   | listed rows                    | None of its own: the code every client's rows use; `renderer/zones-with-copilot` has 1,000.                                                              |
| `adapter:signals` reply                                  | per window load                    | rows                           | None: one pass over the watched rows, as for `adapter:bindings`. Not measured.                                                                           |
| Fleet membership comparison                              | per listing that changed the model | every listed session           | None: shared code older than this work; it sorts every session's key and tells the sidebar. The refresh case stops at the swap, before it. Not measured. |
| `get_fleet` and `get_session` lookup of running bindings | per request                        | listed sessions × running rows | None: shared code, on request only; for each session Harnu does not hold, one copy of the bindings and a pass over it. Not measured.                     |

It has no file watcher and no timer of its own besides the per-launch deadline; the 30 s listing timer is shared by every client. The hook self-check and the `hooks.json` check do not grow with any of the three.

## Batch size

The first run of this unit found the listing refresh holding the main thread 70 ms. Batches of 200 fixed that and then spent more than the 250 ms CPU budget; 1,000 is inside both. The trade-off: each pause between batches costs CPU, and a larger batch makes the busy run and another file read's wait longer (about 9 ms at worst in a typical refresh, measured in a probe at 1,000).
