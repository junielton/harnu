// U3.7: removes orphan volumes for Cleanup and journals the removal. Without that line a volume
// compose recreates empty would still be reported as stale.

import type { Tombstone } from '../containers/containers-wire'
import type { HousekeepingResult } from './housekeeping-core'
import { volumeRemovalTombstone } from './stale-volume-core'

export interface VolumeRemovalDeps {
  remove: (names: readonly string[]) => Promise<HousekeepingResult>
  append: (line: Tombstone) => Promise<unknown>
  now: () => number
}

/**
 * Journals only a removal with no error. A failed journal write never fails the removal (the volumes
 * are already gone), but it is logged: it brings the false warning back.
 */
export async function removeVolumesAndJournal(
  names: readonly string[],
  deps: VolumeRemovalDeps
): Promise<HousekeepingResult> {
  const result = await deps.remove(names)
  if (result.errors.length === 0 && names.length > 0) {
    try {
      await deps.append(volumeRemovalTombstone(names, deps.now()))
    } catch (err) {
      console.error('[gc] journaling the volume removal failed', err)
    }
  }
  return result
}
