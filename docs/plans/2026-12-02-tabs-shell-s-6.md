# Tabs shell S-6 · Side panes become tabs — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every side pane (terminal, browser, file, canvas, memory, explorer, walk, walks, Review companion) is a
tab of the folder's tab layout; the old panes of `helpers.json` are imported once; the helper stack and the
`claude` pane type go; nothing the operator has open is lost.

**Architecture:** The helpers store stays the runtime registry of panes (dedup, caps, agent terminals, browser and
walk payloads, the remove hooks that end a shell or destroy a browser view), but it stops reading and writing
`helpers.json`: the folder's tab layout is the record. A new sync module mirrors every pane add, removal and
payload change into the layout (one tab per pane, `tab.id === pane.id`) and rebuilds the panes from the layout when a
folder loads. Pane components render once per folder in a pane layer and are **teleported** into the body of the
group that holds their tab, so a move between groups, a split or a tab switch moves the DOM and never remounts it.
Session-like panes (`claude`, the pending fork) become session tabs served by the S-2 session host.

**Tech Stack:** Vue 3.5 (`<Teleport :to :disabled>`), Pinia, Vitest + jsdom, Playwright `_electron` (xvfb).

**Spec:** `docs/specs/2026-12-02-tabs-shell/spec.md` (S-6; "Tabs", "Saved layout"), ADR
`docs/adr/0027-tab-layout-per-folder.md`, the S-5 plan `docs/plans/2026-12-02-tabs-shell-s-5.md`.

## Global Constraints

- English everywhere except `src/renderer/src/i18n/pt-BR.json`; every new i18n key in `en.json` and `pt-BR.json`.
- No raw colours or off-system sizes; tokens from `themes.css`; `design.md` updated first for anything new.
- Every new button: visible text, or `title` (through `$t`) plus `aria-label` (`tests/icon-button-labels.test.ts`).
- No layout shift: a hover-only control reserves its space.
- A layout that fails to load is never saved over: `await tabs.load(folder)` before any `tabs.update`.
- `helpers.json` stays on disk as it is; after the import the renderer never writes it.
- Pane limits stay: 4 files and 4 canvases per folder (oldest clean one gives its place), agent limits in main.
- Tabs opened by an agent, Review companions and unfinished forks do not come back after a restart.
- Until S-7 an agent tab opens in the active group, unfocused (`focus: false`), `openedBy: 'agent'`, with a mark
  that clears the first time it is shown.
- Tests run at most 3 workers: `nice -n 19 npx vitest run --minWorkers=1 --maxWorkers=3 <files>`.

## Review Focus

1. A pane open in a folder whose layout has not loaded yet (an agent `open_file` into a folder not on screen): the
   tab must land after the load, never on an unloaded layout and never overwrite it.
2. A browser page in a group that is covered (takeover, maximized neighbour, Folder View) or not the active tab:
   its native view must be hidden, never painted over the cover.
3. A markdown draft or a canvas with unsaved edits moved to another group or another tab: the same component
   instance must survive (no reload from disk, no lost edit).
4. A dirty file closed from its tab when its pane is not on screen: it must still ask first.
5. A fork or a new session that migrates from its synthetic id to the real one: its tab must follow it.

---

## Where each `HelperPane.vue` action goes

| Action today (place)                                          | After S-6                                                                   |
| ------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Icon + name (header, left)                                    | The tab: glyph + title (`TabStrip.vue`)                                     |
| `AgentConnectionChip` (shell header)                          | The tab of the terminal, active or not (`TabStrip.vue`)                     |
| Expand to window (header button, `pane.expandToWindow`)       | `pane.expandToWindow` on the active group (tabs store `expandedGroup`)      |
| Maximize / restore (header button, `pane.toggleMaximize`)     | Group maximize: strip double click and `pane.toggleMaximize` (S-5)          |
| Close (header X, `pane.close`)                                | The tab's close button; `pane.close` still runs the pane's own close        |
| Header drag = resize the stack                                | Gone: group dividers resize                                                 |
| Companion title, subtitle, Read-only badge (companion header) | Title on the tab; subtitle and badge stay in the pane's own row             |
| Corrective disclosure toggle, Promote (companion header)      | Stay in the pane's own row                                                  |
| OS file drop into the PTY (pane body)                         | Unchanged (pane body)                                                       |
| Focus region `useFocusRegion(pane.id, …)`                     | Unchanged; F6 walks the groups, a group's region is its active tab's region |
| `claude` pane (`TerminalPane` hosted in the pane)             | A session tab in the group on the right (session host)                      |
| `claude-fork-pending` pane                                    | A session tab of the synthetic fork, retargeted when the real id lands      |

The other pane headers (Browser, Markdown, Diagram, Explorer, Memory, GuidedWalk, Walks) lose their name, close,
maximize, expand and resize grip the same way and keep their own controls (address row, Edit/Copy, toolbars).

## Files

| File                                                      | Change                                                                                                                 |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `src/renderer/src/lib/pane-tabs.ts` (new)                 | Pure: `tabKindOfPane`, `tabOfPane`, `paneOfTab`, `isPaneTab`, `retargetSessionTab`, `dropTransientTabs`, `groupBeside` |
| `src/renderer/src/lib/pane-tab-sync.ts` (new)             | `installPaneTabSync()`, `ensurePanes(folder)`, `closePaneTab(folder, tabId)`                                           |
| `src/renderer/src/stores/helpers.ts`                      | No `helpers.json` I/O; pane listener hooks; session panes become session tabs; no stack max/expand/ratios              |
| `src/renderer/src/stores/tabs.ts`                         | `expandedGroup` (expand to window on a group)                                                                          |
| `src/renderer/src/lib/tab-sync.ts`                        | `closeTabOf` routes a pane tab to `closePaneTab`                                                                       |
| `src/renderer/src/components/TabPaneLayer.vue` (new)      | One instance of every pane component of the folder, teleported into its group body                                     |
| `src/renderer/src/components/TabLayout.vue`               | Renders `TabPaneLayer` at the root; expanded group drawn like a maximized one                                          |
| `src/renderer/src/components/TabGroup.vue`                | Registers its body element; hides the session host while a pane tab is active                                          |
| `src/renderer/src/components/TabStrip.vue`                | Glyph, title, agent chip and "new" mark per pane kind                                                                  |
| `src/renderer/src/lib/tab-view.ts` (new)                  | Pure: the strip's view of one tab (`glyph`, `title`, `chip`, `mark`)                                                   |
| `src/renderer/src/components/*Pane.vue`, `HelperPane.vue` | Headers trimmed (table above); `BrowserPane` gains `concealed`                                                         |
| `src/renderer/src/components/HelperStack.vue`             | Deleted                                                                                                                |
| `src/renderer/src/App.vue`                                | No helper stack, main divider, collapse; review-companion slot beside the Review view                                  |
| `src/renderer/src/components/Topbar.vue`                  | Helper-panel toggle goes; pane buttons open tabs (through the store)                                                   |
| `src/renderer/src/lib/pane-ring.ts`                       | Terminal toggle on tabs                                                                                                |
| `src/main/keybindings-core.ts`, `src/main/menu.ts`        | `view.toggleHelper` goes                                                                                               |
| `design.md`, i18n, `docs/user/**`, `CHANGELOG.md`         | Pane tabs                                                                                                              |
| `tests/tab-close.test.ts`                                 | + `each tab type closes as its pane did` (AC-24)                                                                       |
| `tests/e2e/ci/tab-panes.spec.ts` (new)                    | AC-25, AC-26                                                                                                           |
| `tests/pane-tabs.test.ts` (new)                           | The pure mapping                                                                                                       |

## Order of the work

### Task 1: Plan (this file) — commit first

- [ ] Commit `docs/plans/2026-12-02-tabs-shell-s-6.md` (`docs(plans): tabs shell S-6 plan`).

### Task 2: AC-24 red test

**Files:** `tests/tab-close.test.ts` (add a `describe`, never touch the S-5 tests).

`it('each tab type closes as its pane did')`, same fakes as the S-5 tests plus `browserDestroy`, and the pane sync
installed (`installPaneTabSync()`):

- Open one pane of each kind through the helpers store (`addShellHelper`, `addBrowserHelper`,
  `addMarkdownHelper` ×2, `addCanvasHelper`, `addMemoryHelper`, `addExplorerHelper`, `addWalkHelper`,
  `addWalksHelper`, `addReviewCompanionHelper`): each gets a tab with the same id and the matching kind in the
  active group (`terminal`, `browser`, `file`, `canvas`, `memory`, `explorer`, `walk`, `walks`,
  `review-companion`).
- Close each through `closeTabOf(FOLDER, id)`: the tab and the pane are gone; the remove handlers ran with the id
  (that is what ends the shell); `browserDestroy` was called with the browser's id.
- A file marked dirty (`setDraftDirty`) closed from its tab stays, a warning toast with an action shows; running
  the action closes it.

- [ ] Write it; run `nice -n 19 npx vitest run --minWorkers=1 --maxWorkers=3 tests/tab-close.test.ts`; expect FAIL
      (no `pane-tab-sync` module); commit `test(tabs): each tab type closes as its pane did (red)`.

### Task 3: pure mapping

`lib/pane-tabs.ts`:

- `tabKindOfPane(type) → TabKind | null`: shell→terminal, markdown→file, canvas, memory, explorer, walk, walks,
  browser, review-companion keep their name; claude and claude-fork-pending → `session`.
- `tabOfPane(pane, origin?) → TabInput`: `id = pane.id`; `target` = `filePath` / `folder` / `root` / walk's
  `payload.walkId`; `payload` = the pane's persisted fields (`cwd`, `payload`, `initialMode` excluded); a browser's
  payload is the pane payload itself (main's `browserStacks` reads it); `openedBy` = `'agent'` for an agent pane.
- `paneOfTab(tab, folder) → AnyHelperPane | null` (inverse; `null` for session, views and unknown kinds).
- `retargetSessionTab(layout, fromId, toId)`, `dropTransientTabs(layout)` (agent-opened, review-companion,
  synthetic session targets), `groupBeside(layout, groupId) → { layout, groupId }` (the next group right in tree
  order, else a new empty group split right).
- Tests in `tests/pane-tabs.test.ts`; commit.

### Task 4: sync + store (AC-24 green)

- helpers store: `registerPaneListener({ opened(folder, pane, how), removed(folder, id), changed(folder, pane) })`;
  `addHelper` calls `opened` for a new pane and a dedup hit (`how = { focus: origin !== 'agent' }`), removals call
  `removed`, `patchBrowserPayload` / `setWalkRun` call `changed`. `hydrate`/`flush`/`helpersSet` go; `ensureLoaded`
  delegates to the sync. `addResumeHelper` / `addForkHelper` / `promoteReviewCompanion` open session tabs.
- `pane-tab-sync.ts`: queues per folder behind `ensurePanes(folder)` = `await tabs.load` → once per run
  `tabs.importHelperPanes` → `dropTransientTabs` → panes rebuilt from the tabs. `closePaneTab` runs the pane's
  registered close (`closeRegion`) or, unregistered, the same guard (dirty → warning toast with Discard).
- `tab-sync.closeTabOf` sends pane tabs to `closePaneTab`. Migrate handler retargets session tabs.
- [ ] Run the AC-24 test green, plus every test that imports the helpers store; commit.

### Task 5: AC-25 / AC-26 red e2e

`tests/e2e/ci/tab-panes.spec.ts`, built app, throwaway `HOME`, folders `api-gateway`, `web-api`:

- `old side panes are tabs after the update`: a seeded `helpers.json` with a shell, a markdown file and a browser
  for `api-gateway`; open the folder: a right-hand group holds three tabs with the panes' ids; `tab-layouts.json`
  has `importedHelpers: true`; `helpers.json` unchanged byte for byte.
- `a browser is one tab and keeps its pages`: open a browser tab, add a second page in it; the strip holds one
  browser tab; move the tab to another group and switch away and back: the page's `webContents` id and its
  load count do not change (no reload); restart: the tab comes back with both addresses.
- [ ] Commit red (`npm run build` first; run under xvfb).

### Task 6: render the pane tabs (AC-25, AC-26 green)

- `TabGroup` registers its body (`data-tab-body`) in a reactive map in `pane-tab-sync`; `TabPaneLayer` (root
  `TabLayout`) renders each pane of the folder once in `<Teleport :to="body" :disabled="!body">`, `v-show` when it
  is its group's active tab; `BrowserPane` gets `concealed` (group covered or layout covered).
- `App.vue`: helper stack, main divider, collapse watchers, `view.toggleHelper` go; `ensurePanes(tabsFolder)`;
  the Review takeover gets a right slot that the companion is teleported into while the Review is open.
- `TabStrip` glyph/title/chip/mark (`lib/tab-view.ts`).
- Pane headers trimmed; `HelperStack.vue` deleted; the `claude` pane type removed from the registry/components.
- [ ] e2e green; commit in small steps, each with `npm run typecheck` passing.

### Task 7: old tests, docs, QA, gates

- Update the tests that pin the stack (`pane-expand`, `pane-ring`, `app-dividers`, `helper-pane-*`,
  `browser-pane-persist-store`, `markdown-initial-mode-persist`, `agent-pane-routing`, `floating-panels`, …):
  where the behaviour moved, assert the new place; never delete an assertion on behaviour that still exists.
- `design.md` §6 "Tab groups" (pane tabs, glyphs, chip on tab), i18n, `docs/user/` (tabs page), `CHANGELOG.md`
  (2026-12-03).
- Visual QA (mockup `docs/design/tabs-shell/`), alignment audit, both themes at 1280 and 1600, captures in
  `.harnu/evidence/mnt-6272efef/stp-9/` with a README.
- typecheck, lint, build, `scripts/ci/local-pipeline.sh --fast --base origin/feat/tabs-shell-s5-tab-groups`,
  e2e; push; `.harnu/REPORT.md`; report to the leader.

## The test of each criterion

| AC    | Proof                                                                      |
| ----- | -------------------------------------------------------------------------- |
| AC-24 | `tests/tab-close.test.ts::each tab type closes as its pane did`            |
| AC-25 | `tests/e2e/ci/tab-panes.spec.ts::a browser is one tab and keeps its pages` |
| AC-26 | `tests/e2e/ci/tab-panes.spec.ts::old side panes are tabs after the update` |

## Risks

- **Teleport target lifetime.** A group that goes away in the same patch as its pane moves: the pane layer renders
  after the tree, and a missing body parks the pane (`disabled`) instead of unmounting it.
- **Native browser views.** `visibility: hidden` keeps a rect, so a covered group must pass `concealed`; checked
  after a split, a divider drag, a maximize, a folder switch and a tab switch.
- **Review companion before S-8.** Review is still a takeover; the companion is teleported into a slot beside it so
  T245 keeps working. S-8 makes Review a tab and removes the slot.
- **Old tests.** Many pin the stack; each change is listed in the report.
- **CPU.** Three workers, one heavy job at a time.
