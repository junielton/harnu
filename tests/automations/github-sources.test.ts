/**
 * Automations P5 S-3 — the GitHub event sources: what they ask the reader for, what they emit from
 * its reads, their own last-seen PR read per repo (review finding 3), and the notifications cursor
 * at boot (R-9). Confirming a notification (R-12) is `github-sources-confirm.test.ts`.
 */
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AutomationEvent } from '../../src/main/automations/events-core'
import type {
  ReaderDemand,
  ReaderEvent,
  PrSnapshot
} from '../../src/main/automations/github-reader'
import { createGithubSources, type GithubSources } from '../../src/main/automations/github-sources'
import type { ReaderPr } from '../../src/main/automations/github-reader-core'
import type { Automation, Trigger } from '../../src/main/automations/types'

const MAIN = '/work/org/repo'
const TREE = '/work/org/repo/.worktrees/feat-a'
const OTHER = '/work/org/other'
const NO_REMOTE = '/work/scratch'
const SHA_A = '4be1c02' + 'a'.repeat(33)

/** Lets the cursor chain settle: it stores a cursor only after its read's events were kept. */
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

function fakeReader() {
  const calls: string[] = []
  const demands: ReaderDemand[] = []
  let listener: ((e: ReaderEvent) => void) | null = null
  return {
    calls,
    demands,
    setDemand(d: ReaderDemand) {
      calls.push('setDemand')
      demands.push(d)
    },
    setNotificationCursor(iso: string) {
      calls.push(`cursor:${iso}`)
    },
    onRead(fn: (e: ReaderEvent) => void) {
      calls.push('onRead')
      listener = fn
      return () => {
        listener = null
      }
    },
    stop() {
      calls.push('stop')
    },
    rest: async (p: string) => {
      calls.push(`rest:${p}`)
      return p.toLowerCase() === 'repos/org/repo/issues/418/events?per_page=100'
        ? {
            status: 'ok' as const,
            headers: {},
            body: JSON.stringify([
              {
                id: 55,
                event: 'review_requested',
                created_at: '2026-12-12T06:59:00Z',
                review_requester: { login: 'octo-cat' },
                requested_reviewer: { login: 'me-dev' }
              }
            ])
          }
        : { status: 'failed' as const, headers: {}, body: '' }
    },
    teams: async () => ({ status: 'ok' as const, teams: new Set<string>() }),
    push(e: ReaderEvent) {
      listener?.(e)
    },
    listening: () => listener !== null
  }
}

let reader: ReturnType<typeof fakeReader>
let emitted: AutomationEvent[]
let stored: string | null
let saved: string[]
let viewer: string | null
let sources: GithubSources

beforeEach(() => {
  reader = fakeReader()
  emitted = []
  stored = null
  saved = []
  viewer = 'me-dev'
  sources = createGithubSources({
    reader,
    emit: (ev) => emitted.push(ev),
    now: () => 9_000,
    mainCheckout: (f) => f.replace(/\/\.worktrees\/[^/]+$/, ''),
    repoName: async (f) => (f.startsWith(MAIN) ? 'Org/Repo' : f === OTHER ? 'org/other' : null),
    viewer: () => viewer,
    loadState: async () => ({ cursor: stored, hints: [] }),
    saveState: async (s) => {
      saved.push(s.cursor)
    }
  })
})

function automation(triggers: Trigger[], folders: string[]): Automation {
  return { enabled: true, triggers, folders, perFolder: {} } as unknown as Automation
}

const pr = (number: number, over: Record<string, unknown> = {}): ReaderPr => ({
  number,
  state: 'OPEN',
  headRefOid: SHA_A,
  author: { login: 'octo-cat' },
  statusCheckRollup: [],
  latestReviews: [],
  ...over
})
const snap = (at: number, ...prs: ReaderPr[]): PrSnapshot => ({ prs, at })
const prsRead = (current: PrSnapshot, previous: PrSnapshot | null = null): ReaderEvent => ({
  kind: 'prs',
  repo: resolve(MAIN),
  read: { status: 'ok', current, previous }
})

describe('R-9: the notifications cursor at boot', () => {
  it('restores the stored cursor before anything asks the reader to read', async () => {
    stored = '2026-12-11T22:00:00.000Z'
    await sources.start()
    await sources.reconcile([automation([{ kind: 'pr', on: 'review-requested' }], [MAIN])])
    expect(reader.calls.slice(0, 2)).toEqual(['cursor:2026-12-11T22:00:00.000Z', 'onRead'])
    expect(reader.calls.indexOf('setDemand')).toBeGreaterThan(0)
  })

  it('on the very first start restores nothing and stores the cursor the first read sets', async () => {
    await sources.start()
    expect(reader.calls.some((c) => c.startsWith('cursor:'))).toBe(false)
    await sources.reconcile([automation([{ kind: 'pr', on: 'review-requested' }], [MAIN])])
    const first = {
      status: 'ok',
      items: [],
      cursor: '2026-12-12T10:00:00.000Z',
      since: '2026-12-12T10:00:00.000Z'
    } as const
    reader.push({ kind: 'notifications', read: first })
    reader.push({ kind: 'notifications', read: first })
    reader.push({
      kind: 'notifications',
      read: {
        status: 'unchanged',
        items: [],
        cursor: '2026-12-12T10:00:00.000Z',
        since: '2026-12-12T10:00:00.000Z'
      }
    })
    await flush()
    expect(saved).toEqual(['2026-12-12T10:00:00.000Z'])
    expect(emitted).toEqual([])
  })

  it('a review requested while Harnu was closed emits at boot, once its read confirms it', async () => {
    stored = '2026-12-11T22:00:00.000Z'
    await sources.start()
    await sources.reconcile([automation([{ kind: 'pr', on: 'review-requested' }], [MAIN])])
    reader.push(prsRead(snap(1, pr(418)))) // the first PR read is a baseline: no event
    reader.push({
      kind: 'notifications',
      read: {
        status: 'ok',
        cursor: '2026-12-12T07:00:00.000Z',
        since: '2026-12-11T22:00:00.000Z',
        items: [
          {
            id: '9',
            repo: 'org/repo',
            reason: 'review_requested',
            updatedAt: '2026-12-12T06:59:00Z',
            subjectType: 'PullRequest',
            number: 418
          }
        ]
      }
    })
    await flush()
    expect(emitted.map((e) => [e.folder, e.key, e.line])).toEqual([
      [
        MAIN,
        'pr:Org/Repo#418:review-requested:55',
        'Trigger: review requested · Org/Repo#418 · 4be1c02'
      ]
    ])
    expect(saved).toEqual(['2026-12-12T07:00:00.000Z'])
  })
})

describe('demand', () => {
  it('reads one repo once for its worktrees, by its main checkout; lower-cases notification repos', async () => {
    await sources.start()
    await sources.reconcile([
      automation([{ kind: 'pr', on: 'opened' }], [MAIN, TREE]),
      automation([{ kind: 'pr', on: 'reply' }], [TREE]),
      automation([{ kind: 'issue', on: 'opened' }], [OTHER, NO_REMOTE])
    ])
    expect(reader.demands.at(-1)).toEqual({
      prRepos: [resolve(MAIN)],
      issueRepos: [resolve(OTHER)],
      notificationRepos: ['org/repo']
    })
  })

  it('asks for nothing once the last GitHub trigger is gone', async () => {
    await sources.start()
    await sources.reconcile([automation([{ kind: 'pr', on: 'opened' }], [MAIN])])
    await sources.reconcile([])
    expect(reader.demands.at(-1)).toEqual({ prRepos: [], issueRepos: [], notificationRepos: [] })
  })
})

describe('the PR diff', () => {
  beforeEach(async () => {
    await sources.start()
    await sources.reconcile([automation([{ kind: 'pr', on: 'opened' }], [MAIN, TREE])])
  })

  it('the first read is a baseline; a newer read emits once per project', async () => {
    reader.push(prsRead(snap(1, pr(417))))
    await flush()
    expect(emitted).toEqual([])
    reader.push(prsRead(snap(2, pr(418), pr(417))))
    await flush()
    expect(emitted.map((e) => [e.folder, e.key])).toEqual([
      [MAIN, 'pr:Org/Repo#418:opened:4be1c02'],
      [TREE, 'pr:Org/Repo#418:opened:4be1c02']
    ])
  })

  it('finding 3: a read not newer than the last seen emits nothing, and read.previous is never the base', async () => {
    reader.push(prsRead(snap(1, pr(417))))
    await flush()
    reader.push(prsRead(snap(2, pr(418), pr(417)), snap(1, pr(417))))
    await flush()
    emitted.length = 0
    // A cache hit hands back the same pair: nothing again.
    reader.push(prsRead(snap(2, pr(418), pr(417)), snap(1, pr(417))))
    await flush()
    expect(emitted).toEqual([])
    // Two screen reads landed between beats (419 at 3, then 420 at 4): the beat sees 4 with previous
    // 3. The source diffs 2 → 4, so 419 is not lost.
    reader.push(prsRead(snap(4, pr(420), pr(419), pr(418)), snap(3, pr(419), pr(418))))
    await flush()
    expect(emitted.filter((e) => e.folder === MAIN).map((e) => e.subject)).toEqual([
      'pr:Org/Repo#420',
      'pr:Org/Repo#419'
    ])
  })

  it('a failed or paused read emits nothing and keeps the base', async () => {
    reader.push(prsRead(snap(1, pr(417))))
    await flush()
    reader.push({
      kind: 'prs',
      repo: resolve(MAIN),
      read: { status: 'paused', current: snap(1, pr(417)), previous: null }
    })
    reader.push(prsRead(snap(5, pr(418), pr(417))))
    await flush()
    expect(emitted.filter((e) => e.folder === MAIN)).toHaveLength(1)
  })

  it('a repo dropped from demand forgets its read, so adding it back sets a new baseline', async () => {
    reader.push(prsRead(snap(1, pr(417))))
    await flush()
    await sources.reconcile([])
    await sources.reconcile([automation([{ kind: 'pr', on: 'opened' }], [MAIN])])
    reader.push(prsRead(snap(2, pr(418), pr(417))))
    await flush()
    expect(emitted).toEqual([])
  })

  it('mine follows the budget login', async () => {
    viewer = 'octo-cat'
    reader.push(prsRead(snap(1, pr(417))))
    await flush()
    reader.push(prsRead(snap(2, pr(418), pr(417))))
    await flush()
    expect(emitted[0].mine).toBe(true)
  })
})

describe('the PR diff waits for the engine and the login', () => {
  /** Sources whose `emit` answers `kept()` for every event. */
  async function withEmit(kept: () => boolean | Promise<boolean>): Promise<void> {
    sources = createGithubSources({
      reader,
      emit: (ev) => {
        emitted.push(ev)
        return Promise.resolve(kept())
      },
      now: () => 9_000,
      mainCheckout: (f) => f,
      repoName: async () => 'Org/Repo',
      viewer: () => viewer,
      loadState: async () => ({ cursor: null, hints: [] }),
      saveState: async () => undefined
    })
    await sources.start()
    await sources.reconcile([automation([{ kind: 'pr', on: 'opened' }], [MAIN])])
  }

  it('holds the baseline while the login is not known, then diffs from it', async () => {
    await withEmit(() => true)
    viewer = null
    reader.push(prsRead(snap(1, pr(417))))
    await flush()
    reader.push(prsRead(snap(2, pr(418), pr(417))))
    await flush()
    expect(emitted).toEqual([])
    viewer = 'me-dev'
    reader.push(prsRead(snap(3, pr(419), pr(418), pr(417))))
    await flush()
    expect(emitted.map((e) => e.subject)).toEqual(['pr:Org/Repo#419', 'pr:Org/Repo#418'])
  })

  it('a read whose events were not kept is diffed again from the same base on the next read', async () => {
    let answer = false
    await withEmit(() => answer)
    reader.push(prsRead(snap(1, pr(417))))
    await flush()
    reader.push(prsRead(snap(2, pr(418), pr(417))))
    await flush()
    expect(emitted.map((e) => e.subject)).toEqual(['pr:Org/Repo#418'])
    answer = true
    emitted.length = 0
    reader.push(prsRead(snap(3, pr(419), pr(418), pr(417))))
    await flush()
    expect(emitted.map((e) => e.subject)).toEqual(['pr:Org/Repo#419', 'pr:Org/Repo#418'])
    // Kept now: the base moved, so the same read again emits nothing.
    emitted.length = 0
    reader.push(prsRead(snap(4, pr(419), pr(418), pr(417))))
    await flush()
    expect(emitted).toEqual([])
  })

  it('a read arriving while one is being kept waits for it, and only the newest is diffed', async () => {
    const answers: Array<(kept: boolean) => void> = []
    await withEmit(() => new Promise<boolean>((r) => answers.push(r)))
    reader.push(prsRead(snap(1, pr(417))))
    await flush()
    reader.push(prsRead(snap(2, pr(418), pr(417))))
    reader.push(prsRead(snap(3, pr(419), pr(418), pr(417))))
    reader.push(prsRead(snap(4, pr(420), pr(419), pr(418), pr(417))))
    await flush()
    expect(emitted.map((e) => e.subject)).toEqual(['pr:Org/Repo#418'])
    answers[0](true)
    await flush()
    expect(emitted.slice(1).map((e) => e.subject)).toEqual(['pr:Org/Repo#420', 'pr:Org/Repo#419'])
  })
})

describe('issues', () => {
  it('emits an issue opened since the read cursor, for each project on that repo', async () => {
    await sources.start()
    await sources.reconcile([automation([{ kind: 'issue', on: 'opened' }], [OTHER])])
    reader.push({
      kind: 'issues',
      repo: resolve(OTHER),
      read: {
        status: 'ok',
        since: '2026-12-12T10:00:00.000Z',
        items: [
          {
            number: 7,
            author: 'octo-cat',
            labels: [],
            createdAt: '2026-12-12T10:00:30Z',
            updatedAt: '2026-12-12T10:00:30Z'
          }
        ]
      }
    })
    expect(emitted.map((e) => [e.folder, e.line])).toEqual([
      [OTHER, 'Trigger: issue opened · org/other#7']
    ])
  })
})

describe('dispose', () => {
  it('stops listening and stops the reader', async () => {
    await sources.start()
    sources.dispose()
    expect(reader.listening()).toBe(false)
    expect(reader.calls.at(-1)).toBe('stop')
  })
})

describe('R-4 with R-1: the cursor waits for the engine', () => {
  const NOTE = {
    id: '9',
    repo: 'Org/Repo',
    reason: 'review_requested',
    updatedAt: '2026-12-12T06:59:00Z',
    subjectType: 'PullRequest',
    number: 418
  }
  const read = (cursor: string, items: unknown[] = [NOTE]): ReaderEvent =>
    ({
      kind: 'notifications',
      read: { status: 'ok', cursor, since: '2026-12-12T06:00:00.000Z', items }
    }) as ReaderEvent

  /** Sources whose `emit` answers a promise the test settles. */
  async function held() {
    const answers: Array<(kept: boolean) => void> = []
    const s = createGithubSources({
      reader,
      emit: (ev) => {
        emitted.push(ev)
        return new Promise<boolean>((r) => answers.push(r))
      },
      now: () => 9_000,
      mainCheckout: (f) => f,
      repoName: async () => 'Org/Repo',
      viewer: () => 'me-dev',
      loadState: async () => ({ cursor: null, hints: [] }),
      saveState: async (st) => {
        saved.push(st.cursor)
        hintsSaved.push(st.hints.length)
      }
    })
    await s.start()
    await s.reconcile([automation([{ kind: 'pr', on: 'review-requested' }], [MAIN])])
    reader.push(prsRead(snap(1, pr(418)))) // the PR the hints name, read first
    return answers
  }
  let hintsSaved: number[]
  beforeEach(() => {
    hintsSaved = []
  })

  it('stores the cursor only once every event of the read was written to the queue', async () => {
    const answers = await held()
    reader.push(read('2026-12-12T07:00:00.000Z'))
    await flush()
    expect(emitted).toHaveLength(1)
    // A quit here reads the same notifications again from the stored cursor.
    expect(saved).toEqual([])
    answers[0](true)
    await flush()
    expect(saved).toEqual(['2026-12-12T07:00:00.000Z'])
    expect(hintsSaved).toEqual([0])
  })

  it('a later read never stores its cursor before an earlier read’s events are kept', async () => {
    const answers = await held()
    reader.push(read('2026-12-12T07:00:00.000Z'))
    reader.push(read('2026-12-12T07:01:00.000Z', []))
    await flush()
    expect(saved).toEqual([])
    answers[0](true)
    await flush()
    expect(saved).toEqual(['2026-12-12T07:00:00.000Z', '2026-12-12T07:01:00.000Z'])
  })

  it('a read whose events were not kept stores its cursor with the hint held beside it', async () => {
    const answers = await held()
    reader.push(read('2026-12-12T07:00:00.000Z'))
    await flush()
    answers[0](false)
    await flush()
    expect(saved).toEqual(['2026-12-12T07:00:00.000Z'])
    expect(hintsSaved).toEqual([1])
  })
})
