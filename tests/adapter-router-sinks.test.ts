/**
 * T545 F5: what `registerAdapterRouter` wires. An event an adapter emits reaches the dot
 * (`session:task-state`, through the hub) and the footer (the telemetry store) of the row that runs it.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => h.userData, getAppPath: () => h.userData },
  BrowserWindow: class {},
  ipcMain: { handle: () => {}, on: () => {} }
}))
vi.mock('../src/main/settings', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readExperimentalClientsSetting: async () => undefined
}))
vi.mock('../src/main/adapter-registry', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  knownProviders: () => ['fake-ctx'],
  cleanupDisabledClients: async () => {}
}))

import type { AdapterContext, AdapterEvent } from '../src/shared/agent-adapter'
import { registerFactoryForTests } from '../src/main/adapter-registry'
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
  unregister = registerFactoryForTests('fake-ctx', {
    make: () => ({ id: 'fake-ctx', start, probe: async () => RETURNED_MANIFEST }) as never,
    defaults: RETURNED_MANIFEST
  })
  registerAdapterRouter(() => null)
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

  expect(getTaskState('synthetic-1')?.state).toBe('working')
  expect(getTelemetryPayload().perSession).toMatchObject([
    { sessionId: 'synthetic-1', turnTokens: 1200 }
  ])
})
