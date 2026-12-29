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

## Round 2 (review-cost half alone)

Status: **dev rejected. S-2 stopped at step 3.** No holdout round was run and none is owed.

The operator split S-1 after round 1 (spec Amendments row of 2026-12-09). This round measures the
review-cost half alone: S-1 items 1 to 5, the parent-spec amendment, and AC-1 to AC-6. Its goal is
the control goal of `docs/dev/bakeoff.md`, "A control goal" (PR #535), declared at run time as
`--goal control:superpowers:tokens<=1.5`: mean tokens per run at most 1.5 times the Superpowers mean
in the same round, and no run of `harnu-spec` below 70% hidden tests.

### Rounds

| role                        | round id          | pin                                        | goal                            |
| --------------------------- | ----------------- | ------------------------------------------ | ------------------------------- |
| baseline (dev)              | `20261125-031734` | `6745f001d9cc3e3c7f149daf37252f512715995f` | none                            |
| candidate B2 (dev)          | `20261210-011104` | `309f9cbdc86085655bcc253a531e488e0ecc6e0d` | control:superpowers:tokens<=1.5 |
| holdout C, D (baseline, S1) | not run           | not run                                    | -                               |

`309f9cbdc86085655bcc253a531e488e0ecc6e0d` is the head of PR #537 (branch
`feat/t674-review-cost-only`). It did not move between the start of the round and this write-up.
The harness ran from a detached checkout of `main` at `5160c8f4` (the merge of PR #535), because
this branch predates the control goal. Superpowers ran at the same pin in both rounds, as the
control goal requires. `compare 20261125-031734 20261210-011104` exited 1 (a verdict, not a
refusal), so the fallback of S-2 step 2 was not needed.

### Dev (6 problems, 2 repeats, 3 judges)

Rule: `docs/dev/bakeoff.md`, "A control goal". Verdict: **rejected**.

Tokens against the control, same round:

| measure                       | baseline mean (harnu-spec) | candidate mean (harnu-spec) | control mean (Superpowers), candidate round | limit | verdict                  |
| ----------------------------- | -------------------------- | --------------------------- | ------------------------------------------- | ----- | ------------------------ |
| tokens per run (spec + build) | 2,882,647.83               | 2,231,285.50                | 1,186,874.83                                | 1.50x | goal missed (ratio 1.88) |
| lowest run, hidden-test pass  | -                          | 95.83                       | -                                           | 70.00 | met                      |

Quality, as the gap `harnu-spec` minus Superpowers in each round (the control goal's rule), each
against its tolerance:

| measure                   | baseline gap | candidate gap | tolerance | verdict                             |
| ------------------------- | ------------ | ------------- | --------- | ----------------------------------- |
| hidden-test pass rate (%) | 4.41         | 0.91          | 2.00      | worse (gap fell 3.50, beyond 2.00)  |
| coverage (%)              | 7.06         | -6.04         | 5.75      | worse (gap fell 13.10, beyond 5.75) |
| contradictions            | -0.58        | -0.42         | 0.83      | ok                                  |
| decisions left            | 0.42         | 0.56          | 1.11      | ok                                  |

Means behind the gaps, `harnu-spec` against Superpowers, baseline round then candidate round:
hidden-test pass rate 99.15 against 94.74, then 99.34 against 98.43; coverage 92.04 against 84.98,
then 82.70 against 88.74; contradictions 0.61 against 1.19, then 0.86 against 1.28; decisions left
1.44 against 1.03, then 4.83 against 4.28.

Three things fail the rule, each on its own:

- The token goal is missed: the ratio to Superpowers is 1.88 against a limit of 1.50. Tokens per
  run did fall against the baseline, by about 0.65M (23%), but Superpowers cost 1.19M in this round,
  so the target was about 1.78M.
- The hidden-test gap to Superpowers closed by 3.50 points. `harnu-spec` itself did not drop (99.15
  to 99.34); Superpowers rose from 94.74 to 98.43.
- The coverage gap went from 7.06 points ahead to 6.04 behind. `harnu-spec` coverage fell by 9.34
  points (92.04 to 82.70) while Superpowers rose by 3.76.

The two other quality gaps are within tolerance. The broken-build floor is met: no run of
`harnu-spec` is below 95.83% hidden tests.

### Acceptance criteria

| id    | outcome                                                                                                                                                    |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-12 | **failed.** `compare` says `rejected`: the token ratio goal is missed (1.88 against 1.50), and the hidden-test and coverage gaps to Superpowers are worse. |
| AC-13 | not in this change. The 2026-12-09 amendment moved the non-goal half, and its blind count, to step stp-21 (R-11).                                          |
| AC-14 | **not run.** Step 3 stops here when dev is not accepted, so there is no holdout round, no `compare <C> <D>` and no freshness yes or no.                    |

### What this means

Per the spec ("When something fails"): no re-run with a tuned candidate. PR #537 stays open and
unmerged, and nothing in it, the skill or the spec was touched. The operator decides what comes next.

Reading the numbers, for that decision only. Nothing was changed or re-run on this basis:

- The review-cost levers cut tokens per run by about 23% against the baseline, more than round 1's
  12%, and the broken-build floor holds. They are still about 0.45M per run above the control limit (2.23M against 1.78M).
- Part of both worse gaps is the control moving, not `harnu-spec`: Superpowers' hidden-test pass
  rate rose 3.7 points and its coverage 3.8 between the two rounds, at the same pin. The coverage drop of `harnu-spec` itself (9.3 points)
  is not explained by that, and one dev round cannot say whether it comes from the levers or from
  run-to-run noise (its spread was 4.10 here and 5.75 in the baseline).
- Decisions left, which failed in round 1, is within tolerance here (gap 0.56 against 0.42). That
  is consistent with the non-goal rules, now out of this change, having caused round 1's rise, but
  this round does not prove it.
- The spec's own next lever for a rejected dev round is running stages in parallel (NG-2).

## Round 3 (candidate v3: batched review, handoff, concrete elicitation)

Status: **dev rejected. S-2 stopped at step 3.** No holdout round was run and none is owed.

This round measures candidate v3 of the review-cost half (spec Amendments row of 2026-12-09,
"Amendment 2": batched dispositions and fixes, a linted `handoff.md` before review, and one concrete
ask with a playback). Its goal is the cost goal of `docs/dev/bakeoff.md`, "A control goal" (PR #543),
declared at run time as `--goal 'control:superpowers:cost<=1.5'`: mean estimated USD cost per run at
most 1.5 times the Superpowers mean in the same round, and no run of `harnu-spec` below 70% hidden
tests, with quality judged as the gap to Superpowers.

### Rounds

| role                        | round id          | pin                                        | goal                          |
| --------------------------- | ----------------- | ------------------------------------------ | ----------------------------- |
| baseline (dev)              | `20261125-031734` | `6745f001d9cc3e3c7f149daf37252f512715995f` | none                          |
| candidate B3 (dev)          | `20261210-030950` | `ed1242f5d947b1c643f720c837edcf9d17924ca7` | control:superpowers:cost<=1.5 |
| holdout C, D (baseline, S1) | not run           | not run                                    | -                             |

`ed1242f5d947b1c643f720c837edcf9d17924ca7` is the head of PR #541 (branch
`feat/t674-review-loop-v3`). It did not move between the start of the round and this write-up.
The harness ran from a detached checkout of `feat/bakeoff-cost-goal` at `13947ad68` (PR #543, draft),
which is not merged. Superpowers ran at `bb92a777`, the same pin as the baseline, as the control goal
requires. The round finished in one pass: 12 runs per contestant, none incomplete, none failed, no
resume. `compare 20261125-031734 20261210-030950` exited 1 (a verdict, not a refusal), so the fallback
of S-2 step 2 was not needed.

### Dev (6 problems, 2 repeats, 3 judges)

Rule: `docs/dev/bakeoff.md`, "A control goal", cost metric. Verdict: **rejected**.

Cost and tokens against the control, same round:

| measure                        | candidate mean (harnu-spec) | control mean (Superpowers) | ratio | limit | verdict                   |
| ------------------------------ | --------------------------- | -------------------------- | ----- | ----- | ------------------------- |
| estimated cost per run, USD    | 2.918778                    | 1.727366                   | 1.69  | 1.50x | goal missed               |
| tokens per run (raw, for ref.) | 3,183,955.08                | 1,297,313.00               | 2.45  | -     | not the goal, for reading |
| lowest run, hidden-test pass   | 43.75                       | -                          | -     | 70.00 | **missed**                |

For reading, the baseline round's raw-token ratio was 2.40 (2,882,648 against 1,200,320), and round
2's was 1.88. Raw tokens per run of `harnu-spec` rose by about 0.30M (10%) against the baseline
instead of falling. The cost ratio of the baseline round is not stored in its report; `compare`
rebuilds it from retained usage and prints only the candidate round's.

Quality, as the gap `harnu-spec` minus Superpowers in each round (the control goal's rule), each
against its tolerance:

| measure                   | baseline gap | candidate gap | tolerance | verdict                             |
| ------------------------- | ------------ | ------------- | --------- | ----------------------------------- |
| hidden-test pass rate (%) | 4.41         | -8.75         | 2.00      | worse (gap fell 13.16, beyond 2.00) |
| coverage (%)              | 7.06         | -3.12         | 5.75      | worse (gap fell 10.18, beyond 5.75) |
| contradictions            | -0.58        | 0.06          | 0.50      | worse (gap rose 0.64, beyond 0.50)  |
| decisions left            | 0.42         | 0.53          | 1.00      | ok                                  |

Means behind the gaps, `harnu-spec` against Superpowers, baseline round then candidate round:
hidden-test pass rate 99.15 against 94.74, then 90.12 against 98.87; coverage 92.04 against 84.98,
then 87.98 against 91.11; contradictions 0.61 against 1.19, then 1.42 against 1.36; decisions left
1.44 against 1.03, then 4.11 against 3.58.

Four things fail the rule, each on its own:

- The cost goal is missed: the ratio to Superpowers is 1.69 against a limit of 1.50.
- The broken-build floor is missed: the lowest run of `harnu-spec` scored 43.75% hidden tests,
  against a floor of 70. It is 2 of the 12 runs, both repeats of one problem, which scored 43.75 twice
  (spread 0.00) while Superpowers passed that problem in full. Every other run is at or above 95.83.
- The hidden-test gap to Superpowers went from 4.41 points ahead to 8.75 behind. Most of it is that
  one problem: `harnu-spec` fell 9.03 points (99.15 to 90.12) while Superpowers rose 4.13.
- The coverage gap went from 7.06 points ahead to 3.12 behind, and the contradictions gap rose from
  -0.58 to 0.06.

Decisions left is within tolerance (gap 0.53 against 0.42).

### Acceptance criteria

| id    | outcome                                                                                                                                                       |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-12 | **failed.** `compare` says `rejected`: the cost ratio goal is missed (1.69 against 1.50), the broken-build floor is missed, and three quality gaps are worse. |
| AC-13 | not in this change. The 2026-12-09 amendment moved the non-goal half, and its blind count, to step stp-21 (R-11).                                             |
| AC-14 | **not run.** Step 3 stops here when dev is not accepted, so there is no holdout round, no `compare <C> <D>` and no freshness yes or no.                       |

### What this means

Per the spec ("When something fails"): no re-run with a tuned candidate. PR #541 stays open and
unmerged, and nothing in it, the skill or the spec was touched. The operator decides what comes next.

Reading the numbers, for that decision only. Nothing was changed or re-run on this basis:

- Candidate v3 cost more, not less: raw tokens per run rose about 10% against the baseline and the
  raw-token ratio to Superpowers went from 1.88 (round 2) to 2.45. In dollars the ratio is 1.69, so
  the cache-read discount makes `harnu-spec` look closer than raw tokens do, but still above 1.50.
- The floor miss is the larger finding. One problem produced two runs at 43.75% in both repeats, so
  it is a consistent failure on that problem, not noise between repeats. One dev round cannot say
  whether the batched or handoff levers cause it; the round does not trace a run to a lever.
- Superpowers moved again between rounds at the same pin (hidden-test pass 94.74, 98.43, 98.87;
  coverage 84.98, 88.74, 91.11), so part of every gap change is the control. The gap to the control
  is still the rule, and it is worse on three measures.

## Round 4 (candidate v4: one parallel review round)

Status: **dev rejected. S-2 stopped at step 3.** No holdout round was run and none is owed.

This round measures candidate v4 (parent spec `docs/specs/2026-11-harnu-spec/spec.md`, Amendments row
of 2026-12-14): one parallel review round with every reviewer of the tier in one message, one fix
pass, and at most one targeted re-review. Its goal is the same as round 3's, declared at run time as
`--goal 'control:superpowers:cost<=1.5'`.

### Rounds

| role                        | round id          | pin                                        | goal                          |
| --------------------------- | ----------------- | ------------------------------------------ | ----------------------------- |
| baseline (dev)              | `20261125-031734` | `6745f001d9cc3e3c7f149daf37252f512715995f` | none                          |
| candidate B4 (dev)          | `20261229-213040` | `4cb271e9f8de6cd2138ca5e9f8910f7d44bea979` | control:superpowers:cost<=1.5 |
| holdout C, D (baseline, v4) | not run           | not run                                    | -                             |

`4cb271e9f8de6cd2138ca5e9f8910f7d44bea979` is the head of PR #611 (branch
`feat/t674-parallel-review`). It did not move between the start of the round and this write-up. The
harness ran from a detached checkout of `feat/bakeoff-cost-goal` at `8e41079c2` (PR #543, draft, not
merged), with `--jobs 6`. Superpowers ran at `bb92a777`, the same pin as the baseline. The round
finished in one pass: 12 runs per contestant, none incomplete, none failed, no resume.
`compare 20261125-031734 20261229-213040` exited 1 (a verdict, not a refusal).

Models were pinned to the baseline's: `claude-opus-5-5` (contestant, builder) and
`claude-sonnet-5-5` (operator, judges, reviewers), by full id on the command line and by
`ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL` and `ANTHROPIC_DEFAULT_HAIKU_MODEL`.
The round's transcripts name no other model id. The Claude Code version is not the baseline's:
2.1.332 then, 2.1.358 now.

### Dev (6 problems, 2 repeats, 3 judges)

Rule: `docs/dev/bakeoff.md`, "A control goal", cost metric. Verdict: **rejected**.

Cost and tokens against the control, same round:

| measure                        | candidate mean (harnu-spec) | control mean (Superpowers) | ratio | limit | verdict                   |
| ------------------------------ | --------------------------- | -------------------------- | ----- | ----- | ------------------------- |
| estimated cost per run, USD    | 3.283480                    | 1.594999                   | 2.06  | 1.50x | goal missed               |
| tokens per run (raw, for ref.) | 3,125,894.17                | 1,169,136.42               | 2.67  | -     | not the goal, for reading |
| lowest run, hidden-test pass   | 95.83                       | -                          | -     | 70.00 | met                       |

The same ratios in the baseline round, under the same price table:

| ratio to Superpowers   | baseline round | round 4 |
| ---------------------- | -------------- | ------- |
| estimated cost per run | 1.89           | 2.06    |
| raw tokens per run     | 2.40           | 2.67    |

Two different questions, two answers:

- **Is the cost at most 1.5 times Superpowers'?** No: 2.06. This is the round's declared goal.
- **Did the ratio fall below the baseline's?** No: it rose from 1.89 to 2.06. This is what step
  stp-23 asks.

The baseline report stores no cost, so its ratio was rebuilt from the retained usage with the
harness's own `methodCost`, in a read-only script. The same script returns `compare`'s 2.06 for this
round and 1.69 for round 3.

Estimated cost per run by role, USD, baseline round then round 4. The author column is the spec
session with its sub-agents, the reviewers included:

| contestant  | author         | simulated operator | build          | total          |
| ----------- | -------------- | ------------------ | -------------- | -------------- |
| harnu-spec  | 2.343 to 2.525 | 0.027 to 0.033     | 0.595 to 0.725 | 2.964 to 3.283 |
| Superpowers | 0.999 to 1.026 | 0.023 to 0.033     | 0.549 to 0.536 | 1.571 to 1.595 |

Quality, as the gap `harnu-spec` minus Superpowers in each round (the control goal's rule), each
against its tolerance:

| measure                   | baseline gap | candidate gap | tolerance | verdict                            |
| ------------------------- | ------------ | ------------- | --------- | ---------------------------------- |
| hidden-test pass rate (%) | 4.41         | -0.54         | 2.00      | worse (gap fell 4.95, beyond 2.00) |
| coverage (%)              | 7.06         | -0.76         | 7.57      | worse (gap fell 7.82, beyond 7.57) |
| contradictions            | -0.58        | 0.00          | 0.50      | worse (gap rose 0.58, beyond 0.50) |
| decisions left            | 0.42         | -0.36         | 1.06      | ok                                 |

Means behind the gaps, `harnu-spec` against Superpowers, baseline round then candidate round:
hidden-test pass rate 99.15 against 94.74, then 99.15 against 99.69; coverage 92.04 against 84.98,
then 86.42 against 87.18; contradictions 0.61 against 1.19, then 1.42 against 1.42; decisions left
1.44 against 1.03, then 4.47 against 4.83.

Four things fail the rule, each on its own:

- The cost goal is missed: the ratio to Superpowers is 2.06 against a limit of 1.50.
- The hidden-test gap to Superpowers went from 4.41 points ahead to 0.54 behind. `harnu-spec` did not
  move (99.15 in both rounds); Superpowers rose from 94.74 to 99.69.
- The coverage gap went from 7.06 points ahead to 0.76 behind: `harnu-spec` fell 5.62 points and
  Superpowers rose 2.20. It is past its tolerance by 0.25 points.
- The contradictions gap rose from -0.58 to 0.00: `harnu-spec` went from 0.61 to 1.42 per artifact.

Decisions left is within tolerance. The broken-build floor is met.

### Acceptance criteria

| id                 | outcome                                                                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| AC-12              | **failed.** `compare` says `rejected`: the cost ratio goal is missed (2.06 against 1.50) and three quality gaps are worse.              |
| AC-13              | not in this change. The 2026-12-09 amendment moved the non-goal half, and its blind count, to step stp-21 (R-11).                       |
| AC-14              | **not run.** Step 3 stops here when dev is not accepted, so there is no holdout round, no `compare <C> <D>` and no freshness yes or no. |
| stp-23, cost ratio | **not met.** The ratio to Superpowers did not fall below the baseline's: 2.06 against 1.89.                                             |
| stp-23, gaps hold  | **not met.** The hidden-test and coverage gaps to Superpowers are both worse than the baseline's beyond tolerance.                      |

### What this means

Per the spec ("When something fails"): no re-run with a tuned candidate. PR #611 stays open and
unmerged, and nothing in it, the skill or the spec was touched. The operator decides what comes next.

Reading the numbers, for that decision only. Nothing was changed or re-run on this basis:

- One parallel round did not make the skill cheaper. Cost per run rose about 11% against the
  baseline (2.964 to 3.283 USD), in the author session and in the build, while Superpowers' cost held
  (1.571 to 1.595).
- Sub-agents per run went from 5.17 to 5.83, so the candidate did not spawn fewer of them. The round
  records counts only, so it cannot say how many review rounds a run held.
- All three earlier candidates had a lower cost ratio than the baseline's 1.89 once it is rebuilt:
  1.61 (round 1), 1.52 (round 2) and 1.69 (round 3). Each was still rejected.
- Part of the hidden-test and coverage gap changes is the control moving (Superpowers rose on both).
  The gap to the control is still the rule.
- The Claude Code version differs from the baseline's, so a change between rounds is not only the
  candidate. The ratio inside one round compares both contestants on the same version.
