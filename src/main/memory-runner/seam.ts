/**
 * Memory U3 — the memory runner's one door to the rest of the app: the only file of
 * `memory-runner/` that imports a value from a project module outside the runner and the memory
 * modules. A type-only import is allowed anywhere.
 *
 * Each value it imports has its type written out here and asserted EXACTLY equal (both
 * directions, unlike assignability, which accepts an added optional parameter), so a change of
 * signature fails `npm run typecheck` in the change that makes it. A change of behaviour behind
 * the same type is not caught.
 */

import { isChainParticipant, isNoiseEntry, type TranscriptEntry } from '../transcript-truth'

type Exact<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false

type IsNoiseEntry = (entry: TranscriptEntry | null | undefined) => boolean
type IsChainParticipant = (entry: TranscriptEntry | null | undefined) => boolean

export const isNoiseEntryPinned: Exact<typeof isNoiseEntry, IsNoiseEntry> = true
export const isChainParticipantPinned: Exact<typeof isChainParticipant, IsChainParticipant> = true

export { isChainParticipant, isNoiseEntry }
