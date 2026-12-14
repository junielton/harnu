/**
 * Automations P5 S-8 — the PR stack reads pull requests only through the shared GitHub reader
 * (`docs/specs/2026-12-11-automations-p5-events/spec.md`, S-8, R-1, D-2; mission stp-10 ac-1).
 *
 *  - No `gh pr list` is left in the PR stack's own source: the reader is the only place that lists PRs.
 *  - With the PR stack open (its background reloads) and automations polling the same repo, the repo
 *    gets one PR read per reader period.
 *  - A load on open and the manual refresh force a fresh read.
 *  - The PRs the canvas and the mission join see are the reader's, and the read is charged to `reader`.
 *
 * The reader here is a real `createGithubReader` over a fake `runGh`, swapped in with
 * `usePrReaderForTest`. Any `gh` call that does NOT go through it lands on the `execFile` seam below,
 * so a PR list read there (a call site reverted to a direct `gh` read) turns these tests red.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GhRunOptions } from '../../src/main/gh-runner'
import type { ThrottleState } from '../../src/main/github-budget-core'
import type { GithubReader } from '../../src/main/automations/github-reader'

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
  clock = Date.parse('2026-12-14T12:00:00Z')
  budget = { throttle: 'normal', paused: false }
  const { createGithubReader } = await import('../../src/main/automations/github-reader')
  reader = createGithubReader({
    runGh: async (args, opts) => {
      readerCalls.push({ args: [...args], opts })
      if (gate) await gate
      return { stdout: JSON.stringify(PRS), stderr: '' }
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
