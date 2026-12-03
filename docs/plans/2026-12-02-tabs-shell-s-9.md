# Tabs shell S-9 · Arrange the footer and count the tabs — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The footer's left side follows the focused session (also while a file, a terminal, a browser or a view
has the focus) and carries the orchestrator and provider badges beside the model. Its right side is a row of icon
buttons with tooltips, in the spec's order: Fleet, Claude status, the memory gauge, Scheduler, Cleanup, GitHub,
Usage, and the Activity bell in the corner. The Topbar loses the bell and the badges. A checkout row of the sidebar
shows how many tabs its folder has open, nothing at zero, without changing its height or moving its other items.

**Architecture:**

- **One source for the focused session.** `sessions.selectedId` already means "the session tab focused last in the
  folder on screen" (`lib/tab-sync.ts`). The footer keeps reading `sessions.selectedSession`. One gap against the
  spec is fixed in `followLayout`: focusing a non-session tab in a group whose session is hidden behind it falls back
  today to the first group in tree order that shows a session, so the footer jumps to another session. The rule
  becomes: the session the active group shows; else the selected session while it still has a tab in the layout
  (the one focused last); else the first group in tree order that shows one.
- **The right side's order is data.** `lib/footer-items.ts` exports `FOOTER_RIGHT_ORDER` (the eight ids). Every
  right-hand item is a 24×20 icon button (`h-5 w-6`, `rounded-sm`, `hover:bg-surface-2`) with a `title` and an
  `aria-label` and **no visible text and no number**; each carries `data-footer-item="<id>"`. Every item is always
  rendered (a quiet tone and an explaining tooltip when it has nothing to say), so nothing appears later and moves
  its neighbours. State lives in the icon's colour only (same tokens as today's pills).
- **Badges.** The provider-name resolution moves out of `Topbar.vue` into `lib/session-provider.ts`
  (`useSessionProviderName(session)`), read by the footer. The orchestrator flag reads
  `sessions.isSessionOrchestratorOn`. Both render right after the model chip (`data-footer-badge`), only when they
  apply.
- **The bell moves.** `ActivityBell.vue` renders its button as a footer icon (24×20, a 6px `bg-warning` dot at
  rest while the list has rows, no count; the count is in the tooltip) and opens its popover upward
  (`bottom-full right-0 mb-1.5`), above the Fleet panel (`z-50` over `z-40`).
- **The left never pushes the right.** The left cluster is a `min-w-0 flex-1 overflow-hidden` row; the right one is
  `shrink-0`. A longer model name or a new pill on the left never moves an icon.
- **Tab count.** `useTabsStore().tabCountOf(folder)` counts the tabs of a loaded layout. `SidebarTreeFolder.vue`
  loads the layout of each checkout it lists (a failed read leaves the count at zero) and shows
  `Columns2` 11px + the number in `text-text-4`, eyebrow size, tabular, between the label and the value slot, with a
  tooltip ("5 tabs open here"). The row height is fixed by its style; the label already truncates, so only its
  available width changes.

**Tech Stack:** Vue 3.5, Pinia, Tailwind v4 tokens, lucide-vue-next, Vitest + jsdom.

**Spec:** `docs/specs/2026-12-02-tabs-shell/spec.md` (S-9; "The focused session", "Where the Topbar goes", "Footer",
AC-32, AC-33). Mockup `docs/design/tabs-shell/` screen `shell` (`parts/shell.js` `mk-ft`, `parts/tree.js`
`co-tabs`). ADR `docs/adr/0027-tab-layout-per-folder.md`. Earlier plans `docs/plans/2026-12-02-tabs-shell-s-*.md`.

## Global Constraints

- English everywhere except `src/renderer/src/i18n/pt-BR.json`; every new i18n key in `en.json` and `pt-BR.json`.
- `design.md` first: §6 "Footer / status bar", "Activity bell", "Heap gauge", "Scheduler footer pill", "Cleanup …
  Footer pill", "GitHub budget pill", the sidebar checkout row, and the two lines wrong since S-6 (own commit).
- No raw colours or off-system sizes. Every button: `title` through `$t` plus `aria-label`.
- No layout shift: no footer item appears or disappears; the tab count never changes the row's height.
- Tests: `nice -n 19 npx vitest run --minWorkers=1 --maxWorkers=3 <files>`; one heavy job at a time.

## Order of work

1. **Plan** (this file) — commit.
2. **design.md fixes of S-6** — own commit: line ~697 (`pane.expandToWindow`: no pane button any more, Esc and the
   strip's double click exit) and line ~4257 (old side panes are imported into a new right-hand group, not the
   active one).
3. **AC-32 red** — `tests/status-footer-focus.test.ts::footer follows the focused session`:
   - Real sessions + tabs stores, a folder with two groups: group A shows session `s1`, group B holds session `s2`
     and a file tab. Focus `s2`'s tab, then the file tab in B: the footer's left side still shows `s2`'s telemetry
     (model chip). Focus a browser tab: still `s2`. Focus `s1`'s tab: `s1`.
   - The orchestrator badge shows beside the model for an orchestrator session and not for another.
   - The right side: `[data-footer-item]` ids equal `FOOTER_RIGHT_ORDER`, the last one is the bell; each is a button
     with a non-empty `title` equal to its `aria-label` and no visible text.
   - The Topbar has no bell and no badges (`Topbar.vue` source has no `ActivityBell`, no badge keys).
     Commit red, record the failing output.
4. **AC-32 green** — `lib/footer-items.ts`, `lib/session-provider.ts`, the `followLayout` rule, `StatusFooter.vue`,
   `ActivityBell.vue`, `HeapGauge.vue`, `GithubBudgetPill.vue`, `Topbar.vue`; i18n keys; existing footer tests that
   asserted pill text move to the tooltip. Commit per component group, typecheck each.
5. **AC-33 test** — `tests/sidebar-tab-count.test.ts`: a checkout row shows the count of its loaded layout, nothing
   at zero, the row keeps `height` and the value slot. (AC-33's proof is a capture; this test guards it.) Red, then
   green in `stores/tabs.ts` + `SidebarTreeFolder.vue`.
6. **Docs** — `design.md` sections, `docs/user/` (approval-inbox bell, sessions footer + tab count, usage, scheduler,
   cleanup, system-monitor, settings GitHub pill, README), `CHANGELOG.md`.
7. **Look at it** — isolated second instance (`docs/dev/live-verify-second-instance.md`), neutral folders, captures
   of `shell@default` (footer + tab count) at 1280 and 1600, both themes; alignment audit (row centres within
   0.75px, equal baselines, hover moves nothing). `.harnu/evidence/mnt-6272efef/stp-12/` + README.
8. **Merge** `origin/feat/tabs-shell-s8-view-tabs`, run typecheck, lint, build, local pipeline, push, REPORT.

## Tests of each criterion

| AC    | Proof                                                                   | Guard                                          |
| ----- | ----------------------------------------------------------------------- | ---------------------------------------------- |
| AC-32 | `tests/status-footer-focus.test.ts::footer follows the focused session` | existing footer tests updated to read tooltips |
| AC-33 | capture `shell@default`                                                 | `tests/sidebar-tab-count.test.ts`              |

## Risks

- **Changing `followLayout`** touches what the sidebar highlights: after focusing a file in a group whose session is
  hidden, the selection stays on that hidden session (as the spec says), not on a visible one elsewhere. Visibility
  rules (parking, "seen") read the layout, not the selection, so they do not change. Run the S-5..S-8 tab tests.
- **Loading every listed checkout's layout** for the count: `load()` only reads and repairs; nothing iterates loaded
  layouts to mount panes (TabPaneLayer reads the helpers store). A folder with no layout gets an empty one in memory,
  never saved (`update` is the only writer).
- **Tests that mock the sessions store** (`status-footer-telemetry-states`, `footer-telemetry`, …) need the new
  members the footer reads (`isSessionOrchestratorOn`, `findSessionById`); add them to the mocks.
- **The bell's popover opening upward** must fit: 520px max height, capped by the viewport (`max-height:
min(520px, calc(100vh - 80px))`).
