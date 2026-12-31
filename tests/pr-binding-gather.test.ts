import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import * as path from 'node:path'

/**
 * Clean a worktree when its PR merges: the PR bindings through the real chain, with only the edges
 * faked (docker, `gh`, the fleet, the PTYs). `scanAll` reads real git repositories, `gatherGc` joins
 * the scan with the prefs, and the gatherer persists what came out. What is pinned here is what the
 * pure tests cannot see: which facts reach the binding rules, and how old those facts are.
 */

interface FakeSession {
  sessionId: string
  fileMtime: number
}

const h = vi.hoisted(() => ({
  userData: '',
  /** The repos Harnu has pinned: what a full scan covers. */
  repos: [] as string[],
  /** What `gh pr list` answers, by repo. */
  prs: new Map<string, unknown[]>(),
  fleet: [] as Array<{ path: string; sessions: Array<{ sessionId: string; fileMtime: number }> }>,
  live: new Set<string>(),
  /** `~/.claude/projects` cannot be listed. */
  transcriptsUnreadable: false,
  /** Every repo whose WORKTREE.md was read for shelving, in order. */
  manifestReads: [] as string[],
  manifestFails: false
}))

vi.mock('electron', () => ({
  app: { getPath: (): string => h.userData, isPackaged: false },
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../src/main/pty', () => ({ liveSessionKeys: () => h.live }))
vi.mock('../src/main/hook-bridge', () => ({ getTaskStates: () => new Map() }))
vi.mock('../src/main/fleet-model', () => ({ getFleetFolders: async () => h.fleet }))
vi.mock('../src/main/your-move/guard', () => ({
  holdsTarget: () => true,
  yourMoveGuardStore: async () => null
}))
vi.mock('../src/main/user-projects', () => ({
  readUserProjects: async () => ({ projects: h.repos.map((p) => ({ path: p })), hiddenPaths: [] }),
  getUserProjectCleanOnPrMerge: async () => true
}))
vi.mock('../src/main/gh-runner', async (orig) => ({
  ...(await orig<typeof import('../src/main/gh-runner')>()),
  runGh: async (_args: readonly string[], opts: { cwd: string }) => ({
    stdout: JSON.stringify(h.prs.get(opts.cwd) ?? [])
  })
}))
vi.mock('../src/main/gc/gc-transcripts', async (orig) => ({
  ...(await orig<typeof import('../src/main/gc/gc-transcripts')>()),
  fsTranscriptProbe: () => ({
    listProjectDirs: async () => {
      if (h.transcriptsUnreadable) throw new Error('EACCES')
      return []
    },
    readIndex: async () => null,
    listJsonl: async () => [],
    cwdOf: async () => null
  })
}))
vi.mock('../src/main/gc/shelve-manifest-shell', async (orig) => {
  const real = await orig<typeof import('../src/main/gc/shelve-manifest-shell')>()
  return {
    ...real,
    readShelveManifest: async (repoPath: string) => {
      h.manifestReads.push(repoPath)
      if (h.manifestFails) throw new Error('EIO')
      return real.readShelveManifest(repoPath)
    }
  }
})
vi.mock('../src/main/gc/gc-orphan-shell', () => ({ realOrphanSource: async () => [] }))
vi.mock('../src/main/gc/gc-exhaust-shell', () => ({
  gatherArchives: async () => undefined,
  gatherTrash: async () => undefined
}))
vi.mock('../src/main/containers/containers-shell', () => ({
  inspectAll: async () => {
    throw Object.assign(new Error('docker: command not found'), { code: 'ENOENT' })
  },
  runDocker: async () => ({ stdout: '' })
}))
import { setBotSource } from '../src/main/gc/gc-bots'
import { gatherGc, type GcGathered } from '../src/main/gc/gc-scan-shell'
import { createGatherer, type Gatherer } from '../src/main/gc/gc-gatherer'
import { createCycleState } from '../src/main/gc/gc-cycle'
import {
  defaultGcPrefs,
  normalizeGcPrefs,
  withPrBinding,
  withWorktreeRestored,
  type GcPrefs,
  type PrBinding
} from '../src/main/gc/gc-prefs'
import type { WorktreeBundle } from '../src/main/gc/bundle-core'
import { forgetItems, scanAll } from '../src/main/reaper/scanner-shell'
import { SHELVED_FILE, writeShelved } from '../src/main/gc/shelve-store'
import { mkRealTmp } from './helpers/tmp'

// The Scheduler gives the list of bots; here nobody has one.
setBotSource(async () => ({ bots: [], automations: [] }))

// Real git processes and real gathers; coverage instrumentation slows them further.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const HOUR = 3_600_000
const DAY = 24 * HOUR
const BRANCH = 'feat/PROJ-231-wave-1'

let root = ''
let repo = ''
let wt = ''
let prefs: GcPrefs
let notices: Array<{ title: string; description: string }>
let archiveCalls: string[][]
/** Refused at commit, or archived with a process that has not ended yet. */
let archiving: 'done' | 'refused' | 'lingers'
let duringArchive: () => void

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  }).trim()

/** A repo with a pushed `main`, pinned in Harnu. */
function makeRepo(name: string): string {
  const dir = path.join(root, name)
  const origin = path.join(root, `${name}.git`)
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
  execFileSync('git', ['init', '-q', '-b', 'main', dir])
  git(dir, 'remote', 'add', 'origin', origin)
  writeFileSync(path.join(dir, 'base.txt'), 'base')
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', 'base')
  git(dir, 'push', '-q', '-u', 'origin', 'main')
  h.repos.push(dir)
  return dir
}

/** A linked worktree on a new, pushed branch with one commit of its own. */
function addWorktree(of: string, dir: string, branch: string): void {
  git(of, 'worktree', 'add', '-q', '-b', branch, dir)
  commitIn(dir, branch)
}

function commitIn(dir: string, branch: string): void {
  writeFileSync(path.join(dir, `${branch.replace(/\W/g, '-')}.txt`), branch)
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', branch)
  git(dir, 'push', '-q', '-u', 'origin', branch)
}

const tipOf = (dir: string): string => git(dir, 'rev-parse', 'HEAD')
const iso = (ms: number): string => new Date(ms).toISOString()

/** A row as `gh pr list` prints it. */
function prRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number: 48,
    state: 'OPEN',
    headRefName: BRANCH,
    baseRefName: 'main',
    headRefOid: tipOf(wt),
    mergeCommit: null,
    mergedAt: null,
    closedAt: null,
    reviewDecision: null,
    statusCheckRollup: [],
    ...over
  }
}

const mergedRow = (at: number): Record<string, unknown> =>
  prRow({
    state: 'MERGED',
    mergedAt: iso(at),
    closedAt: iso(at),
    mergeCommit: { oid: tipOf(repo) }
  })
const closedRow = (at: number): Record<string, unknown> =>
  prRow({ state: 'CLOSED', closedAt: iso(at) })

const bindingOf = (over: Partial<PrBinding> = {}): PrBinding => ({
  path: wt,
  branch: BRANCH,
  repoPath: repo,
  prNumber: 48,
  sessionId: 'opener-1',
  at: Date.now() - DAY,
  ...over
})

const bind = (b: PrBinding): void => {
  prefs = { ...prefs, prBindings: { ...prefs.prBindings, [b.path]: b } }
}

/** The opener, open in the worktree and idle since `at`. */
function openIdle(at: number, sessionId = 'opener-1'): void {
  const session: FakeSession = { sessionId, fileMtime: at }
  h.fleet = [{ path: wt, sessions: [session] }]
  h.live.add(sessionId)
}

/** A gatherer over the real `gatherGc`; `during` runs once the gather has read everything. */
function makeGatherer(during: () => void = () => undefined): Gatherer {
  return createGatherer({
    prefs: () => prefs,
    persistPrefs: async (next) => {
      prefs = next
    },
    gatherGc: async (...args) => {
      const g = await gatherGc(...args)
      during()
      return g
    },
    state: createCycleState(),
    leftovers: { get: () => ({ version: 1, projects: {} }), set: () => undefined },
    feed: () => undefined,
    now: () => Date.now(),
    // As the real archive does: the session leaves the sidebar and its process ends.
    archiveSessions: async (ids) => {
      archiveCalls.push(ids)
      duringArchive()
      if (archiving === 'refused') return { archived: new Set(), running: new Set() }
      if (archiving === 'lingers') return { archived: new Set(ids), running: new Set(ids) }
      for (const id of ids) h.live.delete(id)
      return { archived: new Set(ids), running: new Set() }
    },
    activity: (n) => notices.push(n)
  })
}

const gather = (during?: () => void): Promise<GcGathered> => makeGatherer(during).gather()

const bundleOf = (g: GcGathered): WorktreeBundle => g.bundles.find((b) => b.item.path === wt)!

beforeEach(() => {
  root = mkRealTmp('harnu-pr-binding-')
  h.userData = path.join(root, 'userdata')
  mkdirSync(h.userData)
  h.repos = []
  h.prs = new Map()
  h.fleet = []
  h.live = new Set()
  h.transcriptsUnreadable = false
  h.manifestReads = []
  h.manifestFails = false
  notices = []
  archiveCalls = []
  archiving = 'done'
  duringArchive = () => undefined
  const d = defaultGcPrefs()
  prefs = {
    ...d,
    autopilot: true,
    firstReportAcknowledged: true,
    shelve: { ...d.shelve, enabled: true, firstReportAcknowledged: true }
  }
  repo = makeRepo('www')
  wt = path.join(root, 'PROJ-231-wave-1')
  addWorktree(repo, wt, BRANCH)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('an unreadable transcripts folder (nothing can say what ran in a worktree)', () => {
  it('keeps a merged worktree in review and archives nobody', async () => {
    const mergedAt = Date.now() - HOUR
    h.prs.set(repo, [mergedRow(mergedAt)])
    bind(bindingOf())
    openIdle(mergedAt - HOUR)
    await scanAll({ force: true })

    h.transcriptsUnreadable = true
    const withOpener = await gather()
    expect(archiveCalls).toEqual([])
    expect(bundleOf(withOpener).bucket).toBe('review')

    // The same with nobody in there: the release must not lift the hold.
    h.fleet = []
    h.live.clear()
    const alone = await gather()
    expect(bundleOf(alone).bucket).toBe('review')
    expect(bundleOf(alone).reason?.detail).toContain('transcripts folder')

    // Once it can be read again, the release does what it promises.
    h.transcriptsUnreadable = false
    expect(bundleOf(await gather()).bucket).toBe('ready')
  })

  it('archives nobody and marks no early shelve for a closed PR', async () => {
    const closedAt = Date.now() - HOUR
    h.prs.set(repo, [closedRow(closedAt)])
    bind(bindingOf())
    openIdle(closedAt - HOUR)
    await scanAll({ force: true })

    h.transcriptsUnreadable = true
    const held = await gather()
    expect(archiveCalls).toEqual([])
    expect(bundleOf(held).earlyShelve).toBeUndefined()

    h.transcriptsUnreadable = false
    const open = await gather()
    expect(archiveCalls).toEqual([['opener-1']])
    expect(bundleOf(open).earlyShelve?.prNumber).toBe(48)
  })
})

describe('a repo that delegates its worktrees (WORKTREE.md create/remove)', () => {
  const closeWithIdleOpener = async (): Promise<void> => {
    const closedAt = Date.now() - HOUR
    h.prs.set(repo, [closedRow(closedAt)])
    bind(bindingOf())
    openIdle(closedAt - HOUR)
    await scanAll({ force: true })
  }

  it('keeps the opener of a closed PR: shelving would refuse the worktree anyway', async () => {
    writeFileSync(path.join(repo, 'WORKTREE.md'), '---\ncreate: bin/worktree new\n---\n')
    await closeWithIdleOpener()
    const g = await gather()
    expect(archiveCalls).toEqual([])
    expect(bundleOf(g).session).toBe('open-idle')
  })

  it('keeps the opener when the manifest cannot be read', async () => {
    await closeWithIdleOpener()
    h.manifestFails = true
    await gather()
    expect(archiveCalls).toEqual([])
  })

  it('reads the manifest once per repo, and only when an opener would be archived', async () => {
    // Two closed PRs in one repo, each with its idle opener.
    const other = path.join(root, 'PROJ-347-wave-2')
    addWorktree(repo, other, 'PROJ-347-wave-2')
    const closedAt = Date.now() - HOUR
    h.prs.set(repo, [
      closedRow(closedAt),
      {
        ...closedRow(closedAt),
        number: 49,
        headRefName: 'PROJ-347-wave-2',
        headRefOid: tipOf(other)
      }
    ])
    bind(bindingOf())
    bind(bindingOf({ path: other, branch: 'PROJ-347-wave-2', prNumber: 49, sessionId: 'opener-2' }))
    openIdle(closedAt - HOUR)
    h.fleet.push({ path: other, sessions: [{ sessionId: 'opener-2', fileMtime: closedAt - HOUR }] })
    h.live.add('opener-2')
    await scanAll({ force: true })
    await gather()
    expect(archiveCalls.flat().sort()).toEqual(['opener-1', 'opener-2'])
    expect(h.manifestReads).toEqual([repo])

    // Nobody left to archive: nothing to ask the manifest for.
    h.manifestReads = []
    await gather()
    expect(h.manifestReads).toEqual([])
  })
})

describe('a binding recorded after the last scan', () => {
  const NEXT = 'feat/PROJ-231-wave-2'
  /** The session starts a second branch in the same worktree and opens its PR: the hook records it. */
  const secondPr = (): PrBinding => {
    git(wt, 'switch', '-q', '-c', NEXT)
    commitIn(wt, NEXT)
    return bindingOf({ branch: NEXT, prNumber: 49, at: Date.now() })
  }
  /** Past the millisecond of the last `Date.now()`, so "newer" is never a tie. */
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5))

  it('survives a gather on the older scan, and is read once a scan sees its branch', async () => {
    await scanAll({ force: true })
    await tick()
    const second = secondPr()
    bind(second)
    await gather()
    expect(prefs.prBindings[wt]).toEqual(second)

    h.prs.set(repo, [prRow({ number: 49, headRefName: NEXT })])
    await tick()
    await scanAll({ force: true })
    expect(bundleOf(await gather()).pr).toEqual({ number: 49, state: 'OPEN' })
    expect(prefs.prBindings[wt]).toEqual(second)
  })

  it('is dropped by a newer scan that still shows another branch', async () => {
    bind(secondPr())
    git(wt, 'switch', '-q', BRANCH)
    await tick()
    await scanAll({ force: true })
    await gather()
    expect(prefs.prBindings).toEqual({})
  })

  it('is not dropped by a later rescan of another repo', async () => {
    const other = makeRepo('api-gateway')
    await scanAll({ force: true })
    await tick()
    const second = secondPr()
    bind(second)
    await tick()
    await scanAll({ force: true, repoPaths: [other] })
    await gather()
    expect(prefs.prBindings[wt]).toEqual(second)

    // The same scoped rescan, of its own repo: this one did look, and by then the branch is back.
    git(wt, 'switch', '-q', BRANCH)
    await scanAll({ force: true, repoPaths: [repo] })
    await gather()
    expect(prefs.prBindings).toEqual({})
  })

  it('is not deleted in the place of the one a running gather judged', async () => {
    // The first binding is outdated: the worktree moved to another branch before the scan.
    bind(bindingOf())
    const second = secondPr()
    await scanAll({ force: true })
    await gather(() => bind(second))
    expect(prefs.prBindings[wt]).toEqual(second)
  })
})

describe('a worktree in the middle of a rebase', () => {
  it('keeps its binding while detached, and is released once it is back on its branch', async () => {
    // `main` and the worktree change the same file, so the rebase stops on a conflict.
    writeFileSync(path.join(wt, 'base.txt'), 'theirs')
    git(wt, 'commit', '-q', '-am', 'theirs')
    git(wt, 'push', '-q')
    writeFileSync(path.join(repo, 'base.txt'), 'ours')
    git(repo, 'commit', '-q', '-am', 'ours')
    git(repo, 'push', '-q')
    h.prs.set(repo, [mergedRow(Date.now() - HOUR)])
    const bound = bindingOf()
    bind(bound)

    expect(() => git(wt, 'rebase', 'main')).toThrow()
    await scanAll({ force: true })
    const during = bundleOf(await gather())
    expect(during.item.kind).toBe('detached-worktree')
    expect(during.pr).toBeUndefined()
    expect(during.bucket).not.toBe('ready')
    expect(prefs.released).toEqual({})
    expect(notices).toEqual([])
    expect(prefs.prBindings[wt]).toEqual(bound)

    git(wt, 'rebase', '--abort')
    await scanAll({ force: true })
    const after = bundleOf(await gather())
    expect(after.pr).toEqual({ number: 48, state: 'MERGED' })
    expect(after.bucket).toBe('ready')
    expect(Object.keys(prefs.released)).toEqual([after.item.id])
  })
})

describe('the binding of a shelved worktree', () => {
  const storeFile = (): string => path.join(h.userData, SHELVED_FILE)

  /** What a shelve leaves: the folder gone, the branch kept, and the worktree on the shelved list. */
  async function shelve(): Promise<void> {
    const headSha = tipOf(wt)
    git(repo, 'worktree', 'remove', '--force', wt)
    forgetItems(new Set([`${repo}::worktree::${BRANCH}`]))
    await writeShelved(storeFile(), {
      version: 1,
      entries: [
        {
          id: `${repo}::worktree::${BRANCH}`,
          repoPath: repo,
          worktreePath: wt,
          branch: BRANCH,
          headSha,
          namespace: 'refs/archive/x',
          shelvedAt: Date.now(),
          idleDays: 4,
          reason: 'Shelved',
          freedBytes: null
        }
      ]
    })
  }

  let open: Record<string, unknown>
  beforeEach(async () => {
    open = prRow()
    bind(bindingOf())
    h.prs.set(repo, [open])
    await scanAll({ force: true })
    await shelve()
  })

  it('stays while its PR is open', async () => {
    await scanAll({ force: true })
    await gather()
    expect(prefs.prBindings[wt]?.prNumber).toBe(48)
  })

  it.each(['CLOSED', 'MERGED'])('goes once the PR is known %s', async (state) => {
    // Until a scan has read it, the last known state stands.
    h.prs.set(repo, [{ ...open, state, closedAt: iso(Date.now()) }])
    await gather()
    expect(prefs.prBindings[wt]?.prNumber).toBe(48)

    await scanAll({ force: true })
    await gather()
    expect(prefs.prBindings).toEqual({})
  })

  it('stays while nothing says what became of the PR', async () => {
    h.prs.set(repo, [])
    await scanAll({ force: true })
    await gather()
    expect(prefs.prBindings[wt]?.prNumber).toBe(48)
  })

  it('stays while the shelved list cannot be read', async () => {
    writeFileSync(storeFile(), '{ "version": 1, "entr')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await scanAll({ force: true })
    await gather()
    warn.mockRestore()
    expect(prefs.prBindings[wt]?.prNumber).toBe(48)
  })

  it('goes when the worktree was really cleaned, its PR open or not', async () => {
    await writeShelved(storeFile(), { version: 1, entries: [] })
    await scanAll({ force: true })
    await gather()
    expect(prefs.prBindings).toEqual({})
  })

  /** What a restore leaves: the folder back on its branch, the entry forgotten, the time recorded. */
  async function restore(): Promise<number> {
    git(repo, 'worktree', 'add', '-q', wt, BRANCH)
    await writeShelved(storeFile(), { version: 1, entries: [] })
    const at = Date.now()
    prefs = withWorktreeRestored(prefs, wt, at)
    return at
  }

  it('still releases the restored worktree when its PR merges later', async () => {
    await scanAll({ force: true })
    await gather()
    const restoredAt = await restore()
    h.prs.set(repo, [mergedRow(restoredAt + 1)])
    await scanAll({ force: true })
    expect(bundleOf(await gather()).bucket).toBe('ready')
    expect(notices.map((n) => n.title)).toEqual([
      `PR #48 merged: released \`${BRANCH}\` for cleanup.`
    ])
  })

  it.each(['CLOSED', 'MERGED'])(
    'does not act on a PR that became %s while the worktree was shelved',
    async (state) => {
      // It ended on GitHub, but no scan had read that when the operator brought the folder back.
      const ended = Date.now()
      await restore()
      h.prs.set(repo, [state === 'CLOSED' ? closedRow(ended) : mergedRow(ended)])
      await gather()
      expect(prefs.prBindings[wt]?.prNumber).toBe(48)

      await scanAll({ force: true })
      const g = await gather()
      expect(bundleOf(g).earlyShelve).toBeUndefined()
      expect(prefs.released).toEqual({})
      expect(notices).toEqual([])
      expect(prefs.prBindings).toEqual({})
    }
  )

  it('does not shelve again a folder brought back by hand, its entry still on the list', async () => {
    git(repo, 'worktree', 'add', '-q', wt, BRANCH)
    h.prs.set(repo, [closedRow(Date.now())])
    await scanAll({ force: true })
    expect(bundleOf(await gather()).earlyShelve).toBeUndefined()
    expect(prefs.prBindings).toEqual({})
  })
})

describe('the notice for an archived opener', () => {
  const ARCHIVED = `PR #48 closed without merging: archived the session that opened it.`

  async function closedWithIdleOpener(): Promise<void> {
    const closedAt = Date.now() - HOUR
    h.prs.set(repo, [closedRow(closedAt)])
    bind(bindingOf())
    openIdle(closedAt - HOUR)
    await scanAll({ force: true })
  }

  it('says the opener of a closed PR was archived, whatever becomes of the shelve', async () => {
    await closedWithIdleOpener()
    await gather()
    // No shelving cycle ran here: the archive alone is told, once.
    expect(notices.map((n) => n.title)).toEqual([ARCHIVED])
    expect(notices[0]!.description).toContain('opener-1')
    await gather()
    expect(notices).toHaveLength(1)
  })

  it('says nothing when the archive was refused', async () => {
    await closedWithIdleOpener()
    archiving = 'refused'
    const g = await gather()
    expect(archiveCalls).toHaveLength(1)
    expect(notices).toEqual([])
    expect(bundleOf(g).session).toBe('open-idle')
  })

  it('tells of an archive whose process has not ended, and still counts the session', async () => {
    await closedWithIdleOpener()
    archiving = 'lingers'
    const g = await gather()
    expect(notices.map((n) => n.title)).toEqual([ARCHIVED])
    expect(bundleOf(g).session).toBe('open-idle')
  })
})

describe('an opener the operator restored', () => {
  const endedAt = Date.now() - HOUR
  const lastUsed = endedAt - HOUR

  async function ended(row: (at: number) => Record<string, unknown>): Promise<void> {
    h.prs.set(repo, [row(endedAt)])
    bind(bindingOf())
    openIdle(lastUsed)
    await scanAll({ force: true })
  }

  it.each([
    ['merged', mergedRow],
    ['closed', closedRow]
  ] as const)('is not archived again for the same %s PR', async (_why, row) => {
    await ended(row)
    await gather()
    expect(archiveCalls).toEqual([['opener-1']])
    expect(notices).toHaveLength(1)

    // Back in the sidebar with its process running, and nothing new in its transcript. The prefs go
    // through the file, as they do over a restart.
    prefs = normalizeGcPrefs(JSON.parse(JSON.stringify(prefs)))
    openIdle(lastUsed)
    const g = await gather()
    expect(archiveCalls).toHaveLength(1)
    expect(notices).toHaveLength(1)
    // Today's rules: an open idle session keeps the worktree.
    expect(bundleOf(g).session).toBe('open-idle')
    expect(bundleOf(g).bucket).not.toBe('ready')
  })

  it('is tried again when the archive did not happen', async () => {
    await ended(closedRow)
    archiving = 'refused'
    await gather()
    archiving = 'done'
    await gather()
    expect(archiveCalls).toHaveLength(2)
    expect(notices).toHaveLength(1)
  })

  it('can be archived for the next PR it opens from the worktree', async () => {
    await ended(closedRow)
    await gather()
    h.prs.set(repo, [{ ...closedRow(endedAt), number: 49 }])
    prefs = withPrBinding(prefs, bindingOf({ prNumber: 49 }))
    openIdle(lastUsed)
    await scanAll({ force: true })
    await gather()
    expect(archiveCalls).toHaveLength(2)

    // The same PR recorded again (`gh pr create` prints the URL of the one that exists) is not new.
    prefs = withPrBinding(prefs, bindingOf({ prNumber: 49, at: Date.now() }))
    openIdle(lastUsed)
    await gather()
    expect(archiveCalls).toHaveLength(2)
  })

  it('is spared when it opened another PR while the gather ran', async () => {
    await ended(closedRow)
    const second = bindingOf({ prNumber: 49, at: Date.now() })
    const g = await gather(() => bind(second))
    expect(archiveCalls).toEqual([])
    expect(notices).toEqual([])
    expect(bundleOf(g).session).toBe('open-idle')
    expect(prefs.prBindings[wt]).toEqual(second)
  })

  it('leaves a binding recorded while the archive ran as it is', async () => {
    await ended(closedRow)
    const second = bindingOf({ prNumber: 49, at: Date.now() })
    duringArchive = () => bind(second)
    await gather()
    expect(prefs.prBindings[wt]).toEqual(second)
  })

  it('does not bring back a binding dropped while the archive ran', async () => {
    await ended(closedRow)
    duringArchive = () => {
      prefs = { ...prefs, prBindings: {} }
    }
    await gather()
    expect(prefs.prBindings).toEqual({})
  })
})
