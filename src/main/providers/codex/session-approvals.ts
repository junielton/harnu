/**
 * The open requests of one Codex session, and whose they are (T545 F5, ADR-0028 §3).
 *
 * Only {@link SessionApprovals.answer} sends anything, and only the operator's click calls it. A request
 * that is settled in the terminal, ended with its turn, lost with the connection or left behind goes
 * from the Inbox without an answer. One Harnu cannot place, or does not know, is the terminal's alone.
 *
 * A subagent asks under a thread id of its own, but its row belongs to the session that started it: a row
 * stands only for a session Harnu runs.
 */
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type {
  AdapterEvent,
  ApprovalAnswer,
  ApprovalResolvedBy,
  AskedAccess,
  SessionRef
} from '../../../shared/agent-adapter'
import { IN_ROOTS } from './access'
import { approvalAnswer, approvalEvent, createItemChanges } from './approvals'
import type {
  CodexAnswerSent,
  CodexNotification,
  CodexRequestRef,
  CodexServerRequest
} from './rpc-client'

export interface SessionApprovals {
  /** Every notification of the server, for whichever thread. */
  note(n: CodexNotification): void
  asked(r: CodexServerRequest): Promise<void>
  /** A request is open, or Harnu does not know yet whose it is: the session does not read as asking then. */
  pending(): boolean
  answer(
    requestId: string,
    answer: ApprovalAnswer
  ): 'allowed' | 'denied' | 'expired' | 'already-settled'
  /** The session no longer hears of its requests: their rows go, and no answer to them is sent. */
  drop(): void
  /** Forget the file changes too: the connection that told them is gone. */
  lost(): void
  /**
   * The session's own thread for that thread and for every one below it, else null. Asks Codex for a
   * link it was not told.
   */
  sessionThread(threadId: unknown): Promise<string | null>
  /** A thread that no other one started. */
  isRoot(threadId: string): void
  /** Whether it is known that another thread started this one. */
  isChild(threadId: string): boolean
}

export interface SessionApprovalsDeps {
  /** The session's thread now, and how its events name it. */
  own(): { threadId: string; ref: SessionRef }
  /** The folder the session was started in. */
  cwd: string
  /** The thread that started this one, or null. Rejects when Codex does not say. */
  parentOf(threadId: string): Promise<string | null>
  /** The workspace roots of the turn that runs in that thread, as Codex says them. */
  rootsOf(threadId: unknown): Promise<unknown>
  respond(request: CodexRequestRef, result: unknown): CodexAnswerSent
  emit(events: AdapterEvent[]): void
  /** Whether a row of the session is open. */
  asking(on: boolean): void
  now(): number
}

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {}

/**
 * A folder with its links resolved; as it is when there is nothing to resolve. One that is not absolute
 * says nothing: Harnu's own folder is not where Codex would look for it.
 */
const resolved = async (path: string): Promise<string> =>
  isAbsolute(path) ? realpath(path).catch(() => path) : path

/** Where a path leads that may not be there yet: the part that is there has its links resolved. */
async function leadsTo(path: string): Promise<string> {
  if (!isAbsolute(path)) return path
  const parent = dirname(path)
  const up = async (): Promise<string> => join(await leadsTo(parent), basename(path))
  return realpath(path).catch(() => (parent === path ? path : up()))
}

/** As {@link leadsTo}, or null when it is not certain, as at a link to something that is not there. */
async function surelyLeadsTo(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch (err) {
    const isThere = await lstat(path).then(
      () => true,
      () => false
    )
    if (isThere || (err as NodeJS.ErrnoException).code !== 'ENOENT') return null
    const parent = await surelyLeadsTo(dirname(path))
    return parent && join(parent, basename(path))
  }
}

/** Where a folder named by the workspace is, in each root; null when that is not certain. */
async function inRoots(subpath: string, roots: unknown): Promise<string[] | null> {
  // Codex reads `..` by the text and the disk by its links: after a link they are not the same.
  if (subpath.split(/[\\/]/).includes('..')) return null
  if (!Array.isArray(roots) || roots.length === 0) return null
  if (!roots.every((r): r is string => typeof r === 'string' && isAbsolute(r))) return null
  const paths = await Promise.all(roots.map((root) => surelyLeadsTo(resolve(root, subpath))))
  return paths.every((p) => p !== null) ? [...new Set(paths)] : null
}

/** The row must not say less than Codex gives: with one folder in doubt none of it is named. */
async function resolvedAccess(
  access: AskedAccess[],
  rootsNow: () => Promise<unknown>
): Promise<AskedAccess[] | 'unreadable'> {
  const shown = await Promise.all(
    access.map(async (a) => {
      if (a.kind === 'network') return [a]
      if (!a.path.startsWith(IN_ROOTS)) return [{ ...a, path: await leadsTo(a.path) }]
      const paths = await inRoots(a.path.slice(IN_ROOTS.length), await rootsNow())
      return paths && paths.map((path) => ({ ...a, path }))
    })
  )
  return shown.every((s) => s !== null) ? shown.flat() : 'unreadable'
}

interface Open {
  request: CodexServerRequest
  threadId: unknown
  turnId: unknown
  /** How its row was told. Absent until it is. */
  ref?: SessionRef
}

export function createSessionApprovals(deps: SessionApprovalsDeps): SessionApprovals {
  const items = createItemChanges()
  const open = new Map<string, Open>()
  /** Settled somewhere else than here: a late answer is told so. */
  const settled = new Set<string>()
  /** thread → the one that started it; null for one that no other did. The first link stands. */
  const parents = new Map<string, string | null>()
  const sessionCwd = resolved(deps.cwd)

  const tellAsking = (): void => deps.asking([...open.values()].some((o) => o.ref))

  function close(id: string, by: ApprovalResolvedBy): void {
    const ref = open.get(id)?.ref
    open.delete(id)
    if (!ref) return
    deps.emit([{ ref, at: deps.now(), type: 'approval.resolved', requestId: id, by }])
    tellAsking()
  }

  function closeWhere(
    match: (o: Open) => boolean,
    by: ApprovalResolvedBy,
    answered: boolean
  ): void {
    for (const [id, o] of [...open]) {
      if (!match(o)) continue
      if (answered) settled.add(id)
      close(id, by)
    }
  }

  function link(child: unknown, parent: unknown): void {
    if (typeof child !== 'string' || typeof parent !== 'string' || parents.has(child)) return
    parents.set(child, parent)
  }

  async function sessionThread(threadId: unknown): Promise<string | null> {
    const seen = new Set<string>()
    let at = threadId
    while (typeof at === 'string' && !seen.has(at)) {
      if (at === deps.own().threadId) return at
      seen.add(at)
      if (!parents.has(at)) {
        const asked = at
        const parent = await deps.parentOf(asked).catch(() => undefined)
        if (parent === undefined) return null
        if (!parents.has(asked)) parents.set(asked, parent)
      }
      at = parents.get(at)
    }
    return null
  }

  return {
    note(n) {
      items.note(n)
      const p = obj(n.params)
      const item = obj(p.item)
      if (item.type === 'collabAgentToolCall' && Array.isArray(item.receiverThreadIds)) {
        for (const child of item.receiverThreadIds) link(child, item.senderThreadId)
      } else if (item.type === 'subAgentActivity') {
        link(item.agentThreadId, p.threadId)
      }
      // Codex tells both when a turn is interrupted, in either order: the first one says why.
      if (n.method === 'serverRequest/resolved') {
        closeWhere((o) => o.request.id === p.requestId, 'provider-ui', true)
      } else if (n.method === 'turn/completed') {
        const turnId = obj(p.turn).id
        closeWhere((o) => o.threadId === p.threadId && o.turnId === turnId, 'cancelled', true)
      }
    },

    async asked(request) {
      const event = approvalEvent(request, items)
      if (!event) return
      const id = event.requestId
      const { threadId, turnId } = obj(request.params)
      // Codex asks again, under the same id, whoever joins the thread again.
      closeWhere((o) => o.request.id === request.id, 'cancelled', false)
      const mine: Open = { request, threadId, turnId }
      open.set(id, mine)
      const own = await sessionThread(threadId)
      const input = event.input === null ? null : { ...obj(event.input) }
      if (typeof input?.cwd === 'string') input.cwd = await resolved(input.cwd)
      const { access: asks } = event
      const access = Array.isArray(asks)
        ? await resolvedAccess(asks, () => deps.rootsOf(threadId))
        : asks
      const folder = await sessionCwd
      // Settled, lost or left meanwhile.
      if (open.get(id) !== mine) return
      if (own === null) {
        open.delete(id)
        return
      }
      mine.ref = deps.own().ref
      const more = access !== undefined ? { access } : {}
      deps.emit([{ ref: mine.ref, at: deps.now(), ...event, input, sessionCwd: folder, ...more }])
      tellAsking()
    },

    pending: () => open.size > 0,

    answer(requestId, answer) {
      const o = open.get(requestId)
      if (!o?.ref) return settled.has(requestId) ? 'already-settled' : 'expired'
      const sent = deps.respond(o.request, approvalAnswer(o.request, answer))
      open.delete(requestId)
      tellAsking()
      if (sent === 'stale') return 'expired'
      return answer === 'deny' ? 'denied' : 'allowed'
    },

    drop: () => closeWhere(() => true, 'cancelled', false),
    lost() {
      closeWhere(() => true, 'cancelled', false)
      items.clear()
    },
    sessionThread,
    isRoot: (threadId) => void parents.set(threadId, null),
    isChild: (threadId) => typeof parents.get(threadId) === 'string'
  }
}
