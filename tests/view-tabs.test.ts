// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Tabs shell S-8 (spec "Tabs", AC-29 to AC-31): the Roadmap board, the PR stack and Review are tabs of their folder.
 * They open focused in the group they were asked from, one of each per folder, stand beside a session after a split,
 * read their folder from their own tab, and every door that opened them opens or focuses the tab.
 *
 * The real `TabLayout` / `TabGroup` / `TabPaneLayer` run over the real tabs store, tab sync and pane tab sync; xterm,
 * the font metrics and the PTY bridge are faked as in `tests/tab-groups-terminals.test.ts`, and the three views are
 * stubs that show the props they were given.
 */

const fakes = vi.hoisted(() => {
  type Cb<T> = (v: T) => void
  class FakeTerminal {
    static all: FakeTerminal[] = []
    element: HTMLElement | undefined
    cols = 80
    rows = 24
    options: Record<string, unknown>
    disposed = false
    refresh = vi.fn()
    focus = vi.fn()
    buffer = { active: { length: 0, baseY: 0, getLine: () => undefined } }
    private dataCbs: Cb<string>[] = []
    constructor(opts: Record<string, unknown>) {
      this.options = { ...opts }
      FakeTerminal.all.push(this)
    }
    loadAddon(): void {
      // addons are not under test
    }
    open(el: HTMLElement): void {
      this.element = document.createElement('div')
      this.element.className = 'xterm'
      el.appendChild(this.element)
    }
    write(_data: string, cb?: () => void): void {
      cb?.()
    }
    resize(cols: number, rows: number): void {
      this.cols = cols
      this.rows = rows
    }
    onData(cb: Cb<string>): { dispose: () => void } {
      this.dataCbs.push(cb)
      return { dispose: () => {} }
    }
    onResize(): { dispose: () => void } {
      return { dispose: () => {} }
    }
    onTitleChange(): { dispose: () => void } {
      return { dispose: () => {} }
    }
    dispose(): void {
      this.disposed = true
      this.element?.remove()
    }
  }
  return { FakeTerminal }
})

vi.mock('@xterm/xterm', () => ({ Terminal: fakes.FakeTerminal }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-image', () => ({ ImageAddon: class {} }))
vi.mock('../src/renderer/src/lib/terminalMetrics', () => ({
  ensureTerminalFontLoaded: async () => {},
  measureCells: () => ({ cols: 80, rows: 24 }),
  measureXtermCells: () => ({ cols: 80, rows: 24 })
}))
vi.mock('../src/renderer/src/lib/terminal-gpu-renderer', () => ({
  acquireGpuRenderer: () => {},
  releaseGpuRenderer: () => {}
}))
vi.mock('../src/renderer/src/lib/terminal-file-links', () => ({
  registerFileLinkProvider: () => () => {}
}))
vi.mock('../src/renderer/src/lib/terminalKeymap', () => ({ installTerminalKeymap: () => {} }))

/** A view stub: it shows the props its tab gave it, and counts how many times it was made. */
async function viewStub(kind: string) {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: `Stub-${kind}`,
      props: {
        folderPath: String,
        repoLabel: String,
        cardSlug: String,
        prNumber: Number,
        concealed: Boolean,
        hostFolder: String
      },
      setup(props) {
        const made = ((globalThis as Record<string, unknown>).__viewsMade ??= {}) as Record<
          string,
          number
        >
        made[kind] = (made[kind] ?? 0) + 1
        return () =>
          h('div', {
            'data-view-stub': kind,
            'data-folder': props.folderPath ?? '',
            'data-host': props.hostFolder ?? '',
            'data-card': props.cardSlug ?? '',
            'data-pr': props.prNumber ?? '',
            'data-concealed': String(!!props.concealed)
          })
      }
    })
  }
}
vi.mock('../src/renderer/src/components/RoadmapBoard.vue', () => viewStub('roadmap'))
vi.mock('../src/renderer/src/components/PrStackCanvas.vue', () => viewStub('pr-stack'))
vi.mock('../src/renderer/src/components/ReviewPane.vue', () => viewStub('review'))

class FakeResizeObserver {
  observe(): void {
    // jsdom has no layout: nothing to observe
  }
  disconnect(): void {
    // nothing was observed
  }
}

const A = '/work/acme'
const B = '/work/portal'
const SESSIONS: Record<string, string[]> = {
  [A]: ['a1', 'a2'],
  [B]: ['b1']
}
const BIG = { width: 4000, height: 4000 }

/** The slice of `window.api` the session host, the tabs store and the panes use; anything else is a harmless stub. */
function fakeApi() {
  let n = 0
  const saved = new Map<string, unknown>()
  const base: Record<string, unknown> = {
    ptyCreate: vi.fn(async () => `pty-${++n}`),
    ptyListLive: vi.fn(async () => [] as unknown[]),
    ptyReplay: vi.fn(async () => ({ data: '', seq: 0 })),
    hooksStatus: vi.fn(async () => ({ injectPerSession: false })),
    tabLayoutsGet: vi.fn(async (folder: string) => saved.get(folder) ?? null),
    tabLayoutsSet: vi.fn((folder: string, layout: unknown) => void saved.set(folder, layout)),
    helpersGet: vi.fn(async () => null)
  }
  return new Proxy(base, {
    get: (t, k: string) =>
      k in t ? t[k] : k.startsWith('on') ? () => () => {} : (t[k] = vi.fn(async () => null))
  })
}

const settle = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function boot() {
  const { createPinia, setActivePinia } = await import('pinia')
  const pinia = createPinia()
  setActivePinia(pinia)
  const { mount } = await import('@vue/test-utils')
  const { defineComponent, h, computed } = await import('vue')
  const { i18n } = await import('../src/renderer/src/i18n')
  const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
  const { useTabsStore } = await import('../src/renderer/src/stores/tabs')
  const { useUiStore } = await import('../src/renderer/src/stores/ui')
  const { useHelpersStore } = await import('../src/renderer/src/stores/helpers')
  const layoutLib = await import('../src/renderer/src/lib/tab-layout')
  const groupsLib = await import('../src/renderer/src/lib/tab-groups')
  const sync = await import('../src/renderer/src/lib/tab-sync')
  const paneSync = await import('../src/renderer/src/lib/pane-tab-sync')
  const viewTabs = await import('../src/renderer/src/lib/view-tabs')
  const TabLayout = (await import('../src/renderer/src/components/TabLayout.vue')).default
  const sessions = useSessionsStore()
  const ui = useUiStore()
  for (const [folder, ids] of Object.entries(SESSIONS)) {
    sessions.folders.push({
      path: folder,
      alias: folder.split('/').pop(),
      expanded: false,
      sessions: ids.map((id) => ({
        sessionId: id,
        projectPath: folder,
        summary: id,
        firstPrompt: id,
        fullPath: `/home/u/.claude/projects/x/${id}.jsonl`,
        resumable: true,
        modified: new Date().toISOString()
      }))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any)
  }
  sync.installTabSync()
  paneSync.installPaneTabSync()
  viewTabs.installViewTabs()
  // The main area as App.vue draws it: the layout of the folder on screen, keyed by that folder.
  const Root = defineComponent({
    setup() {
      const folder = computed(() => sync.folderOnScreen(sessions))
      return () =>
        h(
          'div',
          { class: 'root' },
          folder.value
            ? [
                h(TabLayout, {
                  key: folder.value,
                  folder: folder.value,
                  // A full-area view covers the groups, as App.vue passes it.
                  covered: ui.anyTakeoverOpen
                })
              ]
            : []
        )
    }
  })
  const wrapper = mount(Root, { attachTo: document.body, global: { plugins: [pinia, i18n] } })
  return {
    wrapper,
    sessions,
    tabs: useTabsStore(),
    ui: useUiStore(),
    helpers: useHelpersStore(),
    layoutLib,
    groupsLib,
    sync,
    viewTabs
  }
}

type Env = Awaited<ReturnType<typeof boot>>

/** The tabs of `kind` in `folder`'s layout. */
function tabsOfKind(env: Env, folder: string, kind: string) {
  return Object.values(env.tabs.layoutOf(folder).tabs).filter((t) => t.kind === kind)
}

/** The group holding `tabId`. */
function groupOf(env: Env, folder: string, tabId: string) {
  return Object.values(env.tabs.layoutOf(folder).groups).find((g) => g.tabOrder.includes(tabId))
}

/** The drawn stub of a view kind, or null. */
function stubOf(kind: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-view-stub="${kind}"]`)
}

/** Whether `el` is visible: no ancestor up to the group body hides it with `v-show`. */
function visible(el: HTMLElement | null): boolean {
  for (let e: HTMLElement | null = el; e; e = e.parentElement) {
    if (e.style.display === 'none') return false
    if (e.hasAttribute('data-tab-body')) return true
  }
  return false
}

/** The id of the group whose body holds `el`. */
function bodyGroupOf(el: HTMLElement | null): string | undefined {
  return el?.closest<HTMLElement>('[data-group-id]')?.dataset.groupId
}

beforeEach(() => {
  vi.resetModules()
  fakes.FakeTerminal.all = []
  ;(globalThis as Record<string, unknown>).__viewsMade = {}
  document.body.innerHTML = ''
  ;(window as unknown as { api: unknown }).api = fakeApi()
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver
})

afterEach(() => {
  delete (window as unknown as { api?: unknown }).api
})

describe('view tabs (AC-29)', () => {
  it('views are tabs', async () => {
    const env = await boot()
    const { sessions, tabs, ui, helpers, sync } = env
    try {
      sessions.select('a1')
      await settle()
      const sessionTab = env.groupsLib.sessionTabOf(tabs.layoutOf(A), 'a1')!
      expect(tabs.layoutOf(A).activeGroupId).toBe('g-1')

      // The board opens as a focused tab of the active group, right of the session; asked again, it is focused.
      ui.openRoadmap(A, 'acme')
      await settle()
      let layout = tabs.layoutOf(A)
      const roadmap = tabsOfKind(env, A, 'roadmap')
      expect(roadmap).toHaveLength(1)
      expect(roadmap[0]!.payload).toMatchObject({ folderPath: A, repoLabel: 'acme' })
      expect(layout.activeGroupId).toBe('g-1')
      expect(layout.groups['g-1']!.activeTabId).toBe(roadmap[0]!.id)
      expect(layout.groups['g-1']!.tabOrder).toEqual([sessionTab.id, roadmap[0]!.id])
      // No full-area view covers the groups: the board is a tab.
      expect(ui.anyTakeoverOpen).toBe(false)

      ui.openRoadmap(A, 'acme')
      await settle()
      expect(tabsOfKind(env, A, 'roadmap')).toHaveLength(1)

      // The PR stack and Review the same way: one each, focused in the group they were asked from.
      ui.openPrStack(A, 'acme')
      await settle()
      ui.openReview(A, 'card-1')
      await settle()
      ui.openPrStack(A, 'acme')
      await settle()
      ui.openReview(A, 'card-1')
      await settle()
      layout = tabs.layoutOf(A)
      const prStack = tabsOfKind(env, A, 'pr-stack')
      const review = tabsOfKind(env, A, 'review')
      expect(prStack).toHaveLength(1)
      expect(review).toHaveLength(1)
      expect(review[0]!.payload).toMatchObject({ folderPath: A, cardSlug: 'card-1' })
      expect(groupOf(env, A, prStack[0]!.id)?.id).toBe('g-1')
      expect(layout.groups['g-1']!.activeTabId).toBe(review[0]!.id)
      expect(layout.activeGroupId).toBe('g-1')

      // Each is drawn in its group's body; the shown one is visible, the others hidden and concealed.
      const reviewEl = stubOf('review')
      expect(bodyGroupOf(reviewEl)).toBe('g-1')
      expect(visible(reviewEl)).toBe(true)
      expect(reviewEl!.dataset.folder).toBe(A)
      expect(reviewEl!.dataset.concealed).toBe('false')
      expect(visible(stubOf('roadmap'))).toBe(false)
      expect(stubOf('roadmap')!.dataset.concealed).toBe('true')
      expect(visible(stubOf('pr-stack'))).toBe(false)

      // Split right: the Review moves to the new group, the same view, never made again; the session tab shown
      // again on the left stands beside it.
      expect(sync.splitGroupOf(A, 'g-1', 'row', BIG)).toBe('split')
      await settle()
      const reviewGroup = groupOf(env, A, review[0]!.id)!.id
      expect(reviewGroup).not.toBe('g-1')
      sync.focusTabOf(A, sessionTab.id)
      await settle()
      layout = tabs.layoutOf(A)
      expect(layout.groups['g-1']!.activeTabId).toBe(sessionTab.id)
      expect(layout.groups[reviewGroup]!.activeTabId).toBe(review[0]!.id)
      expect(stubOf('review')).toBe(reviewEl)
      expect(bodyGroupOf(stubOf('review'))).toBe(reviewGroup)
      expect(visible(stubOf('review'))).toBe(true)
      expect((globalThis as Record<string, Record<string, number>>).__viewsMade.review).toBe(1)

      // A Review companion opens beside its Review, on the right, and never covers it.
      const companion = helpers.addReviewCompanionHelper(A, A)
      await settle()
      layout = tabs.layoutOf(A)
      const order = env.layoutLib.groupsInOrder(layout).map((g) => g.id)
      const companionGroup = groupOf(env, A, companion)!.id
      expect(order.indexOf(companionGroup)).toBe(order.indexOf(reviewGroup) + 1)
      expect(layout.groups[reviewGroup]!.activeTabId).toBe(review[0]!.id)
      expect(layout.groups[companionGroup]!.activeTabId).toBe(companion)
      expect(layout.groups['g-1']!.activeTabId).toBe(sessionTab.id)
    } finally {
      env.wrapper.unmount()
      await settle()
    }
  })
})

describe('the Roadmap board opens maximized', () => {
  it('fills the main area when the folder is split, and leaves a single group alone', async () => {
    const env = await boot()
    const { sessions, tabs, ui, sync } = env
    try {
      sessions.select('a1')
      await settle()
      // One group: nothing to maximize over.
      ui.openRoadmap(A, 'acme')
      await settle()
      expect(tabs.maximizedGroupOf(A)).toBeNull()

      // Split: the board moves to the new group. Focus the session, then ask for the board again.
      const sessionTab = env.groupsLib.sessionTabOf(tabs.layoutOf(A), 'a1')!
      expect(sync.splitGroupOf(A, 'g-1', 'row', BIG)).toBe('split')
      await settle()
      const roadmap = tabsOfKind(env, A, 'roadmap')[0]!
      const boardGroup = groupOf(env, A, roadmap.id)!.id
      expect(boardGroup).not.toBe('g-1')
      sync.focusTabOf(A, sessionTab.id)
      await settle()
      expect(tabs.maximizedGroupOf(A)).toBeNull()

      ui.openRoadmap(A, 'acme')
      await settle()
      expect(tabs.layoutOf(A).activeGroupId).toBe(boardGroup)
      expect(tabs.maximizedGroupOf(A)).toBe(boardGroup)

      // The maximize toggle brings the split back.
      tabs.toggleMaximize(A, boardGroup)
      expect(tabs.maximizedGroupOf(A)).toBeNull()

      // The PR stack does not maximize.
      sync.focusTabOf(A, sessionTab.id)
      await settle()
      ui.openPrStack(A, 'acme')
      await settle()
      expect(tabs.maximizedGroupOf(A)).toBeNull()
    } finally {
      env.wrapper.unmount()
      await settle()
    }
  })
})

describe('view tabs (AC-30)', () => {
  it('a view keeps its own folder', async () => {
    const env = await boot()
    const { sessions, tabs, ui, sync } = env
    const C = '/work/acme-wt'
    try {
      // Review of card-1 in acme, then of card-2 in portal: each folder's tab holds its own.
      sessions.select('a1')
      await settle()
      ui.openReview(A, 'card-1')
      await settle()
      expect(stubOf('review')!.dataset.card).toBe('card-1')
      sessions.select('b1')
      await settle()
      expect(sync.folderOnScreen(sessions)).toBe(B)
      // acme's views are not drawn while portal is on screen; nothing of acme's is read there.
      expect(stubOf('review')).toBeNull()
      ui.openReview(B, 'card-2')
      await settle()
      expect(tabsOfKind(env, A, 'review')[0]!.payload).toMatchObject({
        folderPath: A,
        cardSlug: 'card-1'
      })
      expect(tabsOfKind(env, B, 'review')[0]!.payload).toMatchObject({
        folderPath: B,
        cardSlug: 'card-2'
      })
      expect(stubOf('review')!.dataset.folder).toBe(B)
      expect(stubOf('review')!.dataset.card).toBe('card-2')

      // The board in both folders: each tab reads its own folder.
      ui.openRoadmap(B, 'portal')
      await settle()
      expect(stubOf('roadmap')!.dataset.folder).toBe(B)
      sessions.select('a1')
      await settle()
      ui.openRoadmap(A, 'acme')
      await settle()
      expect(stubOf('roadmap')!.dataset.folder).toBe(A)
      expect(stubOf('review')!.dataset.card).toBe('card-1')
      expect(tabsOfKind(env, B, 'roadmap')[0]!.payload).toMatchObject({ folderPath: B })

      // A PR stack card in acme asks for the Review of another worktree: acme's Review tab shows it, beside the
      // PR stack, and acme stays on screen; portal's Review is untouched.
      ui.openPrStack(A, 'acme')
      await settle()
      ui.openReview(C, null, 7, { from: A })
      await settle()
      expect(sync.folderOnScreen(sessions)).toBe(A)
      expect(tabsOfKind(env, A, 'review')).toHaveLength(1)
      expect(tabsOfKind(env, A, 'review')[0]!.payload).toMatchObject({
        folderPath: C,
        cardSlug: null,
        prNumber: 7
      })
      expect(tabsOfKind(env, C, 'review')).toHaveLength(0)
      const review = stubOf('review')!
      expect(review.dataset.folder).toBe(C)
      expect(review.dataset.host).toBe(A)
      expect(review.dataset.pr).toBe('7')
      expect(tabsOfKind(env, B, 'review')[0]!.payload).toMatchObject({ cardSlug: 'card-2' })

      // A view that is not on screen is concealed; shown, it is not.
      expect(review.dataset.concealed).toBe('false')
      expect(stubOf('pr-stack')!.dataset.concealed).toBe('true')
      const prTab = tabsOfKind(env, A, 'pr-stack')[0]!
      sync.focusTabOf(A, prTab.id)
      await settle()
      expect(stubOf('pr-stack')!.dataset.concealed).toBe('false')
      expect(stubOf('review')!.dataset.concealed).toBe('true')
      // Covered by a full-area view: concealed too, and shown again when it closes.
      ui.openCleanup()
      await settle()
      expect(ui.anyTakeoverOpen).toBe(true)
      expect(tabs.layoutOf(A).tabs[prTab.id]).toBeDefined()
      expect(stubOf('pr-stack')!.dataset.concealed).toBe('true')
      ui.closeAllTakeovers()
      await settle()
      expect(stubOf('pr-stack')!.dataset.concealed).toBe('false')
    } finally {
      env.wrapper.unmount()
      await settle()
    }
  })

  it("what a view showed lives as long as its tab, and only its folder's", async () => {
    const env = await boot()
    const { sessions, ui, sync } = env
    const { useViewMemoryStore } = await import('../src/renderer/src/stores/view-memory')
    const memory = useViewMemoryStore()
    try {
      sessions.select('a1')
      await settle()
      ui.openRoadmap(A, 'acme')
      ui.openPrStack(A, 'acme')
      ui.openReview(A, 'card-1')
      await settle()
      const kinds = ['roadmap', 'pr-stack', 'review'] as const
      for (const kind of kinds) {
        memory.remember(A, kind, { mark: `A ${kind}` } as never)
        memory.remember(B, kind, { mark: `B ${kind}` } as never)
      }
      // A trip to another folder and back keeps it.
      sessions.select('b1')
      await settle()
      sessions.select('a1')
      await settle()
      for (const kind of kinds) expect(memory.recall(A, kind)).toEqual({ mark: `A ${kind}` })

      // Each way a view tab closes forgets what it showed, in its folder only.
      sync.closeTabOf(A, tabsOfKind(env, A, 'roadmap')[0]!.id)
      ui.closePrStack(A)
      ui.closeReview(A)
      await settle()
      for (const kind of kinds) {
        expect(memory.recall(A, kind), `${kind} closed`).toBeNull()
        expect(memory.recall(B, kind)).toEqual({ mark: `B ${kind}` })
      }
    } finally {
      env.wrapper.unmount()
      await settle()
    }
  })

  it('a hidden PR stack reads nothing and polls nothing', async () => {
    const { createPinia, setActivePinia } = await import('pinia')
    setActivePinia(createPinia())
    const api = window.api as unknown as Record<string, ReturnType<typeof vi.fn>>
    const snapshot = {
      shape: 'one',
      placements: [],
      edges: [],
      ghosts: [],
      ghAvailable: true,
      ghFailure: null
    }
    api.prStackLoad = vi.fn(async () => snapshot)
    api.prStackPrefs = vi.fn(async () => ({ autoRefresh: true, intervalMs: 300 }))
    const { usePrStackStore } = await import('../src/renderer/src/stores/pr-stack')
    const store = usePrStackStore()
    store.start(A, [])
    await settle(20)
    expect(api.prStackLoad).toHaveBeenCalledTimes(1)
    // Hidden: the poll stops.
    store.stop()
    await settle(50)
    expect(api.prStackLoad).toHaveBeenCalledTimes(1)
    // Shown again within the interval on the same repo: nothing is read until the clock fires.
    store.start(A, [])
    await settle(20)
    expect(api.prStackLoad).toHaveBeenCalledTimes(1)
    await settle(330)
    expect(api.prStackLoad.mock.calls.length).toBeGreaterThan(1)
    store.stop()
    const n = api.prStackLoad.mock.calls.length
    await settle(350)
    expect(api.prStackLoad).toHaveBeenCalledTimes(n)
    // Another repo starts from nothing: one folder never shows another's canvas.
    store.start(B, [])
    expect(store.snapshot).toBeNull()
    await settle(20)
    expect(api.prStackLoad).toHaveBeenLastCalledWith(B, [], { opening: true })
    store.stop()
  })
})

describe('view tabs (AC-31)', () => {
  it('every door focuses the tab', async () => {
    const env = await boot()
    const { sessions, tabs, ui, sync } = env
    const { mount } = await import('@vue/test-utils')
    const { defineComponent, h } = await import('vue')
    const { useFolderActions } = await import('../src/renderer/src/composables/useFolderActions')
    const { closeTakeoverBinding } = await import('../src/renderer/src/lib/takeover-esc')
    const { i18n } = await import('../src/renderer/src/i18n')
    const { getActivePinia } = await import('pinia')
    // The Topbar buttons and the view.* keys go through `useFolderActions`, which needs a component.
    let actions: ReturnType<typeof useFolderActions> | null = null
    let escHarness: { unmount: () => void } | null = null
    const harness = mount(
      defineComponent({
        setup() {
          actions = useFolderActions()
          return () => h('div')
        }
      }),
      { global: { plugins: [getActivePinia()!, i18n] } }
    )
    /** The view `kind`'s tab: one in `folder`, the tab its active group shows, `folder` on screen. */
    const focused = (folder: string, kind: string): void => {
      const all = tabsOfKind(env, folder, kind)
      expect(all, `${kind} in ${folder}`).toHaveLength(1)
      const layout = tabs.layoutOf(folder)
      expect(layout.groups[layout.activeGroupId]!.activeTabId, `${kind} focused`).toBe(all[0]!.id)
      expect(sync.folderOnScreen(sessions)).toBe(folder)
    }
    /** Show the session tab again, so the next door has to bring the view forward. */
    const showSession = async (): Promise<void> => {
      const id = env.groupsLib.sessionTabOf(tabs.layoutOf(A), 'a1')!.id
      sync.focusTabOf(A, id)
      await settle()
    }
    const doors: Array<[string, string, () => void]> = [
      ['folder menu: Roadmap board', 'roadmap', () => ui.openRoadmap(A, 'acme')],
      ['folder menu: PR Stack', 'pr-stack', () => ui.openPrStack(A, 'acme')],
      ['Topbar / view.roadmap', 'roadmap', () => actions!.toggleRoadmap()],
      ['Topbar / view.prStack', 'pr-stack', () => actions!.togglePrStack()],
      ['Topbar / view.review', 'review', () => ui.toggleReview(A)],
      ['a PR stack card', 'review', () => ui.openReview(A, null, 3, { from: A })],
      [
        'an Activity row: roadmap',
        'roadmap',
        () => ui.openNavigableView('roadmap', { folderPath: A })
      ],
      [
        'an Activity row: PR stack',
        'pr-stack',
        () => ui.openNavigableView('prStack', { folderPath: A })
      ],
      [
        'an Activity row: review',
        'review',
        () => ui.openNavigableView('review', { folderPath: A, cardSlug: 'card-1' })
      ]
    ]
    try {
      sessions.select('a1')
      await settle()
      for (const [name, kind, open] of doors) {
        await showSession()
        open()
        await settle()
        focused(A, kind)
        // The same door again opens nothing new and never closes the tab: a button is no longer a toggle.
        open()
        await settle()
        expect(tabsOfKind(env, A, kind), `${name} twice`).toHaveLength(1)
        focused(A, kind)
      }

      // A door for a folder that is not on screen brings it on screen with the view focused.
      ui.openNavigableView('roadmap', { folderPath: B, repoLabel: 'portal' })
      await settle(30)
      focused(B, 'roadmap')
      expect(stubOf('roadmap')!.dataset.folder).toBe(B)

      // Esc no longer closes a view: the takeover binding is not even armed while only view tabs are open. The
      // app's Esc binding listens, as in App.vue, so a real press reaches it.
      const { mountCloseTakeover, pressEsc } = await import('./helpers/close-takeover-harness')
      escHarness = mountCloseTakeover()
      const binding = closeTakeoverBinding(ui)
      expect(binding.enabled()).toBe(false)
      await pressEsc(document.body)
      await settle()
      focused(B, 'roadmap')
      // The same press still closes a full-area view, and the tab under it stays.
      ui.openCleanup()
      expect(binding.enabled()).toBe(true)
      await pressEsc(document.body)
      expect(ui.anyTakeoverOpen).toBe(false)
      expect(tabsOfKind(env, B, 'roadmap')).toHaveLength(1)
      focused(B, 'roadmap')
    } finally {
      escHarness?.unmount()
      harness.unmount()
      env.wrapper.unmount()
      await settle()
    }
  })
})
