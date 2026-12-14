# Automations P5 S-5 · Trust and verbs

Spec: `docs/specs/2026-12-11-automations-p5-events/spec.md` (S-5; R-10, R-11, § Verbs and form; D-5,
D-12; AC-8, AC-9). Mission `mnt-e05b7a71`, step `stp-7`. Base: `feat/automations-phase-5` (S-1 to
S-4, S-12 and S-13 merged).

## What exists

- `triggerTrust` (`events-core.ts`) counts every PR trigger but `merged` as `others`; `needsPeople`
  is written and never called.
- `create_automation` / `update_automation` take `interval` and `times` only, and `hours` only:
  `automationKindRefusal` (`mcp/validate.ts`) refuses every other kind, before any confirm.
- The engine (`engine-core.ts`) admits events into a per-subject queue with no ceiling.
- The shared reader already reads `collaborators?permission=push`, cached a day, as consumer
  `automations` (S-1). Nothing calls it.
- Needs you (`needs-core.ts`) has seven kinds; Your move files a card per row with one button.

## Design

### Trust (R-10, `events-core.ts`, a minimal edit)

- `triggerTrust`: a `pr` trigger with `on: 'check-red' | 'check-green'` and `mine: true` is `self`.
  Every other PR trigger but `merged` stays `others`.
- `needsPeople` is enforced in four places, one rule:
  - `create_automation`: before any confirm (the args hold mode, triggers and conditions), so an
    `act` create is refused `TRIGGER_NEEDS_PEOPLE` without asking the operator first (AC-9).
  - `update_automation`: on the stored automation with the `set` over it, in
    `updateAutomationForAgent`, inside the store write.
  - The form's save (`automations/ipc.ts#assertValid`): the main-side gate; S-6 disables Save.
  - The engine: an event from an `others` trigger is not admitted for an automation that
    `needsPeople` (a hand-edited store). Clock runs are untouched (D-5).
- The people picker's source (D-12): `automations:collaborators(folder)` over IPC, read through the
  shared reader's `collaborators(folder)` (consumer `automations`, cached a day). S-6 draws it.

### The verbs' kinds (§ Verbs and form)

A new pure module, `src/main/automations/rules-core.ts`, judges an automation's triggers and
conditions; `validate.ts` checks each shape.

- Trigger kinds: `interval`, `times`, `pr` (`on` one of the seven, `mine?`), `issue` (`opened`),
  `session` (`stopped`, `needs-input`, `failed`), `mission` (`step-done`), `card` (`moved`, `to?`),
  `file` (`path`, relative and inside the project, else `BAD_ARGS`). Any other kind is
  `TRIGGER_NOT_AVAILABLE`, naming the kinds that run.
- Condition kinds, each offered only where its fact exists: `people` (1 to 100 valid logins) and
  `label` on `pr`/`issue`; `branch` and `not-draft` on `pr`; `paths` on `file`; `hours` everywhere.
  A condition no trigger of the automation offers is `CONDITION_NOT_AVAILABLE` with the reason;
  `failed-times` always is, and `paths` is whenever there is a PR trigger (the PR read has no files).
- A `pr` or `issue` trigger in a project whose `origin` is not on GitHub is `TRIGGER_NOT_AVAILABLE`,
  naming the project and why. Judged in the handler (it reads git), on every project of the merged
  automation. A file trigger whose real path leaves a project (a symlink) is `BAD_ARGS` there too.
- Order: unknown kind, condition, `TRIGGER_NEEDS_PEOPLE`, then the project checks.
- Stored shapes are cleaned per kind (only the fields the kind reads).
- `list_automations`: `lastRun.trigger` (the run's `trigger.line`), and per project `queued` (event
  runs waiting) and `manyEvents` while its row stands.

### Many events (R-11, `engine-core.ts`, `needs-core.ts`)

- Counted per automation and project (the queue's own scope). When an admitted event takes a queue
  over 20, the project stores `manyEvents: { since }` and every queued run but the 5 newest (by `at`)
  is marked `held`. A held run keeps its place and still joins events on its subject, but never
  starts. The 5 newest go on starting, 2 at a time. Events that arrive while the row stands are
  newer, so they are not held.
- One `many-events:<automationId>` row (amber) names every project that has one: "{n} PRs at once.
  Run all, or only the newest 5?" with **Run all** and **Only the newest 5**. `{n}` counts the queued
  runs of those projects.
- **Run all**: every held run is released and `manyEvents` becomes `{ since, answer: 'all' }`, so the
  row leaves and does not come back until the queue falls to 20 or fewer (then the mark is cleared).
- **Only the newest 5**: the held runs leave the queue, their keys (own and `also`) are marked seen,
  and the mark is cleared. What was not held stays.
- Your move: kind `decide`; the card carries both actions (`NeedsPointer.also`), so it shows both
  buttons, each doing what the row's button does.

## Out of scope

- The form (S-6): trigger groups, condition pickers, the people pill list, the disabled reason.
- R-12's confirm reads and D-6's two-person check (stp-16, in parallel on `events-core.ts`).
- No dependency changes.

## Tests (TDD, each red first)

- `tests/automations/trust.test.ts`: `triggerTrust` per kind (check-red/green with `mine` is `self`,
  without it `others`; merged `self`; issue `others`); `needsPeople` for act/observe, with and without
  people.
- `tests/automations/rules-core.test.ts`: one test per refusal: unknown trigger kind, unknown
  condition kind, `failed-times`, `paths` with a PR trigger, `people` with no PR or issue trigger,
  `branch` with only an issue trigger, `TRIGGER_NEEDS_PEOPLE`, `mine` checks need none, the
  accepted kinds.
- `tests/mcp-automation-verbs-events.test.ts` (the real pipeline): create with a PR trigger in a
  project with a GitHub remote is saved; without one, `TRIGGER_NOT_AVAILABLE` naming the project;
  act + PR without people refused `TRIGGER_NEEDS_PEOPLE` before any confirm (AC-9); update to `act`
  on a stored PR automation refused; a file path out of the project `BAD_ARGS`; `list_automations`
  shows `lastRun.trigger`.
- `tests/automations/engine-many-events.test.ts`: 50 events queue 50 runs, start 2 at a time, mark
  `manyEvents` once and hold all but the newest 5 (AC-8); Run all releases and keeps the row away;
  Only the newest 5 leaves 5 and marks the rest seen; the mark clears at 20 or fewer; the engine skips
  an `others` event for an automation that needs people.
- `tests/automations/needs-core.test.ts`: exactly one `many-events` row with the copy and both
  actions; each action's plan.
- `tests/your-move/source-automations.test.ts` and the view test: a `decide` card with both buttons.
- `tests/automations/store.test.ts`: `held` and `manyEvents` round-trip; malformed ones are dropped.

## Docs

`docs/harnu-features.md` (kinds, refusals, the row; marker v182 → v183), `docs/user/agent-control.md`,
`CHANGELOG.md`, new strings in `en.json` and `pt-BR.json`.
