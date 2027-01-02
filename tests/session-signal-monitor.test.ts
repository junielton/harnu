import { describe, expect, it } from 'vitest'
import {
  createSignalMonitor,
  noSignalDeadlineMs,
  NO_SIGNAL_CEILING_MS,
  NO_SIGNAL_FLOOR_MS,
  type SessionSignalWire
} from '../src/main/session-signal'
import type { RoutedEvent } from '../src/main/adapter-router'
import type { AdapterEvent } from '../src/shared/agent-adapter'

/**
 * T545 C5, ADR-0028 §5: M runs from launch to the first adapter event. A missed M is "no signal",
 * which the first event clears; `session.started` and `identity.bound` are Harnu's launch path and
 * never count as heard. `unknown` follows the adapter's `state.changed`.
 */

function harness(deadline = 30_000) {
  const timers = new Map<number, { fn: () => void; ms: number }>()
  let next = 1
  const changes: SessionSignalWire[] = []
  const m = createSignalMonitor({
    deadlineMs: () => deadline,
    setTimer: (fn, ms) => {
      const id = next++
      timers.set(id, { fn, ms })
      return id
    },
    clearTimer: (h) => void timers.delete(h as number),
    onChange: (w) => changes.push(w)
  })
  const fire = () => {
    for (const [id, t] of [...timers]) {
      timers.delete(id)
      t.fn()
    }
  }
  const route = (event: AdapterEvent): void =>
    m.observe({ provider: 'claude', address: 'x', event } as RoutedEvent)
  return { m, timers, changes, fire, route }
}

const ref = { harnuSessionId: 'synthetic-1', nativeId: 'n-1' }
const started = {
  ref,
  at: 0,
  type: 'session.started',
  provider: 'claude',
  cwd: '/w'
} as AdapterEvent
const bound = {
  ref,
  at: 0,
  type: 'identity.bound',
  harnuSessionId: 'synthetic-1',
  nativeId: 'n-1'
} as AdapterEvent
const state = (s: string): AdapterEvent =>
  ({ ref: { nativeId: 'n-1' }, at: 1, type: 'state.changed', state: s }) as AdapterEvent

describe('noSignalDeadlineMs', () => {
  it('clamps M to the floor and the ceiling', () => {
    expect(noSignalDeadlineMs(1_000)).toBe(NO_SIGNAL_FLOOR_MS)
    expect(noSignalDeadlineMs(30_000)).toBe(30_000)
    expect(noSignalDeadlineMs(600_000)).toBe(NO_SIGNAL_CEILING_MS)
    expect(noSignalDeadlineMs(Number.NaN)).toBe(NO_SIGNAL_CEILING_MS)
  })
})

describe('the signal monitor', () => {
  it('arms M at launch with the adapter deadline', () => {
    const h = harness(30_000)
    h.route(started)
    h.route(bound)
    expect([...h.timers.values()].map((t) => t.ms)).toEqual([30_000])
    expect(h.changes).toEqual([])
  })

  it('a missed M is no signal, under both ids; the first event clears it', () => {
    const h = harness()
    h.route(started)
    h.route(bound)
    h.fire()
    expect(h.changes).toEqual([
      { harnuSessionId: 'synthetic-1', nativeId: 'n-1', noSignal: true, unknown: false }
    ])
    expect(h.m.snapshot()).toHaveLength(1)
    h.route(state('idle'))
    expect(h.changes.at(-1)).toMatchObject({ noSignal: false })
    expect(h.m.snapshot()).toEqual([])
  })

  it('an event before M stops the clock: no signal never shows', () => {
    const h = harness()
    h.route(started)
    h.route(state('working'))
    expect(h.timers.size).toBe(0)
    h.fire()
    expect(h.changes).toEqual([])
  })

  it('a bare sign of life (a hook the hub only recorded) also stops the clock', () => {
    const h = harness()
    h.route(started)
    h.m.noteSign('n-1')
    h.fire()
    expect(h.changes).toEqual([])
  })

  it('the session ending drops it and clears what it showed; nothing is failed or reaped', () => {
    const h = harness()
    h.route(started)
    h.fire()
    h.route({
      ref: { harnuSessionId: 'synthetic-1' },
      at: 2,
      type: 'session.ended',
      reason: 'natural'
    } as AdapterEvent)
    expect(h.changes.at(-1)).toMatchObject({ noSignal: false, unknown: false })
    expect(h.m.snapshot()).toEqual([])
  })

  it('unknown follows the adapter until it reports a state it knows', () => {
    const h = harness()
    h.route(started)
    h.route(state('unknown'))
    expect(h.changes.at(-1)).toMatchObject({ unknown: true, noSignal: false })
    h.route(state('working'))
    expect(h.changes.at(-1)).toMatchObject({ unknown: false })
  })

  it('a session Harnu did not launch can carry unknown, but never no signal', () => {
    const h = harness()
    h.route({
      ref: { nativeId: 'ext' },
      at: 0,
      type: 'state.changed',
      state: 'unknown'
    } as AdapterEvent)
    expect(h.changes).toEqual([
      { harnuSessionId: 'ext', nativeId: 'ext', noSignal: false, unknown: true }
    ])
    expect(h.timers.size).toBe(0)
  })
})

describe('an early event dropped before the binding (T545 E1, ADR-0028 §2)', () => {
  const rowOnly = {
    ref: { harnuSessionId: 'synthetic-1' },
    at: 0,
    type: 'session.started',
    provider: 'claude',
    cwd: '/w'
  } as AdapterEvent

  it('shows "no signal" on the awaiting row at once, before M', () => {
    const { m, changes, route } = harness()
    route(rowOnly)
    m.noteDropped(['synthetic-1'])
    expect(changes).toEqual([{ harnuSessionId: 'synthetic-1', noSignal: true, unknown: false }])
    expect(m.snapshot()).toHaveLength(1)
  })

  it('the next event for the row, once bound, clears it', () => {
    const { m, changes, route } = harness()
    route(rowOnly)
    m.noteDropped(['synthetic-1'])
    route(bound)
    route(state('working'))
    expect(changes.at(-1)).toEqual({
      harnuSessionId: 'synthetic-1',
      nativeId: 'n-1',
      noSignal: false,
      unknown: false
    })
  })

  it('a row the monitor does not track, or one already showing it, changes nothing', () => {
    const { m, changes, route } = harness()
    m.noteDropped(['synthetic-unknown'])
    route(rowOnly)
    m.noteDropped(['synthetic-1'])
    m.noteDropped(['synthetic-1'])
    expect(changes).toHaveLength(1)
  })
})

// T545 E8: an adapter says a session started without Harnu's environment doc. It is a fact about the
// session, carried beside the signals, and never a sign of life from the client.
describe('a session that started without the environment doc', () => {
  const missed = {
    ref: { harnuSessionId: 'synthetic-1' },
    at: 1,
    type: 'session.metadata.updated',
    metadata: { environmentDoc: 'missed' }
  } as AdapterEvent
  const startedOnly = { ...started, ref: { harnuSessionId: 'synthetic-1' } } as AdapterEvent

  it('is flagged, and still counts as not heard', () => {
    const h = harness()
    h.route(startedOnly)
    h.route(missed)
    expect(h.changes).toEqual([
      { harnuSessionId: 'synthetic-1', noSignal: false, unknown: false, noDoc: true }
    ])
    expect(h.m.snapshot()).toEqual(h.changes)
    h.fire()
    expect(h.changes.at(-1)).toMatchObject({ noSignal: true, noDoc: true })
  })

  it('keeps the flag when the row binds and when it is heard, under both ids', () => {
    const h = harness()
    h.route(startedOnly)
    h.route(missed)
    h.route(bound)
    expect(h.changes.at(-1)).toMatchObject({ nativeId: 'n-1', noDoc: true })
    h.route(state('working'))
    expect(h.m.snapshot()).toEqual([
      {
        harnuSessionId: 'synthetic-1',
        nativeId: 'n-1',
        noSignal: false,
        unknown: false,
        noDoc: true
      }
    ])
  })

  it('is cleared when the session ends, and when the row is launched again', () => {
    const h = harness()
    h.route(startedOnly)
    h.route(missed)
    h.route(startedOnly)
    expect(h.changes.at(-1)).toEqual({
      harnuSessionId: 'synthetic-1',
      noSignal: false,
      unknown: false
    })
    h.route(missed)
    h.route({
      ref: { harnuSessionId: 'synthetic-1' },
      at: 2,
      type: 'session.ended'
    } as AdapterEvent)
    expect(h.m.snapshot()).toEqual([])
    expect(h.changes.at(-1)).not.toHaveProperty('noDoc')
  })
})

// T545 E10 (delta 3): a row launched without Harnu's endpoint stays marked for the life of its process.
describe('a session launched with no way for Harnu to answer it', () => {
  const launched = { ...started, ref: { harnuSessionId: 'synthetic-1' } } as AdapterEvent
  const inClient = {
    ref: { harnuSessionId: 'synthetic-1' },
    at: 1,
    type: 'session.metadata.updated',
    metadata: { approvals: 'client' }
  } as AdapterEvent

  it('is marked, keeps the mark when it binds and is heard, and survives a reload', () => {
    const h = harness()
    h.route(launched)
    h.route(inClient)
    expect(h.changes).toEqual([
      { harnuSessionId: 'synthetic-1', noSignal: false, unknown: false, approvalsInClient: true }
    ])
    h.route(bound)
    h.route(state('working'))
    expect(h.m.snapshot()).toEqual([
      {
        harnuSessionId: 'synthetic-1',
        nativeId: 'n-1',
        noSignal: false,
        unknown: false,
        approvalsInClient: true
      }
    ])
  })

  it('a relaunch or the end of the process decides again', () => {
    const h = harness()
    h.route(launched)
    h.route(inClient)
    h.route(launched)
    expect(h.m.snapshot()).toEqual([])
    h.route(inClient)
    h.route({
      ref: { harnuSessionId: 'synthetic-1' },
      at: 2,
      type: 'session.ended'
    } as AdapterEvent)
    expect(h.m.snapshot()).toEqual([])
    expect(h.changes.at(-1)).not.toHaveProperty('approvalsInClient')
  })
})

// T545 E10: a row that moved to its native id X can be relaunched as row X while the old process, still
// under its first row S, has not exited. What S reports from then on must not speak for X.
describe('a row relaunched under its native id before the old process ended', () => {
  const X = 'n-1'
  const at = (harnuSessionId: string, rest: Record<string, unknown>): AdapterEvent =>
    ({
      ref: { harnuSessionId, nativeId: X },
      at: 1,
      provider: 'claude',
      cwd: '/w',
      ...rest
    }) as never
  const launch = (row: string): AdapterEvent => at(row, { type: 'session.started' })
  const bind = (row: string): AdapterEvent =>
    at(row, { type: 'identity.bound', harnuSessionId: row, nativeId: X })
  const mark = (row: string, metadata: Record<string, string>): AdapterEvent =>
    ({
      ref: { harnuSessionId: row },
      at: 1,
      type: 'session.metadata.updated',
      metadata
    }) as AdapterEvent
  const end = (row: string): AdapterEvent =>
    ({ ref: { harnuSessionId: row }, at: 2, type: 'session.ended' }) as AdapterEvent

  /** The flags as the renderer keeps them: each wire written under both ids it names. */
  function shown(changes: SessionSignalWire[]): Map<string, Partial<SessionSignalWire>> {
    const out = new Map<string, Partial<SessionSignalWire>>()
    for (const { harnuSessionId, nativeId, ...flags } of changes) {
      for (const id of [harnuSessionId, nativeId]) {
        if (id === undefined) continue
        if (Object.values(flags).some(Boolean)) out.set(id, flags)
        else out.delete(id)
      }
    }
    return out
  }

  it("the old process's end clears its own flags and keeps the new row's", () => {
    const h = harness()
    h.route(launch('synthetic-1'))
    h.route(bind('synthetic-1'))
    h.route(mark('synthetic-1', { environmentDoc: 'missed' }))
    h.route(launch(X))
    h.route(bind(X))
    h.route(mark(X, { approvals: 'client' }))
    h.route(end('synthetic-1'))

    expect([...shown(h.changes)]).toEqual([
      [X, { noSignal: false, unknown: false, approvalsInClient: true }]
    ])
    expect(h.m.snapshot().map((w) => w.harnuSessionId)).toEqual([X])
  })

  it("the old row's missed M does not write over the new row's flags", () => {
    const h = harness()
    h.route(launch('synthetic-1'))
    h.route(bind('synthetic-1'))
    h.route(launch(X))
    h.route(bind(X))
    h.route(mark(X, { approvals: 'client' }))
    // Only the old row's clock runs out: it was armed first.
    const [id, timer] = [...h.timers][0]
    h.timers.delete(id)
    timer.fn()

    expect(shown(h.changes).get('synthetic-1')).toMatchObject({ noSignal: true })
    expect(shown(h.changes).get(X)).toEqual({
      noSignal: false,
      unknown: false,
      approvalsInClient: true
    })
  })

  it("the new row does not start with the old row's flags, live or after a reload", () => {
    const h = harness()
    h.route(launch('synthetic-1'))
    h.route(bind('synthetic-1'))
    h.route(mark('synthetic-1', { environmentDoc: 'missed' }))
    h.route(launch(X))
    h.route(bind(X))

    expect(shown(h.changes).has(X)).toBe(false)
    expect(shown(h.m.snapshot()).has(X)).toBe(false)
    expect(shown(h.changes).get('synthetic-1')).toMatchObject({ noDoc: true })

    h.route(end('synthetic-1'))
    expect(shown(h.changes).size).toBe(0)
  })
})

describe('the tool-call gate of one session (T545 F6)', () => {
  const gate = (toolCallGate: 'per-call' | 'none', nativeId = 'n-1'): AdapterEvent =>
    ({
      ref: { harnuSessionId: 'synthetic-1', nativeId },
      at: 1,
      type: 'session.metadata.updated',
      metadata: { toolCallGate }
    }) as AdapterEvent

  it('is told when it comes and when it goes, and is no sign of life', () => {
    const h = harness()
    h.route(started)
    h.route(bound)
    h.route(gate('per-call'))
    h.route(gate('per-call'))
    expect(h.changes).toEqual([
      {
        harnuSessionId: 'synthetic-1',
        nativeId: 'n-1',
        noSignal: false,
        unknown: false,
        toolGate: true
      }
    ])
    expect(h.m.snapshot()).toHaveLength(1)
    expect(h.timers.size).toBe(1)
    h.route(gate('none'))
    expect(h.changes.at(-1)).not.toHaveProperty('toolGate')
    expect(h.m.snapshot()).toEqual([])
  })

  it('ends with the session', () => {
    const h = harness()
    h.route(started)
    h.route(gate('per-call'))
    h.route({ ref, at: 2, type: 'session.ended', reason: 'exit' } as unknown as AdapterEvent)
    expect(h.changes.at(-1)).not.toHaveProperty('toolGate')
    expect(h.m.snapshot()).toEqual([])
  })
})

// T545 stp-10: the client itself says who answers the session's requests, and it can change back.
describe('a session whose requests a model answers', () => {
  const answers = (requestsAnsweredBy: 'model' | 'operator'): AdapterEvent =>
    ({
      ref,
      at: 1,
      type: 'session.metadata.updated',
      metadata: { requestsAnsweredBy }
    }) as AdapterEvent

  it('is marked until the operator answers them again, and survives a reload', () => {
    const h = harness()
    h.route(started)
    h.route(answers('model'))
    h.route(answers('model'))
    const marked = {
      harnuSessionId: 'synthetic-1',
      nativeId: 'n-1',
      noSignal: false,
      unknown: false,
      modelAnswers: true
    }
    expect(h.changes).toEqual([marked])
    expect(h.m.snapshot()).toEqual([marked])
    h.route(answers('operator'))
    expect(h.changes).toHaveLength(2)
    expect(h.changes[1]).not.toHaveProperty('modelAnswers')
    expect(h.m.snapshot()).toEqual([])
  })

  it('a model that answers as the session was started to is no warning, one that could not is (stp-11)', () => {
    const h = harness()
    h.route(started)
    const says = (requestsAnsweredBy: string): void =>
      h.route({
        ref,
        at: 1,
        type: 'session.metadata.updated',
        metadata: { requestsAnsweredBy }
      } as AdapterEvent)
    const marks = (): object => {
      const { autoMode, autoModeFailed, noReviewer, modelAnswers } = h.m.snapshot()[0] ?? {}
      return { autoMode, autoModeFailed, noReviewer, modelAnswers }
    }
    says('auto')
    expect(marks()).toEqual({ autoMode: true })
    says('auto-failed')
    expect(marks()).toEqual({ autoModeFailed: true })
    says('no-reviewer')
    expect(marks()).toEqual({ noReviewer: true })
    says('model')
    expect(marks()).toEqual({ modelAnswers: true })
    says('operator')
    expect(h.m.snapshot()).toEqual([])
    says('auto')
    h.m.forget('synthetic-1')
    expect(h.changes.at(-1)).not.toHaveProperty('autoMode')
  })

  it('keeps the mark when the row moves to another conversation, until that one is known', () => {
    const h = harness()
    h.route(started)
    h.route(answers('model'))
    h.route({ ...bound, nativeId: 'n-2' } as AdapterEvent)
    expect(h.changes.at(-1)).toMatchObject({ nativeId: 'n-2', modelAnswers: true })
  })

  it('a read-only session that can write is marked apart from it, and each ends on its own', () => {
    const h = harness()
    h.route(started)
    const says = (metadata: object): void =>
      h.route({ ref, at: 1, type: 'session.metadata.updated', metadata } as AdapterEvent)
    says({ readOnly: 'can-write', requestsAnsweredBy: 'model' })
    expect(h.changes).toHaveLength(1)
    expect(h.changes[0]).toMatchObject({ canWrite: true, modelAnswers: true })
    says({ requestsAnsweredBy: 'operator' })
    expect(h.changes[1]).toMatchObject({ canWrite: true })
    expect(h.changes[1]).not.toHaveProperty('modelAnswers')
    says({ readOnly: 'holds' })
    // That it is a read-only one stays known: the app tells what that means.
    expect(h.m.snapshot()).toEqual([
      {
        harnuSessionId: 'synthetic-1',
        nativeId: 'n-1',
        noSignal: false,
        unknown: false,
        readOnly: true
      }
    ])
  })

  it('that a read-only session may have written is told apart, and taken back', () => {
    const h = harness()
    h.route(started)
    const says = (metadata: object): void =>
      h.route({ ref, at: 1, type: 'session.metadata.updated', metadata } as AdapterEvent)
    says({ readOnly: 'holds' })
    says({ readOnlySoFar: 'maybe-not' })
    expect(h.changes.at(-1)).toMatchObject({ readOnly: true, mayHaveWritten: true })
    expect(h.changes.at(-1)).not.toHaveProperty('canWrite')
    says({ readOnlySoFar: 'held' })
    expect(h.changes.at(-1)).not.toHaveProperty('mayHaveWritten')
    says({ readOnlySoFar: 'maybe-not' })
    h.route({ ref, at: 1, type: 'session.ended' } as AdapterEvent)
    expect(h.m.snapshot()).toEqual([])
  })

  it('what Harnu could not see of the requests is told, and taken back', () => {
    const h = harness()
    h.route(started)
    const says = (requestsSeen: 'all' | 'not-all' | 'none'): void =>
      h.route({
        ref,
        at: 1,
        type: 'session.metadata.updated',
        metadata: { requestsSeen }
      } as AdapterEvent)
    says('all')
    expect(h.changes).toEqual([])
    says('not-all')
    expect(h.changes.at(-1)).toMatchObject({ modelMayHaveAnswered: true })
    says('none')
    expect(h.changes.at(-1)).toMatchObject({ requestsUnseen: true })
    expect(h.changes.at(-1)).not.toHaveProperty('modelMayHaveAnswered')
    says('all')
    expect(h.m.snapshot()).toEqual([])
  })

  it('loses it when the process ends or the row is launched again', () => {
    const h = harness()
    h.route(started)
    h.route(answers('model'))
    h.route(started)
    expect(h.m.snapshot()).toEqual([])
    h.route(answers('model'))
    h.m.forget('synthetic-1')
    expect(h.changes.at(-1)).not.toHaveProperty('modelAnswers')
  })
})

// T545 stp-10: the row of a terminal that went on with another conversation, as the renderer reads it.
describe('a warning when the row moves to another conversation', () => {
  /** The renderer's flags per id, with the addressing of adapter-router-ipc.ts. */
  function world(launched = 'synthetic-1') {
    const flags = new Map<string, SessionSignalWire>()
    let row = launched
    const m = createSignalMonitor({
      deadlineMs: () => 1e6,
      setTimer: () => 0,
      clearTimer: () => {},
      onChange(w) {
        const alias = w.harnuSessionId === launched ? row : w.harnuSessionId
        const { harnuSessionId, nativeId: _n, ...rest } = w
        for (const id of [alias === w.nativeId ? harnuSessionId : alias, w.nativeId]) {
          if (id === undefined) continue
          if (Object.values(rest).some(Boolean)) flags.set(id, w)
          else flags.delete(id)
        }
      }
    })
    const route = (event: object): void =>
      m.observe({ provider: 'codex', event } as Parameters<typeof m.observe>[0])
    const start = (harnuSessionId: string, nativeId: string): void =>
      route({
        ref: { harnuSessionId, nativeId },
        at: 1,
        type: 'session.started',
        provider: 'codex',
        cwd: '/w'
      })
    let native = 'A'
    start(launched, native)
    row = 'A'
    return {
      /** No row has the id of a launch once its conversation is listed. */
      marked: () => [...flags.keys()].filter((id) => id !== 'synthetic-1').sort(),
      start,
      says: (metadata: object, harnuSessionId = launched, nativeId = native) =>
        route({
          ref: { harnuSessionId, nativeId },
          at: 1,
          type: 'session.metadata.updated',
          metadata
        }),
      moves(id: string, harnuSessionId = launched) {
        if (harnuSessionId === launched) native = id
        route({
          ref: { harnuSessionId, nativeId: id },
          at: 1,
          type: 'identity.bound',
          harnuSessionId,
          nativeId: id
        })
      },
      /** The conversation is listed: its row is the terminal's now, as `pty:rekey` says. */
      listed(id: string) {
        const from = row
        row = id
        m.noteRowMoved(from, id)
      },
      ends: () =>
        route({
          ref: { harnuSessionId: launched, nativeId: native },
          at: 1,
          type: 'session.ended'
        })
    }
  }

  describe.each([
    ['started here', 'synthetic-1'],
    ['opened from the list', 'A']
  ])('of a session %s', (_name, launched) => {
    it('goes with it as soon as the new row is there', () => {
      const w = world(launched)
      w.says({ requestsAnsweredBy: 'model' })
      w.moves('F')
      // Until F is listed, the row of A is the terminal's.
      expect(w.marked()).toEqual(['A', 'F'])
      w.listed('F')
      expect(w.marked()).toEqual(['F'])
      w.says({ requestsAnsweredBy: 'operator' })
      expect(w.marked()).toEqual([])
    })

    it('is not left on the one before when only the new one has it', () => {
      const w = world(launched)
      w.moves('B')
      w.says({ requestsAnsweredBy: 'model', readOnly: 'can-write' })
      w.listed('B')
      expect(w.marked()).toEqual(['B'])
    })

    it('leaves nothing on any of several, also when the session ends', () => {
      const w = world(launched)
      w.says({ requestsAnsweredBy: 'model' })
      w.moves('B')
      w.moves('C')
      w.listed('C')
      expect(w.marked()).toEqual(['C'])
      w.ends()
      expect(w.marked()).toEqual([])
    })

    it('goes on with a row that moves again, before and after the next one is listed', () => {
      const w = world(launched)
      w.says({ requestsAnsweredBy: 'model' })
      w.moves('B')
      w.listed('B')
      w.moves('C')
      expect(w.marked()).toEqual(['B', 'C'])
      w.listed('C')
      expect(w.marked()).toEqual(['C'])
      w.moves('A')
      w.listed('A')
      expect(w.marked()).toEqual(['A'])
      w.says({ requestsAnsweredBy: 'operator' })
      expect(w.marked()).toEqual([])
    })

    it('goes with a row that is listed one conversation behind its terminal', () => {
      const w = world(launched)
      w.says({ requestsAnsweredBy: 'model' })
      w.moves('B')
      w.moves('C')
      w.listed('B')
      w.says({ requestsAnsweredBy: 'operator' })
      w.says({ requestsAnsweredBy: 'model' })
      expect(w.marked()).toEqual(['B', 'C'])
      w.listed('C')
      expect(w.marked()).toEqual(['C'])
    })

    it.each([
      { readOnly: 'holds' },
      { readOnlySoFar: 'maybe-not' },
      { requestsSeen: 'none' },
      { requestsSeen: 'not-all' }
    ])('and %o ends with the session', (metadata) => {
      const w = world(launched)
      w.says(metadata)
      expect(w.marked()).toEqual(['A'])
      w.ends()
      expect(w.marked()).toEqual([])
    })
  })

  it('never clears the mark of a session that runs the old one again', () => {
    const w = world()
    w.moves('F')
    w.listed('F')
    w.start('A', 'A')
    w.says({ requestsAnsweredBy: 'model' }, 'A', 'A')
    w.says({ requestsAnsweredBy: 'model' })
    w.says({ requestsAnsweredBy: 'operator' })
    expect(w.marked()).toEqual(['A'])
  })

  it('nor of one that was opened from it and has gone on to another', () => {
    const w = world()
    w.moves('F')
    w.listed('F')
    w.start('A', 'A')
    w.moves('G', 'A')
    w.says({ requestsAnsweredBy: 'model' }, 'A', 'G')
    w.says({ requestsAnsweredBy: 'model' })
    w.says({ requestsAnsweredBy: 'operator' })
    expect(w.marked()).toEqual(['A', 'G'])
  })

  it('nor of one that came to it from another row', () => {
    const w = world()
    w.moves('F')
    w.listed('F')
    w.start('synthetic-2', 'A')
    w.says({ requestsAnsweredBy: 'model' }, 'synthetic-2', 'A')
    w.says({ requestsAnsweredBy: 'model' })
    w.says({ requestsAnsweredBy: 'operator' })
    expect(w.marked()).toEqual(['A', 'synthetic-2'])
  })
})
