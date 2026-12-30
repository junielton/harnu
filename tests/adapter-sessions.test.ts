import { describe, expect, it, vi } from 'vitest'
import type { CapabilityManifest, SessionSummary } from '../src/shared/agent-adapter'
import { ALL_OFF_MANIFEST } from '../src/shared/capability-gates'
import {
  MAX_SESSIONS,
  refreshAdapterSessions,
  refreshAllAdapterSessions,
  refreshProviderSessions,
  sourceProviders,
  startAdapterSessionSource,
  summaryToEntry,
  type AdapterSourceDeps
} from '../src/main/adapter-sessions'
import {
  EMPTY_FLEET_STATE,
  replaceProviderSessions,
  stampProvider,
  type FleetState
} from '../src/main/fleet-model-core'
import type { SessionEntry } from '../src/main/claude-reader'

const ID = '0b8f2c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f'
const SUMMARY: SessionSummary = {
  nativeId: ID,
  cwd: '/w/example-web',
  title: 'Fix',
  branch: 'feat/x',
  modifiedAt: 1000,
  resumable: true
}
const COPILOT: CapabilityManifest = {
  ...ALL_OFF_MANIFEST,
  provider: 'copilot',
  externalSessions: 'all'
}

function deps(over: Partial<AdapterSourceDeps> = {}): AdapterSourceDeps {
  return {
    providers: () => ['copilot'],
    manifest: async () => COPILOT,
    list: async () => ({ sessions: [SUMMARY], cursor: '' }),
    liveNativeIds: () => new Set<string>(),
    apply: vi.fn(),
    ...over
  }
}

describe('summaryToEntry', () => {
  it('maps a summary to a provider-stamped row', () => {
    const row = summaryToEntry('copilot', SUMMARY)
    expect(row).toMatchObject({
      sessionId: ID,
      provider: 'copilot',
      projectPath: '/w/example-web',
      summary: 'Fix',
      gitBranch: 'feat/x',
      fileMtime: 1000,
      resumable: true,
      status: 'idle'
    })
  })
  it('points no Claude-shaped reader at the client transcript (Review Focus 5)', () => {
    const row = summaryToEntry('copilot', SUMMARY)
    expect(row.fullPath).toBe('')
    expect(row.transcriptState).toBe('unknown')
    expect(row.ctxPct).toBeNull()
  })
})

describe('sourceProviders', () => {
  it('skips Claude, which has its own reader; a disabled client is not known at all', () => {
    expect(sourceProviders(['claude'])).toEqual([])
    expect(sourceProviders(['claude', 'copilot'])).toEqual(['copilot'])
  })
})

describe('refreshProviderSessions', () => {
  it('applies the listed rows for the provider', async () => {
    const d = deps()
    await refreshProviderSessions('copilot', d)
    expect(d.apply).toHaveBeenCalledWith('copilot', [summaryToEntry('copilot', SUMMARY)])
  })
  it('lists nothing for a provider without listSessions', async () => {
    const d = deps({ list: undefined })
    await refreshProviderSessions('copilot', d)
    expect(d.apply).not.toHaveBeenCalled()
  })
  it('asks once for up to MAX_SESSIONS, so one refresh reads the store once (review I-2)', async () => {
    const list = vi.fn(async () => ({ sessions: [SUMMARY], cursor: 'more' }))
    const d = deps({ list })
    await refreshProviderSessions('copilot', d)
    expect(list).toHaveBeenCalledTimes(1)
    expect(list.mock.calls[0][1]).toEqual({ limit: MAX_SESSIONS })
  })
  it('keeps only Harnu-launched sessions when externalSessions is none (activeElsewhere off)', async () => {
    const other = { ...SUMMARY, nativeId: 'other' }
    const d = deps({
      manifest: async () => ({ ...COPILOT, externalSessions: 'none' }),
      list: async () => ({ sessions: [SUMMARY, other], cursor: '' }),
      liveNativeIds: () => new Set([ID])
    })
    await refreshProviderSessions('copilot', d)
    expect(d.apply).toHaveBeenCalledWith('copilot', [summaryToEntry('copilot', SUMMARY)])
  })
  it('a listing that throws leaves the rows as they are', async () => {
    const d = deps({
      list: async () => {
        throw new Error('EACCES')
      }
    })
    await refreshProviderSessions('copilot', d)
    expect(d.apply).not.toHaveBeenCalled()
  })
})

describe('when the list must not come from an adapter’s memory (T545 F5)', () => {
  it('a new session and a Rescan ask for a fresh one; the timer does not', async () => {
    const list = vi.fn(async () => ({ sessions: [SUMMARY], cursor: '' }))
    const stop = startAdapterSessionSource(deps({ list }), 5)
    await vi.waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(1))
    expect(list.mock.calls.every((c) => !('fresh' in (c as unknown[])[1]!))).toBe(true)
    stop()
    list.mockClear()
    const stopSlow = startAdapterSessionSource(deps({ list }), 60_000)
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(1))
    await refreshAdapterSessions('copilot', { fresh: true })
    expect(list.mock.calls.at(-1)).toEqual(['copilot', { limit: MAX_SESSIONS, fresh: true }])
    await refreshAllAdapterSessions({ fresh: true })
    expect(list.mock.calls.at(-1)).toEqual(['copilot', { limit: MAX_SESSIONS, fresh: true }])
    stopSlow()
  })

  it('a fresh one asked for during a refresh is not lost', async () => {
    const gates: Array<() => void> = []
    const list = vi.fn(async () => {
      await new Promise<void>((r) => gates.push(r))
      return { sessions: [SUMMARY], cursor: '' }
    })
    const stop = startAdapterSessionSource(deps({ list }), 60_000)
    await vi.waitFor(() => expect(gates).toHaveLength(1))
    const asked = refreshAdapterSessions('copilot', { fresh: true })
    void refreshAdapterSessions('copilot')
    gates[0]()
    await vi.waitFor(() => expect(gates).toHaveLength(2))
    gates[1]()
    await asked
    expect(list.mock.calls.at(-1)).toEqual(['copilot', { limit: MAX_SESSIONS, fresh: true }])
    stop()
  })
})

describe('replaceProviderSessions', () => {
  const claudeRow = stampProvider([
    { ...summaryToEntry('claude', SUMMARY), fullPath: '/r/-w-example-web/x.jsonl' } as SessionEntry
  ])[0]
  const base: FleetState = { ...EMPTY_FLEET_STATE, sessions: [claudeRow], version: 1 }

  it('a refresh of copilot never drops a claude row with the same id or folder', () => {
    const next = replaceProviderSessions(base, 'copilot', [summaryToEntry('copilot', SUMMARY)])
    expect(next.sessions.map((s) => s.provider).sort()).toEqual(['claude', 'copilot'])
    expect(next.version).toBe(2)
  })
  it('replaces every earlier row of that provider', () => {
    const one = replaceProviderSessions(base, 'copilot', [summaryToEntry('copilot', SUMMARY)])
    const two = replaceProviderSessions(one, 'copilot', [])
    expect(two.sessions).toEqual([claudeRow])
  })
  it('returns the same state when nothing changed', () => {
    const one = replaceProviderSessions(base, 'copilot', [summaryToEntry('copilot', SUMMARY)])
    expect(replaceProviderSessions(one, 'copilot', [summaryToEntry('copilot', SUMMARY)])).toBe(one)
  })
})
