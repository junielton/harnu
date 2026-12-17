/**
 * Automations P5 S-9 — mission facts read pull requests only through the shared GitHub reader
 * (`docs/specs/2026-12-11-automations-p5-events/spec.md`, S-9, R-1, D-2; mission stp-11 ac-1).
 *
 *  - The two mission paths, each through its production wiring: the facts every mission view and verb
 *    gathers (`realFactsDeps`) and the card watch that moves a card to Review (`defaultPrWatchDeps`).
 *  - A mission read and an automation poll on one repo inside `freshMs()` cost one reader read.
 *  - A read a mission makes reaches the automations once; one served from memory is not announced.
 *  - The merge-commit and CI-run reads stay outside the reader: their own caches, consumer `missions`.
 *
 * The reader is a real `createGithubReader` over a fake `runGh`, swapped in with `usePrReaderForTest`.
 * Any other `gh` call lands on the mocked `gh-runner`, so a PR list read there turns these tests red.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GhRunOptions } from '../../src/main/gh-runner'
import type { GithubReader, ReaderEvent } from '../../src/main/automations/github-reader'
import type { WatchCard } from '../../src/main/roadmap-pr-watch-core'
import { mkRealTmp } from '../helpers/tmp'

type Call = { args: string[]; opts: GhRunOptions }

const h = vi.hoisted(() => ({
  userData: '/nonexistent',
  /** Every `gh` call that did not go through the injected reader. */
  direct: [] as { args: string[]; opts: unknown }[]
}))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => h.userData, getAppPath: () => h.userData },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../../src/main/gh-runner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/gh-runner')>()),
  runGh: async (args: readonly string[], opts: unknown) => {
    h.direct.push({ args: [...args], opts })
    if (args[0] === 'pr' && args[1] === 'view')
      return { stdout: JSON.stringify({ mergeCommit: { oid: 'c0ffee' } }), stderr: '' }
    if (args[0] === 'run')
      return {
        stdout: JSON.stringify([{ status: 'completed', conclusion: 'success', headSha: 'c0ffee' }]),
        stderr: ''
      }
    return { stdout: '[]', stderr: '' }
  }
}))

const PRS = [
  { number: 41, headRefName: 'card/a', baseRefName: 'main', state: 'OPEN', title: 'A' },
  { number: 40, headRefName: 'card/old', baseRefName: 'main', state: 'MERGED', title: 'Old' }
]
const REFS = { worktrees: [], branches: ['card/a'], numbers: [40, 99] }

let dir: string
/** The main checkout, and a linked worktree of it. */
let repo: string
let tree: string
let clock: number
let readerCalls: Call[]
let fail: boolean
let reader: GithubReader
let heard: ReaderEvent[]
let ps: typeof import('../../src/main/pr-stack')
let facts: typeof import('../../src/main/mcp/tool-handlers').realFactsDeps
let watch: typeof import('../../src/main/roadmap-pr-watch')

/** One reader read starts with `gh pr list --state open`; the newest-of-any-state list follows. */
const prReads = (): number =>
  readerCalls.filter((c) => c.args[1] === 'list' && c.args[3] === 'open').length
const directPrLists = (): string[][] =>
  h.direct.map((c) => c.args).filter((a) => a[0] === 'pr' && a[1] === 'list')
const missionRead = async (root = repo) => (await facts(root)).findPrs(REFS)
const pollRepo = (...repos: string[]): void =>
  reader.setDemand({ prRepos: repos, issueRepos: [], notificationRepos: [] })

beforeEach(async () => {
  dir = mkRealTmp('harnu-mission-reader-')
  h.userData = dir
  h.direct.length = 0
  repo = join(dir, 'proj')
  tree = join(dir, 'proj-a')
  const gitDir = join(repo, '.git', 'worktrees', 'a')
  mkdirSync(gitDir, { recursive: true })
  writeFileSync(join(gitDir, 'commondir'), '../..\n')
  mkdirSync(tree)
  writeFileSync(join(tree, '.git'), `gitdir: ${gitDir}\n`)

  vi.resetModules()
  clock = Date.parse('2026-12-17T12:00:00Z')
  readerCalls = []
  heard = []
  fail = false
  const { createGithubReader } = await import('../../src/main/automations/github-reader')
  reader = createGithubReader({
    runGh: async (args, opts) => {
      readerCalls.push({ args: [...args], opts })
      if (fail) throw new Error('gh exploded')
      return { stdout: JSON.stringify(PRS), stderr: '' }
    },
    now: () => clock,
    throttle: () => 'normal',
    readsPaused: () => false,
    // The poll is driven by hand with `beat()`: no timer runs.
    setTimeout: () => null,
    clearTimeout: () => {}
  })
  reader.onRead((e) => heard.push(e))
  ps = await import('../../src/main/pr-stack')
  ps.usePrReaderForTest(reader)
  facts = (await import('../../src/main/mcp/tool-handlers')).realFactsDeps
  watch = await import('../../src/main/roadmap-pr-watch')
})

afterEach(() => {
  reader.stop()
  ps.usePrReaderForTest(null)
  rmSync(dir, { recursive: true, force: true })
})

describe('mission facts read through prs() (AC-13)', () => {
  it("answers with the reader's PRs, and lists none itself", async () => {
    const j = await missionRead()
    expect(j.ghAvailable).toBe(true)
    expect(j.branches['card/a'].map((p) => p.number)).toEqual([41])
    expect(j.numbers[40]?.state).toBe('MERGED')
    expect(j.numbers[99]).toBeNull()
    expect(prReads()).toBe(1)
    expect(readerCalls.every((c) => c.opts.consumer === 'reader')).toBe(true)
    expect(directPrLists()).toEqual([])
  })

  it('a failed read is "could not tell", so the mission keeps its last-known facts', async () => {
    fail = true
    expect(await missionRead()).toMatchObject({ ghAvailable: false, branches: { 'card/a': [] } })
  })

  it('no mission source lists pull requests outside the reader', () => {
    for (const f of [
      'pr-stack.ts',
      'roadmap-pr-watch.ts',
      'mission-ipc.ts',
      'missions/facts.ts',
      'mcp/tool-handlers.ts'
    ]) {
      const src = readFileSync(join(__dirname, '../../src/main', f), 'utf8')
      expect(src, f).not.toMatch(/['"]pr['"]\s*,\s*['"]list['"]/)
    }
  })
})

describe('a mission read and an automation poll share one read (AC-12)', () => {
  it('the poll first, then the mission, inside freshMs()', async () => {
    pollRepo(repo)
    await reader.beat()
    clock += reader.freshMs() - 1
    await missionRead()
    expect(prReads()).toBe(1)
    expect(directPrLists()).toEqual([])
  })

  it('the mission first, then the poll, inside freshMs()', async () => {
    pollRepo(repo)
    await missionRead()
    clock += reader.freshMs() - 1
    await reader.beat()
    expect(prReads()).toBe(1)
    expect(directPrLists()).toEqual([])
  })

  it('a mission asked from a linked worktree shares the read of the main checkout', async () => {
    pollRepo(repo)
    await reader.beat()
    await missionRead(tree)
    expect(prReads()).toBe(1)
    expect(readerCalls.every((c) => c.opts.cwd === repo)).toBe(true)
  })

  it('a read a mission makes is announced once, one served from memory is not', async () => {
    await missionRead()
    await missionRead()
    expect(heard.map((e) => e.kind)).toEqual(['prs'])
    clock += 60_000
    await missionRead()
    expect(heard).toHaveLength(2)
    expect(prReads()).toBe(2)
  })
})

describe('the card watch reads through prs()', () => {
  const card: WatchCard = {
    slug: 'a',
    id: 'A',
    status: 'in-progress',
    executedIn: 'card/a',
    substrate: 'worktree'
  }
  const moves: string[][] = []
  /** One pass with the production PR read; only the board and the move are stubbed. */
  const pass = (checkout = repo): Promise<number> =>
    watch.runPrWatchPass({
      ...watch.defaultPrWatchDeps(),
      listFolders: async () => [checkout],
      locate: async () => ({ roadmapDir: dir, repoKey: checkout, checkout }),
      scanCards: async () => [card],
      enabled: async () => true,
      move: async (_folder, _slug, evidence) => {
        moves.push(evidence)
        return { ok: true, moved: true }
      },
      notify: () => {}
    })
  beforeEach(() => (moves.length = 0))

  it("moves the card on the reader's open PR, and lists none itself", async () => {
    expect(await pass()).toBe(1)
    expect(moves).toEqual([['pr:#41']])
    expect(prReads()).toBe(1)
    expect(directPrLists()).toEqual([])
  })

  it('a pass, a mission read and the poll in one period cost one read', async () => {
    pollRepo(repo)
    await reader.beat()
    clock += 30_000
    await pass()
    await missionRead()
    clock += 28_000
    await pass(tree)
    await reader.beat()
    expect(prReads()).toBe(1)
    expect(directPrLists()).toEqual([])
  })

  it("past ten polled repos it follows the reader's two-minute period", async () => {
    pollRepo(repo, ...Array.from({ length: 10 }, (_, i) => join(dir, `r${i}`)))
    await reader.beat()
    const before = prReads()
    clock += 118_000
    await pass()
    expect(prReads()).toBe(before)
  })

  it('a failed read moves nothing', async () => {
    fail = true
    expect(await pass()).toBe(0)
    expect(moves).toEqual([])
  })
})

describe('the merge-commit and CI-run reads stay as they were', () => {
  it('keep their caches and consumer missions, and never ask the reader', async () => {
    const deps = await facts(repo)
    for (let i = 0; i < 2; i++) {
      expect((await deps.findMainCi([40])).byNumber[40]).toBe('passing')
      expect((await deps.findBaseCi?.(['main']))?.byBase.main).toBe('passing')
    }
    expect(h.direct.map((c) => c.args.slice(0, 3))).toEqual([
      ['pr', 'view', '40'],
      ['run', 'list', '--commit'],
      ['run', 'list', '--branch']
    ])
    expect(h.direct.every((c) => (c.opts as GhRunOptions).consumer === 'missions')).toBe(true)
    expect(readerCalls).toEqual([])
  })
})
