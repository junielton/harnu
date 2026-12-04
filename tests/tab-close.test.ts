// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

/**
 * Tabs shell S-5 (spec "Tabs" → "Close a session tab", AC-21). Closing a session tab only stops showing it:
 * the session keeps running, and its row in the sidebar opens it again with nothing lost. xterm, the font
 * metrics and the PTY bridge are faked as in `tests/session-host.test.ts`; what is under test is the tab
 * layout of the folder, the selection, and that the same live terminal comes back.
 */

const fakes = vi.hoisted(() => {
  type Cb<T> = (v: T) => void
  class FakeTerminal {
    static all: FakeTerminal[] = []
    element: HTMLElement | undefined
    cols = 80
    rows = 24
    options: Record<string, unknown>
    written: string[] = []
    disposed = false
    refresh = vi.fn()
    focus = vi.fn()
    buffer = { active: { length: 0, baseY: 0, getLine: () => undefined } }
    private dataCbs: Cb<string>[] = []
    private resizeCbs: Cb<{ cols: number; rows: number }>[] = []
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
    write(data: string, cb?: () => void): void {
      this.written.push(data)
      cb?.()
    }
    resize(cols: number, rows: number): void {
      if (cols === this.cols && rows === this.rows) return
      this.cols = cols
      this.rows = rows
      for (const cb of this.resizeCbs) cb({ cols, rows })
    }
    onData(cb: Cb<string>): { dispose: () => void } {
      this.dataCbs.push(cb)
      return { dispose: () => {} }
    }
    onResize(cb: Cb<{ cols: number; rows: number }>): { dispose: () => void } {
      this.resizeCbs.push(cb)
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
  const dims = (host: HTMLElement): { cols: number; rows: number } => ({
    cols: Number(host.dataset.cols ?? 80),
    rows: Number(host.dataset.rows ?? 24)
  })
  return { FakeTerminal, dims }
})

vi.mock('@xterm/xterm', () => ({ Terminal: fakes.FakeTerminal }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-image', () => ({ ImageAddon: class {} }))
vi.mock('../src/renderer/src/lib/terminalMetrics', () => ({
  ensureTerminalFontLoaded: async () => {},
  measureCells: (host: HTMLElement) => fakes.dims(host),
  measureXtermCells: (host: HTMLElement) => fakes.dims(host)
}))
vi.mock('../src/renderer/src/lib/terminal-gpu-renderer', () => ({
  acquireGpuRenderer: () => {},
  releaseGpuRenderer: () => {}
}))
vi.mock('../src/renderer/src/lib/terminal-file-links', () => ({
  registerFileLinkProvider: () => () => {}
}))
vi.mock('../src/renderer/src/lib/terminalKeymap', () => ({ installTerminalKeymap: () => {} }))

class FakeResizeObserver {
  observe(): void {
    // jsdom has no layout: nothing to observe
  }
  disconnect(): void {
    // nothing was observed
  }
}

const FOLDER = '/work/acme'

/** The slice of `window.api` the session host and the tabs store use. */
function fakeApi() {
  let n = 0
  const dataSubs = new Map<string, Set<(data: string, seq: number) => void>>()
  const saved = new Map<string, unknown>()
  const api = {
    ptyCreate: vi.fn(async () => `pty-${++n}`),
    onPtyData: (id: string, cb: (data: string, seq: number) => void) => {
      if (!dataSubs.has(id)) dataSubs.set(id, new Set())
      dataSubs.get(id)!.add(cb)
      return () => dataSubs.get(id)?.delete(cb)
    },
    onPtyExit: () => () => {},
    onPtyHibernated: () => () => {},
    ptyWrite: vi.fn(),
    ptyResize: vi.fn(),
    ptyTouchFocus: vi.fn(),
    ptySetOnScreen: vi.fn(),
    ptyPauseFlow: vi.fn(),
    ptyResumeFlow: vi.fn(),
    ptyDestroy: vi.fn(),
    ptyRekey: vi.fn(),
    ptyListLive: vi.fn(async () => [] as unknown[]),
    ptyReplay: vi.fn(async () => ({ data: '', seq: 0 })),
    hooksStatus: vi.fn(async () => ({ injectPerSession: false })),
    paneScreenSnapshot: vi.fn(),
    paneScreenDetach: vi.fn(),
    shellOpenExternal: vi.fn(),
    explorerResolve: vi.fn(),
    tabLayoutsGet: vi.fn(async (folder: string) => saved.get(folder) ?? null),
    tabLayoutsSet: vi.fn((folder: string, layout: unknown) => void saved.set(folder, layout)),
    helpersGet: vi.fn(async () => null)
  }
  return {
    api,
    emit(ptyId: string, data: string): void {
      for (const cb of dataSubs.get(ptyId) ?? []) cb(data, 0)
    }
  }
}

function hostEl(cols: number, rows: number): HTMLDivElement {
  const el = document.createElement('div')
  el.dataset.cols = String(cols)
  el.dataset.rows = String(rows)
  document.body.appendChild(el)
  return el
}

const settle = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function load() {
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
  const { useTabsStore } = await import('../src/renderer/src/stores/tabs')
  const host = await import('../src/renderer/src/lib/session-host')
  const groups = await import('../src/renderer/src/lib/tab-groups')
  const sync = await import('../src/renderer/src/lib/tab-sync')
  const sessions = useSessionsStore()
  const at = (id: string) => ({
    sessionId: id,
    projectPath: FOLDER,
    summary: id,
    firstPrompt: id,
    fullPath: `/home/u/.claude/projects/-work-acme/${id}.jsonl`,
    resumable: true,
    modified: new Date().toISOString()
  })
  sessions.folders.push({
    path: FOLDER,
    alias: 'acme',
    expanded: false,
    sessions: ['s1', 's2'].map(at)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  host.installSessionHost()
  sync.installTabSync()
  return { host, groups, sync, sessions, tabs: useTabsStore() }
}

let env: ReturnType<typeof fakeApi>

beforeEach(() => {
  vi.resetModules()
  fakes.FakeTerminal.all = []
  document.body.innerHTML = ''
  env = fakeApi()
  ;(window as unknown as { api: unknown }).api = env.api
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver
})

afterEach(() => {
  delete (window as unknown as { api?: unknown }).api
})

describe('closing a session tab (AC-21)', () => {
  it('closing a session tab keeps the session', async () => {
    const { host, groups, sync, sessions, tabs } = await load()

    // A sidebar click shows the session in the folder's active group.
    sessions.select('s1')
    await settle(10)
    const layout = tabs.layoutOf(FOLDER)
    const tab = groups.sessionTabOf(layout, 's1')
    expect(tab).toBeDefined()
    const groupId = layout.activeGroupId
    const hostId = groups.hostIdFor(FOLDER, groupId)
    const el = hostEl(100, 30)
    host.registerHost(hostId, el, { focusRegionId: hostId, primary: true })
    await host.showInHost(hostId, groups.sessionShownBy(layout, groupId))
    expect(env.api.ptyCreate).toHaveBeenCalledTimes(1)
    const term = fakes.FakeTerminal.all[0]!
    env.emit('pty-1', 'before the close')

    // Close its tab: the tab is gone, the group shows nothing, the folder stays on screen.
    sync.closeTabOf(FOLDER, tab!.id)
    await settle(10)
    const closed = tabs.layoutOf(FOLDER)
    expect(groups.sessionTabOf(closed, 's1')).toBeUndefined()
    expect(groups.sessionShownBy(closed, groupId)).toBeNull()
    await host.showInHost(hostId, groups.sessionShownBy(closed, groupId))
    expect(sessions.selectedId).toBeNull()
    expect(sessions.selectedFolderPath).toBe(FOLDER)

    // The session keeps running: nothing is destroyed, and it keeps printing.
    expect(env.api.ptyDestroy).not.toHaveBeenCalled()
    expect(term.disposed).toBe(false)
    env.emit('pty-1', 'while the tab was closed')
    expect(term.written).toContain('while the tab was closed')

    // Its row opens it again: a tab in the active group, the same terminal, nothing lost.
    sessions.select('s1')
    await settle(10)
    const back = tabs.layoutOf(FOLDER)
    expect(groups.sessionTabOf(back, 's1')).toBeDefined()
    expect(groups.sessionShownBy(back, back.activeGroupId)).toBe('s1')
    await host.showInHost(
      groups.hostIdFor(FOLDER, back.activeGroupId),
      groups.sessionShownBy(back, back.activeGroupId)
    )
    expect(env.api.ptyCreate).toHaveBeenCalledTimes(1)
    expect(term.element?.parentNode).toBe(el)
    expect(term.written).toEqual(
      expect.arrayContaining(['before the close', 'while the tab was closed'])
    )
  })

  it('after a close the group shows the tab used before, and the selection follows it', async () => {
    const { groups, sync, sessions, tabs } = await load()
    sessions.select('s1')
    await settle(10)
    sessions.select('s2')
    await settle(10)
    const layout = tabs.layoutOf(FOLDER)
    expect(groups.sessionShownBy(layout, layout.activeGroupId)).toBe('s2')

    sync.closeTabOf(FOLDER, groups.sessionTabOf(layout, 's2')!.id)
    await settle(10)
    const after = tabs.layoutOf(FOLDER)
    expect(groups.sessionShownBy(after, after.activeGroupId)).toBe('s1')
    expect(sessions.selectedId).toBe('s1')
    expect(env.api.ptyDestroy).not.toHaveBeenCalled()
  })

  it('the first close of a running session says it keeps running, once', async () => {
    localStorage.clear()
    const { host, groups, sync, sessions, tabs } = await load()
    const { useUiStore } = await import('../src/renderer/src/stores/ui')
    const ui = useUiStore()
    const hints = () => ui.toasts.filter((t) => t.title === 'Still running in the background')

    // A session with nothing running closes silently and does not use up the hint.
    sessions.select('s2')
    await settle(10)
    sync.closeTabOf(FOLDER, groups.sessionTabOf(tabs.layoutOf(FOLDER), 's2')!.id)
    await settle(10)
    expect(hints()).toHaveLength(0)

    // A running session: the first close shows the hint.
    sessions.select('s1')
    await settle(10)
    const layout = tabs.layoutOf(FOLDER)
    const hostId = groups.hostIdFor(FOLDER, layout.activeGroupId)
    host.registerHost(hostId, hostEl(100, 30), { focusRegionId: hostId, primary: true })
    await host.showInHost(hostId, 's1')
    expect(sessions.isSessionLive('s1')).toBe(true)
    sync.closeTabOf(FOLDER, groups.sessionTabOf(layout, 's1')!.id)
    await settle(10)
    expect(hints()).toHaveLength(1)
    expect(hints()[0]!.kind).toBe('info')

    // Closing it again shows nothing more, also after a restart (the flag is on disk).
    sessions.select('s1')
    await settle(10)
    sync.closeTabOf(FOLDER, groups.sessionTabOf(tabs.layoutOf(FOLDER), 's1')!.id)
    await settle(10)
    expect(hints()).toHaveLength(1)
    const mod = await import('../src/renderer/src/lib/closed-session-hint')
    mod.resetClosedSessionHintForTests()
    mod.maybeShowClosedSessionHint(true)
    expect(hints()).toHaveLength(1)
  })

  it('the hint never stands over a browser page', async () => {
    localStorage.clear()
    const { host, groups, sync, sessions, tabs } = await load()
    const { useUiStore } = await import('../src/renderer/src/stores/ui')
    const { useHelpersStore } = await import('../src/renderer/src/stores/helpers')
    const { installPaneTabSync, ensurePanes } =
      await import('../src/renderer/src/lib/pane-tab-sync')
    const { CLOSED_SESSION_HINT_KEY } = await import('../src/renderer/src/lib/closed-session-hint')
    installPaneTabSync()
    await ensurePanes(FOLDER)
    const ui = useUiStore()
    const helpers = useHelpersStore()
    const hints = () => ui.toasts.filter((t) => t.title === 'Still running in the background')
    const runInFront = async (id: string): Promise<void> => {
      sessions.select(id)
      await settle(10)
      const l = tabs.layoutOf(FOLDER)
      const hostId = groups.hostIdFor(FOLDER, l.activeGroupId)
      host.registerHost(hostId, hostEl(100, 30), { focusRegionId: hostId, primary: true })
      await host.showInHost(hostId, id)
      expect(sessions.isSessionLive(id)).toBe(true)
    }

    // A close that leaves a page on screen shows nothing and keeps the hint for later.
    await runInFront('s1')
    const page = helpers.addBrowserHelper(FOLDER, { paneId: 'b-1', url: 'http://localhost:5173/' })
    await settle(10)
    expect(tabs.layoutOf(FOLDER).tabs[page]?.kind).toBe('browser')
    sync.closeTabOf(FOLDER, groups.sessionTabOf(tabs.layoutOf(FOLDER), 's1')!.id)
    await settle(10)
    expect(hints()).toHaveLength(0)
    expect(localStorage.getItem(CLOSED_SESSION_HINT_KEY)).toBeNull()

    // With no page in front (s2 comes up after the close, not the page), the next close shows it.
    sessions.select('s2')
    await settle(10)
    await runInFront('s1')
    sync.closeTabOf(FOLDER, groups.sessionTabOf(tabs.layoutOf(FOLDER), 's1')!.id)
    await settle(10)
    expect(hints()).toHaveLength(1)

    // A page that comes on screen while the hint is up takes it down at once.
    sync.focusTabOf(FOLDER, page)
    await settle(10)
    expect(hints()).toHaveLength(0)

    // A hint the page took down was never read, so it is not used up: a later close shows it again.
    expect(localStorage.getItem(CLOSED_SESSION_HINT_KEY)).toBeNull()
    const { maybeShowClosedSessionHint } =
      await import('../src/renderer/src/lib/closed-session-hint')
    maybeShowClosedSessionHint(true, () => false)
    expect(hints()).toHaveLength(1)
    expect(localStorage.getItem(CLOSED_SESSION_HINT_KEY)).toBe('1')
  })

  it('a hint the operator closed stays used up when a page shows later', async () => {
    localStorage.clear()
    await load()
    const { ref } = await import('vue')
    const { useUiStore } = await import('../src/renderer/src/stores/ui')
    const mod = await import('../src/renderer/src/lib/closed-session-hint')
    mod.resetClosedSessionHintForTests()
    const ui = useUiStore()
    const hints = () => ui.toasts.filter((t) => t.title === 'Still running in the background')
    const page = ref(false)

    mod.maybeShowClosedSessionHint(true, () => page.value)
    expect(hints()).toHaveLength(1)

    // The operator reads it and closes it with its X, then a page comes on screen within the 10 s.
    ui.dismissToast(hints()[0]!.id)
    page.value = true
    await settle(10)

    // They read it, so it is used up: the flag stays and a later close shows nothing.
    expect(localStorage.getItem(mod.CLOSED_SESSION_HINT_KEY)).toBe('1')
    page.value = false
    mod.maybeShowClosedSessionHint(true, () => page.value)
    expect(hints()).toHaveLength(0)
  })
})

/**
 * Tabs shell S-6 (spec "Tabs" → "Close another tab", AC-24). Every side pane is a tab of the folder's layout, with
 * the pane's id: closing the tab does what closing the pane did. The pane's remove hooks run (they end a shell and
 * dispose its terminal), a browser's guest view is destroyed, and a file with unsaved changes asks first.
 */
describe('closing a pane tab (AC-24)', () => {
  it('each tab type closes as its pane did', async () => {
    const browserDestroy = vi.fn(async () => true)
    ;(env.api as Record<string, unknown>).browserDestroy = browserDestroy
    const { sync, tabs } = await load()
    const { useHelpersStore } = await import('../src/renderer/src/stores/helpers')
    const { useUiStore } = await import('../src/renderer/src/stores/ui')
    const { installPaneTabSync, ensurePanes } =
      await import('../src/renderer/src/lib/pane-tab-sync')
    const drafts = await import('../src/renderer/src/lib/unsaved-drafts')
    installPaneTabSync()
    const helpers = useHelpersStore()
    const ui = useUiStore()
    await ensurePanes(FOLDER)
    const removed: string[] = []
    helpers.registerRemoveHandler((id) => removed.push(id))

    // One pane of each kind, opened as the operator opens them.
    const opened: Array<[string, string]> = [
      [helpers.addShellHelper(FOLDER, FOLDER), 'terminal'],
      [
        helpers.addBrowserHelper(FOLDER, { paneId: 'b-1', url: 'http://localhost:5173/' }),
        'browser'
      ],
      [helpers.addMarkdownHelper(FOLDER, `${FOLDER}/notes.md`, FOLDER), 'file'],
      [helpers.addCanvasHelper(FOLDER, `${FOLDER}/board.harnucanvas.json`, FOLDER), 'canvas'],
      [helpers.addMemoryHelper(FOLDER, FOLDER), 'memory'],
      [helpers.addExplorerHelper(FOLDER, FOLDER), 'explorer'],
      [helpers.addWalkHelper(FOLDER, 'wlk-1', 'run-1'), 'walk'],
      [helpers.addWalksHelper(FOLDER), 'walks'],
      [helpers.addReviewCompanionHelper(FOLDER, FOLDER), 'review-companion']
    ]
    await settle(10)
    const layout = tabs.layoutOf(FOLDER)
    const order = (await import('../src/renderer/src/lib/tab-layout')).groupsInOrder(layout)
    const groupOf = (id: string) => order.findIndex((g) => g.tabOrder.includes(id))
    for (const [id, kind] of opened) {
      expect(layout.tabs[id]?.kind, kind).toBe(kind)
      // Every pane opens in the group it was asked from; a Review companion opens beside it, on the right.
      if (kind === 'review-companion') expect(groupOf(id), kind).toBe(1)
      else expect(groupOf(id), kind).toBe(0)
    }

    // A file with unsaved changes asks first: its tab stays until the operator discards.
    const dirty = helpers.addMarkdownHelper(FOLDER, `${FOLDER}/draft.md`, FOLDER)
    await settle(10)
    drafts.setDraftDirty(
      { paneId: dirty, filePath: `${FOLDER}/draft.md`, worktreePath: FOLDER },
      true
    )
    sync.closeTabOf(FOLDER, dirty)
    await settle(10)
    expect(tabs.layoutOf(FOLDER).tabs[dirty]).toBeDefined()
    expect(removed).not.toContain(dirty)
    const ask = ui.toasts.find((t) => t.kind === 'warning' && t.action)
    expect(ask).toBeDefined()
    await ask!.action!.handler()
    await settle(10)
    expect(tabs.layoutOf(FOLDER).tabs[dirty]).toBeUndefined()
    expect(removed).toContain(dirty)

    // Every other tab closes at once, through the pane's own removal.
    for (const [id, kind] of opened) {
      sync.closeTabOf(FOLDER, id)
      await settle(10)
      expect(tabs.layoutOf(FOLDER).tabs[id], kind).toBeUndefined()
      expect(removed, kind).toContain(id)
      expect(helpers.byWorktree.get(FOLDER)?.panes.some((p) => p.id === id) ?? false, kind).toBe(
        false
      )
    }
    // A terminal ends its shell and a browser's page goes with its tab.
    expect(browserDestroy).toHaveBeenCalledWith('b-1')
  })
})

/**
 * The browser pane's own close forgot what the renderer held for the page (its state, words, comments, destinations)
 * before it removed the pane. Its tab close is that close now, so it forgets the same.
 */
describe('closing a browser tab', () => {
  it('forgets what the renderer held for its page', async () => {
    ;(env.api as Record<string, unknown>).browserDestroy = vi.fn(async () => true)
    const { sync } = await load()
    const { useHelpersStore } = await import('../src/renderer/src/stores/helpers')
    const { useBrowserStore } = await import('../src/renderer/src/stores/browser')
    const { installPaneTabSync, ensurePanes } =
      await import('../src/renderer/src/lib/pane-tab-sync')
    installPaneTabSync()
    const helpers = useHelpersStore()
    const browser = useBrowserStore()
    await ensurePanes(FOLDER)
    const id = helpers.addBrowserHelper(FOLDER, { paneId: 'b-2', url: 'http://localhost:5173/' })
    await settle(10)
    browser.states = { ...browser.states, [id]: { paneId: id } as never }
    sync.closeTabOf(FOLDER, id)
    await settle(10)
    expect(browser.states[id]).toBeUndefined()
  })
})
