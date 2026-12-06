/**
 * The fleet index's one transcript locator (T545 C3, spec §5.5, performance contract P13).
 *
 * Resolving a session by id goes through here, never a directory probe: the fleet model answers for
 * every session it lists, and the locator's id-to-slug index (one listing of every slug, BUG-261)
 * answers for the rest. One instance for the main process, so found and missing ids are remembered
 * once. Lookups take `provider:nativeId`; a bare id reads as `claude:`.
 */

import { promises as fs } from 'node:fs'
import { fleetTranscriptPath } from './fleet-model'
import { claudeProjectsRoot } from './providers/claude/paths'
import { createTranscriptLocator, type TranscriptLocator } from './transcript-locator'

let shared: TranscriptLocator | null = null

/** The main process's transcript locator, created on first use. */
export function fleetTranscriptLocator(): TranscriptLocator {
  shared ??= createTranscriptLocator({
    root: claudeProjectsRoot(),
    fs: { readdir: (dir) => fs.readdir(dir) },
    now: () => Date.now(),
    indexed: fleetTranscriptPath
  })
  return shared
}
