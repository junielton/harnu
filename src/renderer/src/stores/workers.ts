import { defineStore } from 'pinia'
import { ref, shallowRef } from 'vue'
import type { WorkerAnswer, WorkerDraft, WorkersList, WorkerView } from '../../../preload'
import { refusalText } from '../lib/automations-view'
import { useAutomationsStore } from './automations'

/** A card that just finished stays among the cards this long (PRD §7.16). */
export const FINISH_LINGER_MS = 5_000

/** What the worker dialog was opened from. `seq` makes each opening a new dialog. */
export type WorkerDialogState =
  | { seq: number; kind: 'new'; folder?: string }
  | { seq: number; kind: 'handOff'; sessionId: string }

/**
 * Automations phase 6, S-7 — the workers as main sends them (design.md §6 "Workers section"). Held
 * live the way the automations store is: the footer pill for the whole session, the takeover while
 * it is mounted. A refused action shows in the takeover's "Not saved." strip.
 */
export const useWorkersStore = defineStore('workers', () => {
  // Shallow: main sends whole lists.
  const items = shallowRef<WorkerView[]>([])
  const loaded = ref(false)
  /** Why no worker can be changed, when `workers.json` cannot be written. */
  const readOnly = ref<string | null>(null)
  /** Each section's "Show all" and fold, so they are as they were after a detail (PRD §7.17). */
  const folds = ref<Record<string, { showAll: boolean; finishedOpen: boolean }>>({})
  /** The jobs that just finished and are still drawn as cards. */
  const lingering = ref<ReadonlySet<string>>(new Set())
  /** What each of them was, so its card stays in place. */
  const before = new Map<string, WorkerView>()
  /** The worker whose **End it** is waiting for its confirm. */
  const endingId = ref<string | null>(null)

  /** The worker dialog (S-8), mounted once by the app. */
  const dialog = ref<WorkerDialogState | null>(null)

  let seq = 0
  let unsub: (() => void) | null = null
  let holders = 0
  let pushes = 0
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  function apply(list: readonly WorkerView[]): void {
    const known = new Map(items.value.map((w) => [w.id, w]))
    for (const w of list) {
      const was = known.get(w.id)
      if (w.state === 'finished' && was && was.state !== 'finished') {
        before.set(w.id, was)
        linger(w.id)
      }
    }
    items.value = [...list]
  }

  function linger(id: string): void {
    lingering.value = new Set([...lingering.value, id])
    clearTimeout(timers.get(id))
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id)
        before.delete(id)
        const next = new Set(lingering.value)
        next.delete(id)
        lingering.value = next
      }, FINISH_LINGER_MS)
    )
  }

  function onPush(list: WorkersList): void {
    pushes++
    apply(list.workers)
    readOnly.value = list.readOnly ?? null
    loaded.value = true
  }

  /** A list that does not arrive leaves the section out: nothing was lost, so nothing is refused. */
  async function refresh(): Promise<void> {
    const from = pushes
    try {
      const list = await window.api.workersList()
      // A push that landed while this read was in flight is main's newer word.
      if (!Array.isArray(list?.workers) || from !== pushes) return
      apply(list.workers)
      readOnly.value = list.readOnly ?? null
      loaded.value = true
    } catch (err) {
      console.warn('[workers] could not read the list:', err)
    }
  }

  /** Every `init()` is paired with one `dispose()`. */
  async function init(): Promise<void> {
    holders++
    unsub ??= window.api.onWorkersChanged(onPush)
    await refresh()
  }

  function dispose(): void {
    holders = Math.max(0, holders - 1)
    if (holders > 0) return
    unsub?.()
    unsub = null
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    before.clear()
    lingering.value = new Set()
  }

  async function ask(call: () => Promise<WorkerAnswer>): Promise<void> {
    try {
      const answer = await call()
      if (!answer) return
      if (!answer.ok) {
        useAutomationsStore().refused = answer.error ?? answer.code
        return
      }
      apply(items.value.map((w) => (w.id === answer.worker.id ? answer.worker : w)))
    } catch (err) {
      useAutomationsStore().refused = refusalText(err)
    }
  }

  const stop = (id: string): Promise<void> => ask(() => window.api.workersStop(id))
  const wakeNow = (id: string): Promise<void> => ask(() => window.api.workersWakeNow(id))
  const extend = (id: string): Promise<void> => ask(() => window.api.workersExtend(id))
  const tryAgain = (id: string): Promise<void> => ask(() => window.api.workersTryAgain(id))
  const confirm = (id: string, yes: boolean): Promise<void> =>
    ask(() => window.api.workersConfirm(id, yes))

  /** **New → Worker** and the empty line's **New worker**. */
  function openNew(folder?: string): void {
    dialog.value = { seq: ++seq, kind: 'new', ...(folder ? { folder } : {}) }
  }
  /** **Hand off to a worker…** on a session. */
  function handOff(sessionId: string): void {
    dialog.value = { seq: ++seq, kind: 'handOff', sessionId }
  }
  function closeDialog(): void {
    dialog.value = null
  }

  /** **Start worker**. A refusal goes back to the dialog, which stays open. */
  async function start(draft: WorkerDraft): Promise<WorkerAnswer> {
    try {
      const answer = await window.api.workersStart(draft)
      if (answer.ok && !items.value.some((w) => w.id === answer.worker.id)) {
        apply([...items.value, answer.worker])
      }
      return answer
    } catch (err) {
      return { ok: false, code: 'IPC_FAILED', error: refusalText(err) }
    }
  }

  function fold(scope: string): { showAll: boolean; finishedOpen: boolean } {
    folds.value[scope] ??= { showAll: false, finishedOpen: false }
    return folds.value[scope]
  }
  /** The takeover closed: the next one opens closed. */
  function resetFolds(): void {
    folds.value = {}
  }

  /** **End it** asks once. */
  function askEnd(id: string): void {
    endingId.value = id
  }
  function cancelEnd(): void {
    endingId.value = null
  }
  async function end(): Promise<void> {
    const id = endingId.value
    if (!id) return
    endingId.value = null
    await ask(() => window.api.workersEnd(id))
  }

  return {
    items,
    loaded,
    readOnly,
    dialog,
    openNew,
    handOff,
    closeDialog,
    start,
    fold,
    resetFolds,
    lingering,
    before,
    endingId,
    init,
    dispose,
    refresh,
    stop,
    wakeNow,
    extend,
    tryAgain,
    confirm,
    askEnd,
    cancelEnd,
    end
  }
})
