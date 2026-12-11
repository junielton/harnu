// Which Your move cards hold a session or a folder against an action that would close them
// (`archive_session`, `remove_folder`, and Cleanup archiving the idle session that opened a merged
// or closed PR). Shared so every one of them refuses on exactly the same cards.

import * as path from 'node:path'
import { app } from 'electron'
import type { YourMoveCard } from './core'
import { effectiveMode, readYourMovePrefs } from './prefs'
import { getYourMoveStore, type YourMoveStore } from './store'

/**
 * The file `src/main/your-move/ipc.ts` keeps the operator's mode in. The prefs are written
 * before the in-memory copy changes, so reading the file here always sees the current mode.
 */
export const YOUR_MOVE_PREFS_FILE = 'your-move-prefs.json'

/** A card the operator can see in the queue: open and in the live lane (Observe cards show in no queue). */
export const isQueueVisibleCard = (c: YourMoveCard): boolean =>
  c.closedAt === undefined && c.lane === 'live'

/**
 * A visible card that holds its folder and session against `remove_folder` and `archive_session`.
 * The watchdog offer and the automations cards (Needs you rows) hold nothing: their folder is only
 * a label and they have no session, so they must not pin them.
 */
export const holdsTarget = (c: YourMoveCard): boolean =>
  isQueueVisibleCard(c) && c.source !== 'watchdogs' && c.source !== 'automations'

/**
 * The store to guard against agent actions that would close a card, or null when there is
 * nothing to guard: no store, or Your move is Off.
 */
export async function yourMoveGuardStore(): Promise<YourMoveStore | null> {
  const store = getYourMoveStore()
  if (!store) return null
  const prefs = await readYourMovePrefs(path.join(app.getPath('userData'), YOUR_MOVE_PREFS_FILE))
  return effectiveMode(prefs) === 'off' ? null : store
}
