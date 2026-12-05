---
status: draft
tier: large
---

# `harnu:spec` — a non-goal never settles a decision, and an output AC names its framing

_Fixes the two failure classes the T601 bake-off found
(`docs/specs/2026-11-harnu-spec/bakeoff/report.md`, "Why it lost"). It changes the skill text and
one reviewer persona. It names no bake-off problem, library or answer: the holdout round decides
whether the rules generalize. The operator approves it in the orchestrator session; until then
`draft` is the proposal._

## Problem

Two ways a spec passed every review and still failed its builder, both seen in the bake-off:

- **A non-goal settled a decision.** The author asked the operator one question about one entry
  point of a feature, then wrote a non-goal that narrowed what a _sibling_ entry point does. The
  operator's real answer, which was never asked, contradicted it. Two hidden tests failed, and all
  three judges marked that operator atom _contradicted_. Six Goldfish reviewers raised 73 findings
  and missed it, because a reviewer reads the spec and never the operator's intent. Nothing in the
  spec said which answer backed the non-goal, so there was nothing to check.
- **An AC could not hold as written.** Its observable was the start of a program's output, but the
  same run printed progress before it. Readiness passed it; the executor found out while building.

**How it is measured.** T674 (mission step stp-18) lands first and this change builds on it, so the
baseline is T674's accepted candidate round, not `20261125-031734`. The acceptance rule is the one
stp-19 adds to `compare` (contract in D-3): no regression on hidden-test pass rate, coverage,
contradictions and decisions left to the implementer, and a goal declared before the round. This
change's goal kind is `record`: a pass rate near 100 cannot show the gain, so the evidence is AC-10.

**Terms** (defined in `docs/dev/bakeoff.md`): a _round_ runs each contestant skill on the corpus and
scores it; _dev_ and _holdout_ are the two problem splits; _hidden tests_ are the builder-blind suite;
_judges_ are the blind graders; a _unit_ is one contestant on one problem for one repeat, and its
`operator-log.md` holds every message to the simulated operator, verbatim. _Goldfish_ and
_readiness_ are this skill's reviewers (`resources/skills/skills/spec/SKILL.md`, "Goldfish review").

The request, atomized:

- R-1 A non-goal that narrows the behaviour of something the spec ships is a decision, so the author may not use one to settle an open question (an author rule).
- R-2 The readiness reviewer checks that every NG-n that constrains shipped behaviour cites a D-n or an operator answer.
- R-3 A `spec-check` lint may flag an NG-n that names an API or flag the slices touch, with no D-n citation.
- R-4 A pre-approval "guess list" turn may list every assumption the author made, so the operator corrects them in one turn.
- R-5 Readiness must flag an AC whose observable depends on output framing the spec does not state.
- R-6 Re-running the bake-off input, the spec asks the operator the question the non-goal had settled, or lists it as a guess for correction.
- R-7 Acceptance says how it is measured: a dev round of the changed skill compared with the baseline, then a holdout round with `--after`, unit tests for every lint or check, and no coverage regression.
- R-8 The fix is a general rule about specs and names no corpus problem, library or expected answer.

## Goals

- G-1 An author cannot write a non-goal in place of a decision without the reviewer seeing it.
- G-2 A reviewer sees, from the spec alone, which resolved decision backs each non-goal that narrows behaviour, and can compare its question with what the non-goal claims.
- G-3 The operator sees every guess before approving and can correct all of them in one reply.
- G-4 An AC about printed or returned text can be proven in the run it describes.
- G-5 The change is measured against T674's round and trades away no existing result.

**Non-goals** (the `(R-n)` at the end of each is the request atoms it answers):

- NG-1 No slice edits a problem of the dev or holdout corpus (R-8).
- NG-2 No `spec-check` lint is added for non-goals or output ACs, as D-2 resolved (R-3).
- NG-3 No slice adds a reviewer persona or a review stage (R-2, R-5).
- NG-4 The assumptions list lives in the approval message only, never as a spec section, as D-1 resolved (R-4).
- NG-5 `compare`'s acceptance rule is not changed here; stp-19 changes it, as D-3 resolved (R-7).

**No tags.** With no lint, nothing reads an `[out]` or `[D-n]` tag but the reviewer, who reads the
sentence anyway, so the rule is plain prose: a non-goal that narrows shipped behaviour names its
resolved D-n in its own sentence (NG-2, NG-4 and NG-5 above do), and any other non-goal says only
what no slice ships.

**Anti-goals:**

- A rule that only fits the one input the bake-off report describes: it must read as a rule about specs.
- An assumptions list so long the operator skims it: a spec with nothing guessed prints `Assumptions: none`.
- A token or sub-agent cost increase that the measurement does not record.

## Slices

**Landing order.** T674 lands first, and this change builds on it. _T674's accepted round_ is the
candidate dev round whose verdict T674's measurement record (in `docs/specs/2026-12-02-t674-review-cost/`)
names as accepted; an Amendments row here copies its round id and `--skill-ref` before S-1 starts.
Each slice below repeats the part of this order it needs, so its card carries it.

### S-1 · Author rules and the reviewer check

- depends-on: —
- substrate: worktree
- files-may-touch: `resources/skills/skills/spec/SKILL.md`, `resources/skills/skills/spec/TEMPLATE.md`, `docs/specs/TEMPLATE.md`, `resources/skills/skills/spec/agents/*.md`, `tests/spec-skill-authoring.test.ts`, `tests/spec-skill-review.test.ts`, `tests/bundled-spec-skill.test.ts`, `tests/fixtures/spec-skill/review/`, `docs/user/bundled-skills.md`, `CHANGELOG.md`
- produces: non-goal-rule, ac-framing-rule, reviewer-checks
- consumes: existing:spec-skill
- gated-by: D-5
- acs: AC-1, AC-2, AC-3, AC-4, AC-5, AC-8

S-1 forks from T674's accepted `--skill-ref`, or from main once T674 has merged, so the baseline and
the candidate differ by this change alone; its PR's base is that ref. The checks go into the persona
that holds the readiness checks on that base: `resources/skills/skills/spec/agents/readiness.md`, or
the file T674 moved those checks into (the PR names it).

### S-2 · The assumptions list in the approval message

- depends-on: S-1
- substrate: worktree
- files-may-touch: `resources/skills/skills/spec/SKILL.md`, `tests/bundled-spec-skill.test.ts`, `docs/harnu-features.md`, `docs/user/bundled-skills.md`, `CHANGELOG.md`
- produces: assumptions-list
- consumes: existing:spec-skill
- acs: AC-6, AC-7, AC-8

S-2 forks from the S-1 tip, and its PR's base is S-1. S-1 and S-2 stay draft PRs until S-3 records
the verdicts.

### S-3 · Measure the change

- depends-on: S-1, S-2
- substrate: session
- files-may-touch: `docs/specs/2026-12-02-bug-259-non-goal-guard/measurement.md`
- produces: —
- consumes: non-goal-rule, ac-framing-rule, reviewer-checks, assumptions-list, existing:declared-goal-compare
- acs: AC-9, AC-10, AC-11, AC-12

S-3 needs stp-19's goal flag in the harness (`existing:declared-goal-compare`), so it starts only
after stp-19 merges. It runs on its own branch forked from the S-2 tip. The candidate round runs with
`--skill-ref` set to that tip, and the sha is recorded before `measurement.md` is committed.

## Acceptance criteria

A `test:` name is the exact `it(...)` title the slice adds. A persona is an instruction to a
reviewer, so a `test:` on a persona asserts that its text states the rule with its severity and
that the named fixtures exist; AC-12 proves the behaviour with a real reviewer run. "The persona"
is the one S-1's slice text names.

**The id check.** With `ids=$(mktemp)`: `npm run --silent eval:bakeoff -- list --split dev | cut -f1 > "$ids"`,
then `test -s "$ids"` must pass (an empty list proves nothing), then
`git diff <base>...HEAD | grep '^+' | grep -i -F -f "$ids"` must print nothing, where `<base>` is the
PR's base branch (S-3 uses T674's accepted ref, or main once T674 has merged). The holdout command
prints only a count, so no holdout name can be grepped.

**The fixtures** live in `tests/fixtures/spec-skill/review/`. Each is otherwise a minimal ready
spec: one slice with a concrete path, one AC with a `test:` proof, and the D-n rows its non-goals
name.

- `non-goal-settles-decision.md`: two non-goals that narrow a slice, one naming no D-n, one naming a
  D-n whose question covers only a sibling entry point.
- `non-goal-clean.md`: one non-goal that says only what no slice ships, and one whose named D-n
  covers it.
- `output-ac-after-progress.md`: the spec says its run prints progress first, and an AC is anchored
  on the first line.
- `output-ac-unstated.md`: an AC anchored on the first line of output the spec never describes.

**AC-4's section.** The persona's report gains a `## Non-goals` section between `## Slices` and
`## Findings`, one row per NG-n, with the columns `NG`, `D-n named` and `what it narrows` (`—` when
empty).

| id    | statement                                                                                                                                                             | proof                                                                                             | refines/inherits | covers   |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------- | -------- |
| AC-1  | `SKILL.md`'s Decisions step and both `TEMPLATE.md` copies say: a non-goal that narrows what a slice does is a D-n first, and names that resolved D-n in its sentence. | test:tests/spec-skill-authoring.test.ts::a non-goal never settles a decision                      | —                | R-1      |
| AC-2  | The Decisions step says a D-n asked about one entry point gives each sibling entry point its own value, or says "same as <sibling>".                                  | test:tests/spec-skill-authoring.test.ts::a decision carries its sibling entry points              | AC-1             | R-1      |
| AC-3  | `SKILL.md`'s Write-the-bundle step says an AC about printed or returned text names the stream, the match mode and what else the run emits.                            | test:tests/spec-skill-authoring.test.ts::an output AC names its framing                           | —                | R-5      |
| AC-4  | The persona makes a `Blocker` of a narrowing non-goal with no D-n, or whose D-n question does not cover it, and prints the `## Non-goals` section.                    | test:tests/spec-skill-review.test.ts::the reviewer fails a non-goal that settles a decision       | AC-1             | R-2      |
| AC-5  | The persona makes a `Blocker` of an AC the spec's own stated output contradicts, and a `Major` of one anchored on a position in unstated output.                      | test:tests/spec-skill-review.test.ts::the reviewer fails an output AC with unstated framing       | AC-3             | R-5      |
| AC-6  | Before `Approve this spec?`, the approval message prints a numbered `Assumptions` list, each line with its nearest id, or `Assumptions: none`.                        | test:tests/bundled-spec-skill.test.ts::the approval message lists assumptions before the question | —                | R-4      |
| AC-7  | A correction by number becomes a resolved D-n or a fix, is logged, and re-runs the Goldfish stages that read what changed; the one question stays.                    | test:tests/bundled-spec-skill.test.ts::an assumption correction is recorded and re-reviewed       | AC-6             | R-4      |
| AC-8  | Each build PR names the failure class and no corpus problem, passes the id check, adds a dated `CHANGELOG.md` entry, updates the user guide, and has green CI.        | record:pr                                                                                         | —                | R-7, R-8 |
| AC-9  | The dev round runs with goal `record`, and `compare` against T674's accepted round prints every no-regression measure ok; its output is recorded.                     | record:measurement                                                                                | —                | R-7      |
| AC-10 | In every dev repeat of the bake-off input, the author asks the operator, or lists as an assumption, the question the non-goal used to settle.                         | record:measurement                                                                                | AC-9             | R-6      |
| AC-11 | The holdout round runs with `--after` the dev round and passes the same no-regression list; only aggregates are recorded.                                             | record:measurement                                                                                | AC-9             | R-7      |
| AC-12 | A fresh reviewer run of the persona on each fixture gives the findings AC-4 and AC-5 expect; the reports are quoted.                                                  | record:measurement                                                                                | AC-4             | R-2, R-5 |

**Details the table cells leave out.**

- AC-1 counts as narrowing any statement of what a shipped slice does or does not do for an input,
  mode, flag, error or entry point. A non-goal that names no D-n says only what no slice ships. AC-1
  and AC-2 sit in the same step, numbered 3 today.
- AC-3's match mode is one of equals, contains, starts with, ends with; "what else" means progress,
  banners, warnings and blank lines, unless the AC uses a mode that survives them.
- AC-5's fixtures are `output-ac-after-progress.md` (`Blocker`) and `output-ac-unstated.md` (`Major`).
- AC-6 lists everything the spec fixes that the operator never said: the default of each open D-n,
  behaviour for an input, mode or entry point nobody asked about, and a sibling answer inferred as
  "same". The nearest id is a D-n, AC or slice, else the section name. A line reads
  `1. <assumption> (D-5)`.
- AC-7: a correction to an open D-n's default resolves that D-n with the operator's option; any
  other correction is a fix to the line its id names. It logs with `mission_log` on the "Approve spec" step, or as a `critics.md` row outside a
  mission. A change to Problem, Goals other than a non-goal line, or AC text re-runs from
  comprehension; a change to only a non-goal, D-n or slice line re-runs readiness alone.
- AC-8 holds for S-1 and S-2. The user guide is `docs/user/bundled-skills.md`. S-2 also updates the
  `harnu:spec` paragraph of `docs/harnu-features.md` and bumps its version marker. "Names no corpus
  problem" means no problem, library or expected answer (`docs/dev/bakeoff.md`, rule 6).
- AC-9: the models, judges, repeats and non-`harnu-spec` pins are those of T674's accepted round
  (its `round.json`, in the main checkout's `.harnu/eval/bakeoff/`). The evidence line is
  `docs/specs/2026-12-02-bug-259-non-goal-guard/spec.md AC-10`, with the flag names stp-19 ships
  (`docs/dev/bakeoff.md`). `measurement.md` records each measure with both means, its tolerance and
  ok or worse, the goal line and the verdict; the "Tokens per run, total" and "Sub-agents spawned"
  rows of both `report.md`; and the id check run on the S-3 branch, with its empty output.
- AC-10 is settled by a blind verifier: a fresh sub-agent the S-3 session spawns, which wrote none
  of this change. It is handed the "Why it lost" section of the T601 bake-off report and, for each
  dev repeat of that input, the unit's `operator-log.md` and `spec.md`. It looks for a question about the same entry
  point and behaviour the report's non-goal narrowed. `measurement.md` quotes only that question's
  text and the repeat index, never a problem id, a library or the expected answer. One repeat with
  no match fails AC-10, and the change is not accepted whatever `compare` says.
- AC-11: one holdout round per side, the baseline side at T674's accepted skill ref and the
  candidate side at the S-2 tip, with AC-9's settings. The goal comes from the dev round. The stack
  merges only when the dev and holdout verdicts accept and AC-10 is settled.
- AC-12: "fresh" means a sub-agent handed only the persona and one fixture, as in the skill's
  Goldfish review. Only findings on the non-goal and output-AC rows count. Expected: a `Blocker`
  for each non-goal of `non-goal-settles-decision.md`, a `Blocker` on `output-ac-after-progress.md`,
  a `Major` on `output-ac-unstated.md`, and none on `non-goal-clean.md`.

## Open decisions

An unanswered row stays `open`. A slice that names it builds the default now; a different answer is
applied by an Amendments row that changes that slice before it merges.

| id  | question                                                                                                             | options                                                                | default                    | status                                      |
| --- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------- | ------------------------------------------- |
| D-1 | Does the approval message carry an `Assumptions` list the operator corrects in one reply (R-4)?                      | message only; message and a spec section; no list                      | message only               | resolved · message only · 2026-12-02        |
| D-2 | Which `spec-check` lints are added (R-3, R-5)?                                                                       | tag lints and framing lint; framing lint only; none; overlap lint      | tag lints and framing lint | resolved · none · 2026-12-02                |
| D-3 | How is the change accepted when the baseline leaves no headroom for `compare` (R-7)?                                 | rule as it is; a goal-declared rule in its own PR; harder dev problems | its own PR                 | resolved · its own PR (stp-19) · 2026-12-02 |
| D-5 | May an operator answer back a non-goal only as a resolved D-n row, or also as a quoted answer in the non-goal (R-2)? | D-n row only; D-n row or a quoted `operator:` answer                   | D-n row only               | open                                        |

**D-3's contract**, built as stp-19 and documented in `docs/dev/bakeoff.md` when it lands: a dev
comparison is accepted when no measure regresses beyond its tolerance and the goal the round declared
at `run` is met. For the goal kind `record`, the round stores one evidence line and `compare` checks
only no regression, then says a blind verifier must settle the evidence. This spec uses `record`
(AC-9), with AC-10 as the evidence.

**D-5, recommended: a D-n row only.** One durable record the reviewer can set beside the claim, with
its question in view. An answer the operator volunteers in chat costs one row to record. Allowing an
`operator:` quote inside the non-goal gives the reviewer a claim with no question to compare it to,
which is the gap this spec closes.

## Amendments · Deviations

Append-only after approval; the rows below record the spec's own history.

| date       | kind      | what changed                                                                                      | by          |
| ---------- | --------- | ------------------------------------------------------------------------------------------------- | ----------- |
| 2026-12-02 | amendment | spec written as a draft; D-1 to D-5 are open for the operator                                     | spec writer |
| 2026-12-02 | amendment | operator answers: D-1 message only, D-2 none, D-3 stp-19; D-4 dropped with the lints; D-5 open    | spec writer |
| 2026-12-02 | amendment | lint slice, tags and `prototype.mjs` removed; baseline is T674's accepted round; 3 slices, 12 ACs | spec writer |
