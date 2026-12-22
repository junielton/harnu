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
