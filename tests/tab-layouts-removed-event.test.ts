// @vitest-environment jsdom
/**
 * Tabs shell S-5 (delta 1): removing a folder from Harnu removes its layout for good. Main drops it from
 * `tab-layouts.json` and tells the windows which folders went; the renderer forgets them, so its next change cannot
 * write the layout back. A shelved worktree never reaches `removeTabLayouts`, so it keeps its layout.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

const h = vi.hoisted(() => ({ userDataDir: '', sent: [] as Array<[string, unknown]> }))
vi.mock('electron', () => ({
  app: { getPath: (): string => h.userDataDir },
  ipcMain: { handle: (): void => {}, on: (): void => {} },
  BrowserWindow: {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        webContents: {
          send: (channel: string, payload: unknown) => h.sent.push([channel, payload])
        }
      }
    ]
  }
}))

import { removeTabLayouts, resetTabLayoutsStoreForTest } from '../src/main/tab-layouts-store'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { createLayout, openTab } from '../src/renderer/src/lib/tab-layout'
import { realTmpdir } from './helpers/tmp'

const A = '/work/acme'
const B = '/work/portal'

beforeEach(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-tablayouts-removed-'))
  h.sent = []
  resetTabLayoutsStoreForTest()
})
afterEach(async () => {
  resetTabLayoutsStoreForTest()
  delete (window as unknown as { api?: unknown }).api
  await fs.rm(h.userDataDir, { recursive: true, force: true })
})

describe('a removed folder loses its layout in the renderer too', () => {
  it('main tells every window which folders lost their layout', () => {
    removeTabLayouts([A, B])
    expect(h.sent).toEqual([['tabLayouts:removed', [A, B]]])
  })

  it('the renderer forgets a removed folder, so nothing writes its layout back', async () => {
    let removed: ((folders: string[]) => void) | null = null
    const saved = new Map<string, unknown>([
      [A, openTab(createLayout(), { kind: 'session', target: 's1' })]
    ])
    const api = {
      tabLayoutsGet: vi.fn(async (folder: string) => saved.get(folder) ?? null),
      tabLayoutsSet: vi.fn((folder: string, layout: unknown) => void saved.set(folder, layout)),
      onTabLayoutsRemoved: (cb: (folders: string[]) => void) => {
        removed = cb
        return () => {}
      }
    }
    ;(window as unknown as { api: unknown }).api = api
    setActivePinia(createPinia())
    const tabs = useTabsStore()
    await tabs.load(A)
    expect(Object.keys(tabs.layoutOf(A).tabs)).toHaveLength(1)

    // Main dropped the layout from the file and says so.
    saved.delete(A)
    expect(removed).not.toBeNull()
    removed!([A])
    expect(tabs.layouts[A]).toBeUndefined()

    // Back on screen later (its sessions are still on disk), the folder starts from an empty layout.
    await tabs.load(A)
    expect(Object.keys(tabs.layoutOf(A).tabs)).toHaveLength(0)
    expect(saved.has(A)).toBe(false)
  })
})
