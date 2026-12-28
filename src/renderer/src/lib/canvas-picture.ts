/**
 * The picture of a board (canvas map S-4): built off screen with the pane's own code, judged by
 * `canvas-problems.ts`, and painted to a PNG. It opens no pane, takes no focus, shows nothing
 * outside the canvas and writes no file.
 */

import type { Graph } from '@antv/x6'
import type { CanvasDocument } from '../../../main/canvas-core'
import { createCanvasGraph, renderCanvasDocument } from '../components/canvas/canvas-graph'
import { resolveImages } from '../components/canvas/canvas-images'
import { drawnAsShown, measureBoard } from '../components/canvas/canvas-measure'
import {
  boardProblems,
  cellsShownFor,
  exportFrame,
  nodesOf,
  pictureFrame,
  problemsForIds,
  type BoardGeometry,
  type CanvasProblem,
  type PictureFrame
} from '../components/canvas/canvas-problems'
import type { Point, RouteBox } from '../components/canvas/canvas-route'
import { readCanvasPalette } from '../components/canvas/canvas-theme'
import { xmlSafe } from '../components/canvas/canvas-xml'

export interface BoardPictureRequest {
  doc: CanvasDocument
  /** The board's folder, where its images are read from. */
  dir: string
  /** Zoom on these nodes; an arrow's id stands for its two ends. */
  ids?: string[]
  /**
   * An exported image instead of a session's picture: 2 pixels per board unit (less only past
   * 8192 a side), only the cells `ids` names, and no problems judged.
   */
  size?: 'export'
}

export type BoardPicture =
  | {
      ok: true
      /** The PNG, base64 with no prefix. */
      data: string
      width: number
      height: number
      scale: number
      problems: CanvasProblem[]
      /** As drawn: for the check that the picture and the pane agree. */
      lines: Record<string, string[]>
      routes: Record<string, Point[]>
    }
  | { ok: false; code: 'PICTURE_FAILED'; error: string }

/** What the copied SVG elements keep of their computed styles. */
const PAINT = [
  'display',
  'visibility',
  'opacity',
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-linecap',
  'stroke-linejoin',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'font-variant',
  'font-feature-settings',
  'letter-spacing',
  'text-anchor',
  'dominant-baseline',
  'text-rendering',
  'white-space'
]
/** And what the HTML inside a card keeps, which is laid out as well as painted. */
const BOX = [
  ...PAINT,
  'box-sizing',
  'position',
  'width',
  'height',
  'min-width',
  'min-height',
  'max-width',
  'max-height',
  'flex',
  'flex-direction',
  'align-items',
  'justify-content',
  'gap',
  'padding',
  'margin',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-radius',
  'background-color',
  'color',
  'line-height',
  'overflow',
  'text-overflow',
  'overflow-wrap',
  'word-break',
  'text-align'
]

const SVG_NS = 'http://www.w3.org/2000/svg'

/** Lets the window do its own work between two steps; unlike a timer, not slowed when hidden. */
const breathe = (): Promise<void> =>
  new Promise((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {
      channel.port1.close()
      resolve()
    }
    channel.port2.postMessage(null)
  })

/** The graph's SVG with its styles written on it, cut to `frame`, as a PNG. */
async function paint(graph: Graph, frame: PictureFrame, background: string): Promise<string> {
  const svg = graph.container.querySelector('svg.x6-graph-svg') as SVGSVGElement
  const copy = svg.cloneNode(true) as SVGSVGElement
  const from = svg.querySelectorAll('*')
  const to = copy.querySelectorAll('*')
  from.forEach((el, i) => {
    const style = getComputedStyle(el)
    let css = ''
    for (const property of el.namespaceURI === SVG_NS ? PAINT : BOX) {
      const value = style.getPropertyValue(property)
      if (value) css += `${property}:${value};`
    }
    to[i].setAttribute('style', css)
  })
  const { width, height } = frame.pixels
  copy.setAttribute('width', String(width))
  copy.setAttribute('height', String(height))
  copy.setAttribute('viewBox', `${frame.x} ${frame.y} ${frame.width} ${frame.height}`)
  // Fill every pixel: the sides are rounded to whole ones, so the two ratios differ by a hair.
  copy.setAttribute('preserveAspectRatio', 'none')
  const back = document.createElementNS(SVG_NS, 'rect')
  for (const key of ['x', 'y', 'width', 'height'] as const)
    back.setAttribute(key, String(frame[key]))
  back.setAttribute('fill', background)
  copy.insertBefore(back, copy.firstChild)

  const image = new Image()
  // A `data:` URL: the CSP allows it, and it does not taint the canvas it is painted on.
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xmlSafe(new XMLSerializer().serializeToString(copy)))}`
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.getContext('2d')!.drawImage(image, 0, 0, width, height)
  return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '')
}

/** What a picture covers: everything, or the cells in `wanted` and their texts. */
function areaOf(geometry: BoardGeometry, wanted: ReadonlySet<string> | null): RouteBox {
  const boxes: RouteBox[] = [
    ...geometry.nodes.filter((n) => !wanted || wanted.has(n.id)).map((n) => n.box),
    ...geometry.texts.filter((t) => !wanted || wanted.has(t.owner)).map((t) => t.box),
    ...geometry.arrows
      .filter((a) => !wanted || wanted.has(a.id))
      .flatMap((a) => a.points.map((p) => ({ ...p, width: 0, height: 0 })))
  ]
  const x = Math.min(...boxes.map((b) => b.x))
  const y = Math.min(...boxes.map((b) => b.y))
  return {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - y
  }
}

export async function drawBoardPicture(request: BoardPictureRequest): Promise<BoardPicture> {
  const { doc, dir, ids, size } = request
  const exported = size === 'export'
  const host = document.createElement('div')
  // Off screen and not hidden: a hidden element would be copied into the picture as hidden.
  host.style.cssText =
    'position:fixed;left:-30000px;top:0;width:800px;height:600px;overflow:hidden;pointer-events:none'
  host.setAttribute('aria-hidden', 'true')
  const container = document.createElement('div')
  host.appendChild(container)
  let graph: Graph | null = null
  try {
    const images = await resolveImages(doc, dir)
    const palette = readCanvasPalette()
    document.body.appendChild(host)
    graph = createCanvasGraph({ container, palette, width: 800, height: 600, drawNow: true })
    renderCanvasDocument(graph, doc, palette, images)
    await document.fonts.ready
    await breathe()

    const geometry = measureBoard(graph, doc)
    // A session's picture zooms on `ids` and keeps what stands around them; an export of `ids`
    // draws those cells only. Both route the arrows over the whole board.
    const shown = ids ? (exported ? cellsShownFor(geometry, ids) : nodesOf(geometry, ids)) : null
    const frame = (exported ? exportFrame : pictureFrame)(areaOf(geometry, shown))
    let problems: CanvasProblem[] = []
    if (!exported) {
      const all = boardProblems(geometry)
      problems = ids ? problemsForIds(all, geometry, ids) : all
      if (!ids && frame.scale < 1) problems.push({ kind: 'small-text', ids: [] })
    }
    const drawn = drawnAsShown(graph)
    if (exported && shown) {
      for (const cell of graph.getCells()) {
        if (shown.has(cell.id)) continue
        const view = graph.findViewByCell(cell)?.container as SVGElement | undefined
        if (view) view.style.display = 'none'
      }
    }
    await breathe()

    return {
      ok: true,
      data: await paint(graph, frame, palette.bg),
      ...frame.pixels,
      scale: frame.scale,
      problems,
      ...drawn
    }
  } catch (err) {
    return {
      ok: false,
      code: 'PICTURE_FAILED',
      error: err instanceof Error ? err.message : String(err)
    }
  } finally {
    graph?.dispose()
    host.remove()
  }
}
