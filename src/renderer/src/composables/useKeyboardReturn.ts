/**
 * The keyboard goes back where it was when a menu or dropdown took it (tabs shell S-10, made shared in S-11 delta 1).
 * One way for every layer that takes the keyboard: the strip menus, the tab and session menu, the Mission dropdown.
 *
 * - `take(byMouse, page?)` when the layer opens: the element that had the keyboard is kept. Opened with the mouse, the
 *   click may have taken the keyboard from a browser page, which is no element of the app's document; main says which
 *   page held it until that click (from the page's own focus and blur). Opened by a key a page forwarded, the caller
 *   names that page.
 * - `giveBack({ restore, inside, toPage })` when it closes. `toPage` (Esc, the layer's own button): a page that had the
 *   keyboard gets it back. Otherwise the element gets it back on `restore`, or when the keyboard was still inside the
 *   layer (`inside`); a close that sent the keyboard elsewhere (a choice, a click outside) leaves it there, and a page
 *   is never handed the keyboard by such a close.
 */
export interface HeldPage {
  paneId: string
  /** The tab; without it, the pane's active tab (a key forwarded from a page names only its pane). */
  tabId?: string
}

export interface KeyboardReturn {
  take(byMouse: boolean, page?: HeldPage | null): void
  giveBack(opts: { restore: boolean; inside: boolean; toPage: boolean }): void
  /** The page that had the keyboard when the layer opened: `undefined` while main has not answered. */
  page(): HeldPage | null | undefined
}

export function useKeyboardReturn(): KeyboardReturn {
  /** The element that had the keyboard before the layer opened. */
  let returnTo: HTMLElement | null = null
  /** Main's answer about the page; `undefined` in `pageHeld` while it has not come. */
  let pageLookup: Promise<HeldPage | null> | null = null
  let pageHeld: HeldPage | null | undefined = null

  function take(byMouse: boolean, page: HeldPage | null = null): void {
    const active = document.activeElement
    returnTo = active instanceof HTMLElement && active !== document.body ? active : null
    pageLookup = null
    pageHeld = page
    if (page || !byMouse) return
    pageHeld = undefined
    const lookup = (pageLookup = (
      window.api?.browserKeyboardAtClick?.() ?? Promise.resolve(null)
    ).catch(() => null))
    void lookup.then((found) => {
      if (pageLookup === lookup) pageHeld = found ?? null
    })
  }

  function giveBack({
    restore,
    inside,
    toPage
  }: {
    restore: boolean
    inside: boolean
    toPage: boolean
  }): void {
    const el = returnTo
    const lookup = pageLookup
    const held = pageHeld
    returnTo = null
    pageLookup = null
    pageHeld = null
    const back = (page: HeldPage | null): void => {
      if (page) {
        if (toPage) void window.api?.browserFocusPage?.(page.paneId, page.tabId)
        return
      }
      if ((restore || inside) && el?.isConnected) el.focus({ preventScroll: true })
    }
    if (held === undefined && lookup) void lookup.then((page) => back(page ?? null))
    else back(held ?? null)
  }

  return { take, giveBack, page: () => pageHeld }
}
