/**
 * Automations P5 S-2: the real effects behind `event-sources.ts` — the task-state hub, the mission
 * observer's step states, one board watcher per project with a card trigger (its own, beside the
 * Roadmap view's retargetable one, on the same files) and one chokidar watch per file trigger.
 *
 * Env-bound (fs + chokidar) ⇒ e2e-only per ADR-0001; the rules are `event-sources.ts` and
 * `events-core.ts`, unit-tested with fakes.
 */

import { promises as fs, realpathSync } from 'node:fs'
import * as path from 'node:path'
import chokidar from 'chokidar'
import { companionHost } from '../companion/host'
import { addTaskEventObserver } from '../hook-bridge'
import { realFactsDeps } from '../mcp/tool-handlers'
import { MemoryNotFollowedError } from '../mcp/memory-folder-link'
import { watchMemoryGate, type MemoryGate } from '../mcp/memory-gate'
import { addStepStatesObserver } from '../mission-ipc'
import { gatherStepInputs } from '../missions/facts'
import { listMissionRecords } from '../missions/record-store'
import { deriveStepState } from '../missions/state'
import { missionRoot } from '../missions/store'
import { resolveRoadmap } from '../roadmap-ipc'
import { readCardFile, scanRoadmapDir } from '../roadmap-watcher'
import { onAutomationsChange, readAutomations } from '../scheduler-shell'
import {
  createEventSources,
  publishAutomationEvent,
  type CardLite,
  type EventSourceDeps
} from './event-sources'
import { fileTriggerMatches } from './events-core'
import { settleMissionSteps, type JobSourceDeps } from './jobs-sources'
import { heldByMessagedTurn, tickSessions } from './tick-sessions'

/** A card rewrite (temp + rename) settles inside this. */
const CARD_DEBOUNCE_MS = 300

const lite = (c: { id: string; slug: string; status: string }): CardLite => ({
  id: c.id,
  slug: c.slug,
  status: c.status
})

const isCardFile = (p: string): boolean => {
  const base = path.basename(p)
  return base.endsWith('.md') && !base.startsWith('.')
}

/** `abs`, or the nearest folder above it that exists; `null` when none does. */
async function nearestExistingDir(abs: string): Promise<string | null> {
  let at = abs
  for (;;) {
    const st = await fs.stat(at).catch(() => null)
    if (st?.isDirectory()) return at
    const up = path.dirname(at)
    if (up === at) return null
    at = up
  }
}

function watchCards(
  folder: string,
  handlers: { seed(cards: CardLite[]): void; card(card: CardLite): void }
): () => void {
  let closed = false
  let watcher: ReturnType<typeof chokidar.watch> | null = null
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  let gate: MemoryGate | null = null
  /** Which watch is the current one: a slower, older one leaves nothing behind. */
  let turn = 0
  const stopWatching = (): void => {
    turn++
    for (const t of timers.values()) clearTimeout(t)
    timers.clear()
    void watcher?.close().catch(() => undefined)
    watcher = null
  }
  /** Asked before a card is read. */
  const mayRead = async (): Promise<boolean> => (await gate?.open()) === true
  const begin = async (roadmapDir: string): Promise<void> => {
    stopWatching()
    const mine = turn
    const cards = await scanRoadmapDir(roadmapDir)
    if (closed || mine !== turn || !(await mayRead()) || mine !== turn) return
    handlers.seed(cards.map(lite))
    const read = (p: string): void => {
      const prev = timers.get(p)
      if (prev) clearTimeout(prev)
      timers.set(
        p,
        setTimeout(() => {
          timers.delete(p)
          void (async () => {
            if (!(await mayRead()) || mine !== turn) return
            const card = await readCardFile(roadmapDir, path.basename(p))
            if (!card || closed) return
            // The move's version (R-3): the card file's mtime.
            const st = await fs.stat(p).catch(() => null)
            // T90: the file as the run ledger names it, links resolved.
            const file = await fs.realpath(p).catch(() => path.resolve(p))
            if (closed) return
            handlers.card(st ? { ...lite(card), mtimeMs: st.mtimeMs, file } : lite(card))
          })()
        }, CARD_DEBOUNCE_MS)
      )
    }
    const root = path.resolve(roadmapDir)
    // S-7 finding: a project with no card has no board folder yet, and chokidar watching a path that
    // does not exist sees nothing written under it later. So the watch starts at the nearest folder
    // that exists and moves one folder down each time the next one on the way appears; once it is on
    // the board it reads the cards already there (a card the baseline did not hold is no move, so its
    // next move is the first event).
    const start = async (ignoreInitial: boolean): Promise<void> => {
      const base = await nearestExistingDir(root)
      if (closed || mine !== turn || base === null) return
      const onBoard = base === root
      let ready = false
      const w = chokidar.watch(base, {
        ignoreInitial: onBoard ? ignoreInitial : true,
        depth: 0,
        followSymlinks: false,
        ignorePermissionErrors: true,
        // The folders on the way to the board pass; past them, only a card file right in the board.
        ignored: (p: string, stats?: { isDirectory(): boolean }) => {
          const at = path.resolve(p)
          if (at === root || (root + path.sep).startsWith(at + path.sep)) return false
          return path.dirname(at) !== root || !!stats?.isDirectory() || !isCardFile(at)
        }
      })
      watcher = w
      w.on('ready', () => {
        ready = true
      })
      if (onBoard) {
        w.on('add', read)
        w.on('change', read)
      }
      // The next folder on the way appeared: move down.
      w.on('addDir', (p: string) => {
        const at = path.resolve(p)
        if (!ready || closed || at === base) return
        if (at !== root && !(root + path.sep).startsWith(at + path.sep)) return
        void w.close().catch(() => undefined)
        void start(false)
      })
      w.on('error', () => undefined) // a watch error never crashes main
    }
    await start(true)
  }
  const failed = (err: unknown): void =>
    console.warn('[automations] the card source could not start', err)
  void (async () => {
    // A closed memory is waited for: the gate says when it opens.
    const roadmapDir = await resolveRoadmap(folder).then(
      (at) => at.roadmapDir,
      (err) => {
        if (!(err instanceof MemoryNotFollowedError)) throw err
        return path.join(err.place.memoryDir, 'roadmap')
      }
    )
    if (closed) return
    gate = watchMemoryGate(path.dirname(roadmapDir), {
      closed: stopWatching,
      reopened: () => void begin(roadmapDir).catch(failed)
    })
    if (await gate.open()) await begin(roadmapDir)
  })().catch(failed)
  return () => {
    closed = true
    gate?.stop()
    stopWatching()
  }
}

/** The nearest existing folder at or above `abs`, never above `folder`. */
async function nearestExisting(folder: string, abs: string): Promise<string | null> {
  let at = abs
  for (;;) {
    try {
      await fs.stat(at)
      return at
    } catch {
      if (path.resolve(at) === path.resolve(folder)) return null
      at = path.dirname(at)
    }
  }
}

function watchPath(
  folder: string,
  triggerPath: string,
  onChange: (rel: string, mtimeMs: number) => void
): () => void {
  const abs = path.resolve(folder, triggerPath)
  const target = path.relative(folder, abs).split(path.sep).join('/')
  // A path outside the project is never watched (`types.ts`: `path` is inside the project).
  if (target.startsWith('..') || path.isAbsolute(target)) return () => undefined
  let closed = false
  let watcher: ReturnType<typeof chokidar.watch> | null = null
  const relOf = (p: string): string => path.relative(folder, p).split(path.sep).join('/')
  // Watched: the path, anything under it, and the folders on the way to it while it does not exist.
  const onTheWay = (rel: string): boolean =>
    rel === '' || fileTriggerMatches(triggerPath, rel) || (target + '/').startsWith(rel + '/')
  void (async () => {
    const base = await nearestExisting(folder, abs)
    if (closed || base === null) return
    const w = chokidar.watch(base, {
      ignoreInitial: true,
      followSymlinks: false,
      ignorePermissionErrors: true,
      ignored: (p: string) => {
        const rel = relOf(p)
        const parts = rel.split('/')
        return parts.includes('.git') || parts.includes('node_modules') || !onTheWay(rel)
      }
    })
    watcher = w
    w.on('all', (event, p) => {
      const rel = relOf(p)
      if (!fileTriggerMatches(triggerPath, rel)) return
      if (event === 'unlink' || event === 'unlinkDir') return onChange(rel, Date.now())
      void fs.stat(p).then(
        (st) => onChange(rel, st.mtimeMs),
        () => onChange(rel, Date.now())
      )
    })
    w.on('error', () => undefined)
  })().catch((err) => console.warn('[automations] the file source could not start', err))
  return () => {
    closed = true
    void watcher?.close().catch(() => undefined)
  }
}

/**
 * T90: a watched file's absolute path with its links resolved, the way the run ledger keys a
 * run's writes (realpath of the whole file), so a link or a linked subfolder still matches. Each
 * project folder is resolved once; a file that is gone keeps its joined path.
 */
const realFolders = new Map<string, string>()
export function absPath(folder: string, rel: string): string {
  let real = realFolders.get(folder)
  if (real === undefined) {
    try {
      real = realpathSync.native(folder)
    } catch {
      real = path.resolve(folder)
    }
    realFolders.set(folder, real)
  }
  const joined = path.join(real, ...rel.split('/'))
  try {
    return realpathSync.native(joined)
  } catch {
    return joined
  }
}

export const realEventSourceDeps: EventSourceDeps = {
  emit: publishAutomationEvent,
  now: () => Date.now(),
  tickSessions,
  // The companion's task-state events carry no cwd; its binding knows the session's folder.
  sessionFolder: (sid) => companionHost.bindingForSid(sid)?.cwd || undefined,
  heldTurn: (ev) => heldByMessagedTurn(ev, Date.now()),
  missionRoot,
  observeTasks: addTaskEventObserver,
  observeSteps: addStepStatesObserver,
  watchCards,
  watchPath,
  absPath
}

/** The local half of the worker sources' real effects (P6): the board and the mission pass. */
export const workerLocalDeps: Pick<
  JobSourceDeps,
  'missionRoot' | 'observeSteps' | 'watchCards' | 'readCards' | 'readSteps' | 'now' | 'timeZone'
> = {
  missionRoot,
  observeSteps: addStepStatesObserver,
  watchCards,
  readCards: async (folder) => {
    const { roadmapDir } = await resolveRoadmap(folder)
    return (await scanRoadmapDir(roadmapDir)).map(lite)
  },
  // Read only: unlike the observer's pass it records nothing, and it needs no pinned folder.
  readSteps: async (root, also) => {
    const { records, unreadable } = await listMissionRecords(root)
    const facts = await realFactsDeps(root)
    const wanted = new Map(
      records
        .map((v) => v.record)
        .filter((r) => r.status === 'open' || r.id === also)
        .map((r) => [r.id, r])
    )
    return settleMissionSteps(
      [...wanted.keys()],
      async (id) => {
        const record = wanted.get(id)!
        const inputs = await gatherStepInputs(root, record, facts)
        return Object.fromEntries(
          record.steps.map((s) => [s.id, deriveStepState(s, inputs[s.id]).state])
        )
      },
      also,
      unreadable
    )
  },
  now: () => Date.now(),
  timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone
}

/**
 * Start the local sources and keep them in step with the automations: every change of the store
 * reconciles them at once (AC-11). Returns the stop, which closes every watch.
 */
export function startAutomationEventSources(
  deps: EventSourceDeps = realEventSourceDeps
): () => void {
  const sources = createEventSources(deps)
  let disposed = false
  let running = false
  let again = false
  const sync = async (): Promise<void> => {
    if (running) {
      again = true
      return
    }
    running = true
    try {
      do {
        again = false
        try {
          const { automations } = await readAutomations()
          if (!disposed) sources.reconcile(automations)
        } catch (err) {
          console.warn('[automations] could not read the automations for the event sources', err)
        }
      } while (again && !disposed)
    } finally {
      running = false
    }
  }
  const off = onAutomationsChange(() => void sync())
  void sync()
  return () => {
    disposed = true
    off()
    sources.dispose()
  }
}
