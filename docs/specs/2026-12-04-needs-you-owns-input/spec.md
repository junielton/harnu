---
status: draft
tier: medium
---

# Needs you owns every session that waits on the operator

## Problem

A session that waits on the operator shows up twice. A held tool approval is a row in the sidebar's
bottom **Needs you** dock section (`SidebarNeedsYou.vue` → `ApprovalRow.vue`) and, at the same time, a
card with its own **Allow** and **Deny** in the footer **Fleet** panel (`FleetPanel.vue`, the `held`
computed and `answer()`). The Fleet also opens by itself for it (`lib/fleet-arrival.ts`), so the
operator meets the same request in two places with two sets of buttons, and the panel can pop over
their work for something the dock already lists. Reported in the 2026-12-04 tester notes (card BUG-2).

The duplicate is deliberate today, not a regression: the tabs-shell spec
(`docs/specs/2026-12-02-tabs-shell/spec.md`) keeps Needs you in the dock (NG-5, R-8) and gives the Fleet
card Allow and Deny ("The Fleet" table, rows "Allow and Deny" and "Opens by itself"; AC-13), and
`design.md` §6 "Fleet panel" draws them. Fixing it means revising that decision.

**Decision (operator, 2026-12-04).** Needs you stays and owns every session that waits on the operator:
held approvals, parked agent confirms, and plain questions. The Fleet keeps the session listed as an
urgent card, but drops Allow and Deny and links to the session's row in Needs you instead. A
needs-input session (approval or question) never opens the Fleet by itself; the operator learns of it
through Needs you, the OS notification and `Cmd+Shift+A`. The Fleet still opens by itself for failed
and stuck sessions. This also answers the card's product question: Needs you is not merged into the
Fleet or narrowed. In auto mode few tool calls ask, but questions still arrive, so Needs you stays
useful; any future agent that can wait on the operator feeds the same section.

Request atoms:

- R-1 A pending item appears in one place that owns it, not both in Needs you and in the Fleet.
- R-2 The Fleet stops showing Allow and Deny on needs-input cards and links to the session's row in
  Needs you; the card stays, so the session is still listed as urgent.
- R-3 A needs-input session (a held approval or a question) never opens the Fleet by itself; the Fleet
  opens by itself only for failed and stuck sessions.
- R-4 Needs you gains question rows: session, folder, the question, and a click that opens the session.
- R-5 The revised rule is written down where the old one lives: tabs-shell NG-5 and its Fleet table,
  `design.md` §6 "Fleet panel" (Cards, Opening and closing) and "Bottom dock", the user docs, and the
  tests that assert Fleet Allow/Deny.
- R-6 The product question (does Needs you stay, merge into the Fleet or narrow) is recorded as a
  decision.

## Slices

### S-1 · Question rows in Needs you

Needs you lists, after the parked confirms and the held approvals, one row per session in
`needs-input` that has no held request and no parked confirm: an amber dot (same as `ApprovalRow`),
the question (the session's `whatsHappening`, whole, wrapping like the tool call of an approval row,
never clamped), then `<folder alias> · <session summary>`. A click anywhere on the row opens the
session's tab. It has no Allow or Deny: a question is answered in the session (tabs-shell NG-4 stands).
The row leaves when the session leaves `needs-input`. The section count (`inboxCount`) and its
"oldest" age include question rows; a question row is dated from when the session entered
`needs-input`. A held approval and a question for the same session never both show: the held request
wins. `design.md` §6 "Bottom dock" and "Needs you rows" gain the question row first (same change).

- depends-on: —
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/components/SidebarNeedsYou.vue`,
  `src/renderer/src/components/NeedsYouQuestionRow.vue`, `src/renderer/src/stores/sessions.ts`,
  `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `tests/needs-you-questions.test.ts`,
  `docs/user/approval-inbox.md`, `CHANGELOG.md`
- produces: needs-you-question-rows
- consumes: existing:pendingApprovalList, existing:parkedConfirmList, existing:fleet-list-state
- acs: AC-1, AC-2, AC-3, AC-4

### S-2 · The Fleet links to Needs you

A needs-input card keeps its place, ring, title, age, waiting line and folder, but never shows Allow
or Deny, whether or not Harnu holds its request. Under the waiting line it shows one link-styled
button, **Open in Needs you**, that opens the dock's Needs you section (the same path as `Cmd+Shift+A`,
expanding a collapsed sidebar), scrolls the session's row into view, briefly highlights it and moves
the focus to it, then closes the panel. A click on the rest of the card still opens the session and
closes the panel. Errored and stuck cards are unchanged. The `answer()` path and the `held`-driven
buttons leave `FleetPanel.vue`; the `fleet.allow*` / `fleet.deny*` keys go from both locale files.
The tabs-shell spec gets an Amendments row revising NG-5, the "Allow and Deny" row and AC-13;
`design.md` §6 "Fleet panel" → "Cards" is rewritten to match; the user docs drop "Allow and Deny there
too".

- depends-on: S-1
- substrate: worktree
- files-may-touch: `design.md`, `docs/specs/2026-12-02-tabs-shell/spec.md`,
  `src/renderer/src/components/FleetPanel.vue`, `src/renderer/src/components/SidebarNeedsYou.vue`,
  `src/renderer/src/components/ApprovalRow.vue`, `src/renderer/src/components/McpConfirmRow.vue`,
  `src/renderer/src/components/NeedsYouQuestionRow.vue`, `src/renderer/src/stores/layout.ts`,
  `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `tests/fleet-panel.test.ts`,
  `docs/user/approval-inbox.md`, `docs/user/sessions.md`, `CHANGELOG.md`
- produces: fleet-needs-you-link
- consumes: needs-you-question-rows
- acs: AC-5, AC-6, AC-7, AC-8

### S-3 · Needs input no longer opens the Fleet

`startFleetArrival` announces only sessions whose state is `errored` or `stuck`. A `needs-input`
session still colours the icon amber and is still a card when the panel is open, but never opens it by
itself; an arrival-opened panel closes when no errored or stuck session is left (a needs-input one does
not hold it open). Its "Needs your input" toast is no longer withdrawn by the Fleet (only the stops it
opens for are). `design.md` §6 "Fleet panel" → "Opening and closing" and the tabs-shell "Opens by
itself" row (via the same Amendments row) say so. The e2e arrival spec, which triggers the panel with
`needs-input`, switches to `errored` and gains a case proving needs-input does not open it.

- depends-on: —
- substrate: worktree
- files-may-touch: `design.md`, `docs/specs/2026-12-02-tabs-shell/spec.md`,
  `src/renderer/src/lib/fleet-arrival.ts`, `src/renderer/src/stores/sessions.ts`,
  `tests/fleet-arrival.test.ts`, `tests/e2e/ci/fleet-arrival.spec.ts`, `docs/user/sessions.md`,
  `CHANGELOG.md`
- produces: fleet-arrival-stops-only
- consumes: existing:fleetUrgency, existing:fleet-list-state
- acs: AC-9, AC-10, AC-11, AC-12

## Acceptance criteria

| id    | statement                                                                                                                                             | proof                                                                              | refines/inherits                   | covers   |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------- | -------- |
| AC-1  | A needs-input session with no held request or parked confirm is a Needs you row showing its question, folder alias and session summary.               | test:tests/needs-you-questions.test.ts::a question is a row                        | —                                  | R-4      |
| AC-2  | A click on a question row opens that session's tab; the row has no Allow or Deny.                                                                     | test:tests/needs-you-questions.test.ts::a question row opens its session           | tabs-shell NG-4                    | R-4      |
| AC-3  | A session with a held request shows only its approval row, never a question row as well; the question row leaves when the session leaves needs-input. | test:tests/needs-you-questions.test.ts::one row per session                        | —                                  | R-1, R-4 |
| AC-4  | The Needs you count and oldest age include question rows.                                                                                             | test:tests/needs-you-questions.test.ts::count includes questions                   | —                                  | R-4      |
| AC-5  | No Fleet card shows Allow or Deny, with or without a held request.                                                                                    | test:tests/fleet-panel.test.ts::needs-input cards have no answer buttons           | revises tabs-shell AC-13           | R-1, R-2 |
| AC-6  | A needs-input card's Open in Needs you opens the Needs you section, reveals and focuses that session's row, and closes the panel.                     | test:tests/fleet-panel.test.ts::open in needs you reveals the row                  | —                                  | R-2      |
| AC-7  | A needs-input card is still listed as urgent, first in order, and a click on its body still opens the session.                                        | test:tests/fleet-panel.test.ts::urgent are cards, the rest fold after four         | tabs-shell AC-13                   | R-2      |
| AC-8  | `design.md` §6, the tabs-shell Amendments and the user docs describe the Fleet link and no longer promise Allow and Deny in the Fleet.                | script:git grep -n -i "allow" -- docs/user/approval-inbox.md docs/user/sessions.md | —                                  | R-5, R-6 |
| AC-9  | A session that becomes needs-input (held approval or question) never opens the Fleet by itself.                                                       | test:tests/fleet-arrival.test.ts::does not open for needs input                    | —                                  | R-3      |
| AC-10 | A session that fails or gets stuck still opens the Fleet by itself, under the existing hold, flap and visibility rules.                               | test:tests/fleet-arrival.test.ts::opens for a new urgent session                   | tabs-shell Fleet "Opens by itself" | R-3      |
| AC-11 | A Fleet that opened by itself closes once no errored or stuck session is left, even while a needs-input session remains.                              | test:tests/fleet-arrival.test.ts::needs input does not hold an arrival open        | —                                  | R-3      |
| AC-12 | In the real app, a needs-input session leaves the Fleet closed while an errored one opens it.                                                         | test:tests/e2e/ci/fleet-arrival.spec.ts::needs input leaves the panel closed       | —                                  | R-3      |
| AC-13 | The CHANGELOG has an entry for the Fleet change and for question rows.                                                                                | record:changelog                                                                   | —                                  | R-5      |

AC-13 is carried by every slice: each one adds its own line under the same date.

## Assumptions

Calls made to draft this without waiting on answers. Before the spec is approved this section is
folded into the Amendments table or dropped, because the spec gate refuses it on a `medium` spec.

- A-1 The card's tier `standard` maps to the template's `medium` tier (Problem · Slices · Acceptance
  criteria). The decision is already made, so no Open decisions section is needed; the three remaining
  details sit on the card's Open questions with the defaults below.
- A-2 "Links to the session's row in Needs you" is a separate button on the card (**Open in Needs
  you**), not a change to what a click on the card body does: the body keeps opening the session, as
  tabs-shell AC-13 says.
- A-3 The link reuses the `Cmd+Shift+A` path (open and expand the dock's Needs you section) and adds
  only the scroll, highlight and focus of one row; the highlight uses an existing motion helper, no
  new token.
- A-4 A question row's text is the session's `whatsHappening`, the same text the Fleet card shows as
  its waiting line today, with "Needs your input" as the fallback.
- A-5 Question rows follow parked confirms and approvals (confirms are fail-closed and approvals expire
  in about 3.5 s, so they stay first) and are listed whether or not the operator is looking at that
  session.
- A-6 The amber icon colour for needs-input stays; only the auto-open changes. The sidebar's Needs
  attention strip is out of scope and unchanged.
- A-7 The OS notification and toast for "Needs your input" are unchanged; with S-3 the Fleet no longer
  withdraws that toast, because it no longer opens for it.
- A-8 No MCP verb, ACK or grant changes, so `docs/harnu-features.md` is not touched; the change is
  user-visible, so `docs/user/` and `CHANGELOG.md` are.
- A-9 S-1 and S-3 are independent and can run in parallel; S-2 waits on S-1 because its link must land
  on a row that exists for a question too.

## Amendments · Deviations

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                                                                                                                                                                | by            |
| ---------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| 2026-12-04 | deviation | S-1 to S-3 built together on one branch (`card/BUG-2-…`), one PR, on the defaults A-2 and A-5 (the card's open questions 1 to 3 were not answered before the build).                                                                                                                                                                                                                                                                                        | BUG-2 builder |
| 2026-12-04 | deviation | S-2: the card body is one button, so **Open in Needs you** sits under the whole body (after the folder line), not between the waiting line and the folder. The reveal also lands on an approval row (its body button takes the focus). AC-6 is proven in `tests/fleet-panel.test.ts::open in needs you reveals the row` (the request) and `tests/needs-you-questions.test.ts::open in needs you reveals and focuses the row` (the scroll, flash and focus). | BUG-2 builder |
| 2026-12-04 | deviation | S-3: the e2e spec gains a fifth away session for `needs input leaves the panel closed`; its typing and browser cases now arrive by a failure.                                                                                                                                                                                                                                                                                                               | BUG-2 builder |
