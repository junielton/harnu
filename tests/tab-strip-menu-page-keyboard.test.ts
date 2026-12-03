// @vitest-environment jsdom
/**
 * Tabs shell S-10 delta 1: a strip menu opened with the mouse while a browser page held the keyboard gives it back
 * to that page when Esc or the menu's own button closes it. A page is no element of the app's document, so the menu
 * asks main which page had the keyboard at the click and, on close, asks main to focus it again. Choosing an item
 * still goes where the item says, and a menu opened from the keyboard never asks (the app held the keyboard).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '../src/renderer/src/i18n'
import TabStripMenu from '../src/renderer/src/components/TabStripMenu.vue'

const PAGE = { paneId: 'bp-1', tabId: 'tab-0000000a' }

let wrapper: VueWrapper | null = null
let held: typeof PAGE | null = PAGE
let api: Record<string, ReturnType<typeof vi.fn>>

beforeEach(() => {
  setActivePinia(createPinia())
  held = PAGE
  api = {
    browserKeyboardAtClick: vi.fn(async () => held),
    browserFocusPage: vi.fn(async () => true)
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (t, key: string) =>
      t[key] ?? (key.startsWith('on') ? () => () => {} : vi.fn(async () => null))
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

/** The app's last focused element: it keeps `activeElement` while a page holds the keyboard. */
function staleTerminal(): HTMLTextAreaElement {
  const terminal = document.createElement('textarea')
  document.body.appendChild(terminal)
  terminal.focus()
  return terminal
}

async function mountMenu(): Promise<VueWrapper> {
  wrapper = mount(TabStripMenu, {
    props: { kind: 'new', label: 'New tab', icon: 'span', icons: {} },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  return wrapper
}

async function clickTrigger(w: VueWrapper): Promise<void> {
  const trigger = w.get('[data-strip-menu-trigger]')
  await trigger.trigger('mousedown')
  await trigger.trigger('click')
  await flushPromises()
}

const esc = (target: EventTarget): void => {
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  )
}

describe('a strip menu opened with the mouse over a page that had the keyboard', () => {
  it('Esc gives the keyboard back to that page', async () => {
    const terminal = staleTerminal()
    const w = await mountMenu()
    await clickTrigger(w)
    expect(api.browserKeyboardAtClick).toHaveBeenCalledTimes(1)
    esc(terminal)
    await flushPromises()
    expect(document.querySelector('[data-strip-menu]')).toBeNull()
    expect(api.browserFocusPage).toHaveBeenCalledWith(PAGE.paneId, PAGE.tabId)
  })

  it('Esc from inside the menu (after an arrow) gives it back to the page, not to the app element', async () => {
    const terminal = staleTerminal()
    const w = await mountMenu()
    await clickTrigger(w)
    terminal.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    )
    const item = document.querySelector<HTMLElement>('[data-strip-menu] [data-menu-item]')!
    expect(document.activeElement).toBe(item)
    esc(item)
    await flushPromises()
    expect(api.browserFocusPage).toHaveBeenCalledWith(PAGE.paneId, PAGE.tabId)
    expect(document.activeElement).not.toBe(terminal)
  })

  it('its own button closing it gives the keyboard back to the page', async () => {
    staleTerminal()
    const w = await mountMenu()
    await clickTrigger(w)
    await clickTrigger(w)
    expect(document.querySelector('[data-strip-menu]')).toBeNull()
    expect(api.browserFocusPage).toHaveBeenCalledWith(PAGE.paneId, PAGE.tabId)
  })

  it('choosing an item goes where the item says: the page is not focused', async () => {
    staleTerminal()
    const w = await mountMenu()
    await clickTrigger(w)
    document.querySelector<HTMLElement>('[data-strip-menu] [data-menu-item="terminal"]')!.click()
    await flushPromises()
    expect(w.emitted('select')?.[0]?.[0]).toBe('terminal')
    expect(api.browserFocusPage).not.toHaveBeenCalled()
  })
})

describe('a strip menu with the keyboard in the app', () => {
  it('opened with the mouse, Esc leaves the page alone', async () => {
    held = null
    const terminal = staleTerminal()
    const w = await mountMenu()
    await clickTrigger(w)
    esc(terminal)
    await flushPromises()
    expect(api.browserFocusPage).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(terminal)
  })

  it('opened from the keyboard, never asks main', async () => {
    const w = await mountMenu()
    const trigger = w.get('[data-strip-menu-trigger]')
    ;(trigger.element as HTMLElement).focus()
    await trigger.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(document.querySelector('[data-strip-menu]')).not.toBeNull()
    expect(api.browserKeyboardAtClick).not.toHaveBeenCalled()
    esc(document.activeElement!)
    await flushPromises()
    expect(api.browserFocusPage).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(trigger.element)
  })
})
