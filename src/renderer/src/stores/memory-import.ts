import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { MemoryImportResult, MemoryImportState } from '../../../preload'

type Action = Parameters<typeof window.api.memoryImport>[1]

/**
 * The digest import as the Memory pane sees it. The run itself lives in main, keyed by the
 * checkout whose memory it writes, so a repo's worktrees share one answer and closing a pane
 * stops nothing.
 */
export const useMemoryImportStore = defineStore('memory-import', () => {
  const checkouts = ref<Map<string, string>>(new Map())
  const states = ref<Map<string, MemoryImportState>>(new Map())
  let subscribed = false

  function keep(checkout: string, state: MemoryImportState): void {
    states.value = new Map(states.value).set(checkout, state)
  }

  /** The state of this folder's memory; null until it was asked for. */
  function peek(folder: string): MemoryImportState | null {
    const checkout = checkouts.value.get(folder)
    return checkout === undefined ? null : (states.value.get(checkout) ?? null)
  }

  async function send(folder: string, action: Action): Promise<void> {
    if (!folder) return
    if (!subscribed) {
      subscribed = true
      window.api.onMemoryImportChanged(({ checkout, state }) => keep(checkout, state))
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

  return { peek, send }
})
