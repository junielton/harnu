import {
  hasBoxRow,
  shownRun,
  type BoxRun,
  shownLinks,
  shownParts,
  type BoxLink
} from '../../../../shared/canvas-box-extras'
import { rowAttrs, rowChips, rowMarkup, rowRun } from './canvas-row'
import type { CanvasDocument, CanvasEdge, CanvasNode } from '../../../../main/canvas-core'
import type { CanvasPalette } from './canvas-theme'
import { readCanvasPath } from '../../../../main/canvas-path'
import { renderStackZ } from './canvas-layers'
import {
  DASH_BY_STROKE,
  FLOW_DASH,
  edgeLineAttrs,
  edgeToneStroke,
  readCanvasStyle,
  toneColors,
  EDGE_STYLE_KIND,
  type CanvasStyle
} from './canvas-style'
import {
  areaEdgeRef,
  FRAME_NAME_SIZE,
  FRAME_NAME_X,
  FRAME_NAME_Y,
  ICON_SIZE,
  LABEL_LINE_HEIGHT,
  SUB_FONT_SIZE,
  PILL_FONT_SIZE,
  type BoxAlign,
  type BoxPart,
  type WrapKind
} from './canvas-text'
import { CANVAS_ICON_PATHS } from './canvas-icons'
import {
  LEGACY_MOCKUP_CARD_SHAPE,
  MOCKUP_CARD_DEFAULT_SIZE,
  MOCKUP_CARD_SHAPE
} from './shapes/mockup-card'

/**
 * PURE document → X6 cell mapping (T218 U2). No DOM, no Vue, no X6 import —
 * it emits the plain-object cell specs `graph.fromJSON()` accepts, which is
 * exactly what makes the render path unit-testable without a graph.
 *
 * The direction is deliberately ONE-WAY in this unit. U2 is read-only, so the
 * canvas FILE is the authority (spec §4) and X6 is a viewer: every render
 * rebuilds the cells from the document, and nothing ever reads back out of the
 * graph. U3 adds the return path, and that is where §4.5's write half starts to
 * matter for real.
 *
 * **Why the document types are imported TYPE-ONLY** (and `canvasLabelAttrs` is
 * mirrored below rather than imported): `canvas-core.ts` is pure in the sense
 * ADR-0001 means — no fs, no electron — but it imports `MAX_MARKDOWN_BYTES`
 * from `markdown-core.ts`, which imports `node:path`. A type-only import is
 * erased at compile time and costs nothing; a VALUE import would drag a node
 * builtin into the sandboxed renderer bundle. Recorded as a finding for U1: if
 * `canvas-core.ts` inlined that one constant it would become value-importable
 * from the renderer exactly as spec §5.2 assumes, and this mirror could go.
 */

/**
 * The write half of §4.5, mirrored from `canvasLabelAttrs` in `canvas-core.ts`
 * (see the note above for why it is mirrored and not imported). The normalized
 * label is authoritative and BOTH X6 attribute paths are set from it, so a
 * round-trip through the pane can never resurrect a stale name: in X6 a label
 * given at creation lands on `attrs.text.text` while a later rename writes
 * `attrs.label.text` and leaves the original stale (spike trap 3).
 */
function labelAttrsFor(label: string): { text: { text: string }; label: { text: string } } {
  return { text: { text: label }, label: { text: label } }
}

/** Fallbacks for a node that omits its size (§4.3 makes width/height optional). */
export const DEFAULT_NODE_SIZE = { width: 132, height: 52 } as const
/** A bare `text` node needs height for its label but no frame around it. */
export const DEFAULT_TEXT_SIZE = { width: 160, height: 24 } as const
/** An `image` node is a picture, so its fallback is a picture's footprint —
 *  not the box's, which would letterbox every un-sized asset. */
export const DEFAULT_IMAGE_SIZE = { width: 240, height: 160 } as const
/** An `ellipse` is a wider-than-tall oval; a `diamond` needs more height than a
 *  box so its label clears the slanted edges (T536 U2). */
export const DEFAULT_ELLIPSE_SIZE = { width: 132, height: 64 } as const
export const DEFAULT_DIAMOND_SIZE = { width: 132, height: 80 } as const
/** A frame's size only until it has a node: `draw_canvas` computes it from its nodes. */
export const DEFAULT_FRAME_SIZE = { width: 200, height: 120 } as const

/** The document shape of a frame (canvas map S-2) and the X6 shape it is drawn with. */
export const FRAME_SHAPE = 'frame'
/**
 * The option a write carries when it is DERIVED state, not an edit (T536 U3): colours and
 * sizes computed from a cell's `data`, and the routes of arrows. It never enters the undo
 * history ({@link createCanvasGraph} in `canvas-graph.ts`) and never dirties a board.
 */
export const CANVAS_DERIVED_CHANGE = 'harnuDerived'
export const FRAME_CELL_SHAPE = 'harnu-frame'
/**
 * The X6 shape of a box, plain or not: one shape, so a box can change kind by hand with its id,
 * its arrows and its selection. Its own, not `rect`: the `rect` class styles every `<rect>` of
 * a cell white, which would put a white square under an icon.
 */
export const BOX_CELL_SHAPE = 'harnu-box'
/** A plain box's parts: the `rect` shape's own. A box with an icon or a subtitle has others. */
export const PLAIN_BOX_MARKUP = [
  { tagName: 'rect', selector: 'body' },
  { tagName: 'text', selector: 'label' }
]
/** What the `rect` class would give a box: a body as big as the cell, and a centred name. */
const CENTRED = { refX: 0.5, refY: 0.5, textAnchor: 'middle', textVerticalAnchor: 'middle' }
export const PLAIN_BOX_ATTRS = {
  body: { refWidth: '100%', refHeight: '100%' },
  text: CENTRED,
  label: CENTRED
}
/** Under every arrow (z 0) and node (z 1 and up). */
export const FRAME_Z = -1
/** Width of the invisible stroke that makes a frame's outline easy to hit. */
const FRAME_HIT_WIDTH = 12
const FRAME_RADIUS = 14

/**
 * Per-shape size fallbacks, keyed by DOCUMENT shape. Anything absent from this
 * map falls back to {@link DEFAULT_NODE_SIZE}.
 *
 * Every entry MIRRORS the corresponding `defaultSize` in the manifest
 * (`src/main/mcp/canvas-shapes.ts`), which lives in main because the MCP verb
 * needs a value import of it at runtime. The manifest is what the verb writes
 * when a caller omits `width`/`height`; this map is what the PANE draws when a
 * hand-written document omits them. They must agree or the same board renders
 * at two different sizes depending on who wrote it — pinned by the drift test
 * in `tests/mcp-canvas-ops.test.ts`, which walks the whole catalog rather than
 * naming shapes one at a time.
 */
export const DEFAULT_SIZE_BY_SHAPE: Readonly<
  Record<string, { readonly width: number; readonly height: number }>
> = {
  box: DEFAULT_NODE_SIZE,
  text: DEFAULT_TEXT_SIZE,
  image: DEFAULT_IMAGE_SIZE,
  ellipse: DEFAULT_ELLIPSE_SIZE,
  diamond: DEFAULT_DIAMOND_SIZE,
  [FRAME_SHAPE]: DEFAULT_FRAME_SIZE,
  [MOCKUP_CARD_SHAPE]: MOCKUP_CARD_DEFAULT_SIZE,
  [LEGACY_MOCKUP_CARD_SHAPE]: MOCKUP_CARD_DEFAULT_SIZE
}

/** The §5.1 kinds this unit draws. Anything else falls back to a box (below). */
const BUILTIN_KINDS = new Set(['box', 'text', 'image', 'ellipse', 'diamond', FRAME_SHAPE])

/**
 * The registered HTML components this build knows (§5.2, T218 U7) — the shape
 * names `canvas-graph.ts` passes to `Shape.HTML.register` at graph
 * construction, and therefore the only `harnu/<name>` (or legacy `capy/<name>`) values it is SAFE to emit
 * as an X6 `shape`.
 *
 * The two lists must not drift, and the direction of the dependency is what
 * keeps them from drifting: this set is built from the same
 * {@link MOCKUP_CARD_SHAPE} constant the registration reads. Emitting a name X6
 * does not know is not a cosmetic mistake — `graph.addNode({ shape })` THROWS
 * on an unregistered shape, which would take the whole pane down rather than
 * drawing one node wrong.
 */
const REGISTERED_HTML_SHAPES = new Set<string>([MOCKUP_CARD_SHAPE, LEGACY_MOCKUP_CARD_SHAPE])

/**
 * The four connection ports every framed node carries (T218 U3). Their ids are
 * FIXED (`top`/`right`/`bottom`/`left`) rather than generated, so a re-render
 * rebuilds the same ports and an edge the operator drew from one of them is not
 * orphaned by the next `fromJSON`.
 *
 * They are born `visibility: hidden` and revealed on node hover by the pane —
 * a board covered in permanent dots reads as a wiring diagram rather than a
 * whiteboard. Hidden is a *style*, not a removal: the magnet is still there, so
 * X6's connecting hit-test still finds it under the pointer.
 *
 * A `text` node deliberately has NO ports (see {@link toX6Node}): it is an
 * annotation with no frame, and hanging connectors off a bare label makes the
 * board read as if the note were a box.
 */
export const CANVAS_PORT_IDS = ['top', 'right', 'bottom', 'left'] as const
export type CanvasPortId = (typeof CANVAS_PORT_IDS)[number]

/** Radius of a port dot, in world units. */
export const CANVAS_PORT_RADIUS = 4

function portsFor(palette: CanvasPalette): X6CellSpec {
  const attrs = {
    circle: {
      r: CANVAS_PORT_RADIUS,
      magnet: true,
      stroke: palette.accent,
      strokeWidth: 1,
      fill: palette.bg,
      style: { visibility: 'hidden' }
    }
  }
  return {
    groups: Object.fromEntries(CANVAS_PORT_IDS.map((id) => [id, { position: id, attrs }] as const)),
    items: CANVAS_PORT_IDS.map((id) => ({ id, group: id }))
  }
}

/**
 * The X6 cell spec `fromJSON` consumes. Deliberately a loose plain-JSON shape
 * rather than X6's own `Node.Metadata`: this module must stay importable
 * without pulling the graph library into a pure test, and every field here is
 * plain JSON by construction (§4.3 / §5.2 — a non-plain prop is what makes
 * `toJSON()` throw).
 */
export type X6CellSpec = Record<string, unknown>

/**
 * Resolved image sources, keyed by the node's `props.src` exactly as written in
 * the document. The pane fills this by reading each relative path through the
 * SAME confined reader the Markdown pane's image fast-path uses, which returns
 * a `data:` URL — the CSP allows `img-src data:` and would block `file://`.
 * A `src` missing from the map renders as a labelled placeholder rather than a
 * broken image, which is the honest state for an asset that could not be read.
 */
export type ResolvedImages = Readonly<Record<string, string>>

function sizeFor(node: CanvasNode): { width: number; height: number } {
  const base = DEFAULT_SIZE_BY_SHAPE[node.shape] ?? DEFAULT_NODE_SIZE
  return {
    width: typeof node.width === 'number' ? node.width : base.width,
    height: typeof node.height === 'number' ? node.height : base.height
  }
}

/** `style.strokeWidth` → px (`regular` is today's 1.5). */
const WIDTH_BY_STROKE_WIDTH: Readonly<Record<string, number>> = { thin: 1, regular: 1.5, bold: 2.5 }
/** `style.fontSize` → px: Caption, today's canvas 12, Subtitle, Title (`design.md` §3). */
export const FONT_PX: Readonly<Record<string, number>> = { s: 11, m: 12, l: 15, xl: 20 }
/** Corner radius of a rounded box, and so of `corners: "round"` (`--radius`). */
export const BOX_RADIUS = 7
/** How far `align: left | right` sits from a `text` node's edge, in world units. A shape
 *  with a wrapped label aligns to its text area instead ({@link areaEdgeRef}). */
const ALIGN_INSET = 8

/** The text area a shape's label wraps in, or `undefined` for a kind that does not wrap.
 *  An unknown kind draws as a box, so it wraps as one. */
function wrapKindFor(shape: string): WrapKind | undefined {
  if (shape === 'text' || shape === 'image' || shape === FRAME_SHAPE) return undefined
  if (REGISTERED_HTML_SHAPES.has(shape)) return undefined
  return shape === 'ellipse' || shape === 'diamond' ? shape : 'box'
}

/**
 * A node's {@link CanvasStyle} as X6 attributes — the ONE place a style value
 * becomes a number, a dasharray or a colour. `body` and `label` hold only what the
 * style actually sets, so a node with no style spreads two empty objects and its
 * cell is exactly what it was before styles existed. `label` is applied to BOTH
 * `text` and `label` attribute paths by the caller (§4.5, spike trap 3).
 *
 * `kind` decides what a tone means: a bare `text` node has no frame, so its tone
 * is the label colour alone. Which keys a kind may carry is already settled by
 * {@link readCanvasStyle}, so nothing here re-checks it.
 */
function styledAttrs(
  style: CanvasStyle,
  kind: string,
  palette: CanvasPalette
): { body: Record<string, unknown>; label: Record<string, unknown> } {
  const body: Record<string, unknown> = {}
  const label: Record<string, unknown> = {}
  if (style.tone !== undefined) {
    const colors = toneColors(style.tone, kind, palette)
    label.fill = colors.label
    if (kind !== 'text') {
      body.stroke = colors.stroke
      body.fill = colors.fill
    }
  }
  if (typeof style.stroke === 'string' && style.stroke in DASH_BY_STROKE) {
    body.strokeDasharray = DASH_BY_STROKE[style.stroke]
  }
  // The moving dashes win over `stroke`, as on an arrow; colour and thickness stay the shape's.
  if (style.motion === 'flow') body.strokeDasharray = FLOW_DASH
  if (typeof style.strokeWidth === 'string') {
    body.strokeWidth = WIDTH_BY_STROKE_WIDTH[style.strokeWidth]
  }
  if (style.corners !== undefined) {
    const radius = style.corners === 'sharp' ? 0 : BOX_RADIUS
    body.rx = radius
    body.ry = radius
  }
  if (typeof style.fontSize === 'string') label.fontSize = FONT_PX[style.fontSize]
  if (style.align === 'left' || style.align === 'right') {
    const area = wrapKindFor(kind)
    const inset =
      style.align === 'left'
        ? { refX: '0%', refX2: ALIGN_INSET }
        : { refX: '100%', refX2: -ALIGN_INSET }
    Object.assign(label, {
      textAnchor: style.align === 'left' ? 'start' : 'end',
      ...(area ? areaEdgeRef(area, style.align) : inset)
    })
  }
  if (typeof style.opacity === 'number' && style.opacity !== 100) {
    body.opacity = style.opacity / 100
    label.opacity = style.opacity / 100
  }
  return { body, label }
}

interface BoxHolds {
  subtitle: string
  icon: string | null
  /** The box has a row at its bottom, and the row has the text button. */
  row: boolean
  text: boolean
  /** The links that are drawn, as chips in the row. */
  links: BoxLink[]
  /** The planned model, as words at the right end of the row. */
  run?: BoxRun
}

/** What a box holds beside its name, as far as this build can draw it. */
function boxContent(node: CanvasNode): BoxHolds {
  // An unknown shape reads as a plain box: it does not get a box's own props.
  if (node.shape !== 'box') {
    return { subtitle: '', icon: null, row: false, text: false, links: [] }
  }
  const { subtitle, icon } = node.props ?? {}
  return {
    subtitle: typeof subtitle === 'string' ? subtitle : '',
    icon: typeof icon === 'string' && Object.hasOwn(CANVAS_ICON_PATHS, icon) ? icon : null,
    row: hasBoxRow(node.props),
    text: shownParts(node.props?.text).length > 0,
    links: shownLinks(node.props?.links),
    run: shownRun(node.props?.run)
  }
}

/**
 * A box with an icon, a subtitle or a row: its own markup, with the name, the subtitle and the
 * icon as three parts that `canvas-label.ts` lays out from the box's size, above the row. The
 * name keeps the `text` selector, so a rename and the read-back are the same as for a plain box.
 */
function contentBox(
  node: CanvasNode,
  content: BoxHolds,
  label: string,
  body: Record<string, unknown>,
  styled: Record<string, unknown>,
  palette: CanvasPalette
): X6CellSpec {
  const { subtitle, icon, row, text, links } = content
  const chips = rowChips(links, text, palette.fontSans)
  const run = rowRun(content.run, chips, palette.fontSans)
  const style = readCanvasStyle(node.props, node.shape)
  const align = style.align as BoxAlign | undefined
  const part = (name: BoxPart['part']): BoxPart => ({
    part: name,
    icon: icon !== null,
    subtitle,
    ...(align ? { align } : {}),
    ...(row ? { row } : {})
  })
  // Where the text hangs is the layout's call, so the plain box's align attributes go.
  const { textAnchor: _a, ref: _b, refX: _c, refX2: _d, ...textStyle } = styled
  const line = {
    fontFamily: palette.fontSans,
    lineHeight: `${LABEL_LINE_HEIGHT}em`,
    textRendering: 'geometricPrecision',
    textVerticalAnchor: 'middle'
  }
  const opacity = textStyle.opacity === undefined ? {} : { opacity: textStyle.opacity }
  const iconMarkup = icon
    ? [
        {
          tagName: 'g',
          selector: 'icon',
          children: [
            {
              tagName: 'rect',
              attrs: {
                width: ICON_SIZE,
                height: ICON_SIZE,
                fill: 'none',
                stroke: 'none',
                'data-canvas-icon-frame': ''
              }
            },
            ...CANVAS_ICON_PATHS[icon].map(([tagName, attrs]) => ({ tagName, attrs: { ...attrs } }))
          ]
        }
      ]
    : []
  return {
    shape: BOX_CELL_SHAPE,
    markup: [
      { tagName: 'rect', selector: 'body' },
      ...(row ? rowMarkup(text, chips, run) : []),
      ...iconMarkup,
      { tagName: 'text', selector: 'text' },
      ...(subtitle ? [{ tagName: 'text', selector: 'sub' }] : [])
    ],
    attrs: {
      body: {
        refWidth: '100%',
        refHeight: '100%',
        rx: BOX_RADIUS,
        ry: BOX_RADIUS,
        ...body
      },
      ...(row
        ? rowAttrs(
            text,
            body.stroke,
            chips,
            {
              outline: palette.border2,
              name: palette.text2,
              glyph: palette.text3,
              font: palette.fontSans,
              ground: body.fill ?? palette.surface
            },
            opacity,
            run
          )
        : {}),
      text: {
        text: label,
        fill: palette.text,
        fontSize: 12,
        // A plain box's name stays at the normal weight, also above a row.
        ...(icon || subtitle ? { fontWeight: 600 } : {}),
        harnuWrap: 'content',
        harnuBox: part('name'),
        ...line,
        ...textStyle,
        // The shape centres a plain box's name; here the layout places it.
        refX: null,
        refY: null
      },
      // Not drawn: the second path a rename writes and a reader may pick (§4.5).
      label: { text: label },
      ...(subtitle
        ? {
            sub: {
              text: subtitle,
              fill: palette.text3,
              fontSize: SUB_FONT_SIZE,
              harnuWrap: 'sub',
              harnuBox: part('sub'),
              ...line,
              ...opacity
            }
          }
        : {}),
      ...(icon
        ? {
            icon: {
              harnuBox: part('icon'),
              fill: 'none',
              // With no tone or `muted` the outline is a border token, too faint for a glyph.
              stroke:
                style.tone === 'muted'
                  ? palette.text3
                  : !style.tone || style.tone === 'default'
                    ? palette.text2
                    : body.stroke,
              strokeWidth: 2,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
              'data-canvas-icon': icon,
              ...opacity
            }
          }
        : {})
    }
  }
}

/**
 * A frame (canvas map S-2): a dashed outline with its name at the top. Only the outline and
 * the name take the pointer, so a press inside goes to whatever is under it. The outline is
 * drawn once to be seen and once, invisible and wide, to be hit.
 */
function frameCell(
  node: CanvasNode,
  label: string,
  palette: CanvasPalette
): { shape: string; attrs: Record<string, unknown> } {
  const style = readCanvasStyle(node.props, node.shape)
  const tone = style.tone === undefined ? null : toneColors(style.tone, FRAME_SHAPE, palette)
  const stroke = tone?.stroke ?? palette.border2
  const fill = tone?.fill ?? palette.surface
  const outline = { refWidth: '100%', refHeight: '100%', rx: FRAME_RADIUS, ry: FRAME_RADIUS }
  return {
    shape: FRAME_CELL_SHAPE,
    attrs: {
      body: {
        ...outline,
        fill,
        fillOpacity: 0.4,
        stroke,
        strokeWidth: 1.5,
        strokeDasharray: '6 5',
        pointerEvents: 'none'
      },
      hit: {
        ...outline,
        fill: 'none',
        stroke: 'transparent',
        strokeWidth: FRAME_HIT_WIDTH,
        pointerEvents: 'stroke'
      },
      text: {
        text: label,
        fill: tone?.label ?? palette.text2,
        fontSize: FRAME_NAME_SIZE,
        fontWeight: 600,
        fontFamily: palette.fontSans,
        harnuWrap: 'frame',
        textRendering: 'geometricPrecision',
        textAnchor: 'start',
        textVerticalAnchor: 'middle',
        refX: 0,
        refX2: FRAME_NAME_X,
        refY: 0,
        refY2: FRAME_NAME_Y,
        pointerEvents: 'bounding-box',
        'data-canvas-frame-name': ''
      },
      label: { text: label }
    }
  }
}

/**
 * Node → cell. The label is written through {@link labelAttrsFor}, so BOTH
 * X6 attribute paths carry the normalized value (§4.5, spike trap 3). Setting
 * only one is how the stale-label bug is born: a reader that picks the other
 * path reports the name the node had before it was renamed.
 */
export function toX6Node(
  node: CanvasNode,
  palette: CanvasPalette,
  images: ResolvedImages = {}
): X6CellSpec {
  const { width, height } = sizeFor(node)
  const label = node.label ?? ''
  const labelAttrs = labelAttrsFor(label)
  // Only what this kind takes and this build knows; `{}` for the mockup card and
  // for an unknown kind, which therefore render exactly as before styles existed.
  const styled = styledAttrs(readCanvasStyle(node.props, node.shape), node.shape, palette)

  const common: X6CellSpec = {
    id: node.id,
    x: node.x,
    y: node.y,
    width,
    height,
    ...(node.shape === FRAME_SHAPE
      ? { zIndex: FRAME_Z }
      : typeof node.zIndex === 'number'
        ? { zIndex: node.zIndex }
        : {}),
    // Connection ports (U3) — on everything with a frame, never on a bare
    // `text` annotation. See {@link CANVAS_PORT_IDS}.
    ...(node.shape === 'text' || node.shape === FRAME_SHAPE ? {} : { ports: portsFor(palette) }),
    // The origin stamp (§4.4) rides along in `data` so it survives into the
    // graph and back out again in U3 — it is creation provenance, and losing it
    // on a round-trip through the pane would erase the "what did the human
    // contribute" answer the field exists to give.
    //
    // `kind` rides along for the same reason: almost every document shape is
    // drawn as an X6 `rect` (and `diamond` as a generic `polygon`), so the graph
    // alone cannot say whether a cell was a `text` annotation, a `box`, or a
    // `harnu/<name>` this build does not know. Without it, U3's read-back would
    // flatten every annotation into a box on the first Save — a silent, permanent
    // edit nobody asked for.
    data: {
      origin: node.origin,
      kind: node.shape,
      ...(node.props ? { props: node.props } : {})
    }
  }

  if (node.shape === FRAME_SHAPE) return { ...common, ...frameCell(node, label, palette) }

  if (node.shape === 'text') {
    // No frame, no fill — a bare label. `--text-2` rather than `--text`: with no
    // body behind it, a callout that shouts competes with the boxes.
    //
    // The body is still a full-frame rect filled `transparent`, not `none`: SVG
    // hit-tests a shape only where its fill is painted, so with `none` a press at
    // the centre of a left/right aligned label fell through to the board and the
    // node could not be selected there. `transparent` is painted for hit-testing
    // and invisible on screen, in every theme.
    return {
      ...common,
      shape: 'rect',
      attrs: {
        body: { fill: 'transparent', stroke: 'none', ...styled.body },
        text: {
          ...labelAttrs.text,
          fill: palette.text2,
          fontSize: 12,
          fontFamily: palette.fontSans,
          ...styled.label
        },
        label: {
          ...labelAttrs.label,
          fill: palette.text2,
          fontSize: 12,
          fontFamily: palette.fontSans,
          ...styled.label
        }
      }
    }
  }

  if (node.shape === 'image') {
    const src = typeof node.props?.src === 'string' ? node.props.src : ''
    const resolved = images[src]
    if (resolved) {
      return {
        ...common,
        shape: 'image',
        imageUrl: resolved,
        attrs: {
          // An image takes `opacity` only (`styled.body` carries nothing else).
          image: { xlinkHref: resolved, ...styled.body },
          // The label sits BELOW the frame so it never covers the picture.
          text: {
            ...labelAttrs.text,
            fill: palette.text3,
            fontSize: 11,
            fontFamily: palette.fontSans,
            refY: '100%',
            refY2: 4,
            textVerticalAnchor: 'top',
            ...styled.label
          },
          label: {
            ...labelAttrs.label,
            fill: palette.text3,
            fontSize: 11,
            fontFamily: palette.fontSans,
            refY: '100%',
            refY2: 4,
            textVerticalAnchor: 'top',
            ...styled.label
          }
        }
      }
    }
    // Unresolvable asset → a placeholder that still occupies the node's real
    // footprint, so the layout is honest about what the document says is there.
    const placeholder = label || src
    return {
      ...common,
      shape: 'rect',
      attrs: {
        body: {
          fill: palette.surface,
          stroke: palette.border,
          strokeWidth: 1,
          strokeDasharray: '3 3',
          rx: 7,
          ry: 7,
          ...styled.body
        },
        text: {
          text: placeholder,
          fill: palette.text3,
          fontSize: 11,
          fontFamily: palette.fontSans,
          ...styled.label
        },
        label: {
          text: placeholder,
          fill: palette.text3,
          fontSize: 11,
          fontFamily: palette.fontSans,
          ...styled.label
        }
      }
    }
  }

  if (REGISTERED_HTML_SHAPES.has(node.shape)) {
    // A REGISTERED HTML component (§5.2, T218 U7). The `shape` goes through
    // VERBATIM — that name is the whole contract, and X6 resolves it to the
    // component `canvas-graph.ts` registered. `props` already rides in
    // `common.data`, which is where the registered `html` function reads them
    // from; nothing about the markup is expressed here or anywhere in the file.
    //
    // The SVG label is written to BOTH attribute paths (§4.5, spike trap 3) so
    // a Save round-trips the name and double-click rename still works, then
    // hidden: the card draws its own heading from `props.title` — falling back
    // to this very label — and painting X6's `<text>` over the DOM card would
    // show the same string twice. `display: none`, not absent, is the whole
    // point (design.md §6).
    return {
      ...common,
      shape: node.shape,
      attrs: {
        // The HTML shape's own `body` rect is already `fill: none` — restated
        // so a future change to X6's defaults cannot draw a second frame behind
        // the card's own border.
        body: { fill: 'none', stroke: 'none' },
        text: { ...labelAttrs.text, display: 'none' },
        label: { ...labelAttrs.label, display: 'none' }
      }
    }
  }

  // `box`, `ellipse`, `diamond` — and the fallback for any shape this unit does
  // not draw, which today means a `harnu/<name>` component from a NEWER Harnu
  // than this one. Falling back is not politeness: `graph.addNode({ shape:
  // 'harnu/foo' })` THROWS on an unregistered name, so an agent-written shape
  // this build does not know would take the whole pane down instead of
  // rendering as an unremarkable box.
  const known = BUILTIN_KINDS.has(node.shape)
  // Drawn wrapped inside the shape (`canvas-label.ts`); the label itself stays as written.
  const wrapped = {
    harnuWrap: wrapKindFor(node.shape),
    lineHeight: `${LABEL_LINE_HEIGHT}em`,
    textRendering: 'geometricPrecision'
  }
  const bodyAttrs = {
    fill: palette.surface,
    stroke: palette.border2,
    strokeWidth: 1.5,
    ...styled.body
  }
  const content = boxContent(node)
  if (content.icon !== null || content.subtitle !== '' || content.row) {
    return { ...common, ...contentBox(node, content, label, bodyAttrs, styled.label, palette) }
  }
  const labelled = {
    text: {
      ...labelAttrs.text,
      fill: palette.text,
      fontSize: 12,
      fontFamily: palette.fontSans,
      ...wrapped,
      ...styled.label
    },
    label: {
      ...labelAttrs.label,
      fill: palette.text,
      fontSize: 12,
      fontFamily: palette.fontSans,
      ...wrapped,
      ...styled.label
    }
  }

  if (node.shape === 'ellipse') {
    // Same tokens and ports as a box; only the X6 shape differs. No `rx`/`ry`:
    // on an ellipse those would be unrelated radii attributes, not a corner.
    return { ...common, shape: 'ellipse', attrs: { body: bodyAttrs, ...labelled } }
  }

  if (node.shape === 'diamond') {
    // A polygon through the four edge midpoints, in the node's own fractional
    // box (`refPoints`), so it follows a resize without recomputing points.
    return {
      ...common,
      shape: 'polygon',
      attrs: { body: { ...bodyAttrs, refPoints: '0.5,0 1,0.5 0.5,1 0,0.5' }, ...labelled }
    }
  }

  return {
    ...common,
    shape: node.shape === 'box' ? BOX_CELL_SHAPE : 'rect',
    attrs: {
      body: {
        rx: BOX_RADIUS,
        ry: BOX_RADIUS,
        // After the default radius: `corners` (box only) arrives in `bodyAttrs`.
        ...bodyAttrs,
        // An unknown shape reads as a box, but a dashed outline says so rather
        // than pretending the document rendered exactly as written.
        ...(known ? {} : { strokeDasharray: '4 3' })
      },
      ...labelled
    }
  }
}

/**
 * Edge → cell.
 *
 * **The edge-label trap (carried from U1's verification).** X6 stores an edge label in a
 * differently-shaped `labels[]` array, and `canvas-core.ts` reads an edge's label straight
 * from `raw.label`. So `data.label` is the only author: `labels[]` is drawn from it and is
 * never read back.
 *
 * `data` (label, router, props) is what the graph carries of the document, so an arrow
 * restored by undo after a Save keeps them (U4), and writing on the arrow changes it.
 */
export function toX6Edge(edge: CanvasEdge, palette: CanvasPalette): X6CellSpec {
  return {
    id: edge.id,
    shape: 'edge',
    source: edge.source,
    target: edge.target,
    zIndex: 0,
    data: {
      origin: edge.origin,
      ...(edge.label === undefined ? {} : { label: edge.label }),
      ...(edge.router === undefined ? {} : { router: edge.router }),
      ...(edge.props === undefined ? {} : { props: edge.props })
    },
    router: { name: edge.router ?? 'manhattan' },
    connector: { name: 'rounded', args: { radius: 8 } },
    // Tone, stroke and motion come from `props.style` (T536 U5, canvas map S-2).
    attrs: { line: edgeLineAttrs(edge.props, palette) },
    ...(edge.label
      ? {
          labels: [
            edgeLabelSpec(edge.label, edge.props, palette, readCanvasPath(edge.props).labelAt)
          ]
        }
      : {})
  }
}

/**
 * An arrow's label: a pill in `--bg` whose outline and text take the arrow's colour (canvas
 * map S-2). `distance` is where along the arrow it sits, which the router chooses.
 */
export function edgeLabelSpec(
  text: string,
  props: unknown,
  palette: CanvasPalette,
  distance = 0.5
): X6CellSpec {
  const color = edgeToneStroke(readCanvasStyle(props, EDGE_STYLE_KIND).tone, palette)
  return {
    markup: [
      { tagName: 'path', selector: 'pill' },
      { tagName: 'text', selector: 'text' }
    ],
    attrs: {
      pill: {
        harnuPill: { text, fontFamily: palette.fontSans },
        fill: palette.bg,
        stroke: color,
        strokeWidth: 1,
        'data-canvas-pill': ''
      },
      text: {
        text,
        fill: color,
        fontSize: PILL_FONT_SIZE,
        fontFamily: palette.fontSans,
        textAnchor: 'middle',
        textVerticalAnchor: 'middle'
      }
    },
    position: { distance }
  }
}

/**
 * The whole document as one `fromJSON` payload — nodes first, then edges. Every node is
 * rendered at its {@link renderStackZ} (distinct, always >= 1), so the order on screen
 * never depends on X6's tie-breaking; edges stay at 0 under the nodes. Those z values
 * are for the screen only: the file's own `zIndex` is read from the base document.
 */
export function toX6Cells(
  doc: CanvasDocument,
  palette: CanvasPalette,
  images: ResolvedImages = {}
): { cells: X6CellSpec[] } {
  // Frames are not part of the stacking order: they always sit under everything.
  const z = renderStackZ(doc.nodes.filter((n) => n.shape !== FRAME_SHAPE))
  return {
    cells: [
      ...doc.nodes.map((n) => toX6Node({ ...n, zIndex: z.get(n.id) }, palette, images)),
      ...doc.edges.map((e) => toX6Edge(e, palette))
    ]
  }
}

/** The relative `props.src` of every image node — what the pane must resolve
 *  before rendering. Deduped, order-stable, empties dropped. */
export function canvasImageSources(doc: CanvasDocument): string[] {
  const seen = new Set<string>()
  for (const node of doc.nodes) {
    if (node.shape !== 'image') continue
    const src = node.props?.src
    if (typeof src === 'string' && src) seen.add(src)
  }
  return [...seen]
}
