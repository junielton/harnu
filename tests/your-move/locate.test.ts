import { mkdir, mkdtemp, readdir, access, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTranscriptLocator, type LocatorFs } from '../../src/main/your-move/locate'
import { realTmpdir } from '../helpers/tmp'

const SLUGS = 40
const SESSIONS = 60

let root: string
let calls: number
let clock: number
const countingFs: LocatorFs = {
  readdir: async (dir) => {
    calls++
    return readdir(dir)
  },
  access: async (file) => {
    calls++
    return access(file)
  }
}
const slugDir = (m: number): string => path.join(root, `-home-user-proj-${m}`)
const idOf = (i: number): string => `sess-${String(i).padStart(4, '0')}`
const locator = () => createTranscriptLocator({ root, fs: countingFs, now: () => clock })

beforeEach(async () => {
  root = await mkdtemp(path.join(realTmpdir(), 'your-move-locate-'))
  calls = 0
  clock = 1_000_000
  for (let m = 0; m < SLUGS; m++) await mkdir(slugDir(m))
  // Session i lives in slug i % SLUGS: the worst case probes most of the slugs before it hits.
  for (let i = 0; i < SESSIONS; i++) {
    await writeFile(path.join(slugDir(i % SLUGS), `${idOf(i)}.jsonl`), '{}\n')
  }
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('transcript locator', () => {
  it('locates N sessions across M slugs with one listing, not N x M probes (AC-1)', async () => {
    const loc = locator()
    for (let i = 0; i < SESSIONS; i++) {
      expect(await loc.locate(idOf(i))).toBe(path.join(slugDir(i % SLUGS), `${idOf(i)}.jsonl`))
    }
    // One listing of the root plus one per slug: O(M), whatever N is.
    expect(calls).toBeLessThanOrEqual(SLUGS + 1)
  })

  it('a found path is remembered: the next tick touches no directory (AC-1)', async () => {
    const loc = locator()
    for (let i = 0; i < SESSIONS; i++) await loc.locate(idOf(i))
    calls = 0
    for (let i = 0; i < SESSIONS; i++) await loc.locate(idOf(i))
    expect(calls).toBe(0)
  })

  it('a path the hook payload carried is used as given, with no fs call (AC-1)', async () => {
    const loc = locator()
    const given = path.join(slugDir(3), 'sess-hooked.jsonl')
    loc.note('sess-hooked', given)
    expect(await loc.locate('sess-hooked')).toBe(given)
    expect(calls).toBe(0)
  })

  it('a session with no transcript costs one bounded lookup, not one per tick (AC-3)', async () => {
    const loc = locator()
    for (let tick = 0; tick < 5; tick++) {
      for (let i = 0; i < 20; i++) expect(await loc.locate(`ghost-${i}-0000`)).toBeNull()
      clock += 60_000
    }
    expect(calls).toBeLessThanOrEqual(SLUGS + 1)
  })

  it('a transcript that appears after a miss is found once the miss ages out (AC-3)', async () => {
    const loc = locator()
    expect(await loc.locate('sess-late')).toBeNull()
    await writeFile(path.join(slugDir(7), 'sess-late.jsonl'), '{}\n')
    clock += 10 * 60_000
    expect(await loc.locate('sess-late')).toBe(path.join(slugDir(7), 'sess-late.jsonl'))
  })

  it('a hook payload path beats an earlier miss (AC-3)', async () => {
    const loc = locator()
    expect(await loc.locate('sess-late')).toBeNull()
    const given = path.join(slugDir(7), 'sess-late.jsonl')
    loc.note('sess-late', given)
    expect(await loc.locate('sess-late')).toBe(given)
  })

  it('an unreadable root answers null', async () => {
    await rm(root, { recursive: true, force: true })
    expect(await locator().locate(idOf(0))).toBeNull()
  })
})

describe('transcript locator: lookup tells missing from unknown (BUG-300 delta 2)', () => {
  const eacces = (): Error => Object.assign(new Error('EACCES'), { code: 'EACCES' })

  it('answers found with the path', async () => {
    expect(await locator().lookup(idOf(3))).toEqual({
      state: 'found',
      path: path.join(slugDir(3), `${idOf(3)}.jsonl`)
    })
  })

  it('answers missing only when the whole index was read and the id is not in it', async () => {
    expect(await locator().lookup('ghostsession')).toEqual({ state: 'missing' })
  })

  it('answers unknown when the root cannot be listed, and finds the session once it can', async () => {
    let broken = true
    const flaky: LocatorFs = {
      readdir: async (dir) => {
        if (broken && dir === root) throw eacces()
        return readdir(dir)
      }
    }
    const loc = createTranscriptLocator({ root, fs: flaky, now: () => clock })
    expect(await loc.lookup(idOf(0))).toEqual({ state: 'unknown' })
    broken = false
    clock += 20_000
    expect(await loc.lookup(idOf(0))).toMatchObject({ state: 'found' })
  })

  it('answers unknown for an id not found while one slug directory could not be listed', async () => {
    const flaky: LocatorFs = {
      readdir: async (dir) => {
        if (dir === slugDir(5)) throw eacces()
        return readdir(dir)
      }
    }
    const loc = createTranscriptLocator({ root, fs: flaky, now: () => clock })
    expect(await loc.lookup('ghostsession')).toEqual({ state: 'unknown' })
    // what the readable slugs hold is still found
    expect(await loc.lookup(idOf(3))).toMatchObject({ state: 'found' })
  })

  it('does not remember an unknown as a miss: the next ask after the index ages out looks again', async () => {
    let broken = true
    const flaky: LocatorFs = {
      readdir: async (dir) => {
        if (broken && dir === root) throw eacces()
        return readdir(dir)
      }
    }
    const loc = createTranscriptLocator({ root, fs: flaky, now: () => clock })
    expect(await loc.lookup('ghostsession')).toEqual({ state: 'unknown' })
    broken = false
    clock += 20_000
    expect(await loc.lookup('ghostsession')).toEqual({ state: 'missing' })
  })
})
