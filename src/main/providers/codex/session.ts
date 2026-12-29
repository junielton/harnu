/**
 * One live Codex session (T545 F5): the server it runs on, Harnu's connection to it, and its thread.
 *
 * Nothing is told about a session until its terminal can open it, so a launch that fails at any step
 * leaves no event behind and lets go of all it took. What Codex says meanwhile is kept and folded
 * after the id. From then on every event names both ids, which is what binds two sessions started
 * together to their own rows.
 *
 * The connection may drop and come back: the client reconnects (`rpc-client.ts`) and the session joins
 * its thread again. When it cannot, or the server ends on its own, the session says so once and stays
 * silent until the host lets go of it.
 *
 * What Codex asks is the operator's to answer, in the terminal or from the Inbox
 * (`session-approvals.ts`). Nothing else here answers a request.
 */
import type {
  AdapterEvent,
  AdapterLogger,
  ApprovalAnswer,
  LaunchRequest,
  ServerPort
} from '../../../shared/agent-adapter'
import { CODEX_PROVIDER_ID } from './provider-id'
import {
  CodexRpcError,
  createCodexRpcClient,
  type CodexNotification,
  type CodexRpcClient,
  type CodexSocket
} from './rpc-client'
import { codexServerKey, codexServerSpec } from './server-spec'
import { createSessionApprovals } from './session-approvals'
import { createThreadFold, type ThreadFold } from './thread-events'
import { threadName, threadResumeParams, threadStartParams } from './thread-params'

export interface CodexSessionDeps {
  servers: ServerPort
  log: AdapterLogger
  emit(event: AdapterEvent): void
  /** Harnu's version, for Codex's own log of its clients. */
  clientVersion: string
  now?: () => number
  openSocket?: (socketPath: string) => CodexSocket
  requestTimeoutMs?: number
  reconnectDelaysMs?: readonly number[]
}

export interface CodexSessionOpen {
  bin: string
  socketPath: string
  req: LaunchRequest
  /** Resume this thread instead of starting one. */
  resumeId?: string
}

export interface CodexSession {
  /** Resolves with the thread's id once its terminal can open it; rejects with a reason to act on. */
  readonly ready: Promise<string>
  /** Stop the turn that runs; nothing when none does. */
  interrupt(): Promise<void>
  /** Send the operator's answer to a request, unless it is settled or gone. */
  answer(
    requestId: string,
    answer: ApprovalAnswer
  ): 'allowed' | 'denied' | 'expired' | 'already-settled'
  /**
   * Close the connection and let go of the server, also while the session starts (`ready` then
   * rejects). Resolves when the server is gone. A session that fails to start closes itself.
   */
  close(): Promise<void>
}

/** Connections in a row that may drop while the session joins its thread again. */
const MAX_REJOINS = 5

/** What Codex can say before a session's id is known; its server serves this one session. */
const MAX_HELD = 512

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err))

const closedEarly = (): Error => new Error('The session was closed while it started.')

/** Run one step; its failure says what did not work, in words for the operator. */
async function step<T>(sentence: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    throw new Error(`${sentence} (${reason(err)})`, { cause: err })
  }
}

interface ThreadAnswer {
  thread?: { id?: unknown; status?: unknown; parentThreadId?: unknown }
}

interface TurnsAnswer {
  data?: Array<{ id?: unknown }>
}

export function openCodexSession(
  deps: CodexSessionDeps,
  { bin, socketPath, req, resumeId }: CodexSessionOpen
): CodexSession {
  const now = deps.now ?? Date.now
  const row = req.harnuSessionId
  const key = codexServerKey(row)

  let threadId: string | undefined
  /** Set once the session is told; until then what Codex says is held. */
  let fold: ThreadFold | undefined
  let held: Array<() => void> = []
  /** The session said it is lost, or was let go: nothing more is told. */
  let silent = false
  let closing: Promise<void> | undefined
  let droppedRejoins = 0
  let acquired: Promise<unknown> = Promise.resolve()

  /** Now, or once the session is told. */
  const onceTold = (run: () => void): void => {
    if (fold) run()
    else if (held.length < MAX_HELD) held.push(run)
  }

  const tell = (events: AdapterEvent[]): void => {
    if (!silent) for (const e of events) deps.emit(e)
  }

  const client: CodexRpcClient = createCodexRpcClient({
    socketPath,
    ...(deps.openSocket ? { openSocket: deps.openSocket } : {}),
    ...(deps.requestTimeoutMs !== undefined ? { requestTimeoutMs: deps.requestTimeoutMs } : {}),
    ...(deps.reconnectDelaysMs ? { reconnectDelaysMs: deps.reconnectDelaysMs } : {}),
    log: deps.log,
    handshake: async (c) => {
      await c.request('initialize', {
        clientInfo: { name: 'harnu', title: 'Harnu', version: deps.clientVersion },
        capabilities: { experimentalApi: false }
      })
      c.notify('initialized')
    },
    onNotification: (n) => onceTold(() => heard(n)),
    onServerRequest: (r) => onceTold(() => void approvals.asked(r)),
    onLost: () => approvals.lost(),
    onState(change) {
      if (change === 'gave-up') lost()
      else if (change === 'reconnected') void rejoin()
    }
  })

  const approvals = createSessionApprovals({
    own: () => ({
      threadId: threadId as string,
      ref: { harnuSessionId: row, nativeId: threadId as string }
    }),
    cwd: req.cwd,
    async parentOf(id) {
      const { thread } = await client.request<ThreadAnswer>('thread/read', { threadId: id })
      const parent = thread?.parentThreadId
      return typeof parent === 'string' ? parent : null
    },
    respond: (request, result) => client.respond(request, result),
    emit: tell,
    asking: (on) => fold && tell(fold.asking(on)),
    now
  })

  function heard(n: CodexNotification): void {
    if (fold) tell(fold.fold(n))
    approvals.note(n)
  }

  const offExit = deps.servers.onExit((exit) => {
    if (exit.key === key && !exit.expected) lost()
  })

  /** Nobody can say what the thread does now. Before the session is told, the open itself fails. */
  function lost(): void {
    if (silent || !fold || threadId === undefined) return
    approvals.lost()
    const head = { ref: { harnuSessionId: row, nativeId: threadId }, at: now() }
    tell([
      { ...head, type: 'provider.error', kind: 'disconnected' },
      { ...head, type: 'state.changed', state: 'unknown' }
    ])
    silent = true
    client.close()
  }

  /** A new connection hears of a thread only after it resumes it. The settings stay the thread's own. */
  async function rejoin(): Promise<void> {
    if (silent || !fold) return
    try {
      const answer = await client.request<ThreadAnswer>('thread/resume', {
        threadId,
        excludeTurns: true
      })
      droppedRejoins = 0
      tell(fold.rejoined(answer?.thread?.status))
      void checkLastTurn(fold)
    } catch (err) {
      if (silent) return
      // Dropped again: the client is already reconnecting, and calls this once more or gives up.
      const dropped = err instanceof CodexRpcError && err.code === 'DISCONNECTED'
      if (dropped && ++droppedRejoins < MAX_REJOINS) return
      deps.log.warn(`[codex] could not join a thread again: ${reason(err)}`)
      lost()
    }
  }

  /** Whether a turn went by unseen: its tokens must not be added to the last one's. */
  async function checkLastTurn(of: ThreadFold): Promise<void> {
    try {
      const answer = await client.request<TurnsAnswer>('thread/turns/list', { threadId, limit: 1 })
      const id = answer?.data?.[0]?.id
      tell(of.lastTurnIs(typeof id === 'string' ? id : undefined))
    } catch (err) {
      // The session goes on; its last turn shows no count, and the next one does.
      if (!silent) deps.log.warn(`[codex] could not read a thread's last turn: ${reason(err)}`)
    }
  }

  function close(): Promise<void> {
    silent = true
    closing ??= (async () => {
      offExit()
      client.close()
      // Let go only of what was taken: a release that overtakes its acquire would leave the server.
      await acquired.catch(() => {})
      await deps.servers.release(key, row)
    })()
    return closing
  }

  async function openThread(): Promise<ThreadAnswer> {
    if (resumeId === undefined) {
      const sentence = 'Codex CLI could not start a session.'
      const answer = await step(sentence, () =>
        client.request<ThreadAnswer>('thread/start', threadStartParams(req))
      )
      const id = answer?.thread?.id
      if (typeof id !== 'string' || !id) throw new Error(`${sentence} (its answer has no id)`)
      threadId = id
      // A thread Harnu starts opens in the terminal only once it has a name (F1 S1).
      await step('Codex CLI could not name the new session, so its terminal cannot open it.', () =>
        client.request('thread/name/set', { threadId: id, name: threadName(req) })
      )
      return answer
    }
    const sentence = 'Codex CLI could not resume this session.'
    const answer = await step(sentence, () =>
      client.request<ThreadAnswer>(
        'thread/resume',
        threadResumeParams({ ...req, nativeId: resumeId })
      )
    )
    if (answer?.thread?.id !== resumeId) {
      throw new Error(`${sentence} (it answered with another session)`)
    }
    threadId = resumeId
    return answer
  }

  async function start(): Promise<string> {
    acquired = deps.servers.acquire(codexServerSpec({ bin, key, cwd: req.cwd, socketPath }), row)
    await step(
      'Codex CLI could not start its server. Run "codex app-server" in a terminal to see why.',
      () => acquired
    )
    await step('Codex CLI did not accept Harnu’s connection.', () => client.connect())
    const { thread } = await openThread()
    if (closing) throw closedEarly()

    const id = threadId as string
    const ref = { harnuSessionId: row, nativeId: id }
    const head = { ref, at: now() }
    const threadFold = createThreadFold({ ref, threadId: id, now })
    tell([
      { ...head, type: 'session.started', provider: CODEX_PROVIDER_ID, cwd: req.cwd },
      { ...head, type: 'identity.bound', harnuSessionId: row, nativeId: id },
      ...threadFold.status(thread?.status),
      // A new thread has used nothing yet: its first turn is counted from here. Codex itself tells the
      // count of a resumed one.
      ...(resumeId === undefined
        ? [{ ...head, type: 'telemetry.updated' as const, telemetry: { sessionTokens: 0 } }]
        : [])
    ])
    fold = threadFold
    for (const run of held.splice(0)) run()
    return id
  }

  const ready = start().catch((err: unknown) => {
    held = []
    const early = closing !== undefined
    // Not awaited: the operator reads the reason now, and stopping the server takes seconds.
    close().catch((e: unknown) => deps.log.warn(`[codex] a failed launch: ${reason(e)}`))
    throw early ? closedEarly() : err
  })

  return {
    ready,
    async interrupt() {
      const turnId = fold?.activeTurn()
      if (silent || turnId === undefined) return
      await client.request('turn/interrupt', { threadId, turnId })
    },
    answer: (requestId, answer) => (silent ? 'expired' : approvals.answer(requestId, answer)),
    close
  }
}
