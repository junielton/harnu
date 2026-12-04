// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { dropAppFocus } from '../src/renderer/src/lib/page-keyboard'

/**
 * Tabs shell S-11 delta 5: when a page takes the keyboard, the app lets go of the element it had, so the focus never
 * comes back there by itself (a closed page, Alt+Tab) and moves the active group to a terminal in another group.
 */
afterEach(() => {
  document.body.innerHTML = ''
})

describe('dropAppFocus', () => {
  it('blurs the element the app had (a terminal textarea), firing focusout', () => {
    document.body.innerHTML =
      '<div id="g"><textarea class="xterm-helper-textarea"></textarea></div>'
    const ta = document.querySelector('textarea')!
    ta.focus()
    expect(document.activeElement).toBe(ta)
    let left = 0
    document.getElementById('g')!.addEventListener('focusout', () => left++)
    dropAppFocus()
    expect(document.activeElement).toBe(document.body)
    expect(left).toBe(1)
  })

  it('does nothing when the app holds no element', () => {
    expect(() => dropAppFocus()).not.toThrow()
    expect(document.activeElement).toBe(document.body)
  })
})
