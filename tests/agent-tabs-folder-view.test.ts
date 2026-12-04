// @vitest-environment jsdom
/**
 * Tabs shell S-7 — an agent's tab never covers what the operator looks at, and that includes the Folder View. The
 * first tab an agent opens in a folder whose layout is empty, while that folder's Folder View is on screen, is added to
 * the layout and marked, but the Folder View stays; the folder's sidebar badge counts it as for a folder that is not on
 * screen. The tabs show when the operator clicks the folder, a session or the notice, or opens a tab.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useSessionsStore, type Folder, type Session } from '../src/renderer/src/stores/sessions'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { buildDispatchActions } from '../src/renderer/src/stores/command-dispatch'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { installPaneTabSync, unseenAgentTabs } from '../src/renderer/src/lib/pane-tab-sync'
import { folderViewOnScreen } from '../src/renderer/src/lib/folder-view-hold'
import { folderOnScreen, installTabSync } from '../src/renderer/src/lib/tab-sync'
import { paneTabRecordApi, settlePaneTabs } from './helpers/pane-tab-record'

const A = '/repo/a'
const B = '/repo/b'

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    sessionId: 's-a',
    fullPath: '',
    fileMtime: 0,
    firstPrompt: '',
    summary: '',
    messageCount: 0,
    created: '',
    modified: '2026-12-03T00:00:00.000Z',
    gitBranch: '',
    projectPath: A,
    isSidechain: false,
    status: 'active',
    resumable: true,
    bridged: false,
    ...overrides
  }
}

function makeFolder(path: string, sessions: Session[]): Folder {
  return { path, alias: path.split('/').pop()!, sessions, expanded: true, pinned: true }
}

beforeEach(() => {
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy(paneTabRecordApi().api, {
    get(t: Record<string, unknown>, p: string) {
      return p in t ? t[p] : () => () => {}
    }
  })
  installPaneTabSync()
})

/** Folder A on screen as its Folder View (selected as a folder, an empty layout read). */
async function folderViewOfA(): Promise<{
  sessions: ReturnType<typeof useSessionsStore>
  tabs: ReturnType<typeof useTabsStore>
}> {
  const sessions = useSessionsStore()
  sessions.folders = [
    makeFolder(A, [makeSession()]),
    makeFolder(B, [makeSession({ sessionId: 's-b', projectPath: B })])
  ]
  sessions.selectFolder(A)
  const tabs = useTabsStore()
  await tabs.load(A)
  await settlePaneTabs()
  expect(folderViewOnScreen(A)).toBe(true)
  return { sessions, tabs }
}

describe('an agent tab never covers the Folder View (tabs shell S-7)', () => {
  it('the tab is added and marked, the Folder View stays and the folder gets its badge', async () => {
    const { tabs } = await folderViewOfA()
    const helpers = useHelpersStore()
    const file = buildDispatchActions().addMarkdownHelper(A, `${A}/report.md`, A)
    await settlePaneTabs()

    expect(tabs.layoutOf(A).tabs[file]).toBeTruthy()
    expect(unseenAgentTabs.value.has(file)).toBe(true)
    expect(folderViewOnScreen(A)).toBe(true)
    expect(helpers.unseenAgentPaneCount(A)).toBe(1)

    // A second one too: still the Folder View, the badge counts both.
    buildDispatchActions().addCanvasHelper(A, `${A}/plan.harnucanvas.json`, A)
    await settlePaneTabs()
    expect(folderViewOnScreen(A)).toBe(true)
    expect(helpers.unseenAgentPaneCount(A)).toBe(2)
  })

  it('clicking the folder shows the tabs and clears the badge', async () => {
    const { sessions } = await folderViewOfA()
    const helpers = useHelpersStore()
    buildDispatchActions().addMarkdownHelper(A, `${A}/report.md`, A)
    await settlePaneTabs()
    sessions.selectFolder(A)
    expect(folderViewOnScreen(A)).toBe(false)
    expect(helpers.unseenAgentPaneCount(A)).toBe(0)
  })

  it('clicking the notice shows the tabs', async () => {
    const { sessions } = await folderViewOfA()
    buildDispatchActions().addMarkdownHelper(A, `${A}/report.md`, A)
    await settlePaneTabs()
    // The notice activates the folder's session (`notify:activate` → `activateSession`).
    expect(sessions.activateSession('s-a')).toBe(true)
    expect(useTabsStore().isFolderViewHeld(A)).toBe(false)
    // What is on screen: the folder's tabs, not its Folder View.
    expect(folderViewOnScreen(A)).toBe(false)
    expect(folderOnScreen(sessions)).toBe(A)
  })

  it('clicking a session shows the tabs', async () => {
    const { sessions } = await folderViewOfA()
    buildDispatchActions().addMarkdownHelper(A, `${A}/report.md`, A)
    await settlePaneTabs()
    sessions.select('s-a')
    expect(useTabsStore().isFolderViewHeld(A)).toBe(false)
    // What is on screen: the folder's tabs, not its Folder View.
    expect(folderViewOnScreen(A)).toBe(false)
    expect(folderOnScreen(sessions)).toBe(A)
    expect(useHelpersStore().unseenAgentPaneCount(A)).toBe(0)
  })

  it('the operator opening a tab shows the tabs', async () => {
    await folderViewOfA()
    const helpers = useHelpersStore()
    buildDispatchActions().addMarkdownHelper(A, `${A}/report.md`, A)
    await settlePaneTabs()
    expect(folderViewOnScreen(A)).toBe(true)
    helpers.addExplorerHelper(A, A)
    await settlePaneTabs()
    expect(folderViewOnScreen(A)).toBe(false)
    expect(helpers.unseenAgentPaneCount(A)).toBe(0)
  })

  it('with another folder on screen nothing changes', async () => {
    const { sessions, tabs } = await folderViewOfA()
    const helpers = useHelpersStore()
    sessions.select('s-b')
    await settlePaneTabs()
    buildDispatchActions().addMarkdownHelper(A, `${A}/report.md`, A)
    await settlePaneTabs()
    expect(helpers.unseenAgentPaneCount(A)).toBe(1)
    expect(Object.keys(tabs.layoutOf(A).tabs)).toHaveLength(1)
    // Coming back to the folder shows its tabs, as before.
    sessions.selectFolder(A)
    expect(folderViewOnScreen(A)).toBe(false)
    expect(helpers.unseenAgentPaneCount(A)).toBe(0)
  })

  it("a session an agent creates leaves the Folder View on screen (the orchestrator's door)", async () => {
    installTabSync() // App.vue keeps the selection and the layouts in step
    const { sessions, tabs } = await folderViewOfA()
    sessions.insertAgentSession({
      syntheticId: 'synthetic-x',
      correlationId: 'corr-x',
      folderPath: A
    })
    await settlePaneTabs()
    // Nothing the operator asked for: the folder stays selected and its Folder View on screen, its boot is queued.
    expect(sessions.selectedFolderPath).toBe(A)
    expect(folderViewOnScreen(A)).toBe(true)
    expect(sessions.agentBootQueue).toContain('synthetic-x')
    expect(Object.values(tabs.layoutOf(A).tabs).some((t) => t.openedBy === 'operator')).toBe(false)
  })

  it('a layout that already has tabs is not held', async () => {
    const { tabs } = await folderViewOfA()
    const helpers = useHelpersStore()
    helpers.addExplorerHelper(A, A)
    await settlePaneTabs()
    expect(folderViewOnScreen(A)).toBe(false)
    const file = buildDispatchActions().addMarkdownHelper(A, `${A}/report.md`, A)
    await settlePaneTabs()
    expect(tabs.layoutOf(A).tabs[file]).toBeTruthy()
    expect(folderViewOnScreen(A)).toBe(false)
  })
})
