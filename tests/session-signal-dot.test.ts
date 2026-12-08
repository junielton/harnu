import { describe, expect, it } from 'vitest'
import {
  dotFor,
  rowGlyph,
  signalOf,
  type Dot,
  type SessionSignal
} from '../src/renderer/src/components/session-dot'
import type { FleetActivity } from '../src/renderer/src/stores/fleet-state'
import type { Session } from '../src/renderer/src/stores/sessions'

/**
 * T545 C5 (design.md §6 "No signal and unknown", ADR-0028 §3/§5/§8): a session Harnu cannot hear
 * never renders as idle, and `unknown` never renders as a confident state.
 */

/** Every state the activity axis paints: none of them may show while a signal is set. */
const CONFIDENT: Dot[] = ['working', 'stuck', 'idle', 'completed', 'archived']
const ACTIVITIES: FleetActivity[] = ['working', 'stuck', 'idle']
const TASK_STATES = [undefined, 'working', 'idle', 'stopped', 'completed'] as const
const STATUSES = ['active', 'idle', 'archived'] as const

function everyDot(signal: SessionSignal): Dot[] {
  const out: Dot[] = []
  for (const t of TASK_STATES)
    for (const st of STATUSES)
      for (const a of ACTIVITIES) out.push(dotFor(t, st, a, undefined, signal))
  return out
}

describe('signalOf', () => {
  it('no signal wins over unknown: it is a verdict over whatever state the row has', () => {
    expect(signalOf({ noSignal: true, unknown: true })).toBe('no-signal')
    expect(signalOf({ noSignal: false, unknown: true })).toBe('unknown')
    expect(signalOf({ noSignal: false, unknown: false })).toBeUndefined()
    expect(signalOf(undefined)).toBeUndefined()
  })
})

describe('dotFor with a signal', () => {
  it('no signal is never idle (nor any other confident state), whatever the activity says', () => {
    const dots = everyDot('no-signal')
    expect(new Set(dots)).toEqual(new Set(['no-signal']))
    for (const c of CONFIDENT) expect(dots).not.toContain(c)
  })

  it('unknown is never a confident state, whatever the activity says', () => {
    const dots = everyDot('unknown')
    expect(new Set(dots)).toEqual(new Set(['unknown']))
    for (const c of CONFIDENT) expect(dots).not.toContain(c)
  })

  it('needs-input and a failure Harnu recorded still come first: they need the operator', () => {
    expect(dotFor(undefined, 'idle', 'idle', 'needs-input', 'no-signal')).toBe('needs-input')
    expect(dotFor('failed', 'idle', 'idle', undefined, 'no-signal')).toBe('failed')
    expect(dotFor('failed', 'idle', 'idle', undefined, 'unknown')).toBe('failed')
  })

  it('with no signal set, the dot is what it always was', () => {
    expect(dotFor(undefined, 'idle', 'idle')).toBe('idle')
    expect(dotFor('working', 'active', 'working', undefined, undefined)).toBe('working')
  })
})

describe('rowGlyph reads the store signal', () => {
  const session = (extra: Partial<Session> = {}): Session =>
    ({
      sessionId: 's-1',
      resumable: true,
      status: 'idle',
      ...extra
    }) as Session
  const store = (signal?: SessionSignal) => ({
    isArchived: () => false,
    activityOf: (): FleetActivity => 'idle',
    nowTick: 0,
    sessionSignal: (id: string) => (id === 's-1' ? signal : undefined)
  })

  it('an idle-looking session with no signal shows no signal', () => {
    expect(rowGlyph(session(), store('no-signal'))).toBe('no-signal')
    expect(rowGlyph(session(), store('unknown'))).toBe('unknown')
    expect(rowGlyph(session(), store())).toBe('idle')
  })

  it('parked and cloud still precede the chain', () => {
    expect(rowGlyph(session({ hibernated: true }), store('no-signal'))).toBe('parked')
    expect(rowGlyph(session({ resumable: false }), store('no-signal'))).toBe('cloud')
  })
})
