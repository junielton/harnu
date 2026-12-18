/**
 * Async owners for the main-process stall monitor (T893, AC-1).
 *
 * `withOwner` (`stall-owner.ts`) names only the synchronous part of a wrapped callback. Once that
 * callback awaits, its continuation runs later with no owner, and a stall in that continuation
 * lands in `unattributed`. This layer carries the owner across async boundaries with
 * `async_hooks`: a promise, timer or I/O request created while an owner is active inherits it,
 * and each time its callback runs, the run is recorded as an owned span.
 *
 * Owner-only: it never changes what a callback does or when it runs. `installAsyncOwners` returns
 * the undo; `stall-monitor.ts` installs it unless `asyncOwners: false` is passed.
 */

import { createHook, type AsyncHook } from 'node:async_hooks'
import { currentOwner, beginSegment, endSegment, type OwnedSegment } from './stall-owner'

/** The owner each live async resource was created under. */
const ownerOf = new Map<number, string>()

/** Owned segments currently open, innermost last. `null` marks a resource with no owner. */
const open: Array<OwnedSegment | null> = []

export function installAsyncOwners(): () => void {
  const hook: AsyncHook = createHook({
    init(asyncId, _type, triggerAsyncId) {
      const owner = currentOwner() ?? ownerOf.get(triggerAsyncId) ?? null
      if (owner !== null) ownerOf.set(asyncId, owner)
    },
    before(asyncId) {
      const owner = ownerOf.get(asyncId)
      open.push(owner === undefined ? null : beginSegment(owner))
    },
    after() {
      const seg = open.pop()
      if (seg) endSegment(seg, 'job')
    },
    destroy(asyncId) {
      ownerOf.delete(asyncId)
    }
  })
  hook.enable()
  return () => {
    hook.disable()
    ownerOf.clear()
    open.length = 0
  }
}
