// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { createLayout, openTab, openTabInNewGroup } from '../src/renderer/src/lib/tab-layout'

/**
 * Tabs shell S-11, note 1 item 2: putting a saved layout back after a restart drops the tabs that do not come back (a
 * synthetic session, an agent's terminal, a review companion). That is not a close: `loadPanes` passes
 * `{ restore: true }`, so the one close rule (`tabs.onTabsGone`) hears nothing, the focused session stays, and Reopen
 * closed tab has nothing to bring back. Without the flag this test is red.
 */
const FOLDER = '/w/org-a/example-web'

function saved(): unknown {
  let l = openTab(createLayout(), { kind: 'session', target: 'real-1', openedBy: 'operator' })
  l = openTab(l, { kind: 'terminal', openedBy: 'agent' })
  l = openTabInNewGroup(
    l,
    { kind: 'session', target: 'synthetic-0000', openedBy: 'operator' },
    'g-1',
    { focus: true }
  )
  return JSON.parse(JSON.stringify(l))
}

/** The window's stores over a `window.api` with these answers. */
function start(api: Record<string, unknown>): void {
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (t, k: string) =>
      k in t ? t[k] : k.startsWith('on') ? () => () => {} : vi.fn(async () => null)
  })
}

describe('a saved layout put back', () => {
  it('is not a close: no tabs-gone listener runs and nothing waits to be reopened', async () => {
    start({
      tabLayoutsGet: vi.fn(async () => saved()),
      helpersGet: vi.fn(async () => null)
    })
    const { useTabsStore } = await import('../src/renderer/src/stores/tabs')
    const { ensurePanes } = await import('../src/renderer/src/lib/pane-tab-sync')
    const reopen = await import('../src/renderer/src/lib/tab-reopen')
    reopen.forgetClosedTabs()
    reopen.watchClosedTabs()
    const heard = vi.fn()
    useTabsStore().onTabsGone(heard)
    expect(await ensurePanes(FOLDER)).toBe(true)
    const layout = useTabsStore().layoutOf(FOLDER)
    // The tabs that do not come back are gone...
    expect(Object.values(layout.tabs).map((t) => t.target ?? t.kind)).toEqual(['real-1'])
    // ...and nobody heard of it as a close.
    expect(heard).not.toHaveBeenCalled()
    expect(reopen.closedTabsOf(FOLDER)).toEqual([])
  })
  /**
   * The first Talk with a bot in a window with no tab: selecting its new row opens the tab, and is also what puts
   * the folder's layout back for the first time. The tab was taken for one of the last run, so nothing was shown.
   */
  it('keeps the tab of a session that was opened while it was put back', async () => {
    const folder = '/w/org-a/portal'
    let answer = (_: null): void => {}
    start({
      tabLayoutsGet: vi.fn(async () => saved()),
      helpersGet: () => new Promise((done) => (answer = done))
    })
    const { useTabsStore } = await import('../src/renderer/src/stores/tabs')
    const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
    const { ensurePanes } = await import('../src/renderer/src/lib/pane-tab-sync')
    const { installTabSync } = await import('../src/renderer/src/lib/tab-sync')
    const sessions = useSessionsStore()
    sessions.folders.push({
      path: folder,
      alias: 'portal',
      sessions: [],
      expanded: false,
      pinned: true
    })
    installTabSync()
    const row = await sessions.openTalk(folder, '6f1c1d3e-0000-4000-8000-000000000001')
    const put = ensurePanes(folder)
    const targets = (): unknown[] =>
      Object.values(useTabsStore().layoutOf(folder).tabs).map((t) => t.target ?? t.kind)
    await vi.waitFor(() => expect(targets()).toContain(row))
    answer(null)
    expect(await put).toBe(true)
    // The tabs of the last run are gone, and this one is not.
    expect(targets()).toEqual(['real-1', row])
  })
  it('drops a dead tab too when it comes from the side panes of an older Harnu', async () => {
    const folder = '/w/org-a/web-api'
    start({
      tabLayoutsGet: vi.fn(async () => null),
      helpersGet: vi.fn(async () => ({
        panes: [
          { id: 'p-1', type: 'claude', sessionId: 'synthetic-1111' },
          { id: 'p-2', type: 'claude', sessionId: 'real-2' }
        ]
      }))
    })
    const { useTabsStore } = await import('../src/renderer/src/stores/tabs')
    const { ensurePanes } = await import('../src/renderer/src/lib/pane-tab-sync')
    expect(await ensurePanes(folder)).toBe(true)
    const left = Object.values(useTabsStore().layoutOf(folder).tabs)
    expect(left.map((t) => t.target)).toEqual(['real-2'])
  })
})
