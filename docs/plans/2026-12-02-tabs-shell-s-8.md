# Tabs shell S-8 · Open the folder's views as tabs — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Roadmap board, the PR stack and Review leave the full-area slot. Each is a tab of the folder it was
asked from (one of each per folder), opened focused in the active group, that stands beside a session after a split
and reads its folder from its tab, never from a store of the whole app. Every door opens or focuses the tab; Esc no
longer closes it.

**Architecture:** A view is a tab of kind `roadmap`, `pr-stack` or `review` (kinds S-1 already declared). The tab has
no `target`, so `targetKey` keeps one of each per layout, and its `payload` holds what the view shows:
`{ folderPath, repoLabel }` for the board and the PR stack, `{ folderPath, cardSlug, prNumber }` for Review. The folder
in the payload is usually the layout's folder; a Review asked for by a PR stack card shows that PR's worktree from the
PR stack's own layout. A new module `lib/view-tabs.ts` holds the pure mapping and the opener; the ui store keeps its
named openers (`openRoadmap`, `togglePrStack`, `openReview`, …, ~20 call sites) and forwards them to the opener through
a registration seam (`registerViewTabs`), as it already does for the Review-closed handlers, so the store never imports
the tab sync. `TabPaneLayer.vue` renders each view tab once and teleports it into its group body, exactly as it does the
side panes: a move between groups moves the same component, which keeps its scroll and what was typed. A view gets its
folder and params as props and a `concealed` flag; concealed (not the shown tab of its group, or covered), it stops its
timers and its `gh` polling.

**Tech Stack:** Vue 3.5 (`<Teleport :to :disabled>`, `provide`/`inject`), Pinia, Vitest + jsdom.

**Spec:** `docs/specs/2026-12-02-tabs-shell/spec.md` (S-8; "Tabs": What is a tab, One tab per target, Opened by the
operator, Opened beside, Close another tab), ADR `docs/adr/0027-tab-layout-per-folder.md`, S-6 plan
`docs/plans/2026-12-02-tabs-shell-s-6.md`, S-7 plan `docs/plans/2026-12-02-tabs-shell-s-7.md`.

## Global Constraints

- English everywhere except `src/renderer/src/i18n/pt-BR.json`; every new i18n key in `en.json` and `pt-BR.json`.
- No raw colours or off-system sizes; `design.md` updated first for anything new (§6 "Tab groups", "Takeover").
- Every new button: visible text, or `title` (through `$t`) plus `aria-label`.
- No layout shift: a hover-only control reserves its space.
- `await tabs.load(folder)` (through `ensurePanes`) before any `tabs.update`.
- Only the board, the PR stack and Review become tabs. Cleanup, Scheduler, Containers, System Monitor and the Usage
  dashboard stay full-area views over the groups (NG-7); the groups count as covered while one is open.
- A hidden view tab costs nothing: no timer and no `gh` call while it is not on screen.
- Tests: `nice -n 19 npx vitest run --minWorkers=1 --maxWorkers=3 <files>`; one heavy job at a time.

## Review Focus

1. A Review asked for by a PR stack card for another worktree: the tab lands in the PR stack's layout and group,
   shows that worktree, and its companion opens beside it in the same layout.
2. The board and Review open side by side in two groups of one folder share the roadmap store: the board re-reads its
   own folder whenever it is shown and the store holds another one.
3. A view tab hidden behind another tab of its group, covered by a full-area view or by a maximized neighbour: its
   timers and the PR stack poll stop, and start again (with one fresh read) when it is shown.
4. Esc inside a view: a dialog or a menu inside it still closes; the Review's selection Esc still clears, but only
   while the Review has the focus, so a terminal beside it keeps its Esc.
5. Closing the Review tab closes the companion of that folder only; closing any other tab never touches it.

## Shared state, and what happens to each piece

Today the three views read one `ui.activeView` for the whole app. As tabs, each reads its own tab. Only the folder on
screen has its groups mounted, so at most one instance of each view is mounted at a time, but two views of one folder
can be on screen together.

| Shared state today                                                 | After S-8                                                                                                  |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `ui.activeView` (one view, one folder, for the app)                | Gone for these three; each tab's `payload` holds its folder and params                                     |
| `ui.roadmap` / `ui.prStack` / `ui.review` projections              | Gone; the views take props from the pane layer                                                             |
| Takeover header slots `#takeover-shell-icon/-actions` (global ids) | Each view tab's own header row, provided to the view (`VIEW_HEADER`); the ids stay for the full-area views |
| Roadmap store: one folder's cards, WIP poll every 30 s             | The board re-opens its folder when shown and the store holds another; the WIP poll runs only while shown   |
| Roadmap filters (localStorage per repo key)                        | Already per repo: unchanged                                                                                |
| PR stack store: one repo's snapshot, one `gh` poll timer           | `stop()` while concealed, `start()` when shown (a read only when the last is older than the poll interval) |
| PR stack filter and node positions                                 | Already keyed by repo path: unchanged                                                                      |
| PR stack pan, zoom, open card, tray                                | Reset on a repo change as today, so one folder never shows another's                                       |
| Review store: one snapshot, expanded files, viewed marks           | Loaded by the mounted Review from its props; reset when it unmounts (as today)                             |
| Review selection: one live selection, sent to "the" companion      | Unchanged (`reviewCompanionSessionId()` reads the folder on screen, which is the Review's host)            |
| `disposeReviewCompanions()` (every folder) on the Review closing   | `disposeReviewCompanions(folder)`: closing a folder's Review tab ends that folder's companion only         |
| Review clock (30 s) and the board/PR stack clocks                  | Stopped while concealed                                                                                    |
| Review Esc (document capture): clears the selection anywhere       | Acts only while the Review has the focus; a standalone Review (tests) keeps the old reach                  |

## Doors (every one opens or focuses the tab)

| Door                                                                    | Calls                                                       |
| ----------------------------------------------------------------------- | ----------------------------------------------------------- |
| Folder menu: Roadmap board, PR Stack                                    | `ui.openRoadmap`, `ui.openPrStack`                          |
| Session menu: Roadmap board                                             | `ui.openRoadmap`                                            |
| Folder View: Roadmap board, PR Stack                                    | `ui.openRoadmap`, `ui.openPrStack`                          |
| Topbar buttons and `view.roadmap` / `view.prStack` / `view.review` keys | `useFolderActions.toggleRoadmap/PrStack`, `ui.toggleReview` |
| PR link in a terminal                                                   | `ui.openPrStack` (`lib/session-host.ts`)                    |
| A PR stack card's Review                                                | `ui.openReview(folder, null, pr, { from: host folder })`    |
| Activity rows and notifications                                         | `ui.openNavigableView('roadmap' / 'prStack' / 'review')`    |
| Verbs                                                                   | None opens these views today (searched `src/main/mcp`)      |

A toggle that found its view on screen used to close it; now every door opens or focuses (AC-31). A view that closed
itself on an action: the board after a dispatch or "open session", the PR stack after "open worktree", now stay as tabs
and the thing opened gets the focus. The Review still closes its own tab when its review ends (Close card, Bounce back,
Promote), and with it its companion. "Terminal here" opens the terminal tab and leaves the Review open. A Review
re-pointed at another card, PR or folder ends its companion (it read the previous diff), as re-opening the takeover
did; focusing it again with the same target does not.

## Files

| File                                                          | Change                                                                                                                                           |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/renderer/src/lib/view-tabs.ts` (new)                     | Pure: `VIEW_TAB_KINDS`, `isViewTab`, `viewTabInput`, `openViewTab`, `viewOfTab`; effectful: `installViewTabs`, `openViewTabOf`, `closeViewTabOf` |
| `src/renderer/src/stores/ui.ts`                               | `roadmap`/`prStack`/`review` leave `ViewId` and the registry; openers forward to `registerViewTabs`; `NavigableViewId` keeps them                |
| `src/renderer/src/components/TabPaneLayer.vue`                | Draws view tabs through `TabViewShell` and teleports them; review companion slot goes                                                            |
| `src/renderer/src/components/TabViewShell.vue` (new)          | A view's own header row (icon and actions landing zones, no title, no close) and its focus region                                                |
| `src/renderer/src/components/TabStrip.vue`, `lib/tab-view.ts` | Glyph and title of a view tab                                                                                                                    |
| `src/renderer/src/components/TabGroup.vue`                    | A shown view tab takes the keyboard like a pane tab                                                                                              |
| `src/renderer/src/lib/tab-sync.ts`                            | Closing a view tab; a Review tab ends its folder's companion                                                                                     |
| `src/renderer/src/lib/pane-tab-sync.ts`                       | A companion opens beside the group of its Review; `REVIEW_SLOT` goes                                                                             |
| `src/renderer/src/stores/helpers.ts`                          | `disposeReviewCompanions(folder?)`, `reviewCompanionSessionIdOf(folder)`                                                                         |
| `src/renderer/src/stores/review-selection.ts`                 | The companion of the Review's own folder                                                                                                         |
| `src/renderer/src/stores/pr-stack.ts`                         | `start` skips the read when fresh                                                                                                                |
| `RoadmapBoard.vue`, `PrStackCanvas.vue`, `ReviewPane.vue`     | Props, injected header, pause while concealed, self-close decisions, Review keys scoped                                                          |
| `TakeoverHost.vue`, `App.vue`                                 | The three views and the companion slot go                                                                                                        |
| `Topbar.vue`, `composables/useFolderActions.ts`               | Buttons open or focus; active state from the tab on screen                                                                                       |
| `design.md`, i18n, `docs/user/**`, `CHANGELOG.md`             | View tabs                                                                                                                                        |
| `tests/view-tabs.test.ts` (new)                               | AC-29, AC-30, AC-31                                                                                                                              |
| `tests/tab-groups-terminals.test.ts`                          | The random walk opens, moves and closes view tabs too                                                                                            |
| Old tests that pin the takeovers                              | Where the behaviour moved, assert the new place                                                                                                  |

`HelperPane.vue` (Promote ends the review) is outside the scope line: it calls `ui.closeReview()`, whose meaning moves
from "close the takeover" to "close the Review tab of this folder"; the call gains the folder argument.

## Order of the work

### Task 1: Plan — commit first

- [ ] Commit this file (`docs(plans): tabs shell S-8 plan`).

### Task 2: AC-29 red test

`tests/view-tabs.test.ts`, `describe('view tabs (AC-29)')`, the fakes of `tests/tab-close.test.ts` plus the pane tab
sync, `it('views are tabs')`:

- Folder `/work/acme` on screen with session `s1` in `g-1`. `ui.openRoadmap(F, 'acme')`: a `roadmap` tab right of the
  session, the active tab of `g-1`, `g-1` active, payload `{ folderPath: F, repoLabel: 'acme' }`; again: still one.
- Same for `ui.openPrStack` and `ui.openReview(F, 'card-1')`: one each.
- Split `g-1` right with the Review shown: the Review is in `g-2`, shown; the session tab, shown in `g-1` again, stands
  beside it.
- `helpers.addReviewCompanionHelper(F, F)` with the Review in `g-2`: the companion opens in a new group right of `g-2`,
  focused, and the Review is still shown in `g-2`.
- Mounted `TabLayout` for F (view components stubbed): each view tab is drawn inside its group's body, the shown one
  visible, with `folderPath` as a prop.

- [ ] Run; expect FAIL (`openRoadmap` opens a takeover). Commit `test(tabs): views are tabs (red)`.

### Task 3: view tabs (AC-29 green)

- `lib/view-tabs.ts`:
  - `VIEW_TAB_KINDS = ['roadmap', 'pr-stack', 'review']`, `isViewTab(tab)`.
  - `viewTabInput(kind, params) → TabInput` (no target, payload = params).
  - `openViewTab(layout, input, opts?: { groupId? }) → TabLayout`: a layout with a tab of that kind focuses it and
    replaces its payload; else `openTab` focused in `opts.groupId` or the active group.
  - `viewOfTab(tab, hostFolder)` → the view's props (`folderPath` falls back to the host folder).
  - `openViewTabOf(hostFolder, kind, params, opts?: { groupId? })`: close a full-area view, release a held Folder View,
    `ensurePanes(hostFolder)`, bring the folder on screen (`sessions.selectFolder` when another folder is), then
    `tabs.update(openViewTab)`.
  - `closeViewTabOf(hostFolder, kind)`, used by the Review's own end.
  - `installViewTabs()`: `ui.registerViewTabs({ open, close })`.
- ui store: remove the three ids from `ViewId`, `ViewParams`, the registry and the projections; `openRoadmap`,
  `openPrStack`, `openReview`, the toggles and `openNavigableView` forward to the registered opener. `closeReview(host)`.
- `TabPaneLayer`: a second list, the view tabs of the layout, each in a `TabViewShell` teleported to its group body,
  `v-show` when shown, `concealed` like the panes. `TakeoverHost` / `App.vue` lose the three views and the slot.
- `pane-tab-sync`: a companion opens beside the group of the Review tab (`openBeside(l, input, reviewGroup)`).
- `tab-sync.closeTabOf`: a view tab closes (no pane); a Review tab disposes its folder's companions.
- `TabStrip` / `tab-view.ts`: glyphs `KanbanSquare`, `GitPullRequest`, `CheckSquare`; titles `roadmap.title`,
  `prStack.title`, `review.title`; tooltip with the repo label or folder.
- `TabGroup.onShow`: a view tab focuses its region.
- [ ] AC-29 green, plus `tests/tab-close.test.ts`, `tests/agent-pane-routing.test.ts`; commit in small steps.

### Task 4: AC-30 red test

`it('a view keeps its own folder')`:

- Two folders `/work/acme` and `/work/portal`. Open Review for `card-1` in acme; select portal and open Review for
  `card-2` there: acme's Review tab still says `card-1`, portal's `card-2`.
- Open the board in both: each tab's payload holds its own folder.
- From acme's PR stack, a card's Review for `/work/acme-wt` (a worktree): the tab is acme's Review tab, now showing
  `/work/acme-wt`; portal's is untouched.
- Mount acme's layer with the views stubbed: the stubs get `folderPath` from their tab; select portal: portal's stubs get
  portal's folder; the acme ones are gone (unmounted), nothing of acme's is read on portal.
- Concealed: a view tab behind another tab gets `concealed: true`; shown, `false`.
- PR stack store: `start` on the same repo within the poll interval reads nothing; `stop` clears the timer.

- [ ] Run; expect FAIL (no `view-tabs` module / props). Commit `test(tabs): a view keeps its own folder (red)`.

### Task 5: views read their tab (AC-30 green)

- `RoadmapBoard`, `PrStackCanvas`, `ReviewPane`: props `folderPath`, `repoLabel` / `cardSlug`, `prNumber`, `hostFolder`,
  `concealed`; header teleports to the injected `VIEW_HEADER` targets, else the takeover ids (standalone tests).
- Pause while concealed: the board's WIP timer, the PR stack (`store.stop()` / `store.start()`), the Review clock.
- The board re-opens its folder when shown and the store holds another.
- Review: companion through the host folder; `selection` reads the companion of the host folder.
- Tests that mount a view standalone pass the props instead of `ui.open*`.
- [ ] AC-30 green; the review, roadmap and PR stack test files; commit.

### Task 6: AC-31 red test

`it('every door focuses the tab')`:

- For each door of the table above (called as the door calls it), twice, from a session tab: the view's tab exists
  once, is the shown tab of the active group, and the folder is on screen. A toggle on a shown view keeps it open.
- A notification for another folder brings that folder on screen with the view focused.
- Esc: `closeTakeoverBinding(ui)` is not enabled while only a view tab is open (it still closes Cleanup); after a
  window Escape the tab is still there.
- [ ] Run; expect FAIL (toggles close). Commit `test(tabs): every door focuses the tab (red)`.

### Task 7: doors (AC-31 green)

- Toggles open or focus; `Topbar` active states read the tab shown in the active group; `useFolderActions`.
- Self-closes as decided above; Review's keys scoped to its focus.
- [ ] AC-31 green; commit.

### Task 8: random walk, old tests, docs, QA, gates

- `tests/tab-groups-terminals.test.ts`: the walk also opens the three views, moves, splits and closes them; invariant:
  one of each per layout, every view tab in one group, a closed Review leaves no companion.
- Update the tests that pin the takeovers (`view-registry`, `takeover-toggle`, `takeover-esc*`, `folder-selection`,
  `topbar-folder-actions`, `review-companion*`, `pr-stack-card-review`, `review-pane-*`, `folder-view`,
  `terminal-pane-always-mounted`, `canvas-edit`, `command-palette-app`, …): assert the new place; never delete an
  assertion whose behaviour still exists.
- `design.md` §6 ("Tab groups": view tabs; "Takeover dismissal": the three leave), i18n, `docs/user/` (roadmap, PR
  stack, review, tabs pages), `CHANGELOG.md` (2026-12-03).
- Captures (both themes, 1280 and 1600): the board as a tab beside a session, the Review with its companion, a strip with
  view tabs; alignment measured; `.harnu/evidence/mnt-6272efef/stp-11/` with a README.
- typecheck, lint, build, `scripts/ci/local-pipeline.sh --fast --base origin/feat/tabs-shell-s7-agent-tabs`; push;
  `.harnu/REPORT.md`; report to the leader.

## The test of each criterion

| AC    | Proof                                                  |
| ----- | ------------------------------------------------------ |
| AC-29 | `tests/view-tabs.test.ts::views are tabs`              |
| AC-30 | `tests/view-tabs.test.ts::a view keeps its own folder` |
| AC-31 | `tests/view-tabs.test.ts::every door focuses the tab`  |

## Risks

- **Store sharing in one folder.** The board and a Review of another worktree of the same repo both drive the roadmap
  store; they read the same repo's cards, and the board re-opens its own folder when shown.
- **Teleported header slots.** A view mounted standalone (tests) still finds the takeover ids; inside a tab it finds its
  own row. Two views on screen never share a slot.
- **The old tests.** Many pin the takeover mutex for these three views; each change is listed in the report.
- **Topbar.** It stays until S-10; its view buttons stop being toggles and light while the view is the shown tab of the
  active group.
