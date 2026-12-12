/**
 * Automations P5 S-2, spec R-7: the Claude session ids of every session an automation run started,
 * so the session source never lets a run trigger an automation. A tick's companion owner holds a
 * worker id and a random run id, not the history's run id, so the set is fed where the session id
 * first becomes known: the companion host's hello for a `tick` binding (and a later re-key of the
 * same binding, after a `/clear`). Phase 6 adds wakes to the same set.
 *
 * In memory only: a run's session lives no longer than the app.
 */

import type { CompanionHostFacade } from '../companion/host-core'
import type { BindingView } from '../companion/session-table'

/** Enough for a day of busy automations; the oldest id leaves first. */
export const TICK_SESSIONS_CAP = 1_000

const ids = new Set<string>()

export function noteTickSession(sid: string): void {
  if (!sid || ids.has(sid)) return
  ids.add(sid)
  if (ids.size > TICK_SESSIONS_CAP) {
    const oldest = ids.values().next().value
    if (oldest !== undefined) ids.delete(oldest)
  }
}

export function isTickSession(sid: string): boolean {
  return ids.has(sid)
}

export function tickSessions(): ReadonlySet<string> {
  return ids
}

export function resetTickSessionsForTests(): void {
  ids.clear()
}

const isTick = (b: BindingView): boolean => b.trust === 'tick' || b.owner?.kind === 'tick'

/** Feed the set from the companion host. Returns the unsubscribe. */
export function watchTickSessions(
  host: Pick<CompanionHostFacade, 'bus' | 'onBindingChange'>
): () => void {
  const note = (b: BindingView): void => {
    if (isTick(b)) noteTickSession(b.sid)
  }
  const offs = [host.bus.on('hello', note), host.onBindingChange(note)]
  return () => offs.forEach((off) => off())
}
