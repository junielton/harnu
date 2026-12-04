/**
 * The Fleet panel opens by itself (tabs shell S-4, spec "The Fleet" → "Opens by itself", design.md §6
 * "Fleet panel"). When a session the operator cannot see fails or gets stuck, the panel opens: knowing
 * that something stopped matters more than anything else on screen (R-11). A session that stopped and
 * opened nothing is worse than a false alarm, so every rule that keeps the panel closed rests on
 * evidence, never on a clock.
 *
 * A session that needs input (a held approval or a question) never opens it: Needs you owns those, and
 * the operator learns of them there, through the OS notification and ⌘⇧A (BUG-2, spec
 * `docs/specs/2026-12-04-needs-you-owns-input`). It still colours the icon and is a card in the panel.
 *
 * Two parts:
 *  - {@link stepArrival}, pure: what is urgent now (each with its episode), what the operator can see
 *    now, and the memory of the last step, in; the sessions to announce and the next memory, out.
 *  - {@link startFleetArrival}, a thin wiring App.vue starts once: it watches the sessions store and opens
 *    the ui store's panel, marked as opened by itself.
 *
 * Urgent is read from the whole Fleet list, never from what the panel's filter shows. "Can see" is the
 * quiet set of S-2 (`lib/visible-sessions.ts`): shown, not covered, in a focused window. The episode of
 * an urgency comes from the sessions store (`fleetUrgency`): its key changes only with a new request, a
 * new failure or a new silence, and `beganAt` dates it when a live input began it.
 */
import { watch } from 'vue'
import { FLEET_URGENT_STATES, type FleetEntry, type FleetListState } from './fleet-list'

/** How long a new urgency must last before it opens the panel: a blip of a state opens nothing. */
export const ARRIVAL_HOLD_MS = 1_000

/**
 * How long a known urgency that stopped is still remembered. The same episode (same key: the same
 * request, the same silence) coming back inside this window with nothing new never opens the panel
 * twice. A new episode always opens it, whatever the time; seeing the session calm (visible in a focused
 * window) forgets the old one at once.
 */
export const FLAP_GRACE_MS = 5 * 60_000

/**
 * The urgent states that open the panel by itself. Needs input is urgent (a card, an amber icon) but
 * belongs to Needs you, so it never opens the panel.
 */
export const ARRIVAL_STATES: ReadonlySet<FleetListState> = new Set(['errored', 'stuck'])

/** The ids of the urgent sessions of a Fleet list (needs input, errored, stuck). */
export function urgentFleetIds(entries: readonly FleetEntry[]): Set<string> {
  const out = new Set<string>()
  for (const e of entries) if (FLEET_URGENT_STATES.has(e.state)) out.add(e.sessionId)
  return out
}

/** One urgent session's episode, as the sessions store derives it. */
export interface FleetUrgency {
  /** The session's urgent Fleet state: only {@link ARRIVAL_STATES} open the panel. */
  state: FleetListState
  /** Changes only when a new urgency begins: a new request, a new failure, a new silence. */
  key: string
  /** When a live input began this episode (epoch ms); `null` when nothing live dates it. */
  beganAt: number | null
}

/** What the arrival remembers about one session's urgency. */
export interface ArrivalTrack {
  /** The episode this track is about. */
  key: string
  /**
   * The operator knows about this urgency: it was there before Harnu started, announced, or seen while it
   * began. An unknown one is pending: it waits out {@link ARRIVAL_HOLD_MS}.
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
  /** Urgent sessions now, unfiltered, each with its episode. */
  urgent: ReadonlyMap<string, FleetUrgency>
  /** Sessions the operator can see now: visible in a focused window. */
  quiet: ReadonlySet<string>
  now: number
  /** When the arrival started: an episode a live input began before it is restored state. */
  startedAt: number
  /**
   * The first load is still running, or this is its first snapshot: an urgency nothing live dated after
   * the start is recorded as known. One a live input began after the start is judged like any other.
   */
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
  for (const [id, urgency] of input.urgent) {
    let prev = memory.sessions.get(id)
    // Another episode (a new request, a new failure, a new silence) is a new urgency, whatever the time.
    if (prev && prev.key !== urgency.key) prev = undefined
    // A known urgency that stopped longer ago than the grace is over: this one is new.
    if (prev?.leftAt != null && now - prev.leftAt >= FLAP_GRACE_MS) prev = undefined
    if (prev?.known) {
      sessions.set(id, { ...prev, leftAt: null })
      continue
    }
    const since = prev?.since ?? now
    const live = urgency.beganAt !== null && urgency.beganAt >= input.startedAt
    const restored = urgency.beganAt !== null && urgency.beganAt < input.startedAt
    if ((input.baseline && !live) || restored || input.quiet.has(id)) {
      sessions.set(id, { key: urgency.key, known: true, since, leftAt: null })
      continue
    }
    if (now - since >= ARRIVAL_HOLD_MS) {
      announced.push(id)
      sessions.set(id, { key: urgency.key, known: true, since, leftAt: null })
      continue
    }
    sessions.set(id, { key: urgency.key, known: false, since, leftAt: null })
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
  readonly fleetUrgency: ReadonlyMap<string, FleetUrgency>
  readonly quietIds: ReadonlySet<string>
  readonly foldersLoading: boolean
}

/** What the wiring drives of the ui store. */
export interface ArrivalPanel {
  readonly fleetPanelOpen: boolean
  readonly fleetPanelOpenedByArrival: boolean
  openFleetPanel(by?: 'operator' | 'arrival'): void
  closeFleetPanel(): void
  /** The panel now says what these sessions' toasts said: withdraw those toasts. */
  dismissSessionToasts(sessionIds: readonly string[]): void
}

/** The urgencies that can open the panel: errored and stuck, never needs input. */
export function arrivalUrgency(
  urgency: ReadonlyMap<string, FleetUrgency>
): Map<string, FleetUrgency> {
  const out = new Map<string, FleetUrgency>()
  for (const [id, u] of urgency) if (ARRIVAL_STATES.has(u.state)) out.set(id, u)
  return out
}

/**
 * Watch the stores and open the panel for each arrival (a session that failed or got stuck). While the
 * first load runs, and on its first snapshot, an urgency that no live input began after the start only
 * colours the icon. A panel that opened by itself closes when no errored or stuck session is left (a
 * needs-input one does not hold it open); one the operator opened never closes by itself. Returns the
 * stopper.
 */
export function startFleetArrival(
  sessions: ArrivalSessions,
  panel: ArrivalPanel,
  clock: () => number = Date.now
): () => void {
  let memory = emptyArrivalMemory()
  const startedAt = clock()
  let snapshotTaken = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const run = (): void => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    const now = clock()
    const baseline = !snapshotTaken
    if (!sessions.foldersLoading) snapshotTaken = true
    const urgent = arrivalUrgency(sessions.fleetUrgency)
    const step = stepArrival(memory, {
      urgent,
      quiet: sessions.quietIds,
      now,
      startedAt,
      baseline
    })
    memory = step.memory
    if (step.announced.length > 0) {
      panel.openFleetPanel('arrival')
      panel.dismissSessionToasts(step.announced)
    } else if (panel.fleetPanelOpen && panel.fleetPanelOpenedByArrival && urgent.size === 0) {
      panel.closeFleetPanel()
    }
    if (step.wakeAt !== null) timer = setTimeout(run, Math.max(0, step.wakeAt - now))
  }
  const stop = watch(
    () => [sessions.fleetUrgency, sessions.quietIds, sessions.foldersLoading],
    run,
    { immediate: true }
  )
  return () => {
    stop()
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
}
