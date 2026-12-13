// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import Sidebar from '../src/renderer/src/components/Sidebar.vue'
import App from '../src/renderer/src/App.vue'
import type { FolderEntry } from '../src/preload'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'

function installWindow(): void {
  // No folders on disk in either scenario below — only `foldersLoading`
  // differs between the two states under test (T180).
  ;(window as unknown as { api: unknown }).api = {
    foldersLoad: vi.fn(async () => []),
    userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: [] })),
    orchestratorListArmed: vi.fn(async () => []),
    getPathForFile: vi.fn(() => null)
  }
}

describe('Sidebar loading spinner (T180 — cold-boot initial folder scan)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    installWindow()
  })
  afterEach(() => {
    delete (window as unknown as { api?: unknown }).api
  })

  it('shows the spinner + loading label while folders.length === 0 && foldersLoading === true', async () => {
    const sessionsStore = useSessionsStore()
    await sessionsStore.reloadModel() // folders stay empty; foldersLoading is untouched (still true)
    expect(sessionsStore.folders.length).toBe(0)
    expect(sessionsStore.foldersLoading).toBe(true)

    const w = mount(Sidebar, { global: { plugins: [i18n] } })

    expect(w.text()).toContain(w.vm.$t('sidebar.loading'))
    expect(w.text()).not.toContain(w.vm.$t('sidebar.emptyShort'))

    expect(w.find('[data-sidebar-loading]').exists()).toBe(true)
    expect(w.get('[data-sidebar-loading] svg').classes()).toContain('anim-spin')
  })

  it('falls back to the static empty text once loading finishes with no folders', async () => {
    const sessionsStore = useSessionsStore()
    await sessionsStore.reloadModel()
    sessionsStore.foldersLoading = false
    expect(sessionsStore.folders.length).toBe(0)

    const w = mount(Sidebar, { global: { plugins: [i18n] } })

    expect(w.text()).toContain(w.vm.$t('sidebar.emptyShort'))
    expect(w.text()).not.toContain(w.vm.$t('sidebar.loading'))
    expect(w.find('[data-sidebar-loading]').exists()).toBe(false)
  })

  it('never shows the spinner once real folders are present, regardless of foldersLoading', async () => {
    ;(window as unknown as { api: unknown }).api = {
      foldersLoad: vi.fn(async () => [
        { path: '/repos/alpha', alias: 'alpha', gitBranch: '', sessions: [] }
      ]),
      userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: [] })),
      orchestratorListArmed: vi.fn(async () => []),
      getPathForFile: vi.fn(() => null)
    }
    const sessionsStore = useSessionsStore()
    await sessionsStore.reloadModel()
    sessionsStore.foldersLoading = true // scan still "in flight" from the caller's POV
    expect(sessionsStore.folders.length).toBe(1)

    const w = mount(Sidebar, { global: { plugins: [i18n] } })

    expect(w.text()).not.toContain(w.vm.$t('sidebar.loading'))
    expect(w.find('[data-sidebar-loading]').exists()).toBe(false)
  })
})

// ---------------------------------------------------------------------------------------------
// S-2 (fast cold boot): a third state between "loading" (no folders yet) and "loaded".
// ---------------------------------------------------------------------------------------------

function fold(path: string, id: string): FolderEntry {
  const now = '2026-12-01T10:00:00.000Z'
  return {
    path,
    alias: path.split('/').pop() ?? path,
    gitBranch: '',
    sessions: [
      {
        sessionId: id,
        fullPath: `${path}/${id}.jsonl`,
        fileMtime: 1,
        firstPrompt: '',
        summary: id,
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
      }
    ]
  } as unknown as FolderEntry
}

const APP_STUBS = Object.fromEntries(
  [
    'Sidebar',
    'Topbar',
    'StatusFooter',
    'EmptyState',
    'FolderView',
    'CloudSessionPanel',
    'Onboarding',
    'TakeoverHost',
    'InboxRail',
    'TabPaneLayer',
    'TerminalPane',
    'SessionPreview',
    'FolderPreview',
    'SessionMenu',
    'FolderMenu',
    'SidebarHiddenPopover',
    'AddFolderDialog',
    'SettingsDialog',
    'ClaudeBootDialog',
    'NewSessionDialog',
    'RemoveWorktreeDialog',
    'NewWorktreeDialog',
    'NewFolderDialog',
    'OpenSubfolderDialog',
    'RenameFolderDialog',
    'RenameRepoDialog',
    'MemoryLocationDialog',
    'CommandPalette',
    'McpConfirmOverlay',
    'ToastStack'
  ].map((n) => [n, true])
)

function installStream(): {
  chunk: (folders: FolderEntry[]) => Promise<void>
  done: (ok: boolean) => void
  finish: (disk: FolderEntry[]) => void
  rescan: ReturnType<typeof vi.fn>
} {
  let chunkCb: ((p: { seq: number; folders: FolderEntry[] }) => void) | null = null
  let doneCb: ((p: { ok: boolean }) => void) | null = null
  const first = Promise.withResolvers<FolderEntry[]>()
  let seq = 0
  const rescan = vi.fn(async () => [fold('/w/alpha', 's1')])
  const base: Record<string, unknown> = {
    foldersLoad: vi.fn(async () => first.promise),
    userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: [] })),
    orchestratorListArmed: vi.fn(async () => []),
    getPathForFile: vi.fn(() => null),
    claudeChangelogGet: vi.fn(async () => ({
      releases: [],
      lastReadVersion: '',
      lastFetchedAt: 0
    })),
    helpersGet: vi.fn(async () => null),
    rescan,
    onFoldersChunk: (cb: typeof chunkCb) => ((chunkCb = cb), () => {}),
    onFoldersDone: (cb: typeof doneCb) => ((doneCb = cb), () => {})
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(base, {
    get: (t, key: string) =>
      key in t ? t[key] : key.startsWith('on') ? () => () => {} : vi.fn(async () => null)
  })
  return {
    chunk: async (folders) => {
      chunkCb?.({ seq: ++seq, folders })
      await flushPromises()
    },
    done: (ok) => doneCb?.({ ok }),
    finish: (d) => first.resolve(d),
    rescan
  }
}

describe('Sidebar while folders stream in (S-2, AC-19)', () => {
  let sidebar: VueWrapper | null = null
  let app: VueWrapper | null = null
  beforeEach(() => {
    i18n.global.locale.value = 'en'
    localStorage.clear()
    setActivePinia(createPinia())
  })
  afterEach(() => {
    sidebar?.unmount()
    app?.unmount()
    sidebar = app = null
    document.body.innerHTML = ''
    delete (window as unknown as { api?: unknown }).api
    localStorage.clear()
  })

  it('no onboarding while streaming', async () => {
    const stream = installStream()
    const store = useSessionsStore()
    sidebar = mount(Sidebar, { global: { plugins: [i18n] }, attachTo: document.body })
    app = mount(App, { attachTo: document.body, global: { plugins: [i18n], stubs: APP_STUBS } })
    const boot = store.init()
    await flushPromises()

    // Nothing yet: the full-screen spinner, no row, no onboarding.
    expect(sidebar.find('[data-sidebar-loading]').exists()).toBe(true)
    expect(sidebar.find('[data-sidebar-streaming]').exists()).toBe(false)
    expect(app.find('onboarding-stub').exists()).toBe(false)

    // An empty chunk changes nothing: still the spinner, still no onboarding.
    await stream.chunk([])
    expect(sidebar.find('[data-sidebar-loading]').exists()).toBe(true)
    expect(app.find('onboarding-stub').exists()).toBe(false)

    // The first non-empty chunk: the spinner is gone, folders show, and the header Rescan icon
    // is the loading signal (D-5, changed by the operator): spinning, labelled "Loading folders…".
    await stream.chunk([fold('/w/alpha', 's1'), fold('/w/beta', 's2')])
    expect(sidebar.find('[data-sidebar-loading]').exists()).toBe(false)
    expect(sidebar.find('[data-sidebar-streaming]').exists()).toBe(false) // no separate row any more
    const rescan = sidebar.get('[data-sidebar-rescan]')
    expect(rescan.get('svg').classes()).toContain('anim-spin')
    expect(rescan.attributes('title')).toContain(i18n.global.t('sidebar.loading'))
    expect(rescan.attributes('aria-label')).toBe(i18n.global.t('sidebar.loading'))
    // One visually hidden status element announces it; no visible "Loading folders…" text.
    const status = sidebar.get('[data-sidebar-status][role="status"]')
    expect(status.text()).toBe(i18n.global.t('sidebar.loading'))
    expect(status.classes()).toContain('sr-only')
    expect(sidebar.text()).not.toContain(i18n.global.t('sidebar.emptyShort'))
    expect(app.find('onboarding-stub').exists()).toBe(false)

    // Done: the icon stops and its label goes back to Rescan; the status element is empty.
    stream.done(true)
    stream.finish([fold('/w/alpha', 's1'), fold('/w/beta', 's2')])
    await boot
    await flushPromises()
    const after = sidebar.get('[data-sidebar-rescan]')
    expect(after.get('svg').classes()).not.toContain('anim-spin')
    expect(after.attributes('title')).toContain(i18n.global.t('sidebar.menu.rescan'))
    expect(after.attributes('aria-label')).toBe(i18n.global.t('sidebar.menu.rescan'))
    expect(sidebar.get('[data-sidebar-status]').text()).toBe('')
    expect(app.find('onboarding-stub').exists()).toBe(false)
  })

  it('a click on the header icon while streaming does not start a second scan', async () => {
    const stream = installStream()
    const store = useSessionsStore()
    sidebar = mount(Sidebar, { global: { plugins: [i18n] }, attachTo: document.body })
    const boot = store.init()
    await flushPromises()
    await stream.chunk([fold('/w/alpha', 's1')])
    const rescan = sidebar.get('[data-sidebar-rescan]')
    await rescan.trigger('click')
    await flushPromises()
    expect(stream.rescan).not.toHaveBeenCalled()
    expect(rescan.get('svg').classes()).toContain('anim-spin') // still the loading signal
    stream.done(true)
    stream.finish([fold('/w/alpha', 's1')])
    await boot
    await flushPromises()
    // After the scan ends a click is a real Rescan again.
    await sidebar.get('[data-sidebar-rescan]').trigger('click')
    await flushPromises()
    expect(stream.rescan).toHaveBeenCalledTimes(1)
  })

  it('with the filter open the header buttons are hidden, and the status element still announces loading', async () => {
    const stream = installStream()
    const store = useSessionsStore()
    sidebar = mount(Sidebar, { global: { plugins: [i18n] }, attachTo: document.body })
    const boot = store.init()
    await flushPromises()
    await stream.chunk([fold('/w/alpha', 's1')])
    store.filterActive = true
    await flushPromises()
    expect(sidebar.find('[data-sidebar-rescan]').exists()).toBe(false)
    expect(sidebar.find('[data-sidebar-streaming]').exists()).toBe(false)
    expect(sidebar.get('[data-sidebar-status]').text()).toBe(i18n.global.t('sidebar.loading'))
    store.filterActive = false
    stream.done(true)
    stream.finish([fold('/w/alpha', 's1')])
    await boot
  })

  it('shows the onboarding only when done leaves zero folders', async () => {
    const stream = installStream()
    const store = useSessionsStore()
    app = mount(App, { attachTo: document.body, global: { plugins: [i18n], stubs: APP_STUBS } })
    const boot = store.init()
    await flushPromises()
    await stream.chunk([])
    expect(app.find('onboarding-stub').exists()).toBe(false)
    stream.done(true)
    stream.finish([])
    await boot
    await flushPromises()
    expect(app.find('onboarding-stub').exists()).toBe(true)
  })

  it('keeps a restored focus while partial and shows its folder once it arrives', async () => {
    localStorage.setItem('om2tab.sidebarFocusMode', 'true')
    localStorage.setItem('om2tab.sidebarFocus', JSON.stringify('/w/beta'))
    const stream = installStream()
    const store = useSessionsStore()
    sidebar = mount(Sidebar, { global: { plugins: [i18n] }, attachTo: document.body })
    const boot = store.init()
    await flushPromises()
    await stream.chunk([fold('/w/alpha', 's1')])
    // The focused folder has not arrived: the back row holds the place, no other folder shows.
    expect(sidebar.find('[data-focus-back]').exists()).toBe(true)
    expect(sidebar.find('[data-folder-path="/w/alpha"]').exists()).toBe(false)
    expect(sidebar.get('[data-sidebar-rescan] svg').classes()).toContain('anim-spin')
    // It arrives in a later chunk; the focus is still there and draws it.
    await stream.chunk([fold('/w/beta', 's2')])
    expect(store.sidebarFocus).toBe('/w/beta')
    stream.done(true)
    stream.finish([fold('/w/alpha', 's1'), fold('/w/beta', 's2')])
    await boot
    await flushPromises()
    expect(sidebar.find('[data-focus-back]').exists()).toBe(true)
    expect(sidebar.find('[data-tree-paths="/w/beta"]').exists()).toBe(true)
    expect(sidebar.get('[data-sidebar-rescan] svg').classes()).not.toContain('anim-spin')
  })

  it('offers a retry after a failed scan, and never the onboarding', async () => {
    const stream = installStream()
    const store = useSessionsStore()
    sidebar = mount(Sidebar, { global: { plugins: [i18n] }, attachTo: document.body })
    app = mount(App, { attachTo: document.body, global: { plugins: [i18n], stubs: APP_STUBS } })
    const boot = store.init()
    await flushPromises()
    stream.done(false)
    stream.finish([])
    await boot
    await flushPromises()
    // Zero streamed folders and a failed scan: not "Welcome", a retry.
    expect(app.find('onboarding-stub').exists()).toBe(false)
    const failed = sidebar.find('[data-sidebar-scan-failed]')
    expect(failed.exists()).toBe(true)
    expect(failed.text()).toContain(i18n.global.t('sidebar.scanFailed'))
    const retry = failed.get('button')
    expect(retry.text()).toBe(i18n.global.t('sidebar.scanRetry'))
    await retry.trigger('click')
    await flushPromises()
    expect(stream.rescan).toHaveBeenCalledTimes(1)
    expect(sidebar.find('[data-sidebar-scan-failed]').exists()).toBe(false)
    expect(store.folders.map((f) => f.path)).toEqual(['/w/alpha'])
  })
})
