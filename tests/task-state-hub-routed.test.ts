/**
 * T545 F5: the state of a client that has no hooks reaches the hub through the router, and from there
 * everything that reads a session's state. A client with hooks is not told twice.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HookTaskEvent } from '../src/main/detect/task-state-hub'
import type { AdapterEvent } from '../src/shared/agent-adapter'

vi.mock('electron', () => ({
  app: { getPath: () => '/ud', getVersion: () => '9.9.9' },
  ipcMain: { handle: () => {}, on: () => {} }
}))
vi.mock('../src/main/experimental-clients', async (original) => ({
  ...(await original<typeof import('../src/main/experimental-clients')>()),
  isClientEnabled: () => true
}))

import {
  addTaskEventObserver,
  configureHub,
  getTaskState,
  getTaskStates,
  observeRouted,
  resetHubForTests,
  taskStatesOfLive
} from '../src/main/detect/task-state-hub'
import { sessionAddress } from '../src/main/adapter-router'

let sends: Array<{ channel: string; payload: Record<string, unknown> }>
let observed: HookTaskEvent[]
let keys: Record<string, string>
const win = (() => ({
  isDestroyed: () => false,
  webContents: {
    send: (channel: string, payload: Record<string, unknown>) =>
      void sends.push({ channel, payload })
  }
})) as never

beforeEach(() => {
  resetHubForTests()
  sends = []
  observed = []
  keys = {}
  addTaskEventObserver((e) => void observed.push(e))
})

const REF = { harnuSessionId: 'synthetic-1', nativeId: 'thr-1' }
type Body = AdapterEvent extends infer E
  ? E extends AdapterEvent
    ? Omit<E, 'ref' | 'at'>
    : never
  : never
const route = (body: Body, provider = 'codex', ref: AdapterEvent['ref'] = REF): void =>
  observeRouted(
    {
      provider,
      address: ref.nativeId ? sessionAddress(provider, ref.nativeId) : '',
      event: { ref, at: 7, ...body } as AdapterEvent
    },
    win,
    (row) => keys[row] ?? row
  )
const state = (s: 'working' | 'needs-input' | 'idle' | 'failed' | 'unknown'): Body => ({
  type: 'state.changed',
  state: s
})

describe('a client without hooks', () => {
  it('its state is kept and forwarded once, under the row’s own key', () => {
    route(state('working'))
    expect(getTaskState('synthetic-1')).toBe('working')
    expect([...getTaskStates().keys()]).toEqual(['synthetic-1'])
    expect(sends).toEqual([
      {
        channel: 'claude:hook',
        payload: { sessionId: 'synthetic-1', taskState: 'working', event: 'state.changed', ts: 7 }
      }
    ])
    // An observer names it by its address, as for a client with hooks (review of #528).
    expect(observed).toEqual([
      { sessionId: 'codex:thr-1', taskState: 'working', event: 'state.changed', ts: 7 }
    ])
    expect(getTaskState('codex:thr-1')).toBeUndefined() // no binding here: the row is not its id
    expect(taskStatesOfLive(new Set(['synthetic-1']))).toEqual({
      'synthetic-1': 'working',
      'codex:thr-1': 'working'
    })
  })

  it('a row that was re-keyed is named by the key it has now', () => {
    keys['synthetic-1'] = 'thr-1'
    route(state('needs-input'))
    expect(getTaskState('thr-1')).toBe('needs-input')
    expect(sends[0].payload.sessionId).toBe('thr-1')
  })

  it('a session Harnu did not launch is kept under the key of its listed row', () => {
    route(state('working'), 'codex', { nativeId: 'thr-7' })
    expect([...getTaskStates().keys()]).toEqual(['thr-7'])
    expect(getTaskState('codex:thr-7')).toBe('working')
  })

  it.each([
    ['rate_limit', 'rate_limit'],
    ['overloaded', 'overloaded'],
    ['billing', 'billing_error'],
    ['auth', 'unknown']
  ] as const)('a failure of kind %s says %s', (kind, failureReason) => {
    route({ type: 'provider.error', kind })
    expect(sends).toEqual([])
    route(state('failed'))
    expect(sends).toHaveLength(1)
    expect(sends[0].payload).toMatchObject({ taskState: 'failed', failureReason })
    expect(observed[0]).toMatchObject({ taskState: 'failed', failureReason })
  })

  it('a reason is spent with its state', () => {
    route({ type: 'provider.error', kind: 'overloaded' })
    route(state('working'))
    route(state('failed'))
    expect(sends.at(-1)!.payload).toMatchObject({ failureReason: 'unknown' })
  })

  it('a state nobody knows is not a state: the last one is dropped and nothing is claimed', () => {
    route(state('working'))
    route(state('unknown'))
    expect(getTaskState('synthetic-1')).toBeUndefined()
    expect(sends).toHaveLength(1)
    expect(observed).toHaveLength(1)
  })

  it('the end of the session drops its state', () => {
    route(state('working'))
    route({ type: 'session.ended', reason: 'closed' } as Body)
    expect(getTaskStates().size).toBe(0)
  })

  it('a parked session stays as it is', () => {
    configureHub({ isHibernated: (id) => id === 'synthetic-1' })
    route(state('working'))
    expect(getTaskStates().size).toBe(0)
    expect(sends).toEqual([])
  })

  it('an observer that throws stops nobody else', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    addTaskEventObserver(() => {
      throw new Error('boom')
    })
    route(state('working'))
    expect(sends).toHaveLength(1)
  })
})

it.each(['claude', 'copilot'])('%s has hooks: its state comes through them alone', (provider) => {
  route(state('working'), provider)
  expect(getTaskStates().size).toBe(0)
  expect(sends).toEqual([])
  expect(observed).toEqual([])
})
