/**
 * The keyboard and the browser pages (tabs shell S-11, spec "Keyboard", AC-42).
 *
 * A browser page is a native view: when it holds the keyboard, the app's document has none, and the app only hears
 * the chords main forwards from the page. So F6 must:
 *
 * - into a page's group: focus the group's region, then hand the page the keyboard (else the keys go nowhere);
 * - out of a page: take the keyboard back to the app first, then focus the next region.
 *
 * And a real click in a page (main reports a mouse-down the operator made, never an agent's) makes its group the
 * active one, as a click anywhere else in a group does.
 */
import { useTabsStore } from '../stores/tabs'
import { focusGroupOf } from './tab-sync'

export interface PageFocusDeps {
  /** The app's document holds the keyboard (`document.hasFocus()`). */
  hasFocus: () => boolean
  /** The page a chord is being forwarded from right now (it holds the keyboard), else null. */
  pageWithKeyboard: () => string | null
  /** Whether region `id` is a browser page's. */
  isPage: (id: string) => boolean
  focusApp: () => Promise<unknown>
  focusPage: (id: string) => Promise<unknown>
  focusRegion: (id: string) => boolean
}

/** The region that holds the keyboard: the page a chord comes from, else the one the document's focus is in. */
export function currentRegion(d: PageFocusDeps, domRegion: string | null): string | null {
  return d.pageWithKeyboard() ?? domRegion
}

/** Give region `id` the keyboard, taking it back from a page first and handing it to the page when `id` is one. */
export async function focusRegionWithPage(d: PageFocusDeps, id: string): Promise<void> {
  // A page may hold the keyboard while the document still says it has the focus: ask the app's back then too.
  if (!d.hasFocus() || d.pageWithKeyboard() !== null) await d.focusApp()
  if (!d.focusRegion(id)) return
  if (d.isPage(id)) await d.focusPage(id)
}

/** A real click in the page of pane `paneId`: its group becomes the active one. */
export function followPagePointer(paneId: string): void {
  const tabs = useTabsStore()
  for (const [folder, layout] of Object.entries(tabs.layouts)) {
    const group = Object.values(layout.groups).find((g) => g.tabOrder.includes(paneId))
    if (!group) continue
    focusGroupOf(folder, group.id)
    return
  }
}
