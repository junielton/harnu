/**
 * T83 — the PR stack opens at once: `lastPrStack` answers from what is already known (the reader's last
 * read, else the list saved on disk) and never asks GitHub, while `loadPrStackThrottled` makes the same
 * one fresh read an open always made.
 */
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GithubReader } from '../../src/main/automations/github-reader'
import { mkRealTmp } from '../helpers/tmp'

const direct = vi.hoisted(() => ({ calls: [] as string[][] }))

vi.mock('electron', () => ({ ipcMain: { handle: (): void => {} } }))
vi.mock('../../src/main/appimage-env', () => ({
  spawnEnvOnce: async (): Promise<Record<string, string>> => ({ ...process.env }) as never
}))
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  type Cb = (err: Error | null, out?: { stdout: string; stderr: string }) => void
  const execFile = (file: string, args: string[], _opts: object, cb: Cb): void => {
    if (file === 'gh') direct.calls.push(args)
    const answer = file === 'gh' ? { stdout: '{}', stderr: '' } : undefined
    setTimeout(() => cb(answer ? null : new Error('not a git repo'), answer), 0)
  }
  return { ...real, execFile }
})

const REPO = '/work/org/proj'
const T0 = Date.parse('2026-12-14T10:42:00Z')
const PRS = [
  { number: 41, headRefName: 'feat/a', baseRefName: 'main', state: 'OPEN', title: 'A' },
  { number: 42, headRefName: 'feat/b', baseRefName: 'feat/a', state: 'OPEN', title: 'B' }
]

const dirs: string[] = []
let dir: string
let clock: number
let lists: string[]
let read: boolean
let gate: Promise<void> | null
let ps: typeof import('../../src/main/pr-stack')

/** A fresh app over the same userData: what a restart leaves. */
async function launch(): Promise<GithubReader> {
  vi.resetModules()
  const { createGithubReader } = await import('../../src/main/automations/github-reader')
  const { createPrListFiles } = await import('../../src/main/automations/pr-list-file')
  const reader = createGithubReader({
    runGh: async (args) => {
      read = true
      if (args[1] === 'list') lists.push(args[3])
      if (gate) await gate
      return { stdout: JSON.stringify(PRS), stderr: '' }
    },
    now: () => clock,
    throttle: () => 'normal',
    readsPaused: () => false,
    setTimeout: () => null,
    clearTimeout: () => {}
  })
  const files = createPrListFiles({ dir: () => dir, now: () => clock, setTimeout: () => {} })
  ps = await import('../../src/main/pr-stack')
  ps.usePrReaderForTest(reader, files)
  return reader
}

beforeEach(async () => {
  dirs.push(mkRealTmp('harnu-pr-instant-'))
  dir = join(dirs.at(-1)!, 'pr-lists')
  clock = T0
  lists = []
  read = false
  gate = null
  direct.calls = []
  await launch()
})
afterEach(async () => {
  if (read) await saved()
  ps.usePrReaderForTest(null)
})
// Not after each test: a second launch's save can still be running when its test ends.
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

/** The read's list has reached the disk. */
const saved = (): Promise<void> =>
  vi.waitFor(() =>
    expect(existsSync(dir) && readdirSync(dir).some((n) => /^\w+\.json$/.test(n))).toBe(true)
  )
const numbers = (s: { graph: { nodes: { pr: { number: number } }[] } } | null): number[] =>
  (s?.graph.nodes ?? []).map((n) => n.pr.number).sort()

describe('the last known canvas (T83)', () => {
  it('is nothing for a repo nobody has read', async () => {
    expect(await ps.lastPrStack(REPO, [])).toBeNull()
    expect(lists).toEqual([])
  })

  it("draws the reader's last read, however old and whoever asked for it, with that read's time", async () => {
    const reader = await launch()
    await reader.prs(REPO) // an automation's poll: the canvas was never opened
    lists = []
    clock += 3 * 3_600_000
    const last = await ps.lastPrStack(REPO, [])
    expect(numbers(last)).toEqual([41, 42])
    expect(last?.placements).toHaveLength(2)
    expect(last?.fetchedAt).toBe(T0)
    expect(last).toMatchObject({ repoPath: REPO, ghAvailable: true, ghFailure: null })
    // Nothing was asked of GitHub, not even the review threads, and no count is claimed.
    expect(lists).toEqual([])
    expect(direct.calls).toEqual([])
    expect(last?.behind).toEqual({})
  })

  it('answers while the fresh read is still running', async () => {
    const reader = await launch()
    await reader.prs(REPO)
    clock += 60_000
    let release!: () => void
    gate = new Promise((r) => (release = r))
    const fresh = ps.loadPrStackThrottled(REPO, [])
    expect((await ps.lastPrStack(REPO, []))?.fetchedAt).toBe(T0)
    release()
    expect((await fresh).fetchedAt).toBe(T0 + 60_000)
  })

  it('is the whole last canvas when no newer read was made since, with the worktrees just sent', async () => {
    const shown = await ps.loadPrStackThrottled(REPO, [])
    const wt = { path: '/w', branch: 'feat/a', harvestable: false } as never
    const last = await ps.lastPrStack(REPO, [wt])
    expect(last?.graph).toBe(shown.graph)
    expect(last?.worktrees).toEqual([wt])
  })

  it('after a restart draws the saved list, with the age of the read that made it', async () => {
    await ps.loadPrStackThrottled(REPO, [])
    await saved()
    await launch()
    clock += 86_400_000
    lists = []
    const last = await ps.lastPrStack(REPO, [])
    expect(numbers(last)).toEqual([41, 42])
    expect(last?.fetchedAt).toBe(T0)
    expect(lists).toEqual([])
  })

  it('a saved list never becomes what the reader compares with: no event fires from it', async () => {
    await ps.loadPrStackThrottled(REPO, [])
    await saved()
    const reader = await launch()
    expect(await ps.lastPrStack(REPO, [])).not.toBeNull()
    expect(reader.lastPrs(REPO)).toBeNull()
    expect((await reader.prs(REPO)).previous).toBeNull()
  })

  it('an open spends the list calls it always did: one read of two lists', async () => {
    const reader = await launch()
    await reader.prs(REPO)
    clock += 5_000
    lists = []
    await Promise.all([ps.loadPrStackThrottled(REPO, []), ps.lastPrStack(REPO, [])])
    expect(lists.sort()).toEqual(['all', 'open'])
  })
})
