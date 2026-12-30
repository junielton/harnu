/**
 * T545 E5: Antigravity's conversations on disk (E0, P-10): `brain/<conversationId>/`, created at the
 * first prompt. The folder is only in `agy`'s SQLite, which Harnu never reads, so a listing names
 * only the conversations Harnu bound, with the folder Harnu launched them in (plan D-11 (b)). It
 * tells "none" (no store) from "could not look" (a store Harnu cannot read).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { realTmpdir } from './helpers/tmp'

/** Paths whose `stat` or `readdir` fails as a denied folder does (EPERM), on every platform. */
const denied = vi.hoisted(() => new Set<string>())
/** Every path `stat` was asked about. */
const statted = vi.hoisted((): string[] => [])
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    stat: (async (...args: Parameters<typeof real.stat>) => {
      statted.push(String(args[0]))
      if (denied.has(String(args[0]))) {
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
      }
      return real.stat(...args)
    }) as typeof real.stat,
    readdir: (async (...args: Parameters<typeof real.readdir>) => {
      if (denied.has(String(args[0]))) {
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
      }
      return real.readdir(...args)
    }) as typeof real.readdir
  }
})
import {
  antigravitySessionExists,
  listAntigravitySessions,
  type OwnedConversation
} from '../src/main/providers/antigravity/session-store'

const FIXTURE_ROOT = resolve(__dirname, 'fixtures/antigravity-home/.gemini/antigravity-cli/brain')
const F1 = '5a1e0c3e-0000-4000-8000-000000000001'
const F2 = '5a1e0c3e-0000-4000-8000-000000000002'
const GONE = '5a1e0c3e-0000-4000-8000-0000000000ff'

let tmp: string

beforeEach(() => {
  tmp = mkdtempSync(join(realTmpdir(), 'agy-store-'))
  denied.clear()
  statted.length = 0
})

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const owned = (
  nativeId: string,
  cwd = '/work/example-web',
  boundAt = 1_000
): OwnedConversation => ({
  nativeId,
  cwd,
  boundAt
})

describe('antigravitySessionExists', () => {
  it('is true for a conversation folder in the fixture store', async () => {
    expect(await antigravitySessionExists(FIXTURE_ROOT, F1)).toBe(true)
  })

  it('is false for an id with no folder', async () => {
    expect(await antigravitySessionExists(FIXTURE_ROOT, GONE)).toBe(false)
  })

  it('is false when the store itself is missing', async () => {
    expect(await antigravitySessionExists(join(tmp, 'brain'), F1)).toBe(false)
  })

  it('is unknown when the store cannot be read', async () => {
    const root = join(tmp, 'brain')
    mkdirSync(root)
    denied.add(join(root, F1))
    expect(await antigravitySessionExists(root, F1)).toBe('unknown')
  })

  it('refuses a non-UUID id without touching the disk', async () => {
    for (const id of ['../../etc', 'not-a-conversation', '', `${F1}/..`]) {
      expect(await antigravitySessionExists(FIXTURE_ROOT, id)).toBe(false)
    }
    expect(statted).toEqual([])
  })

  it('checks with exactly one stat', async () => {
    await antigravitySessionExists(FIXTURE_ROOT, F2)
    expect(statted).toEqual([join(FIXTURE_ROOT, F2)])
  })
})

describe('listAntigravitySessions', () => {
  it('lists the bound conversations with the folder Harnu launched them in, newest first', async () => {
    const root = join(tmp, 'brain')
    mkdirSync(join(root, F1), { recursive: true })
    mkdirSync(join(root, F2), { recursive: true })
    utimesSync(join(root, F1), 1_700_000_000, 1_700_000_000)
    utimesSync(join(root, F2), 1_700_000_100, 1_700_000_100)
    const page = await listAntigravitySessions(
      root,
      [owned(F1, '/work/a'), owned(F2, '/work/b')],
      {}
    )
    expect(page.sessions).toEqual([
      { nativeId: F2, cwd: '/work/b', modifiedAt: 1_700_000_100_000, resumable: true },
      { nativeId: F1, cwd: '/work/a', modifiedAt: 1_700_000_000_000, resumable: true }
    ])
  })

  it('never lists a conversation Harnu did not bind, even one in the store', async () => {
    const page = await listAntigravitySessions(FIXTURE_ROOT, [owned(F1)], {})
    expect(page.sessions.map((s) => s.nativeId)).toEqual([F1])
  })

  it('lists a bound conversation whose folder is not written yet, not resumable, at its bind time', async () => {
    const page = await listAntigravitySessions(FIXTURE_ROOT, [owned(GONE, '/work/a', 42_000)], {})
    expect(page.sessions).toEqual([
      { nativeId: GONE, cwd: '/work/a', modifiedAt: 42_000, resumable: false }
    ])
  })

  it('reads a missing store as none: an empty page', async () => {
    const page = await listAntigravitySessions(join(tmp, 'nothing-here'), [owned(F1)], {})
    expect(page).toEqual({ sessions: [], cursor: '' })
  })

  it('reads an unreadable store as could not look: it throws', async () => {
    const root = join(tmp, 'brain')
    mkdirSync(root)
    denied.add(root)
    await expect(listAntigravitySessions(root, [owned(F1)], {})).rejects.toThrow(/EPERM/)
  })

  it('filters by folder', async () => {
    const page = await listAntigravitySessions(
      FIXTURE_ROOT,
      [owned(F1, '/work/a'), owned(F2, '/work/b')],
      { cwd: '/work/b' }
    )
    expect(page.sessions.map((s) => s.nativeId)).toEqual([F2])
  })

  // T545 E10 (plan E10-2): Windows compares folders with no regard to case or a trailing slash.
  it('matches a Windows folder the Windows way, and a POSIX one exactly', async () => {
    const win = await listAntigravitySessions(
      FIXTURE_ROOT,
      [owned(F1, 'C:\\work\\x\\')],
      { cwd: 'c:/work/x' },
      'win32'
    )
    expect(win.sessions.map((s) => s.nativeId)).toEqual([F1])
    const posix = await listAntigravitySessions(
      FIXTURE_ROOT,
      [owned(F1, '/work/x')],
      { cwd: '/work/X' },
      'linux'
    )
    expect(posix.sessions).toEqual([])
  })

  it('pages with a cursor', async () => {
    const root = join(tmp, 'brain')
    mkdirSync(join(root, F1), { recursive: true })
    mkdirSync(join(root, F2), { recursive: true })
    utimesSync(join(root, F1), 1_700_000_000, 1_700_000_000)
    utimesSync(join(root, F2), 1_700_000_100, 1_700_000_100)
    const all = [owned(F1), owned(F2)]
    const first = await listAntigravitySessions(root, all, { limit: 1 })
    expect(first.sessions.map((s) => s.nativeId)).toEqual([F2])
    const second = await listAntigravitySessions(root, all, { limit: 1, cursor: first.cursor })
    expect(second.sessions.map((s) => s.nativeId)).toEqual([F1])
    const third = await listAntigravitySessions(root, all, { limit: 1, cursor: second.cursor })
    expect(third).toEqual({ sessions: [], cursor: '' })
  })

  it('skips an owned id that is not a UUID', async () => {
    const page = await listAntigravitySessions(FIXTURE_ROOT, [owned('../x'), owned(F1)], {})
    expect(page.sessions.map((s) => s.nativeId)).toEqual([F1])
  })

  it('lists one row per conversation', async () => {
    const page = await listAntigravitySessions(FIXTURE_ROOT, [owned(F1), owned(F1)], {})
    expect(page.sessions).toHaveLength(1)
  })

  it('the fixture store is a store of folders', () => {
    expect(statSync(join(FIXTURE_ROOT, F1)).isDirectory()).toBe(true)
  })
})
