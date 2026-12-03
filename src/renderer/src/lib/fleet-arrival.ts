/**
 * The Fleet panel opens by itself (tabs shell S-4, spec "The Fleet" → "Opens by itself", design.md §6
 * "Fleet panel"). When a session the operator cannot see starts to need input, fails or gets stuck, the
 * panel opens: knowing that something stopped matters more than anything else on screen (R-11).
 *
 * Two parts:
 *  - {@link stepArrival}, pure: what is urgent now, what the operator can see now, and the memory of the
 *    last step, in; the sessions to announce and the next memory, out.
 *  - {@link startFleetArrival}, a thin wiring App.vue starts once: it watches the sessions store and opens
 *    the ui store's panel, marked as opened by itself.
 *
 * Urgent is read from the whole Fleet list, never from what the panel's filter shows. "Can see" is the
 * quiet set of S-2 (`lib/visible-sessions.ts`): shown, not covered, in a focused window.
 */
import { watch } from 'vue'
import { FLEET_URGENT_STATES, type FleetEntry } from './fleet-list'

/** How long after the first load every urgent session only colours the icon (data still trickles in). */
export const BOOT_SETTLE_MS = 10_000

/** How long a new urgency must last before it opens the panel: a blip of a state opens nothing. */
export const ARRIVAL_HOLD_MS = 1_000

/**
 * How long a known urgency that stopped is still remembered. Back inside this window it is the same
 * episode and never opens the panel twice; after it, a return is a new arrival. 5 minutes, as in
 * `mission-cue.ts`: longer than the 3-minute stuck cycle of a session that prints a line now and then.
 * Seeing the session calm (visible in a focused window) ends the episode at once.
 */
export const FLAP_GRACE_MS = 5 * 60_000

/** The ids of the urgent sessions of a Fleet list (needs input, errored, stuck). */
export function urgentFleetIds(entries: readonly FleetEntry[]): Set<string> {
  const out = new Set<string>()
  for (const e of entries) if (FLEET_URGENT_STATES.has(e.state)) out.add(e.sessionId)
  return out
}

/** What the arrival remembers about one session's urgency. */
export interface ArrivalTrack {
  /**
   * The operator knows about this urgency: it was urgent at startup, announced, or seen while it began.
   * An unknown one is pending: it waits out {@link ARRIVAL_HOLD_MS}.
   */
  known: boolean
  /** When this urgency began. */
  since: number
  /** When a known urgency stopped, while it is kept for {@link FLAP_GRACE_MS}; `null` while urgent. */
  leftAt: number | null
}

export interface ArrivalMemory {
  sessions: Map<string, ArrivalTrack>
}

export function emptyArrivalMemory(): ArrivalMemory {
  return { sessions: new Map() }
}

export interface ArrivalInput {
  /** Urgent sessions now, unfiltered. */
  urgent: ReadonlySet<string>
  /** Sessions the operator can see now: visible in a focused window. */
  quiet: ReadonlySet<string>
  now: number
  /** Startup: every urgent session is recorded as known and nothing is announced. */
  baseline: boolean
}

export interface ArrivalStep {
  memory: ArrivalMemory
  /** Sessions whose urgency is new and unseen: the panel opens for them. */
  announced: string[]
  /** When a pending urgency ends its hold: step again then. `null` when nothing is pending. */
  wakeAt: number | null
}

/** One step: compare what is urgent now with what the memory knew. Never mutates its inputs. */
export function stepArrival(memory: ArrivalMemory, input: ArrivalInput): ArrivalStep {
  const { now } = input
  const sessions = new Map<string, ArrivalTrack>()
  const announced: string[] = []
  let wakeAt: number | null = null
  for (const id of input.urgent) {
    let prev = memory.sessions.get(id)
    // A known urgency that stopped longer ago than the grace is over: this one is new.
    if (prev?.leftAt != null && now - prev.leftAt >= FLAP_GRACE_MS) prev = undefined
    if (prev?.known) {
      sessions.set(id, { ...prev, leftAt: null })
      continue
    }
    const since = prev?.since ?? now
    if (input.baseline || input.quiet.has(id)) {
      sessions.set(id, { known: true, since, leftAt: null })
      continue
    }
    if (now - since >= ARRIVAL_HOLD_MS) {
      announced.push(id)
      sessions.set(id, { known: true, since, leftAt: null })
      continue
    }
    sessions.set(id, { known: false, since, leftAt: null })
    const due = since + ARRIVAL_HOLD_MS
    wakeAt = wakeAt === null ? due : Math.min(wakeAt, due)
  }
  for (const [id, prev] of memory.sessions) {
    if (input.urgent.has(id) || !prev.known) continue // a pending blip is forgotten at once
    // Seen calm (visible in a focused window): that urgency is over, so its next one is a new arrival.
    if (input.quiet.has(id)) continue
    const leftAt = prev.leftAt ?? now
    if (now - leftAt < FLAP_GRACE_MS) sessions.set(id, { ...prev, leftAt })
  }
  return { memory: { sessions }, announced, wakeAt }
}

/** What the wiring reads of the sessions store. */
export interface ArrivalSessions {
  readonly fleetUrgentIds: ReadonlySet<string>
  readonly quietIds: ReadonlySet<string>
  readonly foldersLoading: boolean
}

/** What the wiring drives of the ui store. */
export interface ArrivalPanel {
  readonly fleetPanelOpen: boolean
  readonly fleetPanelOpenedByArrival: boolean
  openFleetPanel(by?: 'operator' | 'arrival'): void
  closeFleetPanel(): void
}

/**
 * Watch the stores and open the panel for each arrival. The baseline lasts while the first load runs
 * and {@link BOOT_SETTLE_MS} after it. A panel that opened by itself closes when nothing urgent is left;
 * one the operator opened never closes by itself. Returns the stopper.
 */
export function startFleetArrival(
  sessions: ArrivalSessions,
  panel: ArrivalPanel,
  clock: () => number = Date.now
): () => void {
  let memory = emptyArrivalMemory()
  let readyAt: number | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const run = (): void => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    const now = clock()
    if (readyAt === null && !sessions.foldersLoading) readyAt = now
    const urgent = sessions.fleetUrgentIds
    const step = stepArrival(memory, {
      urgent,
      quiet: sessions.quietIds,
      now,
      baseline: readyAt === null || now - readyAt < BOOT_SETTLE_MS
    })
    memory = step.memory
    if (step.announced.length > 0) panel.openFleetPanel('arrival')
    else if (panel.fleetPanelOpen && panel.fleetPanelOpenedByArrival && urgent.size === 0) {
      panel.closeFleetPanel()
    }
    if (step.wakeAt !== null) timer = setTimeout(run, Math.max(0, step.wakeAt - now))
  }
  const stop = watch(
    () => [sessions.fleetUrgentIds, sessions.quietIds, sessions.foldersLoading],
    run,
    { immediate: true }
  )
  return () => {
    stop()
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
}
