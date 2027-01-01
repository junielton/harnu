/**
 * The row at the bottom of a box that holds an extra (canvas links S-2, `design.md` §6 "The row
 * of a box"). It is drawn as part of the box's cell, so the pane, the picture and both exports
 * draw one thing: the text button, then the box's links as chips (S-3), and at the right end the
 * planned model's words (S-5).
 *
 * What the button says and which way its chevron points belong to the pane showing the board, so
 * they are read while X6 draws: a board drawn off screen has no pane and is drawn folded. Which
 * chips have room, and how much of the words, is read at each draw too, from the box's size.
 */
import { Registry, type Graph } from '@antv/x6'
import {
  chipName,
  chipWidth,
  fitChips,
  linkLabel,
  rowFits,
  runRoom,
  runTitle,
  runWords,
  ROW_CHIP_GLYPH,
  ROW_CHIP_HEIGHT,
  ROW_CHIP_PADDING,
  ROW_HEIGHT,
  ROW_MORE_CHIP_WIDTH,
  ROW_PADDING,
  ROW_WORDS_END,
  ROW_TEXT_BUTTON_WIDTH,
  type BoxLink,
  type BoxRun,
  type LinkKind
} from '../../../../shared/canvas-box-extras'
import { measureWith } from './canvas-label'
import { LINK_CROSS, LINK_STATE_DOTS, type ShownState } from './canvas-link-state'
import type { LinkState } from '../../../../main/canvas-link-status'
import { cutToRoom, SUB_FONT_SIZE } from './canvas-text'

export const TEXT_BUTTON = 'data-canvas-text-button'
/** A link's chip; its value is the link's place among the box's shown links. */
export const LINK_CHIP = 'data-canvas-link-chip'
/** The "+n" chip. */
export const LINK_MORE = 'data-canvas-link-more'
/** The mark, a dot or a cross, that says how a chip's card or pull request is going. */
export const LINK_DOT = 'data-canvas-link-dot'
/** The planned model's words, at the right end of the row. */
export const RUN_WORDS = 'data-canvas-run'

/** The kinds' glyphs, as Lucide draws them on its 24 grid: square-kanban, git-pull-request,
 *  file-text and globe. */
const KIND_GLYPHS: Record<LinkKind, [string, Record<string, string>][]> = {
  card: [
    ['rect', { width: '18', height: '18', x: '3', y: '3', rx: '2' }],
    ['path', { d: 'M8 7v7M12 7v4M16 7v9' }]
  ],
  pr: [
    ['circle', { cx: '18', cy: '18', r: '3' }],
    ['circle', { cx: '6', cy: '6', r: '3' }],
    ['path', { d: 'M13 6h3a2 2 0 0 1 2 2v7M6 9v12' }]
  ],
  file: [
    [
      'path',
      {
        d: 'M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z'
      }
    ],
    ['path', { d: 'M14 2v5a1 1 0 0 0 1 1h5M10 9H8M16 13H8M16 17H8' }]
  ],
  url: [
    ['circle', { cx: '12', cy: '12', r: '10' }],
    ['path', { d: 'M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20' }]
  ]
}

/** The button is this high, in the middle of the row. */
const BUTTON_HEIGHT = 20
/** A chevron and three lines, the last shorter, in the button's own 30 × 24. */
const LINES = 'M14 6h10M14 12h10M14 18h6'
export const ROW_GLYPH_FOLDED = `M6 9l3 3-3 3${LINES}`
export const ROW_GLYPH_OPEN = `M4.5 10.5l3 3 3-3${LINES}`

export interface RowState {
  words: { open: string; fold: string; more: (hidden: number) => string }
  /** The box whose text is open. */
  open: string | null
}

const panes = new WeakMap<Graph, () => RowState>()

/** From here on `graph`'s buttons say, and point, what `read` answers. */
export function setRowState(graph: Graph, read: () => RowState): void {
  panes.set(graph, read)
}

type StatedLink = Pick<BoxLink, 'kind' | 'ref'>
type States = (link: StatedLink) => ShownState | null

const linkStates = new WeakMap<Graph, States>()

/** From here on `graph`'s chips show the states `read` answers (S-4): the pane's board only. */
export function setLinkStates(graph: Graph, read: States): void {
  linkStates.set(graph, read)
}

const isStated = (link: BoxLink): boolean => link.kind === 'card' || link.kind === 'pr'

/** Did this press land on a box's text button? */
export function onTextButton(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(`[${TEXT_BUTTON}]`) !== null
}

/** What the row's buttons are called, in the words of `t`. */
export function rowWords(t: (key: string, plural?: number) => string): RowState['words'] {
  return {
    open: t('diagramPane.text.open'),
    fold: t('diagramPane.text.fold'),
    more: (hidden) => t('diagramPane.links.more', hidden)
  }
}

/** What a press on a box's chips landed on: the place of a link among those shown, or "+n". */
export function chipUnder(target: EventTarget | null): number | 'more' | null {
  if (!(target instanceof Element)) return null
  if (target.closest(`[${LINK_MORE}]`)) return 'more'
  const chip = target.closest(`[${LINK_CHIP}]`)
  return chip ? Number(chip.getAttribute(LINK_CHIP)) : null
}

/** The chips of a box's row, measured. */
export interface RowChips {
  links: readonly BoxLink[]
  /** The width of each chip. */
  widths: number[]
  /** The box has the text button, which the chips stand after. */
  text: boolean
}

/** A width at the size of the row's names. */
function measureNames(font: string): (name: string) => number {
  // Where nothing is laid out, as in a unit test of the cells, the width is an estimate.
  return typeof document === 'undefined'
    ? (name) => name.length * SUB_FONT_SIZE * 0.62
    : measureWith(SUB_FONT_SIZE, font)
}

export function rowChips(links: readonly BoxLink[], text: boolean, font: string): RowChips {
  const measure = measureNames(font)
  return { links, widths: links.map((l) => chipWidth(measure(chipName(l)))), text }
}

/** The planned model of a box's row, with what its room depends on. */
export interface RowRun {
  words: string
  title: string
  /** The box has the text button, and links, which keep their place before the words. */
  text: boolean
  links: boolean
  font: string
}

export function rowRun(run: BoxRun | undefined, chips: RowChips, font: string): RowRun | null {
  if (!run) return null
  return {
    words: runWords(run),
    title: runTitle(run),
    text: chips.text,
    links: chips.links.length > 0,
    font
  }
}

/** The words as a box `width` wide shows them, and the width they take. */
function runDrawn(run: RowRun, width: number): { words: string; width: number } {
  const measure = measureNames(run.font)
  const words = cutToRoom(run.words, runRoom(width, run.text, run.links), measure)
  return { words, width: words ? measure(words) : 0 }
}

const chipsMarkup = (chips: RowChips): Record<string, unknown>[] =>
  chips.links.length === 0
    ? []
    : [
        ...chips.links.map((link, i) => ({
          tagName: 'g',
          selector: `linkChip${i}`,
          children: [
            { tagName: 'rect', selector: `linkHit${i}` },
            {
              tagName: 'g',
              selector: `linkGlyph${i}`,
              children: KIND_GLYPHS[link.kind].map(([tagName, attrs]) => ({
                tagName,
                attrs: { ...attrs }
              }))
            },
            { tagName: 'text', selector: `linkName${i}` },
            ...(isStated(link)
              ? [
                  {
                    tagName: 'g',
                    selector: `linkDot${i}`,
                    // The dot, or the cross over its fill: `harnuDot` shows the one of the state.
                    children: [{ tagName: 'circle' }, { tagName: 'path' }, { tagName: 'path' }]
                  }
                ]
              : [])
          ]
        })),
        {
          tagName: 'g',
          selector: 'linkMore',
          children: [
            { tagName: 'rect', selector: 'linkMoreHit' },
            { tagName: 'text', selector: 'linkMoreText' }
          ]
        }
      ]

/** Draws a state's mark into its three parts: 6px across, dot or cross. */
function drawMark(mark: Element, state: (typeof LINK_STATE_DOTS)[LinkState], ground: string): void {
  const [dot, under, cross] = mark.children
  const set = (el: Element, attrs: Record<string, string | number>): void => {
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value))
  }
  const line = { d: LINK_CROSS.path, fill: 'none', 'stroke-linecap': 'round' }
  const shown = (yes: boolean): string => (yes ? 'inline' : 'none')
  set(under, { ...line, stroke: ground, 'stroke-width': LINK_CROSS.ground })
  set(cross, { ...line, class: state.svg, 'stroke-width': LINK_CROSS.line })
  under.setAttribute('display', shown(!!state.cross))
  cross.setAttribute('display', shown(!!state.cross))
  // A full dot has a ring of the box's fill, an empty one its line.
  set(dot, {
    display: shown(!state.cross),
    class: state.cross ? '' : state.svg,
    r: state.empty ? 2.5 : 3.5,
    'stroke-width': 1
  })
  if (state.empty) {
    dot.setAttribute('fill', ground)
    dot.removeAttribute('stroke')
  } else {
    dot.setAttribute('stroke', ground)
    dot.removeAttribute('fill')
  }
}

/** What the chips are drawn with. */
export interface ChipInk {
  /** The chip's outline, the names' colour, the glyphs' colour, and the font. */
  outline: string
  name: string
  glyph: string
  font: string
  /** The box's own fill, which a dot stands on. */
  ground: unknown
}

function chipAttrs(
  chips: RowChips,
  run: RowRun | null,
  ink: ChipInk,
  opacity: { opacity?: unknown }
): Record<string, Record<string, unknown>> {
  if (chips.links.length === 0) return {}
  const attrs: Record<string, Record<string, unknown>> = {}
  const hit = (width: number): Record<string, unknown> => ({
    x: 0,
    y: 0,
    width,
    height: ROW_CHIP_HEIGHT,
    rx: 4,
    ry: 4,
    fill: 'transparent',
    stroke: ink.outline,
    strokeWidth: 1
  })
  const words = {
    y: ROW_CHIP_HEIGHT / 2,
    fill: ink.name,
    fontSize: SUB_FONT_SIZE,
    fontFamily: ink.font,
    textRendering: 'geometricPrecision',
    textVerticalAnchor: 'middle'
  }
  const button = { role: 'button', cursor: 'pointer', ...opacity }
  chips.links.forEach((link, i) => {
    const label = linkLabel(link)
    attrs[`linkChip${i}`] = {
      [LINK_CHIP]: i,
      ...button,
      title: label,
      'aria-label': label,
      harnuChip: {
        index: i,
        widths: chips.widths,
        text: chips.text,
        run,
        link: { kind: link.kind, ref: link.ref },
        label
      }
    }
    if (isStated(link)) {
      attrs[`linkDot${i}`] = {
        [LINK_DOT]: '',
        transform: `translate(${ROW_CHIP_PADDING + ROW_CHIP_GLYPH - 1}, ${(ROW_CHIP_HEIGHT + ROW_CHIP_GLYPH) / 2 - 1})`,
        harnuDot: { link: { kind: link.kind, ref: link.ref }, ground: ink.ground }
      }
    }
    attrs[`linkHit${i}`] = hit(chips.widths[i])
    attrs[`linkGlyph${i}`] = {
      transform: `translate(${ROW_CHIP_PADDING}, ${(ROW_CHIP_HEIGHT - ROW_CHIP_GLYPH) / 2}) scale(${ROW_CHIP_GLYPH / 24})`,
      fill: 'none',
      stroke: ink.glyph,
      strokeWidth: 2.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round'
    }
    attrs[`linkName${i}`] = {
      ...words,
      x: 2 * ROW_CHIP_PADDING + ROW_CHIP_GLYPH,
      textAnchor: 'start',
      text: chipName(link)
    }
  })
  const more = { widths: chips.widths, text: chips.text, run }
  attrs.linkMore = { [LINK_MORE]: '', ...button, harnuMore: more }
  attrs.linkMoreHit = hit(ROW_MORE_CHIP_WIDTH)
  // X6 centres a text by the lines it lays out itself; "+n" is written at each draw, so its
  // baseline is set by hand.
  const { textVerticalAnchor: _laidOut, ...written } = words
  attrs.linkMoreText = {
    ...written,
    dy: '0.3em',
    x: ROW_MORE_CHIP_WIDTH / 2,
    textAnchor: 'middle',
    harnuMoreText: more
  }
  return attrs
}

function runAttrs(
  run: RowRun,
  ink: ChipInk,
  opacity: { opacity?: unknown }
): Record<string, Record<string, unknown>> {
  return {
    run: {
      [RUN_WORDS]: '',
      title: run.title,
      'aria-label': run.title,
      harnuRow: true,
      ...opacity
    },
    runWords: {
      harnuRun: run,
      textAnchor: 'end',
      fill: ink.glyph,
      fontSize: SUB_FONT_SIZE,
      fontFamily: ink.font,
      textRendering: 'geometricPrecision',
      // Written at each draw, so its baseline is set by hand, like "+n".
      dy: '0.3em'
    }
  }
}

/** The row's own elements, under the box's body in its markup. */
export function rowMarkup(
  text: boolean,
  chips: RowChips,
  run: RowRun | null = null
): Record<string, unknown>[] {
  const button = {
    tagName: 'g',
    selector: 'textButton',
    children: [
      { tagName: 'rect', selector: 'textHit' },
      { tagName: 'path', selector: 'textGlyph' }
    ]
  }
  const words = {
    tagName: 'g',
    selector: 'run',
    children: [{ tagName: 'text', selector: 'runWords' }]
  }
  return [
    { tagName: 'rect', selector: 'rowLine' },
    ...(text ? [button] : []),
    ...chipsMarkup(chips),
    ...(run ? [words] : [])
  ]
}

export function rowAttrs(
  text: boolean,
  /** The box's outline colour. */
  line: unknown,
  chips: RowChips,
  ink: ChipInk,
  opacity: { opacity?: unknown },
  run: RowRun | null = null
): Record<string, Record<string, unknown>> {
  const { glyph } = ink
  return {
    ...chipAttrs(chips, run, ink, opacity),
    ...(run ? runAttrs(run, ink, opacity) : {}),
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
  // Which chips have room is the box's size's to say, at each draw.
  type Drawn = {
    elem: Element
    view: { graph: Graph; cell: { getSize: () => { width: number; height: number } } }
  }
  type Row = { widths: number[]; text: boolean; run: RowRun | null }
  const stateOf = (graph: Graph, link: StatedLink): ShownState | null =>
    linkStates.get(graph)?.(link) ?? null
  const fitted = (
    row: Row,
    options: Drawn
  ): { fit: ReturnType<typeof fitChips>; top: number | null } => {
    const { width, height } = options.view.cell.getSize()
    const reserved = row.run ? runDrawn(row.run, width).width : 0
    return {
      fit: fitChips(width, row.widths, row.text, reserved),
      top: rowFits(height) ? height - (ROW_HEIGHT + ROW_CHIP_HEIGHT) / 2 : null
    }
  }
  const place = (x: number | undefined, top: number | null): Record<string, unknown> =>
    x === undefined || top === null
      ? { display: 'none' }
      : { display: null, transform: `translate(${x}, ${top})` }
  registry.register(
    'harnuChip',
    {
      set(value: Row & { index: number; link: StatedLink; label: string }, options: Drawn) {
        const { fit, top } = fitted(value, options)
        const shown = stateOf(options.view.graph, value.link)
        const name = shown ? `${value.label} · ${shown.words}` : value.label
        // X6 writes a title as a child of the chip, once for each new value of `title`.
        const title = options.elem.querySelector(':scope > title')
        if (title) title.textContent = name
        return { ...place(fit.at[value.index], top), 'aria-label': name }
      }
    } as unknown as Registry.Attr.Definition,
    true
  )
  registry.register(
    'harnuMore',
    {
      set(value: Row, options: Drawn) {
        const { fit, top } = fitted(value, options)
        const name = fit.more ? panes.get(options.view.graph)?.().words.more(fit.more.hidden) : null
        return {
          ...place(fit.more?.at, top),
          ...(name ? { title: name, 'aria-label': name } : {})
        }
      }
    } as unknown as Registry.Attr.Definition,
    true
  )
  registry.register(
    'harnuMoreText',
    {
      set(value: Row, options: Drawn) {
        const { fit } = fitted(value, options)
        options.elem.textContent = fit.more ? `+${fit.more.hidden}` : ''
        return {}
      }
    } as unknown as Registry.Attr.Definition,
    true
  )
  registry.register(
    'harnuDot',
    {
      set(value: { link: StatedLink; ground: unknown }, options: Drawn) {
        // A board drawn off screen has no states: its chips have no dot.
        const shown = stateOf(options.view.graph, value.link)
        if (!shown) {
          options.elem.removeAttribute('data-state')
          return { display: 'none' }
        }
        drawMark(options.elem, LINK_STATE_DOTS[shown.state], String(value.ground))
        return { display: null, 'data-state': shown.state }
      }
    } as unknown as Registry.Attr.Definition,
    true
  )
  registry.register(
    'harnuRun',
    {
      set(value: RowRun, options: Drawn) {
        const { width, height } = options.view.cell.getSize()
        options.elem.textContent = runDrawn(value, width).words
        return { transform: `translate(${width - ROW_WORDS_END}, ${height - ROW_HEIGHT / 2})` }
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
