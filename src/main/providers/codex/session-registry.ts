/**
 * Which row runs which Codex thread (T545 F5). Two rules keep the Approval Inbox exact, since it
 * reads a session by its row and its thread: a row starts one session at a time, and a thread is open
 * in one row at a time.
 *
 * A restart closes a terminal and opens the session again at once, so a thread can still be held by a
 * row whose end the host has not told yet. The new row waits for it a moment, and always for its
 * server: two servers never run one thread.
 */
import type { CodexAsk } from './listing'
import type { CodexSession } from './session'

export interface Claim {
  readonly row: string
  /** Take the thread, or throw when another row keeps it. */
  thread(id: string): Promise<void>
  /**
   * The running session goes on with another thread, or false when another row holds it. The one it
   * leaves stays this row's too: its server still runs it.
   */
  move(id: string): boolean
  /**
   * End an earlier session of the same row that the host has not released. Not one that has left the
   * thread to resume (`resumeId`) for another: that terminal runs, and its row is the other thread's.
   */
  replaceEarlier(resumeId?: string): Promise<void>
}

interface Entry {
  row: string
  threadId?: string
  /** The threads it was on before. */
  left: Set<string>
  phase: 'starting' | 'live' | 'closing'
  session?: CodexSession
  ended: Promise<void>
  settleEnded: () => void
}

/** How long a new row waits for a running one to be let go of. */
const HANDOVER_MS = 2_000

const ALREADY_STARTING = 'This Codex session is already starting. Wait for it to open.'
const ALREADY_OPEN =
  'This Codex session is already open in Harnu. Close it there first, or continue in that one.'

export interface CodexSessionRegistry {
  /**
   * Run one launch of `row`: `open` gets the row's claim, and the session it returns is the row's until
   * it is released. Resolves with the thread's id. Throws at once when the row is starting already.
   */
  start(row: string, open: (claim: Claim) => Promise<CodexSession>): Promise<string>
  /** The running session a reference names. */
  find(ref: { harnuSessionId?: string; nativeId?: string }): CodexSession | undefined
  /** The server of any session that can be asked now. */
  ask(): CodexAsk | undefined
  /** Close the row's session. Resolves when its server is gone; nothing when it runs none. */
  release(ref: { harnuSessionId?: string; nativeId?: string }): Promise<void>
  releaseAll(): Promise<void>
}

export function createCodexSessionRegistry(
  opts: { handoverMs?: number } = {}
): CodexSessionRegistry {
  const handoverMs = opts.handoverMs ?? HANDOVER_MS
  /** More than one of a row only while a launch replaces an earlier session of it. */
  const entries = new Set<Entry>()
  /** Counts `releaseAll`, so a launch that had no session yet then opens none. */
  let generation = 0

  function add(row: string): Entry {
    let settleEnded = (): void => {}
    const ended = new Promise<void>((resolve) => (settleEnded = resolve))
    const entry: Entry = { row, left: new Set(), phase: 'starting', ended, settleEnded }
    entries.add(entry)
    return entry
  }

  function drop(entry: Entry): void {
    entries.delete(entry)
    entry.settleEnded()
  }

  async function end(entry: Entry): Promise<void> {
    if (entry.phase === 'closing') return entry.ended
    entry.phase = 'closing'
    try {
      await entry.session?.close()
    } finally {
      drop(entry)
    }
  }

  const heldByOther = (
    mine: Entry,
    id: string,
    counts: (e: Entry) => boolean = () => true
  ): Entry | undefined =>
    [...entries].find((e) => e !== mine && counts(e) && (e.threadId === id || e.left.has(id)))

  function moveThread(mine: Entry, id: string): boolean {
    // One that is being let go of runs the thread no more: Codex let this terminal in.
    if (heldByOther(mine, id, (e) => e.phase !== 'closing')) return false
    if (mine.threadId !== undefined) mine.left.add(mine.threadId)
    mine.left.delete(id)
    mine.threadId = id
    return true
  }

  async function takeThread(mine: Entry, id: string): Promise<void> {
    for (;;) {
      const other = heldByOther(mine, id)
      if (!other) {
        mine.threadId = id
        return
      }
      if (other.phase === 'starting') throw new Error(ALREADY_OPEN)
      if (other.phase === 'live') {
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          other.ended,
          new Promise((resolve) => (timer = setTimeout(resolve, handoverMs)))
        ])
        clearTimeout(timer)
        if ((other.phase as Entry['phase']) === 'live') throw new Error(ALREADY_OPEN)
      }
      await other.ended
    }
  }

  /**
   * The entry a reference names, by row first, then the one that runs the thread before one that is
   * being let go of. A starting one is its launch's own to end.
   */
  function named(ref: { harnuSessionId?: string; nativeId?: string }): Entry | undefined {
    const all = [...entries].filter((e) => e.phase !== 'starting')
    const byRow = all.find((e) => e.row === ref.harnuSessionId)
    if (byRow || ref.nativeId === undefined) return byRow
    const onThread = all.filter((e) => e.threadId === ref.nativeId)
    return onThread.find((e) => e.phase === 'live') ?? onThread[0]
  }

  return {
    async start(row, open) {
      if ([...entries].some((e) => e.row === row && e.phase === 'starting')) {
        throw new Error(ALREADY_STARTING)
      }
      const mine = add(row)
      const born = generation
      try {
        const session = await open({
          row,
          thread: (id) => takeThread(mine, id),
          move: (id) => moveThread(mine, id),
          async replaceEarlier(resumeId) {
            const movedOn = (e: Entry): boolean => resumeId !== undefined && e.left.has(resumeId)
            const earlier = [...entries].filter((e) => e !== mine && e.row === row && !movedOn(e))
            await Promise.all(earlier.map(end))
          }
        })
        mine.session = session
        if (born !== generation) void session.close()
        mine.threadId = await session.ready
        mine.phase = 'live'
        return mine.threadId
      } catch (err) {
        // The row and the thread stay taken until the server is gone; the caller does not wait for it.
        end(mine).catch(() => {})
        throw err
      }
    },
    find: (ref) => {
      const entry = named(ref)
      return entry?.phase === 'live' ? entry.session : undefined
    },
    ask: () => {
      for (const e of entries) {
        const ask = e.phase === 'closing' ? undefined : e.session?.ask
        if (ask) return ask
      }
      return undefined
    },
    async release(ref) {
      const entry = named(ref)
      if (entry) await end(entry)
    },
    async releaseAll() {
      generation++
      await Promise.all(
        // A starting one fails now, and its own launch ends it.
        [...entries].map((e) => (e.phase === 'starting' ? e.session?.close() : end(e)))
      )
    }
  }
}
