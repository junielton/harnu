// @vitest-environment jsdom
/**
 * Tabs shell S-7, AC-28 — an agent's tab is seen only when the operator can see it: its group shows it with nothing
 * over it AND the Harnu window has the focus and is not hidden (spec "The focused session": "While the window has the
 * focus, every visible session counts as seen"). A tab shown while the window is in the background keeps its mark, an
 * agent writing to it marks it, and the window coming back clears the marks of what is shown.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import {
  installPaneTabSync,
  isTabSeen,
  markAgentWrite,
  reportShownTab,
  unseenAgentTabs
} from '../src/renderer/src/lib/pane-tab-sync'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { buildDispatchActions } from '../src/renderer/src/stores/command-dispatch'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { paneTabRecordApi, settlePaneTabs } from './helpers/pane-tab-record'

const A = '/repo/a'
let visibility: DocumentVisibilityState = 'visible'

beforeEach(() => {
  setActivePinia(createPinia())
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility
  })
  ;(window as unknown as { api: unknown }).api = new Proxy(paneTabRecordApi().api, {
    get(t: Record<string, unknown>, p: string) {
      return p in t ? t[p] : () => () => {}
    }
  })
  installPaneTabSync()
})

afterEach(() => {
  visibility = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('focus'))
})

async function agentTab(): Promise<{ id: string; group: string }> {
  const helpers = useHelpersStore()
  helpers.addShellHelper(A, A)
  await settlePaneTabs()
  const id = buildDispatchActions().addMarkdownHelper(A, `${A}/report.md`, A)
  await settlePaneTabs()
  const group = Object.values(useTabsStore().layoutOf(A).groups).find((g) =>
    g.tabOrder.includes(id)
  )!.id
  return { id, group }
}

describe('a tab is seen only while the window has the focus (tabs shell S-7)', () => {
  it('a tab shown while the window is in the background keeps its mark until the window comes back', async () => {
    const { id, group } = await agentTab()
    window.dispatchEvent(new Event('blur'))
    reportShownTab(A, group, id)
    expect(unseenAgentTabs.value.has(id)).toBe(true)
    expect(isTabSeen(id)).toBe(false)
    window.dispatchEvent(new Event('focus'))
    expect(unseenAgentTabs.value.has(id)).toBe(false)
    expect(isTabSeen(id)).toBe(true)
  })

  it('an agent writing to a shown tab marks it while the window is in the background', async () => {
    const { id, group } = await agentTab()
    reportShownTab(A, group, id)
    expect(unseenAgentTabs.value.has(id)).toBe(false)
    window.dispatchEvent(new Event('blur'))
    markAgentWrite(id)
    expect(unseenAgentTabs.value.has(id)).toBe(true)
  })

  it('a hidden window sees nothing either', async () => {
    const { id, group } = await agentTab()
    visibility = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    reportShownTab(A, group, id)
    expect(unseenAgentTabs.value.has(id)).toBe(true)
    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(unseenAgentTabs.value.has(id)).toBe(false)
  })

  it('a covered group never clears a mark when the window comes back', async () => {
    const { id, group } = await agentTab()
    window.dispatchEvent(new Event('blur'))
    reportShownTab(A, group, null)
    window.dispatchEvent(new Event('focus'))
    expect(unseenAgentTabs.value.has(id)).toBe(true)
  })
})
