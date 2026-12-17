/**
 * Automations P5 S-10 — the review pane reads pull requests only through the shared GitHub reader
 * (`docs/specs/2026-12-11-automations-p5-events/spec.md`, S-10, R-1, D-2, AC-12, AC-13; mission stp-12).
 *
 *  - No `gh pr list` is left in the review pane's source.
 *  - Opening the pane right after the PR stack (or a worktree's pane) read the repo lists nothing anew.
 *  - An open reads anew once the shared read is older than the reader's period; Refresh always does.
 *  - The pane shows what it showed before: the same fields, and the newest PR of a branch.
 *  - A read that fails or is held back keeps the last known PR, as the pane's own cache did.
 *
 * Nothing is injected: the PR stack and the pane run on the app's one reader, over the real `runGh`
 * and a fake `gh` at `execFile`. `git` is real, on a small repo. Only `Date` is faked.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkRealTmp } from '../helpers/tmp'

// Real git on a real repo: give a loaded runner room.
vi.setConfig({ testTimeout: 20_000 })

const gh = vi.hoisted(() => ({
  calls: [] as { args: string[]; cwd: string }[],
  answer: (() => []) as (args: string[]) => unknown,
  /** While set, `gh` answers wait for it. */
  gate: null as Promise<void> | null,
  userData: ''
}))

vi.mock('electron', () => ({
  app: { getPath: (): string => gh.userData },
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../../src/main/appimage-env', () => ({
  spawnEnvOnce: async (): Promise<Record<string, string>> => ({ ...process.env }) as never
}))
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  type Cb = (err: Error | null, out?: { stdout: string; stderr: string }) => void
  const execFile = (file: string, args: string[], opts: { cwd?: string }, cb: Cb): unknown => {
    if (file !== 'gh') {
      return real.execFile(file, args, opts as object, (err, stdout, stderr) =>
        cb(err, { stdout: String(stdout), stderr: String(stderr) })
      )
    }
    gh.calls.push({ args, cwd: opts.cwd ?? '' })
    setTimeout(async () => {
      await gh.gate
      try {
        const out = args[0] === 'pr' && args[1] !== 'review' ? gh.answer(args) : {}
        cb(null, { stdout: JSON.stringify(out), stderr: '' })
      } catch (err) {
        cb(err as Error)
      }
    }, 0)
    return undefined
  }
  return { ...real, execFile }
})

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    encoding: 'utf8'
  }).trim()

const pr = (number: number, over: object = {}): Record<string, unknown> => ({
  number,
  id: `PR_${number}`,
  title: `Title ${number}`,
  headRefName: `feat/${number}`,
  headRefOid: 'a'.repeat(40),
  baseRefName: 'main',
  state: 'OPEN',
  isDraft: false,
  reviewDecision: '',
  statusCheckRollup: [],
  url: `https://github.com/org/proj/pull/${number}`,
  author: { login: 'octo-cat' },
  updatedAt: '2026-12-17T10:00:00Z',
  ...over
})

/** Every `gh pr list`: one reader read is two (the open PRs, then the newest of any state). */
const lists = (): string[][] =>
  gh.calls.filter((c) => c.args[0] === 'pr' && c.args[1] === 'list').map((c) => c.args)

const failure = (over: object): Error => Object.assign(new Error('gh failed'), over)

let dir: string
let repo: string
let tree: string
let clock: number
let review: typeof import('../../src/main/review-ipc')
let stack: typeof import('../../src/main/pr-stack')
let tracker: typeof import('../../src/main/github-budget-tracker')

const tick = (ms: number): void => void vi.setSystemTime((clock += ms))

beforeEach(async () => {
  dir = mkRealTmp('harnu-review-reader-')
  gh.userData = join(dir, 'user-data')
  mkdirSync(gh.userData)
  repo = join(dir, 'proj')
  tree = join(dir, 'proj-feat-a')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'remote', 'add', 'origin', 'https://github.com/org/proj.git')
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'base')
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/a', tree)
  writeFileSync(join(tree, 'a.txt'), 'two\n')
  git(tree, 'commit', '-q', '-am', 'change')

  gh.calls = []
  gh.gate = null
  gh.answer = () => [pr(41, { headRefName: 'feat/a' })]
  clock = Date.parse('2026-12-17T12:00:00Z')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(clock)
  vi.resetModules()
  review = await import('../../src/main/review-ipc')
  stack = await import('../../src/main/pr-stack')
  tracker = await import('../../src/main/github-budget-tracker')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

describe('the review pane source (S-10)', () => {
  it('lists no pull requests itself', () => {
    const src = readFileSync(join(__dirname, '../../src/main/review-ipc.ts'), 'utf8')
    expect(src).not.toMatch(/['"]pr['"]\s*,\s*['"]list['"]/)
  })
})

describe('the pane shares the read', () => {
  it('opening it right after the PR stack read the same repo makes no new list call', async () => {
    await stack.loadPrStack(repo, [])
    expect(lists()).toHaveLength(2)
    tick(30_000)
    const snap = await review.loadReview({ folder: tree })
    expect(lists()).toHaveLength(2)
    expect(snap.evidence.pr).toMatchObject({ applicable: true, pr: { number: 41 } })
  })

  it('the PR stack takes the read the pane made, at the main checkout, charged to reader', async () => {
    const record = vi.spyOn(tracker.githubBudget, 'record')
    await review.loadReview({ folder: tree })
    expect(gh.calls.map((c) => c.cwd)).toEqual([repo, repo])
    expect(record.mock.calls).toEqual([
      ['reader', 'graphql'],
      ['reader', 'graphql']
    ])
    await stack.loadPrStack(repo, [], { background: true })
    expect(lists()).toHaveLength(2)
  })

  it('an open reads anew once the shared read is older than the reader period', async () => {
    await review.loadReview({ folder: tree })
    tick(58_000)
    await review.loadReview({ folder: tree })
    expect(lists()).toHaveLength(2)
    tick(1_000)
    gh.answer = () => [pr(41, { headRefName: 'feat/a', reviewDecision: 'APPROVED' })]
    const snap = await review.loadReview({ folder: tree })
    expect(lists()).toHaveLength(4)
    expect(snap.evidence.pr).toMatchObject({ pr: { reviewDecision: 'APPROVED' } })
  })

  it('an open follows the reader period: five minutes while the budget is low', async () => {
    vi.spyOn(tracker.githubBudget, 'state').mockReturnValue('low')
    await review.loadReview({ folder: tree })
    tick(298_000)
    await review.loadReview({ folder: tree })
    expect(lists()).toHaveLength(2)
    tick(1_000)
    await review.loadReview({ folder: tree })
    expect(lists()).toHaveLength(4)
  })

  it('Refresh reads anew, even right after a read', async () => {
    await review.loadReview({ folder: tree })
    tick(1_000)
    await review.loadReview({ folder: tree, force: true })
    expect(lists()).toHaveLength(4)
  })
})

describe('the pane shows what it showed before (AC-13)', () => {
  it('fills every PR fact of the header from the shared read', async () => {
    const headOid = git(tree, 'rev-parse', 'HEAD')
    gh.answer = () => [
      pr(41, {
        headRefName: 'feat/a',
        headRefOid: headOid,
        isDraft: true,
        reviewDecision: 'CHANGES_REQUESTED',
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }
        ]
      })
    ]
    const snap = await review.loadReview({ folder: tree })
    expect(snap.evidence.pr).toEqual({
      applicable: true,
      pr: {
        number: 41,
        title: 'Title 41',
        url: 'https://github.com/org/proj/pull/41',
        state: 'OPEN',
        isDraft: true,
        reviewDecision: 'CHANGES_REQUESTED',
        ci: 'failing'
      }
    })
    expect(snap.head).toMatchObject({ prNumber: 41, sha: headOid, freshness: 'current' })
    expect(snap.viewed.prNodeId).toBe('PR_41')
    expect(snap.base).toBe('main')
    expect(snap.files.map((f) => f.path)).toEqual(['a.txt'])
  })

  it('binds a branch with two PRs to the newest one, as one newest-first list did', async () => {
    const older = pr(30, { headRefName: 'feat/a' })
    const newer = pr(41, { headRefName: 'feat/a', state: 'CLOSED' })
    gh.answer = (args) => (args[3] === 'open' ? [older] : [newer, older])
    const snap = await review.loadReview({ folder: tree })
    expect(snap.evidence.pr).toMatchObject({ pr: { number: 41, state: 'CLOSED' } })
  })
})

describe('when the read brings nothing new', () => {
  const known = { applicable: true, pr: { number: 41 } }
  const unavailable = { applicable: false, reason: 'gh-unavailable' }

  it('keeps the last known PR while the budget holds reads back, on an open and on Refresh', async () => {
    await review.loadReview({ folder: tree })
    vi.spyOn(tracker.githubBudget, 'readsPaused').mockReturnValue(true)
    tick(2 * 3_600_000)
    expect((await review.loadReview({ folder: tree })).evidence.pr).toMatchObject(known)
    expect((await review.loadReview({ folder: tree, force: true })).evidence.pr).toMatchObject(
      known
    )
    expect(lists()).toHaveLength(2)
  })

  it('keeps the last known PR when an open cannot reach GitHub, and asks again next time', async () => {
    await review.loadReview({ folder: tree })
    tick(60_000)
    gh.answer = () => {
      throw failure({ code: 1, stderr: 'error connecting to api.github.com' })
    }
    expect((await review.loadReview({ folder: tree })).evidence.pr).toMatchObject(known)
    gh.answer = () => [pr(41, { headRefName: 'feat/a', state: 'MERGED' })]
    expect((await review.loadReview({ folder: tree })).evidence.pr).toMatchObject({
      pr: { number: 41, state: 'MERGED' }
    })
  })

  it('says GitHub is unavailable when Refresh itself fails', async () => {
    await review.loadReview({ folder: tree })
    gh.answer = () => {
      throw failure({ code: 1, stderr: 'error connecting to api.github.com' })
    }
    const snap = await review.loadReview({ folder: tree, force: true })
    expect(snap.evidence.pr).toEqual(unavailable)
  })

  describe('a gh that does not answer', () => {
    let release!: () => void
    beforeEach(() => {
      // The pane waits 15 s for the PRs; the test does not.
      const real = globalThis.setTimeout
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) =>
        real(fn, ms === 15_000 ? 20 : ms)) as typeof setTimeout)
    })
    const hang = (): void => void (gh.gate = new Promise((r) => (release = r)))
    afterEach(() => release())

    it('opens on the git evidence after 15 s, and the read still lands for the next open', async () => {
      hang()
      const snap = await review.loadReview({ folder: tree })
      expect(snap.evidence.pr).toEqual(unavailable)
      expect(snap.files.map((f) => f.path)).toEqual(['a.txt'])
      release()
      await vi.waitFor(() => expect(lists()).toHaveLength(2))
      expect((await review.loadReview({ folder: tree })).evidence.pr).toMatchObject(known)
      expect(lists()).toHaveLength(2)
    })

    it('opens on the last known PR when there is one', async () => {
      await review.loadReview({ folder: tree })
      tick(60_000)
      hang()
      expect((await review.loadReview({ folder: tree })).evidence.pr).toMatchObject(known)
    })
  })

  it.each([
    ['no gh', { code: 'ENOENT' }],
    ['gh signed out', { code: 4, stderr: 'To get started, please run: gh auth login' }],
    ['not a GitHub remote', { code: 1, stderr: 'none of the git remotes point to GitHub' }]
  ])('%s: the git evidence alone, never a throw', async (_name, err) => {
    gh.answer = () => {
      throw failure(err)
    }
    const snap = await review.loadReview({ folder: tree })
    expect(snap.evidence.pr).toEqual(unavailable)
    expect(snap.files.map((f) => f.path)).toEqual(['a.txt'])
  })
})

describe('submitting a review checks the base against the shared read', () => {
  const submit = (): ReturnType<typeof review.submitReview> =>
    review.submitReview({
      folder: tree,
      prNumber: 41,
      verdict: 'comment',
      body: 'Looks right.',
      base: 'main',
      headRef: 'feat/a',
      headOid: git(tree, 'rev-parse', 'HEAD')
    })
  const reviews = (): string[][] =>
    gh.calls.filter((c) => c.args[1] === 'review').map((c) => c.args)

  it('lists nothing anew right after the pane read, and sends the review', async () => {
    await review.loadReview({ folder: tree })
    expect(await submit()).toMatchObject({ ok: true })
    expect(lists()).toHaveLength(2)
    expect(reviews()).toHaveLength(1)
  })

  it('refuses when the PR moved to another base while the pane sat open', async () => {
    await review.loadReview({ folder: tree })
    tick(5 * 60_000)
    gh.answer = () => [pr(41, { headRefName: 'feat/a', baseRefName: 'release' })]
    expect(await submit()).toMatchObject({ ok: false, refusal: 'base-mismatch' })
    expect(reviews()).toEqual([])
  })
})
