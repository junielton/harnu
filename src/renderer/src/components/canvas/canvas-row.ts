/**
 * The row at the bottom of a box that holds an extra (canvas links S-2, `design.md` §6 "The row
 * of a box"). It is drawn as part of the box's cell, so the pane, the picture and both exports
 * draw one thing. The places right of the text button (links, the planned model) draw nothing.
 *
 * What the button says and which way its chevron points belong to the pane showing the board, so
 * they are read while X6 draws: a board drawn off screen has no pane and is drawn folded.
 */
import { Registry, type Graph } from '@antv/x6'
import {
  rowFits,
  ROW_HEIGHT,
  ROW_PADDING,
  ROW_TEXT_BUTTON_WIDTH
} from '../../../../shared/canvas-box-extras'

export const TEXT_BUTTON = 'data-canvas-text-button'

/** The button is this high, in the middle of the row. */
const BUTTON_HEIGHT = 20
/** A chevron and three lines, the last shorter, in the button's own 30 × 24. */
const LINES = 'M14 6h10M14 12h10M14 18h6'
export const ROW_GLYPH_FOLDED = `M6 9l3 3-3 3${LINES}`
export const ROW_GLYPH_OPEN = `M4.5 10.5l3 3 3-3${LINES}`

export interface RowState {
  words: { open: string; fold: string }
  /** The box whose text is open. */
  open: string | null
}

const panes = new WeakMap<Graph, () => RowState>()

/** From here on `graph`'s buttons say, and point, what `read` answers. */
export function setRowState(graph: Graph, read: () => RowState): void {
  panes.set(graph, read)
}

/** Did this press land on a box's text button? */
export function onTextButton(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(`[${TEXT_BUTTON}]`) !== null
}

/** The row's own elements, under the box's body in its markup. */
export function rowMarkup(text: boolean): Record<string, unknown>[] {
  const button = {
    tagName: 'g',
    selector: 'textButton',
    children: [
      { tagName: 'rect', selector: 'textHit' },
      { tagName: 'path', selector: 'textGlyph' }
    ]
  }
  return [{ tagName: 'rect', selector: 'rowLine' }, ...(text ? [button] : [])]
}

export function rowAttrs(
  text: boolean,
  /** The box's outline colour. */
  line: unknown,
  glyph: string,
  opacity: { opacity?: unknown }
): Record<string, Record<string, unknown>> {
  return {
    rowLine: {
      refWidth: '100%',
      height: 1,
      refX: '0%',
      refY: '100%',
      refY2: -ROW_HEIGHT,
      fill: line,
      stroke: 'none',
      'data-canvas-row-line': '',
      harnuRow: true,
      ...opacity
    },
    ...(text
      ? {
          textButton: {
            refX: '0%',
            refX2: ROW_PADDING,
            refY: '100%',
            refY2: -ROW_HEIGHT,
            [TEXT_BUTTON]: '',
            role: 'button',
            cursor: 'pointer',
            harnuRowButton: true,
            harnuRow: true,
            ...opacity
          },
          textHit: {
            x: 0,
            y: (ROW_HEIGHT - BUTTON_HEIGHT) / 2,
            width: ROW_TEXT_BUTTON_WIDTH,
            height: BUTTON_HEIGHT,
            rx: 4,
            ry: 4,
            fill: 'transparent',
            stroke: 'none'
          },
          textGlyph: {
            harnuRowGlyph: true,
            fill: 'none',
            stroke: glyph,
            strokeWidth: 1.5,
            strokeLinecap: 'round',
            strokeLinejoin: 'round'
          }
        }
      : {})
  }
}

let registered = false

/** Register once; X6's attribute registry is shared by every graph. */
export function registerCanvasRowAttrs(): void {
  if (registered) return
  registered = true
  const registry = Registry.Attr.registry
  const attr = (set: (state: RowState | undefined, open: boolean) => unknown): unknown => ({
    set(_value: unknown, options: { view: { graph: Graph; cell: { id: string } } }) {
      const state = panes.get(options.view.graph)?.()
      return set(state, state?.open === options.view.cell.id)
    }
  })
  // Read at each draw, so that a box resized by hand loses and gains its row.
  registry.register(
    'harnuRow',
    {
      set(_value: unknown, options: { view: { cell: { getSize: () => { height: number } } } }) {
        return { display: rowFits(options.view.cell.getSize().height) ? null : 'none' }
      }
    } as unknown as Registry.Attr.Definition,
    true
  )
  registry.register(
    'harnuRowButton',
    attr((state, open) => {
      if (!state) return {}
      const name = open ? state.words.fold : state.words.open
      return { title: name, 'aria-label': name }
    }) as Registry.Attr.Definition,
    true
  )
  registry.register(
    'harnuRowGlyph',
    attr((_state, open) => ({
      d: open ? ROW_GLYPH_OPEN : ROW_GLYPH_FOLDED
    })) as Registry.Attr.Definition,
    true
  )
}
