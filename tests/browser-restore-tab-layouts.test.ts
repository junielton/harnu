/**
 * Tabs shell S-1 (AC-4) — the boot restore of `browser-service` reads the tab layouts: a folder whose side panes were
 * imported gets back the browsers of its tab layout, not the panes `helpers.json` still lists. Runs the real
 * `restoreBrowserPanes` over a temp `userData`, with a fake view host.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

const h = vi.hoisted(() => ({ userDataDir: '', discarded: [] as string[] }))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir,
    commandLine: { getSwitchValue: (): string => '' }
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  WebContentsView: class {},
  session: {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))
vi.mock('../src/main/browser/view-host', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  BrowserViewHost: class {
    restoreDiscarded(paneId: string): void {
      h.discarded.push(paneId)
    }
  }
}))

import { browserRegistry, restoreBrowserPanes } from '../src/main/browser/browser-service'
import {
  flushTabLayouts,
  resetTabLayoutsStoreForTest,
  tabLayoutsStore
} from '../src/main/tab-layouts-store'
import { realTmpdir } from './helpers/tmp'

describe('the boot restore reads the tab layouts', () => {
  let folder = ''
  beforeEach(async () => {
    h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-restore-tabs-ud-'))
    folder = await fs.realpath(
      await fs.mkdtemp(path.join(realTmpdir(), 'harnu-restore-tabs-acme-'))
    )
    await fs.mkdir(path.join(folder, '.git'))
    h.discarded = []
    resetTabLayoutsStoreForTest()
  })
  afterEach(async () => {
    resetTabLayoutsStoreForTest()
    for (const dir of [h.userDataDir, folder]) await fs.rm(dir, { recursive: true, force: true })
  })

  it('an imported folder gets its browsers back from its tab layout, not from helpers.json', async () => {
    const payload = (url: string) => ({ url, openedBy: 'operator' })
    // helpers.json still lists the pane the operator closed after the import.
    await fs.writeFile(
      path.join(h.userDataDir, 'helpers.json'),
      JSON.stringify({
        version: 1,
        byWorktree: {
          [folder]: {
            splitVisible: true,
            splitRatio: 0.5,
            panes: [
              {
                id: 'h-closed',
                type: 'browser',
                cwd: folder,
                ratio: 1,
                payload: payload('http://localhost:3001')
              }
            ]
          }
        }
      })
    )
    // The tab layout holds the browser opened after the import.
    expect(
      tabLayoutsStore().set(folder, {
        version: 1,
        root: { type: 'group', groupId: 'g-1' },
        groups: {
          'g-1': { id: 'g-1', tabOrder: ['b-new'], activeTabId: 'b-new', recentTabIds: ['b-new'] }
        },
        tabs: {
          'b-new': {
            id: 'b-new',
            kind: 'browser',
            target: null,
            payload: payload('http://localhost:3000')
          }
        },
        activeGroupId: 'g-1',
        importedHelpers: true
      })
    ).toBe(true)
    flushTabLayouts()
    resetTabLayoutsStoreForTest()

    expect(await restoreBrowserPanes()).toBe(1)
    expect(browserRegistry.get('b-new')).toBeDefined()
    expect(browserRegistry.get('h-closed')).toBeUndefined()
    expect(h.discarded).toEqual(['b-new'])
  })
})
