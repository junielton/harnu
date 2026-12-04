# Tabs shell S-7 · Place the tabs that agents open — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** What an agent opens (`open_file`, `draw_canvas`, `spawn_terminal`, `browser_open`, `walk_open`, a session
opened to the side) becomes a tab in its folder that never takes the focus, never changes the active group and never
covers what a group shows; it carries the "new" mark until it is seen, also when the agent writes to a tab that is
already there.

**Architecture:** One pure placement function decides the group (`lib/agent-tabs.ts`): the group used last that is not
the active one, or, with a single group that shows something, a new group on the right (D-2). The tabs store keeps the
order in which each folder's groups were used, in memory. The pane-tab sync routes every agent-origin open through the
placement, sets the mark, and listens to main's agent activity (`terminal:activity` writes, `browser:activity`
`driving`) to mark a tab an agent wrote to. A tab group clears the mark only while it shows the tab uncovered. Where a
placement re-renders the group the operator works in (D-2 split), the element that had the keyboard gets it back
before any key can arrive.

**Tech Stack:** Vue 3.5, Pinia, Vitest + jsdom, Playwright `_electron` (xvfb).

**Spec:** `docs/specs/2026-12-02-tabs-shell/spec.md` (S-7; "Tabs" → "Opened by an agent", "Pane limits", D-2), ADR
`docs/adr/0027-tab-layout-per-folder.md`, S-6 plan `docs/plans/2026-12-02-tabs-shell-s-6.md`.

## Global Constraints

- English everywhere except `src/renderer/src/i18n/pt-BR.json`; a new i18n key goes in `en.json` and `pt-BR.json`.
- Opened by an agent: "Never takes the focus, never changes the active group and never covers what a group shows. It
  goes to the group used last that is not the active one, as a tab with a "new" mark that clears when it is seen. With
  a single group, a second one opens on the right and shows it (D-2). A target that already has a tab only gets the
  mark. In a folder that is not on screen, the sidebar badge and the alert stay as today."
- Pane limits: "4 files and 4 canvases, 4 agent terminals and 4 agent browsers per folder. Past 4 files or canvases the
  oldest one with nothing unsaved and not on screen gives its place; with none, the new one opens anyway."
- The answer of every verb keeps its shape and values: the pane id a verb returns is the id of its tab.
- Tabs opened by an agent do not come back after a restart (unchanged, `dropTransientTabs` for terminals).
- Tests: `nice -n 19 npx vitest run --minWorkers=1 --maxWorkers=4 <files>`; one heavy job at a time.

## Review Focus

1. The operator types in a terminal of the only group when an agent opens a file: the D-2 split re-renders that group;
   the keys typed before, during and after arrive whole in the terminal (e2e step "a terminal").
2. The operator types into a browser page when an agent opens a file in the same folder: the page keeps the keyboard
   and every key (e2e step "a browser page").
3. The active group is maximized when an agent tab arrives: it stays maximized and the tab waits, marked, under it.
4. A folder not on screen: the D-2 split still happens in its layout, the tab is marked (shown in its group but never
   seen), and the sidebar badge and the coalesced alert behave as before.
5. A renderer reload re-announces an agent terminal (`redispatch`): it is placed again but gets no mark and no badge.

## Files

| File                                                        | Change                                                                                                   |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `src/renderer/src/lib/tab-layout.ts`                        | + `openTabInNewGroup(layout, input, beside, opts)`: pure, a new group right of `beside`                  |
| `src/renderer/src/lib/agent-tabs.ts` (new)                  | + `agentGroupOf(layout, recent)`, `placeAgentTab(layout, input, recent)`                                 |
| `src/renderer/src/stores/tabs.ts`                           | + `recentGroupsOf(folder)`: groups most recently active first, kept by `update`/`load`                   |
| `src/renderer/src/lib/pane-tab-sync.ts`                     | agent opens go through `placeAgentTab`; mark rules; `markAgentWrite`; `visibleTabs` registry; focus keep |
| `src/renderer/src/stores/helpers.ts`                        | `PaneListener.opened` gets `mark`; a redispatch is placed without the mark                               |
| `src/renderer/src/components/TabGroup.vue`                  | reports the tab it shows uncovered; clears the mark only then                                            |
| `src/renderer/src/components/TabStrip.vue`                  | the comment on the mark (S-7 owns it); nothing visual changes                                            |
| `design.md` §6 "Tab groups"                                 | where an agent tab goes, when its mark clears                                                            |
| `docs/harnu-features.md`                                    | "split stack" / "helper stack" wording → tabs; marker bump                                               |
| `docs/user/agent-control.md`, `docs/user/browser-pane.md`   | where an agent's tab appears                                                                             |
| `CHANGELOG.md`                                              | 2026-12-03 entry                                                                                         |
| `tests/agent-pane-routing.test.ts`                          | + `describe('tabs shell S-7')` with the two AC tests                                                     |
| `tests/agent-tabs.test.ts` (new)                            | the pure placement                                                                                       |
| `tests/e2e/ci/agent-tabs.spec.ts` (new)                     | typing in a terminal and in a browser page while agents open tabs                                        |
| `tests/e2e/ci/{fleet-arrival,tab-groups,tab-panes}.spec.ts` | `rmSync` cleanup with retries (own commit)                                                               |

## Order of the work

### Task 1: Plan — commit first

- [ ] Commit this file (`docs(plans): tabs shell S-7 plan`).

### Task 2: e2e cleanup retries (own commit, no assertion touched)

- [ ] In the `afterAll` of `fleet-arrival.spec.ts`, `tab-groups.spec.ts`, `tab-panes.spec.ts`:
      `rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })`. Commit
      `test(e2e): retry removing the temporary home`.

### Task 3: AC-27 red test

**File:** `tests/agent-pane-routing.test.ts`, new `describe('agent-pane-routing — tabs shell S-7')`, reusing
`withPaneTabs`, `shown`, `settlePaneTabs`. `it('agent tabs never cover or take the focus')`:

- Folder `/repo/a` on screen with session `s-a`. The operator opens a shell (`helpers.addShellHelper`), so one group
  shows it. A focused `<textarea>` in `document.body` stands for the terminal being typed in.
- Each agent verb through `buildDispatchActions()`: `addMarkdownHelper`, `addCanvasHelper` (`.harnucanvas.json`),
  `addShellHelper` with a `terminal` split, `addBrowserHelper`, the walk (`helpers.addWalkHelper(..., { origin:
'agent' })`), `addResumeHelper`. After each: the returned id is the id of a tab of `/repo/a` (session: a session tab
  with that target); `layout.activeGroupId` is the group of the operator's shell; that group still shows the shell;
  `document.activeElement` is the textarea.
- With one group, the first agent tab opens a second group on its right (`root` is a `row` split, its `second` the new
  group) that shows it (D-2); later agent tabs go to that group (the group used last that is not the active one),
  not shown there, and no group's shown tab changes.
- With three groups (operator splits twice and focuses `g-1`, then `g-3`, then `g-1` again), an agent tab goes to `g-3`.
- A browser page in use: the operator's browser tab is the shown tab of the active group; an agent file goes elsewhere
  and the browser stays shown.

- [ ] Run `nice -n 19 npx vitest run --minWorkers=1 --maxWorkers=4 tests/agent-pane-routing.test.ts`; expect FAIL (the
      agent file lands in the active group). Commit `test(tabs): agent tabs never cover or take the focus (red)`.

### Task 4: placement (AC-27 green)

**Interfaces:**

- `openTabInNewGroup(layout: TabLayout, input: TabInput, besideGroupId: string, opts?: { focus?: boolean }): TabLayout`
  in `tab-layout.ts` — a `row` split replaces the leaf `besideGroupId`, the new group (minted `g-n`) is `second` and
  shows the tab; the active group changes only with `focus: true` (default false). A target that has a tab returns the
  layout unchanged.
- `agentGroupOf(layout: TabLayout, recent: readonly string[]): string | null` in `agent-tabs.ts` — the first id of
  `recent` that is a group and not the active one, else the next group after the active one in tree order, else the one
  before; `null` with a single group.
- `placeAgentTab(layout: TabLayout, input: TabInput, recent: readonly string[]): TabLayout` — a target with a tab:
  unchanged; a single group with no tab: `openTab(..., { focus: false })` (it shows nothing, so it covers nothing); a
  single group with tabs: `openTabInNewGroup(layout, input, thatGroup)`; else `openTab(..., { groupId:
agentGroupOf(...), focus: false })`.
- `useTabsStore().recentGroupsOf(folder: string): string[]` — most recently active first; `load` seeds it with the
  active group, `update` puts the new active group first when it changed; `forget` drops it.
- Pure tests in `tests/agent-tabs.test.ts` (every result passes `checkLayout`).
- Sync: `listener.opened` with `how.focus === false` and `openSession` with `focus: false` use `placeAgentTab` with
  `recentGroupsOf(folder)`. `keepFocus(run)`: note `document.activeElement`, run, then on the next two Vue flushes and
  one animation frame focus it again (`preventScroll`) when it is still connected and the focus left it for `body`.

- [ ] Green AC-27 plus `tests/agent-tabs.test.ts`, `tests/tab-layout.test.ts`, `tests/tab-close.test.ts`; commit.

### Task 5: AC-28 red test

`it('marks and limits spare what is on screen')` in the same `describe`:

- An agent tab placed unshown is marked; showing it (`focusTab` through the store) and letting the group report it
  uncovered (`reportShownTab(folder, groupId, tabId)`) clears it; reported while covered (`null`), it stays marked.
- The D-2 tab of a folder NOT on screen is marked although its group shows it.
- Dedup: the agent re-opens a file the operator has open and not shown → only the mark, no new tab, no layout change;
  re-opening one that is shown and reported → no mark.
- Writes: `markAgentWrite(tabId)` (what `terminal:activity` kind `write` and `browser:activity` `driving` call) marks a
  tab not shown; a shown, reported tab stays unmarked; an unknown id does nothing.
- A redispatched agent terminal is placed without the mark.
- Limits: four files, the operator's dirty one (`setDraftDirty`) and the shown one survive a fifth and sixth agent file;
  the oldest clean one not on screen goes; with all four dirty or shown, the fifth opens anyway (five tabs).

- [ ] Run; expect FAIL (no `reportShownTab`/`markAgentWrite`, dedup unmarked). Commit
      `test(tabs): marks and limits spare what is on screen (red)`.

### Task 6: mark rules (AC-28 green)

**Interfaces (`pane-tab-sync.ts`):**

- `reportShownTab(folder: string, groupId: string, tabId: string | null): void` — what a group shows uncovered; clears
  that tab's mark. `TabGroup.vue` calls it from a watch on `[activeTabId, covered]` and with `null` on unmount.
- `isTabSeen(tabId: string): boolean` — reported by some group.
- `markAgentWrite(tabId: string): void` — marks a tab of a known layout that is not seen.
- `PaneListener.opened(folder, pane, how: { focus; beside; mark })`: `mark` is true for an agent open with
  `origin: 'agent'` in its options (not for a redispatch). A new agent tab is marked unless seen; a dedup hit by an
  agent is marked unless seen.
- `installPaneTabSync` subscribes once to `window.api.onTerminalActivity` (kind `write`) and
  `window.api.onBrowserActivity` (`tabWord === 'driving'` or `word === 'driving'`) → `markAgentWrite`.

- [ ] Green AC-28, the whole `agent-pane-routing` file and the tab tests; commit.

### Task 7: e2e — typing is never interrupted

`tests/e2e/ci/agent-tabs.spec.ts`, built app, throwaway `HOME`, folder `api-gateway`, stand-in `claude`, a local page
with an `<input>` that records keys (as `fleet-arrival.spec.ts`):

- `a terminal being typed in`: one group shows an operator terminal; type a phrase with `delay: 45` and, mid-typing,
  call `helpers.addMarkdownHelper(dir, file, dir, { origin: 'agent' })` through Pinia; the shell writes the phrase to a
  file whole; `document.activeElement` is the same before and after; the layout has two groups, the first still active.
- `a browser page in use`: the active group shows a browser with the page focused (real OS click via `xdotool`), type
  with `xdotool`, open an agent file mid-typing; the page's keys are all there and the browser tab is still shown.

- [ ] `npm run build`, run under xvfb, commit.

### Task 8: docs, QA, gates

- `design.md` §6 "Tab groups" agent tab rules; `docs/harnu-features.md` (marker bump); `docs/user/agent-control.md`,
  `docs/user/browser-pane.md`; `CHANGELOG.md`.
- Captures (both themes, 1280 and 1600) of a D-2 agent tab and a marked tab in a second group, alignment measured, in
  `.harnu/evidence/mnt-6272efef/stp-10/` with a README.
- typecheck, lint, build, `scripts/ci/local-pipeline.sh --fast --base origin/feat/tabs-shell-s6-pane-tabs`, e2e; push;
  `.harnu/REPORT.md`; report to the leader.

## The test of each criterion

| AC    | Proof                                                                        |
| ----- | ---------------------------------------------------------------------------- |
| AC-27 | `tests/agent-pane-routing.test.ts::agent tabs never cover or take the focus` |
| AC-28 | `tests/agent-pane-routing.test.ts::marks and limits spare what is on screen` |

## Risks

- **D-2 remounts the operator's group.** The tree's root changes from a group to a split, so `TabGroup` remounts and
  the teleported pane or the session host moves: `keepFocus` gives the element back its focus; the e2e proves it.
- **Folder View.** A folder whose layout is empty shows the Folder View; an agent tab fills that empty group (it covers
  no tab), so the Folder View gives way to it, as the side stack did before. Reported, not changed (App.vue is out of
  scope).
- **Group recency is in memory.** After a restart the order falls back to tree order (the right neighbour first).
- **Panel writes** (`browser_set_data`, `browser_patch`) and walk turns send no activity: they do not mark.
