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

  it('stays listed with a terminal pane in it or under it', () => {
    const c = ctx({ terminalFolders: new Set([`${WT}/api`]) })
    expect(classifyFolder(goneFolder([]), c)).toBe('active')
  })

  it('leaves as before when nothing runs', () => {
    expect(classifyFolder(goneFolder([row('s', { status: 'active' })]), ctx())).toBe('stale')
    const dead = goneFolder([row('s', { synthetic: true, taskState: 'failed' })])
    expect(classifyFolder(dead, ctx())).toBe('stale')
  })
})

let disk: FolderEntry[]
let projectRemoved: (e: { slug: string }) => void

beforeEach(() => {
  setActivePinia(createPinia())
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
      userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: [] })),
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
