/**
 * Which thread a session's terminal shows (T545 F5). The operator can move it to another one without
 * Harnu: `/new`, `/clear`, `/fork`, `/resume`. The server tells no client "the terminal moved", so this
 * reads it from what it does tell, recorded on 0.180.0 (`evals/t545-codex/recheck.mjs`, R9):
 *
 * - A thread the operator starts comes as `thread/started` with the source `user`. The threads Codex
 *   starts for itself (a title, `/side`) are throwaway or say another source, and a subagent's comes
 *   with no `thread/started` at all.
 * - A thread the operator opens again comes as a snapshot of its goal, which every client that opens a
 *   thread causes: the terminal, and Harnu too when it joins one. A subagent opened in the terminal
 *   does the same, so the thread is read before it is believed.
 *
 * What happens while the connection is down is told to nobody later. The server has open only what this
 * session's terminal opened, so {@link ThreadFollow.missed} finds those by asking it. It does not say
 * which one the terminal shows.
 */
import { wasDropped, type CodexNotification } from './rpc-client'
import { madeAt } from './thread-id'

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {}

export interface OpenedThread {
  id: string
  /** `earlier`: it may have turns, and a count, that this session never heard of. */
  kind: 'new' | 'forked' | 'earlier'
  status: unknown
}

export interface ThreadFollow {
  note(n: CodexNotification): void
  /** Harnu joins this thread itself: the snapshot that causes is not the terminal's. */
  joining(threadId: string): void
  /** It did not: no snapshot comes. */
  notJoined(threadId: string): void
  /** The connection was lost, with every snapshot and answer under way. */
  lost(): void
  /**
   * Of the threads the server has open, the operator's that this session never heard of. `since`: when
   * the connection was lost. `unsaid`: those of which Codex did not say what they are. Rejects when the
   * connection is lost again. Each counts as heard of once it is claimed. `again`: claimed before, to
   * be told once more.
   */
  missed(
    open: readonly string[],
    since: number,
    again: ReadonlySet<string>
  ): Promise<{ threads: MissedThread[]; unsaid: string[] }>
  /** The session has dealt with this thread. False when the terminal was seen on it meanwhile. */
  claim(threadId: string): boolean
  /** It has not after all: the next look tells of it again. */
  unclaim(threadId: string): void
  /** Codex said once that it is a subagent's, which never changes. */
  isSubagent(threadId: string): boolean
}

export interface MissedThread extends OpenedThread {
  /** It has a turn, or had one before. */
  used: boolean
}

/** Only what the operator talks to: no subagent's thread, and none Codex throws away. */
const isOperators = (thread: Obj): boolean => !thread.parentThreadId && thread.ephemeral !== true

export function createThreadFollow(deps: {
  /** The thread the session is on. */
  current(): string
  /** `thread/read`. Rejects when Codex does not know it. */
  read(threadId: string): Promise<unknown>
  opened(thread: OpenedThread): void
}): ThreadFollow {
  /** What was heard, in order, and the last of it that said where the terminal is: an answer that comes
   *  late never undoes a later move, and a thread that is not the operator's undoes none. */
  let heard = 0
  let settled = 0
  /** thread → how many of Harnu's own joins still owe their snapshot. */
  const own = new Map<string, number>()
  /** Every thread the terminal was seen on, or that the session claimed. */
  const known = new Set<string>()
  /** Threads Codex made for itself and throws away: nothing is asked of them again. */
  const throwaway = new Set<string>()
  /** Read again after every lost connection, as one of them may wait for the operator by then. */
  const subagents = new Set<string>()

  function sort(id: string, thread: Obj): void {
    if (thread.parentThreadId) subagents.add(id)
    else if (thread.ephemeral === true) throwaway.add(id)
  }

  function tell(thread: OpenedThread): void {
    known.add(deps.current())
    known.add(thread.id)
    deps.opened(thread)
  }

  const owed = (threadId: string, by: 1 | -1): void =>
    void own.set(threadId, Math.max(0, (own.get(threadId) ?? 0) + by))

  async function look(threadId: string): Promise<void> {
    const mine = ++heard
    const thread = obj(await deps.read(threadId))
    if (mine <= settled || !isOperators(thread)) return
    settled = mine
    tell({ id: threadId, kind: 'earlier', status: thread.status })
  }

  async function missedOne(id: string, since: number): Promise<MissedThread | undefined> {
    const thread = obj(await deps.read(id))
    const isNew = (madeAt(id) ?? 0) >= since
    sort(id, thread)
    // Codex starts threads for itself too, and says so. One from before can have any source.
    if (!isOperators(thread) || (isNew && thread.threadSource !== 'user')) return undefined
    return {
      id,
      kind: thread.forkedFromId ? 'forked' : isNew ? 'new' : 'earlier',
      status: thread.status,
      used: obj(thread.status).type !== 'idle' || thread.preview !== ''
    }
  }

  return {
    note({ method, params }) {
      const p = obj(params)
      if (method === 'thread/started') {
        const thread = obj(p.thread)
        const { id, status } = thread
        if (typeof id !== 'string') return
        sort(id, thread)
        if (thread.threadSource !== 'user' || !isOperators(thread)) return
        settled = ++heard
        tell({ id, kind: thread.forkedFromId ? 'forked' : 'new', status })
        return
      }
      // A goal that changes while a turn works on it names that turn; a snapshot names none.
      const snapshot =
        method === 'thread/goal/cleared' ||
        (method === 'thread/goal/updated' && (p.turnId ?? null) === null)
      const { threadId } = p
      if (!snapshot || typeof threadId !== 'string') return
      if (own.get(threadId)) return owed(threadId, -1)
      if (threadId === deps.current()) settled = ++heard
      // Codex may not know it, or say nothing: the row stays where it is.
      else look(threadId).catch(() => {})
    },
    joining: (threadId) => owed(threadId, 1),
    notJoined: (threadId) => owed(threadId, -1),
    lost() {
      own.clear()
      settled = ++heard
    },
    async missed(open, since, again) {
      known.add(deps.current())
      const unsaid: string[] = []
      const found = await Promise.all(
        open
          .filter((id) => !throwaway.has(id) && (!known.has(id) || again.has(id)))
          .map((id) =>
            missedOne(id, since).catch((err: unknown) => {
              if (wasDropped(err)) throw err
              unsaid.push(id)
              return undefined
            })
          )
      )
      return { threads: found.filter((t) => t !== undefined), unsaid }
    },
    claim(threadId) {
      if (known.has(threadId)) return false
      known.add(threadId)
      return true
    },
    unclaim: (threadId) => void known.delete(threadId),
    isSubagent: (threadId) => subagents.has(threadId)
  }
}
