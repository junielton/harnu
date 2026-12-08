import { describe, it, expect } from 'vitest'
import {
  classifyFailure,
  FAILURE_STREAK_LIMIT,
  nextFailureStep,
  normalizePause,
  parseResetAt,
  pauseGate,
  schedulerNoticeKey,
  TRANSIENT_NOTICE_AFTER_MS,
  transientDelayMs,
  type FailureInput
} from '../src/main/scheduler-failure-core'
import { dueWorkers, newWorker, type Worker } from '../src/main/scheduler-core'

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0)
const MIN = 60_000

/** What `claude -p --output-format json` printed for an error, as one line. */
function cliError(result: string, extra: Record<string, unknown> = {}): FailureInput {
  return {
    status: 'error',
    result,
    terminalReason: '',
    output: JSON.stringify({ type: 'result', is_error: true, result, ...extra })
  }
}

/** A tick whose output never parsed, as the shell stores it. */
function raw(output: string): FailureInput {
  return { status: 'error', result: output, terminalReason: 'unparseable', output }
}

describe('classifyFailure — recorded samples', () => {
  describe('transient', () => {
    const samples: Array<[string, FailureInput]> = [
      ['claude with no network', cliError('API Error: Connection error.')],
      ['a DNS failure', raw('Error: getaddrinfo ENOTFOUND api.anthropic.com')],
      ['a refused connection', raw('connect ECONNREFUSED 127.0.0.1:443')],
      ['fetch failed', raw('TypeError: fetch failed')],
      [
        'gh with no network',
        raw('error connecting to api.github.com\ncheck your internet connection')
      ],
      ['GitHub 502', raw('HTTP 502: Bad Gateway (https://api.github.com/graphql)')],
      ['GitHub 503', raw('gh: 503 Service Unavailable')],
      [
        'the API overloaded',
        cliError(
          'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'
        )
      ],
      ['the API 500', cliError('API Error: 500 {"type":"error","error":{"type":"api_error"}}')],
      [
        'a 429 rate limit',
        cliError('API Error: 429 {"type":"error","error":{"type":"rate_limit_error"}}')
      ],
      ['the usage limit', cliError("You've hit your limit · resets 5pm (Europe/Lisbon)")],
      ['the old usage limit', cliError('Claude AI usage limit reached|1796565600')]
    ]
    for (const [name, input] of samples) {
      it(name, () => {
        expect(classifyFailure(input, NOW).kind).toBe('transient')
      })
    }
  })

  describe('sign-in', () => {
    it('claude signed out', () => {
      expect(classifyFailure(cliError('Not logged in · Please run /login'), NOW)).toEqual({
        kind: 'sign-in',
        service: 'claude'
      })
    })
    it('an invalid API key', () => {
      expect(classifyFailure(cliError('Invalid API key · Please run /login'), NOW)).toMatchObject({
        service: 'claude'
      })
    })
    it('an expired OAuth token', () => {
      expect(
        classifyFailure(
          cliError(
            'API Error: 401 {"error":{"type":"authentication_error","message":"OAuth token has expired."}}'
          ),
          NOW
        )
      ).toMatchObject({ kind: 'sign-in', service: 'claude' })
    })
    it('gh signed out', () => {
      expect(
        classifyFailure(
          raw('You are not logged into any GitHub hosts. To log in, run: gh auth login'),
          NOW
        )
      ).toEqual({ kind: 'sign-in', service: 'gh' })
    })
    it('gh with a revoked token', () => {
      expect(
        classifyFailure(raw('HTTP 401: Bad credentials (https://api.github.com/user)'), NOW)
      ).toEqual({
        kind: 'sign-in',
        service: 'gh'
      })
    })
  })

  describe('real', () => {
    it('a timeout is always real, even with a network error in its output', () => {
      expect(
        classifyFailure(
          { status: 'timeout', result: 'API Error: Connection error.', output: 'ECONNRESET' },
          NOW
        ).kind
      ).toBe('real')
    })
    it('the CLI not found', () => {
      expect(classifyFailure(raw('command not found: claude'), NOW).kind).toBe('real')
    })
    it('a run that ended with an error of its own', () => {
      expect(classifyFailure(cliError('The build failed: 3 tests are red.'), NOW).kind).toBe('real')
    })
  })

  describe('near misses: real, not transient or sign-in', () => {
    const near: Array<[string, FailureInput]> = [
      [
        'the word "login" in a run about a login page',
        cliError('The login page test failed after the refactor.')
      ],
      ['"network" in prose', cliError('The network tab shows a broken bundle.')],
      [
        'a 4xx that is not 401 or 429',
        cliError('API Error: 400 {"type":"error","error":{"type":"invalid_request_error"}}')
      ],
      [
        'an HTTP 404 from GitHub',
        raw('HTTP 404: Not Found (https://api.github.com/repos/org/repo/pulls/9)')
      ],
      [
        'the max-turns limit',
        cliError('Reached max turns (limit reached)', { subtype: 'error_max_turns' })
      ],
      [
        'a connection error that is not the API one',
        cliError('Database connection errored during the migration.')
      ],
      [
        'a "rate limit" feature being built',
        cliError('Could not finish the rate limiter: type error in limiter.ts')
      ],
      ['"auth" in prose', cliError('The auth middleware threw on the third request.')]
    ]
    for (const [name, input] of near) {
      it(name, () => {
        expect(classifyFailure(input, NOW).kind).toBe('real')
      })
    }
  })

  it('ok, stopped and skipped are not failures', () => {
    expect(
      classifyFailure({ status: 'ok', result: 'API Error: Connection error.' }, NOW).kind
    ).toBe('ok')
    expect(classifyFailure({ status: 'stopped', result: '' }, NOW).kind).toBe('inert')
    expect(classifyFailure({ status: 'skipped', result: '' }, NOW).kind).toBe('inert')
  })
})

describe('parseResetAt', () => {
  it('reads an epoch in seconds', () => {
    expect(parseResetAt('Claude AI usage limit reached|1796565600', NOW)).toBe(1796565600_000)
  })
  it('ignores an epoch already past', () => {
    expect(parseResetAt('Claude AI usage limit reached|1600000000', NOW)).toBeUndefined()
  })
  it('reads a wall-clock time at its next occurrence', () => {
    const now = new Date(2026, 11, 6, 10, 0, 0).getTime()
    expect(parseResetAt('hit your limit · resets 5pm', now)).toBe(
      new Date(2026, 11, 6, 17, 0, 0).getTime()
    )
    expect(parseResetAt('resets 3:30am (Europe/Lisbon)', now)).toBe(
      new Date(2026, 11, 7, 3, 30, 0).getTime()
    )
    expect(parseResetAt('resets 12am', now)).toBe(new Date(2026, 11, 7, 0, 0, 0).getTime())
  })
  it('near miss: no time given, or a nonsense hour', () => {
    expect(parseResetAt('usage limit reached', NOW)).toBeUndefined()
    expect(parseResetAt('resets 13pm', NOW)).toBeUndefined()
  })
  it('a usage limit with a reset time retries at that time', () => {
    const cls = classifyFailure(cliError('Claude AI usage limit reached|1796565600'), NOW)
    expect(cls).toEqual({ kind: 'transient', resetAt: 1796565600_000 })
    const step = nextFailureStep({ streak: 0 }, cls, NOW)
    expect(step.paused?.retryAt).toBe(1796565600_000)
  })
})

describe('the back-off', () => {
  it('is 1, 5, 15 then 60 minutes, and stays at 60', () => {
    expect([1, 2, 3, 4, 5, 9].map((a) => transientDelayMs(a) / MIN)).toEqual([1, 5, 15, 60, 60, 60])
  })
  it('near miss: attempt 0 or below reads as the first', () => {
    expect(transientDelayMs(0)).toBe(MIN)
  })
})

describe('nextFailureStep', () => {
  it('a success clears the streak and any pause', () => {
    expect(
      nextFailureStep({ streak: 2, paused: { why: 'failures', since: 1 } }, { kind: 'ok' }, NOW)
    ).toEqual({ streak: 0 })
  })

  it('stop and skip change nothing', () => {
    const state = {
      streak: 2,
      paused: { why: 'transient' as const, since: 1, retryAt: 5, attempts: 2 }
    }
    expect(nextFailureStep(state, { kind: 'inert' }, NOW)).toEqual(state)
  })

  it('transient failures never count, and walk the back-off', () => {
    let state = nextFailureStep({ streak: 1 }, { kind: 'transient' }, NOW)
    expect(state).toEqual({
      streak: 1,
      paused: { why: 'transient', since: NOW, retryAt: NOW + MIN, attempts: 1 }
    })
    state = nextFailureStep(state, { kind: 'transient' }, NOW + MIN)
    expect(state.paused).toEqual({
      why: 'transient',
      since: NOW,
      retryAt: NOW + 6 * MIN,
      attempts: 2
    })
    expect(state.streak).toBe(1)
    expect(state.notice).toBeUndefined()
  })

  it('after 24 hours of transient failures, the step owes a notice', () => {
    const state = {
      streak: 0,
      paused: { why: 'transient' as const, since: NOW, retryAt: NOW, attempts: 30 }
    }
    expect(
      nextFailureStep(state, { kind: 'transient' }, NOW + TRANSIENT_NOTICE_AFTER_MS - 1).notice
    ).toBeUndefined()
    expect(
      nextFailureStep(state, { kind: 'transient' }, NOW + TRANSIENT_NOTICE_AFTER_MS).notice
    ).toBe('transient-long')
  })

  it('a sign-in pauses at once with a notice; the same sign-in again owes none', () => {
    const first = nextFailureStep({ streak: 1 }, { kind: 'sign-in', service: 'gh' }, NOW)
    expect(first).toEqual({
      streak: 1,
      paused: { why: 'sign-in', since: NOW, service: 'gh' },
      notice: 'paused-sign-in'
    })
    const again = nextFailureStep(first, { kind: 'sign-in', service: 'gh' }, NOW + MIN)
    expect(again.notice).toBeUndefined()
    expect(again.paused?.since).toBe(NOW)
  })

  it('real failures count, and the third pauses (never disables)', () => {
    expect(nextFailureStep({ streak: 0 }, { kind: 'real' }, NOW)).toEqual({ streak: 1 })
    const third = nextFailureStep({ streak: FAILURE_STREAK_LIMIT - 1 }, { kind: 'real' }, NOW)
    expect(third).toEqual({
      streak: 3,
      paused: { why: 'failures', since: NOW },
      notice: 'paused-failures'
    })
    expect(nextFailureStep(third, { kind: 'real' }, NOW + MIN).notice).toBeUndefined()
  })

  it('a real failure below the limit lifts a transient pause', () => {
    const state = {
      streak: 0,
      paused: { why: 'transient' as const, since: NOW, retryAt: NOW, attempts: 3 }
    }
    expect(nextFailureStep(state, { kind: 'real' }, NOW)).toEqual({ streak: 1 })
  })

  it('a failures pause survives a transient or sign-in failure: only success or Try again lifts it', () => {
    const state = { streak: 3, paused: { why: 'failures' as const, since: NOW } }
    expect(nextFailureStep(state, { kind: 'transient' }, NOW + MIN)).toEqual(state)
    expect(nextFailureStep(state, { kind: 'sign-in', service: 'claude' }, NOW + MIN)).toEqual(state)
  })
})

describe('pauseGate and dueWorkers', () => {
  function armed(over: Partial<Worker> = {}): Worker {
    return {
      ...newWorker('w'),
      enabled: true,
      prompt: 'x',
      folder: '/r',
      everyMinutes: 30,
      ...over
    }
  }

  it('a sign-in or failures pause blocks the worker even when its cadence is due', () => {
    expect(dueWorkers([armed({ paused: { why: 'sign-in', since: 0 } })], {}, [], NOW)).toEqual([])
    expect(dueWorkers([armed({ paused: { why: 'failures', since: 0 } })], {}, [], NOW)).toEqual([])
  })

  it('a transient retry runs at retryAt, before its cadence (AC-1: within its next back-off)', () => {
    const w = armed({ paused: { why: 'transient', since: NOW, retryAt: NOW + MIN, attempts: 1 } })
    const lastRunAt = { w: NOW }
    expect(dueWorkers([w], lastRunAt, [], NOW + MIN - 1)).toEqual([])
    expect(dueWorkers([w], lastRunAt, [], NOW + MIN)).toEqual([w])
  })

  it('a paused worker the operator turned off stays off', () => {
    const w = armed({ enabled: false, paused: { why: 'transient', since: NOW, retryAt: NOW } })
    expect(dueWorkers([w], {}, [], NOW)).toEqual([])
  })

  it('pauseGate', () => {
    expect(pauseGate(undefined, NOW)).toEqual({ blocked: false, due: false })
    expect(pauseGate({ why: 'transient', since: 0, retryAt: NOW + 1 }, NOW)).toEqual({
      blocked: true,
      due: false
    })
    expect(pauseGate({ why: 'failures', since: 0 }, NOW)).toEqual({ blocked: true, due: false })
  })
})

describe('schedulerNoticeKey and normalizePause', () => {
  it('builds one key per worker and reason', () => {
    expect(schedulerNoticeKey('w1', 'paused-failures')).toBe('scheduler:w1:paused:failures')
    expect(schedulerNoticeKey('w1', 'paused-sign-in')).toBe('scheduler:w1:paused:sign-in')
    expect(schedulerNoticeKey('w1', 'transient-long')).toBe('scheduler:w1:paused:transient')
  })

  it('keeps a well-formed pause and drops anything else', () => {
    expect(normalizePause({ why: 'sign-in', since: 5, service: 'gh', junk: 1 })).toEqual({
      why: 'sign-in',
      since: 5,
      service: 'gh'
    })
    expect(normalizePause({ why: 'off', since: 5 })).toBeUndefined()
    expect(normalizePause({ why: 'failures' })).toBeUndefined()
    expect(normalizePause('paused')).toBeUndefined()
    expect(normalizePause(undefined)).toBeUndefined()
  })
})
