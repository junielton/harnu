import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import type {
  AutomationRun,
  AutomationsChange,
  AutomationView,
  LinkedProjects,
  NeedsAction,
  NeedsActResult,
  NeedsRow
} from '../../../preload'
import { refusalText, type Grouping } from '../lib/automations-view'

/** The grouping choice, per install (design.md "Grouping switch"). */
export const GROUPING_KEY = 'om2tab.automations.grouping'

/** The search filters this long after the last key (design.md "First use, quiet, search"). */
export const SEARCH_DEBOUNCE_MS = 80

/** Where the takeover is: the main screen, or one automation, project, worker or bot (`{ view, id }`). */
export type AutomationsNav =
  | { view: 'main' }
  /** `bot`: it was opened from that bot's screen, and going back returns there. */
  | { view: 'automation'; id: string; bot?: string }
  | { view: 'project' | 'worker' | 'bot'; id: string }

/** The project detail reads this many local days of runs (design.md "Project detail"). */
export const PROJECT_RUN_DAYS = 7

/**
 * The dialog the takeover asks for (`AutomationDialog.vue`, slice S-7): `new` from **New**, **Create
 * an automation** and the project's **New here** (with its project filled in); `edit` and `delete`
 * from the automation detail's header.
 */
export type AutomationsDialog =
  | { kind: 'new'; folder?: string }
  | { kind: 'edit'; id: string }
  | { kind: 'delete'; id: string }
  /** stp-12 delta 1: **Remove** on the old entries' row asks first. */
  | { kind: 'removeUnmigrated'; n: number }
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
 * Slice S-8 swapped it in for the old Scheduler store, which is gone. The footer pill (S-5) holds
 * it from the app's start, so its counts are live while the takeover is closed.
 */
export const useAutomationsStore = defineStore('automations', () => {
  // Shallow: main sends whole lists and every change replaces the array, never an inner field.
  // Deep proxies over 50 automations' triggers, projects and 14 days cost the open (AC-12).
  const items = shallowRef<AutomationView[]>([])
  const needs = shallowRef<NeedsRow[]>([])
  const loaded = ref(false)
  /**
   * Why the last read of the list failed, while it stands: the takeover says so with **Try again**
   * instead of an empty screen (design.md "Read-only and refused saves").
   */
  const loadError = ref<string | null>(null)
  /** Why main refuses every save, when it does. */
  const readOnly = ref<string | null>(null)
  const grouping = ref<Grouping>(readGrouping())
  /** What the operator typed. */
  const query = ref('')
  /** What the list is filtered by: `query`, 80 ms after the last key. */
  const appliedQuery = ref('')
  const nav = ref<AutomationsNav>({ view: 'main' })
  const dialog = ref<AutomationsDialog>(null)
  /**
   * A change main refused, as the reason the "Not saved." strip shows (design.md "Read-only and
   * refused saves"): a write never fails in silence. Dismiss, or the next refusal, replaces it.
   */
  const refused = ref<string | null>(null)

  const running = computed(() =>
    items.value.filter((a) => a.projects.some((p) => p.running)).map((a) => a.id)
  )
  /** Nothing exists: the first-use screen. */
  const empty = computed(() => loaded.value && items.value.length === 0 && needs.value.length === 0)

  let unsubChanged: (() => void) | null = null
  let unsubNeeds: (() => void) | null = null
  /**
   * Who holds the store live: the footer pill for the whole session, the takeover while it is
   * mounted (S-5). The pushes stay subscribed until the last holder lets go.
   */
  let holders = 0
  let searchTimer: ReturnType<typeof setTimeout> | null = null

  // A read of the list can be overtaken: by a newer read (its answer wins) or by a push that lands
  // while it is in flight (main's newer word). `reads` numbers the reads; the pushes that arrive
  // while any read is in flight are kept, so a read's older snapshot is replayed under them.
  let reads = 0
  let readsInFlight = 0
  let listPushes = 0
  let needsPushes = 0
  /** The list pushes since `logFrom`, kept only while a read is in flight. */
  let pushLog: AutomationsChange[] = []
  let logFrom = 0

  function onListPush(change: AutomationsChange): void {
    listPushes++
    if (readsInFlight > 0) pushLog.push(change)
    applyChange(change)
  }

  function onNeedsPush(rows: NeedsRow[]): void {
    needsPushes++
    needs.value = Array.isArray(rows) ? rows : []
  }

  function applyChange(change: AutomationsChange): void {
    const removed = new Set(change.removed)
    const changed = new Map(change.items.map((a) => [a.id, a]))
    const kept = items.value.filter((a) => !removed.has(a.id)).map((a) => changed.get(a.id) ?? a)
    const added = change.items.filter((a) => !items.value.some((b) => b.id === a.id))
    items.value = [...kept, ...added]
  }

  /**
   * Read the list and the rows again. Never a run file: the bars come with the list. It never
   * throws: a failure stands in `loadError` until a read gets through.
   */
  async function refresh(): Promise<void> {
    const read = ++reads
    const listFrom = listPushes
    const needsFrom = needsPushes
    readsInFlight++
    try {
      const [list, rows] = await Promise.all([
        window.api.automationsList(),
        window.api.automationsNeeds()
      ])
      if (read !== reads) return
      readOnly.value = list?.readOnly ?? null
      items.value = list?.items ?? []
      for (const change of pushLog.slice(listFrom - logFrom)) applyChange(change)
      if (needsFrom === needsPushes) needs.value = Array.isArray(rows) ? rows : []
      loadError.value = null
      loaded.value = true
    } catch (err) {
      if (read === reads) loadError.value = refusalText(err)
    } finally {
      readsInFlight--
      if (readsInFlight === 0) {
        pushLog = []
        logFrom = listPushes
      }
    }
  }

  /**
   * Hold the store live and read it again. Every `init()` is paired with one `dispose()`; the
   * footer pill and the takeover each hold it, so closing the takeover leaves the pill counting.
   */
  async function init(): Promise<void> {
    holders++
    if (!unsubChanged) unsubChanged = window.api.onAutomationsChanged(onListPush)
    if (!unsubNeeds) unsubNeeds = window.api.onAutomationsNeedsChanged(onNeedsPush)
    await refresh()
  }

  function dispose(): void {
    // A search still in its 80 ms wait is applied, so the field and the list agree next time.
    if (searchTimer) {
      clearTimeout(searchTimer)
      appliedQuery.value = query.value
    }
    searchTimer = null
    holders = Math.max(0, holders - 1)
    if (holders > 0) return
    unsubChanged?.()
    unsubNeeds?.()
    unsubChanged = null
    unsubNeeds = null
  }

  /** The Needs you rows a button is waiting on main for. */
  const acting = ref<ReadonlySet<string>>(new Set())

  /**
   * One Needs you button that main acts on (spec §Needs you), from a row or from its Your move
   * card. Choose folder asks for the folder first; a cancelled pick sends nothing and answers
   * null. Open and Review are the window's own and never reach here.
   */
  async function act(rowId: string, action: NeedsAction): Promise<NeedsActResult | null> {
    if (acting.value.has(rowId)) return null
    // Remove deletes the old entries for good: it asks first, in the takeover's confirm, whose
    // own button calls `removeUnmigrated` (stp-12 delta 1). The row and the card both land here.
    if (action === 'removeUnmigrated') {
      if (readOnly.value) return null
      const n = Number(needs.value.find((r) => r.id === rowId)?.text.params.n ?? 0)
      dialog.value = { kind: 'removeUnmigrated', n }
      return null
    }
    let folder: string | undefined
    if (action === 'chooseFolder') {
      const picked = await window.api.dialogOpenDirectory()
      if (!picked.path) return null
      folder = picked.path
    }
    acting.value = new Set([...acting.value, rowId])
    try {
      return answered(
        await window.api.automationsNeedsAct(
          folder === undefined ? { rowId, action } : { rowId, action, folder }
        )
      )
    } catch (err) {
      refuse(err)
      return { ok: false, error: 'IPC_FAILED' }
    } finally {
      const next = new Set(acting.value)
      next.delete(rowId)
      acting.value = next
    }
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

  function open(view: 'automation' | 'project' | 'worker' | 'bot', id: string): void {
    nav.value = { view, id }
  }

  /** One of a bot's routines, from the bot's screen. */
  function openRoutine(id: string, bot: string): void {
    nav.value = { view: 'automation', id, bot }
  }

  function back(): void {
    const from = nav.value.view === 'automation' ? nav.value.bot : undefined
    nav.value = from === undefined ? { view: 'main' } : { view: 'bot', id: from }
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

  /** The confirm's **Remove**: the old entries leave Harnu's state, and their row with them. */
  async function removeUnmigrated(): Promise<NeedsActResult | null> {
    if (acting.value.has('unmigrated')) return null
    acting.value = new Set([...acting.value, 'unmigrated'])
    try {
      return answered(
        await window.api.automationsNeedsAct({ rowId: 'unmigrated', action: 'removeUnmigrated' })
      )
    } catch (err) {
      refuse(err)
      return { ok: false, error: 'IPC_FAILED' }
    } finally {
      const next = new Set(acting.value)
      next.delete('unmigrated')
      acting.value = next
    }
  }

  /** Save a draft (`automations:save`); the list follows with the next push. */
  /** Null when it is saved; else the projects that are links and where they lead, for the operator to say yes to. */
  async function save(
    draft: Partial<AutomationView> & Partial<LinkedProjects>
  ): Promise<LinkedProjects['links'] | null> {
    // The draft holds the dialog's reactive arrays; IPC structured-clones its argument and refuses a
    // Vue proxy ("An object could not be cloned"), so main gets a plain copy.
    const saved = await window.api.automationsSave(JSON.parse(JSON.stringify(draft)))
    if ('links' in saved) return saved.links
    applyChange({ items: [saved], removed: [] })
    return null
  }

  /**
   * Delete an automation: a run in progress is stopped first (design.md §6 "Delete"), then the
   * automation, its history and its day counts go. A detail screen of it goes back to the main one.
   */
  async function remove(id: string): Promise<void> {
    try {
      if (running.value.includes(id)) await window.api.automationsStopRun(id)
      await window.api.automationsDelete(id)
    } catch (err) {
      refuse(err)
      return
    }
    applyChange({ items: [], removed: [id] })
    if (nav.value.view === 'automation' && nav.value.id === id) back()
  }

  // ── The detail screens (slice S-6) ───────────────────────────────────────────────────────
  // Every write goes through main; the list follows by its own push. None runs while read-only.

  /** Show main's refusal in the "Not saved." strip. */
  function refuse(err: unknown): void {
    refused.value = refusalText(err)
  }

  function dismissRefused(): void {
    refused.value = null
  }

  /** A Needs you answer: a refusal (`ok: false`) shows in the strip too. */
  function answered(result: NeedsActResult): NeedsActResult {
    if (result && result.ok === false) refuse(result.error)
    return result
  }

  /** Swap in what main answered, so the screen does not wait for the push. */
  function put(a: AutomationView | null | undefined): void {
    if (a && typeof a === 'object' && 'id' in a) applyChange({ items: [a], removed: [] })
  }

  async function setEnabled(id: string, enabled: boolean): Promise<void> {
    if (readOnly.value) return
    try {
      put(await window.api.automationsSetEnabled(id, enabled))
    } catch (err) {
      refuse(err)
    }
  }

  async function runNow(id: string): Promise<void> {
    if (readOnly.value) return
    try {
      await window.api.automationsRunNow(id)
    } catch (err) {
      refuse(err)
    }
  }

  async function stopRun(id: string, folder: string): Promise<void> {
    try {
      await window.api.automationsStopRun(id, folder)
    } catch (err) {
      refuse(err)
    }
  }

  /**
   * A Needs you row's button, from the row or the detail's strip. **Choose folder** asks for the
   * folder first and does nothing when the picker is cancelled.
   */
  async function needsAct(row: NeedsRow, action: NeedsAction): Promise<NeedsActResult | null> {
    // A worker's row changes `workers.json`, not the read-only automations.
    if (readOnly.value && (row.subjects.length > 0 || !row.workers) && !row.worker) return null
    try {
      if (action === 'chooseFolder') {
        const { path } = await window.api.dialogOpenDirectory()
        if (!path) return null
        return answered(
          await window.api.automationsNeedsAct({ rowId: row.id, action, folder: path })
        )
      }
      return answered(await window.api.automationsNeedsAct({ rowId: row.id, action }))
    } catch (err) {
      refuse(err)
      return { ok: false, error: 'IPC_FAILED' }
    }
  }

  /** The runs of one automation, for its detail: one run file. */
  function automationRuns(id: string): Promise<AutomationRun[]> {
    return window.api.automationsRuns(id)
  }

  /** The runs of every automation in one project, for its detail: one call. */
  function projectRuns(folder: string): Promise<AutomationRun[]> {
    return window.api.automationsProjectRuns(folder, PROJECT_RUN_DAYS)
  }

  return {
    items,
    needs,
    refused,
    dismissRefused,
    loaded,
    loadError,
    readOnly,
    grouping,
    query,
    appliedQuery,
    nav,
    dialog,
    running,
    empty,
    acting,
    act,
    init,
    dispose,
    refresh,
    setGrouping,
    setQuery,
    clearQuery,
    open,
    openRoutine,
    back,
    openNew,
    closeDialog,
    removeUnmigrated,
    openEdit,
    openDelete,
    save,
    remove,
    setEnabled,
    runNow,
    stopRun,
    needsAct,
    automationRuns,
    projectRuns
  }
})
