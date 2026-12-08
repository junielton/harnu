import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  claimNoticeKey,
  isNoticeDeduped,
  NOTICE_KEY_TTL_MS,
  parseNoticeKeys,
  pruneNoticeKeys,
  releaseNoticeKey,
  serializeNoticeKeys
} from '../src/main/notice-keys-core'
import { createNoticeKeyStore } from '../src/main/notice-keys'
import { realTmpdir } from './helpers/tmp'

const NOW = 1_800_000_000_000
const DAY = 24 * 60 * 60_000

describe('notice keys — the core (D-10)', () => {
  it('the first claim speaks; the same key in the same folder within 7 days is silent', () => {
    const a = claimNoticeKey({}, '/r', 'pr:9:red', NOW)
    expect(a.deduped).toBe(false)
    const b = claimNoticeKey(a.entries, '/r', 'pr:9:red', NOW + 6 * DAY)
    expect(b.deduped).toBe(true)
    expect(b.entries).toBe(a.entries)
  })

  it('after 7 days the key speaks again', () => {
    const a = claimNoticeKey({}, '/r', 'k', NOW)
    expect(claimNoticeKey(a.entries, '/r', 'k', NOW + NOTICE_KEY_TTL_MS).deduped).toBe(false)
  })

  it('the window runs from the notice that was sent, not the last silent one', () => {
    const a = claimNoticeKey({}, '/r', 'k', NOW)
    const silent = claimNoticeKey(a.entries, '/r', 'k', NOW + 5 * DAY)
    expect(claimNoticeKey(silent.entries, '/r', 'k', NOW + 7 * DAY).deduped).toBe(false)
  })

  it('the scope is the folder: the same key in another folder speaks', () => {
    const a = claimNoticeKey({}, '/r1', 'k', NOW)
    expect(claimNoticeKey(a.entries, '/r2', 'k', NOW).deduped).toBe(false)
  })

  it('another key in the same folder speaks', () => {
    const a = claimNoticeKey({}, '/r', 'k1', NOW)
    expect(claimNoticeKey(a.entries, '/r', 'k2', NOW).deduped).toBe(false)
  })

  it('a release undoes only its own claim', () => {
    const a = claimNoticeKey({}, '/r', 'k', NOW)
    expect(isNoticeDeduped(releaseNoticeKey(a.entries, '/r', 'k', NOW), '/r', 'k', NOW)).toBe(false)
    expect(releaseNoticeKey(a.entries, '/r', 'k', NOW - 1)).toBe(a.entries)
  })

  it('prunes expired entries and survives a corrupt file', () => {
    expect(pruneNoticeKeys({ old: NOW - 8 * DAY, fresh: NOW - DAY }, NOW)).toEqual({
      fresh: NOW - DAY
    })
    expect(parseNoticeKeys('not json')).toEqual({})
    expect(parseNoticeKeys(serializeNoticeKeys({ a: 1, b: 'x' as unknown as number }))).toEqual({
      a: 1
    })
  })
})

describe('notice keys — the file-backed store', () => {
  let dir = ''
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('AC-4: two claims with the same key make one notice, and the window survives a restart', async () => {
    dir = mkdtempSync(join(realTmpdir(), 'harnu-notice-keys-'))
    const file = join(dir, 'notice-keys.json')
    const store = createNoticeKeyStore(file)
    const [a, b] = await Promise.all([store.claim('/r', 'k', NOW), store.claim('/r', 'k', NOW + 1)])
    expect([a.deduped, b.deduped].sort()).toEqual([false, true])
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')).entries)).toHaveLength(1)

    const restarted = createNoticeKeyStore(file)
    expect((await restarted.claim('/r', 'k', NOW + DAY)).deduped).toBe(true)
  })

  it('a released claim does not silence the next try', async () => {
    dir = mkdtempSync(join(realTmpdir(), 'harnu-notice-keys-'))
    const store = createNoticeKeyStore(join(dir, 'notice-keys.json'))
    const first = await store.claim('/r', 'k', NOW)
    await first.release()
    expect((await store.claim('/r', 'k', NOW + 1)).deduped).toBe(false)
  })
})
