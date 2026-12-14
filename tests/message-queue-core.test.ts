/** T545 D7, Task 4: the in-memory queue of messages waiting for an idle prompt (plan D-8). */
import { describe, expect, it } from 'vitest'
import {
  createMessageQueue,
  MESSAGE_QUEUE_MAX_WAIT_MS,
  MESSAGE_QUEUE_PER_RECIPIENT,
  MESSAGE_QUEUE_TOTAL
} from '../src/main/message-queue-core'

interface Item {
  id: string
  expiresAt: number
}

function queue(start = 1_000) {
  let t = start
  const q = createMessageQueue<Item>({ now: () => t })
  const item = (id: string): Item => ({ id, expiresAt: q.deadline() })
  return { q, item, advance: (ms: number) => (t += ms) }
}

describe('the message queue', () => {
  it('pins the caps of plan D-8', () => {
    expect([MESSAGE_QUEUE_PER_RECIPIENT, MESSAGE_QUEUE_TOTAL, MESSAGE_QUEUE_MAX_WAIT_MS]).toEqual([
      10, 100, 3_600_000
    ])
  })

  it('keeps per-recipient order', () => {
    const { q, item } = queue()
    q.enqueue('a', item('1'))
    q.enqueue('b', item('x'))
    q.enqueue('a', item('2'))
    expect(q.next('a')?.id).toBe('1')
    expect(q.shift('a')?.id).toBe('1')
    expect(q.shift('a')?.id).toBe('2')
    expect(q.shift('a')).toBeUndefined()
    expect(q.count('b')).toBe(1)
  })

  it('refuses the 11th for one recipient and stores nothing', () => {
    const { q, item } = queue()
    for (let i = 0; i < 10; i++) expect(q.enqueue('a', item(String(i)))).toBe('queued')
    expect(q.hasRoom('a')).toBe(false)
    expect(q.enqueue('a', item('10'))).toBe('full')
    expect(q.count('a')).toBe(10)
    expect(q.hasRoom('b')).toBe(true)
  })

  it('refuses the 101st overall', () => {
    const { q, item } = queue()
    for (let r = 0; r < 10; r++)
      for (let i = 0; i < 10; i++) expect(q.enqueue(`r${r}`, item(`${r}-${i}`))).toBe('queued')
    expect(q.size()).toBe(100)
    expect(q.hasRoom('fresh')).toBe(false)
    expect(q.enqueue('fresh', item('x'))).toBe('full')
    expect(q.size()).toBe(100)
  })

  it('expires at maxWaitMs, not before', () => {
    const { q, item, advance } = queue()
    q.enqueue('a', item('old'))
    advance(1_000)
    q.enqueue('a', item('new'))
    advance(MESSAGE_QUEUE_MAX_WAIT_MS - 1_001)
    expect(q.expire()).toEqual([])
    advance(1)
    expect(q.expire().map((e) => e.item.id)).toEqual(['old'])
    expect(q.next('a')?.id).toBe('new')
    expect(q.earliestDeadline()).toBe(q.next('a')?.expiresAt)
  })

  it('clear returns what it dropped', () => {
    const { q, item } = queue()
    q.enqueue('a', item('1'))
    q.enqueue('a', item('2'))
    expect(q.clear('a').map((i) => i.id)).toEqual(['1', '2'])
    expect(q.size()).toBe(0)
    expect(q.earliestDeadline()).toBeUndefined()
  })

  it('requeueFront puts an item back ahead of the rest', () => {
    const { q, item } = queue()
    q.enqueue('a', item('1'))
    q.enqueue('a', item('2'))
    const first = q.shift('a')!
    q.requeueFront('a', first)
    expect(q.shift('a')?.id).toBe('1')
    expect(q.size()).toBe(1)
  })
})
