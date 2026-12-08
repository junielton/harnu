/**
 * T545 C4: the router above the adapters (ADR-0028 §1, §2) and the Claude hook fold (§3).
 *
 * The router binds a native id to Harnu's row on `identity.bound`, addresses every event, and holds
 * events that outrun the handshake of a provider that cannot take a minted id: at most 512 or 30 s
 * of them, replayed in source order on the binding, every drop counted.
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

import type { AdapterEvent } from '../src/shared/agent-adapter'
import {
  BINDINGS_CAP,
  EARLY_BUFFER_MAX_AGE_MS,
  EARLY_BUFFER_MAX_EVENTS,
  createAdapterRouter,
  sessionAddress,
  type RoutedEvent
} from '../src/main/adapter-router'
import { createClaudeHookFold, providerErrorKindOf } from '../src/main/providers/claude/hook-events'

function world(mints = false) {
  let t = 1_000
  const router = createAdapterRouter({ now: () => t, mintsSessionId: () => mints })
  const seen: RoutedEvent[] = []
  router.addSink((r) => seen.push(r))
  return { router, seen, tick: (ms: number) => (t += ms) }
}

const native = (id: string, at: number): AdapterEvent => ({
  ref: { nativeId: id },
  at,
  type: 'state.changed',
  state: 'working'
})
const bound = (row: string, id: string): AdapterEvent => ({
  ref: { harnuSessionId: row, nativeId: id },
  at: 0,
  type: 'identity.bound',
  harnuSessionId: row,
  nativeId: id
})

describe('addresses', () => {
  it('the default provider keeps the bare id; any other is provider:nativeId', () => {
    expect(sessionAddress('claude', 'abc')).toBe('abc')
    expect(sessionAddress('fake', 'abc')).toBe('fake:abc')
  })

  it('a row-only event is addressed by its row until bound, then by its native id', () => {
    const { router, seen } = world(true)
    const started: AdapterEvent = {
      ref: { harnuSessionId: 'row-1' },
      at: 0,
      type: 'session.started',
      provider: 'fake',
      cwd: '/w'
    }
    router.route('fake', started)
    router.route('fake', bound('row-1', 'n-1'))
    router.route('fake', { ...started, ref: { harnuSessionId: 'row-1' } })
    expect(seen.map((r) => r.address)).toEqual(['row-1', 'fake:n-1', 'fake:n-1'])
    expect(router.bindings()).toEqual([
      { provider: 'fake', harnuSessionId: 'row-1', nativeId: 'n-1' }
    ])
  })

  it('a rebound row drops its old native id', () => {
    const { router } = world(true)
    router.route('fake', bound('row-1', 'n-1'))
    router.route('fake', bound('row-1', 'n-2'))
    expect(router.bindings()).toEqual([
      { provider: 'fake', harnuSessionId: 'row-1', nativeId: 'n-2' }
    ])
  })

  it('keeps at most BINDINGS_CAP bindings, the oldest going first', () => {
    const { router } = world(true)
    for (let i = 0; i <= BINDINGS_CAP; i++) router.route('fake', bound(`row-${i}`, `n-${i}`))
    const b = router.bindings()
    expect(b).toHaveLength(BINDINGS_CAP)
    expect(b[0].harnuSessionId).toBe('row-1')
  })

  it('release drops a row binding and tells the release sinks, once', () => {
    const { router } = world(true)
    const released: string[] = []
    router.addReleaseSink((row) => released.push(row))
    router.route('fake', bound('row-1', 'n-1'))
    expect(router.release('row-1')).toBe(true)
    expect(router.release('row-1')).toBe(false)
    expect(router.bindings()).toEqual([])
    expect(released).toEqual(['row-1'])
    router.route('fake', bound('row-2', 'n-1'))
    expect(router.bindings()).toEqual([
      { provider: 'fake', harnuSessionId: 'row-2', nativeId: 'n-1' }
    ])
  })

  it('a session.ended of a row is delivered under its address, then its binding is released', () => {
    const { router, seen } = world(true)
    const released: string[] = []
    router.addReleaseSink((row) => released.push(row))
    router.route('fake', bound('row-1', 'n-1'))
    router.route('fake', {
      ref: { harnuSessionId: 'row-1' },
      at: 0,
      type: 'session.ended',
      reason: 'completed'
    })
    expect(seen.map((r) => r.address)).toEqual(['fake:n-1', 'fake:n-1'])
    expect(router.bindings()).toEqual([])
    expect(released).toEqual(['row-1'])
  })
})

describe('the pre-binding buffer', () => {
  it('a minting provider never buffers: an unbound native id routes at once', () => {
    const { router, seen } = world(true)
    router.noteLaunch('fake', 'row-1')
    router.route('fake', native('n-x', 1))
    expect(seen).toHaveLength(1)
    expect(router.bufferedEvents('fake')).toBe(0)
  })

  it('nothing is buffered while no launch awaits its identity', () => {
    const { router, seen } = world(false)
    router.route('fake', native('n-x', 1))
    expect(seen).toHaveLength(1)
  })

  it('holds early events and replays them in source order right after identity.bound', () => {
    const { router, seen } = world(false)
    router.noteLaunch('fake', 'row-1')
    router.route('fake', native('n-1', 1))
    router.route('fake', native('other', 2))
    router.route('fake', native('n-1', 3))
    expect(seen).toEqual([])
    expect(router.bufferedEvents('fake')).toBe(3)
    const out = router.route('fake', bound('row-1', 'n-1'))
    expect(out.map((r) => [r.event.type, r.event.at, r.address])).toEqual([
      ['identity.bound', 0, 'fake:n-1'],
      ['state.changed', 1, 'fake:n-1'],
      ['state.changed', 3, 'fake:n-1']
    ])
    expect(seen).toEqual(out)
    expect(router.bufferedEvents('fake')).toBe(1) // `other` still waits
    expect(router.droppedEarlyEvents('fake')).toBe(0)
  })

  it('a bound native id is never buffered again', () => {
    const { router, seen } = world(false)
    router.noteLaunch('fake', 'row-1')
    router.route('fake', bound('row-1', 'n-1'))
    router.noteLaunch('fake', 'row-2')
    router.route('fake', native('n-1', 5))
    expect(seen.map((r) => r.event.type)).toEqual(['identity.bound', 'state.changed'])
  })

  it(`caps at ${EARLY_BUFFER_MAX_EVENTS}: an overflow drops the oldest and counts it`, () => {
    const { router } = world(false)
    router.noteLaunch('fake', 'row-1')
    for (let i = 0; i < EARLY_BUFFER_MAX_EVENTS + 3; i++) router.route('fake', native('n-1', i))
    expect(router.bufferedEvents('fake')).toBe(EARLY_BUFFER_MAX_EVENTS)
    expect(router.droppedEarlyEvents('fake')).toBe(3)
    const out = router.route('fake', bound('row-1', 'n-1'))
    expect(out[1].event.at).toBe(3) // events 0..2 were the ones dropped
    expect(out).toHaveLength(EARLY_BUFFER_MAX_EVENTS + 1)
  })

  it(`expires after ${EARLY_BUFFER_MAX_AGE_MS} ms, swept on the next event, and counts it`, () => {
    const { router, seen, tick } = world(false)
    router.noteLaunch('fake', 'row-1')
    router.route('fake', native('n-1', 1))
    tick(EARLY_BUFFER_MAX_AGE_MS + 1)
    router.route('fake', native('n-1', 2))
    expect(router.bufferedEvents('fake')).toBe(1)
    expect(router.droppedEarlyEvents('fake')).toBe(1)
    router.route('fake', bound('row-1', 'n-1'))
    expect(seen.map((r) => r.event.at)).toEqual([0, 2])
  })

  it('buffers are per provider', () => {
    const { router, seen } = world(false)
    router.noteLaunch('a', 'row-1')
    router.route('b', native('n-1', 1))
    expect(seen).toHaveLength(1)
    expect(router.bufferedEvents('a')).toBe(0)
  })

  it('a throwing sink does not stop the others', () => {
    const { router, seen } = world(true)
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    router.addSink(() => {
      throw new Error('boom')
    })
    const after: RoutedEvent[] = []
    router.addSink((r) => after.push(r))
    router.route('fake', native('n-1', 1))
    expect(seen).toHaveLength(1)
    expect(after).toHaveLength(1)
    err.mockRestore()
  })
})

describe('the Claude hook fold', () => {
  it('maps the bridge failure reasons onto provider-neutral kinds', () => {
    expect(providerErrorKindOf('rate_limit')).toBe('rate_limit')
    expect(providerErrorKindOf('overloaded')).toBe('overloaded')
    expect(providerErrorKindOf('billing_error')).toBe('billing')
    expect(providerErrorKindOf('something_else')).toBe('unknown')
    expect(providerErrorKindOf(undefined)).toBe('unknown')
  })

  it('a StopFailure is a provider.error first, then its state change', () => {
    const fold = createClaudeHookFold()
    const evs = fold.fold({
      sessionId: 's',
      event: 'StopFailure',
      failureReason: 'billing_error',
      ts: 9
    })
    expect(evs.map((e) => e.type)).toEqual(['provider.error', 'state.changed'])
    expect(evs[0]).toMatchObject({ kind: 'billing', at: 9, ref: { nativeId: 's' } })
  })

  it('a SessionEnd ends the session unless it is a /clear', () => {
    const fold = createClaudeHookFold()
    const end = fold.fold({ sessionId: 's', event: 'SessionEnd', matcher: 'logout', ts: 1 })
    expect(end.map((e) => e.type)).toEqual(['state.changed', 'session.ended'])
    expect(end[1]).toMatchObject({ reason: 'completed' })
    const clear = fold.fold({ sessionId: 't', event: 'SessionEnd', matcher: 'clear', ts: 2 })
    expect(clear.map((e) => e.type)).toEqual(['state.changed'])
  })

  it('every other hook is exactly one state.changed, even when nothing moved', () => {
    const fold = createClaudeHookFold()
    const a = fold.fold({ sessionId: 's', event: 'UserPromptSubmit', ts: 1 })
    const b = fold.fold({ sessionId: 's', event: 'PreToolUse', ts: 2 })
    expect([...a, ...b].map((e) => e.type)).toEqual(['state.changed', 'state.changed'])
    fold.forget('s')
  })
})
