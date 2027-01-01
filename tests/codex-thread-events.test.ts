/** T545 F5: Codex's notifications of one thread, folded to the events Harnu knows. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createThreadFold } from '../src/main/providers/codex/thread-events'
import type { CodexNotification } from '../src/main/providers/codex/rpc-client'
import type { AdapterEvent } from '../src/shared/agent-adapter'

const THREAD = 'thr-1'
const REF = { harnuSessionId: 'row-1', nativeId: THREAD }

const newFold = (threadId = THREAD) =>
  createThreadFold({ ref: { ...REF, nativeId: threadId }, threadId, now: () => 1000 })

const status = (type: string, activeFlags?: string[], threadId = THREAD): CodexNotification => ({
  method: 'thread/status/changed',
  params: { threadId, status: { type, ...(activeFlags ? { activeFlags } : {}) } }
})
const turnStarted = (id = 'turn-1', threadId = THREAD): CodexNotification => ({
  method: 'turn/started',
  params: { threadId, turn: { id, status: 'inProgress' } }
})
const turnCompleted = (
  turnStatus = 'completed',
  codexErrorInfo?: unknown,
  threadId = THREAD
): CodexNotification => ({
  method: 'turn/completed',
  params: {
    threadId,
    turn: {
      id: 'turn-1',
      status: turnStatus,
      error: codexErrorInfo === undefined ? null : { message: 'm', codexErrorInfo }
    }
  }
})
const errorNote = (codexErrorInfo: unknown, willRetry: boolean): CodexNotification => ({
  method: 'error',
  params: {
    threadId: THREAD,
    turnId: 'turn-1',
    willRetry,
    error: { message: 'm', codexErrorInfo }
  }
})
const tokens = (
  total: Record<string, number>,
  last: Record<string, number>,
  modelContextWindow?: number | null
): CodexNotification => ({
  method: 'thread/tokenUsage/updated',
  params: { threadId: THREAD, turnId: 'turn-1', tokenUsage: { total, last, modelContextWindow } }
})

/** Events without the envelope, for reading. */
const brief = (events: AdapterEvent[]): string[] =>
  events.map((e) =>
    e.type === 'state.changed' ? e.state : e.type === 'provider.error' ? `error:${e.kind}` : e.type
  )
const states = (events: AdapterEvent[]): string[] =>
  events.flatMap((e) => (e.type === 'state.changed' ? [e.state] : []))

/** What the server sent in a recorded run. */
function transcript(name: string): CodexNotification[] {
  const file = join(__dirname, `../evals/t545-codex/results/0.180.0/transcripts/${name}.jsonl`)
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { dir: string; msg: CodexNotification & { id?: number } })
    .filter((l) => l.dir === 'in' && l.msg.method !== undefined && l.msg.id === undefined)
    .map((l) => l.msg)
}
const threadOf = (notes: CodexNotification[]): string =>
  (
    notes.find((n) => n.method === 'turn/started')!.params as {
      threadId: string
    }
  ).threadId

describe('state', () => {
  it.each([
    ['active', [], 'working'],
    ['active', ['waitingOnApproval'], 'needs-input'],
    ['active', ['waitingOnUserInput'], 'needs-input'],
    ['idle', undefined, 'idle'],
    ['notLoaded', undefined, 'unknown']
  ])('%s %j is %s', (type, flags, state) => {
    expect(newFold().fold(status(type, flags))).toEqual([
      { ref: REF, at: 1000, type: 'state.changed', state }
    ])
  })

  it('a state is told once, however often Codex says it', () => {
    const f = newFold()
    expect(states(f.fold(status('active', [])))).toEqual(['working'])
    expect(f.fold(status('active', []))).toEqual([])
    expect(f.fold(turnStarted())).toEqual([])
    expect(f.fold(status('active', ['someFlagOfTomorrow']))).toEqual([])
  })

  it('a status of tomorrow changes nothing', () => {
    expect(newFold().fold(status('hibernating'))).toEqual([])
    expect(newFold().fold({ method: 'thread/status/changed', params: null })).toEqual([])
  })

  it('the recorded S3 run: each turn goes working, needs-input, working, idle', () => {
    const notes = transcript('s3-harnu')
    const turns = notes.filter((n) => n.method === 'turn/started').length
    const f = newFold(threadOf(notes))
    const seen = states(notes.flatMap((n) => f.fold(n)))
    expect(turns).toBeGreaterThan(0)
    expect(seen).toEqual(
      Array.from({ length: turns }, () => ['working', 'needs-input', 'working', 'idle']).flat()
    )
  })

  it('the status an answer carries goes through the same fold', () => {
    const f = newFold()
    expect(states(f.status({ type: 'active', activeFlags: ['waitingOnApproval'] }))).toEqual([
      'needs-input'
    ])
    expect(f.fold(status('active', ['waitingOnApproval']))).toEqual([])
    expect(f.status(undefined)).toEqual([])
  })

  it('another thread, a subagent’s, changes nothing', () => {
    const f = newFold()
    f.fold(status('idle'))
    for (const n of [
      status('active', [], 'child'),
      turnStarted('turn-9', 'child'),
      turnCompleted('failed', 'other', 'child')
    ]) {
      expect(f.fold(n)).toEqual([])
    }
    expect(f.activeTurn()).toBeUndefined()
  })
})

describe('a failed turn', () => {
  /** As recorded on 0.180.0: the status comes before the reason. */
  const failWith = (info: unknown): string[] => {
    const f = newFold()
    return brief(
      [
        status('active', []),
        turnStarted(),
        status('systemError'),
        errorNote(info, false),
        turnCompleted('failed', info)
      ].flatMap((n) => f.fold(n))
    )
  }

  it.each([
    ['usageLimitExceeded', 'rate_limit'],
    ['rateLimitExceeded', 'rate_limit'],
    ['serverOverloaded', 'overloaded'],
    ['unauthorized', 'auth'],
    ['apiKeySpendLimitExceeded', 'billing'],
    ['projectSpendLimitExceeded', 'billing'],
    ['organizationSpendLimitExceeded', 'billing'],
    ['gatewaySpendLimitExceeded', 'billing'],
    ['contextWindowExceeded', 'unknown'],
    ['toString', 'unknown'],
    [{ httpConnectionFailed: { httpStatusCode: 502 } }, 'unknown'],
    [null, 'unknown']
  ])('%j is told once, with its reason: %s', (info, kind) => {
    expect(failWith(info)).toEqual(['working', `error:${kind}`, 'failed', 'turn.completed'])
  })

  it('without an `error` note the turn’s own end carries the reason', () => {
    const f = newFold()
    f.fold(status('active', []))
    f.fold(turnStarted())
    f.fold(status('systemError'))
    expect(brief(f.fold(turnCompleted('failed', 'serverOverloaded')))).toEqual([
      'error:overloaded',
      'failed',
      'turn.completed'
    ])
  })

  it('a turn that fails without a system error is failed too', () => {
    const f = newFold()
    f.fold(status('active', []))
    f.fold(turnStarted())
    f.fold(status('idle'))
    expect(brief(f.fold(turnCompleted('failed', 'other')))).toEqual([
      'error:unknown',
      'failed',
      'turn.completed'
    ])
  })

  it('a system error outside a turn is failed at once', () => {
    const f = newFold()
    expect(brief(f.fold(status('systemError')))).toEqual(['error:unknown', 'failed'])
    expect(f.fold(status('systemError'))).toEqual([])
  })

  it('an error Codex retries is not a failure', () => {
    const f = newFold()
    f.fold(status('active', []))
    f.fold(turnStarted())
    expect(f.fold(errorNote('serverOverloaded', true))).toEqual([])
  })

  it('the next turn starts clean', () => {
    const f = newFold()
    f.fold(status('systemError'))
    expect(brief(f.fold(status('active', [])))).toEqual(['working'])
    f.fold(turnStarted())
    f.fold(status('idle'))
    expect(brief(f.fold(turnCompleted()))).toEqual(['turn.completed'])
  })

  it('a stopped turn is not a failed one', () => {
    const f = newFold()
    f.fold(status('active', []))
    f.fold(turnStarted())
    expect(brief(f.fold(status('idle')))).toEqual(['idle'])
    expect(brief(f.fold(turnCompleted('interrupted')))).toEqual(['turn.completed'])
  })
})

describe('the active turn', () => {
  it('is known from its start to its end', () => {
    const f = newFold()
    expect(f.activeTurn()).toBeUndefined()
    f.fold(turnStarted('turn-7'))
    expect(f.activeTurn()).toBe('turn-7')
    f.fold(turnCompleted())
    expect(f.activeTurn()).toBeUndefined()
  })
})

describe('the last turn of a thread joined between two turns', () => {
  /** Whether a turn begun now would count, after a lost connection that hid `last` or nothing. */
  const countsAfterLoss = (f: ReturnType<typeof newFold>, last: string): boolean => {
    f.rejoined({ type: 'idle' })
    f.lastTurnIs(last)
    return !f
      .fold(status('active'))
      .some((e) => e.type === 'telemetry.updated' && e.telemetry.turnTokensKnown === false)
  }
  const joined = (last: string): ReturnType<typeof newFold> => {
    const f = newFold()
    f.status({ type: 'idle' })
    f.joinedIn(last)
    return f
  }

  it('is known after a lost connection, and is not taken for the one that runs', () => {
    expect(joined('old').activeTurn()).toBeUndefined()
    expect(countsAfterLoss(joined('old'), 'old')).toBe(true)
    expect(countsAfterLoss(joined('old'), 'unseen')).toBe(false)
  })

  it('is the one heard, when one was over before Codex answered', () => {
    const f = newFold()
    f.status({ type: 'idle' })
    f.fold(turnStarted('turn-1'))
    f.fold(turnCompleted())
    f.joinedIn('old')
    expect(countsAfterLoss(f, 'turn-1')).toBe(true)
  })
})

describe('tokens', () => {
  const total = {
    totalTokens: 3330,
    inputTokens: 3150,
    cachedInputTokens: 20,
    cacheWriteInputTokens: 5,
    outputTokens: 180,
    reasoningOutputTokens: 7
  }
  const last = { totalTokens: 1000, inputTokens: 900, outputTokens: 100 }

  it('an update carries the thread’s total and how full the context is', () => {
    expect(newFold().fold(tokens(total, last, 200_000))).toEqual([
      {
        ref: REF,
        at: 1000,
        type: 'telemetry.updated',
        telemetry: { sessionTokens: 3330, contextWindowSize: 200_000, contextPercent: 0.5 }
      }
    ])
  })

  it.each([[null], [undefined], [0]])('with window %j there is no percentage', (window) => {
    expect(newFold().fold(tokens(total, last, window))).toMatchObject([
      { telemetry: { sessionTokens: 3330 } }
    ])
    const [ev] = newFold().fold(tokens(total, last, window))
    expect(ev.type === 'telemetry.updated' && Object.keys(ev.telemetry)).toEqual(['sessionTokens'])
  })

  it('the end of a turn carries the thread’s total, never the last response’s', () => {
    const f = newFold()
    f.fold(turnStarted())
    f.fold(tokens(total, last, 200_000))
    expect(f.fold(turnCompleted())).toEqual([
      {
        ref: REF,
        at: 1000,
        type: 'turn.completed',
        usage: {
          scope: 'session',
          inputTokens: 3150,
          outputTokens: 180,
          reasoningTokens: 7,
          cacheReadTokens: 20,
          cacheWriteTokens: 5
        }
      }
    ])
  })

  it('a turn whose tokens were never told has no usage', () => {
    expect(newFold().fold(turnCompleted())).toEqual([
      { ref: REF, at: 1000, type: 'turn.completed' }
    ])
  })

  it('a reading without numbers is no reading', () => {
    const f = newFold()
    expect(f.fold({ method: 'thread/tokenUsage/updated', params: { threadId: THREAD } })).toEqual(
      []
    )
    expect(f.fold(tokens({ totalTokens: Number.NaN }, {}, 10))).toEqual([])
  })

  it('the recorded S7 run ends on the thread’s total', () => {
    const notes = transcript('s7-harnu')
    const f = newFold(threadOf(notes))
    const ends = notes.flatMap((n) => f.fold(n)).filter((e) => e.type === 'turn.completed')
    expect(ends.map((e) => e.type === 'turn.completed' && e.usage?.inputTokens)).toEqual([
      1049, 3150
    ])
  })
})
