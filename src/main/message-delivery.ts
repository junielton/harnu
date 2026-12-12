/**
 * T545 D7: delivering a message to a session of any client (spec §5.15, plan Task 4).
 *
 * This module holds Harnu's side of delivery: the body store `message_read` serves, and (Task 4) the
 * queue of messages waiting for a terminal-only recipient to be idle at its prompt.
 */
import { createMessageStore, type MessageStore } from './message-store'

let store: MessageStore | null = null

/** The process-wide body store. */
export function sharedMessageStore(): MessageStore {
  store ??= createMessageStore({ now: () => Date.now() })
  return store
}

/** Tests only. */
export function resetMessageDeliveryForTests(): void {
  store = null
}
