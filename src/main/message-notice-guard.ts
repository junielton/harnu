/**
 * T545 D7 (review of #563): the last check before a `[harnu-message]` notice reaches a terminal.
 *
 * The adapter decides to paste while a hook last said `idle`, but the renderer then waits for the
 * operator's quiet window, which can take seconds. In that gap the operator may submit a prompt and the
 * agent may stop at a permission prompt, where pasted text and an Enter would answer it. So the notice
 * is written by main, which handles hook events on the same event loop: the state read here and the
 * write below happen in one tick, with no hook event between them.
 *
 * A notice is armed for one session key while its paste is in flight, and only an armed key whose
 * session is idle, written through the terminal that key is bound to, is written.
 */
import type { SessionState } from '../shared/agent-adapter'

export interface NoticeGuardDeps {
  /** The task-state hub's state for a session address (`copilot:<uuid>`). */
  stateOf(address: string): SessionState | undefined
  /** The live terminal bound to a PTY session key, or null. */
  ptyIdFor(sessionKey: string): string | null
  write(ptyId: string, data: string): void
}

export type NoticeWrite = 'written' | 'busy' | 'gone'

export interface NoticeGuard {
  /** A notice for `sessionKey` (a session at `address`) is about to be pasted. */
  arm(sessionKey: string, address: string): void
  disarm(sessionKey: string): void
  /** Write `data` if the key is armed, bound to `ptyId`, and its session is idle right now. */
  write(sessionKey: string, ptyId: string, data: string): NoticeWrite
}

export function createNoticeGuard(deps: NoticeGuardDeps): NoticeGuard {
  const armed = new Map<string, string>()
  return {
    arm: (sessionKey, address) => void armed.set(sessionKey, address),
    disarm: (sessionKey) => void armed.delete(sessionKey),
    write(sessionKey, ptyId, data) {
      const address = armed.get(sessionKey)
      if (address === undefined || deps.ptyIdFor(sessionKey) !== ptyId) return 'gone'
      if (deps.stateOf(address) !== 'idle') return 'busy'
      deps.write(ptyId, data)
      return 'written'
    }
  }
}
