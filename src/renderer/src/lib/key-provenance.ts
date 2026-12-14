/**
 * What an operator key is, decided at the xterm input boundary (spec 2026-12-09 typing path, S-2).
 *
 * xterm hands a typed key, an IME commit, a paste and its own answers to a program's queries to the
 * same `onData`. Only the first two are the operator's keyboard: they open the echo fast path in
 * main. The classifier tells the replies apart by their bytes; a paste can be any bytes, so it is
 * told apart by where it comes from. (The keymap's own chord writes never pass through `onData`: the
 * host flags those itself.)
 */

import type { Terminal } from '@xterm/xterm'
import { isOperatorKeystroke } from './operator-input'

export interface KeyProvenance {
  /** Whether `data`, handed to `onData` right now, comes from the operator's keyboard. */
  isOperatorKey(data: string): boolean
  /** Run `paste`, marking what it writes as a paste: the keymap's chord pastes outside the event. */
  pasting(paste: () => void): void
  dispose(): void
}

/** Call after `term.open()`: the textarea the paste listeners sit on exists from then on. */
export function createKeyProvenance(term: Pick<Terminal, 'textarea'>): KeyProvenance {
  const textarea = term.textarea
  let inPasteEvent = false
  let pasteCalls = 0

  // xterm writes a paste from inside the `paste` event's own handler. A capture listener runs before
  // that handler, and a bubble listener added after xterm's own runs after it.
  const enter = (): void => {
    inPasteEvent = true
  }
  const leave = (): void => {
    inPasteEvent = false
  }
  textarea?.addEventListener('paste', enter, true)
  textarea?.addEventListener('paste', leave)

  return {
    isOperatorKey: (data) => !inPasteEvent && pasteCalls === 0 && isOperatorKeystroke(data),
    pasting(paste) {
      pasteCalls++
      try {
        paste()
      } finally {
        pasteCalls--
      }
    },
    dispose() {
      textarea?.removeEventListener('paste', enter, true)
      textarea?.removeEventListener('paste', leave)
    }
  }
}
