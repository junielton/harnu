/**
 * Automations P5 S-2: the real effects behind `event-sources.ts` — the task-state hub, the mission
 * observer's step states, one board watcher per project with a card trigger (its own, beside the
 * Roadmap view's retargetable one, on the same files) and one chokidar watch per file trigger.
 *
 * Env-bound (fs + chokidar) ⇒ e2e-only per ADR-0001; the rules are `event-sources.ts` and
 * `events-core.ts`, unit-tested with fakes.
 */

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import chokidar from 'chokidar'
import { companionHost } from '../companion/host'
import { addTaskEventObserver } from '../hook-bridge'
import { addStepStatesObserver } from '../mission-ipc'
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

function watchCards(
  folder: string,
  handlers: { seed(cards: CardLite[]): void; card(card: CardLite): void }
): () => void {
  let closed = false
  let watcher: ReturnType<typeof chokidar.watch> | null = null
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  void (async () => {
    const { roadmapDir } = await resolveRoadmap(folder)
    const cards = await scanRoadmapDir(roadmapDir)
    if (closed) return
    handlers.seed(cards.map(lite))
    const w = chokidar.watch(roadmapDir, {
      ignoreInitial: true,
      depth: 0,
      followSymlinks: false,
      ignorePermissionErrors: true,
      ignored: (p: string, stats?: { isDirectory(): boolean }) =>
        path.resolve(p) !== path.resolve(roadmapDir) && (!!stats?.isDirectory() || !isCardFile(p))
    })
    watcher = w
    const read = (p: string): void => {
      const prev = timers.get(p)
      if (prev) clearTimeout(prev)
      timers.set(
        p,
        setTimeout(() => {
          timers.delete(p)
          void readCardFile(roadmapDir, path.basename(p)).then((card) => {
            if (card && !closed) handlers.card(lite(card))
          })
        }, CARD_DEBOUNCE_MS)
      )
    }
    w.on('add', read)
    w.on('change', read)
    w.on('error', () => undefined) // a watch error never crashes main
  })().catch((err) => console.warn('[automations] the card source could not start', err))
  return () => {
    closed = true
    for (const t of timers.values()) clearTimeout(t)
    timers.clear()
    void watcher?.close().catch(() => undefined)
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
  watchPath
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
