/**
 * Automations P6 S-1 (AC-1, AC-2, AC-3): the worker state machine, pure.
 *
 * PRD §5.2's diagram:
 *
 *   start -> Working -> Asleep --event--> Working
 *   Asleep --limit reached--> Needs you --give it more--> Asleep
 *   Working --asks or needs approval--> Needs you --answer--> Working
 *   Working --real error--> Stopped --try again--> Working
 *   any state --finish fact, or End it--> Finished
 */
import { describe, expect, it } from 'vitest'
import {
  createJob,
  holdsSlot,
  keepsProcess,
  messageRefusal,
  messageWaits,
  retryOf,
  step
} from '../../src/main/automations/jobs-core'
import {
  CONTEXT_FRESH_PERCENT,
  EVENTS_KEPT,
  NO_ANSWER_MS,
  type JobEffect,
  type JobInput,
  type WakeEnv,
  type WakeEvent,
  type WorkerJob
} from '../../src/main/automations/jobs-types'
import { JOIN_MS, SEEN_MAX_AGE_MS } from '../../src/main/automations/engine-core'

const DAY = 24 * 60 * 60 * 1000
const T0 = Date.UTC(2026, 11, 24, 9, 0, 0)

const ENV: WakeEnv = { window: true, usageLimited: false, folderBusy: false, awake: 0 }

const event = (n: string, over: Partial<WakeEvent> = {}): WakeEvent => ({
  key: `pr:org/repo#412:${n}`,
  line: `${n} · PR #412`,
  label: n,
  about: 'PR #412',
  ...over
})

/** A job and the clock it lives on. */
class Sim {
  job: WorkerJob
  now = T0
  effects: JobEffect[] = []

  constructor(job?: WorkerJob) {
    this.job =
      job ??
      createJob(
        {
          id: 'w-1',
          goal: 'Take #412 to merge',
          brief: 'The login form.',
          folder: '/org/proj/www',
          branch: 'feature/login-form',
          origin: { by: 'operator' },
          finish: { kind: 'pr', repo: 'org/repo', number: 412 },
          wakes: [{ kind: 'pr', on: 'check-red' }]
        },
        T0
      )
  }

  send(input: JobInput, after = 0): JobEffect[] {
    this.now += after
    const out = step(this.job, input, this.now)
    this.job = out.job
    this.effects = out.effects
    return out.effects
  }

  beat(env: Partial<WakeEnv> = {}, after = 0): JobEffect[] {
    return this.send({ type: 'beat', env: { ...ENV, ...env } }, after)
  }

  /** Answer the last start or wake effect as delivered. */
  deliver(sessionId = 's-1'): JobEffect[] {
    return this.send({ type: 'delivered', key: this.job.sending!.key, sessionId })
  }

  endTurn(over: { contextPercent?: number } = {}): JobEffect[] {
    return this.send({ type: 'turn-end', ...over }, 60_000)
  }

  /** Started and gone back to sleep after its first turn. */
  asleep(): this {
    this.beat()
    this.deliver()
    this.endTurn()
    return this
  }

  /** One event, one wake, one turn. */
  wake(n: string): JobEffect[] {
    this.send({ type: 'events', events: [event(n)] })
    const out = this.beat({}, JOIN_MS)
    if (this.job.sending) {
      this.deliver()
      this.endTurn()
    }
    return out
  }
}

const types = (effects: JobEffect[]): string[] => effects.map((e) => e.type)
const wakes = (effects: JobEffect[]): JobEffect[] =>
  effects.filter((e) => e.type === 'wake' || e.type === 'start')

describe('state transitions', () => {
  it('starts: the first turn is delivered at once, not counted, and the job works', () => {
    const sim = new Sim()
    expect(sim.job).toMatchObject({ state: 'asleep', wakeCount: 0, sessions: [] })
    expect(sim.job.limits).toEqual({ days: 7, wakes: 10 })

    const started = sim.beat()
    expect(started).toEqual([expect.objectContaining({ type: 'start', reason: 'first' })])
    expect(holdsSlot(sim.job)).toBe(true)

    sim.deliver('s-1')
    expect(sim.job.state).toBe('working')
    expect(sim.job.wakeCount).toBe(0)
    expect(sim.job.queue).toEqual([])
    expect(sim.job.sessions).toEqual([{ id: 's-1', startedAt: sim.now }])
    expect(sim.job.sending).toBeUndefined()
  })

  it('Working -> Asleep when the turn ends with nothing queued, and parks', () => {
    const sim = new Sim()
    sim.beat()
    sim.deliver()
    const out = sim.endTurn({ contextPercent: 12 })
    expect(sim.job.state).toBe('asleep')
    expect(sim.job.contextPercent).toBe(12)
    expect(out).toEqual([{ type: 'park', sessionId: 's-1' }])
    expect(holdsSlot(sim.job)).toBe(false)
  })

  it('Asleep -> Working on an event, after the join, with one prefixed line', () => {
    const sim = new Sim().asleep()
    expect(sim.send({ type: 'events', events: [event('check failed')] })).toEqual([])
    expect(sim.beat({}, JOIN_MS - 1)).toEqual([])
    const out = sim.beat({}, 1)
    expect(out).toEqual([
      expect.objectContaining({
        type: 'wake',
        sessionId: 's-1',
        line: '[harnu-wake] check failed · PR #412',
        kind: 'event'
      })
    ])
    sim.deliver()
    expect(sim.job.state).toBe('working')
    expect(sim.job.wakeCount).toBe(1)
  })

  it('Asleep -> Working on Wake now, with no join', () => {
    const sim = new Sim().asleep()
    const out = sim.send({ type: 'wake-now', env: ENV })
    expect(wakes(out)).toHaveLength(1)
    sim.deliver()
    expect(sim.job.state).toBe('working')
  })

  it('Working -> Needs you on a question, which keeps the process and holds no slot', () => {
    const sim = new Sim()
    sim.beat()
    sim.deliver()
    const out = sim.send({ type: 'question', text: 'Which button?', options: ['Left', 'Right'] })
    expect(sim.job.state).toBe('needs-you')
    expect(sim.job.ask).toEqual({
      kind: 'question',
      text: 'Which button?',
      options: ['Left', 'Right']
    })
    expect(types(out)).not.toContain('park')
    expect(keepsProcess(sim.job)).toBe(true)
    expect(holdsSlot(sim.job)).toBe(false)

    // Found again on the next beat: nothing changes.
    const before = sim.job
    sim.send({ type: 'question', text: 'Which button?', options: ['Left', 'Right'] })
    expect(sim.job).toBe(before)

    sim.send({ type: 'answered' })
    expect(sim.job.state).toBe('working')
    expect(sim.job.ask).toBeUndefined()
  })

  it('Working -> Needs you on a permission prompt, and back on the answer', () => {
    const sim = new Sim()
    sim.beat()
    sim.deliver()
    sim.send({ type: 'approval', text: 'npm publish' })
    expect(sim.job).toMatchObject({ state: 'needs-you', ask: { kind: 'approval' } })
    expect(keepsProcess(sim.job)).toBe(true)
    sim.send({ type: 'answered' })
    expect(sim.job.state).toBe('working')
  })

  it('a turn that ends with its question gone leaves Needs you', () => {
    const sim = new Sim()
    sim.beat()
    sim.deliver()
    sim.send({ type: 'question', text: 'Which?' })
    sim.endTurn()
    expect(sim.job.state).toBe('asleep')
    expect(sim.job.ask).toBeUndefined()
  })

  it('Working -> Stopped on the third real failure in a row, and Try again works', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'events', events: [event('a')] })
    sim.beat({}, JOIN_MS)
    sim.deliver()
    const fail = (): JobEffect[] => sim.send({ type: 'turn-end', failure: { kind: 'real' } }, 1000)
    // The same wake is tried again after 1 minute, then 5.
    for (const delay of [60_000, 5 * 60_000]) {
      expect(types(fail())).toContain('park')
      expect(sim.job.state).toBe('asleep')
      expect(sim.beat({}, delay - 1)).toEqual([])
      expect(wakes(sim.beat({}, 1))).toHaveLength(1)
      sim.deliver()
    }
    expect(types(fail())).toContain('park')
    expect(sim.job).toMatchObject({ state: 'stopped', stoppedWhy: 'failures', wakeCount: 1 })
    // Stopped takes no wake by itself.
    sim.send({ type: 'events', events: [event('d')] })
    expect(sim.beat({}, JOIN_MS)).toEqual([])

    const retried = sim.send({ type: 'try-again', env: ENV })
    expect(wakes(retried)).toHaveLength(1)
    sim.deliver()
    expect(sim.job.state).toBe('working')
    expect(sim.job.failureStreak).toBe(0)
    expect(sim.job.stoppedWhy).toBeUndefined()
  })

  it('a first turn that keeps failing is retried and reaches Stopped', () => {
    const sim = new Sim()
    sim.beat()
    sim.deliver()
    for (let i = 0; i < 2; i++) {
      sim.send({ type: 'turn-end', failure: { kind: 'real' } })
      expect(sim.job.queue).toEqual([expect.objectContaining({ key: 'start' })])
      expect(wakes(sim.beat({}, 5 * 60_000))).toHaveLength(1)
      sim.deliver()
    }
    sim.send({ type: 'turn-end', failure: { kind: 'real' } })
    expect(sim.job).toMatchObject({ state: 'stopped', wakeCount: 0 })
    expect(sim.job.queue).toEqual([expect.objectContaining({ key: 'start' })])
  })

  it('an ok turn resets the failure streak', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'events', events: [event('a')] })
    sim.beat({}, JOIN_MS)
    sim.deliver()
    sim.send({ type: 'turn-end', failure: { kind: 'real' } })
    expect(sim.job.failureStreak).toBe(1)
    sim.beat({}, 60_000)
    sim.deliver()
    sim.endTurn()
    expect(sim.job.failureStreak).toBe(0)
    expect(sim.job.backoff).toBeUndefined()
  })

  it('an ok turn the operator typed leaves the failure streak and the back-off', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'events', events: [event('a')] })
    sim.beat({}, JOIN_MS)
    sim.deliver()
    const resetAt = sim.now + 60 * 60_000
    sim.send({ type: 'turn-end', failure: { kind: 'transient', resetAt } })
    sim.job = { ...sim.job, failureStreak: 2 }
    sim.send({ type: 'turn-start' })
    sim.endTurn()
    expect(sim.job.failureStreak).toBe(2)
    expect(sim.job.backoff).toMatchObject({ attempts: 1, retryAt: resetAt, resetAt })
  })

  it('a retried wake waits behind a reply', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'events', events: [event('a')] })
    sim.beat({}, JOIN_MS)
    sim.deliver()
    sim.send({ type: 'talk', sessionId: 'op-1' })
    sim.send({ type: 'question', text: 'Which?' })
    sim.send({ type: 'message', text: 'go ahead' })
    sim.send({ type: 'turn-end', failure: { kind: 'transient' } })
    expect(sim.job.queue.map((q) => q.kind)).toEqual(['reply', 'event'])
  })

  it('a transient failure of a turn keeps the wake, backs off and counts it once', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'events', events: [event('a')] })
    sim.beat({}, JOIN_MS)
    sim.deliver()
    const out = sim.send({ type: 'turn-end', failure: { kind: 'transient' } })
    expect(sim.job.state).toBe('asleep')
    expect(types(out)).toContain('park')
    expect(sim.job.failureStreak ?? 0).toBe(0)
    expect(sim.beat()).toEqual([])
    const retry = sim.beat({}, 60_000)
    expect(wakes(retry)).toHaveLength(1)
    sim.deliver()
    expect(sim.job.wakeCount).toBe(1)
  })

  it('a gone folder stops it', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'folder-gone' })
    expect(sim.job).toMatchObject({ state: 'stopped', stoppedWhy: 'folder-gone' })
  })

  it('Stop on the Working strip puts it to sleep and ends the process', () => {
    const sim = new Sim()
    sim.beat()
    sim.deliver()
    const out = sim.send({ type: 'stop' })
    expect(sim.job.state).toBe('asleep')
    expect(out).toEqual([{ type: 'park', sessionId: 's-1', force: true }])
  })

  it('Stop holds what is queued until something new happens', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'events', events: [event('a')] })
    sim.beat({}, JOIN_MS)
    sim.deliver()
    sim.send({ type: 'events', events: [event('b')] })
    const out = sim.send({ type: 'stop', env: ENV }, JOIN_MS)
    expect(types(out)).toEqual(['park'])
    expect(sim.beat({}, JOIN_MS)).toEqual([])
    expect(sim.job).toMatchObject({ state: 'asleep', wakeCount: 1 })
    expect(sim.job.queue).toHaveLength(1)

    sim.send({ type: 'events', events: [event('c')] })
    expect(wakes(sim.beat({}, JOIN_MS))).toHaveLength(1)
    sim.deliver()
    expect(sim.job).toMatchObject({ wakeCount: 2, queue: [] })
  })

  it('Stop closes an open question: no answer to it wakes nothing, and a late reply still comes', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'events', events: [event('a')] })
    sim.beat({}, JOIN_MS)
    sim.deliver()
    sim.send({ type: 'talk', sessionId: 'op-1' })
    sim.send({ type: 'events', events: [event('b')] })
    sim.send({ type: 'stop' })
    expect(sim.beat({}, NO_ANSWER_MS)).toEqual([])
    expect(sim.beat({}, JOIN_MS)).toEqual([])
    expect(sim.job.queue).toHaveLength(1)

    sim.send({ type: 'message', text: 'Done with those files.' })
    expect(sim.job.queue.at(-1)).toMatchObject({
      kind: 'message',
      text: 'Done with those files.'
    })
    expect(wakes(sim.beat())).toHaveLength(1)
  })

  it.each([
    ['Wake now', { type: 'wake-now' }],
    ['a message', { type: 'message', text: 'Go on.' }],
    ['the operator typing in its session', { type: 'turn-start' }]
  ] as [string, JobInput][])('%s ends the hold of a Stop', (_what, input) => {
    const sim = new Sim().asleep()
    sim.wake('a')
    sim.send({ type: 'turn-start' })
    sim.send({ type: 'events', events: [event('b')] })
    sim.send({ type: 'stop' })
    sim.send(input)
    if (input.type === 'turn-start') sim.endTurn()
    expect(wakes(sim.beat({}, JOIN_MS))).toHaveLength(1)
  })

  it('a prompt read before Stop dropped the session files nothing', () => {
    const sim = new Sim().asleep()
    sim.wake('a')
    sim.send({ type: 'turn-start' })
    const sessionId = sim.job.sessions.at(-1)!.id
    const at = sim.now
    sim.send({ type: 'stop' }, 1_000)
    sim.send({ type: 'approval', text: 'A prompt', sessionId, at })
    expect(sim.job.state).toBe('asleep')
    sim.send({ type: 'approval', text: 'A prompt', sessionId: 'dropped' })
    expect(sim.job.ask).toBeUndefined()
  })

  it('Stop drops a wake whose turn started before delivery answered', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'events', events: [event('a')] })
    sim.beat({}, JOIN_MS)
    sim.send({ type: 'turn-start' })
    sim.send({ type: 'stop' })
    expect(sim.job).toMatchObject({ state: 'asleep', wakeCount: 1, queue: [] })
    expect(sim.beat()).toEqual([])
  })

  it('a failure in a turn the operator typed neither counts nor backs off', () => {
    const sim = new Sim().asleep()
    for (const kind of ['real', 'real', 'real', 'transient'] as const) {
      sim.send({ type: 'turn-start' })
      sim.send({ type: 'turn-end', failure: { kind } })
    }
    expect(sim.job.state).toBe('asleep')
    expect(sim.job.failureStreak).toBeUndefined()
    expect(sim.job.backoff).toBeUndefined()
  })

  it('I confirm: finish_worker asks, ends nothing; Not yet sleeps; Yes ends it', () => {
    const sim = new Sim(
      createJob(
        {
          id: 'w-2',
          goal: 'Tidy the notes',
          brief: '',
          folder: '/org/proj/www',
          origin: { by: 'session', sessionId: 'op-1' },
          finish: { kind: 'confirm' },
          wakes: []
        },
        T0
      )
    )
    sim.beat()
    sim.deliver()
    sim.send({ type: 'finish-requested', summary: 'Notes are tidy.' })
    expect(sim.job.state).toBe('working')
    const slept = sim.endTurn()
    expect(sim.job).toMatchObject({
      state: 'needs-you',
      ask: { kind: 'confirm', text: 'Notes are tidy.' }
    })
    expect(types(slept)).toEqual(['park'])

    sim.send({ type: 'confirm', yes: false })
    expect(sim.job.state).toBe('asleep')
    expect(sim.job.ask).toBeUndefined()

    sim.send({ type: 'finish-requested', summary: 'Now?' })
    expect(sim.job.state).toBe('needs-you')
    const ended = sim.send({ type: 'confirm', yes: true })
    expect(sim.job).toMatchObject({ state: 'finished', ended: { how: 'fact' } })
    // The operator pressed the button: no notice.
    expect(types(ended)).not.toContain('notice')
  })

  describe('a finish fact or End it reaches Finished from any state', () => {
    const states: Array<[string, () => Sim]> = [
      ['asleep, never started', () => new Sim()],
      [
        'a start in flight',
        () => {
          const s = new Sim()
          s.beat()
          return s
        }
      ],
      [
        'working',
        () => {
          const s = new Sim()
          s.beat()
          s.deliver()
          return s
        }
      ],
      ['asleep', () => new Sim().asleep()],
      [
        'needs you: question',
        () => {
          const s = new Sim()
          s.beat()
          s.deliver()
          s.send({ type: 'question', text: 'Which?' })
          return s
        }
      ],
      [
        'needs you: approval',
        () => {
          const s = new Sim()
          s.beat()
          s.deliver()
          s.send({ type: 'approval', text: 'npm publish' })
          return s
        }
      ],
      [
        'needs you: limit',
        () => {
          const s = new Sim().asleep()
          s.beat({}, 8 * DAY)
          return s
        }
      ],
      [
        'needs you: confirm',
        () => {
          const s = new Sim().asleep()
          s.send({ type: 'finish-requested', summary: 'Done.' })
          return s
        }
      ],
      [
        'stopped',
        () => {
          const s = new Sim().asleep()
          s.send({ type: 'folder-gone' })
          return s
        }
      ]
    ]

    it.each(states)('%s', (_name, make) => {
      for (const input of [
        { type: 'facts', finish: 'done' },
        { type: 'facts', finish: 'closed-unmerged' },
        { type: 'end' }
      ] as JobInput[]) {
        const sim = make()
        const hadSession = sim.job.sessions.length > 0
        const out = sim.send(input)
        expect(sim.job.state).toBe('finished')
        expect(sim.job.queue).toEqual([])
        expect(sim.job.ask).toBeUndefined()
        expect(sim.job.sending).toBeUndefined()
        expect(sim.job.ended?.at).toBe(sim.now)
        expect(out.filter((e) => e.type === 'park')).toHaveLength(hadSession ? 1 : 0)
        expect(wakes(out)).toEqual([])
        expect(holdsSlot(sim.job)).toBe(false)
      }
    })
  })

  it('records how it ended and sends one notice, none when the operator merged it', () => {
    const merged = new Sim().asleep()
    expect(merged.send({ type: 'facts', finish: 'done' })).toContainEqual({
      type: 'notice',
      notice: 'finished',
      how: 'fact'
    })
    expect(merged.job.ended?.how).toBe('fact')
    // Finished is final: the same fact again changes nothing.
    const before = merged.job
    expect(merged.send({ type: 'facts', finish: 'done' })).toEqual([])
    expect(merged.job).toBe(before)

    const own = new Sim().asleep()
    expect(types(own.send({ type: 'facts', finish: 'done', quiet: true }))).not.toContain('notice')

    const closed = new Sim().asleep()
    closed.send({ type: 'facts', finish: 'closed-unmerged' })
    expect(closed.job.ended?.how).toBe('closed-unmerged')

    const ended = new Sim().asleep()
    expect(types(ended.send({ type: 'end' }))).toEqual(['park'])
    expect(ended.job.ended?.how).toBe('you')
  })

  it('judges facts before wakes: a merge that arrives with a comment wakes nothing', () => {
    const sim = new Sim().asleep()
    const out = sim.send({
      type: 'facts',
      finish: 'done',
      events: [event('comment')],
      env: ENV
    })
    expect(sim.job.state).toBe('finished')
    expect(wakes(out)).toEqual([])
  })

  it('parks a session that a wake started after the job had finished', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'events', events: [event('a')] })
    sim.beat({}, JOIN_MS)
    const key = sim.job.sending!.key
    sim.send({ type: 'facts', finish: 'done' })
    expect(sim.send({ type: 'delivered', key, sessionId: 's-9' })).toEqual([
      { type: 'park', sessionId: 's-9', force: true }
    ])
  })

  it('parks the session of a delivery that no longer matches a wake in flight', () => {
    const gone = new Sim()
    gone.beat()
    const key = gone.job.sending!.key
    gone.send({ type: 'folder-gone' })
    expect(gone.send({ type: 'delivered', key, sessionId: 's-1' })).toEqual([
      { type: 'park', sessionId: 's-1', force: true }
    ])

    const stopped = new Sim()
    stopped.beat()
    stopped.send({ type: 'turn-start' })
    stopped.send({ type: 'stop' })
    expect(stopped.send({ type: 'delivered', key, sessionId: 's-1' })).toEqual([
      { type: 'park', sessionId: 's-1', force: true }
    ])

    // A second answer for the wake of the turn in progress parks nothing.
    const twice = new Sim()
    twice.beat()
    twice.deliver()
    expect(twice.send({ type: 'delivered', key, sessionId: 's-1' })).toEqual([])
  })

  it('parks the old session when a fresh one replaces it', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'turn-start' })
    sim.send({ type: 'events', events: [event('a')] })
    const ended = sim.endTurn({ contextPercent: CONTEXT_FRESH_PERCENT + 1 })
    expect(types(ended)).not.toContain('park')
    expect(sim.beat({}, JOIN_MS)[0]).toMatchObject({ type: 'start', reason: 'context' })
    expect(sim.deliver('s-2')).toEqual([{ type: 'park', sessionId: 's-1' }])
  })

  describe('a prompt while the operator owes an answer', () => {
    const confirming = (): Sim => {
      const sim = new Sim(
        createJob(
          {
            id: 'w-3',
            goal: 'Tidy the notes',
            brief: '',
            folder: '/org/proj/www',
            origin: { by: 'operator' },
            finish: { kind: 'confirm' },
            wakes: []
          },
          T0
        )
      )
      sim.beat()
      sim.deliver()
      sim.send({ type: 'finish-requested', summary: 'Done.' })
      return sim
    }
    const owed = { state: 'needs-you', ask: { kind: 'confirm', text: 'Done.' } }

    it('keeps the confirm through the answer', () => {
      const sim = confirming()
      sim.send({ type: 'approval', text: 'npm publish' })
      expect(sim.job.ask?.kind).toBe('approval')
      sim.send({ type: 'answered' })
      expect(sim.job.state).toBe('working')
      sim.endTurn()
      expect(sim.job).toMatchObject(owed)
      expect(sim.job.heldAsk).toBeUndefined()
    })

    it('keeps the confirm when the turn ends on the prompt', () => {
      const sim = confirming()
      sim.send({ type: 'question', text: 'Which?' })
      sim.endTurn()
      expect(sim.job).toMatchObject(owed)
    })

    it('keeps the confirm filed while a prompt is pending, and parks nothing', () => {
      const sim = confirming()
      sim.send({ type: 'confirm', yes: false })
      sim.send({ type: 'question', text: 'Which?' })
      expect(sim.send({ type: 'finish-requested', summary: 'Done.' })).toEqual([])
      expect(sim.job.ask?.kind).toBe('question')
      sim.send({ type: 'answered' })
      sim.endTurn()
      expect(sim.job).toMatchObject(owed)
    })

    it('keeps the confirm through a boot', () => {
      const sim = confirming()
      sim.send({ type: 'question', text: 'Which?' })
      sim.send({ type: 'boot' }, DAY)
      expect(sim.job).toMatchObject(owed)
    })

    it('keeps the limit', () => {
      const sim = new Sim().asleep()
      sim.beat({}, 8 * DAY)
      sim.send({ type: 'turn-start' })
      sim.send({ type: 'approval', text: 'npm publish' })
      sim.send({ type: 'answered' })
      sim.endTurn()
      expect(sim.job).toMatchObject({ state: 'needs-you', ask: { kind: 'limit', text: 'days' } })
    })
  })

  it('takes a turn the operator typed: Working, not counted, then asleep', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'turn-start', foreign: [{ path: 'a.ts', hash: '1' }] })
    expect(sim.job.state).toBe('working')
    expect(sim.job.turn).toEqual({ startedAt: sim.now, foreign: [{ path: 'a.ts', hash: '1' }] })
    sim.send({ type: 'tree', tree: [{ path: 'b.ts', hash: '2' }] })
    sim.endTurn()
    expect(sim.job).toMatchObject({ state: 'asleep', wakeCount: 0 })
    expect(sim.job.turn).toBeUndefined()
    expect(sim.job.tree).toEqual([{ path: 'b.ts', hash: '2' }])
  })

  it('waits with its reason and parks, then wakes when the way is clear', () => {
    const cases: Array<[Partial<WakeEnv>, string]> = [
      [{ window: false }, 'window'],
      [{ usageLimited: true }, 'usage-limit'],
      [{ awake: 2 }, 'slot'],
      [{ folderBusy: true }, 'folder']
    ]
    for (const [env, why] of cases) {
      const sim = new Sim().asleep()
      sim.send({ type: 'events', events: [event('a')] })
      const blocked = sim.beat(env, JOIN_MS)
      expect(sim.job.waiting).toBe(why)
      expect(types(blocked)).toEqual(['park'])
      const before = sim.job
      expect(sim.beat(env)).toEqual([])
      expect(sim.job).toBe(before)
      expect(wakes(sim.beat())).toHaveLength(1)
      expect(sim.job.waiting).toBeUndefined()
    }
  })

  it('keeps a failed delivery queued, uncounted, and backs off 1 then 5 minutes', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'events', events: [event('a')] })
    sim.beat({}, JOIN_MS)
    sim.send({ type: 'delivery-failed', key: sim.job.sending!.key })
    expect(sim.job).toMatchObject({ state: 'asleep', wakeCount: 0 })
    expect(sim.job.queue).toHaveLength(1)
    expect(holdsSlot(sim.job)).toBe(false)
    expect(sim.beat({}, 59_000)).toEqual([])
    expect(wakes(sim.beat({}, 1000))).toHaveLength(1)
    sim.send({ type: 'delivery-failed', key: sim.job.sending!.key })
    expect(sim.beat({}, 4 * 60_000)).toEqual([])
    expect(wakes(sim.beat({}, 60_000))).toHaveLength(1)
    sim.deliver()
    expect(sim.job.wakeCount).toBe(1)
    sim.endTurn()
    expect(sim.job.backoff).toBeUndefined()
  })

  it('past 60% of context the next wake starts a new session, and counts stay', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'turn-start' })
    sim.endTurn({ contextPercent: CONTEXT_FRESH_PERCENT + 1 })
    sim.send({ type: 'events', events: [event('a')] })
    const out = sim.beat({}, JOIN_MS)
    expect(out).toEqual([expect.objectContaining({ type: 'start', reason: 'context' })])
    sim.deliver('s-2')
    expect(sim.job.sessions.map((s) => s.id)).toEqual(['s-1', 's-2'])
    expect(sim.job.sessions[0].endedAt).toBe(sim.now)
    expect(sim.job.contextPercent).toBeUndefined()
    expect(sim.job.wakeCount).toBe(1)
  })

  it('at 60% exactly it wakes the same session', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'turn-start' })
    sim.endTurn({ contextPercent: CONTEXT_FRESH_PERCENT })
    sim.send({ type: 'events', events: [event('a')] })
    expect(sim.beat({}, JOIN_MS)[0]).toMatchObject({ type: 'wake', sessionId: 's-1' })
  })

  describe('at boot', () => {
    const working = (): Sim => {
      const sim = new Sim()
      sim.beat()
      sim.deliver()
      return sim
    }

    it('a job that was working gets exactly one wake, events folded in', () => {
      const sim = working()
      sim.send({ type: 'turn-start', foreign: [] })
      sim.send({ type: 'tree', tree: [{ path: 'b.ts', hash: '2' }] })
      sim.send({ type: 'boot', events: [event('check failed')] }, DAY)
      expect(sim.job.state).toBe('asleep')
      expect(sim.job.turn).toBeUndefined()
      expect(sim.job.tree).toEqual([{ path: 'b.ts', hash: '2' }])
      expect(sim.job.queue).toHaveLength(1)
      const out = sim.beat({}, JOIN_MS)
      expect(wakes(out)).toHaveLength(1)
      expect(wakes(out)[0]).toMatchObject({
        line: '[harnu-wake] Harnu was closed while you were working · PR #412 · check failed'
      })
    })

    it('a job waiting on a question or a permission loses the prompt and gets the wake', () => {
      for (const input of [
        { type: 'question', text: 'Which?' },
        { type: 'approval', text: 'npm publish' }
      ] as JobInput[]) {
        const sim = working()
        sim.send(input)
        sim.send({ type: 'boot' }, DAY)
        expect(sim.job.state).toBe('asleep')
        expect(sim.job.ask).toBeUndefined()
        expect(wakes(sim.beat({}, JOIN_MS))[0]).toMatchObject({
          line: '[harnu-wake] Harnu was closed while you were working · PR #412'
        })
      }
    })

    it('an asleep job with nothing new is left alone', () => {
      const sim = new Sim().asleep()
      const before = sim.job
      expect(sim.send({ type: 'boot', env: ENV }, DAY)).toEqual([])
      expect(sim.job).toBe(before)
    })

    it('several changes become one wake that says how many', () => {
      const sim = new Sim().asleep()
      sim.send({ type: 'boot', events: [event('check failed'), event('conflict')] }, DAY)
      expect(wakes(sim.beat({}, JOIN_MS))[0]).toMatchObject({
        line: '[harnu-wake] 2 events while Harnu was closed · PR #412 · check failed, conflict'
      })
    })

    it('forgets a wake in flight and delivers it again', () => {
      const sim = new Sim().asleep()
      sim.send({ type: 'events', events: [event('a')] })
      sim.beat({}, JOIN_MS)
      sim.send({ type: 'boot' }, DAY)
      expect(sim.job.sending).toBeUndefined()
      expect(wakes(sim.beat())).toHaveLength(1)
    })

    it('events queued during the interrupted turn are part of that one wake', () => {
      const sim = working()
      sim.send({ type: 'events', events: [event('check failed')] })
      sim.send({ type: 'boot', events: [event('conflict')] }, DAY)
      expect(sim.job.queue).toHaveLength(1)
      expect(wakes(sim.beat({}, JOIN_MS))[0]).toMatchObject({
        line: '[harnu-wake] Harnu was closed while you were working · PR #412 · check failed, conflict'
      })
    })

    it('a wake whose turn had started but was not acknowledged is not delivered twice', () => {
      const sim = new Sim().asleep()
      sim.send({ type: 'events', events: [event('a')] })
      sim.beat({}, JOIN_MS)
      sim.send({ type: 'turn-start' })
      sim.send({ type: 'boot' }, DAY)
      expect(sim.job.wakeCount).toBe(1)
      expect(sim.job.queue.map((q) => q.line)).toEqual([
        'Harnu was closed while you were working · PR #412'
      ])
    })

    const talking = (): Sim => {
      const sim = new Sim().asleep()
      sim.send({ type: 'turn-start' })
      sim.send({ type: 'talk', sessionId: 'op-1' })
      return sim
    }
    const oneWake = (sim: Sim): JobEffect => {
      expect(sim.job.queue).toHaveLength(1)
      const out = wakes(sim.beat({}, JOIN_MS))
      expect(out).toHaveLength(1)
      sim.deliver()
      expect(wakes(sim.endTurn())).toEqual([])
      expect(sim.job.queue).toEqual([])
      expect(wakes(sim.beat({}, JOIN_MS))).toEqual([])
      return out[0]
    }

    it('an unanswered talk and the interrupted turn are one wake', () => {
      const sim = talking()
      sim.send({ type: 'boot' }, DAY)
      expect(oneWake(sim)).toMatchObject({
        line: '[harnu-wake] Harnu was closed while you were working · PR #412 · no answer · session op-1'
      })
      expect(sim.job.wakeCount).toBe(1)
    })

    it('an unanswered talk and an event are one wake', () => {
      const sim = talking()
      sim.endTurn()
      sim.send({ type: 'boot', events: [event('conflict')] }, DAY)
      expect(oneWake(sim)).toMatchObject({
        line: '[harnu-wake] conflict · PR #412 · no answer · session op-1'
      })
      expect(sim.job.wakeCount).toBe(1)
    })

    it('a queued message keeps its body in the one wake', () => {
      const sim = new Sim().asleep()
      sim.send({ type: 'message', text: 'also update the docs' })
      sim.send({ type: 'boot', events: [event('conflict')] }, DAY)
      expect(oneWake(sim)).toMatchObject({
        line: '[harnu-wake] conflict · PR #412 · message',
        text: 'also update the docs'
      })
      expect(sim.job.wakeCount).toBe(1)
    })

    it('keeps every folded message body whole', () => {
      const sim = new Sim().asleep()
      const [first, second] = ['a'.repeat(3000), 'b'.repeat(3000)]
      sim.send({ type: 'message', text: first })
      sim.send({ type: 'message', text: second })
      sim.send({ type: 'boot' }, DAY)
      expect(oneWake(sim)).toMatchObject({ text: `${first}\n\n${second}` })
    })

    it('a retried first turn keeps its key when an event is folded in', () => {
      const sim = new Sim()
      sim.beat()
      sim.deliver()
      sim.send({ type: 'turn-end', failure: { kind: 'transient' } })
      sim.send({ type: 'boot', events: [event('conflict')] }, DAY)
      expect(oneWake(sim)).toMatchObject({
        type: 'wake',
        key: 'start',
        line: '[harnu-wake] start · conflict · PR #412'
      })
      expect(sim.job.wakeCount).toBe(0)
    })

    it('a queued retry is folded in too', () => {
      const sim = new Sim().asleep()
      sim.send({ type: 'events', events: [event('a')] })
      sim.beat({}, JOIN_MS)
      sim.deliver()
      sim.send({ type: 'turn-end', failure: { kind: 'transient' } })
      sim.send({ type: 'boot', events: [event('conflict')] }, DAY)
      expect(oneWake(sim)).toMatchObject({ line: '[harnu-wake] conflict · PR #412 · a · PR #412' })
      expect(sim.job.wakeCount).toBe(2)
    })

    it('a first turn not yet delivered takes what changed, and stays uncounted', () => {
      const sim = new Sim()
      sim.send({ type: 'boot', events: [event('conflict')] }, DAY)
      expect(oneWake(sim)).toMatchObject({
        type: 'start',
        key: 'start',
        line: '[harnu-wake] start · conflict · PR #412'
      })
      expect(sim.job.wakeCount).toBe(0)
    })

    it('a later event still joins the folded wake without losing its words', () => {
      const sim = talking()
      sim.endTurn()
      sim.send({ type: 'boot', events: [event('conflict')] }, DAY)
      sim.send({ type: 'events', events: [event('comment')] })
      expect(oneWake(sim)).toMatchObject({
        line: '[harnu-wake] 2 events while Harnu was closed · PR #412 · conflict, comment · no answer · session op-1'
      })
    })

    it('judges the finish fact first', () => {
      const sim = working()
      const out = sim.send({ type: 'boot', finish: 'done', events: [event('a')], env: ENV }, DAY)
      expect(sim.job.state).toBe('finished')
      expect(wakes(out)).toEqual([])
    })
  })

  describe('messages', () => {
    it('to a worker that is not working waits its turn and counts as a wake', () => {
      const sim = new Sim().asleep()
      expect(messageWaits(sim.job)).toBe(true)
      sim.send({ type: 'message', text: 'also update the docs' })
      expect(sim.job.queue).toEqual([
        expect.objectContaining({ kind: 'message', text: 'also update the docs' })
      ])
      const out = sim.beat()
      expect(out[0]).toMatchObject({ type: 'wake', kind: 'message', text: 'also update the docs' })
      // The body never enters the wake line.
      expect((out[0] as { line: string }).line).not.toContain('docs')
      sim.deliver()
      expect(sim.job.wakeCount).toBe(1)
    })

    it('a reply closes the talk, goes ahead of events and is not counted', () => {
      const sim = new Sim().asleep()
      sim.send({ type: 'turn-start' })
      sim.send({ type: 'talk', sessionId: 'op-1', files: [{ path: 'a.ts', hash: '1' }] })
      expect(sim.job.talk).toMatchObject({ sessionId: 'op-1', sent: 1, askedAt: sim.now })
      expect(sim.job.asked).toEqual([{ path: 'a.ts', hash: '1' }])
      sim.endTurn()
      sim.send({ type: 'events', events: [event('a')] })
      sim.send({ type: 'message', text: 'I will commit it' })
      expect(sim.job.talk).toBeUndefined()
      expect(sim.job.queue.map((q) => q.kind)).toEqual(['reply', 'event'])
      const out = sim.beat({}, JOIN_MS)
      expect(out[0]).toMatchObject({ kind: 'reply', text: 'I will commit it' })
      sim.deliver()
      expect(sim.job.wakeCount).toBe(0)
    })

    it('a reply to a working worker waits in the queue and closes the talk', () => {
      const sim = new Sim().asleep()
      sim.send({ type: 'turn-start' })
      sim.send({ type: 'talk', sessionId: 'op-1' })
      expect(messageWaits(sim.job)).toBe(false)
      sim.send({ type: 'message', text: 'done' })
      expect(sim.job.talk).toBeUndefined()
      expect(sim.job.queue).toMatchObject([{ kind: 'reply', text: 'done' }])
    })

    it('queues nothing for a working worker with no open talk: it is sent at once', () => {
      const sim = new Sim().asleep()
      sim.send({ type: 'turn-start' })
      sim.send({ type: 'message', text: 'main moved' })
      expect(sim.job.queue).toEqual([])
    })

    it('refuses an open second question and a third message in one wake', () => {
      const sim = new Sim().asleep()
      sim.wake('a')
      sim.send({ type: 'turn-start' })
      sim.send({ type: 'talk', sessionId: 'op-1' })
      expect(messageRefusal(sim.job)).toBe('TALK_OPEN')
      sim.send({ type: 'message', text: 'one' })
      expect(messageRefusal(sim.job)).toBeUndefined()
      sim.send({ type: 'talk', sessionId: 'op-1' })
      sim.send({ type: 'message', text: 'two' })
      expect(messageRefusal(sim.job)).toBe('WAKE_MESSAGE_LIMIT')
      const before = sim.job
      sim.send({ type: 'talk', sessionId: 'op-1' })
      expect(sim.job).toBe(before)
      // Each queued reply continues the same wake: the limit holds through them.
      sim.endTurn()
      for (let i = 0; i < 2; i++) {
        sim.beat()
        sim.deliver()
        sim.endTurn()
        expect(messageRefusal(sim.job)).toBe('WAKE_MESSAGE_LIMIT')
      }
      // The next counted wake starts the count again.
      sim.wake('b')
      expect(messageRefusal(sim.job)).toBeUndefined()
    })

    it('with no answer after 15 minutes the beat queues an uncounted wake', () => {
      const sim = new Sim().asleep()
      sim.send({ type: 'turn-start' })
      sim.send({ type: 'talk', sessionId: 'op-1' })
      sim.endTurn()
      expect(sim.beat({}, NO_ANSWER_MS - 60_001)).toEqual([])
      const out = sim.beat({}, 1)
      expect(out[0]).toMatchObject({
        type: 'wake',
        kind: 'no-answer',
        line: '[harnu-wake] no answer · session op-1'
      })
      expect(sim.job.talk).toBeUndefined()
      sim.deliver()
      expect(sim.job.wakeCount).toBe(0)
    })
  })

  it('keeps the last 200 history entries and forgets seen keys after 14 days', () => {
    const sim = new Sim().asleep()
    for (let i = 0; i < EVENTS_KEPT; i++) {
      sim.send({ type: 'turn-start' })
      sim.endTurn()
    }
    expect(sim.job.events).toHaveLength(EVENTS_KEPT)
    sim.send({ type: 'events', events: [event('old')] })
    sim.send({ type: 'events', events: [event('new')] }, SEEN_MAX_AGE_MS + 1)
    expect(sim.job.seenKeys.map((s) => s.key)).toEqual([event('new').key])
  })
})

describe('wake limit', () => {
  const used = (): Sim => {
    const sim = new Sim().asleep()
    for (let i = 0; i < 10; i++) expect(wakes(sim.wake(`e${i}`))).toHaveLength(1)
    expect(sim.job).toMatchObject({ state: 'asleep', wakeCount: 10 })
    return sim
  }

  it('with 10 wakes used, the next event gives Needs you and no 11th wake', () => {
    const sim = used()
    const out = sim.wake('e10')
    expect(wakes(out)).toEqual([])
    expect(sim.job.state).toBe('needs-you')
    expect(sim.job.ask).toEqual({ kind: 'limit', text: 'wakes' })
    expect(sim.job.wakeCount).toBe(10)
    expect(sim.job.queue).toHaveLength(1)
    expect(sim.beat({}, DAY / 24)).toEqual([])
  })

  it('"Give it 5 more wakes" lets the queued event through', () => {
    const sim = used()
    sim.wake('e10')
    const out = sim.send({ type: 'extend', env: ENV })
    expect(sim.job.limits).toEqual({ days: 7, wakes: 15 })
    expect(wakes(out)).toEqual([expect.objectContaining({ line: '[harnu-wake] e10 · PR #412' })])
    sim.deliver()
    expect(sim.job).toMatchObject({ state: 'working', wakeCount: 11 })
  })

  it('a reply or no answer is delivered past the limit', () => {
    const sim = used()
    sim.send({ type: 'turn-start' })
    sim.send({ type: 'talk', sessionId: 'op-1' })
    sim.endTurn()
    const out = sim.beat({}, NO_ANSWER_MS)
    expect(wakes(out)).toHaveLength(1)
    expect(sim.job.state).toBe('asleep')
  })

  describe('at boot with no wake left', () => {
    /** The paid-for wake goes, uncounted; what needs a new one waits for Give it 5 more wakes. */
    const paidFirst = (sim: Sim, first: Record<string, unknown>): void => {
      const out = wakes(sim.beat({}, JOIN_MS))
      expect(out).toEqual([expect.objectContaining(first)])
      sim.deliver()
      expect(sim.job.wakeCount).toBe(10)
      sim.endTurn()
      expect(wakes(sim.beat())).toEqual([])
      expect(sim.job).toMatchObject({ state: 'needs-you', ask: { kind: 'limit', text: 'wakes' } })
      expect(wakes(sim.send({ type: 'extend', env: ENV }))).toHaveLength(1)
    }
    const asked = (): Sim => {
      const sim = used()
      sim.send({ type: 'turn-start' })
      sim.send({ type: 'talk', sessionId: 'op-1' })
      return sim
    }

    it('a no answer is delivered, not folded with the event', () => {
      const sim = asked()
      sim.endTurn()
      sim.send({ type: 'boot', events: [event('conflict')] }, DAY)
      paidFirst(sim, { kind: 'no-answer', line: '[harnu-wake] no answer · session op-1' })
    })

    it('a reply is delivered with its body', () => {
      const sim = asked()
      sim.endTurn()
      sim.send({ type: 'message', text: 'I will commit it' })
      sim.send({ type: 'boot', events: [event('conflict')] }, DAY)
      paidFirst(sim, { kind: 'reply', text: 'I will commit it' })
    })

    it('a no answer is delivered ahead of the interrupted wake', () => {
      const sim = asked()
      sim.send({ type: 'boot' }, DAY)
      paidFirst(sim, { kind: 'no-answer' })
    })

    it('a retry already counted is delivered too', () => {
      const sim = new Sim().asleep()
      for (let i = 0; i < 9; i++) sim.wake(`e${i}`)
      sim.send({ type: 'events', events: [event('e9')] })
      sim.beat({}, JOIN_MS)
      sim.deliver()
      sim.send({ type: 'turn-end', failure: { kind: 'transient' } })
      sim.send({ type: 'boot', events: [event('conflict')] }, DAY)
      paidFirst(sim, { line: '[harnu-wake] e9 · PR #412' })
    })
  })

  it('with the days over and no event at all, the next beat gives Needs you', () => {
    const sim = new Sim().asleep()
    expect(sim.beat({}, 7 * DAY - (sim.now - T0) - 1)).toEqual([])
    expect(sim.job.state).toBe('asleep')
    const out = sim.beat({}, 1)
    expect(sim.job).toMatchObject({ state: 'needs-you', ask: { kind: 'limit', text: 'days' } })
    expect(wakes(out)).toEqual([])
  })

  it('a worker that is working goes to Needs you when its turn ends', () => {
    const sim = new Sim()
    sim.beat()
    sim.deliver()
    sim.beat({}, 8 * DAY)
    expect(sim.job.state).toBe('working')
    const out = sim.endTurn()
    expect(sim.job).toMatchObject({ state: 'needs-you', ask: { kind: 'limit', text: 'days' } })
    expect(types(out)).toEqual(['park'])
  })

  it('at boot the days are checked after the finish facts', () => {
    const late = new Sim().asleep()
    late.send({ type: 'boot' }, 8 * DAY)
    expect(late.job).toMatchObject({ state: 'needs-you', ask: { kind: 'limit' } })

    const merged = new Sim().asleep()
    merged.send({ type: 'boot', finish: 'done' }, 8 * DAY)
    expect(merged.job.state).toBe('finished')
  })

  it('more wakes adds 2 days when the days ran out, counted from now when long over', () => {
    const sim = new Sim().asleep()
    sim.beat({}, 7 * DAY)
    sim.send({ type: 'extend', env: ENV })
    expect(sim.job.limits).toEqual({ days: 9, wakes: 15 })
    expect(sim.job.state).toBe('asleep')

    const long = new Sim().asleep()
    long.beat({}, 30 * DAY)
    long.send({ type: 'extend' })
    expect(long.job.limits.days).toBe(33)
    long.beat()
    expect(long.job.state).toBe('asleep')
  })

  it('an operator turn while at the limit does not lift it', () => {
    const sim = used()
    sim.wake('e10')
    sim.send({ type: 'turn-start' })
    expect(sim.job.state).toBe('working')
    sim.endTurn()
    expect(sim.job).toMatchObject({ state: 'needs-you', ask: { kind: 'limit' } })
  })
})

describe('joins events', () => {
  it('events inside the join time make one wake', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'events', events: [event('check failed')] })
    sim.send({ type: 'events', events: [event('comment')] }, JOIN_MS / 2)
    const out = sim.beat({}, JOIN_MS / 2)
    expect(wakes(out)).toEqual([
      expect.objectContaining({
        line: '[harnu-wake] 2 events · PR #412 · check failed, comment'
      })
    ])
    sim.deliver()
    sim.endTurn()
    expect(sim.job).toMatchObject({ wakeCount: 1, queue: [] })
  })

  it('events during a turn make one wake after it', () => {
    const sim = new Sim().asleep()
    sim.wake('a')
    sim.send({ type: 'turn-start' })
    sim.send({ type: 'events', events: [event('check failed')] })
    expect(sim.beat({}, JOIN_MS * 4)).toEqual([])
    sim.send({ type: 'events', events: [event('conflict')] })
    sim.send({ type: 'events', events: [event('comment')] }, JOIN_MS * 4)
    const ended = sim.endTurn()
    expect(types(ended)).not.toContain('park')
    const out = sim.beat()
    expect(wakes(out)).toEqual([
      expect.objectContaining({
        line: '[harnu-wake] 3 events · PR #412 · check failed, conflict, comment'
      })
    ])
    sim.deliver()
    sim.endTurn()
    expect(sim.job).toMatchObject({ wakeCount: 2, queue: [] })
  })

  it('events that arrive while a wake is in flight make the next one, and are not lost', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'events', events: [event('a')] })
    sim.beat({}, JOIN_MS)
    sim.send({ type: 'events', events: [event('b')] })
    sim.send({ type: 'events', events: [event('c')] })
    sim.deliver()
    expect(sim.job.queue).toHaveLength(1)
    expect(sim.job.queue[0].line).toBe('2 events · PR #412 · b, c')
  })

  it('a key already seen or queued joins nothing', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'events', events: [event('a'), event('a')] })
    expect(sim.job.queue[0].also).toBeUndefined()
    const before = sim.job
    sim.send({ type: 'events', events: [event('a')] })
    expect(sim.job).toBe(before)
    sim.beat({}, JOIN_MS)
    sim.deliver()
    sim.endTurn()
    sim.send({ type: 'events', events: [event('a')] })
    expect(sim.job.queue).toEqual([])
  })
})

describe('a start or a wake that keeps failing', () => {
  const HOUR = 60 * 60_000
  /** The wake in flight could not be handed over. */
  const fail = (sim: Sim): JobEffect[] =>
    sim.send({ type: 'delivery-failed', key: sim.job.sending!.key })

  it('says since when, when it tries again, and what failed', () => {
    const sim = new Sim()
    sim.beat()
    const since = sim.now
    fail(sim)
    expect(retryOf(sim.job)).toEqual({ at: since + 60_000, since, why: 'start' })
    sim.beat({}, 60_000)
    // On its way again: it is waking up, not waiting.
    expect(retryOf(sim.job)).toBeUndefined()
    fail(sim)
    expect(retryOf(sim.job)).toEqual({ at: sim.now + 5 * 60_000, since, why: 'start' })
  })

  it('keeps the first failure through a turn that fails too, and forgets it after a good one', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'events', events: [event('a')] })
    sim.beat({}, JOIN_MS)
    const since = sim.now
    fail(sim)
    expect(retryOf(sim.job)?.why).toBe('wake')
    sim.beat({}, HOUR)
    sim.deliver()
    sim.send({ type: 'turn-start' })
    sim.send({ type: 'turn-end', failure: { kind: 'sign-in', service: 'claude' } })
    expect(retryOf(sim.job)).toMatchObject({ since, why: 'turn' })
    sim.beat({}, HOUR)
    sim.deliver()
    sim.endTurn()
    expect(sim.job.backoff).toBeUndefined()
    expect(retryOf(sim.job)).toBeUndefined()
  })

  it('keeps the reset time of a usage limit, and ignores one already past', () => {
    const limit = (resetAt: number): WorkerJob => {
      const sim = new Sim()
      sim.beat()
      sim.deliver()
      sim.send({ type: 'turn-start' })
      sim.send({ type: 'turn-end', failure: { kind: 'transient', resetAt } })
      return sim.job
    }
    expect(retryOf(limit(T0 + 8 * HOUR))).toEqual({ at: T0 + 8 * HOUR, since: T0, why: 'limit' })
    expect(retryOf(limit(T0 - HOUR))).toEqual({ at: T0 + 60_000, since: T0, why: 'turn' })
  })

  it('has nothing to retry once the operator stopped the turn', () => {
    const sim = new Sim().asleep()
    sim.send({ type: 'events', events: [event('a')] })
    sim.beat({}, JOIN_MS)
    fail(sim)
    sim.beat({}, HOUR)
    sim.deliver()
    sim.send({ type: 'stop' })
    expect(sim.job.backoff).toBeUndefined()
  })

  it('stops saying blocked once unblocked, also while it waits to try again', () => {
    const sim = new Sim()
    sim.beat()
    fail(sim)
    sim.beat({ blocked: true })
    expect(sim.job.waiting).toBe('blocked')
    sim.beat()
    expect(sim.job.waiting).toBeUndefined()
    expect(retryOf(sim.job)?.why).toBe('start')
  })

  it('remembers since when, and until when, a known usage limit holds it', () => {
    const sim = new Sim()
    const resetsAt = T0 + 8 * HOUR
    sim.beat({ usageLimited: true, usageResetsAt: resetsAt })
    sim.beat({ usageLimited: true, usageResetsAt: resetsAt }, HOUR)
    expect(sim.job).toMatchObject({
      waiting: 'usage-limit',
      limited: { since: T0, resetAt: resetsAt }
    })
    sim.beat()
    expect(sim.job.limited).toBeUndefined()
  })

  it('tries once past a known limit when the operator asks for it from Needs you', () => {
    const sim = new Sim()
    const limited = { usageLimited: true, usageResetsAt: T0 + 8 * HOUR }
    sim.beat(limited)
    // Wake now alone keeps to the limit.
    sim.send({ type: 'wake-now', env: { ...ENV, ...limited } })
    expect(sim.job.sending).toBeUndefined()
    expect(sim.send({ type: 'wake-now', force: true, env: { ...ENV, ...limited } })).toHaveLength(1)
    fail(sim)
    sim.beat(limited, HOUR)
    expect(sim.job.sending).toBeUndefined()
  })
})
