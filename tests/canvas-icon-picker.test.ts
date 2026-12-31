// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { createPinia } from 'pinia'
import CanvasIconPicker from '../src/renderer/src/components/CanvasIconPicker.vue'
import CanvasPanelPopover from '../src/renderer/src/components/CanvasPanelPopover.vue'
import { CANVAS_ICON_PATHS } from '../src/renderer/src/components/canvas/canvas-icons'
import { CANVAS_POPOVER_SAVE } from '../src/renderer/src/components/canvas/canvas-popover'
import en from '../src/renderer/src/i18n/en.json'

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** The Icon button in a pane, as the panel has it. */
function button(): HTMLButtonElement {
  const pane = document.createElement('div')
  pane.setAttribute('data-canvas-viewport', '')
  pane.tabIndex = 0
  const anchor = document.createElement('button')
  pane.append(anchor)
  document.body.append(pane)
  return anchor
}

function picker(save = vi.fn(), anchor = button()): VueWrapper {
  return mount(CanvasIconPicker, {
    attachTo: document.body,
    props: { icons: CANVAS_ICON_PATHS, current: null, anchor },
    global: {
      plugins: [createPinia(), createI18n({ legacy: false, locale: 'en', messages: { en } })],
      provide: { [CANVAS_POPOVER_SAVE as symbol]: save }
    }
  }) as unknown as VueWrapper
}

const press = (): void => {
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
}

const inPopover = (): HTMLElement | null =>
  document.querySelector('[data-testid="canvas-panel-popover"] [data-testid="canvas-icon-picker"]')

function key(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  ;(document.activeElement ?? document.body).dispatchEvent(event)
  return event
}

describe('the icon popover stands in the frame of the panel’s popovers', () => {
  it('is drawn inside it, with the focus on the checked option', async () => {
    const w = picker()
    await flushPromises()
    expect(inPopover()).not.toBeNull()
    expect(document.activeElement?.getAttribute('data-testid')).toBe('canvas-icon-none')
    w.unmount()
  })

  it('Esc and Tab ask to close and give the keyboard back to the button', async () => {
    for (const name of ['Escape', 'Tab']) {
      const w = picker()
      await flushPromises()
      const event = key({ key: name })
      expect(w.emitted('close'), name).toEqual([[true]])
      expect(event.defaultPrevented, name).toBe(true)
      w.unmount()
    }
  })

  it('Ctrl+S saves and the popover stays; no other key leaves it', async () => {
    const save = vi.fn()
    const w = picker(save)
    await flushPromises()
    const heard = vi.fn()
    window.addEventListener('keydown', heard)
    key({ key: 'Delete' })
    key({ key: 's', ctrlKey: true })
    key({ key: 's', metaKey: true })
    window.removeEventListener('keydown', heard)
    expect(save).toHaveBeenCalledTimes(2)
    expect(heard).not.toHaveBeenCalled()
    expect(w.emitted('close')).toBeUndefined()
    w.unmount()
  })
})

describe('CanvasPanelPopover: Tab', () => {
  it('moves on from the button unless its popover gives the keyboard back', async () => {
    for (const [tab, emitted] of [
      [undefined, false],
      ['give-back', true]
    ] as const) {
      const w = mount(CanvasPanelPopover, {
        props: { anchor: button(), ...(tab ? { tab } : {}) },
        global: { plugins: [createPinia()] }
      })
      await flushPromises()
      const event = key({ key: 'Tab' })
      expect(w.emitted('close'), String(tab)).toEqual([[emitted]])
      expect(event.defaultPrevented, String(tab)).toBe(tab === 'give-back')
      w.unmount()
    }
  })
})

describe('the icon popover’s listener', () => {
  it('a press outside asks to close without taking the focus back', async () => {
    const w = picker()
    await flushPromises()
    press()
    expect(w.emitted('close')).toEqual([[false]])
    w.unmount()
  })

  it('is removed with the popover', async () => {
    const added = vi.spyOn(window, 'addEventListener')
    const removed = vi.spyOn(window, 'removeEventListener')
    const w = picker()
    await flushPromises()
    const [type, listener, capture] = added.mock.calls.find(([t]) => t === 'pointerdown')!
    w.unmount()
    expect(removed).toHaveBeenCalledWith(type, listener, capture)
  })
})
