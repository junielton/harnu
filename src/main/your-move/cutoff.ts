/**
 * The activation cutoff (T848): Your move starts from the moment it is switched on.
 *
 * `activeSince` lives in the prefs. It is set when the mode leaves Off and by Start fresh, and
 * every card of a cut source opened before it closes with the reason `fresh-start`. Leaving Off
 * drops every cursor first, then writes the cutoff, then closes the cards, so a crash after the
 * cutoff is saved is finished at the next start by {@link applySavedCutoff}. A Start fresh whose
 * cards cannot be closed puts the cutoff back, so its "Not saved" is true.
 *
 * Pure plus the two small files: no electron import. `ipc.ts` is the shell around it.
 */

import { closeBeforeCutoff, resetCursors } from './core'
import {
  planPrefs,
  readYourMovePrefs,
  restoreActiveSince,
  writeYourMovePrefs,
  type YourMovePrefs
} from './prefs'
import type { YourMoveStore } from './store'

export interface CutoffDeps {
  prefsPath: string
  store: YourMoveStore
  now(): number
  /**
   * Called with the prefs about to be written, before the write: the inspector reads the cutoff
   * through it, so a judge run that commits while the file is written already sees the new one.
   */
  publish(prefs: YourMovePrefs): void
}

async function writeCutoff(
  deps: CutoffDeps,
  prev: YourMovePrefs,
  patch: Partial<YourMovePrefs>
): Promise<YourMovePrefs> {
  deps.publish({ ...prev, ...patch })
  try {
    const next = await writeYourMovePrefs(deps.prefsPath, patch)
    deps.publish(next)
    return next
  } catch (e) {
    deps.publish(prev)
    throw e
  }
}

/**
 * A patch from the pane. Leaving Off sets the cutoff, drops every cursor (days spent Off are
 * never judged) and closes the cards opened before it.
 */
export async function setPrefs(deps: CutoffDeps, patch: unknown): Promise<YourMovePrefs> {
  const prev = await readYourMovePrefs(deps.prefsPath)
  const plan = planPrefs(prev, patch, deps.now())
  // Cursors go before the cutoff is saved: a crash after the save cannot leave the days spent Off
  // to be read, and one before it leaves Your move Off, where no cursor is read.
  if (plan.activated) await deps.store.transact((s) => ({ next: resetCursors(s), result: null }))
  const next = await writeCutoff(deps, prev, plan.patch)
  if (plan.activated && next.activeSince !== undefined) {
    await closeSince(deps.store, next.activeSince, deps.now())
  }
  return next
}

/** Start fresh from now: move the cutoff to this moment and close what came before it. */
export async function startFresh(
  deps: CutoffDeps
): Promise<{ prefs: YourMovePrefs; closed: number }> {
  const prev = await readYourMovePrefs(deps.prefsPath)
  const since = deps.now()
  const prefs = await writeCutoff(deps, prev, { activeSince: since })
  try {
    return { prefs, closed: await closeSince(deps.store, since, deps.now()) }
  } catch (e) {
    // The cards stay open, so the cutoff goes back. If that write fails too, the cutoff stays
    // saved and the next start closes the cards.
    try {
      deps.publish(await restoreActiveSince(deps.prefsPath, prefs, prev.activeSince))
    } catch (undo) {
      console.error(`[your-move] start fresh not undone: ${(undo as Error).message}`)
    }
    throw e
  }
}

/** At start: a cutoff saved before a crash closes its cards. No cutoff closes nothing. */
export function applySavedCutoff(
  store: YourMoveStore,
  prefs: YourMovePrefs,
  now: number
): Promise<number> {
  if (prefs.activeSince === undefined) return Promise.resolve(0)
  return closeSince(store, prefs.activeSince, now)
}

function closeSince(store: YourMoveStore, since: number, now: number): Promise<number> {
  return store.transact((s) => {
    const next = closeBeforeCutoff(s, since, now)
    const closed = next.cards.filter((c, i) => c !== s.cards[i]).length
    return { next, result: closed }
  })
}
