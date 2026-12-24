/**
 * Automations phase 6, S-3: what the live workers hold, for the parts of Harnu that must leave it
 * alone: Cleanup (their folders), the archive (their sessions), Your move's gate watch (one card per
 * question, not two) and the hibernation sweep (a pending prompt). The job engine is the one writer;
 * everyone else reads. Before the engine is up, nothing is held.
 *
 * Electron-free and import-free, so a pure core can read it.
 */

export interface WorkerHolds {
  /** The folders of the live (not finished) workers. */
  folders: readonly string[]
  /** Session id -> the live worker it belongs to. */
  sessions: ReadonlyMap<string, { workerId: string; goal: string }>
  /** Sessions with a pending question or permission prompt: ending their process would lose it. */
  prompting: ReadonlySet<string>
}

const NONE: WorkerHolds = { folders: [], sessions: new Map(), prompting: new Set() }

let source: (() => WorkerHolds) | null = null

/** Returns the function that takes the source back. */
export function setWorkerHolds(fn: () => WorkerHolds): () => void {
  source = fn
  return () => {
    if (source === fn) source = null
  }
}

const holds = (): WorkerHolds => source?.() ?? NONE

export const workerHeldFolders = (): readonly string[] => holds().folders

export const workerOfSession = (
  sessionId: string
): { workerId: string; goal: string } | undefined => holds().sessions.get(sessionId)

export const workerPrompting = (sessionId: string): boolean => holds().prompting.has(sessionId)

// ---- The wake about to resume a session ---------------------------------------------------------

/** How long a note waits for its resume: longer than a slow boot queue. */
const WAKE_NOTE_TTL_MS = 5 * 60_000
const wakes = new Map<string, number>()

/** The next resume of `sessionId` is a worker's wake: the park ledger records it as one. */
export function noteWorkerWake(sessionId: string, now = Date.now()): void {
  wakes.set(sessionId, now + WAKE_NOTE_TTL_MS)
}

export function takeWorkerWake(sessionId: string, now = Date.now()): boolean {
  const until = wakes.get(sessionId)
  wakes.delete(sessionId)
  return until !== undefined && until > now
}
