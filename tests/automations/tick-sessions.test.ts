import { beforeEach, describe, expect, it } from 'vitest'
import {
  isTickSession,
  noteTickSession,
  resetTickSessionsForTests,
  tickSessions,
  watchTickSessions,
  TICK_SESSIONS_CAP
} from '../../src/main/automations/tick-sessions'
import type { BindingView } from '../../src/main/companion/session-table'

type Fn = (b: BindingView) => void

function fakeHost(): {
  host: Parameters<typeof watchTickSessions>[0]
  hello: Fn
  change: Fn
  offs: () => number
} {
  let hello: Fn = () => undefined
  let change: Fn = () => undefined
  let off = 0
  const host = {
    bus: {
      on: (type: string, fn: Fn) => {
        if (type === 'hello') hello = fn
        return () => void off++
      }
    },
    onBindingChange: (fn: Fn) => {
      change = fn
      return () => void off++
    }
  } as unknown as Parameters<typeof watchTickSessions>[0]
  return { host, hello: (b) => hello(b), change: (b) => change(b), offs: () => off }
}

const view = (sid: string, tick: boolean): BindingView =>
  ({
    sid,
    trust: tick ? 'tick' : 'operator',
    owner: tick ? { kind: 'tick', workerId: 'w1', runId: 'r1' } : { kind: 'pty', ptyId: 'p1' }
  }) as unknown as BindingView

describe('tick sessions (R-7)', () => {
  beforeEach(() => resetTickSessionsForTests())

  it('records a session an automation run started, on its first hello', () => {
    const f = fakeHost()
    watchTickSessions(f.host)
    f.hello(view('sid-tick', true))
    f.hello(view('sid-op', false))
    expect(isTickSession('sid-tick')).toBe(true)
    expect(isTickSession('sid-op')).toBe(false)
  })

  it('follows a tick session that rebinds to a new id', () => {
    const f = fakeHost()
    watchTickSessions(f.host)
    f.hello(view('sid-a', true))
    f.change(view('sid-b', true))
    expect([...tickSessions()].sort()).toEqual(['sid-a', 'sid-b'])
  })

  it('unsubscribes both listeners', () => {
    const f = fakeHost()
    watchTickSessions(f.host)()
    expect(f.offs()).toBe(2)
  })

  it('keeps at most the cap, oldest out', () => {
    for (let i = 0; i <= TICK_SESSIONS_CAP; i++) noteTickSession(`s${i}`)
    expect(tickSessions().size).toBe(TICK_SESSIONS_CAP)
    expect(isTickSession('s0')).toBe(false)
    expect(isTickSession(`s${TICK_SESSIONS_CAP}`)).toBe(true)
  })
})
