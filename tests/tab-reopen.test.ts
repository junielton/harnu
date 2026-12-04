// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import {
  closeTab,
  createLayout,
  openTab,
  splitGroup,
  type TabInput,
  type TabLayout
} from '../src/renderer/src/lib/tab-layout'
import {
  REOPEN_LIMIT,
  closedTabsOf,
  defaultReopenDeps,
  forgetClosedTabs,
  reopenClosedTab,
  watchClosedTabs,
  type ReopenDeps
} from '../src/renderer/src/lib/tab-reopen'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'

/**
 * Tabs shell S-11 (spec "Keyboard": reopen closed tab). Every tab that goes away, through the one rule of the tabs
 * store, is kept: the last 30 per folder, until Harnu quits. Reopen brings the last one back where it was (its group
 * and its place there, else the active group), never starts a session twice, focuses a tab that is already open
 * instead of opening a second one, and brings a shell back as a NEW shell, saying so.
 */

const FOLDER = '/work/example-web'
let n = 0

/** Openers that add the tab to the active group, as the real ones do. */
function deps(over: Partial<ReopenDeps> = {}): ReopenDeps & { said: string[] } {
  const said: string[] = []
  const add = (input: Omit<TabInput, 'id'>): string => {
    const id = `new-${++n}`
    useTabsStore().update(FOLDER, (l) => openTab(l, { ...input, id }))
    return id
  }
  return {
    said,
    sessionExists: () => true,
    openSession: vi.fn((_folder, sessionId) => void add({ kind: 'session', target: sessionId })),
    openPane: vi.fn(
      (_folder, tab) => void add({ kind: tab.kind, target: tab.target, payload: tab.payload })
    ),
    openShell: vi.fn(() => void add({ kind: 'terminal' })),
    openBrowser: vi.fn(async (_folder, url) => void add({ kind: 'browser', payload: { url } })),
    openView: vi.fn((_folder, kind) => void add({ kind })),
    newShellNotice: () => void said.push('new-shell'),
    ...over
  }
}

function seed(): TabLayout {
  let l = createLayout()
  l = openTab(l, { id: 'f-a', kind: 'file', target: '/work/example-web/a.md' })
  l = openTab(l, { id: 's-1', kind: 'session', target: 'sess-1' })
  l = openTab(l, { id: 'f-b', kind: 'file', target: '/work/example-web/b.md' })
  l = openTab(l, { id: 't-1', kind: 'terminal', payload: { cwd: '/work/example-web' } })
  // g-2 on the right holds the terminal.
  return splitGroup(l, 'g-1', 'row', { tabId: 't-1' })
}

const close = (tabId: string): void => {
  useTabsStore().update(FOLDER, (l) => closeTab(l, tabId))
}

const order = (groupId: string): Array<string | undefined> => {
  const l = useTabsStore().layoutOf(FOLDER)
  return l.groups[groupId]!.tabOrder.map((id) => l.tabs[id]!.target ?? l.tabs[id]!.kind)
}

beforeEach(() => {
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = { tabLayoutsSet: vi.fn() }
  forgetClosedTabs()
  useTabsStore().layouts[FOLDER] = seed()
  watchClosedTabs()
})

describe('reopen a closed tab', () => {
  it('brings the last closed tab back to its group and its place', async () => {
    close('s-1')
    const d = deps()
    expect(await reopenClosedTab(FOLDER, d)).toBe('reopened')
    expect(d.openSession).toHaveBeenCalledTimes(1)
    expect(order('g-1')).toEqual(['/work/example-web/a.md', 'sess-1', '/work/example-web/b.md'])
    expect(closedTabsOf(FOLDER)).toHaveLength(0)
  })

  it('goes back in the order the tabs closed, and to the active group when the old one is gone', async () => {
    close('f-a')
    close('t-1') // g-2 goes with its last tab
    close('f-b')
    const d = deps()
    await reopenClosedTab(FOLDER, d)
    expect(order('g-1')).toContain('/work/example-web/b.md')
    // The terminal's group is gone: it opens in the active group, as a new shell, and says so.
    expect(await reopenClosedTab(FOLDER, d)).toBe('new-shell')
    expect(d.openShell).toHaveBeenCalledTimes(1)
    expect(d.said).toEqual(['new-shell'])
    expect(useTabsStore().layoutOf(FOLDER).tabs['t-1']).toBeUndefined()
    await reopenClosedTab(FOLDER, d)
    expect(order('g-1')[0]).toBe('/work/example-web/a.md')
    expect(await reopenClosedTab(FOLDER, d)).toBe('nothing')
  })

  it('never starts a session twice: an open tab is focused, a session gone is skipped', async () => {
    close('s-1')
    close('f-b')
    // The file came back meanwhile by another way.
    useTabsStore().update(FOLDER, (l) =>
      openTab(l, { id: 'f-b2', kind: 'file', target: '/work/example-web/b.md' })
    )
    useTabsStore().update(FOLDER, (l) =>
      openTab(l, { id: 'f-c', kind: 'file', target: '/work/example-web/c.md' })
    )
    const d = deps({ sessionExists: () => false })
    expect(await reopenClosedTab(FOLDER, d)).toBe('reopened')
    expect(d.openPane).not.toHaveBeenCalled()
    const l = useTabsStore().layoutOf(FOLDER)
    expect(l.groups[l.activeGroupId]!.activeTabId).toBe('f-b2')
    // The session no longer exists: nothing to bring back, nothing started.
    expect(await reopenClosedTab(FOLDER, d)).toBe('nothing')
    expect(d.openSession).not.toHaveBeenCalled()
  })

  it(`keeps the last ${30} per folder`, () => {
    expect(REOPEN_LIMIT).toBe(30)
    for (let i = 0; i < 40; i++) {
      useTabsStore().update(FOLDER, (l) =>
        openTab(l, { id: `x-${i}`, kind: 'file', target: `/work/example-web/${i}.md` })
      )
      close(`x-${i}`)
    }
    const kept = closedTabsOf(FOLDER)
    expect(kept).toHaveLength(30)
    expect(kept.at(-1)!.tab.target).toBe('/work/example-web/39.md')
    expect(kept[0]!.tab.target).toBe('/work/example-web/10.md')
  })

  it('a layout put back after a restart is not a close', () => {
    useTabsStore().update(FOLDER, (l) => closeTab(l, 'f-a'), { restore: true })
    expect(closedTabsOf(FOLDER)).toHaveLength(0)
  })
})

describe('reopen, the hard cases', () => {
  it('a Review comes back with its PR, its card and the folder it reviewed', () => {
    const ui = useUiStore()
    const openReview = vi.spyOn(ui, 'openReview').mockImplementation(() => {})
    const tab = {
      id: 'r-1',
      kind: 'review' as const,
      payload: { folderPath: '/work/example-web-wt', cardSlug: 'search-box', prNumber: 48 }
    }
    void defaultReopenDeps().openView(FOLDER, 'review', tab)
    expect(openReview).toHaveBeenCalledWith('/work/example-web-wt', 'search-box', 48, {
      from: FOLDER
    })
  })

  it('an archived session is not brought back', () => {
    const sessions = useSessionsStore()
    vi.spyOn(sessions, 'findSessionById').mockReturnValue({ sessionId: 'sess-1' } as never)
    vi.spyOn(sessions, 'isArchived').mockReturnValue(true)
    expect(defaultReopenDeps().sessionExists('sess-1')).toBe(false)
  })

  it('a tab that cannot come back is skipped, and the one closed before it comes back', async () => {
    close('f-a')
    useTabsStore().update(FOLDER, (l) =>
      openTab(l, { id: 'b-1', kind: 'browser', payload: { url: 'https://a.test/' } })
    )
    close('b-1')
    // The page could not open again.
    const d = deps({ openBrowser: vi.fn(async () => {}) })
    expect(await reopenClosedTab(FOLDER, d)).toBe('reopened')
    expect(d.openBrowser).toHaveBeenCalledTimes(1)
    expect(order('g-1')[0]).toBe('/work/example-web/a.md')
  })

  it('two reopens in a row each bring their own tab back to its own place', async () => {
    close('f-a')
    close('f-b')
    const slow = deps({
      openPane: vi.fn(async (_folder, tab) => {
        await new Promise((r) => setTimeout(r, 30))
        useTabsStore().update(FOLDER, (l) =>
          openTab(l, { id: `new-${++n}`, kind: tab.kind, target: tab.target, payload: tab.payload })
        )
      })
    })
    const [first, second] = await Promise.all([
      reopenClosedTab(FOLDER, slow),
      reopenClosedTab(FOLDER, slow)
    ])
    expect([first, second]).toEqual(['reopened', 'reopened'])
    expect(order('g-1')).toEqual(['/work/example-web/a.md', 'sess-1', '/work/example-web/b.md'])
  })

  it('a tab an agent opens meanwhile is never taken for the reopened one', async () => {
    close('f-a')
    const d = deps({
      openPane: vi.fn(async (_folder, tab) => {
        useTabsStore().update(FOLDER, (l) =>
          openTab(l, { id: 'agent-page', kind: 'browser', payload: { url: 'https://b.test/' } })
        )
        await new Promise((r) => setTimeout(r, 20))
        useTabsStore().update(FOLDER, (l) =>
          openTab(l, { id: `new-${++n}`, kind: tab.kind, target: tab.target, payload: tab.payload })
        )
      })
    })
    await reopenClosedTab(FOLDER, d)
    expect(order('g-1')[0]).toBe('/work/example-web/a.md')
  })
})
