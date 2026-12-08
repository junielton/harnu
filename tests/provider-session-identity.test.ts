/**
 * T545 C3 (spec §5.5, ADR-0028 §2): a session record carries its provider, the fleet is partitioned by
 * provider plus slug, the transcript locator answers through the fleet index, and the MCP edge reads a
 * `provider:nativeId` id. A bare id keeps meaning `claude:` everywhere.
 */
import { describe, expect, it } from 'vitest'
import type { SessionEntry } from '../src/main/claude-reader'
import {
  EMPTY_FLEET_STATE,
  canonicalIdOf,
  fleetKeyOf,
  membershipSignature,
  mergeSlugSessions,
  providerOf,
  qualifiedIdOf,
  replaceAllSessions,
  stampProvider,
  transcriptPathIndex,
  type FleetSessionEntry
} from '../src/main/fleet-model-core'
import { canonicalizeSessionIdArgs } from '../src/main/mcp/session-id-args'
import { buildFleetSnapshot } from '../src/main/mcp/fleet-snapshot'
import { createTranscriptLocator } from '../src/main/transcript-locator'
import {
  canonicalSessionId,
  isProviderSessionId,
  qualifiedSessionId
} from '../src/shared/session-id'

const U = '40b13c23-ac97-41a7-9c4e-7f6a30a9cff5'
const V = 'e0e0e0e0-0000-4000-8000-000000000001'
const ROOT = '/home/user/.claude/projects'

function row(overrides: Partial<SessionEntry> = {}): SessionEntry {
  return {
    sessionId: U,
    fullPath: `${ROOT}/-home-user-proj/${U}.jsonl`,
    fileMtime: 0,
    firstPrompt: '',
    summary: '',
    messageCount: 0,
    created: '',
    modified: '',
    gitBranch: '',
    projectPath: '/home/user/proj',
    isSidechain: false,
    status: 'idle',
    agents: [],
    resumable: true,
    bridged: false,
    transcriptState: 'unknown',
    awaySummary: '',
    stagnation: { stagnant: false, calls: 0, distinct: 0, topTarget: '', topCount: 0 },
    whatsHappening: '',
    ctxPct: null,
    teamName: '',
    agentName: '',
    ...overrides
  }
}

describe('the session-id parser, widened', () => {
  it('qualifies a bare id as claude and keeps a qualified one', () => {
    expect(qualifiedSessionId(U)).toBe(`claude:${U}`)
    expect(qualifiedSessionId(`claude:${U}`)).toBe(`claude:${U}`)
    expect(qualifiedSessionId('opencode:ses_abc')).toBe('opencode:ses_abc')
    expect(qualifiedSessionId('')).toBeNull()
  })

  it('stores a Claude id bare and any other provider qualified', () => {
    expect(canonicalSessionId(`claude:${U}`)).toBe(U)
    expect(canonicalSessionId(U)).toBe(U)
    expect(canonicalSessionId(`copilot:${U}`)).toBe(`copilot:${U}`)
    // What cannot be parsed comes back as it is, for the caller's own validation to answer.
    expect(canonicalSessionId('Bad:x')).toBe('Bad:x')
    expect(canonicalSessionId('')).toBe('')
  })

  it("accepts a caller's own id in any provider's form, never a synthetic one", () => {
    for (const ok of [U, U.toUpperCase(), `claude:${U}`, `copilot:${U}`, 'opencode:ses_abc']) {
      expect(isProviderSessionId(ok), ok).toBe(true)
    }
    for (const bad of [
      '',
      'operator',
      `synthetic-${U}`,
      `claude:synthetic-${U}`,
      `copilot:synthetic-${U}`,
      'claude:deadbeef',
      'copilot:',
      'copilot:a b',
      'copilot:../x',
      'Copilot:abc',
      `copilot:${'a'.repeat(129)}`
    ]) {
      expect(isProviderSessionId(bad), bad).toBe(false)
    }
  })
})

describe('a caller id names a provider Harnu knows', () => {
  it('refuses an unknown provider when the known set is given', () => {
    const known = ['claude']
    for (const ok of [U, `claude:${U}`]) expect(isProviderSessionId(ok, known), ok).toBe(true)
    for (const bad of [`claud:${U}`, `copilot:${U}`, 'opencode:ses_abc']) {
      expect(isProviderSessionId(bad, known), bad).toBe(false)
    }
  })
})

describe('the MCP edge reads a qualified Claude id as the bare one', () => {
  it('rewrites every session-id argument, and leaves everything else alone', () => {
    const args = {
      folder: '/repo',
      sessionId: `claude:${U}`,
      ownerSessionId: `claude:${V}`,
      sessionIds: [`claude:${U}`, V, `copilot:${V}`, 7],
      link: { kind: 'session', ref: `claude:${U}` },
      links: [
        { kind: 'session', ref: `claude:${V}` },
        { kind: 'url', ref: 'claude:not-a-session' }
      ]
    }
    expect(canonicalizeSessionIdArgs(args)).toEqual({
      folder: '/repo',
      sessionId: U,
      ownerSessionId: V,
      sessionIds: [U, V, `copilot:${V}`, 7],
      link: { kind: 'session', ref: U },
      links: [
        { kind: 'session', ref: V },
        { kind: 'url', ref: 'claude:not-a-session' }
      ]
    })
    // The caller's object is not mutated.
    expect(args.sessionId).toBe(`claude:${U}`)
  })

  it("rewrites a session link inside mission_create's steps[].links, so the builder is still found", () => {
    const args = {
      sessionId: `claude:${U}`,
      steps: [
        {
          title: 'Add the exporter',
          links: [
            { kind: 'session', ref: `claude:${V}` },
            { kind: 'pr', ref: '12' }
          ]
        },
        { title: 'Ship it' },
        'not-a-step'
      ]
    }
    expect(canonicalizeSessionIdArgs(args)).toEqual({
      sessionId: U,
      steps: [
        {
          title: 'Add the exporter',
          links: [
            { kind: 'session', ref: V },
            { kind: 'pr', ref: '12' }
          ]
        },
        { title: 'Ship it' },
        'not-a-step'
      ]
    })
    // Steps that name no qualified Claude id keep their identity.
    const plain = { steps: [{ title: 'A', links: [{ kind: 'session', ref: V }] }] }
    expect(canonicalizeSessionIdArgs(plain)).toBe(plain)
  })

  it('returns the same object when nothing names a qualified Claude id', () => {
    const args = { sessionId: U, sessionIds: [V], link: { kind: 'session', ref: `copilot:${V}` } }
    expect(canonicalizeSessionIdArgs(args)).toBe(args)
  })
})

describe('provider on the fleet record', () => {
  it('stamps every row with its provider, as a new object', () => {
    const r = row()
    const [stamped] = stampProvider([r])
    expect(stamped.provider).toBe('claude')
    expect(stamped).not.toBe(r)
    expect(r.provider).toBeUndefined()
    expect(stampProvider([stamped])[0]).toBe(stamped)
  })

  it('reads a row with no provider as claude', () => {
    expect(providerOf(row())).toBe('claude')
    expect(qualifiedIdOf(row())).toBe(`claude:${U}`)
    expect(canonicalIdOf(row())).toBe(U)
    expect(canonicalIdOf(row({ provider: 'copilot' }))).toBe(`copilot:${U}`)
  })

  it('keys a Claude row by its transcript directory and another by its synthesized slug', () => {
    expect(fleetKeyOf(ROOT, row())).toBe('claude:-home-user-proj')
    expect(
      fleetKeyOf(ROOT, row({ provider: 'copilot', fullPath: '/elsewhere/events.jsonl' }))
    ).toBe('copilot:-home-user-proj')
  })

  it("one provider's refresh never drops or dedupes another provider's rows", () => {
    const claude = stampProvider([row()])[0]
    // Same native id and the same working directory: only the provider tells them apart.
    const copilot: FleetSessionEntry = {
      ...row({ fullPath: '/home/user/.copilot/session-state/x/events.jsonl' }),
      provider: 'copilot'
    }
    const state = replaceAllSessions(EMPTY_FLEET_STATE, [claude, copilot], new Map())
    // Claude's slug re-listed with no sessions left: the Claude row goes, the Copilot row stays.
    const emptied = mergeSlugSessions(state, ROOT, ['-home-user-proj'], [], new Map())
    expect(emptied.sessions).toEqual([copilot])
    // A fresh Claude row with the same native id replaces the Claude row only.
    const fresh = stampProvider([row({ summary: 'new' })])[0]
    const merged = mergeSlugSessions(state, ROOT, ['-home-user-proj'], [fresh], new Map())
    expect(merged.sessions).toEqual([copilot, fresh])
    expect(merged.sessions[0]).toBe(copilot)
  })

  it('the membership signature tells two providers apart', () => {
    const claude = stampProvider([row()])[0]
    const copilot: FleetSessionEntry = { ...claude, provider: 'copilot' }
    const a = replaceAllSessions(EMPTY_FLEET_STATE, [claude], new Map())
    const b = replaceAllSessions(EMPTY_FLEET_STATE, [copilot], new Map())
    expect(membershipSignature(a)).not.toBe(membershipSignature(b))
  })

  it('indexes every listed transcript by its qualified id', () => {
    const state = replaceAllSessions(
      EMPTY_FLEET_STATE,
      stampProvider([row(), row({ sessionId: V, fullPath: '' })]),
      new Map()
    )
    const index = transcriptPathIndex(state)
    expect([...index]).toEqual([[`claude:${U}`, `${ROOT}/-home-user-proj/${U}.jsonl`]])
  })
})

describe('the transcript locator, through the fleet index', () => {
  const noDisk = {
    calls: 0,
    readdir: async (): Promise<string[]> => {
      noDisk.calls++
      return []
    }
  }

  it('answers a session the fleet lists without touching a directory, bare or qualified', async () => {
    noDisk.calls = 0
    const file = `${ROOT}/-home-user-proj/${U}.jsonl`
    const asked: string[] = []
    const locator = createTranscriptLocator({
      root: ROOT,
      fs: noDisk,
      now: () => 0,
      indexed: (id) => {
        asked.push(id)
        return id === `claude:${U}` ? file : undefined
      }
    })
    expect(await locator.locate(U)).toBe(file)
    expect(await locator.lookup(`claude:${U}`)).toEqual({ state: 'found', path: file })
    expect(noDisk.calls).toBe(0)
    expect(asked).toEqual([`claude:${U}`])
  })

  it("answers unknown for another provider's id: nothing can say it is absent", async () => {
    noDisk.calls = 0
    const locator = createTranscriptLocator({ root: ROOT, fs: noDisk, now: () => 0 })
    expect(await locator.lookup(`copilot:${U}`)).toEqual({ state: 'unknown' })
    expect(await locator.locate(`copilot:${U}`)).toBeNull()
    expect(noDisk.calls).toBe(0)
  })

  it('a path a hook carried is remembered under either form', async () => {
    const locator = createTranscriptLocator({ root: ROOT, fs: noDisk, now: () => 0 })
    locator.note(`claude:${U}`, `/abs/${U}.jsonl`)
    expect(await locator.locate(U)).toBe(`/abs/${U}.jsonl`)
  })
})

describe('get_fleet rows carry provider, qualifiedId and owner', () => {
  it('projects them for a listed session and leaves the qualified id off an in-flight one', () => {
    const snap = buildFleetSnapshot(
      {
        folders: [{ path: '/home/user/proj' }],
        sessions: [
          {
            sessionId: U,
            folderPath: '/home/user/proj',
            status: 'idle',
            isSidechain: false,
            modified: '2026-12-06T10:00:00.000Z',
            provider: 'claude',
            qualifiedId: `claude:${U}`,
            owner: 'external'
          }
        ],
        taskStates: {},
        inflightAgentSessions: [
          {
            sessionId: `synthetic-${V}`,
            folderPath: '/home/user/proj',
            status: 'active',
            isSidechain: false,
            modified: '2026-12-06T11:00:00.000Z',
            provider: 'claude',
            owner: 'harnu'
          }
        ]
      },
      { redactPaths: true }
    )
    expect(snap.sessions).toEqual([
      expect.objectContaining({ sessionId: `synthetic-${V}`, provider: 'claude', owner: 'harnu' }),
      expect.objectContaining({
        sessionId: U,
        provider: 'claude',
        qualifiedId: `claude:${U}`,
        owner: 'external'
      })
    ])
    expect(snap.sessions[0].qualifiedId).toBeUndefined()
  })
})
