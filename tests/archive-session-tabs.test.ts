// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

/**
 * BUG: archiving a session dropped the whole layout (the global "Ready to start" screen). Archiving must behave like
 * closing its tab: the tab goes, the tab that comes up in its group takes the focus, the other groups stay, and with no
 * tab left the folder's Folder View shows. xterm, the font metrics and the PTY bridge are faked as in
 * `tests/tab-close.test.ts`; what is under test is the tab layout of the folder and the selection.
 */

const fakes = vi.hoisted(() => {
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
    constructor(opts: Record<string, unknown>) {
      this.options = { ...opts }
      FakeTerminal.all.push(this)
    }
    loadAddon(): void {
      // addons are not under test
    }
    open(el: HTMLElement): void {
      this.element = document.createElement('div')
      el.appendChild(this.element)
    }
    write(_data: string, cb?: () => void): void {
      cb?.()
    }
    resize(cols: number, rows: number): void {
      this.cols = cols
      this.rows = rows
    }
    onData(): { dispose: () => void } {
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

function row(id: string, folder: string) {
  return {
    sessionId: id,
    projectPath: folder,
    summary: id,
    firstPrompt: id,
    fullPath: `/home/u/.claude/projects/x/${id}.jsonl`,
    resumable: true,
    status: 'idle',
    modified: '2026-12-16T10:00:00.000Z'
  }
}

/** The slice of `window.api` this flow uses: a plain object, so the store sees every other bridge as absent. */
function fakeApi(saved = new Map<string, unknown>()) {
  let n = 0
  let pushArchive: ((p: { ids: string[] }) => void) | null = null
  const sub = () => () => {}
  const api: Record<string, unknown> = {
    ptyCreate: vi.fn(async () => `pty-${++n}`),
    onPtyData: sub,
    onPtyExit: sub,
    onPtyHibernated: sub,
    onProjectAdded: sub,
    onProjectRemoved: sub,
    onSessionAdded: sub,
    onSessionRemoved: sub,
    onSessionUpdated: sub,
    onSessionRegistry: sub,
    onHook: sub,
    onScreenState: sub,
    onApprovalPending: sub,
    onApprovalResolved: sub,
    onNotifyActivate: sub,
    onIndexUpdated: sub,
    onWatcherDegraded: sub,
    onSubagentUpdated: sub,
    onSubagentRemoved: sub,
    fleetReportShellSessions: vi.fn(),
    notify: vi.fn(),
    pushSend: vi.fn(),
    ptyTouchFocus: vi.fn(),
    ptySetOnScreen: vi.fn(),
    ptyPauseFlow: vi.fn(),
    ptyResumeFlow: vi.fn(),
    paneScreenSnapshot: vi.fn(),
    paneScreenDetach: vi.fn(),
    ptyWrite: vi.fn(),
    ptyResize: vi.fn(),
    ptyDestroy: vi.fn(),
    ptyListLive: vi.fn(async () => [] as unknown[]),
    ptyReplay: vi.fn(async () => ({ data: '', seq: 0 })),
    hooksStatus: vi.fn(async () => ({ injectPerSession: false })),
    tabLayoutsGet: vi.fn(async (folder: string) => saved.get(folder) ?? null),
    tabLayoutsSet: vi.fn((folder: string, layout: unknown) => void saved.set(folder, layout)),
    helpersGet: vi.fn(async () => null),
    foldersLoad: vi.fn(async () => [
      { path: A, alias: 'acme', sessions: ['s1', 's2', 's3'].map((id) => row(id, A)) },
      { path: B, alias: 'portal', sessions: [row('p1', B)] }
    ]),
    userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: [] })),
    orchestratorListArmed: vi.fn(async () => []),
    approvalsList: vi.fn(async () => []),
    sessionArchiveGet: vi.fn(async () => ({ ids: [], legacyImported: true })),
    sessionArchiveSet: vi.fn(async () => ({ ok: true })),
    onSessionArchiveChanged: (cb: (p: { ids: string[] }) => void) => {
      pushArchive = cb
      return () => {}
    }
  }
  return {
    api,
    saved,
    push: (ids: string[]) => pushArchive?.({ ids })
  }
}

const settle = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms))

let env: ReturnType<typeof fakeApi>

async function load() {
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
  const { useTabsStore } = await import('../src/renderer/src/stores/tabs')
  const host = await import('../src/renderer/src/lib/session-host')
  const groups = await import('../src/renderer/src/lib/tab-groups')
  const layouts = await import('../src/renderer/src/lib/tab-layout')
  const sync = await import('../src/renderer/src/lib/tab-sync')
  const view = await import('../src/renderer/src/lib/folder-view-hold')
  const sessions = useSessionsStore()
  await sessions.init()
  host.installSessionHost()
  sync.installTabSync()
  const tabs = useTabsStore()

  /** Open `ids` as tabs in the active group, the last one in front, as sidebar clicks do. */
  async function open(...ids: string[]): Promise<void> {
    for (const id of ids) {
      sessions.select(id)
      await settle()
    }
  }
  const layout = () => tabs.layoutOf(A)
  const tabOf = (id: string) => groups.sessionTabOf(layout(), id)
  const shownIn = (groupId = layout().activeGroupId) => groups.sessionShownBy(layout(), groupId)
  return { host, groups, layouts, sync, view, sessions, tabs, open, layout, tabOf, shownIn }
}

beforeEach(() => {
  vi.resetModules()
  fakes.FakeTerminal.all = []
  document.body.innerHTML = ''
  localStorage.clear()
  env = fakeApi()
  ;(window as unknown as { api: unknown }).api = env.api
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver
})

afterEach(() => {
  delete (window as unknown as { api?: unknown }).api
})

describe('archiving a session closes its tab', () => {
  it('the tab shown next in the group becomes the focused one (AC-1)', async () => {
    const t = await load()
    await t.open('s1', 's2')

    t.sessions.archiveSession('s2')
    await settle()

    expect(t.tabOf('s2')).toBeUndefined()
    expect(t.shownIn()).toBe('s1')
    expect(t.sessions.selectedId).toBe('s1')
  })

  it('the same when main pushes the archive, as the archive_session verb does (AC-1)', async () => {
    const t = await load()
    await t.open('s1', 's2')

    env.push(['s2'])
    await settle()

    expect(t.tabOf('s2')).toBeUndefined()
    expect(t.sessions.selectedId).toBe('s1')
  })

  it("with no tab left the folder's Folder View shows (AC-2)", async () => {
    const t = await load()
    await t.open('s1')

    t.sessions.archiveSession('s1')
    await settle()

    expect(Object.keys(t.layout().tabs)).toHaveLength(0)
    expect(t.sessions.selectedId).toBeNull()
    expect(t.sessions.selectedFolderPath).toBe(A)
    expect(t.view.folderViewOnScreen(A)).toBe(true)
  })

  it('the other tab groups stay on screen with their tabs (AC-3)', async () => {
    const t = await load()
    await t.open('s1', 's2')
    const left = t.layout().activeGroupId
    t.tabs.update(A, (l) => t.layouts.splitGroup(l, left, 'row'))
    const right = t.layout().activeGroupId
    expect(right).not.toBe(left)
    await t.open('s3')
    expect(t.shownIn(right)).toBe('s3')

    // The focused session: its group shows what it showed before, the other group is untouched.
    t.sessions.archiveSession('s3')
    await settle()

    expect(t.shownIn(left)).toBe('s1')
    expect(t.tabOf('s1')).toBeDefined()
    expect(t.shownIn(right)).toBe('s2')
    expect(t.sessions.selectedId).toBe('s2')
    expect(t.sync.folderOnScreen(t.sessions)).toBe(A)

    // The last tab of a group: the group goes, the other one stays and takes the focus.
    t.sessions.archiveSession('s2')
    await settle()

    expect(Object.keys(t.layout().groups)).toEqual([left])
    expect(t.sessions.selectedId).toBe('s1')
    expect(t.sync.folderOnScreen(t.sessions)).toBe(A)
  })

  it('archiving a session that is not focused moves nothing on screen (AC-4)', async () => {
    const t = await load()
    await t.open('s1', 's2')
    const group = t.layout().activeGroupId

    t.sessions.archiveSession('s1')
    await settle()

    expect(t.tabOf('s1')).toBeUndefined()
    expect(t.layout().activeGroupId).toBe(group)
    expect(t.shownIn()).toBe('s2')
    expect(t.sessions.selectedId).toBe('s2')

    // A row of a folder that is not on screen.
    await t.open('p1')
    await t.open('s2')
    t.sessions.archiveSession('p1')
    await settle()
    expect(t.sessions.selectedId).toBe('s2')
    expect(t.sync.folderOnScreen(t.sessions)).toBe(A)
    expect(t.groups.sessionTabOf(t.tabs.layoutOf(B), 'p1')).toBeUndefined()
  })

  it('a session in a folder whose layout was not read yet loses its saved tab too (AC-4)', async () => {
    const layouts = await import('../src/renderer/src/lib/tab-layout')
    env.saved.set(
      B,
      layouts.openTab(layouts.createLayout(), {
        kind: 'session',
        target: 'p1',
        openedBy: 'operator'
      })
    )
    const t = await load()
    await t.open('s1')

    t.sessions.archiveSession('p1')
    await settle()

    await t.tabs.load(B)
    expect(t.groups.sessionTabOf(t.tabs.layoutOf(B), 'p1')).toBeUndefined()
    expect(t.sessions.selectedId).toBe('s1')
    expect(t.sync.folderOnScreen(t.sessions)).toBe(A)
  })

  it('a Folder View held over agent tabs is not covered by an archive (AC-4)', async () => {
    const t = await load()
    t.sessions.selectFolder(A)
    await settle()
    for (const id of ['s1', 's2']) {
      t.tabs.update(A, (l) =>
        t.layouts.openTab(l, { kind: 'session', target: id, openedBy: 'agent' })
      )
    }
    t.tabs.holdFolderView(A)
    expect(t.view.folderViewOnScreen(A)).toBe(true)

    env.push(['s2'])
    await settle()

    expect(t.tabOf('s2')).toBeUndefined()
    expect(t.sessions.selectedId).toBeNull()
    expect(t.view.folderViewOnScreen(A)).toBe(true)
  })

  it('tears the terminal down without the "still running" hint, and unarchive still works (AC-5)', async () => {
    const t = await load()
    const { useUiStore } = await import('../src/renderer/src/stores/ui')
    await t.open('s1', 's2')
    const groupId = t.layout().activeGroupId
    const hostId = t.groups.hostIdFor(A, groupId)
    const el = document.createElement('div')
    document.body.appendChild(el)
    t.host.registerHost(hostId, el, { focusRegionId: hostId, primary: true })
    await t.host.showInHost(hostId, 's2')
    const term = fakes.FakeTerminal.all[0]!

    t.sessions.archiveSession('s2')
    await settle()

    expect(term.disposed).toBe(true)
    expect(env.api.ptyDestroy).toHaveBeenCalledTimes(1)
    expect(t.sessions.isArchived('s2')).toBe(true)
    expect(env.api.sessionArchiveSet).toHaveBeenLastCalledWith(['s2'], true)
    expect(useUiStore().toasts).toHaveLength(0)

    t.sessions.unarchiveSession('s2')
    expect(t.sessions.isArchived('s2')).toBe(false)
    expect(env.api.sessionArchiveSet).toHaveBeenLastCalledWith(['s2'], false)
    expect(t.sessions.findSessionById('s2')).not.toBeNull()
  })
})
