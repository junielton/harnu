/**
 * Artifacts S-3 — the listing (spec "Listing", "Record shape"), on real git worktrees and a real walks
 * store.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'
import {
  createArtifactStore,
  resetArtifactStores,
  type RecordInput
} from '../src/main/artifacts/store'
import { listArtifacts } from '../src/main/artifacts/list'
import { createWalkStore } from '../src/main/walk/walk-store'
import { done, startRun, type Run } from '../src/shared/walk-machine'
import type { WalkScript } from '../src/shared/walk-schema'
import type { ArtifactList, ArtifactRecord } from '../src/shared/artifacts'

// No app here: an empty sidebar for the copy rule to read.
vi.mock('../src/main/user-projects', async (orig) => ({
  ...(await orig<typeof import('../src/main/user-projects')>()),
  readUserProjects: async () => ({ projects: [] })
}))
vi.mock('../src/main/claude-reader', async (orig) => ({
  ...(await orig<typeof import('../src/main/claude-reader')>()),
  scanFolders: async () => []
}))

const ONE = 'aaaaaaaa-1111-4111-8111-111111111111'
const TWO = 'bbbbbbbb-2222-4222-8222-222222222222'

let base: string
let repo: string

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', args, { cwd, stdio: 'pipe' })
}

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.email', 'dev@example.com')
  git(dir, 'config', 'user.name', 'Dev')
  writeFileSync(join(dir, 'README.md'), '# Example web\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'init')
}

function worktree(name: string): string {
  const dir = join(base, name)
  git(repo, 'worktree', 'add', '-q', '-b', name, dir)
  return dir
}

function file(root: string, rel: string, body = 'x'): string {
  const abs = join(root, rel)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, body)
  return abs
}

let tick = Date.parse('2026-12-01T10:00:00Z')

async function record(
  folder: string,
  target: RecordInput['target'],
  sessionId: string | null = ONE
): Promise<ArtifactRecord> {
  const rec = await createArtifactStore(folder, { now: () => (tick += 1000) }).record({
    worktree: folder,
    via: 'open_file',
    sessionId,
    sessionName: null,
    target
  })
  return rec!
}

const project = (folder: string, sessionId?: string): Promise<ArtifactList> =>
  listArtifacts({ folder, scope: 'project', sessionId })
const session = (folder: string, sessionId?: string): Promise<ArtifactList> =>
  listArtifacts({ folder, scope: 'session', sessionId })
const idsOf = (list: ArtifactList): string[] => list.artifacts.map((a) => a.id)

beforeEach(() => {
  base = mkRealTmp('harnu-artifacts-list-')
  repo = join(base, 'example-web')
  initRepo(repo)
  resetArtifactStores()
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

describe('session and project scopes', () => {
  it('gives a session its own records and the project every worktree’s, with matching counts', async () => {
    const a = worktree('wt-a')
    const b = worktree('wt-b')
    const mine = await record(a, { file: file(a, '.harnu/n/mine.md') }, ONE)
    const theirs = await record(b, { file: file(b, '.harnu/n/theirs.md') }, TWO)
    const nobody = await record(repo, { file: file(repo, '.harnu/n/nobody.md') }, null)
    const later = await record(b, { file: file(b, '.harnu/n/later.md') }, ONE)
    const other = join(base, 'api-gateway')
    initRepo(other)
    await record(other, { file: file(other, '.harnu/n/elsewhere.md') }, ONE)

    for (const folder of [repo, a, b]) {
      const all = await project(folder, ONE)
      expect(idsOf(all)).toEqual([later.id, nobody.id, theirs.id, mine.id])
      expect(all.counts).toEqual({ session: 2, project: all.artifacts.length })

      const own = await session(folder, ONE)
      expect(idsOf(own)).toEqual([later.id, mine.id])
      expect(own.counts).toEqual({ session: own.artifacts.length, project: 4 })
    }
    expect(idsOf(await session(repo, TWO))).toEqual([theirs.id])
    expect(idsOf(await session(repo, `claude:${TWO}`))).toEqual([theirs.id])
  })

  it('has nothing in Session without a session, and counts only what is listed', async () => {
    const source = file(repo, '.harnu/n/a.md')
    const gone = await record(repo, { file: source }, null)
    await record(repo, { file: file(repo, '.harnu/n/b.md') }, null)
    expect((await session(repo)).artifacts).toEqual([])
    expect((await session(repo)).counts).toEqual({ session: 0, project: 2 })

    unlinkSync(source)
    unlinkSync(join(createArtifactStore(repo).dir, gone.snapshot!))
    const after = await project(repo)
    expect(after.counts.project).toBe(1)
    expect(after.artifacts).toHaveLength(1)
  })

  it('is empty for a repo that recorded nothing', async () => {
    expect(await project(repo, ONE)).toEqual({ artifacts: [], counts: { session: 0, project: 0 } })
  })
})

describe('walk progress and removed worktree are read live', () => {
  const check = (id: string, extra: object): object => ({
    id,
    title: `Check ${id}`,
    why: 'It is the feature.',
    where: { text: 'Notes page' },
    do: [{ text: 'Type `standup`.', see: 'Two rows stay.' }],
    passes: 'Two rows.',
    fails: 'More rows.',
    ...extra
  })
  const script = {
    title: 'Try search',
    purpose: 'check',
    source: { kind: 'feature', text: 'A search box.' },
    checks: [
      check('c1', { nothingFromHere: 'Only eyes can tell.' }),
      check('c2', { nothingFromHere: 'Only eyes can tell.' })
    ]
  } as unknown as WalkScript

  it('reads "done of total" from the walks store, which the record does not hold', async () => {
    const wt = worktree('wt-a')
    const walks = createWalkStore(wt)
    const walk = await walks.createWalk(script)
    const rec = await record(wt, { walkId: walk.walkId, title: script.title })
    const progress = async (): Promise<unknown> => (await project(wt)).artifacts[0].progress
    const metaFile = join(createArtifactStore(wt).dir, rec.id, 'meta.json')

    expect(await progress()).toEqual({ done: 0, total: 2 })
    await walks.updateRun(walk.walkId, walk.runId, (run) => startRun(run))
    await walks.updateRun(walk.walkId, walk.runId, (run: Run) => done(run, 0))
    expect(await progress()).toEqual({ done: 1, total: 2 })
    await walks.updateRun(walk.walkId, walk.runId, (run: Run) => done(run, 0))
    expect(await progress()).toEqual({ done: 2, total: 2 })
    expect((await walks.readWalk(walk.walkId))?.live).toBeNull()
    await walks.newRun(walk.walkId)
    expect(await progress()).toEqual({ done: 2, total: 2 })
    expect(Object.keys(JSON.parse(readFileSync(metaFile, 'utf8')))).not.toContain('progress')
  })

  it('has no progress for what is not a walk', async () => {
    await record(repo, { file: file(repo, '.harnu/n/a.md') })
    expect((await project(repo)).artifacts[0]).not.toHaveProperty('progress')
  })

  it('says a worktree is removed when its path is gone or git no longer lists it', async () => {
    const a = worktree('wt-a')
    const b = worktree('wt-b')
    const inA = await record(a, { file: file(a, '.harnu/n/a.md') })
    const inB = await record(b, { file: file(b, '.harnu/n/b.md') })
    const inMain = await record(repo, { file: file(repo, '.harnu/n/m.md') })
    const removed = async (): Promise<Record<string, boolean>> =>
      Object.fromEntries((await project(repo)).artifacts.map((x) => [x.id, x.worktree.removed]))

    expect(await removed()).toEqual({ [inA.id]: false, [inB.id]: false, [inMain.id]: false })
    git(repo, 'worktree', 'remove', '--force', a)
    expect(await removed()).toEqual({ [inA.id]: true, [inB.id]: false, [inMain.id]: false })
    // The directory stays, git forgets it.
    rmSync(join(repo, '.git', 'worktrees', 'wt-b'), { recursive: true })
    expect(await removed()).toEqual({ [inA.id]: true, [inB.id]: true, [inMain.id]: false })
    const stored = readFileSync(join(createArtifactStore(repo).dir, inA.id, 'meta.json'), 'utf8')
    expect(stored).not.toContain('removed')
  })

  it('names the checkout, not the folder inside it the call was made in', async () => {
    const sub = join(repo, 'packages', 'app')
    const rec = await record(sub, { file: file(sub, '.harnu/n/a.md') })
    expect(rec.worktree).toEqual({ path: repo, branch: 'main' })
    expect((await project(repo)).artifacts[0].worktree.removed).toBe(false)
  })
})
