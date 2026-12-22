// @vitest-environment jsdom
/**
 * BUG-13, the sidebar half: a folder main no longer lists stays on screen while something runs in
 * it. These are the doors that never ask main to remove anything: a reload after the folder is
 * gone from disk, the transcripts of a project being deleted, and a queued session main has not
 * been asked to start yet.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick } from 'vue'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { classifyFolder, type ClassifyCtx } from '../src/renderer/src/stores/folder-zones'
import { encodePathToSlug } from '../src/renderer/src/lib/folder-slug'
import type { FolderEntry } from '../src/preload'

const WT = '/home/u/org/api-gateway/.claude/worktrees/PROJ-231'
const IDS: Array<[string, string]> = [
  ['Claude', 'sess-claude'],
  ['Copilot', 'copilot:abc'],
  ['Antigravity', 'antigravity:def']
]

const ctx = (over: Partial<ClassifyCtx> = {}): ClassifyCtx => ({
  nowMs: Date.now(),
  activeWindowMs: 1000,
  hiddenPaths: new Set(),
  livePtySessionIds: new Set(),
  ...over
})
const goneFolder = (sessions: Array<Record<string, unknown>>): never =>
  ({ path: WT, pinned: false, diskExists: false, sessions }) as never
const row = (sessionId: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  sessionId,
  status: 'idle',
  modified: '2020-01-01T00:00:00.000Z',
  ...over
})

describe('a folder gone from disk in the sidebar zones', () => {
  it.each(IDS)('stays listed with a running %s session', (_name, id) => {
    const c = ctx({ livePtySessionIds: new Set([id]) })
    expect(classifyFolder(goneFolder([row(id)]), c)).toBe('active')
  })

  it.each(IDS)('stays listed with a starting %s session', (_name, id) => {
    expect(classifyFolder(goneFolder([row(id, { synthetic: true })]), ctx())).toBe('active')
  })

  it('stays listed with a terminal pane in it or under it, once held', () => {
    const c = ctx({ terminalFolders: new Set([`${WT}/api`]) })
    expect(classifyFolder({ ...(goneFolder([]) as object), held: true } as never, c)).toBe('active')
  })

  it('leaves as before when nothing runs', () => {
    expect(classifyFolder(goneFolder([row('s', { status: 'active' })]), ctx())).toBe('stale')
    const dead = goneFolder([row('s', { synthetic: true, taskState: 'failed' })])
    expect(classifyFolder(dead, ctx())).toBe('stale')
  })
})

describe('an old folder above a terminal (finding 4)', () => {
  const old = (diskExists: boolean, pinned = false): never =>
    ({ path: '/home/u', pinned, diskExists, sessions: [row('old')] }) as never
  const below = ctx({ terminalFolders: new Set(['/home/u/org/api-gateway']) })

  it.each([true, false])('does not come into the list (still on disk: %s)', (diskExists) => {
    expect(classifyFolder(old(diskExists), ctx())).toBe('stale')
    expect(classifyFolder(old(diskExists), below)).toBe('stale')
  })

  it('does not come into the list with no session at all', () => {
    const empty = { path: '/home/u', pinned: false, diskExists: true, sessions: [] } as never
    expect(classifyFolder(empty, below)).toBe('stale')
  })
})

let disk: FolderEntry[]
let pinnedList: Array<Record<string, unknown>>
let projectRemoved: (e: { slug: string }) => void
let sessionRemoved: (e: { slug: string; sessionId: string }) => void
let worktreesChanged: (e: { repoId: string; entries: Array<Record<string, unknown>> }) => void
let ptyExit: () => void

beforeEach(() => {
  setActivePinia(createPinia())
  pinnedList = []
  disk = [
    {
      path: WT,
      alias: 'PROJ-231',
      gitBranch: '',
      sessions: [
        { ...row('sess-old'), projectPath: WT, firstPrompt: 'x', summary: 'x', agents: [] }
      ]
    } as unknown as FolderEntry
  ]
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {
      // A copy per call, as IPC gives: a shared array would carry one store's rows into the next.
      foldersLoad: vi.fn(async () => structuredClone(disk)),
      userProjectsList: vi.fn(async () => ({
        projects: structuredClone(pinnedList),
        hiddenPaths: []
      })),
      onSessionRemoved: (cb: typeof sessionRemoved) => {
        sessionRemoved = cb
        return () => {}
      },
      onPtyExit: (_ptyId: string, cb: () => void) => {
        ptyExit = cb
        return () => {}
      },
      onWorktreesChanged: (cb: typeof worktreesChanged) => {
        worktreesChanged = cb
        return () => {}
      },
      orchestratorListArmed: vi.fn(async () => []),
      approvalsList: vi.fn(async () => []),
      tabLayoutsGet: vi.fn(async () => null),
      onProjectRemoved: (cb: (e: { slug: string }) => void) => {
        projectRemoved = cb
        return () => {}
      }
    } as Record<string, unknown>,
    // Everything else: a subscription or a fire-and-forget call.
    {
      get: (t, k: string) =>
        k in t ? t[k] : k.startsWith('on') ? () => () => {} : async () => null
    }
  )
})

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 400))

/** A booted store whose one folder holds a disk session and `extra`. */
async function boot(extra: Record<string, unknown>): Promise<ReturnType<typeof useSessionsStore>> {
  const store = useSessionsStore()
  await store.init()
  await settle()
  store.folders[0].sessions.push({ ...extra, projectPath: WT } as never)
  return store
}

const rowIds = (store: ReturnType<typeof useSessionsStore>): string[] | undefined =>
  store.folders.find((f) => f.path === WT)?.sessions.map((s) => s.sessionId)

/** Each thing that holds a row: how to add it, and whether it has a live PTY. */
const HOLDERS: Array<[string, Record<string, unknown>, boolean]> = [
  ['a running Claude session', row('sess-claude'), true],
  ['a running Copilot session', row('copilot:abc'), true],
  ['a running Antigravity session', row('antigravity:def'), true],
  ['a running folder terminal', row('shellterm-1', { isShellTerminal: true }), true],
  ['a starting session', row('synthetic-1', { synthetic: true }), false]
]

async function hold(
  extra: Record<string, unknown>,
  live: boolean
): Promise<ReturnType<typeof useSessionsStore>> {
  const store = await boot(extra)
  if (live) store.registerLiveSession(extra.sessionId as string)
  return store
}

describe('the sidebar rows of a folder that is gone', () => {
  it.each(HOLDERS)('a reload that no longer lists it keeps %s', async (_name, extra, live) => {
    const store = await hold(extra, live)
    disk = []
    await store.reloadModel()
    // Only what still runs is carried; the finished row goes with the folder.
    expect(rowIds(store)).toEqual([extra.sessionId])
  })

  it.each(HOLDERS)('deleting its transcripts keeps %s', async (_name, extra, live) => {
    const store = await hold(extra, live)
    disk = []
    projectRemoved({ slug: encodePathToSlug(WT) })
    await settle()
    expect(rowIds(store)).toEqual([extra.sessionId])
  })

  it('a reload drops it once the process ends', async () => {
    const store = await hold(row('sess-claude'), true)
    disk = []
    await store.reloadModel()
    store.unregisterLiveSession('sess-claude')
    await store.reloadModel()
    expect(rowIds(store)).toBeUndefined()
  })

  it('a removal from main keeps a session queued to start', async () => {
    const store = await hold(row('synthetic-1', { synthetic: true }), false)
    store.onFolderRemoved({ path: WT })
    expect(rowIds(store)).toContain('synthetic-1')
  })

  it('a removal from main still drops an idle folder at once', async () => {
    const store = await boot(row('synthetic-2', { synthetic: true, taskState: 'failed' }))
    store.onFolderRemoved({ path: WT })
    expect(rowIds(store)).toBeUndefined()
  })

  it('a pane terminal holds the folder through a reload', async () => {
    const store = await boot(row('sess-other'))
    const helpers = useHelpersStore()
    const paneId = helpers.addShellHelper(WT, WT)
    await nextTick()
    disk = []
    await store.reloadModel()
    expect(rowIds(store)).toEqual([])

    helpers.removeHelper(WT, paneId)
    await nextTick()
    await store.reloadModel()
    expect(rowIds(store)).toBeUndefined()
  })
})

const REPO = '/home/u/org/api-gateway'
const GIT = `${REPO}/.git`
const listing = (...paths: string[]): Array<Record<string, unknown>> =>
  paths.map((path) => ({ path, branch: 'b', isMainWorktree: path === REPO }))
const later = (): Promise<void> => new Promise((r) => setTimeout(r, 900))

/** A booted store where git lists `WT`, a worktree with no session of its own. */
async function gitListed(): Promise<ReturnType<typeof useSessionsStore>> {
  const now = new Date().toISOString()
  disk = [
    {
      path: REPO,
      alias: 'api-gateway',
      gitBranch: 'main',
      repoId: GIT,
      isMainWorktree: true,
      diskExists: true,
      sessions: [{ ...row('m', { modified: now }), created: now, projectPath: REPO, agents: [] }]
    } as unknown as FolderEntry
  ]
  const store = useSessionsStore()
  await store.init()
  await later()
  worktreesChanged({ repoId: GIT, entries: listing(REPO, WT) })
  await nextTick()
  return store
}

const onScreen = (store: ReturnType<typeof useSessionsStore>): boolean => {
  const folder = store.folders.find((f) => f.path === WT)
  if (!folder) return false
  const zone = classifyFolder(folder, {
    ...ctx({ activeWindowMs: 60_000 }),
    terminalFolders: new Set([...useHelpersStore().byWorktree.keys()].filter(hasPane))
  })
  return zone !== 'stale'
}
const hasPane = (path: string): boolean => !!useHelpersStore().byWorktree.get(path)?.panes.length

describe('git stops listing a worktree (finding 1)', () => {
  it.each([WT, `${WT}/api`])(
    'a terminal pane in %s holds it until the last one ends',
    async (cwd) => {
      const store = await gitListed()
      const helpers = useHelpersStore()
      const paneId = helpers.addShellHelper(cwd, cwd)
      await nextTick()

      worktreesChanged({ repoId: GIT, entries: listing(REPO) })
      await later()
      expect(onScreen(store)).toBe(true)

      // A later reload keeps it too.
      await store.reloadModel()
      expect(onScreen(store)).toBe(true)

      helpers.removeHelper(cwd, paneId)
      await later()
      expect(store.folders.some((f) => f.path === WT)).toBe(false)
    }
  )

  const claudePane = {
    id: 'pane-claude',
    type: 'claude',
    cwd: WT,
    ratio: 0,
    sessionId: 'sess-beside'
  } as never

  it('a Claude pane beside the folder holds it too, once it has a process', async () => {
    const store = await gitListed()
    useHelpersStore().restorePanes(WT, [claudePane])
    // What the pane does when it mounts and launches.
    useHelpersStore().setPaneProcess('pane-claude', true)
    await nextTick()
    worktreesChanged({ repoId: GIT, entries: listing(REPO) })
    await later()
    expect(onScreen(store)).toBe(true)
  })

  it.each([
    ['Claude', claudePane],
    ['terminal', { id: 'pane-shell', type: 'shell', cwd: WT, ratio: 0 } as never]
  ])('a %s pane put back after a restart and never launched does not hold it', async (_n, pane) => {
    const store = await gitListed()
    useHelpersStore().restorePanes(WT, [pane])
    await nextTick()
    worktreesChanged({ repoId: GIT, entries: listing(REPO) })
    await nextTick()
    expect(store.folders.some((f) => f.path === WT)).toBe(false)
  })

  it('an agent terminal whose shell main started holds it, though its pane never mounts', async () => {
    const store = await gitListed()
    useHelpersStore().addShellHelper(WT, WT, {
      origin: 'agent',
      terminal: {
        paneId: 'term-agent',
        ptyId: 'pty-agent',
        ownerSessionId: null,
        spawnedAt: Date.now()
      }
    })
    await nextTick()
    worktreesChanged({ repoId: GIT, entries: listing(REPO) })
    await nextTick()
    expect(store.folders.some((f) => f.path === WT)).toBe(true)
  })

  it.each([
    ['whose launch failed', (id: string) => useHelpersStore().setPaneProcess(id, false)],
    [
      'whose process ended at once',
      (id: string) => {
        useHelpersStore().watchPaneForExit(WT, id, 'pty-x')
        ptyExit()
      }
    ]
  ])('a pane %s does not hold it', async (_name, end) => {
    const store = await gitListed()
    const paneId = useHelpersStore().addShellHelper(WT, WT)
    await nextTick()
    end(paneId)
    await nextTick()
    worktreesChanged({ repoId: GIT, entries: listing(REPO) })
    await nextTick()
    expect(store.folders.some((f) => f.path === WT)).toBe(false)
  })

  it('with nothing running it goes at once', async () => {
    const store = await gitListed()
    worktreesChanged({ repoId: GIT, entries: listing(REPO) })
    await nextTick()
    expect(store.folders.some((f) => f.path === WT)).toBe(false)
  })

  it('a worktree with old sessions, gone on the next read, stays for its terminal', async () => {
    const store = await gitListed()
    disk = [
      ...disk,
      {
        path: WT,
        alias: 'PROJ-231',
        gitBranch: 'b',
        repoId: GIT,
        diskExists: true,
        sessions: [{ ...row('old'), projectPath: WT, agents: [] }]
      } as unknown as FolderEntry
    ]
    await store.reloadModel()
    useHelpersStore().addShellHelper(WT, WT)
    await nextTick()

    worktreesChanged({ repoId: GIT, entries: listing(REPO) })
    disk[1] = { ...disk[1], diskExists: false }
    await store.reloadModel()
    expect(onScreen(store)).toBe(true)
  })
})

describe('transcripts deleted by hand, with the events the watcher sends (finding 2)', () => {
  const slug = encodePathToSlug(WT)

  it.each([
    ['unpinned', false],
    ['pinned', true]
  ])('a running session keeps its row in a %s folder until it ends', async (_name, pin) => {
    if (pin) pinnedList = [{ path: WT, alias: 'PROJ-231', addedAt: '2026-01-01', worktrees: [] }]
    const store = await hold(row('sess-claude'), true)
    store.folders[0].sessions = store.folders[0].sessions.filter((x) => x.sessionId !== 'sess-old')

    // The order the app sends: the project folder first, then one event per transcript.
    disk = []
    projectRemoved({ slug })
    await later()
    expect(rowIds(store)).toEqual(['sess-claude'])
    sessionRemoved({ slug, sessionId: 'sess-claude' })
    await later()
    expect(rowIds(store)).toEqual(['sess-claude'])

    store.unregisterLiveSession('sess-claude')
    await later()
    expect(rowIds(store) ?? []).toEqual([])
  })

  it('keeps the row beside the other sessions of the folder', async () => {
    const store = await hold(row('sess-claude'), true)
    sessionRemoved({ slug, sessionId: 'sess-claude' })
    await store.reloadModel()
    expect(rowIds(store)).toEqual(['sess-claude', 'sess-old'])
  })

  it('a resume being prepared keeps its row too', async () => {
    const store = await hold(row('sess-claude', { launch: 'pending' }), false)
    disk = []
    projectRemoved({ slug })
    sessionRemoved({ slug, sessionId: 'sess-claude' })
    await later()
    expect(rowIds(store)).toEqual(['sess-claude'])
  })

  it('Delete in Harnu closes the session first, and the row goes', async () => {
    const store = await hold(row('sess-claude'), true)
    store.closeSession('sess-claude')
    sessionRemoved({ slug, sessionId: 'sess-claude' })
    await later()
    expect(rowIds(store)).toEqual(['sess-old'])
  })
})
