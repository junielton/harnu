/**
 * AC-17 past the plain case: a shelved worktree stays in the sidebar when its row is spelled through
 * a symlink, and when it sits inside a worktree that was removed. Runs the production ghost deps,
 * the pinned file, the shelved store and the removal ledger on real folders; only electron, the
 * transcript scan and the PTY list are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'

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
vi.mock('../src/main/fleet-model', () => ({ recheckDiskExistence: async () => [] }))
vi.mock('../src/main/pty', () => ({ livePtyFolders: () => [], onPtyGone: () => () => {} }))

const { createWorktreeGhostReconciler, worktreeGhostDeps } =
  await import('../src/main/gc/worktree-ghosts')
const { detachFromSidebar, readUserProjects, removeGhostFolder, userProjectsPath } =
  await import('../src/main/user-projects')
const { hideRemovedFolders, recordRemovedFolder } =
  await import('../src/main/gc/gc-removed-folders')

let root: string
let link: string
let repo: string
let sent: string[]
const getWindow = (): never =>
  ({
    isDestroyed: () => false,
    webContents: { send: (_c: string, p: { path: string }) => sent.push(p.path) }
  }) as never

beforeEach(async () => {
  h.userData = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-shelved-edge-ud-'))
  root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-shelved-edge-'))
  link = `${root}-link`
  await fs.symlink(root, link)
  repo = path.join(root, 'www')
  await fs.mkdir(repo)
  h.known = []
  sent = []
})
afterEach(async () => {
  await fs.rm(link, { force: true })
  for (const d of [h.userData, root]) await fs.rm(d, { recursive: true, force: true })
})

const storePath = (): string => path.join(h.userData, 'gc-shelved.json')
const shelve = (...paths: string[]): Promise<void> =>
  fs.writeFile(
    storePath(),
    JSON.stringify({
      version: 1,
      entries: paths.map((p) => ({
        id: `r::worktree::${p}`,
        repoPath: repo,
        worktreePath: p,
        branch: 'PROJ-231-wave-1',
        headSha: 'a'.repeat(40),
        namespace: 'refs/archive/x',
        shelvedAt: 1,
        idleDays: 9,
        reason: 'r',
        freedBytes: null
      }))
    })
  )
const sidebar = (pinned: string[], hiddenPaths: string[] = []): Promise<void> =>
  fs.writeFile(
    userProjectsPath(),
    JSON.stringify({
      version: 1,
      hiddenPaths,
      projects: pinned.map((p) => ({ path: p, alias: 'a', addedAt: '2026-12-17', worktrees: [] }))
    })
  )
const pins = async (): Promise<string[]> => (await readUserProjects()).projects.map((p) => p.path)
const listing = (members: string[]): Promise<string[]> =>
  createWorktreeGhostReconciler(worktreeGhostDeps(getWindow)).onListing(
    path.join(repo, '.git'),
    members,
    [repo],
    repo
  )

describe('a shelved worktree reached through a symlink (ghost reconcile)', () => {
  it('stays when it was shelved by its real path and the row goes through the link', async () => {
    const row = path.join(link, 'www-x')
    await sidebar([repo, row])
    await shelve(path.join(root, 'www-x'))
    expect(await listing([repo, row, path.join(row, 'api')])).toEqual([])
    expect(await pins()).toEqual([repo, row])
    expect(sent).toEqual([])
  })

  it('stays when it was shelved through the link and the row has the real path', async () => {
    const row = path.join(root, 'www-x')
    await sidebar([repo, row])
    await shelve(path.join(link, 'www-x'))
    expect(await listing([repo, row])).toEqual([])
    expect(await pins()).toEqual([repo, row])
  })

  it('still removes a worktree that is not shelved, through the link or not', async () => {
    const rows = [path.join(link, 'www-y'), path.join(root, 'www-z')]
    await sidebar([repo, ...rows])
    await shelve(path.join(root, 'www-x'))
    expect((await listing([repo, ...rows])).sort()).toEqual([...rows].sort())
    expect(await pins()).toEqual([repo])
  })
})

describe('a shelved worktree inside a removed one', () => {
  let outer: string
  let inner: string
  let hidden: string
  let seen: string
  beforeEach(async () => {
    outer = path.join(root, 'www-x')
    inner = path.join(outer, '.claude', 'worktrees', 'y')
    hidden = path.join(inner, 'web')
    seen = path.join(inner, 'api')
    await sidebar([repo, outer, path.join(outer, 'lib'), inner], [hidden])
    h.known = [seen, path.join(outer, 'api')].map((p) => ({ path: p, sessions: [{}] }))
  })
  const kept = async (): Promise<void> => {
    expect(await pins()).toEqual([repo, inner])
    expect((await readUserProjects()).hiddenPaths).toEqual([hidden])
    expect([...new Set(sent)].sort()).toEqual(
      [outer, path.join(outer, 'api'), path.join(outer, 'lib')].sort()
    )
  }

  it('keeps its pinned, hidden and transcript-only rows when the parent was removed outside Harnu', async () => {
    await shelve(inner)
    await listing([repo, outer])
    await kept()
  })

  it('keeps them when Harnu itself removed the parent', async () => {
    await shelve(inner)
    await detachFromSidebar(getWindow, outer)
    await kept()
  })

  it('keeps them when the shelved path is spelled through a link', async () => {
    await shelve(inner.replace(root, link))
    await detachFromSidebar(getWindow, outer)
    await kept()
  })

  it('reconciles only the removed folder itself while the shelved list cannot be read', async () => {
    await fs.writeFile(storePath(), '{nope')
    await detachFromSidebar(getWindow, outer)
    expect(await pins()).toEqual([repo, path.join(outer, 'lib'), inner])
    expect(sent).toEqual([outer])
  })

  it('reads the shelved list once per removal', async () => {
    await shelve(inner)
    const read = vi.spyOn(fs, 'readFile')
    await detachFromSidebar(getWindow, outer)
    const reads = read.mock.calls.filter(([f]) => f === storePath()).length
    read.mockRestore()
    expect(reads).toBe(1)
  })

  it('still lets remove_folder drop a shelved row: that is an explicit request', async () => {
    await shelve(inner)
    expect((await removeGhostFolder(getWindow, inner)).ok).toBe(true)
    expect(await pins()).not.toContain(inner)
  })

  it('treats a root that is itself shelved as before: its rows go', async () => {
    await shelve(outer)
    await detachFromSidebar(getWindow, outer)
    expect(await pins()).toEqual([repo])
  })
})

describe('the folder list filter (hideRemovedFolders)', () => {
  const rows = (...ps: string[]): { path: string }[] => ps.map((p) => ({ path: p }))

  it('hides the removed parent and keeps only the shelved worktree inside it', async () => {
    const outer = path.join(root, 'www-x')
    const inner = path.join(outer, '.claude', 'worktrees', 'y')
    await recordRemovedFolder(outer)
    await shelve(inner)
    expect(
      await hideRemovedFolders(rows(repo, outer, path.join(outer, 'api'), inner, `${inner}/api`))
    ).toEqual(rows(repo, inner, `${inner}/api`))
  })

  it('matches a shelved worktree whatever the spelling of the root, the row and the shelved path', async () => {
    const real = path.join(root, 'www-x')
    const viaLink = path.join(link, 'www-x')
    await recordRemovedFolder(real)
    await recordRemovedFolder(viaLink)
    await shelve(real)
    expect(await hideRemovedFolders(rows(real, viaLink))).toEqual(rows(real, viaLink))
    await shelve(path.join(real, 'wt'))
    expect(await hideRemovedFolders(rows(viaLink, path.join(viaLink, 'wt', 'api')))).toEqual(
      rows(path.join(viaLink, 'wt', 'api'))
    )
  })
})
