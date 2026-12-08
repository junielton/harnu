import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { AutomationsChange, AutomationView } from '../../../preload'
import type { ProjectRun } from '../components/scheduler-list'

/** The fields the window may change. Main refuses or ignores the rest. */
export type AutomationPatch = Partial<Omit<AutomationView, 'id' | 'projects' | 'perFolder'>>

/** What Electron and main put in front of a refusal's sentence. */
const ERROR_PREFIX =
  /^(?:Error invoking remote method '[^']*':\s*)?(?:\w*Error:\s*)?(?:[A-Z_]+:\s*)?/

/**
 * Scheduler — renderer store (T294, moved to `automations:*` in Automations P3 S-5). A thin
 * write-through cache: every change goes through main and the store adopts what came back, so a
 * field shows what was written. Main also computes each project's next run; nothing here does.
 *
 * `save()` debounces 300ms **per automation id** and sends only the fields that changed, so a
 * stale copy never overwrites what main moved in the meantime. A refused write is never silent:
 * it lands in `saveError` and the store re-reads main.
 *
 * Pin and Try again have no `automations:*` channel and stay on `scheduler:*`.
 */
export const useSchedulerStore = defineStore('scheduler', () => {
  const automations = ref<AutomationView[]>([])
  const runsByWorker = ref<Record<string, ProjectRun[]>>({})
  const selectedId = ref<string | null>(null)
  /** Which of the selected automation's rows was opened. */
  const selectedFolder = ref<string | null>(null)
  const loaded = ref(false)
  /** Why main refuses every save, when it does. */
  const readOnly = ref<string | null>(null)
  /** The last refused change, until the next one that works or the operator dismisses it. */
  const saveError = ref<string | null>(null)

  const runningIds = computed(() =>
    automations.value.filter((a) => a.projects.some((p) => p.running)).map((a) => a.id)
  )

  let unsubChanged: (() => void) | null = null
  const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const pending = new Map<string, AutomationPatch>()

  /**
   * IPC payloads must be structured-clone-safe; Vue's reactive proxies throw `DataCloneError` at
   * the contextBridge. A JSON round trip is the simplest deep unwrap.
   */
  function toPlain<T>(v: T): T {
    return JSON.parse(JSON.stringify(v)) as T
  }

  /** `a` with `patch` over it, keeping one project entry per folder so rows follow at once. */
  function withPatch(a: AutomationView, patch: AutomationPatch): AutomationView {
    const next = { ...a, ...patch }
    if (patch.folders) {
      next.projects = patch.folders.map(
        (folder) => a.projects.find((p) => p.folder === folder) ?? { folder, running: false }
      )
    }
    return next
  }

  /** Main's copy, with what the operator typed and main has not heard yet. */
  function adopt(view: AutomationView): void {
    const patch = pending.get(view.id)
    const next = patch ? withPatch(view, patch) : view
    const i = automations.value.findIndex((a) => a.id === view.id)
    automations.value =
      i < 0 ? [...automations.value, next] : automations.value.map((a, j) => (j === i ? next : a))
  }

  function drop(id: string): void {
    clearTimeout(saveTimers.get(id))
    saveTimers.delete(id)
    pending.delete(id)
    automations.value = automations.value.filter((a) => a.id !== id)
    delete runsByWorker.value[id]
    if (selectedId.value === id) selectedId.value = null
  }

  /** Read everything again: the boot load, the safety net under the pushes, and after a refusal. */
  async function refresh(): Promise<void> {
    const list = await window.api.automationsList()
    readOnly.value = list.readOnly ?? null
    automations.value = list.items.map((a) => {
      const patch = pending.get(a.id)
      return patch ? withPatch(a, patch) : a
    })
  }

  function applyChange(change: AutomationsChange): void {
    for (const id of change.removed) drop(id)
    for (const a of change.items) {
      adopt(a)
      // A change is how a finished or skipped run shows up.
      void loadRuns(a.id).catch(() => {})
    }
  }

  async function init(): Promise<void> {
    await refresh()
    loaded.value = true
    unsubChanged?.()
    unsubChanged = window.api.onAutomationsChanged(applyChange)
    await loadAllRuns()
  }

  function dispose(): void {
    unsubChanged?.()
    unsubChanged = null
    for (const timer of saveTimers.values()) clearTimeout(timer)
    saveTimers.clear()
    pending.clear()
  }

  /** Run one write. A refusal is shown, and the store goes back to what main holds. */
  async function write(job: () => Promise<void>): Promise<void> {
    try {
      await job()
      saveError.value = null
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      saveError.value = readOnly.value ?? message.replace(ERROR_PREFIX, '')
      await refresh().catch(() => {})
    }
  }

  /** Send `id`'s pending change now, bypassing the debounce. */
  async function flush(id: string): Promise<void> {
    clearTimeout(saveTimers.get(id))
    saveTimers.delete(id)
    const patch = pending.get(id)
    pending.delete(id)
    if (!patch) return
    await write(async () => adopt(await window.api.automationsSave(toPlain({ ...patch, id }))))
  }

  /** Echo `patch` at once and (re)start `id`'s 300ms debounce. */
  function save(id: string, patch: AutomationPatch): void {
    pending.set(id, { ...pending.get(id), ...patch })
    automations.value = automations.value.map((a) => (a.id === id ? withPatch(a, patch) : a))
    clearTimeout(saveTimers.get(id))
    saveTimers.set(
      id,
      setTimeout(() => void flush(id), 300)
    )
  }

  /** A new automation: off, every 30 minutes, in `folder`. Main fills every other default. */
  async function create(folder: string): Promise<AutomationView | null> {
    let created: AutomationView | null = null
    await write(async () => {
      created = await window.api.automationsSave({
        name: '',
        triggers: [{ kind: 'interval', everyMinutes: 30 }],
        do: { kind: 'prompt', prompt: '' },
        folders: [folder]
      })
      adopt(created)
      selectedId.value = created.id
      selectedFolder.value = folder
    })
    return created
  }

  /** T483: main stamps `pinnedAt`; the local one only moves the row at once. */
  async function setPinned(id: string, pinned: boolean): Promise<void> {
    automations.value = automations.value.map((a) => {
      if (a.id !== id) return a
      const { pinnedAt: _old, ...rest } = a
      void _old
      return pinned ? { ...rest, pinnedAt: a.pinnedAt ?? Date.now() } : rest
    })
    await write(async () => {
      await window.api.schedulerSetPinned(id, pinned)
    })
  }

  async function setEnabled(id: string, enabled: boolean): Promise<void> {
    await flush(id)
    automations.value = automations.value.map((a) => (a.id === id ? { ...a, enabled } : a))
    await write(async () => adopt(await window.api.automationsSetEnabled(id, enabled)))
  }

  async function remove(id: string): Promise<void> {
    await write(async () => {
      await window.api.automationsDelete(id)
      drop(id)
    })
  }

  /** In `folder`, or once in every project without it. */
  async function runNow(id: string, folder?: string): Promise<void> {
    await flush(id)
    await write(async () => {
      await window.api.automationsRunNow(id, folder)
    })
  }

  /** Automations P1: lift the pause, reset the streak and run. */
  async function tryAgain(id: string): Promise<void> {
    await flush(id)
    await write(async () => {
      await window.api.schedulerTryAgain(id)
    })
  }

  async function stop(id: string, folder?: string): Promise<void> {
    await write(async () => {
      await window.api.automationsStopRun(id, folder)
    })
  }

  async function loadRuns(id: string): Promise<ProjectRun[]> {
    const runs = await window.api.automationsRuns(id)
    runsByWorker.value = { ...runsByWorker.value, [id]: runs }
    return runs
  }

  /** Every history: the list draws ticks on every row (T590). */
  async function loadAllRuns(): Promise<void> {
    // allSettled: one unreadable history must not hide every other row's ticks, and `init()` runs
    // fire-and-forget from the footer, so nothing here may reject.
    await Promise.allSettled(automations.value.map((a) => loadRuns(a.id)))
  }

  return {
    automations,
    runsByWorker,
    runningIds,
    selectedId,
    selectedFolder,
    loaded,
    readOnly,
    saveError,
    init,
    dispose,
    refresh,
    save,
    flush,
    create,
    setPinned,
    setEnabled,
    remove,
    runNow,
    tryAgain,
    stop,
    loadRuns,
    loadAllRuns
  }
})
