---
status: approved
tier: complex
adr: docs/adr/0027-tab-layout-per-folder.md
mockup: docs/design/tabs-shell/
---

# Tab groups replace the Topbar, and the Fleet comes back as one footer icon

Built on the redesigned sidebar (`docs/specs/2026-11-25-sidebar-redesign/spec.md`, branch
`rc/sidebar-redesign`). The visual contract is the approved `shell` and `fleet` screens of
`docs/design/tabs-shell/`, plus `design.md` once each slice updates it. This is a **layout** delivery.

## Problem

The main area has a tall Topbar with more than twenty controls, one session at a time, and a flat stack
of side panes that cannot be moved. The Roadmap board, the PR stack and Review each cover everything
else. The sidebar redesign removed the Fleet rail, so nothing shows a stuck, working or finished session
across folders, and nothing comes up when one stops. Read on `rc/sidebar-redesign` at `a4fcb344`:

| Fact                                                                                                                                                                             | Where                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| One session host with one attached terminal; showing another session detaches the first.                                                                                         | `src/renderer/src/components/TerminalPane.vue` (`attachedId`, `activate`)                     |
| "Open to side" opens a Claude pane without a session key, so parking and re-adoption skip it.                                                                                    | `src/renderer/src/components/HelperPane.vue`, `src/main/pty.ts`                               |
| Parking protects one session, the selected one; "seen" and the notification rule also ask whether a session is the selected one.                                                 | `src/main/pty.ts` (`selectedSessionKey`), `src/renderer/src/stores/sessions.ts`               |
| Side panes are a flat list per folder with one ratio each, saved in `helpers.json` version 1.                                                                                    | `src/renderer/src/stores/helpers.ts`, `src/main/helpers-store.ts`                             |
| The Roadmap board, the PR stack and Review share one `activeView` and one set of parameters for the whole app.                                                                   | `src/renderer/src/stores/ui.ts`, `src/renderer/src/components/TakeoverHost.vue`               |
| A browser page is a native view painted over the app; anything that overlaps it swaps it for a still picture.                                                                    | `src/main/browser/view-host.ts` (`freeze`), `src/renderer/src/lib/native-overlay.ts`          |
| `Cmd+W` clears the selection and leaves the session running; it does nothing while a terminal has the focus.                                                                     | `src/renderer/src/App.vue` (`session.close`)                                                  |
| The card order and the state filter of the old rail exist on `main` only. Their two storage keys, `om2tab.inboxRailOrder` and `om2tab.inboxRailHiddenStates`, are still on disk. | `src/renderer/src/components/InboxRail.vue` and `src/renderer/src/stores/layout.ts` on `main` |

The request, as decided with the operator on 2026-12-02:

- R-1 Remove the Topbar and solve it with tabs, as Orca does.
- R-2 Tabs live in groups that split freely, in both directions.
- R-3 Each folder keeps its own layout.
- R-4 `+` makes new things: a session, a terminal, a browser or a file.
- R-5 The dots hold the views of the folder: Roadmap board, PR stack, Review, Walks, Explorer, Today's note.
- R-6 Every other Topbar action keeps a home, as approved line by line.
- R-7 The footer uses icons with tooltips, and its left side follows the focused session.
- R-8 The sidebar shows only how many tabs a folder has open.
- R-9 The Fleet is one footer icon without numbers, in the colour of the most urgent session.
- R-10 Clicking it opens a small floating panel.
- R-11 The panel opens by itself when an urgent session arrives, always, also over a browser page in use: knowing that something stopped matters more than anything else on screen.
- R-12 The panel has the order button and the state filter the Fleet rail had.
- R-13 The browser keeps its own tabs inside it.
- R-14 Clients other than the Claude Code CLI are another delivery.

## Goals

- G-1 Two or more sessions, files, browsers and views are on screen at once, arranged by the operator (R-1, R-2, R-5).
- G-2 A folder comes back as it was left, also after a restart (R-3).
- G-3 No action of the Topbar is lost (R-4 to R-7).
- G-4 A session that stops is noticed within seconds, wherever the operator is in Harnu (R-9 to R-12).

**Non-goals:**

- NG-1 No client choice and no support for other clients; the New session dialog does not change. The `new-session` screen of the mockup is the contract of that later delivery (R-14).
- NG-2 No browser page as a tab of the strip, and no change to the tabs inside the browser (R-13).
- NG-3 No change to how a browser page is painted over the app; card T849 studies it (R-11).
- NG-4 No new way to answer a session from outside it: Allow and Deny work only while Harnu holds the request, as today, and questions are answered in the session (R-10).
- NG-5 No change to the sidebar other than the tab count and the leftover actions in its folder menu; Needs attention, Needs you and Return here stay (R-8).
- NG-6 No tab drag between two folders, no pinned or coloured tabs, no second window (R-2).
- NG-7 Cleanup, Scheduler, Containers, System Monitor, the Usage dashboard and onboarding stay full-area views and cover the tabs, as today (R-5).
- NG-8 Nothing is selected at startup, as today; a layout returns when its folder is opened (R-3).

**Anti-goals:** a terminal that restarts, loses output or stays blank because a tab moved; a session
parked while it is on screen; an agent that changes what the operator is looking at; a panel that takes
the keyboard from the place the operator is typing in; a control that pushes its neighbours when the
pointer reaches it.

### Behaviour

Terms: a **group** is one tab strip and the body under it. The **layout** of a folder is its groups and
how they are split. The **active group** is the one focused last. A **visible session** is one the operator can see: its tab is the active tab of its group, and no full-area view, maximized group or Folder View covers it.

**Tabs**

| Case                                  | Rule                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What is a tab                         | A session, a Review companion session, a terminal, a browser, a file, a canvas, project memory, the Explorer, a guided walk, the walk library, the Roadmap board, the PR stack or a Review.                                                                                                                                                                                                                                  |
| One tab per target                    | A session, a file, a canvas, and each view of the folder have at most one tab in the layout of the folder; opening one again focuses it. Terminals and browsers open a new tab each time.                                                                                                                                                                                                                                    |
| Sidebar click on a session            | Shows the layout of its folder and focuses the tab of the session, made in the active group when there is none.                                                                                                                                                                                                                                                                                                              |
| Sidebar click on a folder or checkout | Shows its layout when it has a tab, otherwise the Folder View fills the empty layout (D-3).                                                                                                                                                                                                                                                                                                                                  |
| Opened by the operator                | A new tab goes right of the active tab of the group it was asked from, and gets the focus. A view opens the same way; the operator splits to see it beside the session.                                                                                                                                                                                                                                                      |
| Opened beside                         | "Open to side" and a Review companion go to the group on the right, made when there is none.                                                                                                                                                                                                                                                                                                                                 |
| Opened by an agent                    | Never takes the focus, never changes the active group and never covers what a group shows. It goes to the group used last that is not the active one, as a tab with a "new" mark that clears when it is seen. With a single group, a second one opens on the right and shows it (D-2). A target that already has a tab only gets the mark. In a folder that is not on screen, the sidebar badge and the alert stay as today. |
| Close a session tab                   | The session keeps running, as `Cmd+W` does today; its row in the sidebar opens it again. "Close terminal" in its menu still ends it.                                                                                                                                                                                                                                                                                         |
| Close another tab                     | Same effect as closing that pane today: a terminal ends its shell, a file with unsaved changes asks first, closing Review closes its companion session.                                                                                                                                                                                                                                                                      |
| After a close                         | The group shows the tab used before. A group without tabs goes away and its neighbour takes the space; the last group stays, empty.                                                                                                                                                                                                                                                                                          |
| Too many tabs                         | Tabs shrink to a minimum width, then the strip scrolls and keeps the active tab in view. `+`, split and the dots never scroll away.                                                                                                                                                                                                                                                                                          |
| A target that is gone                 | The tab stays and says what is missing, with Close.                                                                                                                                                                                                                                                                                                                                                                          |
| Maximize                              | `pane.toggleMaximize` and a double click on the empty part of a strip make a group fill the main area, and bring the others back. "Expand to window" keeps its setting and acts on the active group.                                                                                                                                                                                                                         |

**Splits and sizes.** Split this group opens a new group on the right and moves the active tab there;
with Shift it opens below. With one tab the new group opens empty. Dividers drag and reset with a double
click. No group gets smaller than 280px by 160px: a split that would break that is refused with a notice.

**Saved layout.** It is saved as it changes and at quit. After a restart a layout comes back with its
groups, order, sizes and active tabs. A session resumes when it is first shown, a shell starts again, a
browser loads when shown, and the other tabs read their target again. Tabs opened by an agent, Review
companions and unfinished forks do not come back, as today. The side panes of a folder in `helpers.json`
become the tabs of a right-hand group once, the first time tabs show side panes there; the layout records
that it was done. Removing a folder from Harnu removes its layout.

**The focused session** is the session tab focused last in the folder on screen, also while a file or a
browser has the focus. The footer, "send to the session" and the session shortcuts act on it. While the
window has the focus, every visible session counts as seen, is not listed in Return here, sends no
notification and is not spoken aloud. A session whose tab is active in the folder on screen is never
parked, also while something covers it.

**Where the Topbar goes** (approved line by line on 2026-12-02)

| Today                                                    | Becomes                                                                                                                                                                                                            |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| New session, Terminal, Browser                           | `+`. Shift+click on Browser always opens a new browser; a click adds a page to the browser used last, as today, and focuses its tab.                                                                               |
| (new) File…                                              | `+`. Opens the Explorer tab with its search field focused; the file picked opens as a tab. There is no system file dialog: Harnu dropped it because on Linux it opens far from the project.                        |
| Roadmap, PR stack, Review, Walks, Explorer, Today's note | The dots of every strip.                                                                                                                                                                                           |
| Open in editor, Open folder, Pull requests on GitHub     | The right-click menu of the folder in the sidebar. The Folder View keeps its own.                                                                                                                                  |
| All notes                                                | Already in that menu.                                                                                                                                                                                              |
| Rename the session                                       | Double click on the title of the tab; also in its right-click menu and `session.rename`.                                                                                                                           |
| Mission pill                                             | Inside the active session tab, for a session with a mission. The pill for "no mission" goes. Its shortcut opens the dropdown under the tab of the focused session, with or without a pill, also to join a mission. |
| Activity bell                                            | The right corner of the footer.                                                                                                                                                                                    |
| Sidebar toggle                                           | The sidebar toolbar; with the sidebar hidden, the start of the top-left strip. On macOS that strip also clears the window buttons.                                                                                 |
| Orchestrator and provider badges                         | The footer, beside the model, only when they apply.                                                                                                                                                                |
| Split orientation, right panel toggle, session tuck      | Gone with their shortcuts and settings; free splits replace them.                                                                                                                                                  |
| Window drag area                                         | The empty part of the top strips, where the Topbar served as one.                                                                                                                                                  |

**Footer.** The left side keeps its items for the focused session, with pasted images, links and the
restart notice for a silent session. On the right, in order: Fleet, Claude status, the memory gauge,
Scheduler, Cleanup, GitHub, Usage, Activity. The session count goes, replaced by the Fleet icon.

**Keyboard** (defaults; all can be rebound)

| Action                                | Default                    | Note                                                                                                                                  |
| ------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Next tab, previous tab                | Ctrl+PageDown, Ctrl+PageUp | Also from a terminal and from a browser page.                                                                                         |
| Close tab                             | Cmd+Shift+W                | Works anywhere. `Cmd+W` also closes the active tab, except in a terminal, which keeps it, and in a browser, where it closes the page. |
| Reopen closed tab                     | Cmd+Shift+T                | The last 30 per folder, until Harnu quits. A shell comes back as a new shell.                                                         |
| Next group, previous group            | F6, Shift+F6               | The existing focus keys, which now walk the groups on screen, a browser page included.                                                |
| Split right, split down, new tab menu | none                       | Listed, unbound.                                                                                                                      |

`Cmd+T` and `Ctrl+Tab` stay with a focused browser.

**The Fleet**

| Case                   | Rule                                                                                                                                                                                                                                                                                                              |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sessions in it         | Every session that needs input, failed, is stuck, is working or is done, from every folder. Idle ones are left out. The text filter of the sidebar does not change it.                                                                                                                                            |
| Order                  | Needs input, errored, stuck, working, done. Inside a state by creation, newest first; the order button turns it around. The choice of the old rail is kept.                                                                                                                                                       |
| Icon                   | No numbers. The colour of the first state in that order that has a session: amber for needs input, red for errored and stuck, green for working, neutral for done and for none. The tooltip says the counts in words.                                                                                             |
| Urgent                 | Needs input, errored and stuck (D-1). A stuck session has no sign of life for 3 minutes.                                                                                                                                                                                                                          |
| Cards                  | An urgent session is a card: its title, its age, the pending command, the question or the failure, and its folder. The others are one line each, folded after four.                                                                                                                                               |
| Allow and Deny         | On a card only while Harnu holds its request, with the effect they have in Needs you today.                                                                                                                                                                                                                       |
| Click on a card or row | Opens the session and closes the panel.                                                                                                                                                                                                                                                                           |
| Filter                 | One switch per state, with unfiltered counts. It changes the list only: never the icon, never the opening. When it hides an urgent session the panel says how many, with Show all.                                                                                                                                |
| Opens by itself        | When a session becomes urgent that was not, and it is not a visible session in a focused window. Sessions already urgent when Harnu starts only colour the icon. A state that flickers does not open it twice.                                                                                                    |
| Closes                 | With its `x`, its icon, or Esc while it has the focus; not with a click elsewhere, except on a browser page it covers. It stays closed until another session becomes urgent. One that opened by itself also closes when nothing urgent is left.                                                                   |
| Keyboard focus         | Opening by itself never moves the focus. A browser page it covers is a still picture meanwhile. Keys typed then keep reaching the page when the page can keep the keyboard, and are dropped otherwise; they never reach anything else. A click on the picture closes the panel and gives the page the focus back. |
| Other footer popovers  | Draw above it and do not close it.                                                                                                                                                                                                                                                                                |

**Everything else not drawn**

| Case                                         | Reading                                                                                                                                                                                                                           |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloud session, shelved folder being restored | Drawn in the body of the tab that asked for the session.                                                                                                                                                                          |
| Agent connected to a terminal                | Its icon, with Disconnect, moves from the pane header to the tab. It shows on inactive tabs too. The browser keeps it in its address row.                                                                                         |
| Pane headers                                 | The name and the close button move to the tab. A pane keeps only its own controls, such as the address row or Edit and Copy.                                                                                                      |
| Pane limits                                  | The same numbers: 4 files and 4 canvases, 4 agent terminals and 4 agent browsers per folder. Past 4 files or canvases the oldest one with nothing unsaved and not on screen gives its place; with none, the new one opens anyway. |
| Question card in the Fleet                   | The approved `busy` screen draws "Keep it" and "Hide it" on a question. They are not built (NG-4): the card shows the question and opens the session.                                                                             |
| Floating panels setting                      | Each group is an island.                                                                                                                                                                                                          |

## Slices

One branch and one PR each, stacked on `feat/tabs-shell`, which starts from `rc/sidebar-redesign` with
`main` merged in, so the code editor of PR #416 is already there. Every slice updates the `design.md`
sections and the `docs/user/` pages it makes false. S-1 to S-4 do not change how the main area looks, so
they can ship before the rest. S-5 to S-11 merge into `feat/tabs-shell` and reach the operator together.

### S-1 · Build the tab layout model and its file

Pure functions for the tree, a store per folder, the new file in main, the one-time import of the old side
panes, and the removal with the folder. At startup main lists a folder's browsers from the new file once
that folder's panes were imported, and from `helpers.json` before. No screen uses it yet: the PR carries
the `no-changelog` and `no-user-docs` labels.

- depends-on: —
- substrate: worktree
- files-may-touch: `src/renderer/src/lib/tab-layout.ts`, `src/renderer/src/stores/tabs.ts`, `src/main/tab-layouts-store.ts`, `src/main/user-projects.ts`, `src/main/browser/browser-service.ts`, `src/main/browser/restore-run.ts`, `src/main/browser/restore-plan.ts`, `src/main/index.ts`, `src/preload/index.ts`, `tests/tab-*.test.ts`, `tests/tabs-*.test.ts`, `tests/user-projects*.test.ts`, `tests/browser-*.test.ts`
- produces: tab-layout
- consumes: existing:helpers-store
- acs: AC-1, AC-2, AC-3, AC-4

### S-2 · Show several sessions with one host

`TerminalPane.vue` becomes a host that can be mounted more than once over one shared set of live
terminals. The boot queue, re-adoption and injection handlers leave the component. A Claude pane opened to
the side keeps its type and its saved form, and its body becomes the shared host with its session key.

- depends-on: S-1, S-3
- substrate: worktree
- files-may-touch: `src/renderer/src/components/TerminalPane.vue`, `src/renderer/src/components/HelperPane.vue`, `src/renderer/src/components/HelperStack.vue`, `src/renderer/src/lib/**`, `src/renderer/src/stores/**`, `src/renderer/src/composables/**`, `src/renderer/src/App.vue`, `src/main/pty.ts`, `src/main/fleet-policy.ts`, `src/preload/index.ts`, `tests/**`, `docs/user/sessions.md`, `CHANGELOG.md`
- produces: session-host, visible-sessions
- consumes: tab-layout
- acs: AC-5, AC-6, AC-7, AC-8

### S-3 · Bring the Fleet back as a footer icon and panel

The card list, the order and the filter return from `main` under new names. The icon and the panel work in
today's layout.

- depends-on: —
- substrate: worktree
- files-may-touch: `src/renderer/src/components/FleetPanel.vue`, `src/renderer/src/components/StatusFooter.vue`, `src/renderer/src/lib/fleet-list.ts`, `src/renderer/src/stores/sessions.ts`, `src/renderer/src/stores/layout.ts`, `src/renderer/src/stores/ui.ts`, `src/renderer/src/App.vue`, `src/main/keybindings-core.ts`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`, `tests/fleet-*.test.ts`, `tests/status-footer*.test.ts`, `tests/sidebar-*.test.ts`, `tests/keybindings*.test.ts`, `tests/shortcuts*.test.ts`, `docs/user/sessions.md`, `docs/user/approval-inbox.md`, `CHANGELOG.md`
- produces: fleet-panel
- consumes: existing:fleet-state-verdicts
- acs: AC-9, AC-10, AC-11, AC-12, AC-13

### S-4 · Open the Fleet by itself

Start with a test in the running app: does a browser page keep the keyboard while a layer covers it? The
answer picks one of the two outcomes of the keyboard rule above and is recorded under Amendments.

- depends-on: S-2, S-3
- substrate: worktree
- files-may-touch: `src/renderer/src/lib/fleet-arrival.ts`, `src/renderer/src/lib/native-overlay.ts`, `src/renderer/src/components/FleetPanel.vue`, `src/renderer/src/components/StatusFooter.vue`, `src/renderer/src/stores/sessions.ts`, `src/renderer/src/stores/ui.ts`, `src/renderer/src/App.vue`, `src/main/browser/view-host.ts`, `design.md`, `tests/**`, `docs/user/sessions.md`, `CHANGELOG.md`
- produces: fleet-arrival
- consumes: fleet-panel, visible-sessions
- gated-by: D-1
- acs: AC-14, AC-15, AC-16, AC-17

### S-5 · Draw sessions as tab groups

The split tree, the strips, the split button, closing, maximizing and the saved layout, for sessions and
terminals of the sidebar only. The side panes stay in their stack on the right, and the Topbar stays. Session
tuck and the split orientation setting go.

- depends-on: S-4
- substrate: worktree
- files-may-touch: `src/renderer/src/App.vue`, `src/renderer/src/components/TabGroup.vue`, `src/renderer/src/components/TabStrip.vue`, `src/renderer/src/components/TabLayout.vue`, `src/renderer/src/components/TerminalPane.vue`, `src/renderer/src/components/HelperStack.vue`, `src/renderer/src/components/SessionTuckStrip.vue`, `src/renderer/src/components/SettingsDialog.vue`, `src/renderer/src/components/FolderView.vue`, `src/renderer/src/components/EmptyState.vue`, `src/renderer/src/components/CloudSessionPanel.vue`, `src/renderer/src/components/Topbar.vue`, `src/renderer/src/components/Sidebar*.vue`, `src/renderer/src/stores/**`, `src/renderer/src/lib/**`, `src/renderer/src/composables/**`, `src/renderer/src/styles/main.css`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `src/main/keybindings-core.ts`, `src/main/menu.ts`, `design.md`, `tests/**`, `docs/user/**`, `CHANGELOG.md`
- produces: tab-groups
- consumes: tab-layout, session-host, visible-sessions
- gated-by: D-3
- acs: AC-18, AC-19, AC-20, AC-21, AC-22, AC-23

### S-6 · Turn the side panes into tabs

Every side pane becomes a tab, the old panes are imported, and the helper stack and the Claude pane type go.
The Topbar buttons open their tab in the active group. Until S-7 an agent's tab opens in the active group,
marked and not shown.

- depends-on: S-5
- substrate: worktree
- files-may-touch: `src/renderer/src/App.vue`, `src/renderer/src/components/HelperStack.vue`, `src/renderer/src/components/HelperPane.vue`, `src/renderer/src/components/*Pane.vue`, `src/renderer/src/components/Tab*.vue`, `src/renderer/src/components/AgentConnectionChip.vue`, `src/renderer/src/components/UnsavedChangesDialog.vue`, `src/renderer/src/components/SettingsDialog.vue`, `src/renderer/src/components/Topbar.vue`, `src/renderer/src/stores/**`, `src/renderer/src/lib/**`, `src/renderer/src/composables/**`, `src/renderer/src/styles/main.css`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `src/main/helpers-store.ts`, `src/main/browser/**`, `src/main/keybindings-core.ts`, `src/main/menu.ts`, `src/preload/index.ts`, `design.md`, `tests/**`, `docs/user/**`, `CHANGELOG.md`
- produces: pane-tabs
- consumes: tab-groups
- acs: AC-24, AC-25, AC-26

### S-7 · Place the tabs that agents open

The group, the mark, the limits and the alerts for what the agent verbs open, and the words the agent guide
uses for it.

- depends-on: S-6
- substrate: worktree
- files-may-touch: `src/renderer/src/stores/**`, `src/renderer/src/lib/**`, `src/renderer/src/components/Tab*.vue`, `src/renderer/src/components/Sidebar*.vue`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `src/main/mcp/**`, `src/main/walk/walk-ipc.ts`, `src/main/browser/**`, `design.md`, `docs/harnu-features.md`, `tests/**`, `docs/user/agent-control.md`, `docs/user/browser-pane.md`, `CHANGELOG.md`
- produces: agent-tabs
- consumes: pane-tabs
- gated-by: D-2
- acs: AC-27, AC-28

### S-8 · Open the folder's views as tabs

The Roadmap board, the PR stack and Review leave the full-area slot and read their folder from their tab.

- depends-on: S-7
- substrate: worktree
- files-may-touch: `src/renderer/src/components/RoadmapBoard.vue`, `src/renderer/src/components/Roadmap*.vue`, `src/renderer/src/components/PrStack*.vue`, `src/renderer/src/components/ReviewPane.vue`, `src/renderer/src/components/Review*.vue`, `src/renderer/src/components/Takeover*.vue`, `src/renderer/src/components/Tab*.vue`, `src/renderer/src/components/FolderMenu.vue`, `src/renderer/src/components/FolderView*.vue`, `src/renderer/src/components/Topbar.vue`, `src/renderer/src/App.vue`, `src/renderer/src/stores/**`, `src/renderer/src/lib/**`, `src/renderer/src/composables/**`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`, `tests/**`, `docs/user/**`, `CHANGELOG.md`
- produces: view-tabs
- consumes: agent-tabs
- acs: AC-29, AC-30, AC-31

### S-9 · Arrange the footer and count the tabs

The order and icons of the footer, its focused session, the Activity bell and the badges, and the tab count
of the sidebar. The Topbar loses the bell and the badges.

- depends-on: S-8
- substrate: worktree
- files-may-touch: `src/renderer/src/components/StatusFooter.vue`, `src/renderer/src/components/ActivityBell.vue`, `src/renderer/src/components/Topbar.vue`, `src/renderer/src/components/Sidebar*.vue`, `src/renderer/src/components/GithubBudgetPill.vue`, `src/renderer/src/components/HeapGauge.vue`, `src/renderer/src/App.vue`, `src/renderer/src/stores/**`, `src/renderer/src/lib/**`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`, `tests/**`, `docs/user/**`, `CHANGELOG.md`
- produces: footer-home
- consumes: view-tabs, fleet-panel
- acs: AC-32, AC-33

### S-10 · Remove the Topbar

The two menus of the strip and the remaining homes of the table above.

- depends-on: S-9
- substrate: worktree
- files-may-touch: `src/renderer/src/App.vue`, `src/renderer/src/components/Topbar.vue`, `src/renderer/src/components/TopbarOverflowMenu.vue`, `src/renderer/src/components/Tab*.vue`, `src/renderer/src/components/MissionPill.vue`, `src/renderer/src/components/MissionDropdown*.vue`, `src/renderer/src/components/ExplorerPane.vue`, `src/renderer/src/components/FolderMenu.vue`, `src/renderer/src/components/Sidebar*.vue`, `src/renderer/src/stores/**`, `src/renderer/src/lib/**`, `src/renderer/src/composables/**`, `src/renderer/src/styles/main.css`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `src/main/keybindings-core.ts`, `src/main/menu.ts`, `design.md`, `CLAUDE.md`, `docs/harnu-features.md`, `tests/**`, `docs/user/**`, `CHANGELOG.md`
- produces: no-topbar
- consumes: footer-home
- acs: AC-34, AC-35, AC-36, AC-37, AC-38

### S-11 · Move tabs by mouse and keyboard

Dragging inside a strip, to another group and to an edge to split, the tab shortcuts, reopening, and the
right-click menu of a tab: Close, Close others, Split right, Split down, and the session's own actions.

- depends-on: S-10
- substrate: worktree
- files-may-touch: `src/renderer/src/components/Tab*.vue`, `src/renderer/src/components/SessionMenu.vue`, `src/renderer/src/components/BrowserPane.vue`, `src/renderer/src/lib/**`, `src/renderer/src/stores/**`, `src/renderer/src/App.vue`, `src/renderer/src/composables/**`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `src/main/keybindings-core.ts`, `src/main/menu.ts`, `src/main/browser/**`, `design.md`, `tests/**`, `docs/user/**`, `CHANGELOG.md`
- produces: tab-moves
- consumes: no-topbar
- acs: AC-39, AC-40, AC-41, AC-42, AC-43

### S-12 · Float each tab group on its own

With Floating panels on, each tab group is an island ("Floating panels setting" above): its own border and rounded
corners, `--float-gap` from its neighbours, and the gap is the handle that resizes them. Off, nothing changes.

- depends-on: S-11
- substrate: worktree
- files-may-touch: `design.md`, `docs/specs/2026-12-02-tabs-shell/spec.md`, `src/renderer/src/components/Tab*.vue`, `src/renderer/src/components/BrowserPane.vue`, `src/renderer/src/App.vue`, `src/renderer/src/lib/**`, `src/renderer/src/styles/**`, `src/main/browser/**`, `tests/**`, `docs/user/**`, `CHANGELOG.md`
- produces: floating-groups
- consumes: tab-moves
- acs: AC-44, AC-45, AC-46

## Acceptance criteria

`capture:` proofs are screenshots of the running app (an isolated second instance,
`docs/dev/live-verify-second-instance.md`) compared with the named screen and state of the mockup. The
test files named here are the ones each slice creates. Browser tests live in `tests/e2e/ci/`, the only
folder of them CI runs.

| id    | statement                                                                                                                                                                                                                | proof                                                                                | refines/inherits | covers        |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ | ---------------- | ------------- |
| AC-1  | Splitting, moving, closing and resizing are pure functions that always leave a valid tree: every tab in one group, no empty group except the last one, and a closed tab followed by the one used before.                 | test:tests/tab-layout.test.ts::every operation leaves a valid tree                   | —                | R-2           |
| AC-2  | A damaged layout is repaired on load: unknown or repeated groups are dropped, tabs outside the tree are adopted, and no valid tab is lost.                                                                               | test:tests/tab-layout.test.ts::repairs a damaged layout without losing a tab         | —                | R-3           |
| AC-3  | Two folders changed within the save delay are both saved, quitting right after a change saves it, and removing a folder removes its layout.                                                                              | test:tests/tab-layouts-store.test.ts::saves every change and forgets removed folders | —                | R-3           |
| AC-4  | The side panes of a folder in `helpers.json` are imported once and the file stays byte for byte the same; a pane closed afterwards does not return, and main restores each folder's browsers from the right file.        | test:tests/tabs-store.test.ts::old panes are imported once                           | —                | R-3           |
| AC-5  | Two sessions are on screen at once and both keep printing, take typing and fit their own size; moving one to another host restarts nothing, loses no output and repaints it.                                             | test:tests/session-host.test.ts::two hosts share the live terminals                  | —                | R-2           |
| AC-6  | A session opened to the side is parked, re-adopted after a reload and messaged like any other, and no session is resumed twice.                                                                                          | test:tests/session-host.test.ts::side session has its session key                    | —                | R-2           |
| AC-7  | No session whose tab is active in the folder on screen is ever parked, and one that is not can be.                                                                                                                       | test:tests/visible-sessions.test.ts::sessions on screen are never parked             | —                | R-2           |
| AC-8  | While the window has the focus every visible session is seen, sends no notification, is not spoken and is not in Return here; one that is hidden or covered still does.                                                  | test:tests/visible-sessions.test.ts::visible sessions are seen and quiet             | —                | R-2           |
| AC-9  | The footer has one Fleet icon with no number, in the colour of the first state of the fixed order that has a session, and its tooltip says the counts in words.                                                          | capture:fleet@default                                                                | —                | R-9           |
| AC-10 | A click on the icon opens the panel above the footer, with urgent sessions as cards and the others one line each, folded after four.                                                                                     | capture:fleet@busy                                                                   | —                | R-10          |
| AC-11 | The order button turns the order around inside each state and never across states, and the choice made in the old rail still applies.                                                                                    | test:tests/fleet-list.test.ts::order turns inside each state                         | —                | R-12          |
| AC-12 | The filter hides states from the list only: the icon and the counts ignore it, and a hidden urgent session shows the notice with Show all.                                                                               | capture:fleet@hidden                                                                 | —                | R-12          |
| AC-13 | Allow and Deny are on a card exactly while Harnu holds its request, and a click on a card or row opens the session and closes the panel.                                                                                 | test:tests/fleet-panel.test.ts::actions follow the held request                      | —                | R-10          |
| AC-14 | When a session that is not visible in a focused window starts to need input, fails or gets stuck, the panel opens by itself within 2 seconds, also when the filter hides that state or a full-area view covers the tabs. | test:tests/fleet-arrival.test.ts::opens for a new urgent session                     | —                | R-11          |
| AC-15 | It does not open for sessions already urgent at startup, for a session that ended before the restart, or twice for a state that flickers; closed, it stays closed until another session becomes urgent.                  | test:tests/fleet-arrival.test.ts::opens once per arrival                             | AC-14            | R-11          |
| AC-16 | Opening by itself never moves the focus: text being typed in a terminal, an editor or a dialog arrives whole.                                                                                                            | test:tests/e2e/ci/fleet-arrival.spec.ts::typing is not interrupted                   | AC-14            | R-11          |
| AC-17 | Over a browser page in use the panel opens, no key typed meanwhile reaches anything but that page, and a click on the covered page closes the panel and gives the page the focus back.                                   | test:tests/e2e/ci/fleet-arrival.spec.ts::opens over a browser page in use            | AC-14            | R-11, R-13    |
| AC-18 | The main area shows the groups of the folder on screen, each with its strip and body as the `tab-strip` and `tab-group` parts of the approved screen, at 1280 and 1600.                                                  | capture:shell@default                                                                | —                | R-1, R-2      |
| AC-19 | A group splits to the right and below, groups resize by their dividers, and none gets under 280px by 160px.                                                                                                              | test:tests/e2e/ci/tab-groups.spec.ts::splits both ways and keeps the minimum size    | AC-18            | R-2           |
| AC-20 | Switching folder shows that folder's own groups, and after a restart they come back with their order, sizes and active tabs; a session resumes only when it is shown.                                                    | test:tests/e2e/ci/tab-groups.spec.ts::each folder gets its layout back               | —                | R-3           |
| AC-21 | Closing a session tab leaves the session running, and its row in the sidebar opens it again with nothing lost.                                                                                                           | test:tests/tab-close.test.ts::closing a session tab keeps the session                | —                | R-1           |
| AC-22 | Nothing in a strip moves when the pointer reaches it: the close button has its space at rest, and every item is within 0.75px of the centre of the strip.                                                                | test:tests/e2e/ci/tab-groups.spec.ts::hover moves nothing in the strip               | AC-18            | R-1           |
| AC-23 | With many tabs the strip scrolls, the active tab stays in view and the split button stays in place.                                                                                                                      | test:tests/e2e/ci/tab-groups.spec.ts::a full strip scrolls                           | AC-18            | R-2           |
| AC-24 | Every kind of side pane is a tab that does what the pane did; closing a terminal ends its shell and a file with unsaved changes asks first.                                                                              | test:tests/tab-close.test.ts::each tab type closes as its pane did                   | —                | R-1           |
| AC-25 | A browser is one tab of the strip and keeps its own tabs; moving or hiding its tab does not reload the page, and after a restart it returns with its addresses.                                                          | test:tests/e2e/ci/tab-panes.spec.ts::a browser is one tab and keeps its pages        | —                | R-13          |
| AC-26 | The panes a folder had before the update are in a right-hand group the first time it is opened.                                                                                                                          | test:tests/e2e/ci/tab-panes.spec.ts::old side panes are tabs after the update        | AC-4             | R-3           |
| AC-27 | Every verb that puts a pane on screen opens a tab in its folder with the same answers as before, and never changes the focus, the active group or the tab a group shows.                                                 | test:tests/agent-pane-routing.test.ts::agent tabs never cover or take the focus      | —                | R-2, R-13     |
| AC-28 | A tab an agent opened or wrote to has the mark until it is seen, and reaching a limit never takes away a tab on screen or one with unsaved changes.                                                                      | test:tests/agent-pane-routing.test.ts::marks and limits spare what is on screen      | AC-27            | R-2           |
| AC-29 | The Roadmap board, the PR stack and Review open as focused tabs of the group they were asked from, one each per folder, and stand beside a session after a split; a Review companion opens beside its Review.            | test:tests/view-tabs.test.ts::views are tabs                                         | —                | R-5           |
| AC-30 | Each view keeps its own folder: switching folders or opening the same view elsewhere never changes what an open one shows.                                                                                               | test:tests/view-tabs.test.ts::a view keeps its own folder                            | AC-29            | R-3, R-5      |
| AC-31 | Every door that opened a view, the menus, shortcuts, links and verbs, opens or focuses its tab, and Esc no longer closes it.                                                                                             | test:tests/view-tabs.test.ts::every door focuses the tab                             | AC-29            | R-5           |
| AC-32 | The left side of the footer follows the focused session, also while a file or a browser has the focus, and its right side is icons with tooltips in the order of this spec, the Activity bell in the corner.             | test:tests/status-footer-focus.test.ts::footer follows the focused session           | —                | R-7           |
| AC-33 | A checkout row shows how many tabs its folder has open and nothing at zero, and the row does not change height or move its other items.                                                                                  | capture:shell@default                                                                | —                | R-8           |
| AC-34 | The Topbar is gone, and `+` and the dots open the approved menus on every strip and stay in place when it scrolls.                                                                                                       | capture:shell@views                                                                  | —                | R-1, R-4, R-5 |
| AC-35 | Every action of the Topbar is reachable where the table of this spec puts it, and the removed ones have no shortcut, setting or menu entry left.                                                                         | test:tests/topbar-homes.test.ts::every topbar action has its home                    | —                | R-6           |
| AC-36 | The mission shortcut opens the dropdown for the focused session with and without a mission, also while a file has the focus.                                                                                             | test:tests/topbar-homes.test.ts::mission dropdown opens without a pill               | AC-35            | R-6           |
| AC-37 | File… opens the Explorer with its search focused, and the file picked opens as a tab or focuses the one that shows it.                                                                                                   | test:tests/new-tab-menu.test.ts::file opens through the explorer search              | —                | R-4           |
| AC-38 | With the sidebar hidden, the top-left strip starts with the button that shows it, and on macOS it leaves room for the window buttons; the empty part of the top strips drags the window there.                           | test:tests/topbar-homes.test.ts::top strip takes the window duties                   | AC-35            | R-6           |
| AC-39 | A tab drags to another place in its strip, to another group, and to an edge of a group to split it, with the landing place drawn before the drop; also over a terminal, over a browser page and in a scrolled strip.     | test:tests/e2e/ci/tab-drag.spec.ts::drag reorders, moves and splits                  | —                | R-2           |
| AC-40 | A drag that ends outside the window, by Esc or by losing the window focus leaves the layout as it was and nothing drawn on screen.                                                                                       | test:tests/e2e/ci/tab-drag.spec.ts::an interrupted drag changes nothing              | AC-39            | R-2           |
| AC-41 | The shortcuts for next, previous, close and reopen work from the app, from a terminal and from a browser page, and the browser and the terminals keep the keys this spec leaves to them.                                 | test:tests/tab-shortcuts.test.ts::tab keys work from every focus                     | —                | R-1           |
| AC-42 | F6 walks every group on screen, and a click inside a browser page makes its group the active one.                                                                                                                        | test:tests/tab-shortcuts.test.ts::focus walks and follows the groups                 | AC-41            | R-2           |
| AC-43 | A middle click closes a tab and pastes nothing anywhere.                                                                                                                                                                 | test:tests/e2e/ci/tab-drag.spec.ts::middle click closes and pastes nothing           | —                | R-1           |
| AC-44 | With floating panels on, every group has its own border and rounded corners, and the space between two groups, side by side or one above the other, at any depth of splits, is `--float-gap`, the same as between the sidebar and the groups and at the window edge; no line is drawn between groups at rest. | test:tests/e2e/ci/floating-groups.spec.ts::each group is an island                  | —                | R-2           |
| AC-45 | With floating panels on, the gap between two groups is the resize handle: it drags, shows the grip of the floating layout on hover, resets on a double click, works by keyboard as it does now, and no group goes under its minimum. | test:tests/e2e/ci/floating-groups.spec.ts::the gap is the handle                     | AC-44            | R-2           |
| AC-46 | With floating panels off, the layout is pixel for pixel what it was before S-12, in both themes.                                                                                                                         | capture:shell@default, base of S-12 against its head, dark and light theme          | AC-44            | R-2           |

## Open decisions

| id  | question                                                                                            | options                                                                                     | default                                  | status                                                           |
| --- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------- |
| D-1 | Does a stuck session (no sign of life for 3 minutes) also open the panel and show as a card (R-11)? | yes, as urgent as a failure; no, it is only listed                                          | yes, as urgent as a failure              | resolved · yes, as urgent as a failure · 2026-12-02              |
| D-2 | Where does an agent's new tab go when the folder has a single group (R-2)?                          | a second group on the right, shown there; the same group, with the "new" mark and not shown | a second group on the right, shown there | resolved · a second group on the right, shown there · 2026-12-02 |
| D-3 | What does a click on a folder or checkout with open tabs show (R-3)?                                | its tabs; the Folder View over them, as today                                               | its tabs                                 | resolved · its tabs · 2026-12-02                                 |

The operator approved the spec on 2026-12-02 with the recommended options; each default above is the choice.

## Amendments · Deviations

Append-only after approval.

| date       | kind      | what changed                                                                                                                        | by           |
| ---------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 2026-12-02 | amendment | S-1 and S-3 name their own test files and S-2 waits for both, so no two slices that run at once share a file. No criterion changed. | orchestrator |
| 2026-12-02 | amendment | AC-1: a group that a split opened empty stays until it gets a tab or is closed; every other empty group goes away. | orchestrator |
| 2026-12-03 | amendment | S-4 live test (built app, xvfb, real OS keys): a frozen page cannot keep the keyboard, since its hidden view loses the focus and no webContents holds it. The Keyboard focus rule's second outcome applies: keys typed while the panel covers the page are dropped and reach nothing else. A click on the picture closes the panel and main gives the page the keyboard back at the thaw. No criterion changed. | S-4 builder |
| 2026-12-03 | amendment | S-4 delta 1 (verifier, real app): AC-14, AC-15 and AC-17 unmet. No time window decides an arrival any more: an urgency restored with its old age (first load, a request held since before the start) only colours the icon, and one a live input began after the start opens the panel from the first second. An answer ends the episode, so a new request or failure is a new arrival whatever the time; the 5-minute grace covers only the same request coming back. Opening the panel withdraws that stop's toast, and a click on a covered page keeps its ask for the keyboard until the thaw, with the app dropping keys meanwhile. No criterion changed. | S-4 builder |
| 2026-12-03 | amendment | Keyboard table: F6 and Shift+F6 walk the groups on screen, a browser page included, not the sidebar and the footer, as AC-42, the app and the user docs say. The leader narrowed the line and told the operator. No criterion changed. | leader |
| 2026-12-03 | amendment | S-11 delta 2: the Mission dropdown gives the keyboard back to what had it (a terminal, a file, a page) when Esc or its pill closes it, as every menu does; opened by the keyboard from the pill, it returns to the pill. The leader's call; the dropdown's page test changed with it. | leader |
| 2026-12-03 | amendment | S-12 added with AC-44 to AC-46. The operator tried Floating panels and found one island around all the groups with 1px lines between them, as S-5 built it; the line "Floating panels setting · Each group is an island" had no criterion. No criterion changed. | S-12 builder |
| 2026-12-04 | amendment | BUG-2 (operator decision, spec `docs/specs/2026-12-04-needs-you-owns-input/spec.md`): Needs you owns every session that waits on the operator, a held approval or a question. This revises NG-5 (Needs you stays, and now also lists questions), the Fleet table's "Allow and Deny" row (no card has them; a needs-input card links to its row in Needs you with **Open in Needs you**), the "Opens by itself" row (only a session that fails or gets stuck opens the panel; needs input colours the icon and is a card, and a panel that opened by itself closes when no errored or stuck session is left) and AC-13 (no card has Allow or Deny; a click on a card or row still opens the session and closes the panel). AC-14 and AC-16 now arrive by a failure, not by needs input. | BUG-2 builder |
