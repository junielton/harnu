/**
 * Automations P5 S-3: `<userData>/automations-github.json`, where the notifications cursor waits while
 * Harnu is closed, so a review requested overnight still starts its run at boot (R-9). Anything this
 * Harnu cannot read is no cursor: the reader then starts from now, so old notifications never fire.
 * Electron-free on purpose.
 */

import { promises as fs } from 'node:fs'
import { atomicWriteFile } from '../mcp/atomic-write'

const VERSION = 1

export async function readCursorFile(file: string): Promise<string | null> {
  try {
    const v: unknown = JSON.parse(await fs.readFile(file, 'utf8'))
    if (!v || typeof v !== 'object') return null
    const { version, notificationsCursor } = v as Record<string, unknown>
    if (version !== VERSION || typeof notificationsCursor !== 'string') return null
    return Number.isFinite(Date.parse(notificationsCursor)) ? notificationsCursor : null
  } catch {
    return null
  }
}

export async function writeCursorFile(file: string, iso: string): Promise<void> {
  const body = JSON.stringify({ version: VERSION, notificationsCursor: iso }, null, 2) + '\n'
  await atomicWriteFile(file, body, 0o600)
}
