/**
 * Tabs shell S-1 (AC-3) — removing a folder from Harnu removes its tab layout, and the layouts of its worktrees, from
 * `<userData>/tab-layouts.json`. Real `removeUserProject` against a real projects file in a temp `userData`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

const h = vi.hoisted(() => ({ userDataDir: '' }))
vi.mock('electron', () => ({
  app: { getPath: (): string => h.userDataDir },
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

import { addUserProject, removeUserProject } from '../src/main/user-projects'
import {
  flushTabLayouts,
  resetTabLayoutsStoreForTest,
  tabLayoutsStore
} from '../src/main/tab-layouts-store'
import { realTmpdir } from './helpers/tmp'

const layout = { version: 1, root: { type: 'group', groupId: 'g-1' }, groups: {}, tabs: {} }

describe('removing a folder removes its layout', () => {
  let repo = ''
  let worktree = ''
  let other = ''
  beforeEach(async () => {
    h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-tablayouts-ud-'))
    repo = await fs.realpath(await fs.mkdtemp(path.join(realTmpdir(), 'harnu-tablayouts-repo-')))
    worktree = path.join(repo, '.claude', 'worktrees', 'wave-1')
    other = await fs.realpath(await fs.mkdtemp(path.join(realTmpdir(), 'harnu-tablayouts-other-')))
    resetTabLayoutsStoreForTest()
    await addUserProject({
      path: repo,
      alias: 'acme',
      addedAt: new Date(0).toISOString(),
      worktrees: [{ path: worktree, branch: 'wave-1', selected: true }]
    })
  })
  afterEach(async () => {
    resetTabLayoutsStoreForTest()
    for (const dir of [h.userDataDir, repo, other])
      await fs.rm(dir, { recursive: true, force: true })
  })

  it('drops the layouts of the folder and of its worktrees, and keeps the others', async () => {
    const store = tabLayoutsStore()
    expect(store.set(repo, layout)).toBe(true)
    expect(store.set(worktree, layout)).toBe(true)
    expect(store.set(other, layout)).toBe(true)
    flushTabLayouts()

    await removeUserProject(repo)

    const saved = JSON.parse(
      await fs.readFile(path.join(h.userDataDir, 'tab-layouts.json'), 'utf8')
    ) as { byFolder: Record<string, unknown> }
    expect(Object.keys(saved.byFolder)).toEqual([other])
    expect(tabLayoutsStore().get(repo)).toBeNull()
  })
})
