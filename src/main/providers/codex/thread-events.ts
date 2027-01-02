/**
 * One Codex thread's notifications, folded to the events Harnu knows (T545 F5, ADR-0028 §3). Pure:
 * one fold per session, no clock and no I/O of its own.
 *
 * The app-server tells every client about every thread it holds, so a notification that names another
 * thread (a subagent's) is not this session's and changes nothing here.
 *
 * A turn that fails says so twice, status first and reason after (`systemError`, then `error` and
 * `turn/completed`, measured on 0.180.0). The state waits for the reason, so what the operator is
 * told says why.
 */
import type {
  AdapterEvent,
  ProviderErrorKind,
  SessionRef,
  SessionState,
  TelemetryReading,
  UsageReading
} from '../../../shared/agent-adapter'
import type { CodexNotification } from './rpc-client'

export interface ThreadFold {
  /** What one notification means; nothing for another thread's. */
  fold(n: CodexNotification): AdapterEvent[]
  /** The `thread.status` of an answer: a client that joins a running thread hears no change of it. */
  status(status: unknown): AdapterEvent[]
  /**
   * The same, from the answer that joins the thread again after a lost connection. Turns may have
   * ended and begun meanwhile, so the last one has no count until {@link lastTurnIs} says otherwise.
   */
  rejoined(status: unknown): AdapterEvent[]
  /** After {@link rejoined}: the thread's last turn, as Codex lists it. */
  lastTurnIs(id: string | undefined): AdapterEvent[]
  /**
   * Whether a row of the session is open. While one is, the session waits for the operator, whatever
   * its own thread does: a subagent can ask while the thread that started it is idle.
   */
  asking(on: boolean): AdapterEvent[]
  /** The last turn of a thread that was joined late: the one that runs, or the one before the next. */
  joinedIn(turnId: string): void
  /** The id of the turn that runs now. */
  activeTurn(): string | undefined
  /** Nothing runs and nothing waits for the operator. */
  isIdle(): boolean
}

type Obj = Record<string, unknown>

const obj = (v: unknown): Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {}
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined

const ERROR_KINDS: ReadonlyMap<unknown, ProviderErrorKind> = new Map([
  ['usageLimitExceeded', 'rate_limit'],
  ['rateLimitExceeded', 'rate_limit'],
  ['serverOverloaded', 'overloaded'],
  ['unauthorized', 'auth'],
  ['apiKeySpendLimitExceeded', 'billing'],
  ['projectSpendLimitExceeded', 'billing'],
  ['organizationSpendLimitExceeded', 'billing'],
  ['gatewaySpendLimitExceeded', 'billing']
])

const errorKind = (turnError: unknown): ProviderErrorKind =>
  ERROR_KINDS.get(obj(turnError).codexErrorInfo) ?? 'unknown'

/** The states a turn runs in: the telemetry store counts from the change into one of them. */
const RUNNING: ReadonlyArray<SessionState | undefined> = ['working', 'needs-input']

const WAITING_FLAGS: readonly unknown[] = ['waitingOnApproval', 'waitingOnUserInput']

/** Null for a status this version does not know: the state stays what it was. */
function stateOf(status: Obj): SessionState | null {
  switch (status.type) {
    case 'active': {
      const flags = Array.isArray(status.activeFlags) ? status.activeFlags : []
      return flags.some((f) => WAITING_FLAGS.includes(f)) ? 'needs-input' : 'working'
    }
    case 'idle':
      return 'idle'
    case 'systemError':
      return 'failed'
    case 'notLoaded':
      return 'unknown'
    default:
      return null
  }
}

/** Whether a thread with this status waits for the operator. */
export const needsOperator = (status: unknown): boolean => stateOf(obj(status)) === 'needs-input'

/** The thread's whole count so far. Codex's `inputTokens` includes the cached ones. */
function sessionUsage(total: Obj): UsageReading {
  const fields = {
    inputTokens: num(total.inputTokens),
    outputTokens: num(total.outputTokens),
    reasoningTokens: num(total.reasoningOutputTokens),
    cacheReadTokens: num(total.cachedInputTokens),
    cacheWriteTokens: num(total.cacheWriteInputTokens)
  }
  return {
    scope: 'session',
    ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined))
  }
}

export function createThreadFold(o: {
  ref: SessionRef
  threadId: string
  now: () => number
  /** The thread has used tokens this session was not told of: no turn counts until it is. */
  usedBefore?: boolean
}): ThreadFold {
  /** The thread's own state, and the one that is told: they differ while a row is open. */
  let state: SessionState | undefined
  let shown: SessionState | undefined
  let asks = false
  let turn: string | undefined
  /**
   * The last turn this session heard begin, or the last one there was when it joined. One that Codex's
   * list names only after a lost connection is never it.
   */
  let heard: string | undefined
  /** A connection was lost, and nobody knows yet whether `heard` is still the last turn. */
  let checking = false
  /**
   * Whether the running total lacks tokens used while the connection was down. Codex does not send it
   * again when a client joins between turns: the next one it sends has them.
   */
  let behind: 'no' | 'maybe' | 'yes' = o.usedBefore ? 'yes' : 'no'
  /** The turn that is shown was heard to begin, on a total that was not behind. */
  let counted = true
  /** What the telemetry store was told last; a turn that begins sets it back to true. */
  let told = true
  /** A system error inside a turn, waiting for the reason that follows it. */
  let failing = false
  let usage: UsageReading | undefined

  const head = (): { ref: SessionRef; at: number } => ({ ref: o.ref, at: o.now() })

  /** Say whether the shown turn has a count, when that changed. */
  function count(): AdapterEvent[] {
    const turnTokensKnown = counted && !checking && behind === 'no'
    if (turnTokensKnown === told) return []
    told = turnTokensKnown
    return [{ ...head(), type: 'telemetry.updated', telemetry: { turnTokensKnown } }]
  }

  function move(next: SessionState | undefined): AdapterEvent[] {
    const show = asks ? 'needs-input' : next
    const begins = RUNNING.includes(next) && !RUNNING.includes(state)
    // The telemetry store counts a turn from here.
    const showsBegin = RUNNING.includes(show) && !RUNNING.includes(shown)
    const event: AdapterEvent[] =
      show === undefined || show === shown
        ? []
        : [{ ...head(), type: 'state.changed', state: show }]
    state = next
    shown = show
    if (showsBegin) told = true
    // A turn that begins under an open row, or a row that opens between turns: the store's count starts
    // somewhere else than the turn's.
    if (begins || showsBegin) counted = begins && showsBegin && behind === 'no'
    return begins || showsBegin ? [...event, ...count()] : event
  }

  function fail(kind: ProviderErrorKind): AdapterEvent[] {
    failing = false
    if (state === 'failed') return []
    return [{ ...head(), type: 'provider.error', kind }, ...move('failed')]
  }

  function status(raw: unknown): AdapterEvent[] {
    const next = stateOf(obj(raw))
    if (next === null) return []
    if (next === 'failed') {
      if (turn === undefined) return fail('unknown')
      failing = true
      return []
    }
    failing = false
    return move(next)
  }

  function onTokens(tokenUsage: Obj): AdapterEvent[] {
    const total = obj(tokenUsage.total)
    const sessionTokens = num(total.totalTokens)
    if (sessionTokens === undefined) return []
    usage = sessionUsage(total)
    const telemetry: TelemetryReading = { sessionTokens }
    const window = num(tokenUsage.modelContextWindow)
    if (window) {
      telemetry.contextWindowSize = window
      const used = num(obj(tokenUsage.last).totalTokens)
      if (used !== undefined) telemetry.contextPercent = Math.min(100, (used / window) * 100)
    }
    behind = 'no'
    return [{ ...head(), type: 'telemetry.updated', telemetry }, ...count()]
  }

  return {
    fold({ method, params }) {
      const p = obj(params)
      if (p.threadId !== o.threadId) return []
      switch (method) {
        case 'thread/status/changed':
          return status(p.status)
        case 'turn/started': {
          const id = obj(p.turn).id
          turn = typeof id === 'string' ? id : undefined
          heard = turn
          checking = false
          // Whether a turn went by before this one can no longer be asked.
          if (behind === 'maybe') behind = 'yes'
          return count()
        }
        case 'error':
          return failing && p.willRetry !== true ? fail(errorKind(p.error)) : []
        case 'turn/completed': {
          turn = undefined
          const ended = obj(p.turn)
          const failed = failing || ended.status === 'failed'
          return [
            ...(failed ? fail(errorKind(ended.error)) : []),
            { ...head(), type: 'turn.completed', ...(usage ? { usage } : {}) }
          ]
        }
        case 'thread/tokenUsage/updated':
          return onTokens(obj(p.tokenUsage))
        default:
          return []
      }
    },
    status,
    rejoined(raw) {
      // A turn that ran when the connection dropped went on unheard; with none, another may have run.
      if (turn !== undefined) behind = 'yes'
      else if (behind === 'no') behind = 'maybe'
      checking = true
      // The end of a turn, and the reason of a failure, went to nobody while the connection was down.
      if (obj(raw).type !== 'active') turn = undefined
      return [...status(raw), ...count()]
    },
    lastTurnIs(id) {
      if (!checking) return []
      checking = false
      const missed = id !== heard
      if (behind === 'maybe') behind = missed ? 'yes' : 'no'
      if (missed) {
        counted = false
        if (RUNNING.includes(state)) turn = id
      }
      return count()
    },
    asking(on) {
      asks = on
      return move(state)
    },
    joinedIn(turnId) {
      if (turn !== undefined) return
      // A turn heard since is newer than the answer.
      if (RUNNING.includes(state)) turn = heard = turnId
      else heard ??= turnId
    },
    activeTurn: () => turn,
    isIdle: () => shown === 'idle'
  }
}
