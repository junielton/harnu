/**
 * AC-17 to the end: a worktree shelved inside another one, whose parent Harnu then removed, keeps
 * its pin and its row and comes back through the real restore. Real git, real shelve and restore;
 * only electron and the transcript scan are stubbed.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { git, makeFixture, type Fixture } from './gc-shelve-fixture'

const h = vi.hoisted(() => ({
  userData: '',
  known: [] as { path: string; sessions: unknown[] }[]
}))
vi.mock('electron', () => ({
  app: { getPath: (): string => h.userData },
  ipcMain: { handle: (): void => {}, on: (): void => {} },
  BrowserWindow: { getAllWindows: (): unknown[] => [] }
}))
vi.mock('../src/main/claude-reader', () => ({
  scanFolders: async (): Promise<typeof h.known> => h.known
}))

import { probeShelve } from '../src/main/gc/shelve-probe-shell'
import { defaultShelveExecDeps, shelveWorktree } from '../src/main/gc/shelve-exec-shell'
import { createShelveRestorer, defaultShelveRestoreDeps } from '../src/main/gc/shelve-restore-shell'
import { readShelved } from '../src/main/gc/shelve-store'
import { hideRemovedFolders } from '../src/main/gc/gc-removed-folders'
import { addUserProject, detachFromSidebar, readUserProjects } from '../src/main/user-projects'

let fx: Fixture
beforeEach(() => {
  fx = makeFixture()
  h.userData = fx.root
})
afterEach(() => fx.cleanup())

it('a worktree shelved inside a removed one keeps its row and restores with its work', async () => {
  const inner = path.join(fx.wt, '.claude', 'worktrees', 'y')
  git(fx.repo, 'worktree', 'add', '-q', '-b', 'feat/y', inner)
  writeFileSync(path.join(inner, 'tracked.txt'), 'inner edit\n')
  for (const p of [fx.repo, fx.wt, inner]) {
    await addUserProject({ path: p, alias: 'a', addedAt: '2026-12-17', worktrees: [] })
  }
  h.known = [fx.wt, inner].map((p) => ({ path: p, sessions: [{}] }))

  const store = path.join(h.userData, 'gc-shelved.json')
  const probe = await probeShelve({ item: { repoPath: fx.repo, path: inner } })
  const shelved = await shelveWorktree(
    {
      id: 'inner',
      repoPath: fx.repo,
      worktreePath: inner,
      branch: 'feat/y',
      binding: {
        headSha: probe.headSha,
        workStamp: probe.workStamp,
        newestMtime: probe.newestMtime
      },
      since: 0,
      idleDays: 9,
      diskBytes: null
    },
    defaultShelveExecDeps(store, { inUse: async () => false })
  )
  expect(shelved.ok).toBe(true)

  rmSync(fx.wt, { recursive: true, force: true })
  await detachFromSidebar(() => null, fx.wt)
  const pins = async (): Promise<string[]> => (await readUserProjects()).projects.map((p) => p.path)
  expect(await pins()).toEqual([fx.repo, inner])
  expect((await hideRemovedFolders(h.known)).map((f) => f.path)).toEqual([inner])

  const out = await createShelveRestorer(
    defaultShelveRestoreDeps({ inUse: async () => false })
  ).restoreById('inner')
  expect(out).toMatchObject({ status: 'restored', attached: true })
  expect(readFileSync(path.join(inner, 'tracked.txt'), 'utf8')).toBe('inner edit\n')
  expect((await readShelved(store)).entries).toEqual([])
  expect(await pins()).toEqual([fx.repo, inner])
  expect((await hideRemovedFolders(h.known)).map((f) => f.path)).toContain(inner)
}, 60_000)
