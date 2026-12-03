import { describe, it, expect, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { closeTakeoverBinding } from '../src/renderer/src/lib/takeover-esc'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'

/**
 * Takeover dismissal contract (design.md §6 — "Takeover dismissal"):
 * entry-point buttons toggle, selecting a session dismisses, Esc dismisses.
 */
/** A stand-in for `lib/view-tabs.ts` (tabs shell S-8): records the folder views the store opens as tabs. */
function viewTabs() {
  const ui = useUiStore()
  const calls: string[] = []
  ui.registerViewTabs({
    open: (kind, host, params) => void calls.push(`open ${kind} ${host} ${JSON.stringify(params)}`),
    close: (kind, host) => void calls.push(`close ${kind} ${host}`)
  })
  return calls
}

describe('takeover toggles', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('toggleRoadmap opens or focuses the board tab of the folder, and never closes it (tabs shell S-8, AC-31)', () => {
    const ui = useUiStore()
    const calls = viewTabs()
    ui.toggleRoadmap('/repos/alpha', 'alpha')
    ui.toggleRoadmap('/repos/alpha', 'alpha')
    expect(calls).toEqual([
      'open roadmap /repos/alpha {"folderPath":"/repos/alpha","repoLabel":"alpha"}',
      'open roadmap /repos/alpha {"folderPath":"/repos/alpha","repoLabel":"alpha"}'
    ])
    expect(ui.anyTakeoverOpen).toBe(false)
  })

  it("toggleRoadmap for another folder opens that folder's tab", () => {
    const ui = useUiStore()
    const calls = viewTabs()
    ui.toggleRoadmap('/repos/alpha', 'alpha')
    ui.toggleRoadmap('/repos/beta', 'beta')
    expect(calls[1]).toBe(
      'open roadmap /repos/beta {"folderPath":"/repos/beta","repoLabel":"beta"}'
    )
  })

  it('togglePrStack follows the same open-or-focus rule', () => {
    const ui = useUiStore()
    const calls = viewTabs()
    ui.togglePrStack('/repos/alpha', 'alpha')
    ui.togglePrStack('/repos/beta', 'beta')
    ui.togglePrStack('/repos/beta', 'beta')
    expect(calls.map((c) => c.split(' ').slice(0, 3).join(' '))).toEqual([
      'open pr-stack /repos/alpha',
      'open pr-stack /repos/beta',
      'open pr-stack /repos/beta'
    ])
  })

  it('toggleCleanup / toggleSystemMonitor / toggleUsageDashboard flip their flag', () => {
    const ui = useUiStore()
    ui.toggleCleanup()
    expect(ui.cleanupOpen).toBe(true)
    ui.toggleCleanup()
    expect(ui.cleanupOpen).toBe(false)

    ui.toggleSystemMonitor()
    expect(ui.systemMonitorOpen).toBe(true)
    ui.toggleSystemMonitor()
    expect(ui.systemMonitorOpen).toBe(false)

    ui.toggleUsageDashboard()
    expect(ui.usageDashboardOpen).toBe(true)
    ui.toggleUsageDashboard()
    expect(ui.usageDashboardOpen).toBe(false)
  })

  it('toggleReview opens or focuses the Review tab of the folder (T164, tabs shell S-8)', () => {
    const ui = useUiStore()
    const calls = viewTabs()
    ui.toggleReview('/repos/alpha', 'card-a')
    ui.toggleReview('/repos/beta')
    ui.toggleReview('/repos/beta')
    expect(calls).toEqual([
      'open review /repos/alpha {"folderPath":"/repos/alpha","cardSlug":"card-a","prNumber":null}',
      'open review /repos/beta {"folderPath":"/repos/beta","cardSlug":null,"prNumber":null}',
      'open review /repos/beta {"folderPath":"/repos/beta","cardSlug":null,"prNumber":null}'
    ])
  })

  it('opening a full-area view from a toggle still closes the others (mutex holds)', () => {
    const ui = useUiStore()
    ui.toggleSystemMonitor()
    ui.toggleCleanup()
    expect(ui.systemMonitorOpen).toBe(false)
    expect(ui.cleanupOpen).toBe(true)
    expect(ui.anyTakeoverOpen).toBe(true)
  })

  it('opening a folder view tab closes a full-area view over the groups, so the tab is on screen', () => {
    const ui = useUiStore()
    viewTabs()
    ui.toggleCleanup()
    ui.togglePrStack('/repos/alpha', 'alpha')
    expect(ui.cleanupOpen).toBe(false)
    expect(ui.anyTakeoverOpen).toBe(false)
  })

  it('Esc (view.closeTakeover) dismisses a full-area view; a folder view tab is not one', () => {
    const ui = useUiStore()
    viewTabs()
    ui.openPrStack('/repos/alpha', 'alpha')
    expect(closeTakeoverBinding(ui).enabled()).toBe(false)
    ui.openCleanup()
    closeTakeoverBinding(ui).handler()
    expect(ui.cleanupOpen).toBe(false)
    expect(ui.anyTakeoverOpen).toBe(false)
  })

  it('selecting a session dismisses the open full-area view', () => {
    const ui = useUiStore()
    const sessions = useSessionsStore()
    ui.openSystemMonitor()
    expect(ui.systemMonitorOpen).toBe(true)

    sessions.select('session-abc')
    expect(ui.systemMonitorOpen).toBe(false)
    expect(ui.anyTakeoverOpen).toBe(false)
    expect(sessions.selectedId).toBe('session-abc')
  })

  it('a programmatic selectedId write does NOT dismiss a takeover', () => {
    const ui = useUiStore()
    const sessions = useSessionsStore()
    ui.openCleanup()
    sessions.selectedId = 'session-from-a-background-reconcile'
    expect(ui.cleanupOpen).toBe(true)
  })
})
