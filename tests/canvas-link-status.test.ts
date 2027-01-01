import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { execFile, execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { dirname, join } from 'node:path'

const h = vi.hoisted(() => ({
  roots: [] as string[],
  /** Every `gh` call that did not go through the shared reader. */
  direct: [] as string[][],
  handlers: new Map<string, (event: unknown, args: unknown) => unknown>()
}))

vi.mock('electron', () => ({
  app: { getPath: (): string => realTmpdir(), isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, args: unknown) => unknown): void => {
      h.handlers.set(channel, fn)
    },
    on: (): void => {}
  }
}))
vi.mock('../src/main/markdown-read', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/markdown-read')>()
  return { ...actual, markdownKnownRoots: async () => h.roots }
})
vi.mock('../src/main/gh-runner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/gh-runner')>()),
  runGh: async (args: readonly string[]) => {
    h.direct.push([...args])
    return { stdout: '[]', stderr: '' }
  }
}))

import {
  cardState,
  createLinkStatus,
  LINK_STATE_WORDS,
  prState,
  watchDir,
  type LinkStateEntry,
  type LinkStatusDeps
} from '../src/main/canvas-link-status'
import {
  canvasLinkStatus,
  lookupCanvasLinks,
  registerCanvasLinkHandlers,
  watchCanvasLinks,
  dropCanvasLinkPane
} from '../src/main/canvas-links'
import { createGithubReader, type GithubReader } from '../src/main/automations/github-reader'
import { loadPrStack, usePrReaderForTest } from '../src/main/pr-stack'
import { createRoadmapWatcher } from '../src/main/roadmap-watcher'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import type { ThrottleState } from '../src/main/github-budget-core'
import { serializeCanvasDocument } from '../src/main/canvas-core'
import { clearRootCache } from '../src/main/data-dir'
import { realTmpdir } from './helpers/tmp'

/**
 * Canvas links S-4: how linked work is going. The states (a table), what is watched and for how
 * long, and what the operator's GitHub quota pays for it: calls are counted where they leave the
 * app, at the shared reader's `gh` runner and at every other `gh` call.
 */

// ---- the table ---------------------------------------------------------------

const failed = { name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }
const running = { name: 'slow', status: 'IN_PROGRESS', conclusion: '' }
const passed = { name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' }

describe('from the facts to a state', () => {
  it.each([
    ['backlog', 'backlog', 'Backlog'],
    ['ready', 'ready', 'Ready'],
    ['in-progress', 'in-progress', 'In Progress'],
    ['review', 'review', 'Review'],
    ['done', 'done', 'Done'],
    [undefined, 'not-on-board', 'Not on the board']
  ] as const)('a card in %s is %s', (column, state, words) => {
    expect(cardState(column)).toBe(state)
    expect(LINK_STATE_WORDS[cardState(column)]).toBe(words)
  })

  it.each([
    ['not read', undefined, 'unknown', 'Status not known'],
    ['a draft', { state: 'OPEN', isDraft: true }, 'draft', 'Draft'],
    ['open', { state: 'OPEN', isDraft: false }, 'open', 'Open'],
    [
      'a draft with a failed check',
      { state: 'OPEN', isDraft: true, statusCheckRollup: [passed, failed] },
      'draft-failing',
      'Draft, checks failing'
    ],
    [
      'open with a failed check and one running',
      { state: 'OPEN', statusCheckRollup: [running, failed] },
      'open-failing',
      'Open, checks failing'
    ],
    [
      'open with a failed commit status',
      { state: 'OPEN', statusCheckRollup: [{ context: 'legacy', state: 'ERROR' }] },
      'open-failing',
      'Open, checks failing'
    ],
    ['open with checks running', { state: 'OPEN', statusCheckRollup: [running] }, 'open', 'Open'],
    [
      'merged, whatever its checks said',
      { state: 'MERGED', isDraft: false, statusCheckRollup: [failed] },
      'merged',
      'Merged'
    ],
    ['closed and not merged', { state: 'CLOSED', isDraft: true }, 'closed', 'Closed'],
    ['a state of a newer GitHub', { state: 'QUEUED' }, 'unknown', 'Status not known']
  ] as const)('a pull request that is %s is %s', (_name, raw, state, words) => {
    expect(prState(raw as Record<string, unknown> | undefined)).toBe(state)
    expect(LINK_STATE_WORDS[state]).toBe(words)
  })
})

// ---- real folders ------------------------------------------------------------

let base: string
let main: string
let trees: string[]

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    stdio: 'ignore'
  })
}

function put(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

const cardDir = (): string => join(main, '.harnu', 'memory', 'roadmap')
const cardText = (id: string, status: string): string =>
  `---\nid: ${id}\ntitle: Card ${id}\nstatus: ${status}\nkind: feature\n---\nBody.\n`
const putCard = (id: string, status: string): void =>
  put(join(cardDir(), `${id}-made-up.md`), cardText(id, status))

const BOARD = join('.harnu', 'out', 'canvas', 'board.harnucanvas.json')

/** A repository on GitHub with two linked worktrees, a board in each of the three. */
function makeRepo(): void {
  base = mkdtempSync(join(realTmpdir(), 'harnu-link-status-'))
  main = join(base, 'example-web')
  mkdirSync(main, { recursive: true })
  git(main, 'init', '-q', '-b', 'main')
  git(main, 'commit', '-q', '--allow-empty', '-m', 'seed')
  git(main, 'remote', 'add', 'origin', 'https://github.com/example-org/example-web.git')
  trees = ['one', 'two'].map((name) => {
    const tree = join(base, `example-web-${name}`)
    git(main, 'worktree', 'add', '-q', '-b', name, tree)
    return tree
  })
  const links = Array.from({ length: 40 }, (_, i) => ({
    kind: 'pr' as const,
    ref: String(i + 1),
    by: 'operator' as const
  }))
  const board = serializeCanvasDocument({
    capycanvas: 1,
    meta: {},
    // Twelve links is the most of one box: forty need four.
    nodes: [0, 1, 2, 3].map((i) => ({
      id: `n${i}`,
      shape: 'box',
      x: 0,
      y: i * 100,
      width: 280,
      height: 80,
      label: `Box ${i}`,
      origin: 'operator' as const,
      props: { links: links.slice(i * 10, i * 10 + 10) }
    })),
    edges: []
  })
  for (const folder of [main, ...trees]) put(join(folder, BOARD), board)
  h.roots = [main, ...trees]
  clearRootCache()
}

const FORTY = Array.from({ length: 40 }, (_, i) => ({ kind: 'pr', ref: String(i + 1) }))

// ---- the quota ---------------------------------------------------------------

const PRS = [
  { number: 1, headRefName: 'a', baseRefName: 'main', state: 'OPEN', title: 'A' },
  { number: 2, headRefName: 'b', baseRefName: 'main', state: 'MERGED', title: 'B' }
]

let reader: GithubReader
let calls: string[][]
let throttle: ThrottleState
let paused: boolean

function fakeReader(fails?: () => Error): void {
  calls = []
  throttle = 'normal'
  paused = false
  reader = createGithubReader({
    runGh: async (args) => {
      calls.push([...args])
      if (fails) throw fails()
      return { stdout: JSON.stringify(PRS), stderr: '' }
    },
    now: () => Date.now(),
    throttle: () => throttle,
    readsPaused: () => paused,
    setTimeout: () => null,
    clearTimeout: () => {}
  })
  usePrReaderForTest(reader)
}

/** One shared read starts with `gh pr list --state open`. */
const reads = (): number => calls.filter((c) => c[1] === 'list' && c[3] === 'open').length
const otherThanLists = (): string[][] => calls.filter((c) => c[1] !== 'list')

/** Real file and git work, under a faked clock, is waited for in real time. */
async function until(what: string, ok: () => boolean): Promise<void> {
  const deadline = performance.now() + 20_000
  while (!ok()) {
    if (performance.now() > deadline) throw new Error(`timed out: ${what}`)
    await new Promise((r) => setImmediate(r))
    await vi.advanceTimersByTimeAsync(0)
  }
}

async function hour(each?: (second: number) => Promise<void>): Promise<void> {
  for (let second = 1; second <= 3600; second++) {
    await vi.advanceTimersByTimeAsync(1000)
    await each?.(second)
  }
}

/** Time passes under the faked clock, a second at a time. */
async function pass(ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 1000) await vi.advanceTimersByTimeAsync(1000)
}

const watching = async (pane: string, folder: string): Promise<LinkStateEntry[]> => {
  const seen: LinkStateEntry[] = []
  const answer = await watchCanvasLinks(pane, join(folder, BOARD), FORTY, (changed) =>
    seen.push(...changed)
  )
  return [...answer, ...seen]
}

describe('costs nothing more', () => {
  beforeEach(() => {
    makeRepo()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    h.direct.length = 0
    fakeReader()
  })
  afterEach(() => {
    for (const pane of ['1:a', '1:b', '1:c']) dropCanvasLinkPane(pane)
    vi.useRealTimers()
    usePrReaderForTest(null)
    rmSync(base, { recursive: true, force: true })
  })

  it('forty links of one board are one shared read a period, and nothing by number', async () => {
    await watching('1:a', trees[0])
    await until('the first read', () => reads() === 1)
    expect(calls).toHaveLength(2)
    await hour()
    // 3600 s of a 59 s age: one read when the board opens, then one each time the age has passed.
    expect(reads()).toBe(62)
    expect(calls).toHaveLength(124)
    expect(otherThanLists()).toEqual([])
    expect(h.direct).toEqual([])
  }, 60_000)

  it('two boards of two worktrees of one project share that read', async () => {
    await watching('1:a', trees[0])
    await watching('1:b', trees[1])
    await until('the first read', () => reads() >= 1)
    await hour()
    expect(reads()).toBe(62)
    expect(h.direct).toEqual([])
    expect(canvasLinkStatus.open()).toMatchObject({ panes: 2, timers: 1 })
  }, 60_000)

  it('reads no more with the PR stack open, and a read_canvas and a press add none', async () => {
    const setDemand = vi.spyOn(reader, 'setDemand')
    await watching('1:a', trees[0])
    await until('the first read', () => reads() === 1)
    const stack = loadPrStack(main, [], { opening: true })
    await until('the stack opens', () => reads() === 1 && h.direct.length > 0)
    await stack
    const before = calls.length
    const res = await WIRED_TOOLS.find((t) => t.op === 'read_canvas')!.handler!(
      { folder: trees[0], path: BOARD },
      { folder: trees[0], folders: h.roots, denyFolders: [], bridge: undefined } as never
    )
    expect(res.isError ?? false).toBe(false)
    await lookupCanvasLinks(join(trees[0], BOARD), [{ kind: 'pr', ref: '1' }])
    expect(calls).toHaveLength(before)
    let loading: Promise<unknown> = Promise.resolve()
    await hour(async (second) => {
      if (second % 60 !== 0) return
      loading = loadPrStack(main, [], { background: true })
      await vi.advanceTimersByTimeAsync(0)
    })
    await loading
    // The stack shares the read: never a second list in the same period.
    expect(reads()).toBeLessThanOrEqual(62)
    expect(reads()).toBeGreaterThanOrEqual(60)
    expect(otherThanLists()).toEqual([])
    // The stack's own review-thread query, and nothing of the board's.
    expect(h.direct.filter((a) => a[0] === 'pr')).toEqual([])
    expect(setDemand).not.toHaveBeenCalled()
  }, 120_000)

  it('asks less with the quota low, and not at all once it is used up', async () => {
    throttle = 'low'
    const first = await watching('1:a', trees[0])
    await until('the first read', () => reads() === 1)
    await hour()
    // A 299 s age.
    expect(reads()).toBe(13)

    const answered = await watching('1:a', trees[0])
    expect(first).toHaveLength(40)
    expect(answered.filter((e) => e.ref === '2')).toEqual([
      { kind: 'pr', ref: '2', state: 'merged' }
    ])
    throttle = 'exhausted'
    paused = true
    const before = calls.length
    await hour()
    expect(calls).toHaveLength(before)
    // What was read stays.
    expect((await watching('1:a', trees[0])).filter((e) => e.ref === '2')).toEqual([
      { kind: 'pr', ref: '2', state: 'merged' }
    ])
    expect(h.direct).toEqual([])
  }, 120_000)

  const readCanvas = async (): Promise<string[]> => {
    const res = await WIRED_TOOLS.find((t) => t.op === 'read_canvas')!.handler!(
      { folder: trees[0], path: BOARD },
      { folder: trees[0], folders: h.roots, denyFolders: [], bridge: undefined } as never
    )
    const text = (res.content[0] as { text: string }).text
    const answer = JSON.parse(text) as { shapes: { links: { state: string }[] }[] }
    return answer.shapes.flatMap((shape) => shape.links.map((link) => link.state))
  }

  const ghError =
    (more: Record<string, unknown>): (() => Error) =>
    () =>
      Object.assign(new Error('gh failed'), more)

  it.each([
    ['a 502', ghError({ code: 1, stderr: 'HTTP 502: Bad Gateway' })],
    ['a timeout', ghError({ killed: true, signal: 'SIGTERM', stderr: '' })],
    [
      'a repository that cannot be seen',
      ghError({ code: 1, stderr: 'GraphQL: Could not resolve to a Repository with the name' })
    ],
    ['gh missing', ghError({ code: 'ENOENT' })]
  ])(
    'a failed read counts as a read: %s',
    async (_name, fails) => {
      fakeReader(fails)
      for (let i = 0; i < 50; i++) {
        expect(new Set(await readCanvas())).toEqual(new Set(['Status not known']))
      }
      expect(calls).toHaveLength(2)

      // A board on screen and read_canvas share that one read, and the one after each age.
      await watching('1:a', trees[0])
      for (let i = 0; i < 50; i++) await readCanvas()
      await pass(30_000)
      expect(calls).toHaveLength(2)
      await pass(30_000)
      await until('the age has passed', () => reads() === 2)
      for (let i = 0; i < 50; i++) await readCanvas()
      expect(calls).toHaveLength(4)

      // A refresh by hand in the PR stack still asks at once.
      await loadPrStack(main, [], {})
      expect(calls).toHaveLength(6)
      await readCanvas()
      expect(calls).toHaveLength(6)
    },
    120_000
  )

  it('an hour of a failing gh is no more calls than an hour of a good one', async () => {
    fakeReader(ghError({ code: 1, stderr: 'HTTP 502: Bad Gateway' }))
    await watching('1:a', trees[0])
    await until('the first read', () => reads() === 1)
    await hour(async (second) => {
      if (second % 60 === 30) await readCanvas()
    })
    expect(calls.length).toBeLessThanOrEqual(124)
    expect(calls.length).toBeGreaterThanOrEqual(110)
  }, 120_000)

  it('a board told of an earlier failure asks when that failure has aged, not a full age later', async () => {
    fakeReader(ghError({ code: 1, stderr: 'HTTP 502: Bad Gateway' }))
    await readCanvas()
    expect(reads()).toBe(1)
    await pass(40_000)
    // The board is given the failure `read_canvas` met 40 s ago: 19 s of its age are left.
    await watching('1:a', trees[0])
    expect(reads()).toBe(1)
    await pass(21_000)
    await until('the failure has aged', () => reads() === 2)
  }, 60_000)

  it('after a failure of the PR stack’s own read, one read_canvas asks once more', async () => {
    fakeReader(ghError({ code: 1, stderr: 'HTTP 502: Bad Gateway' }))
    await loadPrStack(main, [], {})
    expect(calls).toHaveLength(2)
    for (let i = 0; i < 10; i++) await readCanvas()
    expect(calls).toHaveLength(4)
  })

  it('a paused read is not held as a failed one: the next ask after the pause reads', async () => {
    paused = true
    expect(new Set(await readCanvas())).toEqual(new Set(['Status not known']))
    expect(calls).toHaveLength(0)
    paused = false
    expect(await readCanvas()).toContain('Merged')
    expect(calls).toHaveLength(2)
  })

  it('leaves an open roadmap board getting its own changes', async () => {
    vi.useRealTimers()
    putCard('T1', 'backlog')
    const got: string[] = []
    const board = createRoadmapWatcher((channel) => got.push(channel))
    await board.retarget(cardDir(), 'key')
    await new Promise((r) => setTimeout(r, 300))
    await watchCanvasLinks('1:a', join(trees[0], BOARD), [{ kind: 'card', ref: 'T1' }], () => {})
    dropCanvasLinkPane('1:a')
    putCard('T1', 'review')
    const deadline = Date.now() + 5000
    while (got.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20))
    await board.close()
    expect(got).toContain('roadmap:card:changed')
  })
})

// ---- what is watched ---------------------------------------------------------

describe('what is watched', () => {
  let sent: LinkStateEntry[][]
  const push = (changed: LinkStateEntry[]): void => void sent.push(changed)
  const T = [
    { kind: 'card', ref: 'T1' },
    { kind: 'card', ref: 'T2' }
  ]
  const at = (folder: string = trees[0]): string => join(folder, BOARD)
  const settle = async (ok: () => boolean): Promise<void> => {
    const deadline = Date.now() + 5000
    while (!ok()) {
      if (Date.now() > deadline) throw new Error('nothing was sent')
      await new Promise((r) => setTimeout(r, 20))
    }
  }

  beforeEach(() => {
    makeRepo()
    fakeReader()
    sent = []
  })
  afterEach(() => {
    canvasLinkStatus.closeAll()
    usePrReaderForTest(null)
    rmSync(base, { recursive: true, force: true })
  })

  it('a card that moves, is archived or is deleted is sent, and only what changed', async () => {
    putCard('T1', 'backlog')
    putCard('T2', 'done')
    expect(await watchCanvasLinks('1:a', at(), T, push)).toEqual([
      { kind: 'card', ref: 'T1', state: 'backlog' },
      { kind: 'card', ref: 'T2', state: 'done' }
    ])
    putCard('T1', 'in-progress')
    await settle(() => sent.length === 1)
    expect(sent[0]).toEqual([{ kind: 'card', ref: 'T1', state: 'in-progress' }])

    const archive = join(main, '.harnu', 'memory', 'roadmap-archive')
    mkdirSync(archive, { recursive: true })
    renameSync(join(cardDir(), 'T1-made-up.md'), join(archive, 'T1-made-up.md'))
    await settle(() => sent.length === 2)
    expect(sent[1]).toEqual([{ kind: 'card', ref: 'T1', state: 'not-on-board' }])

    unlinkSync(join(cardDir(), 'T2-made-up.md'))
    await settle(() => sent.length === 3)
    expect(sent[2]).toEqual([{ kind: 'card', ref: 'T2', state: 'not-on-board' }])
  })

  it('a card file that is half written or broken keeps its last known state', async () => {
    putCard('T1', 'review')
    putCard('T2', 'ready')
    await watchCanvasLinks('1:a', at(), T, push)
    writeFileSync(join(cardDir(), 'T1-made-up.md'), '---\nid: T1\nstat')
    putCard('T2', 'done')
    await settle(() => sent.length === 1)
    expect(sent[0]).toEqual([{ kind: 'card', ref: 'T2', state: 'done' }])
    writeFileSync(join(cardDir(), 'T1-made-up.md'), '')
    putCard('T2', 'review')
    await settle(() => sent.length === 2)
    expect(sent[1]).toEqual([{ kind: 'card', ref: 'T2', state: 'review' }])
    putCard('T1', 'done')
    await settle(() => sent.length === 3)
    expect(sent[2]).toEqual([{ kind: 'card', ref: 'T1', state: 'done' }])
  })

  it('a project with no card folder yet is seen to make one', async () => {
    rmSync(join(main, '.harnu', 'memory'), { recursive: true, force: true })
    expect(await watchCanvasLinks('1:a', at(), T, push)).toEqual([
      { kind: 'card', ref: 'T1', state: 'not-on-board' },
      { kind: 'card', ref: 'T2', state: 'not-on-board' }
    ])
    putCard('T1', 'ready')
    await settle(() => sent.length === 1)
    expect(sent[0]).toEqual([{ kind: 'card', ref: 'T1', state: 'ready' }])
  })

  it('one watcher a project, and none left after ten boards and a pane that crashed', async () => {
    putCard('T1', 'ready')
    for (let i = 0; i < 10; i++) {
      const folder = [main, ...trees][i % 3]
      await watchCanvasLinks(`1:p${i}`, at(folder), T, push)
    }
    expect(canvasLinkStatus.open()).toMatchObject({ panes: 10, watchers: 1 })
    for (let i = 0; i < 10; i++) await watchCanvasLinks(`1:p${i}`, at(), [], push)
    expect(canvasLinkStatus.open()).toEqual({ panes: 0, watchers: 0, timers: 0 })

    // A crashed renderer sends nothing: its panes are dropped by its id.
    await watchCanvasLinks('7:p', at(), [...T, ...FORTY], push)
    await watchCanvasLinks('70:p', at(), T, push)
    canvasLinkStatus.dropSender(7)
    expect(canvasLinkStatus.open()).toEqual({ panes: 1, watchers: 1, timers: 0 })
    canvasLinkStatus.dropSender(70)
    expect(canvasLinkStatus.open()).toEqual({ panes: 0, watchers: 0, timers: 0 })
  })

  it('a pane that went away while its states were read is not kept', async () => {
    putCard('T1', 'ready')
    const first = watchCanvasLinks('1:a', at(), [...T, ...FORTY], push)
    await watchCanvasLinks('1:a', at(), [], push)
    await first
    expect(canvasLinkStatus.open()).toEqual({ panes: 0, watchers: 0, timers: 0 })
  })

  it('with no watcher to give, the states are read when asked and nothing throws', async () => {
    putCard('T1', 'ready')
    const deps: LinkStatusDeps = {
      locate: async () => ({ root: main, top: main, cardDir: cardDir(), repo: null }),
      readPrs: async () => ({ status: 'failed', current: null, previous: null }),
      lastPrs: () => null,
      ageMs: () => 59_000,
      onRead: () => () => {},
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
      watchDir: () => {
        throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
      }
    }
    const status = createLinkStatus(deps)
    const one = [{ kind: 'card', ref: 'T1' }]
    expect(await status.watch('1:a', 'x', one, push)).toEqual([
      { kind: 'card', ref: 'T1', state: 'ready' }
    ])
    putCard('T1', 'done')
    await status.watch('1:a', 'x', [], push)
    expect(await status.watch('1:a', 'x', one, push)).toEqual([
      { kind: 'card', ref: 'T1', state: 'done' }
    ])
    status.closeAll()
  })

  it('the same link on many boxes is one, and what is not a card or a pull request is none', async () => {
    putCard('T1', 'ready')
    expect(
      await watchCanvasLinks(
        '1:a',
        at(),
        [
          ...Array.from({ length: 10 }, () => ({ kind: 'card', ref: 'T1' })),
          { kind: 'file', ref: 'docs/plan.md' },
          { kind: 'url', ref: 'https://example.test' },
          null,
          { kind: 'card', ref: 7 }
        ],
        push
      )
    ).toEqual([{ kind: 'card', ref: 'T1', state: 'ready' }])
  })

  it('a path that is no board of a known folder is answered with nothing', async () => {
    h.roots = []
    putCard('T1', 'ready')
    expect(await watchCanvasLinks('1:a', at(), T, push)).toEqual([])
    expect(canvasLinkStatus.open()).toEqual({ panes: 0, watchers: 0, timers: 0 })
    expect(calls).toEqual([])
  })

  it('canvas:links answers a state too, from what is already known, and asks GitHub nothing', async () => {
    putCard('T1', 'ready')
    const links = [
      { kind: 'card', ref: 'T1' },
      { kind: 'card', ref: 'T404' },
      { kind: 'pr', ref: '2' },
      { kind: 'file', ref: 'docs/plan.md' }
    ]
    const states = async (): Promise<unknown[]> =>
      (await lookupCanvasLinks(at(), links)).links.map((l) => l.state)
    expect(await states()).toEqual(['ready', 'not-on-board', 'unknown', undefined])
    expect(calls).toEqual([])
    await watchCanvasLinks('1:a', at(), [{ kind: 'pr', ref: '2' }], push)
    await settle(() => sent.length === 1)
    const before = calls.length
    expect(await states()).toEqual(['ready', 'not-on-board', 'merged', undefined])
    expect(calls).toHaveLength(before)
  })

  it('a board in a repository Harnu was never given runs no gh there', async () => {
    const nested = join(trees[0], 'vendor', 'other')
    mkdirSync(nested, { recursive: true })
    git(nested, 'init', '-q', '-b', 'main')
    git(nested, 'remote', 'add', 'origin', 'https://github.com/example-org/unknown.git')
    put(join(nested, BOARD), '{"capycanvas":1,"meta":{},"nodes":[],"edges":[]}')
    expect(await watchCanvasLinks('1:a', join(nested, BOARD), [FORTY[0]], push)).toEqual([
      { kind: 'pr', ref: '1', state: 'unknown' }
    ])
    await new Promise((r) => setTimeout(r, 100))
    expect(calls).toEqual([])
    expect(canvasLinkStatus.open()).toMatchObject({ timers: 0 })
  })
})

// ---- a cards folder that is taken away ---------------------------------------

const run = (file: string, args: string[], cwd: string): Promise<void> =>
  new Promise((done, failedRun) => {
    execFile(file, args, { cwd }, (error) => (error ? failedRun(error) : done()))
  })

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('a cards folder that is taken away', () => {
  const ONE = [{ kind: 'card', ref: 'T320' }]
  let told: string[]
  /** The state the pane was told last. */
  const state = (): string => told[told.length - 1]
  const becomes = async (want: string, what: string): Promise<void> => {
    const deadline = Date.now() + 4000
    while (state() !== want) {
      if (Date.now() > deadline) throw new Error(`stale ${what}: ${state()}, not ${want}`)
      await sleep(10)
    }
  }
  const open = async (): Promise<void> => {
    const answer = await watchCanvasLinks('1:a', join(trees[0], BOARD), ONE, (changed) =>
      told.push(...changed.map((c) => c.state))
    )
    told.push(...answer.map((c) => c.state))
  }

  beforeEach(() => {
    makeRepo()
    fakeReader()
    told = []
  })
  afterEach(() => {
    canvasLinkStatus.closeAll()
    usePrReaderForTest(null)
    rmSync(base, { recursive: true, force: true })
  })

  it('is followed through fifty checkouts that remove and remake it', async () => {
    const commit = (branch: string, name: string, status: string): void => {
      git(main, 'checkout', '-q', '-b', branch, 'main')
      put(join(cardDir(), name), cardText('T320', status))
      git(main, 'add', '-f', cardDir())
      git(main, 'commit', '-q', '-m', branch)
      git(main, 'checkout', '-q', 'main')
    }
    commit('card-one', 'moving.md', 'ready')
    commit('card-two', 'moved.md', 'review')
    git(main, 'checkout', '-q', 'card-one')
    await open()
    expect(state()).toBe('ready')
    for (let i = 1; i <= 50; i++) {
      await run('git', ['checkout', '-q', 'card-two'], main)
      await becomes('review', `after checkout ${i}`)
      put(join(cardDir(), 'moved.md'), cardText('T320', 'done'))
      await becomes('done', `after a write in checkout ${i}`)
      await run('git', ['checkout', '-q', '-f', 'card-one'], main)
      await becomes('ready', `after checkout back ${i}`)
    }
  }, 180_000)

  it('misses no card written during its first read: 1,000 cards, 20 tries', async () => {
    for (let i = 0; i < 1000; i++) putCard(`T${2000 + i}`, 'backlog')
    let stale = 0
    for (let i = 0; i < 20; i++) {
      canvasLinkStatus.closeAll()
      told = []
      // `T1-…` sorts before the thousand others, so it is the first one read.
      putCard('T1', 'ready')
      const opened = watchCanvasLinks(
        '1:a',
        join(trees[0], BOARD),
        [{ kind: 'card', ref: 'T1' }],
        (changed) => told.push(...changed.map((c) => c.state))
      )
      await sleep(3 + i * 2)
      putCard('T1', 'done')
      const answer = (await opened).map((c) => c.state)
      const last = (): string => told[told.length - 1] ?? answer[0]
      const deadline = Date.now() + 1500
      while (last() !== 'done' && Date.now() < deadline) await sleep(10)
      if (last() !== 'done') stale++
    }
    expect(stale).toBe(0)
  }, 120_000)

  it('is followed through rm -rf and mkdir from a shell', async () => {
    const file = join(cardDir(), 'T320-made-up.md')
    putCard('T320', 'ready')
    await open()
    for (let i = 1; i <= 50; i++) {
      const status = i % 2 ? 'review' : 'in-progress'
      await run('sh', ['-c', 'rm -rf "$1" && mkdir "$1"', 'sh', cardDir()], main)
      await run('sh', ['-c', 'printf "%s" "$1" > "$2"', 'sh', cardText('T320', status), file], main)
      await becomes(status, `after remake ${i}`)
    }
  }, 180_000)

  it('goes with its project: nothing above it is watched, and the last state stays', async () => {
    putCard('T320', 'review')
    await open()
    expect(canvasLinkStatus.open()).toMatchObject({ watchers: 1 })
    rmSync(main, { recursive: true, force: true })
    const deadline = Date.now() + 4000
    while (canvasLinkStatus.open().watchers !== 0 && Date.now() < deadline) await sleep(20)
    await sleep(1500)
    expect(canvasLinkStatus.open()).toMatchObject({ panes: 1, watchers: 0 })
    expect(told).toEqual(['review'])
  }, 30_000)

  it('is never looked for above its project', async () => {
    let changes = 0
    let gone = 0
    const within = main
    const watcher = watchDir(
      cardDir(),
      () => changes++,
      () => gone++,
      within
    )
    expect(watcher).not.toBeNull()
    rmSync(main, { recursive: true, force: true })
    await sleep(500)
    expect(gone).toBe(1)
    const seen = changes
    writeFileSync(join(base, 'beside-it'), '')
    await sleep(300)
    expect(changes).toBe(seen)
    watcher!.close()
    expect(
      watchDir(
        cardDir(),
        () => {},
        () => {},
        within
      )
    ).toBeNull()
  }, 30_000)

  it('is the one the cards were read from, the old .capy one too', async () => {
    const old = join(main, '.capy', 'memory', 'roadmap', 'old.md')
    rmSync(join(main, '.harnu', 'memory'), { recursive: true, force: true })
    put(old, cardText('T320', 'ready'))
    await open()
    expect(state()).toBe('ready')
    put(old, cardText('T320', 'done'))
    await becomes('done', 'after a write in the old folder')
    // The copy to the new folder is seen too, and the new folder is the one read from then on.
    put(join(cardDir(), 'new.md'), cardText('T320', 'review'))
    await becomes('review', 'after the new folder appeared')
    put(join(cardDir(), 'new.md'), cardText('T320', 'in-progress'))
    await becomes('in-progress', 'after a write in the new folder')
  }, 30_000)
})

// ---- the watcher's own rules -------------------------------------------------

describe('the watch', () => {
  let opened: number
  let closed: number
  let change: () => void
  const deps = (): LinkStatusDeps => ({
    locate: async () => ({ root: main, top: main, cardDir: cardDir(), repo: null }),
    readPrs: async () => ({ status: 'failed', current: null, previous: null }),
    lastPrs: () => null,
    ageMs: () => 59_000,
    onRead: () => () => {},
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    watchDir: (_dir, changed) => {
      opened++
      change = changed
      return { close: () => void closed++ }
    }
  })
  const one = [{ kind: 'card', ref: 'T1' }]
  const nothing = (): void => {}

  beforeEach(() => {
    makeRepo()
    fakeReader()
    opened = 0
    closed = 0
  })
  afterEach(() => {
    canvasLinkStatus.closeAll()
    usePrReaderForTest(null)
    rmSync(base, { recursive: true, force: true })
  })

  it('is opened once, not again for each pane that comes or goes', async () => {
    putCard('T1', 'ready')
    const status = createLinkStatus(deps())
    for (let i = 0; i < 10; i++) await status.watch(`1:p${i}`, 'x', one, nothing)
    for (let i = 0; i < 9; i++) status.drop(`1:p${i}`)
    expect([opened, closed]).toEqual([1, 0])
    status.drop('1:p9')
    expect([opened, closed]).toEqual([1, 1])
  })

  it('gathers events that come together, and never for more than a second', async () => {
    putCard('T1', 'ready')
    const status = createLinkStatus(deps())
    const sent: string[] = []
    await status.watch('1:a', 'x', one, (changed) => sent.push(...changed.map((c) => c.state)))

    // Two writes 20 ms apart are read once, as they end up.
    putCard('T1', 'review')
    change()
    await sleep(20)
    putCard('T1', 'done')
    change()
    await sleep(400)
    expect(sent).toEqual(['done'])

    // Events that keep coming do not hold the read back.
    putCard('T1', 'backlog')
    const from = Date.now()
    while (Date.now() - from < 1600) {
      change()
      await sleep(40)
    }
    expect(sent).toEqual(['done', 'backlog'])
    status.closeAll()
  }, 20_000)

  it('keeps the cards it knew when the project is gone and a board is shown again', async () => {
    putCard('T1', 'ready')
    const status = createLinkStatus(deps())
    const sent: string[] = []
    const hear = (changed: LinkStateEntry[]): void => void sent.push(...changed.map((c) => c.state))
    await status.watch('1:a', 'x', one, hear)
    await sleep(400)
    rmSync(main, { recursive: true, force: true })
    expect(await status.watch('1:a', 'x', one, hear)).toEqual([
      { kind: 'card', ref: 'T1', state: 'ready' }
    ])
    // The same through an event of the folder.
    change()
    await sleep(400)
    expect(sent).toEqual([])
    status.closeAll()
  })

  it('reads the cards once more when the watch is first opened, and not again', async () => {
    putCard('T1', 'ready')
    const own = deps()
    const status = createLinkStatus({
      ...own,
      // A write that lands between the first read and the watch: no event announces it.
      watchDir: (dir, changed, gone, top) => {
        const watcher = own.watchDir(dir, changed, gone, top)
        putCard('T1', 'done')
        return watcher
      }
    })
    const sent: string[] = []
    const hear = (changed: LinkStateEntry[]): void => void sent.push(...changed.map((c) => c.state))
    expect(await status.watch('1:a', 'x', one, hear)).toEqual([
      { kind: 'card', ref: 'T1', state: 'ready' }
    ])
    await sleep(500)
    expect(sent).toEqual(['done'])

    // A pane that joins a watch already open brings no read after its own.
    putCard('T1', 'review')
    expect(await status.watch('1:b', 'x', one, hear)).toEqual([
      { kind: 'card', ref: 'T1', state: 'review' }
    ])
    putCard('T1', 'backlog')
    await sleep(500)
    expect(sent).toEqual(['done', 'review'])
    status.closeAll()
  })

  it.each(['render-process-gone', 'did-navigate', 'destroyed'])(
    'of a window is let go on %s',
    async (event) => {
      putCard('T1', 'ready')
      registerCanvasLinkHandlers()
      const sender = Object.assign(new EventEmitter(), {
        id: Math.floor(Math.random() * 1e9),
        isDestroyed: () => false,
        send: () => {}
      })
      await h.handlers.get('canvas:links-watch')!(
        { sender },
        { path: join(main, BOARD), links: one, pane: 'p' }
      )
      expect(canvasLinkStatus.open()).toMatchObject({ panes: 1, watchers: 1 })
      sender.emit(event)
      expect(canvasLinkStatus.open()).toEqual({ panes: 0, watchers: 0, timers: 0 })
    }
  )
})
