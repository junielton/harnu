/**
 * A browser page holds the keyboard (tabs shell S-11, delta 5).
 *
 * A page is a native view: when it takes the keyboard the app's document keeps its `activeElement` (a terminal's
 * textarea, a field) and Chromium focuses that element again the moment the app's window gets the keyboard back by
 * itself (a page closed by a key or by its x, the window coming back with Alt+Tab). That focus made the element's
 * group the active one, so letters typed after closing a page went to a terminal in another group. So when a page
 * takes the keyboard the app lets go of the element it had: nothing comes back by itself, and only what the person
 * does next (a click, Tab, a key the app handles) puts the focus, and the active group, somewhere.
 */
export function dropAppFocus(doc: Document = document): void {
  const el = doc.activeElement
  if (el instanceof HTMLElement && el !== doc.body) el.blur()
}

/**
 * Main's word on which page holds the keyboard, applied to the app's focus. Main's message can arrive before the
 * app's document has lost the focus (measured: 20 of 376 times, `hasFocus()` still said true). Then the
 * element is let go at the document's own blur, if that page still holds the keyboard by then. A click back into the
 * app that raced the message keeps its focus: the document never blurs, and the page's blur clears the wait.
 */
export function appFocusRelease(win: Window = window): {
  onKeyboard: (paneId: string | null) => void
  dispose: () => void
} {
  let holder: string | null = null
  let waiting: (() => void) | null = null
  const stopWaiting = (): void => {
    waiting?.()
    waiting = null
  }
  return {
    onKeyboard(paneId) {
      holder = paneId
      stopWaiting()
      if (paneId === null) return
      if (!win.document.hasFocus()) {
        dropAppFocus(win.document)
        return
      }
      const onBlur = (): void => {
        waiting = null
        if (holder === paneId) dropAppFocus(win.document)
      }
      win.addEventListener('blur', onBlur, { once: true })
      waiting = () => win.removeEventListener('blur', onBlur)
    },
    dispose: stopWaiting
  }
}
