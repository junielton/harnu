---
status: approved
tier: large
---

# Explorer in its own right sidebar, with a row menu

## Problem

The Explorer is a tab like any other. It opens in the active group and takes the whole group, so a file tree that
needs about 280px costs half the window. A single click on a file opens its preview in the group beside it or in a
new group on the right (design.md §6 "Preview tabs"), so the tree ends up wide just to list names.

Its rows are also thin. A file row has an `eye` that opens the file, which a click on the row already does, and a `+`
that adds the path to the chat. Nothing else can be done with a file or a folder from the tree.

- R-1 The Explorer should not open as a wide, ordinary tab.
- R-2 The Explorer gets a panel of its own, a second sidebar on the right of the window, like the one on the left.
- R-3 The `eye` on a file row goes away, because a click already opens the file.
- R-4 The `+` (add the path to the chat) stays on a row, shown on hover.
- R-5 A right click on a file or a folder opens a menu with more actions.
- R-6 The menu offers the easy wins: add to chat, show in the file manager, open in the editor, open a terminal
  here, copy the path, copy the relative path, copy the name, new file here and new folder here.
- R-7 Rename, delete, cut/copy/paste, duplicate, drag and drop and search-in-folder wait for a later round.

## Goals

- G-1 The operator toggles a right sidebar (resize by dragging, collapse with a shortcut) that shows the Explorer for
  the folder on screen, while the tab groups keep their full width minus the sidebar.
- G-2 A single click on a file previews it in the active group, so the tree stays on screen without any special rule.
- G-3 A row's right click offers nine actions that already have a main-process or store seam, with no new
  file-system channel.

**Non-goals:**

- NG-1 No rename, delete, trash, cut, copy, paste, duplicate or drag and drop of files (R-7).
- NG-2 No search inside file contents; the Explorer's name search stays as it is (R-7).
- NG-3 No second tenant in the right sidebar yet. The shell is generic, but only the Explorer lives in it (R-2).
- NG-4 No change to the left sidebar, its width or its toggle (R-2).
- NG-5 No change to what an agent can open or close: no MCP verb names the Explorer (R-1).

**Anti-goals:** a tree that loses the operator's place on every folder switch without saying so; a menu action that
runs on a path outside the Explorer's root; a right sidebar that shifts a browser tab's native page out of place.

## Slices

### S-1 · The right sidebar shell

- depends-on: —
- substrate: worktree
- files-may-touch: `src/renderer/src/App.vue`, `src/renderer/src/components/RightSidebar.vue`,
  `src/renderer/src/components/ui/ResizeDivider.vue`, `src/renderer/src/stores/layout.ts`,
  `src/main/keybindings-core.ts`, `src/main/menu.ts`, `src/renderer/src/stores/command-router.ts`,
  `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`, `CHANGELOG.md`,
  `tests/layout-right-sidebar.test.ts`, `tests/resize-divider.test.ts`
- produces: right-sidebar-shell
- consumes: existing:layout-store, existing:sidebar-resize-handle
- gated-by: D-1, D-2
- acs: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6

A generic container docked on the right edge of the window: a divider on its left edge, a width, a collapsed flag, a
shortcut and a slot. The left sidebar's resize logic, written inline in `App.vue` today, moves to one shared divider
component used by both sides. The slot is empty in this slice, so nothing the operator sees changes yet apart from
the shortcut doing nothing visible; S-2 fills it.

### S-2 · The Explorer lives in it

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/renderer/src/components/ExplorerPane.vue`, `src/renderer/src/components/RightSidebar.vue`,
  `src/renderer/src/components/TabPaneLayer.vue`, `src/renderer/src/components/FolderView.vue`,
  `src/renderer/src/lib/tab-layout.ts`, `src/renderer/src/lib/pane-tabs.ts`, `src/renderer/src/lib/pane-tab-sync.ts`,
  `src/renderer/src/lib/tab-view.ts`, `src/renderer/src/lib/tab-reopen.ts`, `src/renderer/src/lib/strip-menus.ts`,
  `src/renderer/src/lib/explorer-open.ts`, `src/renderer/src/lib/terminal-file-links.ts`,
  `src/renderer/src/composables/useStripMenus.ts`, `src/renderer/src/composables/useFolderActions.ts`,
  `src/renderer/src/stores/helpers.ts`, `src/renderer/src/stores/sessions.ts`, `src/renderer/src/i18n/en.json`,
  `src/renderer/src/i18n/pt-BR.json`, `design.md`, `docs/user/folders-and-worktrees.md`, `CHANGELOG.md`,
  `tests/explorer-sidebar.test.ts`, `tests/tab-layout-preview.test.ts`, `tests/preview-tabs-sync.test.ts`,
  `tests/tab-layout-migration.test.ts`
- produces: explorer-in-sidebar
- consumes: right-sidebar-shell, existing:explorer-open, existing:preview-tab
- gated-by: D-3, D-4
- acs: AC-7, AC-8, AC-9, AC-10, AC-11, AC-12, AC-13

`ExplorerPane` stops taking a tab (`pane`, `worktreePath`) and takes the folder's root. Every way in (the dots row,
File…, the Folder View's "Browse files", the Ctrl/Alt+click on a path in a transcript) opens the sidebar instead of
adding a tab. The `explorer` tab kind leaves the layout, the strip menus keep the row, and the preview rule that
steered a preview away from a group showing the Explorer is deleted.

### S-3 · The row menu

- depends-on: S-2
- substrate: worktree
- files-may-touch: `src/renderer/src/components/ExplorerPane.vue`, `src/renderer/src/components/ExplorerRowMenu.vue`,
  `src/renderer/src/lib/explorer-row-actions.ts`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`,
  `design.md`, `docs/user/folders-and-worktrees.md`, `CHANGELOG.md`, `tests/explorer-row-actions.test.ts`,
  `tests/explorer-row-menu.test.ts`
- produces: explorer-row-menu
- consumes: explorer-in-sidebar, existing:external-open, existing:folder-ops, existing:shell-helper
- acs: AC-14, AC-15, AC-16, AC-17, AC-18, AC-19, AC-20

The `eye` leaves the row, the `+` stays on hover, and a right click (or the ContextMenu key, or Shift+F10 on a
focused row) opens the menu. The header gains Collapse all.

## Acceptance criteria

`proof` values follow the spec template: a named test, a command, a screenshot or a record.

| id    | statement                                                                                                                                                                                                      | proof                                                                                               | refines/inherits | covers   |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------- | -------- |
| AC-1  | The right sidebar's width is clamped to its range, persists across a restart, and a double click on its divider resets it.                                                                                     | test:tests/layout-right-sidebar.test.ts::clamps, persists and resets the width                      | —                | R-2      |
| AC-2  | The right sidebar starts collapsed on a fresh install, and its collapsed state persists across a restart.                                                                                                      | test:tests/layout-right-sidebar.test.ts::starts collapsed and keeps its state                       | —                | R-2      |
| AC-3  | The divider is one component shared by both sidebars; dragging the right one left widens the sidebar, and the left sidebar behaves exactly as before.                                                          | test:tests/resize-divider.test.ts::drives both sides with opposite deltas                           | —                | R-2      |
| AC-4  | The toggle shortcut and its native menu entry show and hide the right sidebar, and the shortcut is listed in Settings → Keyboard.                                                                              | test:tests/layout-right-sidebar.test.ts::the toggle command flips the collapsed state               | AC-2             | R-2      |
| AC-5  | With a tab group expanded to the window, the right sidebar is hidden like the left one, and comes back with it.                                                                                                | test:tests/layout-right-sidebar.test.ts::hides while a group is expanded to the window              | —                | R-2      |
| AC-6  | design.md §4 holds the right sidebar's width range and default, §6 describes the shell, divider and collapse, and the shared divider's file map row exists.                                                    | record:design                                                                                       | —                | R-2      |
| AC-7  | Opening the Explorer by any entry point shows the right sidebar on the folder on screen and adds no tab.                                                                                                       | test:tests/explorer-sidebar.test.ts::every entry point opens the sidebar and adds no tab            | —                | R-1, R-2 |
| AC-8  | File… opens the sidebar with its search focused, and the Ctrl/Alt+click on a transcript path reveals and selects that path in the tree.                                                                        | test:tests/explorer-sidebar.test.ts::File… focuses the search and a transcript path is revealed     | AC-7             | R-2      |
| AC-9  | The sidebar shows the root of the folder on screen, and switching folder swaps the tree to the new root (what is kept is decided in D-3).                                                                      | test:tests/explorer-sidebar.test.ts::the tree follows the folder on screen                          | —                | R-2      |
| AC-10 | A single click on a file opens its preview in the active group, with no rule that steers it to another group, and a double click keeps it as a tab.                                                            | test:tests/preview-tabs-sync.test.ts::a single click previews in the active group                   | —                | R-1      |
| AC-11 | A saved layout that holds `explorer` tabs loads without them, the rest of the layout is intact, and an unreadable layout is still never written over.                                                          | test:tests/tab-layout-migration.test.ts::drops saved explorer tabs and keeps the rest               | —                | R-1      |
| AC-12 | `explorer` is no longer a tab kind: it is not offered by the strip menus as a tab, not restored by "reopen closed tab", and not drawn by the pane layer.                                                       | test:tests/explorer-sidebar.test.ts::explorer is not a tab kind                                     | AC-11            | R-1      |
| AC-13 | design.md §6 "Explorer pane" describes the sidebar, its entry points and its states, "Side panes as tabs" no longer lists the Explorer, and `docs/user` says where the Explorer went.                          | record:design                                                                                       | —                | R-1, R-2 |
| AC-14 | A file row has no `eye`; its `+` shows on hover and on keyboard focus, and adds the path to the chat as before.                                                                                                | test:tests/explorer-row-menu.test.ts::a file row has no eye and keeps the hover plus                | —                | R-3, R-4 |
| AC-15 | A right click, the ContextMenu key and Shift+F10 on a row open the menu for that row, and Esc or a click outside closes it and returns the keyboard.                                                           | test:tests/explorer-row-menu.test.ts::opens from the mouse and the keyboard and closes on Esc       | —                | R-5      |
| AC-16 | The menu lists, for a file: Add to chat, Show in file manager, Open in editor, Open terminal here, Copy path, Copy relative path, Copy name; and for a folder the same plus New file here and New folder here. | test:tests/explorer-row-actions.test.ts::lists the right rows for a file and for a folder           | —                | R-6      |
| AC-17 | Show in file manager reveals a file highlighted and opens a folder; Open in editor passes the row's absolute path to the configured editor and a failure is a toast.                                           | test:tests/explorer-row-actions.test.ts::file manager and editor actions use the row's path         | —                | R-6      |
| AC-18 | Open terminal here opens a terminal tab whose directory is the folder, or the file's parent folder.                                                                                                            | test:tests/explorer-row-actions.test.ts::a terminal opens in the row's directory                    | —                | R-6      |
| AC-19 | Copy path puts the absolute path on the clipboard, Copy relative path the path from the tree's root with forward slashes, Copy name the file's name; each confirms with a toast.                               | test:tests/explorer-row-actions.test.ts::the three copy actions put the right text on the clipboard | —                | R-6      |
| AC-20 | New file here creates the file inside that folder with the same naming rule as today and opens it in edit mode; New folder here creates the folder, expands its parent and refuses a name that escapes it.     | test:tests/explorer-row-actions.test.ts::new file and new folder land inside the clicked folder     | —                | R-6      |

## Open decisions

An unanswered row keeps its default, and locks only the slices whose `gated-by:` names it.

| id  | question                                                                                                                    | options                                                  | default                   | status |
| --- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------- | ------ |
| D-1 | Which chord toggles the right sidebar (R-2)?                                                                                | Cmd+Alt+B (free today), another                          | Cmd+Alt+B                 | chosen |
| D-2 | With no folder on screen (Folder View over nothing, empty state), what does the right sidebar do (R-2)?                     | hidden and the toggle does nothing, shown with a hint    | hidden, toggle is a no-op | chosen |
| D-3 | When the operator switches folder, does the tree keep each root's expanded folders and scroll, or start fresh (R-2)?        | keep per root while the app runs, start fresh            | start fresh               | chosen |
| D-4 | Besides the shortcut, the dots row and the sidebar's own close button, does the window get a permanent toggle button (R-2)? | none, a `panel-right` button at the end of the tab strip | none                      | chosen |

## Amendments · Deviations

| date       | kind      | what changed                                                                                                                | by       |
| ---------- | --------- | --------------------------------------------------------------------------------------------------------------------------- | -------- |
| 2026-12-21 | decided   | Right sidebar, Explorer leaves the tab system, `eye` removed, `+` kept on hover, nine row actions (R-1 to R-6)              | operator |
| 2026-12-21 | card      | S-1 → T4-build-the-right-sidebar-shell-explorer-sidebar-s-1                                                                 | agent    |
| 2026-12-21 | card      | S-2 → T5-move-the-explorer-into-the-sidebar-explorer-sidebar-s-2                                                            | agent    |
| 2026-12-21 | card      | S-3 → T6-add-the-explorer-row-menu-explorer-sidebar-s-3                                                                     | agent    |
| 2026-12-23 | deviation | S-1: the operator decided `Cmd+Alt+B` also works while a terminal has the focus (shielded, T486 §7.4); `Cmd+B` is unchanged | operator |
