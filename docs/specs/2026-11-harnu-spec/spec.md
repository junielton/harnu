---
status: approved
tier: complex
prd: docs/prds/T601-harnu-spec.md
---

# `harnu:spec` — triage, spec authoring and spec check

_Written with the wave-A template (`docs/specs/TEMPLATE.md`) and linted by the wave-A gate
(`scripts/ci/spec-gate.mjs`): the skill's first consumer is its own spec. Evidence and the
binding decisions it rests on: `docs/specs/2026-11-harnu-spec/exploration.md` (§1 leaks, §3 critics,
§4.0 reframe, §4 Wave B, §6 decisions). Product requirements: `docs/prds/T601-harnu-spec.md`.
Critic pass on this spec: `docs/specs/2026-11-harnu-spec/critics.md`. The operator approves by
merging the PR that lands this file; until then `approved` is the proposal._

## Problem

Campaign wave 1 showed where the delivery flow leaks, and every leak below is a retyping or a
missing handoff between the idea and the verified PR:

- The card's AC ids drifted from the spec's (leak 1), and the spec contradicted itself (a ledger
  event listed in §3.2 but built two chapters later in §7) with nothing to catch it before
  verification (leak 2).
- The files a slice may touch were invented by the orchestrator (leak 4); rescoping happened silently (leak 11).
- Nobody records who approved the spec (leak 10), and nothing happens to a spec after merge (leak 9).
- Above all, how much of the funnel an entry deserves is today the operator's intuition, per
  session. Half the entries (a one-line bug, a PR comment, a red CI, a question) must never see
  a spec; if the convention makes them heavier it dies in a week.

Wave A (T600, T603) shipped the template, the gate and the verbatim-ids rule in Phase 2. Wave B
is the skill that makes the whole funnel a habit: triage first, the spec only for the tiers that
need it, the mission born the moment work leaves Small, and two checks the gate cannot make.

The request, atomized (one atom per sentence the requester said, from the T601 objective and the
decisions of exploration §4 Wave B and §6):

- R-1 Add a bundled skill `harnu:spec` with two verbs: `/harnu:spec <entry>` and `/harnu:spec check [--cards]`.
- R-2 Its first move is triage: it names the entry door and picks the tier.
- R-3 For Small work it stops at "card ACs, no spec"; a one-line bug, a PR comment, a red CI or a question never gets a spec, and a question that grows into an architectural decision leaves chat for an ADR, not a spec.
- R-4 It is called at every entry, so its name and trigger text must say that most calls end Small, and the shortcuts stay ceremony-free.
- R-5 For Medium and up it writes `docs/specs/YYYY-MM-DD-<slug>/spec.md` in the wave-A template, from a brainstorm, a scope-task report or a PRD.
- R-6 It looks facts up (`memory_query`, lessons, code) and asks decisions one at a time.
- R-7 It atomizes the objective into request atoms R-n.
- R-8 It runs the staged Goldfish review of R-28 (replacing the single blind builder-check); Complex adds two lens critics in parallel in stage 2.
- R-9 It creates the mission at triage, the moment work leaves Small, with a `human` step "Approve spec" and the spec, PRD and ADR as scope.
- R-10 It hands the file over with `open_file` and asks the one approval question; the approval is the operator's, recorded by the header flip and the operator's own mark on the mission step.
- R-11 With the operator absent it leaves an operator-owned blocker (so Harnu chimes and re-nudges) and stops; an unanswered decision stays `open` (never "declined") and blocks only the slices it gates.
- R-12 A spec is frozen at first dispatch; later changes are append-only Amendments that reach executors as deltas.
- R-13 `/harnu:spec check` runs the spec gate.
- R-14 `check` also runs the capability-order check: a slice must not precede the slice that produces a capability it consumes.
- R-15 `check` also runs the request-atom coverage check: every R-n lands on an AC, a non-goal or a D-n.
- R-16 `check --cards` lints card-versus-spec drift (AC hash divergence) and never grades; the verifier keeps grading the card.
- R-17 Dispatch stays in `orchestrate-delivery`; its Phase 2 derives the marked block (ACs, scope, links) at dispatch time and leaves the envelope to the orchestrator.
- R-18 Derive is idempotent: the slice-to-card map is kept in the spec; a re-run updates backlog cards in place, never touches an in-progress card, never duplicates.
- R-19 Open D-n rows become decision nodes on the mission, locking only the slices they gate.
- R-20 The skill is registered: bundled catalog (Settings → Skills), a `docs/harnu-features.md` paragraph with a marker bump, a `docs/user/` page, a CHANGELOG entry.
- R-21 The skill is the first consumer of its own rules: its spec is written with the wave-A template and passes the gate before any skill text is written.
- R-22 The campaign spec's skills contract (its §6) is amended, not duplicated.
- R-23 The four-verb design is dropped: no `derive` or `close` verb; status is derived, deviations are written by the verifier; wave A is not rebuilt here.
- R-24 Wave C stays out: the approval door in the UI, proof-file hashing and red-first receipts, the mutation round, the Steward fold, the Steward watching specs.
- R-25 A Complex spec carries a PRD, an ADR when it records an architectural decision, and a mockup when it has UI, all at tracked repo paths.
- R-26 Authoring splits two roles: the authoring session (Elephant) designs and writes only the spec bundle; every reviewer (Goldfish) is a fresh sub-agent that reads only the files it is handed.
- R-27 The no-code rule is checked, not only stated: before the approval question the skill verifies that nothing outside the spec bundle changed.
- R-28 Review is a sequence of Goldfish stages sized by tier: comprehension, then critique, then implementation readiness; stages run in order, reviewers within a stage run in parallel.
- R-29 Comprehension is paraphrase-first, and a wrong paraphrase is a finding.
- R-30 Implementation readiness applies the zero-decision rule: a slice that leaves the executor a design choice fails.
- R-31 Every finding gets one written disposition (fix, contest with checkable evidence, escalate to a D-n, decline to an NG-n), and a reviewer that failed is `not run`, never "no findings".
- R-32 The review is recorded in Harnu: dispositions as mission Log entries on the "Approve spec" step, resolved decisions in project memory with `watches` so later specs recall them.
- R-33 Once the skill ships, it is compared against Superpowers and `tlc-spec-driven` on the same input with a rubric fixed in advance, and the result is committed.

### The funnel this skill implements

Triage names the door the operator came in by, takes its first step, and only the Medium-and-up
tiers produce a spec. The skill's text carries this table verbatim.

| You arrive with           | First step                                       | Becomes                                |
| ------------------------- | ------------------------------------------------ | -------------------------------------- |
| A vague idea              | `brainstorming` (one question per turn)          | objective + request atoms R-n          |
| A task / ticket           | `scope-task` (ACs one by one, what exists, gaps) | report on the card                     |
| A bug                     | `systematic-debugging` until root cause          | `bug` card with the repro as an AC     |
| A question                | answer in chat; `memory_query` and lessons first | nothing, or one decisions line         |
| A PR comment / red CI     | `address-review` / `debug-gh-action`             | commit on the existing branch; no spec |
| A design / mockup         | `create-mockup` or `implement-design`            | screens approved one by one            |
| A recurring pain          | `learn-from-review` or a card                    | a lesson, or a `chore` card            |
| "Where did we leave off?" | `harnu:status` / `resume-task`                   | a read of the mission, nothing written |

Tier follows the card's `complexity` and the smallest tier that fits (the gate refuses a section
outside the tier):

| Tier    | Card complexity                           | The artifact                                     | Mission        |
| ------- | ----------------------------------------- | ------------------------------------------------ | -------------- |
| Small   | trivial, simple                           | the card's own ACs; no spec                      | none           |
| Medium  | standard                                  | spec: Problem, Slices, Acceptance criteria       | born at triage |
| Large   | standard, with D-n or non-goals to record | adds Goals and Open decisions                    | born at triage |
| Complex | complex                                   | adds the `prd`, `adr` and `mockup` header fields | born at triage |

The `brainstorming` door runs under the Elephant rule: one question per turn, no code.

A Small entry creates no spec, no mission, no sub-agent, no lint and calls no tool. Everything
below applies only to whoever chose a tier above Small.

### Conventions this spec adds on top of the template

Each is additive: the gate accepts them, and decision D-1 decides whether `TEMPLATE.md` adopts them.

- A slice may carry `gated-by: D-n, …` (the open decisions that lock it). It is how an open D-n
  becomes a decision node that blocks only its slices.
- Non-goals are bullets that start `NG-n` and cite the atoms they cover, e.g. `- NG-2 … (R-24)`.
- A `consumes:` token with no producer in the spec is written `existing:<name>` (a capability that
  already exists in the repo or in another spec); any other token must be produced by a slice.
- The slice-to-card map is kept as rows of the Amendments table with kind `card` and the text
  `S-n → <card slug>` (ASCII `->` is accepted); the last row per slice wins. The card also carries
  the line `spec-slice: S-n`. When the two disagree the card wins: the board is live, the spec row is a record.

### Formats the slices build to

These formats are the contract between slices; a slice does not invent them.

**Where the scripts live.** Every script of this feature is vendored inside the skill directory,
`resources/skills/skills/spec/scripts/`, beside `SKILL.md`, so the staging copies it into any session that has the skill and `check` works in any repo (D-8).
They are dependency-free ES modules that use only Node built-ins. A session finds them under the skill's base directory, which it
is told when the skill loads; `orchestrate-delivery` finds the planner as the sibling `../spec/scripts/` of its own base directory. The
gate's rules move there as `spec-gate-core.mjs`; `scripts/ci/spec-gate-core.mjs` becomes a one-line re-export of it, so CI and the
skill run one implementation and cannot drift.

**The parser** (`resources/skills/skills/spec/scripts/spec-check-core.mjs`, S-1) exports `parseSpec(content)` and `acHash(statement, proof)`.
`parseSpec` returns `{ header, atoms[], nonGoals[], slices[], acs[], decisions[], cards[] }`:

- `atoms`: `{ id, line }` from the `- R-n …` bullets of the Problem section;
- `nonGoals`: `{ id, line, cites[] }` from `- NG-n …` bullets of the Goals section, `cites` the R-n tokens in the bullet;
- `slices`: `{ id, line, dependsOn[], substrate, files[], produces[], consumes[], gatedBy[], acs[] }` from `### S-n · title` headings and their `- key: value` bullets (`—` is empty, lists are comma-separated, `files` are the backticked globs);
- `acs`: `{ id, line, statement, proof, refines, covers[] }` from the Acceptance criteria table, `—` is empty;
- `decisions`: `{ id, line, status, question }` from the Open decisions table;
- `cards`: `{ slice, card, line }` from Amendments rows of kind `card`, last row per slice kept.

**The CLI** is `node <skill directory>/scripts/spec-check.mjs <spec-path> [--cards [--cards-dir <dir>]]`. The path is required; the
skill resolves it (the spec attached to the mission scope, else the one spec directory changed on the branch, else it asks).
Findings go to stdout as `path:line [rule] message`, all findings are collected (the gate does not short-circuit the two
checks), exit 0 clean, 1 on any finding, 2 on a usage error or an unreadable file. Rule ids: the gate's own ids unchanged,
then `missing-producer`, `producer-not-before`, `no-atoms`, `uncovered-atom`, and with `--cards` `hash-diverged`,
`unknown-ac`, `missing-ac`. A capability finding sits on the consumer's `consumes:` line and names the producer slice
(or none); an atom finding sits on the atom's bullet. "Precede" is the transitive `depends-on` closure; a slice that
consumes only what it produces itself fails `producer-not-before`. Tokens match exactly, case-sensitive. Cards are read from
`--cards-dir`, default `.harnu/memory/roadmap` of the repo's main checkout (resolved with
`git rev-parse --path-format=absolute --git-common-dir`).

**The AC hash** is the Wave A definition in `orchestrate-delivery` Phase 2, not a new one: `#` plus the first four hex
characters of the sha256 of `<statement> | <proof>` (a space, a vertical bar, a space) with every run of whitespace collapsed
after the join, backticks kept (`printf '%s' "$text" | sha256sum | cut -c1-4`). Golden vector: the statement
`The example behaves as described in R-1.` with the proof `test:tests/example.test.ts::behaves` hashes to `8abc`.

**The card block.** A card body carries one block per slice, between `<!-- spec:begin S-n -->` and `<!-- spec:end S-n -->`
(each pair exactly once; an unbalanced or repeated pair is a refusal), holding: one line per AC,
`- [ ] AC-3 #a1b2 — <statement> — proof: <proof>`; the line `scope: <files-may-touch, comma-separated>`; and the line
`links: spec <path>[, prd <path>][, adr <path>]`. Outside the markers sit the line `spec-slice: S-n` and the orchestrator's
envelope (return address, exit sequence, method, honest exit clause), which derive never touches.

**The AC line grammar.** One line, fields separated by a space, an em dash and a space:
`- [ ] <id> #<hash> — <statement> — proof: <proof>`. `<id>` is the spec's AC id verbatim, `<hash>` the four hex characters of
`acHash`, `<statement>` and `<proof>` the table cells verbatim (markdown backticks kept; the table forbids a vertical bar in
either, so no escaping exists). A reader splits at the first `—` after the hash and at the last `— proof:`, so a
statement may itself contain an em dash. A ticked box (`[x]`) is preserved by an update: derive rewrites the id, hash,
statement and proof, never the box.

**The new card's title** is `<S-n> · <slice title>`, the slice heading with its `S-n · ` prefix kept, e.g.
`S-1 · Spec check: gate, capability order and atom coverage`. The plan carries it as `title`; the slug is left to `create_card`, and derive never
computes one.

**The derive planner** (`resources/skills/skills/spec/scripts/spec-derive.mjs`, S-6) is `node <skill directory>/scripts/spec-derive.mjs <spec-path> --board <file>`.
`<file>` is JSON, `[{ slug, status, title, body }]`, which the orchestrator writes from `list`-style board reads. It prints
`{ create: [{ slice, title, block }], update: [{ slug, slice, block }], skip: [{ slug?, slice, reason }], refuse: [{ slice, reason }] }`
to stdout, writes nothing, and exits 1 if `refuse` is not empty, else 0. Every slice gets a card (a slice gated by an
open D-n gets one that stays in the backlog; the decision node holds its dispatch). A card is matched to a slice by its
`spec-slice` marker, else by an Amendments `card` row. Statuses `backlog` and `ready` are updatable; every other status
is `skip` with the status as the reason; a marked card whose slice no longer exists is `skip` with reason `orphan`.
Overlap is prefix containment of the backticked globs (`**` is a subtree); two slices overlap only when neither is in
the other's `depends-on` closure. A refusal is one entry per slice (overlap names the other slice in the reason) and
blocks only that slice's create or update.

## Goals

- G-1 In any session, one command at any entry tells the operator which door and which tier the work is, in one message; Small ends right there with no artifact.
- G-2 A Medium-and-up spec is written in the template's shape, passes the gate on its first run, and shows the operator, before they approve, that every sentence they said landed somewhere.
- G-3 From the moment work leaves Small it has a heartbeat: a mission with an "Approve spec" step, and an operator-owned blocker when nobody is there to answer.
- G-4 A spec that contradicts itself is caught before dispatch (capability order, atom coverage) and a card that drifts from its spec is caught after (`--cards`).
- G-5 Dispatch derives the cards from the spec instead of retyping them, and a second dispatch pass changes nothing it should not.

**Non-goals:**

- NG-1 No `derive` verb and no `close` verb of the skill. Derive is a planner script that `orchestrate-delivery` Phase 2 calls; there is no stored `shipped` status, the spec's state derives from PR and mission state, and deviations are written by the verifier. (R-23)
- NG-2 Nothing from Wave C: no approval door in the UI, no proof-file hashing or red-first receipts, no mutation round, no fold of shipped specs into the current-state docs, no Steward duty over specs. (R-24)
- NG-3 `check --cards` lints and never grades; the verifier keeps grading the card, and no new reader of the spec's AC table is added to it. (R-16)
- NG-4 Wave A is not rebuilt: the template, the gate, the verbatim-ids rule and the Deviations rows already exist and are only extended where a slice names them (S-1 moves the gate's core module into the skill directory and leaves a re-export, D-8). (R-23)
- NG-5 A Small entry gets no spec file, no mission, no sub-agent, no lint run and no tool call. (R-3, R-4)
- NG-6 The skill does not dispatch, create cards, merge or tick anything; it ends at the approved spec and says what comes next. (R-17)
- NG-7 No drift report, no TRIZ/inventive persona, no README bootstrap, no Learn quiz and no canvas diagram in Wave B; each is a Wave C candidate. (R-28)
- NG-8 No third verb: the review is part of authoring, so the skill still has exactly `<entry>` and `check [--cards]`. (R-1, R-28)

**Anti-goals:**

- A skill that makes a one-line fix or a PR comment heavier than it is today; the operator would stop calling it.
- A second source of truth: cards, the mission and the spec each own one thing, and the skill never copies a fact into a place that will rot.
- The skill deciding a product question the operator did not answer, or reading silence as consent.

## Slices

Eleven slices, one PR each. S-0 is this PR (Commit 0). S-1 → S-2 → S-3 → S-4 → S-9 → S-5 and S-2 → S-6 are
stacked; S-6 shares no file with S-3 to S-5 or S-9 and can run beside them; S-7 joins both lines; S-8 closes;
S-10 runs after S-8, once the skill is registered.

### S-0 · Land the spec bundle (Commit 0)

- depends-on: —
- substrate: worktree
- files-may-touch: `docs/specs/2026-11-harnu-spec/spec.md`, `docs/specs/2026-11-harnu-spec/exploration.md`, `docs/specs/2026-11-harnu-spec/critics.md`, `docs/prds/T601-harnu-spec.md`, `docs/specs/2026-10-30-campaign/spec.md`
- produces: spec-bundle
- consumes: existing:spec-template, existing:spec-gate
- acs: AC-1, AC-2, AC-3

### S-1 · Spec check: gate, capability order and atom coverage

- depends-on: S-0
- substrate: worktree
- files-may-touch: `resources/skills/skills/spec/scripts/spec-check-core.mjs`, `resources/skills/skills/spec/scripts/spec-check.mjs`, `resources/skills/skills/spec/scripts/spec-gate-core.mjs`, `scripts/ci/spec-gate-core.mjs`, `tests/spec-check.test.ts`, `tests/fixtures/spec-check/**`
- produces: spec-parse, spec-check-cli, spec-gate-core
- consumes: spec-bundle, existing:spec-gate
- gated-by: D-8
- acs: AC-4, AC-5, AC-6, AC-30

### S-2 · Spec check: `--cards` drift lint

- depends-on: S-1
- substrate: worktree
- files-may-touch: `resources/skills/skills/spec/scripts/spec-check-core.mjs`, `resources/skills/skills/spec/scripts/spec-check.mjs`, `tests/spec-check-cards.test.ts`, `tests/fixtures/spec-check/cards/**`
- produces: cards-lint, ac-hash
- consumes: spec-parse, spec-check-cli
- acs: AC-7, AC-8

### S-3 · The skill shell: triage, the `check` verb, catalog row

- depends-on: S-2
- substrate: worktree
- files-may-touch: `resources/skills/skills/spec/SKILL.md`, `resources/skills/CATALOG.md`, `docs/user/bundled-skills.md`, `tests/bundled-spec-skill.test.ts`, `tests/fixtures/spec-skill/triage/**`, `tests/fixtures/spec-skill/staging/**`
- produces: spec-skill
- consumes: spec-check-cli, cards-lint
- gated-by: D-7, D-8
- acs: AC-9, AC-10, AC-11, AC-12, AC-13, AC-14, AC-31

### S-4 · Spec authoring

- depends-on: S-3
- substrate: worktree
- files-may-touch: `resources/skills/skills/spec/SKILL.md`, `resources/skills/CATALOG.md`, `docs/specs/TEMPLATE.md`, `tests/bundled-spec-skill.test.ts`, `tests/spec-skill-authoring.test.ts`, `tests/fixtures/spec-skill/authoring/**`
- produces: spec-authoring
- consumes: spec-skill, spec-parse, existing:one-by-one, existing:grill-me
- gated-by: D-1, D-7
- acs: AC-15, AC-16, AC-17, AC-18, AC-19

### S-9 · Goldfish review

- depends-on: S-4
- substrate: worktree
- files-may-touch: `resources/skills/skills/spec/SKILL.md`, `resources/skills/skills/spec/agents/*.md`, `resources/skills/skills/spec/scripts/spec-check-core.mjs`, `resources/skills/skills/spec/scripts/spec-check.mjs`, `resources/skills/CATALOG.md`, `tests/spec-skill-review.test.ts`, `tests/fixtures/spec-skill/review/**`
- produces: spec-review, critics-lint
- consumes: spec-authoring, spec-parse, spec-check-cli, existing:mission-verbs, existing:memory-verbs
- gated-by: D-9, D-10, D-14
- acs: AC-32, AC-33, AC-34, AC-35, AC-36, AC-37, AC-38, AC-39

Stage table the skill text carries verbatim:

| Tier    | Stage 1 (alone) | Stage 2 (parallel)                               | Stage 3 (alone)          | Sub-agents |
| ------- | --------------- | ------------------------------------------------ | ------------------------ | ---------- |
| Medium  | comprehension   | —                                                | implementation readiness | 2          |
| Large   | comprehension   | hostile critic                                   | implementation readiness | 3          |
| Complex | comprehension   | hostile critic, overhead lens, traceability lens | implementation readiness | 5          |

One re-review per stage after fixes, so the worst case is twice the column.

### S-5 · Mission at triage and the approval question

- depends-on: S-9
- substrate: worktree
- files-may-touch: `resources/skills/skills/spec/SKILL.md`, `resources/skills/CATALOG.md`, `tests/bundled-spec-skill.test.ts`
- produces: spec-mission
- consumes: spec-review, existing:mission-verbs
- gated-by: D-5
- acs: AC-20, AC-21

### S-6 · Derive planner

- depends-on: S-2
- substrate: worktree
- files-may-touch: `resources/skills/skills/spec/scripts/spec-derive-core.mjs`, `resources/skills/skills/spec/scripts/spec-derive.mjs`, `tests/spec-derive.test.ts`, `tests/fixtures/spec-derive/**`
- produces: derive-plan
- consumes: spec-parse, ac-hash
- gated-by: D-3
- acs: AC-22, AC-23, AC-24

### S-7 · `orchestrate-delivery` consumes the spec-born mission and the planner

- depends-on: S-5, S-6
- substrate: worktree
- files-may-touch: `resources/skills/skills/orchestrate-delivery/SKILL.md`, `resources/skills/CATALOG.md`, `tests/orchestrate-spec-integration.test.ts`, `tests/fixtures/spec-derive/**`
- produces: spec-dispatch
- consumes: derive-plan, spec-mission
- gated-by: D-3, D-5
- acs: AC-25, AC-26, AC-27

### S-8 · Contracts: awareness doc, user docs, changelog

- depends-on: S-7
- substrate: worktree
- files-may-touch: `docs/harnu-features.md`, `docs/user/bundled-skills.md`, `CHANGELOG.md`, `resources/skills/CATALOG.md`, `tests/bundled-spec-skill.test.ts`
- produces: spec-registered
- consumes: spec-dispatch
- acs: AC-28, AC-29

### S-10 · Bake-off against Superpowers and `tlc-spec-driven`

- depends-on: S-8
- substrate: worktree
- files-may-touch: `docs/specs/2026-11-harnu-spec/bakeoff/**`
- produces: bakeoff-report
- consumes: spec-registered
- gated-by: D-15
- acs: AC-40, AC-41

The rubric, fixed in this spec before any of the three specs exists:

1. **Same input, pinned.** One feature request on a public GitHub repo with a test suite, at a pinned commit (D-15), plus an answer sheet: the operator's answers to every question a spec tool might ask, written once. A simulated operator sub-agent answers from the sheet, so all three tools get the same human.
2. **Same conditions.** Three fresh sessions, same model and effort, one tool each: `/harnu:spec`, Superpowers `brainstorming` → `writing-plans`, and `tlc-spec-driven` (`https://github.com/tech-leads-club/agent-skills`, pinned commit). Each produces its own artifact in its own native format.
3. **Hidden truth, written first.** Before the runs, a separate session writes from the input alone the request atoms and a hidden acceptance test suite. No authoring session or executor ever sees them.
4. **Blind judging.** Three judge sub-agents on a different model from the authors score each spec with the tool's name removed, against a fixed sheet: request atoms covered, decisions left to the implementer (zero-decision count), contradictions, ACs with an executable proof, guesses a builder would need. Judges get one spec at a time, in shuffled order.
5. **The build test, which outweighs the judges.** A fresh executor per spec implements it in its own worktree with the same model, logging every assumption it made. Then the hidden test suite runs on each worktree. The pass rate is the headline number.
6. **Cost.** Tokens, wall time, operator turns, sub-agents spawned and spec length, per tool.
7. **Report.** One table per measure, the judges' raw outputs and the executors' assumption logs committed beside it, and a verdict paragraph that names where `harnu:spec` lost.

## Acceptance criteria

`proof` is one typed value: `test:<file>::<name>`, `script:<cmd>`, `capture:<route>@<state>` or
`record:<kind>`. There is no UI in this feature, so there is no `capture:` row. The skill is prose,
so a `test:` row grades the contract the skill's text states and the data it leans on: a payload
parsed against the real verb schema, a hash against a golden vector, a recorded run against the
real checker. Text tests match stable anchors (headings, verb names, fenced payload blocks, the
order of numbered steps), never a sentence, and each carries one mutated-text fixture that must
fail; the conversational behavior itself is the operator's to read in the recorded runs.
`refines/inherits` points to a provisional AC of card T601 (`T601 AC-n`) or to another AC here.

| id    | statement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | proof                                                                                                                      | refines/inherits | covers        |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------- | ------------- |
| AC-1  | The spec gate, run on the PR's working tree, checks this spec (it is `status: approved` there) and exits 0.                                                                                                                                                                                                                                                                                                                                                                                                                                         | script:node scripts/ci/spec-gate.mjs                                                                                       | —                | R-21          |
| AC-2  | The campaign spec has an Amendments table with one row that points at this spec for the skills contract (its §6) parts it supersedes, and no second copy of that contract exists.                                                                                                                                                                                                                                                                                                                                                                   | script:awk '/^## Amendments/ {f=1} f && /2026-11-harnu-spec/ {ok=1} END {exit !ok}' docs/specs/2026-10-30-campaign/spec.md | —                | R-22          |
| AC-3  | The bundle carries no client identifier and only English prose.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | script:npx vitest run tests/no-client-identifiers.test.ts                                                                  | —                | R-21          |
| AC-4  | `spec check` fails a spec in which a slice consumes a capability that no slice produces (and that is not written `existing:`) with `missing-producer`, or that only a slice outside its `depends-on` closure produces with `producer-not-before`. Fed the synthetic campaign fixture (the template shape, reproducing the ledger `compaction` consumed by chapter 1 and produced by chapter 5) it names the capability and both slices.                                                                                                             | test:tests/spec-check.test.ts::capability order rejects the campaign compaction contradiction                              | T601 AC-4        | R-14          |
| AC-5  | `spec check` fails a request atom that no AC `covers` cell, no `NG-` bullet and no Open-decisions question cell cites (`uncovered-atom`, naming the atom) and a spec with no atoms at all (`no-atoms`); a spec whose every atom is cited passes.                                                                                                                                                                                                                                                                                                    | test:tests/spec-check.test.ts::coverage rejects an uncited atom and a spec with no atoms                                   | —                | R-15, R-7     |
| AC-6  | `spec-check.mjs <spec-path>` lints a draft as if it were approved, runs the gate's rules, then the two checks above, collects every finding as `path:line [rule] message`, and exits 0 clean, 1 on any finding, 2 on a usage error or an unreadable file.                                                                                                                                                                                                                                                                                           | test:tests/spec-check.test.ts::cli lints a draft, collects all findings and sets the exit code                             | T601 AC-4        | R-13          |
| AC-7  | `spec-check.mjs <spec-path> --cards` reads the cards whose `spec:` names the spec and reports, per AC line, `hash-diverged` (the card's `#xxxx` differs from the hash recomputed from the spec row), `unknown-ac` (an id absent from the spec) and `missing-ac` (a slice AC absent from the slice's card). A card-only AC with no hash is listed as information; no output contains a verdict.                                                                                                                                                      | test:tests/spec-check-cards.test.ts::reports diverged, invented and missing ACs and never grades                           | T601 AC-4        | R-16          |
| AC-8  | `acHash` returns the Wave A hash: the golden vector in the Formats section hashes to `8abc`, and the definition it implements is the one `orchestrate-delivery` Phase 2 states.                                                                                                                                                                                                                                                                                                                                                                     | test:tests/spec-check-cards.test.ts::acHash matches the golden vector and the Phase 2 definition                           | AC-7             | R-16          |
| AC-9  | For fixture entries of each Small door (a one-line bug, a PR comment, a red CI, a question, a question that grows into an architectural decision), the skill's documented outcome is the named door and tier with no spec file, no mission, no sub-agent, no lint run and no tool call; an architectural question is sent to an ADR. Every door of the funnel table has its first step and its "becomes" cell.                                                                                                                                      | test:tests/bundled-spec-skill.test.ts::triage ends the small doors without a spec                                          | T601 AC-1        | R-2, R-3, R-4 |
| AC-10 | For fixture entries of each higher tier (a `standard` card, a `standard` card with a decision to record, a `complex` card), the documented outcome is Medium, Large and Complex, each with a one-line reason the operator can override with one word.                                                                                                                                                                                                                                                                                               | test:tests/bundled-spec-skill.test.ts::triage picks the tier and states the reason                                         | T601 AC-1        | R-2           |
| AC-11 | The triage section is the first section of `SKILL.md`, at most 40 lines, and ends the Small path before any later heading; the Medium-and-up procedure sits under later headings.                                                                                                                                                                                                                                                                                                                                                                   | test:tests/bundled-spec-skill.test.ts::the small path is first and short                                                   | T601 AC-1        | R-4           |
| AC-12 | The skill's name and `description` say it is called at every entry and that most calls end Small; the text documents exactly two verbs, `<entry>` and `check [--cards]`, and no `derive` or `close`.                                                                                                                                                                                                                                                                                                                                                | test:tests/bundled-spec-skill.test.ts::description states every-entry and two verbs only                                   | —                | R-1, R-4      |
| AC-13 | The skill parses as a bundled skill whose name matches its directory, has a row in `resources/skills/CATALOG.md` and in `docs/user/bundled-skills.md`, carries no personal path, and the catalog marker is at least `v14`.                                                                                                                                                                                                                                                                                                                          | test:tests/bundled-spec-skill.test.ts::registered in the catalog and the user doc                                          | T601 AC-C        | R-20          |
| AC-14 | The `check` verb section gives the exact command lines (`node <skill directory>/scripts/spec-check.mjs <spec-path>`, with `--cards`), says the skill directory is the base directory the session is told when the skill loads, and says how the path is resolved; it contains no by-hand variant of the checks.                                                                                                                                                                                                                                     | test:tests/bundled-spec-skill.test.ts::the check verb names the staged command                                             | T601 AC-4        | R-13          |
| AC-15 | Run on three recorded inputs (a brainstorm, a scope-task report, a PRD), the skill's procedure yields, for each, a spec at `docs/specs/YYYY-MM-DD-<slug>/spec.md` that passes `spec check` on the first run with at least as many atoms as the input lists requests. Inputs, recorded outputs and each run's session note are committed.                                                                                                                                                                                                            | test:tests/spec-skill-authoring.test.ts::recorded authoring runs pass the gate and the checks                              | T601 AC-2        | R-5, R-7      |
| AC-16 | The authoring text orders its work: facts first (`memory_query`, lessons, the code), then decisions one at a time through `harnu:one-by-one`; an unanswered D-n stays `open` with its default shown and is never written as declined or resolved.                                                                                                                                                                                                                                                                                                   | test:tests/bundled-spec-skill.test.ts::authoring looks facts up and leaves unanswered decisions open                       | —                | R-6, R-11     |
| AC-17 | The authoring text runs the Goldfish review of S-9 before the approval question; it no longer describes a separate blind builder-check.                                                                                                                                                                                                                                                                                                                                                                                                             | test:tests/bundled-spec-skill.test.ts::authoring runs the builder-check and the complex lens critics                       | —                | R-8           |
| AC-18 | Once any slice has a card (a `card` row in the Amendments table, or a `spec-slice` marker on a card whose `spec:` names this spec), the text appends Amendments rows only and never edits the body above them; the amendment is sent to the affected executor as a delta.                                                                                                                                                                                                                                                                           | test:tests/bundled-spec-skill.test.ts::a dispatched spec changes only by amendment                                         | —                | R-12          |
| AC-19 | For a Complex entry the text writes the PRD at `docs/prds/<card>-<slug>.md`, an ADR at `docs/adr/NNNN-<slug>.md` only when an architectural decision is recorded, and a mockup folder reference when the work has UI; every path is tracked and never under the gitignored scratch directory, and the header passes the gate.                                                                                                                                                                                                                       | test:tests/bundled-spec-skill.test.ts::complex entries get tracked prd, adr and mockup paths                               | —                | R-25          |
| AC-20 | The documented `mission_create` payload for a spec in authoring parses against the real `mission_create` input schema, has the `human` step "Approve spec", and its `scope` lists the spec path and the PRD and ADR paths the tier will carry, written or not.                                                                                                                                                                                                                                                                                      | test:tests/bundled-spec-skill.test.ts::triage mission payload parses against mission_create                                | T601 AC-3        | R-9           |
| AC-21 | The text orders the approval: mission first, then `open_file`, then one approval question; on a yes it flips the header to `approved` and points the operator at the step's Mark verified control (it never ticks the step); with no operator it calls `mission_set_blocker` as the operator's (Harnu chimes and re-nudges) and stops, the documented payload parsing against the verb schema.                                                                                                                                                      | test:tests/bundled-spec-skill.test.ts::approval order and the operator blocker payload                                     | T601 AC-3        | R-10, R-11    |
| AC-22 | Given a spec and a board, the derive plan creates one card per slice without one; a second plan computed over the board the first produced (applied by the test) is empty; a card in progress, review or done is `skip`, never changed.                                                                                                                                                                                                                                                                                                             | test:tests/spec-derive.test.ts::second plan is empty and in-progress cards are skipped                                     | T601 AC-5        | R-18          |
| AC-23 | An `update` rewrites only the span between the `spec:begin` and `spec:end` markers, every byte outside them unchanged; the case runs once with the card found by its `spec-slice` marker and once with the card found only by an Amendments `card` row, after an AC changed on a backlog card.                                                                                                                                                                                                                                                      | test:tests/spec-derive.test.ts::update rewrites only the marked block for a marker and for a map row                       | AC-22            | R-17, R-18    |
| AC-24 | The plan refuses, with the reason, a slice with no `files-may-touch`, two slices with no `depends-on` path between them whose `files-may-touch` overlap, a slice whose cited AC is missing from the table, and a card with an unbalanced marker pair; it skips a marked card whose slice no longer exists as `orphan`.                                                                                                                                                                                                                              | test:tests/spec-derive.test.ts::plan refuses missing scope, overlap and broken markers                                     | AC-22            | R-17          |
| AC-25 | Under the D-5 default, `orchestrate-delivery` Phase 1 adopts a mission whose scope names the spec (`mission_list` then `mission_get`) instead of calling `mission_create` a second time; it adds the slice steps with `mission_add_step` and a reason.                                                                                                                                                                                                                                                                                              | test:tests/orchestrate-spec-integration.test.ts::phase 1 adopts the spec-born mission                                      | T601 AC-5        | R-9, R-17     |
| AC-26 | Phase 2 runs the derive planner (found as the sibling `../spec/scripts/spec-derive.mjs` of its own base directory; with `harnu:spec` switched off it keeps the Wave A hand derivation and says the planner was unavailable), executes its plan with `create_card` and `update_card`, writes the `spec-slice: S-n` marker with each card, leaves the envelope to the orchestrator, and hands the `card` rows to the wave's bookkeeping unit (D-3 default) because a promoted orchestrator cannot edit the spec; Phase 2 text names no `derive` verb. | test:tests/orchestrate-spec-integration.test.ts::phase 2 runs the planner and hands the card map to a unit                 | T601 AC-5        | R-17, R-18    |
| AC-27 | For each open D-n, the documented `mission_add_step` payload with a `decision` parses against the real schema and `blocks` lists exactly the steps of the slices whose `gated-by` names it; a D-n gating no slice gets no node; slices no open D-n gates are dispatched.                                                                                                                                                                                                                                                                            | test:tests/orchestrate-spec-integration.test.ts::open decisions become decision nodes that gate only their slices          | —                | R-19, R-11    |
| AC-28 | `docs/harnu-features.md` names `harnu:spec` in its bundled-skills paragraph, states triage-first and the two verbs, says `check` works in any repo because the checker is staged with the skill, and its marker is at least `v113`.                                                                                                                                                                                                                                                                                                                 | test:tests/bundled-spec-skill.test.ts::the awareness doc names the skill and the marker is bumped                          | T601 AC-C        | R-20          |
| AC-29 | `docs/user/bundled-skills.md` has a section for `harnu:spec` (what triage decides, what it writes, how to approve, the `check` verbs, and that they work in any repo) and `CHANGELOG.md` has a user-facing entry that names the skill.                                                                                                                                                                                                                                                                                                              | test:tests/bundled-spec-skill.test.ts::user guide section and changelog entry exist                                        | T601 AC-C        | R-20          |
| AC-30 | `scripts/ci/spec-gate-core.mjs` re-exports the vendored `resources/skills/skills/spec/scripts/spec-gate-core.mjs` (the same function objects, one implementation), `scripts/ci/spec-gate.mjs` is unchanged, and `tests/spec-gate.test.ts` passes unchanged.                                                                                                                                                                                                                                                                                         | test:tests/spec-check.test.ts::the ci gate core is the vendored gate core                                                  | AC-6             | R-13          |
| AC-31 | Staging an enabled `spec` skill copies `scripts/` and `agents/` beside `SKILL.md` into the staged session directory, and the staged `spec-check.mjs` run with Node from a directory holding no Harnu file lints a fixture spec and exits as AC-6 states.                                                                                                                                                                                                                                                                                            | test:tests/bundled-spec-skill.test.ts::staging copies scripts beside SKILL.md and the staged checker runs anywhere         | T601 AC-4        | R-13, R-20    |
| AC-32 | The review text carries the stage table verbatim: stages in order, reviewers within a stage in parallel, at most five sub-agents per round and one re-review per stage; a Small entry spawns none.                                                                                                                                                                                                                                                                                                                                                  | test:tests/spec-skill-review.test.ts::stages follow the tier table and cap at five                                         | AC-17            | R-28, R-26    |
| AC-33 | `resources/skills/skills/spec/agents/` holds `comprehension.md`, `critic.md`, `readiness.md`, `overhead.md` and `traceability.md`; each opens with the read-only, no-history mandate and states its output with severity `Blocker`, `Major` or `Nit`. The documented spawn payload carries only absolute paths (spec, persona, optional reading list) and never transcript text.                                                                                                                                                                    | test:tests/spec-skill-review.test.ts::personas exist and the spawn payload carries paths only                              | —                | R-26          |
| AC-34 | The comprehension report opens with "What this proposes" and "How the system works, per this spec"; the reviewer gets the spec alone, with no reading list; the authoring text tells the Elephant to compare the paraphrase with intent and record a wrong paraphrase as a finding.                                                                                                                                                                                                                                                                 | test:tests/spec-skill-review.test.ts::comprehension is paraphrase-first and reads the spec alone                           | —                | R-29          |
| AC-35 | The readiness persona applies the zero-decision rule: a slice that leaves a design choice to the executor, or whose `files-may-touch` is not a concrete path, is a `Blocker`.                                                                                                                                                                                                                                                                                                                                                                       | test:tests/spec-skill-review.test.ts::readiness fails a slice that leaves a decision                                       | T601 AC-2        | R-30, R-8     |
| AC-36 | `spec-check` reads `critics.md` beside the spec and reports `undisposed-finding` for a finding with no disposition, `weak-contest` for a contest whose evidence is only "intentional" or that contests a comprehension gap, and `reviewer-not-run` for a reviewer listed as failed.                                                                                                                                                                                                                                                                 | test:tests/spec-skill-review.test.ts::critics lint rejects undisposed findings, weak contests and missing reviewers        | AC-6             | R-31          |
| AC-37 | Before the approval question the skill lists the paths changed since authoring began and stops, naming them, if any lies outside the spec bundle (spec directory, PRD, ADR, mockup folder); under D-10 it also arms the orchestrator guard when the session was spawned for an agent.                                                                                                                                                                                                                                                               | test:tests/spec-skill-review.test.ts::no-code check stops on a path outside the bundle                                     | —                | R-27          |
| AC-38 | Each disposition is one `mission_log` entry on the "Approve spec" step (`kind: 'decision'`, or `'surprise'` for a finding that changed the design), and an open `Blocker` keeps the approval question unasked; the documented payloads parse against the real verb schemas.                                                                                                                                                                                                                                                                         | test:tests/spec-skill-review.test.ts::dispositions are logged on the approve step and a blocker holds the question         | AC-21            | R-32          |
| AC-39 | Each resolved D-n is one `memory_append` to `decisions` whose `watches` lists the `files-may-touch` of the slices it gated; the documented payload parses against the real schema.                                                                                                                                                                                                                                                                                                                                                                  | test:tests/spec-skill-review.test.ts::resolved decisions land in memory with watches                                       | AC-16            | R-32          |
| AC-40 | The bake-off folder holds the pinned input, the answer sheet, the hidden atoms and test suite with a commit older than every run, the three artifacts, the judges' raw outputs and the executors' assumption logs.                                                                                                                                                                                                                                                                                                                                  | record:bakeoff-bundle                                                                                                      | —                | R-33          |
| AC-41 | The bake-off report has one table per rubric measure (coverage, zero-decision count, contradictions, executable proofs, hidden-test pass rate, cost) with all three tools in each, and a verdict paragraph that names at least one measure where `harnu:spec` did not win, or says plainly that it won all of them.                                                                                                                                                                                                                                 | record:bakeoff-report                                                                                                      | AC-40            | R-33          |

## Open decisions

Resolved through `harnu:one-by-one`. Every row was open when the spec was drafted and carries the
default a slice would have used; the operator resolved D-1 to D-8 on 2026-10-31 (D-1 to D-7 took the
default, D-8 changed it); D-9 to D-12, D-14 and D-15 were added open by the 2026-11-06 amendment and the operator
resolved them at their defaults on 2026-11-07. A resolved row no longer gates its slices, and each is recorded as one line
in project memory (`decisions`).

| id   | question                                                                                                                                    | options                                                                                                                                                                                           | default                                                                                                                                                | status                                                                                                            |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| D-1  | Does `TEMPLATE.md` adopt the four conventions above (`gated-by:`, `NG-n` bullets, `existing:` tokens, `card` rows)?                         | adopt in S-4; keep them in the skill only                                                                                                                                                         | adopt in S-4 (the template and the checker must not disagree)                                                                                          | resolved · adopt in S-4 · 2026-10-31                                                                              |
| D-2  | Does `spec-check` become a CI gate, or stay a skill-run check?                                                                              | skill-run only; CI gate on approved specs; CI warning only                                                                                                                                        | skill-run only in Wave B; the wave-A gate stays the only CI contract until one wave of evidence                                                        | resolved · skill-run only · 2026-10-31                                                                            |
| D-3  | Who appends the `card` rows to the spec, given an orchestrator promoted by Harnu cannot edit outside its scratch and `.harnu/` directories? | a docs-only bookkeeping unit per wave; the verifier with its Deviations rows; the card marker alone, no spec rows                                                                                 | the card always carries the `spec-slice: S-n` marker (derive is idempotent from the board alone) and the wave's bookkeeping unit commits the spec rows | resolved · the card marker always, and the wave's bookkeeping unit commits the spec rows · 2026-10-31             |
| D-4  | Is the freeze enforced mechanically (`check --base <ref>` flags body edits once a slice has a card)?                                        | text rule only; mechanical check                                                                                                                                                                  | text rule only; the mechanical check is a Wave C candidate                                                                                             | resolved · text rule only · 2026-10-31                                                                            |
| D-5  | What does the triage-time mission declare as its end?                                                                                       | the delivery's end from the objective, re-scoped with `mission_set_end` when the spec changes it; the spec approval itself, then a second mission at dispatch                                     | the delivery's end (one mission per body of work, so Phase 1 adopts it)                                                                                | resolved · the delivery's end · 2026-10-31                                                                        |
| D-6  | Does Wave B add a live model eval of triage (a graded transcript)?                                                                          | none; a recorded transcript fixture                                                                                                                                                               | none; contract and fixture tests only, plus the recorded authoring runs of AC-15                                                                       | resolved · none · 2026-10-31                                                                                      |
| D-7  | How does the skill map card complexity to the Medium/Large boundary?                                                                        | `standard` is Medium and becomes Large when a D-n or non-goal must be recorded; always ask; `standard` is always Large                                                                            | `standard` is Medium, Large when it needs a D-n or a non-goal; the skill states the reason in one line and the operator overrides with one word        | resolved · `standard` is Medium, Large when it needs a D-n or a non-goal · 2026-10-31                             |
| D-8  | Where does the checker ship, given a bundled skill runs in any repo and the scripts live in the Harnu repo's `scripts/ci/`?                 | Harnu repo only, with the by-hand fallback in the skill text; vendored inside the skill directory (`scripts/` beside `SKILL.md`, copied by the staging)                                           | Harnu repo only in Wave B; vendoring needs the gate's rules copied too, which is a second implementation to keep in step                               | resolved · vendored inside the skill directory (`scripts/` beside `SKILL.md`, copied by the staging) · 2026-10-31 |
| D-9  | How are the Goldfish isolated from instruction files?                                                                                       | persona files read by a general-purpose sub-agent; register them as plugin agents with `omitClaudeMd: true` (needs `agents/` staged at the plugin root, a change in `src/main/bundled-skills.ts`) | persona files in Wave B, with `critics.md` noting that `CLAUDE.md` may reach the reviewer; plugin agents in Wave C                                     | resolved · persona files in Wave B, plugin agents in Wave C · 2026-11-07                                          |
| D-10 | Does authoring arm the orchestrator guard?                                                                                                  | always try; only for agent-spawned sessions; never, diff check only                                                                                                                               | agent-spawned sessions only (the verb refuses the operator's own session); the diff check always runs                                                  | resolved · agent-spawned sessions only; the diff check always runs · 2026-11-07                                   |
| D-11 | Where does "Alternatives considered" live?                                                                                                  | a template section for Large and up; the PRD only (Complex); nowhere                                                                                                                              | the PRD only, so the template and the gate stay as Wave A shipped them                                                                                 | resolved · the PRD only · 2026-11-07                                                                              |
| D-12 | Does `harnu:spec` run the interview itself, or keep `brainstorming` as the vague-idea door?                                                 | keep the door; fold the interview in                                                                                                                                                              | keep the door, under the Elephant rule                                                                                                                 | resolved · keep the door, under the Elephant rule · 2026-11-07                                                    |
| D-14 | Which model runs the Goldfish?                                                                                                              | the author's; a different one for comprehension and readiness; a different one for all                                                                                                            | a different one for all reviewers when one is available, named in `critics.md`                                                                         | resolved · a different model for all reviewers when one is available, named in `critics.md` · 2026-11-07          |
| D-15 | Which input does the bake-off use?                                                                                                          | a feature request on a public repo with tests; a greenfield idea; both                                                                                                                            | one feature request on a mid-size public repo with a test suite, chosen and pinned when S-10 starts                                                    | resolved · one feature request on a mid-size public repo with a test suite, pinned when S-10 starts · 2026-11-07  |

## Amendments · Deviations

Append-only after approval. Never edit the sections above once the first card is dispatched;
record the change here and send the affected executor a delta.

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | by     |
| ---------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 2026-10-31 | amendment | D-1 to D-8 resolved by the operator; D-8 changed from "Harnu repo only" to vendoring the checker in the skill directory. S-1, S-2, S-3 and S-6 now name the vendored paths; AC-14, AC-26, AC-28 and AC-29 reworded; AC-30 and AC-31 added; the by-hand fallback is gone. Applied before the first dispatch, so the body was edited in place.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | T605   |
| 2026-11-06 | amendment | Elephant-Goldfish review folded into authoring: R-26–R-33, NG-7, NG-8, slices S-9 (Goldfish review) and S-10 (bake-off against Superpowers and `tlc-spec-driven`), AC-32–AC-41, D-9–D-12, D-14, D-15; R-8, AC-17 and AC-31 reworded; S-5 now depends on S-9. Applied before the first dispatch, so the body was edited in place. Sources: `https://opensource.googleblog.com/2026/10/introducing-elephant-goldfish-model-plugin.html`, `https://github.com/google/elephant-goldfish-model` (commit `6a8001e`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | T662   |
| 2026-11-07 | amendment | D-9, D-10, D-11, D-12, D-14 and D-15 resolved by the operator at their defaults: persona files in Wave B and plugin agents in Wave C (D-9); the orchestrator guard armed in agent-spawned sessions only, the diff check always running (D-10); "Alternatives considered" in the PRD only (D-11); `brainstorming` kept as the vague-idea door under the Elephant rule (D-12); a different model for all Goldfish reviewers when one is available, named in `critics.md` (D-14); one feature request on a mid-size public repo with a test suite, pinned when S-10 starts (D-15). None of them gates a slice any more; no AC changed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | T601 B |
| 2026-11-07 | deviation | S-3, S-4, S-5 and S-9 edited S-8's files (`CHANGELOG.md`, `docs/harnu-features.md`, `docs/user/bundled-skills.md`) because the repo contracts require an entry per user-visible change; S-8 (T672) consolidated them into one entry, one awareness paragraph and one user-guide section.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | T672   |
| 2026-11-07 | deviation | S-1 (T664) touched `tests/observe-skill-hooks.test.ts` (skip skill dirs with no `SKILL.md`, ENOENT only) so CI passes before S-3 adds `SKILL.md`; `acHash` landed in S-1 although S-2 lists `ac-hash` in `produces`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | T664   |
| 2026-12-14 | amendment | The Goldfish review is one parallel round (card T918). Operator approval, quoted as given (Portuguese: "go ahead, we can extrapolate, research, implement and test again"): "pode rodar ... podemos voltar a extrapolar, pesquisar, implementar e testar". Measured offline on 2026-12-14: the skill costs about 1.9x Superpowers per feature and the author session is about 78% of that gap, because the ordered stages and per-stage re-reviews drive 5 to 6 spawn-read-edit-check cycles of author turns. New rule: one parallel round (every reviewer of the tier in one message), one fix pass (all dispositions in one write, the accepted fixes in as few edits as possible, `check` once), and at most one targeted re-review (only the reviewers whose `Blocker` or `Major` was fixed, as round 2); a `Blocker` still open after it becomes a D-n for the operator. Reviewers per tier: Medium comprehension and implementation readiness; Large adds the hostile critic; Complex adds the overhead and traceability lenses. This supersedes the ordering in R-28, "in stage 2" in R-8, the S-9 stage table and the stage and re-review bounds of AC-32, now proven by `tests/spec-skill-review.test.ts::one round follows the tier table and caps at five`. Unchanged: personas, spawning, D-14, reading lists, `critics.md`, its lints, the recording rule and the approval flow. The candidate is measured on the bake-off dev split against round 20261125-031734 with the goal `control:superpowers:cost<=1.5`, and the holdout decides. | T918   |
