---
status: approved
tier: complex
prd: docs/prds/automations.md
mockup: docs/design/automations/
---

# Automations P4: the new screen and the name

## Problem

Phase 3 gave the Scheduler the rules of an automation (days and times, _If missed_, 1 to 20 projects,
_Only between these hours_, a queue) but left today's screen in place: a takeover of worker rows grouped
by folder, a 60 KB detail form, and the word "Scheduler" everywhere (`SchedulerView.vue`,
`SchedulerWorkerDetail.vue`, `StatusFooter.vue`). Three things follow from that (PRD §2, §5.4, §5.8):

- Nothing on the screen says what needs the operator. A paused automation (sign-in expired, 3 failures,
  its folder gone) shows only as an Activity notice and a red word on one row among many.
- The screen does not say whether an automation is worth its runs. 96% of the measured runs found nothing
  (PRD §2), and the row shows the same thing for a run that found something and one that did not.
- "Scheduler" names the mechanism, not the thing. The PRD settled on **Automations** (D-1), and phases 6
  and 8 bring workers and bots that need the same screen.

Phase 4 replaces the takeover with the one PRD §7 draws, for the parts that exist today, and renames the
feature in visible copy.

Request atoms, from PRD §5.1, §5.4, §5.8, §7.4 to §7.18, §8.2, §8.4, §8.6, §8.7, §9 (AC-12 to AC-16),
§10 and §11:

- R-1 The feature is called **Automations** in every visible string, including the ones main builds
  (notice titles, operator confirm texts): takeover title, view tab title, footer pill, keyboard action
  label, Settings, user docs. Internal ids stay (view id `scheduler`, keybinding id `view.scheduler`,
  `schedulers.json`, `scheduler-runs/`, the `scheduler:*` channels that remain).
- R-2 A new takeover (PRD §7.4): header with summary, Find and **New**; body with the sections that exist;
  bottom caption; three width steps (over 1000, 1000 and under, 760 and under). When `automations.json`
  is read-only (an unknown version, phase 3), a strip says so and every write control is disabled.
- R-3 **Needs you** (PRD §5.4, §7.5): the first section, only when it has a row. Phase 4 rows: GitHub or
  Claude sign-in expired, paused after 3 failures, a project folder not found, old watchdogs after the
  update. Red first, then oldest; at most 4 rows, then "Show {n} more". One problem is one row, even across
  projects and automations. No dismiss: a row leaves when its cause is gone.
- R-4 Each Needs-you row is also a Your move card; acting on the card acts on the cause, and the section
  works with Your move off.
- R-5 **Automations** section (PRD §7.8): By project (the default, D-7) or By subject, remembered per
  install; rows with avatar, name, "{when} · {where}", 14-day bars and the right slot. Long names are one
  line with an ellipsis and the full name in the tooltip (PRD §10).
- R-6 A **useful run** is one that did or found something, reported by the run's last line
  (`result: nothing` or `result: <one sentence>`, PRD §5.1). The bars, the right slot, "{n} useful runs
  this week", the detail's history and the _When it finds something_ notice all use it.
- R-7 **Automation detail** (PRD §7.11): header actions, the paused/off strip, title block, _What it did_
  (useful runs one per row, the rest as one line a day), _The rule_ in sentences, _In {n} projects_. A run
  in progress is the first row, with **Stop**.
- R-8 **Project detail** (PRD §7.13): title block, its automations in one card, and _What happened here_
  for the last 7 days. **New here** opens the dialog with the project filled in.
- R-9 **Automation dialog** on `ui/Dialog` (PRD §7.14): name, subject, When (trigger rows and the trigger
  list), Only if, Do (prompt), In (projects), Allowed to, Tells you, More, and the footer's "About {n} runs
  a week"; delete confirmation. The trigger list shows only the Time group.
- R-10 First use, quiet and search states (PRD §7.10), the footer pill (PRD §7.14), motion (PRD §7.16)
  and keyboard and accessibility (PRD §7.17).
- R-11 `design.md` changes first (PRD §7.18), for the parts this phase builds. No new colour token.
- R-12 The old screen, its components and tests, `stores/scheduler.ts` and the `scheduler:*` request
  channels the new screen does not use are removed (PRD §8.4). Nothing a session or a run depends on
  changes.
- R-13 Opening the takeover reads only memory: under 50 ms with 50 automations (PRD §8.7). Run history
  is read when a detail opens.

## Goals

- G-1 In a 5-second look, the operator can say what needs them, or "nothing" (PRD AC-14).
- G-2 Each automation shows whether it was worth its runs over 14 days, without opening it.
- G-3 A paused automation is one row with the one button that fixes it, not a notice to find.
- G-4 The screen matches the phase 4 drawing to the pixel (PRD AC-12), and the same frame takes the
  Workers, Bots and Ideas sections later with no layout change.
- G-5 "Scheduler" is gone from what the operator reads; nothing they or a session relied on breaks.

**Non-goals:**

- NG-1 No Workers section, worker detail, worker dialog, "Hand off to a worker…", Path component or
  finish motion (phase 6, card T22). No Bots section, bot detail, bot dialog, "Owned by {bot}" avatar or
  proposals row (phase 8, card T24). No Ideas section (phase 7, card T23). The frame leaves no gap where
  they will go (decision 1, 2026-12-08), overriding PRD §7.4's "except Workers".
- NG-2 No event triggers. The trigger list's Sessions, Missions and board, and Files / GitHub groups are
  hidden, not disabled (decision 3, 2026-12-08); they arrive with phase 5 (card T21).
- NG-3 No new condition kinds in the dialog beyond phase 3's _Only between these hours_ (P3 NG-3).
- NG-4 No merge of equal automations across projects (PRD D-6, after phase 4).
- NG-5 No rename of internal ids: view id `scheduler`, keybinding id `view.scheduler`, `schedulers.json`,
  `scheduler-runs/`, `scheduler:watchdogs:*`, existing i18n keys that cards on disk store as `askKey`
  (`automations.update.row`), the MCP verbs.
- NG-6 No change to how a run is spawned, its tools, its timeout, or the engine's rules, except the
  appended `result:` instruction of R-6 on automation runs.
- NG-7 Deferred to card T20 (gaps after phase 3), not built here: the Needs-you row for `unmigrated`
  entries (PRD §8.2), the row for a transient failure past 24 hours (PRD §5.1), the usage-limit row (PRD §10), and
  "Skill not found: /name" on a row (PRD §10).
- NG-8 No "Up next" list. Today's `SchedulerUpNext.vue` goes with the old screen; each row's "{when}"
  says the next time.

**Anti-goals:** a Needs-you row with a dismiss button; a row that moves when the pointer enters it; a
section header with nothing under it; a takeover that reads run files on open; a renamed internal id that
leaves an alias behind; an accent button other than **New**; a slice that leaves `main` with no way to edit
an automation.

### Design

#### What this phase builds of PRD §7

| PRD part                      | Phase 4                                                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| 7.4 Frame                     | All of it. Section order Needs you → Automations; Bots, Workers and Ideas leave no gap until they ship    |
| 7.5 Needs you                 | All of it, with the four sources of R-3                                                                   |
| 7.6 Bots, 7.7 Workers, 7.9    | No (NG-1)                                                                                                 |
| 7.8 Automations               | All of it except the bot avatar                                                                           |
| 7.10 First use, quiet, search | All of it. `empty` shows one card (automation) instead of three (D-2)                                     |
| 7.11 Automation               | All states                                                                                                |
| 7.12 Worker, 7.13 Bot         | No. 7.13 Project: yes, without the workers list                                                           |
| 7.14 Menu, dialogs, footer    | Dialog, fields, trigger list (Time group only), estimate, delete, footer pill. New opens the dialog (D-1) |
| 7.15 Copy deck                | The phase 4 copy table below; keys of NG-1 parts are added with their phase                               |
| 7.16 Motion, 7.17 Keyboard    | All of it, for the built parts                                                                            |
| 7.18 `design.md`              | §5 icons `workflow`, `repeat`, `hand`; §6 Automations takeover, Button 24 and 28, footer pill; §8 words   |

#### Delivery shape

Like phase 3, the slices merge into an integration branch, `feat/automations-phase-4`, stacked on
`feat/automations-phase-3-main` (PR #502), and reach `main` as one pull request. S-4 to S-7 build the new
screen under test only: `TakeoverHost.vue` keeps mounting `SchedulerView` until S-8 swaps it, so no
state of the branch loses the ability to edit an automation. Every slice that touches `src/` adds its
`CHANGELOG.md` bullet. S-4 to S-7 add new top-level components that no one can open yet; their PRs into
the integration branch carry the `no-user-docs` label with that reason, and S-8 writes the user docs for
the screen as it ships.

#### Mockup and measurements (slice 0)

The mockup's `overview:default` was drawn By subject before D-7 made By project the default; it also
draws what D-1, D-2 and NG-2 removed for this phase (the New menu, three first-use cards, four trigger
groups), and the script that measured it (`_build/verify.mjs`) was not kept (PRD §16). Before any Vue
work, S-0:

- Redraws `overview:default` By project. The By subject drawing becomes `overview:by-subject` (rows
  M-064..M-078 move to it). The existing `overview:by-project` state is retired: its rows M-098..M-100
  move to `overview:default`.
- Adds the phase 4 states, drawn as phase 4 ships: `overview:p4` (Needs you and Automations only),
  `overview:p4-empty` (one first-use card), `overview:p4-quiet`, `overview:p4-search`,
  `overview:p4-new-automation` (New opens the dialog), `automation:p4-edit-trigger` (Time group only) and
  `automation:p4-edit-more`. The full drawings stay for phases 6 to 8.
- Gives every Appendix A row a phase, and moves every phase 4 row's `at` to a state the phase 4 app can
  reach. A row that measures a part phase 4 builds is phase 4: its `at` is rewritten from
  `overview:default`, `empty`, `quiet`, `search` and `new-automation` to the matching `overview:p4*`
  state, and from `automation:edit-trigger` and `edit-more` to `automation:p4-edit-*`; its expected value
  is re-baselined where the `p4` drawing differs (M-016, M-017, M-021, M-090, M-108, M-117, M-170, M-171,
  M-173). The other `automation:*` states, `footer-pill:*` and `overview:after-update` /
  `after-update-review` (the watchdogs row and its dialog) are drawn as phase 4 ships and keep their `at`.
  Rows on worker, bot, idea, menu, `new-worker`, `new-bot` and `finished` parts are phases 6 to 8 and stay
  on the full drawings, which then hold no phase 4 row.
- Rebuilds the checker as `scripts/design/verify-automations.mjs`: it reads Appendix A from the PRD,
  opens each `screen:state@width` of the mockup in Electron's own Chromium (the same `_electron` launch the
  CI e2e job uses, so no `playwright install`), and compares within 1 px; tokens resolve through
  `themes.css`.
- Adds `docs/design/automations/app-map.json`: each mockup selector → the app's
  `[data-dsqa-part=…]` selector, and each `screen:state` that a phase 4 row names (the `p4` states,
  the other `automation:*` states, `footer-pill:*`, `overview:after-update*`) → the fixture store and the
  navigation that reach it in the app. `--app` runs the phase 4 rows against a built app and prints how many rows of
  later phases it skipped.

#### Useful runs (main)

Automation runs get one appended instruction, through `headlessFlag.appendSystemPrompt`
(`--append-system-prompt`, `claude-headless.ts`): end with a line `result: nothing` or
`result: <one sentence>`. It never uses `--system-prompt`, so Claude Code's default prompt is kept, and
an automation's own `systemPrompt` (which replaces the default) still applies, with the instruction
appended after it. `tickArgv` takes it as an option that only the automation engine passes; Cleanup's
`opinionArgv` (`gc/opinion-core.ts`) does not, so its runs are unchanged.

`runFromResult` (`scheduler-shell.ts`) parses the last `result:` line from the raw `doc.result` before
`capResult` cuts it, sets `Run.useful` (in `src/main/automations/types.ts`, never set so far) and
`Run.summary` (the sentence), and stores and notifies the result with that line removed, so
`runNotificationText` and _Carry the last result_ read what they read today. Every run started with the
instruction carries `asked: true`. A run that was asked but has no line counts as useful when it ended
`ok` with a non-empty result (D-3). A run from before the update (no `asked`) is **unknown**: neither
useful nor nothing. Skipped runs (condition, queue drop, missed) are never useful.

_Tells you: When it finds something_ (`notifyOn: 'found'`) is offered by today's form and the MCP verbs
but resolves to `silent` (`resolveNotifyOn`, `scheduler-core.ts`). Phase 4 makes it real:
`NOTIFY_ON_VALUES` gains `found`, and `shouldNotifyRun` notifies on `found` for a useful run and for a
failure, a superset of `failure` as `every` is (PRD §5.1 ladder): choosing to hear more never silences
what the default announces.

These change what a session's automation means (`notifyOn: 'found'`, the appended instruction, the
stored result without its `result:` line), so S-2 updates `docs/harnu-features.md` with its marker bumped
and the marker-pin tests, and `docs/user/agent-control.md`.

**Day counts.** Run files keep only the last 200 records per automation, across its projects
(`RUN_RETENTION`, `scheduler-store.ts`), which a frequent automation fills in hours, so the counts cannot be
rebuilt from them. `src/main/automations/day-counts.ts` keeps, per automation and project, 14 local days
of `{ useful, nothing, failed, skipped, unknown }` and `lastUsefulAt`, in `<userData>/automation-days.json`
(written through the existing queued atomic writer, at most once a minute and at quit). It is rebuilt
from run files only when the file is missing; a file that is present but unreadable is moved aside as
`automation-days.json.corrupt` and rebuilt the same way. On update day every old run is `unknown`, so the
bars start honest: a day with only unknown runs draws the 2 px grey mark of a day with nothing, the right
slot shows nothing until the first useful run, and "{n} useful runs this week" counts only known runs. No
`partial` flag is shown.

`automations:list` gains per automation `days` (14 values of each kind, summed across projects, today
last), `lastUsefulAt`, `usefulThisWeek`, and per project `usefulThisWeek`. The renderer never reads a
run file to draw the main screen (R-13). The detail's _What it did_ reads run files, so it shows what the
last 200 runs cover. Its daily quiet line counts `nothing` plus condition `skipped`, as PRD §5.1 step 4
counts a failed condition toward the day's "found nothing", with the copy "Checked {n} times, found
nothing new." Deleting an automation removes its entry; **Choose folder** moves a project's counts to the
picked folder (summed with any it already has); **Remove it here** drops them. S-2 updates PRD §8.2 (the
new file) and §8.7 (the counts persist).

#### Needs you (main)

`src/main/automations/needs-core.ts` is pure: from the automations, their per-project state and the
watchdog review state, it returns the rows. A row has `id` (stable, from its cause: `signin:<service>`,
`failures:<automationId>`, `folder-gone:<folder>`, `watchdogs`), `tone` (`red` for sign-in and failures,
`amber` for folder-gone and watchdogs), `since`, `subjects` (the automations and projects it stops) and
`actions`. One problem is one row: a sign-in pauses every automation of that service in one row ("{n}
automations are paused" when more than one); three projects of one automation paused by failures are one
row; one missing folder shared by 3 automations is one row.

| Cause                      | Row (copy key)                     | Buttons                            | Clears when                       |
| -------------------------- | ---------------------------------- | ---------------------------------- | --------------------------------- |
| Sign-in expired            | `automations.needs.signIn`         | Open · **Copy command**            | Phase 1's free check sees sign-in |
| Paused after 3 failures    | `automations.needs.failures`       | Open · **Try again**               | Try again, or the automation off  |
| Project folder not found   | `automations.needs.folderGone`     | Remove it here · **Choose folder** | Either action, or the folder back |
| Old watchdogs after update | `automations.update.row` (phase 2) | Keep them · **Review**             | Phase 2's offer is answered       |

**Try again** is today's try-again on every paused project of that automation. **Choose folder** takes
the picked folder in the payload and, in every automation the row names, replaces the missing folder with
it; an automation that already has the picked folder just drops the missing one, so `folders` and
`perFolder` never hold a duplicate. **Remove it here** removes the missing folder from every automation
the row names; an automation for which it is the last folder is left as is and the row says to delete
it. **Review** opens the existing `WatchdogReviewDialog.vue` (already on `ui/Dialog`), which
`AutomationsView.vue` mounts from S-5 on (today only `SchedulerView.vue` does), so the Your move card's
Review, which opens the view with `watchdogReviewRequested`, keeps working after the swap. The watchdog
offer's state and its Keep and Remove handlers live in `scheduler-ipc.ts`, which tells `needs-core` when
the offer is answered so `automations:needsChanged` fires.

The automation detail's strip (R-7) shows the same cause as its row and calls `automations:needsAct`
with that row id and the row's solving action; for an automation that is only Off, its button is
**Turn on** (`automations:setEnabled`).

**Your move.** `CardSource` (`your-move/core.ts`) gains `automations`.
`src/main/your-move/source-automations.ts` files one card per sign-in, failures and folder-gone row, with
`sourceKey` = the row id plus its `since`, so a new occurrence of a cause is a new card. Its `folder` is a
label (the first affected project, alphabetically, whose folder has Your move on; no card is filed when
every affected folder has it off; `sessionId` is empty), so `hygiene.ts` skips the `automations` source
the way it skips `watchdogs`, and `expireStale` skips it the way it skips `mission`. Because the folder is
only a label, `remove_folder`'s `OPEN_CARDS` refusal (`mcp/tool-handlers.ts`) ignores `automations` cards;
removing a folder a folder-gone row names does what **Remove it here** does.
The card's action does what the row's solving button does (Copy command, Try again, Choose folder). A
card closes `source-resolved` when its row leaves. When the operator closes a card while the cause stands
(`already-handled`, `not-for-me`), the row stays on the screen and the card is not filed again for that
occurrence. The watchdogs row reads phase 2's offer and keeps phase 2's own `watchdogs` card unchanged
(filed once, its `askKey`). In Observe mode cards go to the debug list like any source; with Your move
off none is filed. The section is the same in every mode.

The Activity notices phase 1 sends on a pause stay: a notice is what reaches an operator who is not
looking at the takeover, and the row is what is left to do.

#### Window to main

New request channels: `automations:needs` (the rows), `automations:needsAct` (`{ rowId, action,
folder? }`), and `automations:projectRuns` (`folder, sinceDays`: the runs of every automation in that
project, for the project detail, one call per open). `automations:runs(id)` is unchanged. A new push,
`automations:needsChanged`, carries the rows whenever they change (an automation, a sign-in check, the
watchdog offer); `automations:changed` also fires once at local midnight so the bars move to the new
day. Both at most one every 250 ms.

Removed with the old screen (R-12): `scheduler:list`, `:save`, `:setPinned`, `:delete`, `:runNow`,
`:tryAgain`, `:stop`, `:runs`, `scheduler:changed` (in `scheduler-shell.ts`) and their preload functions.
`scheduler:watchdogs:*` stay (NG-5). Pins (T590) go with the old screen (D-4); the stored flag is left
unread.

#### Screen

The files of PRD §8.6 for the parts built here:

| File                                             | Content                                                                          |
| ------------------------------------------------ | -------------------------------------------------------------------------------- |
| `AutomationsView.vue`                            | The takeover: header, sections, caption, search, states, width steps, detail nav |
| `AutomationsNeedsYou.vue`                        | The Needs you card                                                               |
| `AutomationGroup.vue`, `AutomationRow.vue`       | A By project or By subject card, and its rows                                    |
| `AutomationDetail.vue`, `AutomationsProject.vue` | The two detail screens, inside the takeover's own state (`{ view, id }`)         |
| `AutomationDialog.vue`, `TriggerPicker.vue`      | The dialog and its trigger list, on `ui/Dialog`                                  |
| `ui/DayBars.vue`                                 | The 14-day bars, two sizes (68 × 16, 109 × 32), one image with a label           |
| `stores/automations.ts`                          | Replaces `stores/scheduler.ts`: list, needs, view choice, search, nav, running   |
| `lib/automations-view.ts`                        | Pure: sections, grouping, ordering, summary, right slot, search, sentences       |
| `lib/automation-form.ts`                         | Pure: the dialog's draft, validation, the runs-a-week estimate                   |

`SchedulerPromptField.vue` and `scheduler-mentions.ts` are kept and used by the dialog. The form logic of
`SchedulerWorkerDetail.vue` that phase 3 wrote (day toggles, times, project chips, _If missed_, hours)
moves into `AutomationDialog.vue` and `automation-form.ts`; S-8 then deletes it with `SchedulerView.vue`,
`SchedulerWorkerRow.vue`, `SchedulerFolderGroup.vue`, `SchedulerListFilters.vue`, `SchedulerUpNext.vue`,
`scheduler-list.ts`, `scheduler-format.ts` (what the new screen needs moves to `automations-view.ts`).

S-8's tests split in two. **Deleted** (they test only the old UI): `scheduler-list`, `-format`, `-pin*`,
`-renderer-store`, `-takeover-shell`, `-worker-detail-*`, `-paused-view`, `-run-detail`, `-folder-list` and
the other `tests/scheduler-*.test.ts` that import a removed component, plus
`tests/e2e/ci/scheduler-row-hover.spec.ts`. **Ported to `automations:*`** (they test code that stays):
`scheduler-argv`, `scheduler-core`, `scheduler-run-outcome`, `scheduler-store-load-guard`,
`scheduler-network-migration`, `scheduler-prompt-field`, `scheduler-mentions`, `tests/scheduler/**` (the
watchdog review and its dialog), `tests/automations/engine-core.test.ts`, `migrate.test.ts`,
`store.test.ts`, and `tests/markdown-prose-css.test.ts` (it reads `AutomationDetail.vue` instead).
`tests/e2e/ci/scheduler-result-css.spec.ts` becomes `automations-result-css.spec.ts` against the
detail's open run row. S-2's new AC-5 cases use the main-side functions directly, so they do not depend
on the channels S-8 removes.

_The rule_ sentences and "{when}" come from one pure function, `describeAutomation`, shared by the row,
the detail and the dialog's live preview, so the three never disagree.

The read-only state (R-2): a strip under the header with phase 3's read-only message; New, Edit, Run now,
the switch, delete, the dialog's save and every Needs-you action are disabled with that message as their
tooltip.

The detail screen's back crumb returns the scroll position and the focus to the card that opened it
(PRD §7.17). Esc closes one layer in the order of PRD §7.17.

#### Phase 4 copy

PRD §7.15 is the source, except where it describes phase 5's world. S-1 adds these to both locale files
and updates PRD §7.15 to match:

| Key                                                                              | English (phase 4)                                                                                                                                                                | Replaces in §7.15                                                                                                              |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `automations.detail.quiet`                                                       | Checked {n} times, found nothing new.                                                                                                                                            | "Checked GitHub {n} times… No Claude used."                                                                                    |
| `automations.caption`                                                            | Runs on the clock. Events come later.                                                                                                                                            | "Listening to GitHub, sessions, missions…"                                                                                     |
| `automations.detail.offSince`                                                    | Off since {date}. It does not run.                                                                                                                                               | "…It is not watching GitHub."                                                                                                  |
| `automations.needs.signIn`, `.signInMany`                                        | {service} sign-in expired, so {name} is paused · {service} sign-in expired, so {n} automations are paused                                                                        | GitHub only, one `{name}`                                                                                                      |
| `automations.needs.failures`, `.failuresMany`                                    | {name} failed 3 times in {project} · {name} failed 3 times in {n} projects                                                                                                       | new (PRD §5.4 row)                                                                                                             |
| `automations.needs.folderGone`, `.folderGoneLast`                                | {project} was not found · {project} was not found, and it is the only project of {name}. Delete {name} or choose a folder.                                                       | new (PRD §10)                                                                                                                  |
| `automations.needs.open`, `.tryAgain`, `.chooseFolder`, `.removeHere`, `.review` | Open · Try again · Choose folder · Remove it here · Review                                                                                                                       | new (PRD §5.4 buttons)                                                                                                         |
| `automations.summary.running`, `.needYou`                                        | {n} running · {n} need you (each alone)                                                                                                                                          | §7.4 "{n} working": phase 4 has no workers; PRD §7.3 says Running for an automation. Phase 6 brings "working" back for workers |
| `automations.bars.label`                                                         | Last 14 days: {n} useful runs, {f} failures                                                                                                                                      | §7.17                                                                                                                          |
| `automations.detail.inProjects`, `.stop`, `project.happened`                     | In {n} projects · Stop · What happened here                                                                                                                                      | new (§7.11, §7.13)                                                                                                             |
| `automations.delete.*`                                                           | Delete {name}? · It stops now and never runs again. Its run history and day counts are deleted. Its projects, their files and any session it started are kept. · Cancel · Delete | new (§7.14)                                                                                                                    |
| `automations.readOnly`                                                           | (phase 3's read-only message, moved)                                                                                                                                             | —                                                                                                                              |

The watchdogs row keeps `automations.update.row`, which phase 2 cards store as `askKey`.

#### Rename

Visible copy only (R-1, NG-5): the takeover, the view tab title (`stores/ui.ts`), the footer pill and its
tooltip, the keybinding's label (`view.scheduler` keeps its id), Settings strings, the strip and Explorer
menu labels that open the view, empty states that mention it, and the strings main builds: notice titles
(`Scheduler: {name}`, "Scheduler: network access is now opt-in", the steward notice in
`scheduler-shell.ts`) and the operator confirm texts of the worker and automation verbs (`mcp/server.ts`).
`docs/user/automations.md` replaces `docs/user/scheduler.md`, which keeps one redirect line and its old
section anchors as short pointers; the docs page has the two-line note for people who knew the old
"worker" (PRD §5.8). Every `docs/user/*.md` that says "Scheduler" or links into `scheduler.md` is updated.
Bundled skills and `docs/harnu-features.md` say "Automations" where they name the screen, with the marker
bumped and the five marker-pin tests updated.

## Slices

### S-0 · The mockup's phase 4 drawing and its checker

- depends-on: —
- substrate: worktree
- files-may-touch: `docs/design/automations/index.html`, `docs/design/automations/screens/overview.html`, `docs/design/automations/screens/automation.html`, `docs/design/automations/screens/footer-pill.html`, `docs/design/automations/mockup.json`, `docs/design/automations/mockup.css`, `docs/design/automations/mockup.js`, `docs/design/automations/app-map.json`, `docs/prds/automations.md`, `scripts/design/verify-automations.mjs`, `scripts/design/verify-automations-core.mjs`, `tests/design/verify-automations-core.test.ts`
- produces: mockup-p4, measurements-checker, app-map
- consumes: —
- gated-by: —
- acs: AC-1, AC-2

### S-1 · `design.md` and the copy

- depends-on: S-0
- substrate: worktree
- files-may-touch: `design.md`, `docs/prds/automations.md`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `src/renderer/src/styles/themes.css`, `src/renderer/src/components/ui/Button.vue`, `tests/i18n-automations-copy.test.ts`, `CHANGELOG.md`
- produces: design-contract, copy-deck
- consumes: mockup-p4
- gated-by: D-1, D-2
- acs: AC-3

### S-2 · Useful runs, _When it finds something_, and day counts

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/scheduler-core.ts`, `src/main/scheduler-shell.ts`, `src/main/scheduler-store.ts`, `src/main/claude-headless.ts`, `src/main/gc/opinion-core.ts`, `src/main/automations/types.ts`, `src/main/automations/day-counts.ts`, `src/main/automations/ipc.ts`, `src/preload/index.ts`, `tests/automations/day-counts.test.ts`, `tests/scheduler-run-outcome.test.ts`, `tests/scheduler-argv.test.ts`, `tests/gc-opinion-core.test.ts`, `tests/automations/ipc.test.ts`, `tests/scheduler-core.test.ts`, `docs/prds/automations.md`, `docs/harnu-features.md`, `docs/user/agent-control.md`, `tests/gc-shelve-docs.test.ts`, `tests/harnu-features-prefs.test.ts`, `tests/containers-autopilot-actor.test.ts`, `tests/capacity-watcher-docs.test.ts`, `tests/park-docs.test.ts`, `CHANGELOG.md`, `docs/user/scheduler.md`
- produces: useful-runs, day-counts, notify-found
- consumes: existing:automations-store, existing:automations-ipc, existing:atomic-write
- gated-by: D-3
- acs: AC-4, AC-5, AC-6

### S-3 · Needs you, in main and in Your move

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/automations/needs-core.ts`, `src/main/automations/ipc.ts`, `src/main/your-move/core.ts`, `src/main/your-move/hygiene.ts`, `src/main/your-move/source-automations.ts`, `src/main/your-move/ipc.ts`, `src/main/scheduler-shell.ts`, `src/main/scheduler-ipc.ts`, `src/main/mcp/tool-handlers.ts`, `tests/your-move/verb.test.ts`, `docs/harnu-features.md`, `docs/user/agent-control.md`, `tests/gc-shelve-docs.test.ts`, `tests/harnu-features-prefs.test.ts`, `tests/containers-autopilot-actor.test.ts`, `tests/capacity-watcher-docs.test.ts`, `tests/park-docs.test.ts`, `src/main/index.ts`, `src/preload/index.ts`, `tests/automations/needs-core.test.ts`, `tests/your-move/source-automations.test.ts`, `tests/your-move/queue-hygiene.test.ts`, `tests/your-move/core.test.ts`, `CHANGELOG.md`, `docs/user/settings.md`
- produces: needs-rows, needs-ipc, your-move-automations
- consumes: existing:automations-store, existing:watchdog-review, existing:your-move-reconcile
- gated-by: —
- acs: AC-7, AC-8

### S-4 · The takeover and the Automations section

- depends-on: S-1, S-2
- substrate: worktree
- files-may-touch: `src/renderer/src/components/AutomationsView.vue`, `src/renderer/src/components/AutomationGroup.vue`, `src/renderer/src/components/AutomationRow.vue`, `src/renderer/src/components/ui/DayBars.vue`, `src/renderer/src/stores/automations.ts`, `src/renderer/src/lib/automations-view.ts`, `tests/automations/automations-view.test.ts`, `tests/automations/automations-store.test.ts`, `tests/automations/day-bars.test.ts`, `tests/perf/automations-open.perf.ts`, `CHANGELOG.md`
- produces: automations-takeover, automations-store-renderer, describe-automation
- consumes: design-contract, copy-deck, day-counts, app-map
- gated-by: D-2
- acs: AC-9, AC-10, AC-11, AC-12

### S-5 · Needs you on screen, and the footer pill

- depends-on: S-3, S-4
- substrate: worktree
- files-may-touch: `src/renderer/src/components/AutomationsNeedsYou.vue`, `src/renderer/src/components/AutomationsView.vue`, `src/renderer/src/components/StatusFooter.vue`, `src/renderer/src/components/WatchdogReviewDialog.vue`, `src/renderer/src/components/YourMoveCard.vue`, `tests/your-move/card.test.ts`, `src/renderer/src/lib/your-move-view.ts`, `src/renderer/src/stores/automations.ts`, `tests/automations/needs-you.test.ts`, `tests/status-footer-automations-pill.test.ts`, `tests/status-footer-*.test.ts`, `tests/footer-*.test.ts`, `tests/helpers/*.ts`, `CHANGELOG.md`
- produces: needs-you-section, footer-pill
- consumes: needs-ipc, automations-takeover
- gated-by: —
- acs: AC-13, AC-14

### S-6 · The automation and project details

- depends-on: S-4
- substrate: worktree
- files-may-touch: `src/renderer/src/components/AutomationDetail.vue`, `src/renderer/src/components/AutomationsProject.vue`, `src/renderer/src/components/AutomationsView.vue`, `src/renderer/src/stores/automations.ts`, `src/renderer/src/lib/automations-view.ts`, `src/main/automations/ipc.ts`, `src/preload/index.ts`, `tests/automations/automation-detail.test.ts`, `tests/automations/automations-project.test.ts`, `tests/automations/ipc.test.ts`, `CHANGELOG.md`
- produces: automation-detail, project-detail
- consumes: automations-takeover, describe-automation, useful-runs
- gated-by: —
- acs: AC-15, AC-16

### S-7 · The automation dialog

- depends-on: S-4
- substrate: worktree
- files-may-touch: `src/renderer/src/components/AutomationDialog.vue`, `src/renderer/src/components/TriggerPicker.vue`, `src/renderer/src/components/SchedulerPromptField.vue`, `src/renderer/src/lib/automation-form.ts`, `src/renderer/src/stores/automations.ts`, `tests/automations/automation-dialog.test.ts`, `tests/automations/automation-form.test.ts`, `tests/dialog-surfaces.characterization.test.ts`, `tests/dialog-surfaces/*.ts`, `CHANGELOG.md`
- produces: automation-dialog
- consumes: automations-takeover, describe-automation
- gated-by: D-1
- acs: AC-17, AC-18

### S-8 · The swap, the name, and the measured screen

- depends-on: S-5, S-6, S-7
- substrate: worktree
- files-may-touch: `src/renderer/src/components/TakeoverHost.vue`, `src/renderer/src/components/Scheduler*.vue`, `src/renderer/src/components/scheduler-list.ts`, `src/renderer/src/components/scheduler-format.ts`, `src/renderer/src/stores/scheduler.ts`, `src/renderer/src/stores/ui.ts`, `src/renderer/src/lib/strip-menus.ts`, `src/renderer/src/lib/folder-hue.ts`, `src/main/scheduler-shell.ts`, `src/main/scheduler-ipc.ts`, `src/main/mcp/server.ts`, `src/preload/index.ts`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `resources/skills/**`, `docs/user/*.md`, `docs/harnu-features.md`, `CLAUDE.md`, `CHANGELOG.md`, `tests/scheduler*.test.ts`, `tests/scheduler/**`, `tests/automations/engine-core.test.ts`, `tests/automations/migrate.test.ts`, `tests/automations/store.test.ts`, `tests/markdown-prose-css.test.ts`, `tests/folder-hue.test.ts`, `tests/mission-old-surfaces-removed.test.ts`, `tests/gc-shelve-docs.test.ts`, `tests/harnu-features-prefs.test.ts`, `tests/containers-autopilot-actor.test.ts`, `tests/capacity-watcher-docs.test.ts`, `tests/park-docs.test.ts`, `tests/e2e/ci/scheduler-*.spec.ts`, `tests/e2e/ci/automations-result-css.spec.ts`, `tests/e2e/ci/automations-keyboard.spec.ts`, `tests/e2e/ci/fixtures/**`, `tests/no-scheduler-copy.test.ts`
- produces: rename, old-screen-removed
- consumes: needs-you-section, footer-pill, automation-detail, project-detail, automation-dialog, measurements-checker
- gated-by: —
- acs: AC-19, AC-20, AC-21, AC-22, AC-23, AC-24

## Acceptance criteria

| id    | statement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | proof                                                                                                                 | refines/inherits | covers     |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ---------------- | ---------- |
| AC-1  | The checker's comparison core passes a measured value within 1 px and the token it names, and fails one 2 px off or of another token; run against the mockup, every Appendix A row passes at 1232, 880 and 640.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | test:tests/design/verify-automations-core.test.ts::compare; script:node scripts/design/verify-automations.mjs         | —                | R-11       |
| AC-2  | `overview:default` draws By project per PRD §7.8; By subject is `overview:by-subject`; `overview:by-project` is gone and its rows measure `default`; the `p4` states draw what D-1, D-2 and NG-2 decided; every Appendix A row names its phase; no phase 4 row names `overview:default`, `empty`, `quiet`, `search`, `new-automation`, `automation:edit-trigger` or `edit-more`; every state a phase 4 row names has an `app-map.json` entry; `--app` skips the rows of later phases and prints how many.                                                                                                                                                                                                          | test:tests/design/verify-automations-core.test.ts::phases                                                             | PRD D-7          | R-5, R-11  |
| AC-3  | `design.md` has the §7.18 changes this phase builds before any Vue file uses them, with no new colour token; every key of the phase 4 copy and every §7.15 key a built part draws exists in `en.json` and `pt-BR.json`; PRD §7.15 matches the phase 4 copy.                                                                                                                                                                                                                                                                                                                                                                                                                                                        | test:tests/i18n-automations-copy.test.ts::copy deck                                                                   | PRD AC-13        | R-10, R-11 |
| AC-4  | An automation run's argv carries `--append-system-prompt` with the `result:` instruction and never `--system-prompt` unless the automation sets one, in which case both are present; `opinionArgv` carries neither.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | test:tests/scheduler-argv.test.ts::result line; test:tests/gc-opinion-core.test.ts::argv                              | —                | R-6, NG-6  |
| AC-5  | A run ending `result: nothing` is not useful; `result: Fixed the lint` is useful with that summary, also when the result is longer than 4000 characters; the stored and notified result has no `result:` line; an asked run with no line is useful exactly when it ended `ok` with a non-empty result; a run with no `asked` is unknown; a skipped run is never useful; `notifyOn: 'found'` notifies a useful run and a failure, and nothing else.                                                                                                                                                                                                                                                                 | test:tests/scheduler-run-outcome.test.ts::useful                                                                      | —                | R-6        |
| AC-6  | Day counts survive a restart unchanged; with `automation-days.json` missing they are rebuilt from run files, and a present but unreadable file is moved aside and rebuilt; runs from before the update count as unknown, so a day of only old runs is a grey mark and not useful; deleting an automation removes its counts, Choose folder moves a project's counts and Remove it here drops them; a 5-minute automation in 3 projects keeps 14 days of counts after its run file has rolled over; `automations:list` returns `days`, `lastUsefulAt` and `usefulThisWeek` and reads no run file after boot; the day rolls over at local midnight with one push.                                                    | test:tests/automations/day-counts.test.ts::persist and rebuild                                                        | —                | R-6, R-13  |
| AC-7  | `needsRows` gives one row for a sign-in that pauses 5 automations, one row for one automation paused by failures in 3 projects, one row for a folder missing from 3 automations, and the watchdogs row while phase 2's offer is open; red before amber, then oldest first; a row is gone when its cause is; Choose folder replaces the folder in every named automation without a duplicate; Remove it here leaves an automation whose last folder it is.                                                                                                                                                                                                                                                          | test:tests/automations/needs-core.test.ts::rows and actions                                                           | —                | R-3        |
| AC-8  | A sign-in, failures or folder-gone row files one `automations` card per occurrence; hygiene and expiry never close it; it closes `source-resolved` when the row leaves; `needsAct` for Try again and Choose folder clears the cause, and Copy command leaves the card until the free check sees the sign-in; `remove_folder` on a folder only an `automations` card names is not refused `OPEN_CARDS` and removes it from the automations; no card is filed when every affected folder has Your move off; a card the operator closes is not filed again while the same occurrence stands, and the row stays; phase 2's watchdogs card is untouched; with Your move off no card is filed and the rows are the same. | test:tests/your-move/source-automations.test.ts::sync                                                                 | —                | R-4        |
| AC-9  | The main screen shows Needs you (when it has rows) then Automations, with no header for Workers, Bots or Ideas and no gap; the summary reads "{n} running · {m} need you", leaves a zero part out and says "All quiet" when both are zero; with a read-only store the strip shows and every write control is disabled.                                                                                                                                                                                                                                                                                                                                                                                             | test:tests/automations/automations-view.test.ts::sections                                                             | —                | R-2, R-10  |
| AC-10 | By project is the default, lists projects alphabetically, shows an automation in 4 projects in 4 cards; By subject groups by subject with its colour and icon; the choice survives a restart; the right slot shows time since the last useful run, or Running, Paused, Off; off rows sit last at 55%; a long name is one line with the full name in its tooltip.                                                                                                                                                                                                                                                                                                                                                   | test:tests/automations/automations-view.test.ts::grouping                                                             | PRD D-7          | R-5        |
| AC-11 | Search filters 80 ms after the last key over name, project, prompt; no hits shows the dashed line and **Clear**; Esc clears the text first, then closes; `empty` shows the one first-use card with no search and no caption; opening reads no run file.                                                                                                                                                                                                                                                                                                                                                                                                                                                            | test:tests/automations/automations-store.test.ts::search and open                                                     | —                | R-10, R-13 |
| AC-12 | Opening the takeover with 50 automations takes under 50 ms.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | test:tests/perf/automations-open.perf.ts::open (npm run test:perf)                                                    | —                | R-13       |
| AC-13 | Needs you shows at most 4 rows then "Show {n} more", no row has a dismiss, the solving button is last and `soft`, each button does what §Needs you says, **Review** mounts the watchdog dialog in the new view, an `automations` Your move card shows the row's solving action instead of the session exits, and a new row is announced once in a polite live region.                                                                                                                                                                                                                                                                                                                                              | test:tests/automations/needs-you.test.ts::rows and actions                                                            | —                | R-3, R-10  |
| AC-14 | The footer pill reads "Automations" when quiet, "{n} running" with the green dot, "{n} need you" with the amber dot (which wins), and toggles the takeover.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | test:tests/status-footer-automations-pill.test.ts::pill                                                               | —                | R-1, R-10  |
| AC-15 | The automation detail shows the strip only when paused or off, its button calls `needsAct` with the row's action (or `setEnabled` for **Turn on**), the useful runs one per row and one "nothing new" line per day, one open row at a time, the running run first with **Stop**, _The rule_ in the same sentences as the row and the dialog, and _In {n} projects_ with Paused in red.                                                                                                                                                                                                                                                                                                                             | test:tests/automations/automation-detail.test.ts::detail                                                              | —                | R-7        |
| AC-16 | The project detail lists its automations and 7 days of their runs from one `automations:projectRuns` call; **New here** opens the dialog with the project filled in; back returns the scroll position and focus to the card that opened the detail.                                                                                                                                                                                                                                                                                                                                                                                                                                                                | test:tests/automations/automations-project.test.ts::project                                                           | —                | R-8, R-10  |
| AC-17 | The dialog round-trips every phase 3 field and the subject, refuses to save with the reason under the field for no name, no trigger, no prompt or no project, shows "Make changes" in red with its red note, shows the runs-a-week estimate for interval and times triggers, and its trigger list shows the Time group only.                                                                                                                                                                                                                                                                                                                                                                                       | test:tests/automations/automation-dialog.test.ts::form                                                                | —                | R-9        |
| AC-18 | Delete opens the `md` confirmation with focus on Cancel, says what stops and what is kept, and stops a running run on confirm.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | test:tests/automations/automation-dialog.test.ts::delete                                                              | —                | R-9        |
| AC-19 | Every Appendix A row of phase 4 holds in the built app at 1232, 880 and 640, within 1 px.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | script:npm run build:unpack && node scripts/design/verify-automations.mjs --app                                       | PRD AC-12        | R-2, R-11  |
| AC-20 | In the built app with a fixture store, the whole screen works with the keyboard only as in PRD §7.17, and no element's box changes when the pointer enters a card, row or button.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | test:tests/e2e/ci/automations-keyboard.spec.ts::keyboard and hover                                                    | PRD AC-15, AC-16 | R-10       |
| AC-21 | No string the renderer shows from `en.json`, no notice title main builds, and no operator confirm text of the worker and automation verbs says "Scheduler", outside an allowlist of internal keys; the removed `scheduler:*` channels are gone from main and preload; `TakeoverHost` mounts `AutomationsView` for view id `scheduler`.                                                                                                                                                                                                                                                                                                                                                                             | test:tests/no-scheduler-copy.test.ts::copy and channels                                                               | —                | R-1, R-12  |
| AC-22 | `docs/user/automations.md` exists, `scheduler.md` is a redirect that keeps its old anchors, and no `docs/user/*.md` link points at a removed anchor.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | test:tests/no-scheduler-copy.test.ts::docs links                                                                      | —                | R-1        |
| AC-23 | `CHANGELOG.md`, `docs/user/automations.md` and `docs/harnu-features.md` (marker bumped) describe the new screen and the name; the CI gates pass.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | script:node scripts/ci/changelog-gate.mjs && node scripts/ci/user-docs-gate.mjs && node scripts/ci/awareness-gate.mjs | —                | R-1        |
| AC-24 | In a 5-second look at the takeover with Needs-you rows, three people who had not seen it name what needs them; with no rows, they say "nothing".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | manual:operator runs the look test with three people and records the answers in the step's Log                        | PRD AC-14        | R-3, G-1   |

## Open decisions

| id  | question                                                                                                                    | options                                                                                                                                                                                 | default | status                   |
| --- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------ |
| D-1 | With only automations creatable, the New menu would have one item (PRD §7.14 draws three). What does **New** do in phase 4? | (a) opens the automation dialog directly; the menu arrives with the second kind in phase 6; (b) the menu with one item; (c) the menu with worker and bot shown disabled, "Coming later" | (a)     | resolved (a), 2026-12-09 |
| D-2 | `empty` draws three first-use cards (automation, worker, bot). What does phase 4 show?                                      | (a) one centred card, automation, max width 860 kept; (b) three cards, two disabled                                                                                                     | (a)     | resolved (a), 2026-12-09 |
| D-3 | A run whose prompt ignores the `result:` line: useful or not (R-6)?                                                         | (a) useful when it ended `ok` with a non-empty result, so nothing is hidden; (b) never useful, so prompts learn the line                                                                | (a)     | resolved (a), 2026-12-09 |
| D-4 | Pins (T590) live on the old screen. Phase 4's screen has no place for them.                                                 | (a) drop them with the old screen, keeping the stored flag unread; (b) keep pinned automations first in their card                                                                      | (a)     | resolved (a), 2026-12-09 |

## Amendments · Deviations

| date       | kind      | what changed                                                                                                                                                                                                                                                                 | by       |
| ---------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 2026-12-08 | decision  | Phase 4 builds only the parts that can be filled; Workers, Bots and Ideas sections, their details and dialogs wait for phases 6, 8 and 7 (cards T22, T24, T23), and leave no gap. This overrides PRD §7.4's "except Workers".                                                | operator |
| 2026-12-08 | decision  | Needs you in phase 4 has the sign-in, failures and old-watchdogs sources of PRD §5.4, plus the folder-not-found row phase 3 deferred (P3 amendment); each row is a Your move card.                                                                                           | operator |
| 2026-12-08 | decision  | Trigger-list groups that cannot fire before phase 5 are hidden, not disabled.                                                                                                                                                                                                | operator |
| 2026-12-08 | decision  | Slice 0 redraws the mockup's By project default (D-7) and rebuilds the Appendix A checker before any Vue work.                                                                                                                                                               | operator |
| 2026-12-08 | decision  | Phase 4 stacks on `feat/automations-phase-3-main` (PR #502).                                                                                                                                                                                                                 | operator |
| 2026-12-08 | amendment | PRD §5.1 defines a useful run by its `result:` line, but no phase built it; phase 4 adds it (S-2), since the bars, the right slot and the detail depend on it.                                                                                                               | leader   |
| 2026-12-09 | review    | A cold review (`critics.md`) found 18 issues (2 blockers, 8 major, 8 minor); every one is answered there and fixed in this revision.                                                                                                                                         | leader   |
| 2026-12-09 | amendment | Day counts are persisted in `automation-days.json`, because 200-record run files cannot rebuild 14 days (critics 1).                                                                                                                                                         | leader   |
| 2026-12-09 | amendment | The `result:` instruction is appended with `--append-system-prompt` on automation runs only, parsed before `capResult` and stripped from the stored result; `notifyOn: 'found'` becomes real (critics 2, 7).                                                                 | leader   |
| 2026-12-09 | amendment | The mockup gains phase 4 states drawn as D-1, D-2 and NG-2 decided, and AC-19 measures those (critics 3).                                                                                                                                                                    | leader   |
| 2026-12-09 | decision  | Interval triggers take days (every day by default); the mockup draws both When modes open (steps stp-15, stp-16).                                                                                                                                                            | operator |
| 2026-12-09 | amendment | Slices merge into `feat/automations-phase-4`; S-4 to S-7 build behind the old screen and carry `no-user-docs` with that reason; S-8 swaps (critics 4, 11).                                                                                                                   | leader   |
| 2026-12-09 | amendment | Phase 2's watchdogs card is not folded into the new source; the `automations` source covers sign-in, failures and folder-gone, exempt from hygiene and expiry (critics 5).                                                                                                   | leader   |
| 2026-12-09 | amendment | PRD rows not built here are recorded as NG-7 (card T20) and NG-8; the runs-a-week estimate and long-name tooltips are built (critics 16).                                                                                                                                    | leader   |
| 2026-12-09 | review    | Round 2 of the cold review found 12 issues (5 major, 7 minor) and confirmed both round 1 blockers fixed; every one is answered in `critics.md` and fixed in this revision.                                                                                                   | leader   |
| 2026-12-09 | amendment | Runs from before the update count as unknown, not useful, so the first 14 days of bars are not inflated (critics F-21).                                                                                                                                                      | leader   |
| 2026-12-09 | amendment | `notifyOn: 'found'` notifies useful runs and failures, a superset of `failure` like `every` (critics F-24).                                                                                                                                                                  | leader   |
| 2026-12-09 | amendment | `remove_folder` no longer refuses `OPEN_CARDS` for `automations` cards, whose folder is only a label; agent-facing, documented in S-3 (critics F-26).                                                                                                                        | leader   |
| 2026-12-09 | amendment | Phase 4 summary and footer pill say "running", not "working", until phase 6 brings workers (critics F-28).                                                                                                                                                                   | leader   |
| 2026-12-09 | amendment | The operator approved the spec as written on 2026-12-09. Delivery runs as mission mnt-d10ade24 on the integration branch `feat/automations-phase-4`, stacked on `feat/automations-phase-3-gaps` (card T25, PR on #502).                                                      | leader   |
| 2026-12-09 | amendment | NG-7's PRD rows (unmigrated entries and retired stewards, PRD §8.2; a transient failure past 24 h, §5.1; the usage-limit row past 5 h, §10; Skill not found: /name, §10) are built in this delivery as an extra step after S-8, carried from card T25.                       | leader   |
| 2026-12-09 | amendment | AC-12's 50 ms is measured in the built app in S-8's app check; the jsdom guard tests/perf/automations-open.perf.ts keeps 50 ms locally and allows 75 ms on CI (CI median 54 ms after three perf passes; cloning the 1,400 Appendix A bars alone costs about 16 ms in jsdom). | operator |
| 2026-12-09 | amendment | Mockup row M-142 measures the old-watchdogs review dialog at 560 (md), as design.md section 6 says; the mockup drew 720 (lg).                                                                                                                                                | operator |
| 2026-12-31 | amendment | AC-12's jsdom guard has no ms limit now (was 50 local, 75 CI, row of 2026-12-09): it fails at 1.9 times or more a hand-drawn reference of the same rows (median of 7 rounds), as CI medians of the same code ran 44 to 86 ms by runner. The built app still measures 50 ms.  | leader   |
