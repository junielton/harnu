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
