/**
 * Tells the operator, in Activity, that a project's memory is closed: once for each project and
 * link, never once a session, so nothing that should have been captured is lost in silence. A
 * notice that cannot be sent yet (no window at app start) waits and is sent then.
 */
import { memoryClosedMessage } from '../shared/memory-closed'
import { onMemoryNote } from './mcp/memory-write-note'
import { noticeKeys } from './notice-keys'

export interface MemoryClosedNotice {
  folderPath: string
  title: string
  description: string
  kind: 'warning'
}

const FIRST_RETRY_MS = 500
const MAX_RETRY_MS = 30_000

interface Waiting {
  folderPath: string
  key: string
  description: string
}

/** Sends the notices over `dispatch`. Returns the way to stop. */
export function registerMemoryClosedNotice(
  dispatch: (notice: MemoryClosedNotice) => Promise<unknown>
): () => void {
  const waiting = new Map<string, Waiting>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let retryIn = FIRST_RETRY_MS
  let sending = false
  let stopped = false

  async function send({ folderPath, key, description }: Waiting): Promise<void> {
    const claim = await noticeKeys().claim(folderPath, key)
    if (claim.deduped) return
    const title = 'Project memory is not being read or written'
    try {
      const res = await dispatch({ folderPath, title, description, kind: 'warning' })
      // The window answers a notice it could not take; that one is not said either.
      if ((res as { ok?: boolean } | undefined)?.ok === false) {
        throw new Error('the window did not take the notice')
      }
    } catch (err) {
      await claim.release()
      throw err
    }
  }

  async function flush(): Promise<void> {
    if (sending || stopped) return
    sending = true
    let failed: unknown
    for (const [id, notice] of waiting) {
      try {
        await send(notice)
        waiting.delete(id)
      } catch (err) {
        failed = err
      }
    }
    sending = false
    if (!failed) {
      retryIn = FIRST_RETRY_MS
      return
    }
    // Said once per wait, not once per try.
    if (retryIn === FIRST_RETRY_MS) {
      console.warn('[memory] the closed-memory notice is not sent yet', failed)
    }
    if (stopped || timer) return
    timer = setTimeout(() => {
      timer = null
      void flush()
    }, retryIn)
    timer.unref?.()
    retryIn = Math.min(retryIn * 2, MAX_RETRY_MS)
  }

  const unsubscribe = onMemoryNote({
    closed: (project) => {
      const key = `memory-link:${project.why}:${project.link}`
      waiting.set(`${project.checkout}\0${key}`, {
        folderPath: project.checkout,
        key,
        description: memoryClosedMessage(project)
      })
      // With a try already due, it goes with that one.
      if (!timer) void flush()
    }
  })
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    unsubscribe()
  }
}
