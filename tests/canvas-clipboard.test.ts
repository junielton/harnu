// Canvas shapes S-4: what the main process does with a clipboard before a board takes it. Run
// against a REAL temp directory: "nothing was added" is a claim about bytes on disk.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { promises as fs, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { pasteIntoCanvas, type CanvasPasteRequest } from '../src/main/canvas-paste'
import { canvasAssetsId } from '../src/main/canvas-read'
import { CANVAS_ASSET_MAX_BYTES } from '../src/main/canvas-assets'
import {
  MAX_CANVAS_BYTES,
  MAX_CANVAS_EDGES,
  MAX_CANVAS_NODES,
  serializeCanvasDocument,
  validateCanvasDocument,
  type CanvasDocument,
  type CanvasEdge,
  type CanvasNode
} from '../src/main/canvas-core'
import { realTmpdir } from './helpers/tmp'

vi.mock('electron', () => ({
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

vi.mock('../src/main/markdown-read', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/markdown-read')>()
  return {
    ...actual,
    markdownKnownRoots: async () => [(globalThis as Record<string, unknown>).__TEST_ROOT__]
  }
})

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
)
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1])
const url = (bytes: Buffer, mime = 'image/png'): string =>
  `data:${mime};base64,${bytes.toString('base64')}`

let dir: string
let canvas: string
let assetsDir: string

const node = (id: string, over: Partial<CanvasNode> = {}): CanvasNode => ({
  id,
  shape: 'box',
  x: 0,
  y: 0,
  width: 100,
  height: 40,
  origin: 'agent',
  ...over
})
const image = (id: string, src: string): CanvasNode => node(id, { shape: 'image', props: { src } })
const edge = (id: string, source: string, target: string, over: Partial<CanvasEdge> = {}) =>
  ({ id, source, target, origin: 'agent', ...over }) satisfies CanvasEdge

const board = (nodes: CanvasNode[] = [], edges: CanvasEdge[] = []): CanvasDocument => ({
  capycanvas: 1,
  meta: {},
  nodes,
  edges
})

interface Entry {
  version?: unknown
  copyId?: string
  assets?: string
  nodes?: unknown
  edges?: unknown
  images?: unknown
}
const entry = (over: Entry = {}): string =>
  JSON.stringify({
    version: 1,
    copyId: 'c-1',
    assets: 'another-folder',
    nodes: [node('n-1')],
    edges: [],
    images: {},
    ...over
  })

const paste = (
  text: string,
  onto: CanvasDocument = board(),
  at = { x: 0, y: 0 }
): ReturnType<typeof pasteIntoCanvas> =>
  pasteIntoCanvas({
    kind: 'paste',
    path: canvas,
    board: onto,
    taken: onto.nodes.map((n) => n.id).concat(onto.edges.map((e) => e.id)),
    entry: text,
    at
  })

/** Every byte of the board's folder: the board file and `assets/`, or that there is none. */
async function onDisk(): Promise<{ board: string; assets: string[] | null }> {
  let assets: string[] | null = null
  try {
    assets = await Promise.all(
      (await fs.readdir(assetsDir))
        .sort()
        .map(
          async (name) => `${name}:${(await fs.readFile(join(assetsDir, name))).toString('base64')}`
        )
    )
  } catch {
    assets = null
  }
  return { board: await fs.readFile(canvas, 'utf8'), assets }
}

async function refused(
  result: ReturnType<typeof pasteIntoCanvas>,
  reason: string,
  before: Awaited<ReturnType<typeof onDisk>>,
  what: string
): Promise<void> {
  expect(await result, what).toEqual({ ok: false, reason })
  expect(await onDisk(), what).toEqual(before)
}

beforeEach(async () => {
  dir = mkdtempSync(join(realTmpdir(), 'harnu-clip-'))
  ;(globalThis as Record<string, unknown>).__TEST_ROOT__ = dir
  canvas = join(dir, 'board.harnucanvas.json')
  assetsDir = join(dir, 'assets')
  await fs.writeFile(canvas, serializeCanvasDocument(board()))
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

describe('a paste into a board', () => {
  it('writes what it trusts', async () => {
    const result = await paste(
      entry({
        nodes: [image('n-1', 'assets/a.png'), image('n-2', 'assets/a.png'), node('n-3')],
        edges: [edge('e-1', 'n-1', 'n-3', { label: 'reads' })],
        images: { 'assets/a.png': url(PNG) }
      }),
      board([node('n-1')])
    )
    if (!result.ok) throw new Error(result.reason)
    // One file for the two shapes that draw it, under a name of this board's.
    const names = await fs.readdir(assetsDir)
    expect(names).toEqual(['board-1.png'])
    expect(await fs.readFile(join(assetsDir, 'board-1.png'))).toEqual(PNG)
    expect(result.nodes.map((n) => n.props?.src)).toEqual([
      'assets/board-1.png',
      'assets/board-1.png',
      undefined
    ])
    expect(result.nodes.map((n) => n.origin)).toEqual(['operator', 'operator', 'operator'])
    const ids = result.nodes.map((n) => n.id)
    expect(ids).not.toContain('n-1')
    expect(new Set(ids).size).toBe(3)
    expect(result.edges).toEqual([
      expect.objectContaining({
        source: ids[0],
        target: ids[2],
        label: 'reads',
        origin: 'operator'
      })
    ])
    expect(validateCanvasDocument(board(result.nodes, result.edges)).ok).toBe(true)
  })

  it('uses the file it has when the copy came from the same folder', async () => {
    await fs.mkdir(assetsDir)
    await fs.writeFile(join(assetsDir, 'a.png'), PNG)
    const same = entry({
      assets: await canvasAssetsId(join(dir, 'other.harnucanvas.json')),
      nodes: [image('n-1', 'assets/a.png')],
      images: { 'assets/a.png': url(PNG) }
    })
    const result = await paste(same)
    if (!result.ok) throw new Error(result.reason)
    expect(result.nodes[0].props?.src).toBe('assets/a.png')
    expect(await fs.readdir(assetsDir)).toEqual(['a.png'])

    // The file is gone since the copy: it is written again.
    await fs.rm(join(assetsDir, 'a.png'))
    const again = await paste(same)
    if (!again.ok) throw new Error(again.reason)
    expect(await fs.readdir(assetsDir)).toEqual(['board-1.png'])
  })

  it('refuses what it cannot trust', async () => {
    const before = await onDisk()
    const one = { 'assets/a.png': url(PNG) }

    const broken: [string, string][] = [
      ['not JSON', '{"version":1,'],
      ['not an object', '[]'],
      ['nested without end', '['.repeat(100_000) + ']'.repeat(100_000)],
      ['another version', entry({ version: 2 })],
      ['no nodes', entry({ nodes: undefined })],
      ['no shape at all', entry({ nodes: [] })],
      ['nodes that are not a list', entry({ nodes: {} })],
      ['a node without an origin', entry({ nodes: [{ ...node('n-1'), origin: undefined }] })],
      ['a node nowhere', entry({ nodes: [{ ...node('n-1'), x: 'here' }] })],
      ['two nodes with one id', entry({ nodes: [node('n-1'), node('n-1')] })],
      ['an arrow to nothing', entry({ edges: [edge('e-1', 'n-1', 'n-9')] })],
      ['a frame', entry({ nodes: [node('n-1', { shape: 'frame' })] })],
      [
        'props nested too deep',
        entry({
          nodes: [
            node('n-1', {
              props: JSON.parse(`{"a":${'['.repeat(60)}${']'.repeat(60)}}`) as Record<
                string,
                unknown
              >
            })
          ]
        })
      ],
      ['an image with no bytes', entry({ nodes: [image('n-1', 'assets/a.png')] })]
    ]
    for (const src of [
      '../a.png',
      'a.png',
      'assets/../a.png',
      'assets/..',
      'assets/.',
      'assets/',
      'assets/in/a.png',
      'assets\\a.png',
      'assets/a\\b.png',
      'assets/a\u0000.png',
      'assets/%2e%2e%2fa.png',
      'assets/..%2Fa.png',
      '/assets/a.png',
      'file:///assets/a.png',
      7
    ]) {
      broken.push([
        `src ${JSON.stringify(src)}`,
        entry({
          nodes: [image('n-1', src as string)],
          images: { [String(src)]: url(PNG) }
        })
      ])
    }
    for (const [what, text] of broken) await refused(paste(text), 'broken', before, what)

    const bad: [string, unknown][] = [
      ['bytes of another kind', url(JPEG)],
      ['not an image kind', url(PNG, 'text/html')],
      ['not a data URL', 'https://example.invalid/a.png'],
      ['not base64', 'data:image/png;base64,@@@@'],
      ['no bytes', 'data:image/png;base64,'],
      ['too large', url(Buffer.concat([PNG, Buffer.alloc(CANVAS_ASSET_MAX_BYTES)]))],
      ['not a string', { length: 3 }]
    ]
    for (const [what, payload] of bad) {
      const text = entry({
        nodes: [image('n-1', 'assets/ok.png'), image('n-2', 'assets/a.png')],
        images: { 'assets/ok.png': url(PNG), 'assets/a.png': payload }
      })
      await refused(paste(text), 'image', before, what)
    }

    const many = Array.from({ length: 21 }, (_, i) => `assets/p${i}.png`)
    await refused(
      paste(
        entry({
          nodes: many.map((src, i) => image(`n-${i}`, src)),
          images: Object.fromEntries(many.map((src) => [src, url(PNG)]))
        })
      ),
      'images',
      before,
      '21 images to write'
    )

    const fill = (n: number): CanvasNode[] => Array.from({ length: n }, (_, i) => node(`b-${i}`))
    await refused(
      paste(entry({ nodes: fill(MAX_CANVAS_NODES + 1) })),
      'full',
      before,
      'more shapes than a board may have'
    )
    await refused(
      paste(entry({ nodes: [node('n-1'), node('n-2')] }), board(fill(MAX_CANVAS_NODES - 1))),
      'full',
      before,
      'one shape too many for this board'
    )
    const arrows = Array.from({ length: MAX_CANVAS_EDGES }, (_, i) => edge(`f-${i}`, 'b-0', 'b-1'))
    await refused(
      paste(
        entry({ nodes: [node('n-1'), node('n-2')], edges: [edge('e-1', 'n-1', 'n-2')] }),
        board(fill(2), arrows)
      ),
      'full',
      before,
      'one arrow too many'
    )

    // A board under its size on disk by less than what the paste would add.
    const heavy = board(
      Array.from({ length: 1300 }, (_, i) => node(`h-${i}`, { label: 'x'.repeat(1700) }))
    )
    while (Buffer.byteLength(serializeCanvasDocument(heavy)) > MAX_CANVAS_BYTES - 500) {
      heavy.nodes.pop()
    }
    // It was cut to fit, so it is close to the limit and not past it.
    expect(heavy.nodes.length).toBeLessThan(1300)
    expect(Buffer.byteLength(serializeCanvasDocument(heavy))).toBeLessThan(MAX_CANVAS_BYTES)
    await refused(
      paste(
        entry({
          nodes: [
            image('n-1', 'assets/a.png'),
            node('n-2', { label: 'y'.repeat(2000) }),
            node('n-3', { label: 'y'.repeat(2000) })
          ],
          images: one
        }),
        heavy
      ),
      'full',
      before,
      'past the size of a board on disk'
    )

    // A board outside the known folders takes no image.
    ;(globalThis as Record<string, unknown>).__TEST_ROOT__ = join(dir, 'elsewhere')
    await refused(
      paste(entry({ nodes: [image('n-1', 'assets/a.png')], images: one })),
      'image',
      before,
      'a board outside the known folders'
    )
    ;(globalThis as Record<string, unknown>).__TEST_ROOT__ = dir
  })

  it('writes all the images or none', async () => {
    const two = entry({
      nodes: [image('n-1', 'assets/a.png'), image('n-2', 'assets/b.png')],
      images: { 'assets/a.png': url(PNG), 'assets/b.png': url(PNG) }
    })
    const open = fs.open.bind(fs)
    const failSecond = (): void => {
      let writes = 0
      vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
        const handle = await open(...args)
        if (args[1] === 'wx' && ++writes === 2) {
          handle.writeFile = async () => {
            throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
          }
        }
        return handle
      })
    }

    // No `assets/` folder yet: none is left behind.
    const before = await onDisk()
    failSecond()
    await refused(paste(two), 'image', before, 'the second write fails, new folder')
    vi.restoreAllMocks()

    // A folder with a file of this board's own: that file stays.
    await fs.mkdir(assetsDir)
    await fs.writeFile(join(assetsDir, 'board-1.png'), JPEG)
    const full = await onDisk()
    failSecond()
    await refused(paste(two), 'image', full, 'the second write fails, existing folder')
  })

  it('takes keys like __proto__ as data', async () => {
    const hostile = entry({ nodes: [node('n-1')] }).replace(
      '"origin":"agent"',
      '"origin":"agent","props":{"__proto__":{"polluted":true},"constructor":1},"__proto__":{"polluted":true}'
    )
    const result = await paste(hostile)
    if (!result.ok) throw new Error(result.reason)
    // Both keys come along, and neither reaches a prototype.
    expect(Object.keys(result.nodes[0].props ?? {}).sort()).toEqual(['__proto__', 'constructor'])
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(Object.prototype).not.toHaveProperty('polluted')
  })

  it('refuses a place or a size no board can hold, before it writes', async () => {
    const before = await onDisk()
    const images = { 'assets/a.png': url(PNG) }
    const picture = image('n-1', 'assets/a.png')

    // Both are finite numbers, so the validator of a board file takes them.
    for (const huge of [1e308, 1e39]) {
      for (const key of ['x', 'y', 'width', 'height'] as const) {
        const what = `${key} ${huge}`
        const alone = entry({ nodes: [{ ...picture, [key]: huge }], images })
        await refused(paste(alone), 'broken', before, `${what}, one shape`)
        const beside = entry({ nodes: [picture, node('n-2', { [key]: huge })], images })
        await refused(paste(beside), 'broken', before, `${what}, beside another`)
      }
    }
    for (const key of ['x', 'y'] as const) {
      const far = entry({ nodes: [picture, node('n-2', { [key]: -1e308 })], images })
      await refused(paste(far), 'broken', before, `${key} -1e308`)
    }
    // Where it is pasted can be the absurd one.
    const fine = entry({ nodes: [picture], images })
    await refused(paste(fine, board(), { x: 1e308, y: 0 }), 'broken', before, 'at 1e308')

    const paths: [string, unknown][] = [
      ['a bend', { bends: [{ x: 1e308, y: 0 }] }],
      ['a bend the other way', { bends: [{ x: 0, y: -1e39 }] }],
      ['a flat run', { runs: [{ axis: 'h', at: 1e308 }] }],
      ['an upright run', { runs: [{ axis: 'v', at: -1e39 }] }]
    ]
    for (const [what, path] of paths) {
      const bent = entry({
        nodes: [picture, node('n-2')],
        edges: [edge('e-1', 'n-1', 'n-2', { props: { path } })],
        images
      })
      await refused(paste(bent), 'broken', before, what)
    }
  })

  it('duplicates no further than a board can draw', async () => {
    const before = await onDisk()
    const duplicate = (
      nodes: CanvasNode[],
      edges: CanvasEdge[] = [],
      by = { x: 16, y: 16 }
    ): ReturnType<typeof pasteIntoCanvas> =>
      pasteIntoCanvas({
        kind: 'duplicate',
        board: board(nodes, edges),
        taken: nodes.map((n) => n.id),
        nodes,
        edges,
        by
      })
    await refused(duplicate([node('n-1', { x: 1e308 })]), 'broken', before, 'x')
    await refused(duplicate([node('n-1', { width: 1e39 })]), 'broken', before, 'width')
    await refused(duplicate([node('n-1')], [], { x: 1e308, y: 0 }), 'broken', before, 'the move')
    const bent = edge('e-1', 'n-1', 'n-2', { props: { path: { bends: [{ x: 1e39, y: 0 }] } } })
    await refused(duplicate([node('n-1'), node('n-2')], [bent]), 'broken', before, 'a bend')
    // Far out, but still a place a board can draw.
    expect(await duplicate([node('n-1', { x: 900_000, y: -900_000 })])).toMatchObject({
      ok: true
    })
  })

  it('a path moves along', async () => {
    const path = {
      bends: [
        { x: 10, y: 20, note: 'kept' },
        { x: -4, y: 6 }
      ],
      runs: [
        { axis: 'h', at: 50, moved: true },
        { axis: 'v', at: 30, moved: false }
      ],
      labelAt: 0.3,
      later: { deep: [1] }
    }
    const nodes = [node('n-1'), node('n-2', { x: 200, y: 100 })]
    const edges = [edge('e-1', 'n-1', 'n-2', { router: 'normal', props: { path, weight: 2 } })]
    const moved = (dx: number, dy: number): unknown => ({
      weight: 2,
      path: {
        ...path,
        bends: [
          { x: 10 + dx, y: 20 + dy, note: 'kept' },
          { x: -4 + dx, y: 6 + dy }
        ],
        runs: [
          { axis: 'h', at: 50 + dy, moved: true },
          { axis: 'v', at: 30 + dx, moved: false }
        ]
      }
    })

    // The shapes span 0..300 by 0..140: the middle is (150, 70), sent to (250, 110).
    const pasted = await paste(entry({ nodes, edges }), board(), { x: 250, y: 110 })
    if (!pasted.ok) throw new Error(pasted.reason)
    expect(pasted.nodes.map((n) => [n.x, n.y])).toEqual([
      [100, 40],
      [300, 140]
    ])
    expect(pasted.edges[0].props).toEqual(moved(100, 40))
    expect(pasted.edges[0].router).toBe('normal')

    const request: CanvasPasteRequest = {
      kind: 'duplicate',
      board: board(nodes, edges),
      taken: ['n-1', 'n-2', 'e-1'],
      nodes,
      edges,
      by: { x: 16, y: 16 }
    }
    const copied = await pasteIntoCanvas(request)
    if (!copied.ok) throw new Error(copied.reason)
    expect(copied.edges[0].props).toEqual(moved(16, 16))
    // What the copy was made from stays as it was.
    expect(edges[0].props).toEqual({ path, weight: 2 })
    expect(path.bends[0]).toEqual({ x: 10, y: 20, note: 'kept' })
    expect(path.runs[0].at).toBe(50)
  })

  it('a path this build cannot read is carried as it is', async () => {
    const odd = { bends: 'none', runs: [{ axis: 'z', at: 4 }, null], other: 1 }
    const result = await paste(
      entry({
        nodes: [node('n-1'), node('n-2')],
        edges: [edge('e-1', 'n-1', 'n-2', { props: { path: odd } })]
      }),
      board(),
      { x: 90, y: 90 }
    )
    if (!result.ok) throw new Error(result.reason)
    expect(result.edges[0].props).toEqual({ path: odd })
  })

  it('duplicates up to the limit of a board and no further', async () => {
    const full = board(Array.from({ length: MAX_CANVAS_NODES }, (_, i) => node(`b-${i}`)))
    const result = await pasteIntoCanvas({
      kind: 'duplicate',
      board: full,
      taken: full.nodes.map((n) => n.id),
      nodes: [full.nodes[0]],
      edges: [],
      by: { x: 16, y: 16 }
    })
    expect(result).toEqual({ ok: false, reason: 'full' })

    // An image this board cannot read, or with a `src` no paste would take, still duplicates.
    const odd = image('n-1', '../gone.png')
    const copied = await pasteIntoCanvas({
      kind: 'duplicate',
      board: board([odd]),
      taken: ['n-1'],
      nodes: [odd],
      edges: [],
      by: { x: 16, y: 16 }
    })
    if (!copied.ok) throw new Error(copied.reason)
    expect(copied.nodes[0].props).toEqual({ src: '../gone.png' })
    await expect(fs.stat(assetsDir)).rejects.toThrow()
  })
})
