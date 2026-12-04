// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'

vi.mock('../src/renderer/src/lib/session-host', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/renderer/src/lib/session-host')>()),
  focusHost: vi.fn()
}))

import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { closeTab, createLayout, openTab, type TabKind } from '../src/renderer/src/lib/tab-layout'
import { closeTabOf, focusTabOf } from '../src/renderer/src/lib/tab-sync'
import { closeActiveTabOf } from '../src/renderer/src/lib/tab-keys'
import { focusHost } from '../src/renderer/src/lib/session-host'
import { registerFocusRegion } from '../src/renderer/src/composables/useTerminalFocus'

/**
 * Tabs shell S-11 delta 2, item 1 (AC-41): after a tab goes, whatever is in front gets the keyboard by one path, whoever
 * closed it. The page that had the keyboard leaves it on an element of the app (the pane's container), so "the
 * keyboard is still in the group" must not stop the rule. Every closer against every kind that can be next:
 * - Ctrl+Shift+W and Ctrl+W (outside a terminal) close the active tab (`closeActiveTabOf`);
 * - the x, a middle click and the tab menu close that tab (`closeTabOf`);
 * - Ctrl+W inside the page, or the page closing itself, closes its pane in main, which drops its tab from the layout.
 * And a page that is not in front of the group the operator works in moves nothing when it goes (AC-27).
 */

const FOLDER = '/work/example-web'
const SESSION = 'sess-1'

const api = {
  tabLayoutsSet: vi.fn(),
  browserFocusApp: vi.fn(async () => true),
  browserFocusPage: vi.fn(async (_id: string, _tab?: string) => true)
}

const regionFocus = vi.fn<(id: string) => void>()
const disposers: Array<() => void> = []

beforeEach(() => {
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = api
  api.browserFocusApp.mockClear()
  api.browserFocusPage.mockClear()
  vi.mocked(focusHost).mockClear()
  regionFocus.mockClear()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  document.body.innerHTML = ''
})

afterEach(() => {
  for (const d of disposers.splice(0)) d()
  vi.restoreAllMocks()
})

type Next = 'session' | 'terminal' | 'file' | 'view' | 'page' | 'nothing'
const NEXT: Next[] = ['session', 'terminal', 'file', 'view', 'page', 'nothing']
const NEXT_TAB: Record<Exclude<Next, 'nothing'>, { id: string; kind: TabKind; target?: string }> = {
  session: { id: 's-tab', kind: 'session', target: SESSION },
  terminal: { id: 't-1', kind: 'terminal', target: 't-1' },
  file: { id: 'f-1', kind: 'file', target: '/work/example-web/a.md' },
  view: { id: 'v-1', kind: 'roadmap' },
  page: { id: 'bp-2', kind: 'browser', target: 'bp-2' }
}

/** One group: the next tab (if any), then the page bp-1 in front holding the keyboard. */
function seed(next: Next): void {
  let l = createLayout()
  if (next !== 'nothing') l = openTab(l, NEXT_TAB[next])
  l = openTab(l, { id: 'bp-1', kind: 'browser', target: 'bp-1' })
  useTabsStore().layouts[FOLDER] = l
  const sessions = useSessionsStore()
  sessions.selectedFolderPath = FOLDER
  sessions.selectedId = next === 'session' ? SESSION : null
  // The group on screen, with the pane's container that keeps `activeElement` while the page holds the keyboard.
  const group = document.createElement('section')
  group.dataset.groupId = l.activeGroupId
  const container = document.createElement('div')
  container.tabIndex = -1
  group.appendChild(container)
  document.body.appendChild(group)
  container.focus()
  for (const id of ['t-1', 'f-1', 'v-1'])
    disposers.push(registerFocusRegion({ id, focus: () => regionFocus(id) } as never))
  // The page in front: the operator's tab; the close rule is wired to the store from here.
  focusTabOf(FOLDER, 'bp-1')
  if (next === 'session') sessions.selectedId = SESSION
}

const CLOSERS: Array<[string, () => void]> = [
  ['Ctrl+Shift+W', () => closeActiveTabOf(FOLDER)],
  ['Ctrl+W', () => closeActiveTabOf(FOLDER)],
  ['its x', () => closeTabOf(FOLDER, 'bp-1')],
  ['a middle click', () => closeTabOf(FOLDER, 'bp-1')],
  ['its menu', () => closeTabOf(FOLDER, 'bp-1')],
  [
    'Ctrl+W in the page, or the page itself',
    () => useTabsStore().update(FOLDER, (l) => closeTab(l, 'bp-1'))
  ]
]

async function settle(): Promise<void> {
  await nextTick()
  await nextTick()
  await new Promise((r) => setTimeout(r, 0))
}

function expectKeyboardOn(next: Next): void {
  if (next === 'session') expect(focusHost).toHaveBeenCalled()
  else expect(focusHost).not.toHaveBeenCalled()
  if (next === 'page') expect(api.browserFocusPage).toHaveBeenCalledWith('bp-2')
  else expect(api.browserFocusPage).not.toHaveBeenCalled()
  const region =
    next === 'terminal' ? 't-1' : next === 'file' ? 'f-1' : next === 'view' ? 'v-1' : null
  if (region) expect(regionFocus).toHaveBeenCalledWith(region)
  else expect(regionFocus).not.toHaveBeenCalled()
}

describe('the keyboard after a page that held it closes: every closer, every next tab', () => {
  for (const [closer, close] of CLOSERS) {
    for (const next of NEXT) {
      it(`${closer}, next ${next}`, async () => {
        seed(next)
        close()
        await settle()
        await vi.waitFor(() => expectKeyboardOn(next))
      })
    }
  }
})

describe('a page the operator is not in front of (AC-27)', () => {
  it('moves nothing when it goes', async () => {
    // Two tabs: the operator's file in front, an agent's page behind it.
    let l = createLayout()
    l = openTab(l, { id: 'bp-9', kind: 'browser', target: 'bp-9' })
    l = openTab(l, NEXT_TAB.file)
    useTabsStore().layouts[FOLDER] = l
    useSessionsStore().selectedFolderPath = FOLDER
    const group = document.createElement('section')
    group.dataset.groupId = l.activeGroupId
    const fileEl = document.createElement('div')
    fileEl.tabIndex = -1
    group.appendChild(fileEl)
    document.body.appendChild(group)
    disposers.push(
      registerFocusRegion({
        id: 'f-1',
        focus: () => {
          regionFocus('f-1')
          fileEl.focus()
        }
      } as never)
    )
    focusTabOf(FOLDER, 'f-1')
    // The operator types in the file.
    fileEl.focus()
    await settle()
    regionFocus.mockClear()
    useTabsStore().update(FOLDER, (x) => closeTab(x, 'bp-9'))
    await settle()
    await new Promise((r) => setTimeout(r, 50))
    expect(regionFocus).not.toHaveBeenCalled()
    expect(api.browserFocusPage).not.toHaveBeenCalled()
    expect(focusHost).not.toHaveBeenCalled()
  })
})
