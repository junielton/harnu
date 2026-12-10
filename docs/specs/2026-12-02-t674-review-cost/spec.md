---
status: draft
tier: large
---

# harnu:spec: a cheaper review loop that cannot settle a decision (T674, BUG-259)

## Problem

Two problems with one place to fix them: the loop that answers reviewer findings.

**It costs too much.** On the dev baseline round `20261125-031734` (12 runs per contestant),
`harnu-spec` costs 2,882,648 tokens per run, spec and build together, with a run-to-run spread of
754,078. Superpowers costs 1,200,320. Quality is ahead and must stay there: hidden-test pass rate
99.15% against 94.74%, coverage 92.04% against 84.98%.

Where the tokens go, from the round's usage records only (the transcripts under
`$HARNU_BAKEOFF_CACHE/rounds/20261125-031734/units/<problem>/harnu-spec/r<k>/transcripts/` and each
unit's `build.json`; input + cache write + cache read + output per message, each message once; the
author's calls split at the first reviewer's timestamp). Mean per run, rounded:

| part                                 | tokens per run | share |
| ------------------------------------ | -------------- | ----- |
| author, from the first reviewer on   | 1.722M         | 60%   |
| build phase                          | 0.488M         | 17%   |
| author, before the first reviewer    | 0.392M         | 14%   |
| reviewers, first round of each stage | 0.144M         | 5%    |
| reviewers, re-reviews                | 0.118M         | 4%    |
| simulated operator                   | 0.019M         | 1%    |

The reviewers are cheap. The author's loop around them is not: 23.4 calls, each re-reading a
context of about 74k tokens. Three things drive the calls:

- **Re-reviews.** The 12 runs (6 dev problems, 2 repeats) held 35 stages, not 36: the records show one stage fewer, unexplained by numbers alone.
  26 were re-reviewed, 14 after a round with no Blocker; 13 raised a Blocker in their first round.
  A re-review is a fresh reader, so it raises new findings (143 Majors and 110 Nits over 26), each
  needing a disposition. The author's spend after re-reviews began is 0.82M per run, a span that also holds
  the run's closing work; the data cannot separate the two.
- **Fix, then check, one finding at a time.** After the first reviewer the author runs `check` in
  9.3 calls per run, 8.1 of them together with an edit: 0.74M per run.
- **Nits.** 253 of all 758 findings (33%) are Nits (143 in first rounds, 110 in re-reviews), and
  a Nit changes nothing built.

The build phase is close to Superpowers (0.488M against 0.437M, specs of about 197 lines each), so
this change leaves it alone.

**It settles decisions nobody made.** One reader went through the 12 `harnu-spec` specs of the
baseline round. Its judgement, not a measurement: 4 clear cases, in 3 of the 12 specs, of a
non-goal that narrows what a shipped slice does with no operator answer behind it, plus 3
borderline ones. All 4 clear cases came from closing a reviewer finding with a non-goal. The
earlier T601 bake-off lost points the same way. It also lost points on an AC anchored on the start
of a program's output, when the program printed progress first.

Failure classes, as `docs/dev/bakeoff.md` asks: the review loop re-spends the author's context on
findings that block nothing; and the review loop lets a non-goal stand in for an operator's answer.

Terms (Goldfish, stage, round, `check`, `critics.md`, disposition, approval question, the stage
table and its Sub-agents column, the generic spawn fence, which tier carries a PRD or ADR: Complex
only) are those of `resources/skills/skills/spec/SKILL.md`. D-14 there: every reviewer runs on a
model other than the author's when one is available. Spread, tolerance and floor are those of
`compare` (`docs/dev/bakeoff.md`, "`compare` and the acceptance rule").

The request:

- R-1 Cut what `harnu:spec` spends per run without losing its quality lead.
- R-2 Measure where the tokens go before changing anything.
- R-3 Pick levers from the measurement; candidates were a smaller stage table, a cheaper reviewer
  model, a findings cap, and re-review only on Blocker.
- R-4 Keep the bake-off as the regression check: hidden tests, coverage, contradictions and
  decisions left must not get worse beyond `compare`'s tolerance.
- R-5 Fix the deadlock between "one re-review per stage" and "an open Blocker holds the approval
  question" when a re-review raises new Blockers.
- R-6 Accept the change with a dev round under the `tokens` goal against `20261125-031734`, then the
  holdout rounds with `--after`.
- R-7 Neither an open question nor a reviewer finding is closed by a non-goal that narrows what a
  slice does without an operator answer behind it; D-3 decides the form that answer takes.
- R-8 A D-n asked about one entry point says what its sibling entry points do. A sibling entry
  point is another command, flag, endpoint or function through which a user reaches the same
  behaviour.
- R-9 An AC about printed or returned text names the stream, the match mode and what else the run
  emits.
- R-10 Readiness flags a narrowing non-goal no D-n covers, and an output AC whose framing the spec
  contradicts or never states.
- R-11 The non-goal half is proven by its own threshold, written before any round.

## Goals

- G-1 The token target is the rule: `compare` with `--goal tokens` says `accepted`, so mean tokens
  per run fall by more than `max(baseline spread, candidate spread)` with no quality measure worse
  beyond `max(baseline spread, candidate spread, floor)`. As information: with the baseline's
  spread the candidate lands under about 2.13M (2,882,648 − 754,078).
- G-2 Expected gross saving by lever, estimates only: a targeted re-check only after a fixed
  Blocker, about 0.4M (re-checks fall from 26 to at most 13 per 12 runs, the stages whose first
  round raised a Blocker); no Nits, about 0.3M; one
  fix pass and one `check` per round, about 0.3M (about 5 passes instead of 9.3 calls). The last two
  cut the same calls, so the net is below the 1.0M sum, against more than 0.754M needed. A risk on
  the other side: the non-goal rules can add D-n rows and operator questions. No number is
  claimed for that.
- G-3 A reviewer can tell, from the spec alone, which D-n backs each narrowing non-goal, and an
  output AC can be proven in the run it describes.

**Non-goals:**

- NG-1 No new measuring tool: R-2 is met by the Problem table, by the method stated there (R-2).
- NG-2 No change to the stage table or order; running stages in parallel is the next lever if the
  dev round is not accepted (R-3).
- NG-3 No cheaper reviewer model: reviewers cost 9% of a run (R-3).
- NG-4 No numeric findings cap: dropping Nits cuts a third without a number that could hide a
  Blocker (R-3).
- NG-5 No lint for a skipped re-check; the skill text is the rule (R-5).
- NG-6 No change aimed at the build phase (R-1).
- NG-7 No assumptions list before the approval question and no `spec-check` lint for non-goals; the
  readiness check carries the non-goal rule (R-7, R-10).

**Anti-goals:** a dev round accepted on tokens with a quality measure worse beyond tolerance; a
re-check that reads anything besides the paths it is handed; a rule that names a corpus problem.

## Slices

### S-1 · The skill change

Changes to `resources/skills/skills/spec/`, every tier. Items 6 and 9 follow D-3's answer: a
D-n row only.

**The review loop.**

1. _One round, one fix pass._ After a round (a stage's reviewers, or a re-check): write every
   disposition to `critics.md`; log the round with one `mission_log` (none outside Harnu); apply
   every `fix` in one pass; fill each `fix` row's evidence with the file and the section or AC id
   it changed; run `check`, re-running until clean. `check` runs again before the approval question
   only if something changed. The round log's `kind` is `surprise` when a finding changed the
   design, else `decision`; its `note` is
   `<reviewer names, comma-separated> round <r>: F-<a>–F-<b>, <k> fix, <k> contest, <k> escalate, <k> decline; see critics.md`.
2. _Re-check only after a fixed Blocker (D-1)._ A stage's reviewers never re-run after a round that
   ran (a `not run` reviewer is retried, and an operator's change re-runs the stage it touches as a
   new round). Each stage round gets one re-check, before the next stage starts (for stage 3,
   before the approval question), only when it raised a Blocker with disposition `fix`. "One
   re-review per stage" stays and now means this re-check; the worst case becomes "the Sub-agents
   column plus one re-check per stage round"; "a re-review is a new row" becomes "a re-check is a
   new row".
3. _The re-check._ One Goldfish with the new persona `agents/recheck.md` (D-14 applies), spawned
   from a second fence of its own: `Persona:`, `Spec:`, `Reading list:` (`critics.md`, plus the PRD
   and ADR the tier carries), `Stage: <n>`, `Findings: <first id>-<last id>`. The persona table
   gets the row `| re-check | agents/recheck.md | critics.md, plus the PRD and ADR the tier carries |`.
   `recheck.md` opens like the other personas, holds the stage map (1: comprehension; 2: critic,
   overhead, traceability; 3: readiness), and checks only that range's `Blocker` rows with
   disposition `fix`. Its output has two tables: `| id | verdict | where |` (`resolved` or `open`,
   with the quoted passage), then the usual findings table with `Blocker` rows only, raised only
   inside passages a `fix` changed. In `critics.md` it is one Reviewers row `recheck-<n>` (the stage),
   round = the stage round plus one, so a later stage round's re-check is a later round of the same
   name; its `open` and new Blockers become Findings rows under that name. The spawning sentence
   becomes "The prompt carries absolute paths and nothing else; the re-check fence adds only its
   `Stage:` and `Findings:` lines." In `tests/spec-skill-review.test.ts`, `recheck` joins the
   shipped persona list, and the severity check splits: the five stage personas need `Blocker` and
   `Major`, `recheck.md` needs `Blocker` only.
4. _No third review._ The "An open `Blocker` holds the question" paragraph becomes, whole: "A
   `Blocker` closes when its disposition is written: `fix` with its evidence, `contest`, or
   `escalate D-n`. A re-check's Findings row is never sent to a reviewer again. While a `Blocker` is
   open, the approval question is not asked."
5. _No Nits (D-2)._ `comprehension.md`, `critic.md`, `overhead.md`, `traceability.md` and
   `readiness.md` define `Blocker` and `Major` only and say "A finding that changes nothing built is
   not reported." `recheck.md` defines `Blocker` only.

**The non-goal and output rules.**

6. _A non-goal never settles a decision (D-3)._ In the Decisions step, the Dispositions paragraph
   and both `TEMPLATE.md` copies: a non-goal narrows a slice when it states what a shipped slice
   does or does not do for an input, mode, flag, error or entry point. An open question or a
   reviewer finding that would be closed that way becomes a D-n first (`escalate D-n`, asked in the
   same `harnu:one-by-one` pass as every other D-n, so no extra round trip), and the non-goal names
   that D-n in its own sentence. `decline NG-n` stays only for a finding about something no slice
   ships. Readiness checks that the D-n exists and covers the non-goal; an open D-n passes, since its
   slice is gated until the operator answers it.
7. _Siblings._ In the same places as item 6: a D-n asked about one entry point gives each sibling
   entry point (R-8) its value, or says "same as <sibling>".
8. _Output ACs._ In the Write-the-bundle step: an AC about printed or returned text names the
   stream, the match mode (equals, contains, starts with, ends with) and what else the run emits
   (progress, banners, warnings, blank lines), unless the match mode is unaffected by that other
   output, as `contains` is.
9. _The readiness check._ `readiness.md` raises a `Blocker` for a narrowing non-goal that names no
   D-n, or whose D-n question does not cover what it narrows, and for an output AC the spec's own
   stated output contradicts; a `Major` for an output AC that names no stream or match mode, or is
   anchored on a position in output the spec never describes. These go in the existing findings
   table: the readiness report gets no separate Non-goals section, since every failing non-goal
   already becomes a findings row.

**Also.** Append one Amendments row (by `T674`) to `docs/specs/2026-11-harnu-spec/spec.md`: AC-32's
re-review is now the targeted re-check; AC-33's personas drop `Nit` and the re-check has its own
fence; AC-38's log is one per round and a re-check Blocker closes by its disposition. Staging needs
no code: it copies the whole skill folder (`src/main/bundled-skills.ts:869`). AC-6's fixture is
`tests/fixtures/spec-skill/review/critics/recheck-not-run.md`; AC-10's four are listed under the
ACs. `spec-check` needs no new rule: `reviewer-not-run` keeps the latest round per reviewer name
(`resources/skills/skills/spec/scripts/spec-check-core.mjs:613-616`), so each `recheck-<n>` is
judged on its own.

- depends-on: —
- substrate: worktree
- files-may-touch: `resources/skills/skills/spec/SKILL.md`, `resources/skills/skills/spec/TEMPLATE.md`, `docs/specs/TEMPLATE.md`, `resources/skills/skills/spec/agents/*.md`, `docs/specs/2026-11-harnu-spec/spec.md`, `tests/spec-skill-review.test.ts`, `tests/spec-skill-authoring.test.ts`, `tests/bundled-spec-skill.test.ts`, `tests/fixtures/spec-skill/review/mutations.json`, `tests/fixtures/spec-skill/review/*.md`, `tests/fixtures/spec-skill/review/critics/*.md`, `docs/user/bundled-skills.md`, `CHANGELOG.md`
- produces: cheaper-review-loop, non-goal-rules
- consumes: existing:goldfish-review
- gated-by: —
- acs: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-11

### S-2 · Measure it on dev and holdout

**Before it starts.** The declared-goal change of `compare` (mission step stp-19, branch
`feat/bakeoff-declared-goal`) is on `main`, documenting `--goal tokens` in `docs/dev/bakeoff.md`;
if not, raise an operator blocker naming the branch and stop. If its rule differs from G-1's, stop
and ask the operator. The goal is read from the candidate round only, so baselines take no `--goal`.
S-1's pull request is open and frozen: `<S1>` is its head's full commit SHA. A later commit that
changes nothing under `resources/skills/skills/spec/` (a rebase onto `main`, a CHANGELOG date) is
allowed; any other commit after B starts means S-2 starts over. S-2 depends on that head, never on
S-1's merge.

S-2 runs in a worktree of the branch `docs/t674-result`, cut from an up-to-date `main`, under the
prerequisites of `docs/dev/bakeoff.md`. The `run` defaults equal the baseline's `round.json`
(`claude-opus-5-5` contestant and builder, `claude-sonnet-5-5` operator and judges, 2 repeats, 3
judges, every dev problem). Every `run` is under `nice -n 19`.

1. `nice -n 19 npm run eval:bakeoff -- run --goal tokens --skill-ref <S1>` gives the dev round B.
2. `npm run eval:bakeoff -- compare 20261125-031734 <B>`. If it refuses the pair (exit 2), run
   `nice -n 19 npm run eval:bakeoff -- run --skill-ref 6745f001d9cc3e3c7f149daf37252f512715995f`
   (the baseline's `harnu-spec` pin) for A, then `npm run eval:bakeoff -- compare <A> <B>`; if that
   also exits 2, record it and stop.
3. If dev is accepted, settle AC-13 (the blind count, below) before anything else. If AC-13 fails
   or is inconclusive, stop here.
4. If AC-13 passes: write and push the dev part of `result.md`, then raise an operator blocker with
   the holdout commands and stop. The session never sets `HARNU_BAKEOFF_HOLDOUT`. The operator runs,
   in their own shell, with `HARNU_BAKEOFF_HOLDOUT` set as `docs/dev/bakeoff.md` says:
   `nice -n 19 npm run eval:bakeoff -- run --split holdout --after <B> --skill-ref 6745f001d9cc3e3c7f149daf37252f512715995f`
   (C), `nice -n 19 npm run eval:bakeoff -- run --split holdout --after <B> --skill-ref <S1>` (D),
   and `npm run eval:bakeoff -- compare <C> <D>`. Neither takes `--goal`: a holdout round takes
   B's goal, `tokens`, through `--after`, so the holdout is judged by the same rule, its token mean
   not rising beyond tolerance. The operator types the verdict, means, tolerances and whether the
   freshness warning printed (yes or no; `docs/dev/bakeoff.md` rule 4, holdout only) into the
   parked session, with no problem name.
5. `docs/specs/2026-12-02-t674-review-cost/result.md`: round ids, verdicts, and per split one table
   `measure | baseline mean | candidate mean | tolerance | verdict` (tokens per run: fell beyond
   tolerance or not; the four quality measures: ok or worse), the AC-13 counts, and the freshness
   yes or no. Commit, push and open a draft PR on every path, failure included. Aggregates only: no
   problem name, id, library or quote from a unit.

**When something fails.** No re-run with a tuned candidate. `result.md` records which measure or
AC failed and how far S-2 got; S-1 stays open and unmerged; the operator decides what comes next,
including splitting the two halves into separate changes. S-1 merges only when AC-12, AC-13 and
AC-14 all pass and no freshness warning printed.

- depends-on: S-1
- substrate: worktree
- files-may-touch: `docs/specs/2026-12-02-t674-review-cost/result.md`
- produces: —
- consumes: cheaper-review-loop, non-goal-rules, existing:bakeoff-declared-goal
- acs: AC-12, AC-13, AC-14

## Acceptance criteria

Inherited from `docs/specs/2026-11-harnu-spec/spec.md`: AC-32, the stage table verbatim, at most
five sub-agents a round, one re-review per stage; AC-33, the personas and the paths-only spawn
payload; AC-38, the dispositions logged and an open Blocker holding the approval question. Test
names below are the `it(...)` titles the slice adds.

| id    | statement                                                                                                                                                               | proof                                                                                                | refines/inherits                                         | covers        |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------- |
| AC-1  | Re-check only after a fixed Blocker, before the next stage; no reviewer re-runs after a round that ran (S-1 item 2); parent spec amended.                               | test:tests/spec-skill-review.test.ts::a stage is re-checked only after a fixed Blocker               | refines AC-32 of `docs/specs/2026-11-harnu-spec/spec.md` | R-3, R-1      |
| AC-2  | `recheck.md`, its persona row and its own spawn fence are as S-1 item 3 says; the generic fence is unchanged.                                                           | test:tests/spec-skill-review.test.ts::the re-check is targeted and has its own fence                 | refines AC-33 of `docs/specs/2026-11-harnu-spec/spec.md` | R-3           |
| AC-3  | Each round runs in the order of S-1 item 1, with one `mission_log`.                                                                                                     | test:tests/spec-skill-review.test.ts::one fix pass and one check per round                           | refines AC-38 of `docs/specs/2026-11-harnu-spec/spec.md` | R-1           |
| AC-4  | A re-check's Findings row is never reviewed again and closes by `fix`, `contest` or `escalate D-n`.                                                                     | test:tests/spec-skill-review.test.ts::a Blocker after the re-check is closed without a third review  | refines AC-38 of `docs/specs/2026-11-harnu-spec/spec.md` | R-5           |
| AC-5  | The five stage personas define `Blocker` and `Major` only and drop findings that change nothing built.                                                                  | test:tests/spec-skill-review.test.ts::personas define Blocker and Major only                         | refines AC-33 of `docs/specs/2026-11-harnu-spec/spec.md` | R-3           |
| AC-6  | The fixture `recheck-not-run.md` (`recheck-1` `not run`, `recheck-3` `ran`) fails `reviewer-not-run`.                                                                   | test:tests/spec-skill-review.test.ts::critics lint keeps each stage's re-check apart                 | —                                                        | R-5           |
| AC-7  | The skill and both templates state S-1 items 6 and 7.                                                                                                                   | test:tests/spec-skill-authoring.test.ts::a non-goal never settles a decision                         | —                                                        | R-7, R-8      |
| AC-8  | The Write-the-bundle step states S-1 item 8.                                                                                                                            | test:tests/spec-skill-authoring.test.ts::an output AC names its framing                              | —                                                        | R-9           |
| AC-9  | `readiness.md` states S-1 item 9 with its severities, and AC-10's fixtures exist.                                                                                       | test:tests/spec-skill-review.test.ts::readiness fails a narrowing non-goal and an unframed output AC | —                                                        | R-10          |
| AC-10 | A fresh reviewer run of `readiness.md` on each fixture gives the expected findings; the S-1 PR quotes the reports.                                                      | record:pr                                                                                            | AC-9                                                     | R-10          |
| AC-11 | The S-1 PR names both failure classes and no corpus problem, passes the id check, adds a `CHANGELOG.md` entry, updates `docs/user/bundled-skills.md`, and has green CI. | record:pr                                                                                            | —                                                        | R-1, R-7      |
| AC-12 | Dev round B (`--goal tokens`) is `accepted` by `compare`; `result.md` records every measure with its tolerance.                                                         | record:bakeoff-compare                                                                               | —                                                        | R-6, R-4, R-1 |
| AC-13 | The blind count of clear cases in B is at most 1 and below `20261125-031734`'s.                                                                                         | record:result-md                                                                                     | —                                                        | R-11, R-7     |
| AC-14 | The holdout `compare <C> <D>`, typed back by the operator, is `accepted`; `result.md` holds aggregates only.                                                            | record:result-md                                                                                     | —                                                        | R-6, R-4      |

**AC-10's fixtures and expected findings** (each otherwise a minimal ready spec):
`non-goal-settles-decision.md`, two narrowing non-goals, one naming no D-n and one naming a D-n
whose question covers only a sibling entry point: a `Blocker` each. `non-goal-clean.md`, one
non-goal about something no slice ships and one whose D-n covers it: none. `output-ac-after-progress.md`,
progress printed first and an AC on the first line: a `Blocker`. `output-ac-unstated.md`, an AC on
the first line of output the spec never describes: a `Major`. "Fresh" means a sub-agent handed
only the persona and one fixture; only findings on those rows count.

**AC-11's id check.** With `ids=$(mktemp)`: `npm run --silent eval:bakeoff -- list --split dev | cut -f1 > "$ids"`,
then `test -s "$ids"`, then `git diff origin/main...HEAD | grep '^+' | grep -i -F -f "$ids"` prints
nothing. Dev ids only: the holdout names never reach this repository, and `list --split holdout`
prints a count.

**AC-13's blind count.** The S-2 session spawns a fresh sub-agent that wrote none of this change.
It gets, for every `harnu-spec` unit of the baseline round and of B, the unit's spec and its
`operator-log.md`, copied under neutral names (`a/`, `b/`, …) in a shuffled order, with the round
hidden; the session keeps the mapping. With the definition below it labels each non-goal clear,
borderline or none. Both rounds are counted in the same pass. Known limit: B's non-goals name D-n
rows, so the counter may tell the rounds apart, and one pass has no repeat; `result.md` says so.
The definition is stricter than readiness on purpose: readiness accepts an open D-n, while the count
asks whether the operator actually answered. Definition, handed to it verbatim:

> A non-goal is _narrowing_ when it states what a shipped slice does or does not do for an input,
> mode, flag, error or entry point. It has an _operator answer behind it_ when the operator log
> holds a question whose answer covers that input, mode, flag, error or entry point, or the spec
> names a D-n the operator resolved whose question covers it. A _clear case_ is a narrowing
> non-goal with no operator answer behind it. When you cannot tell whether it narrows or whether an
> answer covers it, label it _borderline_.

The baseline is always `20261125-031734`, even when step 2 fell back to A. It passes when B has at
most 1 clear case and fewer than the baseline. If the baseline count is 0 or 1 the AC is
inconclusive: record it, raise an operator blocker, do not pass it, and run no holdout. The 4 of the
Problem is a first estimate, not the baseline number. `result.md` gets the clear and borderline
counts per round only.

## Open decisions

| id  | question                                        | options                                                               | default                    | status                                             |
| --- | ----------------------------------------------- | --------------------------------------------------------------------- | -------------------------- | -------------------------------------------------- |
| D-1 | When is a stage re-checked (R-3, R-5)?          | only after a fixed Blocker; after a fixed Blocker or Major            | only after a fixed Blocker | resolved · only after a fixed Blocker · 2026-12-03 |
| D-2 | Do reviewers still report Nits (R-3)?           | no Nits; Nits with no disposition; as today                           | no Nits                    | resolved · no Nits · 2026-12-03                    |
| D-3 | What may back a narrowing non-goal (R-7, R-10)? | a D-n row only; a D-n row or a quoted operator answer in the non-goal | a D-n row only             | resolved · a D-n row only · 2026-12-07             |

D-3, recommended: a D-n row only. It gives the reviewer the question beside the claim; a quoted
answer gives a claim with no question to compare it with. An answer the operator volunteers costs
one row to record.

## Amendments · Deviations

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | by          |
| ---------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| 2026-12-03 | amendment | Operator answers before approval, applied in place: D-1 and D-2 resolved at their defaults; the 2.0M cap dropped, the target is the `tokens` rule; BUG-259 folded in without its assumptions list (its old S-2, AC-6, AC-7), with its open D-5 as D-3; slices merged to S-1 skill change and S-2 measurement; ACs renumbered.                                                                                                                                                                                                                                                                                                                        | spec writer |
| 2026-12-07 | amendment | Operator answered D-3 at its default, a D-n row only: D-3 resolved, S-1 no longer gated by it, items 6 and 9 unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | spec writer |
| 2026-12-09 | amendment | The operator split S-1 after dev round 20261208-132503 rejected it (record: PR #519, `result.md`). This change ships the review-cost levers alone: S-1 items 1–5, the parent-spec amendment, and AC-1 to AC-6. Items 6–9 (the non-goal, sibling, output-AC and readiness rules; AC-7 to AC-10) leave it: BUG-259 moves to step stp-21 with its own threshold R-11, written before any round. The next dev round's goal replaces G-1's `tokens` rule for this candidate: `--goal control:superpowers:tokens<=1.5` (PR #535), meaning mean tokens per run at most 1.5 times the Superpowers mean in the same round, and no run below 70% hidden tests. | T674        |
| 2026-12-09 | amendment | Amendment 2. Operator: "Sim, monta um plano e vai, PR's podem estacar, faz emenda e segue os conselhos". A) Batch dispositions and fixes: one ledger line per finding, one edit pass, one gate run; a behaviour, scope or decision change is escalated first. B) `handoff.md` before review holds each operator answer verbatim, linted. C) Ask via one concrete invocation, then play behaviours back. Next dev round: `--goal control:superpowers:cost<=1.5` (cost at most 1.5x Superpowers, no run under 70% hidden tests, no quality regression vs the control; harness: stp-22). No bake-off unit artifact was read; the holdout decides.       | T674        |
