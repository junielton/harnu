# Automations P5 · S-6 · The form (stp-8)

Spec: `docs/specs/2026-12-11-automations-p5-events/spec.md` § Verbs and form, § S-6, R-6, R-10, D-6.
Mockup: `docs/design/automations/screens/automation.html`, state `edit-trigger`.

## What ships

1. **Trigger list** (`TriggerPicker.vue`): two columns as the mockup draws them. Left: Time, Sessions,
   Missions and board, Files. Right: GitHub, with the caption "GitHub is checked every minute."
   Items emit the full trigger they add, not only a clock kind.
2. **Trigger rows** (`AutomationDialog.vue`): every stored trigger gets a row, described by one
   function (`describeTrigger`, `lib/automations-view.ts`). A trigger with a detail opens its small form
   in place, on pick and on Edit: a file path (refused when it leaves the project), a card column (any
   column or one of the five), and "Only PRs you wrote" for the two check triggers. Others have no Edit.
3. **GitHub-less projects**: each project's origin is read with `githubPullsUrl` (no `gh` call). When one
   is not on GitHub the GitHub items are disabled, with the reason as the caption and as each item's
   tooltip; a GitHub trigger already in the draft refuses Save with the same reason.
4. **Only if**: "Add a condition" opens a list of what the chosen triggers offer (spec § What each
   condition reads): Only between these hours, From these people, Not a draft, Has a label, Branch
   matches, Paths match. Never `failed-times`; Paths match never with a PR trigger. A stored condition
   no trigger offers any more refuses Save, naming it.
5. **People picker**: the _From these people_ chip opens a pill list of the projects' collaborators
   (`automationsCollaborators`, union over the projects), each a toggle, plus a field to add a login.
   A failed read says why and keeps the field. D-6 is said in the hint: you always count as the PR's
   author. An empty list refuses Save.
6. **R-10 in the form**: _Make changes_ plus a trigger others can cause and no people refuses Save
   under Only if, and the red note says why "From these people" is required.
7. **Run row**: the open row's "why it ran" is the stored `trigger.line` (plus how many events joined)
   for an event run, "Ran on the clock at {time}" otherwise.

The renderer keeps its own copies of `triggerTrust`/`needsPeople`, the offered-on table and the card
columns; a node test holds each equal to main's (`events-core.ts`, `rules-core.ts`, `roadmap-core.ts`),
the way `runKindOf` is held to `runKind`.

## Choices the spec leaves open (logged as decisions)

- The picker follows the mockup's five eyebrows (Files and GitHub apart), not "Files / GitHub" in one.
- GitHub availability is the origin remote only; a signed-out or missing `gh` shows in the people
  picker's reason, not as a disabled trigger (the verbs do the same: `TRIGGER_NOT_AVAILABLE` is remote only).
- "Only PRs you wrote" is offered on the check triggers only, where it changes trust (R-10).
- The trigger line shows in the open run row (rows stay 34 high); the collapsed row is unchanged.
- The runs-a-week estimate is hidden when any event trigger is present; the When hint switches to
  PRD §7.15's phase 5 wording then.

## TDD order

1. `tests/automations/automation-form-events.test.ts` (node): describeTrigger, offered conditions,
   refusals (`people`, `github`, `path`, `condition`, `peopleEmpty`), the parity tests with main.
2. `tests/automations/automation-dialog-events.test.ts` (jsdom): groups, disabled GitHub items with the
   reason, small forms, conditions menu, people picker, AC-9 (cannot save Make changes without people),
   run row trigger line. Update the phase 4 "Time group only" test.
3. Implement until green; `copy` parity (i18n gate), design.md first.

## Docs

design.md (Trigger list, Automation dialog), en.json + pt-BR.json, `docs/user/automations.md`,
CHANGELOG 2026-12-14. No MCP verb changes, so no `docs/harnu-features.md` change.
