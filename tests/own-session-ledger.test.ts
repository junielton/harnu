/**
 * T545 E5: the sessions Harnu started for a client that lists only Harnu's own (`externalSessions:
 * 'none'`, Antigravity), kept across restarts. Only the native id, the folder and the bind time are
 * stored, in one JSON file under Harnu's data folder, written atomically. A missing or corrupt file
 * starts empty; a conversation whose folder is gone is dropped at boot; an unreadable store prunes
 * nothing. Every path is a temp folder: nothing resolves the real home or userData.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'
import {
  createOwnSessionLedger,
  OWN_LEDGER_CAP,
  OWN_LEDGER_FILE,
  type LedgerFs,
  type OwnSessionLedger
} from '../src/main/own-session-ledger'

const A = '5a1e0c3e-0000-4000-8000-000000000001'
const B = '5a1e0c3e-0000-4000-8000-000000000002'
const C = '5a1e0c3e-0000-4000-8000-000000000003'

let dir: string
let file: string
let logs: string[]
let t: number
/** Every ledger a test made, so no write is still running when its folder is removed. */
let made: OwnSessionLedger[]

beforeEach(async () => {
  dir = await fs.mkdtemp(join(realTmpdir(), 'own-ledger-'))
  file = join(dir, OWN_LEDGER_FILE)
  logs = []
  t = 1_000
  made = []
})
afterEach(async () => {
  await Promise.all(made.map((l) => l.flush()))
  await fs.rm(dir, { recursive: true, force: true })
})

const make = (
  over: { cap?: number; ownOnly?: (p: string) => boolean; fs?: LedgerFs } = {}
): OwnSessionLedger => {
  const l = createOwnSessionLedger({
    file,
    ownOnly: over.ownOnly ?? ((p) => p === 'antigravity'),
    now: () => t++,
    log: (line) => logs.push(line),
    ...(over.cap !== undefined ? { cap: over.cap } : {}),
    ...(over.fs ? { fs: over.fs } : {})
  })
  made.push(l)
  return l
}

describe('the own-session ledger', () => {
  it('survives a restart: a new instance lists the row with its folder', async () => {
    const first = make()
    await first.load()
    first.note('antigravity', A, '/work/example-web')
    await first.flush()

    const second = make()
    await second.load()
    expect(second.entries('antigravity')).toEqual([
      { nativeId: A, cwd: '/work/example-web', boundAt: 1_000 }
    ])
    expect([...second.ids('antigravity')]).toEqual([A])
  })

  it('stores only ids, folders and times', async () => {
    const l = make()
    await l.load()
    l.note('antigravity', A, '/w')
    await l.flush()
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({
      version: 1,
      providers: { antigravity: [{ nativeId: A, cwd: '/w', boundAt: 1_000 }] }
    })
  })

  it('never records a client that lists outside sessions (Copilot, Claude)', async () => {
    const l = make()
    await l.load()
    l.note('copilot', B, '/w')
    l.note('claude', C, '/w')
    await l.flush()
    expect([...l.ids('copilot')]).toEqual([])
    await expect(fs.readFile(file, 'utf8')).rejects.toThrow(/ENOENT/)
  })

  it('starts empty with no file, without a log line', async () => {
    const l = make()
    await l.load()
    expect(l.entries('antigravity')).toEqual([])
    expect(logs).toEqual([])
  })

  it('a read error is not an empty ledger: the next note keeps the earlier rows', async () => {
    const before = make()
    await before.load()
    before.note('antigravity', A, '/w')
    await before.flush()
    let fail = true
    const flaky = {
      ...fs,
      readFile: async (...args: Parameters<typeof fs.readFile>) => {
        if (fail) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
        return fs.readFile(...args)
      }
    } as unknown as LedgerFs
    const l = make({ fs: flaky })
    await l.load()
    l.note('antigravity', B, '/w')
    await l.flush()
    // Still unreadable: the file is left alone.
    expect(JSON.parse(await fs.readFile(file, 'utf8')).providers.antigravity).toHaveLength(1)
    fail = false
    l.note('antigravity', C, '/w')
    await l.flush()
    const kept = JSON.parse(await fs.readFile(file, 'utf8')).providers.antigravity
    expect(kept.map((e: { nativeId: string }) => e.nativeId)).toEqual([A, B, C])
  })

  it('starts empty from a corrupt file, moves it aside, logs it once, and never throws', async () => {
    await fs.writeFile(file, '{ not json')
    const l = make()
    await expect(l.load()).resolves.toBeUndefined()
    await l.load()
    expect(l.entries('antigravity')).toEqual([])
    expect(logs).toHaveLength(1)
    // The broken file is kept beside the new one.
    const aside = (await fs.readdir(dir)).filter((f) => f.includes('.broken-'))
    expect(aside).toHaveLength(1)
    expect(await fs.readFile(join(dir, aside[0]), 'utf8')).toBe('{ not json')
    l.note('antigravity', A, '/w')
    await l.flush()
    expect(JSON.parse(await fs.readFile(file, 'utf8')).providers.antigravity).toHaveLength(1)
  })

  it('skips malformed entries and keeps the good ones', async () => {
    await fs.writeFile(
      file,
      JSON.stringify({
        version: 1,
        providers: {
          antigravity: [
            { nativeId: A, cwd: '/w', boundAt: 5 },
            { nativeId: 7, cwd: '/w', boundAt: 5 },
            { nativeId: B },
            'junk'
          ],
          copilot: [{ nativeId: C, cwd: '/w', boundAt: 5 }]
        }
      })
    )
    const l = make()
    await l.load()
    expect(l.entries('antigravity').map((e) => e.nativeId)).toEqual([A])
    // A provider that does not list only its own is not read back either.
    expect(l.entries('copilot')).toEqual([])
  })

  it('writes atomically: no temp file is left behind', async () => {
    const l = make()
    await l.load()
    l.note('antigravity', A, '/w')
    l.note('antigravity', B, '/w')
    await l.flush()
    expect(await fs.readdir(dir)).toEqual([OWN_LEDGER_FILE])
  })

  it('keeps at most the cap, dropping the oldest', async () => {
    const l = make({ cap: 2 })
    await l.load()
    l.note('antigravity', A, '/a')
    l.note('antigravity', B, '/b')
    l.note('antigravity', A, '/a2') // seen again: now the newest, with its new folder
    l.note('antigravity', C, '/c')
    await l.flush()
    expect(l.entries('antigravity')).toEqual([
      { nativeId: A, cwd: '/a2', boundAt: 1_002 },
      { nativeId: C, cwd: '/c', boundAt: 1_003 }
    ])
    expect(OWN_LEDGER_CAP).toBe(4096)
  })

  it('prunes a conversation whose folder is gone, keeps one it could not check', async () => {
    const l = make()
    await l.load()
    l.note('antigravity', A, '/w')
    l.note('antigravity', B, '/w')
    l.note('antigravity', C, '/w')
    const answers: Record<string, boolean | 'unknown'> = { [A]: true, [B]: false, [C]: 'unknown' }
    expect(await l.prune('antigravity', async (id) => answers[id]!)).toBe(1)
    expect(l.entries('antigravity').map((e) => e.nativeId)).toEqual([A, C])
    await l.flush()
    const again = make()
    await again.load()
    expect(again.entries('antigravity').map((e) => e.nativeId)).toEqual([A, C])
  })

  it('a check that throws prunes nothing', async () => {
    const l = make()
    await l.load()
    l.note('antigravity', A, '/w')
    expect(
      await l.prune('antigravity', async () => {
        throw new Error('boom')
      })
    ).toBe(0)
    expect(l.entries('antigravity')).toHaveLength(1)
    await l.flush()
  })

  it('asks about the kept conversations in batches, with a turn of the event loop between them', async () => {
    const l = make()
    await l.load()
    const ids = Array.from(
      { length: 1_200 },
      (_, n) => `5a1e0c3e-0000-4000-8000-${String(n).padStart(12, '0')}`
    )
    for (const id of ids) l.note('antigravity', id, '/w')
    const asked: string[] = []
    let askedAtFirstTurn = -1
    setTimeout(() => (askedAtFirstTurn = asked.length), 0)

    const dropped = await l.prune('antigravity', async (id) => {
      asked.push(id)
      return id !== ids[700]
    })

    expect(askedAtFirstTurn).toBeGreaterThan(0)
    expect(askedAtFirstTurn).toBeLessThanOrEqual(500)
    expect(asked).toEqual(ids)
    expect(dropped).toBe(1)
    expect(l.ids('antigravity').has(ids[700])).toBe(false)
    await l.flush()
  })

  it('keeps a conversation bound again while the check runs', async () => {
    const l = make()
    await l.load()
    l.note('antigravity', A, '/w')
    const dropped = await l.prune('antigravity', async () => {
      l.note('antigravity', A, '/again')
      return false
    })
    expect(dropped).toBe(0)
    expect(l.entries('antigravity').map((e) => e.cwd)).toEqual(['/again'])
    await l.flush()
  })

  it('hands out copies', async () => {
    const l = make()
    await l.load()
    l.note('antigravity', A, '/w')
    ;(l.ids('antigravity') as Set<string>).add('x')
    l.entries('antigravity').pop()
    expect([...l.ids('antigravity')]).toEqual([A])
    expect(l.entries('antigravity')).toHaveLength(1)
    await l.flush()
  })

  it('a write that dies halfway leaves the previous file whole (temp file, then rename)', async () => {
    const first = make()
    await first.load()
    first.note('antigravity', A, '/w')
    await first.flush()
    const before = await fs.readFile(file, 'utf8')

    const writtenTo: string[] = []
    const dying: LedgerFs = {
      ...fs,
      writeFile: (async (path: string, data: string) => {
        writtenTo.push(path)
        // Half the bytes land, then the disk fills up.
        await fs.writeFile(path, data.slice(0, Math.floor(data.length / 2)))
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
      }) as LedgerFs['writeFile']
    }
    const second = make({ fs: dying })
    await second.load()
    second.note('antigravity', B, '/w')
    await second.flush()

    expect(await fs.readFile(file, 'utf8')).toBe(before)
    expect(writtenTo).toHaveLength(1)
    expect(writtenTo[0]).not.toBe(file)
    expect(await fs.readdir(dir)).toEqual([OWN_LEDGER_FILE])
    expect(logs.some((line) => /could not save/.test(line))).toBe(true)
  })

  it('without a file it is memory only', async () => {
    const l = createOwnSessionLedger({ ownOnly: () => true })
    await l.load()
    l.note('antigravity', A, '/w')
    await l.flush()
    expect([...l.ids('antigravity')]).toEqual([A])
  })

  it('a write that fails is logged and never throws', async () => {
    const l = make({
      fs: { ...fs, writeFile: () => Promise.reject(new Error('ENOSPC')) } as unknown as LedgerFs
    })
    await l.load()
    l.note('antigravity', A, '/w')
    await expect(l.flush()).resolves.toBeUndefined()
    expect(logs.some((line) => /could not save/.test(line))).toBe(true)
  })
})
