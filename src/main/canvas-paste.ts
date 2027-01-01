import { ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { basename, resolve } from 'node:path'
import { markdownKnownRoots } from './markdown-read'
import { canvasAssetsId, checkCanvasPathAllowed } from './canvas-read'
import { CANVAS_ASSET_MAX_BYTES, canvasAssetStem, imageExtForMime } from './canvas-assets'
import {
  MAX_CANVAS_BYTES,
  MAX_CANVAS_EDGES,
  MAX_CANVAS_NODES,
  serializeCanvasDocument,
  validateCanvasDocument,
  type CanvasDocument,
  type CanvasEdge,
  type CanvasNode
} from './canvas-core'
import { MAX_BOARD_COORDINATE } from './canvas-path'
import { canvasAssetsDir } from './mcp/canvas-ops'
import { buildCardAssetFilename, resolveCardAssetDestination } from './roadmap-core'
import { mkdirDataDir } from './data-dir'

/**
 * Canvas shapes S-4: the shapes a paste or a duplicate adds to a board (design.md §6, "Copy,
 * cut, paste and duplicate"). One call answers both. It makes the copies, checks that the board
 * stays within its limits and, for a paste, writes the images the board does not have yet: all
 * of them or none. The pane adds what the call answers and nothing else.
 *
 * A clipboard is hostile: anything on this computer can write it. Nothing in it is used before it
 * has passed the checks of a board file, and an image's name never reaches the disk; the name of
 * a written file is made here.
 */

export const CANVAS_CLIPBOARD_VERSION = 1
/** A pasted picture keeps its own limit of 6 (`canvas-ops.ts`); a paste of shapes writes more. */
export const MAX_PASTE_IMAGES = 20

/**
 * How far from the middle of a board, and how large, a shape from a clipboard or a duplicate may
 * be. A finite number is enough for a board file; far past this, moving it overflows and the
 * drawing breaks. It says nothing about which board files open.
 */
export const MAX_COPY_EXTENT = MAX_BOARD_COORDINATE

/** What a shape without a size takes up, to find the middle of a copy. */
const UNSIZED = { width: 132, height: 52 }
/** Save writes a size on every shape, its kind's default when it has none: none is wider. */
const WIDEST_DEFAULT = { width: 999, height: 999 }

export interface CanvasPoint {
  x: number
  y: number
}

export type CanvasPasteRequest = {
  /** The board as the pane holds it, unsaved work included. */
  board: CanvasDocument
  /** Every id a new element must not take. */
  taken: string[]
} & (
  | {
      kind: 'paste'
      /** The board's own file, which says where its `assets/` folder is. */
      path: string
      /** The clipboard entry, as it was read. */
      entry: string
      /** The point of the board the middle of the shapes goes to. */
      at: CanvasPoint
    }
  | {
      kind: 'duplicate'
      nodes: CanvasNode[]
      edges: CanvasEdge[]
      by: CanvasPoint
    }
)

export type CanvasPasteRefusal = 'broken' | 'full' | 'images' | 'image'

export type CanvasPasteResult =
  | {
      ok: true
      /** Bottom to top, without `zIndex`: they go above everything on the board. */
      nodes: CanvasNode[]
      edges: CanvasEdge[]
    }
  | { ok: false; reason: CanvasPasteRefusal }

interface Shapes {
  nodes: CanvasNode[]
  edges: CanvasEdge[]
}

/** An image the destination does not have, checked and ready to write. */
interface NewImage {
  src: string
  ext: string
  bytes: Buffer
}

class Refusal extends Error {
  constructor(readonly reason: CanvasPasteRefusal) {
    super(reason)
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function checkRoom(board: CanvasDocument, nodes: number, edges: number): void {
  if (board.nodes.length + nodes > MAX_CANVAS_NODES) throw new Refusal('full')
  if (board.edges.length + edges > MAX_CANVAS_EDGES) throw new Refusal('full')
}

// ── Places and sizes ────────────────────────────────────────────────────────

/** Every number of the shapes that says where something is or how large it is. */
function* places({ nodes, edges }: Shapes): Generator<unknown> {
  for (const node of nodes) yield* [node.x, node.y, node.width, node.height]
  for (const edge of edges) {
    const path = edge.props?.path
    if (!isObject(path)) continue
    if (Array.isArray(path.bends)) {
      for (const bend of path.bends) if (isObject(bend)) yield* [bend.x, bend.y]
    }
    if (Array.isArray(path.runs)) {
      for (const run of path.runs) if (isObject(run)) yield run.at
    }
  }
}

function checkExtent(shapes: Shapes): void {
  for (const value of places(shapes)) {
    // What is not a number is carried as it is; a number has to be one a board can draw.
    if (typeof value === 'number' && !(Math.abs(value) <= MAX_COPY_EXTENT)) {
      throw new Refusal('broken')
    }
  }
}

/** The moved copies, held to the rules of a board file before anything is written. */
function checkCopies(copies: Shapes): void {
  if (!validateCanvasDocument({ capycanvas: 1, meta: {}, ...copies }).ok) {
    throw new Refusal('broken')
  }
  checkExtent(copies)
}

// ── The clipboard entry ─────────────────────────────────────────────────────

interface Entry extends Shapes {
  assets: string
  images: Record<string, unknown>
}

function readEntry(text: string, board: CanvasDocument): Entry {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Refusal('broken')
  }
  if (!isObject(raw) || raw.version !== CANVAS_CLIPBOARD_VERSION) throw new Refusal('broken')
  const { nodes, edges = [], images = {}, assets } = raw
  if (!Array.isArray(nodes) || !Array.isArray(edges) || !isObject(images)) {
    throw new Refusal('broken')
  }
  if (nodes.length === 0) throw new Refusal('broken')
  // Counted before anything walks them.
  checkRoom(board, nodes.length, edges.length)
  const checked = validateCanvasDocument({ capycanvas: 1, meta: {}, nodes, edges })
  if (!checked.ok) throw new Refusal('broken')
  if (checked.doc.nodes.some((n) => n.shape === 'frame')) throw new Refusal('broken')
  // Before anything moves them: centring would bring an absurd place back into view.
  checkExtent(checked.doc)
  return {
    nodes: checked.doc.nodes,
    edges: checked.doc.edges,
    images,
    assets: typeof assets === 'string' ? assets : ''
  }
}

// ── Images ──────────────────────────────────────────────────────────────────

const PLAIN_NAME = /^[^/\\\p{Cc}]+$/u

const isPlainName = (name: string): boolean =>
  name !== '.' && name !== '..' && PLAIN_NAME.test(name)

/** The file name of an image `src` of the form `assets/<name>`. Nothing else is accepted. */
function assetName(src: unknown): string {
  if (typeof src !== 'string' || !src.startsWith('assets/')) throw new Refusal('broken')
  const name = src.slice('assets/'.length)
  let decoded: string
  try {
    decoded = decodeURIComponent(name)
  } catch {
    decoded = name
  }
  if (!isPlainName(name) || !isPlainName(decoded)) throw new Refusal('broken')
  return name
}

const starts = (bytes: Buffer, head: readonly number[], at = 0): boolean =>
  head.every((byte, i) => bytes[at + i] === byte)
const ascii = (text: string): number[] => [...Buffer.from(text, 'ascii')]

/** Are these bytes the kind their data URL says? */
const IS_KIND: Readonly<Record<string, (bytes: Buffer) => boolean>> = {
  '.png': (b) => starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  '.jpg': (b) => starts(b, [0xff, 0xd8, 0xff]),
  '.gif': (b) => starts(b, ascii('GIF87a')) || starts(b, ascii('GIF89a')),
  '.webp': (b) => starts(b, ascii('RIFF')) && starts(b, ascii('WEBP'), 8),
  '.bmp': (b) => starts(b, ascii('BM')),
  '.ico': (b) => starts(b, [0, 0, 1, 0]),
  '.svg': (b) => {
    const text = b
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .trimStart()
    return text.startsWith('<') && text.includes('<svg')
  }
}

const DATA_URL = /^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/

/** A data URL checked by the rules of a pasted picture: its kind and its size. */
function readImage(url: unknown): { ext: string; bytes: Buffer } {
  if (url === undefined) throw new Refusal('broken')
  // Four characters carry three bytes, so a longer text is too large before it is decoded.
  if (typeof url !== 'string' || url.length > CANVAS_ASSET_MAX_BYTES * 1.4) {
    throw new Refusal('image')
  }
  const parts = DATA_URL.exec(url)
  const ext = parts ? imageExtForMime(parts[1]) : null
  if (!parts || !ext) throw new Refusal('image')
  const bytes = Buffer.from(parts[2], 'base64')
  if (bytes.byteLength > CANVAS_ASSET_MAX_BYTES || !IS_KIND[ext](bytes)) {
    throw new Refusal('image')
  }
  return { ext, bytes }
}

const isFile = async (path: string): Promise<boolean> => {
  try {
    return (await fs.stat(path)).isFile()
  } catch {
    return false
  }
}

/**
 * The images of a paste that have to be written. One that came from this same `assets/` folder
 * and is still in it is used as it is.
 */
async function newImages(entry: Entry, path: string): Promise<NewImage[]> {
  const named = new Map<string, string>()
  for (const node of entry.nodes) {
    if (node.shape !== 'image') continue
    const src = node.props?.src
    named.set(src as string, assetName(src))
  }
  if (named.size === 0) return []
  const sameFolder = entry.assets === (await canvasAssetsId(path))
  const missing: string[] = []
  for (const [src, name] of named) {
    if (sameFolder && (await isFile(resolve(canvasAssetsDir(path), name)))) continue
    missing.push(src)
  }
  if (missing.length > MAX_PASTE_IMAGES) throw new Refusal('images')
  return missing.map((src) => ({
    src,
    ...readImage(Object.hasOwn(entry.images, src) ? entry.images[src] : undefined)
  }))
}

/** Free names in the board's `assets/`, made from the board's own name. */
async function* freeNames(
  path: string,
  ext: string,
  from: { index: number }
): AsyncGenerator<string> {
  const stem = canvasAssetStem(basename(path))
  for (let tries = 0; tries < 1000; tries++) {
    const name = buildCardAssetFilename(stem, from.index++, ext)
    if (!(await isFile(resolve(canvasAssetsDir(path), name)))) yield name
  }
}

/** The names the new images are expected to get, so the board's size can be measured first. */
async function plannedNames(path: string, images: readonly NewImage[]): Promise<string[]> {
  const from = { index: 1 }
  const names: string[] = []
  for (const image of images) {
    const next = await freeNames(path, image.ext, from).next()
    if (next.done) throw new Refusal('image')
    names.push(next.value)
  }
  return names
}

/**
 * Write every image or none. Each file is made with an exclusive create, so only files this call
 * made are removed when one fails, and an `assets/` folder it made goes with them.
 */
async function writeImages(path: string, images: readonly NewImage[]): Promise<string[]> {
  const folder = canvasAssetsDir(path)
  const roots = await markdownKnownRoots()
  if (!checkCanvasPathAllowed(path, roots).ok) throw new Refusal('image')
  const had = await fs
    .stat(folder)
    .then((s) => s.isDirectory())
    .catch(() => false)
  const written: string[] = []
  const names: string[] = []
  try {
    await mkdirDataDir(folder)
    const from = { index: 1 }
    for (const image of images) {
      let placed = false
      for await (const name of freeNames(path, image.ext, from)) {
        const target = resolveCardAssetDestination(folder, name)
        if (!target) throw new Refusal('image')
        let file: Awaited<ReturnType<typeof fs.open>>
        try {
          file = await fs.open(target, 'wx', 0o644)
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue
          throw err
        }
        written.push(target)
        try {
          await file.writeFile(image.bytes)
        } finally {
          await file.close()
        }
        names.push(name)
        placed = true
        break
      }
      if (!placed) throw new Refusal('image')
    }
    return names
  } catch {
    await Promise.all(written.map((target) => fs.rm(target, { force: true })))
    // Fails on a folder someone else has put a file in since, which then stays.
    if (!had) await fs.rmdir(folder).catch(() => {})
    throw new Refusal('image')
  }
}

// ── The copies ──────────────────────────────────────────────────────────────

/** Points the operator or a session kept in `props.path` move with the shapes. */
function movedProps(props: Record<string, unknown>, by: CanvasPoint): Record<string, unknown> {
  const path = props.path
  if (!isObject(path)) return props
  const next = { ...path }
  if (Array.isArray(path.bends)) {
    next.bends = path.bends.map((bend: unknown) =>
      isObject(bend) && isNumber(bend.x) && isNumber(bend.y)
        ? { ...bend, x: bend.x + by.x, y: bend.y + by.y }
        : bend
    )
  }
  if (Array.isArray(path.runs)) {
    next.runs = path.runs.map((run: unknown) =>
      isObject(run) && isNumber(run.at) && (run.axis === 'h' || run.axis === 'v')
        ? { ...run, at: run.at + (run.axis === 'h' ? by.y : by.x) }
        : run
    )
  }
  return { ...props, path: next }
}

/**
 * The copies a paste and a duplicate both add: new ids, the operator's own, moved by `by`, in
 * the order the originals stack. Everything else comes along as it is.
 */
function makeCopies(shapes: Shapes, taken: readonly string[], by: CanvasPoint): Shapes {
  const used = new Set(taken)
  const mint = (prefix: string): string => {
    let i = 1
    while (used.has(`${prefix}-${i}`)) i++
    used.add(`${prefix}-${i}`)
    return `${prefix}-${i}`
  }
  const ids = new Map<string, string>()
  // A stable sort: shapes without a `zIndex` keep the order they came in.
  const nodes = [...shapes.nodes]
    .sort((a, b) => (a.zIndex ?? 1) - (b.zIndex ?? 1))
    .map((node) => {
      const id = mint('n')
      ids.set(node.id, id)
      const { zIndex: _, ...rest } = node
      return {
        ...rest,
        id,
        x: node.x + by.x,
        y: node.y + by.y,
        origin: 'operator' as const
      }
    })
  const edges = shapes.edges.flatMap((edge) => {
    const source = ids.get(edge.source)
    const target = ids.get(edge.target)
    if (!source || !target) return []
    return [
      {
        ...edge,
        id: mint('e'),
        source,
        target,
        origin: 'operator' as const,
        ...(edge.props ? { props: movedProps(edge.props, by) } : {})
      }
    ]
  })
  return { nodes, edges }
}

/** The move that brings the middle of the shapes, arrows not counted, to `at`. */
function moveTo(nodes: readonly CanvasNode[], at: CanvasPoint): CanvasPoint {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const node of nodes) {
    left = Math.min(left, node.x)
    top = Math.min(top, node.y)
    right = Math.max(right, node.x + (node.width ?? UNSIZED.width))
    bottom = Math.max(bottom, node.y + (node.height ?? UNSIZED.height))
  }
  return { x: Math.round(at.x - (left + right) / 2), y: Math.round(at.y - (top + bottom) / 2) }
}

/** Would the file Save writes for the board with the copies still be a board? */
function checkSize(board: CanvasDocument, copies: Shapes): void {
  // A board with a stacking order of its own is saved with a `zIndex` on every shape.
  const ranked = board.nodes.some((n) => n.zIndex !== undefined)
  const nodes = [...board.nodes, ...copies.nodes.map((n) => ({ ...WIDEST_DEFAULT, ...n }))]
  const text = serializeCanvasDocument({
    ...board,
    nodes: ranked ? nodes.map((n, i) => ({ ...n, zIndex: i + 1 })) : nodes,
    edges: [...board.edges, ...copies.edges]
  })
  if (Buffer.byteLength(text, 'utf8') > MAX_CANVAS_BYTES) throw new Refusal('full')
}

const withSources = (copies: Shapes, sources: ReadonlyMap<string, string>): Shapes => ({
  ...copies,
  nodes: copies.nodes.map((node) => {
    const src = node.shape === 'image' ? sources.get(node.props?.src as string) : undefined
    return src === undefined ? node : { ...node, props: { ...node.props, src } }
  })
})

async function paste(request: Extract<CanvasPasteRequest, { kind: 'paste' }>): Promise<Shapes> {
  const { board, taken, at } = request
  if (!isNumber(at?.x) || !isNumber(at?.y) || typeof request.entry !== 'string') {
    throw new Refusal('broken')
  }
  const path = resolve(String(request.path))
  const entry = readEntry(request.entry, board)
  const images = await newImages(entry, path)
  const copies = makeCopies(entry, taken, moveTo(entry.nodes, at))
  checkCopies(copies)
  const sourcesFor = (names: readonly string[]): Map<string, string> =>
    new Map(images.map((image, i) => [image.src, `assets/${names[i]}`]))
  checkSize(board, withSources(copies, sourcesFor(await plannedNames(path, images))))
  if (images.length === 0) return copies
  return withSources(copies, sourcesFor(await writeImages(path, images)))
}

export async function pasteIntoCanvas(request: CanvasPasteRequest): Promise<CanvasPasteResult> {
  try {
    if (request.kind === 'duplicate') {
      checkRoom(request.board, request.nodes.length, request.edges.length)
      const copies = makeCopies(request, request.taken, request.by)
      checkCopies(copies)
      checkSize(request.board, copies)
      return { ok: true, ...copies }
    }
    return { ok: true, ...(await paste(request)) }
  } catch (err) {
    // Anything unforeseen is a clipboard this build cannot use: nothing is added.
    return { ok: false, reason: err instanceof Refusal ? err.reason : 'broken' }
  }
}

export function registerCanvasPasteHandlers(): void {
  ipcMain.handle('canvas:paste', (_e, request: CanvasPasteRequest) => pasteIntoCanvas(request))
}
