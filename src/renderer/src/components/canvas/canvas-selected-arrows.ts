import type { Graph, Markup } from '@antv/x6'

/**
 * The band of a selected arrow (design.md §6, "The selection"): an arrow selected with other
 * things has no box, so its view carries a class that `main.css` paints a band for. A class on
 * the view, like the Eraser's mark: not an edit, and in no file, picture or export.
 */

/** X6's own two paths, and the band before them so that it is drawn under the line. */
export const ARROW_MARKUP: Markup.JSONMarkup[] = [
  {
    tagName: 'path',
    selector: 'band',
    groupSelector: 'lines',
    className: 'canvas-select-band',
    attrs: { fill: 'none', stroke: 'none', pointerEvents: 'none' }
  },
  {
    tagName: 'path',
    selector: 'wrap',
    groupSelector: 'lines',
    attrs: { fill: 'none', cursor: 'pointer', stroke: 'transparent', strokeLinecap: 'round' }
  },
  {
    tagName: 'path',
    selector: 'line',
    groupSelector: 'lines',
    attrs: { fill: 'none', pointerEvents: 'none' }
  }
]

const SELECTED = 'canvas-selected-arrow'

/** Keep the class on the views of the selected arrows while two or more things are selected. */
export function installSelectedArrowBands(graph: Graph): void {
  let banded = new Set<string>()
  const mark = (id: string, on: boolean): void => {
    const cell = graph.getCellById(id)
    const view = cell ? graph.findViewByCell(cell) : null
    if (on) view?.addClass(SELECTED)
    else view?.removeClass(SELECTED)
  }
  graph.on('selection:changed', ({ selected }) => {
    const arrows = selected.length > 1 ? selected.filter((cell) => cell.isEdge()) : []
    const next = new Set(arrows.map((cell) => cell.id))
    for (const id of banded) if (!next.has(id)) mark(id, false)
    banded = next
    for (const id of next) mark(id, true)
  })
}
