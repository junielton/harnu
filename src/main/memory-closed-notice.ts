/**
 * Tells the operator, in Activity, that a project's memory is closed: once for each project and
 * link, never once a session, so nothing that should have been captured is lost in silence.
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

/** Sends the notices over `dispatch`. Returns the way to stop. */
export function registerMemoryClosedNotice(
  dispatch: (notice: MemoryClosedNotice) => Promise<unknown>
): () => void {
  async function tell(folderPath: string, key: string, description: string): Promise<void> {
    const claim = await noticeKeys().claim(folderPath, key)
    if (claim.deduped) return
    const title = 'Project memory is not being read or written'
    try {
      await dispatch({ folderPath, title, description, kind: 'warning' })
    } catch (err) {
      await claim.release()
      throw err
    }
  }
  return onMemoryNote({
    closed: (project) => {
      const key = `memory-link:${project.why}:${project.link}`
      void tell(project.checkout, key, memoryClosedMessage(project)).catch((err) =>
        console.warn('[memory] the closed-memory notice was not sent', err)
      )
    }
  })
}
