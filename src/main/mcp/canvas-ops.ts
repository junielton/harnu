/**
 * The PURE half of the `draw_canvas` MCP verb (T218 U5, spec §8) — path
 * containment (§8.3 rule 2), op application (§8.2) and every validation rule
 * that does not need the disk (§8.3 rules 2, 4–10). Framework-free and
 * side-effect-free per ADR-0001, so it lands in the coverage surface while the
 * handler in `tool-handlers.ts` (Electron/fs, coverage-excluded) stays a thin
 * shell that only reads, calls this, copies bytes and writes.
 *
 * THE ONE RULE THIS MODULE OBEYS: it never re-implements a rule U1 already
 * owns. `validateCanvasDocument` (`canvas-core.ts`) is the authority on what a
 * document is — origin stamps, duplicate ids, dangling edges, label length,
 * node/edge caps — and this module runs it over the RESULT of the ops as its
 * final gate, mapping its `CanvasDenyCode` to the verb's uppercase code. Only
 * the rules that are new to the VERB live here:
 *
 *  - rule 2  path containment for what an AGENT may write (the reader is
 *            deliberately broader — see `canvas-read.ts`'s module doc);
 *  - rule 4  1..200 ops;
 *  - rule 5  shape names, refused BY NAME listing the valid set;
 *  - rule 6  `props` keys must be declared by the shape's manifest entry;
 *  - canvas map S-2: the values of `icon`, `subtitle` and `around`, and the size
 *            of a `frame`, which only this module sets;
 *  - canvas map S-3: `key` (a name for a node, valid in its own call), and the
 *            sizes and positions a caller leaves out, computed by
 *            `canvas-layout.ts`;
 *  - T536 U3 `style` keys and values must be declared by the manifest entry's
 *            `style` table, and merge per key rather than replacing;
 *  - rule 7  geometry, checked per-op so the refusal names which op;
 *  - rule 8  referential integrity AS THE DOCUMENT STANDS after the preceding
 *            ops in the same call;
 *  - rule 9  a caller-supplied `origin` is REFUSED, never overwritten.
 *
 * NO PARTIAL APPLY (§8.3): everything here works on a CLONE. A failure returns
 * a refusal and the clone is dropped, so the caller has nothing to write and
 * the file on disk is byte-identical to what it was. That is the property the
 * whole verb exists to protect: a batch of 20 ops whose 17th is invalid must
 * leave the document exactly as it was, not 16 ops applied.
 */

import * as path from 'node:path'
import { DATA_DIR, dataDir } from '../data-dir'
import {
  CANVAS_SUFFIX,
  canvasStem,
  hasCanvasSuffix,
  validateCanvasDocument,
  type CanvasDenyCode,
  type CanvasDocument,
  type CanvasEdge,
  type CanvasNode
} from '../canvas-core'
import {
  changePath,
  checkCanvasPathPatch,
  mergeCanvasPath,
  readCanvasPath,
  reverseArrow,
  type CanvasPathPatch
} from '../canvas-path'
import {
  CANVAS_EDGE_STYLE,
  CANVAS_ICONS,
  CANVAS_SHAPE_CATALOG,
  canvasShapeNames,
  canvasShapeSpec,
  CANVAS_STYLE_DEFAULTS,
  type CanvasShapeSpec,
  type CanvasStyleKey,
  type CanvasStyleValue
} from './canvas-shapes'
import { buildCardAssetFilename, resolveCardAssetSource } from '../roadmap-core'
import {
  BOX_EXTRA_FIELD_HINTS,
  BOX_EXTRA_FIELDS,
  BOX_EXTRA_KEYS,
  hasBoxRow,
  holdsOperatorContent,
  leastRowWidth,
  ROW_HEIGHT,
  writeBoxExtras
} from '../../shared/canvas-box-extras'
import {
  fullLayout,
  makeRoom,
  nodeSize,
  overlapsOf,
  smallTextWidth,
  type LayoutBoard,
  type LayoutMode,
  type LayoutNode,
  type Positions,
  FRAME_MARGIN,
  FRAME_MARGIN_TOP
} from '../canvas-layout'

/** Max ops in a single call (§4.7 / §8.3 rule 4). Over or empty: `BAD_ARGS`. */
export const MAX_CANVAS_OPS_PER_CALL = 200
/** Max image sources externalised per call (§4.6 — the board's cap, verbatim). */
export const MAX_CANVAS_IMAGES_PER_CALL = 6

/** The seven ops of §8.2, in table order. */
export const CANVAS_OP_NAMES = [
  'add_node',
  'add_edge',
  'update_node',
  'update_edge',
  'remove_node',
  'remove_edge',
  'clear'
] as const
export type CanvasOpName = (typeof CANVAS_OP_NAMES)[number]

/**
 * Machine-readable refusals. `PATH_NOT_ALLOWED`, `SCHEMA_UNSUPPORTED`,
 * `BAD_ARGS`, `UNKNOWN_SHAPE` and `UNKNOWN_ID` are the codes §8.3 names
 * explicitly; the rest name the rules §8.3 states without spelling a code, and
 * are documented in `docs/harnu-features.md` so an agent never has to guess one.
 */
export type CanvasVerbCode =
  | 'BAD_ARGS'
  | 'PATH_NOT_ALLOWED'
  | 'SCHEMA_UNSUPPORTED'
  | 'UNKNOWN_SHAPE'
  | 'UNKNOWN_ID'
  | 'ORIGIN_NOT_ALLOWED'
  | 'BAD_PROPS'
  | 'BAD_GEOMETRY'
  | 'LABEL_TOO_LONG'
  | 'TOO_MANY_NODES'
  | 'TOO_MANY_EDGES'
  | 'DUPLICATE_ID'
  | 'DANGLING_EDGE'
  | 'INVALID_DOCUMENT'
  | 'TOO_LARGE'
  | 'PARSE_FAILED'
  | 'READ_FAILED'
  | 'WRITE_FAILED'
  | 'NOT_FOUND'
  | 'ID_MINT_FAILED'
  | 'SOURCE_NOT_IMAGE'
  | 'SOURCE_NOT_ALLOWED'
  | 'OPERATOR_OWNED'

/**
 * U1's document-level codes → the verb's. Kept as one exhaustive table so a
 * new `CanvasDenyCode` in the pure core is a TYPE ERROR here rather than an
 * unmapped refusal the agent cannot act on.
 */
const CORE_CODE_TO_VERB: Record<CanvasDenyCode, CanvasVerbCode> = {
  'invalid-path': 'PATH_NOT_ALLOWED',
  'outside-roots': 'PATH_NOT_ALLOWED',
  'not-found': 'NOT_FOUND',
  'too-large': 'TOO_LARGE',
  'read-failed': 'READ_FAILED',
  'write-failed': 'WRITE_FAILED',
  'parse-failed': 'PARSE_FAILED',
  'schema-unsupported': 'SCHEMA_UNSUPPORTED',
  'invalid-document': 'INVALID_DOCUMENT',
  // A document that reaches disk without an origin stamp is an INVALID DOCUMENT,
  // not the caller-supplied-origin refusal — that one (rule 9) is raised per-op,
  // before anything is applied, and carries its own code.
  'missing-origin': 'INVALID_DOCUMENT',
  'invalid-origin': 'INVALID_DOCUMENT',
  'duplicate-id': 'DUPLICATE_ID',
  'dangling-edge': 'DANGLING_EDGE',
  'too-many-nodes': 'TOO_MANY_NODES',
  'too-many-edges': 'TOO_MANY_EDGES',
  'label-too-long': 'LABEL_TOO_LONG'
}

/** Translate a `canvas-core` refusal into the verb's code. */
export function canvasVerbCode(code: CanvasDenyCode): CanvasVerbCode {
  return CORE_CODE_TO_VERB[code]
}

export interface CanvasVerbErr {
  ok: false
  code: CanvasVerbCode
  error: string
}

function deny(code: CanvasVerbCode, error: string): CanvasVerbErr {
  return { ok: false, code, error }
}

// ---- rule 2: where an agent may write -------------------------------------

/**
 * The two directories §4.2 lets the VERB write to, relative to the folder root.
 * `.harnu/out/canvas/` is the gitignored per-worktree scratch board (the
 * default); `docs/canvas/` is the tracked home for a diagram that is itself a
 * deliverable. Anything else is `PATH_NOT_ALLOWED` — never clamped into one of
 * these, because silently redirecting a write is how an agent ends up believing
 * it drew somewhere it did not.
 */
export const CANVAS_WRITE_DIRS = [`${DATA_DIR}/out/canvas`, 'docs/canvas'] as const

/** Default canvas for a folder: `<folder>/.harnu/out/canvas/board.harnucanvas.json`. */
export function defaultCanvasPath(folder: string): string {
  return path.join(dataDir(folder), 'out', 'canvas', 'board.harnucanvas.json')
}

export type CanvasPathResult = { ok: true; path: string; name: string } | CanvasVerbErr

/**
 * Resolve + confine the verb's target path (§8.3 rule 2). It must resolve
 * INSIDE `folder`, end in `.harnucanvas.json` (or the legacy `.capycanvas.json`), and sit under one of
 * {@link CANVAS_WRITE_DIRS}. `name` is the file's basename without the double
 * extension — the stem the server generates asset filenames from (§4.6).
 *
 * A relative `rawPath` resolves against `folder`; the FINAL resolved path is
 * what gets confined, so neither a `..` chain nor an absolute re-root escapes.
 */
export function resolveCanvasWritePath(folder: string, rawPath?: string): CanvasPathResult {
  if (typeof folder !== 'string' || folder.length === 0) {
    return deny('BAD_ARGS', 'folder is required')
  }
  const root = path.resolve(folder)
  const target = rawPath === undefined ? defaultCanvasPath(root) : path.resolve(root, rawPath)

  if (!hasCanvasSuffix(target)) {
    return deny('PATH_NOT_ALLOWED', `path must end in ${CANVAS_SUFFIX}`)
  }
  const rel = path.relative(root, target)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return deny('PATH_NOT_ALLOWED', 'path must resolve inside the folder')
  }
  const relPosix = rel.split(path.sep).join('/')
  const allowed = CANVAS_WRITE_DIRS.some((dir) => relPosix.startsWith(`${dir}/`))
  if (!allowed) {
    return deny(
      'PATH_NOT_ALLOWED',
      `a canvas the agent writes must live under ${CANVAS_WRITE_DIRS.join('/ or ')}/ — got "${relPosix}"`
    )
  }
  const base = path.basename(target)
  return { ok: true, path: target, name: canvasStem(base) }
}

/** The `assets/` directory that belongs to `canvasPath` (§4.6). */
export function canvasAssetsDir(canvasPath: string): string {
  return path.join(path.dirname(canvasPath), 'assets')
}

// ---- rule 11: image sources ------------------------------------------------

export interface PlannedCanvasAsset {
  /** The validated absolute source to copy FROM. */
  source: string
  /** Lowercased extension, from the source. */
  ext: string
  /** Set when the source matched the Claude tmp images root — the shell must realpath-confirm it before reading. */
  tmpRoot?: string
  /** The raw string the caller supplied — echoed in refusals only. */
  raw: string
  /** First-choice server-generated filename; the shell retries the index on `EEXIST`. */
  filename: string
}
export type PlanCanvasAssetsResult = { ok: true; assets: PlannedCanvasAsset[] } | CanvasVerbErr

/**
 * Validate EVERY image source before the shell copies ANY of them (§4.6 — no
 * partial attach on disk), reusing the board's own source jail verbatim
 * (`resolveCardAssetSource`): a source must be under `~/.claude/image-cache/`,
 * exactly `<tmpRoot>/<slug>/<uuid>/images/<n>.png` (BUG-149), or inside the
 * folder, and must look like an image. The destination filename
 * is always server-generated (`<canvasName>-<n><ext>`), never the caller's
 * path — that asymmetry is what makes an unrestricted-read escape impossible
 * for an MCP-only session with no `Read` tool of its own.
 *
 * Existence and per-file size need `fs` and stay in the shell.
 */
export function planCanvasAssets(
  canvasName: string,
  rawImages: readonly unknown[],
  homeDir: string,
  folder: string,
  tmpRoot?: string | null
): PlanCanvasAssetsResult {
  if (rawImages.length > MAX_CANVAS_IMAGES_PER_CALL) {
    return deny('BAD_ARGS', `at most ${MAX_CANVAS_IMAGES_PER_CALL} images per call`)
  }
  const assets: PlannedCanvasAsset[] = []
  for (let i = 0; i < rawImages.length; i++) {
    const raw = rawImages[i]
    if (typeof raw !== 'string' || raw.length === 0) {
      return deny('BAD_ARGS', `images[${i}] must be a non-empty absolute path`)
    }
    const src = resolveCardAssetSource(raw, homeDir, folder, tmpRoot)
    if (!src.ok) {
      return src.code === 'SOURCE_NOT_IMAGE'
        ? deny(
            'SOURCE_NOT_IMAGE',
            `image "${raw}" is not a recognized image type (png/jpg/jpeg/gif/webp/bmp/svg/ico)`
          )
        : deny(
            'SOURCE_NOT_ALLOWED',
            `image "${raw}" must be under ~/.claude/image-cache/, a Claude <tmpdir>/claude-<uid>/<slug>/<session>/images/<n>.png, or inside this folder — a path elsewhere on the machine is refused`
          )
    }
    assets.push({
      source: src.path,
      ext: src.ext,
      raw,
      ...(src.tmpRoot ? { tmpRoot: src.tmpRoot } : {}),
      filename: buildCardAssetFilename(canvasName, i + 1, src.ext)
    })
  }
  return { ok: true, assets }
}

// ---- op application --------------------------------------------------------

/** What one applied op did — the ACK's `applied` array, in call order. */
export interface AppliedCanvasOp {
  op: CanvasOpName
  /** The id assigned by `add_node`/`add_edge`, or the id the op targeted. */
  id?: string
  /** Ids of edges removed as a CASCADE (never named by the caller). */
  cascadedEdges?: string[]
  /** `clear` only: how much of the agent's own drawing was removed. */
  removedNodes?: number
  removedEdges?: number
  /** `clear` only: boxes left because they hold something of the operator's. */
  kept?: string[]
}

export type ApplyCanvasOpsResult =
  | {
      ok: true
      doc: CanvasDocument
      applied: AppliedCanvasOp[]
      /** The id each `key` of the call stands for. */
      keys: Record<string, string>
      /** Ids of nodes that were on the board before and moved; a frame is never listed. */
      moved: string[]
      /** Pairs of ids of nodes, frames left out, that cover one another. */
      overlaps: [string, string][]
      /** With `layout`: the arrows that lost a path made by hand. Empty when none did. */
      pathsReset?: string[]
    }
  | CanvasVerbErr

/** Mint a candidate id. `attempt` starts at 0 and rises only on a collision,
 *  so a deterministic test generator is a one-liner. */
export type CanvasIdMinter = (prefix: 'n' | 'e', attempt: number) => string

export interface ApplyCanvasOpsInput {
  /** The document as it stands on disk (or a fresh empty one). Never mutated. */
  doc: CanvasDocument
  /** The caller's raw, untrusted ops. May be empty when `layout` is given. */
  ops: unknown
  /** Place every node of the board again (S-3). */
  layout?: LayoutMode
  /** Assigns ids for `add_node`/`add_edge`. */
  mintId: CanvasIdMinter
  /** Overridable for tests; defaults to the real catalog. */
  shapes?: readonly CanvasShapeSpec[]
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** The node shape that takes a text, links and a planned model. */
const CANVAS_BOX_SHAPE = 'box'

const holdsTheirExtras = (node: CanvasNode): boolean =>
  node.shape === CANVAS_BOX_SHAPE && holdsOperatorContent(node.props)

/** The four fields of `add_node` / `update_node` that write a box's extras, applied to `props`. */
function applyBoxFields(
  shape: string,
  raw: Record<string, unknown>,
  props: Record<string, unknown> | undefined,
  at: string
): { props: Record<string, unknown> | undefined } | CanvasVerbErr {
  const sent = BOX_EXTRA_FIELDS.filter((k) => raw[k] !== undefined)
  if (sent.length === 0) return { props }
  if (shape !== CANVAS_BOX_SHAPE) {
    return deny(
      'BAD_ARGS',
      `${at}: only a ${CANVAS_BOX_SHAPE} takes ${sent.map((k) => JSON.stringify(k)).join(', ')} — this is a ${shape}`
    )
  }
  const written = writeBoxExtras(props, raw)
  if (!written.ok) return deny(written.code, `${at}: ${written.error}`)
  return { props: written.props }
}

/** The least width the row of a box's extras needs, estimated. */
const rowWidth = (props: Record<string, unknown> | undefined): number =>
  leastRowWidth(props, smallTextWidth)

const NO_BY = `"by" is stamped by the server — send ${BOX_EXTRA_FIELDS.map((k) => JSON.stringify(k)).join(', ')} without it`

/** The keys each op declares. Anything else on the op object is `BAD_ARGS` —
 *  a typo'd field must not be silently ignored, or the agent believes it set
 *  something it did not. */
const OP_KEYS: Record<CanvasOpName, readonly string[]> = {
  add_node: [
    'op',
    'shape',
    'key',
    'x',
    'y',
    'width',
    'height',
    'label',
    'props',
    'style',
    'zIndex',
    ...BOX_EXTRA_FIELDS
  ],
  add_edge: ['op', 'source', 'target', 'label', 'router', 'style', 'path'],
  update_node: [
    'op',
    'id',
    'x',
    'y',
    'width',
    'height',
    'label',
    'props',
    'style',
    'zIndex',
    ...BOX_EXTRA_FIELDS
  ],
  update_edge: ['op', 'id', 'source', 'target', 'label', 'router', 'style', 'path'],
  remove_node: ['op', 'id'],
  remove_edge: ['op', 'id'],
  clear: ['op']
}

function isCanvasOpName(v: unknown): v is CanvasOpName {
  return typeof v === 'string' && (CANVAS_OP_NAMES as readonly string[]).includes(v)
}

/** §8.3 rule 7 — the SAME predicate `canvas-core` applies to a whole document,
 *  raised per-op so the refusal names which op is wrong. */
function checkGeometry(raw: Record<string, unknown>, at: string): CanvasVerbErr | undefined {
  for (const axis of ['x', 'y'] as const) {
    const v = raw[axis]
    if (v === undefined) continue
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return deny('BAD_GEOMETRY', `${at}: "${axis}" must be a finite number`)
    }
  }
  for (const dim of ['width', 'height'] as const) {
    const v = raw[dim]
    if (v === undefined) continue
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
      return deny('BAD_GEOMETRY', `${at}: "${dim}" must be a finite number greater than 0`)
    }
  }
  return undefined
}

/** T536 U4 — the lowest `zIndex` the verb accepts. It equals the pane's load z
 *  (`CANVAS_LOAD_Z`, pinned by `tests/canvas-layers.test.ts`): a node with no
 *  `zIndex` stacks there, and the pane's Save ranks run 1..n. */
export const CANVAS_MIN_AGENT_Z = 1

/**
 * T536 U4 — the `zIndex` field of `add_node` / `update_node`: an integer of at
 * least {@link CANVAS_MIN_AGENT_Z}, written as given (no re-ranking here).
 * `null` means "remove" and is only meaningful on `update_node`.
 */
function checkZIndex(
  v: unknown,
  at: string,
  allowNull: boolean
): { zIndex: number | null } | CanvasVerbErr {
  if (v === null && allowNull) return { zIndex: null }
  if (typeof v !== 'number' || !Number.isInteger(v) || v < CANVAS_MIN_AGENT_Z) {
    return deny(
      'BAD_ARGS',
      `${at}: "zIndex" must be an integer of at least ${CANVAS_MIN_AGENT_Z}; higher draws on top, arrows always draw under nodes`
    )
  }
  return { zIndex: v }
}

/** §8.3 rule 6 — only the keys the shape's manifest entry declares. */
function checkProps(
  spec: CanvasShapeSpec,
  props: unknown,
  at: string
): { props: Record<string, unknown> } | CanvasVerbErr {
  if (!isRecord(props)) return deny('BAD_PROPS', `${at}: "props" must be an object`)
  // `style` is its own op field (T536 U3): it merges per key and survives a
  // `props` replace, neither of which a key inside `props` could do.
  if ('style' in props) {
    return deny(
      'BAD_PROPS',
      `${at}: "style" is not a prop — set it with the "style" field, which merges per key`
    )
  }
  if ('by' in props) return deny('BAD_PROPS', `${at}: ${NO_BY}`)
  if (spec.name === CANVAS_BOX_SHAPE) {
    const own = BOX_EXTRA_KEYS.find((k) => k in props)
    if (own) {
      return deny('BAD_PROPS', `${at}: "${own}" is not a prop — ${BOX_EXTRA_FIELD_HINTS[own]}`)
    }
  }
  const undeclared = Object.keys(props).filter((k) => !spec.props.includes(k))
  if (undeclared.length > 0) {
    return deny(
      'BAD_PROPS',
      `${at}: shape "${spec.name}" does not declare prop${undeclared.length === 1 ? '' : 's'} ${undeclared
        .map((k) => JSON.stringify(k))
        .join(', ')} — it reads ${spec.props.length === 0 ? 'no props' : spec.props.join(', ')}`
    )
  }
  if ('icon' in props && !CANVAS_ICONS.includes(props.icon as string)) {
    return deny(
      'BAD_PROPS',
      `${at}: "icon" must be one of ${CANVAS_ICONS.join(', ')} — got ${JSON.stringify(props.icon)}`
    )
  }
  // A box's rule only: other shapes declare a `subtitle` of their own.
  if (spec.name === 'box' && 'subtitle' in props && typeof props.subtitle !== 'string') {
    return deny('BAD_PROPS', `${at}: "subtitle" must be a string`)
  }
  return { props }
}

// ---- canvas map S-2: frames ------------------------------------------------

export const CANVAS_FRAME_SHAPE = 'frame'
/** What a frame never takes from a caller: its box comes from its nodes. */
const FRAME_FORBIDDEN = ['x', 'y', 'width', 'height', 'zIndex'] as const

const isFrame = (node: CanvasNode): boolean => node.shape === CANVAS_FRAME_SHAPE

/** The ids a frame node names, as the file holds them. */
function aroundOf(node: CanvasNode): string[] {
  const around = node.props?.around
  return Array.isArray(around) ? around.filter((id): id is string => typeof id === 'string') : []
}

function refuseFrameGeometry(raw: Record<string, unknown>, at: string): CanvasVerbErr | undefined {
  const sent = FRAME_FORBIDDEN.filter((k) => raw[k] !== undefined)
  if (sent.length === 0) return undefined
  return deny(
    'BAD_ARGS',
    `${at}: a frame does not take ${sent.map((k) => JSON.stringify(k)).join(', ')} — Harnu sizes it from the nodes in props.around`
  )
}

/**
 * `props.around` as a call sends it, against the board as it stands: at least one
 * node, each on the board (`UNKNOWN_ID`), none a frame, none already framed by
 * another (`BAD_PROPS`). `self` is the frame being changed. Returns the ids, once each.
 */
function checkAround(
  around: unknown,
  nodes: readonly CanvasNode[],
  self: string | undefined,
  at: string
): { around: string[] } | CanvasVerbErr {
  if (
    !Array.isArray(around) ||
    around.length === 0 ||
    !around.every((id) => typeof id === 'string' && id.length > 0)
  ) {
    return deny('BAD_PROPS', `${at}: a frame needs "around", a list of at least one node id`)
  }
  const ids = [...new Set(around as string[])]
  for (const id of ids) {
    const node = nodes.find((n) => n.id === id)
    if (!node) return deny('UNKNOWN_ID', `${at}: no node ${JSON.stringify(id)} to put in a frame`)
    if (isFrame(node)) {
      return deny('BAD_PROPS', `${at}: ${JSON.stringify(id)} is a frame; a frame holds nodes only`)
    }
    const holder = nodes.find((n) => n.id !== self && isFrame(n) && aroundOf(n).includes(id))
    if (holder) {
      return deny(
        'BAD_PROPS',
        `${at}: ${JSON.stringify(id)} is already in frame ${JSON.stringify(holder.id)} — a node belongs to one frame`
      )
    }
  }
  return { around: ids }
}

/** The box around the named nodes, or `undefined` when none of them is on the board. */
function frameBox(
  around: readonly string[],
  nodes: readonly CanvasNode[],
  specFor: (name: string) => CanvasShapeSpec | undefined
): { x: number; y: number; width: number; height: number } | undefined {
  const boxes = nodes
    .filter((n) => !isFrame(n) && around.includes(n.id))
    .map((n) => {
      const size = specFor(n.shape)?.defaultSize ?? canvasShapeSpec('box')!.defaultSize
      return {
        x: n.x,
        y: n.y,
        right: n.x + (n.width ?? size.width),
        bottom: n.y + (n.height ?? size.height)
      }
    })
  if (boxes.length === 0) return undefined
  const x = Math.min(...boxes.map((b) => b.x)) - FRAME_MARGIN
  const y = Math.min(...boxes.map((b) => b.y)) - FRAME_MARGIN_TOP
  return {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.right)) + FRAME_MARGIN - x,
    height: Math.max(...boxes.map((b) => b.bottom)) + FRAME_MARGIN - y
  }
}

/**
 * What every successful call leaves behind: each frame forgets the nodes that are
 * gone (a frame left with none keeps its size), is sized again from the rest, has
 * no `zIndex`, and comes before every other node in the file, so an older Harnu
 * stacks it underneath too.
 */
function settleFrames(
  nodes: readonly CanvasNode[],
  specFor: (name: string) => CanvasShapeSpec | undefined
): CanvasNode[] {
  if (!nodes.some(isFrame)) return [...nodes]
  const live = new Set(nodes.filter((n) => !isFrame(n)).map((n) => n.id))
  const frames = nodes.filter(isFrame).map((frame) => {
    const around = aroundOf(frame).filter((id) => live.has(id))
    const { zIndex: _rank, ...rest } = frame
    void _rank
    return {
      ...rest,
      ...frameBox(around, nodes, specFor),
      props: { ...frame.props, around }
    }
  })
  return [...frames, ...nodes.filter((n) => !isFrame(n))]
}

/** The style keys a `table` takes, for a refusal that names them. */
function styleKeysText(
  table: Readonly<Partial<Record<CanvasStyleKey, readonly CanvasStyleValue[]>>>
): string {
  const keys = Object.keys(table)
  return keys.length === 0 ? 'no style' : keys.join(', ')
}

/**
 * T536 U3 / U5 — the `style` field of `add_node` / `update_node` (and, with
 * {@link CANVAS_EDGE_STYLE}, of `add_edge` / `update_edge`). Every key must be
 * one the owner's `table` takes and every value one of that key's allowed values
 * (strictly: `"50"` is not `50`); `null` is always allowed and means "remove".
 * `owner` names the owner in a refusal (`shape "box"`, `an edge`). Returns the
 * patch for {@link mergeNodeStyle}.
 */
function checkStyle(
  table: Readonly<Partial<Record<CanvasStyleKey, readonly CanvasStyleValue[]>>>,
  owner: string,
  style: unknown,
  at: string
): { style: Record<string, CanvasStyleValue | null> } | CanvasVerbErr {
  if (!isRecord(style)) return deny('BAD_PROPS', `${at}: "style" must be an object`)
  const keys = Object.keys(style)
  if (keys.length === 0) {
    return deny('BAD_ARGS', `${at}: "style" must name at least one key`)
  }
  const allowedByKey = table as Readonly<Record<string, readonly CanvasStyleValue[] | undefined>>
  // Own keys only: `constructor`, `toString`, `__proto__` … are inherited names, not style keys.
  const undeclared = keys.filter((k) => !Object.hasOwn(allowedByKey, k))
  if (undeclared.length > 0) {
    return deny(
      'BAD_PROPS',
      `${at}: ${owner} does not take style key${undeclared.length === 1 ? '' : 's'} ${undeclared
        .map((k) => JSON.stringify(k))
        .join(', ')} — it takes ${styleKeysText(table)}`
    )
  }
  const patch: Record<string, CanvasStyleValue | null> = {}
  for (const key of keys) {
    const value = style[key]
    const allowed = allowedByKey[key] as readonly CanvasStyleValue[] // own: checked above
    if (value !== null && !allowed.some((a) => a === value)) {
      return deny(
        'BAD_PROPS',
        `${at}: style "${key}" must be one of ${allowed
          .map((a) => JSON.stringify(a))
          .join(', ')} (or null to remove it) — got ${JSON.stringify(value)}`
      )
    }
    patch[key] = value as CanvasStyleValue | null
  }
  return { style: patch }
}

/**
 * Merge a checked style `patch` into a node's `props.style`, per key. `null`
 * removes a key, and so does a value equal to the key's default — a reset node
 * is then byte-identical to one that was never styled. Keys already in the file
 * and not named in the patch are kept verbatim, even ones this build does not
 * know. An emptied `style` is deleted; `props` is deleted only if that emptied
 * it. Pure: `props` is never mutated.
 */
export function mergeNodeStyle(
  props: Record<string, unknown> | undefined,
  patch: Readonly<Record<string, CanvasStyleValue | null>>
): Record<string, unknown> | undefined {
  const existing = isRecord(props?.style) ? (props.style as Record<string, unknown>) : undefined
  const merged: Record<string, unknown> = { ...existing }
  // Beside an icon the text is left-aligned, so `center` is a choice there and is stored.
  const besideIcon = typeof props?.icon === 'string'
  for (const [key, value] of Object.entries(patch)) {
    const isDefault =
      Object.hasOwn(CANVAS_STYLE_DEFAULTS, key) &&
      CANVAS_STYLE_DEFAULTS[key as CanvasStyleKey] === value &&
      !(key === 'align' && besideIcon)
    if (value === null || isDefault) delete merged[key]
    else {
      // defineProperty, not assignment: a key named `__proto__` must land as data.
      Object.defineProperty(merged, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true
      })
    }
  }
  const { style: _old, ...rest } = props ?? {}
  void _old
  if (Object.keys(merged).length > 0) return { ...rest, style: merged }
  if (props === undefined) return undefined
  // Only drop `props` if losing its style is what emptied it.
  return existing !== undefined && Object.keys(rest).length === 0 ? undefined : rest
}

function isErr(v: unknown): v is CanvasVerbErr {
  return isRecord(v) && v.ok === false
}

// ---- canvas map S-3: keys and placement -----------------------------------

/** A node waiting for the layout. It never reaches the document. */
const UNPLACED = Number.NaN
const isPlaced = (node: CanvasNode): boolean => Number.isFinite(node.x) && Number.isFinite(node.y)

/** The board as the layout reads it: every node that is not a frame, with its size. */
function layoutBoard(
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
  specFor: (name: string) => CanvasShapeSpec | undefined
): LayoutBoard & { nodes: LayoutNode[] } {
  return {
    nodes: nodes
      .filter((n) => !isFrame(n))
      .map((n) => {
        const size = specFor(n.shape)?.defaultSize ?? canvasShapeSpec('box')!.defaultSize
        return {
          id: n.id,
          x: n.x,
          y: n.y,
          width: n.width ?? size.width,
          height: n.height ?? size.height,
          text: n.shape === 'text'
        }
      }),
    arrows: edges.map((e) => ({ source: e.source, target: e.target, label: e.label })),
    frames: nodes.filter(isFrame).map((n) => ({ id: n.id, around: aroundOf(n) }))
  }
}

/**
 * Give a position to every node that needs one, writing into `nodes`: all of them with `layout`,
 * or when the board holds only new nodes and none has a position; else the new ones are slotted in.
 * Returns the direction to save in `meta.layout`, when the whole board was laid out.
 */
function placeNodes(
  doc: CanvasDocument,
  nodes: CanvasNode[],
  edges: readonly CanvasEdge[],
  layout: LayoutMode | undefined,
  specFor: (name: string) => CanvasShapeSpec | undefined
): 'rows' | 'down' | undefined {
  const board = layoutBoard(nodes, edges, specFor)
  const unplaced = nodes.filter((n) => !isFrame(n) && !isPlaced(n))
  if (!layout && unplaced.length === 0) return undefined

  let positions: Positions
  let direction: 'rows' | 'down' | undefined
  if (layout || unplaced.length === board.nodes.length) {
    // The top left corner stays where the board's was; on an empty board it is 0, 0.
    const stayed = new Set(doc.nodes.map((n) => n.id))
    const before = board.nodes.filter((n) => stayed.has(n.id))
    const origin = before.length
      ? { x: Math.min(...before.map((n) => n.x)), y: Math.min(...before.map((n) => n.y)) }
      : { x: 0, y: 0 }
    const laid = fullLayout(board, layout ?? 'auto', origin)
    positions = laid.positions
    direction = laid.direction
  } else {
    positions = makeRoom(
      board,
      unplaced.map((n) => n.id),
      doc.meta.layout === 'down' ? 'down' : 'rows'
    )
  }
  nodes.forEach((node, i) => {
    const at = positions.get(node.id)
    if (at) nodes[i] = { ...node, ...at }
  })
  return direction
}

/** Bends sent for an arrow that is an elbow once the op is applied: it has no place for them. */
function refuseBendsOnElbow(
  patch: CanvasPathPatch,
  props: Record<string, unknown> | undefined,
  at: string
): CanvasVerbErr | null {
  const style = props?.style as Record<string, unknown> | undefined
  if (!patch?.bends?.length || style?.line !== 'elbow') return null
  return deny(
    'BAD_ARGS',
    `${at}: an elbow arrow takes no bends — set "line" to curve, straight or auto with them`
  )
}

/** `layout` places the whole board again, so no path made by hand is kept. Says which were. */
function resetPaths(edges: CanvasEdge[]): string[] {
  const reset: string[] = []
  edges.forEach((edge, i) => {
    const props = changePath(edge.props, { kind: 'layout' })
    if (props === edge.props) return
    edges[i] = withProps(edge, props)
    reset.push(edge.id)
  })
  return reset
}

/**
 * Move the bends and runs of each arrow whose two shapes this call moved by the same amount. The
 * bends a call sets are where it wants them already.
 */
function movePaths(
  doc: CanvasDocument,
  nodes: readonly CanvasNode[],
  edges: CanvasEdge[],
  bendsSet: ReadonlySet<string>
): void {
  const byId = (list: readonly CanvasNode[]): Map<string, CanvasNode> =>
    new Map(list.map((n) => [n.id, n]))
  const was = byId(doc.nodes)
  const now = byId(nodes)
  const offset = (id: string): { x: number; y: number } | null => {
    const from = was.get(id)
    const to = now.get(id)
    return from && to ? { x: to.x - from.x, y: to.y - from.y } : null
  }
  const before = new Map(doc.edges.map((e) => [e.id, [e.source, e.target].sort().join('\0')]))
  edges.forEach((edge, i) => {
    // Only between the two shapes it joined before, whichever way round it goes now.
    if (
      bendsSet.has(edge.id) ||
      before.get(edge.id) !== [edge.source, edge.target].sort().join('\0')
    )
      return
    const source = offset(edge.source)
    const target = offset(edge.target)
    if (!source || !target) return
    const props = changePath(edge.props, { kind: 'moved', source, target })
    if (props !== edge.props) edges[i] = withProps(edge, props)
  })
}

/** `edge` with `props`, its `props` key left where it is in the file. */
function withProps(edge: CanvasEdge, props: Record<string, unknown> | undefined): CanvasEdge {
  const next = { ...edge }
  if (props === undefined) delete next.props
  else next.props = props
  return next
}

/**
 * Apply `ops` to `doc`, IN ORDER, all-or-nothing (§8.2, §8.3).
 *
 * Everything the verb creates is stamped `origin: "agent"` SERVER-SIDE, and a
 * caller-supplied `origin` is refused rather than overwritten (§4.4, rule 9):
 * an agent that can claim `"operator"` can launder its own output as human
 * feedback, and that distinction is the entire review loop.
 *
 * Referential integrity (rule 8) is checked against the document AS IT STANDS
 * after the preceding ops in the same call — so `add_node` then `add_edge` to
 * the id it just minted works, and `remove_node` then `update_node` on the same
 * id is `UNKNOWN_ID`.
 */
export function applyCanvasOps(input: ApplyCanvasOpsInput): ApplyCanvasOpsResult {
  const { doc, ops: rawOps, mintId, layout } = input
  const shapes = input.shapes ?? CANVAS_SHAPE_CATALOG
  const shapeNames = shapes.map((s) => s.name)
  const specFor = (name: string): CanvasShapeSpec | undefined =>
    input.shapes ? input.shapes.find((s) => s.name === name) : canvasShapeSpec(name)

  if (!Array.isArray(rawOps)) return deny('BAD_ARGS', 'ops must be an array')
  if (rawOps.length === 0 && !layout) {
    return deny('BAD_ARGS', 'ops must contain at least one op')
  }
  if (rawOps.length > MAX_CANVAS_OPS_PER_CALL) {
    return deny(
      'BAD_ARGS',
      `${rawOps.length} ops exceeds the cap of ${MAX_CANVAS_OPS_PER_CALL} per call`
    )
  }

  // The CLONE is what makes "no partial apply" structural rather than a
  // discipline: every mutation below lands here, and a refusal drops it.
  const nodes: CanvasNode[] = doc.nodes.map((n) => ({ ...n }))
  const edges: CanvasEdge[] = doc.edges.map((e) => ({ ...e }))
  const usedIds = new Set<string>([...nodes.map((n) => n.id), ...edges.map((e) => e.id)])

  const nextId = (prefix: 'n' | 'e'): string | CanvasVerbErr => {
    for (let attempt = 0; attempt < 1000; attempt++) {
      const candidate = mintId(prefix, attempt)
      if (typeof candidate === 'string' && candidate.length > 0 && !usedIds.has(candidate)) {
        usedIds.add(candidate)
        return candidate
      }
    }
    return deny('ID_MINT_FAILED', 'could not mint a unique id')
  }

  const applied: AppliedCanvasOp[] = []
  // S-3: the names this call gave its nodes. Never written to the file.
  const keys = new Map<string, string>()
  const idOf = (ref: string): string => keys.get(ref) ?? ref
  /** The arrows given bends by this call. */
  const bendsSet = new Set<string>()
  const aroundIds = (around: unknown): unknown =>
    Array.isArray(around) ? around.map((v) => (typeof v === 'string' ? idOf(v) : v)) : around
  /** Rule 8 for one end of an arrow, against the document as the preceding ops left it. */
  const refuseEnd = (
    ref: string,
    end: 'source' | 'target',
    at: string
  ): CanvasVerbErr | undefined => {
    const node = nodes.find((n) => n.id === idOf(ref))
    if (!node) {
      return deny('UNKNOWN_ID', `${at}: ${end} ${JSON.stringify(ref)} is not a node right now`)
    }
    if (isFrame(node)) {
      return deny('BAD_ARGS', `${at}: ${end} is a frame; an arrow goes to a node inside it`)
    }
    return undefined
  }

  for (let i = 0; i < rawOps.length; i++) {
    const raw = rawOps[i]
    const at = `ops[${i}]`
    if (!isRecord(raw)) return deny('BAD_ARGS', `${at} must be an object`)
    const name = raw.op
    if (!isCanvasOpName(name)) {
      return deny(
        'BAD_ARGS',
        `${at}: unknown op ${JSON.stringify(name)} — expected one of ${CANVAS_OP_NAMES.join(', ')}`
      )
    }
    // Rule 9 FIRST, and on every op: the refusal must name the real reason
    // rather than the generic "undeclared key" one it would otherwise hit.
    if ('origin' in raw) {
      return deny(
        'ORIGIN_NOT_ALLOWED',
        `${at}: "origin" is stamped by the server — this verb always writes origin "agent", and a caller-supplied origin is refused rather than overwritten`
      )
    }
    if ('by' in raw) return deny('BAD_PROPS', `${at}: ${NO_BY}`)
    const declared = OP_KEYS[name]
    const stray = Object.keys(raw).filter((k) => !declared.includes(k))
    if (stray.length > 0) {
      return deny(
        'BAD_ARGS',
        `${at}: ${name} does not take ${stray.map((k) => JSON.stringify(k)).join(', ')} — it takes ${declared.join(', ')}`
      )
    }

    if (layout && (raw.x !== undefined || raw.y !== undefined)) {
      return deny(
        'BAD_ARGS',
        `${at}: a call with "layout" places every node, so it takes no "x" or "y"`
      )
    }

    switch (name) {
      case 'add_node': {
        const shape = raw.shape
        if (typeof shape !== 'string' || shape.length === 0) {
          return deny('BAD_ARGS', `${at}: add_node requires a "shape"`)
        }
        const spec = specFor(shape)
        if (!spec) {
          // Rule 5: refused BY NAME, LISTING the valid set — a self-correcting
          // failure rather than a silent one.
          return deny(
            'UNKNOWN_SHAPE',
            `${at}: unknown shape ${JSON.stringify(shape)} — valid shapes are ${shapeNames.join(', ')}`
          )
        }
        const frame = spec.name === CANVAS_FRAME_SHAPE
        if (frame) {
          const sent = refuseFrameGeometry(raw, at)
          if (sent) return sent
        } else if ((raw.x === undefined) !== (raw.y === undefined)) {
          return deny('BAD_ARGS', `${at}: give both "x" and "y", or neither`)
        }
        const key = raw.key
        if (key !== undefined) {
          if (typeof key !== 'string' || key.length === 0) {
            return deny('BAD_ARGS', `${at}: "key" must be a non-empty string`)
          }
          if (usedIds.has(key) || keys.has(key)) {
            return deny(
              'BAD_ARGS',
              `${at}: "key" ${JSON.stringify(key)} is already a key of this call or an id on the board`
            )
          }
          // Reserved, so no id minted later can be the same word.
          usedIds.add(key)
        }
        const geo = checkGeometry(raw, at)
        if (geo) return geo
        if (raw.label !== undefined && typeof raw.label !== 'string') {
          return deny('BAD_ARGS', `${at}: "label" must be a string`)
        }
        let props: Record<string, unknown> | undefined
        if (raw.props !== undefined) {
          const checked = checkProps(spec, raw.props, at)
          if (isErr(checked)) return checked
          props = checked.props
        }
        if (raw.style !== undefined) {
          const checked = checkStyle(spec.style, `shape "${spec.name}"`, raw.style, at)
          if (isErr(checked)) return checked
          props = mergeNodeStyle(props, checked.style)
        }
        const extras = applyBoxFields(spec.name, raw, props, at)
        if (isErr(extras)) return extras
        props = extras.props
        let zIndex: number | undefined
        if (raw.zIndex !== undefined) {
          const checked = checkZIndex(raw.zIndex, at, false)
          if (isErr(checked)) return checked
          zIndex = checked.zIndex ?? undefined
        }
        let box: { x: number; y: number; width: number; height: number }
        if (frame) {
          const checked = checkAround(aroundIds(props?.around), nodes, undefined, at)
          if (isErr(checked)) return checked
          props = { ...props, around: checked.around }
          const sized = frameBox(checked.around, nodes, specFor)!
          // Around nodes still waiting for the layout there is no box yet: it is computed after.
          box = Object.values(sized).every(Number.isFinite)
            ? sized
            : { x: 0, y: 0, ...spec.defaultSize }
        } else {
          box = {
            x: (raw.x as number | undefined) ?? UNPLACED,
            y: (raw.y as number | undefined) ?? UNPLACED,
            ...nodeSize({
              shape: spec.name,
              label: raw.label as string | undefined,
              subtitle: props?.subtitle as string | undefined,
              icon: props?.icon !== undefined,
              fontSize: (props?.style as { fontSize?: string } | undefined)?.fontSize,
              width: raw.width as number | undefined,
              height: raw.height as number | undefined,
              defaultSize: spec.defaultSize,
              row: spec.name === CANVAS_BOX_SHAPE ? rowWidth(props) : 0
            })
          }
        }
        const id = nextId('n')
        if (isErr(id)) return id
        if (key !== undefined) keys.set(key as string, id)
        nodes.push({
          id,
          shape,
          ...box,
          ...(raw.label === undefined ? {} : { label: raw.label as string }),
          origin: 'agent',
          ...(zIndex === undefined ? {} : { zIndex }),
          ...(props === undefined ? {} : { props })
        })
        applied.push({ op: name, id })
        break
      }

      case 'add_edge': {
        for (const end of ['source', 'target'] as const) {
          const v = raw[end]
          if (typeof v !== 'string' || v.length === 0) {
            return deny('BAD_ARGS', `${at}: add_edge requires a "${end}"`)
          }
          const refused = refuseEnd(v, end, at)
          if (refused) return refused
        }
        if (raw.label !== undefined && typeof raw.label !== 'string') {
          return deny('BAD_ARGS', `${at}: "label" must be a string`)
        }
        if (raw.router !== undefined && typeof raw.router !== 'string') {
          return deny('BAD_ARGS', `${at}: "router" must be a string`)
        }
        let props: Record<string, unknown> | undefined
        if (raw.style !== undefined) {
          const checked = checkStyle(CANVAS_EDGE_STYLE, 'an edge', raw.style, at)
          if (isErr(checked)) return checked
          props = mergeNodeStyle(undefined, checked.style)
        }
        if (raw.path !== undefined) {
          const checked = checkCanvasPathPatch(raw.path)
          if ('code' in checked) return deny(checked.code, `${at}: ${checked.reason}`)
          props = mergeCanvasPath(props, checked.patch)
          const refused = refuseBendsOnElbow(checked.patch, props, at)
          if (refused) return refused
        }
        const id = nextId('e')
        if (isErr(id)) return id
        if (readCanvasPath(props).bends) bendsSet.add(id)
        edges.push({
          id,
          source: idOf(raw.source as string),
          target: idOf(raw.target as string),
          ...(raw.label === undefined ? {} : { label: raw.label as string }),
          origin: 'agent',
          ...(raw.router === undefined ? {} : { router: raw.router as string }),
          ...(props === undefined ? {} : { props })
        })
        applied.push({ op: name, id })
        break
      }

      case 'update_node': {
        const id = raw.id
        if (typeof id !== 'string' || id.length === 0) {
          return deny('BAD_ARGS', `${at}: update_node requires an "id"`)
        }
        const idx = nodes.findIndex((n) => n.id === id)
        if (idx < 0) return deny('UNKNOWN_ID', `${at}: no node ${JSON.stringify(id)}`)
        const fields = [
          'x',
          'y',
          'width',
          'height',
          'label',
          'props',
          'style',
          'zIndex',
          ...BOX_EXTRA_FIELDS
        ]
        const touched = fields.filter((k) => raw[k] !== undefined)
        if (touched.length === 0) {
          return deny('BAD_ARGS', `${at}: update_node needs at least one field to change`)
        }
        if (isFrame(nodes[idx])) {
          const sent = refuseFrameGeometry(raw, at)
          if (sent) return sent
        }
        const geo = checkGeometry(raw, at)
        if (geo) return geo
        if (raw.label !== undefined && typeof raw.label !== 'string') {
          return deny('BAD_ARGS', `${at}: "label" must be a string`)
        }
        let zIndex: number | null | undefined
        if (raw.zIndex !== undefined) {
          const checked = checkZIndex(raw.zIndex, at, true)
          if (isErr(checked)) return checked
          zIndex = checked.zIndex
        }
        const node = nodes[idx]
        let props: Record<string, unknown> | undefined = node.props
        let propsChanged = false
        if (raw.props !== undefined || raw.style !== undefined) {
          // Validated against the node's OWN shape — a node keeps its shape for
          // life; there is no `shape` field on `update_node` by design (§8.2).
          const spec = specFor(node.shape)
          if (!spec) {
            return deny(
              'UNKNOWN_SHAPE',
              `${at}: node ${JSON.stringify(id)} has unknown shape ${JSON.stringify(node.shape)} — valid shapes are ${shapeNames.join(', ')}`
            )
          }
          if (raw.props !== undefined) {
            const checked = checkProps(spec, raw.props, at)
            if (isErr(checked)) return checked
            // `props` REPLACES rather than merges: a merge has no way to express
            // "remove this key", and a silent merge is how stale props outlive
            // the shape that read them. What it keeps is what is not a prop:
            // `style` (T536 U3) and a box's extras, each written by fields of its own.
            const kept = ['style', ...BOX_EXTRA_KEYS].flatMap((k) =>
              node.props?.[k] === undefined ? [] : [[k, node.props[k]]]
            )
            const replaced = { ...checked.props, ...Object.fromEntries(kept) }
            props = replaced
            if (isFrame(node)) {
              const framed = checkAround(aroundIds(replaced.around), nodes, node.id, at)
              if (isErr(framed)) return framed
              props = { ...props, around: framed.around }
            }
            propsChanged = true
          }
          if (raw.style !== undefined) {
            const checked = checkStyle(spec.style, `shape "${spec.name}"`, raw.style, at)
            if (isErr(checked)) return checked
            props = mergeNodeStyle(props, checked.style)
            propsChanged = true
          }
        }
        const extraFields = BOX_EXTRA_FIELDS.some((k) => raw[k] !== undefined)
        if (extraFields) {
          const extras = applyBoxFields(node.shape, raw, props, at)
          if (isErr(extras)) return extras
          props = extras.props
          propsChanged = true
        }
        const next: CanvasNode = {
          ...node,
          ...(raw.x === undefined ? {} : { x: raw.x as number }),
          ...(raw.y === undefined ? {} : { y: raw.y as number }),
          ...(raw.width === undefined ? {} : { width: raw.width as number }),
          ...(raw.height === undefined ? {} : { height: raw.height as number }),
          ...(raw.label === undefined ? {} : { label: raw.label as string })
        }
        // Assigned (not spread) so an existing `props` keeps its key position in
        // the file, and removed only when the style merge emptied it.
        // A number sets `zIndex`, `null` removes it. Where the key lands in the file is
        // not decided here: serialization writes every node's keys in a fixed order
        // (`orderedNode` in canvas-core.ts).
        if (zIndex === null) delete next.zIndex
        else if (zIndex !== undefined) next.zIndex = zIndex
        if (propsChanged) {
          if (props === undefined) delete next.props
          else next.props = props
        }
        // Only a call that writes extras sizes for their row: the first one makes the box a
        // row higher, and any one of them may need it wider. A size the caller gave stays.
        if (extraFields) {
          const size = specFor(node.shape)?.defaultSize ?? { width: 0, height: 0 }
          if (raw.height === undefined && !hasBoxRow(node.props) && hasBoxRow(next.props)) {
            next.height = (node.height ?? size.height) + ROW_HEIGHT
          }
          const least = Math.ceil(rowWidth(next.props) / 2) * 2
          if (raw.width === undefined && least > (next.width ?? size.width)) next.width = least
        }
        nodes[idx] = next
        applied.push({ op: name, id })
        break
      }

      case 'update_edge': {
        const id = raw.id
        if (typeof id !== 'string' || id.length === 0) {
          return deny('BAD_ARGS', `${at}: update_edge requires an "id"`)
        }
        const idx = edges.findIndex((e) => e.id === id)
        if (idx < 0) return deny('UNKNOWN_ID', `${at}: no edge ${JSON.stringify(id)}`)
        const touched = ['source', 'target', 'label', 'router', 'style', 'path'].filter(
          (k) => raw[k] !== undefined
        )
        if (touched.length === 0) {
          return deny('BAD_ARGS', `${at}: update_edge needs at least one field to change`)
        }
        for (const key of ['label', 'router'] as const) {
          if (raw[key] !== undefined && typeof raw[key] !== 'string') {
            return deny('BAD_ARGS', `${at}: "${key}" must be a string`)
          }
        }
        // Moving an end takes what `add_edge` takes: a node id or a key of this call. A
        // repeated arrow and a loop are accepted here as they are there.
        const ends: { source?: string; target?: string } = {}
        for (const end of ['source', 'target'] as const) {
          const v = raw[end]
          if (v === undefined) continue
          if (typeof v !== 'string' || v.length === 0) {
            return deny('BAD_ARGS', `${at}: "${end}" must be a node id or a key of this call`)
          }
          const refused = refuseEnd(v, end, at)
          if (refused) return refused
          ends[end] = idOf(v)
        }
        // Both ends swapped is a reversal, as the pane's "Reverse arrow" makes it; what the
        // same op sends of `style` or `path` is applied to the arrow turned round.
        const { source, target } = edges[idx]
        const reversal = ends.source === target && ends.target === source && source !== target
        let props = reversal ? reverseArrow(edges[idx]).props : edges[idx].props
        const moved = (ends.source ?? source) !== source || (ends.target ?? target) !== target
        if (moved && !reversal) props = changePath(props, { kind: 'end' })
        if (raw.style !== undefined) {
          const checked = checkStyle(CANVAS_EDGE_STYLE, 'an edge', raw.style, at)
          if (isErr(checked)) return checked
          props = mergeNodeStyle(props, checked.style)
          if ('line' in checked.style) {
            const line = (checked.style.line ?? 'auto') as 'auto' | 'straight' | 'curve' | 'elbow'
            props = changePath(props, { kind: 'line', line })
          }
        }
        if (raw.path !== undefined) {
          const checked = checkCanvasPathPatch(raw.path)
          if ('code' in checked) return deny(checked.code, `${at}: ${checked.reason}`)
          props = mergeCanvasPath(props, checked.patch)
          const refused = refuseBendsOnElbow(checked.patch, props, at)
          if (refused) return refused
          if (checked.patch?.bends?.length) bendsSet.add(id)
        }
        // A label that goes takes its stored place with it.
        if (typeof raw.label === 'string' && raw.label.trim() === '') {
          props = mergeCanvasPath(props, { labelAt: null })
        }
        const nextEdge: CanvasEdge = {
          ...edges[idx],
          ...ends,
          ...(raw.label === undefined ? {} : { label: raw.label as string }),
          ...(raw.router === undefined ? {} : { router: raw.router as string })
        }
        // Assigned (not spread) so an existing `props` keeps its key position in
        // the file, and removed only when a merge emptied it.
        if (props === undefined) delete nextEdge.props
        else nextEdge.props = props
        edges[idx] = nextEdge
        applied.push({ op: name, id })
        break
      }

      case 'remove_node': {
        const id = raw.id
        if (typeof id !== 'string' || id.length === 0) {
          return deny('BAD_ARGS', `${at}: remove_node requires an "id"`)
        }
        const idx = nodes.findIndex((n) => n.id === id)
        if (idx < 0) return deny('UNKNOWN_ID', `${at}: no node ${JSON.stringify(id)}`)
        if (holdsTheirExtras(nodes[idx])) {
          return deny(
            'OPERATOR_OWNED',
            `${at}: node ${JSON.stringify(id)} holds a text, a link or a model of the operator's, so a session cannot remove it`
          )
        }
        nodes.splice(idx, 1)
        // CASCADE (§8.2): every edge touching the node goes with it, whatever
        // its origin. An edge cannot outlive its endpoint — a dangling edge is
        // a validation failure (§4.3), so "keep the operator's edge" is not an
        // option the schema offers.
        const cascadedEdges: string[] = []
        for (let e = edges.length - 1; e >= 0; e--) {
          if (edges[e].source === id || edges[e].target === id) {
            cascadedEdges.unshift(edges[e].id)
            edges.splice(e, 1)
          }
        }
        applied.push({ op: name, id, cascadedEdges })
        break
      }

      case 'remove_edge': {
        const id = raw.id
        if (typeof id !== 'string' || id.length === 0) {
          return deny('BAD_ARGS', `${at}: remove_edge requires an "id"`)
        }
        const idx = edges.findIndex((e) => e.id === id)
        if (idx < 0) return deny('UNKNOWN_ID', `${at}: no edge ${JSON.stringify(id)}`)
        edges.splice(idx, 1)
        applied.push({ op: name, id })
        break
      }

      case 'clear': {
        // Scoped to `origin: "agent"` DELIBERATELY (§8.2): "redraw my diagram"
        // is a real and common intent, and it must not be a foot-gun that takes
        // the human's annotations with it. An agent that genuinely wants an
        // empty canvas writes to a new `path`.
        const beforeNodes = nodes.length
        const beforeEdges = edges.length
        // A box holding something of the operator's stays too, whoever drew it.
        const theirs = nodes.filter(holdsTheirExtras).map((n) => n.id)
        const kept = nodes.filter((n) => n.origin !== 'agent' || holdsTheirExtras(n))
        const keptIds = new Set(kept.map((n) => n.id))
        nodes.splice(0, nodes.length, ...kept)
        // An operator edge whose endpoint was one of the agent's nodes cannot
        // survive it — same cascade reason as `remove_node` above.
        const keptEdges = edges.filter(
          (e) => e.origin !== 'agent' && keptIds.has(e.source) && keptIds.has(e.target)
        )
        edges.splice(0, edges.length, ...keptEdges)
        applied.push({
          op: name,
          removedNodes: beforeNodes - nodes.length,
          removedEdges: beforeEdges - edges.length,
          ...(theirs.length === 0 ? {} : { kept: theirs })
        })
        break
      }
    }
  }

  // S-3 runs once, on the board as it stands after every op.
  const direction = placeNodes(doc, nodes, edges, layout, specFor)
  // Arrows spec S-6: what the call did to the shapes, done to the paths shaped by hand.
  const pathsReset = layout ? resetPaths(edges) : undefined
  if (!layout) movePaths(doc, nodes, edges, bendsSet)

  // FINAL GATE: U1's validator is the authority on what a document is (origin,
  // duplicate ids, dangling edges, label length, node/edge caps). Running it
  // here — rather than re-deriving those rules above — is what guarantees the
  // verb and the pane can never disagree about a document.
  const validated = validateCanvasDocument({
    ...doc,
    ...(direction ? { meta: { ...doc.meta, layout: direction } } : {}),
    nodes: settleFrames(nodes, specFor),
    edges
  })
  if (!validated.ok) return deny(canvasVerbCode(validated.code), validated.error)
  const was = new Map(doc.nodes.map((n) => [n.id, n]))
  const final = validated.doc.nodes.filter((n) => !isFrame(n))
  return {
    ok: true,
    doc: validated.doc,
    applied,
    keys: Object.fromEntries(keys),
    ...(pathsReset ? { pathsReset } : {}),
    moved: final
      .filter((n) => {
        const old = was.get(n.id)
        return old !== undefined && (old.x !== n.x || old.y !== n.y)
      })
      .map((n) => n.id),
    overlaps: overlapsOf(layoutBoard(final, [], specFor).nodes)
  }
}

/** The catalog exactly as the ACK carries it (§8.1) — names, one-line
 *  descriptions, default sizes, (T536 U3) each shape's `style` table and (canvas
 *  map S-2) the `icons` of `box`, so one call teaches the whole vocabulary. */
export function canvasShapeCatalogAck(): {
  name: string
  description: string
  defaultSize: { width: number; height: number }
  style: Record<string, readonly CanvasStyleValue[]>
  icons?: readonly string[]
}[] {
  return CANVAS_SHAPE_CATALOG.map((s) => ({
    name: s.name,
    description: s.description,
    defaultSize: s.defaultSize,
    style: { ...s.style } as Record<string, readonly CanvasStyleValue[]>,
    ...(s.icons ? { icons: s.icons } : {})
  }))
}

/** T536 U5 — what an arrow's `style` takes, exactly as the ACK carries it
 *  (`edgeStyle`): key → allowed values. A shallow copy: a caller cannot add or drop
 *  keys on the table, but the value arrays are shared and must be treated as read-only. */
export function canvasEdgeStyleAck(): Record<string, readonly CanvasStyleValue[]> {
  return { ...CANVAS_EDGE_STYLE } as Record<string, readonly CanvasStyleValue[]>
}

export { canvasShapeNames }
