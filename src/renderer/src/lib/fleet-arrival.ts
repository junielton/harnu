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

/** The ids of the urgent sessions of a Fleet list (needs input, errored, stuck). */
export function urgentFleetIds(entries: readonly FleetEntry[]): Set<string> {
  const out = new Set<string>()
  for (const e of entries) if (FLEET_URGENT_STATES.has(e.state)) out.add(e.sessionId)
  return out
}

/** What the arrival remembers about one urgent session. */
export interface ArrivalTrack {
  /** The operator knows about this urgency: it was announced, or seen while it began. */
  known: boolean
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
}

export interface ArrivalStep {
  memory: ArrivalMemory
  /** Sessions whose urgency is new and unseen: the panel opens for them. */
  announced: string[]
}

/** One step: compare what is urgent now with what the memory knew. Never mutates its inputs. */
export function stepArrival(memory: ArrivalMemory, input: ArrivalInput): ArrivalStep {
  const sessions = new Map<string, ArrivalTrack>()
  const announced: string[] = []
  for (const id of input.urgent) {
    const prev = memory.sessions.get(id)
    if (prev) {
      sessions.set(id, prev)
      continue
    }
    if (!input.quiet.has(id)) announced.push(id)
    sessions.set(id, { known: true })
  }
  return { memory: { sessions }, announced }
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

/** Watch the stores and open the panel for each arrival. Returns the stopper. */
export function startFleetArrival(
  sessions: ArrivalSessions,
  panel: ArrivalPanel,
  clock: () => number = Date.now
): () => void {
  let memory = emptyArrivalMemory()
  const run = (): void => {
    const step = stepArrival(memory, {
      urgent: sessions.fleetUrgentIds,
      quiet: sessions.quietIds,
      now: clock()
    })
    memory = step.memory
    if (step.announced.length > 0 && !panel.fleetPanelOpen) panel.openFleetPanel('arrival')
  }
  return watch(() => [sessions.fleetUrgentIds, sessions.quietIds, sessions.foldersLoading], run, {
    immediate: true
  })
}
