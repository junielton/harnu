/**
 * T545 D7: the bodies of messages sent to a session on another client, served only to that session
 * through `message_read` (plan D-1, D-2). Pure over an injected clock: in memory, capped, expiring.
 * Nothing here survives a restart of Harnu, and the docs say so.
 */
import type { MessageEnvelope } from '../shared/message-envelope'

export interface StoredMessage {
  envelope: MessageEnvelope
  /** The recipient's session key, as `message_session` resolved it. */
  recipient: string
  body: string
  sentAt: number
}

export interface MessageStore {
  /** Throws for an id already held: a message is never overwritten by another (review of #563). */
  put(m: StoredMessage): void
  has(id: string): boolean
  /** The message for its recipient; `not-recipient` for anyone else, without disclosing anything. */
  read(id: string, recipient: string): StoredMessage | 'not-found' | 'not-recipient'
  drop(id: string): void
  size(): number
}

/** How long a body stays readable (plan D-2). */
export const MESSAGE_BODY_TTL_MS = 24 * 60 * 60_000
/** At most this many bodies are held; past it the oldest goes. */
export const MESSAGE_BODY_MAX = 500

export function createMessageStore(opts: {
  now(): number
  ttlMs?: number
  maxEntries?: number
}): MessageStore {
  const ttl = opts.ttlMs ?? MESSAGE_BODY_TTL_MS
  const max = opts.maxEntries ?? MESSAGE_BODY_MAX
  // Insertion order is age order: a Map iterates in it.
  const byId = new Map<string, StoredMessage>()
  const sweep = (): void => {
    const cutoff = opts.now() - ttl
    for (const [id, m] of byId) {
      if (m.sentAt > cutoff) break
      byId.delete(id)
    }
  }
  return {
    put(m) {
      sweep()
      if (byId.has(m.envelope.id)) throw new Error(`message id collision: ${m.envelope.id}`)
      byId.set(m.envelope.id, m)
      while (byId.size > max) {
        const oldest = byId.keys().next().value
        if (oldest === undefined) break
        byId.delete(oldest)
      }
    },
    read(id, recipient) {
      sweep()
      const m = byId.get(id)
      if (!m) return 'not-found'
      return m.recipient === recipient ? m : 'not-recipient'
    },
    has(id) {
      sweep()
      return byId.has(id)
    },
    drop(id) {
      byId.delete(id)
    },
    size() {
      sweep()
      return byId.size
    }
  }
}
