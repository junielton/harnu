/**
 * "The operator is typing in that terminal" (T564 U6, spec §8.7 step 5, Q7), pure over injected seams.
 *
 * A user turn delivered to a session (a `[harnu-comment]`, a `[harnu-page-event]`) is pasted into its terminal.
 * If the operator typed into the SAME terminal within the last 1500 ms, the paste would interleave with their
 * own keystrokes, so the paste waits until they have been quiet that long — capped, so a terminal the operator
 * leans on forever still gets the message.
 *
 * The predicate and the window live in `src/shared/operator-input.ts` (one copy, shared with main); they are
 * re-exported here so every renderer import keeps working.
 */
import { OPERATOR_TYPING_WINDOW_MS, isOperatorKeystroke } from '../../../shared/operator-input'

export { OPERATOR_TYPING_WINDOW_MS, isOperatorKeystroke }
export const OPERATOR_QUIET_CAP_MS = 20_000

/** How long to wait before pasting: `0` when the operator has been quiet for the whole window. */
export function quietDelayMs(
  lastInputAt: number | null,
  now: number,
  windowMs = OPERATOR_TYPING_WINDOW_MS
): number {
  if (lastInputAt === null) return 0
  return Math.max(0, windowMs - (now - lastInputAt))
}

export interface OperatorInputTracker {
  note(ptyId: string, data: string): void
  lastAt(ptyId: string): number | null
  /**
   * T545 D7: whether the operator has left unsent text in that terminal's composer, estimated from
   * their own keystrokes since the last Enter. An estimate that errs toward "there is a draft": a
   * notice is never pasted on top of one.
   */
  hasDraft(ptyId: string): boolean
  forget(ptyId: string): void
}

/* eslint-disable no-control-regex */
/** A bracketed paste the operator made: its text counts as typed. */
const BRACKETED_PASTE = /\x1b\[200~([\s\S]*?)\x1b\[201~/g
/** Any other escape sequence (arrows, function keys, reports): moves the cursor, adds no text. */
const ESCAPE_SEQUENCE = /\x1b(?:\[[0-9;?<>=]*[ -/]*[@-~]|O.|\][\s\S]*?(?:\x07|\x1b\\)|.)/g
/* eslint-enable no-control-regex */

/** The composer length after `data`, from `before`. Enter, Ctrl+C and Ctrl+U empty it. */
function draftAfter(before: number, data: string): number {
  let n = before
  const pasted = data.replace(BRACKETED_PASTE, (_m, text: string) => {
    n += text.length
    return ''
  })
  for (const ch of pasted.replace(ESCAPE_SEQUENCE, '')) {
    if (ch === '\r' || ch === '\n' || ch === '\x03' || ch === '\x15') n = 0
    else if (ch === '\x7f' || ch === '\b') n = Math.max(0, n - 1)
    else if (ch >= ' ') n += 1
  }
  return n
}

export function createOperatorInputTracker(now: () => number): OperatorInputTracker {
  const last = new Map<string, number>()
  const draft = new Map<string, number>()
  return {
    note(ptyId, data) {
      if (!isOperatorKeystroke(data)) return
      last.set(ptyId, now())
      draft.set(ptyId, draftAfter(draft.get(ptyId) ?? 0, data))
    },
    lastAt: (ptyId) => last.get(ptyId) ?? null,
    hasDraft: (ptyId) => (draft.get(ptyId) ?? 0) > 0,
    forget: (ptyId) => {
      last.delete(ptyId)
      draft.delete(ptyId)
    }
  }
}

export interface QuietPasteDeps {
  tracker: OperatorInputTracker
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  /** Paste into the terminal. `false` = the terminal is gone (it died or was parked during the wait). */
  paste(ptyId: string, text: string): boolean
}

/**
 * Paste `text` into `ptyId` once the operator has been quiet in it for the whole window (or the cap hits).
 * Resolves with what `paste` answered, AFTER it ran: a caller that must not claim delivery before the text really
 * went in (a comment is kept as a draft until then) waits for this. A terminal that died during the wait
 * resolves `false`, so nothing is lost.
 */
export function pasteWhenOperatorQuiet(
  deps: QuietPasteDeps,
  ptyId: string,
  text: string
): Promise<boolean> {
  const startedAt = deps.now()
  return new Promise<boolean>((resolve) => {
    const attempt = (): void => {
      const wait = quietDelayMs(deps.tracker.lastAt(ptyId), deps.now())
      if (wait === 0 || deps.now() - startedAt >= OPERATOR_QUIET_CAP_MS) {
        resolve(deps.paste(ptyId, text))
        return
      }
      // +10 ms so the re-check lands just AFTER the window ends rather than on its edge.
      deps.setTimer(attempt, wait + 10)
    }
    attempt()
  })
}

export interface NoticePasteDeps {
  tracker: OperatorInputTracker
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  /**
   * Write the notice through main, which re-reads the session's state in the same tick it writes:
   * `busy` = no longer idle (nothing written), `gone` = the terminal is not the session's any more.
   */
  write(ptyId: string, text: string): Promise<'pasted' | 'busy' | 'gone'>
}

/**
 * T545 D7 (review of #563): a `[harnu-message]` notice. Unlike {@link pasteWhenOperatorQuiet} it never
 * pastes because the cap ran out, and never on top of an unsent draft: both answer `busy`, and the
 * message stays queued in main. Otherwise it waits for the operator's quiet window and lets main
 * write it only if the session is still idle at that moment.
 */
export function pasteNoticeWhenSafe(
  deps: NoticePasteDeps,
  ptyId: string,
  text: string
): Promise<'pasted' | 'busy' | 'gone'> {
  const startedAt = deps.now()
  return new Promise((resolve) => {
    const attempt = (): void => {
      const wait = quietDelayMs(deps.tracker.lastAt(ptyId), deps.now())
      if (wait > 0) {
        if (deps.now() - startedAt + wait > OPERATOR_QUIET_CAP_MS) return resolve('busy')
        deps.setTimer(attempt, wait + 10)
        return
      }
      if (deps.tracker.hasDraft(ptyId)) return resolve('busy')
      deps.write(ptyId, text).then(resolve, () => resolve('gone'))
    }
    attempt()
  })
}

/** The app-wide tracker `TerminalPane` feeds and `command-dispatch` reads. */
export const operatorInput = createOperatorInputTracker(() => Date.now())
