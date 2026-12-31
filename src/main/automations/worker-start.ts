/**
 * Automations P6 S-3: start a worker's session, and learn its id from what main mints at the spawn
 * (`pty:create`), not from a hook's folder and prompt. A start that gives up, or is cancelled, leaves
 * nothing behind: its row is parked and no later boot of it may spawn.
 *
 * Electron-free.
 */

import { realpath } from 'node:fs/promises'
import type { StartAnswer } from './jobs-shell'
import { noteWorkerSpawn } from './tick-sessions'

export interface WorkerStarterDeps {
  /** Ask the window for a dispatched row: `{ sessionId }` (a synthetic id) or `{ error }`. */
  dispatch(folder: string, prompt: string): Promise<unknown>
  /** End the process held under this row, if there is one. */
  park(row: string): void
  /** Add a folder the window does not know to the sidebar; one already pinned is left as it is. */
  adopt(folder: string): Promise<unknown>
  timeoutMs: number
}

type Ack = { sessionId?: unknown; error?: unknown } | null | undefined

/** How often the window is asked again after its folder was added. */
const ADOPTED_POLL_MS = 150

export function createWorkerStarter(
  deps: WorkerStarterDeps
): (req: {
  folder: string
  prompt: string
  workerId: string
  signal?: AbortSignal
}) => Promise<StartAnswer> {
  return async ({ folder, prompt, workerId, signal }) => {
    if (signal?.aborted) return { ok: false, reason: 'cancelled' }
    const note = noteWorkerSpawn(prompt, Date.now(), { workerId, folder })
    let row = ''
    let gaveUp = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancel = (): void => undefined
    const stopped = new Promise<StartAnswer>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, reason: 'timeout' }), deps.timeoutMs)
      cancel = () => resolve({ ok: false, reason: 'cancelled' })
      signal?.addEventListener('abort', cancel)
    })
    const booted = async (): Promise<StartAnswer> => {
      // The window knows a folder by its real path and looks it up as spelled.
      const real = await realpath(folder).catch(() => folder)
      let ack = (await deps.dispatch(real, prompt)) as Ack
      if (ack?.error === 'FOLDER_NOT_FOUND' && !gaveUp) {
        await deps.adopt(real)
        // The window learns of the folder a moment later; the start's own timeout ends the wait.
        while (ack?.error === 'FOLDER_NOT_FOUND' && !gaveUp) {
          await new Promise((resolve) => setTimeout(resolve, ADOPTED_POLL_MS))
          if (!gaveUp) ack = (await deps.dispatch(real, prompt)) as Ack
        }
      }
      if (typeof ack?.sessionId !== 'string' || !ack.sessionId) {
        return { ok: false, reason: String(ack?.error ?? 'no session id') }
      }
      row = ack.sessionId
      note.bind(row)
      // The window answered after the start was given up.
      if (gaveUp) deps.park(row)
      const sessionId = await note.spawned
      return sessionId ? { ok: true, sessionId } : { ok: false, reason: 'cancelled' }
    }
    const giveUp = (): void => {
      gaveUp = true
      // Refuse first: nothing may spawn between the park and the answer.
      note.refuse()
      // A spawn can have landed although the dispatch never answered.
      const held = row || note.row
      if (held) deps.park(held)
    }
    try {
      const answer = await Promise.race([booted(), stopped])
      if (!answer.ok) giveUp()
      return answer
    } catch (err) {
      giveUp()
      return { ok: false, reason: err instanceof Error ? err.message : String(err) }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    }
  }
}
