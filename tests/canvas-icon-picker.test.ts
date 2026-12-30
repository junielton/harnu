// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import CanvasIconPicker from '../src/renderer/src/components/CanvasIconPicker.vue'
import { CANVAS_ICON_PATHS } from '../src/renderer/src/components/canvas/canvas-icons'
import en from '../src/renderer/src/i18n/en.json'

afterEach(() => vi.restoreAllMocks())

function picker(): ReturnType<typeof mount> {
  return mount(CanvasIconPicker, {
    attachTo: document.body,
    props: {
      icons: CANVAS_ICON_PATHS,
      current: null,
      anchor: { panelLeft: 0, panelRight: 0, buttonTop: 0, paneWidth: 800, paneHeight: 600 }
    },
    global: { plugins: [createI18n({ legacy: false, locale: 'en', messages: { en } })] }
  })
}

const press = (): void => {
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
}

describe('the icon popover’s listener', () => {
  it('a press outside asks to close without taking the focus back', () => {
    const w = picker()
    press()
    expect(w.emitted('close')).toEqual([[false]])
    w.unmount()
  })

  it('is removed with the popover', () => {
    const added = vi.spyOn(document, 'addEventListener')
    const removed = vi.spyOn(document, 'removeEventListener')
    const w = picker()
    const [type, listener, capture] = added.mock.calls.find(([t]) => t === 'pointerdown')!
    w.unmount()
    expect(removed).toHaveBeenCalledWith(type, listener, capture)
  })
})
