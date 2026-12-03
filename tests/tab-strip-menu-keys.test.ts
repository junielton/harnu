// @vitest-environment jsdom
/**
 * Tabs shell S-10 — a strip menu opened with the mouse leaves the keyboard where it was (a terminal, a page), so
 * its Esc must still close the menu, and only the menu: the key never reaches the program behind it (Claude Code
 * cancels its turn on Esc). Found in the live capture of `.harnu/out/s10-capture.mjs`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '../src/renderer/src/i18n'
import TabStripMenu from '../src/renderer/src/components/TabStripMenu.vue'

let wrapper: VueWrapper | null = null

beforeEach(() => {
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {},
    { get: (_t, key: string) => (key.startsWith('on') ? () => () => {} : vi.fn(async () => null)) }
  )
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('a strip menu opened with the mouse', () => {
  it('closes on Esc while the keyboard is still in the terminal, and the terminal never sees the key', async () => {
    const terminal = document.createElement('textarea')
    terminal.setAttribute('aria-label', 'Terminal input')
    document.body.appendChild(terminal)
    const seen: string[] = []
    terminal.addEventListener('keydown', (e) => seen.push(e.key))
    terminal.focus()

    wrapper = mount(TabStripMenu, {
      props: { kind: 'new', label: 'New tab', icon: 'span', icons: {} },
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    const trigger = wrapper.get('[data-strip-menu-trigger]')
    await trigger.trigger('mousedown')
    await trigger.trigger('click')
    await flushPromises()
    expect(document.querySelector('[data-strip-menu]')).not.toBeNull()
    expect(document.activeElement).toBe(terminal)

    terminal.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    )
    await flushPromises()
    expect(document.querySelector('[data-strip-menu]')).toBeNull()
    expect(seen).toEqual([])
    expect(document.activeElement).toBe(terminal)

    // With the menu closed, Esc belongs to the terminal again.
    terminal.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    )
    expect(seen).toEqual(['Escape'])
  })
  it('takes the menu keys too: arrows walk into the menu, Enter picks, and the terminal sees none of them', async () => {
    const terminal = document.createElement('textarea')
    document.body.appendChild(terminal)
    const seen: string[] = []
    terminal.addEventListener('keydown', (e) => seen.push(e.key))
    terminal.focus()

    wrapper = mount(TabStripMenu, {
      props: { kind: 'new', label: 'New tab', icon: 'span', icons: {} },
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    const trigger = wrapper.get('[data-strip-menu-trigger]')
    await trigger.trigger('mousedown')
    await trigger.trigger('click')
    await flushPromises()
    const key = (k: string): void => {
      const target = document.activeElement ?? document.body
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
      )
    }

    key('ArrowDown')
    await flushPromises()
    const rows = [...document.querySelectorAll<HTMLElement>('[data-strip-menu] [role="menuitem"]')]
    expect(document.activeElement).toBe(rows[0])
    key('ArrowDown')
    await flushPromises()
    expect(document.activeElement).toBe(rows[1])
    key('Enter')
    await flushPromises()
    expect(document.querySelector('[data-strip-menu]')).toBeNull()
    expect(wrapper.emitted('select')?.[0]?.[0]).toBe(rows[1]!.dataset.menuItem)
    expect(document.activeElement).toBe(terminal)
    expect(seen).toEqual([])
  })

  for (const k of ['ArrowUp', 'Enter', ' ', 'Home', 'End', 'Tab']) {
    it(`never lets ${JSON.stringify(k)} reach the terminal while it is open`, async () => {
      const terminal = document.createElement('textarea')
      document.body.appendChild(terminal)
      const seen: string[] = []
      terminal.addEventListener('keydown', (e) => seen.push(e.key))
      terminal.focus()
      wrapper = mount(TabStripMenu, {
        props: { kind: 'views', label: 'Views', icon: 'span', icons: {} },
        global: { plugins: [i18n] },
        attachTo: document.body
      })
      const trigger = wrapper.get('[data-strip-menu-trigger]')
      await trigger.trigger('mousedown')
      await trigger.trigger('click')
      await flushPromises()
      terminal.dispatchEvent(
        new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
      )
      await flushPromises()
      expect(seen).toEqual([])
      expect(wrapper.emitted('select')).toBeUndefined()
    })
  }
})
