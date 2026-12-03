// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { useBrowserStore } from '../src/renderer/src/stores/browser'
import { createLayout, openTab } from '../src/renderer/src/lib/tab-layout'
import { focusFrontOf, keyboardBackFromPage } from '../src/renderer/src/lib/tab-sync'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { stepTabOf } from '../src/renderer/src/lib/tab-keys'

/**
 * Tabs shell S-11 (AC-42): after a tab key shows another tab, the tab reached takes the keyboard.
 * - A key that came from a page (forwarded by main) leaves the app's document saying it has the focus while the page
 *   still holds the keyboard: the app must take it back from the page all the same.
 * - A page just shown reports its place to main a frame later; main refuses it the keyboard until then, so the page
 *   is asked again until it takes it.
 */

const FOLDER = '/work/example-web'

const api = {
  tabLayoutsSet: vi.fn(),
  browserFocusApp: vi.fn(async () => true),
  browserFocusPage: vi.fn(async (_id: string) => true)
}

beforeEach(() => {
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = api
  api.browserFocusApp.mockClear()
  api.browserFocusPage.mockReset()
  api.browserFocusPage.mockImplementation(async () => true)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
})

function seed(kinds: Array<['file' | 'browser', string]>): void {
  let l = createLayout()
  for (const [kind, id] of kinds) l = openTab(l, { id, kind, target: id })
  useTabsStore().layouts[FOLDER] = l
}

describe('the keyboard after a tab key', () => {
  it('a key that came from a page takes the keyboard back to the app', async () => {
    seed([
      ['file', 'f-1'],
      ['browser', 'bp-1']
    ])
    vi.spyOn(useBrowserStore(), 'forwardingFrom').mockReturnValue('bp-1')
    stepTabOf(FOLDER, 1)
    await vi.waitFor(() => expect(api.browserFocusApp).toHaveBeenCalledTimes(1))
  })

  it('a page just shown is asked again until main gives it the keyboard', async () => {
    seed([
      ['browser', 'bp-1'],
      ['file', 'f-1']
    ])
    api.browserFocusPage.mockImplementationOnce(async () => false)
    api.browserFocusPage.mockImplementationOnce(async () => false)
    await showPageThenFocus()
    await vi.waitFor(() => expect(api.browserFocusPage).toHaveBeenCalledTimes(3))
    expect(api.browserFocusPage.mock.calls.every((c) => c[0] === 'bp-1')).toBe(true)
  })

  it('stops asking once the operator moved on to another tab', async () => {
    seed([
      ['browser', 'bp-1'],
      ['file', 'f-1']
    ])
    api.browserFocusPage.mockImplementation(async () => false)
    const done = showPageThenFocus()
    await vi.waitFor(() => expect(api.browserFocusPage).toHaveBeenCalled())
    stepTabOf(FOLDER, 1)
    const asked = api.browserFocusPage.mock.calls.length
    await done
    // At most the ask already on its way; never the ten a page left in front would get.
    expect(api.browserFocusPage.mock.calls.length).toBeLessThanOrEqual(asked + 1)
  })
})

/** bp-1 becomes the active tab, as a tab key shows it, and the keyboard goes to the front. */
async function showPageThenFocus(): Promise<void> {
  const tabs = useTabsStore()
  tabs.update(FOLDER, (l) => {
    const g = l.groups[l.activeGroupId]!
    return { ...l, groups: { ...l.groups, [g.id]: { ...g, activeTabId: 'bp-1' } } }
  })
  await focusFrontOf(FOLDER)
}

/*
 * S-11 delta 1 (AC-41): main took the keyboard back from a page that went away (closed, hidden) and says so; the
 * keyboard goes to what the folder on screen shows, a page included.
 */
describe('the keyboard back from a page that went', () => {
  it('goes to what the folder on screen shows', async () => {
    seed([
      ['browser', 'bp-1'],
      ['browser', 'bp-2']
    ])
    useSessionsStore().selectedFolderPath = FOLDER
    await keyboardBackFromPage()
    await vi.waitFor(() => expect(api.browserFocusPage).toHaveBeenCalledWith('bp-2'))
  })

  it('the folder on screen now, not the one the page was in: a folder change hid the page', async () => {
    seed([['browser', 'bp-1']])
    let l = createLayout()
    l = openTab(l, { id: 'bp-9', kind: 'browser', target: 'bp-9' })
    useTabsStore().layouts['/work/api-gateway'] = l
    useSessionsStore().selectedFolderPath = '/work/api-gateway'
    await keyboardBackFromPage()
    await vi.waitFor(() => expect(api.browserFocusPage).toHaveBeenCalledWith('bp-9'))
    expect(api.browserFocusPage).not.toHaveBeenCalledWith('bp-1')
  })

  it('a folder with nothing left shown: the keyboard stays on the window, no page is asked', async () => {
    useTabsStore().layouts[FOLDER] = createLayout()
    useSessionsStore().selectedFolderPath = FOLDER
    await keyboardBackFromPage()
    expect(api.browserFocusPage).not.toHaveBeenCalled()
  })

  it('does nothing with no folder on screen', async () => {
    seed([['browser', 'bp-1']])
    await keyboardBackFromPage()
    expect(api.browserFocusPage).not.toHaveBeenCalled()
  })
})
