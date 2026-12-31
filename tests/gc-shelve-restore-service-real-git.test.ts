// The restore service against real git (U2.3a AC-1/AC-2/AC-5): shelve a worktree with the real
// executor, then bring it back through `ensure` / `restoreById` the way a resume or Cleanup would.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { setBotSource, type BotFacts } from '../src/main/gc/gc-bots'
import { probeShelve } from '../src/main/gc/shelve-probe-shell'
import {
  defaultShelveExecDeps,
  shelveWorktree,
  type ShelveDecision,
  type ShelveExecDeps
} from '../src/main/gc/shelve-exec-shell'
import {
  createShelveRestorer,
  defaultShelveRestoreDeps,
  toRestoreAck,
  type ShelveRestorer
} from '../src/main/gc/shelve-restore-shell'
import { readShelved } from '../src/main/gc/shelve-store'
import { archiveRefs, digestTree, git, makeFixture, type Fixture } from './gc-shelve-fixture'

// The Scheduler gives the list of bots; here nobody has one, until a test says so.
const nobody: BotFacts = { bots: [], automations: [] }
beforeEach(() => setBotSource(async () => nobody))

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

/** Dependency dirs are regenerable and left to the session's own setup (design §4 U2). */
const DEPENDENCY_DIRS = ['node_modules']

let fx: Fixture
let storeFile: string
let restorer: ShelveRestorer
let changes = 0

beforeEach(() => {
  fx = makeFixture()
  storeFile = path.join(fx.root, 'gc-shelved.json')
  changes = 0
  restorer = createShelveRestorer(
    defaultShelveRestoreDeps({
      // electron-bound in the app; a throwaway repo has no sessions
      readStore: () => readShelved(storeFile),
      forget: async (id) => {
        const { updateShelved, withoutShelved } = await import('../src/main/gc/shelve-store')
        await updateShelved(storeFile, (c) => withoutShelved(c, [id]))
      },
      inUse: async () => false,
      botLink: async () => null,
      sleep: async () => undefined,
      changed: () => {
        changes++
      }
    })
  )
})
afterEach(() => fx.cleanup())

async function shelve(over: Partial<ShelveExecDeps> = {}, ok = true): Promise<void> {
  const probe = await probeShelve({ item: { repoPath: fx.repo, path: fx.wt } })
  const decision: ShelveDecision = {
    id: `${fx.repo}::worktree::${fx.wt}`,
    repoPath: fx.repo,
    worktreePath: fx.wt,
    branch: 'feat/x',
    binding: { headSha: probe.headSha, workStamp: probe.workStamp, newestMtime: probe.newestMtime },
    since: 0,
    idleDays: 9,
    diskBytes: null
  }
  const out = await shelveWorktree(
    decision,
    defaultShelveExecDeps(storeFile, { inUse: async () => false, ...over })
  )
  expect(out.ok).toBe(ok)
}

describe('the restore service against real git', () => {
  it('restores byte-identical when asked for a subfolder, forgets the entry, keeps the archive', async () => {
    const before = digestTree(fx.wt, DEPENDENCY_DIRS)
    await shelve()
    const archivesWhileShelved = archiveRefs(fx.repo)
    expect(archivesWhileShelved.length).toBeGreaterThan(0)
    expect(existsSync(fx.wt)).toBe(false)

    const out = await restorer.ensure(path.join(fx.wt, 'notes'))
    expect(out.status).toBe('restored')
    expect(digestTree(fx.wt, DEPENDENCY_DIRS)).toEqual(before)
    expect(existsSync(path.join(fx.wt, 'notes', 'u.txt'))).toBe(true)
    expect((await readShelved(storeFile)).entries).toEqual([])
    expect(archiveRefs(fx.repo)).toEqual(archivesWhileShelved)
    expect(changes).toBe(1)
  })

  it('moves half-deleted leftovers aside with their bytes intact, then restores over the path', async () => {
    const before = digestTree(fx.wt, DEPENDENCY_DIRS)
    await shelve()
    // The cycle died halfway through the delete: part of the folder is still there.
    mkdirSync(fx.wt, { recursive: true })
    writeFileSync(path.join(fx.wt, 'tracked.txt'), 'original\nlocal edit\nthen more\n')

    const out = await restorer.restoreById(`${fx.repo}::worktree::${fx.wt}`)
    expect(out.status).toBe('restored')
    if (out.status !== 'restored') return
    expect(out.movedAside).not.toBeNull()
    expect(readFileSync(path.join(out.movedAside!, 'tracked.txt'), 'utf8')).toBe(
      'original\nlocal edit\nthen more\n'
    )
    expect(digestTree(fx.wt, DEPENDENCY_DIRS)).toEqual(before)
    expect(readdirSync(path.dirname(fx.wt)).some((n) => n.includes('.leftover-'))).toBe(true)
  })

  it('fails with a reason and keeps the entry when the archive record is gone', async () => {
    await shelve()
    const entry = (await readShelved(storeFile)).entries[0]
    git(fx.repo, 'update-ref', '-d', `${entry.namespace}/shelve/record`)

    const out = await restorer.ensure(fx.wt)
    expect(out).toMatchObject({ status: 'failed', reason: 'record-missing' })
    expect(existsSync(fx.wt)).toBe(false)
    expect((await readShelved(storeFile)).entries).toHaveLength(1)
  })
})

describe('a folder a bot needs is never moved aside', () => {
  const leftovers = (): string[] =>
    readdirSync(path.dirname(fx.wt)).filter((n) => n.includes('.leftover-'))
  const entries = async (): Promise<number> => (await readShelved(storeFile)).entries.length
  /** A bot whose home is the worktree, with one note; answers the note's path. */
  const botLivesHere = (): string => {
    const note = path.join(fx.wt, '.harnu', 'bots', 'ada', 'memory', 'n.md')
    mkdirSync(path.dirname(note), { recursive: true })
    writeFileSync(note, 'a note')
    const ada = { id: 'b1', name: 'Ada', folder: fx.wt }
    setBotSource(async () => ({ ...nobody, bots: [ada] }))
    return note
  }
  const id = (): string => `${fx.repo}::worktree::${fx.wt}`

  it.each(['ensure', 'restoreById'] as const)(
    '%s: a checkout made again by hand is the worktree, back: it stays, and the entry goes',
    async (how) => {
      await shelve()
      const archives = archiveRefs(fx.repo)
      git(fx.repo, 'worktree', 'add', '-q', fx.wt, 'feat/x')
      const note = botLivesHere()
      const out = await restorer[how](how === 'ensure' ? fx.wt : id())
      expect(out.status).toBe('present')
      expect(readFileSync(note, 'utf8')).toBe('a note')
      expect(leftovers()).toEqual([])
      // What only the old folder held is still in the archive, and no later start looks at it again.
      expect(archiveRefs(fx.repo)).toEqual(archives)
      expect((await restorer.ensure(fx.wt)).status).toBe('not-shelved')
    }
  )

  it('also after commits on it, and for a routine that is set to run in it', async () => {
    await shelve()
    git(fx.repo, 'worktree', 'add', '-q', fx.wt, 'feat/x')
    git(fx.wt, 'commit', '-q', '--allow-empty', '-m', 'later')
    const general = { id: 'b1', name: 'Ada', folder: path.join(fx.root, 'general') }
    const automations = [{ ownerBot: 'b1', folders: [fx.wt] }]
    setBotSource(async () => ({ bots: [general], automations }))
    expect((await restorer.ensure(fx.wt)).status).toBe('present')
    expect(leftovers()).toEqual([])
  })

  it('a checkout of another branch at that path stays too, and the shelved one is still listed', async () => {
    await shelve()
    git(fx.repo, 'worktree', 'add', '-q', '-b', 'feat/y', fx.wt)
    const note = botLivesHere()
    const out = await restorer.ensure(fx.wt)
    // Not a failure: a session, a terminal or the bot's Talk starts in the folder as it is.
    expect(out.status).toBe('occupied')
    expect(toRestoreAck(out)).toMatchObject({ ok: false, status: 'failed', reason: 'bot' })
    expect(existsSync(note)).toBe(true)
    expect(leftovers()).toEqual([])
    expect(await entries()).toBe(1)
    setBotSource(async () => null)
    expect(toRestoreAck(await restorer.ensure(fx.wt))).toMatchObject({ reason: 'bots-unread' })
  })

  it('what is no checkout stays as well, and says why; with the bot gone the restore works', async () => {
    await shelve()
    const note = botLivesHere()
    const out = await restorer.ensure(fx.wt)
    expect(out).toMatchObject({ status: 'failed', reason: 'bot' })
    expect(existsSync(note)).toBe(true)
    expect(leftovers()).toEqual([])
    expect(await entries()).toBe(1)
    setBotSource(async () => nobody)
    expect((await restorer.ensure(fx.wt)).status).toBe('restored')
    expect(leftovers()).toHaveLength(1)
  })

  it('half a folder that a shelve left, still registered from before it, is no checkout', async () => {
    const removeFolder = async (p: string): Promise<void> => {
      rmSync(path.join(p, 'tracked.txt'))
      throw new Error('EBUSY')
    }
    await shelve({ removeFolder, now: () => Date.now() + 1 }, false)
    expect(await entries()).toBe(1)
    botLivesHere()
    expect(await restorer.ensure(fx.wt)).toMatchObject({ status: 'failed', reason: 'bot' })
    expect(await entries()).toBe(1)
  })

  it('a list that cannot be read keeps the folder where it is', async () => {
    await shelve()
    mkdirSync(fx.wt, { recursive: true })
    setBotSource(async () => null)
    expect(await restorer.ensure(fx.wt)).toMatchObject({ status: 'failed', reason: 'bots-unread' })
    expect(leftovers()).toEqual([])
  })

  it('without a bot, a checkout made by hand is moved aside as before', async () => {
    await shelve()
    git(fx.repo, 'worktree', 'add', '-q', fx.wt, 'feat/x')
    expect((await restorer.ensure(fx.wt)).status).toBe('restored')
    expect(leftovers()).toHaveLength(1)
  })
})
