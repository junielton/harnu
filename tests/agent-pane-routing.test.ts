// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useSessionsStore, type Folder, type Session } from '../src/renderer/src/stores/sessions'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { buildDispatchActions } from '../src/renderer/src/stores/command-dispatch'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { installPaneTabSync, unseenAgentTabs } from '../src/renderer/src/lib/pane-tab-sync'
import { paneTabRecordApi, settlePaneTabs } from './helpers/pane-tab-record'
import { focusGroup, splitGroup } from '../src/renderer/src/lib/tab-layout'

/**
 * 2026-07-13 agent-pane-routing design — the two root causes pinned together:
 *
 *  1. **The hijack** (`command-dispatch.ts:134`, now removed): an agent pane
 *     used to route by `sessions.selectedSession?.projectPath` — whichever
 *     folder the operator happened to be looking at when the tool FIRED, not
 *     the folder that asked for it. Regression test below: dispatch with
 *     folder A selected as B, assert the pane lands in A.
 *  2. **The badge + coalesced alert** (new): an agent-origin pane landing in
 *     a non-visible folder must increment that folder's unseen counter and
 *     queue exactly one coalesced OS alert per burst; a human-origin pane
 *     (every non-agent call site) must never touch either.
 *
 * `window.api` is untouched by any assertion here — `mutateWorktree`'s flush
 * and the alert's `notify` call are both scheduled via `setTimeout`, so a
 * synchronous test never reaches them (this store touches `window` only past
 * that boundary, matching `sessions-store.test.ts`'s no-mock convention).
 */

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    sessionId: 'sess-default',
    fullPath: '',
    fileMtime: 0,
    firstPrompt: '',
    summary: '',
    messageCount: 0,
    created: '',
    modified: '2026-07-13T00:00:00.000Z',
    gitBranch: '',
    projectPath: '/repo/a',
    isSidechain: false,
    status: 'active',
    resumable: true,
    bridged: false,
    ...overrides
  }
}

function makeFolder(overrides: Partial<Folder> = {}): Folder {
  return {
    path: '/repo/a',
    alias: 'a',
    sessions: [],
    expanded: true,
    pinned: true,
    ...overrides
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
})

/**
 * Tabs shell S-6: every side pane is a tab of its folder's layout, and a resume opens a session tab. The tests that
 * read where a pane is SHOWN wire the panes to the layouts with a fake layout file.
 */
function withPaneTabs(): ReturnType<typeof useTabsStore> {
  ;(window as unknown as { api: unknown }).api = new Proxy(paneTabRecordApi().api, {
    get(t: Record<string, unknown>, p: string) {
      return p in t ? t[p] : () => () => {}
    }
  })
  installPaneTabSync()
  return useTabsStore()
}

/** Whether `id` is the tab a group of `folder` shows. */
function shown(tabs: ReturnType<typeof useTabsStore>, folder: string, id: string): boolean {
  return Object.values(tabs.layoutOf(folder).groups).some((g) => g.activeTabId === id)
}

describe('agent-pane-routing — the hijack regression', () => {
  it('open_file (folder A) while the operator is looking at folder B lands the pane in A, not B', () => {
    const sessions = useSessionsStore()
    const helpers = useHelpersStore()

    const sessB = makeSession({ sessionId: 'sess-b', projectPath: '/repo/b' })
    sessions.folders = [
      makeFolder({ path: '/repo/a', alias: 'a', sessions: [] }),
      makeFolder({ path: '/repo/b', alias: 'b', sessions: [sessB] })
    ]
    // The operator is currently looking at folder B.
    sessions.select('sess-b')
    expect(sessions.selectedSession?.projectPath).toBe('/repo/b')

    const actions = buildDispatchActions()
    // The router hands the shim the CALLING session's folder (A) — exactly
    // what `openFileHandler` dispatches after `resolvePaneFolder` resolves it.
    actions.addMarkdownHelper('/repo/a', '/repo/a/design.md', '/repo/a')

    expect(helpers.byWorktree.get('/repo/a')?.panes).toHaveLength(1)
    expect(helpers.byWorktree.get('/repo/a')?.panes[0]).toMatchObject({
      type: 'markdown',
      filePath: '/repo/a/design.md'
    })
    // Folder B (the live selection) never receives it — that was the bug.
    expect(helpers.byWorktree.get('/repo/b')).toBeUndefined()
  })

  it('addShellHelper/addResumeHelper also ignore the live selection', async () => {
    const tabs = withPaneTabs()
    const sessions = useSessionsStore()
    const helpers = useHelpersStore()
    sessions.folders = [
      makeFolder({ path: '/repo/a', sessions: [] }),
      makeFolder({
        path: '/repo/b',
        sessions: [makeSession({ sessionId: 's-b', projectPath: '/repo/b' })]
      })
    ]
    sessions.select('s-b')

    const actions = buildDispatchActions()
    actions.addShellHelper('/repo/a', '/repo/a')
    actions.addResumeHelper('/repo/a', 'resume-uuid', '/repo/a')

    await settlePaneTabs()
    const panes = helpers.byWorktree.get('/repo/a')?.panes ?? []
    expect(panes.map((p) => p.type)).toEqual(['shell'])
    // Tabs shell S-6: a resume is a session tab of the folder that asked, not a Claude pane.
    const kinds = Object.values(tabs.layoutOf('/repo/a').tabs).map((t) => [t.kind, t.target])
    expect(kinds).toContainEqual(['session', 'resume-uuid'])
    expect(helpers.byWorktree.get('/repo/b')?.panes ?? []).toHaveLength(0)
    expect(Object.keys(tabs.layoutOf('/repo/b').tabs)).toHaveLength(0)
  })
})

describe('agent-pane-routing — origin + unseen badge', () => {
  it('an agent-origin pane into a NON-visible folder bumps the unseen counter', () => {
    const sessions = useSessionsStore()
    const helpers = useHelpersStore()
    sessions.folders = [
      makeFolder({ path: '/repo/a', sessions: [] }),
      makeFolder({
        path: '/repo/b',
        sessions: [makeSession({ sessionId: 's-b', projectPath: '/repo/b' })]
      })
    ]
    sessions.select('s-b') // visible folder is B

    const actions = buildDispatchActions()
    actions.addMarkdownHelper('/repo/a', '/repo/a/x.md', '/repo/a')

    expect(helpers.unseenAgentPaneCount('/repo/a')).toBe(1)
    expect(helpers.unseenAgentPaneCount('/repo/b')).toBe(0)
  })

  it('an agent-origin pane into the CURRENTLY visible folder never bumps the counter', () => {
    const sessions = useSessionsStore()
    const helpers = useHelpersStore()
    sessions.folders = [
      makeFolder({ path: '/repo/a', sessions: [makeSession({ sessionId: 's-a' })] })
    ]
    sessions.select('s-a') // visible folder IS a

    const actions = buildDispatchActions()
    actions.addMarkdownHelper('/repo/a', '/repo/a/x.md', '/repo/a')

    expect(helpers.unseenAgentPaneCount('/repo/a')).toBe(0)
  })

  it('BUG-29: an agent-origin pane into the CURRENTLY visible folder is a tab there, marked until it is shown', async () => {
    const tabs = withPaneTabs()
    const sessions = useSessionsStore()
    const helpers = useHelpersStore()
    sessions.folders = [
      makeFolder({ path: '/repo/a', sessions: [makeSession({ sessionId: 's-a' })] })
    ]
    sessions.select('s-a') // visible folder IS a

    const actions = buildDispatchActions()
    // Stack already has a pane (the BUG-29 precondition — no false→true edge
    // exists for the second add) before the agent pane lands.
    const mine = helpers.addShellHelper('/repo/a', '/repo/a')
    await settlePaneTabs()
    const id = actions.addMarkdownHelper('/repo/a', '/repo/a/x.md', '/repo/a')
    await settlePaneTabs()

    // Tabs shell S-6 (until S-7): it opens in the active group, unfocused and marked; the operator's tab stays shown.
    expect(tabs.layoutOf('/repo/a').tabs[id]).toBeTruthy()
    expect(unseenAgentTabs.value.has(id)).toBe(true)
    expect(shown(tabs, '/repo/a', mine)).toBe(true)
  })

  it('an agent-origin pane into a NON-visible folder never changes the visible folder', async () => {
    const tabs = withPaneTabs()
    const sessions = useSessionsStore()
    const helpers = useHelpersStore()
    sessions.folders = [
      makeFolder({ path: '/repo/a', sessions: [] }),
      makeFolder({
        path: '/repo/b',
        sessions: [makeSession({ sessionId: 's-b', projectPath: '/repo/b' })]
      })
    ]
    sessions.select('s-b') // visible folder is B

    const actions = buildDispatchActions()
    const mine = helpers.addShellHelper('/repo/b', '/repo/b')
    await settlePaneTabs()
    const before = JSON.stringify(tabs.layoutOf('/repo/b'))
    actions.addMarkdownHelper('/repo/a', '/repo/a/x.md', '/repo/a')
    await settlePaneTabs()

    expect(JSON.stringify(tabs.layoutOf('/repo/b'))).toBe(before)
    expect(shown(tabs, '/repo/b', mine)).toBe(true)
  })

  it('BUG-186: a HUMAN-origin pane into the visible folder is the shown tab (and never the unseen badge)', async () => {
    const tabs = withPaneTabs()
    const sessions = useSessionsStore()
    const helpers = useHelpersStore()
    sessions.folders = [
      makeFolder({ path: '/repo/a', sessions: [makeSession({ sessionId: 's-a' })] })
    ]
    sessions.select('s-a')

    // Direct store call, no `origin` opt — the shape every human call site uses.
    const id = helpers.addMarkdownHelper('/repo/a', '/repo/a/x.md', '/repo/a')
    await settlePaneTabs()

    expect(shown(tabs, '/repo/a', id)).toBe(true)
    expect(unseenAgentTabs.value.has(id)).toBe(false)
    expect(helpers.unseenAgentPaneCount('/repo/a')).toBe(0)
  })

  it('a HUMAN-origin pane (no opts) never bumps the counter, even into a non-visible folder', () => {
    const sessions = useSessionsStore()
    const helpers = useHelpersStore()
    sessions.folders = [
      makeFolder({ path: '/repo/a', sessions: [] }),
      makeFolder({
        path: '/repo/b',
        sessions: [makeSession({ sessionId: 's-b', projectPath: '/repo/b' })]
      })
    ]
    sessions.select('s-b')

    // Direct store call — the shape every human call site (Topbar, FolderMenu,
    // ExplorerPane, SessionMenu, HelperStack) uses: no `origin` opt.
    helpers.addMarkdownHelper('/repo/a', '/repo/a/x.md', '/repo/a')

    expect(helpers.unseenAgentPaneCount('/repo/a')).toBe(0)
  })

  it('selecting ANY session in the folder clears its unseen counter', () => {
    const sessions = useSessionsStore()
    const helpers = useHelpersStore()
    const sessA2 = makeSession({ sessionId: 's-a2', projectPath: '/repo/a' })
    sessions.folders = [
      makeFolder({ path: '/repo/a', sessions: [makeSession({ sessionId: 's-a1' }), sessA2] }),
      makeFolder({
        path: '/repo/b',
        sessions: [makeSession({ sessionId: 's-b', projectPath: '/repo/b' })]
      })
    ]
    sessions.select('s-b')

    const actions = buildDispatchActions()
    actions.addMarkdownHelper('/repo/a', '/repo/a/x.md', '/repo/a')
    expect(helpers.unseenAgentPaneCount('/repo/a')).toBe(1)

    // Selecting a DIFFERENT session in the SAME folder still clears it.
    sessions.select('s-a2')
    expect(helpers.unseenAgentPaneCount('/repo/a')).toBe(0)
  })

  it('a dedup hit (re-opening the same file) does not double-count', () => {
    const sessions = useSessionsStore()
    const helpers = useHelpersStore()
    sessions.folders = [
      makeFolder({ path: '/repo/a', sessions: [] }),
      makeFolder({
        path: '/repo/b',
        sessions: [makeSession({ sessionId: 's-b', projectPath: '/repo/b' })]
      })
    ]
    sessions.select('s-b')

    const actions = buildDispatchActions()
    actions.addMarkdownHelper('/repo/a', '/repo/a/x.md', '/repo/a')
    actions.addMarkdownHelper('/repo/a', '/repo/a/x.md', '/repo/a') // same file → dedup
    expect(helpers.unseenAgentPaneCount('/repo/a')).toBe(1)
  })
})

describe('agent-pane-routing — coalesced OS alert', () => {
  it('queues ONE notify() call for a burst of agent panes into the same non-visible folder', () => {
    vi.useFakeTimers()
    try {
      const sessions = useSessionsStore()
      const notify = vi.fn()
      ;(window as unknown as { api: unknown }).api = new Proxy(
        { notify },
        { get: (t: Record<string, unknown>, p: string) => (p in t ? t[p] : () => () => {}) }
      )
      const sessA = makeSession({
        sessionId: 's-a',
        projectPath: '/repo/a',
        modified: '2026-07-13T10:00:00.000Z'
      })
      const sessB = makeSession({ sessionId: 's-b', projectPath: '/repo/b' })
      sessions.folders = [
        makeFolder({ path: '/repo/a', alias: 'a', sessions: [sessA] }),
        makeFolder({ path: '/repo/b', alias: 'b', sessions: [sessB] })
      ]
      sessions.select('s-b')

      const actions = buildDispatchActions()
      actions.addMarkdownHelper('/repo/a', '/repo/a/1.md', '/repo/a')
      actions.addMarkdownHelper('/repo/a', '/repo/a/2.md', '/repo/a')
      actions.addMarkdownHelper('/repo/a', '/repo/a/3.md', '/repo/a')

      expect(notify).not.toHaveBeenCalled() // still inside the coalescing window
      vi.runAllTimers()

      expect(notify).toHaveBeenCalledTimes(1)
      const payload = notify.mock.calls[0][0] as { title: string; sessionId: string }
      expect(payload.title).toContain('3')
      expect(payload.sessionId).toBe('s-a') // the folder's most recently active session
    } finally {
      vi.useRealTimers()
    }
  })

  it('never fires when the target folder is already visible', () => {
    vi.useFakeTimers()
    try {
      const sessions = useSessionsStore()
      const notify = vi.fn()
      ;(window as unknown as { api: unknown }).api = new Proxy(
        { notify },
        { get: (t: Record<string, unknown>, p: string) => (p in t ? t[p] : () => () => {}) }
      )
      sessions.folders = [
        makeFolder({ path: '/repo/a', sessions: [makeSession({ sessionId: 's-a' })] })
      ]
      sessions.select('s-a')

      const actions = buildDispatchActions()
      actions.addMarkdownHelper('/repo/a', '/repo/a/1.md', '/repo/a')
      vi.runAllTimers()

      expect(notify).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a visit DURING the coalescing window cancels the pending alert for panes already seen — a later re-leave must not resurrect it', () => {
    vi.useFakeTimers()
    try {
      const sessions = useSessionsStore()
      const helpers = useHelpersStore()
      const notify = vi.fn()
      ;(window as unknown as { api: unknown }).api = new Proxy(
        { notify },
        { get: (t: Record<string, unknown>, p: string) => (p in t ? t[p] : () => () => {}) }
      )
      const sessA = makeSession({ sessionId: 's-a', projectPath: '/repo/a' })
      const sessB = makeSession({ sessionId: 's-b', projectPath: '/repo/b' })
      sessions.folders = [
        makeFolder({ path: '/repo/a', alias: 'a', sessions: [sessA] }),
        makeFolder({ path: '/repo/b', alias: 'b', sessions: [sessB] })
      ]
      sessions.select('s-b') // looking at B

      const actions = buildDispatchActions()
      actions.addMarkdownHelper('/repo/a', '/repo/a/1.md', '/repo/a') // agent opens into A, unseen

      // The operator visits A inside the 1.5s coalescing window — they SAW it.
      vi.advanceTimersByTime(200)
      sessions.select('s-a')
      expect(helpers.unseenAgentPaneCount('/repo/a')).toBe(0)

      // ...then leaves again before the original timer would have fired.
      sessions.select('s-b')
      vi.runAllTimers()

      // No stale "you missed a pane" notification for something already seen.
      expect(notify).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})

/* ---- Tabs shell S-7: where an agent's tab goes (spec "Opened by an agent", D-2) ------------------------------- */

describe('agent-pane-routing — tabs shell S-7', () => {
  const A = '/repo/a'

  function onScreen(): ReturnType<typeof useSessionsStore> {
    const sessions = useSessionsStore()
    sessions.folders = [makeFolder({ path: A, sessions: [makeSession({ sessionId: 's-a' })] })]
    sessions.select('s-a')
    return sessions
  }

  /** What every group shows, and which group is active: what an agent must never change. */
  function view(tabs: ReturnType<typeof useTabsStore>, folder: string): string {
    const l = tabs.layoutOf(folder)
    return JSON.stringify({
      active: l.activeGroupId,
      shows: Object.fromEntries(Object.values(l.groups).map((g) => [g.id, g.activeTabId]))
    })
  }

  function groupOfTab(tabs: ReturnType<typeof useTabsStore>, folder: string, id: string): string {
    return Object.values(tabs.layoutOf(folder).groups).find((g) => g.tabOrder.includes(id))!.id
  }

  /** The pane-tab fakes, plus main's answer for an agent terminal: it is running. */
  function withAgentPanes(): ReturnType<typeof useTabsStore> {
    const tabs = withPaneTabs()
    const api = (window as unknown as { api: Record<string, unknown> }).api
    api.terminalStatus = async () => ({ known: true, state: 'running' })
    return tabs
  }

  it('agent tabs never cover or take the focus', async () => {
    const tabs = withAgentPanes()
    onScreen()
    const helpers = useHelpersStore()
    const actions = buildDispatchActions()

    // The operator types in a terminal: the only group shows it, and the keyboard is in it.
    const mine = helpers.addShellHelper(A, A)
    await settlePaneTabs()
    const typing = document.createElement('textarea')
    document.body.appendChild(typing)
    typing.focus()
    const g1 = groupOfTab(tabs, A, mine)

    // With a single group, the first agent tab opens a second group on the right and shows it there (D-2).
    const file = actions.addMarkdownHelper(A, `${A}/report.md`, A)
    await settlePaneTabs()
    let l = tabs.layoutOf(A)
    expect(l.tabs[file]?.kind).toBe('file')
    expect(l.root.type).toBe('split')
    if (l.root.type === 'split') {
      expect(l.root.direction).toBe('row')
      expect(l.root.first).toEqual({ type: 'group', groupId: g1 })
    }
    const g2 = groupOfTab(tabs, A, file)
    expect(g2).not.toBe(g1)
    expect(l.groups[g2]!.activeTabId).toBe(file)
    expect(l.activeGroupId).toBe(g1)
    expect(shown(tabs, A, mine)).toBe(true)
    expect(document.activeElement).toBe(typing)

    // Every other verb: a tab of the folder with the id the verb answers, in the group used last that is not the
    // active one, never shown over what that group shows, never moving the active group or the keyboard.
    const before = view(tabs, A)
    const opened: Array<[string, string]> = []
    opened.push(['canvas', actions.addCanvasHelper(A, `${A}/plan.harnucanvas.json`, A)])
    opened.push([
      'terminal',
      actions.addShellHelper(A, A, {
        paneId: 'term-agent-1',
        ptyId: 'pty-agent-1',
        ownerSessionId: 's-a',
        spawnedAt: Date.now()
      })
    ])
    opened.push([
      'browser',
      actions.addBrowserHelper!(A, {
        paneId: 'browser-agent-1',
        url: 'http://127.0.0.1:5173/',
        openedBy: 'agent',
        partition: 'agent',
        ownerSessionId: 's-a',
        name: ''
      } as never)
    ])
    opened.push(['walk', helpers.addWalkHelper(A, 'wlk-1', 'run-1', { origin: 'agent' })])
    await settlePaneTabs()
    l = tabs.layoutOf(A)
    for (const [kind, id] of opened) {
      expect(l.tabs[id]?.kind, kind).toBe(kind)
      expect(groupOfTab(tabs, A, id), kind).toBe(g2)
    }
    const resumed = actions.addResumeHelper(A, 'resume-uuid', A)
    await settlePaneTabs()
    l = tabs.layoutOf(A)
    const sessionTab = Object.values(l.tabs).find(
      (t) => t.kind === 'session' && t.target === resumed
    )
    expect(sessionTab).toBeTruthy()
    expect(groupOfTab(tabs, A, sessionTab!.id)).toBe(g2)
    expect(view(tabs, A)).toBe(before)
    expect(document.activeElement).toBe(typing)

    // Three groups: the agent's tab goes to the group used last that is not the active one.
    const g3 = (() => {
      tabs.update(A, (x) => splitGroup(x, g2, 'row'))
      return tabs.layoutOf(A).activeGroupId
    })()
    tabs.update(A, (x) => focusGroup(x, g1))
    tabs.update(A, (x) => focusGroup(x, g3))
    tabs.update(A, (x) => focusGroup(x, g1))
    const shownBefore = view(tabs, A)
    const late = actions.addMarkdownHelper(A, `${A}/late.md`, A)
    await settlePaneTabs()
    expect(groupOfTab(tabs, A, late)).toBe(g3)
    expect(view(tabs, A)).toBe(shownBefore)

    // A browser page in use: the operator's browser is what the active group shows; an agent file never covers it.
    const page = helpers.addBrowserHelper(A, {
      paneId: 'browser-operator-1',
      url: 'http://127.0.0.1:5173/app',
      openedBy: 'operator',
      partition: 'operator',
      ownerSessionId: null,
      name: ''
    } as never)
    await settlePaneTabs()
    expect(shown(tabs, A, page)).toBe(true)
    const pageGroup = groupOfTab(tabs, A, page)
    expect(tabs.layoutOf(A).activeGroupId).toBe(pageGroup)
    const inUse = view(tabs, A)
    const another = actions.addMarkdownHelper(A, `${A}/another.md`, A)
    await settlePaneTabs()
    expect(groupOfTab(tabs, A, another)).not.toBe(pageGroup)
    expect(view(tabs, A)).toBe(inUse)
    expect(shown(tabs, A, page)).toBe(true)
    expect(document.activeElement).toBe(typing)
    typing.remove()
  })
})
