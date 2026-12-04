// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import TabGroup from '../src/renderer/src/components/TabGroup.vue'
import { useSessionsStore, type Session } from '../src/renderer/src/stores/sessions'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import {
  createLayout,
  focusTab,
  openTab,
  openTabInNewGroup,
  type TabLayout
} from '../src/renderer/src/lib/tab-layout'
import { closeTabOf, focusGroupOf, focusTabOf } from '../src/renderer/src/lib/tab-sync'

/**
 * Tabs shell S-9, AC-32 (spec "The focused session"): making a group active is not focusing its session. Only a
 * session tab the operator shows, or a click or a key inside its terminal, changes the focused session. With session 2
 * focused last, nothing done in the group that shows session 1 hands the footer to session 1: a click on a file tab,
 * on the empty part of the strip, on a menu, inside a file, a browser or a view, F6 to the group while a file is its
 * active tab. Closing that file brings session 1 up as the tab the operator is on, so that one does focus it.
 */

const FOLDER = '/w/org-a/portal'
const S1 = '11111111-1111-4111-8111-111111111111'
const S2 = '22222222-2222-4222-8222-222222222222'

function stubApi(): void {
  const none = (): (() => void) => () => {}
  const api: Record<string, unknown> = { imageCacheList: vi.fn(async () => []) }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (target, key: string) => {
      if (key in target) return target[key]
      return key.startsWith('on') ? none : vi.fn(async () => null)
    }
  })
}

const session = (sessionId: string, summary: string): Session =>
  ({
    sessionId,
    projectPath: FOLDER,
    summary,
    firstPrompt: '',
    created: new Date(Date.now() - 3_600_000).toISOString(),
    modified: new Date().toISOString(),
    status: 'idle',
    resumable: true,
    taskState: 'idle'
  }) as Session

function tabId(layout: TabLayout, kind: string, target?: string): string {
  const tab = Object.values(layout.tabs).find(
    (t) => t.kind === kind && (target === undefined || t.target === target)
  )
  if (!tab) throw new Error(`no ${kind} tab`)
  return tab.id
}

let wrapper: VueWrapper | null = null

beforeEach(() => {
  i18n.global.locale.value = 'en'
  localStorage.clear()
  setActivePinia(createPinia())
  stubApi()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

/**
 * Group g-1 shows session 1 and holds a file, a browser and the Roadmap board behind it; group g-2, on its right,
 * shows session 2, which the operator focused last. g-1 is mounted.
 */
async function setup(): Promise<{
  layout: TabLayout
  sessions: ReturnType<typeof useSessionsStore>
}> {
  const sessions = useSessionsStore()
  sessions.folders.push({
    path: FOLDER,
    alias: 'portal',
    expanded: true,
    sessions: [session(S1, 'First session'), session(S2, 'Second session')]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  let layout = openTab(createLayout(), { kind: 'session', target: S1, openedBy: 'operator' })
  layout = openTab(layout, { kind: 'file', target: `${FOLDER}/spec.md`, openedBy: 'operator' })
  layout = openTab(layout, { kind: 'browser', openedBy: 'operator' })
  layout = openTab(layout, { kind: 'roadmap', openedBy: 'operator' })
  layout = focusTab(layout, tabId(layout, 'session', S1))
  layout = openTabInNewGroup(layout, { kind: 'session', target: S2, openedBy: 'operator' }, 'g-1', {
    focus: true
  })
  useTabsStore().layouts[FOLDER] = layout
  focusTabOf(FOLDER, tabId(layout, 'session', S2))
  wrapper = mount(TabGroup, {
    props: { folder: FOLDER, groupId: 'g-1', covered: false, maximized: false },
    global: {
      plugins: [i18n],
      stubs: {
        TerminalPane: { template: '<div data-stub-terminal tabindex="-1"></div>' },
        CloudSessionPanel: true
      }
    },
    attachTo: document.body
  })
  await flushPromises()
  expect(sessions.selectedId).toBe(S2)
  return { layout, sessions }
}

/** A left-button press and click, as the mouse sends them. */
async function press(el: Element): Promise<void> {
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
  el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }))
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
  await flushPromises()
}

const strip = (): Element => wrapper!.get('[data-tab-id]').element.parentElement!
const tabEl = (id: string): Element => wrapper!.get(`[data-tab-id="${id}"]`).element
const body = (): Element => wrapper!.get('[data-tab-body]').element

describe('making a group active is not focusing its session', () => {
  it('a click on a file tab of the group that shows session 1 keeps session 2', async () => {
    const { layout, sessions } = await setup()
    await press(tabEl(tabId(layout, 'file')))
    expect(useTabsStore().layoutOf(FOLDER).activeGroupId).toBe('g-1')
    expect(sessions.selectedId).toBe(S2)
  })

  it('a click on the empty part of the strip keeps session 2', async () => {
    const { sessions } = await setup()
    await press(strip())
    expect(sessions.selectedId).toBe(S2)
  })

  it('a menu on a tab keeps session 2', async () => {
    const { layout, sessions } = await setup()
    const el = tabEl(tabId(layout, 'session', S1))
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2 }))
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
    await flushPromises()
    expect(sessions.selectedId).toBe(S2)
  })

  it('a click inside a file, a browser or a view keeps session 2', async () => {
    const { layout, sessions } = await setup()
    for (const kind of ['file', 'browser', 'roadmap']) {
      focusTabOf(FOLDER, tabId(layout, 'session', S2))
      await flushPromises()
      useTabsStore().update(FOLDER, (l) => focusTab(l, tabId(layout, kind)))
      useTabsStore().update(FOLDER, (l) => ({ ...l, activeGroupId: 'g-2' }))
      await press(body())
      expect(sessions.selectedId, kind).toBe(S2)
    }
  })

  it('F6 to the group while a file is its active tab keeps session 2', async () => {
    const { layout, sessions } = await setup()
    useTabsStore().update(FOLDER, (l) => focusTab(l, tabId(layout, 'file')))
    useTabsStore().update(FOLDER, (l) => ({ ...l, activeGroupId: 'g-2' }))
    await flushPromises()
    body().dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await flushPromises()
    expect(useTabsStore().layoutOf(FOLDER).activeGroupId).toBe('g-1')
    expect(sessions.selectedId).toBe(S2)
  })

  it('closing that file brings session 1 up, and it is the focused session', async () => {
    const { layout, sessions } = await setup()
    await press(tabEl(tabId(layout, 'file')))
    expect(sessions.selectedId).toBe(S2)
    closeTabOf(FOLDER, tabId(layout, 'file'))
    await flushPromises()
    expect(sessions.selectedId).toBe(S1)
  })

  it('closing a file in a group the operator is not on changes nothing', async () => {
    const { layout, sessions } = await setup()
    useTabsStore().update(FOLDER, (l) => focusTab(l, tabId(layout, 'file')))
    useTabsStore().update(FOLDER, (l) => ({ ...l, activeGroupId: 'g-2' }))
    closeTabOf(FOLDER, tabId(layout, 'file'))
    await flushPromises()
    expect(sessions.selectedId).toBe(S2)
  })

  it('a session tab the operator shows, or a click inside its terminal, focuses it', async () => {
    const { layout, sessions } = await setup()
    await press(tabEl(tabId(layout, 'session', S1)))
    expect(sessions.selectedId).toBe(S1)

    focusTabOf(FOLDER, tabId(layout, 'session', S2))
    await flushPromises()
    expect(sessions.selectedId).toBe(S2)
    await press(wrapper!.get('[data-stub-terminal]').element)
    expect(sessions.selectedId).toBe(S1)

    focusTabOf(FOLDER, tabId(layout, 'session', S2))
    await flushPromises()
    wrapper!
      .get('[data-stub-terminal]')
      .element.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await flushPromises()
    expect(sessions.selectedId).toBe(S1)
  })

  it('focusGroupOf from outside the terminal never selects', async () => {
    const { sessions } = await setup()
    focusGroupOf(FOLDER, 'g-1')
    await flushPromises()
    expect(sessions.selectedId).toBe(S2)
  })
})
