/**
 * The drift watcher's check of Copilot's session lock (T545 D1), the pure half: what a probe of a
 * release found, worded as declared-usage breaks so they file the same `provider-break` issue as a
 * removed flag. The probe itself runs the CLI (`scripts/provider-drift/copilot-drift.ts`).
 */
import type { MissingItem, SurfaceDiff } from '../../contract/surface-core'
import { COPILOT_SESSION_LOCK } from './contract'

export interface SessionLockProbe {
  /** A lock matching the pinned pattern appeared while the CLI ran. */
  claimed: boolean
  /** No lock was left once it exited (meaningful only when `claimed`). */
  released: boolean
}

export function sessionLockBreaks(probe: SessionLockProbe): MissingItem[] {
  const item = (what: string): MissingItem => ({
    kind: 'behaviour',
    name: COPILOT_SESSION_LOCK.path,
    usedBy: `${what}; ${COPILOT_SESSION_LOCK.usedBy}`,
    gates: []
  })
  if (!probe.claimed) return [item('not written at spawn')]
  if (!probe.released) return [item('still there after exit')]
  return []
}

export function withBehaviourBreaks(diff: SurfaceDiff, breaks: MissingItem[]): SurfaceDiff {
  return breaks.length ? { ...diff, removedDeclared: [...diff.removedDeclared, ...breaks] } : diff
}
