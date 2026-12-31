/**
 * T545 F5: what `registerAdapterRouter` wires. An event an adapter emits reaches the dot
 * (`session:task-state`, through the hub) and the footer (the telemetry store) of the row that runs it.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  userData: '',
  rekeyed: {} as Record<string, string>,
  handlers: {} as Record<string, () => unknown>
}))
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => h.userData, getAppPath: () => h.userData },
  BrowserWindow: class {},
  ipcMain: {
    handle: (name: string, fn: () => unknown) => void (h.handlers[name] = fn),
    on: () => {}
  }
}))
vi.mock('../src/main/settings', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readExperimentalClientsSetting: async () => undefined
}))
vi.mock('../src/main/pty', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveSessionAlias: (key: string) => h.rekeyed[key] ?? key
}))
vi.mock('../src/main/adapter-registry', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  knownProviders: () => ['fake-ctx', 'fake-minted'],
  cleanupDisabledClients: async () => {}
}))

import type { AdapterContext, AdapterEvent } from '../src/shared/agent-adapter'
import { registerFactoryForTests } from '../src/main/adapter-registry'
import {
  releaseAdapterBinding,
  resetAdapterRouterForTests,
  routeAdapterEvent
} from '../src/main/adapter-router'
import { registerAdapterRouter } from '../src/main/adapter-router-ipc'
import { getTaskState } from '../src/main/detect/task-state-hub'
import { getTelemetryPayload } from '../src/main/telemetry-store'
import { RETURNED_MANIFEST } from './fakes/returned-id-adapter'

let unregister = (): void => {}
afterEach(() => {
  unregister()
  rmSync(h.userData, { recursive: true, force: true })
})

it("an adapter's state and tokens reach the row that runs the session", async () => {
  h.userData = mkdtempSync(join(realTmpdir(), 'router-sinks-'))
  const start = vi.fn(async (_ctx: AdapterContext) => {})
  // A second client, that runs on the id Harnu gives it.
  const startMinted = vi.fn(async (_ctx: AdapterContext) => {})
  const minted = { ...RETURNED_MANIFEST, provider: 'fake-minted', mintsSessionId: true }
  const undo = [
    registerFactoryForTests('fake-ctx', {
      make: () => ({ id: 'fake-ctx', start, probe: async () => RETURNED_MANIFEST }) as never,
      defaults: RETURNED_MANIFEST
    }),
    registerFactoryForTests('fake-minted', {
      make: () => ({ id: 'fake-minted', start: startMinted, probe: async () => minted }) as never,
      defaults: minted
    })
  ]
  unregister = () => undo.forEach((fn) => fn())
  const sent: Array<[string, unknown]> = []
  const win = {
    isDestroyed: () => false,
    webContents: { send: (...args: [string, unknown]) => void sent.push(args) }
  }
  registerAdapterRouter(() => win as never)
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  const { emit } = start.mock.calls[0][0]
  const head = { ref: { harnuSessionId: 'synthetic-1', nativeId: 'n-1' }, at: Date.now() }
  const events = [
    { type: 'session.started', provider: 'fake-ctx', cwd: '/w' },
    { type: 'identity.bound', harnuSessionId: 'synthetic-1', nativeId: 'n-1' },
    { type: 'telemetry.updated', telemetry: { sessionTokens: 0 } },
    { type: 'state.changed', state: 'working' },
    { type: 'telemetry.updated', telemetry: { sessionTokens: 1200 } }
  ]
  for (const e of events) emit({ ...head, ...e } as AdapterEvent)

  expect(getTaskState('synthetic-1')).toBe('working')
  expect(getTelemetryPayload().perSession).toMatchObject([
    { sessionId: 'synthetic-1', turnTokens: 1200 }
  ])

  // The row learns that its client named the session, live and after a page reload.
  const wire = {
    harnuSessionId: 'synthetic-1',
    nativeId: 'n-1',
    address: 'fake-ctx:n-1',
    idFromClient: true
  }
  expect(sent).toContainEqual(['adapter:identity-bound', wire])
  expect(h.handlers['adapter:bindings']()).toEqual([wire])

  // An id Harnu chose may name no session yet, so the row must not resume it.
  await vi.waitFor(() => expect(startMinted).toHaveBeenCalledTimes(1))
  const ref = { harnuSessionId: 'synthetic-2', nativeId: 'm-1' }
  const emitMinted = startMinted.mock.calls[0][0].emit
  emitMinted({ ref, at: 1, type: 'session.started', provider: 'fake-minted', cwd: '/w' })
  emitMinted({ ref, at: 1, type: 'identity.bound', ...ref })
  const mintedWire = { ...ref, address: 'fake-minted:m-1', idFromClient: false }
  expect(sent).toContainEqual(['adapter:identity-bound', mintedWire])
  expect(h.handlers['adapter:bindings']()).toEqual([wire, mintedWire])

  // Its row took another key: the numbers follow it.
  h.rekeyed['synthetic-1'] = 'real-1'
  for (const telemetry of [{ sessionTokens: 1200 }, { contextPercent: 40 }]) {
    emit({ ...head, type: 'telemetry.updated', telemetry } as AdapterEvent)
  }
  expect(getTelemetryPayload().perSession).toContainEqual(
    expect.objectContaining({ sessionId: 'real-1', contextPercent: 40 })
  )

  // T545 F5, task 4.1: its terminal went on with another session: the row is named as it is now.
  const moved = { harnuSessionId: 'synthetic-1', nativeId: 'n-2' }
  emit({ ref: moved, at: 1, type: 'identity.bound', ...moved })
  const movedWire = {
    harnuSessionId: 'real-1',
    nativeId: 'n-2',
    address: 'fake-ctx:n-2',
    idFromClient: true
  }
  expect(sent.at(-1)).toEqual(['adapter:identity-bound', movedWire])
  expect(h.handlers['adapter:bindings']()).toContainEqual(movedWire)
  const signals = (): unknown[] => sent.filter(([name]) => name === 'adapter:signal')
  emit({ ref: moved, at: 2, type: 'state.changed', state: 'unknown' })
  const unknown = { harnuSessionId: 'real-1', nativeId: 'n-2', noSignal: false, unknown: true }
  expect(signals().at(-1)).toEqual(['adapter:signal', unknown])
  expect(h.handlers['adapter:signals']()).toEqual([unknown])

  // Its session is let go of: the launch's row hears it, and so does the row it has become.
  releaseAdapterBinding('synthetic-1')
  const released = sent.filter(([name]) => name === 'adapter:identity-released')
  expect(released.map(([, wire]) => wire)).toEqual([
    { harnuSessionId: 'synthetic-1' },
    { harnuSessionId: 'real-1' }
  ])

  // Claude's numbers come from its status line, never from here.
  routeAdapterEvent('claude', {
    ref: { nativeId: 'claude-1' },
    at: Date.now(),
    type: 'telemetry.updated',
    telemetry: { sessionTokens: 7 }
  })
  expect(getTelemetryPayload().perSession.map((t) => t.sessionId)).not.toContain('claude-1')
})

it('a session that ends in a conversation nothing was said in says so to its row (review of #759)', async () => {
  h.userData = mkdtempSync(join(realTmpdir(), 'router-blank-'))
  h.rekeyed = { 'synthetic-9': 'real-9' }
  resetAdapterRouterForTests() // the sinks of the test before
  const start = vi.fn(async (_ctx: AdapterContext) => {})
  unregister = registerFactoryForTests('fake-ctx', {
    make: () => ({ id: 'fake-ctx', start, probe: async () => RETURNED_MANIFEST }) as never,
    defaults: RETURNED_MANIFEST
  })
  const sent: Array<[string, Record<string, unknown>]> = []
  const webContents = { send: (...a: [string, Record<string, unknown>]) => void sent.push(a) }
  registerAdapterRouter(() => ({ isDestroyed: () => false, webContents }) as never)
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  const { emit } = start.mock.calls[0][0]
  const row = 'synthetic-9'
  /** The row's terminal goes on with `nativeId`, goes through `states`, and ends. */
  const ends = (nativeId: string, blank: boolean, states: string[]): unknown[] => {
    const ref = { harnuSessionId: row, nativeId }
    const at = { ref, at: 1 }
    emit({ ...at, type: 'identity.bound', ...ref, ...(blank ? { blank: true } : {}) })
    for (const state of states) emit({ ...at, type: 'state.changed', state } as AdapterEvent)
    sent.length = 0
    emit({ ...at, type: 'session.ended', reason: 'exit' } as AdapterEvent)
    return sent.flatMap(([name, wire]) => (name === 'adapter:identity-released' ? [wire] : []))
  }
  const both = (over: object): unknown[] =>
    [row, 'real-9'].map((harnuSessionId) => ({ harnuSessionId, ...over }))
  expect(ends('n-1', true, ['idle'])).toEqual(both({ blank: true }))
  expect(ends('n-2', true, ['idle', 'working', 'idle'])).toEqual(both({}))
  // Harnu lost it: a turn can have gone by unseen.
  expect(ends('n-3', true, ['idle', 'unknown'])).toEqual(both({}))
  expect(ends('n-4', false, ['idle'])).toEqual(both({}))
})

it('a session its client does not list yet is looked for when it starts or ends a turn (T545 F5)', async () => {
  h.userData = mkdtempSync(join(realTmpdir(), 'router-list-'))
  h.rekeyed = {}
  resetAdapterRouterForTests() // the sinks of the test before
  const start = vi.fn(async (_ctx: AdapterContext) => {})
  const undo = registerFactoryForTests('fake-ctx', {
    make: () => ({ id: 'fake-ctx', start, probe: async () => RETURNED_MANIFEST }) as never,
    defaults: RETURNED_MANIFEST
  })
  unregister = undo
  const refresh = vi.spyOn(await import('../src/main/adapter-sessions'), 'refreshAdapterSessions')
  registerAdapterRouter(() => null)
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  const { emit } = start.mock.calls[0][0]
  const ref = { harnuSessionId: 'synthetic-9', nativeId: 'n-9' }
  const state = (s: string, at = ref): void =>
    emit({ ref: at, at: 1, type: 'state.changed', state: s } as AdapterEvent)
  emit({ ref, at: 1, type: 'identity.bound', ...ref })
  refresh.mockClear()
  state('working')
  state('idle')
  expect(refresh.mock.calls).toEqual([
    ['fake-ctx', { fresh: true }],
    ['fake-ctx', { fresh: true }]
  ])
  h.rekeyed['synthetic-9'] = 'n-9'
  state('working')
  expect(refresh).toHaveBeenCalledTimes(2)
})
