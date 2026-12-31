/**
 * Automations P5 S-2: the local event sources (spec § Sources). Sessions, mission steps, board cards
 * and files become {@link AutomationEvent}s, published on {@link onAutomationEvent}. Each source runs
 * only while an enabled automation in an unpaused project needs it, and {@link EventSources.reconcile}
 * starts and stops them on every change of the automations (AC-11).
 *
 * Events are only emitted here: matching them to automations, joining, dedupe and runs are S-4.
 * Every effect is injected, so the rules are tested with fakes; the real watchers are in
 * `event-sources-wiring.ts`.
 */

import { join } from 'node:path'
import type { HookTaskEvent } from '../detect/task-state-hub'
import type { TaskState } from '../hook-state'
import {
  cardMovedEvent,
  fileChangedEvent,
  sessionEvent,
  stepDoneEvents,
  wantedSources,
  type AutomationEvent
} from './events-core'
import type { Automation } from './types'

/** What the card source needs of a board card. */
export interface CardLite {
  id: string
  slug: string
  status: string
  /** The card file's mtime (epoch-ms): the move's version (R-3). Absent when it could not be read. */
  mtimeMs?: number
  /** T90: the card file, absolute and with links resolved, for the run ledger. */
  file?: string
  /** A bot put it where it is, or may have: no worker takes that for news (ADR-0030). */
  botMoved?: true
}

export interface EventSourceDeps {
  /** The answer, when there is one, is ignored: a local source sets its own baseline (R-9). */
  emit(ev: AutomationEvent): unknown
  now(): number
  /** R-7: the session ids automation runs started. */
  tickSessions(): ReadonlySet<string>
  /**
   * The folder a session runs in, for an event that carries no cwd: the companion's task-state events
   * have no payload, so its binding (or the session table) says where the session is.
   */
  sessionFolder(sid: string): string | undefined
  /**
   * S-12 (R-7, D-4): whether this event belongs to the turn a run's `message_session` caused, so it
   * emits nothing. Called for every top-level event of every session, in order: it moves the mark.
   */
  heldTurn?(ev: {
    sessionId: string
    event: string
    prev?: TaskState
    next: TaskState
    ts: number
  }): boolean
  /** The main checkout a project folder's missions live in. */
  missionRoot(folder: string): string
  observeTasks(fn: (ev: HookTaskEvent) => void): () => void
  observeSteps(
    fn: (
      root: string,
      missionId: string,
      states: Readonly<Record<string, string>>,
      now: number,
      /** T90: per step with no fact criterion, the session of its latest stored settle. */
      closers?: Readonly<Record<string, string>>
    ) => void
  ): () => void
  /** `seed` gets the board as first read (the baseline), `card` every card read after a change. */
  watchCards(
    folder: string,
    handlers: { seed(cards: CardLite[]): void; card(card: CardLite): void }
  ): () => void
  /**
   * T90: a changed path relative to `folder` as the run ledger names it (absolute, links resolved).
   * Absent: joined onto `folder` as it is.
   */
  absPath?(folder: string, rel: string): string
  /** Calls `onChange` with the changed path relative to `folder` and its mtime (epoch-ms). */
  watchPath(
    folder: string,
    path: string,
    onChange: (rel: string, mtimeMs: number) => void
  ): () => void
}

export interface EventSources {
  reconcile(automations: readonly Automation[]): void
  dispose(): void
}

/** The file source waits for this much quiet after the last change (PRD §10). */
export const FILE_DEBOUNCE_MS = 2_000

/** Sessions remembered for their last state and folder; the oldest leaves first. */
const SESSION_MEMORY = 2_000

function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > SESSION_MEMORY) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
}

const sep = '\u0000'

export function createEventSources(deps: EventSourceDeps): EventSources {
  // ---- sessions ---------------------------------------------------------------------------
  let stopTasks: (() => void) | null = null
  const lastState = new Map<string, TaskState>()
  const lastCwd = new Map<string, string>()

  function onTask(ev: HookTaskEvent): void {
    if (ev.agentId !== undefined) return
    const cwd = ev.payload?.cwd || lastCwd.get(ev.sessionId) || deps.sessionFolder(ev.sessionId)
    if (cwd) remember(lastCwd, ev.sessionId, cwd)
    const prev = lastState.get(ev.sessionId)
    remember(lastState, ev.sessionId, ev.taskState)
    const held = deps.heldTurn?.({
      sessionId: ev.sessionId,
      event: ev.event,
      ...(prev !== undefined ? { prev } : {}),
      next: ev.taskState,
      ts: ev.ts
    })
    if (held) return
    const out = sessionEvent(
      {
        sessionId: ev.sessionId,
        ...(cwd !== undefined ? { folder: cwd } : {}),
        ...(prev !== undefined ? { prev } : {}),
        next: ev.taskState,
        event: ev.event,
        ts: ev.ts,
        ...(ev.failureReason !== undefined ? { failureReason: ev.failureReason } : {})
      },
      deps.tickSessions()
    )
    if (out) deps.emit(out)
  }

  // ---- missions ---------------------------------------------------------------------------
  let stopSteps: (() => void) | null = null
  let missionFolders = new Set<string>()
  /** `<folder>\0<missionId>` to the step states of the last pass. */
  const baselines = new Map<string, Readonly<Record<string, string>>>()

  function onSteps(
    root: string,
    missionId: string,
    states: Readonly<Record<string, string>>,
    now: number,
    closers?: Readonly<Record<string, string>>
  ): void {
    for (const folder of missionFolders) {
      if (deps.missionRoot(folder) !== root) continue
      const key = folder + sep + missionId
      const prev = baselines.get(key)
      baselines.set(key, { ...states })
      for (const ev of stepDoneEvents(prev, states, { folder, missionId, at: now }, closers))
        deps.emit(ev)
    }
  }

  // ---- cards ------------------------------------------------------------------------------
  const boards = new Map<string, () => void>()

  function watchBoard(folder: string): () => void {
    let statuses: Map<string, string> | null = null
    return deps.watchCards(folder, {
      seed(cards) {
        statuses = new Map(cards.map((c) => [c.slug, c.status]))
      },
      card(card) {
        if (!statuses) return // a change before the baseline is part of it
        const before = statuses.get(card.slug)
        statuses.set(card.slug, card.status)
        const ev = cardMovedEvent(
          before !== undefined ? { status: before } : undefined,
          card,
          folder,
          deps.now()
        )
        if (ev) deps.emit(ev)
      }
    })
  }

  // ---- files ------------------------------------------------------------------------------
  interface FileWatch {
    stop: () => void
    timer: ReturnType<typeof setTimeout> | null
  }
  /** `<folder>\0<path>` to its watch. */
  const watches = new Map<string, FileWatch>()

  function startFile(folder: string, path: string): void {
    const key = folder + sep + path
    const w: FileWatch = { stop: () => undefined, timer: null }
    let changed: string[] = []
    let mtimeMs = 0
    /** T90: the last mtime of each changed file, absolute, for the run ledger. */
    let writes = new Map<string, number>()
    // Registered before the watch starts, so a change it reports at once finds its entry.
    watches.set(key, w)
    try {
      w.stop = startWatch()
    } catch (err) {
      // One watch that cannot start never stops the rest of the reconcile; it is retried on the
      // next change of the automations.
      watches.delete(key)
      console.warn('[automations] a file watch could not start', err)
    }

    function startWatch(): () => void {
      return deps.watchPath(folder, path, (rel, mtime) => {
        if (watches.get(key) !== w) return
        changed.push(rel)
        mtimeMs = Math.max(mtimeMs, mtime)
        writes.set(deps.absPath ? deps.absPath(folder, rel) : join(folder, rel), mtime)
        if (w.timer) clearTimeout(w.timer)
        w.timer = setTimeout(() => {
          w.timer = null
          const ev = fileChangedEvent({
            folder,
            triggerPath: path,
            changed,
            mtimeMs,
            at: deps.now(),
            writes: [...writes].map(([file, m]) => ({ file, mtimeMs: m }))
          })
          changed = []
          mtimeMs = 0
          writes = new Map()
          deps.emit(ev)
        }, FILE_DEBOUNCE_MS)
      })
    }
  }

  function stopFile(key: string): void {
    const w = watches.get(key)
    if (!w) return
    if (w.timer) clearTimeout(w.timer)
    watches.delete(key)
    w.stop()
  }

  // ---- reconcile --------------------------------------------------------------------------
  function reconcile(automations: readonly Automation[]): void {
    const wanted = wantedSources(automations)

    if (wanted.session && !stopTasks) stopTasks = deps.observeTasks(onTask)
    else if (!wanted.session && stopTasks) {
      stopTasks()
      stopTasks = null
      lastState.clear()
      lastCwd.clear()
    }

    missionFolders = wanted.missionFolders
    for (const key of [...baselines.keys()]) {
      if (!missionFolders.has(key.slice(0, key.indexOf(sep)))) baselines.delete(key)
    }
    if (missionFolders.size > 0 && !stopSteps) stopSteps = deps.observeSteps(onSteps)
    else if (missionFolders.size === 0 && stopSteps) {
      stopSteps()
      stopSteps = null
    }

    for (const [folder, stop] of [...boards]) {
      if (wanted.cardFolders.has(folder)) continue
      boards.delete(folder)
      stop()
    }
    for (const folder of wanted.cardFolders) {
      if (!boards.has(folder)) boards.set(folder, watchBoard(folder))
    }

    const fileKeys = new Set<string>()
    for (const [folder, paths] of wanted.files)
      for (const p of paths) fileKeys.add(folder + sep + p)
    for (const key of [...watches.keys()]) if (!fileKeys.has(key)) stopFile(key)
    for (const key of fileKeys) {
      const at = key.indexOf(sep)
      if (!watches.has(key)) startFile(key.slice(0, at), key.slice(at + 1))
    }
  }

  return {
    reconcile,
    dispose() {
      reconcile([])
    }
  }
}

// ---- the in-process bus S-4 reads -------------------------------------------------------------

/** A listener may answer a promise: the event is kept once it resolves (the engine's write, R-4). */
type EventListener = (ev: AutomationEvent) => void | Promise<void>

const listeners = new Set<EventListener>()

/** Told of every event a source emits. Returns the unsubscribe. */
export function onAutomationEvent(fn: EventListener): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/**
 * Hands `ev` to every listener. Resolves `true` once every one of them has kept it, `false` when one
 * threw or rejected; never rejects. A source that must not lose the event (the notifications cursor,
 * R-1) waits for it; the local sources ignore it.
 */
export async function publishAutomationEvent(ev: AutomationEvent): Promise<boolean> {
  const answers = [...listeners].map(async (fn) => {
    try {
      await fn(ev)
      return true
    } catch (err) {
      console.warn('[automations] an event listener failed', err)
      return false
    }
  })
  return (await Promise.all(answers)).every(Boolean)
}
