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
 * Every wait is bounded: 2.5 s for the paste to show, 0.6 s per Enter (two at most), 3 s for the hooks
 * after a composer that changed, 1 s for a clear.
 */
import type { ComposerState, ScreenSnapshot, SessionState } from '../shared/agent-adapter'

/** A screen Harnu can read: `barrier` waits until the bytes fed so far are parsed (`true`: it timed out). */
export interface NoticeScreen {
  barrier(): Promise<boolean>
  snapshotNow(): ScreenSnapshot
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
  write(ptyId: string, data: string): void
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
  /** Why the last attempt for `address` wrote nothing, if it did not. Cleared by a write. */
  lastHold(address: string): NoticeHoldReason | undefined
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

export function createNoticeGuard(deps: NoticeGuardDeps): NoticeGuard {
  const armed = new Map<string, string>()
  const holdOf = new Map<string, NoticeHoldReason>()

  async function deliver(sessionKey: string, ptyId: string, line: string): Promise<NoticeOutcome> {
    const address = armed.get(sessionKey)
    if (address === undefined || deps.ptyIdFor(sessionKey) !== ptyId) return 'gone'
    const screen = deps.screenOf(ptyId)
    const hold = (why: NoticeHoldReason): NoticeOutcome => {
      holdOf.set(address, why)
      return 'busy'
    }
    if (!screen) return hold('unreadable')
    const idle = (): boolean => deps.stateOf(address) === 'idle'

    /**
     * The composer now, or null once the terminal is not this session's any more. A barrier that timed
     * out leaves unparsed bytes behind, so the screen may be stale: that reads as unknown.
     */
    const look = async (): Promise<ComposerState | null> => {
      const stale = await screen.barrier()
      if (armed.get(sessionKey) !== address || deps.ptyIdFor(sessionKey) !== ptyId) return null
      return stale ? UNKNOWN : deps.composerOf(address, screen.snapshotNow())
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
      deps.write(ptyId, '\x15')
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
      // After an Enter, the hooks leaving idle mean it was taken, even if the screen lags behind.
      if (i > 0 && !idle()) return 'pasted'
      if (touched()) return 'stranded'
      if (!idle() || !holds(c, line)) return withdraw()
      deps.write(ptyId, '\r')
      // Only the hooks leaving idle prove the Enter was taken: a composer that changed may hold the
      // operator's key after the notice, or a late redraw.
      const after = await until((x) => !idle() || !holds(x, line), NOTICE_ENTER_MS)
      if (after === null) return 'gone'
      if (!idle()) return 'pasted'
      if (holds(after, line) && !touched()) continue // not taken yet: one more Enter
      // The composer changed and the hooks have not moved: wait for them, never Enter again.
      const late = await until(() => !idle(), NOTICE_TAKEN_MS)
      if (late === null) return 'gone'
      return idle() ? 'stranded' : 'pasted'
    }
    return withdraw()
  }

  return {
    arm: (sessionKey, address) => void armed.set(sessionKey, address),
    disarm: (sessionKey) => void armed.delete(sessionKey),
    deliver,
    lastHold: (address) => holdOf.get(address)
  }
}
