import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { MemoryImportResult, MemoryImportState } from '../../../preload'
import { persistedSet } from './persisted'

type Action = Parameters<typeof window.api.memoryImport>[1]

/** The repositories whose import is no longer offered on every tab, by checkout. */
const OFFER_OVER_KEY = 'om2tab.memoryImportOfferOver'

/** No session is left that an import could still take (`nothingLeft` in main's digest import). */
function nothingWaits(state: MemoryImportState): boolean {
  if (state.phase === 'idle') return !!state.complete
  if (state.phase === 'done' && (state.stopped || state.counts.failed)) return false
  if (state.phase !== 'done' && state.phase !== 'nothing') return false
  const skipped = state.phase === 'done' ? state.counts.skipped : state.skipped
  return !skipped.running && !skipped.busy && !skipped.off && !skipped.unchecked
}

/**
 * The digest import as the Memory pane sees it. The run itself lives in main, keyed by the
 * checkout whose memory it writes, so a repo's worktrees share one answer and closing a pane
 * stops nothing.
 */
export const useMemoryImportStore = defineStore('memory-import', () => {
  const checkouts = ref<Map<string, string>>(new Map())
  const states = ref<Map<string, MemoryImportState>>(new Map())
  let subscribed = false
  // Written down, because main forgets at a restart what it found waiting.
  const over = persistedSet<string>(OFFER_OVER_KEY)

  function keep(checkout: string, state: MemoryImportState): void {
    states.value = new Map(states.value).set(checkout, state)
    if (nothingWaits(state)) over.add(checkout)
  }

  /** The state of this folder's memory; null until it was asked for. */
  function peek(folder: string): MemoryImportState | null {
    const checkout = checkouts.value.get(folder)
    const state = checkout === undefined ? null : (states.value.get(checkout) ?? null)
    // "Off" answers for the folder that asked, not for the repository's other folders.
    return state?.phase === 'off' && state.folder !== folder ? { phase: 'idle' } : state
  }

  async function send(folder: string, action: Action): Promise<void> {
    if (!folder) return
    if (!subscribed) {
      subscribed = true
      window.api.onMemoryImportChanged?.(({ checkout, state }) => keep(checkout, state))
    }
    let res: MemoryImportResult
    try {
      res = await window.api.memoryImport(folder, action)
    } catch {
      return
    }
    if (!res?.ok) return
    const known = checkouts.value.get(folder) !== undefined
    checkouts.value = new Map(checkouts.value).set(folder, res.checkout)
    // A change pushed while this answer travelled is newer than it.
    if (action === 'state' || !known) keep(res.checkout, res.state)
  }

  /**
   * Whether this folder's memory still offers the import on every tab: something may wait, and the
   * offer was not closed. False until the state was asked for.
   */
  function offered(folder: string): boolean {
    const checkout = checkouts.value.get(folder)
    const state = peek(folder)
    return !!state && !nothingWaits(state) && !over.has(checkout!)
  }

  /** The operator closed the offer: for this repository, for good. */
  function closeOffer(folder: string): void {
    const checkout = checkouts.value.get(folder)
    if (checkout !== undefined) over.add(checkout)
  }

  /** The main checkout of the repository this folder belongs to; null until the state was asked for. */
  const checkoutOf = (folder: string): string | null => checkouts.value.get(folder) ?? null

  return { peek, send, offered, closeOffer, checkoutOf }
})
