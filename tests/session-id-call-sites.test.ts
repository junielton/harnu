/**
 * T545 Track B4 — characterization of every main-process session-id check.
 *
 * Before B4, eight separate regex definitions gated a session id in the main process. This file pins
 * what each call site accepts and rejects, so moving them onto one parser cannot change a single
 * answer. The legacy regexes are frozen here verbatim as oracles: each site's accept/reject set is
 * the oracle's, over a curated corpus and a seeded random one.
 *
 * Three predicates exist, and every site uses exactly one of them:
 * - strict: a bare UUID, any letter case (`/i`), fully anchored;
 * - UUID or synthetic: the same, optionally prefixed by `synthetic-` (also any case, from the `/i`);
 * - loose companion sid: 8..64 characters of hex digits and dashes, either case.
 * A provider-qualified id (`claude:<uuid>`) is rejected by all three, exactly as before.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { matchTmpImagePath } from '../src/main/claude-tmp-images-core'
import { findTmpImageDirs } from '../src/main/claude-tmp-images'
import { resolveImagePath, listImages } from '../src/main/image-cache'
import { mintScopedBearer, verifyScopedBearer } from '../src/main/mcp/scope'
import { restorePane } from '../src/main/browser/restore-plan'
import {
  isBareCompanionSid,
  isBareSessionUuid,
  isBareSessionUuidOrSynthetic,
  parseSessionId
} from '../src/shared/session-id'

// ---- The frozen oracles (verbatim copies of the pre-B4 definitions) ----------------------

/** `SESSION_UUID_RE` (tool-handlers.ts, pty.ts), `SESSION_UUID` (scope.ts), `REAL_SESSION_ID`
 * (handoff.ts), `UUID` (external-binding.ts), `UUID_RE` (claude-tmp-images-core.ts). */
const LEGACY_STRICT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** `SESSION_ID` (browser/restore-plan.ts). */
const LEGACY_WITH_SYNTHETIC = /^(synthetic-)?[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
/** `COMPANION_SID_RE` (companion/review-selection-ipc.ts). */
const LEGACY_COMPANION_SID = /^[0-9a-fA-F-]{8,64}$/

// ---- The corpus -------------------------------------------------------------------------

const U = '40b13c23-ac97-41a7-9c4e-7f6a30a9cff5'
const UPPER = U.toUpperCase()
const MIXED = '40B13c23-Ac97-41A7-9c4E-7f6a30A9cff5'

/** Each entry: the input and what each predicate answers today. */
const TABLE: ReadonlyArray<{ id: string; strict: boolean; synthetic: boolean; loose: boolean }> = [
  { id: U, strict: true, synthetic: true, loose: true },
  { id: UPPER, strict: true, synthetic: true, loose: true },
  { id: MIXED, strict: true, synthetic: true, loose: true },
  { id: '00000000-0000-0000-0000-000000000000', strict: true, synthetic: true, loose: true },
  { id: 'ffffffff-ffff-ffff-ffff-ffffffffffff', strict: true, synthetic: true, loose: true },
  { id: `synthetic-${U}`, strict: false, synthetic: true, loose: false },
  { id: `SYNTHETIC-${U}`, strict: false, synthetic: true, loose: false },
  { id: `Synthetic-${UPPER}`, strict: false, synthetic: true, loose: false },
  { id: 'synthetic-abc', strict: false, synthetic: false, loose: false },
  { id: `synthetic-synthetic-${U}`, strict: false, synthetic: false, loose: false },
  { id: `claude:${U}`, strict: false, synthetic: false, loose: false },
  { id: `copilot:${U}`, strict: false, synthetic: false, loose: false },
  { id: `claude:synthetic-${U}`, strict: false, synthetic: false, loose: false },
  { id: 'claude:deadbeef', strict: false, synthetic: false, loose: false },
  { id: '', strict: false, synthetic: false, loose: false },
  { id: ' ', strict: false, synthetic: false, loose: false },
  { id: `${U} `, strict: false, synthetic: false, loose: false },
  { id: ` ${U}`, strict: false, synthetic: false, loose: false },
  { id: `${U}\n`, strict: false, synthetic: false, loose: false },
  { id: `{${U}}`, strict: false, synthetic: false, loose: false },
  { id: U.replace(/-/g, ''), strict: false, synthetic: false, loose: true },
  { id: U.slice(0, -1), strict: false, synthetic: false, loose: true },
  { id: `${U}0`, strict: false, synthetic: false, loose: true },
  { id: U.replace('4', 'g'), strict: false, synthetic: false, loose: false },
  { id: U.replace('-', '_'), strict: false, synthetic: false, loose: false },
  { id: '40b13c23ac97-41a7-9c4e-7f6a30a9cff5-', strict: false, synthetic: false, loose: true },
  { id: 'deadbeef', strict: false, synthetic: false, loose: true },
  { id: 'DEADBEEF', strict: false, synthetic: false, loose: true },
  { id: 'deadbee', strict: false, synthetic: false, loose: false },
  { id: '--------', strict: false, synthetic: false, loose: true },
  { id: 'a'.repeat(64), strict: false, synthetic: false, loose: true },
  { id: 'a'.repeat(65), strict: false, synthetic: false, loose: false },
  { id: `${U.slice(0, 35)}а`, strict: false, synthetic: false, loose: false },
  { id: '../../etc/passwd', strict: false, synthetic: false, loose: false },
  { id: 'abc', strict: false, synthetic: false, loose: false }
]

/**
 * Non-string values. `RegExp.prototype.test` converts its argument to a string, so the sites that test
 * without a `typeof` guard accept a value whose string form is a UUID. The new predicates keep that.
 */
const COERCED: ReadonlyArray<{ label: string; value: unknown }> = [
  { label: 'undefined', value: undefined },
  { label: 'null', value: null },
  { label: 'a number', value: 12345678 },
  { label: 'an array holding a uuid', value: [U] },
  { label: 'an object whose toString is a uuid', value: { toString: () => U } },
  { label: 'an array holding a synthetic id', value: [`synthetic-${U}`] },
  { label: 'an array holding a hex sid', value: ['deadbeef'] }
]

/** A seeded generator, so a failure reproduces. */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

/** Random strings biased toward near-misses: hex, dashes, the synthetic prefix, colons, case flips. */
function randomCorpus(n: number): string[] {
  const r = rng(0x545b4)
  const alphabet = '0123456789abcdefABCDEF-----:gGxz _\n'
  const out: string[] = []
  for (let i = 0; i < n; i++) {
    const pick = r()
    let s: string
    if (pick < 0.35) {
      // Mutate a real UUID at one position.
      const base = r() < 0.5 ? U : UPPER
      const at = Math.floor(r() * (base.length + 1))
      const c = alphabet[Math.floor(r() * alphabet.length)]
      const op = r()
      s =
        op < 0.33
          ? base.slice(0, at) + c + base.slice(at + 1)
          : op < 0.66
            ? base.slice(0, at) + c + base.slice(at)
            : base.slice(0, at) + base.slice(at + 1)
    } else {
      const len = Math.floor(r() * 70)
      s = ''
      for (let j = 0; j < len; j++) s += alphabet[Math.floor(r() * alphabet.length)]
    }
    const prefix = r()
    if (prefix < 0.1) s = `synthetic-${s}`
    else if (prefix < 0.15) s = `SYNTHETIC-${s}`
    else if (prefix < 0.25) s = `claude:${s}`
    out.push(s)
  }
  return out
}

// ---- The oracles answer the table (proves the frozen copies are what the table claims) -----

describe('the frozen pre-B4 oracles', () => {
  it.each(TABLE)('strict / with-synthetic / loose on %j', (row) => {
    expect(LEGACY_STRICT.test(row.id)).toBe(row.strict)
    expect(LEGACY_WITH_SYNTHETIC.test(row.id)).toBe(row.synthetic)
    expect(LEGACY_COMPANION_SID.test(row.id)).toBe(row.loose)
  })
})

// ---- The real call sites, through their public entry points --------------------------------

describe('claude-tmp-images-core: matchTmpImagePath (strict)', () => {
  const ROOT = '/tmp/claude-1000'
  it.each(
    TABLE.filter(
      (r) => !r.id.includes('/') && !r.id.includes('\n') && r.id.trim() === r.id && r.id !== ''
    )
  )('the uuid segment %j', (row) => {
    const m = matchTmpImagePath(`${ROOT}/slug/${row.id}/images/1.png`, ROOT)
    expect(m !== null).toBe(row.strict)
  })
})

describe('image-cache: resolveImagePath (strict, typeof-guarded)', () => {
  it.each(TABLE)('%j', (row) => {
    expect(resolveImagePath('/home/u', row.id, '1.png') !== null).toBe(row.strict)
  })
  it.each(COERCED)('rejects $label (guarded by typeof)', ({ value }) => {
    expect(resolveImagePath('/home/u', value as string, '1.png')).toBeNull()
  })
})

describe('claude-tmp-images: findTmpImageDirs and image-cache: listImages (strict, unguarded)', () => {
  // A root that does not exist, so an accepted string id finds nothing and both return []. The gate is
  // observable through a non-string: `RegExp.test` stringifies, so a value whose string form is a UUID
  // passes the gate and then fails in `path.join` (listImages) — today's behaviour, pinned.
  it.each(TABLE)('resolves [] for the string %j', async (row) => {
    await expect(findTmpImageDirs('/nonexistent-harnu-b4', row.id)).resolves.toEqual([])
    await expect(listImages('/nonexistent-harnu-b4', row.id, null)).resolves.toEqual([])
  })
  it.each(COERCED)(
    '$label: passes the gate only when its string form is a UUID',
    async ({ value }) => {
      const passes = LEGACY_STRICT.test(String(value))
      await expect(findTmpImageDirs('/nonexistent-harnu-b4', value as string)).resolves.toEqual([])
      const listed = listImages('/nonexistent-harnu-b4', value as string, null)
      if (passes) await expect(listed).rejects.toThrow(TypeError)
      else await expect(listed).resolves.toEqual([])
    }
  )
})

describe('mcp/scope: verifyScopedBearer (strict on the credential session id)', () => {
  const secret = 'b4-secret'
  it.each(TABLE)('%j', (row) => {
    const bearer = mintScopedBearer(secret, {
      role: 'worker',
      sessionId: row.id,
      folder: '/work/example-web',
      missionId: 'mnt-0a1b2c3d',
      stepId: 'stp-1'
    })
    const scope = verifyScopedBearer(secret, bearer)
    // An empty id fails the earlier "present" check; every other row is the strict predicate's answer.
    expect(scope !== null).toBe(row.strict)
  })
})

describe('browser/restore-plan: the pane owner (UUID, synthetic or an address, typeof-guarded)', () => {
  const restore = (owner: unknown) =>
    restorePane(
      {
        id: 'bp-1a2b3c4d',
        type: 'browser',
        worktreePath: '/work/example-web',
        payload: { url: 'http://localhost:3000', ownerSessionId: owner }
      },
      1
    )!.rec.ownerSessionId
  // T545 F5 (review of #759): since then a session of another client owns its pane by its address.
  const ADDRESSES = new Set([`copilot:${U}`])
  it.each(TABLE)('%j', (row) => {
    expect(restore(row.id)).toBe(row.synthetic || ADDRESSES.has(row.id) ? row.id : null)
  })
  it.each(COERCED)('drops $label', ({ value }) => {
    expect(restore(value)).toBeNull()
  })
})

// ---- The parser's predicates answer exactly what the oracles answered ---------------------

describe('each predicate equals its frozen oracle', () => {
  const corpus = [...TABLE.map((r) => r.id), ...randomCorpus(5000)]
  const pairs = [
    ['isBareSessionUuid', isBareSessionUuid, LEGACY_STRICT],
    ['isBareSessionUuidOrSynthetic', isBareSessionUuidOrSynthetic, LEGACY_WITH_SYNTHETIC],
    ['isBareCompanionSid', isBareCompanionSid, LEGACY_COMPANION_SID]
  ] as const
  it.each(pairs)('%s on the curated and random corpus', (_name, predicate, oracle) => {
    const diffs = corpus.filter((id) => predicate(id) !== oracle.test(id))
    expect(diffs).toEqual([])
  })
  it.each(pairs)('%s on the curated table', (name, predicate) => {
    const key =
      name === 'isBareSessionUuid'
        ? 'strict'
        : name === 'isBareCompanionSid'
          ? 'loose'
          : 'synthetic'
    for (const row of TABLE) expect(predicate(row.id), row.id).toBe(row[key])
  })
  it.each(pairs)('%s converts a non-string as RegExp.test did', (_name, predicate, oracle) => {
    for (const { value } of COERCED) expect(predicate(value)).toBe(oracle.test(value as string))
    expect(() => oracle.test(Symbol('x') as unknown as string)).toThrow(TypeError)
    expect(() => predicate(Symbol('x'))).toThrow(TypeError)
  })
})

describe('parseSessionId', () => {
  it('reads a bare UUID as claude', () => {
    expect(parseSessionId(U)).toEqual({
      provider: 'claude',
      nativeId: U,
      qualified: false,
      shape: 'uuid'
    })
  })
  it('reads a synthetic row id as a bare claude id', () => {
    expect(parseSessionId(`synthetic-${U}`)).toEqual({
      provider: 'claude',
      nativeId: `synthetic-${U}`,
      qualified: false,
      shape: 'synthetic'
    })
  })
  it('understands the qualified form', () => {
    expect(parseSessionId(`claude:${U}`)).toEqual({
      provider: 'claude',
      nativeId: U,
      qualified: true,
      shape: 'uuid'
    })
    expect(parseSessionId(`copilot:${UPPER}`)).toEqual({
      provider: 'copilot',
      nativeId: UPPER,
      qualified: true,
      shape: 'uuid'
    })
    expect(parseSessionId('opencode:ses_abc')).toEqual({
      provider: 'opencode',
      nativeId: 'ses_abc',
      qualified: true,
      shape: 'other'
    })
  })
  it('splits at the first colon', () => {
    expect(parseSessionId('a:b:c')).toMatchObject({
      provider: 'a',
      nativeId: 'b:c',
      qualified: true
    })
  })
  it.each(['', ':x', 'claude:', 'Claude:x', '1abc:x', 'a b:x'])('returns null for %j', (raw) => {
    expect(parseSessionId(raw)).toBeNull()
  })
  it('keeps any other bare text as an "other" claude id', () => {
    expect(parseSessionId('deadbeef')).toEqual({
      provider: 'claude',
      nativeId: 'deadbeef',
      qualified: false,
      shape: 'other'
    })
  })
})

// ---- One home: no session-id regex is defined in the main process any more -----------------

describe('the main process has no session-id regex of its own', () => {
  const SITES = [
    'src/main/mcp/tool-handlers.ts',
    'src/main/mcp/scope.ts',
    'src/main/missions/handoff.ts',
    'src/main/pty.ts',
    'src/main/companion/external-binding.ts',
    'src/main/browser/restore-plan.ts',
    'src/main/companion/review-selection-ipc.ts',
    'src/main/claude-tmp-images-core.ts',
    'src/main/claude-tmp-images.ts',
    'src/main/image-cache.ts'
  ]
  const src = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
  it.each(SITES)('%s calls the shared parser', (path) => {
    const text = src(path)
    expect(text).not.toContain('[0-9a-f]{8}')
    expect(text).not.toContain('[0-9a-fA-F-]{8,64}')
    expect(text).toMatch(/from '(\.\.\/)+shared\/session-id'/)
  })
})
