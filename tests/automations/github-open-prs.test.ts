/**
 * Automations P5 S-13 — the reader reads every open PR. End to end on recorded `gh` answers: the real
 * shared reader feeds the real GitHub event sources, and `runGh` answers like a repo with more than
 * 100 PRs (AC-1, AC-2 of step stp-15).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GhRunOptions } from '../../src/main/gh-runner'
import type { AutomationEvent } from '../../src/main/automations/events-core'
import { createGithubReader, type GithubReader } from '../../src/main/automations/github-reader'
import { createGithubSources } from '../../src/main/automations/github-sources'
import type { Automation, Trigger } from '../../src/main/automations/types'

const MAIN = '/work/org/repo'
const SHA = '4be1c02' + 'a'.repeat(33)
const NEW_SHA = '9f8e7d6' + 'b'.repeat(33)

const failing = [{ status: 'COMPLETED', conclusion: 'FAILURE' }]
const passing = [{ status: 'COMPLETED', conclusion: 'SUCCESS' }]

const pr = (number: number, over: Record<string, unknown> = {}) => ({
  number,
  state: 'OPEN',
  headRefOid: SHA,
  author: { login: 'octo-cat' },
  statusCheckRollup: passing,
  latestReviews: [],
  updatedAt: '2026-12-13T10:00:00Z',
  ...over
})

/** The newest 100 PRs of a busy repo: numbers 301 to 400, all open and green. */
const newest100 = Array.from({ length: 100 }, (_, i) => pr(400 - i))

/** What `gh` answers, by list: `open` (--state open), `all` (--state all) and `view` by number. */
interface Repo {
  open: unknown[]
  all: unknown[]
  view: Map<number, unknown>
}

let repo: Repo
let reader: GithubReader
let clock: number
let emitted: AutomationEvent[]
let viewCalls: string[][]
/** While set, a list waits for the test to answer it (the race of the two lists). */
let racing: ((state: string) => Promise<string>) | null = null

const runGh = async (args: readonly string[], _opts: GhRunOptions) => {
  if (args[0] === 'pr' && args[1] === 'list') {
    const state = args[args.indexOf('--state') + 1]
    if (racing) return { stdout: await racing(state), stderr: '' }
    return { stdout: JSON.stringify(state === 'open' ? repo.open : repo.all), stderr: '' }
  }
  if (args[0] === 'pr' && args[1] === 'view') {
    viewCalls.push([...args])
    return { stdout: JSON.stringify(repo.view.get(Number(args[2]))), stderr: '' }
  }
  throw new Error(`unexpected gh call: ${args.join(' ')}`)
}

async function startSources(triggers: Trigger[]): Promise<void> {
  const sources = createGithubSources({
    reader,
    emit: (ev) => emitted.push(ev),
    now: () => clock,
    mainCheckout: (f) => f,
    repoName: async () => 'org/repo',
    viewer: () => 'me-dev',
    loadCursor: async () => null,
    saveCursor: async () => {}
  })
  await sources.start()
  await sources.reconcile([
    { enabled: true, triggers, folders: [MAIN], perFolder: {} } as unknown as Automation
  ])
}

const merges = (): AutomationEvent[] => emitted.filter((e) => e.on === 'merged')

/** One poll after the period has passed, as the reader's timer would make it. */
async function poll(): Promise<void> {
  clock += 61_000
  await reader.beat()
}

beforeEach(() => {
  clock = Date.parse('2026-12-13T10:00:00Z')
  emitted = []
  viewCalls = []
  racing = null
  repo = { open: [], all: [], view: new Map() }
  reader = createGithubReader({
    runGh,
    now: () => clock,
    throttle: () => 'normal',
    readsPaused: () => false,
    // The test beats by hand; nothing fires on its own.
    setTimeout: () => 0,
    clearTimeout: () => {}
  })
})

describe('AC-1: an open PR outside the newest 100 still emits check events', () => {
  it('goes red and green, though it is not in `gh pr list --state all --limit 100`', async () => {
    // PR 12 is old: 100 newer PRs push it out of the all-list, but it is still open.
    repo.all = newest100
    repo.open = [...newest100, pr(12)]
    await startSources([{ kind: 'pr', on: 'check-red' }])
    await poll() // the baseline read
    expect(emitted).toEqual([])

    repo.open = [...newest100, pr(12, { statusCheckRollup: failing })]
    await poll()
    expect(emitted.map((e) => [e.on, e.line])).toEqual([
      ['check-red', 'Trigger: checks red · org/repo#12 · 4be1c02']
    ])

    repo.open = [...newest100, pr(12, { statusCheckRollup: passing, headRefOid: NEW_SHA })]
    await poll()
    expect(emitted.map((e) => e.on)).toEqual(['check-red', 'check-green'])
  })
})

describe('AC-2: a PR that leaves both lists still emits its merge', () => {
  it('reads it by number and emits merged', async () => {
    repo.all = newest100
    repo.open = [...newest100, pr(12)]
    await startSources([{ kind: 'pr', on: 'merged' }])
    await poll() // the baseline read
    expect(viewCalls).toEqual([])

    // PR 12 merges, and by the next poll 100 newer PRs have been opened: it is in neither list.
    const merged = pr(12, { state: 'MERGED', mergedAt: '2026-12-13T10:30:00Z' })
    const newer = Array.from({ length: 100 }, (_, i) => pr(500 - i))
    repo.all = newer
    repo.open = [...newer, ...newest100] // the others are still open; only 12 is gone
    repo.view.set(12, merged)
    await poll()

    expect(viewCalls).toHaveLength(1)
    expect(viewCalls[0].slice(0, 3)).toEqual(['pr', 'view', '12'])
    // The 100 new PRs also emit `opened`; S-4 matches events to triggers, so look at merges only.
    expect(merges().map((e) => e.line)).toEqual(['Trigger: PR merged · org/repo#12 · 4be1c02'])
    // The same merge is not read or emitted again on the next poll.
    await poll()
    expect(viewCalls).toHaveLength(1)
    expect(merges()).toHaveLength(1)
  })

  it('keeps the PR open in the snapshot when the by-number read fails, and emits the merge on the retry', async () => {
    repo.all = newest100
    repo.open = [...newest100, pr(12)]
    await startSources([{ kind: 'pr', on: 'merged' }])
    await poll()

    repo.all = newest100.slice(0, 50)
    repo.open = newest100.slice(0, 50)
    // `view` has no answer yet: gh prints nothing parseable, as on a 502.
    await poll()
    expect(emitted).toEqual([])

    repo.view.set(12, pr(12, { state: 'MERGED' }))
    await poll()
    expect(emitted.map((e) => e.on)).toEqual(['merged'])
  })
})

/**
 * T83 change 3 — the open list and the newest 100 list are asked together, so GitHub may answer either
 * one first. A PR that merges between the two answers must read as merged, and fire once, either way.
 */
describe('a PR that merges between the two lists (T83)', () => {
  const merged12 = pr(12, {
    state: 'MERGED',
    mergedAt: '2026-12-13T10:30:00Z',
    updatedAt: '2026-12-13T10:30:00Z'
  })

  /** A poll whose lists GitHub answers in `order`, with `between` happening between the two answers. */
  async function pollRacing(order: ['open' | 'all', 'open' | 'all'], between: () => void) {
    const asked = new Map<string, (stdout: string) => void>()
    racing = (state) => new Promise((resolve) => asked.set(state, resolve))
    const polled = poll()
    await vi.waitFor(() => expect([...asked.keys()].sort()).toEqual(['all', 'open']))
    const answer = (state: 'open' | 'all'): void =>
      asked.get(state)!(JSON.stringify(state === 'open' ? repo.open : repo.all))
    answer(order[0])
    between()
    answer(order[1])
    await polled
    racing = null
  }
  const stateOf12 = (): unknown => reader.lastPrs(MAIN)?.prs.find((p) => p.number === 12)?.state

  for (const order of [
    ['open', 'all'],
    ['all', 'open']
  ] as ['open' | 'all', 'open' | 'all'][]) {
    it(`among the newest 100, with the ${order[0]} list answered first`, async () => {
      repo.open = [pr(12), pr(13)]
      repo.all = [pr(13), pr(12)]
      await startSources([{ kind: 'pr', on: 'merged' }])
      await poll() // the baseline read
      await pollRacing(order, () => {
        repo.open = [pr(13)]
        repo.all = [pr(13), merged12]
        repo.view.set(12, merged12)
      })
      expect(stateOf12()).toBe('MERGED')
      await poll()
      expect(merges()).toHaveLength(1)
    })

    it(`outside the newest 100, with the ${order[0]} list answered first`, async () => {
      repo.open = [...newest100, pr(12)]
      repo.all = newest100
      await startSources([{ kind: 'pr', on: 'merged' }])
      await poll()
      await pollRacing(order, () => {
        repo.open = newest100
        repo.view.set(12, merged12)
      })
      await poll()
      expect(merges()).toHaveLength(1)
    })
  }

  it('asks by number only for that PR, and keeps its record when the answer fails', async () => {
    repo.open = [pr(12), pr(13)]
    repo.all = [pr(13), pr(12)]
    await startSources([{ kind: 'pr', on: 'merged' }])
    await poll()
    expect(viewCalls).toEqual([]) // both lists agree: no extra read
    await pollRacing(['all', 'open'], () => {
      repo.open = [pr(13)]
      repo.all = [pr(13), merged12]
    })
    expect(viewCalls.map((c) => c[2])).toEqual(['12'])
    expect(stateOf12()).toBe('OPEN')
    expect(reader.lastPrs(MAIN)?.prs).toHaveLength(2)
    await poll() // the next read has it
    expect(stateOf12()).toBe('MERGED')
    expect(merges()).toHaveLength(1)
  })
})
