// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import { nextTick } from 'vue'
import { i18n } from '@renderer/i18n'
import Sidebar from '../src/renderer/src/components/Sidebar.vue'
import { useSessionsStore, type Session } from '../src/renderer/src/stores/sessions'
import { installPaneTabSync } from '../src/renderer/src/lib/pane-tab-sync'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import type { FolderEntry, UserProject } from '../src/preload'
import { encodePathToSlug } from '../src/renderer/src/lib/folder-slug'

/**
 * Sidebar redesign S-5 — Focus on one folder (design.md §6 "Sidebar tree → Focus",
 * spec AC-21 and AC-23). jsdom has no box model: the list width with and without a
 * scrollbar (AC-24) is measured and captured in the running app. Neutral
 * vocabulary only.
 */

// …and no scrollIntoView.
Element.prototype.scrollIntoView ??= () => {}

const APP = '/w/org-a/api-gateway'
const WT = '/w/org-a/wt/PROJ-231-rate-limit'
const WEB = '/w/org-b/example-web'
const PORTAL = '/w/org-b/portal'
const NOTES = '/w/org-b/notes'
const REPO_ID = `${APP}/.git`
const FOCUS_KEY = 'om2tab.sidebarFocus'
const FOCUS_MODE_KEY = 'om2tab.sidebarFocusMode'

// jsdom has no CSS.escape; the sidebar's reveal-and-scroll watches use it.
;(globalThis as unknown as { CSS?: { escape: (value: string) => string } }).CSS ??= {
  escape: (value) => value
}

function session(id: string, path: string): FolderEntry['sessions'][number] {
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
    gitBranch: '',
    projectPath: path,
    isSidechain: false,
    status: 'idle',
    agents: [],
    resumable: true,
    bridged: false
  } as unknown as FolderEntry['sessions'][number]
}

function entry(path: string, ids: string[], over: Partial<FolderEntry> = {}): FolderEntry {
  return {
    path,
    alias: path.split('/').pop() ?? path,
    gitBranch: '',
    sessions: ids.map((id) => session(id, path)),
    ...over
  } as FolderEntry
}

const repo = (path: string, branch: string, ids: string[]): FolderEntry =>
  entry(path, ids, { repoId: REPO_ID, gitBranch: branch, isMainWorktree: path === APP })

/** One repo (main + worktree) and three standalone folders. */
function defaultDisk(): FolderEntry[] {
  return [
    repo(APP, 'main', ['app-1']),
    repo(WT, 'PROJ-231-rate-limit', ['wt-1']),
    entry(WEB, ['web-1']),
    entry(PORTAL, ['portal-1']),
    entry(NOTES, ['notes-1'])
  ]
}

function installWindow(
  disk: FolderEntry[],
  hidden: string[] = [],
  overrides: Record<string, unknown> = {}
): void {
  const projects = disk.map((d) => ({
    path: d.path,
    alias: d.alias,
    addedAt: new Date().toISOString(),
    worktrees: []
  })) as UserProject[]
  let hiddenPaths = [...hidden]
  const base: Record<string, unknown> = {
    foldersLoad: vi.fn(async () => disk),
    userProjectsList: vi.fn(async () => ({ projects, hiddenPaths })),
    userProjectsHide: vi.fn(async (path: string) => {
      hiddenPaths = [...hiddenPaths, path]
      return { projects, hiddenPaths }
    }),
    userProjectsUnhide: vi.fn(async (path: string) => {
      hiddenPaths = hiddenPaths.filter((p) => p !== path)
      return { projects, hiddenPaths }
    }),
    orchestratorListArmed: vi.fn(async () => []),
    // What opening the folder menu probes.
    userProjectsListBornFromCandidates: vi.fn(async () => []),
    worktreeMdProbe: vi.fn(async () => ({ manifestPath: '', exists: false, repoRoot: APP })),
    modesList: vi.fn(async () => []),
    probeGit: vi.fn(async () => []),
    getPathForFile: vi.fn(() => null),
    ...overrides
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(base, {
    get: (target, key: string) => {
      if (key in target) return target[key]
      return key.startsWith('on') ? () => () => {} : vi.fn(async () => null)
    }
  })
}

let wrapper: VueWrapper | null = null
/**
 * The current test's stores. Mounts and lookups name it: every store action makes its own Pinia
 * the global active one, so a late one from an earlier test would otherwise hand them old stores.
 */
let pinia: Pinia
type Store = ReturnType<typeof useSessionsStore>

/** A cold start of the renderer: new stores over whatever `localStorage` holds. */
async function boot(
  disk = defaultDisk(),
  hidden: string[] = [],
  overrides: Record<string, unknown> = {}
): Promise<Store> {
  wrapper?.unmount()
  pinia = createPinia()
  setActivePinia(pinia)
  installWindow(disk, hidden, overrides)
  const store = useSessionsStore()
  wrapper = mount(Sidebar, { global: { plugins: [pinia, i18n] }, attachTo: document.body })
  await store.init()
  for (const f of store.folders) f.expanded = true
  await flushPromises()
  return store
}

const find = (selector: string): HTMLElement | null =>
  wrapper!.element.querySelector<HTMLElement>(selector)
const trees = (): string[] =>
  [...wrapper!.element.querySelectorAll('[data-tree-folder]')].map((el) =>
    (el.getAttribute('data-tree-paths') ?? '').split('|').join(' + ')
  )
const back = (): HTMLElement | null => find('[data-focus-back]')
const header = (path: string): HTMLElement =>
  wrapper!.element.querySelector<HTMLElement>(
    `[data-tree-paths^="${path}"] [data-folder-head]`
  ) as HTMLElement

async function focusFolder(path: string): Promise<void> {
  const store = useSessionsStore(pinia)
  if (!store.sidebarFocusMode) store.toggleSidebarFocusMode()
  store.selectFolder(path)
  await flushPromises()
}

function setState(store: Store, id: string, taskState: Session['taskState']): void {
  const s = store.findSessionById(id)!
  s.taskState = taskState
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  localStorage.clear()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  delete (window as unknown as { api?: unknown }).api
  localStorage.clear()
})

describe('AC-21 Focus on one folder', () => {
  it('focus shows one folder under the back row', async () => {
    const store = await boot()
    setState(store, 'web-1', 'failed')
    setState(store, 'portal-1', 'needs-input')
    await flushPromises()

    expect(trees()).toHaveLength(4)
    expect(back()).toBeNull()

    await focusFolder(APP)

    // Exactly one folder, with both of its checkouts and sessions.
    expect(trees()).toEqual([`${APP} + ${WT}`])
    expect(find('[data-session-id="app-1"]')).not.toBeNull()
    expect(find('[data-session-id="wt-1"]')).not.toBeNull()

    // The back row is the whole sticky button, above the folder, inside the list.
    const row = back()!
    expect(row.tagName).toBe('BUTTON')
    expect(row.classList.contains('sticky')).toBe(true)
    expect(row.closest('[data-dsqa-part="tree"]')).not.toBeNull()
    expect(
      row.compareDocumentPosition(find('[data-tree-folder]')!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(row.querySelector('[data-focus-back-label]')!.textContent!.trim()).toBe('All folders')
    expect(row.querySelector('[data-focus-back-meta]')!.textContent!.trim()).toBe(
      '3 others · 1 needs you · 1 failed'
    )

    row.click()
    await flushPromises()
    expect(back()).toBeNull()
    expect(trees()).toHaveLength(4)
  })

  it('counts live, and says nothing about what is zero', async () => {
    const store = await boot()
    await focusFolder(WEB)
    const meta = (): string => back()!.querySelector('[data-focus-back-meta]')!.textContent!.trim()
    // The repo is one folder, whatever its checkouts.
    expect(meta()).toBe('3 others')

    setState(store, 'app-1', 'needs-input')
    setState(store, 'wt-1', 'failed')
    await flushPromises()
    // A folder counts once, at its hottest session.
    expect(meta()).toBe('3 others · 1 needs you')

    setState(store, 'portal-1', 'needs-input')
    await flushPromises()
    expect(meta()).toBe('3 others · 2 need you')
  })

  it('keeps the folder open with no collapse and no focus button', async () => {
    const store = await boot()
    store.toggleTreeFolder(`repo:${REPO_ID}`)
    await flushPromises()
    await focusFolder(APP)

    expect(find('[data-folder-content]')!.getAttribute('data-open')).toBe('true')
    const head = find('[data-folder-head]')!
    expect(head.querySelector('[data-focus-button]')).toBeNull()
    expect(head.querySelector('[data-value-chevron]')).toBeNull()

    // The arrow cursor cannot fold it either.
    store.keyboardCursor = { kind: 'group', id: `repo:${REPO_ID}` }
    store.cursorLeft()
    await nextTick()
    expect(find('[data-folder-content]')!.getAttribute('data-open')).toBe('true')
  })

  it('walks only the focused folder with the arrow cursor', async () => {
    const store = await boot()
    await focusFolder(NOTES)
    const seen: string[] = []
    for (let i = 0; i < 6; i++) {
      store.cursorDown()
      seen.push(store.keyboardCursor!.id)
    }
    expect([...new Set(seen)]).toEqual([NOTES, 'notes-1'])
  })

  it('folds sessions, then the focused repo, and expands both again without leaving Focus', async () => {
    const store = await boot()
    await focusFolder(APP)
    const collapse = (): HTMLElement => find('[data-collapse-level]')!
    expect(collapse().getAttribute('data-collapse-level')).toBe('2')

    for (const level of ['1', '0', '2']) {
      collapse().click()
      await flushPromises()
      expect(collapse().getAttribute('data-collapse-level')).toBe(level)
      expect(back()).not.toBeNull()
    }
    expect(store.collapseLevel).toBe(2)
  })

  it('keeps showing a focused folder that has gone quiet', async () => {
    await boot()
    await focusFolder(NOTES)
    const old = new Date(Date.now() - 30 * 86_400_000).toISOString()
    const disk = defaultDisk()
    disk[4].sessions[0].modified = old
    // Unpinned, with no recent session: stale, so the full list would not draw it.
    wrapper?.unmount()
    pinia = createPinia()
    setActivePinia(pinia)
    installWindow(disk)
    ;(window.api as unknown as Record<string, unknown>).userProjectsList = vi.fn(async () => ({
      projects: [],
      hiddenPaths: []
    }))
    const store = useSessionsStore()
    wrapper = mount(Sidebar, {
      global: { plugins: [pinia, i18n] },
      attachTo: document.body
    })
    await store.init()
    await flushPromises()

    expect(trees()).toEqual([NOTES])
    back()!.click()
    await flushPromises()
    expect(trees()).not.toContain(NOTES)
  })

  it('keeps Enter and Space on the back row away from the global shortcuts', async () => {
    await boot()
    const reached: string[] = []
    const spy = (e: KeyboardEvent): void => void reached.push(e.key)
    window.addEventListener('keydown', spy)
    const press = (el: Element): void => {
      for (const key of ['Enter', ' ']) {
        el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      }
    }
    await focusFolder(APP)
    press(back()!)
    window.removeEventListener('keydown', spy)
    expect(reached).toEqual([])
  })

  it('returns keyboard focus to the folder name from the back row', async () => {
    await boot()
    await focusFolder(APP)
    back()!.focus()
    back()!.click()
    await flushPromises()
    expect(document.activeElement).toBe(header(APP).querySelector('[data-folder-select]'))
  })

  it('draws each count of the back row on its own', async () => {
    const store = await boot()
    setState(store, 'web-1', 'failed')
    setState(store, 'portal-1', 'needs-input')
    await focusFolder(APP)
    const part = (name: string): string =>
      back()!.querySelector(`[data-focus-back-${name}]`)!.textContent!.trim()
    expect(part('others')).toBe('3 others ·')
    expect(part('needs')).toBe('1 needs you ·')
    expect(part('failed')).toBe('1 failed')
  })

  it('offers no drill-depth button in the toolbar', async () => {
    await boot()
    expect(find('[data-drill-toggle]')).toBeNull()
  })
})

describe('AC-23 Focus follows the selection and survives a restart', () => {
  it('falls back to the first listed folder for an invalid saved target', async () => {
    localStorage.setItem('om2tab.sidebarFocusMode', 'true')
    localStorage.setItem(FOCUS_KEY, '{"kind":"folder"}')
    const store = await boot()
    expect(trees()).toHaveLength(1)
    expect(store.sidebarFocus).toBe(store.sidebarTree[0].primary.path)
  })

  it('falls back to the first listed folder when the restored target no longer exists', async () => {
    await boot()
    await focusFolder(PORTAL)
    expect(localStorage.getItem(FOCUS_KEY)).toBe(JSON.stringify(PORTAL))

    const store = await boot(defaultDisk().filter((folder) => folder.path !== PORTAL))
    expect(back()).not.toBeNull()
    expect(trees()).toHaveLength(1)
    expect(store.sidebarFocus).toBe(store.sidebarTree[0].primary.path)
  })

  it('keeps Focus when an agent spawn takes an empty selection', async () => {
    const store = await boot()
    await focusFolder(APP)
    store.selectFolder(APP)

    store.insertAgentSession({
      syntheticId: 'synthetic-agent',
      correlationId: 'corr-agent',
      folderPath: WEB
    })
    await flushPromises()

    expect(store.selectedId).toBe('synthetic-agent')
    expect(back()).not.toBeNull()
    expect(trees()).toHaveLength(1)

    // The operator picking that session deliberately moves Focus.
    store.select('synthetic-agent')
    await flushPromises()
    expect(trees()).toEqual([WEB])
  })

  it('keeps Focus when a selected new session takes its real id', async () => {
    let added: (event: { slug: string; sessionId: string }) => void = () => {}
    const store = await boot(defaultDisk(), [], {
      onSessionAdded: (cb: typeof added) => {
        added = cb
        return () => {}
      }
    })
    store.createNewSession(WEB)
    await flushPromises()
    // Reveal another folder without replacing the selection that is about to get its real ID.
    store.toggleSidebarFocusMode()
    store.revealFolder(APP)
    await flushPromises()

    added({ slug: encodePathToSlug(WEB), sessionId: 'web-real' })
    await flushPromises()

    expect(store.selectedId).toBe('web-real')
    expect(back()).not.toBeNull()
  })

  it('does not forget the focused folder when the folders fail to load', async () => {
    localStorage.setItem('om2tab.sidebarFocusMode', 'true')
    localStorage.setItem(FOCUS_KEY, JSON.stringify(PORTAL))
    wrapper?.unmount()
    wrapper = null
    pinia = createPinia()
    setActivePinia(pinia)
    installWindow(defaultDisk(), [], {
      foldersLoad: vi.fn(async () => {
        throw new Error('scan failed')
      })
    })
    const store = useSessionsStore()

    await expect(store.init()).rejects.toThrow('scan failed')
    await flushPromises()

    expect(store.sidebarFocus).toBe(PORTAL)
    expect(localStorage.getItem(FOCUS_KEY)).toBe(JSON.stringify(PORTAL))
  })

  it('moves to the first listed folder when the current folder is dismissed', async () => {
    const store = await boot()
    await focusFolder(PORTAL)
    await store.dismissFolder(PORTAL)
    await flushPromises()
    expect(trees()).toHaveLength(1)
    expect(store.sidebarFocus).toBe(store.sidebarTree[0].primary.path)
    expect(store.sidebarFocus).not.toBe(PORTAL)
    await store.unhideFolder(PORTAL)
    await flushPromises()
    expect(store.sidebarFocus).not.toBe(PORTAL)
  })
})

describe('Global Focus mode', () => {
  const toggle = (): HTMLButtonElement =>
    wrapper!.get('[data-sidebar-focus-toggle]').element as HTMLButtonElement

  it('keeps a legacy focused folder and saves the enabled mode on upgrade', async () => {
    localStorage.setItem(FOCUS_KEY, JSON.stringify(PORTAL))
    const store = await boot()

    expect(store.sidebarFocusMode).toBe(true)
    expect(trees()).toEqual([PORTAL])
    expect(localStorage.getItem(FOCUS_MODE_KEY)).toBe('true')
  })

  it('starts with Focus off and records the default when nothing was saved', async () => {
    const store = await boot()

    expect(store.sidebarFocusMode).toBe(false)
    expect(back()).toBeNull()
    expect(trees()).toHaveLength(4)
    expect(localStorage.getItem(FOCUS_MODE_KEY)).toBe('false')
  })

  it('toggles around the selected session and remembers the mode across restarts', async () => {
    let store = await boot()
    store.select('wt-1')
    await flushPromises()
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(toggle().title).toContain('Ctrl+Alt+F')

    toggle().click()
    await flushPromises()
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(trees()).toEqual([`${APP} + ${WT}`])

    store = await boot()
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(store.sidebarFocus).toBe(APP)

    toggle().click()
    await flushPromises()
    expect(trees()).toHaveLength(4)
    await boot()
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(back()).toBeNull()
  })

  it('starts at the first folder and lets All folders pick another with the mode still on', async () => {
    await boot()
    const first = trees()[0]
    toggle().click()
    await flushPromises()
    expect(trees()).toEqual([first])

    back()!.click()
    await flushPromises()
    expect(trees()).toHaveLength(4)
    expect(toggle().getAttribute('aria-pressed')).toBe('true')

    header(PORTAL).querySelector<HTMLElement>('[data-folder-select]')!.click()
    await flushPromises()
    expect(trees()).toEqual([PORTAL])
    expect(back()).not.toBeNull()
  })

  it.each([
    ['session selection', (store: Store) => store.select('web-1')],
    ['session activation', (store: Store) => store.activateSession('web-1')],
    ['session jump', (store: Store) => store.jumpToSession('web-1')],
    ['folder jump', (store: Store) => store.jumpToFolder(WEB)]
  ] as const)('follows %s to another folder', async (_entry, select) => {
    localStorage.setItem('om2tab.sidebarFocusMode', 'true')
    localStorage.setItem(FOCUS_KEY, JSON.stringify(APP))
    const store = await boot()
    expect(store.sidebarFocus).toBe(APP)
    select(store)
    await flushPromises()
    expect(trees()).toEqual([WEB])
    expect(back()).not.toBeNull()
  })

  it('follows session back and forward', async () => {
    localStorage.setItem('om2tab.sidebarFocusMode', 'true')
    localStorage.setItem(FOCUS_KEY, JSON.stringify(APP))
    const store = await boot()
    store.select('app-1')
    await flushPromises()
    store.select('web-1')
    await flushPromises()
    store.goBack()
    await flushPromises()
    expect(trees()).toEqual([`${APP} + ${WT}`])
    store.goForward()
    await flushPromises()
    expect(trees()).toEqual([WEB])
  })

  it('holds Focus through agent selections and ID hydration, then follows an operator reselect', async () => {
    localStorage.setItem('om2tab.sidebarFocusMode', 'true')
    localStorage.setItem(FOCUS_KEY, JSON.stringify(APP))
    let added: (event: { slug: string; sessionId: string }) => void = () => {}
    const store = await boot(defaultDisk(), [], {
      onSessionAdded: (cb: typeof added) => {
        added = cb
        return () => {}
      }
    })
    store.selectFolder(APP)
    store.insertAgentSession({
      syntheticId: 'synthetic-agent',
      correlationId: 'corr-agent',
      folderPath: WEB
    })
    await flushPromises()
    expect(store.selectedId).toBe('synthetic-agent')
    expect(store.sidebarFocus).toBe(APP)

    const synthetic = store.createNewSession(NOTES)!
    store.selectFolder(APP)
    store.selectShown(synthetic)
    await flushPromises()
    expect(store.sidebarFocus).toBe(APP)

    added({ slug: encodePathToSlug(NOTES), sessionId: 'notes-real' })
    await flushPromises()
    expect(store.selectedId).toBe('notes-real')
    expect(store.sidebarFocus).toBe(APP)

    store.activateSession('notes-real')
    await flushPromises()
    expect(trees()).toEqual([NOTES])
  })
})

describe('Global Focus operator entry points', () => {
  function restoreMode(): void {
    localStorage.setItem('om2tab.sidebarFocusMode', 'true')
    localStorage.setItem(FOCUS_KEY, JSON.stringify(APP))
  }

  it('follows a folder reveal without selecting a session', async () => {
    restoreMode()
    const store = await boot()
    store.select('app-1')
    store.revealFolder(WEB)
    await flushPromises()

    expect(store.selectedId).toBe('app-1')
    expect(trees()).toEqual([WEB])
  })

  it('follows the resumed session when it opens to the side of another folder', async () => {
    restoreMode()
    const store = await boot()
    installPaneTabSync()
    store.select('app-1')
    useHelpersStore(pinia).addResumeHelper(APP, 'web-1', WEB)
    await flushPromises()

    expect(store.selectedId).toBe('web-1')
    expect(trees()).toEqual([WEB])
  })

  it('keeps Focus when an agent resumes another folder’s session to the side', async () => {
    restoreMode()
    const store = await boot()
    installPaneTabSync()
    store.select('app-1')
    useHelpersStore(pinia).addResumeHelper(APP, 'web-1', WEB, { origin: 'agent' })
    await flushPromises()

    const layout = useTabsStore(pinia).layoutOf(APP)
    expect(Object.values(layout.tabs)).toContainEqual(
      expect.objectContaining({ kind: 'session', target: 'web-1', openedBy: 'agent' })
    )
    expect(trees()).toEqual([`${APP} + ${WT}`])
    expect(store.selectedId).toBe('app-1')
  })

  it('falls back when a previously focused dismissed folder is unhidden and hidden again', async () => {
    restoreMode()
    const store = await boot()
    await store.dismissFolder(WEB)
    store.activateSession('web-1')
    await flushPromises()
    expect(trees()).toEqual([WEB])

    await store.unhideFolder(WEB)
    await flushPromises()
    expect(trees()).toEqual([WEB])

    await store.dismissFolder(WEB)
    await flushPromises()
    expect(store.sidebarFocusMode).toBe(true)
    expect(trees()).toEqual([store.sidebarTree[0].paths.join(' + ')])
    expect(trees()).not.toContain(WEB)
  })

  it('shows a selected dismissed folder in Focus and preserves its dismissal across reload', async () => {
    restoreMode()
    const store = await boot(defaultDisk(), [WEB])
    store.activateSession('web-1')
    await flushPromises()

    expect(trees()).toEqual([WEB])
    expect(find('[data-session-id="web-1"]')).not.toBeNull()
    expect(store.dismissedFolders.map((folder) => folder.path)).toContain(WEB)

    const restarted = await boot(defaultDisk(), [WEB])
    expect(trees()).toEqual([WEB])
    back()!.click()
    await flushPromises()
    expect(trees()).toHaveLength(3)
    expect(trees()).not.toContain(WEB)

    restarted.select('web-1')
    await flushPromises()
    expect(trees()).toEqual([WEB])
    restarted.toggleSidebarFocusMode()
    await flushPromises()
    expect(trees()).not.toContain(WEB)
  })
})

const openTrees = (store: Store): string[] =>
  store.sidebarTree.filter((tree) => tree.open).map((tree) => tree.key)

describe('BUG-340 All folders leaves every folder collapsed', () => {
  it('collapses every folder, the focused one included', async () => {
    const store = await boot()
    await focusFolder(APP)

    back()!.click()
    await flushPromises()

    expect(trees()).toHaveLength(4)
    expect(openTrees(store)).toEqual([])
    const bodies = [...wrapper!.element.querySelectorAll('[data-folder-content]')]
    expect(bodies.map((body) => body.getAttribute('data-open'))).toEqual(Array(4).fill('false'))
  })

  it('collapses a focused folder that has no git', async () => {
    const store = await boot()
    await focusFolder(WEB)

    back()!.click()
    await flushPromises()

    expect(openTrees(store)).toEqual([])
  })
})

const GROUP_KEY = `repo:${REPO_ID}`
const stored = (key: string, values: string[]): void =>
  localStorage.setItem(key, JSON.stringify(values))

/** What an earlier Collapse sessions plus a hand-opened worktree list leave behind. */
function persistWrongShape(): void {
  stored('om2tab.checkoutsFolded', [APP])
  stored('om2tab.worktreeGroupsOpen', [GROUP_KEY])
  stored('om2tab.idleWorktreesOpen', [GROUP_KEY])
  stored('om2tab.shelvedSectionsOpen', [GROUP_KEY])
}

function expectMainOpenWorktreesCollapsed(store: Store): void {
  expect(store.isCheckoutFolded(APP)).toBe(false)
  expect(store.isCheckoutFolded(WT)).toBe(true)
  expect(store.isWorktreeGroupOpen(GROUP_KEY)).toBe(false)
  expect(store.isIdleWorktreesOpen(GROUP_KEY)).toBe(false)
  expect(store.shelvedSectionOpen(GROUP_KEY)).toBe(false)
}

describe('BUG-341 focusing a folder opens main with the worktrees collapsed', () => {
  it.each([
    ['with the Worktrees group', 'true'],
    ['without the Worktrees group', 'false']
  ])('overrides the persisted state %s', async (_name, grouped) => {
    localStorage.setItem('om2tab.sidebarGroupWorktrees', grouped)
    persistWrongShape()
    const store = await boot()

    await focusFolder(APP)

    expectMainOpenWorktreesCollapsed(store)
  })

  it('collapses the worktrees when nothing was persisted', async () => {
    const store = await boot()
    await focusFolder(APP)
    expectMainOpenWorktreesCollapsed(store)
  })

  it('leaves the worktrees open when `main` is hidden, so something stays on screen', async () => {
    const disk = defaultDisk().filter((folder) => folder.repoId === REPO_ID)
    const store = await boot(disk, [APP])

    store.toggleSidebarFocusMode()
    await flushPromises()

    expect(store.sidebarFocus).toBe(WT)
    expect(store.isCheckoutFolded(WT)).toBe(false)
  })

  it('applies again when the folder is picked from All folders', async () => {
    const store = await boot()
    await focusFolder(APP)
    store.toggleCheckoutFold(APP)
    store.toggleCheckoutFold(WT)
    back()!.click()
    await flushPromises()

    header(APP).querySelector<HTMLElement>('[data-folder-select]')!.click()
    await flushPromises()

    expectMainOpenWorktreesCollapsed(store)
  })

  it('leaves the folds alone while the same folder stays in focus', async () => {
    const store = await boot()
    await focusFolder(APP)
    store.setCheckoutFolded(WT, false)

    store.selectFolder(APP)
    store.select('app-1')
    await flushPromises()

    expect(store.isCheckoutFolded(WT)).toBe(false)
  })

  it.each([
    ['another session', 'app-1'],
    ['the same session again', 'wt-1']
  ])('keeps the picked worktree session on screen after %s', async (_name, first) => {
    const store = await boot()
    store.select(first)
    await focusFolder(WEB)

    store.select('wt-1')
    await flushPromises()

    expect(store.sidebarFocus).toBe(APP)
    expect(store.isCheckoutFolded(WT)).toBe(false)
  })
})

describe('BUG-342 one Collapse sessions click leaves no worktree expanded', () => {
  const collapse = (): HTMLElement => find('[data-collapse-level]')!

  /** A focused repo whose worktree lists the operator opened by hand. */
  async function focusAndOpenLists(grouped: string): Promise<Store> {
    localStorage.setItem('om2tab.sidebarGroupWorktrees', grouped)
    const store = await boot()
    await focusFolder(APP)
    store.setCheckoutFolded(WT, false)
    store.toggleWorktreeGroup(GROUP_KEY)
    store.toggleIdleWorktrees(GROUP_KEY)
    store.toggleShelvedSection(GROUP_KEY)
    await flushPromises()
    expect(collapse().getAttribute('data-collapse-level')).toBe('2')
    return store
  }

  it.each([
    ['with the Worktrees group', 'true'],
    ['without the Worktrees group', 'false']
  ])('closes every worktree list on the first click %s', async (_name, grouped) => {
    const store = await focusAndOpenLists(grouped)

    collapse().click()
    await flushPromises()

    expect(store.isCheckoutFolded(APP)).toBe(true)
    expect(store.isCheckoutFolded(WT)).toBe(true)
    expect(store.isWorktreeGroupOpen(GROUP_KEY)).toBe(false)
    expect(store.isIdleWorktreesOpen(GROUP_KEY)).toBe(false)
    expect(store.shelvedSectionOpen(GROUP_KEY)).toBe(false)
    expect(collapse().getAttribute('data-collapse-level')).toBe('1')
  })

  it('leaves the Worktrees group open on the same click outside Focus mode', async () => {
    localStorage.setItem('om2tab.sidebarGroupWorktrees', 'true')
    const store = await boot()
    store.toggleWorktreeGroup(GROUP_KEY)
    await flushPromises()

    collapse().click()
    await flushPromises()

    expect(store.isCheckoutFolded(WT)).toBe(true)
    expect(store.isWorktreeGroupOpen(GROUP_KEY)).toBe(true)
  })
})

describe('T921 Focus mode cycles the same three collapse levels as the full list', () => {
  const collapse = (): HTMLElement => find('[data-collapse-level]')!
  const level = (): string => collapse().getAttribute('data-collapse-level')!
  const dots = (): number => collapse().querySelectorAll('[data-level-dot]').length
  const body = (path: string): string =>
    find(`[data-tree-paths^="${path}"] [data-folder-content]`)!.getAttribute('data-open')!

  async function click(): Promise<void> {
    collapse().click()
    await flushPromises()
  }

  /** What the folder shows: its body, and whether each checkout in it is folded. */
  const shape = (store: Store): [string, boolean, boolean] => [
    body(APP),
    store.isCheckoutFolded(APP),
    store.isCheckoutFolded(WT)
  ]

  /** The level and the folder's shape now, then after each of three clicks. */
  async function cycle(store: Store): Promise<unknown[]> {
    const seen: unknown[] = [[level(), dots(), ...shape(store)]]
    for (let press = 0; press < 3; press++) {
      await click()
      seen.push([level(), dots(), ...shape(store)])
    }
    return seen
  }

  it.each([
    ['with the Worktrees group', 'true'],
    ['without the Worktrees group', 'false']
  ])('goes 2, 1, 0, 2 as outside Focus %s', async (_name, grouped) => {
    localStorage.setItem('om2tab.sidebarGroupWorktrees', grouped)
    const expected = [
      ['2', 3, 'true', false, false],
      ['1', 2, 'true', true, true],
      ['0', 1, 'false', true, true],
      ['2', 3, 'true', false, false]
    ]
    const full = await boot()
    expect(await cycle(full)).toEqual(expected)

    localStorage.clear()
    localStorage.setItem('om2tab.sidebarGroupWorktrees', grouped)
    const store = await boot()
    await focusFolder(APP)
    store.setCheckoutFolded(WT, false)
    await flushPromises()

    expect(await cycle(store)).toEqual(expected)
    expect(store.sidebarFocus).toBe(APP)
    expect(back()).not.toBeNull()
  })

  /** A focused repo taken to level 0. */
  async function closeByCycle(): Promise<Store> {
    const store = await boot()
    await focusFolder(APP)
    await click()
    await click()
    expect(level()).toBe('0')
    expect(body(APP)).toBe('false')
    return store
  }

  it('opens the closed folder from its header, which still cannot close it', async () => {
    await closeByCycle()
    const name = (): HTMLElement => header(APP).querySelector('[data-folder-select]')!

    name().click()
    await flushPromises()
    expect(body(APP)).toBe('true')
    expect(level()).toBe('1')

    name().click()
    await flushPromises()
    expect(body(APP)).toBe('true')
  })

  it('opens the closed folder when a session in it is jumped to', async () => {
    const store = await closeByCycle()

    store.activateSession('wt-1')
    await flushPromises()

    expect(body(APP)).toBe('true')
    expect(store.isCheckoutFolded(WT)).toBe(false)
  })

  it('opens the folder again when it is focused again', async () => {
    await closeByCycle()
    back()!.click()
    await flushPromises()

    header(APP).querySelector<HTMLElement>('[data-folder-select]')!.click()
    await flushPromises()

    expect(back()).not.toBeNull()
    expect(body(APP)).toBe('true')
  })

  it('cycles a focused folder with no git as the full list does', async () => {
    const disk = (): FolderEntry[] => [entry(WEB, ['web-1'])]
    /** The level and the folder's body now, then after each of two clicks: no checkouts, two steps. */
    const run = async (): Promise<string[][]> => {
      const seen = [[level(), body(WEB)]]
      for (let press = 0; press < 2; press++) {
        await click()
        seen.push([level(), body(WEB)])
      }
      return seen
    }
    const expected = [
      ['2', 'true'],
      ['0', 'false'],
      ['2', 'true']
    ]
    await boot(disk())
    expect(await run()).toEqual(expected)

    localStorage.clear()
    await boot(disk())
    await focusFolder(WEB)
    expect(await run()).toEqual(expected)
  })
})
