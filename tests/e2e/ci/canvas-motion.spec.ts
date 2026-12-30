import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { launchApp } from './fixtures/launch-app'
import { plainBrowser, type PlainBrowser } from './fixtures/plain-browser'
import { connectMcp, type McpClient } from './fixtures/mcp-client'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { realTmpdir } from '../../helpers/tmp'

/**
 * The border of a shape moves, in the BUILT app (spec `docs/specs/2026-12-30-canvas-shapes/spec.md`,
 * S-3). Gestures are made with the real pointer and keyboard, what moves is read from what the
 * browser drew, and the exports are opened in a browser that has never heard of Harnu.
 *
 * Set `HARNU_MOTION_CAPTURES` to a directory to keep the exported files.
 *
 * Requires `VITE_HARNU_E2E=1 npm run build` first. NO `--remote-debugging-port` (see `launch-app.ts`).
 */

const WIDTH = 1600
const HEIGHT = 900
const STARTUP_TIMEOUT = 30_000
const CAPTURES = process.env.HARNU_MOTION_CAPTURES ?? ''

/** The arrow's moving dashes: 10 drawn, 14 empty, 24 board units in 1.1 s. */
const DASH = '10px, 14px'
const PERIOD = 24
const MS = 1100

interface Point {
  x: number
  y: number
}
interface Box extends Point {
  width: number
  height: number
}
interface SavedNode extends Box {
  id: string
  shape: string
  label?: string
  props?: { subtitle?: string; style?: Record<string, unknown> }
}
interface SavedDoc {
  capycanvas: number
  meta: Record<string, unknown>
  nodes: SavedNode[]
  edges: {
    id: string
    source: string
    target: string
    props?: { style?: Record<string, unknown> }
  }[]
}

let app: ElectronApplication
let page: Page
let userData: string
let folder: string
let boardPath = ''
let mcp: McpClient

// ── The boards ────────────────────────────────────────────────────────────────

const node = (
  id: string,
  shape: string,
  x: number,
  y: number,
  width: number,
  height: number,
  label: string,
  props?: SavedNode['props']
): SavedNode & { origin: string } => ({
  id,
  shape,
  x,
  y,
  width,
  height,
  label,
  origin: 'agent',
  ...(props ? { props } : {})
})

const edge = (
  id: string,
  source: string,
  target: string,
  style?: Record<string, unknown>
): SavedDoc['edges'][number] & { origin: string } => ({
  id,
  source,
  target,
  origin: 'agent',
  ...(style ? { props: { style } } : {})
})

const board = (nodes: SavedNode[], edges: SavedDoc['edges']): SavedDoc => ({
  capycanvas: 1,
  meta: { title: 'motion' },
  nodes,
  edges
})

const SHAPES = ['n-box', 'n-oval', 'n-diamond']

/** A dotted box with a subtitle, an ellipse, a diamond and an arrow. */
const byHand = (motion?: 'flow'): SavedDoc => {
  const style = (more: Record<string, unknown>): SavedNode['props'] => ({
    style: { ...more, ...(motion ? { motion } : {}) }
  })
  return board(
    [
      node('n-box', 'box', 0, 0, 180, 72, 'Plan', {
        subtitle: 'two hours',
        ...style({ tone: 'green', stroke: 'dotted', strokeWidth: 'bold' })
      }),
      node('n-oval', 'ellipse', 340, 0, 160, 72, 'Start', style({ tone: 'amber' })),
      node('n-diamond', 'diamond', 0, 180, 180, 100, 'Decide', style({ strokeWidth: 'thin' })),
      node('n-end', 'box', 340, 220, 132, 52, 'Ship')
    ],
    [edge('e-go', 'n-oval', 'n-end', motion ? { motion } : undefined)]
  )
}

/** Six moving arrows and four moving shapes: room for two of the shapes. */
const ARROWS = Array.from({ length: 6 }, (_, i) => i)
const MANY = board(
  [
    ...ARROWS.flatMap((i) => [
      node(`l${i}`, 'box', 0, i * 90, 100, 44, `Left ${i}`),
      node(`r${i}`, 'box', 360, i * 90, 100, 44, `Right ${i}`)
    ]),
    ...[
      node('s1', 'box', 560, 0, 160, 72, 'First'),
      node('s2', 'ellipse', 560, 110, 160, 80, 'Second'),
      node('s3', 'diamond', 560, 230, 180, 110, 'Third'),
      node('s4', 'box', 560, 380, 160, 72, 'Fourth')
    ].map((n) => ({ ...n, props: { style: { motion: 'flow' } } }))
  ],
  ARROWS.map((i) => edge(`f${i}`, `l${i}`, `r${i}`, { motion: 'flow' }))
)

// ── Specs ─────────────────────────────────────────────────────────────────────

test.describe('canvas moving borders (S-3)', () => {
  test.beforeAll(async () => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-ci-motion-'))
    folder = mkdtempSync(join(realTmpdir(), 'harnu-ci-motion-board-'))
    seedTranscript(userData, folder)
    app = await launchApp({ userData })
    page = await app.firstWindow()
    await openPane()
  })

  test.afterAll(async () => {
    // `exit`, not `close`: a board left with unsaved edits would raise the quit confirmation.
    const child = app?.process()
    if (child && child.exitCode === null) {
      const ended = new Promise<void>((resolve) => child.once('close', () => resolve()))
      await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
      await ended
    }
    await expect(() => {
      if (userData) rmSync(userData, { recursive: true, force: true })
      if (folder) rmSync(folder, { recursive: true, force: true })
    }).toPass({ timeout: 20_000 })
  })

  test('a border moves', async () => {
    test.setTimeout(90_000)
    await showBoard(byHand())
    const picked = [...SHAPES, 'e-go']
    await select(picked)
    const look = await looks()
    expect(look['n-box'].dash).toBe('2px, 3px')
    expect(await moving(picked)).toEqual([])

    await test.step('Motion makes the four move, in one undo step', async () => {
      await pick('flow')
      await expect.poll(() => moving(picked)).toEqual(picked)
      await expect(pane().getByTestId('canvas-prop-motion-flow')).toHaveAttribute(
        'aria-checked',
        'true'
      )
      await page.keyboard.press('Control+z')
      await expect.poll(() => moving(picked)).toEqual([])
      expect(await looks()).toEqual(look)
      await expect(pane().getByTestId('diagram-undo')).toBeDisabled()
      await page.keyboard.press('Control+Shift+z')
      await expect.poll(() => moving(picked)).toEqual(picked)
    })

    await test.step('the arrow’s dashes, clockwise, 24 in 1.1 s', async () => {
      for (const id of picked) {
        const line = lineOf(id)
        expect(await styleOf(line), id).toMatchObject({
          dash: DASH,
          animation: 'canvas-flow',
          duration: '1.1s',
          timing: 'linear',
          count: 'infinite'
        })
        // The dashes run the way the outline is drawn, and the offset falls: forwards.
        const { area, from, to } = await path(line)
        if (id === 'e-go') expect(from.y, 'from the ellipse to the box').toBeLessThan(to.y)
        else expect(area, `${id} is drawn clockwise on screen`).toBeGreaterThan(0)
        const { fallen, elapsed } = await offsets(line, 200)
        const expected = ((elapsed * PERIOD) / MS) % PERIOD
        expect(expected, 'time went by').toBeGreaterThan(3)
        expect(Math.abs(fallen - expected), `${id}: fell ${fallen} in ${elapsed} ms`).toBeLessThan(
          0.2
        )
      }
    })

    // Delta 1: the diamond has no tone, so while it moves it has the arrows' colour.
    const accent = (await styleOf(lineOf('e-go'))).stroke
    const movingLook = (id: string): Look => ({
      ...look[id],
      dash: DASH,
      ...(id === 'n-diamond' ? { stroke: accent } : {})
    })

    await test.step('with no tone the border takes the arrow’s colour', async () => {
      expect(look['n-diamond'].stroke, 'quiet while it stands').not.toBe(accent)
      expect((await styleOf(lineOf('n-diamond'))).stroke).toBe(accent)
      for (const id of ['n-box', 'n-oval']) {
        expect((await styleOf(lineOf(id))).stroke, `${id} keeps its tone`).toBe(look[id].stroke)
      }
    })

    await test.step('size, text, colour and thickness do not change', async () => {
      const now = await looks()
      for (const id of SHAPES) expect(now[id], id).toEqual(movingLook(id))
    })

    await test.step('after reopen the file and the screen agree', async () => {
      const doc = await saveAndRead()
      for (const n of doc.nodes) {
        const drawn = byHand().nodes.find((b) => b.id === n.id)!
        expect([n.x, n.y, n.width, n.height], n.id).toEqual([
          drawn.x,
          drawn.y,
          drawn.width,
          drawn.height
        ])
      }
      expect(flowIn(doc)).toEqual(picked)
      await reload()
      await expect.poll(() => moving(picked)).toEqual(picked)
      const reopened = await looks()
      for (const id of SHAPES) expect(reopened[id], id).toEqual(movingLook(id))
    })

    await test.step('None gives the dots back, in one undo step', async () => {
      await select(picked)
      await pick('none')
      await expect.poll(() => moving(picked)).toEqual([])
      expect(await looks()).toEqual(look)
      await page.keyboard.press('Control+z')
      await expect.poll(() => moving(picked)).toEqual(picked)
      await expect(pane().getByTestId('diagram-undo')).toBeDisabled()
      await page.keyboard.press('Control+Shift+z')
      await expect.poll(() => moving(picked)).toEqual([])
      const doc = await saveAndRead()
      expect(doc.nodes).toEqual(byHand().nodes)
      expect(flowIn(doc)).toEqual([])
      await reload()
      expect(await moving(picked)).toEqual([])
      expect(await looks()).toEqual(look)
    })
  })

  test('stands still on request', async () => {
    test.setTimeout(120_000)
    await showBoard(byHand('flow'))
    const all = [...SHAPES, 'e-go']
    await expect.poll(() => moving(all)).toEqual(all)
    const accent = (await styleOf(lineOf('e-go'))).stroke
    const svg = await exportSvg(join(folder, 'still.svg'))

    await page.emulateMedia({ reducedMotion: 'reduce' })
    try {
      await expect.poll(() => moving(all)).toEqual([])
      for (const id of all) {
        expect(await styleOf(lineOf(id)), id).toMatchObject({ dash: DASH, animation: 'none' })
        expect((await offsets(lineOf(id), 300)).fallen, id).toBe(0)
      }
      // Delta 1: standing still, the dashes keep the colour they move in.
      expect((await styleOf(lineOf('n-diamond'))).stroke).toBe(accent)
    } finally {
      await page.emulateMedia({ reducedMotion: null })
    }
    await expect.poll(() => moving(all)).toEqual(all)

    const areas = byHand().nodes.filter((n) => SHAPES.includes(n.id))
    // In a browser that reduces motion, and the same file in one that does not.
    for (const [switches, moves] of [
      [['--force-prefers-reduced-motion'], false],
      [[], true]
    ] as const) {
      const diff = await framesOf(
        svg,
        areas.map((n) => areaOf(svg, n)),
        [...switches]
      )
      if (moves) for (const n of diff.inside) expect(n).toBeGreaterThan(20)
      else expect(diff).toMatchObject({ inside: [0, 0, 0], outside: 0 })
    }
  })

  test('a border in the exports', async () => {
    test.setTimeout(150_000)
    await showBoard(MANY)
    const shapes = ['s1', 's2', 's3', 's4']
    const arrows = ARROWS.map((i) => `f${i}`)
    await expect.poll(() => moving([...shapes, ...arrows])).toEqual(['s1', 's2', ...arrows])
    const outlines = await Promise.all(shapes.map((id) => outlineOf(MANY, id)))
    // Delta 1: no shape here has a tone. The two that move have the arrows' colour.
    const accent = (await styleOf(lineOf('f0'))).stroke
    expect(outlines.map((o) => o.stroke === accent)).toEqual([true, true, false, false])

    const svg = await exportSvg(join(folder, 'many.svg'))

    await test.step('the SVG has the same colours as the pane', async () => {
      const { moves, stands } = await dashedStrokes(svg)
      expect(moves, 'two shapes and six arrows').toEqual(Array(8).fill(accent))
      expect(stands, 'past the limit').toEqual([outlines[2].stroke, outlines[3].stroke])
    })

    await test.step('the animated SVG moves the borders the pane moves', async () => {
      const shapeAreas = shapes.map((id) =>
        areaOf(
          svg,
          MANY.nodes.find((n) => n.id === id)!
        )
      )
      const rows = ARROWS.map((i) => areaOf(svg, { x: 96, y: i * 90 + 14, width: 268, height: 16 }))
      const diff = await framesOf(svg, [...shapeAreas, ...rows])
      expect(diff.inside.map((n) => n > 20)).toEqual([
        true,
        true,
        false,
        false,
        ...ARROWS.map(() => true)
      ])
      expect(diff.inside.slice(2, 4), 'past the limit: not one pixel').toEqual([0, 0])
      expect(diff.outside).toBe(0)
    })

    await test.step('the PNG shows them as dashes', async () => {
      const png = await exportPng(join(folder, 'many.png'))
      for (const [i, outline] of outlines.entries()) {
        await expectDashes(png.toString('base64'), svg, 2, outline, `PNG ${shapes[i]}`)
      }
    })

    await test.step('the picture a session gets shows them as dashes', async () => {
      const res = await mcp.send('view_canvas', { folder, path: boardPath })
      expect(res.isError, res.text).toBe(false)
      const picture = res.content.find((c) => c.type === 'image')!.data!
      const { scale } = JSON.parse(res.text) as { scale: number }
      keep('many-picture.png', Buffer.from(picture, 'base64'))
      for (const [i, outline] of outlines.entries()) {
        await expectDashes(picture, svg, scale, outline, `picture ${shapes[i]}`)
      }
    })
  })
})

// ── Helpers ───────────────────────────────────────────────────────────────────

const pane = (): Locator => page.getByTestId('diagram-pane')

const cell = (id: string): Locator => pane().locator(`g[data-cell-id="${id}"]`)

/** The line a cell is drawn with: a shape's body, an arrow's own path. */
const lineOf = (id: string): Locator =>
  id.startsWith('e') || id.startsWith('f')
    ? cell(id).locator('path[marker-end]')
    : cell(id).locator(':scope > :first-child')

const styleOf = (
  line: Locator
): Promise<{
  dash: string
  stroke: string
  width: string
  animation: string
  duration: string
  timing: string
  count: string
}> =>
  line.evaluate((el) => {
    const s = getComputedStyle(el)
    return {
      dash: s.strokeDasharray,
      stroke: s.stroke,
      width: s.strokeWidth,
      animation: s.animationName,
      duration: s.animationDuration,
      timing: s.animationTimingFunction,
      count: s.animationIterationCount
    }
  })

/** Which of `ids` have their line animated. */
async function moving(ids: readonly string[]): Promise<string[]> {
  const names = await Promise.all(ids.map(async (id) => (await styleOf(lineOf(id))).animation))
  return ids.filter((_, i) => names[i] === 'canvas-flow')
}

/** How far the dash offset fell between two moments, on the animation's own clock. */
const offsets = (line: Locator, wait: number): Promise<{ fallen: number; elapsed: number }> =>
  line.evaluate(
    async (el, args) => {
      const read = (): { at: number; offset: number } => ({
        at: document.timeline.currentTime as number,
        offset: parseFloat(getComputedStyle(el).strokeDashoffset)
      })
      const first = read()
      await new Promise((done) => setTimeout(done, args.wait))
      const second = read()
      const fallen = (first.offset - second.offset + args.period) % args.period
      return { fallen, elapsed: second.at - first.at }
    },
    { wait, period: PERIOD }
  )

/** The outline as drawn: its ends, and the signed area it encloses on screen (clockwise > 0). */
const path = (line: Locator): Promise<{ area: number; from: Point; to: Point }> =>
  line.evaluate((el) => {
    const shape = el as SVGGeometryElement
    const matrix = shape.getScreenCTM()!
    const length = shape.getTotalLength()
    const points = Array.from({ length: 65 }, (_, i) =>
      shape.getPointAtLength((length * i) / 64).matrixTransform(matrix)
    )
    let area = 0
    for (let i = 0; i < 64; i++) {
      area += (points[i].x * points[i + 1].y - points[i + 1].x * points[i].y) / 2
    }
    const xy = (p: DOMPoint): Point => ({ x: p.x, y: p.y })
    return { area, from: xy(points[0]), to: xy(points[64]) }
  })

interface Look extends Box {
  dash: string
  stroke: string
  strokeWidth: string
  text: Box[]
}

/** Where each shape and its text are drawn, and how its line looks. */
async function looks(): Promise<Record<string, Look>> {
  const read = async (id: string): Promise<[string, Look]> => {
    const line = lineOf(id)
    const { dash, stroke, width } = await styleOf(line)
    const drawn = await cell(id).evaluate((g) => {
      const box = (el: Element): Box => {
        const r = el.getBoundingClientRect()
        const round = (n: number): number => Math.round(n * 10) / 10
        return { x: round(r.x), y: round(r.y), width: round(r.width), height: round(r.height) }
      }
      return { ...box(g.firstElementChild!), text: [...g.querySelectorAll('text')].map(box) }
    })
    return [id, { ...drawn, dash, stroke, strokeWidth: width }]
  }
  return Object.fromEntries(await Promise.all(SHAPES.map(read)))
}

const flowIn = (doc: SavedDoc): string[] =>
  [...doc.nodes, ...doc.edges]
    .filter((c) => c.props?.style?.motion !== undefined)
    .map((c) => {
      expect(c.props!.style!.motion, c.id).toBe('flow')
      return c.id
    })

async function pick(motion: 'none' | 'flow'): Promise<void> {
  await pane().getByTestId(`canvas-prop-motion-${motion}`).click()
}

/** Click these cells, the first alone and the others with Shift. */
async function select(ids: readonly string[]): Promise<void> {
  await focusPane()
  await page.keyboard.press('Escape')
  for (const [i, id] of ids.entries()) {
    let at: Point
    if (id.startsWith('e')) {
      at = await lineOf(id).evaluate((el) => {
        const line = el as SVGPathElement
        const p = line.getPointAtLength(line.getTotalLength() / 2)
        const on = p.matrixTransform(line.getScreenCTM()!)
        return { x: on.x, y: on.y }
      })
    } else {
      // Inside every shape, clear of its ports.
      const box = await boxOf(lineOf(id))
      at = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.65 }
    }
    if (i > 0) await page.keyboard.down('Shift')
    await page.mouse.click(at.x, at.y)
    if (i > 0) await page.keyboard.up('Shift')
  }
  await expect
    .poll(() =>
      pane()
        .locator('.x6-node-selected, .x6-edge-selected')
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-cell-id') ?? '').sort())
    )
    .toEqual([...ids].sort())
}

async function boxOf(locator: Locator): Promise<Box> {
  let box: Box | null = null
  await expect
    .poll(async () => (box = await locator.boundingBox()), `${String(locator)} on screen`)
    .not.toBeNull()
  return box as unknown as Box
}

function keep(name: string, data: Buffer | string): void {
  if (!CAPTURES) return
  mkdirSync(CAPTURES, { recursive: true })
  writeFileSync(join(CAPTURES, name), data)
}

// ── Exports ───────────────────────────────────────────────────────────────────

/** The pane's Export menu, with the system's save dialog answered. */
async function exportTo(to: string, item: string, toast: string): Promise<Buffer> {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({
      canceled: false,
      filePath
    })) as typeof dialog.showSaveDialog
  }, to)
  await pane().getByTestId('diagram-export').click()
  await page.getByRole('menuitem', { name: item, exact: true }).click()
  await expect(page.getByText(toast, { exact: true }).first()).toHaveCount(1, {
    timeout: STARTUP_TIMEOUT
  })
  await expect.poll(() => existsSync(to), { timeout: STARTUP_TIMEOUT }).toBe(true)
  const data = readFileSync(to)
  keep(basename(to), data)
  return data
}

const exportSvg = async (to: string): Promise<string> =>
  (await exportTo(to, 'Save animated SVG…', 'SVG saved')).toString('utf8')
const exportPng = (to: string): Promise<Buffer> => exportTo(to, 'Save PNG…', 'PNG saved')

/** The file's own box, in board units. */
function viewBox(svg: string): Box {
  const [x, y, width, height] = /viewBox="([^"]+)"/.exec(svg)![1].split(' ').map(Number)
  return { x, y, width, height }
}

/** Where a board box falls on a page that shows the SVG at its own size, with a little around. */
function areaOf(svg: string, at: Box): Box {
  const view = viewBox(svg)
  return { x: at.x - view.x - 3, y: at.y - view.y - 3, width: at.width + 6, height: at.height + 6 }
}

async function serve(files: Record<string, string>): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => {
    const body = files[req.url ?? '']
    res.writeHead(body === undefined ? 404 : 200, {
      'content-type': req.url?.endsWith('.svg') ? 'image/svg+xml' : 'text/html; charset=utf-8',
      'content-security-policy':
        "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:"
    })
    res.end(body ?? '')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address() as { port: number }
  return { url: `http://127.0.0.1:${address.port}`, server }
}

/**
 * Show the SVG as an image in a browser of its own and compare two frames 300 ms apart: how many
 * pixels changed in each area, and outside all of them. A still file gives two frames that are the
 * same to the pixel, and the default border is only some 19 levels from its own fill in a dark
 * theme, so the bar for "changed" is low.
 */
async function framesOf(
  svg: string,
  areas: Box[],
  switches: string[] = []
): Promise<{ inside: number[]; outside: number }> {
  const { width, height } = viewBox(svg)
  const { url, server } = await serve({
    '/': `<!doctype html><body style="margin:0;overflow:hidden"><img src="/board.svg" style="display:block;width:${width}px;height:${height}px">`,
    '/board.svg': svg
  })
  let browser: PlainBrowser | undefined
  try {
    browser = await plainBrowser(`${url}/`, { width, height }, switches)
    const shot = (): Promise<Buffer> =>
      browser!.page.screenshot({ clip: { x: 0, y: 0, width, height }, scale: 'css' })
    const first = await shot()
    await browser.page.waitForTimeout(300)
    return await differing(first, await shot(), areas)
  } finally {
    await browser?.close()
    server.close()
  }
}

async function differing(
  a: Buffer,
  b: Buffer,
  areas: Box[]
): Promise<{ inside: number[]; outside: number }> {
  return page.evaluate(
    async (args) => {
      const load = async (data: string): Promise<ImageData> => {
        const img = new Image()
        img.src = `data:image/png;base64,${data}`
        await img.decode()
        const canvas = document.createElement('canvas')
        canvas.width = img.width
        canvas.height = img.height
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(img, 0, 0)
        return ctx.getImageData(0, 0, img.width, img.height)
      }
      const [one, two] = await Promise.all([load(args.a), load(args.b)])
      const inside = args.areas.map(() => 0)
      let outside = 0
      for (let i = 0; i < one.data.length; i += 4) {
        if (![0, 1, 2].some((c) => Math.abs(one.data[i + c] - two.data[i + c]) > 8)) continue
        const x = (i / 4) % one.width
        const y = Math.floor(i / 4 / one.width)
        const at = args.areas.findIndex(
          (r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height
        )
        if (at < 0) outside++
        else inside[at]++
      }
      return { inside, outside }
    },
    { a: a.toString('base64'), b: b.toString('base64'), areas }
  )
}

/** A shape's outline in board units, every half unit along it, and its stroke colour. */
async function outlineOf(doc: SavedDoc, id: string): Promise<{ points: Point[]; stroke: string }> {
  const at = doc.nodes.find((n) => n.id === id)!
  const local = await lineOf(id).evaluate((el) => {
    const shape = el as SVGGeometryElement
    const steps = Math.floor(shape.getTotalLength() * 2)
    return Array.from({ length: steps }, (_, i) => {
      const p = shape.getPointAtLength(i / 2)
      return { x: p.x, y: p.y }
    })
  })
  return {
    points: local.map((p) => ({ x: p.x + at.x, y: p.y + at.y })),
    stroke: (await styleOf(lineOf(id))).stroke
  }
}

/** The stroke of every dashed line in an exported SVG, the moving ones apart. */
function dashedStrokes(svg: string): Promise<{ moves: string[]; stands: string[] }> {
  return page.evaluate((text) => {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml')
    const found = { moves: [] as string[], stands: [] as string[] }
    for (const el of doc.querySelectorAll<SVGElement>('[style]')) {
      if (el.style.strokeDasharray.replace(/px|,/g, '').replace(/\s+/g, ' ') !== '10 14') continue
      const list = el.classList.contains('harnu-flow') ? found.moves : found.stands
      list.push(el.style.stroke)
    }
    return found
  }, svg)
}

/**
 * Walk the outline through a picture of the board: the stroke colour comes and goes, in runs of
 * 10 drawn and 14 empty.
 */
async function expectDashes(
  png: string,
  svg: string,
  scale: number,
  outline: { points: Point[]; stroke: string },
  what: string
): Promise<void> {
  const view = viewBox(svg)
  const on = await page.evaluate(
    async (args) => {
      const img = new Image()
      img.src = `data:image/png;base64,${args.png}`
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = img.width
      canvas.height = img.height
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(img, 0, 0)
      const pixels = ctx.getImageData(0, 0, img.width, img.height).data
      const stroke = args.stroke.match(/\d+/g)!.map(Number)
      const ground = [...pixels.slice(0, 3)]
      const far = (a: ArrayLike<number>, b: number[], i = 0): number =>
        Math.abs(a[i] - b[0]) + Math.abs(a[i + 1] - b[1]) + Math.abs(a[i + 2] - b[2])
      return args.points.map((p) => {
        const i = (Math.floor(p.y) * img.width + Math.floor(p.x)) * 4
        // Nearer the line's colour than the board's ground (and the shape's fill over it).
        return far(pixels, stroke, i) < far(pixels, ground, i) / 2
      })
    },
    {
      png,
      stroke: outline.stroke,
      points: outline.points.map((p) => ({
        x: (p.x - view.x) * scale,
        y: (p.y - view.y) * scale
      }))
    }
  )
  // Runs of the same answer, the two cut ends of the loop left out; a point is half a unit.
  const runs: { on: boolean; units: number }[] = []
  for (const is of on) {
    const last = runs[runs.length - 1]
    if (last?.on === is) last.units += 0.5
    else runs.push({ on: is, units: 0.5 })
  }
  const whole = runs.slice(1, -1)
  const median = (want: boolean): number => {
    const lengths = whole
      .filter((r) => r.on === want)
      .map((r) => r.units)
      .sort((a, b) => a - b)
    return lengths[Math.floor(lengths.length / 2)] ?? 0
  }
  const dashes = whole.filter((r) => r.on).length
  expect(dashes, `${what}: dashes round it`).toBeGreaterThanOrEqual(
    Math.floor(on.length / 2 / PERIOD) - 2
  )
  expect(Math.abs(median(true) - 10), `${what}: drawn ${median(true)}`).toBeLessThanOrEqual(2)
  expect(Math.abs(median(false) - 14), `${what}: empty ${median(false)}`).toBeLessThanOrEqual(2)
}

// ── The pane ──────────────────────────────────────────────────────────────────

function seedTranscript(home: string, cwd: string): void {
  const dir = join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(dir, { recursive: true })
  const sessionId = randomUUID()
  const line = {
    type: 'user',
    entrypoint: 'cli',
    cwd,
    sessionId,
    uuid: randomUUID(),
    timestamp: new Date().toISOString(),
    message: { role: 'user', content: 'Draw the board.' }
  }
  writeFileSync(join(dir, `${sessionId}.jsonl`), `${JSON.stringify(line)}\n`)
}

async function openPane(): Promise<void> {
  await expect
    .poll(
      () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()),
      { timeout: STARTUP_TIMEOUT }
    )
    .toBe(true)
  const folderRow = page.getByText(basename(folder), { exact: true }).first()
  await expect(folderRow).toBeVisible({ timeout: STARTUP_TIMEOUT })
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
    [WIDTH, HEIGHT]
  )
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(WIDTH)
  const status = (await page.evaluate(() =>
    (
      window as unknown as { api: { mcpSetEnabled(v: boolean): Promise<unknown> } }
    ).api.mcpSetEnabled(true)
  )) as { enabled: boolean; port: number }
  const cfg = JSON.parse(readFileSync(join(userData, 'harnu.mcp.json'), 'utf8')) as {
    mcpServers: Record<string, { headers?: Record<string, string> }>
  }
  const token = String(cfg.mcpServers.harnu?.headers?.Authorization ?? '').replace(/^Bearer /, '')
  mcp = await connectMcp(status.port, token)
  await mcp.call('adopt_folder', { folder })
  await expect
    .poll(async () => JSON.stringify(await mcp.call('get_fleet', {})), { timeout: STARTUP_TIMEOUT })
    .toContain(`"folderAlias":"${basename(folder)}"`)
  const drawn = await mcp.call('draw_canvas', {
    folder,
    ops: [{ op: 'add_node', shape: 'box', x: 0, y: 0 }]
  })
  expect(drawn.opened).toBe(true)
  boardPath = String(drawn.path)
  await folderRow.click()
  await expect(pane()).toBeVisible({ timeout: STARTUP_TIMEOUT })
  // Toasts stack over the lower right of the pane and would swallow a gesture there.
  await page.addStyleTag({
    content: '[role="region"][aria-live="polite"] { display: none !important; }'
  })
}

const readBoard = (): SavedDoc => JSON.parse(readFileSync(boardPath, 'utf8')) as SavedDoc

/** Put a board on disk, read it again and fit it: clean, with an empty history, in Select. */
async function showBoard(doc: SavedDoc): Promise<void> {
  await focusPane()
  await page.keyboard.press('Escape')
  await page.keyboard.press('v')
  if ((await pane().getByTestId('diagram-dirty-dot').count()) > 0) {
    await page.keyboard.press('Control+s')
    await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
  }
  writeFileSync(boardPath, JSON.stringify(doc, null, 2))
  await reload()
}

/** Read the file again and fit it. */
async function reload(): Promise<void> {
  const drawn = await pane().locator('g.x6-node').first().elementHandle()
  await pane().getByRole('button', { name: 'Reload canvas', exact: true }).click()
  await page.waitForFunction((el) => !el?.isConnected, drawn)
  await expect(pane().locator('g.x6-node')).toHaveCount(readBoard().nodes.length)
  await pane().getByRole('button', { name: 'Fit to view', exact: true }).click()
  await settled()
  await focusPane()
  await page.keyboard.press('Escape')
}

/** X6 draws in frames: wait until two reads in a row leave the board's markup as it was. */
async function settled(): Promise<void> {
  let last = ''
  await expect
    .poll(async () => {
      const now = await pane()
        .locator('.x6-graph-svg-viewport')
        .evaluate((el) => el.outerHTML)
      const stable = now === last
      last = now
      return stable
    })
    .toBe(true)
}

/** Put the keyboard on the board without touching it. */
async function focusPane(): Promise<void> {
  await pane()
    .getByTestId('diagram-canvas-host')
    .evaluate((el) => (el.parentElement as HTMLElement).focus())
}

async function saveAndRead(): Promise<SavedDoc> {
  await expect(pane().getByTestId('diagram-dirty-dot')).toBeVisible()
  await page.keyboard.press('Control+s')
  await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
  return readBoard()
}
