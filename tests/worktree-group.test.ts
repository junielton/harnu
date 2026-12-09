// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick } from 'vue'
import { i18n } from '@renderer/i18n'
import Sidebar from '../src/renderer/src/components/Sidebar.vue'
import { useSessionsStore, type Session } from '../src/renderer/src/stores/sessions'
import { useSettingsStore } from '../src/renderer/src/stores/settings'
import { useGcStore } from '../src/renderer/src/stores/gc'
import { defaultGcPrefs } from '../src/main/gc/gc-prefs'
import type { GcSnapshot } from '../src/main/gc/gc-wire'
import type { FolderEntry } from '../src/preload'
import {
  STATE_FAILED,
  STATE_NEEDS_INPUT,
  STATE_WORKING,
  groupRailState,
  splitWorktreeGroup
} from '../src/renderer/src/lib/worktree-group'
import { buildSidebarTree } from '../src/renderer/src/lib/sidebar-tree'

/**
 * Sidebar tree switches, slice S-2 (spec 2026-12-09-sidebar-tree-switches): behind Group worktrees under main, every
 * checkout but `main`, the idle worktrees row and Shelved fold under one "Worktrees · N" disclosure row, and behind
 * Show state on the Worktrees row that row carries the rail of the worst session inside. Neutral vocabulary only.
 */

const APP = '/w/org-a/api-gateway'
const WT_FEAT = '/w/org-a/wt/PROJ-231-rate-limit'
const WT_POOL = '/w/org-a/wt/PROJ-232-redis-pool'
const WT_IDLE_A = '/w/org-a/wt/PROJ-198-health-checks'
const WT_IDLE_B = '/w/org-a/wt/PROJ-199-cache-warmup'
const REPO_ID = `${APP}/.git`
const PORTAL = '/w/org-b/portal'
const PORTAL_FEAT = '/w/org-b/wt/PROJ-400-login'
const PORTAL_ID = `${PORTAL}/.git`
const PLAIN = '/w/org-b/example-web'
const GROUP_KEY = `repo:${REPO_ID}`
const OPEN_KEY = 'om2tab.worktreeGroupsOpen'

const DAY = 86_400_000

function session(id: string, path: string): Session {
  const now = new Date().toISOString()
  return {
    sessionId: id,
    fullPath: `${path}/${id}.jsonl`,
    fileMtime: 1,
    firstPrompt: '',
    summary: `Summary ${id}`,
    messageCount: 1,
    created: now,
    modified: now,
    gitBranch: 'feat/branch-on-session',
    projectPath: path,
    isSidechain: false,
    status: 'idle',
    resumable: true,
    bridged: false,
    agents: []
  } as unknown as Session
}

function entry(path: string, sessions: Session[], over: Partial<FolderEntry> = {}): FolderEntry {
  return {
    path,
    alias: path.split('/').pop() ?? path,
    gitBranch: '',
    sessions: sessions as unknown as FolderEntry['sessions'],
    ...over
  } as FolderEntry
}

const checkout = (
  repoId: string,
  main: string,
  path: string,
  branch: string,
  sessions: Session[]
): FolderEntry =>
  entry(path, sessions, { repoId, gitBranch: branch, isMainWorktree: path === main })

/** Repo A: main, two worktrees with sessions, two idle ones. Repo B: main and one worktree. One plain folder. */
function disk(): FolderEntry[] {
  return [
    checkout(REPO_ID, APP, APP, 'main', [session('main-1', APP)]),
    checkout(REPO_ID, APP, WT_FEAT, 'PROJ-231-rate-limit', [
      session('feat-1', WT_FEAT),
      session('feat-2', WT_FEAT)
    ]),
    checkout(REPO_ID, APP, WT_POOL, 'PROJ-232-redis-pool', [session('pool-1', WT_POOL)]),
    checkout(REPO_ID, APP, WT_IDLE_A, 'PROJ-198-health-checks', []),
    checkout(REPO_ID, APP, WT_IDLE_B, 'PROJ-199-cache-warmup', []),
    checkout(PORTAL_ID, PORTAL, PORTAL, 'main', [session('portal-main', PORTAL)]),
    checkout(PORTAL_ID, PORTAL, PORTAL_FEAT, 'PROJ-400-login', [
      session('portal-feat', PORTAL_FEAT)
    ]),
    entry(PLAIN, [session('plain-1', PLAIN)])
  ]
}

function installWindow(): void {
  const folders = disk()
  ;(window as unknown as { api: unknown }).api = {
    foldersLoad: vi.fn(async () => folders),
    userProjectsList: vi.fn(async () => ({
      projects: folders.map((d) => ({
        path: d.path,
        alias: d.alias,
        addedAt: new Date().toISOString(),
        worktrees: []
      })),
      hiddenPaths: []
    })),
    orchestratorListArmed: vi.fn(async () => []),
    probeGit: vi.fn(async () => []),
    getPathForFile: vi.fn(() => null),
    worktreeMdProbe: vi.fn(async () => ({ manifestPath: '', exists: false, repoRoot: APP })),
    userProjectsListBornFromCandidates: vi.fn(async () => [])
  }
}

function shelve(repoPath: string, branch: string): GcSnapshot['shelved'][number] {
  return {
    id: `${repoPath}::branch::${branch}`,
    repoPath,
    worktreePath: `/w/org-a/wt/${branch}`,
    branch,
    headSha: 'abc123',
    namespace: 'refs/archive/x',
    shelvedAt: Date.now() - 9 * DAY,
    idleDays: 11,
    reason: 'Shelved',
    freedBytes: null
  } as unknown as GcSnapshot['shelved'][number]
}

function snapshot(shelved: GcSnapshot['shelved']): GcSnapshot {
  return {
    scannedAt: Date.now(),
    bundles: [],
    orphanVolumes: [],
    orphanTranscripts: [],
    stackLeftovers: [],
    docker: { buildCacheReclaimableBytes: null, danglingImages: null, orphanVolumesHidden: null },
    prefs: defaultGcPrefs(),
    lastCycle: null,
    nextCycleAt: null,
    nextClean: null,
    backgroundScan: false,
    archives: { repos: [], retentionDays: 30, total: { count: 0, bytes: 0 } },
    trash: { entries: [], totalBytes: 0 },
    shelved
  } as unknown as GcSnapshot
}

interface Boot {
  group?: boolean
  rail?: boolean
  shelved?: number
}

let wrappers: VueWrapper[] = []

async function boot({ group = true, rail = false, shelved = 1 }: Boot = {}): Promise<{
  w: VueWrapper
  store: ReturnType<typeof useSessionsStore>
}> {
  installWindow()
  const settings = useSettingsStore()
  settings.sidebarGroupWorktrees = group
  settings.sidebarWorktreeRail = rail
  useGcStore().snapshot = snapshot(
    Array.from({ length: shelved }, (_, i) => shelve(APP, `PROJ-34${i}-wave-${i}`))
  )
  const store = useSessionsStore()
  await store.reloadModel()
  for (const f of store.folders) f.expanded = true
  const w = mount(Sidebar, { global: { plugins: [i18n] }, attachTo: document.body })
  wrappers.push(w)
  await flushPromises()
  return { w, store }
}

const block = (w: VueWrapper, path: string): ReturnType<VueWrapper['get']> => {
  const found = w
    .findAll('[data-tree-folder]')
    .find((n) => (n.attributes('data-tree-paths') ?? '').split('|').includes(path))
  if (!found) throw new Error(`no tree folder holds ${path}`)
  return found
}

const groupOf = (w: VueWrapper, path = APP): ReturnType<VueWrapper['find']> =>
  block(w, path).find('[data-worktree-group]')
const rowOf = (w: VueWrapper, path = APP): ReturnType<VueWrapper['get']> =>
  groupOf(w, path).get('[data-worktree-group-row]')
const headOf = (w: VueWrapper, path = APP): ReturnType<VueWrapper['get']> =>
  groupOf(w, path).get('[data-worktree-group-head]')

/** Set the state every session of a checkout reports (the dot the ring and the rail read). */
async function state(
  store: ReturnType<typeof useSessionsStore>,
  path: string,
  value: string,
  only?: string
): Promise<void> {
  for (const s of store.folders.find((f) => f.path === path)!.sessions) {
    if (!only || s.sessionId === only) s.taskState = value as never
  }
  await nextTick()
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  Element.prototype.scrollIntoView = () => {}
})

afterEach(() => {
  for (const w of wrappers) w.unmount()
  wrappers = []
  document.body.innerHTML = ''
  delete (window as unknown as { api?: unknown }).api
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('groups all but main', () => {
  it('draws main first and every other checkout, the idle row and Shelved inside one folded group', async () => {
    const { w } = await boot()
    const repo = block(w, APP)

    expect(repo.findAll('[data-worktree-group]')).toHaveLength(1)
    const group = groupOf(w)
    // main is a plain checkout row above the group, never inside it.
    const main = repo.get(`[data-checkout-row][data-checkout-path="${APP}"]`)
    expect(group.find(`[data-checkout-path="${APP}"]`).exists()).toBe(false)
    expect(
      main.element.compareDocumentPosition(group.element) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()

    // Every other checkout, the idle worktrees row and the Shelved section live inside the group's body.
    const body = group.get('[data-worktree-group-body]')
    for (const path of [WT_FEAT, WT_POOL]) {
      expect(body.find(`[data-checkout-row][data-checkout-path="${path}"]`).exists(), path).toBe(
        true
      )
    }
    expect(body.find('[data-idle-row]').exists()).toBe(true)
    expect(body.find('[data-shelved-section]').exists()).toBe(true)
    // Nothing of them is drawn outside the body.
    for (const path of [WT_FEAT, WT_POOL]) {
      expect(
        repo
          .findAll(`[data-checkout-path="${path}"]`)
          .every((n) => body.element.contains(n.element))
      ).toBe(true)
    }
    expect(repo.findAll('[data-idle-row]').every((n) => body.element.contains(n.element))).toBe(
      true
    )

    // Folded by default.
    expect(rowOf(w).attributes('aria-expanded')).toBe('false')
    expect(body.attributes('data-open')).toBe('false')
    expect(body.attributes('inert')).toBeDefined()
  })

  it('opens and folds from the row', async () => {
    const { w } = await boot()
    await rowOf(w).trigger('click')
    expect(rowOf(w).attributes('aria-expanded')).toBe('true')
    expect(groupOf(w).get('[data-worktree-group-body]').attributes('data-open')).toBe('true')
    // jsdom has no `inert` property, so Vue writes the attribute: "false" is the open value there.
    expect(groupOf(w).get('[data-worktree-group-body]').attributes('inert')).toBe('false')
    await rowOf(w).trigger('click')
    expect(rowOf(w).attributes('aria-expanded')).toBe('false')
  })

  it('leaves the tree exactly as it was with the switch off', async () => {
    const { w } = await boot({ group: false, rail: false })
    expect(w.find('[data-worktree-group]').exists()).toBe(false)
    const repo = block(w, APP)
    const order = repo.findAll('[data-checkout-row]').map((n) => n.attributes('data-checkout-path'))
    expect(order).toEqual([APP, WT_FEAT, WT_POOL])
    expect(repo.find('[data-idle-row]').exists()).toBe(true)
    expect(repo.find('[data-shelved-section]').exists()).toBe(true)
  })

  it('draws no group for a repo whose only checkout is main, or for a plain folder', async () => {
    const { w } = await boot({ shelved: 0 })
    // Repo B has one worktree, so it groups; a plain folder has no checkout rows to group.
    expect(groupOf(w, PORTAL).exists()).toBe(true)
    expect(block(w, PLAIN).find('[data-worktree-group]').exists()).toBe(false)
  })

  it('splits a tree into main and the rest in the pure helper', () => {
    const f = (path: string, main = false): never =>
      ({ path, alias: path, repoId: REPO_ID, gitBranch: path, isMainWorktree: main }) as never
    const main = f('main', true)
    const feat = f('feat')
    const idle = f('idle')
    const gone = { id: 'x' }
    const tree = buildSidebarTree(
      [
        {
          kind: 'folder-group',
          source: 'repo',
          id: REPO_ID,
          key: GROUP_KEY,
          label: 'repo',
          folders: [main, feat, idle],
          shelved: [gone],
          expanded: true
        } as never
      ],
      { order: [main, feat, idle], aliasFromBranchPaths: new Set(), hasRows: (x) => x === feat }
    )
    const split = splitWorktreeGroup(tree[0])!
    expect(split.main).toEqual([main])
    expect(split.rest).toEqual([feat])
    expect(split.idle).toEqual([idle])
    expect(split.shelved).toBe(1)
    expect(split.count).toBe(3)
  })

  it('has no group when the repo lists no main checkout, or nothing besides main', () => {
    const f = (path: string, main = false): never =>
      ({ path, alias: path, repoId: REPO_ID, gitBranch: path, isMainWorktree: main }) as never
    const main = f('main', true)
    const feat = f('feat')
    const lone = buildSidebarTree([main], {
      order: [main],
      aliasFromBranchPaths: new Set(),
      hasRows: () => true
    })
    expect(splitWorktreeGroup(lone[0])).toBeNull()
    const headless = buildSidebarTree(
      [
        {
          kind: 'folder-group',
          source: 'repo',
          id: REPO_ID,
          key: GROUP_KEY,
          label: 'repo',
          folders: [feat],
          expanded: true
        } as never
      ],
      { order: [feat], aliasFromBranchPaths: new Set(), hasRows: () => true }
    )
    expect(splitWorktreeGroup(headless[0])).toBeNull()
  })
})

describe('count', () => {
  it('reads WORKTREES · N, counting the other checkouts, the idle worktrees and the shelved ones', async () => {
    const { w } = await boot({ shelved: 1 })
    const row = rowOf(w)
    expect(row.get('[data-worktree-group-label]').text()).toBe('Worktrees')
    // 2 other checkouts + 2 idle + 1 shelved.
    expect(row.get('[data-worktree-group-count]').text()).toBe('5')
    expect(row.attributes('title')).toBe('5 worktrees')
  })

  it('drops the shelved ones when none is shelved, and keeps the total when an idle worktree wakes up', async () => {
    const { w, store } = await boot({ shelved: 0 })
    expect(rowOf(w).get('[data-worktree-group-count]').text()).toBe('4')
    // An idle worktree that gets a session moves to the checkouts: the total does not change.
    store.folders.find((f) => f.path === WT_IDLE_A)!.sessions.push(session('late-1', WT_IDLE_A))
    await nextTick()
    await flushPromises()
    expect(rowOf(w).get('[data-worktree-group-count]').text()).toBe('4')
  })
})

describe('collapse and persist', () => {
  it('persists the open state per repo, in localStorage, and restores it after a restart', async () => {
    const { w, store } = await boot()
    expect(store.isWorktreeGroupOpen(GROUP_KEY)).toBe(false)
    await rowOf(w).trigger('click')
    expect(store.isWorktreeGroupOpen(GROUP_KEY)).toBe(true)
    expect(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]')).toEqual([GROUP_KEY])
    // Another repo's group is its own state.
    expect(store.isWorktreeGroupOpen(`repo:${PORTAL_ID}`)).toBe(false)
    expect(rowOf(w, PORTAL).attributes('aria-expanded')).toBe('false')

    // A fresh store over the same storage is the next app launch.
    setActivePinia(createPinia())
    expect(useSessionsStore().isWorktreeGroupOpen(GROUP_KEY)).toBe(true)
  })

  it('folds the group in the collapse-all cycle, and opens it again in the expand-all step', async () => {
    const { w, store } = await boot()
    await rowOf(w).trigger('click')
    expect(store.isWorktreeGroupOpen(GROUP_KEY)).toBe(true)

    // Level 0 is the fully folded end of the cycle.
    store.setCollapseLevel(0)
    await flushPromises()
    expect(store.isWorktreeGroupOpen(GROUP_KEY)).toBe(false)
    expect(rowOf(w).attributes('aria-expanded')).toBe('false')
    expect(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]')).toEqual([])

    // Level 2 expands everything, groups included, so the Shelved section it opens is not left hidden.
    store.setCollapseLevel(2)
    await flushPromises()
    expect(store.isWorktreeGroupOpen(GROUP_KEY)).toBe(true)
  })

  it('opens the group when a session inside it is revealed', async () => {
    const { store } = await boot()
    expect(store.isWorktreeGroupOpen(GROUP_KEY)).toBe(false)
    store.select('feat-1')
    await flushPromises()
    expect(store.isWorktreeGroupOpen(GROUP_KEY)).toBe(true)
    // A session on main sits outside the group: revealing it opens nothing for the other repo.
    store.select('portal-main')
    await flushPromises()
    expect(store.isWorktreeGroupOpen(`repo:${PORTAL_ID}`)).toBe(false)
  })

  it('holds the group open while a text filter is typed, and ignores the toggle then', async () => {
    const { store } = await boot()
    store.filterQuery = 'PROJ'
    await nextTick()
    expect(store.isWorktreeGroupOpen(GROUP_KEY)).toBe(true)
    store.toggleWorktreeGroup(GROUP_KEY)
    expect(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]')).toEqual([])
  })

  it('walks the group with the keyboard: the row, then its children only while open', async () => {
    const { store } = await boot()
    const ids = (): string[] =>
      store.sidebarCursorRows.map((r) => `${r.cursor.kind}:${r.cursor.id}`)
    expect(ids()).toContain(`group:worktrees:${GROUP_KEY}`)
    expect(ids()).not.toContain(`folder:${WT_FEAT}`)
    store.toggleWorktreeGroup(GROUP_KEY)
    await nextTick()
    expect(ids()).toContain(`folder:${WT_FEAT}`)
    // main stays above the group row.
    expect(ids().indexOf(`folder:${APP}`)).toBeLessThan(
      ids().indexOf(`group:worktrees:${GROUP_KEY}`)
    )
  })
})

describe('worst state rail', () => {
  it('paints the worst state inside the group: failed, then needs input, then working', async () => {
    const { w, store } = await boot({ rail: true })
    const rail = (): string | undefined => headOf(w).attributes('data-group-rail')

    expect(rail()).toBeUndefined()
    await state(store, WT_POOL, 'working')
    expect(rail()).toBe('working')
    await state(store, WT_FEAT, 'needs-input', 'feat-1')
    expect(rail()).toBe('needs-input')
    await state(store, WT_FEAT, 'failed', 'feat-2')
    expect(rail()).toBe('failed')
    // Gone with the state: back to none when every session is idle again.
    await state(store, WT_POOL, 'completed')
    await state(store, WT_FEAT, 'completed')
    expect(rail()).toBeUndefined()
  })

  it('does not count main, and keeps each child checkout on its own rail', async () => {
    const { w, store } = await boot({ rail: true })
    await state(store, APP, 'failed')
    expect(headOf(w).attributes('data-group-rail')).toBeUndefined()
    await state(store, WT_FEAT, 'needs-input')
    expect(headOf(w).attributes('data-group-rail')).toBe('needs-input')
    const child = block(w, APP)
      .get(`[data-checkout-path="${WT_FEAT}"]`)
      .element.closest('[data-checkout-group]')!
    expect(child.getAttribute('data-group-rail')).toBe('needs-input')
    // The rail wraps only the group row, so the child groups are not inside it.
    expect(headOf(w).find('[data-checkout-row]').exists()).toBe(false)
  })

  it('draws no rail while the state switch is off', async () => {
    const { w, store } = await boot({ rail: false })
    await state(store, WT_FEAT, 'failed')
    expect(headOf(w).attributes('data-group-rail')).toBeUndefined()
  })

  it('ranks the states in the pure helper', () => {
    expect(groupRailState([])).toBeUndefined()
    expect(groupRailState([0, 0])).toBeUndefined()
    expect(groupRailState([STATE_WORKING])).toBe('working')
    expect(groupRailState([STATE_WORKING, STATE_NEEDS_INPUT])).toBe('needs-input')
    expect(groupRailState([STATE_NEEDS_INPUT | STATE_WORKING, STATE_FAILED])).toBe('failed')
    expect(groupRailState([STATE_FAILED | STATE_NEEDS_INPUT])).toBe('failed')
  })
})
