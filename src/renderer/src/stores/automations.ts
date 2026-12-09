import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import type { AutomationsChange, AutomationView, NeedsRow } from '../../../preload'
import type { Grouping } from '../lib/automations-view'

/** The grouping choice, per install (design.md "Grouping switch"). */
export const GROUPING_KEY = 'om2tab.automations.grouping'

/** The search filters this long after the last key (design.md "First use, quiet, search"). */
export const SEARCH_DEBOUNCE_MS = 80

/** Where the takeover is: the main screen, or one automation or project (`{ view, id }`). */
export type AutomationsNav =
  { view: 'main' } | { view: 'automation'; id: string } | { view: 'project'; id: string }

/**
 * The dialog the takeover asks for (`AutomationDialog.vue`, slice S-7): a new automation (with the
 * project New here was opened from), an edit, or the delete confirmation.
 */
export type AutomationsDialog =
  | { kind: 'new'; folder?: string }
  | { kind: 'edit'; id: string }
  | { kind: 'delete'; id: string }
  | null

function readGrouping(): Grouping {
  try {
    return localStorage.getItem(GROUPING_KEY) === 'subject' ? 'subject' : 'project'
  } catch {
    return 'project'
  }
}

function writeGrouping(g: Grouping): void {
  try {
    localStorage.setItem(GROUPING_KEY, g)
  } catch {
    // A storage that refuses only loses the choice at the next start.
  }
}

/**
 * Automations P4 S-4 — the renderer store of the new takeover (design.md §6 "Automations
 * (takeover)"). It holds what the main screen draws: the automations as `automations:list` gives
 * them (with their day counts, so opening reads no run file, R-13), the Needs you rows, the
 * grouping choice, the search and where the takeover is.
 *
 * It lives beside `stores/scheduler.ts` until slice S-8 swaps the screens and deletes that one;
 * nothing opens the new takeover before then.
 */
export const useAutomationsStore = defineStore('automations', () => {
  // Shallow: main sends whole lists and every change replaces the array, never an inner field.
  // Deep proxies over 50 automations' triggers, projects and 14 days cost the open (AC-12).
  const items = shallowRef<AutomationView[]>([])
  const needs = shallowRef<NeedsRow[]>([])
  const loaded = ref(false)
  /** Why main refuses every save, when it does. */
  const readOnly = ref<string | null>(null)
  const grouping = ref<Grouping>(readGrouping())
  /** What the operator typed. */
  const query = ref('')
  /** What the list is filtered by: `query`, 80 ms after the last key. */
  const appliedQuery = ref('')
  const nav = ref<AutomationsNav>({ view: 'main' })
  const dialog = ref<AutomationsDialog>(null)

  const running = computed(() =>
    items.value.filter((a) => a.projects.some((p) => p.running)).map((a) => a.id)
  )
  /** Nothing exists: the first-use screen. */
  const empty = computed(() => loaded.value && items.value.length === 0 && needs.value.length === 0)

  let unsubChanged: (() => void) | null = null
  let unsubNeeds: (() => void) | null = null
  let searchTimer: ReturnType<typeof setTimeout> | null = null

  function applyChange(change: AutomationsChange): void {
    const removed = new Set(change.removed)
    const changed = new Map(change.items.map((a) => [a.id, a]))
    const kept = items.value.filter((a) => !removed.has(a.id)).map((a) => changed.get(a.id) ?? a)
    const added = change.items.filter((a) => !items.value.some((b) => b.id === a.id))
    items.value = [...kept, ...added]
  }

  /** Read the list and the rows again. Never a run file: the bars come with the list. */
  async function refresh(): Promise<void> {
    const [list, rows] = await Promise.all([
      window.api.automationsList(),
      window.api.automationsNeeds()
    ])
    readOnly.value = list.readOnly ?? null
    items.value = list.items
    needs.value = rows
  }

  async function init(): Promise<void> {
    unsubChanged?.()
    unsubNeeds?.()
    unsubChanged = window.api.onAutomationsChanged(applyChange)
    unsubNeeds = window.api.onAutomationsNeedsChanged((rows) => {
      needs.value = rows
    })
    await refresh()
    loaded.value = true
  }

  function dispose(): void {
    unsubChanged?.()
    unsubNeeds?.()
    unsubChanged = null
    unsubNeeds = null
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = null
  }

  function setGrouping(g: Grouping): void {
    grouping.value = g
    writeGrouping(g)
  }

  /** Type into the search: the list follows 80 ms after the last key. */
  function setQuery(text: string): void {
    query.value = text
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      searchTimer = null
      appliedQuery.value = query.value
    }, SEARCH_DEBOUNCE_MS)
  }

  /** Clear the search at once. */
  function clearQuery(): void {
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = null
    query.value = ''
    appliedQuery.value = ''
  }

  function open(view: 'automation' | 'project', id: string): void {
    nav.value = { view, id }
  }

  function back(): void {
    nav.value = { view: 'main' }
  }

  /** **New** and **Create an automation**: the dialog, never while the store is read-only. */
  function openNew(folder?: string): void {
    if (readOnly.value) return
    dialog.value = folder ? { kind: 'new', folder } : { kind: 'new' }
  }

  /** **Edit**: the dialog on one automation, never while the store is read-only. */
  function openEdit(id: string): void {
    if (readOnly.value) return
    dialog.value = { kind: 'edit', id }
  }

  /** **Delete**: the `md` confirmation, never while the store is read-only. */
  function openDelete(id: string): void {
    if (readOnly.value) return
    dialog.value = { kind: 'delete', id }
  }

  function closeDialog(): void {
    dialog.value = null
  }

  /** Save a draft (`automations:save`); the list follows with the next push. */
  async function save(draft: Partial<AutomationView>): Promise<AutomationView> {
    const saved = await window.api.automationsSave(draft)
    applyChange({ items: [saved], removed: [] })
    return saved
  }

  /**
   * Delete an automation: a run in progress is stopped first (design.md §6 "Delete"), then the
   * automation, its history and its day counts go. A detail screen of it goes back to the main one.
   */
  async function remove(id: string): Promise<void> {
    if (running.value.includes(id)) await window.api.automationsStopRun(id)
    await window.api.automationsDelete(id)
    applyChange({ items: [], removed: [id] })
    if (nav.value.view === 'automation' && nav.value.id === id) nav.value = { view: 'main' }
  }

  return {
    items,
    needs,
    loaded,
    readOnly,
    grouping,
    query,
    appliedQuery,
    nav,
    dialog,
    running,
    empty,
    init,
    dispose,
    refresh,
    setGrouping,
    setQuery,
    clearQuery,
    open,
    back,
    openNew,
    openEdit,
    openDelete,
    closeDialog,
    save,
    remove
  }
})
