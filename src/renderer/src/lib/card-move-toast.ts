import type { ColumnKey } from '../../../preload'

/**
 * T874: the pure half of the card-move toast (design.md §6 Toast "Status-change art",
 * §7 Motion "Card move"). Which moves fold into one toast, what the toast says about
 * them, and when its mini-board art plays. No Vue, no store, no clock: the caller
 * passes `now`, so the tests drive time directly.
 */

/** Board order, for "moved back". Mirror of `stores/roadmap.COLUMN_ORDER` (kept local: this file stays pure). */
const ORDER: readonly ColumnKey[] = ['backlog', 'ready', 'in-progress', 'review', 'done']

/** Moves landing within this window of the batch's first move share one toast. */
export const CARD_MOVE_BATCH_WINDOW_MS = 1000
/** Pause after the toast has entered, so it is seen at rest before the card moves. */
export const CARD_MOVE_DELAY_MS = 300
/** The card's lift, slide and settle. */
export const CARD_MOVE_MS = 1400
/** The destination column breathes once after the card settles (2 × `--dur-slow`). */
export const CARD_MOVE_BREATHE_MS = 440
/** The toast stays at least this long after the art ends. */
export const CARD_MOVE_DWELL_MS = 2000
/** The toast's ordinary auto-dismiss (design.md §6 Toast). */
const TOAST_DEFAULT_TIMEOUT_MS = 6000

export interface CardMove {
  /** The card's id as shown on the board (`T702`). */
  id: string
  title: string
  from: ColumnKey
  to: ColumnKey
}

export interface CardMoveBatchResult {
  /** True when this move opened a new batch (push a toast); false when it joined one (update it). */
  isNew: boolean
  /** Every move in the batch so far, one per card, in arrival order. */
  moves: CardMove[]
}

/**
 * Folds moves that land within `windowMs` of the batch's first move. A card moved twice
 * inside one batch counts once, from its first column to its last.
 */
export function createCardMoveBatcher(windowMs = CARD_MOVE_BATCH_WINDOW_MS): {
  add: (move: CardMove, now: number) => CardMoveBatchResult
  reset: () => void
} {
  let startedAt: number | null = null
  let moves: CardMove[] = []

  function add(move: CardMove, now: number): CardMoveBatchResult {
    const isNew = startedAt === null || now - startedAt > windowMs
    if (isNew) {
      startedAt = now
      moves = []
    }
    const prior = moves.findIndex((m) => m.id === move.id)
    if (prior === -1) moves = [...moves, move]
    else moves = moves.map((m, i) => (i === prior ? { ...move, from: m.from } : m))
    return { isNew, moves }
  }

  function reset(): void {
    startedAt = null
    moves = []
  }

  return { add, reset }
}

export interface CardMoveSummary {
  count: number
  /** The single card's id (count 1), else null. */
  id: string | null
  /** The single card's title (count 1), else null. */
  title: string | null
  /** The destination every move shares, else null. */
  to: ColumnKey | null
  /** Every move goes to an earlier column (mirrors the art, "moved back"). */
  backward: boolean
  ids: string[]
}

export function isBackwardMove(from: ColumnKey, to: ColumnKey): boolean {
  return ORDER.indexOf(to) < ORDER.indexOf(from)
}

export function summarizeCardMoves(moves: readonly CardMove[]): CardMoveSummary {
  const single = moves.length === 1 ? moves[0] : null
  const to = moves.length > 0 && moves.every((m) => m.to === moves[0].to) ? moves[0].to : null
  return {
    count: moves.length,
    id: single?.id ?? null,
    title: single?.title ?? null,
    to,
    backward: moves.length > 0 && moves.every((m) => isBackwardMove(m.from, m.to)),
    ids: moves.map((m) => m.id)
  }
}

export interface CardMoveSchedule {
  /** When the card starts to move, from the toast's mount. */
  startMs: number
  moveMs: number
  breatheStartMs: number
  breatheMs: number
  /** When the art is at rest for good. */
  endMs: number
  /** The toast's auto-dismiss: the default, or longer so it stays the dwell past `endMs`. */
  timeoutMs: number
}

/**
 * When the art plays, measured from the toast's mount. `enterMs` is the toast's own
 * entrance (`--dur`). Reduced motion: the end frame at once, no pause, no motion.
 */
export function cardMoveSchedule(opts: {
  enterMs: number
  reducedMotion: boolean
}): CardMoveSchedule {
  if (opts.reducedMotion) {
    return {
      startMs: 0,
      moveMs: 0,
      breatheStartMs: 0,
      breatheMs: 0,
      endMs: 0,
      timeoutMs: TOAST_DEFAULT_TIMEOUT_MS
    }
  }
  const startMs = Math.max(0, opts.enterMs) + CARD_MOVE_DELAY_MS
  const breatheStartMs = startMs + CARD_MOVE_MS
  const endMs = breatheStartMs + CARD_MOVE_BREATHE_MS
  return {
    startMs,
    moveMs: CARD_MOVE_MS,
    breatheStartMs,
    breatheMs: CARD_MOVE_BREATHE_MS,
    endMs,
    timeoutMs: Math.max(TOAST_DEFAULT_TIMEOUT_MS, endMs + CARD_MOVE_DWELL_MS)
  }
}

/** Parse a CSS time token (`140ms`, `0.14s`) to ms; 0 when unreadable. */
export function parseCssMs(value: string): number {
  const v = value.trim()
  const n = parseFloat(v)
  if (!Number.isFinite(n)) return 0
  return v.endsWith('ms') ? n : v.endsWith('s') ? n * 1000 : n
}
