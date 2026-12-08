import { describe, it, expect } from 'vitest'
import {
  CARD_MOVE_BATCH_WINDOW_MS,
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

/** T874 AC-5: several cards moving within ~1 s make one toast, not one each. */
describe('card move batching', () => {
  it('folds three moves inside one second into one batch', () => {
    const b = createCardMoveBatcher()
    const first = b.add(move('T702', 'ready', 'in-progress'), 1000)
    const second = b.add(move('T705', 'ready', 'in-progress'), 1300)
    const third = b.add(move('T711', 'ready', 'in-progress'), 1900)
    expect(first.isNew).toBe(true)
    expect(second.isNew).toBe(false)
    expect(third.isNew).toBe(false)
    expect(third.moves.map((m) => m.id)).toEqual(['T702', 'T705', 'T711'])
  })

  it('starts a new batch once the window has passed', () => {
    const b = createCardMoveBatcher()
    b.add(move('T702', 'ready', 'review'), 0)
    const late = b.add(move('T705', 'ready', 'review'), CARD_MOVE_BATCH_WINDOW_MS + 1)
    expect(late.isNew).toBe(true)
    expect(late.moves).toHaveLength(1)
  })

  it('counts one card moved twice in the window once, from its first column to its last', () => {
    const b = createCardMoveBatcher()
    b.add(move('T702', 'ready', 'in-progress'), 0)
    const again = b.add(move('T702', 'in-progress', 'review'), 200)
    expect(again.moves).toEqual([move('T702', 'ready', 'review')])
  })

  it('a reset batcher starts fresh', () => {
    const b = createCardMoveBatcher()
    b.add(move('T702', 'ready', 'review'), 0)
    b.reset()
    expect(b.add(move('T705', 'ready', 'review'), 10).isNew).toBe(true)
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
