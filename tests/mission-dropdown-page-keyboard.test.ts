// @vitest-environment jsdom
/**
 * Tabs shell S-11 delta 1, item 6: the Mission dropdown opened while a browser page has the keyboard gives it back to
 * that page on Esc, whether a click on the pill or its key (forwarded by main from the page) opened it. A page is no
 * element of the app's document, so the focus trap alone would hand the keyboard to whatever the app last had.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '../src/renderer/src/i18n'
import MissionDropdown from '../src/renderer/src/components/MissionDropdown.vue'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useBrowserStore } from '../src/renderer/src/stores/browser'

const api = {
  browserKeyboardAtClick: vi.fn(
    async (): Promise<{ paneId: string; tabId: string } | null> => null
  ),
  browserFocusPage: vi.fn(async () => true)
}

let wrapper: VueWrapper | null = null
let pill: HTMLButtonElement

beforeEach(() => {
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = api
  api.browserKeyboardAtClick.mockReset()
  api.browserKeyboardAtClick.mockImplementation(async () => null)
  api.browserFocusPage.mockClear()
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
    { x: 0, y: 0, width: 10, height: 10 }
  ] as unknown as DOMRectList)
  useSessionsStore().selectedId = 'sess-1'
  const tab = document.createElement('div')
  tab.setAttribute('data-tab', '')
  tab.setAttribute('data-session-id', 'sess-1')
  pill = document.createElement('button')
  pill.setAttribute('data-mission-pill', '')
  tab.appendChild(pill)
  document.body.appendChild(tab)
  wrapper = mount(MissionDropdown, { global: { plugins: [i18n] }, attachTo: document.body })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  delete (window as unknown as { api?: unknown }).api
})

async function openAndEsc(openIt: () => void): Promise<void> {
  ;(document.activeElement as HTMLElement | null)?.blur()
  openIt()
  await nextTick()
  await nextTick()
  await Promise.resolve()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await nextTick()
  await nextTick()
}

const openPopover = (): void => {
  const ui = useUiStore()
  ui.setPopoverAnchor('missionProgress', true)
  ui.openPopover('missionProgress')
}

describe('the Mission dropdown gives a page its keyboard back on Esc', () => {
  it('after a click on the pill took the keyboard from the page', async () => {
    api.browserKeyboardAtClick.mockImplementation(async () => ({ paneId: 'bp-1', tabId: 'tab-1' }))
    await openAndEsc(openPopover)
    await vi.waitFor(() => expect(api.browserFocusPage).toHaveBeenCalledWith('bp-1', 'tab-1'))
    // Not the pill: focusing it would make its group the active one.
    expect(document.activeElement).not.toBe(pill)
  })

  it('after its key, forwarded from the page, opened it', async () => {
    const browser = useBrowserStore()
    let forwarding: string | null = null
    vi.spyOn(browser, 'forwardingFrom').mockImplementation(() => forwarding)
    await openAndEsc(() => {
      // As `onChord` does: the page is known only while the key is being handled.
      forwarding = 'bp-2'
      try {
        openPopover()
      } finally {
        forwarding = null
      }
    })
    await vi.waitFor(() => expect(api.browserFocusPage).toHaveBeenCalledWith('bp-2', undefined))
  })

  // S-11 delta 2, item 3 (the leader's call): this case used to say "the keyboard goes to the pill, as before". The
  // dropdown now does what every other menu does and gives the keyboard back to what had it, here a terminal.
  it('no page had it: the keyboard goes back to what had it, not the pill, and no page is focused', async () => {
    const term = document.createElement('textarea')
    document.body.appendChild(term)
    api.browserKeyboardAtClick.mockImplementation(async () => null)
    await openAndEsc(() => {
      term.focus()
      openPopover()
    })
    expect(document.activeElement).toBe(term)
    expect(api.browserFocusPage).not.toHaveBeenCalled()
  })

  it('its pill closing it gives the page its keyboard back, as Esc does', async () => {
    api.browserKeyboardAtClick.mockImplementation(async () => ({ paneId: 'bp-3', tabId: 'tab-3' }))
    const ui = useUiStore()
    pill.addEventListener('click', () => ui.togglePopover('missionProgress'))
    openPopover()
    await nextTick()
    await nextTick()
    await Promise.resolve()
    pill.click()
    await nextTick()
    await nextTick()
    expect(ui.popovers.missionProgress).toBe(false)
    await vi.waitFor(() => expect(api.browserFocusPage).toHaveBeenCalledWith('bp-3', 'tab-3'))
  })

  // S-11 delta 3, item 2: a click outside that lands on nothing that takes the focus (the sidebar's empty space, the
  // footer) closes the dropdown; the keyboard goes back to the page that had it, as on Esc.
  it('a click outside on nothing that takes the focus gives the page its keyboard back', async () => {
    api.browserKeyboardAtClick.mockImplementation(async () => ({ paneId: 'bp-4', tabId: 'tab-4' }))
    const ui = useUiStore()
    const blank = document.createElement('div')
    document.body.appendChild(blank)
    openPopover()
    await nextTick()
    await nextTick()
    await Promise.resolve()
    // A mouse-down on a blank area drops the focus to the body, then the click lands.
    ;(document.activeElement as HTMLElement | null)?.blur()
    blank.click()
    await nextTick()
    await nextTick()
    expect(ui.popovers.missionProgress).toBe(false)
    await vi.waitFor(() => expect(api.browserFocusPage).toHaveBeenCalledWith('bp-4', 'tab-4'))
  })

  it('a click outside on something that takes the focus leaves the keyboard there', async () => {
    api.browserKeyboardAtClick.mockImplementation(async () => ({ paneId: 'bp-5', tabId: 'tab-5' }))
    const ui = useUiStore()
    const field = document.createElement('input')
    document.body.appendChild(field)
    openPopover()
    await nextTick()
    await nextTick()
    await Promise.resolve()
    field.focus()
    field.click()
    await nextTick()
    await nextTick()
    await new Promise((r) => setTimeout(r, 20))
    expect(ui.popovers.missionProgress).toBe(false)
    expect(api.browserFocusPage).not.toHaveBeenCalled()
  })
})
