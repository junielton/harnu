import { describe, expect, it } from 'vitest'
import type { SessionEntry } from '../src/main/claude-reader'
import type { FolderEntry, GitMeta } from '../src/main/folder-model'
import {
  EMPTY_FLEET_STATE,
  deriveFolders,
  diskExistenceOf,
  flattenFolders,
  mergeDiskExistence,
  membershipSignature,
  mergeSlugSessions,
  replaceAllSessions,
  sessionEntriesEqual,
  slugOfPath,
  type FleetState
} from '../src/main/fleet-model-core'
import { slugFallbackRepoId } from '../src/main/git-probe'

/** Minimal `SessionEntry` factory, mirrors `folder-model.test.ts`'s `makeSession`. */
function makeSession(overrides: Partial<SessionEntry> = {}): SessionEntry {
  return {
    sessionId: 'sess-default',
    fullPath: '',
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
    resumable: false,
    bridged: false,
    transcriptState: 'unknown',
    awaySummary: '',
    whatsHappening: '',
    ctxPct: null,
    teamName: '',
    agentName: '',
    ...overrides
  }
}

const ROOT = '/home/user/.claude/projects'

describe('slugOfPath', () => {
  it('extracts the first path segment under rootDir', () => {
    expect(slugOfPath(ROOT, `${ROOT}/-home-user-alpha/abc.jsonl`)).toBe('-home-user-alpha')
  })

  it('returns empty string for a path outside rootDir', () => {
    expect(slugOfPath(ROOT, '/somewhere/else/abc.jsonl')).toBe('')
  })

  it('returns empty string for rootDir itself', () => {
    expect(slugOfPath(ROOT, ROOT)).toBe('')
  })
})

describe('flattenFolders', () => {
  it('flattens sessions across folders and builds a gitByPath map from only-defined fields', () => {
    const s1 = makeSession({ sessionId: 's1', projectPath: '/home/user/alpha' })
    const s2 = makeSession({ sessionId: 's2', projectPath: '/home/user/beta' })
    const folders: FolderEntry[] = [
      { path: '/home/user/alpha', alias: 'alpha', gitBranch: 'main', sessions: [s1] },
      { path: '/home/user/beta', alias: 'beta', sessions: [s2] }
    ]

    const { sessions, gitByPath } = flattenFolders(folders)

    expect(sessions).toEqual([s1, s2])
    expect(gitByPath.get('/home/user/alpha')).toEqual({ gitBranch: 'main' })
    expect(gitByPath.has('/home/user/beta')).toBe(false)
  })

  it('returns empty containers for no folders', () => {
    const { sessions, gitByPath } = flattenFolders([])
    expect(sessions).toEqual([])
    expect(gitByPath.size).toBe(0)
  })
})

describe('replaceAllSessions', () => {
  it('wholesale-replaces sessions and gitByPath, bumping version', () => {
    const s1 = makeSession({ sessionId: 's1' })
    const gitByPath = new Map<string, GitMeta>([['/home/user/proj', { gitBranch: 'main' }]])

    const next = replaceAllSessions(EMPTY_FLEET_STATE, [s1], gitByPath)

    expect(next.sessions).toEqual([s1])
    expect(next.gitByPath).toBe(gitByPath)
    expect(next.version).toBe(EMPTY_FLEET_STATE.version + 1)
  })

  it('does not mutate the prior state', () => {
    const prior: FleetState = {
      sessions: [makeSession({ sessionId: 'old' })],
      gitByPath: new Map(),
      version: 3
    }
    const next = replaceAllSessions(prior, [], new Map())
    expect(prior.sessions.length).toBe(1)
    expect(next.version).toBe(4)
  })

  it('BUG-34: refreshes gitByPath on a full rescan even when the session set is unchanged', () => {
    const s1 = makeSession({ sessionId: 's1', projectPath: '/repo' })
    let state = replaceAllSessions(
      EMPTY_FLEET_STATE,
      [s1],
      new Map([['/repo', { gitBranch: 'main' }]])
    )

    // Same sessions, new probed branch — a full rescan must adopt the fresh
    // metadata even though nothing in the session set itself changed.
    state = replaceAllSessions(state, [s1], new Map([['/repo', { gitBranch: 'feat/x' }]]))

    expect(state.gitByPath.get('/repo')?.gitBranch).toBe('feat/x')
  })
})

describe('mergeSlugSessions', () => {
  it('drops sessions belonging to a changed slug and appends the fresh ones', () => {
    const oldA = makeSession({
      sessionId: 'old-a',
      fullPath: `${ROOT}/-home-user-alpha/old-a.jsonl`,
      projectPath: '/home/user/alpha'
    })
    const untouchedB = makeSession({
      sessionId: 'b1',
      fullPath: `${ROOT}/-home-user-beta/b1.jsonl`,
      projectPath: '/home/user/beta'
    })
    const state: FleetState = { sessions: [oldA, untouchedB], gitByPath: new Map(), version: 1 }

    const freshA = makeSession({
      sessionId: 'new-a',
      fullPath: `${ROOT}/-home-user-alpha/new-a.jsonl`,
      projectPath: '/home/user/alpha'
    })

    const next = mergeSlugSessions(state, ROOT, ['-home-user-alpha'], [freshA], new Map())

    // old-a is gone (its slug was re-scanned and no longer contains it),
    // b1 (untouched slug) is preserved by reference, new-a is appended.
    expect(next.sessions).toEqual([untouchedB, freshA])
    expect(next.sessions[0]).toBe(untouchedB) // reference-preserved, not just equal
    expect(next.version).toBe(2)
  })

  it('a session removal (empty fresh list) drops every session of that slug', () => {
    const a1 = makeSession({
      sessionId: 'a1',
      fullPath: `${ROOT}/-home-user-alpha/a1.jsonl}`,
      projectPath: '/home/user/alpha'
    })
    const state: FleetState = { sessions: [a1], gitByPath: new Map(), version: 5 }

    const next = mergeSlugSessions(state, ROOT, ['-home-user-alpha'], [], new Map())

    expect(next.sessions).toEqual([])
  })

  it('overwrites gitByPath only for paths present in the fresh map, keeping others intact', () => {
    const gitByPath = new Map<string, GitMeta>([
      ['/home/user/alpha', { gitBranch: 'old-branch' }],
      ['/home/user/beta', { gitBranch: 'main' }]
    ])
    const state: FleetState = { sessions: [], gitByPath, version: 1 }

    const freshGit = new Map<string, GitMeta>([['/home/user/alpha', { gitBranch: 'new-branch' }]])
    const next = mergeSlugSessions(state, ROOT, ['-home-user-alpha'], [], freshGit)

    expect(next.gitByPath.get('/home/user/alpha')).toEqual({ gitBranch: 'new-branch' })
    expect(next.gitByPath.get('/home/user/beta')).toEqual({ gitBranch: 'main' })
  })

  it('does not mutate the prior state (pure)', () => {
    const a1 = makeSession({
      sessionId: 'a1',
      fullPath: `${ROOT}/-home-user-alpha/a1.jsonl`,
      projectPath: '/home/user/alpha'
    })
    const state: FleetState = { sessions: [a1], gitByPath: new Map(), version: 1 }
    mergeSlugSessions(state, ROOT, ['-home-user-alpha'], [], new Map())
    expect(state.sessions).toEqual([a1])
    expect(state.version).toBe(1)
  })

  it('never duplicates a session whose fullPath is empty (legacy index entry) across repeated merges', () => {
    // A legacy sessions-index.json entry can omit fullPath → slugOfPath yields
    // '' → the slug filter alone would keep the old row while the fresh scan
    // re-appends the same sessionId: +1 duplicate per refresh, forever.
    const legacy = makeSession({
      sessionId: 'legacy-1',
      fullPath: '', // <- the hole
      projectPath: '/home/user/alpha'
    })
    let state: FleetState = { sessions: [legacy], gitByPath: new Map(), version: 1 }

    // Simulate three watcher-driven refreshes, each re-reporting the session.
    for (let i = 0; i < 3; i++) {
      const fresh = makeSession({
        sessionId: 'legacy-1',
        fullPath: '',
        projectPath: '/home/user/alpha'
      })
      state = mergeSlugSessions(state, ROOT, ['-home-user-alpha'], [fresh], new Map())
    }

    expect(state.sessions.filter((s) => s.sessionId === 'legacy-1')).toHaveLength(1)
  })

  it('never duplicates a session whose fullPath is outside rootDir across repeated merges', () => {
    const outside = makeSession({
      sessionId: 'out-1',
      fullPath: '/somewhere/else/out-1.jsonl', // resolves slug '' — same hole
      projectPath: '/home/user/alpha'
    })
    let state: FleetState = { sessions: [outside], gitByPath: new Map(), version: 1 }

    // A field-different fresh row (a field-equal one is a no-op pass that keeps
    // the old object — AC-28), so the merge actually runs the duplicate guard.
    const fresh = makeSession({
      sessionId: 'out-1',
      fullPath: '/somewhere/else/out-1.jsonl',
      projectPath: '/home/user/alpha',
      messageCount: 1
    })
    state = mergeSlugSessions(state, ROOT, ['-home-user-alpha'], [fresh], new Map())

    expect(state.sessions.filter((s) => s.sessionId === 'out-1')).toHaveLength(1)
    // The fresh row won (it is the current truth).
    expect(state.sessions.find((s) => s.sessionId === 'out-1')).toBe(fresh)
  })

  it('never drops a kept ""-id session in an unchanged slug just because the fresh sessions also contain a ""-id row (N1)', () => {
    // A falsy sessionId is an absence of identity, not an identity of its own
    // — it must never participate in the id-based duplicate guard. Two
    // unrelated ''-id sessions (one kept from an untouched slug, one freshly
    // scanned from a changed slug) must both survive; only the slug filter
    // governs the kept one.
    const keptEmptyId = makeSession({
      sessionId: '',
      fullPath: `${ROOT}/-home-user-beta/legacy.jsonl`,
      projectPath: '/home/user/beta'
    })
    const state: FleetState = { sessions: [keptEmptyId], gitByPath: new Map(), version: 1 }

    const freshEmptyId = makeSession({
      sessionId: '',
      fullPath: `${ROOT}/-home-user-alpha/other-legacy.jsonl`,
      projectPath: '/home/user/alpha'
    })

    const next = mergeSlugSessions(state, ROOT, ['-home-user-alpha'], [freshEmptyId], new Map())

    // Both ''-id rows survive: keptEmptyId because its slug (-home-user-beta)
    // was never touched, freshEmptyId because it's the fresh scan result.
    expect(next.sessions).toEqual([keptEmptyId, freshEmptyId])
    expect(next.sessions).toContain(keptEmptyId) // reference-preserved
  })
})

describe('deriveFolders', () => {
  it('groups the flat session list back into folders, sorted most-recent-first', () => {
    const older = makeSession({
      sessionId: 'older',
      projectPath: '/home/user/alpha',
      modified: '2026-01-01T00:00:00.000Z'
    })
    const newer = makeSession({
      sessionId: 'newer',
      projectPath: '/home/user/beta',
      modified: '2026-06-01T00:00:00.000Z'
    })
    const state: FleetState = { sessions: [older, newer], gitByPath: new Map(), version: 1 }

    const folders = deriveFolders(state)

    expect(folders.map((f) => f.path)).toEqual(['/home/user/beta', '/home/user/alpha'])
  })

  it('returns an empty array for an empty model', () => {
    expect(deriveFolders(EMPTY_FLEET_STATE)).toEqual([])
  })

  it('T24: stamps the disk existence the model knows, and leaves an unprobed folder unstamped', () => {
    const state: FleetState = {
      sessions: [
        makeSession({ sessionId: 'a', projectPath: '/gone' }),
        makeSession({ sessionId: 'b', projectPath: '/here' }),
        makeSession({ sessionId: 'c', projectPath: '/unprobed' })
      ],
      gitByPath: new Map(),
      version: 1
    }
    const disk = new Map([
      ['/gone', false],
      ['/here', true]
    ])
    const byPath = new Map(deriveFolders(state, disk).map((f) => [f.path, f.diskExists]))
    expect(byPath.get('/gone')).toBe(false)
    expect(byPath.get('/here')).toBe(true)
    expect(byPath.has('/unprobed')).toBe(true)
    expect(byPath.get('/unprobed')).toBeUndefined()
  })
})

describe('disk existence (T24)', () => {
  it('diskExistenceOf reads what a scan stamped, skipping folders it did not probe', () => {
    const folders = [
      { path: '/gone', sessions: [], diskExists: false },
      { path: '/here', sessions: [], diskExists: true },
      { path: '/unprobed', sessions: [] }
    ] as unknown as FolderEntry[]
    expect([...diskExistenceOf(folders)]).toEqual([
      ['/gone', false],
      ['/here', true]
    ])
  })

  it('mergeDiskExistence returns the same map when nothing changed, a new one otherwise', () => {
    const known = new Map([['/a', true]])
    expect(mergeDiskExistence(known, new Map([['/a', true]]))).toBe(known)
    const next = mergeDiskExistence(known, new Map([['/a', false]]))
    expect(next).not.toBe(known)
    expect(next.get('/a')).toBe(false)
    expect(known.get('/a')).toBe(true)
  })
})

describe('mergeSlugSessions — version bumps only on real change (AC-28)', () => {
  const s1 = makeSession({
    sessionId: 'a',
    fullPath: `${ROOT}/slug-a/a.jsonl`,
    projectPath: '/w/a',
    fileMtime: 10,
    ctxPct: 12
  })
  const base = replaceAllSessions(
    EMPTY_FLEET_STATE,
    [s1],
    new Map([['/w/a', { gitBranch: 'main' }]])
  )

  it('returns the same state (no version bump) when fresh sessions and git meta are field-equal', () => {
    const next = mergeSlugSessions(
      base,
      ROOT,
      ['slug-a'],
      [{ ...s1 }],
      new Map([['/w/a', { gitBranch: 'main' }]])
    )
    expect(next).toBe(base)
    expect(next.version).toBe(base.version)
  })

  it('bumps when only ctxPct changed', () => {
    const next = mergeSlugSessions(
      base,
      ROOT,
      ['slug-a'],
      [{ ...s1, ctxPct: 40 }],
      new Map([['/w/a', { gitBranch: 'main' }]])
    )
    expect(next.version).toBe(base.version + 1)
  })

  it('bumps when only fileMtime changed', () => {
    const next = mergeSlugSessions(
      base,
      ROOT,
      ['slug-a'],
      [{ ...s1, fileMtime: 11 }],
      new Map([['/w/a', { gitBranch: 'main' }]])
    )
    expect(next.version).toBe(base.version + 1)
  })

  it('bumps when git meta changed', () => {
    const next = mergeSlugSessions(
      base,
      ROOT,
      ['slug-a'],
      [{ ...s1 }],
      new Map([['/w/a', { gitBranch: 'feat/x' }]])
    )
    expect(next.version).toBe(base.version + 1)
  })

  it('bumps when a session disappeared from the slug', () => {
    const next = mergeSlugSessions(base, ROOT, ['slug-a'], [], new Map())
    expect(next.version).toBe(base.version + 1)
    expect(next.sessions).toEqual([])
  })

  it('sessionEntriesEqual compares agents by id/mtime/status', () => {
    const a = makeSession({ agents: [{ agentId: 'x', fileMtime: 1, status: 'running' } as never] })
    const b = makeSession({ agents: [{ agentId: 'x', fileMtime: 2, status: 'running' } as never] })
    expect(sessionEntriesEqual(a, a)).toBe(true)
    expect(sessionEntriesEqual(a, b)).toBe(false)
  })
})

describe('membershipSignature (D1)', () => {
  const s = (id: string, p: string): SessionEntry => makeSession({ sessionId: id, projectPath: p })
  it('ignores append-only fields', () => {
    const a = replaceAllSessions(EMPTY_FLEET_STATE, [s('1', '/w/a')], new Map())
    const b = replaceAllSessions(
      EMPTY_FLEET_STATE,
      [{ ...s('1', '/w/a'), ctxPct: 99, fileMtime: 5 }],
      new Map()
    )
    expect(membershipSignature(a)).toBe(membershipSignature(b))
  })
  it('changes on a session add, a folder move, or a git identity change', () => {
    const a = replaceAllSessions(EMPTY_FLEET_STATE, [s('1', '/w/a')], new Map())
    expect(membershipSignature(a)).not.toBe(
      membershipSignature(replaceAllSessions(a, [s('1', '/w/a'), s('2', '/w/a')], new Map()))
    )
    expect(membershipSignature(a)).not.toBe(
      membershipSignature(replaceAllSessions(a, [s('1', '/w/b')], new Map()))
    )
    expect(membershipSignature(a)).not.toBe(
      membershipSignature(
        replaceAllSessions(a, [s('1', '/w/a')], new Map([['/w/a', { repoId: '/r/.git' }]]))
      )
    )
  })
})

type GitState = 'known' | 'not-a-repo' | 'unknown'

const meta = (repoId: string): GitMeta => ({ repoId, isMainWorktree: false })

const row = (path: string, slug = 'slug-a'): SessionEntry =>
  makeSession({ sessionId: path, projectPath: path, fullPath: `${ROOT}/${slug}${path}.jsonl` })

interface Answer {
  state: GitState
  meta?: GitMeta
}

/** What a scan hands the reducers for the folders it read. */
function scanOf(
  answers: Record<string, Answer>
): [Map<string, GitMeta>, Map<string, GitState>, ReturnType<typeof stamped>] {
  const metas = new Map<string, GitMeta>()
  const states = new Map<string, GitState>()
  for (const [path, answer] of Object.entries(answers)) {
    states.set(path, answer.state)
    if (answer.meta) metas.set(path, answer.meta)
  }
  return [metas, states, stamped(Object.keys(answers))]
}

function stamped(paths: string[]): Array<SessionEntry & { provider: 'claude' }> {
  return paths.map((path) => ({ ...row(path), provider: 'claude' as const }))
}

type Apply = (prior: FleetState, answers: Record<string, Answer>) => FleetState

const fullRescan: Apply = (prior, answers) => {
  const [metas, states, sessions] = scanOf(answers)
  return replaceAllSessions(prior, sessions, metas, states)
}

const slugRefresh: Apply = (prior, answers) => {
  const [metas, states, sessions] = scanOf(answers)
  return mergeSlugSessions(prior, ROOT, ['slug-a'], sessions, metas, undefined, states)
}

const holding = (path: string, repoId: string): FleetState =>
  fullRescan(EMPTY_FLEET_STATE, { [path]: { state: 'known', meta: meta(repoId) } })

describe('git meta merges by state on rescan and slug refresh', () => {
  it('flattenFolders returns a state per folder, known when the entry has none', () => {
    const { gitStateByPath } = flattenFolders([
      { path: '/a', alias: 'a', sessions: [], gitState: 'unknown' },
      { path: '/b', alias: 'b', sessions: [] }
    ])

    expect([...gitStateByPath]).toEqual([
      ['/a', 'unknown'],
      ['/b', 'known']
    ])
  })

  describe.each([
    ['a full rescan', fullRescan],
    ['a slug refresh', slugRefresh]
  ])('%s', (_name, apply) => {
    it('keeps the prior entry on unknown, over the incoming meta', () => {
      const next = apply(holding('/w', '/held/.git'), {
        '/w': { state: 'unknown', meta: meta('/path-derived/.git') }
      })
      expect(next.gitByPath.get('/w')).toEqual(meta('/held/.git'))
    })

    it('sets the incoming repoId on unknown with no prior entry, and nothing without one', () => {
      const next = apply(EMPTY_FLEET_STATE, {
        '/w': { state: 'unknown', meta: meta('/path-derived/.git') },
        '/x': { state: 'unknown', meta: {} }
      })
      expect(next.gitByPath.get('/w')).toEqual(meta('/path-derived/.git'))
      expect(next.gitByPath.has('/x')).toBe(false)
    })

    it('deletes the entry on not-a-repo', () => {
      const next = apply(holding('/w', '/held/.git'), { '/w': { state: 'not-a-repo' } })
      expect(next.gitByPath.has('/w')).toBe(false)
    })

    it('replaces the entry on known, including with another repo', () => {
      const next = apply(holding('/w', '/held/.git'), {
        '/w': { state: 'known', meta: meta('/other/.git') }
      })
      expect(next.gitByPath.get('/w')).toEqual(meta('/other/.git'))
    })
  })

  it('a full rescan drops a path it did not read, with its meta', () => {
    const next = fullRescan(holding('/w', '/held/.git'), { '/x': { state: 'unknown' } })
    expect(next.gitByPath.has('/w')).toBe(false)
  })

  it('a slug refresh touches only the paths it read', () => {
    const prior = fullRescan(EMPTY_FLEET_STATE, {
      '/w': { state: 'known', meta: meta('/held/.git') }
    })
    const withOther: FleetState = {
      ...prior,
      gitByPath: new Map([...prior.gitByPath, ['/other', meta('/o/.git')]])
    }
    const next = slugRefresh(withOther, { '/w': { state: 'not-a-repo' } })
    expect([...next.gitByPath]).toEqual([['/other', meta('/o/.git')]])
  })

  it('a slug refresh whose only change is a not-a-repo deletion is applied', () => {
    const prior = holding('/w', '/held/.git')

    const next = slugRefresh(prior, { '/w': { state: 'not-a-repo' } })

    expect(next.version).toBe(prior.version + 1)
    expect(next.gitByPath.has('/w')).toBe(false)
  })

  it('a slug refresh that changes nothing returns the same state', () => {
    const prior = holding('/w', '/held/.git')

    expect(slugRefresh(prior, { '/w': { state: 'unknown' } })).toBe(prior)
  })
})

describe('unknown keeps meta until a definite answer', () => {
  it('holds it through any number of rescans, then takes the answer', () => {
    let state = holding('/w', '/held/.git')
    for (let i = 0; i < 100; i++) state = fullRescan(state, { '/w': { state: 'unknown' } })
    expect(state.gitByPath.get('/w')).toEqual(meta('/held/.git'))

    state = fullRescan(state, { '/w': { state: 'known', meta: meta('/moved/.git') } })
    state = slugRefresh(state, { '/w': { state: 'unknown' } })
    expect(state.gitByPath.get('/w')).toEqual(meta('/moved/.git'))

    state = slugRefresh(state, { '/w': { state: 'not-a-repo' } })
    state = fullRescan(state, { '/w': { state: 'unknown' } })
    expect(state.gitByPath.has('/w')).toBe(false)
  })

  it('gives a claude worktree with nothing held the repoId from its path', () => {
    const path = '/repo/.claude/worktrees/login'
    const fallback = meta(slugFallbackRepoId(path) as string)

    const next = fullRescan(EMPTY_FLEET_STATE, { [path]: { state: 'unknown', meta: fallback } })

    expect(next.gitByPath.get(path)).toEqual(meta('/repo/.git'))
  })
})
