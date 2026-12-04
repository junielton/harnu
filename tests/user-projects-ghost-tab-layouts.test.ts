/**
 * Tabs shell S-1 — `remove_folder` on a folder whose directory is gone (`removeGhostFolder`) removes its tab layout,
 * like removing a pinned folder does. A shelved worktree is not removed by that path: its folder is gone on purpose,
 * so its layout survives the ghost reconcile, and it is still there once the worktree is restored.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

const h = vi.hoisted(() => ({
  userDataDir: '',
  known: [] as { path: string; sessions: unknown[] }[]
}))
vi.mock('electron', () => ({
  app: { getPath: (): string => h.userDataDir },
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../src/main/claude-reader', () => ({
  scanFolders: async (): Promise<{ path: string; sessions: unknown[] }[]> => h.known
}))

import { hideUserProject, removeGhostFolder } from '../src/main/user-projects'
import {
  flushTabLayouts,
  resetTabLayoutsStoreForTest,
  tabLayoutsStore
} from '../src/main/tab-layouts-store'
import { realTmpdir } from './helpers/tmp'

const layout = { version: 1, root: { type: 'group', groupId: 'g-1' }, groups: {}, tabs: {} }

async function savedFolders(): Promise<string[]> {
  const saved = JSON.parse(
    await fs.readFile(path.join(h.userDataDir, 'tab-layouts.json'), 'utf8')
  ) as { byFolder: Record<string, unknown> }
  return Object.keys(saved.byFolder).sort()
}

describe('removing a ghost folder removes its layout', () => {
  let base = ''
  let other = ''
  beforeEach(async () => {
    h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-ghostlayouts-ud-'))
    base = await fs.realpath(await fs.mkdtemp(path.join(realTmpdir(), 'harnu-ghostlayouts-')))
    other = await fs.realpath(
      await fs.mkdtemp(path.join(realTmpdir(), 'harnu-ghostlayouts-other-'))
    )
    h.known = []
    resetTabLayoutsStoreForTest()
  })
  afterEach(async () => {
    resetTabLayoutsStoreForTest()
    for (const dir of [h.userDataDir, base, other])
      await fs.rm(dir, { recursive: true, force: true })
  })

  it('drops the layout of a gone folder known from transcripts and of a gone hidden one', async () => {
    const fromTranscripts = path.join(base, 'gone-a')
    const hidden = path.join(base, 'gone-b')
    h.known = [{ path: fromTranscripts, sessions: [{ id: '1' }] }]
    await hideUserProject(hidden)
    const store = tabLayoutsStore()
    for (const folder of [fromTranscripts, hidden, other])
      expect(store.set(folder, layout)).toBe(true)
    flushTabLayouts()

    expect((await removeGhostFolder(() => null, fromTranscripts)).ok).toBe(true)
    expect((await removeGhostFolder(() => null, hidden)).ok).toBe(true)

    expect(await savedFolders()).toEqual([other])
    expect(tabLayoutsStore().get(fromTranscripts)).toBeNull()
    expect(tabLayoutsStore().get(hidden)).toBeNull()
  })

  it('keeps the layout of a shelved worktree through the ghost reconcile and the restore', async () => {
    const worktree = path.join(base, '.claude', 'worktrees', 'wave-1')
    await fs.writeFile(
      path.join(h.userDataDir, 'gc-shelved.json'),
      JSON.stringify({
        version: 1,
        entries: [
          {
            id: `${base}::worktree::wave-1`,
            repoPath: base,
            worktreePath: worktree,
            branch: 'wave-1',
            headSha: 'a'.repeat(40),
            namespace: 'refs/archive/wave-1',
            shelvedAt: 1,
            idleDays: 9,
            reason: 'Shelved `wave-1` — idle 9 d, branch kept',
            freedBytes: null
          }
        ]
      })
    )
    h.known = [{ path: worktree, sessions: [{ id: '1' }] }]
    expect(tabLayoutsStore().set(worktree, layout)).toBe(true)
    flushTabLayouts()

    await removeGhostFolder(() => null, worktree)
    expect(await savedFolders()).toEqual([worktree])

    // Restored: the folder is back at the same path, and so is its layout.
    await fs.mkdir(worktree, { recursive: true })
    resetTabLayoutsStoreForTest()
    expect(tabLayoutsStore().get(worktree)).toEqual(layout)
  })
})
