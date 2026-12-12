/**
 * T545 E1: a client that returns its own session id is bound from its first hook (ADR-0028 §2).
 *
 * End to end through the real pieces, with no client installed: the fake returned-id adapter in the
 * registry, the process-wide router, the hook bridge's provider route over a real loopback socket,
 * and the task-state hub. The launch names only its row; the first hook that carries the row id the
 * launch put in the environment binds it to `fake-returned:<conversationId>`; earlier hooks replay in
 * order; a post that fails the bridge's token check, or names a row Harnu is not awaiting, binds
 * nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { request } from 'node:http'

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false } }))

import { handleBridgeEvent, startHookServer } from '../src/main/hook-bridge'
import { adapterFor, registerFactoryForTests } from '../src/main/adapter-registry'
import {
  adapterBindings,
  addDropSink,
  addRouterSink,
  EARLY_BUFFER_MAX_EVENTS,
  routeAdapterEvent,
  startAdapterRouter,
  type RoutedEvent
} from '../src/main/adapter-router'
import { getTaskState, resetHubForTests } from '../src/main/detect/task-state-hub'
import { createSignalMonitor, type SessionSignalWire } from '../src/main/session-signal'
import {
  createReturnedIdAdapter,
  RETURNED_MANIFEST,
  RETURNED_PROVIDER_ID,
  RETURNED_ROW_ENV,
  returnedHookBody,
  type ReturnedIdAdapter
} from './fakes/returned-id-adapter'

const TOKEN = 'returned-id-token'
const P = RETURNED_PROVIDER_ID

function post(port: number, path: string, body: unknown): Promise<number> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body)
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }
      },
      (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode ?? 0))
      }
    )
    req.on('error', reject)
    req.write(data)
    req.end()
  })
}

let unregister: () => void = () => {}
let close: () => Promise<void> = async () => {}
let port = 0
let adapter: ReturnedIdAdapter
const routed: RoutedEvent[] = []

beforeEach(async () => {
  resetHubForTests()
  unregister = registerFactoryForTests(P, {
    make: () => createReturnedIdAdapter(),
    defaults: RETURNED_MANIFEST
  })
  await startAdapterRouter([P], {
    dataDir: '',
    log: { info: () => {}, warn: () => {}, error: () => {} }
  } as never)
  adapter = adapterFor(P) as ReturnedIdAdapter
  routed.length = 0
  addRouterSink((r) => routed.push(r))
  const s = await startHookServer((ev) => handleBridgeEvent(ev, () => null), TOKEN, {
    getMode: () => 'off',
    agentHooks: (provider) => (provider === P ? adapter : null)
  })
  port = s.port
  close = s.close
})

afterEach(async () => {
  await close()
  unregister()
  resetHubForTests()
})

async function launch(row: string): Promise<Record<string, string>> {
  const { spec } = await adapter.launch({ harnuSessionId: row, cwd: '/w', prompt: 'hi' })
  return spec.env
}

const hook = (event: string, conversationId: string, row?: string, token = TOKEN) =>
  post(port, `/agent/${P}/${token}/${event}`, returnedHookBody(conversationId, row))

describe('binding a returned-id session from its first hook', () => {
  it('the first hook that carries the row binds it to provider:nativeId', async () => {
    const env = await launch('synthetic-row-1')
    expect(adapterBindings()).toEqual([])
    expect(await hook('SessionStart', 'conv-1', env[RETURNED_ROW_ENV])).toBe(200)
    expect(adapterBindings()).toEqual([
      { provider: P, harnuSessionId: 'synthetic-row-1', nativeId: 'conv-1' }
    ])
    const bound = routed.find((r) => r.event.type === 'identity.bound')
    expect(bound).toMatchObject({ provider: P, address: `${P}:conv-1` })
    expect(getTaskState(`${P}:conv-1`)).toBe('working')
  })

  it('hooks that name only the native id before the binding replay in order, then the binding hook', async () => {
    await launch('synthetic-row-1')
    expect(await hook('PreInvocation', 'conv-1')).toBe(200)
    expect(await hook('Stop', 'conv-1')).toBe(200)
    // Buffered: nothing is routed for the native id and no state is kept yet.
    expect(routed.filter((r) => r.address === `${P}:conv-1`)).toEqual([])
    expect(getTaskState(`${P}:conv-1`)).toBeUndefined()
    await hook('PreToolUse', 'conv-1', 'synthetic-row-1')
    const mine = routed.filter((r) => r.address === `${P}:conv-1`)
    expect(mine.map((r) => [r.event.type, (r.event as { state?: string }).state])).toEqual([
      ['identity.bound', undefined],
      ['state.changed', 'working'],
      ['state.changed', 'idle'],
      ['state.changed', 'working']
    ])
    expect(getTaskState(`${P}:conv-1`)).toBe('working')
  })

  it('a replayed Stop is the state kept when the binding hook moves none', async () => {
    await launch('synthetic-row-1')
    await hook('Stop', 'conv-1')
    await hook('Notification', 'conv-1', 'synthetic-row-1')
    expect(adapterBindings()).toHaveLength(1)
    expect(getTaskState(`${P}:conv-1`)).toBe('idle')
  })

  it('a post with a bad token is refused before it can bind', async () => {
    await launch('synthetic-row-1')
    expect(await hook('SessionStart', 'conv-1', 'synthetic-row-1', 'forged-token')).toBe(403)
    expect(adapterBindings()).toEqual([])
  })

  it('a forged row id binds nothing, and a replayed one never rebinds', async () => {
    await launch('synthetic-row-1')
    await launch('synthetic-row-2')
    expect(await hook('SessionStart', 'conv-1', 'synthetic-not-launched')).toBe(200)
    expect(adapterBindings()).toEqual([])
    await hook('SessionStart', 'conv-1', 'synthetic-row-1')
    // The same body again, and the same native id claiming the other awaiting row.
    await hook('SessionStart', 'conv-1', 'synthetic-row-1')
    await hook('SessionStart', 'conv-1', 'synthetic-row-2')
    // And the bound row claiming another native id.
    await hook('SessionStart', 'conv-9', 'synthetic-row-1')
    expect(adapterBindings()).toEqual([
      { provider: P, harnuSessionId: 'synthetic-row-1', nativeId: 'conv-1' }
    ])
  })

  it('a row whose process ended before its first hook binds nothing', async () => {
    await launch('synthetic-row-1')
    routeAdapterEvent(P, {
      ref: { harnuSessionId: 'synthetic-row-1' },
      at: Date.now(),
      type: 'session.ended',
      reason: 'natural'
    })
    await hook('SessionStart', 'conv-1', 'synthetic-row-1')
    expect(adapterBindings()).toEqual([])
  })

  it('a resume binds at launch, before any hook', async () => {
    await adapter.resume!({ harnuSessionId: 'row-r', cwd: '/w', nativeId: 'conv-r' })
    expect(adapterBindings()).toEqual([
      { provider: P, harnuSessionId: 'row-r', nativeId: 'conv-r' }
    ])
  })
})

describe('an overflow before the binding', () => {
  it('drops the oldest, shows "no signal" on the awaiting row, and still binds and replays the rest', async () => {
    const signals: SessionSignalWire[] = []
    const monitor = createSignalMonitor({
      deadlineMs: () => 60_000,
      setTimer: () => 0,
      clearTimer: () => {},
      onChange: (w) => signals.push(w)
    })
    addRouterSink((r) => monitor.observe(r))
    addDropSink((_p, rows) => monitor.noteDropped(rows))
    await launch('synthetic-row-1')
    for (let i = 0; i <= EARLY_BUFFER_MAX_EVENTS; i++) {
      routeAdapterEvent(P, {
        ref: { nativeId: 'conv-1' },
        at: i,
        type: 'state.changed',
        state: 'working'
      })
    }
    expect(signals).toEqual([{ harnuSessionId: 'synthetic-row-1', noSignal: true, unknown: false }])
    await hook('Stop', 'conv-1', 'synthetic-row-1')
    const replayed = routed.filter(
      (r) => r.address === `${P}:conv-1` && r.event.type === 'state.changed'
    )
    expect(replayed).toHaveLength(EARLY_BUFFER_MAX_EVENTS + 1) // 512 replayed + the Stop itself
    expect(replayed[0].event.at).toBe(1) // event 0 was the one dropped
    expect(signals.at(-1)).toMatchObject({ noSignal: false, nativeId: 'conv-1' })
  })
})

describe('the router before a probe lands', () => {
  it('Copilot and Claude route an unbound native id at once, as before', () => {
    // No probe has run in this file: the declared defaults decide.
    for (const provider of ['copilot', 'claude']) {
      routeAdapterEvent(provider, {
        ref: { harnuSessionId: `row-${provider}` },
        at: 1,
        type: 'session.started',
        provider,
        cwd: '/w'
      })
      const out = routeAdapterEvent(provider, {
        ref: { nativeId: `n-${provider}` },
        at: 2,
        type: 'state.changed',
        state: 'working'
      })
      expect(out).toHaveLength(1)
    }
  })
})
