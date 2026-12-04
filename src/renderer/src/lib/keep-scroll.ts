/**
 * Keep the scroll of the panes and views drawn as tabs (tabs shell S-11). A pane or view moves to another group as
 * the same DOM node (`TabPaneLayer.vue` teleports it), but a node the DOM moves, or hides and shows again, loses its
 * scroll: splitting a view's group reset the Roadmap board's sideways scroll and Review's scroll, and maximizing and
 * back left the board at 0.
 *
 * `note` keeps each scroll as the operator makes it, and `before` records every scrolled element of each root while
 * that root is on screen (Vue may move a group's body before the layer hears of the change); `after` puts the offsets back
 * on the elements that lost them. A root that is hidden at `before` keeps what was recorded while it was shown. A
 * terminal is left alone: xterm keeps its own scrollback.
 */

interface Mark {
  el: Element
  top: number
  left: number
}

/** Whether `el` is drawn: connected, and neither it nor an ancestor is hidden by `display: none`. */
function onScreen(el: Element): boolean {
  if (!el.isConnected) return false
  for (let n: Element | null = el; n; n = n.parentElement) {
    if ((n as HTMLElement).style?.display === 'none') return false
    if (n.hasAttribute('data-tab-pane-park')) return false
  }
  return true
}

/** The scrolled elements of `root`, itself included, outside any terminal. */
function marksOf(root: Element): Mark[] {
  const out: Mark[] = []
  const visit = (el: Element): void => {
    if (el.classList.contains('xterm')) return
    if (el.scrollTop !== 0 || el.scrollLeft !== 0) {
      out.push({ el, top: el.scrollTop, left: el.scrollLeft })
    }
    for (const child of el.children) visit(child)
  }
  visit(root)
  return out
}

export interface ScrollKeeper {
  /** Before a placement change: record the roots on screen. */
  before: (roots: ReadonlyMap<string, Element>) => void
  /** After it: give back what each root's elements lost, and forget the roots that went away. */
  after: (roots: ReadonlyMap<string, Element>) => void
  /**
   * A scroll the operator made (a capture-phase `scroll` listener): kept at once, so a move that lands before the next
   * `before` still finds it.
   */
  note: (el: Element) => void
  /** How many roots are remembered. */
  size: () => number
}

export function createScrollKeeper(): ScrollKeeper {
  const kept = new Map<string, Mark[]>()
  return {
    before(roots) {
      for (const [id, root] of roots) {
        if (onScreen(root)) kept.set(id, marksOf(root))
      }
    },
    after(roots) {
      for (const id of [...kept.keys()]) if (!roots.has(id)) kept.delete(id)
      for (const [id, root] of roots) {
        if (!onScreen(root)) continue
        for (const m of kept.get(id) ?? []) {
          if (!root.contains(m.el)) continue
          if (m.el.scrollTop !== m.top) m.el.scrollTop = m.top
          if (m.el.scrollLeft !== m.left) m.el.scrollLeft = m.left
        }
      }
    },
    note(el) {
      if (el.closest('.xterm') || !onScreen(el)) return
      const root = el.closest<HTMLElement>('[data-tab-pane][data-pane-id]')
      const id = root?.dataset.paneId
      if (!id) return
      const marks = (kept.get(id) ?? []).filter((m) => m.el !== el)
      if (el.scrollTop !== 0 || el.scrollLeft !== 0) {
        marks.push({ el, top: el.scrollTop, left: el.scrollLeft })
      }
      kept.set(id, marks)
    },
    size: () => kept.size
  }
}
