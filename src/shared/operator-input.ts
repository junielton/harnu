/**
 * The one copy of "is this the operator typing?", shared by the renderer (per-terminal quiet paste, T564 U6)
 * and the main process (the typing signal the head-only completion job paces itself with, spec
 * 2026-12-01-fast-cold-boot D-2).
 */

/** The operator must have been quiet this long before a paste or a background completion step starts. */
export const OPERATOR_TYPING_WINDOW_MS = 1500

/**
 * Whether bytes `xterm` handed to `onData` are the operator's keystrokes. The terminal also answers the
 * program's queries through the same callback (focus reports, cursor-position and device-attribute replies),
 * and those are not the operator typing.
 */
export function isOperatorKeystroke(data: string): boolean {
  if (data === '') return false
  /* eslint-disable no-control-regex */
  // Focus in/out reports, cursor position reports, device attributes / status replies, OSC replies.
  if (/^\x1b\[(?:[IO]|\??\d+;\d+R|[?>=][\d;]*c|\d+(?:;\d+)*c|[?]?\d+(?:;\d+)*n)$/.test(data))
    return false
  // DECRQM replies (`CSI ? Pm $ y`, `CSI Pm $ y`) and the kitty keyboard flags reply (`CSI ? u`). A key
  // the kitty protocol encodes as `CSI … u` has no `?`.
  if (/^\x1b\[(?:\??[\d;]*\$y|\?[\d;]*u)$/.test(data)) return false
  if (/^\x1b\](?:.|\n)*?(?:\x07|\x1b\\)$/.test(data)) return false
  if (/^\x1bP(?:.|\n)*?\x1b\\$/.test(data)) return false
  // Mouse reports (xterm mouse tracking): SGR `ESC [ < b ; x ; y M|m` and the legacy `ESC [ M b x y`. Moving or
  // scrolling the pointer over a terminal that asked for them is not typing.
  if (/^(?:\x1b\[<\d+;\d+;\d+[Mm])+$/.test(data)) return false
  if (/^(?:\x1b\[M[\s\S]{3})+$/.test(data)) return false
  /* eslint-enable no-control-regex */
  return true
}

/** A timestamp of the operator's last keystroke, across every terminal the process owns. */
export interface TypingSignal {
  /**
   * Stamp the time when `data` is a keystroke; terminal replies, focus and mouse reports stamp nothing.
   * `at`: the time the write was accepted, when that was not here and now (a write on the data port).
   */
  note(data: string, at?: number): void
  /** Epoch ms of the last keystroke, or `null` when none has been seen. */
  lastAt(): number | null
  /** True when no keystroke arrived within `windowMs`. */
  isQuiet(windowMs?: number): boolean
  /** Ms left until the window closes; `0` when already quiet. */
  remainingMs(windowMs?: number): number
  reset(): void
}

export function createTypingSignal(now: () => number): TypingSignal {
  let last: number | null = null
  const remaining = (windowMs: number): number =>
    last === null ? 0 : Math.max(0, windowMs - (now() - last))
  return {
    note(data, at) {
      if (isOperatorKeystroke(data)) last = at ?? now()
    },
    lastAt: () => last,
    isQuiet: (windowMs = OPERATOR_TYPING_WINDOW_MS) => remaining(windowMs) === 0,
    remainingMs: (windowMs = OPERATOR_TYPING_WINDOW_MS) => remaining(windowMs),
    reset() {
      last = null
    }
  }
}

/**
 * Main process only: `pty:write` stamps it for every PTY, the fleet model's completion job reads it. The
 * renderer bundle carries its own (unused) instance, which is harmless.
 */
export const operatorTyping: TypingSignal = createTypingSignal(() => Date.now())
