/**
 * T83 — the saved PR lists (`<userData>/pr-lists/`): what the PR stack opens with right after a launch.
 * Every good read of the shared reader is kept, at most one write per repo in five minutes, and
 * anything unreadable is "nothing saved".
 */
import { existsSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrRead, PrSnapshot, ReaderEvent } from '../../src/main/automations/github-reader'
import {
  PR_LISTS_MAX,
  PR_LIST_SAVE_MS,
  createPrListFiles
} from '../../src/main/automations/pr-list-file'
import { mkRealTmp } from '../helpers/tmp'

const REPO = '/work/org/proj'
const T0 = Date.parse('2026-12-14T10:42:00Z')
const snapshotAt = (at: number, number = 41): PrSnapshot => ({ at, prs: [{ number, title: 'A' }] })

let base: string
let dir: string
let clock: number
let timers: { fn: () => void; ms: number }[]

const make = () =>
  createPrListFiles({
    dir: () => dir,
    now: () => clock,
    setTimeout: (fn, ms) => void timers.push({ fn, ms })
  })
const files = (): string[] => (existsSync(dir) ? readdirSync(dir) : [])

beforeEach(() => {
  base = mkRealTmp('harnu-pr-lists-')
  dir = join(base, 'pr-lists')
  clock = T0
  timers = []
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

describe('save and read', () => {
  it('reads back the list of that repo, with the time it was read, after a restart', async () => {
    await make().save(REPO, snapshotAt(T0))
    clock += 86_400_000
    expect(await make().read(REPO)).toEqual(snapshotAt(T0))
    expect(await make().read('/work/org/other')).toBeNull()
  })

  it('is readable by the user only: it holds pull request titles', async () => {
    await make().save(REPO, snapshotAt(T0))
    expect(statSync(join(dir, files()[0])).mode & 0o777).toBe(0o600)
  })

  it('a file it cannot trust is nothing saved', async () => {
    const lists = make()
    await lists.save(REPO, snapshotAt(T0))
    const file = join(dir, files()[0])
    const good = { version: 1, repo: REPO, at: T0, prs: [{ number: 1 }] }
    for (const bad of [
      'not json',
      'null',
      JSON.stringify({ ...good, version: 2 }),
      JSON.stringify({ ...good, repo: '/elsewhere' }),
      JSON.stringify({ ...good, at: 'yesterday' }),
      JSON.stringify({ ...good, at: T0 + 60_000 }), // from the future: its age would be a lie
      JSON.stringify({ ...good, prs: 'x' })
    ]) {
      writeFileSync(file, bad)
      expect(await lists.read(REPO), bad).toBeNull()
    }
    writeFileSync(file, JSON.stringify({ ...good, prs: [{ number: 1 }, null, { title: 'x' }] }))
    expect(await lists.read(REPO)).toEqual({ at: T0, prs: [{ number: 1 }] })
  })

  it(`keeps the ${PR_LISTS_MAX} repos saved last`, async () => {
    const lists = make()
    await lists.save(REPO, snapshotAt(T0))
    utimesSync(join(dir, files()[0]), new Date(T0 - 1e6), new Date(T0 - 1e6))
    for (let i = 0; i < PR_LISTS_MAX; i++) await lists.save(`/work/org/r${i}`, snapshotAt(T0))
    expect(files()).toHaveLength(PR_LISTS_MAX)
    expect(await lists.read(REPO)).toBeNull()
  })
})

describe("following the reader's reads", () => {
  let emit: (e: ReaderEvent) => void
  const onRead = (fn: (e: ReaderEvent) => void): (() => void) => {
    emit = fn
    return () => {}
  }
  const good = (s: PrSnapshot): ReaderEvent => ({
    kind: 'prs',
    repo: REPO,
    read: { status: 'ok', current: s, previous: null }
  })

  it('saves the first read at once, then the newest one when five minutes are up', async () => {
    const lists = make()
    lists.follow({ onRead })
    emit(good(snapshotAt(T0, 1)))
    await vi.waitFor(async () => expect((await lists.read(REPO))?.prs[0].number).toBe(1))

    clock += 60_000
    emit(good(snapshotAt(clock, 2)))
    clock += 60_000
    emit(good(snapshotAt(clock, 3)))
    expect(timers.map((t) => t.ms)).toEqual([PR_LIST_SAVE_MS - 60_000])
    expect((await lists.read(REPO))?.prs[0].number).toBe(1)

    timers[0].fn()
    await vi.waitFor(async () => expect((await lists.read(REPO))?.prs[0].number).toBe(3))
  })

  it('saves nothing from a failed read: the last good list stays', async () => {
    const lists = make()
    lists.follow({ onRead })
    const failed: PrRead = { status: 'failed', current: snapshotAt(T0), previous: null }
    emit({ kind: 'prs', repo: REPO, read: failed })
    await new Promise((r) => setTimeout(r, 20))
    expect(files()).toEqual([])
  })

  it('a folder it cannot write to breaks nothing', async () => {
    writeFileSync(dir, 'a file where the folder should be')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    make().follow({ onRead })
    emit(good(snapshotAt(T0)))
    await vi.waitFor(() => expect(warn).toHaveBeenCalled())
    warn.mockRestore()
  })
})
