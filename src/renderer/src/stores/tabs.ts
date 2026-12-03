/**
 * The tab layout of every folder (tabs shell S-1, ADR 0027). The renderer owns the layouts and is their only writer:
 * a folder's layout is read once from `<userData>/tab-layouts.json` and repaired (`lib/tab-layout.ts`), every change
 * goes through a pure operation of that module, and each new layout is sent to main at once (main batches the disk
 * writes and flushes them at quit).
 *
 * No screen reads this store yet; the slices after S-1 draw it.
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'
import {
  createLayout,
  importHelperPanes as importPanes,
  repairLayout,
  type TabLayout
} from '../lib/tab-layout'

export const useTabsStore = defineStore('tabs', () => {
  /** The layouts read or changed this run, by absolute folder path. */
  const layouts = ref<Record<string, TabLayout>>({})
  const pending = new Map<string, Promise<TabLayout>>()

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
            layouts.value[folder] = raw == null ? createLayout() : repairLayout(raw)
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
  function update(folder: string, op: (layout: TabLayout) => TabLayout): TabLayout {
    if (!layouts.value[folder]) {
      throw new Error(`tabs: load the layout of ${folder} before changing it`)
    }
    const current = layoutOf(folder)
    const next = op(current)
    if (next === current) return current
    const plain = JSON.parse(JSON.stringify(next)) as TabLayout
    layouts.value[folder] = plain
    window.api.tabLayoutsSet(folder, JSON.parse(JSON.stringify(plain)))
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

  /** Drop a folder's layout from memory (main drops it from the file when the folder leaves Harnu). */
  function forget(folder: string): void {
    delete layouts.value[folder]
    pending.delete(folder)
  }

  return { layouts, layoutOf, load, update, importHelperPanes, forget }
})
