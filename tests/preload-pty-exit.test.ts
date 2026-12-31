// @vitest-environment jsdom
/** What main says of a terminal's end reaches the page whole (`src/preload/index.ts`). */
import { expect, it, vi } from 'vitest'

const channels = vi.hoisted(() => new Map<string, (e: unknown, payload: unknown) => void>())
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: {
    on: (name: string, fn: (e: unknown, payload: unknown) => void) => void channels.set(name, fn),
    send: () => {},
    sendSync: () => undefined,
    invoke: async () => undefined,
    removeListener: () => {}
  },
  webFrame: {},
  webUtils: {}
}))
vi.mock('@electron-toolkit/preload', () => ({ electronAPI: {} }))

import '../src/preload/index'

it('the end of a terminal is told with everything main says of it, to that terminal alone', () => {
  const api = (window as unknown as { api: import('../src/preload/index').Api }).api
  const mine = vi.fn()
  const other = vi.fn()
  api.onPtyExit('pty-1', mine)
  api.onPtyExit('pty-2', other)
  const said = { exitCode: 1, signal: 15, reason: 'natural' as const, hostRestart: true }
  channels.get('pty:exit')!({}, { id: 'pty-1', ...said })
  expect(mine.mock.calls).toEqual([[said]])
  expect(other).not.toHaveBeenCalled()
})
