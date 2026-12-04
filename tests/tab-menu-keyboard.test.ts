// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { nextTick } from 'vue'
import en from '../src/renderer/src/i18n/en.json'
import SessionMenu from '../src/renderer/src/components/SessionMenu.vue'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { createLayout, openTab } from '../src/renderer/src/lib/tab-layout'

/**
 * Tabs shell S-11 delta 1, item 2: Esc on a tab's right-click menu (the shared session menu, so the sidebar's too) gives
 * the keyboard back to what had it: an element of the app (a terminal's input), or a browser page, which is no element
 * of the app's document, so main says which page had it at the click. Choosing an entry leaves the keyboard where the
 * entry sends it.
 */

const FOLDER = '/work/example-web'

const api = {
  browserKeyboardAtClick: vi.fn(
    async (): Promise<{ paneId: string; tabId: string } | null> => null
  ),
  browserFocusPage: vi.fn(async () => true)
}

let wrapper: VueWrapper | null = null
let terminal: HTMLTextAreaElement

beforeEach(() => {
  setActivePinia(createPinia())
  api.browserKeyboardAtClick.mockReset()
  api.browserKeyboardAtClick.mockImplementation(async () => null)
  api.browserFocusPage.mockClear()
  ;(window as unknown as { api: unknown }).api = new Proxy(api as Record<string, unknown>, {
    get: (t, k: string) => t[k] ?? vi.fn(() => Promise.resolve(undefined))
  })
  document.body.innerHTML = ''
  const group = document.createElement('section')
  group.dataset.groupId = 'g-1'
  const root = document.createElement('div')
  root.setAttribute('data-tab-layout', '')
  root.dataset.folder = FOLDER
  root.appendChild(group)
  // A terminal's input that has the keyboard before the menu opens.
  terminal = document.createElement('textarea')
  terminal.setAttribute('aria-label', 'Terminal input')
  group.appendChild(terminal)
  document.body.appendChild(root)
  let l = createLayout()
  l = openTab(l, { id: 'f-1', kind: 'file', target: '/work/example-web/a.md' })
  l = openTab(l, { id: 'f-2', kind: 'file', target: '/work/example-web/b.md' })
  useTabsStore().layouts[FOLDER] = l
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  wrapper = mount(SessionMenu, { global: { plugins: [i18n] }, attachTo: document.body })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

async function openOn(tabId: string): Promise<void> {
  useUiStore().openTabMenu({ folder: FOLDER, groupId: 'g-1', tabId, sessionId: null, x: 10, y: 10 })
  await nextTick()
  await nextTick()
  await Promise.resolve()
}

const esc = (): void =>
  void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

describe('the tab menu gives the keyboard back', () => {
  it('Esc puts it back in the terminal that had it', async () => {
    terminal.focus()
    await openOn('f-2')
    expect(document.activeElement).not.toBe(terminal)
    esc()
    await vi.waitFor(() => expect(document.activeElement).toBe(terminal))
  })

  it('Esc gives it back to the page that had it at the click', async () => {
    api.browserKeyboardAtClick.mockImplementation(async () => ({ paneId: 'bp-1', tabId: 'tab-1' }))
    await openOn('f-2')
    esc()
    await vi.waitFor(() => expect(api.browserFocusPage).toHaveBeenCalledWith('bp-1', 'tab-1'))
  })

  it('an entry chosen goes where it says: no page is given the keyboard back', async () => {
    api.browserKeyboardAtClick.mockImplementation(async () => ({ paneId: 'bp-1', tabId: 'tab-1' }))
    await openOn('f-2')
    document.querySelector<HTMLElement>('[role="menu"] [data-menu-id="tab-close"]')!.click()
    await nextTick()
    await Promise.resolve()
    expect(api.browserFocusPage).not.toHaveBeenCalled()
  })
})
