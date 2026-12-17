/**
 * Automations P5 S-3: `<userData>/automations-github.json`, where the notifications cursor waits while
 * Harnu is closed, so a review requested overnight still starts its run at boot (R-9). Since stp-16 it
 * also holds the hints the reads left unconfirmed (R-12), written in the same atomic write as the
 * cursor, so a cursor is never stored without the hints its read left. An older Harnu reads the cursor
 * and ignores `hints`. Anything this Harnu cannot read is no cursor: the reader then starts from now,
 * so old notifications never fire. Electron-free on purpose.
 */

import { promises as fs } from 'node:fs'
import { atomicWriteFile } from '../mcp/atomic-write'
import { REPO_RE } from './events-core'
import type { Hint } from './github-confirm-core'

const VERSION = 1

/** What the file holds: the notifications cursor and the held hints. */
export interface GithubState {
  cursor: string | null
  hints: Hint[]
}

const isDate = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v))

function hintOf(v: unknown): Hint | null {
  if (!v || typeof v !== 'object') return null
  const { repo, number, on, since, arrivedAt } = v as Record<string, unknown>
  if (typeof repo !== 'string' || !REPO_RE.test(repo)) return null
  if (!Number.isSafeInteger(number) || (number as number) <= 0) return null
  if (on !== 'review-requested' && on !== 'reply') return null
  if (!isDate(since) || typeof arrivedAt !== 'number' || !Number.isFinite(arrivedAt)) return null
  return { repo, number: number as number, on, since, arrivedAt }
}

export async function readGithubState(file: string): Promise<GithubState> {
  const none: GithubState = { cursor: null, hints: [] }
  try {
    const v: unknown = JSON.parse(await fs.readFile(file, 'utf8'))
    if (!v || typeof v !== 'object') return none
    const { version, notificationsCursor, hints } = v as Record<string, unknown>
    if (version !== VERSION || !isDate(notificationsCursor)) return none
    const held = Array.isArray(hints) ? hints.map(hintOf).filter((h): h is Hint => h !== null) : []
    return { cursor: notificationsCursor, hints: held }
  } catch {
    return none
  }
}

export async function writeGithubState(
  file: string,
  state: { cursor: string; hints: readonly Hint[] }
): Promise<void> {
  const body =
    JSON.stringify(
      { version: VERSION, notificationsCursor: state.cursor, hints: state.hints },
      null,
      2
    ) + '\n'
  await atomicWriteFile(file, body, 0o600)
}
