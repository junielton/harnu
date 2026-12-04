// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useBrowserStore } from '../src/renderer/src/stores/browser'

/**
 * Tabs shell S-11 delta 5, the store's half: main says which page holds the keyboard (`browser:keyboard`). When a page
 * takes it while the app's document has no focus, the app lets go of the element it had (a terminal's textarea), so
 * the window getting the keyboard back by itself (a page closed, Alt+Tab) can focus nothing in another group. A click
 * into the app that raced the message keeps its focus.
 */
type KeyboardEvent = { paneId: string | null; tabId: string | null }
let onKeyboard: ((p: KeyboardEvent) => void) | null = null

beforeEach(() => {
  onKeyboard = null
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {},
    {
      get: (_t, name: string) => {
        if (name === 'onBrowserKeyboard')
          return (cb: (p: KeyboardEvent) => void) => {
            onKeyboard = cb
            return () => undefined
          }
        return name.startsWith('on') ? () => () => undefined : () => Promise.resolve(null)
      }
    }
  )
  setActivePinia(createPinia())
  document.body.innerHTML = '<div data-group-id="g-1"><textarea></textarea></div>'
})

afterEach(() => {
  useBrowserStore().stop()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

function terminalFocused(): HTMLTextAreaElement {
  const ta = document.querySelector('textarea')!
  ta.focus()
  expect(document.activeElement).toBe(ta)
  return ta
}

describe('a page that takes the keyboard (S-11 delta 5)', () => {
  it('makes the app let go of the terminal it had, so nothing comes back there by itself', () => {
    const browser = useBrowserStore()
    browser.start()
    const ta = terminalFocused()
    let left = 0
    ta.addEventListener('blur', () => left++)
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    onKeyboard!({ paneId: 'bp-1', tabId: 'bt-1' })
    expect(browser.keyboardPane).toBe('bp-1')
    expect(document.activeElement).toBe(document.body)
    expect(left).toBe(1)
  })

  it('keeps the focus of a click into the app that raced the message', () => {
    const browser = useBrowserStore()
    browser.start()
    const ta = terminalFocused()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    onKeyboard!({ paneId: 'bp-1', tabId: 'bt-1' })
    expect(browser.keyboardPane).toBe('bp-1')
    expect(document.activeElement).toBe(ta)
  })

  it("lets go at the document's own blur when main's word came first", () => {
    const browser = useBrowserStore()
    browser.start()
    terminalFocused()
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    onKeyboard!({ paneId: 'bp-1', tabId: 'bt-1' })
    expect(document.activeElement).not.toBe(document.body)
    hasFocus.mockReturnValue(false)
    window.dispatchEvent(new FocusEvent('blur'))
    expect(document.activeElement).toBe(document.body)
  })

  it('keeps the focus when the page let the keyboard go before the document blurred', () => {
    const browser = useBrowserStore()
    browser.start()
    const ta = terminalFocused()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    onKeyboard!({ paneId: 'bp-1', tabId: 'bt-1' })
    onKeyboard!({ paneId: null, tabId: null })
    window.dispatchEvent(new FocusEvent('blur'))
    expect(document.activeElement).toBe(ta)
  })

  it('moves no focus when the page lets the keyboard go', () => {
    const browser = useBrowserStore()
    browser.start()
    const ta = terminalFocused()
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    onKeyboard!({ paneId: null, tabId: null })
    expect(browser.keyboardPane).toBeNull()
    expect(document.activeElement).toBe(ta)
  })
})
