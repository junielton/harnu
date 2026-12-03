// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setActivePinia, createPinia } from 'pinia'
import { useSessionsStore, type Folder, type Session } from '../src/renderer/src/stores/sessions'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { installPaneTabSync, unseenAgentTabs } from '../src/renderer/src/lib/pane-tab-sync'
import { focusTab } from '../src/renderer/src/lib/tab-layout'
import { paneTabRecordApi, settlePaneTabs } from './helpers/pane-tab-record'
import { buildDispatchActions } from '../src/renderer/src/stores/command-dispatch'

/**
 * BUG-186 — a pane opened (or re-focused through a dedup hit) must be shown, not only the first pane of a folder.
 * Before tabs shell S-6 this was a reveal tick that un-collapsed the helper panel; the panel went, and every side
 * pane is now a tab of its folder's layout. "Shown" is now: its tab is the active tab of its group. An agent's pane
 * opens unfocused and marked (spec S-6, until S-7), and a pane into another folder never moves the one on screen.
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
    modified: '2026-10-13T00:00:00.000Z',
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
  return { path: '/repo/a', alias: 'a', sessions: [], expanded: true, pinned: true, ...overrides }
}

function setup(): {
  helpers: ReturnType<typeof useHelpersStore>
  tabs: ReturnType<typeof useTabsStore>
} {
  const sessions = useSessionsStore()
  sessions.folders = [
    makeFolder({ path: '/repo/a', sessions: [makeSession({ sessionId: 's-a' })] }),
    makeFolder({
      path: '/repo/b',
      sessions: [makeSession({ sessionId: 's-b', projectPath: '/repo/b' })]
    })
  ]
  sessions.select('s-a') // visible folder is /repo/a
  return { helpers: useHelpersStore(), tabs: useTabsStore() }
}

beforeEach(() => {
  ;(window as unknown as { api: unknown }).api = new Proxy(paneTabRecordApi().api, {
    get(t: Record<string, unknown>, p: string) {
      return p in t ? t[p] : () => () => {}
    }
  })
  setActivePinia(createPinia())
  installPaneTabSync()
})

/** Whether `id` is the tab a group of `folder` shows. */
function shown(tabs: ReturnType<typeof useTabsStore>, folder: string, id: string): boolean {
  return Object.values(tabs.layoutOf(folder).groups).some((g) => g.activeTabId === id)
}

describe('BUG-186 a pane opened is shown', () => {
  it('AC-1: an operator shell pane into the visible folder (a pane already there) is the shown tab', async () => {
    const { helpers, tabs } = setup()
    const first = helpers.addShellHelper('/repo/a', '/repo/a')
    await settlePaneTabs()
    const second = helpers.addShellHelper('/repo/a', '/repo/a')
    await settlePaneTabs()
    expect(shown(tabs, '/repo/a', second)).toBe(true)
    expect(shown(tabs, '/repo/a', first)).toBe(false)
  })

  it('AC-2: every operator add path shows what it opened', async () => {
    const { helpers, tabs } = setup()
    helpers.addShellHelper('/repo/a', '/repo/a')
    await settlePaneTabs()
    const adds: Array<() => string> = [
      () => helpers.addShellHelper('/repo/a', '/repo/a'),
      () => helpers.addMarkdownHelper('/repo/a', '/repo/a/x.md', '/repo/a'),
      () => helpers.addMemoryHelper('/repo/a', '/repo/a', '/repo/a')
    ]
    for (const add of adds) {
      const id = add()
      await settlePaneTabs()
      expect(shown(tabs, '/repo/a', id)).toBe(true)
    }
  })

  it('AC-2: an agent pane into the visible folder opens unfocused, marked, never taking the shown tab', async () => {
    const { helpers, tabs } = setup()
    const mine = helpers.addShellHelper('/repo/a', '/repo/a')
    await settlePaneTabs()
    const agent = helpers.addMarkdownHelper('/repo/a', '/repo/a/y.md', '/repo/a', {
      origin: 'agent'
    })
    await settlePaneTabs()
    expect(tabs.layoutOf('/repo/a').tabs[agent]).toBeTruthy()
    expect(shown(tabs, '/repo/a', mine)).toBe(true)
    expect(unseenAgentTabs.value.has(agent)).toBe(true)
  })

  it('AC-2: a dedup hit that re-focuses an already-open pane shows it again', async () => {
    const { helpers, tabs } = setup()
    const md = helpers.addMarkdownHelper('/repo/a', '/repo/a/x.md', '/repo/a')
    await settlePaneTabs()
    const other = helpers.addShellHelper('/repo/a', '/repo/a')
    await settlePaneTabs()
    expect(shown(tabs, '/repo/a', md)).toBe(false)
    expect(helpers.addMarkdownHelper('/repo/a', '/repo/a/x.md', '/repo/a')).toBe(md) // dedup → same pane
    await settlePaneTabs()
    expect(helpers.panesForCurrentWorktree).toHaveLength(2)
    expect(shown(tabs, '/repo/a', md)).toBe(true)
    expect(shown(tabs, '/repo/a', other)).toBe(false)
  })

  it('AC-3: a pane into an OFF-screen folder never changes the visible one; agent badge path unchanged', async () => {
    const { helpers, tabs } = setup()
    const mine = helpers.addShellHelper('/repo/a', '/repo/a')
    await settlePaneTabs()
    const before = JSON.stringify(tabs.layoutOf('/repo/a'))
    helpers.addShellHelper('/repo/b', '/repo/b')
    buildDispatchActions().addMarkdownHelper('/repo/b', '/repo/b/x.md', '/repo/b')
    await settlePaneTabs()
    expect(JSON.stringify(tabs.layoutOf('/repo/a'))).toBe(before)
    expect(shown(tabs, '/repo/a', mine)).toBe(true)
    expect(helpers.unseenAgentPaneCount('/repo/b')).toBe(1)
  })

  it('AC-4: switching folders never changes which tab a folder shows', async () => {
    const { helpers, tabs } = setup()
    helpers.addShellHelper('/repo/a', '/repo/a')
    helpers.addShellHelper('/repo/b', '/repo/b')
    await settlePaneTabs()
    const a = JSON.stringify(tabs.layoutOf('/repo/a'))
    const b = JSON.stringify(tabs.layoutOf('/repo/b'))
    useSessionsStore().select('s-b')
    useSessionsStore().select('s-a')
    await settlePaneTabs()
    expect(JSON.stringify(tabs.layoutOf('/repo/a'))).toBe(a)
    expect(JSON.stringify(tabs.layoutOf('/repo/b'))).toBe(b)
  })

  it('AC-5: a tab the operator shows instead stays shown until the next add', async () => {
    const { helpers, tabs } = setup()
    const first = helpers.addShellHelper('/repo/a', '/repo/a')
    const second = helpers.addShellHelper('/repo/a', '/repo/a')
    await settlePaneTabs()
    tabs.update('/repo/a', (l) => focusTab(l, first))
    await settlePaneTabs()
    expect(shown(tabs, '/repo/a', first)).toBe(true)
    expect(shown(tabs, '/repo/a', second)).toBe(false)
    const third = helpers.addShellHelper('/repo/a', '/repo/a')
    await settlePaneTabs()
    expect(shown(tabs, '/repo/a', third)).toBe(true)
  })
})

describe('BUG-186 App.vue wiring', () => {
  const app = readFileSync(join(__dirname, '../src/renderer/src/App.vue'), 'utf8')

  it('no helper panel is left to collapse or reveal: the tab layout shows the pane', () => {
    expect(app).not.toContain('paneRevealTick')
    expect(app).not.toContain('agentPaneRevealTick')
    expect(app).not.toContain('layout.setHelperCollapsed')
    expect(app).not.toContain('layout.helperCollapsed')
    expect(app).toContain('installPaneTabSync()')
  })
})
