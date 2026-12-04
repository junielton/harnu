// @vitest-environment jsdom
/**
 * Tabs shell S-6: a group's focus region is its shown tab's region (App.vue `regionOfGroup`). Every pane registers
 * one; a browser did not, so F6 into a group showing a browser did nothing (and from it went to the first region),
 * and a click on a browser tab left the keyboard on `<body>`. The browser pane is a focus region now.
 */
import { describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount, flushPromises } from '@vue/test-utils'
import { i18n } from '../src/renderer/src/i18n'
import BrowserPane from '../src/renderer/src/components/BrowserPane.vue'
import {
  focusRegion,
  focusedRegionId,
  hasFocusRegionClose
} from '../src/renderer/src/composables/useTerminalFocus'

describe('a browser pane is a focus region', () => {
  it('registers under its pane id, takes the focus and has a close of its own', async () => {
    const g = globalThis as unknown as { window: { api: unknown }; ResizeObserver: unknown }
    g.window.api = new Proxy(
      {},
      {
        get: (_t, name: string) => () =>
          name.startsWith('on') ? () => undefined : Promise.resolve(null)
      }
    )
    g.ResizeObserver = class {
      observe(): void {
        /* the fake pane never resizes */
      }
      unobserve(): void {
        /* nothing observed */
      }
      disconnect(): void {
        /* nothing to release */
      }
    }
    const pinia = createPinia()
    setActivePinia(pinia)
    const w = mount(BrowserPane, {
      props: {
        pane: {
          id: 'bp-focus',
          type: 'browser',
          payload: { name: '', url: '', openedBy: 'operator', partition: 'operator' }
        } as never,
        worktreePath: '/work/example-web'
      },
      global: { plugins: [pinia, i18n] },
      attachTo: document.body
    })
    await flushPromises()
    expect(focusRegion('bp-focus')).toBe(true)
    expect(focusedRegionId()).toBe('bp-focus')
    expect(hasFocusRegionClose('bp-focus')).toBe(true)
    w.unmount()
    expect(focusRegion('bp-focus')).toBe(false)
  })
})
