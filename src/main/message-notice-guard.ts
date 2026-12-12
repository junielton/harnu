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
 * run again before each Enter. If Enter cannot go out, the notice is cleared (Ctrl+U) only when the
 * composer holds exactly the notice, so the operator's text is never erased; otherwise the answer is
 * `stranded`: the notice may still be at the prompt, and the sender is told so.
 *
 * Every wait is bounded: 2.5 s for the paste to show, 0.6 s per Enter (two at most), 1 s for a clear.
 */
import type { ComposerState, ScreenSnapshot, SessionState } from '../shared/agent-adapter'

/** A screen Harnu can read: `barrier` waits until the bytes fed so far are parsed. */
export interface NoticeScreen {
  barrier(): Promise<unknown>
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
  write(ptyId: string, data: string): void
  sleep(ms: number): Promise<void>
  now(): number
}

/**
 * `pasted`: the notice was submitted. `busy`: nothing of it is left at the prompt (never written, or
 * written and cleared); the message stays queued. `gone`: not that session's terminal any more.
 * `stranded`: it was typed and could not be submitted or safely cleared; it may still be at the prompt.
 */
export type NoticeOutcome = 'pasted' | 'busy' | 'gone' | 'stranded'

export interface NoticeGuard {
  /** A notice for `sessionKey` (a session at `address`) is about to be delivered. */
  arm(sessionKey: string, address: string): void
  disarm(sessionKey: string): void
  deliver(sessionKey: string, ptyId: string, line: string): Promise<NoticeOutcome>
}

export const NOTICE_SHOW_MS = 2500
export const NOTICE_ENTER_MS = 600
export const NOTICE_ENTERS = 2
export const NOTICE_CLEAR_MS = 1000
const POLL_MS = 50
/** The start of every notice: text holding it may be ours. */
const NOTICE_MARK = '[harnu-message]'

const squash = (s: string): string => s.replace(/\s+/g, '')

function holds(c: ComposerState, line: string): boolean {
  return c.kind === 'text' && squash(c.text) === squash(line)
}

export function createNoticeGuard(deps: NoticeGuardDeps): NoticeGuard {
  const armed = new Map<string, string>()

  async function deliver(sessionKey: string, ptyId: string, line: string): Promise<NoticeOutcome> {
    const address = armed.get(sessionKey)
    if (address === undefined || deps.ptyIdFor(sessionKey) !== ptyId) return 'gone'
    const screen = deps.screenOf(ptyId)
    if (!screen) return 'busy'

    /** The composer now, or null once the terminal is not this session's any more. */
    const look = async (): Promise<ComposerState | null> => {
      await screen.barrier()
      if (armed.get(sessionKey) !== address || deps.ptyIdFor(sessionKey) !== ptyId) return null
      return deps.composerOf(address, screen.snapshotNow())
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
    /** Enter could not go out: leave nothing of the notice behind, or say it may be there. */
    const withdraw = async (): Promise<NoticeOutcome> => {
      const c = await look()
      if (c === null) return 'gone'
      if (c.kind === 'empty') return 'busy'
      if (c.kind === 'text' && !c.text.includes(NOTICE_MARK)) return 'busy'
      if (!holds(c, line)) return 'stranded'
      deps.write(ptyId, '\x15')
      const after = await until((x) => !holds(x, line), NOTICE_CLEAR_MS)
      if (after === null) return 'gone'
      return holds(after, line) ? 'stranded' : 'busy'
    }

    // One tick: the barrier settles, then the screen and the hooks are read and the paste written with
    // no event in between.
    const first = await look()
    if (first === null) return 'gone'
    if (deps.stateOf(address) !== 'idle' || first.kind !== 'empty') return 'busy'
    deps.write(ptyId, `\x1b[200~${line}\x1b[201~`)

    const shown = await until((c) => holds(c, line), NOTICE_SHOW_MS)
    if (shown === null) return 'gone'
    if (!holds(shown, line)) return withdraw()
    for (let i = 0; i < NOTICE_ENTERS; i++) {
      // The same tick rule before each Enter: the hooks still say idle, the composer holds only the
      // notice (the operator has not typed into it, no picker or dialog took the screen).
      const c = await look()
      if (c === null) return 'gone'
      // After an Enter, the hooks leaving idle mean it was taken (the composer held only the notice,
      // so nothing else could start a turn), even if the screen has not caught up yet.
      if (i > 0 && deps.stateOf(address) !== 'idle') return 'pasted'
      if (deps.stateOf(address) !== 'idle' || !holds(c, line)) return withdraw()
      deps.write(ptyId, '\r')
      const after = await until((x) => !holds(x, line), NOTICE_ENTER_MS)
      if (after === null) return 'gone'
      if (!holds(after, line)) return 'pasted'
    }
    return withdraw()
  }

  return {
    arm: (sessionKey, address) => void armed.set(sessionKey, address),
    disarm: (sessionKey) => void armed.delete(sessionKey),
    deliver
  }
}
