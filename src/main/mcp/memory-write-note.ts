/**
 * The memories Harnu uses and writes, told to whoever keeps their history (memory safe store S-1).
 * With no listener both notes do nothing. No Electron and no fs, so any writer can call it.
 */

import * as path from 'node:path'

export interface MemoryListener {
  /** A project memory directory, the first time Harnu resolves it. */
  resolved?(dir: string): void
  /** A write under a memory directory, or under the global root, has landed. */
  written?(dir: string): void
}

const listeners = new Set<MemoryListener>()
const known = new Set<string>()

/** A listener never fails the read or the write that told it. */
function tell(call: () => void): void {
  try {
    call()
  } catch (err) {
    console.warn('[memory] a memory listener failed:', (err as Error).message)
  }
}

/**
 * Listen. The memories resolved before this call are told at once, so it does not matter which
 * comes first. Returns the way to stop.
 */
export function onMemoryNote(listener: MemoryListener): () => void {
  listeners.add(listener)
  for (const dir of known) tell(() => listener.resolved?.(dir))
  return () => {
    listeners.delete(listener)
  }
}

export function noteMemoryResolved(dir: string): void {
  const at = path.resolve(dir)
  if (known.has(at)) return
  known.add(at)
  for (const listener of listeners) tell(() => listener.resolved?.(at))
}

export function noteMemoryWrite(dir: string): void {
  const at = path.resolve(dir)
  for (const listener of listeners) tell(() => listener.written?.(at))
}
