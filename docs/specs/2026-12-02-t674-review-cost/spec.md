---
status: draft
tier: large
---

# harnu:spec: cut the review cost (T674)

## Problem

On the dev baseline round `20261125-031734` (12 runs per contestant), `harnu-spec` costs
2,882,648 tokens per run, spec and build together, with a run-to-run spread of 754,078.
Superpowers costs 1,200,320. Quality is ahead and must stay there: hidden-test pass rate 99.15%
against 94.74%, coverage 92.04% against 84.98%.

**Where the tokens go.** Measured from the round's usage records only, the transcripts under
`$HARNU_BAKEOFF_CACHE/rounds/20261125-031734/units/<problem>/harnu-spec/r<k>/transcripts/` and
each unit's `build.json`: input + cache write + cache read + output per message, each message
counted once, as the harness counts them. Main session and sub-agent transcripts were summed
separately, and the author's calls were split at the timestamp of the first reviewer. Mean per
run (rounded, so shares sum to 101%):

| part                                 | tokens per run | share |
| ------------------------------------ | -------------- | ----- |
| build phase                          | 0.488M         | 17%   |
| simulated operator                   | 0.019M         | 1%    |
| author, before the first reviewer    | 0.392M         | 14%   |
| author, from the first reviewer on   | 1.722M         | 60%   |
| reviewers, first round of each stage | 0.144M         | 5%    |
| reviewers, re-reviews                | 0.118M         | 4%    |

The author's session after the first reviewer is where the money goes. It is not the
reviewers: all of them together cost 0.262M. The author makes 23.4 calls in that part, and each
call re-reads a context that has grown to about 74k tokens (12k at the first call, 93k at the
last). Three facts drive the number of calls:

- **Re-reviews.** 26 of 35 stages were re-reviewed, 14 of them after a first round that raised
  no Blocker; 13 stages raised a Blocker in their first round. A re-review is a fresh reader, so
  it raises new findings: 143 Majors and 110 Nits over 26 re-reviews, each needing a disposition
  and often a fix. One run reviewed a stage three times. The author's spend after each re-review
  began sums to 0.82M per run, but that span also holds the closing work of the run, and the
  data cannot separate the two.
- **Fix, then check, one finding at a time.** After the first reviewer the author runs `check`
  in 9.3 calls per run, 8.1 of them in the same command as an edit. Calls that run `check` cost
  0.74M per run.
- **Nits.** 253 of 758 findings (33%) are Nits, which by the personas' own definition change
  nothing built, yet each takes a disposition row.

The build phase cannot be cut by a skill change except through the spec's size, and it is
already close to Superpowers (0.488M against 0.437M; both specs average about 197 lines). This
spec leaves it alone. Failure class of the change, as `docs/dev/bakeoff.md` asks: the review
loop re-spends the author's context on findings that block nothing.

Terms (Goldfish, stage, round, `check`, `critics.md`, disposition, approval question) are the
ones `resources/skills/skills/spec/SKILL.md` defines.

The request:

- R-1 Cut what `harnu:spec` spends per run without losing its quality lead.
- R-2 Measure where the tokens go before changing anything.
- R-3 Pick levers from the measurement; candidates were a smaller stage table, a cheaper
  reviewer model, a findings cap per reviewer, and re-review only on Blocker.
- R-4 Keep the bake-off as the regression check: hidden tests, coverage, contradictions and
  decisions left to the implementer must not get worse. Here "worse" means worse beyond
  `compare`'s tolerance, as `docs/dev/bakeoff.md` reads it.
- R-5 Fix the deadlock between "one re-review per stage" and "an open Blocker holds the approval
  question" when a re-review raises new Blockers.
- R-6 Accept the change with a dev round under the `tokens` goal against `20261125-031734`, then
  the holdout rounds with `--after`, against a token target stated as a number.

## Goals

- G-1 A dev round of the changed skill costs at most **2.0M tokens per run** (spec and build),
  with no quality measure worse beyond its tolerance; the number applies to the dev round only.
  The rule is the one `docs/dev/bakeoff.md` documents once the declared-goal change of `compare`
  merges (see S-2, "Before it starts"); as that change was specified: `--goal tokens` a candidate is accepted when
  mean tokens per run fall by more than `max(baseline spread, candidate spread)` and none of
  hidden-test pass rate, coverage, contradictions and decisions left gets worse by more than
  `max(baseline spread, candidate spread, floor)`. With the baseline's spread the candidate must
  stay under 2,882,648 − 754,078 = 2,128,570; 2.0M leaves 0.13M for a wider candidate spread. It
  also meets the T674 card's first target, at most twice Superpowers (2.40M).
- G-2 Expected saving by lever. These are estimates, not measurements:
  - a targeted re-check only after a fixed Blocker, about 0.4M: re-checks fall from 26 to at
    most 13 per 12 runs, out of a re-review span of at most 0.94M (0.82M author, 0.12M
    reviewers), less what the remaining re-checks cost;
  - no Nits, about 0.3M: a third fewer findings, applied to the fix-and-check calls;
  - one fix pass and one `check` per round, about 0.3M: the 9.3 fix-and-check calls become
    about 5 passes (3 stages, about 1 re-check, 1 before the approval question), about 4 fewer
    calls at about 0.07M each.

  The last two cut the same calls, so the net is likely below the 1.0M sum, against 0.88M
  needed. G-1 is a stretch, and NG-2 names the next lever.

**Non-goals:**

- NG-1 No new measuring tool. The Problem table is the measurement R-2 asks for, taken once from
  the records and by the method stated there; the acceptance rounds report totals (R-2).
- NG-2 No change to the stage table or the stage order. It is pinned verbatim by the approved
  `harnu:spec` spec; running stages in parallel is the next lever if this one misses G-1 (R-3).
- NG-3 No cheaper reviewer model. Reviewers cost 9% of a run, so even a free model saves at most
  0.26M (R-3).
- NG-4 No numeric findings cap per reviewer. Dropping Nits cuts a third of the findings without a
  number that could hide a Blocker (R-3).
- NG-5 No lint for a skipped re-check. The skill text is the rule, as it is today for the
  re-review (R-5).
- NG-6 No change aimed at the build phase (R-1).

**Anti-goals:** a dev round that meets 2.0M with a quality measure worse beyond tolerance; a
re-check that reads the conversation or anything besides the paths it is handed.

## Slices

### S-1 · A cheaper review loop

The changes to `resources/skills/skills/spec/`, in force for every tier. The text follows the
defaults of D-1 and D-2; the slice does not start until both are settled, and a different choice
changes the items and ACs it names.

1. **One round, one fix pass.** After each round (a stage's reviewers, or a re-check), in this
   order: write every finding's disposition (`fix`, `contest`, `escalate D-n`, `decline NG-n`,
   as today) to `critics.md`, and log them with one `mission_log` for the round (none outside
   Harnu; the bake-off runs without Harnu verbs, so the Problem's counts hold none). Its `kind`
   is `surprise` when any finding of the round changed the design, else `decision`; its `note`
   names the reviewer row and round, e.g. `critic round 1: F-4–F-9, 5 fix, 1 contest, 0
escalate, 0 decline; see critics.md` or `recheck-2 round 2: F-10–F-11, 2 fix, …`, which
   stays under Harnu's text cap. The fenced payload of the
   Recording paragraph becomes this round log and stays the schema-checked example; apply every
   `fix` in one pass; fill each `fix` row's evidence cell with the file and the section or AC id
   the fix changed, never a line number; run `check` once. If it still reports a finding, fix
   and re-run until clean: that is still the round's one `check` pass. Before the approval
   question `check` runs again, unless nothing changed since its last run.
2. **The re-check replaces the re-review (D-1).** A stage's reviewers never re-run after a
   round that ran; a reviewer recorded `not run` is retried as today. A stage gets one re-check
   only when its round raised at least one Blocker with disposition `fix`, and it runs before
   the next stage starts (for stage 3, before the approval question); otherwise the stage is
   done. The review section keeps the sentence "One re-review per stage", says it now means
   this re-check, and replaces "the worst case is twice the column" with "the worst case is the
   column plus one re-check per stage round". An operator's no or change still re-runs the stage it
   touches as a new round, which then follows this same loop. The Dispositions sentence "a
   re-review is a new row with the next round" becomes "a re-check is a new row with the next
   round".
3. **The re-check is targeted.** It is one Goldfish with the new persona `agents/recheck.md`,
   spawned like the others (D-14 applies). Its prompt is a second fenced block, for the re-check
   only, with the lines `Persona:`, `Spec:`, `Reading list:` (`critics.md`, plus the PRD and ADR
   when the tier carries them), `Stage: <n>` and `Findings: <first id>-<last id>` (the ids that
   round added); the generic fence is unchanged, and the spawning paragraph's "absolute paths and
   nothing else" names this exception. The persona-table row is `| re-check | agents/recheck.md |
critics.md, plus the PRD and ADR the tier carries |`. `recheck.md` holds the stage-to-reviewer
   map of the stage table (1: comprehension; 2: critic, overhead, traceability; 3: readiness) and
   reads, within that id range, the Findings rows of those reviewers with severity `Blocker`
   and disposition `fix`. For each it says `resolved` or `open`, quoting the spec line. Each row's
   evidence cell names the passage that fix changed; the re-check raises a new finding only as
   a Blocker, and only inside such a passage. It opens like the other personas (read-only, no
   history, no conversation); its `## Output` has two fenced tables: `| id | verdict | where |` (verdict `resolved` or
   `open`, `where` the quoted passage) for the listed rows, then the standard
   `| severity | where | finding | what would fix it |` table holding `Blocker` rows only. In
   `critics.md` the re-check is one Reviewers row named `recheck-<n>` (the stage number) whose
   round is the stage round's number plus one; a retry takes the next number after that. An `open` Blocker or a new
   one becomes a Findings row with reviewer `recheck-<n>`; a `resolved` one adds no row.
4. **No third review.** The paragraph "An open `Blocker` holds the question" is rewritten: a
   Blocker is closed by its disposition, and a re-check's Findings row is never sent to a
   reviewer again. The author closes it with `fix` (evidence: the changed section), `contest`
   (checkable evidence), `escalate D-n` (a new open row) or `decline NG-n`. Once every Blocker row has one, the
   approval question may run. The paragraph keeps the sentence "While a `Blocker` is open, the
   approval question is not asked."
5. **No Nits (D-2).** The five stage personas, `comprehension.md`, `critic.md`, `overhead.md`,
   `traceability.md` and `readiness.md`, define two severities, `Blocker` and `Major`; their
   report templates drop the `Nit` example, and each says: "A finding that changes nothing built
   is not reported." `recheck.md` defines `Blocker` only.
6. **The parent spec.** Append one Amendments row to `docs/specs/2026-11-harnu-spec/spec.md`,
   with `by` set to `T674`: AC-32's "one re-review per stage" now means one targeted re-check per
   stage, run only after a fixed Blocker; AC-33's personas drop `Nit` and the re-check gets its
   own spawn fence; AC-38's log is one `mission_log` per round, and a re-check's Blocker closes by
   its disposition.

Staging needs no code: it copies the whole skill folder (`src/main/bundled-skills.ts:869`). The
tests that pin the review text move with it: the persona list, severities and spawn payload in
`tests/spec-skill-review.test.ts` and the anchors of its `mutations.json`, the staged-file
assertion in `tests/bundled-spec-skill.test.ts`. AC-7's two cases are new fixture files under
`tests/fixtures/spec-skill/review/critics/`, read by `tests/spec-skill-review.test.ts` like the
existing lint cases.
`spec-check` needs no new rule: each `recheck-<n>` row is its own reviewer, so a failed re-check
of one stage fails `reviewer-not-run` even when another stage's re-check ran.

- depends-on: —
- substrate: worktree
- files-may-touch: `resources/skills/skills/spec/SKILL.md`, `resources/skills/skills/spec/agents/*.md`, `docs/specs/2026-11-harnu-spec/spec.md`, `tests/spec-skill-review.test.ts`, `tests/fixtures/spec-skill/review/mutations.json`, `tests/fixtures/spec-skill/review/critics/*.md`, `tests/bundled-spec-skill.test.ts`, `CHANGELOG.md`
- produces: cheaper-review-loop
- consumes: existing:goldfish-review
- gated-by: D-1, D-2
- acs: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9

### S-2 · Measure it on dev and holdout

**Before it starts.** The declared-goal change of `compare` (mission step stp-19, branch
`feat/bakeoff-declared-goal`) is merged to `main`. It adds the `run` flag `--goal tokens`, the
rule G-1 quotes, the floors of the two counts, and the holdout taking the dev round's goal, and
documents them in `docs/dev/bakeoff.md` and `scripts/eval/bakeoff/README.md`. If it is not on
`main` when S-2 is dispatched, the session raises an operator blocker naming the branch and
stops. The goal is read
from the candidate round only, so the baseline and any fresh baseline A take no `--goal`. If the
merged rule differs from what G-1 quotes, S-2 stops and asks the operator before any round. S-1's pull request
is open and frozen: its head, whose full commit SHA is `<S1>`, gets no commit until S-2 ends, and a commit after B starts
means S-2 starts over.

S-2 runs in a worktree of the branch `docs/t674-result`, cut from an up-to-date `main` that holds
the declared-goal change; the rounds run from there. The rounds measure `<S1>` before it merges: S-2 depends on S-1's open, frozen head, never on its merge. The prerequisites of `docs/dev/bakeoff.md` (Go 1.24 on
`PATH`, the cache variables) apply. The `run` defaults equal the baseline's `round.json` (models
`claude-opus-5-5` for contestant and builder, `claude-sonnet-5-5` for operator and judges, 2
repeats, 3 judges, every dev problem), so no other flag is passed. Every command runs under
`nice -n 19`.

1. The S-2 session runs `nice -n 19 npm run eval:bakeoff -- run --goal tokens --skill-ref <S1>`,
   giving the dev round B.
2. It runs `npm run eval:bakeoff -- compare 20261125-031734 <B>`. If `compare` refuses the pair
   (exit 2, the rounds differ or share no problem), it runs a fresh baseline
   `nice -n 19 npm run eval:bakeoff -- run --skill-ref 6745f001d9cc3e3c7f149daf37252f512715995f`
   (the baseline round's `harnu-spec` pin), giving A, then
   `npm run eval:bakeoff -- compare <A> <B>`. If that also exits 2, it writes `result.md`
   with how far it got and stops.
3. Only if step 2 is `accepted` with the `harnu-spec` mean at most 2.0M: the session never sets
   `HARNU_BAKEOFF_HOLDOUT`. It first writes and pushes the dev table of step 4, then raises an
   operator blocker carrying the three holdout commands and stops. The operator runs them in
   their own shell:
   `nice -n 19 npm run eval:bakeoff -- run --split holdout --after <B> --skill-ref 6745f001d9cc3e3c7f149daf37252f512715995f`
   gives C, `nice -n 19 npm run eval:bakeoff -- run --split holdout --after <B> --skill-ref <S1>`
   gives D, then `npm run eval:bakeoff -- compare <C> <D>`, and types back into the parked S-2
   session the verdict, the means and tolerances, and whether a freshness warning printed (yes
   or no), with no problem name. The session then adds the holdout table.
4. The session writes `docs/specs/2026-12-02-t674-review-cost/result.md` in its worktree,
   commits it, pushes it and opens a draft pull request: the round ids and each verdict, then one table per split with
   the columns `measure | baseline mean | candidate mean | tolerance | ok or worse`, one row for
   tokens per run and one for each of the four quality measures, as `compare` printed them, plus yes or no for a
   holdout freshness warning, never its text. Aggregates only: no problem name or id.

S-1 merges only when AC-10 and AC-11 both hold and no freshness warning printed. Otherwise
`result.md` records how far it got, the S-1 pull request stays open and unmerged, and what to
try next (NG-2's lever, a fresh holdout problem, or closing it) is the operator's call.

- depends-on: S-1
- substrate: worktree
- files-may-touch: `docs/specs/2026-12-02-t674-review-cost/result.md`
- produces: —
- consumes: cheaper-review-loop, existing:bakeoff-declared-goal
- acs: AC-10, AC-11

## Acceptance criteria

From `docs/specs/2026-11-harnu-spec/spec.md`: AC-31, staging copies the scripts beside `SKILL.md`
and the staged checker runs anywhere; AC-32, the stage table verbatim, at most five sub-agents a
round, one re-review per stage; AC-33, the personas and the paths-only spawn payload; AC-38, the
dispositions logged and an open Blocker holding the approval question.

| id    | statement                                                                                                                                                                                                                                                                                                                                                              | proof                                                                                                              | refines/inherits                                          | covers        |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- | ------------- |
| AC-1  | The review section re-checks a stage only when its round raised a Blocker with disposition `fix`, before the next stage, never re-runs a reviewer after a round that ran (except an operator's change or a `not run` retry), keeps the stage table and "One re-review per stage", and states the new worst case; the parent spec has the Amendments row of S-1 item 6. | test:tests/spec-skill-review.test.ts::a stage is re-checked only after a fixed Blocker                             | refines AC-32 of `docs/specs/2026-11-harnu-spec/spec.md`  | R-3, R-1      |
| AC-2  | `agents/recheck.md` has the read-only, no-history opening and the stage-to-reviewer map, reports each listed Blocker `resolved` or `open`, raises Blockers only inside passages named in a `fix` row's evidence, and defines `Blocker` only.                                                                                                                           | test:tests/spec-skill-review.test.ts::the recheck persona checks listed Blockers only                              | —                                                         | R-3           |
| AC-3  | The persona table has the `re-check` row of S-1 item 3 (`critics.md`, plus the PRD and ADR the tier carries); the re-check has its own spawn fence with `Stage:` and `Findings:` lines, and the generic fence keeps `Persona`, `Spec`, `Reading list` only.                                                                                                            | test:tests/spec-skill-review.test.ts::the spawn payload carries paths and the re-check stage only                  | refines AC-33 of `docs/specs/2026-11-harnu-spec/spec.md`  | R-3           |
| AC-4  | The "An open `Blocker` holds the question" paragraph no longer waits for a later review: a re-check's Findings row is never reviewed again and is closed by its disposition.                                                                                                                                                                                           | test:tests/spec-skill-review.test.ts::a Blocker after the re-check is closed without a third review                | refines AC-38 of `docs/specs/2026-11-harnu-spec/spec.md`  | R-5           |
| AC-5  | The review text orders each round as: dispositions to `critics.md`, one `mission_log` for the round, one fix pass, the evidence of each `fix` row, one `check` re-run until clean.                                                                                                                                                                                     | test:tests/spec-skill-review.test.ts::one fix pass and one check per round                                         | refines AC-38 of `docs/specs/2026-11-harnu-spec/spec.md`  | R-1           |
| AC-6  | The five stage personas each define `Blocker` and `Major` and no `Nit`, and say a finding that changes nothing built is not reported.                                                                                                                                                                                                                                  | test:tests/spec-skill-review.test.ts::personas define Blocker and Major only                                       | refines AC-33 of `docs/specs/2026-11-harnu-spec/spec.md`  | R-3           |
| AC-7  | A `critics.md` with `recheck-1` last `not run` and `recheck-3` `ran` fails with `reviewer-not-run`; one whose re-check rows ran and are all disposed passes.                                                                                                                                                                                                           | test:tests/spec-skill-review.test.ts::critics lint keeps each stage's re-check apart                               | —                                                         | R-5           |
| AC-8  | Staging copies `agents/recheck.md` beside the other personas, and the staged checker still runs outside the repo.                                                                                                                                                                                                                                                      | test:tests/bundled-spec-skill.test.ts::staging copies scripts beside SKILL.md and the staged checker runs anywhere | inherits AC-31 of `docs/specs/2026-11-harnu-spec/spec.md` | R-3           |
| AC-9  | `CHANGELOG.md` has a dated entry for the cheaper review loop.                                                                                                                                                                                                                                                                                                          | record:changelog                                                                                                   | —                                                         | R-3           |
| AC-10 | The dev round B, run with `--goal tokens`, is `accepted` by `compare` (no regression in the four measures, tokens down beyond the spread), and its `harnu-spec` mean is at most 2.0M tokens per run; `result.md` records both and each measure with its tolerance.                                                                                                     | record:bakeoff-compare                                                                                             | —                                                         | R-6, R-1, R-4 |
| AC-11 | `compare <C> <D>` on the holdout is `accepted` (no regression in the four measures, token mean not up beyond tolerance), and `result.md` records its verdict and aggregates with no problem name or id.                                                                                                                                                                | record:bakeoff-compare                                                                                             | —                                                         | R-6, R-4      |

## Open decisions

| id  | question                               | options                                                                                                                                                                    | default                    | status |
| --- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ------ |
| D-1 | When is a stage re-checked (R-3, R-5)? | only after a fixed Blocker: biggest saving, Major fixes go unchecked; after a fixed Blocker or Major: re-checks stay at most stages, saving shrinks to the targeting alone | only after a fixed Blocker | open   |
| D-2 | Do reviewers still report Nits (R-3)?  | no Nits: a third fewer findings, wording slips are not caught; Nits listed but need no disposition: needs a new `check` rule; keep as today: no saving                     | no Nits                    | open   |

Recommendation: both defaults. D-1: a Major left unchecked is still fixed and logged, and the
holdout round is the guard. D-2: a Nit changes nothing built by the personas' own definition.

## Amendments · Deviations

| date | kind | what changed | by  |
| ---- | ---- | ------------ | --- |
