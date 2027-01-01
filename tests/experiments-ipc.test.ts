import { afterAll, describe, expect, it, vi } from 'vitest'
import { rmSync } from 'node:fs'

/** T1088 — the IPC shell: a change reaches every window. */

const hoisted = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (e: unknown, ...args: unknown[]) => unknown>(),
  windows: [] as Array<{
    destroyed: boolean
    sent: Array<[string, unknown]>
    isDestroyed(): boolean
    webContents: { send(channel: string, payload: unknown): void }
  }>
}))

vi.mock('electron', () => ({
  app: { getPath: (): string => hoisted.userData },
  BrowserWindow: { getAllWindows: () => hoisted.windows },
  ipcMain: {
    handle: (channel: string, fn: (e: unknown, ...args: unknown[]) => unknown): void => {
      hoisted.handlers.set(channel, fn)
    }
  }
}))
vi.mock('../src/shared/experiments', () => ({
  EXPERIMENTS: [{ id: 'fixture-a', nameKey: 'a', hintKey: 'b', decideBy: '2099-01-01' }]
}))

import { registerExperiments } from '../src/main/experiments-ipc'
import { isExperimentOn } from '../src/main/experiments'
import { mkRealTmp } from './helpers/tmp'

function fakeWindow(destroyed = false): (typeof hoisted.windows)[number] {
  const win = {
    destroyed,
    sent: [] as Array<[string, unknown]>,
    isDestroyed: () => win.destroyed,
    webContents: {
      send: (channel: string, payload: unknown): void => void win.sent.push([channel, payload])
    }
  }
  return win
}

hoisted.userData = mkRealTmp('harnu-experiments-ipc-')
afterAll(() => rmSync(hoisted.userData, { recursive: true, force: true }))

describe('experiments IPC', () => {
  it('pushes a change to every live window, and the main process reads it', async () => {
    hoisted.windows.push(fakeWindow(), fakeWindow(), fakeWindow(true))
    registerExperiments()
    expect(await hoisted.handlers.get('experiments:get')!({})).toEqual({
      enabled: {},
      results: {}
    })

    const after = await hoisted.handlers.get('experiments:set')!({}, 'fixture-a', true)
    const state = { enabled: { 'fixture-a': true }, results: {} }
    expect(after).toEqual(state)
    expect(hoisted.windows.map((w) => w.sent)).toEqual([
      [['experiments:changed', state]],
      [['experiments:changed', state]],
      []
    ])
    expect(isExperimentOn('fixture-a' as never)).toBe(true)
  })

  it('refuses a payload that is not an id and a boolean', async () => {
    const set = hoisted.handlers.get('experiments:set')!
    await expect(Promise.resolve(set({}, 7, true))).rejects.toThrow()
    await expect(Promise.resolve(set({}, 'fixture-a', 1))).rejects.toThrow()
  })
})
