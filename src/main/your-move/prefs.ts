/**
 * Your move preferences: the one mode setting plus a per-folder off switch.
 *
 * Pure plus one small file: no electron import, so it runs in the plain `node` vitest env.
 * `ipc.ts` is the electron shell around it.
 */

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { atomicWriteFile } from '../mcp/atomic-write'
import type { YourMoveMode } from './core'

export type { YourMoveMode } from './core'

export interface YourMovePrefs {
  version: 1
  /** Unset until the operator chooses: then {@link DEFAULT_YOUR_MOVE_MODE} applies. */
  mode?: YourMoveMode
  /** Folders (and everything under them) the judge never reads. */
  disabledFolders: string[]
  firstRunNoticeSeen: boolean
  /** Whether mid-turn cards reach the queue. No UI: flipped by the maintainer after Observe. */
  midTurnLive: boolean
  /**
   * The cutoff (epoch ms): nothing written before it is judged and the cards opened before it
   * are closed. Set when Your move leaves Off and by Start fresh; never from a pane patch. Absent
   * means no cutoff (an install that was already on when the cutoff shipped).
   */
  activeSince?: number
}

/** Off until the maintainer accepts a week of Observe cards (U5 moves the default to Live). */
export const DEFAULT_YOUR_MOVE_MODE: YourMoveMode = 'off'

const MODES: readonly YourMoveMode[] = ['off', 'observe', 'live']

export function effectiveMode(p: YourMovePrefs): YourMoveMode {
  return p.mode ?? DEFAULT_YOUR_MOVE_MODE
}

/** Leaving Off drops every cursor, so the days spent Off are never judged and never spend quota. */
export function needsCursorReset(prev: YourMoveMode, next: YourMoveMode): boolean {
  return prev === 'off' && next !== 'off'
}

const trimSlash = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, '') : p)

export function isFolderDisabled(p: YourMovePrefs, folder: string): boolean {
  const target = trimSlash(folder)
  return p.disabledFolders.some((d) => {
    const root = trimSlash(d)
    return target === root || target.startsWith(root + '/')
  })
}

function defaults(): YourMovePrefs {
  return { version: 1, disabledFolders: [], firstRunNoticeSeen: false, midTurnLive: false }
}

/** Keep only well-typed fields: the file is user-writable and a patch comes over IPC. */
function sanitize(input: unknown, base: YourMovePrefs): YourMovePrefs {
  const out = { ...base }
  if (typeof input !== 'object' || input === null) return out
  const o = input as Record<string, unknown>
  if (typeof o.mode === 'string' && MODES.includes(o.mode as YourMoveMode)) {
    out.mode = o.mode as YourMoveMode
  }
  if (Array.isArray(o.disabledFolders)) {
    out.disabledFolders = o.disabledFolders.filter(
      (f): f is string => typeof f === 'string' && f.length > 0
    )
  }
  if (typeof o.firstRunNoticeSeen === 'boolean') out.firstRunNoticeSeen = o.firstRunNoticeSeen
  if (typeof o.midTurnLive === 'boolean') out.midTurnLive = o.midTurnLive
  if (typeof o.activeSince === 'number' && Number.isFinite(o.activeSince) && o.activeSince > 0) {
    out.activeSince = o.activeSince
  }
  return out
}

/**
 * What a patch from the pane becomes: it can never name `activeSince` itself, and the change
 * that takes Your move out of Off sets it to `now`. Observe to Live and back keeps it.
 */
export function planPrefs(
  prev: YourMovePrefs,
  patch: unknown,
  now: number
): { patch: Partial<YourMovePrefs>; activated: boolean } {
  const rest: Record<string, unknown> =
    typeof patch === 'object' && patch !== null ? { ...(patch as Record<string, unknown>) } : {}
  delete rest.activeSince
  const next = sanitize(rest, prev)
  const activated = needsCursorReset(effectiveMode(prev), effectiveMode(next))
  return {
    patch: activated ? { ...(rest as Partial<YourMovePrefs>), activeSince: now } : rest,
    activated
  }
}

export async function readYourMovePrefs(filePath: string): Promise<YourMovePrefs> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(filePath, 'utf8'))
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      (parsed as { version?: unknown }).version !== 1
    ) {
      return defaults()
    }
    return sanitize(parsed, defaults())
  } catch {
    return defaults()
  }
}

/**
 * Put the cutoff back to `since`, or remove it when `since` is undefined (T848): a Start fresh
 * whose cards could not be closed undoes its cutoff. `written` is what that Start fresh just
 * saved; the file is not read again, so prefs that cannot be read are never replaced by defaults.
 */
export async function restoreActiveSince(
  filePath: string,
  written: YourMovePrefs,
  since: number | undefined
): Promise<YourMovePrefs> {
  const next = { ...written }
  if (since === undefined) delete next.activeSince
  else next.activeSince = since
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await atomicWriteFile(filePath, JSON.stringify(next, null, 2) + '\n', 0o600)
  return next
}

export async function writeYourMovePrefs(
  filePath: string,
  patch: Partial<YourMovePrefs>
): Promise<YourMovePrefs> {
  const next = sanitize(patch, await readYourMovePrefs(filePath))
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await atomicWriteFile(filePath, JSON.stringify(next, null, 2) + '\n', 0o600)
  return next
}
