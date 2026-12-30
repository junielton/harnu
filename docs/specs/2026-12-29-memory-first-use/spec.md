---
status: approved
tier: large
---

# One Memory place that needs no manual

Chapter 6 of the memory upgrade: the user's side of rows R07, R20, R21, R24 and R31 of the
comparison with ai-memory, plus one finding of our own, that the new memory is hard to find. This
spec decides where each thing shows in the app. The safe store spec
(`2026-12-29-memory-safe-store`) owns how history, restore, backup and the checks behave, and says
this spec's placement wins. The capture spec (`2026-12-29-memory-capture-gaps`) owns how sessions
get into memory.

Mockups, dark and light, invented data: `docs/design/2026-12-29-memory-first-use/`.

## Problem

Measured on this branch (pull request #708, not merged yet), from the code:

| What the user meets                                                    | Where it comes from                                                                                                |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Opening memory takes 3 actions: right-click, Folder settings, the item | `src/renderer/src/components/FolderMenu.vue:770-777`; no row in the tab strip menus (`lib/strip-menus.ts:30-38`)   |
| The consolidation switch is in another submenu, Agent access           | `FolderMenu.vue:582-593`                                                                                           |
| 5 tabs, 6 with consolidation                                           | `MemoryPane.vue:56-67`                                                                                             |
| Two tabs each have a "Waiting for you" list                            | `MemoryProposedLane.vue`, `MemoryGlobalLane.vue`                                                                   |
| A rule proposed for every project raises no notice at all              | Needs you counts only the repository's own proposals (`src/main/memory-ipc.ts:206-221`); only an open tab hears it |
| "Import older sessions" shows only on the timeline tab or with nothing | `MemoryPane.vue:338-343`                                                                                           |
| A switched-off note tells the user which menu to open, with no button  | `MemoryPane.vue:222-257`                                                                                           |
| No way to see or restore an earlier version of a page                  | comparison row R31                                                                                                 |
| Nothing says two decisions disagree or a page names a gone file        | comparison row R21                                                                                                 |
| The user page is 377 lines with no short start                         | `docs/user/project-memory.md`                                                                                      |

Request atoms:

- R-1 One Memory place that needs no manual.
- R-2 The memory is easy to find, and so is its consolidation switch.
- R-3 A person who just updated sees one line with one action on the first day (R07).
- R-4 What waits for a yes shows in one place (R20, R24).
- R-5 A contradiction or a stale page shows without a new screen (R21).
- R-6 Yesterday's version comes back with one action in the app (R31).
- R-7 Importing older sessions has a place without a new screen.
- R-8 Consolidation can be turned on where its result shows.
- R-9 Fold what can be folded: two tabs that do one job become one.
- R-10 The user page has a first read.
- R-11 Every changed state is drawn, moves nothing on hover, and leaves no dead end.

### What exists already

| Thing                                                | Verdict                                                                                                                                                                                                     |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #708, the memory upgrade (open)                      | reused: every Memory component. Slices start after it merges                                                                                                                                                |
| #673, right sidebar shell, card T4 and its spec      | untouched: that spec allows no second tenant yet, so Memory stays a tab                                                                                                                                     |
| #690, automation workers                             | untouched: shares `design.md`, `App.vue`, `en.json`; the later one rebases                                                                                                                                  |
| #528, #653 (other agent CLIs)                        | untouched: they share `design.md` only; no line added here names a CLI                                                                                                                                      |
| #81, #631, #717                                      | untouched: they also edit `docs/user/sessions.md` (#717 `approval-inbox.md` too); the later one rebases                                                                                                     |
| #240, #712                                           | untouched: text conflicts in `design.md` or `en.json` only                                                                                                                                                  |
| `2026-08-02-t192`, `t196` (index, seeding from git)  | untouched: no screen here does either                                                                                                                                                                       |
| `2026-08-02-t193` (lifecycle marks in the pane)      | untouched: the safe store spec replaces that lifecycle, and its flags are what "review" lists                                                                                                               |
| `2026-08-02-t195` (PreCompact handoff)               | superseded already, by the U2 spec                                                                                                                                                                          |
| U3 AC-25 (tab "Proposed"), U4 AC-36 (tab "global")   | reopened: each chapter added its own tab, and U3 kept "Proposed" away from repos that never consolidated. "review" is always there, since any repo can have a lesson or a finding, and it offers the switch |
| design.md "Four menus, one job each" (operator's T4) | reopened by D-2: the menus take one more row                                                                                                                                                                |

### Needed from the other specs

| token                    | from                  | what this spec places                                                                                      |
| ------------------------ | --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `existing:history-view`  | safe store (its S-4)  | `MemoryHistoryView.vue`: the list of changes, "Restore previous", the line for held pages, the empty state |
| `existing:memory-backup` | safe store (its S-5)  | the three backup buttons at the foot of that view                                                          |
| `existing:checks-line`   | safe store (its S-10) | the "n entries need a look" line and its list, each flag with "Open" and "Dismiss"                         |
| `existing:kept-row`      | capture (its S-8)     | `MemoryKeptStrip.vue`: the row for deleted sessions that are still searchable, with "Forget"               |

The spec checker does not check that an `existing:` token exists: S-5 is not dispatched until those
three safe store slices and the capture spec's S-8 are merged; the safe store ones start after S-4
here.

The capture spec takes its strings and `design.md` rules from S-1 here. Its S-8 builds the row for
deleted sessions that are still searchable (`existing:kept-row`, `MemoryKeptStrip.vue`); S-5 here
places it under "sessions", above the import strip. Its capture switch is its S-6. Its automatic
first import changes nothing here: the strip goes away once nothing waits.

## Goals

- G-1 From any session, Memory is two clicks away.
- G-2 On the first day after the update, one line and one button lead to it.
- G-3 One tab holds everything that waits for a yes or needs a look, and Needs you knows all that
  waits.
- G-4 An earlier version of a page is one button away from the pane.
- G-5 The user page opens with a first read that fits one screen.

**Non-goals:**

- NG-1 No new screen, full-area view or Settings tab (R-1).
- NG-2 Nothing here changes how sessions are imported, how checks find things, how history is stored
  or how consolidation and global memory decide (R-3, R-5, R-6, R-7).
- NG-3 Pages are still not edited in the pane (R-1).
- NG-4 No default keyboard chord for Memory: the command palette already has the command (R-2).

**Anti-goals:** a second place where a proposal is accepted; a notice that comes back after it was
closed; a control that appears on hover and pushes its neighbours; a sentence that sends the user to
a menu where a button would do; a button that does nothing.

**Privacy:** nothing new leaves the machine. "Turn on…" opens the same disclosure as the folder
menu, and nothing is sent before it is confirmed.

### What the user sees

- **Tab strip dots and folder menu:** a "Project memory" row next to "Roadmap board".
- **Once, after the update:** a toast, "Harnu keeps a memory of each project", button "Open memory".
- **Pane tabs:** `now · decisions · sessions · graph · review`. "now" is today's "hot", "sessions"
  today's "timeline", and "review" replaces "global" and "Proposed". A number on "review" counts
  what waits plus what needs a look; it is the last tab, so the number moves nothing.
- **Foot strip:** "Older sessions may not be in memory." with "Import older sessions" and a close
  button, on every tab until closed or nothing waits. Pressing it counts, then asks, as today. No
  number before that: counting reads the old transcripts, too much to do at every open.
- **"now" tab and empty pane:** where notes or digests are off for the folder, a "Turn on" button.
- **"review" tab**, top to bottom: the consolidation line ("Turn on…" or "Turn off"), "Waiting for
  you" (this project's proposals, then lessons for every project, shown whole), the safe store's
  check line and list, and two folded lists: "Applied here" and "Shared with every project".
- **Header:** a history button beside reload, warning-coloured while pages are held back. It opens
  the safe store's History view in the pane.

For the operator to judge in the mockup: the mixed "Waiting for you" list, the tab names, the toast
words, the menu rows, and where history and the check list sit, in both themes and at 320px.

The mockup's words are the English source for new strings; lines that exist today (the sweep report,
"Oldest waiting") keep theirs.

## Slices

Order is by what a user feels: find it, first day, one place to answer, then the safe store's pieces.
S-2 and S-3 share no file and run in parallel. Waits across specs are in
`docs/plans/2026-12-29-memory-chapter-6.md`. Only S-6 edits `CHANGELOG.md`, `docs/harnu-features.md`
and `docs/user/`: another slice with something to say there adds
`docs/plans/memory-chapter-6-fragments/F-S-<n>.md`.

### S-1 · Words and design for every state

- depends-on: —
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `tests/memory-global-tab.test.ts`, `tests/memory-runner/switch-copy.test.ts`, `tests/memory-pane-graph.test.ts`
- produces: memory-first-use-contract
- consumes: —
- gated-by: D-1, D-2, D-4, D-5, D-7
- acs: AC-1

`design.md` §6 changes: "Memory pane" (tabs, "review", strip, where the history button and the check
list sit), "Tab strip menus" and "Four menus, one job each" (the new row), and the Needs you row.
Every string and `design.md` rule the chapter needs is added here, leaving out one whose capability a
decision dropped: S-2 to S-5; the safe store's History view (its S-4: the list, the confirmation, the
held line, "Restore memory", "Accept removal"), its backup buttons and confirmation (S-5) and its
check line and list (S-10, with the line for a missing `git`); the capture spec's kept-sessions row
with "Forget" and "Cancel" (its S-8) and its "Capture sessions by default" switch with the hint about
erasing (its S-6). So no later slice edits a locale file; one that needs a string nobody could know
here adds it and says so in its report. The consolidation disclosure stops saying "open this menu
again", since "review" opens it too.

### S-2 · Memory is two clicks away

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/renderer/src/lib/strip-menus.ts`, `src/renderer/src/composables/useStripMenus.ts`, `src/renderer/src/components/TabStripMenu.vue`, `src/renderer/src/components/FolderMenu.vue`, `src/renderer/src/composables/useFolderMenuActions.ts`, `src/renderer/src/composables/useMemoryAnnounce.ts`, `src/renderer/src/App.vue`, `tests/memory-entry-points.test.ts`, `tests/strip-menus.test.ts`, `tests/folder-menu-structure.test.ts`
- produces: memory-entry-points
- consumes: memory-first-use-contract
- gated-by: D-1, D-2
- acs: AC-2, AC-3, AC-4

Today the pane is added to the selected session's folder, and with none selected it may not be on
screen (`useFolderMenuActions.ts:157`). Every new way in ends with the pane visible.

### S-3 · The first day

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/renderer/src/components/MemoryPane.vue`, `src/renderer/src/components/MemoryImportStrip.vue`, `src/renderer/src/stores/memory-import.ts`, `tests/memory-first-day.test.ts`, `tests/memory-import-strip.test.ts`, `tests/memory-pane-injection-line.test.ts`, `tests/session-digests-menu.test.ts`
- produces: memory-first-day
- consumes: memory-first-use-contract
- gated-by: D-6
- acs: AC-5, AC-6, AC-7, AC-8

### S-4 · One "review" tab

- depends-on: S-3
- substrate: worktree
- files-may-touch: `src/renderer/src/components/MemoryPane.vue`, `src/renderer/src/components/MemoryReview.vue`, `src/renderer/src/components/MemoryProposedLane.vue`, `src/renderer/src/components/MemoryGlobalLane.vue`, `src/renderer/src/stores/memory.ts`, `src/renderer/src/stores/sessions.ts`, `src/renderer/src/components/SidebarNeedsYou.vue`, `src/main/mcp/server.ts`, `tests/memory-review.test.ts`, `tests/memory-consolidation-surfaces.test.ts`, `tests/memory-global-tab.test.ts`, `tests/memory-proposed-lane.test.ts`, `tests/memory-pane-graph.test.ts`
- produces: memory-review-tab
- consumes: memory-first-day
- gated-by: D-4
- acs: AC-9, AC-10, AC-11, AC-12, AC-13, AC-14

`MemoryReview.vue` composes the two existing lanes, each asked for its waiting rows or its kept
rows; their row component and answers do not change. Turning consolidation on uses the folder menu's
own call and dialog, with the repository's main checkout. Sessions are told about the Global tab
today (`server.ts:751`, `docs/harnu-features.md`): `server.ts` changes here, the awareness doc in
S-6.

### S-5 · The safe store's pieces sit where drawn

- depends-on: S-4
- substrate: worktree
- files-may-touch: `src/renderer/src/components/MemoryPane.vue`, `src/renderer/src/components/MemoryReview.vue`, `tests/memory-placement.test.ts`
- produces: —
- consumes: memory-review-tab, existing:history-view, existing:memory-backup, existing:checks-line, existing:kept-row
- gated-by: D-3, D-7
- acs: AC-15, AC-16, AC-17, AC-18, AC-19, AC-22

The safe store's slices are told to follow this placement, so this may be small: it moves what is
not as drawn, adds the warning colour and the count, mounts the capture spec's kept-sessions row (the history button itself comes with the safe store's S-4), and adds the test
that holds the placement. It
writes no restore, backup or check logic.

### S-6 · The chapter's docs, and a first read

- depends-on: S-4, S-5
- substrate: worktree
- files-may-touch: `CHANGELOG.md`, `docs/harnu-features.md`, `docs/user/project-memory.md`, `docs/user/agent-control.md`, `docs/user/sessions.md`, `docs/user/approval-inbox.md`, `docs/plans/memory-chapter-6-fragments/`, `tests/memory-user-page.test.ts`
- produces: —
- consumes: memory-review-tab
- acs: AC-20, AC-21

It runs after every other slice of the chapter but the final comparison. From the fragments in
`docs/plans/memory-chapter-6-fragments/`, each checked against the built code, it writes the
`CHANGELOG.md` entries, the awareness doc (its version marker rises once) and the user guide, then
removes the fragments. At the top of `docs/user/project-memory.md` it adds a "Start here" section:
what happens by itself, what Harnu may ask (import, turn on consolidation, a yes in "review") and how
to bring a page back. The rest of the page stays where its links point.

## Acceptance criteria

`pane@…` and `entry@…` name a mockup screen and state. A `capture:` proof is taken in the running
app and compared with that state, dark and light.

| id    | statement                                                                                                                                                                                                                                                                                                             | proof                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | refines/inherits | covers         |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | -------------- |
| AC-1  | `design.md` names the five tabs, the "review" sections, the strip, the history button, the check list's place and the menu row; the tabs read `now` and `sessions`; new strings, those of the other specs' screens included, are in both locales; the consolidation disclosure no longer says "open this menu again". | script:grep -q "now · decisions · sessions · graph · review" design.md && grep -q "Harnu keeps a memory of each project" src/renderer/src/i18n/en.json && grep -q "Accept removal" src/renderer/src/i18n/en.json && grep -q "deleted sessions are still searchable" src/renderer/src/i18n/en.json && grep -q "Capture sessions by default" src/renderer/src/i18n/en.json && ! grep -q "open this menu again and choose Turn off memory" src/renderer/src/i18n/en.json && node scripts/ci/i18n-parity.mjs | —                | R-1, R-11      |
| AC-2  | The dots menu of a tab strip has "Project memory" after "Roadmap board". A click leaves that folder's Memory pane on screen, with or without a selected session: 2 clicks (today 3 actions). (`entry@dots`)                                                                                                           | test:tests/memory-entry-points.test.ts::the dots menu puts the folder's memory on screen                                                                                                                                                                                                                                                                                                                                                                                                                 | —                | R-1, R-2       |
| AC-3  | "Project memory" is a top-level row of the folder menu next to "Roadmap board", is no longer under Folder settings, and a click on any folder's row leaves its pane on screen. (`entry@folder-menu`)                                                                                                                  | test:tests/memory-entry-points.test.ts::the folder menu opens memory from the top level                                                                                                                                                                                                                                                                                                                                                                                                                  | AC-2             | R-2, R-9       |
| AC-4  | At the first start with this version that has a folder in the sidebar, one toast shows and stays until closed; a later start shows none. "Open memory" leaves the pane of the selected folder, else the first pinned one, on screen. It is not kept in Activity, where its button would do nothing. (`entry@toast`)   | test:tests/memory-entry-points.test.ts::the announcement shows once and opens a visible pane                                                                                                                                                                                                                                                                                                                                                                                                             | —                | R-2, R-3       |
| AC-5  | Until an import leaves nothing waiting, the strip shows on every tab with its sentence, "Import older sessions" and an always-visible close button; the press runs today's count and confirm in the strip. Nothing above the strip moves. (`pane@first-day`)                                                          | test:tests/memory-first-day.test.ts::the strip offers the import on every tab                                                                                                                                                                                                                                                                                                                                                                                                                            | —                | R-3, R-7, R-11 |
| AC-6  | The close button shows only before a press; once used, for that repository and also after a restart, the strip is back to today's places ("sessions" and an empty memory).                                                                                                                                            | test:tests/memory-first-day.test.ts::a closed strip stays closed                                                                                                                                                                                                                                                                                                                                                                                                                                         | AC-5             | R-3, R-11      |
| AC-7  | With the folder's notes or digests off, the "now" line has a "Turn on" button that switches on each one that is off; with digests off and no memory yet, the empty pane has it too. Neither names a menu. (`pane@now-off`, `pane@empty-off`)                                                                          | test:tests/memory-first-day.test.ts::a switched-off folder turns on in place                                                                                                                                                                                                                                                                                                                                                                                                                             | —                | R-1, R-11      |
| AC-8  | In the running app the strip sits at the foot of the pane with its button on one height, at 420px and 320px, in both languages.                                                                                                                                                                                       | capture:memory-pane@first-day                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | AC-5             | R-11           |
| AC-9  | The pane always has five tabs, `now · decisions · sessions · graph · review`. "review" shows this project's waiting proposals, then the lessons for every project, each with the actions it has today and the lesson's whole text before Accept; its number is how many wait. (`pane@review`)                         | test:tests/memory-review.test.ts::one tab holds both waiting lists and counts them                                                                                                                                                                                                                                                                                                                                                                                                                       | —                | R-4, R-9       |
| AC-10 | With consolidation off, "review" says so and "Turn on…" opens the folder menu's disclosure; confirming switches the repository on, also from a linked worktree's pane; with it on, "Turn off" switches it off. (`pane@review-off`)                                                                                    | test:tests/memory-review.test.ts::consolidation is switched from the tab                                                                                                                                                                                                                                                                                                                                                                                                                                 | AC-9             | R-2, R-8       |
| AC-11 | With nothing waiting, "review" says "Nothing waits for you." over the two folded lists with counts; unfolded, Revert and Retire work as today. The proposals row of Needs you (`memory.proposedAsked`) selects this tab. (`pane@review-empty`)                                                                        | test:tests/memory-review.test.ts::the kept lists fold and still answer                                                                                                                                                                                                                                                                                                                                                                                                                                   | AC-9             | R-4, R-9       |
| AC-12 | Lessons waiting for every project add one "Needs you" row with their count and the oldest one's origin, also when nothing else waits. A click leaves the selected folder's pane, else the first pinned one, on screen on "review". It appears and goes with no pane open. (`entry@needs-you`)                         | test:tests/memory-review.test.ts::needs you counts lessons for every project                                                                                                                                                                                                                                                                                                                                                                                                                             | —                | R-4            |
| AC-13 | In the running app, at 420px and 320px and in both languages, the five tabs are on one line and no button of "review" is cut off.                                                                                                                                                                                     | capture:memory-pane@review                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | AC-9             | R-9, R-11      |
| AC-14 | No text `server.ts` sends a session still names the old tabs.                                                                                                                                                                                                                                                         | script:! grep -rnF -e "Global tab" -e "**Global** tab" -e "Proposed tab" -e "**Proposed** tab" src/main/mcp/server.ts                                                                                                                                                                                                                                                                                                                                                                                    | —                | R-1, R-11      |
| AC-15 | A history button, 18px like reload, opens the safe store's History view in the pane, and "Back" returns to the tab. There is no history tab. (`pane@history`, `pane@history-off`)                                                                                                                                     | test:tests/memory-placement.test.ts::history opens from the header                                                                                                                                                                                                                                                                                                                                                                                                                                       | —                | R-6, R-11      |
| AC-16 | While pages are held back or the last snapshot failed, that button is warning-coloured and its tooltip says why; nothing moves. (`pane@held`)                                                                                                                                                                         | test:tests/memory-placement.test.ts::held pages colour the history button                                                                                                                                                                                                                                                                                                                                                                                                                                | AC-15            | R-6, R-11      |
| AC-17 | In the running app the held line with "Restore memory" and "Accept removal", the backup buttons and the empty state's "Restore memory" sit as drawn, and each restore is one press. (`pane@history-held`, `pane@empty-restore`)                                                                                       | capture:memory-pane@history-held                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | AC-15            | R-6, R-11      |
| AC-18 | The safe store's check line and list are in "review", between what waits and the folded lists, and not in "decisions". The open list ends with "To fix one, ask a session.", and "Dismiss" says in its tooltip that sessions stop seeing the flag. (`pane@review`)                                                    | test:tests/memory-placement.test.ts::checks live in review                                                                                                                                                                                                                                                                                                                                                                                                                                               | —                | R-5, R-11      |
| AC-19 | The number on "review" adds the entries that need a look to what waits; they add no Needs you row, toast or Activity entry.                                                                                                                                                                                           | test:tests/memory-placement.test.ts::flagged entries count on the tab and never notify                                                                                                                                                                                                                                                                                                                                                                                                                   | AC-18            | R-5            |
| AC-20 | The first `##` heading of `docs/user/project-memory.md` is "Start here", its section is at most 40 lines and names only shipped actions, and every `project-memory.md#…` link in `docs/user/` resolves.                                                                                                               | test:tests/memory-user-page.test.ts::the page starts with a short first read                                                                                                                                                                                                                                                                                                                                                                                                                             | —                | R-10           |
| AC-21 | No fragment file is left; the chapter's entries are in `CHANGELOG.md`; the awareness doc and the user guide name no old tab and no page says deleting a transcript removes its prompts; the three documentation gates pass against `main`.                                                                            | script:! test -e docs/plans/memory-chapter-6-fragments && ! grep -rnF -e "Global tab" -e "**Global** tab" -e "Proposed tab" -e "**Proposed** tab" -e "Deleting a transcript removes its prompts" docs/harnu-features.md docs/user && node scripts/ci/changelog-gate.mjs && node scripts/ci/awareness-gate.mjs && node scripts/ci/user-docs-gate.mjs                                                                                                                                                      | AC-14            | R-10, R-1      |
| AC-22 | The kept-sessions row sits in the pane's foot under "sessions", above the import strip; it appears only when something is kept and the timeline above it does not move (no mockup state: judged against the `design.md` rule of S-1).                                                                                 | capture:memory-pane@kept-sessions                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | AC-15            | R-11           |

Rows to criteria: R07 → AC-4 to AC-8 · R20 and R24 → AC-9 to AC-13 · R21 → AC-18, AC-19, D-3 ·
R31 → AC-15 to AC-17, D-7 · hard to find → AC-2, AC-3.

## Open decisions

| id  | question                                                          | options                                                                                                           | default                                                                                    | status                                                                                    |
| --- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| D-1 | How does a person who just updated learn there is a memory (R-3)? | one toast, once; a line in the Folder View; nothing, the menu row is enough                                       | one toast, once: it is seen with tabs open, where the Folder View is not                   | decided · chosen: one toast, once · operator, 2026-12-29                                  |
| D-2 | Where does "Project memory" live (R-2)?                           | dots and folder menu top, out of Folder settings; dots and stay in Folder settings; leave as is                   | dots and folder menu top, out of Folder settings: the same two places as the Roadmap board | decided · chosen: dots and folder menu top, out of Folder settings · operator, 2026-12-29 |
| D-3 | Where do contradictions and stale entries count (R-5)?            | a number on "review" only; a Needs you row too; no number anywhere                                                | the number on "review" only: not a sidebar notice, and without it nobody opens the list    | decided · chosen: the number on "review" only · operator, 2026-12-29                      |
| D-4 | Are the tabs renamed (R-1, R-9)?                                  | now, decisions, sessions, graph, review; keep hot and timeline and call the merged tab "proposed"                 | rename: "hot" and "timeline" need the manual                                               | decided · chosen: rename · operator, 2026-12-29                                           |
| D-5 | Does the graph keep its tab (R-9)?                                | keep it; move it behind a header button                                                                           | keep it: a header button saves one label and hides a view just built                       | decided · chosen: keep it · operator, 2026-12-29                                          |
| D-6 | Where is the import offered until closed (R-7)?                   | a strip on every tab; on "sessions" only                                                                          | every tab: a person with a memory never opens "sessions" on day one                        | decided · chosen: every tab · operator, 2026-12-29                                        |
| D-7 | Where do history and the check list sit (R-5, R-6)?               | header button, and the list in "review"; a sixth tab and a line in "decisions", as the safe store first drew them | header button and "review": five tabs, and one place for what needs a look                 | decided · chosen: header button and "review" · operator, 2026-12-29                       |

## Amendments · Deviations

| date       | kind      | what changed                                                                                                   | by     |
| ---------- | --------- | -------------------------------------------------------------------------------------------------------------- | ------ |
| 2026-12-30 | deviation | Found by D-S-4. How a restore ended is said in the pane's foot, not in a toast.                                | leader |
| 2026-12-30 | deviation | Found by D-S-10. `tests/memory-placement.test.ts` is created by D-S-10 with AC-18 and AC-19; F-S-5 adds to it. | leader |
