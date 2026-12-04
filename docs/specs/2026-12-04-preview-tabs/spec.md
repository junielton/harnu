---
status: draft
tier: medium
---

# Preview tabs for files

## Problem

Browsing a folder in the Explorer opens one tab per file looked at: reading ten files to find the right one leaves
ten tabs to close. Before this change a file row's name did nothing on click, and only its `eye` icon opened it. VS
Code solves this with a preview tab. Card T3 (tester notes, 2026-12-04); scope decided by the operator the same day.

- R-1 Clicking a file in the Explorer opens it in a single reusable preview tab.
- R-2 Clicking another file replaces that tab's content.
- R-3 Double-clicking the file, double-clicking the tab, or editing the file pins it, and the next file then opens in
  a new preview tab.
- R-4 The preview tab's title is italic.
- R-5 One preview tab per group.
- R-6 The File… picker, links and an agent's `open_file` keep opening normal tabs, so an agent report never replaces
  what the operator is previewing.
- R-7 design.md §6 describes the preview-tab state before it is built.

The full behavior is design.md §6 "Preview tabs"; this spec names the slice and its proofs.

## Slices

### S-1 · Preview tabs

- depends-on: —
- substrate: worktree
- files-may-touch: `src/renderer/src/lib/tab-layout.ts`, `src/renderer/src/lib/pane-tab-sync.ts`,
  `src/renderer/src/lib/unsaved-drafts.ts`, `src/renderer/src/stores/helpers.ts`,
  `src/renderer/src/components/ExplorerPane.vue`, `src/renderer/src/components/TabPaneLayer.vue`,
  `src/renderer/src/components/TabStrip.vue`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`,
  `design.md`, `docs/user/folders-and-worktrees.md`, `CHANGELOG.md`, `tests/tab-layout-preview.test.ts`,
  `tests/preview-tabs-sync.test.ts`, `tests/tab-strip-preview.test.ts`
- produces: preview-tab
- consumes: existing:tab-layout, existing:pane-tab-sync
- acs: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8

## Acceptance criteria

| id   | statement                                                                                                     | proof                                                                                                         | refines/inherits | covers   |
| ---- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------- | -------- |
| AC-1 | A preview open replaces the group's preview tab in its place and closes the old file's pane.                  | test:tests/preview-tabs-sync.test.ts::a second single click replaces the preview tab and closes its pane      | —                | R-1, R-2 |
| AC-2 | A normal open of a previewed file (a double click in the Explorer, File…, a link) pins it.                    | test:tests/preview-tabs-sync.test.ts::a double click (a normal open of the previewed file) pins it            | —                | R-3      |
| AC-3 | A double click on a preview tab, on its title or elsewhere on it, pins it.                                    | test:tests/tab-strip-preview.test.ts::a double click on its title keeps it open                               | —                | R-3      |
| AC-4 | The first unsaved edit of a previewed file pins it, and the next preview opens beside it.                     | test:tests/preview-tabs-sync.test.ts::the first unsaved edit pins it                                          | —                | R-3      |
| AC-5 | Only the preview tab's title is italic, and its tooltip carries the preview hint.                             | test:tests/tab-strip-preview.test.ts::draws only the preview tab italic, with the preview hint in its tooltip | —                | R-4      |
| AC-6 | No group ever holds two preview tabs: each group has its own, and a move to another group pins the moved tab. | test:tests/tab-layout-preview.test.ts::a preview tab moved to another group is pinned, so no group holds two  | —                | R-5      |
| AC-7 | An agent's file opens as a normal tab and leaves the operator's preview tab as it was.                        | test:tests/preview-tabs-sync.test.ts::an agent's file opens as a normal tab and leaves the preview alone      | —                | R-6      |
| AC-8 | design.md §6 has a "Preview tabs" entry and §3 names italic's one use.                                        | record:design                                                                                                 | —                | R-7      |

## Amendments · Deviations

| date       | kind | what changed                    | by    |
| ---------- | ---- | ------------------------------- | ----- |
| 2026-12-04 | card | S-1 → T3-preview-tabs-for-files | agent |
