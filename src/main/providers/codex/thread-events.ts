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
   * The same, from the answer that joins the thread again after a lost connection. A turn may have
   * ended and another begun meanwhile, so the last one has no count until {@link lastTurnIs}.
   */
  rejoined(status: unknown): AdapterEvent[]
  /** After {@link rejoined}: the thread's last turn, as Codex lists it. */
  lastTurnIs(id: string | undefined): AdapterEvent[]
  /** The id of the turn that runs now. */
  activeTurn(): string | undefined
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
}): ThreadFold {
  let state: SessionState | undefined
  let turn: string | undefined
  /** The last turn this session heard begin. */
  let lastTurn: string | undefined
  /** A connection was lost, and nobody knows yet whether `lastTurn` is still the last. */
  let checking = false
  /** A system error inside a turn, waiting for the reason that follows it. */
  let failing = false
  let usage: UsageReading | undefined

  const head = (): { ref: SessionRef; at: number } => ({ ref: o.ref, at: o.now() })

  function move(next: SessionState): AdapterEvent[] {
    if (next === state) return []
    state = next
    return [{ ...head(), type: 'state.changed', state: next }]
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
    return [{ ...head(), type: 'telemetry.updated', telemetry }]
  }

  const counts = (turnTokensKnown: boolean): AdapterEvent => ({
    ...head(),
    type: 'telemetry.updated',
    telemetry: { turnTokensKnown }
  })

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
          lastTurn = turn
          checking = false
          return []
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
      // The end of a turn, and the reason of a failure, went to nobody while the connection was down.
      if (obj(raw).type !== 'active') turn = undefined
      checking = true
      // After the state: a turn that begins with it was not seen to begin.
      return [...status(raw), counts(false)]
    },
    lastTurnIs(id) {
      if (!checking) return []
      checking = false
      if (id === lastTurn) return [counts(true)]
      lastTurn = id
      if (state === 'working' || state === 'needs-input') turn = id
      return []
    },
    activeTurn: () => turn
  }
}
