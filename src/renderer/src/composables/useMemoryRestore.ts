import { onScopeDispose, ref, shallowRef, type Ref, type ShallowRef } from 'vue'
import type {
  AcceptRemovalResult,
  ClearHistoryResult,
  LoadBackupResult,
  MemoryScope,
  RestoreMemoryResult,
  RestorePageResult,
  SaveBackupResult
} from '../../../preload'
import { asOfTime } from '../components/pr-stack-format'

/**
 * What is done to a memory's history (memory safe store S-4 and S-5): its restores, the backup file
 * and Clear history, for the history view and the empty pane. The pane owns it, so an answer outlives the view that asked: what was written is read
 * again, and its words are shown only to who is still looking.
 */

export type RestoreRequest =
  // `at`: when the change was made. `undo`: it was a restore, so the view asks before it writes.
  | {
      kind: 'page'
      scope: MemoryScope
      commit: string
      page: string
      at: number
      undo?: boolean
    }
  | { kind: 'memory'; scope: MemoryScope }
  // `token`: what was held when it was shown; only that is accepted.
  | { kind: 'accept'; scope: MemoryScope; token: string }
  // `title`: the file dialog's.
  | { kind: 'save' | 'load'; scope: MemoryScope; title: string }
  | { kind: 'clear'; scope: MemoryScope }

export type RestoreAnswer =
  | RestorePageResult
  | RestoreMemoryResult
  | AcceptRemovalResult
  | SaveBackupResult
  | LoadBackupResult
  | ClearHistoryResult

/** What waits for a yes: the history's own question, or the view's before it undoes a restore. */
export type RestoreQuestion =
  | Extract<
      RestorePageResult | RestoreMemoryResult | LoadBackupResult | ClearHistoryResult,
      { why: 'confirm' }
    >
  | { why: 'undo'; token: undefined }

export interface MemoryRestore {
  /** What is on its way: a second press does nothing while it is. */
  running: ShallowRef<RestoreRequest | null>
  /** A restore that waits for a yes. `again`: a yes given before no longer held. */
  ask: ShallowRef<{ request: RestoreRequest; answer: RestoreQuestion; again: boolean } | null>
  /** How the last one ended; a null answer is a call that failed. */
  said: ShallowRef<{ request: RestoreRequest; answer: RestoreAnswer | null } | null>
  /** Counts the answers after which the memory or its history may differ. */
  changed: Ref<number>
  run: (request: RestoreRequest) => Promise<void>
  confirm: () => Promise<void>
  cancel: () => void
  dismiss: () => void
  /** The view was left, or looks elsewhere: an answer under way is no longer shown. */
  reset: () => void
}

export function useMemoryRestore(): MemoryRestore {
  const running: MemoryRestore['running'] = shallowRef(null)
  const ask: MemoryRestore['ask'] = shallowRef(null)
  const said: MemoryRestore['said'] = shallowRef(null)
  const changed = ref(0)
  let generation = 0
  let gone = false
  onScopeDispose(() => (gone = true))

  function call(request: RestoreRequest, token?: string): Promise<RestoreAnswer> {
    if (request.kind === 'page') {
      const { commit, page } = request
      return window.api.memoryHistoryRestorePage(request.scope, { commit, page, confirm: token })
    }
    if (request.kind === 'memory') {
      return window.api.memoryHistoryRestoreMemory(request.scope, token)
    }
    if (request.kind === 'accept') {
      return window.api.memoryHistoryAcceptRemoval(request.scope, request.token)
    }
    if (request.kind === 'save') return window.api.memoryBackupSave(request.scope, request.title)
    if (request.kind === 'load') {
      return window.api.memoryBackupLoad(request.scope, request.title, token)
    }
    return window.api.memoryHistoryClear(request.scope, token)
  }

  async function run(request: RestoreRequest, token?: string): Promise<void> {
    if (running.value) return
    running.value = request
    ask.value = null
    said.value = null
    const at = generation
    let answer: RestoreAnswer | null = null
    try {
      answer = await call(request, token)
    } catch (err) {
      console.warn('[memory history] a call failed:', err)
    }
    running.value = null
    if (gone) return
    // The file dialog was closed: nothing happened, and nothing is said.
    if (answer?.ok && 'canceled' in answer) return
    // An Accept removal that no longer matches is no question: it is pressed again, on new numbers.
    if (answer && !answer.ok && answer.why === 'confirm' && request.kind !== 'accept') {
      if (at === generation) {
        ask.value = { request, answer: answer as RestoreQuestion, again: token !== undefined }
      }
      return
    }
    changed.value++
    if (at === generation) said.value = { request, answer }
  }

  return {
    running,
    ask,
    said,
    changed,
    run: async (request) => {
      if (request.kind !== 'page' || !request.undo) return run(request)
      if (running.value) return
      said.value = null
      ask.value = { request, answer: { why: 'undo', token: undefined }, again: false }
    },
    confirm: async () => {
      const open = ask.value
      if (open) await run(open.request, open.answer.token)
    },
    cancel: () => (ask.value = null),
    dismiss: () => (said.value = null),
    reset: () => {
      generation++
      ask.value = null
      said.value = null
    }
  }
}

/** "today at 09:41", "yesterday at …" or "{date} at …": when the history was last saved. */
export function historyWhen(
  at: number,
  locale: string,
  t: (key: string, values: Record<string, string>) => string
): string {
  const time = historyTime(at, locale)
  const day = historyDay(at)
  if (day === 'date') {
    const date = new Date(at).toLocaleDateString(locale, { dateStyle: 'medium' })
    return t('memoryPane.history.when.date', { date, time })
  }
  return t(`memoryPane.history.when.${day}`, { time })
}

export const historyTime = (at: number, locale: string): string => asOfTime(at, at, locale)

/**
 * For every button here that writes (design.md — Memory pane): a button that appears, or moves,
 * where the first click landed does not take the second click of a double-click.
 */
export function ignoreSecondClick(event: MouseEvent): void {
  if (event.detail > 1) event.stopPropagation()
}

export function historyDay(at: number): 'today' | 'yesterday' | 'date' {
  const day = new Date(at).toDateString()
  const now = new Date()
  if (day === now.toDateString()) return 'today'
  now.setDate(now.getDate() - 1)
  return day === now.toDateString() ? 'yesterday' : 'date'
}
