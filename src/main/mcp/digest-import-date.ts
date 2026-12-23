/**
 * When a session was last talked in: the time of the last line of a person or of Claude. A line the
 * CLI writes later (a rename, a system note) is not the session's activity.
 */

import { promises as fs } from 'node:fs'

/** How much of the end of a transcript is looked at. */
const TAIL_BYTES = 256 * 1024

/** The time of the last message near the end of the file, or null where none can be read. */
export async function readLastMessageAt(path: string): Promise<number | null> {
  let tail: string
  try {
    const file = await fs.open(path, 'r')
    try {
      const { size } = await file.stat()
      const length = Math.min(size, TAIL_BYTES)
      const buffer = Buffer.alloc(length)
      await file.read(buffer, 0, length, size - length)
      tail = buffer.toString('utf8')
    } finally {
      await file.close()
    }
  } catch {
    return null
  }
  const lines = tail.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const line = JSON.parse(lines[i]!) as {
        type?: unknown
        timestamp?: unknown
        isMeta?: unknown
        isSidechain?: unknown
      }
      if (line.type !== 'user' && line.type !== 'assistant') continue
      if (line.isMeta || line.isSidechain || typeof line.timestamp !== 'string') continue
      const at = Date.parse(line.timestamp)
      if (Number.isFinite(at)) return at
    } catch {
      // A cut first line, a blank one or a broken one.
    }
  }
  return null
}
