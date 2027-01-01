/**
 * The tab layout of every folder (tabs shell S-1, ADR 0027). The renderer owns the layouts and is their only writer:
 * a folder's layout is read once from `<userData>/tab-layouts.json` and repaired (`lib/tab-layout.ts`), every change
 * goes through a pure operation of that module, and each new layout is sent to main at once (main batches the disk
 * writes and flushes them at quit).
 *
 * The tab groups of the folder on screen draw it (S-5, `components/TabLayout.vue`).
 */
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import {
  createLayout,
  importHelperPanes as importPanes,
  repairLayout,
  type TabLayout,
  rekeyTabOwners
} from '../lib/tab-layout'
import { isTransientTab } from '../lib/pane-tabs'

export const useTabsStore = defineStore('tabs', () => {
  /** The layouts read or changed this run, by absolute folder path. */
  const layouts = ref<Record<string, TabLayout>>({})
  const pending = new Map<string, Promise<TabLayout>>()
  /**
   * The tabs of each folder that were read from disk and do not come back after a restart (an agent's terminal, an
   * unfinished new session, a Review companion): dead since the last run, they are dropped when the folder opens, so
   * the sidebar's count leaves them out until then. A tab opened this run is never in here.
   */
  const deadAtLoad = new Map<string, Set<string>>()

  /**
   * The group of each folder that fills the main area (spec "Maximize"), in memory only: a restart shows every group
   * again. A group that is gone, or no longer the active one, is never maximized.
   */
  const maximized = ref<Record<string, string>>({})
  /** The group expanded to the window per folder (see `toggleExpand`). */
  const expanded = ref<Record<string, string>>({})
  /**
   * Folders whose Folder View stays on screen although their layout has tabs (tabs shell S-7): an agent opened the
   * first tab while the operator looked at the Folder View. In memory only; `releaseFolderView` ends it.
   */
  const heldFolderViews = ref<Record<string, true>>({})

  function holdFolderView(folder: string): void {
    heldFolderViews.value[folder] = true
  }

  /** The operator asked for the tabs (clicked a folder, a session or the notice, opened a tab): every hold ends. */
  function releaseFolderView(folder?: string): void {
    if (folder === undefined) {
      if (Object.keys(heldFolderViews.value).length > 0) heldFolderViews.value = {}
    } else delete heldFolderViews.value[folder]
  }

  function isFolderViewHeld(folder: string): boolean {
    return heldFolderViews.value[folder] === true
  }
  /**
   * The groups of each folder, most recently active first (tabs shell S-7: an agent's tab goes to the group used last
   * that is not the active one). In memory: after a restart it starts again from the active group.
   */
  const recentGroups: Record<string, string[]> = {}

  function noteActive(folder: string, groupId: string): void {
    const list = recentGroups[folder] ?? []
    if (list[0] === groupId) return
    recentGroups[folder] = [groupId, ...list.filter((id) => id !== groupId)]
  }

  /** The groups of `folder` most recently active first; ids of groups gone since may remain (callers check). */
  function recentGroupsOf(folder: string): string[] {
    const active = layouts.value[folder]?.activeGroupId
    if (active) noteActive(folder, active)
    return [...(recentGroups[folder] ?? [])]
  }

  /**
   * How many tabs a folder's layout holds (tabs shell S-9, the sidebar's tab count). Zero for a folder not loaded yet:
   * the sidebar loads the layout of each checkout it lists. The saved tabs that do not come back after a restart are
   * left out (see `deadAtLoad`), so the count is what the folder shows once opened.
   */
  function tabCountOf(folder: string): number {
    const layout = layouts.value[folder]
    if (!layout) return 0
    const dead = deadAtLoad.get(folder)
    return Object.keys(layout.tabs).filter((id) => !dead?.has(id)).length
  }

  /** A folder's layout as last known; an empty one when the folder has none yet (not stored until it changes). */
  function layoutOf(folder: string): TabLayout {
    return layouts.value[folder] ?? createLayout()
  }

  /**
   * Read a folder's saved layout once, repaired. A change made while the read was in flight wins over it. A read that
   * fails rejects and leaves the folder not loaded, so no change can be saved over the stored layout and the next call
   * reads again.
   */
  function load(folder: string): Promise<TabLayout> {
    const known = layouts.value[folder]
    if (known) return Promise.resolve(known)
    let read = pending.get(folder)
    if (!read) {
      read = window.api
        .tabLayoutsGet(folder)
        .finally(() => pending.delete(folder))
        .then((raw) => {
          if (!layouts.value[folder]) {
            const read = raw == null ? createLayout() : repairLayout(raw)
            const dead = Object.values(read.tabs).filter(isTransientTab)
            if (dead.length) deadAtLoad.set(folder, new Set(dead.map((tab) => tab.id)))
            layouts.value[folder] = read
          }
          return layouts.value[folder]!
        })
      pending.set(folder, read)
    }
    return read
  }

  /**
   * Apply a pure operation to a folder's layout and save the result; an operation that changes nothing saves nothing.
   * The folder must be loaded first (`await load(folder)`): an operation on a layout never read would replace the
   * saved one, so it throws instead.
   */
  /**
   * Called after every change that took tabs away, whatever closed them (a close, a pane that ended, a recycle, a
   * synthetic tab replaced): `before` and `after` are the layouts around the change, `removed` the tab ids gone.
   */
  type TabsGoneListener = (
    folder: string,
    before: TabLayout,
    after: TabLayout,
    removed: string[]
  ) => void
  const goneListeners = new Set<TabsGoneListener>()
  function onTabsGone(listener: TabsGoneListener): () => void {
    goneListeners.add(listener)
    return () => goneListeners.delete(listener)
  }

  /**
   * `restore`: a change that only puts the saved layout back as it can be after a restart (the tabs that do not come
   * back), not a tab the operator or a process closed: the tabs-gone listeners are not told.
   */
  function update(
    folder: string,
    op: (layout: TabLayout) => TabLayout,
    opts: { restore?: boolean } = {}
  ): TabLayout {
    if (!layouts.value[folder]) {
      throw new Error(`tabs: load the layout of ${folder} before changing it`)
    }
    const current = layoutOf(folder)
    const next = op(current)
    if (next === current) return current
    const plain = JSON.parse(JSON.stringify(next)) as TabLayout
    noteActive(folder, current.activeGroupId)
    // A dead tab that closed leaves the set at once: ids are reused, and a tab opened later under its id is live.
    const dead = deadAtLoad.get(folder)
    if (dead) {
      for (const id of dead) if (!plain.tabs[id]) dead.delete(id)
      if (dead.size === 0) deadAtLoad.delete(folder)
    }
    layouts.value[folder] = plain
    noteActive(folder, plain.activeGroupId)
    // Another group became the active one (a session picked in the sidebar, a tab focused): the maximized group gives
    // the area back, so the keyboard never goes to a group hidden under it.
    if (maximized.value[folder] && maximized.value[folder] !== plain.activeGroupId) {
      delete maximized.value[folder]
    }
    if (expanded.value[folder] && expanded.value[folder] !== plain.activeGroupId) {
      delete expanded.value[folder]
    }
    // Tabs shell S-11: the expanded group lost its last tab (the only group stays, empty). Nothing is left to expand,
    // and its tab menu, where the expand is undone, is gone with the tab: the window comes back.
    const ex = expanded.value[folder]
    if (ex && (plain.groups[ex]?.tabOrder.length ?? 0) === 0) delete expanded.value[folder]
    window.api.tabLayoutsSet(folder, JSON.parse(JSON.stringify(plain)))
    const removed = Object.keys(current.tabs).filter((id) => !plain.tabs[id])
    if (removed.length > 0 && !opts.restore) {
      for (const listener of [...goneListeners])
        listener(folder, current, layouts.value[folder]!, removed)
    }
    return layouts.value[folder]!
  }

  /**
   * Turn the folder's side panes in `helpers.json` into tabs, once (spec "Saved layout"). `helpers.json` is only read.
   * Resolves `true` when this call imported, `false` when the folder was imported before or its side panes could not
   * be read (nothing is marked then, so the next call tries again).
   */
  async function importHelperPanes(folder: string): Promise<boolean> {
    let layout: TabLayout
    try {
      layout = await load(folder)
    } catch {
      return false
    }
    if (layout.importedHelpers) return false
    let state: unknown = null
    try {
      state = await window.api.helpersGet({ worktreePath: folder })
    } catch {
      // Not read is not "none": leave the folder unmarked so its panes are imported once they can be read.
      return false
    }
    const before = layoutOf(folder)
    return update(folder, (l) => importPanes(l, state)) !== before
  }

  /** The maximized group of `folder`, or null. */
  function maximizedGroupOf(folder: string): string | null {
    // An expanded group is drawn over the others exactly as a maximized one.
    const wide = expanded.value[folder]
    if (wide && layouts.value[folder]?.groups[wide]) return wide
    const id = maximized.value[folder]
    return id && layouts.value[folder]?.groups[id] ? id : null
  }

  /**
   * Make `groupId` fill the main area, or bring the other groups back when it already does. On the expanded group it
   * leaves the expanded view only: a maximize from before the expand is what comes back (BUG-334).
   */
  function toggleMaximize(folder: string, groupId: string): void {
    if (expandedGroupOf(folder) === groupId) {
      exitExpand(folder)
    } else if (maximizedGroupOf(folder) === groupId) {
      delete maximized.value[folder]
    } else if (layouts.value[folder]?.groups[groupId]) {
      maximized.value[folder] = groupId
    }
  }

  /** Make `groupId` fill the main area; unlike `toggleMaximize`, never brings the other groups back. */
  function maximize(folder: string, groupId: string): void {
    if (layouts.value[folder]?.groups[groupId]) maximized.value[folder] = groupId
  }

  /**
   * Expand to window (tabs shell S-6, `pane.expandToWindow`): one group of a folder drawn over the whole layout, as a
   * maximized one, with the sidebar hidden. One at a time per folder.
   */
  function expandedGroupOf(folder: string): string | null {
    const id = expanded.value[folder]
    return id && layouts.value[folder]?.groups[id] ? id : null
  }

  function toggleExpand(folder: string, groupId: string): void {
    if (expandedGroupOf(folder) === groupId) {
      delete expanded.value[folder]
    } else if (layouts.value[folder]?.groups[groupId]) {
      expanded.value[folder] = groupId
    }
  }

  function exitExpand(folder: string): void {
    delete expanded.value[folder]
  }

  /* Artifacts S-2: the seal counts across every folder, and the window reads a folder's layout only when visited. */
  const savedLayouts = ref<Record<string, TabLayout>>({})
  let savedRead: Promise<void> | null = null

  /** Ask main, once, for the saved layouts of folders not read yet. */
  function loadSaved(): Promise<void> {
    savedRead ??= Promise.resolve(window.api?.tabLayoutsOwned?.())
      .then((all) => {
        for (const { folder, layout } of all ?? []) {
          savedLayouts.value[folder] = repairLayout(layout)
        }
      })
      .catch(() => {
        savedRead = null
      })
    return savedRead
  }

  /** Every folder's layout: the window's own copy once it is read, else as it was saved. */
  const everyLayout = computed<Record<string, TabLayout>>(() => ({
    ...savedLayouts.value,
    ...layouts.value
  }))

  /** A session changed id: main rewrites its file, and these copies follow. */
  function rekeySaved(fromId: string, toId: string): void {
    for (const [folder, layout] of Object.entries(savedLayouts.value)) {
      savedLayouts.value[folder] = rekeyTabOwners(layout, fromId, toId)
    }
  }

  /** Drop a folder's layout from memory (main drops it from the file when the folder leaves Harnu). */
  function forget(folder: string): void {
    delete expanded.value[folder]
    delete layouts.value[folder]
    delete savedLayouts.value[folder]
    delete maximized.value[folder]
    delete heldFolderViews.value[folder]
    delete recentGroups[folder]
    pending.delete(folder)
    deadAtLoad.delete(folder)
  }

  // Main dropped these folders' layouts from the file (they left Harnu; a shelved worktree keeps its layout and is
  // never sent): forget them, or the next change of one would write it back.
  // `typeof window`: the sessions store reaches this store from `select()`, also where no window exists (node tests).
  if (typeof window !== 'undefined')
    window.api?.onTabLayoutsRemoved?.((folders) => {
      for (const folder of folders) forget(folder)
    })

  return {
    layouts,
    everyLayout,
    loadSaved,
    rekeySaved,
    layoutOf,
    tabCountOf,
    load,
    update,
    onTabsGone,
    importHelperPanes,
    forget,
    recentGroupsOf,
    holdFolderView,
    releaseFolderView,
    isFolderViewHeld,
    maximizedGroupOf,
    maximize,
    toggleMaximize,
    expandedGroupOf,
    toggleExpand,
    exitExpand
  }
})
