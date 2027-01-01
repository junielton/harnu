# T674 review cost: S-2 result

Status: **dev rejected. S-2 stopped at step 3.** No holdout round was run and none is owed.

## Rounds

| role                        | round id          | pin                                        | goal   |
| --------------------------- | ----------------- | ------------------------------------------ | ------ |
| baseline (dev)              | `20261125-031734` | `6745f001d9cc3e3c7f149daf37252f512715995f` | none   |
| candidate B (dev)           | `20261208-132503` | `3c9c3b48bd62bda777772abe27da3aa9ac72326a` | tokens |
| holdout C, D (baseline, S1) | not run           | not run                                    | -      |

`3c9c3b48bd62bda777772abe27da3aa9ac72326a` is the head of PR #488 (S-1). It did not move during
S-2.

Round B was killed at 79 of 120 units by a machine reboot. It was continued with
`resume 20261208-132503`, which reruns only the units with no result file and keeps the recorded
jobs and goal. No second fresh round was started.

`compare 20261125-031734 20261208-132503` exited 1 (a verdict, not a refusal), so the fallback of
S-2 step 2 (a fresh round A on the baseline pin) was not needed.

## Dev (6 problems, 2 repeats, 3 judges)

Rule: `docs/dev/bakeoff.md`, "A declared goal", `--goal tokens`. Verdict: **rejected**.

| measure                       | baseline mean | candidate mean | tolerance | verdict                        |
| ----------------------------- | ------------- | -------------- | --------- | ------------------------------ |
| tokens per run (spec + build) | 2,882,647.83  | 2,544,354.00   | 754,078   | goal missed (fell 338,294)     |
| hidden-test pass rate (%)     | 99.15         | 99.34          | 2.00      | ok                             |
| coverage (%)                  | 92.04         | 88.54          | 6.14      | ok                             |
| contradictions                | 0.61          | 0.81           | 1.06      | ok                             |
| decisions left                | 1.44          | 4.22           | 1.11      | worse (rose 2.78, beyond 1.11) |

Two things fail the rule, each on its own:

- The token goal is missed: tokens per run fell by about 0.34M, less than half of the 0.75M the
  rule needs.
- Decisions left, the judges' count of choices the artifact leaves to the implementer, rose by
  2.78 against a tolerance of 1.11.

The other three measures are within tolerance.

## Acceptance criteria

| id    | outcome                                                                                            |
| ----- | -------------------------------------------------------------------------------------------------- |
| AC-12 | **failed.** `compare` says `rejected`: the token goal is missed and decisions left is worse.       |
| AC-13 | **not run.** Step 3 stops here when dev is not accepted, so there is no blind count for B.         |
| AC-14 | **not run.** No holdout round exists, so there is no `compare <C> <D>` and no freshness yes or no. |

AC-13's counts per round (clear and borderline) are therefore not recorded. The baseline's count was
not taken either, since the counter is run on both rounds in one pass.

## What this means

Per the spec ("When something fails"): no re-run with a tuned candidate. S-1 (PR #488) stays open
and unmerged, because S-1 merges only when AC-12, AC-13 and AC-14 all pass and no freshness warning
printed. The operator decides what comes next, including splitting the two halves of S-1 (the
review-cost levers and the non-goal and output-AC rules) into separate changes.

Reading the numbers, for that decision only. Nothing was changed or re-run on this basis:

- The saving is real but small: about 12% fewer tokens per run, against the 26% the rule requires.
- The rise in decisions left is the larger finding. The non-goal rules add D-n rows, which G-2
  named as an unmeasured risk on the other side of the token saving; a higher count of decisions left
  is consistent with that, but this round does not show it is the cause.
- The spec's own next lever for a rejected dev round is running stages in parallel (NG-2).
