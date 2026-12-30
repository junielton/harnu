/**
 * T545 E5 (plan D-4 (b), ADR-0028 §5): for a client whose first event fires on the first prompt
 * (Antigravity: `SessionStart` comes with the first prompt, and nothing is written at spawn, E0 P-7),
 * M counts from the first Enter Harnu writes into the session's PTY, or from the launch when the
 * prompt rode in on the command line. An idle, unprompted session never shows "no signal". A client
 * that counts from launch is untouched.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  createSignalMonitor,
  installSignalMonitor,
  noteAgentInput,
  type SessionSignalWire
} from '../src/main/session-signal'
import type { RoutedEvent } from '../src/main/adapter-router'
import type { AdapterEvent } from '../src/shared/agent-adapter'
import { spans } from '../src/main/monitor/stall-owner'

/** Any deadline the monitor is given; not a client's M (Antigravity's is ANTIGRAVITY_FIRST_EVENT_MS). */
const TEST_DEADLINE_MS = 30_000

function harness() {
  const timers = new Map<number, { fn: () => void; ms: number }>()
  let next = 1
  const changes: SessionSignalWire[] = []
  const m = createSignalMonitor({
    deadlineMs: () => TEST_DEADLINE_MS,
    countsFrom: (p) => (p === 'antigravity' ? 'first-prompt' : 'launch'),
    setTimer: (fn, ms) => {
      const id = next++
      timers.set(id, { fn, ms })
      return id
    },
    clearTimer: (h) => void timers.delete(h as number),
    onChange: (w) => changes.push(w)
  })
  const fire = (): void => {
    for (const [id, t] of [...timers]) {
      timers.delete(id)
      t.fn()
    }
  }
  const route = (provider: string, event: AdapterEvent): void =>
    m.observe({ provider, address: 'x', event } as RoutedEvent)
  return { m, timers, changes, fire, route }
}

const started = (
  provider: string,
  row: string,
  extra: Record<string, unknown> = {}
): AdapterEvent =>
  ({
    ref: { harnuSessionId: row },
    at: 0,
    type: 'session.started',
    provider,
    cwd: '/w',
    ...extra
  }) as AdapterEvent
const bound = (row: string, nativeId: string): AdapterEvent =>
  ({
    ref: { harnuSessionId: row, nativeId },
    at: 0,
    type: 'identity.bound',
    harnuSessionId: row,
    nativeId
  }) as AdapterEvent
const working = (nativeId: string): AdapterEvent =>
  ({ ref: { nativeId }, at: 1, type: 'state.changed', state: 'working' }) as AdapterEvent

describe('M from the first prompt', () => {
  it('an idle, unprompted session arms no clock and never shows no signal', () => {
    const h = harness()
    h.route('antigravity', started('antigravity', 'row-1'))
    expect(h.timers.size).toBe(0)
    h.fire()
    expect(h.changes).toEqual([])
  })

  it('the first Enter arms M; a missed M shows no signal', () => {
    const h = harness()
    h.route('antigravity', started('antigravity', 'row-1'))
    h.m.noteSubmit('row-1')
    expect([...h.timers.values()].map((t) => t.ms)).toEqual([TEST_DEADLINE_MS])
    h.fire()
    expect(h.changes).toEqual([{ harnuSessionId: 'row-1', noSignal: true, unknown: false }])
  })

  it('a hook within M: no signal never shows', () => {
    const h = harness()
    h.route('antigravity', started('antigravity', 'row-1'))
    h.m.noteSubmit('row-1')
    h.route('antigravity', bound('row-1', 'c-1'))
    h.route('antigravity', working('c-1'))
    expect(h.timers.size).toBe(0)
    h.fire()
    expect(h.changes).toEqual([])
  })

  it('more Enters arm nothing more, before or after M', () => {
    const h = harness()
    h.route('antigravity', started('antigravity', 'row-1'))
    h.m.noteSubmit('row-1')
    h.m.noteSubmit('row-1')
    expect(h.timers.size).toBe(1)
    h.fire()
    h.m.noteSubmit('row-1')
    expect(h.timers.size).toBe(0)
    expect(h.changes).toHaveLength(1)
  })

  it('an Enter after a hook arms nothing', () => {
    const h = harness()
    h.route('antigravity', started('antigravity', 'row-1', { promptSubmitted: true }))
    h.route('antigravity', bound('row-1', 'c-1'))
    h.route('antigravity', working('c-1'))
    h.m.noteSubmit('row-1')
    expect(h.timers.size).toBe(0)
  })

  it('a prompt on the command line arms M at the launch', () => {
    const h = harness()
    h.route('antigravity', started('antigravity', 'row-1', { promptSubmitted: true }))
    expect(h.timers.size).toBe(1)
    h.fire()
    expect(h.changes).toEqual([{ harnuSessionId: 'row-1', noSignal: true, unknown: false }])
  })

  it('an Enter on the trust prompt shows no signal until the next hook clears it (D-4)', () => {
    const h = harness()
    h.route('antigravity', started('antigravity', 'row-1'))
    h.m.noteSubmit('row-1')
    h.fire()
    h.route('antigravity', bound('row-1', 'c-1'))
    h.route('antigravity', working('c-1'))
    expect(h.changes.at(-1)).toEqual({
      harnuSessionId: 'row-1',
      nativeId: 'c-1',
      noSignal: false,
      unknown: false
    })
  })

  it('a resume (id known at spawn) still waits for the first Enter', () => {
    const h = harness()
    h.route('antigravity', {
      ...started('antigravity', 'row-1'),
      ref: { harnuSessionId: 'row-1', nativeId: 'c-1' }
    } as AdapterEvent)
    h.route('antigravity', bound('row-1', 'c-1'))
    expect(h.timers.size).toBe(0)
    h.m.noteSubmit('row-1')
    expect(h.timers.size).toBe(1)
  })

  it('an Enter for a row the monitor does not track does nothing', () => {
    const h = harness()
    h.m.noteSubmit('nobody')
    expect(h.timers.size).toBe(0)
  })

  it('the clock runs as the adapter’s boot watch, for the perf contract', () => {
    let fn: () => void = () => {}
    const m = createSignalMonitor({
      deadlineMs: () => TEST_DEADLINE_MS,
      countsFrom: () => 'first-prompt',
      setTimer: (f) => (fn = f),
      clearTimer: () => {},
      onChange: () => {
        const end = performance.now() + 3
        while (performance.now() < end) {
          // spin: work the stall monitor must attribute
        }
      }
    })
    m.observe({ provider: 'antigravity', address: 'x', event: started('antigravity', 'r') })
    m.noteSubmit('r')
    const t0 = performance.now()
    fn()
    expect(spans.best(t0, performance.now())?.owner).toBe('adapter:antigravity.boot-watch')
  })

  it('a provider that counts from launch is armed at launch, and an Enter changes nothing', () => {
    const h = harness()
    h.route('claude', started('claude', 'row-c'))
    expect(h.timers.size).toBe(1)
    h.m.noteSubmit('row-c')
    expect(h.timers.size).toBe(1)
  })

  it('without countsFrom in its deps, every provider counts from launch', () => {
    const timers: number[] = []
    const m = createSignalMonitor({
      deadlineMs: () => TEST_DEADLINE_MS,
      setTimer: (_fn, ms) => timers.push(ms),
      clearTimer: () => {},
      onChange: () => {}
    })
    m.observe({ provider: 'antigravity', address: 'x', event: started('antigravity', 'r') })
    expect(timers).toEqual([TEST_DEADLINE_MS])
  })
})

describe('noteAgentInput: the PTY write path', () => {
  function installed() {
    const armed: number[] = []
    const m = createSignalMonitor({
      deadlineMs: () => TEST_DEADLINE_MS,
      countsFrom: (p) => (p === 'antigravity' ? 'first-prompt' : 'launch'),
      setTimer: (_fn, ms) => armed.push(ms),
      clearTimer: () => {},
      onChange: () => {}
    })
    installSignalMonitor(m)
    const submits: string[] = []
    const real = m.noteSubmit.bind(m)
    m.noteSubmit = (row: string): void => {
      submits.push(row)
      real(row)
    }
    return { m, armed, submits }
  }
  afterEach(() => installSignalMonitor(null))

  const agy = { provider: 'antigravity', harnuSessionId: 'row-1' }

  it('an Enter in a first-prompt client’s PTY arms its clock once', () => {
    const { m, armed, submits } = installed()
    m.observe({ provider: 'antigravity', address: 'x', event: started('antigravity', 'row-1') })
    noteAgentInput(agy, 'h')
    noteAgentInput(agy, 'i')
    expect(armed).toEqual([])
    noteAgentInput(agy, '\r')
    noteAgentInput(agy, '\r')
    expect(armed).toEqual([TEST_DEADLINE_MS])
    expect(submits).toEqual(['row-1', 'row-1'])
  })

  it('a `/` command starts no clock; the prompt after it does (review of #528)', () => {
    const { m, armed } = installed()
    m.observe({ provider: 'antigravity', address: 'x', event: started('antigravity', 'row-1') })
    for (const ch of '/rename docs\r') noteAgentInput(agy, ch)
    noteAgentInput(agy, '\x1b[200~/model\x1b[201~\r')
    expect(armed).toEqual([])
    // An erased `/` is not a command, and a path in a prompt is not one either.
    for (const ch of '/\x7fread /etc/hosts\r') noteAgentInput(agy, ch)
    expect(armed).toEqual([TEST_DEADLINE_MS])
  })

  it('a paste holding several lines counts once', () => {
    const { m, submits } = installed()
    m.observe({ provider: 'antigravity', address: 'x', event: started('antigravity', 'row-1') })
    noteAgentInput(agy, '\x1b[200~one\rtwo\rthree\x1b[201~\r')
    expect(submits).toEqual(['row-1'])
  })

  it('never looks at a launch-counting client’s input, a shell’s, or with no monitor', () => {
    const { submits } = installed()
    noteAgentInput({ provider: 'claude', harnuSessionId: 'c' }, '\r')
    noteAgentInput({ provider: 'copilot', harnuSessionId: 'p' }, '\r')
    noteAgentInput(undefined, '\r')
    expect(submits).toEqual([])
    installSignalMonitor(null)
    expect(() => noteAgentInput(agy, '\r')).not.toThrow()
  })
})
