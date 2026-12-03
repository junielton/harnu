// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import SidebarDockSection from '../../src/renderer/src/components/SidebarDockSection.vue'

/**
 * The bottom dock's head and the app's keys (delta 2, finding F on PR #423). Enter and Space on
 * the head press the head (fold or open the section) and must not also reach the window, where
 * `sidebar.cursor.activate` would act on the tree's cursor. Any other key, and every chord, still
 * reaches the app. Both dock sections share this head. Neutral vocabulary only.
 */

let seen: string[] = []
const spy = (e: KeyboardEvent): void => {
  seen.push(`${e.ctrlKey ? 'Ctrl+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.key}`)
}
beforeEach(() => {
  seen = []
  window.addEventListener('keydown', spy)
})
afterEach(() => {
  window.removeEventListener('keydown', spy)
  document.body.innerHTML = ''
})

function press(el: Element, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  el.dispatchEvent(e)
  return e
}

describe('dock head keys (delta 2, finding F)', () => {
  for (const [dock, island] of [
    ['return-here', 'sidebar-return'],
    ['needs-you', 'sidebar-needs-you']
  ] as const) {
    it(`${dock}: Enter and Space press the head only; other keys and chords reach the app`, async () => {
      const host = document.createElement('div')
      document.body.appendChild(host)
      const w = mount(SidebarDockSection, {
        attachTo: host,
        props: { dock, island, label: 'Return here', count: 2, oldestAt: Date.now(), open: false }
      })
      const head = w.get('[data-dock-head]').element as HTMLButtonElement
      head.focus()
      const enter = press(head, 'Enter')
      const space = press(head, ' ')
      // The button's own activation is left alone: it still clicks.
      expect(enter.defaultPrevented).toBe(false)
      expect(space.defaultPrevented).toBe(false)
      expect(seen).toEqual([])
      await w.get('[data-dock-head]').trigger('click')
      expect(w.emitted('toggle')).toHaveLength(1)

      press(head, 'Enter', { shiftKey: true })
      press(head, 'Enter', { ctrlKey: true })
      press(head, 'F', { ctrlKey: true, shiftKey: true })
      press(head, 'ArrowDown')
      press(head, 'Escape')
      press(head, 'Tab')
      expect(seen).toEqual([
        'Shift+Enter',
        'Ctrl+Enter',
        'Ctrl+Shift+F',
        'ArrowDown',
        'Escape',
        'Tab'
      ])
      w.unmount()
    })
  }
})
