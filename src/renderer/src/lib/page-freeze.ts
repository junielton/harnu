/**
 * Browser pages as still pictures (spec §2.4, tabs shell S-11). A native page sits above the app, so while the
 * pointer drags (a splitter, a tab) or the layout moves, every page is shown as a picture instead. Three owners ask
 * for it, sometimes at once: a splitter drag, a layout motion and a tab drag. Main keeps one flag, so the holds are
 * counted here, one per owner: only the last release thaws the pages, and one owner ending never thaws the pages
 * under another. A new hold by an owner replaces the one it had, so a hold its owner lost track of never pins the
 * pages.
 */

export type PageFreezeOwner = 'splitter' | 'motion' | 'tab-drag'

const holders = new Map<PageFreezeOwner, symbol>()

/**
 * Hold the pages frozen for `owner`. Returns the release; calling it again, or after the owner held again, does
 * nothing. `settle` (a tab drop moved pages) asks main to keep each picture until its page's new place is reported,
 * so no page shows at its old place.
 */
export function holdPageFreeze(owner: PageFreezeOwner): (settle?: boolean) => void {
  const token = Symbol(owner)
  holders.set(owner, token)
  // Main treats a repeated freeze as no change.
  window.api?.browserDrag?.(true)
  return (settle = false) => {
    if (holders.get(owner) !== token) return
    holders.delete(owner)
    if (holders.size > 0) return
    if (settle) window.api?.browserDrag?.(false, true)
    else window.api?.browserDrag?.(false)
  }
}
