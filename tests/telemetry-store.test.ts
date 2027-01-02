import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FleetTelemetry, SessionTelemetry } from '../src/main/statusline-parse'
import { createTelemetryStore, type TelemetryPayload } from '../src/main/telemetry-store'
import type { CompanionPart } from '../src/main/telemetry-compose-core'
import { realTmpdir } from './helpers/tmp'

// AC-P1W6-10: the companion path must never reach settings.json, so these two are spies the whole
// file long. The store imports neither; the spies prove it stays that way.
const settings = vi.hoisted(() => ({
  updateClaudeSettings: vi.fn(),
  stripStatusLine: vi.fn()
}))
vi.mock('../src/main/claude-settings', () => ({
  updateClaudeSettings: settings.updateClaudeSettings,
  claudeSettingsPath: () => '/nonexistent/settings.json'
}))
vi.mock('../src/main/statusline-install', () => ({
  stripStatusLine: settings.stripStatusLine,
  mergeStatusLine: vi.fn(),
  buildWriterScript: vi.fn(),
  isWriterStale: vi.fn()
}))

const SID = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const NOW = 1_790_000_000_000

const sl = (over: Partial<SessionTelemetry> = {}): SessionTelemetry => ({
  sessionId: SID,
  cwd: '/tmp/example-project',
  modelId: 'claude-sl',
  modelName: 'SL',
  costUsd: 9.99,
  linesAdded: 12,
  linesRemoved: 3,
  durationMs: 45_000,
  contextPercent: 88,
  contextWindowSize: 123_456,
  exceeds200k: false,
  effortLevel: 'high',
  thinkingEnabled: true,
  outputStyle: 'default',
  pr: null,
  rateLimits: {
    fiveHour: { usedPercent: 77, resetsAtMs: 1_000 },
    sevenDay: { usedPercent: 66, resetsAtMs: 2_000 }
  },
  updatedAtMs: NOW,
  ...over
})

const reading = (over: Partial<CompanionPart> = {}): CompanionPart => ({
  cwd: '/tmp/hello-cwd',
  cost: { usd: 0.5, atMs: NOW + 10 },
  context: { percent: 19, window: 200_000, tokens: 49_284, atMs: NOW + 10 },
  rateLimits: {
    fiveHour: { usedPercent: 21, resetsAtMs: 5_000 },
    sevenDay: { usedPercent: 54, resetsAtMs: 6_000 },
    atMs: NOW + 10
  },
  ...over
})

let clock = NOW
let captured: { fleet: FleetTelemetry; now: number }[] = []
let sent: TelemetryPayload[] = []
const dirs: string[] = []

function rig(over: { cachePath?: string | null } = {}) {
  const store = createTelemetryStore({
    now: () => clock,
    captureFleet: (fleet, now) => void captured.push({ fleet, now }),
    cachePath: () => over.cachePath ?? null,
    send: (p) => void sent.push(p)
  })
  return store
}

beforeEach(() => {
  vi.useFakeTimers()
  clock = NOW + 1_000
  captured = []
  sent = []
  settings.updateClaudeSettings.mockClear()
  settings.stripStatusLine.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const only = (p: TelemetryPayload, sid = SID): SessionTelemetry | undefined =>
  p.perSession.find((t) => t.sessionId === sid)

describe('telemetry store', () => {
  it('a statusLine blob alone is served untouched (the legacy path is byte-equal)', () => {
    const s = rig()
    const t = sl()
    s.ingestStatusline(t)
    expect(only(s.getTelemetryPayload())).toBe(t)
    expect(s.getTelemetryPayload().fleet.fiveHour).toEqual(t.rateLimits.fiveHour)
  })

  it('history is fed from the companion path (AC-P1W6-7, R14)', () => {
    const s = rig()
    // the statusLine writer is disabled: no blob was ever ingested for this session
    s.ingestCompanion(SID, reading(), true)
    expect(captured.length).toBe(1)
    expect(captured[0]!.fleet.fiveHour).toEqual({ usedPercent: 21, resetsAtMs: 5_000 })
    expect(captured[0]!.fleet.fiveHourAtMs).toBe(NOW + 10)
    expect(captured[0]!.now).toBe(clock)
    expect(only(s.getTelemetryPayload())?.costUsd).toBe(0.5)
  })

  it('a statusLine blob is a commit too: history is fed whichever source wrote', () => {
    const s = rig()
    s.ingestStatusline(sl())
    expect(captured.length).toBe(1)
  })

  it('lease loss returns every group (AC-P1W6-9)', () => {
    const s = rig()
    const blob = sl()
    s.ingestStatusline(blob)
    s.ingestCompanion(SID, reading(), true)
    expect(only(s.getTelemetryPayload())?.costUsd).toBe(0.5)
    s.dropCompanion(SID)
    expect(only(s.getTelemetryPayload())).toEqual(blob)
    expect(s.getTelemetryPayload().fleet.fiveHour).toEqual(blob.rateLimits.fiveHour)
    // and the statusLine's next blob is written as itself
    const next = sl({ costUsd: 10.5, updatedAtMs: NOW + 99 })
    s.ingestStatusline(next)
    expect(only(s.getTelemetryPayload())).toEqual(next)
  })

  it('a session that only the companion knew disappears on lease loss', () => {
    const s = rig()
    s.ingestCompanion(SID, reading(), true)
    s.dropCompanion(SID)
    expect(only(s.getTelemetryPayload())).toBeUndefined()
  })

  it('kill switch mid-session (AC-P1W6-26, telemetry half)', () => {
    const s = rig()
    s.ingestStatusline(sl())
    s.ingestStatusline(sl({ sessionId: OTHER, costUsd: 3 }))
    s.ingestCompanion(SID, reading(), true)
    s.ingestCompanion(OTHER, reading(), true)
    // the arbiter now answers legacy for everything: the next reading arrives not owned
    s.ingestCompanion(SID, reading({ cost: { usd: 99, atMs: NOW + 50 } }), false)
    s.ingestCompanion(OTHER, reading(), false)
    const statuslineOnly = rig()
    statuslineOnly.ingestStatusline(sl())
    statuslineOnly.ingestStatusline(sl({ sessionId: OTHER, costUsd: 3 }))
    expect(s.getTelemetryPayload()).toEqual(statuslineOnly.getTelemetryPayload())
    expect(s.companionSids()).toEqual([])
  })

  it('shadow never writes: a reading that is not owned leaves the payload as it was', () => {
    const s = rig()
    s.ingestStatusline(sl())
    const before = JSON.stringify(s.getTelemetryPayload())
    s.ingestCompanion(SID, reading(), false)
    expect(JSON.stringify(s.getTelemetryPayload())).toBe(before)
  })

  it('a later statusLine blob does not re-stamp a companion window (lesson framework/005)', () => {
    const s = rig()
    s.ingestStatusline(sl())
    s.ingestCompanion(SID, reading(), true)
    clock += 600_000
    s.ingestStatusline(sl({ linesAdded: 99, updatedAtMs: clock }))
    const f = s.getTelemetryPayload().fleet
    expect(f.fiveHourAtMs).toBe(NOW + 10)
    expect(only(s.getTelemetryPayload())?.linesAdded).toBe(99)
    expect(only(s.getTelemetryPayload())?.costUsd).toBe(0.5)
  })

  it('last context tokens (AC-P1W6-28)', () => {
    const s = rig()
    expect(s.lastContextTokens(SID)).toBeNull()
    s.ingestCompanion(SID, reading(), true)
    expect(s.lastContextTokens(SID)).toBe(49_284)
    // a later reading without tokens (and without a context group at all)
    s.ingestCompanion(SID, { cwd: null, cost: { usd: 0.6, atMs: NOW + 20 } }, true)
    expect(s.lastContextTokens(SID)).toBe(49_284)
    expect(s.lastContextTokens('unknown-sid')).toBeNull()
    s.dropCompanion(SID)
    expect(s.lastContextTokens(SID)).toBeNull()
  })

  it('the companion path never touches settings.json (AC-P1W6-10)', () => {
    const s = rig()
    s.ingestCompanion(SID, reading(), true)
    s.ingestCompanion(SID, reading(), false)
    s.dropCompanion(SID)
    s.ingestCompanion(OTHER, reading(), true)
    s.dropCompanion(OTHER)
    expect(settings.updateClaudeSettings).not.toHaveBeenCalled()
    expect(settings.stripStatusLine).not.toHaveBeenCalled()
  })

  it('emits one debounced payload per burst', () => {
    const s = rig()
    s.ingestStatusline(sl())
    s.ingestCompanion(SID, reading(), true)
    s.ingestCompanion(SID, reading({ cost: { usd: 0.7, atMs: NOW + 30 } }), true)
    expect(sent.length).toBe(0)
    vi.advanceTimersByTime(200)
    expect(sent.length).toBe(1)
    expect(only(sent[0]!)?.costUsd).toBe(0.7)
  })

  it('persists the composed map and restores it, TTL-filtered', async () => {
    const dir = mkdtempSync(join(realTmpdir(), 'harnu-ts-'))
    dirs.push(dir)
    const path = join(dir, 'telemetry-cache.json')
    const a = rig({ cachePath: path })
    a.ingestStatusline(sl())
    a.ingestCompanion(SID, reading(), true)
    a.ingestStatusline(sl({ sessionId: OTHER, updatedAtMs: NOW - 25 * 3_600_000 }))
    vi.advanceTimersByTime(1_500) // the debounce fired: an async write is now in flight
    vi.useRealTimers()
    // complete and parseable, not merely present: the write truncates before it fills
    await vi.waitFor(() => expect(JSON.parse(readFileSync(path, 'utf8'))).toHaveLength(2), {
      timeout: 3_000
    })
    const b = rig({ cachePath: path })
    await b.hydrate().then(() => {
      const p = b.getTelemetryPayload()
      expect(only(p)?.costUsd).toBe(0.5) // the composed value, not the blob's
      expect(only(p, OTHER)).toBeUndefined() // older than the TTL
      // a restored entry is the last known statusLine-side record: a lease loss falls back to it
      b.dropCompanion(SID)
      expect(only(b.getTelemetryPayload())?.costUsd).toBe(0.5)
    })
  })

  describe('last-known records (BUG-196 AC-1)', () => {
    const DAY = 24 * 3_600_000

    it('serves an expired record under lastKnown, never in perSession', () => {
      const s = rig()
      s.ingestStatusline(sl({ updatedAtMs: clock - 25 * 3_600_000 }))
      s.ingestStatusline(sl({ sessionId: OTHER, updatedAtMs: clock - 1_000 }))
      const p = s.getTelemetryPayload()
      expect(only(p)).toBeUndefined()
      expect(p.lastKnown.map((t) => t.sessionId)).toEqual([SID])
      expect(only(p, OTHER)?.sessionId).toBe(OTHER)
      expect(p.lastKnown.some((t) => t.sessionId === OTHER)).toBe(false)
    })

    it('an expired record never counts toward the fleet aggregate', () => {
      const s = rig()
      s.ingestStatusline(sl({ updatedAtMs: clock - 25 * 3_600_000 }))
      expect(s.getTelemetryPayload().fleet.sessionCount).toBe(0)
      expect(s.getTelemetryPayload().fleet.totalCostUsd).toBe(0)
    })

    it('a record that ages past the TTL while the app runs moves to lastKnown', () => {
      const s = rig()
      s.ingestStatusline(sl({ updatedAtMs: clock }))
      expect(only(s.getTelemetryPayload())).toBeDefined()
      clock += 25 * 3_600_000
      const p = s.getTelemetryPayload()
      expect(only(p)).toBeUndefined()
      expect(p.lastKnown.map((t) => t.sessionId)).toEqual([SID])
    })

    it('a fresh blob supersedes the expired record', () => {
      const s = rig()
      s.ingestStatusline(sl({ updatedAtMs: clock - 25 * 3_600_000, costUsd: 1 }))
      s.ingestStatusline(sl({ updatedAtMs: clock, costUsd: 2 }))
      const p = s.getTelemetryPayload()
      expect(only(p)?.costUsd).toBe(2)
      expect(p.lastKnown).toEqual([])
    })

    it('hydrate keeps an expired record as last-known and still drops one past the retention', async () => {
      const dir = mkdtempSync(join(realTmpdir(), 'harnu-ts-'))
      dirs.push(dir)
      const path = join(dir, 'telemetry-cache.json')
      writeFileSync(
        path,
        JSON.stringify([
          sl({ updatedAtMs: clock - 3 * DAY }),
          sl({ sessionId: OTHER, updatedAtMs: clock - 400 * DAY })
        ])
      )
      const s = rig({ cachePath: path })
      await s.hydrate()
      const p = s.getTelemetryPayload()
      expect(only(p)).toBeUndefined() // not served as live
      expect(p.lastKnown.map((t) => t.sessionId)).toEqual([SID])
    })

    it('persists expired records so a restart still knows them', () => {
      const dir = mkdtempSync(join(realTmpdir(), 'harnu-ts-'))
      dirs.push(dir)
      const path = join(dir, 'telemetry-cache.json')
      const s = rig({ cachePath: path })
      s.ingestStatusline(sl({ updatedAtMs: clock - 3 * DAY }))
      s.flushSync()
      expect(JSON.parse(readFileSync(path, 'utf8'))[0].sessionId).toBe(SID)
    })
  })

  it('flushSync writes the cache for the next launch', () => {
    const dir = mkdtempSync(join(realTmpdir(), 'harnu-ts-'))
    dirs.push(dir)
    const path = join(dir, 'telemetry-cache.json')
    const s = rig({ cachePath: path })
    s.ingestStatusline(sl())
    s.flushSync()
    expect(JSON.parse(readFileSync(path, 'utf8'))[0].sessionId).toBe(SID)
  })

  it('notifies statusLine listeners with the raw blob, for the parity ledger', () => {
    const s = rig()
    const seen: SessionTelemetry[] = []
    const off = s.onStatusline((t) => void seen.push(t))
    const t = sl()
    s.ingestStatusline(t)
    off()
    s.ingestStatusline(sl({ costUsd: 1 }))
    expect(seen).toEqual([t])
  })
})

describe('a client that reports through its adapter (T545 F5)', () => {
  const ROW = 'synthetic-1'
  const head = { ref: { harnuSessionId: ROW, nativeId: 'thr-1' }, at: NOW }
  type Store = ReturnType<typeof rig>
  const start = (s: Store, key = ROW): void =>
    s.ingestAdapter(key, { ...head, type: 'session.started', provider: 'codex', cwd: '/w' })
  const tokens = (s: Store, sessionTokens: number, key = ROW): void =>
    s.ingestAdapter(key, { ...head, type: 'telemetry.updated', telemetry: { sessionTokens } })
  const state = (
    s: Store,
    next: 'working' | 'needs-input' | 'idle' | 'failed' | 'unknown',
    key = ROW
  ): void => s.ingestAdapter(key, { ...head, type: 'state.changed', state: next })
  const turnTokens = (s: Store, key = ROW): number | null | undefined =>
    only(s.getTelemetryPayload(), key)?.turnTokens

  it('serves the context under the row’s key, and names no folder', () => {
    const s = rig()
    s.ingestAdapter(ROW, {
      ...head,
      type: 'telemetry.updated',
      telemetry: { sessionTokens: 10, contextWindowSize: 200_000, contextPercent: 24.6 }
    })
    expect(only(s.getTelemetryPayload(), ROW)).toMatchObject({
      sessionId: ROW,
      // A folder would let another client's new session in it borrow this record.
      cwd: null,
      contextPercent: 25,
      contextWindowSize: 200_000,
      costUsd: null,
      updatedAtMs: clock
    })
  })

  it('a reading keeps what an earlier one said', () => {
    const s = rig()
    s.ingestAdapter(ROW, {
      ...head,
      type: 'telemetry.updated',
      telemetry: { contextWindowSize: 200_000, contextPercent: 30 }
    })
    tokens(s, 10)
    expect(only(s.getTelemetryPayload(), ROW)).toMatchObject({ contextPercent: 30 })
  })

  it('the tokens of a turn are the total now less the total when it started', () => {
    const s = rig()
    start(s)
    tokens(s, 0)
    expect(turnTokens(s)).toBeNull()
    state(s, 'working')
    expect(turnTokens(s)).toBe(0)
    tokens(s, 1_000)
    tokens(s, 3_500)
    expect(turnTokens(s)).toBe(3_500)
    state(s, 'idle')
    expect(turnTokens(s)).toBe(3_500) // the last turn's, until the next one starts

    state(s, 'working')
    expect(turnTokens(s)).toBe(0)
    tokens(s, 4_000)
    expect(turnTokens(s)).toBe(500)
  })

  it('waiting for the operator does not start another turn', () => {
    const s = rig()
    start(s)
    tokens(s, 100)
    state(s, 'working')
    tokens(s, 300)
    state(s, 'needs-input')
    state(s, 'working')
    tokens(s, 350)
    expect(turnTokens(s)).toBe(250)
  })

  it.each(['failed', 'unknown'] as const)('a turn also ends when it is %s', (end) => {
    const s = rig()
    start(s)
    tokens(s, 100)
    state(s, 'working')
    tokens(s, 300)
    state(s, end)
    state(s, 'working')
    tokens(s, 340)
    expect(turnTokens(s)).toBe(40)
  })

  it('after a resume the count so far is where the next turn starts, not its tokens', () => {
    const s = rig()
    start(s)
    tokens(s, 90_000)
    expect(turnTokens(s)).toBeNull()
    state(s, 'working')
    tokens(s, 90_200)
    expect(turnTokens(s)).toBe(200)
  })

  it('a session that starts again forgets the numbers of the last run', () => {
    const s = rig()
    start(s)
    tokens(s, 0)
    state(s, 'working')
    tokens(s, 900)
    start(s)
    expect(only(s.getTelemetryPayload(), ROW)).toBeUndefined()
    tokens(s, 900) // Codex's count so far, after a resume
    expect(turnTokens(s)).toBeNull()
  })

  it('a turn whose start the client missed has no number, until it says it knows', () => {
    const s = rig()
    const knows = (turnTokensKnown: boolean): void =>
      s.ingestAdapter(ROW, { ...head, type: 'telemetry.updated', telemetry: { turnTokensKnown } })
    start(s)
    tokens(s, 0)
    state(s, 'working')
    tokens(s, 500)
    knows(false)
    expect(turnTokens(s)).toBeNull()
    knows(true)
    expect(turnTokens(s)).toBe(500)
    knows(false)
    state(s, 'idle')
    expect(turnTokens(s)).toBeNull()
    state(s, 'working')
    tokens(s, 620)
    expect(turnTokens(s)).toBe(120)
  })

  it('a turn whose start was never counted has no number', () => {
    const s = rig()
    start(s)
    state(s, 'working')
    tokens(s, 90_200)
    expect(turnTokens(s)).toBeNull()
  })

  it('never reaches the fleet figure, the history or the cache on disk', () => {
    const dir = mkdtempSync(join(realTmpdir(), 'harnu-ts-'))
    dirs.push(dir)
    const path = join(dir, 'telemetry-cache.json')
    const s = rig({ cachePath: path })
    s.ingestStatusline(sl())
    const before = s.getTelemetryPayload().fleet
    captured = []
    s.ingestAdapter(ROW, {
      ...head,
      type: 'telemetry.updated',
      telemetry: {
        sessionTokens: 5,
        costUsd: 7,
        costScope: 'session',
        rateLimits: { fiveHour: { usedPercent: 99, resetsAtMs: NOW + 9 } }
      }
    })
    expect(s.getTelemetryPayload().fleet).toEqual(before)
    expect(only(s.getTelemetryPayload(), ROW)!.rateLimits).toEqual({
      fiveHour: null,
      sevenDay: null
    })
    expect(captured).toEqual([])
    s.flushSync()
    expect(JSON.parse(readFileSync(path, 'utf8'))).toHaveLength(1)
  })

  it('two sessions keep their own counts', () => {
    const s = rig()
    for (const key of ['a', 'b']) {
      start(s, key)
      tokens(s, 0, key)
      state(s, 'working', key)
    }
    tokens(s, 10, 'a')
    tokens(s, 70, 'b')
    expect([turnTokens(s, 'a'), turnTokens(s, 'b')]).toEqual([10, 70])
  })

  it('is pushed, and goes with its session', () => {
    const s = rig()
    start(s)
    tokens(s, 5)
    vi.advanceTimersByTime(200)
    expect(sent).toHaveLength(1)
    s.ingestAdapter(ROW, { ...head, type: 'session.ended', reason: 'closed' } as never)
    expect(only(s.getTelemetryPayload(), ROW)).toBeUndefined()
    vi.advanceTimersByTime(200)
    expect(only(sent.at(-1)!, ROW)).toBeUndefined()
  })
})
