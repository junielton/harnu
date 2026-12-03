// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import Sidebar from '../src/renderer/src/components/Sidebar.vue'
import { useSessionsStore, type Session } from '../src/renderer/src/stores/sessions'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { createLayout, openTab } from '../src/renderer/src/lib/tab-layout'
import { dropTransientTabs } from '../src/renderer/src/lib/pane-tabs'
import type { FolderEntry } from '../src/preload'

/**
 * Tabs shell S-9, AC-33 (spec R-8): a checkout row shows how many tabs its folder has open, and nothing at zero. The
 * count sits between the branch label and the value slot, so the row keeps its height and its other items; the
 * painted result is the `shell@default` capture. A layout saved on disk counts before the folder is opened.
 */

const APP = '/w/org-a/api-gateway'
const WT_FEAT = '/w/org-a/wt/PROJ-231-rate-limit'
const REPO_ID = `${APP}/.git`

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
    gitBranch: 'main',
    projectPath: path,
    isSidechain: false,
    status: 'idle'
  }
}

function entry(path: string, branch: string, sessions: Session[]): FolderEntry {
  return {
    path,
    alias: path.split('/').pop()!,
    worktrees: [],
    sessions,
    repoId: REPO_ID,
    gitBranch: branch,
    isMainWorktree: path === APP
  } as FolderEntry
}

/** The layout saved for the feature worktree: a session, a terminal and a file. */
function savedFeatLayout(): unknown {
  let l = openTab(createLayout(), { kind: 'session', target: 'feat-1', openedBy: 'operator' })
  l = openTab(l, { kind: 'terminal', openedBy: 'operator' })
  l = openTab(l, { kind: 'file', target: `${WT_FEAT}/README.md`, openedBy: 'operator' })
  return JSON.parse(JSON.stringify(l))
}

function installWindow(): void {
  const folders = [
    entry(APP, 'main', [session('main-1', APP)]),
    entry(WT_FEAT, 'PROJ-231-rate-limit', [session('feat-1', WT_FEAT)])
  ]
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
    userProjectsListBornFromCandidates: vi.fn(async () => []),
    tabLayoutsGet: vi.fn(async (folder: string) => (folder === WT_FEAT ? savedFeatLayout() : null)),
    tabLayoutsSet: vi.fn()
  }
}

let wrapper: VueWrapper | null = null

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  i18n.global.locale.value = 'en'
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  Element.prototype.scrollIntoView = () => {}
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  delete (window as unknown as { api?: unknown }).api
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const row = (w: VueWrapper, path: string) =>
  w.get(`[data-checkout-row][data-checkout-path="${path}"]`)

describe('the tab count of a checkout row', () => {
  it('shows the open tabs of its folder and nothing at zero', async () => {
    installWindow()
    const store = useSessionsStore()
    await store.reloadModel()
    for (const f of store.folders) f.expanded = true
    wrapper = mount(Sidebar, { global: { plugins: [i18n] }, attachTo: document.body })
    await flushPromises()

    // The feature worktree has a saved layout with three tabs: its row says so, before the folder is opened.
    const feat = row(wrapper, WT_FEAT)
    const count = feat.find('[data-tab-count]')
    expect(count.exists()).toBe(true)
    expect(count.text()).toBe('3')
    expect(count.attributes('title')).toBe('3 tabs open here')
    // Between the label and the value slot: the row's other items keep their place.
    const children = [...feat.element.children]
    const at = children.indexOf(count.element)
    expect(children[at - 1]!.textContent).toContain('PROJ-231-rate-limit')
    expect(children[at + 1]!.getAttribute('data-dsqa-part')).toBe('value-slot')

    // The main checkout has no tab: nothing at zero.
    const app = row(wrapper, APP)
    const heightBefore = app.attributes('style')
    expect(app.find('[data-tab-count]').exists()).toBe(false)

    // A tab opens there: the count appears, and the row's height does not change.
    const tabs = useTabsStore()
    await tabs.load(APP)
    tabs.update(APP, (l) => openTab(l, { kind: 'session', target: 'main-1', openedBy: 'operator' }))
    await flushPromises()
    expect(row(wrapper, APP).get('[data-tab-count]').text()).toBe('1')
    expect(row(wrapper, APP).get('[data-tab-count]').attributes('title')).toBe('1 tab open here')
    expect(row(wrapper, APP).attributes('style')).toBe(heightBefore)
  })
})

const PLAIN = '/w/notes'
const EMPTY = '/w/scratch'

/** Two folders with no git: no checkout row, so the folder's own header carries the count. */
function installPlainWindow(): void {
  const plain = (path: string, sessions: Session[]): FolderEntry =>
    ({ path, alias: path.split('/').pop()!, worktrees: [], sessions }) as unknown as FolderEntry
  const folders = [
    plain(PLAIN, [session('notes-1', PLAIN)]),
    plain(EMPTY, [session('scr-1', EMPTY)])
  ]
  installWindow()
  const api = (window as unknown as { api: Record<string, unknown> }).api
  api.foldersLoad = vi.fn(async () => folders)
  api.userProjectsList = vi.fn(async () => ({
    projects: folders.map((d) => ({
      path: d.path,
      alias: d.alias,
      addedAt: new Date().toISOString(),
      worktrees: []
    })),
    hiddenPaths: []
  }))
  api.tabLayoutsGet = vi.fn(async (folder: string) => {
    if (folder !== PLAIN) return null
    let l = openTab(createLayout(), { kind: 'session', target: 'notes-1', openedBy: 'operator' })
    l = openTab(l, { kind: 'terminal', openedBy: 'operator' })
    return JSON.parse(JSON.stringify(l))
  })
}

const head = (w: VueWrapper, path: string) =>
  w.get(`[data-folder-head][data-folder-path="${path}"]`)

describe('the tab count of a folder with no git', () => {
  it('shows on the folder row, clear of the hover buttons and the value slot, and nothing at zero', async () => {
    installPlainWindow()
    const store = useSessionsStore()
    await store.reloadModel()
    wrapper = mount(Sidebar, { global: { plugins: [i18n] }, attachTo: document.body })
    await flushPromises()

    // No checkout row: the folder's own header shows its two saved tabs, before the folder is opened.
    expect(wrapper.find(`[data-checkout-row][data-checkout-path="${PLAIN}"]`).exists()).toBe(false)
    const notes = head(wrapper, PLAIN)
    const count = notes.get('[data-tab-count]')
    expect(count.text()).toBe('2')
    expect(count.attributes('title')).toBe('2 tabs open here')
    // In the signals slot, inside the name's button: never under the Focus button nor in the value slot.
    expect(count.element.closest('[data-folder-select]')).not.toBeNull()
    expect(notes.get('[data-focus-button]').find('[data-tab-count]').exists()).toBe(false)
    expect(notes.get('[data-value-slot]').find('[data-tab-count]').exists()).toBe(false)

    // The other folder has no tab: nothing at zero. A tab opens there: the count appears, the height stays.
    const heightBefore = head(wrapper, EMPTY).attributes('style')
    expect(head(wrapper, EMPTY).find('[data-tab-count]').exists()).toBe(false)
    const tabs = useTabsStore()
    await tabs.load(EMPTY)
    tabs.update(EMPTY, (l) =>
      openTab(l, { kind: 'session', target: 'scr-1', openedBy: 'operator' })
    )
    await flushPromises()
    expect(head(wrapper, EMPTY).get('[data-tab-count]').text()).toBe('1')
    expect(head(wrapper, EMPTY).attributes('style')).toBe(heightBefore)
  })
})

describe('the tab count after a restart', () => {
  it('leaves out the saved tabs that do not come back, and counts what opens this run', async () => {
    installWindow()
    const api = (window as unknown as { api: Record<string, unknown> }).api
    // Saved by the last run: a session, an agent's terminal and an unfinished new session. The last two died with
    // the app, and the folder drops them when it opens (`dropTransientTabs`).
    api.tabLayoutsGet = vi.fn(async (folder: string) => {
      if (folder !== WT_FEAT) return null
      let l = openTab(createLayout(), { kind: 'session', target: 'feat-1', openedBy: 'operator' })
      l = openTab(l, { kind: 'terminal', openedBy: 'agent' })
      l = openTab(l, { kind: 'session', target: 'synthetic-abc', openedBy: 'operator' })
      return JSON.parse(JSON.stringify(l))
    })
    const store = useSessionsStore()
    await store.reloadModel()
    for (const f of store.folders) f.expanded = true
    wrapper = mount(Sidebar, { global: { plugins: [i18n] }, attachTo: document.body })
    await flushPromises()

    expect(row(wrapper, WT_FEAT).get('[data-tab-count]').text()).toBe('1')

    // An agent opens a terminal there now: it is live, so it counts.
    useTabsStore().update(WT_FEAT, (l) => openTab(l, { kind: 'terminal', openedBy: 'agent' }))
    await flushPromises()
    expect(row(wrapper, WT_FEAT).get('[data-tab-count]').text()).toBe('2')

    // The folder opens and drops the dead tabs; a tab opened next may take a dead tab's id, and it counts.
    const tabs = useTabsStore()
    tabs.update(WT_FEAT, dropTransientTabs)
    tabs.update(WT_FEAT, (l) =>
      openTab(l, { kind: 'file', target: `${WT_FEAT}/a.md`, openedBy: 'operator' })
    )
    tabs.update(WT_FEAT, (l) =>
      openTab(l, { kind: 'file', target: `${WT_FEAT}/b.md`, openedBy: 'operator' })
    )
    await flushPromises()
    expect(Object.keys(tabs.layoutOf(WT_FEAT).tabs).length).toBe(3)
    expect(row(wrapper, WT_FEAT).get('[data-tab-count]').text()).toBe('3')
  })
})

const WT_IDLE = '/w/org-a/wt/PROJ-232-old-spike'

/** The repo with an idle worktree: no session and no terminal there, but two tabs saved in its layout. */
function installIdleWindow(): ReturnType<typeof vi.fn> {
  installWindow()
  const api = (window as unknown as { api: Record<string, unknown> }).api
  const folders = [
    entry(APP, 'main', [session('main-1', APP)]),
    entry(WT_FEAT, 'PROJ-231-rate-limit', [session('feat-1', WT_FEAT)]),
    entry(WT_IDLE, 'PROJ-232-old-spike', [])
  ]
  api.foldersLoad = vi.fn(async () => folders)
  api.userProjectsList = vi.fn(async () => ({
    projects: folders.map((d) => ({
      path: d.path,
      alias: d.alias,
      addedAt: new Date().toISOString(),
      worktrees: []
    })),
    hiddenPaths: []
  }))
  const get = vi.fn(async (folder: string) => {
    if (folder === WT_FEAT) return savedFeatLayout()
    if (folder !== WT_IDLE) return null
    let l = openTab(createLayout(), { kind: 'terminal', openedBy: 'operator' })
    l = openTab(l, { kind: 'file', target: `${WT_IDLE}/notes.md`, openedBy: 'operator' })
    return JSON.parse(JSON.stringify(l))
  })
  api.tabLayoutsGet = get
  return get
}

const idleRow = (w: VueWrapper, path: string) =>
  w.get(`[data-idle-worktree][data-sidebar-row="folder:${path}"]`)

/** The count never adds height of its own: no padding, margin, border or height utility (the row's height is fixed). */
function expectNoHeightOfItsOwn(count: Element): void {
  const own = [...count.classList].filter((c) =>
    /^-?(p[ytb]?|m[ytb]?|h|min-h|max-h|border(-[tby])?)(-|$)/.test(c)
  )
  expect(own, 'classes that could give the count its own height').toEqual([])
}

describe('the tab count of an idle worktree', () => {
  it('reads nothing while the idle list is closed, then shows the count in the same place, read once', async () => {
    const get = installIdleWindow()
    const store = useSessionsStore()
    await store.reloadModel()
    for (const f of store.folders) f.expanded = true
    wrapper = mount(Sidebar, { global: { plugins: [i18n] }, attachTo: document.body })
    await flushPromises()

    // The idle list is closed: its worktree is not drawn, and its layout is not read.
    expect(wrapper.find('[data-idle-row]').exists()).toBe(true)
    expect(wrapper.find('[data-idle-worktree]').exists()).toBe(false)
    expect(get.mock.calls.map((c) => c[0])).not.toContain(WT_IDLE)

    // Open: the idle worktree's row shows its two tabs, between the label and the value slot, as a checkout row does.
    await wrapper.get('[data-idle-row]').trigger('click')
    await flushPromises()
    const idle = idleRow(wrapper, WT_IDLE)
    const count = idle.get('[data-tab-count]')
    expect(count.text()).toBe('2')
    expect(count.attributes('title')).toBe('2 tabs open here')
    const children = [...idle.element.children]
    const at = children.indexOf(count.element)
    expect(children[at - 1]!.textContent).toContain('PROJ-232-old-spike')
    expect(children[at + 1]!.getAttribute('data-dsqa-part')).toBe('value-slot')
    expectNoHeightOfItsOwn(count.element)
    const checkoutCount = row(wrapper, WT_FEAT).get('[data-tab-count]').element
    expect(count.element.className).toBe(checkoutCount.className)

    // Closed and opened again: the layout was read once.
    await wrapper.get('[data-idle-row]').trigger('click')
    await wrapper.get('[data-idle-row]').trigger('click')
    await flushPromises()
    expect(get.mock.calls.filter((c) => c[0] === WT_IDLE).length).toBe(1)
    expect(idleRow(wrapper, WT_IDLE).get('[data-tab-count]').text()).toBe('2')
  })
})

describe('the tab count never gives a row height of its own', () => {
  it('on a checkout row and on the header of a folder with no git', async () => {
    installWindow()
    const store = useSessionsStore()
    await store.reloadModel()
    for (const f of store.folders) f.expanded = true
    wrapper = mount(Sidebar, { global: { plugins: [i18n] }, attachTo: document.body })
    await flushPromises()
    expectNoHeightOfItsOwn(row(wrapper, WT_FEAT).get('[data-tab-count]').element)
    wrapper.unmount()
    document.body.innerHTML = ''

    setActivePinia(createPinia())
    installPlainWindow()
    const plain = useSessionsStore()
    await plain.reloadModel()
    wrapper = mount(Sidebar, { global: { plugins: [i18n] }, attachTo: document.body })
    await flushPromises()
    expectNoHeightOfItsOwn(head(wrapper, PLAIN).get('[data-tab-count]').element)
  })
})
