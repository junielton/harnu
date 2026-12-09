---
status: approved
date: 2026-12-09
tier: medium
---

# Agent-pane badge: a click takes you to the new pane

## Problem

The repo-group header in the sidebar shows an accent badge ("2 new panes from the agent, not yet seen") when an
agent opened panes in one of the repo's folders while the operator looked elsewhere. Today the badge is a `<span>`
inside the folder-name `<button>` (`RepoGroupHeader.vue`), so clicking it only selects the repo's primary folder
(`main`). It never brings the new tab forward: the tab may live in another worktree of the repo, or behind another
tab in its group. The badge count (`helpers.unseenAgentPaneCount`) is also a separate counter that is cleared
wholesale when the folder becomes current, while the per-tab "new" dot (`unseenAgentTabs` in
`lib/pane-tab-sync.ts`) stays until the tab is actually shown. The two disagree.

### Decision (operator-approved mockup, option D)

Mockup: `docs/design/agent-pane-badge-click/mockup.html` (option D).

- **Left click** on the badge = jump to the **newest** unseen agent tab of the repo group: select its folder (the right
  worktree), show that tab in its group and make the group active. The tab is then seen: its dot goes and the badge
  count drops by one. Clicking again goes to the next newest, until the badge is gone.
- **Right click**, the context-menu key, or **Shift+Enter** on the focused badge opens a small popover anchored to the
  badge listing every unseen agent tab of the group, newest first: tab title, folder branch, age ("40s ago").
  Clicking (or Enter on) a row jumps there exactly like the left click. Esc closes it and returns focus to the badge.
- **Tooltip / aria-label**: "Show newest new pane (n of N)" plus the newest tab's title and branch. When 2 or more are
  unseen, a second line names the gesture: "Right-click for the list".
- **One source of truth**: the badge count is the number of tabs in the group's folders that carry the "new" mark
  (`unseenAgentTabs`), so the number always matches the dots on screen. The old `unseenAgentPanes` counter no longer
  drives the badge (remove it, or keep it only if something else still reads it). The coalesced OS alert keeps working.
- **Layout**: the badge becomes its own `<button>` placed outside the folder-name button (a button inside a button is
  invalid HTML). It sits in a fixed-width lane so the row does not shift when it appears, its count changes, or it
  disappears (see the no-layout-shift rule). Its visual size stays as today; the hit area may extend via `::after`
  without growing the row.
- **Focus**: when the last unseen tab is consumed and the badge unmounts, keyboard focus goes to the folder-name
  button.

## Acceptance criteria

| id   | statement                                                                                                      | proof         |
| ---- | -------------------------------------------------------------------------------------------------------------- | ------------- |
| AC-1 | Left click on the badge selects the folder holding the newest unseen agent tab and shows that tab in its group | test + visual |
| AC-2 | After the jump the tab's "new" dot is gone and the badge count drops by one; repeated clicks walk newest-first | test + visual |
| AC-3 | Badge count equals the number of "new"-marked tabs across the group's folders, at every moment                 | test          |
| AC-4 | Right click, context-menu key and Shift+Enter open the list popover; a row jumps; Esc closes and refocuses     | test + visual |
| AC-5 | Tooltip and aria-label read "Show newest new pane (n of N)" + title and branch; gesture line only when 2+      | test          |
| AC-6 | The badge is a separate button (no nested buttons) and the header row does not shift when it appears or goes   | test + visual |
| AC-7 | When the badge unmounts after the last jump, focus lands on the folder-name button                             | test          |
| AC-8 | New strings exist in both `en.json` and `pt-BR.json`; `design.md` §6 documents the badge button and popover    | review        |

### Files may touch

`src/renderer/src/components/RepoGroupHeader.vue`, a new `src/renderer/src/components/AgentPaneBadgePopover.vue`
(or similar), `src/renderer/src/stores/helpers.ts`, `src/renderer/src/lib/pane-tab-sync.ts` (record when each tab was
marked, for newest-first ordering and age), `src/renderer/src/lib/tab-sync.ts` (reuse `focusTabOf`),
`src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`, `CHANGELOG.md`,
`docs/user/` (the page describing the sidebar badge), tests under `tests/`, and this spec plus the mockup under
`docs/specs/2026-12-09-agent-pane-badge-click/` and `docs/design/agent-pane-badge-click/`.

### Out of scope

The tab strip's own "new" dot rendering, the OS alert text, agent-side verbs (`open_file`, `browser_open` …), and
any other sidebar signal (blocked, orchestrator crown).
