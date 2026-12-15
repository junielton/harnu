import { describe, it, expect } from 'vitest'
import {
  CARD_MOVE_DELAY_MS,
  CARD_MOVE_DWELL_MS,
  CARD_MOVE_MS,
  cardMoveSchedule,
  createCardMoveBatcher,
  summarizeCardMoves,
  type CardMove
} from '../src/renderer/src/lib/card-move-toast'

const move = (id: string, from: CardMove['from'], to: CardMove['to']): CardMove => ({
  id,
  title: `Title of ${id}`,
  from,
  to
})

/** BUG-328: a batch lives as long as its toast; there is no time window. */
describe('card move batching', () => {
  it('folds moves into one batch however far apart they land', () => {
    const b = createCardMoveBatcher()
    const first = b.add(move('T702', 'ready', 'in-progress'))
    const second = b.add(move('T705', 'ready', 'in-progress'))
    const third = b.add(move('T711', 'ready', 'in-progress'))
    expect(first.isNew).toBe(true)
    expect(second.isNew).toBe(false)
    expect(third.isNew).toBe(false)
    expect(third.moves.map((m) => m.id)).toEqual(['T702', 'T705', 'T711'])
  })

  it('counts one card moved twice once, from its first column to its last', () => {
    const b = createCardMoveBatcher()
    b.add(move('T702', 'ready', 'in-progress'))
    const again = b.add(move('T702', 'in-progress', 'review'))
    expect(again.moves).toEqual([move('T702', 'ready', 'review')])
  })

  it('a reset batcher starts a new batch with only the new move', () => {
    const b = createCardMoveBatcher()
    b.add(move('T702', 'ready', 'review'))
    b.reset()
    const next = b.add(move('T705', 'ready', 'review'))
    expect(next.isNew).toBe(true)
    expect(next.moves.map((m) => m.id)).toEqual(['T705'])
  })
})

describe('card move summary', () => {
  it('one forward move names the card and its destination', () => {
    const s = summarizeCardMoves([move('T702', 'ready', 'in-progress')])
    expect(s).toMatchObject({ count: 1, id: 'T702', to: 'in-progress', backward: false })
  })

  it('a move to an earlier column is backward', () => {
    expect(summarizeCardMoves([move('T702', 'review', 'in-progress')]).backward).toBe(true)
  })

  it('a batch keeps the common destination, or none when they differ', () => {
    expect(
      summarizeCardMoves([move('A', 'ready', 'review'), move('B', 'backlog', 'review')]).to
    ).toBe('review')
    expect(
      summarizeCardMoves([move('A', 'ready', 'review'), move('B', 'backlog', 'ready')]).to
    ).toBeNull()
  })

  it('a batch is backward only when every move is', () => {
    expect(
      summarizeCardMoves([move('A', 'review', 'ready'), move('B', 'backlog', 'ready')]).backward
    ).toBe(false)
  })
})

/** T874 AC-6: ~300 ms after the toast enters, a ~1400 ms move, then at least ~2 s on screen. */
describe('card move schedule', () => {
  it('starts the art 300 ms after the toast has entered', () => {
    const s = cardMoveSchedule({ enterMs: 140, reducedMotion: false })
    expect(CARD_MOVE_DELAY_MS).toBe(300)
    expect(s.startMs).toBe(140 + 300)
  })

  it('moves the card for 1400 ms, then breathes the destination column', () => {
    const s = cardMoveSchedule({ enterMs: 140, reducedMotion: false })
    expect(CARD_MOVE_MS).toBe(1400)
    expect(s.moveMs).toBe(1400)
    expect(s.breatheStartMs).toBe(s.startMs + s.moveMs)
    expect(s.endMs).toBe(s.breatheStartMs + s.breatheMs)
  })

  it('keeps the toast on screen at least 2 s after the art ends', () => {
    for (const enterMs of [0, 140, 900, 3000]) {
      const s = cardMoveSchedule({ enterMs, reducedMotion: false })
      expect(s.timeoutMs - s.endMs).toBeGreaterThanOrEqual(CARD_MOVE_DWELL_MS)
      expect(s.timeoutMs).toBeGreaterThanOrEqual(6000)
    }
  })

  it('under reduced motion shows the end frame at once: no pause, no motion', () => {
    const s = cardMoveSchedule({ enterMs: 140, reducedMotion: true })
    expect(s).toMatchObject({ startMs: 0, moveMs: 0, breatheMs: 0, endMs: 0 })
    expect(s.timeoutMs).toBe(6000)
  })
})
