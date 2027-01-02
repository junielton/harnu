/**
 * T545 D7: the queue of messages waiting for a terminal client to be idle (plan D-8), pure (ADR-0001).
 *
 * In memory only: a restart of Harnu drops it, and the docs say so. Per recipient the order is the
 * order of the calls. Caps: {@link MESSAGE_QUEUE_PER_RECIPIENT} per recipient and
 * {@link MESSAGE_QUEUE_TOTAL} in all; a message waits at most {@link MESSAGE_QUEUE_MAX_WAIT_MS}.
 * The shell (`message-delivery.ts`) owns the timer and the edges; this file only keeps the lists.
 */

export const MESSAGE_QUEUE_PER_RECIPIENT = 10
export const MESSAGE_QUEUE_TOTAL = 100
export const MESSAGE_QUEUE_MAX_WAIT_MS = 60 * 60 * 1000

/** What the queue needs of an item: when it stops waiting. */
export interface Expiring {
  expiresAt: number
}

export interface MessageQueueOptions {
  now(): number
  perRecipient?: number
  total?: number
  maxWaitMs?: number
}

export interface MessageQueue<T extends Expiring> {
  /** The `expiresAt` an item enqueued now gets. */
  deadline(): number
  /** Whether one more item for `recipient` fits under both caps. */
  hasRoom(recipient: string): boolean
  /** Append at the back. `full` stores nothing. */
  enqueue(recipient: string, item: T): 'queued' | 'full'
  /** Put an item back at the front, where it was (a delivery attempt that did not land). */
  requeueFront(recipient: string, item: T): void
  /** The oldest item for `recipient`, without removing it. */
  next(recipient: string): T | undefined
  /** Remove and return the oldest item for `recipient`. */
  shift(recipient: string): T | undefined
  /** Remove and return every item whose deadline has passed, oldest first. */
  expire(): Array<{ recipient: string; item: T }>
  /** Remove and return every item for `recipient`. */
  clear(recipient: string): T[]
  /** Who has items waiting. */
  recipients(): string[]
  /** How many items wait for `recipient`. */
  count(recipient: string): number
  /** The earliest deadline of any item, or `undefined` when nothing waits. */
  earliestDeadline(): number | undefined
  size(): number
}

export function createMessageQueue<T extends Expiring>(opts: MessageQueueOptions): MessageQueue<T> {
  const perRecipient = opts.perRecipient ?? MESSAGE_QUEUE_PER_RECIPIENT
  const total = opts.total ?? MESSAGE_QUEUE_TOTAL
  const maxWaitMs = opts.maxWaitMs ?? MESSAGE_QUEUE_MAX_WAIT_MS
  const lists = new Map<string, T[]>()
  let size = 0

  const listOf = (recipient: string): T[] => lists.get(recipient) ?? []
  const store = (recipient: string, list: T[]): void => {
    if (list.length === 0) lists.delete(recipient)
    else lists.set(recipient, list)
  }

  return {
    deadline: () => opts.now() + maxWaitMs,
    hasRoom: (recipient) => size < total && listOf(recipient).length < perRecipient,
    enqueue(recipient, item) {
      if (size >= total || listOf(recipient).length >= perRecipient) return 'full'
      store(recipient, [...listOf(recipient), item])
      size++
      return 'queued'
    },
    requeueFront(recipient, item) {
      store(recipient, [item, ...listOf(recipient)])
      size++
    },
    next: (recipient) => listOf(recipient)[0],
    shift(recipient) {
      const [first, ...rest] = listOf(recipient)
      if (first === undefined) return undefined
      store(recipient, rest)
      size--
      return first
    },
    expire() {
      const at = opts.now()
      const out: Array<{ recipient: string; item: T }> = []
      for (const [recipient, list] of [...lists]) {
        const keep = list.filter((item) => item.expiresAt > at)
        for (const item of list) if (item.expiresAt <= at) out.push({ recipient, item })
        size -= list.length - keep.length
        store(recipient, keep)
      }
      return out.sort((a, b) => a.item.expiresAt - b.item.expiresAt)
    },
    clear(recipient) {
      const list = listOf(recipient)
      lists.delete(recipient)
      size -= list.length
      return list
    },
    recipients: () => [...lists.keys()],
    count: (recipient) => listOf(recipient).length,
    earliestDeadline() {
      let min: number | undefined
      for (const list of lists.values())
        for (const item of list) if (min === undefined || item.expiresAt < min) min = item.expiresAt
      return min
    },
    size: () => size
  }
}
