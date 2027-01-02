/**
 * T545 D7 (review and re-review of #563): how a `[harnu-message]` notice reaches a terminal.
 *
 * The adapter decides to paste while a hook last said `idle`, and the renderer then waits for the
 * operator to stop typing. Neither proves the prompt is empty: no hook fires for a slash-command picker,
 * and keystrokes do not show a recalled history line. So main reads the client's own screen (a headless
 * model fed every byte of the PTY) and writes only when the screen shows an empty composer AND the hooks
 * say idle. Hook events and PTY output reach main as separate events on one loop, and the barrier, the
 * read and the write below run with no event between them, so neither can slip in.
 *
 * The notice must then show in the composer, exactly, before Enter goes out, and the same two checks
 * run again before each Enter, with a third: no operator key reached the PTY since the paste (main
 * counts them as they are written, so one not drawn yet counts too). Only the hooks leaving idle prove
 * an Enter was taken. If Enter cannot go out, the notice is cleared (Ctrl+U) only when the composer holds
 * exactly the notice and no operator key arrived, so the operator's keys are never erased or sent;
 * otherwise the answer is `stranded`: the notice may still be at the prompt, and the sender is told so.
 * A screen whose barrier timed out is stale and reads as unknown.
 *
 * The window's keys go straight to the PTY host, which tells main of each one, so a key can reach the
 * PTY before main counts it. Enter and Ctrl+U are therefore written `unlessTyped`: the host drops them
 * when such a key is ahead of them, and the checks after them then see the key or the notice still there.
 *
 * Every wait is bounded: 2.5 s for the paste to show, 0.6 s per Enter (two at most), 3 s for the hooks
 * after a composer that changed, 1 s for a clear.
 */
import type { ComposerState, ScreenSnapshot, SessionState } from '../shared/agent-adapter'

/**
 * A screen Harnu can read. `read` answers with the screen as of every byte fed so far, and resolves in
 * the same turn of the loop that settled it, so what the guard does next runs before any more output is
 * handled. `stale`: it could not be brought up to date (a timed-out parse, a worker that is gone).
 */
export interface NoticeScreen {
  read(): Promise<{ stale: boolean; snapshot: ScreenSnapshot }>
}

export interface NoticeGuardDeps {
  /** The task-state hub's state for a session address (`copilot:<uuid>`). */
  stateOf(address: string): SessionState | undefined
  /** The live terminal bound to a PTY session key, or null. */
  ptyIdFor(sessionKey: string): string | null
  /** The screen model of a live terminal, if Harnu keeps one. */
  screenOf(ptyId: string): NoticeScreen | undefined
  /** The client's composer on that screen, as its adapter reads it. */
  composerOf(address: string, screen: ScreenSnapshot): ComposerState
  /**
   * How many operator writes (terminal replies excluded) reached that PTY so far. Keys the operator
   * pressed after the paste may not be drawn yet, so the screen alone cannot rule them out.
   */
  operatorWrites(ptyId: string): number
  /** `unlessTyped`: dropped when a window write main has not counted yet reached the PTY first. */
  write(ptyId: string, data: string, unlessTyped?: boolean): void
  sleep(ms: number): Promise<void>
  now(): number
}

/**
 * `pasted`: the notice was submitted. `busy`: nothing of it is at the prompt (never written, or written
 * and cleared); the message stays queued. `gone`: not that session's terminal any more. `stranded`: it
 * was typed and could be neither submitted nor safely cleared; it may still be at the prompt.
 */
export type NoticeOutcome = 'pasted' | 'busy' | 'gone' | 'stranded'

/** Why the last `busy` before any write happened, for a session address. */
export type NoticeHoldReason = 'not-idle' | 'not-empty' | 'unreadable'

export interface NoticeGuard {
  /** A notice for `sessionKey` (a session at `address`) is about to be delivered. */
  arm(sessionKey: string, address: string): void
  disarm(sessionKey: string): void
  deliver(sessionKey: string, ptyId: string, line: string): Promise<NoticeOutcome>
  /**
   * Why the last attempt for `address` wrote nothing, if it did not. Cleared by a write. `since`: only
   * an attempt from then on counts.
   */
  lastHold(address: string, since?: number): NoticeHoldReason | undefined
  /**
   * Whether the notice was typed at `sessionKey`'s prompt since it was last armed, so a caller that
   * lost the outcome (a timeout) knows something may be at the prompt.
   */
  typed(sessionKey: string): boolean
}

export const NOTICE_SHOW_MS = 2500
export const NOTICE_ENTER_MS = 600
export const NOTICE_ENTERS = 2
/** After an Enter the composer changed but the hooks still say idle: how long to wait for them. */
export const NOTICE_TAKEN_MS = 3000
export const NOTICE_CLEAR_MS = 1000
const POLL_MS = 50
const UNKNOWN: ComposerState = { kind: 'unknown' }

const squash = (s: string): string => s.replace(/\s+/g, '')

function holds(c: ComposerState, line: string): boolean {
  return c.kind === 'text' && squash(c.text) === squash(line)
}

/** One SGR mouse report, `ESC [ < Cb ; Cx ; Cy M|m`. */
// eslint-disable-next-line no-control-regex -- a mouse report starts with ESC; matching it is the point
const SGR_MOUSE = /\x1b\[<(\d+);\d+;\d+[Mm]/y

/** Whether a mouse button code is pointer motion: bit 5 set (a drag included), the wheel bit (6) clear. */
const isMotionCode = (b: number): boolean => b >= 32 && b < 64

/**
 * Pointer motion reports, which are not keys (final review of #563). Copilot turns on any-motion
 * tracking in SGR form (`ESC[?1003h`, `ESC[?1006h`), so moving the pointer over the pane writes
 * `ESC[<35;40;12M` to the PTY: counting it would strand a notice for a mouse wiggle. A button code from
 * 32 to 63 is motion. Clicks, releases (below 32), the wheel and the extra buttons (64 and above) still
 * count: over Copilot 1.0.124's `/model` picker the wheel changes the screen, so it may change what
 * Enter selects (review of the worker move). The legacy X10 form (`ESC [ M` and three bytes, each the
 * value plus 32) is read the same way, for a client that asks for it without SGR. True only when every
 * byte of `data` is such a report.
 */
export function isPointerMotion(data: string): boolean {
  if (data.length === 0) return false
  let i = 0
  while (i < data.length) {
    SGR_MOUSE.lastIndex = i
    const m = SGR_MOUSE.exec(data)
    if (m) {
      if (!isMotionCode(Number(m[1]))) return false
      i = SGR_MOUSE.lastIndex
      continue
    }
    if (data.startsWith('\x1b[M', i) && i + 6 <= data.length) {
      if (!isMotionCode(data.charCodeAt(i + 3) - 32)) return false
      i += 6
      continue
    }
    return false
  }
  return true
}

export function createNoticeGuard(deps: NoticeGuardDeps): NoticeGuard {
  const armed = new Map<string, string>()
  const holdOf = new Map<string, { why: NoticeHoldReason; at: number }>()
  const typedAt = new Set<string>()

  async function deliver(sessionKey: string, ptyId: string, line: string): Promise<NoticeOutcome> {
    const address = armed.get(sessionKey)
    if (address === undefined || deps.ptyIdFor(sessionKey) !== ptyId) return 'gone'
    const screen = deps.screenOf(ptyId)
    const hold = (why: NoticeHoldReason): NoticeOutcome => {
      holdOf.set(address, { why, at: deps.now() })
      return 'busy'
    }
    if (!screen) return hold('unreadable')
    const idle = (): boolean => deps.stateOf(address) === 'idle'
    /**
     * The Enter started a turn: the hooks say `working`, or they left idle and the composer no longer
     * holds the notice. Any other state over a composer that still holds it (`completed` from a
     * SessionEnd before the PTY is gone, `needs-input`) proves nothing (final review of #563).
     */
    const taken = (c: ComposerState): boolean =>
      deps.stateOf(address) === 'working' ||
      // An unknown read (a stale screen) does not show the notice gone.
      (!idle() && c.kind !== 'unknown' && !holds(c, line))

    /**
     * The composer now, or null once the terminal is not this session's any more. A barrier that timed
     * out leaves unparsed bytes behind, so the screen may be stale: that reads as unknown.
     */
    const look = async (): Promise<ComposerState | null> => {
      const { stale, snapshot } = await screen.read()
      if (armed.get(sessionKey) !== address || deps.ptyIdFor(sessionKey) !== ptyId) return null
      return stale ? UNKNOWN : deps.composerOf(address, snapshot)
    }
    /** Poll until `ok`, for at most `ms`. Null when the terminal went away. */
    const until = async (
      ok: (c: ComposerState) => boolean,
      ms: number
    ): Promise<ComposerState | null> => {
      const end = deps.now() + ms
      for (;;) {
        const c = await look()
        if (c === null || ok(c) || deps.now() >= end) return c
        await deps.sleep(POLL_MS)
      }
    }

    // One tick: the barrier settles, then the screen and the hooks are read and the paste written with
    // no event in between.
    const first = await look()
    if (first === null) return 'gone'
    if (!idle()) return hold('not-idle')
    if (first.kind === 'unknown') return hold('unreadable')
    if (first.kind !== 'empty') return hold('not-empty')
    holdOf.delete(address)
    const writesAtPaste = deps.operatorWrites(ptyId)
    /** An operator key reached the PTY after the paste: it may be in the composer, drawn or not. */
    const touched = (): boolean => deps.operatorWrites(ptyId) !== writesAtPaste
    typedAt.add(sessionKey)
    deps.write(ptyId, `\x1b[200~${line}\x1b[201~`)

    /**
     * Enter could not go out. Clear the notice only when the composer holds exactly it and no operator
     * key arrived since the paste; anything else (an empty read included: once the paste is written,
     * an empty composer does not prove it is gone) is `stranded`.
     */
    const withdraw = async (): Promise<NoticeOutcome> => {
      const c = await look()
      if (c === null) return 'gone'
      if (touched() || !holds(c, line)) return 'stranded'
      deps.write(ptyId, '\x15', true)
      const after = await until((x) => x.kind === 'empty', NOTICE_CLEAR_MS)
      if (after === null) return 'gone'
      return after.kind === 'empty' && !touched() ? 'busy' : 'stranded'
    }

    const shown = await until((c) => holds(c, line), NOTICE_SHOW_MS)
    if (shown === null) return 'gone'
    if (!holds(shown, line)) return withdraw()
    for (let i = 0; i < NOTICE_ENTERS; i++) {
      // Before each Enter, in one tick: the hooks still say idle, the composer holds exactly the
      // notice, and no operator key reached the PTY since the paste (it could ride along with Enter).
      const c = await look()
      if (c === null) return 'gone'
      // After an Enter, a turn that started means it was taken, even if the screen lags behind.
      if (i > 0 && taken(c)) return 'pasted'
      if (touched()) return 'stranded'
      if (!idle() || !holds(c, line)) return withdraw()
      deps.write(ptyId, '\r', true)
      // Only a turn that started proves the Enter was taken: a composer that changed may hold the
      // operator's key after the notice, or a late redraw.
      const after = await until((x) => taken(x) || !holds(x, line), NOTICE_ENTER_MS)
      if (after === null) return 'gone'
      if (taken(after)) return 'pasted'
      if (holds(after, line) && !touched()) continue // not taken yet: one more Enter
      // The composer changed and the hooks have not moved: wait for them, never Enter again.
      const late = await until(taken, NOTICE_TAKEN_MS)
      if (late === null) return 'gone'
      return taken(late) ? 'pasted' : 'stranded'
    }
    return withdraw()
  }

  return {
    arm: (sessionKey, address) => {
      armed.set(sessionKey, address)
      typedAt.delete(sessionKey)
    },
    disarm: (sessionKey) => void armed.delete(sessionKey),
    deliver,
    lastHold(address, since = 0) {
      const hold = holdOf.get(address)
      return hold && hold.at >= since ? hold.why : undefined
    },
    typed: (sessionKey) => typedAt.has(sessionKey)
  }
}
