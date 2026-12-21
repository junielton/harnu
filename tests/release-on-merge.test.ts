import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { AS_GIVEN, type WorktreeBundle } from '../src/main/gc/bundle-core'
import {
  applyPrBindings,
  releaseNotice,
  type OpenSession,
  type PrBindingInput
} from '../src/main/gc/pr-binding-core'
import { createGatherer } from '../src/main/gc/gc-gatherer'
import { createCycleState } from '../src/main/gc/gc-cycle'
import { defaultGcPrefs, type GcPrefs, type PrBinding } from '../src/main/gc/gc-prefs'
import type { GcGathered } from '../src/main/gc/gc-scan-shell'
import type { BranchFacts, PrFacts } from '../src/main/reaper/reaper-core'
import { cleanupListing } from '../src/main/mcp/cleanup-listing'
import { DAY, MAIN, NOW, WT_OPEN, WT_READY, bundle, snapshot } from './gc-snapshot-fixtures'

/**
 * Clean a worktree when its PR merges, S-2 (AC-4 to AC-11, AC-13). AC-9 also covers card T24:
 * a removed worktree used to come back in the sidebar on the next folder load.
 */

const h = vi.hoisted(() => ({ userDataDir: '' }))
vi.mock('electron', () => ({
  app: { getPath: (): string => h.userDataDir },
  ipcMain: { handle: (): void => {} },
  BrowserWindow: class {}
}))
// The removal must not read the real ~/.claude/projects.
vi.mock('../src/main/claude-reader', async (orig) => ({
  ...(await orig<typeof import('../src/main/claude-reader')>()),
  scanFolders: async () => []
}))

import { detachFromSidebar } from '../src/main/user-projects'
import { hideRemovedFolders } from '../src/main/gc/gc-removed-folders'
import { SHELVED_FILE } from '../src/main/gc/shelve-store'
import { realTmpdir } from './helpers/tmp'

const TIP = 'a'.repeat(40)
const MERGED_AT = NOW - DAY / 2
const ID = `${MAIN}::worktree::${WT_READY}`
const BRANCH = 'feat/PROJ-231-wave-1'

const binding: PrBinding = {
  path: WT_READY,
  branch: BRANCH,
  repoPath: MAIN,
  prNumber: 48,
  sessionId: 'opener-1',
  at: NOW - 2 * DAY
}

function pr(over: Partial<PrFacts> = {}): PrFacts {
  return {
    number: 48,
    state: 'MERGED',
    reviewDecision: null,
    ci: 'passing',
    mergedAt: new Date(MERGED_AT).toISOString(),
    closedAt: new Date(MERGED_AT).toISOString(),
    headRefOid: TIP,
    baseRefName: 'main',
    mergeCommitOid: 'b'.repeat(40),
    ...over
  }
}

/** Merged by GitHub at the local tip, but active an hour ago: inside the 2-day grace window. */
function merged(over: Parameters<typeof bundle>[1] = {}): WorktreeBundle {
  return bundle(WT_READY, {
    fate: { fate: 'merged', signal: 'gh-merged', strong: true },
    lastSignOfLifeAt: NOW - 3_600_000,
    bucket: 'in-use',
    ...over,
    item: { branch: BRANCH, ...over.item }
  })
}

const idle = (over: Partial<OpenSession> = {}): OpenSession => ({
  sessionId: 'opener-1',
  busy: false,
  openCard: false,
  lastActivityAt: MERGED_AT - 60_000,
  ...over
})

function input(over: Partial<PrBindingInput> & { prFacts?: PrFacts | null } = {}): PrBindingInput {
  const { prFacts, ...rest } = over
  const facts = { pr: prFacts === undefined ? pr() : prFacts } as unknown as BranchFacts
  return {
    bundles: [merged()],
    bindings: { [WT_READY]: binding },
    fateInputs: new Map([[ID, { facts, localTip: TIP }]]),
    canonical: AS_GIVEN,
    scanStartedAt: () => NOW,
    now: NOW,
    persisting: true,
    switchOn: () => true,
    autopilotActive: true,
    shelvingActive: true,
    released: {},
    releasedFrom: {},
    openSessions: () => [],
    ...rest
  }
}

/** The gatherer over a fake gather that acts like `gatherGc`: actions only when persisting. */
function gathererOver(
  inp: PrBindingInput,
  opts: { archived?: string[]; prefs?: GcPrefs } = {}
): {
  gather: () => Promise<GcGathered>
  peek: () => Promise<GcGathered>
  state: { prefs: GcPrefs; persisted: number; notices: { title: string; description: string }[] }
  archiveCalls: string[][]
} {
  const state = {
    prefs: opts.prefs ?? { ...defaultGcPrefs(), prBindings: { ...inp.bindings } },
    persisted: 0,
    notices: [] as never[]
  }
  const archiveCalls: string[][] = []
  const gatherer = createGatherer({
    prefs: () => state.prefs,
    persistPrefs: async (next) => {
      state.prefs = next
      state.persisted++
    },
    gatherGc: async (p, _now, _r, _k, persisting) => {
      const out = applyPrBindings({
        ...inp,
        persisting,
        released: p.released,
        releasedFrom: p.releasedFrom
      })
      return {
        bundles: out.bundles,
        housekeeping: { volumes: [], containers: [] },
        dockerAvailable: false,
        staleKeeps: [],
        staleReleases: [],
        goneItemIds: [],
        prActions: persisting
          ? {
              releases: out.releases,
              archives: out.archives,
              notices: out.notices,
              staleBindings: []
            }
          : undefined
      } as unknown as GcGathered
    },
    state: createCycleState(),
    leftovers: { get: () => ({ version: 1, projects: {} }), set: () => undefined },
    feed: () => undefined,
    now: () => NOW,
    archiveSessions: async (ids) => {
      archiveCalls.push(ids)
      return {
        archived: new Set(ids.filter((id) => (opts.archived ?? ids).includes(id))),
        running: new Set()
      }
    },
    activity: (n) => (state.notices as { title: string; description: string }[]).push(n)
  })
  return { gather: gatherer.gather, peek: gatherer.peek, state, archiveCalls }
}

describe('release on merge (S-2)', () => {
  it('releases merged binding', async () => {
    const out = applyPrBindings(input())
    expect(out.bundles[0]!.bucket).toBe('ready')
    expect(out.bundles[0]!.graceDays).toBe(0)
    expect(out.releases).toEqual([
      {
        id: ID,
        prNumber: 48,
        branch: BRANCH,
        at: NOW,
        from: { repoPath: MAIN, path: WT_READY, localTip: TIP }
      }
    ])

    // peek() (an agent's list_cleanup) releases nothing and writes nothing.
    const g = gathererOver(input())
    const peeked = await g.peek()
    expect(peeked.bundles[0]!.bucket).toBe('in-use')
    expect(g.state.persisted).toBe(0)

    // gather() persists the release exactly as release_worktree records it, on the same scan.
    const gathered = await g.gather()
    expect(gathered.bundles[0]!.bucket).toBe('ready')
    expect(g.state.prefs.released[ID]).toBe(NOW)
    expect(g.state.prefs.releasedFrom[ID]).toEqual({
      repoPath: MAIN,
      path: WT_READY,
      localTip: TIP
    })

    // Already released at this tip: nothing new is recorded or announced.
    const again = applyPrBindings(
      input({ released: { [ID]: NOW - 10 }, releasedFrom: g.state.prefs.releasedFrom })
    )
    expect(again.releases).toEqual([])
    expect(again.notices).toEqual([])
    expect(again.bundles[0]!.bucket).toBe('ready')
  })

  it('no release otherwise', () => {
    const none = (inp: PrBindingInput): void => {
      const out = applyPrBindings(inp)
      expect(out.releases).toEqual([])
      expect(out.archives).toEqual([])
      expect(out.bundles[0]!.bucket).toBe('in-use')
    }
    // Still open.
    none(
      input({
        prFacts: pr({ state: 'OPEN', mergedAt: null }),
        bundles: [merged({ fate: { fate: 'open', signal: null, strong: false } })]
      })
    )
    // Closed without merging.
    none(
      input({
        prFacts: pr({ state: 'CLOSED', mergedAt: null }),
        shelvingActive: false,
        bundles: [merged({ fate: { fate: 'closed-unmerged', signal: null, strong: false } })]
      })
    )
    // Commits after the merge: the local tip is no longer the PR head.
    none(input({ prFacts: pr({ headRefOid: 'c'.repeat(40) }) }))
    // Another PR's facts on the branch (the binding names #48).
    none(input({ prFacts: pr({ number: 77 }) }))
    // Merged by an inferred signal only: release_worktree's proof is not enough here.
    none(
      input({ bundles: [merged({ fate: { fate: 'merged', signal: 'ancestor', strong: true } })] })
    )
  })

  it('safety rules hold', () => {
    const reasonOf = (over: Parameters<typeof bundle>[1]): string | null => {
      const out = applyPrBindings(
        input({ bundles: [merged({ lastSignOfLifeAt: NOW - 10 * DAY, ...over })] })
      )
      return out.bundles[0]!.bucket === 'in-use' ? 'in-use' : (out.bundles[0]!.reason?.code ?? null)
    }
    // The release itself is recorded even so; it lifts the grace window and nothing else.
    expect(
      applyPrBindings(
        input({
          bundles: [merged({ lastSignOfLifeAt: NOW - 10 * DAY, item: { blockers: ['dirty'] } })]
        })
      ).releases
    ).toHaveLength(1)
    expect(reasonOf({ item: { blockers: ['dirty'] } })).toBe('dirty')
    expect(reasonOf({ item: { blockers: ['unpushed'] } })).toBe('unpushed')
    expect(reasonOf({ session: 'working' })).toBe('in-use')
    expect(reasonOf({ keep: true })).toBe('in-use')
    expect(reasonOf({ nestedWorktrees: [`${WT_READY}/.claude/worktrees/x`] })).toBe(
      'nested-worktree'
    )
  })

  it('archives idle opener', async () => {
    const inp = input({
      bundles: [merged({ session: 'open-idle' })],
      openSessions: () => [idle()]
    })
    const out = applyPrBindings(inp)
    expect(out.archives.map((a) => a.sessionId)).toEqual(['opener-1'])
    expect(out.bundles[0]!.bucket).toBe('ready')
    expect(out.bundles[0]!.session).toBe('none')

    // Through the gatherer: the archive runs, the bundle stays ready.
    const g = gathererOver(inp)
    const done = await g.gather()
    expect(g.archiveCalls).toEqual([['opener-1']])
    expect(done.bundles[0]!.bucket).toBe('ready')

    // An archive that did not happen puts the bundle back in Needs review.
    const refused = gathererOver(inp, { archived: [] })
    const back = await refused.gather()
    expect(back.bundles[0]!.bucket).toBe('review')
    expect(back.bundles[0]!.reason?.code).toBe('open-idle-session')
  })

  it('spares live sessions', () => {
    const spared = (sessions: OpenSession[], over: Parameters<typeof bundle>[1] = {}): void => {
      const out = applyPrBindings(
        input({
          bundles: [merged({ session: 'open-idle', ...over })],
          openSessions: () => sessions
        })
      )
      expect(out.archives).toEqual([])
      expect(out.bundles[0]!.bucket).not.toBe('ready')
    }
    // Another open session in the worktree, alone or beside the opener.
    spared([idle({ sessionId: 'someone-else' })])
    spared([idle(), idle({ sessionId: 'someone-else' })])
    // The opener itself: working, an open Your move card, active after merge.
    spared([idle({ busy: true })])
    spared([idle({ openCard: true })])
    spared([idle({ lastActivityAt: MERGED_AT + 1 })])
    spared([idle({ lastActivityAt: null })])
    // Sessions that could not be read.
    const unknown = applyPrBindings(
      input({ bundles: [merged({ session: 'open-idle' })], openSessions: () => null })
    )
    expect(unknown.archives).toEqual([])
    // Something else would still stop the clean: the opener is left alone.
    spared([idle()], { item: { blockers: ['dirty'] } })
  })

  describe('detaches from sidebar', () => {
    let ws = ''
    beforeEach(async () => {
      h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-t24-ud-'))
      ws = await fs.realpath(await fs.mkdtemp(path.join(realTmpdir(), 'harnu-t24-ws-')))
    })
    afterEach(async () => {
      await fs.rm(h.userDataDir, { recursive: true, force: true })
      await fs.rm(ws, { recursive: true, force: true })
    })

    it('detaches from sidebar', async () => {
      const repo = path.join(ws, 'www')
      const wt = path.join(ws, 'PROJ-231-wave-1')
      const shelved = path.join(ws, 'PROJ-347-wave-2')
      const other = path.join(ws, 'gone-by-hand')
      for (const d of [repo, wt, path.join(wt, 'api')]) await fs.mkdir(d, { recursive: true })
      // A shelved worktree: its folder is gone on purpose and its rows stay (AC-17).
      await fs.writeFile(
        path.join(h.userDataDir, SHELVED_FILE),
        JSON.stringify({
          version: 1,
          entries: [
            {
              id: `${repo}::worktree::${shelved}`,
              repoPath: repo,
              worktreePath: shelved,
              branch: 'PROJ-347-wave-2',
              headSha: 'a'.repeat(40),
              namespace: 'refs/archive/PROJ-347-wave-2/x',
              shelvedAt: NOW,
              idleDays: 4
            }
          ]
        })
      )
      // The transcripts keep every one of these folders in the fleet model.
      const listed = [
        repo,
        wt,
        path.join(wt, 'api'),
        shelved,
        path.join(shelved, 'api'),
        other
      ].map((p) => ({ path: p, sessions: [] }))

      // The clean: the folder goes, then the one door every removal ends at.
      await fs.rm(wt, { recursive: true, force: true })
      await detachFromSidebar(() => null, wt)

      // What the renderer's reload after `folders:removed` (and a restart) receives.
      const kept = (await hideRemovedFolders(listed)).map((f) => f.path)
      expect(kept).toEqual([repo, shelved, path.join(shelved, 'api'), other])

      // A new worktree at the same path lists again.
      await fs.mkdir(wt)
      expect((await hideRemovedFolders(listed)).map((f) => f.path)).toContain(wt)

      // Every list the sidebar loads goes through the filter.
      const main = readFileSync('src/main/index.ts', 'utf8')
      expect(main).toMatch(/const folders = await hideRemovedFolders\(all\)/)
      expect(main).toMatch(/hideRemovedFolders\(chunk\.folders\)/)
      expect(main).toMatch(
        /requestFullRescan\(\), refreshAllAdapterSessions\(\)\]\)\n\s+const folders = await hideRemovedFolders\(scanned\)/
      )
    })

    it('an unreadable shelved list hides nothing', async () => {
      const wt = path.join(ws, 'PROJ-231-wave-1')
      const shelved = path.join(ws, 'PROJ-347-wave-2')
      const listed = [wt, shelved].map((p) => ({ path: p, sessions: [] }))
      // Both were recorded as removed once; the second came back later and was then shelved.
      await detachFromSidebar(() => null, wt)
      await detachFromSidebar(() => null, shelved)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      for (const broken of ['{ "version": 1, "entr', JSON.stringify({ version: 2, entries: [] })]) {
        await fs.writeFile(path.join(h.userDataDir, SHELVED_FILE), broken)
        // Nothing can say which missing folder is shelved on purpose, so every row stays.
        expect((await hideRemovedFolders(listed)).map((f) => f.path)).toEqual([wt, shelved])
      }
      expect(warn).toHaveBeenCalled()
      warn.mockRestore()
      // With no file at all nothing is shelved, and the removed folders are hidden.
      await fs.rm(path.join(h.userDataDir, SHELVED_FILE))
      expect(await hideRemovedFolders(listed)).toEqual([])
    })
  })

  it('switch off is inert', () => {
    const off = (over: Partial<PrBindingInput>): void => {
      const out = applyPrBindings(
        input({
          bundles: [merged({ session: 'open-idle' })],
          openSessions: () => [idle()],
          ...over
        })
      )
      expect(out.releases).toEqual([])
      expect(out.archives).toEqual([])
      expect(out.notices).toEqual([])
      expect(out.bundles[0]!.bucket).toBe('in-use')
    }
    off({ switchOn: () => false })
    off({ autopilotActive: false }) // report-only, off, or paused
    off({ persisting: false })
    // The real switch is off by default.
    expect(defaultGcPrefs().prBindings).toEqual({})
  })

  it('notice', async () => {
    const g = gathererOver(
      input({ bundles: [merged({ session: 'open-idle' })], openSessions: () => [idle()] })
    )
    await g.gather()
    expect(g.state.notices).toHaveLength(1)
    expect(g.state.notices[0]!.title).toBe(`PR #48 merged: released \`${BRANCH}\` for cleanup.`)
    expect(g.state.notices[0]!.description).toContain('opener-1')

    // No archive: the notice names only the PR and the branch.
    const plain = releaseNotice({
      id: ID,
      folderPath: WT_READY,
      repoPath: MAIN,
      prNumber: 48,
      branch: BRANCH,
      why: 'merged',
      archivedSessionId: null
    })
    expect(plain.title).toBe(`PR #48 merged: released \`${BRANCH}\` for cleanup.`)
    expect(plain.description).not.toContain('opener')

    // A second gather on the same release posts nothing new.
    const again = gathererOver(input(), {
      prefs: {
        ...defaultGcPrefs(),
        released: { [ID]: NOW },
        releasedFrom: { [ID]: { repoPath: MAIN, path: WT_READY, localTip: TIP } }
      }
    })
    await again.gather()
    expect(again.state.notices).toHaveLength(0)
  })

  it('lists the binding', async () => {
    const write = vi.fn()
    const labelled = applyPrBindings(input({ persisting: false }))
    expect(labelled.bundles[0]!.pr).toEqual({ number: 48, state: 'MERGED' })
    // Before a scan read the PR: the state is null.
    const unread = applyPrBindings(input({ persisting: false, prFacts: null }))
    expect(unread.bundles[0]!.pr).toEqual({ number: 48, state: null })

    const other = bundle(WT_OPEN)
    const listing = cleanupListing(snapshot([labelled.bundles[0]!, other]), {
      denyFolders: [],
      home: '/home/nobody'
    })
    const byAlias = new Map(listing.bundles.map((b) => [b.folderAlias, b]))
    expect(byAlias.get('PROJ-231-wave-1')!.pr).toEqual({ number: 48, state: 'MERGED' })
    expect('pr' in byAlias.get('PROJ-347-wave-3')!).toBe(false)

    // peek() never writes while building it.
    const g = gathererOver(input())
    await g.peek()
    expect(g.state.persisted).toBe(0)
    expect(write).not.toHaveBeenCalled()
  })
})
