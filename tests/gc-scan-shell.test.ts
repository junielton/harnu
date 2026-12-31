import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import * as path from 'node:path'

/**
 * T445 delta 2 (6) — `gatherGc` itself, with its environment mocked: no docker, no git, no
 * electron. What is pinned here is how the gather feeds the release rules: that a release mark
 * reaches `buildBundles`, that a mark is judged "cleaned" only for a repo the Reaper scanned
 * and a folder that is really gone, and that an unreadable folder is never read as gone.
 */

const h = vi.hoisted(() => ({
  userData: '',
  snapshot: null as null | { repos: Array<{ repoPath: string; items: unknown[] }> },
  fateInputs: new Map<string, unknown>(),
  /** When set, the foreign-checkout walk rejects with it (a folder the process cannot read). */
  walkError: null as null | NodeJS.ErrnoException,
  /** Docker CLI present, daemon not answering. False with `dockerIsUnavailable` true = no CLI at all. */
  daemonDown: false,
  /** Read symlinks through the real resolver; by default every path is taken as it is given. */
  realPaths: false
}))

vi.mock('electron', () => ({
  app: { getPath: (): string => h.userData, isPackaged: false },
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../src/main/fleet-model', () => ({ getFleetFolders: async () => [] }))
vi.mock('../src/main/user-projects', () => ({
  readUserProjects: async () => ({ projects: [], hiddenPaths: [] })
}))
vi.mock('../src/main/reaper/scanner-shell', () => ({
  computeFolderSets: async () => ({ live: new Set(), inUse: new Set() }),
  lastFateInputs: () => h.fateInputs,
  lastRepoScans: () => new Map(),
  lastSnapshot: () => h.snapshot,
  listAllWorktreePaths: async () => [],
  listLockedWorktreePaths: async () => []
}))
// Hermetic: the real probe reads ~/.claude/projects, and a runner with ~/.claude but no
// projects folder makes the transcript root unreadable, which (correctly) blocks every ready.
vi.mock('../src/main/gc/gc-transcripts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/gc/gc-transcripts')>()),
  fsTranscriptProbe: () => ({
    listProjectDirs: async () => [],
    readIndex: async () => null,
    listJsonl: async () => [],
    cwdOf: async () => null
  })
}))
// Hermetic: the real source reads ~/.claude/projects and the PTY layer.
vi.mock('../src/main/gc/gc-orphan-shell', () => ({ realOrphanSource: async () => [] }))
vi.mock('../src/main/containers/containers-shell', () => ({
  inspectAll: async () => {
    throw Object.assign(new Error('docker: command not found'), { code: 'ENOENT' })
  },
  runDocker: async () => ({ stdout: '' })
}))
vi.mock('../src/main/containers/containers-journal', () => ({
  journalFile: () => '/nonexistent/journal',
  readJournal: async () => []
}))
vi.mock('../src/main/gc/gc-shell', async (importOriginal) => {
  const { AS_GIVEN } = await import('../src/main/gc/bundle-core')
  return {
    presenceFromSets: () => 'none',
    dockerIsUnavailable: () => true,
    dockerDaemonDown: () => h.daemonDown,
    // Like the real walk: the root must be readable, so a folder that is gone rejects ENOENT.
    findForeignCheckouts: async (p: string) => {
      if (h.walkError) throw h.walkError
      const { promises } = await import('node:fs')
      await promises.readdir(p)
      return []
    },
    resolveRealPaths: async (
      ...args: Parameters<typeof import('../src/main/gc/gc-shell').resolveRealPaths>
    ) =>
      h.realPaths
        ? (await importOriginal<typeof import('../src/main/gc/gc-shell')>()).resolveRealPaths(
            ...args
          )
        : AS_GIVEN
  }
})

import { setBotSource } from '../src/main/gc/gc-bots'
import { gatherGc } from '../src/main/gc/gc-scan-shell'
import { defaultGcPrefs, type GcPrefs } from '../src/main/gc/gc-prefs'
import type { BranchFacts, ReapItem } from '../src/main/reaper/reaper-core'
import { realTmpdir } from './helpers/tmp'

// The Scheduler gives the list of bots; here nobody has one, until a test says so.
beforeEach(() => setBotSource(async () => ({ bots: [], automations: [] })))

// Each test runs real gathers (fs stats, realpaths); coverage instrumentation can slow them.
vi.setConfig({ testTimeout: 30_000 })

const NOW = Date.parse('2026-10-08T12:00:00Z')
const TIP = 'a'.repeat(40)

let root: string
let repo: string
let wt: string

function item(): ReapItem {
  return {
    id: `${repo}::worktree::feat/x`,
    repoPath: repo,
    kind: 'worktree',
    branch: 'feat/x',
    path: wt,
    hidden: false,
    ageDays: 1,
    diskBytes: 10,
    checkpoints: [
      { id: 'pr-merged', state: 'green', detail: new Date(NOW - 3_600_000).toISOString() },
      { id: 'local-clean', state: 'green' }
    ],
    verdict: 'harvestable',
    blockers: [],
    needsRemoteDelete: false,
    untracked: [],
    justifiedBy: 'ancestor',
    hydration: null
  }
}

function facts(): BranchFacts {
  return {
    kind: 'worktree',
    repoPath: repo,
    branch: 'feat/x',
    path: wt,
    hidden: false,
    sessionLive: false,
    trackedDirty: false,
    untracked: [],
    unpushed: false,
    remoteExists: false,
    ancestorOfDefault: true,
    patchIdContained: null,
    tipInPrHead: null,
    prLandedInDefault: null,
    lastCommitAt: null,
    pr: null,
    ghAvailable: true,
    prSetComplete: true,
    prProvenance: 'own-name'
  }
}

/** A prefs with one release mark for the fixture worktree. */
/** `tip` null records none (a legacy mark). */
function released(over: Partial<GcPrefs> = {}, tip: string | null = TIP): GcPrefs {
  const id = item().id
  return {
    ...defaultGcPrefs(),
    released: { [id]: NOW - 60_000 },
    releasedFrom: {
      [id]: { repoPath: repo, path: wt, ...(tip === null ? {} : { localTip: tip }) }
    },
    ...over
  }
}

beforeEach(() => {
  root = mkdtempSync(path.join(realTmpdir(), 'harnu-gc-scan-'))
  h.userData = path.join(root, 'userdata')
  repo = path.join(root, 'org', 'proj', 'www')
  wt = path.join(root, 'trees', 'PROJ-1-x')
  mkdirSync(h.userData, { recursive: true })
  mkdirSync(repo, { recursive: true })
  h.snapshot = null
  h.fateInputs = new Map()
  h.walkError = null
  h.daemonDown = false
  h.realPaths = false
})

afterEach(() => {
  try {
    chmodSync(path.join(root, 'locked'), 0o755)
  } catch {
    /* only exists in the unreadable-folder test */
  }
  rmSync(root, { recursive: true, force: true })
})

describe('gatherGc: a release mark reaches the bundle builder (G3)', () => {
  function scanWithWorktree(): void {
    mkdirSync(wt, { recursive: true })
    h.snapshot = { repos: [{ repoPath: repo, items: [item()] }] }
    h.fateInputs = new Map([[item().id, { facts: facts(), localTip: TIP }]])
  }

  it('a merged worktree inside its grace is in-use without a release and ready with one', async () => {
    scanWithWorktree()
    const plain = await gatherGc({ ...defaultGcPrefs(), graceDays: 2 }, NOW)
    expect(plain.bundles).toHaveLength(1)
    expect(plain.bundles[0]!.bucket).toBe('in-use')

    const withRelease = await gatherGc({ ...released(), graceDays: 2 }, NOW)
    expect(withRelease.bundles[0]!.bucket).toBe('ready')
  })

  it('a mark made at another tip, or with no tip, does not apply', async () => {
    scanWithWorktree()
    const other = await gatherGc({ ...released({}, 'b'.repeat(40)), graceDays: 2 }, NOW)
    expect(other.bundles[0]!.bucket).toBe('in-use')
    const legacy = await gatherGc({ ...released({}, null), graceDays: 2 }, NOW)
    expect(legacy.bundles[0]!.bucket).toBe('in-use')
  })

  it('a mark made at another tip is reported stale', async () => {
    scanWithWorktree()
    const g = await gatherGc({ ...released({}, 'b'.repeat(40)), graceDays: 2 }, NOW)
    expect(g.staleReleases).toEqual([item().id])
  })
})

describe('gatherGc: a bot in a worktree reaches its bundle', () => {
  const gathered = async (): Promise<unknown> => {
    mkdirSync(wt, { recursive: true })
    h.snapshot = { repos: [{ repoPath: repo, items: [item()] }] }
    h.fateInputs = new Map([[item().id, { facts: facts(), localTip: TIP }]])
    return (await gatherGc({ ...released(), graceDays: 2 }, NOW)).bundles[0]
  }
  const ada = (folder: string): void =>
    setBotSource(async () => ({ bots: [{ id: 'b1', name: 'Ada', folder }], automations: [] }))
  const named = { bots: [{ id: 'b1', name: 'Ada', notes: true }], reason: { code: 'bot-home' } }

  it('one that lives in it', async () => {
    expect(await gathered()).toMatchObject({ bucket: 'ready' })
    ada(wt)
    expect(await gathered()).toMatchObject({ bucket: 'review', ...named })
  })

  it('one whose folder is a link to it', async () => {
    h.realPaths = true
    const link = path.join(root, 'link')
    symlinkSync(wt, link)
    ada(link)
    expect(await gathered()).toMatchObject({ bucket: 'review', ...named })
  })

  it('a list that cannot be read', async () => {
    setBotSource(async () => null)
    expect(await gathered()).toMatchObject({ botsUnread: true, reason: { code: 'bots-unread' } })
  })
})

describe('gatherGc: a scan that could not see Docker says so on every bundle', () => {
  function scan(): void {
    mkdirSync(wt, { recursive: true })
    h.snapshot = { repos: [{ repoPath: repo, items: [item()] }] }
    h.fateInputs = new Map([[item().id, { facts: facts(), localTip: TIP }]])
  }

  it('daemon down while scanning: every bundle is blind', async () => {
    scan()
    h.daemonDown = true
    const g = await gatherGc({ ...released(), graceDays: 2 }, NOW)
    expect(g.bundles).toHaveLength(1)
    expect(g.bundles.every((b) => b.dockerBlind === true)).toBe(true)
  })

  it('no Docker CLI at all: nothing to stop, so no bundle is blind', async () => {
    scan()
    const g = await gatherGc({ ...released(), graceDays: 2 }, NOW)
    expect(g.bundles[0]!.bucket).toBe('ready')
    expect(g.bundles[0]!.dockerBlind).toBeUndefined()
  })
})

describe('gatherGc: a cleaned worktree drops its mark, nothing else does (G1, G2)', () => {
  it('drops the mark when the repo was scanned and the folder is gone', async () => {
    h.snapshot = { repos: [{ repoPath: repo, items: [] }] }
    const g = await gatherGc(released(), NOW)
    expect(g.staleReleases).toEqual([item().id])
  })

  it('G2: keeps it when the repo was not part of the scan', async () => {
    h.snapshot = { repos: [{ repoPath: path.join(root, 'other-repo'), items: [] }] }
    const g = await gatherGc(released(), NOW)
    expect(g.staleReleases).toEqual([])
  })

  it('keeps it when there is no Reaper snapshot at all (app start)', async () => {
    h.snapshot = null
    const g = await gatherGc(released(), NOW)
    expect(g.staleReleases).toEqual([])
  })

  it('keeps it when the folder still exists', async () => {
    mkdirSync(wt, { recursive: true })
    h.snapshot = { repos: [{ repoPath: repo, items: [] }] }
    const g = await gatherGc(released(), NOW)
    expect(g.staleReleases).toEqual([])
  })

  it('G1: an unreadable folder is not a gone folder', async () => {
    // Skipped where the process can read through mode 000 (root).
    if (process.getuid?.() === 0) return
    const locked = path.join(root, 'locked')
    mkdirSync(path.join(locked, 'inner'), { recursive: true })
    chmodSync(locked, 0o000)
    h.snapshot = { repos: [{ repoPath: repo, items: [] }] }
    const hidden = path.join(locked, 'inner', 'wt')
    const id = item().id
    const prefs: GcPrefs = {
      ...defaultGcPrefs(),
      released: { [id]: NOW - 1 },
      releasedFrom: { [id]: { repoPath: repo, path: hidden, localTip: TIP } }
    }
    const g = await gatherGc(prefs, NOW)
    chmodSync(locked, 0o755)
    expect(g.staleReleases).toEqual([])
  })
})

describe('gatherGc: no ghost bundles for a folder that is gone (F0)', () => {
  const stale = (): void => {
    // The Reaper's last scan still lists the worktree; the clean job already removed its folder.
    h.snapshot = { repos: [{ repoPath: repo, items: [item()] }] }
    h.fateInputs = new Map([[item().id, { facts: facts(), localTip: TIP }]])
  }

  it('an item whose folder no longer exists is absent, not "needs review"', async () => {
    stale()
    const g = await gatherGc({ ...released(), graceDays: 2 }, NOW)
    expect(g.bundles).toEqual([])
  })

  it('a dangling symlink is not a gone folder: the item stays and needs review', async () => {
    // The link exists, its target does not. Cleanup removes the worktree itself, so a broken
    // link is something to look at, not something already cleaned.
    mkdirSync(path.dirname(wt), { recursive: true })
    symlinkSync(path.join(root, 'nowhere'), wt)
    stale()
    const g = await gatherGc({ ...released(), graceDays: 2 }, NOW)
    expect(g.bundles).toHaveLength(1)
    expect(g.bundles[0]!.bucket).toBe('review')
    // Its release mark is not "cleaned" either.
    expect(g.staleReleases).not.toContain(item().id)
  })

  it('a halted item (it has a failure note) stays even though its folder is gone', async () => {
    stale()
    const g = await gatherGc({ ...released(), graceDays: 2 }, NOW, new Map(), new Set([item().id]))
    expect(g.bundles.map((b) => b.item.id)).toEqual([item().id])
    expect(g.goneItemIds).toEqual([item().id])
  })

  it('a kept gone item is not walked for foreign checkouts', async () => {
    stale()
    h.walkError = Object.assign(new Error('walked a folder that is gone'), { code: 'ENOENT' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await gatherGc({ ...released(), graceDays: 2 }, NOW, new Map(), new Set([item().id]))
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('a failure note for another item keeps nothing else', async () => {
    stale()
    const g = await gatherGc({ ...released(), graceDays: 2 }, NOW, new Map(), new Set(['other']))
    expect(g.bundles).toEqual([])
    expect(g.goneItemIds).toEqual([])
  })

  it('its release mark is still dropped, since the bundle is gone', async () => {
    stale()
    const g = await gatherGc({ ...released(), graceDays: 2 }, NOW)
    expect(g.staleReleases).toEqual([item().id])
  })

  it('one cleaned item among live ones leaves only the live ones', async () => {
    const live = { ...item(), id: `${repo}::worktree::feat/live`, branch: 'feat/live' }
    const livePath = path.join(root, 'trees', 'PROJ-2-live')
    mkdirSync(livePath, { recursive: true })
    live.path = livePath
    h.snapshot = { repos: [{ repoPath: repo, items: [item(), live] }] }
    h.fateInputs = new Map([[live.id, { facts: { ...facts(), path: livePath }, localTip: TIP }]])
    const g = await gatherGc({ ...defaultGcPrefs(), graceDays: 2 }, NOW)
    expect(g.bundles.map((b) => b.item.id)).toEqual([live.id])
  })

  it('a folder that exists but cannot be read is still judged, never dropped as gone', async () => {
    mkdirSync(wt, { recursive: true })
    h.snapshot = { repos: [{ repoPath: repo, items: [item()] }] }
    h.fateInputs = new Map([[item().id, { facts: facts(), localTip: TIP }]])
    h.walkError = Object.assign(new Error(`EACCES: permission denied, scandir '${wt}'`), {
      code: 'EACCES'
    })
    const g = await gatherGc({ ...released(), graceDays: 2 }, NOW)
    expect(g.bundles).toHaveLength(1)
    expect(g.bundles[0]!.bucket).toBe('review')
    expect(g.bundles[0]!.reason?.code).toBe('check-failed')
  })

  it('a failed probe says so in a sentence with the path, never the raw error', async () => {
    mkdirSync(wt, { recursive: true })
    h.snapshot = { repos: [{ repoPath: repo, items: [item()] }] }
    h.fateInputs = new Map([[item().id, { facts: facts(), localTip: TIP }]])
    h.walkError = Object.assign(new Error(`EACCES: permission denied, scandir '${wt}/secret'`), {
      code: 'EACCES'
    })
    const g = await gatherGc({ ...released(), graceDays: 2 }, NOW)
    const detail = g.bundles[0]!.reason!.detail
    expect(detail).toContain(wt)
    expect(detail).not.toMatch(/EACCES|scandir|permission denied/)
    expect(detail).not.toMatch(/lives inside|live inside/)
  })
})
