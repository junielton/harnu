// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import Topbar from '../src/renderer/src/components/Topbar.vue'
import FolderView from '../src/renderer/src/components/FolderView.vue'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { i18n } from '@renderer/i18n'

/**
 * T212 — the Topbar's folder-scoped actions (Roadmap, PR Stack, Open folder, VS
 * Code, Browse files, shell) used to be gated behind a SELECTED SESSION even
 * though every one of them only needs a folder path. With a folder selected and
 * no session, they must be present and must act on that folder.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const folder: any = {
  path: '/repo/alpha',
  alias: 'alpha',
  expanded: true,
  gitBranch: 'main',
  sessions: []
}

function mountTopbar() {
  return mount(Topbar, { global: { plugins: [i18n] } })
}

/** `window.api` for the Topbar plus what the tabs need (tabs shell S-8: the folder views open as tabs). */
function api(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const saved = new Map<string, unknown>()
  const base: Record<string, unknown> = {
    openPath: vi.fn(),
    openInEditor: vi.fn(),
    githubPullsUrl: vi.fn().mockResolvedValue(null),
    shellOpenExternal: vi.fn(),
    helpersGet: vi.fn().mockResolvedValue(null),
    tabLayoutsGet: vi.fn(async (f: string) => saved.get(f) ?? null),
    tabLayoutsSet: vi.fn((f: string, l: unknown) => void saved.set(f, l)),
    ...extra
  }
  return new Proxy(base, {
    get: (t, k: string) =>
      k in t ? t[k] : k.startsWith('on') ? () => () => {} : (t[k] = vi.fn(async () => null))
  })
}

async function installTabs(): Promise<void> {
  ;(await import('../src/renderer/src/lib/tab-sync')).installTabSync()
  ;(await import('../src/renderer/src/lib/pane-tab-sync')).installPaneTabSync()
  ;(await import('../src/renderer/src/lib/view-tabs')).installViewTabs()
}

/** The tab of view `kind` in `folder`'s layout, if any. */
function viewTab(folder: string, kind: string) {
  return Object.values(useTabsStore().layoutOf(folder).tabs).find((t) => t.kind === kind)
}

describe('topbar with a folder selected', () => {
  beforeEach(async () => {
    setActivePinia(createPinia())
    const store = useSessionsStore()
    store.folders.splice(0, store.folders.length, folder)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(window as any).api = api()
    await installTabs()
  })

  it('shows the roadmap button and opens the board for that folder', async () => {
    const store = useSessionsStore()
    const ui = useUiStore()
    store.selectFolder('/repo/alpha')

    const wrapper = mountTopbar()
    await wrapper.get('[data-test="topbar-roadmap"]').trigger('click')
    await flushPromises()

    // Tabs shell S-8: the board is a tab of that folder.
    expect(viewTab('/repo/alpha', 'roadmap')?.payload).toMatchObject({ folderPath: '/repo/alpha' })
    expect(ui.anyTakeoverOpen).toBe(false)
  })

  /**
   * Sidebar redesign S-6, AC-27 — without a board the Folder View hides its
   * Roadmap board button (design.md §6 "Folder View"), so the Topbar's is what
   * keeps the board one click away.
   */
  it('keeps the roadmap button for a folder whose repo has no board', async () => {
    const noBoard = vi.fn().mockResolvedValue({
      counts: { backlog: 0, ready: 0, 'in-progress': 0, review: 0, done: 0 },
      active: []
    })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(window as any).api.roadmapPeek = noBoard
    const store = useSessionsStore()
    const ui = useUiStore()
    store.selectFolder('/repo/alpha')

    const view = mount(FolderView, { global: { plugins: [i18n] } })
    const wrapper = mountTopbar()
    await flushPromises()

    expect(noBoard).toHaveBeenCalledWith('/repo/alpha')
    expect(view.find('[data-test="folder-view-open-roadmap"]').exists()).toBe(false)

    await wrapper.get('[data-test="topbar-roadmap"]').trigger('click')
    await flushPromises()
    expect(viewTab('/repo/alpha', 'roadmap')?.payload).toMatchObject({ folderPath: '/repo/alpha' })
    expect(ui.anyTakeoverOpen).toBe(false)
  })

  it('opens the folder in the OS file manager', async () => {
    const store = useSessionsStore()
    store.selectFolder('/repo/alpha')

    const wrapper = mountTopbar()
    await wrapper.get('[data-test="topbar-open-folder"]').trigger('click')

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((window as any).api.openPath).toHaveBeenCalledWith('/repo/alpha')
  })

  it('shows the folder name in the breadcrumb and no editable session title', () => {
    const store = useSessionsStore()
    store.selectFolder('/repo/alpha')

    const wrapper = mountTopbar()

    expect(wrapper.text()).toContain('alpha')
    expect(wrapper.find('[contenteditable="true"]').exists()).toBe(false)
  })

  it('offers a new-session button only in the folder branch', async () => {
    const store = useSessionsStore()
    const ui = useUiStore()
    store.selectFolder('/repo/alpha')

    const wrapper = mountTopbar()
    await wrapper.get('[data-test="topbar-new-session"]').trigger('click')

    expect(ui.dialog).toBe('newSession')
    expect(ui.newSessionPath).toBe('/repo/alpha')
  })

  it('opens the GitHub pull requests page when origin is on GitHub', async () => {
    const store = useSessionsStore()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const api = (window as any).api
    api.githubPullsUrl.mockResolvedValue('https://github.com/acme/alpha/pulls')
    store.selectFolder('/repo/alpha')

    const wrapper = mountTopbar()
    await flushPromises()
    await wrapper.get('[data-test="topbar-github-pulls"]').trigger('click')

    expect(api.githubPullsUrl).toHaveBeenCalledWith('/repo/alpha')
    expect(api.shellOpenExternal).toHaveBeenCalledWith('https://github.com/acme/alpha/pulls')
  })

  it('hides the GitHub pull requests button without a GitHub origin', async () => {
    const store = useSessionsStore()
    store.selectFolder('/repo/alpha')

    const wrapper = mountTopbar()
    await flushPromises()

    expect(wrapper.find('[data-test="topbar-github-pulls"]').exists()).toBe(false)
  })

  it('shows no folder actions when nothing at all is selected', () => {
    const wrapper = mountTopbar()
    expect(wrapper.find('[data-test="topbar-roadmap"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="topbar-review"]').exists()).toBe(false)
  })
})

describe('topbar takeover active state with a folder selected', () => {
  beforeEach(async () => {
    setActivePinia(createPinia())
    const store = useSessionsStore()
    store.folders.splice(0, store.folders.length, folder)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(window as any).api = api()
    await installTabs()
  })

  /**
   * T212 regression: the active-state computeds must resolve from the ACTIVE
   * FOLDER. Keyed off `selectedSession` they stay false whenever a folder (not a
   * session) is selected — the button would sit dark while its own board is open.
   */
  it('lights the roadmap button when the board is open for the selected folder', async () => {
    const store = useSessionsStore()
    store.selectFolder('/repo/alpha')

    const wrapper = mountTopbar()
    await wrapper.get('[data-test="topbar-roadmap"]').trigger('click')
    await flushPromises()

    expect(viewTab('/repo/alpha', 'roadmap')).toBeDefined()
    expect(wrapper.get('[data-test="topbar-roadmap"]').attributes('aria-pressed')).toBe('true')
  })

  it('lights the PR stack button when its canvas is open for the selected folder', async () => {
    const store = useSessionsStore()
    store.selectFolder('/repo/alpha')

    const wrapper = mountTopbar()
    await wrapper.get('[data-test="topbar-pr-stack"]').trigger('click')
    await flushPromises()

    expect(viewTab('/repo/alpha', 'pr-stack')).toBeDefined()
    expect(wrapper.get('[data-test="topbar-pr-stack"]').attributes('aria-pressed')).toBe('true')
  })

  /**
   * T164 / PRD §9 Q3 — the review pane's topbar entry point. It carries
   * `aria-pressed`, and its active state resolves from the ACTIVE FOLDER so it
   * lights with a folder — not a session — selected. Tabs shell S-8 (AC-31): it
   * opens or focuses the Review tab and never closes it.
   */
  it('opens the review tab for the selected folder, lights while shown, and a second click keeps it', async () => {
    const store = useSessionsStore()
    store.selectFolder('/repo/alpha')

    const wrapper = mountTopbar()
    const button = (): ReturnType<typeof wrapper.get> => wrapper.get('[data-test="topbar-review"]')

    expect(button().attributes('aria-pressed')).toBe('false')

    await button().trigger('click')
    await flushPromises()
    // No card slug from here: the topbar knows a folder, not a binding.
    expect(viewTab('/repo/alpha', 'review')?.payload).toMatchObject({
      folderPath: '/repo/alpha',
      cardSlug: null
    })
    expect(button().attributes('aria-pressed')).toBe('true')

    await button().trigger('click')
    await flushPromises()
    expect(viewTab('/repo/alpha', 'review')).toBeDefined()
    expect(button().attributes('aria-pressed')).toBe('true')
  })

  it("stays dark while only ANOTHER folder has a Review, and opens this folder's own", async () => {
    const store = useSessionsStore()
    const ui = useUiStore()
    store.folders.push({ ...folder, path: '/repo/beta', alias: 'beta' })
    ui.openReview('/repo/beta')
    await flushPromises()
    store.selectFolder('/repo/alpha')
    await flushPromises()

    const wrapper = mountTopbar()
    const button = (): ReturnType<typeof wrapper.get> => wrapper.get('[data-test="topbar-review"]')
    expect(button().attributes('aria-pressed')).toBe('false')

    await button().trigger('click')
    await flushPromises()
    expect(viewTab('/repo/alpha', 'review')?.payload).toMatchObject({ folderPath: '/repo/alpha' })
    expect(viewTab('/repo/beta', 'review')?.payload).toMatchObject({ folderPath: '/repo/beta' })
    expect(button().attributes('aria-pressed')).toBe('true')
  })

  it('lights only the view its active group shows: the review opened after the PR stack', async () => {
    const store = useSessionsStore()
    store.selectFolder('/repo/alpha')

    const wrapper = mountTopbar()
    await wrapper.get('[data-test="topbar-pr-stack"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-test="topbar-review"]').trigger('click')
    await flushPromises()

    expect(viewTab('/repo/alpha', 'pr-stack')).toBeDefined()
    expect(viewTab('/repo/alpha', 'review')).toBeDefined()
    expect(wrapper.get('[data-test="topbar-review"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[data-test="topbar-pr-stack"]').attributes('aria-pressed')).toBe('false')
  })
})
