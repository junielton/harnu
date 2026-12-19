/**
 * Automations P5 S-8 — the PR stack reads pull requests only through the shared GitHub reader
 * (`docs/specs/2026-12-11-automations-p5-events/spec.md`, S-8, R-1, D-2; mission stp-10 ac-1).
 *
 *  - No `gh pr list` is left in the PR stack's own source: the reader is the only place that lists PRs.
 *  - With the PR stack open (its background reloads) and automations polling the same repo, the repo
 *    gets one PR read per reader period.
 *  - The canvas being shown shares the period's read (S-11); the manual refresh forces a fresh one.
 *  - The PRs the canvas and the mission join see are the reader's, and the read is charged to `reader`.
 *  - Every real read reaches the automations' event sources once, whoever asked for it (PR #607 review).
 *  - The canvas timestamp is the time of the read it shows, not of the reload that showed it.
 *  - A linked worktree shares its main checkout's read, and the mission reads follow the reader's period.
 *
 * The reader here is a real `createGithubReader` over a fake `runGh`, swapped in with
 * `usePrReaderForTest`. Any `gh` call that does NOT go through it lands on the `execFile` seam below,
 * so a PR list read there (a call site reverted to a direct `gh` read) turns these tests red.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GhRunOptions } from '../../src/main/gh-runner'
import type { ThrottleState } from '../../src/main/github-budget-core'
import type { AutomationEvent } from '../../src/main/automations/events-core'
import type { GithubReader, ReaderEvent } from '../../src/main/automations/github-reader'
import { createGithubSources, type GithubSources } from '../../src/main/automations/github-sources'
import type { Automation, Trigger } from '../../src/main/automations/types'
import { mkRealTmp } from '../helpers/tmp'

/** Every `gh` call that reached `execFile`, i.e. did not go through the injected reader. */
const direct = vi.hoisted(() => ({ calls: [] as string[][] }))

vi.mock('electron', () => ({ ipcMain: { handle: (): void => {} } }))
vi.mock('../../src/main/appimage-env', () => ({
  spawnEnvOnce: async (): Promise<Record<string, string>> => ({ ...process.env }) as never
}))
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  type Cb = (err: Error | null, out?: { stdout: string; stderr: string }) => void
  const execFile = (file: string, args: string[], _opts: object, cb: Cb): void => {
    if (file === 'gh') {
      direct.calls.push(args)
      // The review threads query stays the canvas' own call (S-8): answer it empty.
      const stdout = args[0] === 'api' ? '{}' : '[]'
      setTimeout(() => cb(null, { stdout, stderr: '' }), 0)
      return
    }
    // `git` (default branch, behind counts) fails on the fake repo path: the canvas degrades.
    setTimeout(() => cb(Object.assign(new Error('not a git repo'), { code: 128 })), 0)
  }
  return { ...real, execFile }
})

const REPO = '/work/org/proj'
const PRS = [
  { number: 41, headRefName: 'feat/a', baseRefName: 'main', state: 'OPEN', title: 'A' },
  { number: 42, headRefName: 'feat/b', baseRefName: 'feat/a', state: 'OPEN', title: 'B' },
  { number: 40, headRefName: 'feat/old', baseRefName: 'main', state: 'MERGED', title: 'Old' }
]

type Call = { args: string[]; opts: GhRunOptions }

let clock = 0
let budget: { throttle: ThrottleState; paused: boolean }
let readerCalls: Call[]
/** While set, the reader's `gh` answers wait for it (overlapping asks). */
let gate: Promise<void> | null
/** What the reader's `gh` prints for a call; {@link PRS} unless a test says otherwise. */
let answer: (args: readonly string[]) => unknown
let reader: GithubReader
let ps: typeof import('../../src/main/pr-stack')

/** One reader read starts with `gh pr list --state open`; the newest-of-any-state list follows. */
const prReads = (): number =>
  readerCalls.filter((c) => c.args[0] === 'pr' && c.args[1] === 'list' && c.args[3] === 'open')
    .length
const directPrLists = (): string[][] => direct.calls.filter((a) => a[0] === 'pr')

beforeEach(async () => {
  vi.resetModules()
  direct.calls = []
  readerCalls = []
  gate = null
  answer = () => PRS
  clock = Date.parse('2026-12-14T12:00:00Z')
  budget = { throttle: 'normal', paused: false }
  const { createGithubReader } = await import('../../src/main/automations/github-reader')
  reader = createGithubReader({
    runGh: async (args, opts) => {
      readerCalls.push({ args: [...args], opts })
      if (gate) await gate
      return { stdout: JSON.stringify(answer(args)), stderr: '' }
    },
    now: () => clock,
    throttle: () => budget.throttle,
    readsPaused: () => budget.paused,
    // The poll is driven by hand with `beat()`: no timer runs.
    setTimeout: () => null,
    clearTimeout: () => {}
  })
  ps = await import('../../src/main/pr-stack')
  ps.usePrReaderForTest(reader)
})

afterEach(() => {
  reader.stop()
  ps.usePrReaderForTest(null)
})

describe('the PR stack source (S-8)', () => {
  const src = readFileSync(join(__dirname, '../../src/main/pr-stack.ts'), 'utf8')

  it('lists no pull requests itself: no `gh pr list` call is left outside the reader', () => {
    expect(src).not.toMatch(/['"]pr['"]\s*,\s*['"]list['"]/)
    // The reader is where the list lives.
    const readerSrc = readFileSync(
      join(__dirname, '../../src/main/automations/github-reader.ts'),
      'utf8'
    )
    expect(readerSrc).toMatch(/\['pr', 'list'/)
  })

  it('reads PRs through the reader: fetchPrs asks prReader.prs()', () => {
    expect(src).toMatch(/prReader\.prs\(/)
  })
})

describe('the canvas reads through the reader', () => {
  it("draws the reader's PRs, and lists none through a direct gh call", async () => {
    const snap = await ps.loadPrStackThrottled(REPO, [])
    expect(snap.ghAvailable).toBe(true)
    expect(snap.ghFailure).toBeNull()
    // The open PRs are the graph; the merged one is in the read, not on the canvas.
    expect(snap.graph.nodes.map((n) => n.pr.number).sort()).toEqual([41, 42])
    expect(prReads()).toBe(1)
    expect(directPrLists()).toEqual([])
  })

  it('charges the shared read to consumer reader, GraphQL, at the repo root', async () => {
    await ps.loadPrStackThrottled(REPO, [])
    const lists = readerCalls.filter((c) => c.args[1] === 'list')
    expect(lists).toHaveLength(2)
    for (const c of lists) {
      expect(c.opts).toMatchObject({ consumer: 'reader', resource: 'graphql', cwd: resolve(REPO) })
    }
  })

  it('keeps the review threads query as its own call, consumer pr-stack', async () => {
    await ps.loadPrStackThrottled(REPO, [])
    expect(direct.calls.filter((a) => a[0] === 'api' && a[1] === 'graphql')).toHaveLength(1)
  })
})

describe('one PR read per reader period (AC-19 for the PR stack)', () => {
  it('the PR stack open plus automations on the same repo read the PR list once a period', async () => {
    // Automations poll this repo (a live PR trigger names it).
    reader.setDemand({ prRepos: [REPO], issueRepos: [], notificationRepos: [] })
    await ps.loadPrStackThrottled(REPO, []) // the canvas opens: a fresh read
    expect(prReads()).toBe(1)

    // A minute of the canvas' background reloads and the automations' beat, interleaved.
    for (let s = 0; s < 55; s += 5) {
      clock += 5_000
      await ps.loadPrStackThrottled(REPO, [], { background: true })
      if (s % 15 === 0) await reader.beat()
    }
    expect(prReads()).toBe(1)

    // Ten more periods: each costs one read, whoever asks first.
    for (let period = 0; period < 10; period++) {
      clock += 60_000
      await reader.beat()
      await ps.loadPrStackThrottled(REPO, [], { background: true })
      await ps.loadPrStackThrottled(REPO, [], { background: true })
      await reader.beat()
    }
    expect(prReads()).toBe(11)
    expect(directPrLists()).toEqual([])
  })

  it('the canvas shown again inside a period shares the read; past it, or on Refresh, it reads (S-11)', async () => {
    await reader.prs(REPO) // the automations' read
    expect(prReads()).toBe(1)

    clock += 20_000
    const snap = await ps.loadPrStackThrottled(REPO, [], { opening: true })
    expect(prReads()).toBe(1)
    expect(snap.graph.nodes).toHaveLength(2)

    await ps.loadPrStackThrottled(REPO, []) // Refresh
    expect(prReads()).toBe(2)

    clock += 59_000
    await ps.loadPrStackThrottled(REPO, [], { opening: true })
    expect(prReads()).toBe(3)
  })

  it('concurrent asks share one read in flight (single flight), even a manual refresh', async () => {
    let release!: () => void
    gate = new Promise((r) => (release = r))
    const poll = reader.prs(REPO, { maxAgeMs: 0 }) // the automations' read, still in flight
    const loads = Promise.all([
      ps.loadPrStackThrottled(REPO, []),
      ps.loadPrStackThrottled(REPO, [], { background: true })
    ])
    await new Promise((r) => setTimeout(r, 30)) // both loads are now waiting on the read
    release()
    await Promise.all([poll, loads])
    expect(prReads()).toBe(1)
  })

  it('the mission join shares the same read', async () => {
    await ps.loadPrStackThrottled(REPO, [])
    const j = await ps.findPrsForWorktrees(REPO, { worktrees: [], branches: [], numbers: [42] })
    expect(j.ghAvailable).toBe(true)
    expect(j.numbers[42]?.title).toBe('B')
    expect(prReads()).toBe(1)
  })

  it("a background reload follows the reader's own age: five minutes at low", async () => {
    budget.throttle = 'low'
    await ps.loadPrStackThrottled(REPO, [])
    clock += 4 * 60_000
    await ps.loadPrStack(REPO, [], { background: true })
    expect(prReads()).toBe(1)
    clock += 60_000
    await ps.loadPrStack(REPO, [], { background: true })
    expect(prReads()).toBe(2)
  })
})

describe('the canvas timestamp is the age of the read it shows (PR #607 verification)', () => {
  it('a background reload served from memory keeps the time of the shared read', async () => {
    const opened = await ps.loadPrStackThrottled(REPO, [])
    expect(opened.fetchedAt).toBe(clock)
    const readAt = clock
    clock += 55_000
    const reload = await ps.loadPrStackThrottled(REPO, [], { background: true })
    expect(prReads()).toBe(1)
    expect(reload.fetchedAt).toBe(readAt)

    clock += 5_000
    const next = await ps.loadPrStackThrottled(REPO, [], { background: true })
    expect(prReads()).toBe(2)
    expect(next.fetchedAt).toBe(clock)
  })
})

describe('the manual refresh forces a read', () => {
  it('a load without background asks with maxAgeMs 0, even right after the poll', async () => {
    reader.setDemand({ prRepos: [REPO], issueRepos: [], notificationRepos: [] })
    await reader.beat()
    expect(prReads()).toBe(1)
    clock += 1_000
    await ps.loadPrStackThrottled(REPO, []) // the refresh button
    expect(prReads()).toBe(2)
    clock += 1_000
    await ps.loadPrStackThrottled(REPO, [], { background: true }) // shares the fresh read
    expect(prReads()).toBe(2)
  })
})

describe("a screen's read reaches the automations (PR #607 review)", () => {
  const SHA = '4be1c02' + 'a'.repeat(33)
  const pr = (number: number, over: object = {}): Record<string, unknown> => ({
    number,
    state: 'OPEN',
    headRefName: `feat/${number}`,
    baseRefName: 'main',
    headRefOid: SHA,
    author: { login: 'octo-cat' },
    ...over
  })
  const newest100 = Array.from({ length: 100 }, (_, i) => pr(200 + i))

  /** GitHub as the fake `gh` sees it: PR 12 is open, and older than the newest 100. */
  let pr12: Record<string, unknown>
  let events: AutomationEvent[]
  let reads: ReaderEvent[]
  let sources: GithubSources

  async function watch(triggers: Trigger[], folders: string[] = [REPO]): Promise<void> {
    await sources.reconcile([
      { enabled: true, triggers, folders, perFolder: {} } as unknown as Automation
    ])
  }

  beforeEach(async () => {
    pr12 = pr(12)
    events = []
    reads = []
    answer = (args) => {
      if (args[1] === 'view') return pr12
      return args[3] === 'open' && pr12.state === 'OPEN' ? [...newest100, pr12] : newest100
    }
    reader.onRead((e) => reads.push(e))
    sources = createGithubSources({
      reader,
      emit: (ev) => void events.push(ev),
      now: () => clock,
      mainCheckout: (f) => f,
      repoName: async () => 'org/proj',
      viewer: () => 'me-dev',
      loadState: async () => ({ cursor: null, hints: [] }),
      saveState: async () => {}
    })
    await sources.start()
  })
  afterEach(() => sources.dispose())

  it('opening the canvas, then Refresh, between two polls: a merge outside the newest 100 fires once', async () => {
    await watch([{ kind: 'pr', on: 'merged' }])
    await reader.beat() // the baseline
    expect(events).toEqual([])

    pr12 = pr(12, { state: 'MERGED', mergedAt: '2026-12-14T12:00:05Z' })
    clock += 10_000
    await ps.loadPrStackThrottled(REPO, []) // the canvas opens: reads PR 12 by number, merged
    clock += 10_000
    await ps.loadPrStackThrottled(REPO, []) // Refresh: PR 12 is in neither list any more
    clock += 61_000
    await reader.beat()

    expect(events.map((e) => [e.on, e.line])).toEqual([
      ['merged', 'Trigger: PR merged · org/proj#12 · 4be1c02']
    ])
  })

  it('announces a real read once: not per single-flight caller, not from memory, not again from the beat', async () => {
    await watch([{ kind: 'pr', on: 'merged' }])
    let release!: () => void
    gate = new Promise((r) => (release = r))
    const asks = Promise.all([
      reader.beat(),
      ps.loadPrStackThrottled(REPO, []),
      ps.loadPrStackThrottled(REPO, [], { background: true })
    ])
    await new Promise((r) => setTimeout(r, 30)) // all three now wait on the one read
    release()
    await asks
    expect(prReads()).toBe(1)
    expect(reads).toHaveLength(1)

    clock += 10_000
    await ps.loadPrStackThrottled(REPO, [], { background: true }) // from memory
    await reader.beat() // from memory
    expect(prReads()).toBe(1)
    expect(reads).toHaveLength(1)

    await ps.loadPrStackThrottled(REPO, []) // a screen's real read
    await reader.beat() // served the same read
    expect(prReads()).toBe(2)
    expect(reads).toHaveLength(2)
  })

  it('a read of a repo no automation watches starts nothing and asks for no poll', async () => {
    await watch([{ kind: 'pr', on: 'merged' }])
    await reader.beat()
    const OTHER = '/work/org/other'
    await ps.loadPrStackThrottled(OTHER, [])
    pr12 = pr(12, { state: 'MERGED' })
    clock += 10_000
    await ps.loadPrStackThrottled(OTHER, [])
    expect(events).toEqual([])

    // The watched repo still has its own baseline: the same merge fires there, once.
    const before = prReads()
    clock += 61_000
    await reader.beat()
    expect(prReads()).toBe(before + 1) // only the watched repo is polled
    expect(events.map((e) => e.on)).toEqual(['merged'])
  })

  it("a repo that starts being watched takes the screen's last read as its baseline, once", async () => {
    await ps.loadPrStackThrottled(REPO, []) // nobody watches yet
    clock += 10_000
    await watch([{ kind: 'pr', on: 'merged' }])
    await reader.beat() // served from memory, handed on as the baseline
    expect(prReads()).toBe(1)
    expect(reads).toHaveLength(2)
    await reader.beat()
    expect(reads).toHaveLength(2)

    pr12 = pr(12, { state: 'MERGED' })
    clock += 61_000
    await reader.beat()
    expect(events.map((e) => e.on)).toEqual(['merged'])
  })

  it('a repo watched again after a pause takes the read made meanwhile as its new baseline', async () => {
    await watch([{ kind: 'pr', on: 'merged' }])
    await reader.beat()
    await sources.reconcile([]) // the automation is switched off
    clock += 5_000
    await ps.loadPrStackThrottled(REPO, []) // a screen reads the repo nobody watches
    await watch([{ kind: 'pr', on: 'merged' }])
    await reader.beat() // served from memory: handed on again, as the new baseline
    expect(prReads()).toBe(2)

    pr12 = pr(12, { state: 'MERGED' })
    clock += 61_000
    await reader.beat()
    expect(events.map((e) => e.on)).toEqual(['merged'])
  })

  it('a failed screen read right after the watch does not stand in for the baseline', async () => {
    await ps.loadPrStackThrottled(REPO, []) // nobody watches yet
    await watch([{ kind: 'pr', on: 'merged' }])
    const good = answer
    answer = () => {
      throw new Error('gh exploded')
    }
    clock += 1_000
    await ps.loadPrStackThrottled(REPO, []) // Refresh fails
    answer = good
    await reader.beat() // the read in memory is still the baseline to hand on
    expect(prReads()).toBe(2)

    pr12 = pr(12, { state: 'MERGED' })
    clock += 61_000
    await reader.beat()
    expect(events.map((e) => e.on)).toEqual(['merged'])
  })

  it('a failed read is announced as failed and moves no baseline', async () => {
    await watch([{ kind: 'pr', on: 'merged' }])
    await reader.beat()
    const good = answer
    answer = () => {
      throw new Error('gh exploded')
    }
    clock += 10_000
    await ps.loadPrStackThrottled(REPO, [])
    expect(reads.map((e) => e.read.status)).toEqual(['ok', 'failed'])

    answer = good
    pr12 = pr(12, { state: 'MERGED' })
    clock += 61_000
    await reader.beat()
    expect(events.map((e) => e.on)).toEqual(['merged'])
  })
})

describe('a linked worktree shares the read of its main checkout (PR #607 review)', () => {
  let dir: string
  let main: string
  let tree: string

  beforeEach(() => {
    dir = mkRealTmp('harnu-pr-reader-')
    main = join(dir, 'proj')
    tree = join(dir, 'proj-feat-a')
    const gitDir = join(main, '.git', 'worktrees', 'feat-a')
    mkdirSync(gitDir, { recursive: true })
    writeFileSync(join(gitDir, 'commondir'), '../..\n')
    mkdirSync(tree)
    writeFileSync(join(tree, '.git'), `gitdir: ${gitDir}\n`)
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('a canvas on the worktree, one on the main checkout and the poll read once', async () => {
    reader.setDemand({ prRepos: [main], issueRepos: [], notificationRepos: [] })
    await reader.beat()
    const snap = await ps.loadPrStackThrottled(tree, [], { background: true })
    await ps.loadPrStackThrottled(main, [], { background: true })
    await ps.findPrsForWorktrees(tree, { worktrees: [], branches: [], numbers: [42] })
    expect(prReads()).toBe(1)
    expect(readerCalls.every((c) => c.opts.cwd === main)).toBe(true)
    // The canvas itself is still the worktree's own.
    expect(snap.repoPath).toBe(tree)
  })

  it('a path outside any git repo is read as itself', async () => {
    const plain = join(dir, 'plain')
    mkdirSync(plain)
    await ps.loadPrStackThrottled(plain, [])
    expect(prReads()).toBe(1)
    expect(readerCalls[0].opts.cwd).toBe(plain)
  })
})

describe("the mission reads follow the reader's period (AC-12)", () => {
  it('past ten polled repos, a repo with an open mission is read once per two-minute period', async () => {
    const repos = Array.from({ length: 11 }, (_, i) => `/work/org/r${i}`)
    const readsOf = (repo: string): number =>
      readerCalls.filter((c) => c.args[3] === 'open' && c.opts.cwd === resolve(repo)).length
    reader.setDemand({ prRepos: repos, issueRepos: [], notificationRepos: [] })
    for (let period = 1; period <= 5; period++) {
      await reader.beat()
      for (let s = 0; s < 120; s += 10) {
        await ps.findPrsForWorktrees(repos[0], { worktrees: [], branches: [], numbers: [42] })
        clock += 10_000
      }
      expect(readsOf(repos[0])).toBe(period)
    }
  })
})

describe('reader statuses as the canvas reads them', () => {
  it("maps every reader status to the canvas' availability and failure", () => {
    const read = (status: never, error?: unknown) =>
      ps.prFetchOf({ status, current: null, previous: null, ...(error ? { error } : {}) })
    expect(read('missing' as never)).toEqual({ prs: [], ghAvailable: false, ghFailure: null })
    expect(read('signed-out' as never)).toEqual({ prs: [], ghAvailable: false, ghFailure: null })
    expect(read('no-remote' as never)).toEqual({ prs: [], ghAvailable: false, ghFailure: null })
    expect(read('paused' as never)).toEqual({ prs: [], ghAvailable: true, ghFailure: 'rateLimit' })
    expect(read('failed' as never)).toEqual({ prs: [], ghAvailable: true, ghFailure: 'other' })
    expect(
      read('failed' as never, { killed: true, signal: 'SIGTERM', code: null, message: 't' })
    ).toEqual({ prs: [], ghAvailable: true, ghFailure: 'timeout' })
  })

  it('a timed-out read is a refresh failure on the canvas, not an unavailable CLI', async () => {
    const { createGithubReader } = await import('../../src/main/automations/github-reader')
    ps.usePrReaderForTest(
      createGithubReader({
        runGh: async () => {
          throw Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' })
        },
        now: () => clock,
        throttle: () => 'normal',
        readsPaused: () => false,
        setTimeout: () => null,
        clearTimeout: () => {}
      })
    )
    const snap = await ps.loadPrStack(REPO, [])
    expect(snap.ghAvailable).toBe(true)
    expect(snap.ghFailure).toBe('timeout')
  })

  it('while reads are paused with nothing read yet, the canvas says the limit held it back', async () => {
    budget.paused = true
    const snap = await ps.loadPrStack(REPO, [])
    expect(snap.ghFailure).toBe('rateLimit')
    expect(prReads()).toBe(0)
    expect(directPrLists()).toEqual([])
  })
})
