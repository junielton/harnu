/**
 * When the memory history is taken (memory safe store S-2): the first time a memory is resolved,
 * at app start for the pinned folders and the global root, 2 s after a Harnu write, every 10
 * minutes when the folder changed, and at quit. A memory that quit could not take comes first at the next start.
 * What a snapshot is lives in `mcp/memory-history-core.ts`.
 */

import { globalRoot } from './mcp/memory-global-store'
import {
  finishClears,
  historyDirFor,
  oweSnapshot,
  owedMemories,
  snapshotMemory
} from './mcp/memory-history-core'
import { resolveMemoryLocation } from './mcp/memory-store'
import { onMemoryNote } from './mcp/memory-write-note'
import { readUserProjects } from './user-projects'

const DEBOUNCE_MS = 2_000
const SWEEP_MS = 10 * 60_000
const QUIT_MS = 2_000

/** Every memory seen, by its history: a memory that moved is followed to where it is now. */
const memories = new Map<string, string>()
const timers = new Map<string, NodeJS.Timeout>()
const queued = new Set<string>()
/** A queue for each memory: one that waits holds no other up. Git has its own limit. */
const chains = new Map<string, Promise<void>>()
/** Ends the listening and the sweep. */
let stop: (() => void) | null = null
let running = false

/** `sweeping`: a memory that is as its last snapshot left it is passed by. */
function take(key: string, sweeping = false): void {
  if (queued.has(key)) return
  queued.add(key)
  const run = (chains.get(key) ?? Promise.resolve())
    .then(async () => {
      queued.delete(key)
      const dir = memories.get(key)
      // Another instance was at work: what this run was for is still to be kept.
      if (!dir || (await snapshotMemory(dir, { ifChanged: sweeping })) !== 'busy') return
      if (running) arm(dir, DEBOUNCE_MS)
      else await oweSnapshot(dir)
    })
    .catch((err) => console.warn('[memory history] a snapshot was not taken:', err))
  chains.set(key, run)
}

/** A snapshot of `dir` in `ms`. One already waiting is left as it is, so writes cannot postpone it. */
function arm(dir: string, ms: number): void {
  if (!running) return
  const key = historyDirFor(dir)
  memories.set(key, dir)
  if (timers.has(key)) return
  const timer = setTimeout(() => {
    timers.delete(key)
    take(key)
  }, ms)
  timer.unref?.()
  timers.set(key, timer)
}

export async function registerMemoryHistory(): Promise<void> {
  if (running) return
  running = true
  // A Clear history cut short is finished first: it may hold the text that was to go.
  await finishClears()
  const owed = await owedMemories()
  if (!running) return
  for (const dir of owed) arm(dir, 0)
  const off = onMemoryNote({
    resolved: (dir) => arm(dir, 0),
    written: (dir) => arm(dir, DEBOUNCE_MS)
  })
  const sweep = setInterval(() => {
    // A hand edit needs no window, so it looks without one too.
    for (const key of memories.keys()) take(key, true)
  }, SWEEP_MS)
  sweep.unref?.()
  stop = () => {
    off()
    clearInterval(sweep)
  }
  arm(globalRoot(), 0)
  for (const project of (await readUserProjects()).projects) {
    try {
      arm((await resolveMemoryLocation(project.path)).memoryDir, 0)
    } catch (err) {
      console.warn('[memory history] a pinned folder was skipped:', err)
    }
  }
}

/** Settles when the snapshots asked for so far are taken. */
export async function memoryHistoryIdle(): Promise<void> {
  await Promise.all(chains.values())
}

/** Stop, and take what is waiting and what a hand changed since the last sweep: 2 s at most. */
export async function quitMemoryHistory(): Promise<void> {
  if (!running) return
  running = false
  stop?.()
  const waiting = [...timers.keys()]
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
  const all = [...new Set([...waiting, ...memories.keys()])]
  // Recorded before they are taken: one that the deadline cuts is not forgotten.
  const taken = Promise.all(all.map((key) => oweSnapshot(memories.get(key)!))).then(() => {
    all.forEach((key) => take(key))
    return memoryHistoryIdle()
  })
  let deadline: NodeJS.Timeout | undefined
  await Promise.race([
    taken,
    new Promise<void>((resolve) => {
      deadline = setTimeout(resolve, QUIT_MS)
    })
  ])
  clearTimeout(deadline)
  memories.clear()
}
