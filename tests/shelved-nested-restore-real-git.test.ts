/**
 * AC-17 to the end: a worktree shelved inside another one, whose parent Harnu then removed, keeps
 * its pin and its row and comes back through the real restore, while the removed parent's rows stay
 * away although the restore made its folder again. Real git, real shelve and restore;
 * only electron and the transcript scan are stubbed.
 */
import { afterEach, beforeEach, expect, it, vi, afterAll, beforeAll, describe } from 'vitest'
import { promises as fs, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { setBotSource } from '../src/main/gc/gc-bots'
import { git, makeFixture, type Fixture } from './gc-shelve-fixture'
import { snapshotDir } from './helpers/snapshot-dir'

const h = vi.hoisted(() => ({
  userData: '',
  known: [] as { path: string; sessions: { fileMtime: number }[] }[]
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

// The Scheduler gives the list of bots; here nobody has one.
setBotSource(async () => ({ bots: [], automations: [] }))

// Real git: the 10 s hook default is too short on a loaded machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

let fx: Fixture
function setUp(): void {
  fx = makeFixture()
  h.userData = fx.root
}

/** The rows a load would show for these folders, each last used at `usedAt`. */
const shown = async (paths: string[], usedAt = Date.now() - 3_600_000): Promise<string[]> =>
  (
    await hideRemovedFolders(paths.map((p) => ({ path: p, sessions: [{ fileMtime: usedAt }] })))
  ).map((f) => f.path)

const pins = async (): Promise<string[]> => (await readUserProjects()).projects.map((p) => p.path)

/** Shelves `fx.wt/.claude/worktrees/y`, has Harnu remove `fx.wt`, then restores the shelved one. */
async function restoreInsideRemoved(): Promise<string> {
  const inner = path.join(fx.wt, '.claude', 'worktrees', 'y')
  git(fx.repo, 'worktree', 'add', '-q', '-b', 'feat/y', inner)
  writeFileSync(path.join(inner, 'tracked.txt'), 'inner edit\n')
  for (const p of [fx.repo, fx.wt, inner]) {
    await addUserProject({ path: p, alias: 'a', addedAt: '2026-12-17', worktrees: [] })
  }
  h.known = [fx.wt, inner].map((p) => ({ path: p, sessions: [{ fileMtime: 1 }] }))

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
  expect(await pins()).toEqual([fx.repo, inner])
  expect(await shown([fx.wt, inner])).toEqual([inner])

  const out = await createShelveRestorer(
    defaultShelveRestoreDeps({ inUse: async () => false, botLink: async () => null })
  ).restoreById('inner')
  expect(out).toMatchObject({ status: 'restored', attached: true })
  expect(readFileSync(path.join(inner, 'tracked.txt'), 'utf8')).toBe('inner edit\n')
  expect((await readShelved(store)).entries).toEqual([])
  return inner
}

// One shelve, removal and restore; every test starts from that state and may change it.
describe('a restored worktree inside a removed one', () => {
  let inner: string
  let restored: ReturnType<typeof snapshotDir>
  beforeAll(async () => {
    setUp()
    inner = await restoreInsideRemoved()
    restored = snapshotDir(fx.root)
  })
  beforeEach(() => restored.restore())
  afterAll(() => {
    restored.cleanup()
    fx.cleanup()
  })

  it('a worktree shelved inside a removed one keeps its row and restores with its work', async () => {
    expect(await pins()).toEqual([fx.repo, inner])
    mkdirSync(path.join(inner, 'api'))
    // The parent's folder is only the way to the restored worktree: its rows stay away, and so do
    // those of its folders that are gone. What is really there shows.
    expect(
      await shown([fx.wt, path.join(fx.wt, 'api'), inner, path.join(inner, 'api'), fx.repo])
    ).toEqual([inner, path.join(inner, 'api'), fx.repo])
  })

  it('a removed parent shows again once somebody uses its folder', async () => {
    // A session ran there after the folder came back.
    expect(await shown([fx.wt, inner], Date.now() + 1000)).toEqual([fx.wt, inner])
    // Nor is one hidden whose last use is not known.
    expect(await shown([fx.wt, inner], 0)).toEqual([fx.wt, inner])
    // Anything of its own beside the way to the worktree makes it an ordinary folder.
    writeFileSync(path.join(fx.wt, 'notes.txt'), 'mine')
    expect(await shown([fx.wt, path.join(fx.wt, 'gone'), inner])).toEqual([
      fx.wt,
      path.join(fx.wt, 'gone'),
      inner
    ])
  })

  it('shows the rows when the folder cannot be looked at', async () => {
    const lstat = fs.lstat.bind(fs)
    const spy = vi.spyOn(fs, 'lstat').mockImplementation((async (p: string) => {
      if (p === path.join(fx.wt, '.git'))
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      return lstat(p)
    }) as never)
    const rows = await shown([fx.wt, inner])
    spy.mockRestore()
    expect(rows).toEqual([fx.wt, inner])
  })
})

describe('a folder where a worktree was removed', () => {
  beforeEach(setUp)
  afterEach(() => fx.cleanup())

  it('an ordinary folder made where a worktree was removed always shows', async () => {
    rmSync(fx.wt, { recursive: true, force: true })
    await detachFromSidebar(() => null, fx.wt)
    expect(await shown([fx.wt])).toEqual([])
    // Empty, then with an empty folder, then with a clone (its `.git` is a folder, not a worktree's
    // file), then with a file of its own.
    mkdirSync(fx.wt)
    expect(await shown([fx.wt])).toEqual([fx.wt])
    mkdirSync(path.join(fx.wt, 'src'))
    expect(await shown([fx.wt])).toEqual([fx.wt])
    mkdirSync(path.join(fx.wt, 'src', '.git'))
    expect(await shown([fx.wt])).toEqual([fx.wt])
    writeFileSync(path.join(fx.wt, 'notes.txt'), 'mine')
    expect(await shown([fx.wt])).toEqual([fx.wt])
  })
})
