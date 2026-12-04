// @vitest-environment jsdom
/**
 * Tabs shell S-1 (AC-4) — the side panes of a folder in `helpers.json` are imported once and the file stays byte for
 * byte the same; a pane closed afterwards does not return, and main restores each folder's browsers from the right
 * file (spec "Saved layout", ADR 0027).
 *
 * The first part drives the renderer store over stubbed IPC. The second wires the same store to the real main-process
 * stores over a temp `userData`, so the import, the file and the boot restore are checked end to end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { ipcFn } from './helpers/ipc-clone'

const h = vi.hoisted(() => ({ userDataDir: '' }))
vi.mock('electron', () => ({
  app: { getPath: (): string => h.userDataDir },
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

import { useTabsStore } from '../src/renderer/src/stores/tabs'
import {
  checkLayout,
  closeTab,
  createLayout,
  groupsInOrder,
  openTab,
  type TabLayout
} from '../src/renderer/src/lib/tab-layout'
import {
  flushTabLayouts,
  resetTabLayoutsStoreForTest,
  tabLayoutsStore
} from '../src/main/tab-layouts-store'
import { getHelpersForWorktree, readHelpers } from '../src/main/helpers-store'
import { pickRestoreStacks, runRestore } from '../src/main/browser/restore-run'
import { realTmpdir } from './helpers/tmp'

const A = '/work/acme'
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e'

const helperState = (folder: string) => ({
  splitVisible: true,
  splitRatio: 0.6,
  panes: [
    { id: 'h-shell', type: 'shell', cwd: folder, ratio: 0.2 },
    { id: 'h-claude', type: 'claude', cwd: folder, ratio: 0.2, sessionId: SESSION },
    {
      id: 'h-notes',
      type: 'markdown',
      cwd: folder,
      ratio: 0.2,
      filePath: `${folder}/README.md`
    },
    {
      id: 'h-web',
      type: 'browser',
      cwd: folder,
      ratio: 0.2,
      payload: { url: 'http://localhost:5173', openedBy: 'operator' }
    },
    // Retired or never persisted kinds are not tabs.
    { id: 'h-mission', type: 'mission', cwd: folder, ratio: 0.1 },
    { id: 'h-fork', type: 'claude-fork-pending', cwd: folder, ratio: 0.1 }
  ]
})

describe('old panes are imported once', () => {
  describe('in the renderer store', () => {
    let saved: Record<string, unknown>
    let helpers: unknown
    let api: Record<string, ReturnType<typeof vi.fn>>

    beforeEach(() => {
      setActivePinia(createPinia())
      saved = {}
      helpers = helperState(A)
      api = {
        tabLayoutsGet: ipcFn(async (folder: string) => saved[folder] ?? null),
        tabLayoutsSet: ipcFn((folder: string, layout: unknown) => {
          saved[folder] = layout
        }),
        helpersGet: ipcFn(async () => helpers),
        helpersSet: ipcFn(async () => undefined),
        helpersRemoveWorktree: ipcFn(async () => undefined)
      } as unknown as Record<string, ReturnType<typeof vi.fn>>
      ;(window as unknown as { api: unknown }).api = api
    })

    it('the panes become the tabs of a right-hand group, keep their ids, and the import is recorded', async () => {
      const tabs = useTabsStore()
      expect(await tabs.importHelperPanes(A)).toBe(true)
      const l = tabs.layoutOf(A)
      expect(checkLayout(l)).toEqual([])
      const groups = groupsInOrder(l)
      expect(groups).toHaveLength(2)
      expect(l.root).toMatchObject({ type: 'split', direction: 'row', ratio: 0.6 })
      expect(groups[1]!.tabOrder).toEqual(['h-shell', 'h-claude', 'h-notes', 'h-web'])
      expect(l.tabs['h-shell']).toMatchObject({ kind: 'terminal' })
      expect(l.tabs['h-claude']).toMatchObject({ kind: 'session', target: SESSION })
      expect(l.tabs['h-notes']).toMatchObject({ kind: 'file', target: `${A}/README.md` })
      expect(l.tabs['h-web']).toMatchObject({
        kind: 'browser',
        payload: { url: 'http://localhost:5173', openedBy: 'operator' }
      })
      // The import does not move the operator: the group they used stays the active one.
      expect(l.activeGroupId).toBe(groups[0]!.id)
      expect((saved[A] as TabLayout).importedHelpers).toBe(true)
      expect(saved[A]).toEqual(JSON.parse(JSON.stringify(l)))
    })

    it('a second import adds nothing, also from a fresh store that reads the saved layout', async () => {
      const tabs = useTabsStore()
      await tabs.importHelperPanes(A)
      const writes = api.tabLayoutsSet!.mock.calls.length
      expect(await tabs.importHelperPanes(A)).toBe(false)
      setActivePinia(createPinia())
      const fresh = useTabsStore()
      expect(await fresh.importHelperPanes(A)).toBe(false)
      expect(Object.keys(fresh.layoutOf(A).tabs)).toHaveLength(4)
      expect(api.tabLayoutsSet!.mock.calls.length).toBe(writes)
    })

    it('a pane closed after the import does not come back', async () => {
      const tabs = useTabsStore()
      await tabs.importHelperPanes(A)
      tabs.update(A, (l) => closeTab(l, 'h-notes'))
      setActivePinia(createPinia())
      const fresh = useTabsStore()
      await fresh.importHelperPanes(A)
      expect(fresh.layoutOf(A).tabs['h-notes']).toBeUndefined()
      expect(Object.keys(fresh.layoutOf(A).tabs).sort()).toEqual(['h-claude', 'h-shell', 'h-web'])
    })

    it('a session that already has a tab is not imported twice', async () => {
      saved[A] = JSON.parse(
        JSON.stringify(openTab(createLayout(), { kind: 'session', target: SESSION }))
      )
      const tabs = useTabsStore()
      await tabs.importHelperPanes(A)
      const l = tabs.layoutOf(A)
      expect(checkLayout(l)).toEqual([])
      expect(Object.values(l.tabs).filter((t) => t.kind === 'session')).toHaveLength(1)
      expect(groupsInOrder(l)[1]!.tabOrder).toEqual(['h-shell', 'h-notes', 'h-web'])
    })

    it('a folder without side panes is only marked as imported', async () => {
      helpers = null
      const tabs = useTabsStore()
      await tabs.importHelperPanes(A)
      expect(groupsInOrder(tabs.layoutOf(A))).toHaveLength(1)
      expect((saved[A] as TabLayout).importedHelpers).toBe(true)
      helpers = helperState(A)
      expect(await tabs.importHelperPanes(A)).toBe(false)
    })

    it('never writes helpers.json', async () => {
      const tabs = useTabsStore()
      await tabs.importHelperPanes(A)
      tabs.update(A, (l) => closeTab(l, 'h-web'))
      expect(api.helpersSet).not.toHaveBeenCalled()
      expect(api.helpersRemoveWorktree).not.toHaveBeenCalled()
    })
  })

  describe('with the real files', () => {
    let acme = ''
    let portal = ''

    beforeEach(async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-tabs-import-ud-'))
      acme = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-tabs-import-acme-'))
      portal = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-tabs-import-portal-'))
      resetTabLayoutsStoreForTest()
      setActivePinia(createPinia())
      const store = tabLayoutsStore
      ;(window as unknown as { api: unknown }).api = {
        tabLayoutsGet: ipcFn(async (folder: string) => store().get(folder)),
        tabLayoutsSet: ipcFn((folder: string, layout: unknown) => {
          store().set(folder, layout)
        }),
        helpersGet: ipcFn(async (args: { worktreePath: string }) =>
          getHelpersForWorktree(args.worktreePath)
        )
      }
    })
    afterEach(async () => {
      resetTabLayoutsStoreForTest()
      for (const dir of [h.userDataDir, acme, portal]) {
        await fs.rm(dir, { recursive: true, force: true })
      }
      vi.restoreAllMocks()
    })

    it('helpers.json stays byte for byte the same, and each folder restores its browsers from the right file', async () => {
      const browserPane = (id: string, folder: string, url: string) => ({
        id,
        type: 'browser',
        cwd: folder,
        ratio: 0.5,
        payload: { url, openedBy: 'operator' }
      })
      const helpersFile = path.join(h.userDataDir, 'helpers.json')
      await fs.writeFile(
        helpersFile,
        JSON.stringify({
          version: 1,
          byWorktree: {
            [acme]: {
              splitVisible: true,
              splitRatio: 0.5,
              panes: [
                browserPane('h-acme-1', acme, 'http://localhost:3000'),
                browserPane('h-acme-2', acme, 'http://localhost:3001')
              ]
            },
            [portal]: {
              splitVisible: true,
              splitRatio: 0.5,
              panes: [browserPane('h-portal-1', portal, 'http://localhost:4000')]
            }
          }
        })
      )
      const old = new Date('2026-01-01T00:00:00Z')
      await fs.utimes(helpersFile, old, old)
      const bytesBefore = await fs.readFile(helpersFile)
      const mtimeBefore = (await fs.stat(helpersFile)).mtimeMs

      // The renderer imports acme's panes, then the operator closes one of them; portal is never imported.
      const tabs = useTabsStore()
      expect(await tabs.importHelperPanes(acme)).toBe(true)
      tabs.update(acme, (l) => closeTab(l, 'h-acme-2'))
      flushTabLayouts()

      expect((await fs.readFile(helpersFile)).equals(bytesBefore)).toBe(true)
      expect((await fs.stat(helpersFile)).mtimeMs).toBe(mtimeBefore)
      const onDisk = JSON.parse(
        await fs.readFile(path.join(h.userDataDir, 'tab-layouts.json'), 'utf8')
      ) as { byFolder: Record<string, TabLayout> }
      expect(onDisk.byFolder[acme]!.importedHelpers).toBe(true)

      // The next boot: a new main reads both files.
      resetTabLayoutsStoreForTest()
      const helperStacks = Object.entries((await readHelpers()).byWorktree).map(
        ([worktreePath, state]) => ({ worktreePath, panes: state.panes ?? [] })
      )
      const applied: Array<{ folder: string; paneId: string; url: string }> = []
      await runRestore({
        readStacks: async () => pickRestoreStacks(helperStacks, tabLayoutsStore().browserStacks()),
        readProjects: async () => [
          { path: acme, worktrees: [] },
          { path: portal, worktrees: [] }
        ],
        isDirectory: () => true,
        hasGit: () => false,
        isBlocked: () => false,
        now: () => 1,
        apply: ({ rec }) =>
          void applied.push({
            folder: rec.folder,
            paneId: rec.paneId,
            url: String(rec.tabs[0]?.discarded?.url ?? '')
          })
      })
      expect(applied.sort((x, y) => x.paneId.localeCompare(y.paneId))).toEqual([
        { folder: acme, paneId: 'h-acme-1', url: 'http://localhost:3000/' },
        { folder: portal, paneId: 'h-portal-1', url: 'http://localhost:4000/' }
      ])
      expect((await fs.readFile(helpersFile)).equals(bytesBefore)).toBe(true)
    })
  })
})
