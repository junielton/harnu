import { holdDelivery } from '../lib/pty-delivery'
import { createPromptSubmitter, type PromptSubmitter } from './prompt-submit'
import { buildBracketedPaste } from '../lib/composer-core'
import type { InjectionLedgerEventInput } from '../stores/injection-ledger'

/**
 * Paste a prompt into a live PTY and submit it once the paste echo SETTLES
 * (output quiescence), not on a fixed timeout — the BUG-9/T62 machinery, lifted
 * out of `TerminalPane` so the lesson-result injection (T120) reuses the exact
 * same tested path instead of growing a second, subtly-different timing guess.
 *
 * The submit DECISION lives in the pure `createPromptSubmitter` core (unit-tested
 * in `tests/prompt-submit.test.ts`); this module is only its env-bound shell —
 * `window.api` + `setTimeout`.
 */

// BUG-9/T62 submit timings: wait ~200 ms of output silence to call the paste
// "settled", give up and submit anyway after ~2.5 s, and fire one safe retry
// ~600 ms after the first \r (a second Enter on an emptied input is a no-op).
export const PROMPT_SUBMIT_QUIET_MS = 200
export const PROMPT_SUBMIT_CAP_MS = 2500
export const PROMPT_SUBMIT_RETRY_MS = 600

/**
 * Bracketed-paste `text` into `ptyId`, then submit it on quiescence. Safe to call
 * against a PTY that dies mid-flight (every write is guarded; a `pty:exit` cancels
 * the submitter, so no stray `\r` lands). Fire-and-forget: the caller gets no
 * completion signal — delivery is best-effort by design.
 *
 * `record` (T172) observes the two write points that matter for the injection
 * trail — the bracketed paste actually reaching the PTY, and each submitting
 * `\r` (the safe retry in `createPromptSubmitter` can fire it twice; both are
 * genuine writes, so both are recorded). Optional — `MarkdownPane`'s lesson-
 * result reuse of this same path (T120) is outside the pre-prompt injection
 * trail's scope and passes nothing, at no extra cost.
 */
export function pasteAndSubmit(
  ptyId: string,
  text: string,
  record?: (event: InjectionLedgerEventInput) => void
): void {
  let submitter: PromptSubmitter | null = null
  let disposeData: (() => void) | null = null
  // S-5b: a hidden PTY is revealed before the paste, on the same route, so its echo is delivered.
  // Only the quiet timer waits for the answer; the paste is written at once.
  const hold =
    window.api.ptyHideEnabled === true
      ? holdDelivery(window.api, ptyId, () => submitter?.onData())
      : null
  if (hold) disposeData = window.api.onPtyData(ptyId, (_data, seq) => hold.data(seq))
  const stopData = (): void => {
    disposeData?.()
    disposeData = null
    hold?.release()
  }

  try {
    // T40: bracketed-paste-wrap so a MULTI-LINE prompt lands atomically in the
    // TUI instead of submitting line-by-line (the submitter fires the \r).
    window.api.ptyWrite(ptyId, buildBracketedPaste(text))
  } catch {
    stopData()
    return // PTY gone between resolve and write
  }
  record?.({ type: 'paste-written' })
  submitWhenSettled(ptyId, (data) => window.api.ptyWrite(ptyId, data), record)
}

/**
 * The submit half of {@link pasteAndSubmit}, for a paste already written: send `\r` once the PTY's
 * output settles. `write` is how the `\r` goes out; T545 D7's message notice sends it through main's
 * idle check instead of a plain write.
 */
export function submitWhenSettled(
  ptyId: string,
  write: (data: string) => void,
  record?: (event: InjectionLedgerEventInput) => void
): void {
  // Observe this PTY's output via a dedicated subscription and let the pure
  // submitter decide when the paste has settled. `onSettled` tears down both
  // subscriptions; a PTY exit before submit cancels cleanly.
  let disposeExit: (() => void) | null = null
  const teardown = (): void => {
    stopData()
    disposeExit?.()
    disposeExit = null
  }
  const submit = createPromptSubmitter({
    submit: () => {
      try {
        write('\r')
        record?.({ type: 'submit-written' })
      } catch {
        /* PTY gone — drop the submit */
      }
    },
    onSettled: teardown,
    quietMs: PROMPT_SUBMIT_QUIET_MS,
    capMs: PROMPT_SUBMIT_CAP_MS,
    retryMs: PROMPT_SUBMIT_RETRY_MS,
    setTimer: (cb, ms) => setTimeout(cb, ms),
    clearTimer: (h) => clearTimeout(h)
  })
  submitter = submit
  if (!hold) disposeData = window.api.onPtyData(ptyId, () => submit.onData())
  disposeExit = window.api.onPtyExit(ptyId, () => submit.cancel())
}
