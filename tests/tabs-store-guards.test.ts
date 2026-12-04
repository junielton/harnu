// @vitest-environment jsdom
/**
 * Tabs shell S-1 — the renderer store never replaces a saved layout with one it did not read: a folder's side panes
 * that could not be read are not marked as imported, and a change to a folder not loaded yet is refused.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { ipcFn } from './helpers/ipc-clone'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { createLayout, openTab } from '../src/renderer/src/lib/tab-layout'

const A = '/work/acme'

describe('the tabs store keeps saved layouts it has not read', () => {
  let saved: Record<string, unknown>
  let helpersGet: ReturnType<typeof vi.fn>

  beforeEach(() => {
    setActivePinia(createPinia())
    saved = {}
    helpersGet = vi.fn(async () => {
      throw new Error('ipc down')
    })
    ;(window as unknown as { api: unknown }).api = {
      tabLayoutsGet: ipcFn(async (folder: string) => saved[folder] ?? null),
      tabLayoutsSet: ipcFn((folder: string, layout: unknown) => {
        saved[folder] = layout
      }),
      helpersGet
    }
  })

  it('side panes that could not be read are not marked as imported, and import once they can be', async () => {
    const tabs = useTabsStore()
    expect(await tabs.importHelperPanes(A)).toBe(false)
    expect(tabs.layoutOf(A).importedHelpers).toBeUndefined()
    expect(saved[A]).toBeUndefined()

    helpersGet.mockImplementation(async () => ({
      splitVisible: true,
      splitRatio: 0.5,
      panes: [{ id: 'h-shell', type: 'shell', cwd: A, ratio: 1 }]
    }))
    expect(await tabs.importHelperPanes(A)).toBe(true)
    expect(tabs.layoutOf(A).tabs['h-shell']).toBeDefined()
  })

  it('a failed read leaves the folder not loaded: no change is saved, and the next load reads again', async () => {
    const stored = { ...createLayout(), importedHelpers: true }
    saved[A] = stored
    const get = vi.fn(async (folder: string) => saved[folder] ?? null)
    get.mockImplementationOnce(async () => {
      throw new Error('ipc down')
    })
    ;(window as unknown as { api: Record<string, unknown> }).api.tabLayoutsGet = get
    const tabs = useTabsStore()

    await expect(tabs.load(A)).rejects.toThrow()
    expect(() => tabs.update(A, (l) => openTab(l, { kind: 'terminal', target: null }))).toThrow(
      /load the layout/
    )
    expect(saved[A]).toBe(stored)

    expect((await tabs.load(A)).importedHelpers).toBe(true)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('a change to a folder whose layout was never loaded is refused and saves nothing', async () => {
    const tabs = useTabsStore()
    expect(() => tabs.update(A, (l) => openTab(l, { kind: 'terminal', target: null }))).toThrow(
      /load the layout/
    )
    expect(saved[A]).toBeUndefined()
  })
})
