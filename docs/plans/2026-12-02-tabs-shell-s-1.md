# Tabs shell S-1 · Tab layout model and its file — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A per-folder tab layout (a binary split tree of tab groups) as pure functions, a Pinia store that owns it, a
main-process file `tab-layouts.json` that saves it, the one-time import of the old side panes from `helpers.json`, the
removal of a layout with its folder, and the boot-time browser restore reading the right file per folder.

**Architecture:** The renderer owns the layout (ADR 0027). Every operation is a pure function in
`src/renderer/src/lib/tab-layout.ts` (no Vue, no Electron) that returns a new layout. `src/renderer/src/stores/tabs.ts`
holds one layout per folder path, applies the pure operations and sends each new layout to main at once. Main keeps the
file in `src/main/tab-layouts-store.ts`: an in-memory map, a debounced whole-file write, a synchronous flush at quit, and
a parse that main itself uses only for the browser tabs and the "imported" flag. No screen uses any of it yet.

**Tech Stack:** TypeScript, Vue 3 + Pinia (renderer store), Electron `ipcMain`/`ipcRenderer`, vitest.

**Spec:** `docs/specs/2026-12-02-tabs-shell/spec.md` (slice S-1, AC-1 to AC-4) and `docs/adr/0027-tab-layout-per-folder.md`.

## Global Constraints

- English only in code, comments, commits, tests. Neutral names only (Acme, portal, example-web, `/work/acme`).
- Conventional Commits, no attribution lines. Each commit passes `npm run typecheck`.
- `helpers.json` is read, never written by this work (except the existing drop of a removed folder).
- No CHANGELOG entry, no `docs/user` page (no screen uses it; the PR gets `no-changelog` and `no-user-docs`).
- Tests: `nice -n 19 npx vitest run --maxWorkers=4 <files>`. At most 8 cores.
- Files may touch: `src/renderer/src/lib/tab-layout.ts`, `src/renderer/src/stores/tabs.ts`, `src/main/tab-layouts-store.ts`,
  `src/main/user-projects.ts`, `src/main/browser/browser-service.ts`, `src/main/browser/restore-run.ts`,
  `src/main/browser/restore-plan.ts`, `src/main/index.ts`, `src/preload/index.ts`, `tests/tab-*.test.ts`,
  `tests/tabs-*.test.ts`, `tests/user-projects*.test.ts`, `tests/browser-*.test.ts`.
- A committed red test is never rewritten once green; later changes only add to it.

## Decisions (what a new session could not guess)

**The layout** (`tab-layout.ts`):

```ts
export type TabKind =
  | 'session'
  | 'review-companion'
  | 'terminal'
  | 'browser'
  | 'file'
  | 'canvas'
  | 'memory'
  | 'explorer'
  | 'walk'
  | 'walks'
  | 'roadmap'
  | 'pr-stack'
  | 'review'
export interface Tab {
  id: string
  kind: TabKind
  target?: string
  payload?: Record<string, unknown>
  openedBy?: 'operator' | 'agent'
}
export type LayoutNode =
  | { type: 'group'; groupId: string }
  | {
      type: 'split'
      id: string
      direction: 'row' | 'column'
      ratio: number
      first: LayoutNode
      second: LayoutNode
    }
export interface TabGroup {
  id: string
  tabOrder: string[]
  activeTabId: string | null
  recentTabIds: string[]
  openedEmpty?: true
}
export interface TabLayout {
  version: 1
  root: LayoutNode
  groups: Record<string, TabGroup>
  tabs: Record<string, Tab>
  activeGroupId: string
  importedHelpers?: true
}
```

- `direction: 'row'` = side by side (split right), `'column'` = stacked (split down). `ratio` is the share of `first`,
  clamped to `[0.05, 0.95]`; the 280 × 160 px minimum is checked by `canSplit({width,height}, direction)` (pure, used by
  the UI in S-5), not by the tree.
- Ids are minted deterministically (`g-<n>`, `s-<n>`, `t-<n>`: the smallest unused n) so every function stays pure; a
  caller may pass its own tab id (an imported pane keeps its `h-…` id, which is the PTY id and the browser `paneId`).
- **One tab per target:** `targetKey(tab)` is `null` for `terminal` and `browser` (a new tab each time) and
  `kind:target` (or `kind` for the views) for the rest. `openTab` focuses the existing tab instead of adding a second.
- **Invariants** (`checkLayout(layout): string[]`, empty = valid): every group in the tree exactly once and every group
  in the tree; every tab in exactly one group's `tabOrder` and every id in a `tabOrder` a known tab; `activeTabId` is in
  `tabOrder`, or `null` only when it is empty; `recentTabIds` ⊆ `tabOrder`; a group with no tab is the only group or has
  `openedEmpty` (the spec's "with one tab the new group opens empty"); `activeGroupId` is a group; ratios finite in range.
- **Close:** the group shows the most recent of `recentTabIds` still in it, else the right neighbour, else the left. An
  emptied group that is not the only one leaves the tree and its sibling takes the split's place; the active group then
  becomes the first group of that sibling.
- **Split** (`splitGroup(layout, groupId, direction, { tabId?, before? })`): a new group after (or `before`) the given one;
  it receives `tabId` (default: the active tab) when the group has more than one tab, else it opens empty
  (`openedEmpty: true`). The new group becomes the active one. Splitting a one-tab group by that tab is a no-op.
- **Repair** (`repairLayout(raw: unknown): TabLayout`): never throws, never drops a valid tab. Invalid tabs (no string id,
  unknown kind) are dropped; tree leaves naming an unknown group, or a group already seen, are dropped and their split
  collapses; tabs not reachable through the tree (in no group, or in a group outside it) are adopted by the active group
  (else the first group); a tab listed twice stays where it is seen first; a second tab for the same target is merged
  into the first; bad ratios become 0.5, bad directions `row`; `activeTabId`/`recentTabIds`/`activeGroupId` are fixed;
  an empty group without `openedEmpty` that is not alone is dropped; anything else becomes a fresh layout.
- **Import** (`importHelperPanes(layout, helperState: unknown): TabLayout`): once `importedHelpers` is true it returns
  the layout unchanged. Otherwise each persisted pane becomes a tab (`shell`→`terminal`, `claude`→`session` target
  `sessionId`, `markdown`→`file` target `filePath`, `canvas`→`canvas` target `filePath`, `memory`→`memory` target
  `folder`, `explorer`→`explorer` target `root`, `browser`→`browser` with `payload`, `walk`→`walk` with `payload`,
  `walks`→`walks`; anything else skipped), keeping the pane id as tab id, in a new group split right of the root with the
  helpers' `splitRatio` (0.4..0.8, else 0.5) as the left share; first tab active. A target that already has a tab is not
  added twice. No pane → no group. The result has `importedHelpers: true`. The active group does not change.

**The file** (`src/main/tab-layouts-store.ts`): `<userData>/tab-layouts.json` =
`{ "version": 1, "byFolder": { "<absolute folder>": <layout object> } }`. Main stores layouts as opaque objects and
validates only the envelope at IPC (absolute folder string ≤ 4096 chars, plain object, ≤ 512 KiB serialized). A file of
a higher version is read for restore but never written (read-only run), so a newer build's data survives. Write = tmp +
rename, debounced 300 ms over the whole file (so two folders changed within the delay are both written), `flush()` writes
synchronously at `before-quit`. `remove(folders)` drops entries and schedules a write.

**Restore:** `browserStacksFromLayouts(store)` gives `{ worktreePath, imported, panes }` per folder (browser tabs →
`{ id: tab.id, type: 'browser', payload }`). `pickRestoreStacks(helperStacks, layoutStacks)` (pure, in `restore-run.ts`)
uses the layout's browsers for a folder whose layout has `importedHelpers`, and `helpers.json`'s for every other folder.

## Review Focus

1. A `tab-layouts.json` hand-edited or half-understood (unknown version, junk entries) → the app boots, restores what it
   can, and never overwrites a newer file. Test in Task 3.
2. The renderer sends a Vue reactive layout over IPC → must not throw `DataCloneError`. Task 4 uses `ipcFn`.
3. Closing the last tab of the last group → the group stays, empty, valid. Task 1.
4. A folder removed while its write is pending → the write must not bring it back. Task 3.
5. Importing a helpers state whose session already has a tab in the layout → no duplicate session tab. Task 4.

---

### Task 1: Pure layout operations (AC-1)

**Files:** Create `src/renderer/src/lib/tab-layout.ts`; Test `tests/tab-layout.test.ts`.

**Produces:** `createLayout(): TabLayout`, `openTab(l, tab: Omit<Tab,'id'> & {id?}, opts?: { groupId?: string; focus?: boolean }): TabLayout`,
`focusTab(l, tabId)`, `closeTab(l, tabId)`, `moveTab(l, tabId, toGroupId, index?)`, `splitGroup(l, groupId, direction, opts?)`,
`resizeSplit(l, splitId, ratio)`, `resetSplit(l, splitId)`, `findTabByTarget(l, tab)`, `targetKey(tab)`, `groupsInOrder(l)`,
`checkLayout(l): string[]`, `canSplit(size, direction)`, `MIN_GROUP_WIDTH = 280`, `MIN_GROUP_HEIGHT = 160`.

- [ ] Step 1: write `describe('every operation leaves a valid tree')` with: a seeded random walk (300 steps over open,
      focus, close, move, split both ways, resize) asserting `checkLayout(...) === []` after each step and that the set of
      open tab ids equals what the walk expects; closing the active tab shows the one used before (open a, b, c, focus a, close a
      → c shows, not b, its neighbour); closing the last tab of a non-last group removes it and the sibling
      takes the space; the last group stays empty; one tab per target; split moves the active tab, a one-tab split opens empty.
- [ ] Step 2: run it red (module missing). Commit `test(tabs): pin the pure layout operations (AC-1)`.
- [ ] Step 3: implement; Step 4: run green, typecheck; commit `feat(tabs): pure tab layout tree operations`.

### Task 2: Repair on load (AC-2)

**Files:** Modify `tab-layout.ts`; Test `tests/tab-layout.test.ts` (new `describe('repairs a damaged layout without losing a tab')`).

**Produces:** `repairLayout(raw: unknown): TabLayout`.

- [ ] Step 1: cases: unknown group leaf dropped; repeated group leaf dropped; tab in no group adopted by the active
      group; tab in a group outside the tree adopted; tab listed in two groups kept once; bad ratio/direction fixed; bad
      activeTabId fixed; junk (`null`, `42`, `{}`) → fresh valid layout; every valid tab id of the input is in the output;
      `checkLayout(repairLayout(x))` is `[]` for all; a valid layout round-trips unchanged.
- [ ] Step 2: red, commit `test(tabs): pin the layout repair (AC-2)`. Step 3–4: implement, green, commit `feat(tabs): repair a damaged layout on load`.

### Task 3: The main file (AC-3)

**Files:** Create `src/main/tab-layouts-store.ts`; Modify `src/main/user-projects.ts` (cascade), `src/main/index.ts`
(register IPC, flush at `before-quit`), `src/preload/index.ts` (`tabLayoutsGet`, `tabLayoutsSet`); Test
`tests/tab-layouts-store.test.ts`, `tests/user-projects-tab-layouts.test.ts`.

**Produces:** `createTabLayoutsStore(io: { read(): string | null; write(text: string): void; setTimer; clearTimer; delayMs? }): TabLayoutsStore`
with `get(folder): Record<string, unknown> | null`, `set(folder, layout: unknown): boolean`, `remove(folders: string[]): void`,
`flush(): void`, `browserStacks(): Array<{ worktreePath: string; imported: boolean; panes: Array<{ id: unknown; type: unknown; payload?: unknown }> }>`;
the singleton `tabLayoutsStore()`, `flushTabLayouts()`, `removeTabLayouts(folders)`, `registerTabLayoutsHandlers()`
(`tabLayouts:get` handle, `tabLayouts:set` on). Preload: `tabLayoutsGet(folder: string): Promise<unknown | null>`,
`tabLayoutsSet(folder: string, layout: unknown): void`.

- [ ] Step 1: `describe('saves every change and forgets removed folders')`: two folders set within the delay → one write
      holding both; set then `flush()` → written at once, no timer needed; remove → gone from the next write and a pending
      write does not bring it back; a newer-version file is never written; junk folder/layout refused; a reload reads back
      what was written. User-projects test: removing a pinned project drops its and its worktrees' layouts from the file.
- [ ] Step 2: red, commit `test(tabs): pin the tab layouts file (AC-3)`. Step 3–4: implement + wire, green, typecheck,
      commit `feat(tabs): save tab layouts in their own file`.

### Task 4: Import of the old panes and the restore source (AC-4)

**Files:** Modify `tab-layout.ts` (`importHelperPanes`), create `src/renderer/src/stores/tabs.ts`, modify
`src/main/browser/restore-run.ts` (`pickRestoreStacks`), `src/main/browser/browser-service.ts` (`restoreBrowserPanes`
reads both files); Test `tests/tabs-store.test.ts`.

**Produces:** `useTabsStore()` with `layouts: Record<string, TabLayout>`, `load(folder): Promise<TabLayout>`,
`layoutOf(folder): TabLayout`, `update(folder, fn: (l: TabLayout) => TabLayout): TabLayout`, `importHelperPanes(folder): Promise<boolean>`
(true when it imported), `forget(folder)`; `pickRestoreStacks(helpers, layouts)`.

- [ ] Step 1: `describe('old panes are imported once')`: store over `window.api` stubs (`ipcFn`) — panes become tabs of a
      right-hand group, ids kept, `importedHelpers` saved; a second import (also after a fresh store reads the saved layout)
      adds nothing; a pane tab closed after the import does not return; `helpersSet` / `helpersRemoveWorktree` never called.
      Main part with a real temp `userData`: write `helpers.json`, record bytes + mtime, import through the real
      `tab-layouts-store` (layout written as the renderer would), run `runRestore` with stacks from
      `pickRestoreStacks(readHelpers stacks, store.browserStacks())` → folder A (imported, its browser closed after the import)
      restores from the layout, folder B (not imported) from `helpers.json`; `helpers.json` bytes and mtime unchanged.
- [ ] Step 2: red, commit `test(tabs): pin the one-time import of the old panes (AC-4)`. Step 3–4: implement, green, commit
      `feat(tabs): import the old side panes once and restore browsers from the right file`.

### Task 5: Gates and exit

- [ ] `npm run typecheck`, `npm run lint`, `npm run build`, `nice -n 19 scripts/ci/local-pipeline.sh --fast --base origin/feat/tabs-shell`.
- [ ] Push `feat/tabs-shell-s1-layout-model`, clean tree, write `.harnu/REPORT.md`, report to the leader.

## Risks

- The spec's "no empty group except the last one" meets "with one tab the new group opens empty": handled by the
  `openedEmpty` mark; reported to the leader.
- Main reads the layout file before the window exists (`restoreBrowserPanes`): the store reads synchronously, once.
- Until S-6 nothing calls `importHelperPanes`, so every folder keeps restoring from `helpers.json`; that is intended.
