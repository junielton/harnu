// @vitest-environment jsdom
/**
 * New session while the folder already has an untyped "New session" placeholder: Harnu keeps one placeholder per
 * folder and reuses it, so the press must bring that placeholder's tab forward. Before the fix, a placeholder that was
 * already the selected session (its tab in another group, a file focused in the active one) was re-selected with the
 * same id, the tab sync saw no change, and the press did nothing visible (2026-12-04 tester notes).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useSessionsStore, type Folder, type Session } from '../src/renderer/src/stores/sessions'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { installPaneTabSync } from '../src/renderer/src/lib/pane-tab-sync'
import { installTabSync } from '../src/renderer/src/lib/tab-sync'
import { openTab, openTabInNewGroup } from '../src/renderer/src/lib/tab-layout'
import { sessionShownBy } from '../src/renderer/src/lib/tab-groups'
import { paneTabRecordApi, settlePaneTabs } from './helpers/pane-tab-record'

const A = '/repo/a'
const PLACEHOLDER = 'synthetic-placeholder'

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    sessionId: 's-a',
    fullPath: '',
    fileMtime: 0,
    firstPrompt: '',
    summary: '',
    messageCount: 0,
    created: '',
    modified: '2026-12-04T00:00:00.000Z',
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
  installTabSync()
})

async function folderWithPlaceholder(): Promise<{
  sessions: ReturnType<typeof useSessionsStore>
  tabs: ReturnType<typeof useTabsStore>
}> {
  const sessions = useSessionsStore()
  sessions.folders = [
    makeFolder(A, [
      makeSession({ sessionId: PLACEHOLDER, synthetic: true, spawnedBy: 'operator' }),
      makeSession()
    ])
  ]
  const tabs = useTabsStore()
  await tabs.load(A)
  return { sessions, tabs }
}

describe('New session with an untyped placeholder in the folder', () => {
  it('focuses the placeholder tab when it sits in another group and is already selected', async () => {
    const { sessions, tabs } = await folderWithPlaceholder()
    sessions.select(PLACEHOLDER)
    await settlePaneTabs()
    // A second group, active, showing a file: the placeholder stays the selected session (its tab is still open).
    tabs.update(A, (l) =>
      openTabInNewGroup(l, { kind: 'file', target: `${A}/notes.md` }, l.activeGroupId, {
        focus: true
      })
    )
    await settlePaneTabs()
    const before = tabs.layoutOf(A)
    expect(sessions.selectedId).toBe(PLACEHOLDER)
    expect(sessionShownBy(before, before.activeGroupId)).not.toBe(PLACEHOLDER)

    expect(sessions.createNewSession(A)).toBe(PLACEHOLDER)
    await settlePaneTabs()

    const after = tabs.layoutOf(A)
    expect(sessionShownBy(after, after.activeGroupId)).toBe(PLACEHOLDER)
    // Reused, not stacked: still one placeholder in the folder.
    expect(sessions.folders[0]!.sessions.filter((s) => s.synthetic === true)).toHaveLength(1)
  })

  it('opens a tab for the placeholder when another session is selected', async () => {
    const { sessions, tabs } = await folderWithPlaceholder()
    sessions.select('s-a')
    await settlePaneTabs()
    expect(Object.values(tabs.layoutOf(A).tabs).some((t) => t.target === PLACEHOLDER)).toBe(false)

    sessions.createNewSession(A)
    await settlePaneTabs()

    const after = tabs.layoutOf(A)
    expect(sessionShownBy(after, after.activeGroupId)).toBe(PLACEHOLDER)
    // The selection changed, so the selection watcher placed the tab; the press did not write the layout a second time.
    expect(Object.values(after.tabs).filter((t) => t.target === PLACEHOLDER)).toHaveLength(1)
  })

  it('leaves a placeholder that is already on screen as it is', async () => {
    const { sessions, tabs } = await folderWithPlaceholder()
    tabs.update(A, (l) =>
      openTab(l, { kind: 'session', target: PLACEHOLDER, openedBy: 'operator' })
    )
    sessions.select(PLACEHOLDER)
    await settlePaneTabs()
    const before = tabs.layoutOf(A)

    sessions.createNewSession(A)
    await settlePaneTabs()

    expect(tabs.layoutOf(A)).toEqual(before)
  })
})
