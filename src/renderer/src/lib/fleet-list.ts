import type { TaskState, TranscriptState } from '../../../preload'
import { isNeedsInput, type FleetActivity } from '../stores/fleet-state'

/**
 * The Fleet list (design.md §6 "Fleet icon and panel", tabs shell spec "The Fleet"). Pure: no Pinia,
 * no DOM. The sessions store resolves one {@link FleetEntry} per session; this module classifies,
 * orders, counts and folds them. It brings back the order and the filter of the removed Fleet rail
 * under new names.
 */

/** The five states the Fleet lists, ids shared with the old rail's stored filter. Idle is left out. */
export type FleetListState = 'needs-input' | 'errored' | 'stuck' | 'working' | 'done'

/** The fixed order: the first state that has a session colours the icon. */
export const FLEET_LIST_STATES: readonly FleetListState[] = [
  'needs-input',
  'errored',
  'stuck',
  'working',
  'done'
]

/** The states that make a card instead of a row (D-1: stuck is as urgent as a failure). */
export const FLEET_URGENT_STATES: ReadonlySet<FleetListState> = new Set([
  'needs-input',
  'errored',
  'stuck'
])

/** Creation order inside each state. The state order never turns. */
export type FleetOrder = 'newest-first' | 'oldest-first'
export const DEFAULT_FLEET_ORDER: FleetOrder = 'newest-first'

/**
 * How many non-urgent rows show before the rest fold into one line: `null` is "All", no fold, and the
 * default. A number is the operator's own choice, within these bounds.
 */
export type FleetFoldAfter = number | null
export const FLEET_FOLD_BOUNDS = { min: 1, max: 20 } as const

export interface FleetEntry {
  sessionId: string
  state: FleetListState
  /** Creation time in epoch ms; `null` when it does not parse (sorts last in both directions). */
  created: number | null
}

export function isFleetListState(v: string): v is FleetListState {
  return (FLEET_LIST_STATES as readonly string[]).includes(v)
}

export function isFleetOrder(v: unknown): v is FleetOrder {
  return v === 'newest-first' || v === 'oldest-first'
}

export function isFleetFoldAfter(v: unknown): v is FleetFoldAfter {
  if (v === null) return true
  const n = v as number
  return Number.isInteger(n) && n >= FLEET_FOLD_BOUNDS.min && n <= FLEET_FOLD_BOUNDS.max
}

/** One press of the stepper. "All" sits just below the lowest number. */
export function stepFleetFold(v: FleetFoldAfter, delta: 1 | -1): FleetFoldAfter {
  const next = Math.min(FLEET_FOLD_BOUNDS.max, (v ?? 0) + delta)
  return next < FLEET_FOLD_BOUNDS.min ? null : next
}

/**
 * The Fleet state of one session, or `null` for an idle one. Needs input goes through the shared
 * `isNeedsInput` with the liveness inputs, so a transcript tail of a process that is gone never reads
 * as waiting on the operator; a failure is errored, a finished turn is done, and the rest follows the
 * canonical activity verdict the sidebar dot reads.
 */
export function classifyFleetListState(sig: {
  taskState?: TaskState
  transcriptState?: TranscriptState
  registryState?: TaskState
  isLive?: boolean
  activity: FleetActivity
}): FleetListState | null {
  if (isNeedsInput(sig)) return 'needs-input'
  if (sig.taskState === 'failed') return 'errored'
  if (sig.taskState === 'completed') return 'done'
  return sig.activity === 'idle' ? null : sig.activity
}

function compareEntries(a: FleetEntry, b: FleetEntry, order: FleetOrder): number {
  const ak = a.created
  const bk = b.created
  if (ak !== null && bk !== null && ak !== bk) return order === 'newest-first' ? bk - ak : ak - bk
  if (ak === null && bk !== null) return 1
  if (ak !== null && bk === null) return -1
  return a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0
}

/** Group by state in the fixed order, then by creation inside each state. Never mutates the input. */
export function orderFleetList(entries: readonly FleetEntry[], order: FleetOrder): FleetEntry[] {
  const rank = (s: FleetListState): number => FLEET_LIST_STATES.indexOf(s)
  return [...entries].sort((a, b) => rank(a.state) - rank(b.state) || compareEntries(a, b, order))
}

/** How many sessions are in each state, whatever the filter hides. */
export function fleetCounts(entries: readonly FleetEntry[]): Record<FleetListState, number> {
  const counts = Object.fromEntries(FLEET_LIST_STATES.map((s) => [s, 0])) as Record<
    FleetListState,
    number
  >
  for (const e of entries) counts[e.state]++
  return counts
}

/** The state that colours the icon: the first in the fixed order that has a session. */
export function fleetIconState(entries: readonly FleetEntry[]): FleetListState | null {
  const counts = fleetCounts(entries)
  return FLEET_LIST_STATES.find((s) => counts[s] > 0) ?? null
}

export interface FleetPanelView {
  /** Visible urgent sessions, drawn as cards. */
  cards: FleetEntry[]
  /** Visible other sessions, one line each: all of them, or the first `foldAfter` while folded. */
  rows: FleetEntry[]
  /** Per state, how many rows are folded away. */
  folded: Partial<Record<FleetListState, number>>
  /** Whether the list has more rows than fit folded (the fold button shows). */
  foldable: boolean
  /** Urgent sessions the filter hides (the notice with Show all). */
  hiddenUrgent: number
}

/** What the panel draws from an ordered list, the filter and the fold. */
export function fleetPanelView(
  ordered: readonly FleetEntry[],
  opts: { hidden: ReadonlySet<FleetListState>; showAll: boolean; foldAfter?: FleetFoldAfter }
): FleetPanelView {
  const foldAfter = opts.foldAfter ?? Infinity
  const cards: FleetEntry[] = []
  const others: FleetEntry[] = []
  let hiddenUrgent = 0
  for (const e of ordered) {
    const urgent = FLEET_URGENT_STATES.has(e.state)
    if (opts.hidden.has(e.state)) {
      if (urgent) hiddenUrgent++
      continue
    }
    if (urgent) cards.push(e)
    else others.push(e)
  }
  const foldable = others.length > foldAfter
  const rows = foldable && !opts.showAll ? others.slice(0, foldAfter) : others
  const folded: Partial<Record<FleetListState, number>> = {}
  if (foldable && !opts.showAll) {
    for (const e of others.slice(foldAfter)) folded[e.state] = (folded[e.state] ?? 0) + 1
  }
  return { cards, rows, folded, foldable, hiddenUrgent }
}
