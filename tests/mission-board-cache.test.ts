/**
 * BUG-326 — a mission read must not re-read and re-parse the whole roadmap board.
 *
 * `realFactsDeps(root).board` is the one source every mission read gathers its step cards from: the
 * view (`mission:v4View`, every 20 s), `mission_get`, every `mission_list` record (one fresh deps per
 * open mission) and the observer pass. It used to read every card with an unbounded `Promise.all` and
 * hand back a new array each time, so `boardIndex` (memoized by array identity) parsed every card again.
 * On a 1,136-card board with 27 missions that kept the main thread blocked about 22% of the time.
 *
 * These cases drive the real `realFactsDeps` against a real board on disk and count, through spies on
 * `node:fs` and `parseCard`, the card files read and the cards parsed.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fsp } from 'node:fs'
import { execFileSync } from 'node:child_process'
import * as path from 'node:path'
import { mkRealTmpAsync } from './helpers/tmp'

const h = vi.hoisted(() => ({
  userDataDir: '',
  reads: 0,
  inFlight: 0,
  maxInFlight: 0,
  parses: 0,
  /**
   * Delta 1: hold ONE read of `path` open after its content was read, until `release` resolves, so a
   * board read can be kept in flight deterministically (no timing).
   */
  hold: null as null | { path: string; reached: () => void; release: Promise<void> }
}))

/** A card file of a board: `.../roadmap/<slug>.md`. */
const isCardPath = (p: unknown): boolean =>
  typeof p === 'string' && p.endsWith('.md') && p.includes(`${path.sep}roadmap${path.sep}`)

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('node-pty', () => ({ spawn: (): never => ({}) as never }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const promisesReadFile = (async (...a: Parameters<typeof actual.promises.readFile>) => {
    if (!isCardPath(a[0])) return actual.promises.readFile(...a)
    h.reads++
    h.inFlight++
    h.maxInFlight = Math.max(h.maxInFlight, h.inFlight)
    try {
      const content = await actual.promises.readFile(...a)
      const hold = h.hold
      if (hold && hold.path === a[0]) {
        h.hold = null
        hold.reached()
        await hold.release
      }
      return content
    } finally {
      h.inFlight--
    }
  }) as typeof actual.promises.readFile
  const callbackReadFile = ((...a: unknown[]) => {
    if (isCardPath(a[0])) h.reads++
    return (actual.readFile as (...x: unknown[]) => unknown)(...a)
  }) as typeof actual.readFile
  const promises = { ...actual.promises, readFile: promisesReadFile }
  const patched = { ...actual, promises, readFile: callbackReadFile }
  return { ...patched, default: patched }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const readFile = ((...a: Parameters<typeof actual.readFile>) => {
    if (isCardPath(a[0])) h.reads++
    return actual.readFile(...a)
  }) as typeof actual.readFile
  const patched = { ...actual, readFile }
  return { ...patched, default: patched }
})
vi.mock('../src/main/roadmap-core', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/roadmap-core')>()
  return {
    ...real,
    parseCard: (...a: Parameters<typeof real.parseCard>) => {
      h.parses++
      return real.parseCard(...a)
    }
  }
})

import { realFactsDeps } from '../src/main/mcp/tool-handlers'
import { gatherStepFacts, resetStepFactsMemory, type FactsDeps } from '../src/main/missions/facts'
import { atomicWrite, createCardFile, resolveRoadmap } from '../src/main/roadmap-ipc'
import { readBoardCached } from '../src/main/missions/board-cache'
import { buildNewCardContent } from '../src/main/roadmap-core'
import type { MissionV4 } from '../src/main/missions/model'

vi.setConfig({ testTimeout: 60_000 })

const LEADER = '3f1c9a52-7d4e-4b8a-9c21-5e6a0b7d8f10'
const AT = '2026-12-07T10:00:00Z'
const BODY = 'Some card body text that stands for a real card. '.repeat(20)

const missionId = (m: number): string => `mnt-${String(m).padStart(8, '0')}`

function record(m: number, steps: number, namedById?: string): MissionV4 {
  return {
    schemaVersion: 4,
    id: missionId(m),
    title: `Mission ${m}`,
    doneWhen: 'Every candidate sees a score report',
    status: 'open',
    milestones: [],
    steps: Array.from({ length: steps }, (_, i) => ({
      id: `stp-${i + 1}`,
      title: `Step ${i + 1}`,
      acs: [{ id: 'ac-1', text: 'The pull request is merged', by: 'fact', fact: 'pr-merged' }],
      links: [],
      blockers: [],
      // The last step names a card by its id that carries no stamp for it: the by-name lookup.
      card: i === steps - 1 && namedById ? namedById : `m${m}-s${i + 1}`
    })),
    sessions: [{ id: LEADER, role: 'leads', from: AT, to: null }],
    links: [],
    blockers: []
  } as unknown as MissionV4
}

function stampedCard(m: number, s: number, status = 'backlog'): string {
  return buildNewCardContent({
    slug: `m${m}-s${s}`,
    id: `m${m}-s${s}`,
    title: `Card for mission ${m} step ${s}`,
    body: BODY,
    mission: missionId(m),
    step: `stp-${s}`,
    provenance: { author: 'agent', at: AT }
  }).replace('status: backlog', `status: ${status}`)
}

function fillerCard(n: number): string {
  return buildNewCardContent({
    slug: `filler-${n}`,
    id: `F-${n}`,
    title: `Filler card ${n}`,
    body: BODY,
    provenance: { author: 'agent', at: AT }
  })
}

interface Board {
  root: string
  roadmapDir: string
  records: MissionV4[]
}

/** A real git repo whose board holds `missions × steps` stamped cards plus filler up to `total`. */
async function makeBoard(total: number, missions: number, steps: number): Promise<Board> {
  const root = await mkRealTmpAsync('bug326-repo-')
  execFileSync('git', ['init', '-q', root])
  const { roadmapDir } = await resolveRoadmap(root)
  await fsp.mkdir(roadmapDir, { recursive: true })
  const writes: Array<[string, string]> = []
  const records: MissionV4[] = []
  for (let m = 1; m <= missions; m++) {
    for (let s = 1; s < steps; s++) writes.push([`m${m}-s${s}.md`, stampedCard(m, s)])
    // The last step names a filler card by its id (`F-<n>`), with no stamp for the step.
    records.push(record(m, steps, `F-${m}`))
  }
  for (let n = 1; writes.length < total; n++) writes.push([`filler-${n}.md`, fillerCard(n)])
  for (const [name, content] of writes) await fsp.writeFile(path.join(roadmapDir, name), content)
  return { root, roadmapDir, records }
}

/** The sources of one gather: the real board, no GitHub. */
async function depsFor(root: string): Promise<FactsDeps> {
  const real = await realFactsDeps(root, 0)
  return {
    board: real.board,
    findPrs: async () => ({ ghAvailable: true, worktrees: {}, branches: {}, numbers: {} }),
    findMainCi: async () => ({ ghAvailable: true, byNumber: {} }),
    lastKnown: () => null,
    pathExists: async () => true,
    taskState: () => undefined
  }
}

/** One `mission_list`-shaped pass: every record gathers its facts with deps of its own, at once. */
async function listPass(
  board: Board
): Promise<Map<string, Awaited<ReturnType<typeof gatherStepFacts>>>> {
  const out = new Map<string, Awaited<ReturnType<typeof gatherStepFacts>>>()
  await Promise.all(
    board.records.map(async (r) => {
      out.set(r.id, await gatherStepFacts(board.root, r, await depsFor(board.root)))
    })
  )
  return out
}

function resetCounters(): void {
  h.reads = 0
  h.parses = 0
  h.inFlight = 0
  h.maxInFlight = 0
}

const tmpRoots: string[] = []

beforeEach(async () => {
  if (!h.userDataDir) {
    h.userDataDir = await mkRealTmpAsync('bug326-userdata-')
    tmpRoots.push(h.userDataDir)
  }
  resetStepFactsMemory()
  resetCounters()
})

afterAll(async () => {
  for (const dir of tmpRoots) await fsp.rm(dir, { recursive: true, force: true })
})

describe('BUG-326: the board is read once and parsed once while no card changes', () => {
  it('AC-4: 1,200 cards and 30 missions — a second pass reads no card file and parses no card', async () => {
    const board = await makeBoard(1200, 30, 4)
    tmpRoots.push(board.root)

    const first = await listPass(board)
    const firstReads = h.reads
    const firstParses = h.parses
    resetCounters()
    const second = await listPass(board)
    const secondReads = h.reads
    const secondParses = h.parses

    console.log(
      `[BUG-326 scale] 1200 cards × 30 missions: pass 1 readFile=${firstReads} parseCard=${firstParses}; ` +
        `pass 2 readFile=${secondReads} parseCard=${secondParses}`
    )
    // The facts did not change between the passes.
    const inputsOf = (pass: typeof first): Array<[string, unknown]> =>
      [...pass.entries()]
        .map(([id, f]): [string, unknown] => [id, f.inputs])
        .sort(([a], [b]) => a.localeCompare(b))
    expect(inputsOf(second)).toEqual(inputsOf(first))
    expect(first.get(missionId(1))?.inputs['stp-1']).toMatchObject({ card: 'backlog' })
    expect(secondReads).toBe(0)
    expect(secondParses).toBe(0)
  })

  it('AC-1: an unchanged card is neither re-read nor re-parsed across missions and calls; a changed one is read and parsed once', async () => {
    const board = await makeBoard(300, 10, 3)
    tmpRoots.push(board.root)
    await listPass(board)
    resetCounters()

    // Across calls, one mission at a time (the view and `mission_get` shape).
    for (const r of board.records) await gatherStepFacts(board.root, r, await depsFor(board.root))
    expect(h.reads).toBe(0)
    expect(h.parses).toBe(0)

    // One card changes: the next pass reads that one file and parses that one card.
    await atomicWrite(path.join(board.roadmapDir, 'm2-s1.md'), stampedCard(2, 1, 'review'))
    resetCounters()
    const after = await listPass(board)
    expect(h.reads).toBe(1)
    expect(h.parses).toBe(1)
    expect(after.get(missionId(2))?.inputs['stp-1']).toMatchObject({ card: 'review' })
  })
})

describe('BUG-326: concurrent reads share one read, with bounded file concurrency', () => {
  it('AC-2: two board reads of one repo at once read each card once, never more than 16 files at a time', async () => {
    const board = await makeBoard(400, 2, 2)
    tmpRoots.push(board.root)
    const [a, b] = await Promise.all([depsFor(board.root), depsFor(board.root)])
    const [filesA, filesB] = await Promise.all([a.board!(), b.board!()])
    expect(filesA).toHaveLength(400)
    expect(filesB).toHaveLength(400)
    expect(h.reads).toBe(400)
    expect(h.maxInFlight).toBeGreaterThan(0)
    expect(h.maxInFlight).toBeLessThanOrEqual(16)
  })
})

describe('BUG-326: a changed card shows on the next read', () => {
  it('AC-3: a card written by a verb, created, edited in place or deleted is what the next read returns', async () => {
    const board = await makeBoard(60, 3, 3)
    tmpRoots.push(board.root)
    const read = async (): Promise<Map<string, string>> => {
      const files = await (await depsFor(board.root)).board!()
      return new Map(files.map((f) => [f.slug, f.content]))
    }
    await read()

    // A verb's write (temp + rename).
    const moved = stampedCard(1, 1, 'review')
    await atomicWrite(path.join(board.roadmapDir, 'm1-s1.md'), moved)
    expect((await read()).get('m1-s1')).toBe(moved)

    // A verb's create.
    const created = await createCardFile(board.root, 'new-card', fillerCard(9999))
    expect(created.ok).toBe(true)
    expect((await read()).get('new-card')).toBe(fillerCard(9999))

    // An in-place edit on disk that keeps the size: only the mtime moves.
    const file = path.join(board.roadmapDir, 'm2-s1.md')
    const before = await fsp.readFile(file, 'utf8')
    const edited = before.replace('Card for mission 2 step 1', 'Card for mission 2 step X')
    expect(edited.length).toBe(before.length)
    await new Promise((r) => setTimeout(r, 5))
    await fsp.writeFile(file, edited)
    expect((await read()).get('m2-s1')).toBe(edited)

    // A deleted card is gone.
    await fsp.unlink(path.join(board.roadmapDir, 'm3-s1.md'))
    expect((await read()).has('m3-s1')).toBe(false)

    // A write that lands while a read is under way: a read that starts after it sees it.
    const inFlight = read()
    const late = stampedCard(1, 2, 'ready')
    await atomicWrite(path.join(board.roadmapDir, 'm1-s2.md'), late)
    expect((await read()).get('m1-s2')).toBe(late)
    await inFlight
  })
})

describe('BUG-326 delta 1: a read that starts after a verb write never joins an older read', () => {
  it('AC-3: a read started after a write returns the new card while an older read of the board is still in flight', async () => {
    const board = await makeBoard(200, 2, 2)
    tmpRoots.push(board.root)
    const target = path.join(board.roadmapDir, 'm1-s1.md')
    const before = await fsp.readFile(target, 'utf8')

    // Read A (cold cache) reads the target card, then is held open by the gate.
    let reached!: () => void
    const reachedHold = new Promise<void>((r) => (reached = r))
    let release!: () => void
    const released = new Promise<void>((r) => (release = r))
    h.hold = { path: target, reached, release: released }
    const readA = (await depsFor(board.root)).board!()
    await reachedHold

    // A verb writes the card (temp file + rename + the write report) while A is in flight.
    const after = stampedCard(1, 1, 'review')
    await atomicWrite(target, after)

    // Read B starts after the write. `readBoardCached` is what `board()` calls once the repo's roadmap
    // dir is resolved; calling it directly makes B decide join-or-read synchronously, before A is
    // released, so the case does not depend on timing.
    const readB = readBoardCached(board.roadmapDir)
    release()
    const [filesA, filesB] = await Promise.all([readA, readB])
    expect(filesA.find((f) => f.slug === 'm1-s1')?.content).toBe(before)
    expect(filesB.find((f) => f.slug === 'm1-s1')?.content).toBe(after)
  })
})
