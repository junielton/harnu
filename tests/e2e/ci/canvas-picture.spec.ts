import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { launchApp } from './fixtures/launch-app'
import { connectMcp, type McpClient } from './fixtures/mcp-client'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { realTmpdir } from '../../helpers/tmp'

/**
 * Canvas map S-4 — the session sees the board, in the BUILT app: every `draw_canvas` answer carries
 * the picture and the problem list, and `view_canvas` draws a board off screen with the pane's own
 * code (spec `docs/specs/2026-12-22-canvas-map/spec.md`, AC-8, AC-14, AC-20, AC-23).
 *
 * The tests run in order: the first two need the app with no canvas pane open.
 *
 * Set `HARNU_PICTURE_CAPTURES` to a directory to keep the pictures the verbs returned.
 *
 * Requires `VITE_HARNU_E2E=1 npm run build` first: the flag compiles in the window hook the
 * comparison calls. NO `--remote-debugging-port` (see `launch-app.ts`).
 */

const WIDTH = 1600
const HEIGHT = 900
const STARTUP_TIMEOUT = 30_000
const CAPTURES = process.env.HARNU_PICTURE_CAPTURES ?? ''

type Point = { x: number; y: number }
interface Problem {
  kind: string
  ids: string[]
}
interface Picture {
  width: number
  height: number
  scale: number
}
/** Lines per label and route points per arrow, as drawn. */
interface Drawing {
  lines: Record<string, string[]>
  routes: Record<string, Point[]>
}

let app: ElectronApplication
let page: Page
let userData: string
let folder: string
let mcp: McpClient

// ── Verbs ─────────────────────────────────────────────────────────────────────

/** A verb that answers JSON first and, when it has a picture, the PNG after it. */
async function shown(
  name: 'draw_canvas' | 'view_canvas',
  args: Record<string, unknown>
): Promise<{ body: Record<string, unknown>; png: string | null }> {
  const res = await mcp.send(name, { folder, ...args })
  expect(res.isError, `${name} refused: ${res.text}`).toBe(false)
  const image = res.content.find((c) => c.type === 'image')
  if (image) expect(image.mimeType).toBe('image/png')
  return { body: JSON.parse(res.text) as Record<string, unknown>, png: image?.data ?? null }
}

/** The width and height a PNG says it has. */
function pngSize(base64: string): { width: number; height: number } {
  const bytes = Buffer.from(base64, 'base64')
  expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

function keep(name: string, base64: string): void {
  if (!CAPTURES) return
  mkdirSync(CAPTURES, { recursive: true })
  writeFileSync(join(CAPTURES, `${name}.png`), Buffer.from(base64, 'base64'))
}

// ── Boards written as files ───────────────────────────────────────────────────

const NOW = '2026-12-23T12:00:00.000Z'
const canvasDir = (): string => join(folder, '.harnu', 'out', 'canvas')

interface FileNode {
  id: string
  x: number
  y: number
  width?: number
  height?: number
  shape?: string
  label?: string
  props?: Record<string, unknown>
}
interface FileEdge {
  id: string
  source: string
  target: string
  label?: string
  router?: string
}

/** A board as the operator could have saved it: what is here is exactly what is drawn. */
function writeBoard(
  name: string,
  nodes: FileNode[],
  edges: FileEdge[],
  meta: Record<string, unknown> = {}
): string {
  mkdirSync(canvasDir(), { recursive: true })
  const path = join(canvasDir(), `${name}.harnucanvas.json`)
  const doc = {
    capycanvas: 1,
    meta: { createdAt: NOW, updatedAt: NOW, ...meta },
    nodes: nodes.map((n) => ({
      shape: 'box',
      width: 100,
      height: 50,
      label: n.id,
      origin: 'agent',
      ...n
    })),
    edges: edges.map((e) => ({ origin: 'agent', ...e }))
  }
  writeFileSync(path, JSON.stringify(doc, null, 2))
  return `.harnu/out/canvas/${name}.harnucanvas.json`
}

/** A solid-colour PNG, built here so the spec holds no binary fixture. */
function solidPng(width: number, height: number, [r, g, b]: number[]): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const out = Buffer.alloc(data.length + 12)
    out.writeUInt32BE(data.length, 0)
    out.write(type, 4, 'ascii')
    data.copy(out, 8)
    out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)) >>> 0, data.length + 8)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.from([0, ...Array.from({ length: width }, () => [r, g, b]).flat()])
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/** How many pixels of a picture are each colour test, read back in the page. */
async function pixels(base64: string): Promise<{ magenta: number; red: number; colours: number }> {
  return page.evaluate(async (data) => {
    const img = new Image()
    img.src = `data:image/png;base64,${data}`
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.width
    canvas.height = img.height
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    const all = ctx.getImageData(0, 0, img.width, img.height).data
    let magenta = 0
    let red = 0
    const colours = new Set<number>()
    for (let i = 0; i < all.length; i += 4) {
      const [r, g, b] = [all[i], all[i + 1], all[i + 2]]
      if (r > 240 && g < 15 && b > 240) magenta++
      if (r > g + 60 && r > b + 60) red++
      colours.add((r << 16) | (g << 8) | b)
    }
    return { magenta, red, colours: colours.size }
  }, base64)
}

// ── What the pane drew ────────────────────────────────────────────────────────

/** The same reading the picture's own function makes, taken from the pane's DOM. */
async function paneDrawing(): Promise<Drawing> {
  return page.evaluate(() => {
    const pane = document.querySelector('[data-testid="diagram-pane"]')!
    const lines: Record<string, string[]> = {}
    for (const cell of pane.querySelectorAll('g.x6-cell')) {
      lines[cell.getAttribute('data-cell-id')!] = [...cell.querySelectorAll('text')].flatMap(
        (text) => {
          const spans = [...text.querySelectorAll(':scope > tspan')]
          return (spans.length ? spans : [text]).map((el) => el.textContent ?? '')
        }
      )
    }
    const routes: Record<string, { x: number; y: number }[]> = {}
    for (const edge of pane.querySelectorAll('g.x6-edge')) {
      const d = edge.querySelectorAll('path')[1].getAttribute('d') ?? ''
      routes[edge.getAttribute('data-cell-id')!] = [...d.matchAll(/[MLCQ]([^MLCQZ]*)/g)].map(
        ([, body]) => {
          const nums = body
            .trim()
            .split(/[\s,]+/)
            .map(Number)
          return { x: nums[nums.length - 2], y: nums[nums.length - 1] }
        }
      )
    }
    return { lines, routes }
  })
}

/** The function `view_canvas` draws with, called in the window on the same file. */
async function offScreenDrawing(path: string): Promise<Drawing> {
  return page.evaluate(async (file) => {
    const w = window as unknown as {
      api: { canvasRead(p: string): Promise<{ ok: boolean; path: string; doc: unknown }> }
      __harnuCanvasPicture(a: { doc: unknown; dir: string }): Promise<Drawing>
    }
    const read = await w.api.canvasRead(file)
    const dir = read.path.slice(0, read.path.lastIndexOf('/'))
    const { lines, routes } = await w.__harnuCanvasPicture({ doc: read.doc, dir })
    return { lines, routes }
  }, path)
}

// ── Specs ─────────────────────────────────────────────────────────────────────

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

async function connect(): Promise<void> {
  await expect
    .poll(
      () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()),
      { timeout: STARTUP_TIMEOUT }
    )
    .toBe(true)
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
    [WIDTH, HEIGHT]
  )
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
}

test.describe.configure({ mode: 'serial' })

test.describe('canvas boards: the session sees the board (canvas map S-4)', () => {
  test.beforeAll(async () => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-ci-picture-'))
    folder = mkdtempSync(join(realTmpdir(), 'harnu-ci-picture-board-'))
    seedTranscript(userData, folder)
    app = await launchApp({ userData })
    page = await app.firstWindow()
    await connect()
  })

  test.afterAll(async () => {
    await app?.close()
    // The app's `claude -p /usage` probe can outlive it and write into the profile while it is
    // being removed, so the removal is retried until nothing lands in between.
    await expect(() => {
      if (userData) rmSync(userData, { recursive: true, force: true })
      if (folder) rmSync(folder, { recursive: true, force: true })
    }).toPass({ timeout: 20_000 })
  })

  test('every drawing shows itself', async () => {
    const first = await shown('draw_canvas', {
      path: '.harnu/out/canvas/shows.harnucanvas.json',
      open: false,
      ops: [{ op: 'add_node', shape: 'box', x: 0, y: 0, label: 'Plan' }]
    })
    expect(first.png, 'the picture comes with the answer').not.toBeNull()
    const picture = first.body.picture as Picture
    expect(first.body.problems).toEqual([])
    expect(first.body).not.toHaveProperty('pictureError')
    expect(pngSize(first.png!)).toEqual({ width: picture.width, height: picture.height })
    expect(picture.scale, 'a small board is not blown up past 2').toBe(2)

    // The next call's picture is of the board as that call left it.
    const second = await shown('draw_canvas', {
      path: '.harnu/out/canvas/shows.harnucanvas.json',
      open: false,
      ops: [{ op: 'add_node', shape: 'box', x: 400, y: 0, label: 'Build' }]
    })
    expect((second.body.picture as Picture).width).toBeGreaterThan(picture.width)
    keep('shows', second.png!)
  })

  test('matches the pane', async () => {
    const rel = writeBoard(
      'match',
      [
        {
          id: 'long',
          x: 0,
          y: 0,
          width: 150,
          height: 90,
          label: 'Read every reviewer comment on the pull request and sort them'
        },
        {
          id: 'ask',
          x: 260,
          y: 0,
          width: 160,
          height: 120,
          shape: 'diamond',
          label: 'Is it a real defect?'
        },
        {
          id: 'oval',
          x: 520,
          y: 0,
          width: 140,
          height: 90,
          shape: 'ellipse',
          label: 'Ship the fix to the branch'
        },
        {
          id: 'sub',
          x: 780,
          y: 0,
          width: 200,
          height: 72,
          label: 'Check',
          props: { icon: 'code', subtitle: 'another session reads the whole change' }
        },
        { id: 'in', x: 40, y: 300, width: 160, height: 56, label: 'Write the test' },
        { id: 'out', x: 520, y: 300, width: 160, height: 56, label: 'Report' },
        {
          id: 'frame',
          x: 20,
          y: 260,
          width: 200,
          height: 116,
          shape: 'frame',
          label: 'At the same time',
          props: { around: ['in'] }
        }
      ],
      [
        { id: 'e1', source: 'long', target: 'ask' },
        { id: 'e2', source: 'ask', target: 'oval', label: 'yes' },
        { id: 'e3', source: 'oval', target: 'sub' },
        { id: 'e4', source: 'long', target: 'in' },
        { id: 'e5', source: 'in', target: 'out' },
        { id: 'e6', source: 'out', target: 'ask', label: 'again' }
      ]
    )

    // With no canvas pane open: the verb answers, and its function says what it drew.
    await expect(page.getByTestId('diagram-pane')).toHaveCount(0)
    const viewed = await shown('view_canvas', { path: rel })
    keep('match', viewed.png!)
    // Opaque to its edges: rounding to whole pixels leaves no see-through row.
    const edge = await page.evaluate(async (data) => {
      const image = new Image()
      image.src = `data:image/png;base64,${data}`
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const paint = canvas.getContext('2d')!
      paint.drawImage(image, 0, 0)
      const { data: rgba } = paint.getImageData(0, 0, image.width, image.height)
      let lowest = 255
      for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) {
          const rim = x === 0 || y === 0 || x === image.width - 1 || y === image.height - 1
          if (rim) lowest = Math.min(lowest, rgba[(y * image.width + x) * 4 + 3])
        }
      }
      return lowest
    }, viewed.png!)
    expect(edge, 'the lowest alpha on the rim').toBe(255)
    const off = await offScreenDrawing(join(folder, rel))

    await mcp.call('open_file', { folder, path: join(folder, rel) })
    await page.getByText(basename(folder), { exact: true }).first().click()
    await expect(page.getByTestId('diagram-pane')).toBeVisible({ timeout: STARTUP_TIMEOUT })
    await expect(page.locator('[data-testid="diagram-pane"] g.x6-node')).toHaveCount(7)

    // Every label breaks into the same lines.
    await expect.poll(async () => (await paneDrawing()).lines).toEqual(off.lines)
    expect(off.lines.long.length, 'a label that wraps').toBeGreaterThan(1)

    // Every arrow takes the same way, within 1 board unit.
    const pane = await paneDrawing()
    expect(Object.keys(off.routes).sort()).toEqual(['e1', 'e2', 'e3', 'e4', 'e5', 'e6'])
    for (const [id, points] of Object.entries(off.routes)) {
      expect(pane.routes[id].length, `${id}: points`).toBe(points.length)
      points.forEach((p, i) => {
        expect(
          Math.hypot(p.x - pane.routes[id][i].x, p.y - pane.routes[id][i].y),
          `${id}[${i}]`
        ).toBeLessThanOrEqual(1)
      })
    }
  })

  test('names each problem', async () => {
    const rows = writeBoard(
      'problems',
      [
        // label-cut
        {
          id: 'cut',
          x: 0,
          y: 0,
          width: 80,
          height: 32,
          label: 'This label is far too long to fit in a box this small, by a lot'
        },
        // overlap
        { id: 'o1', x: 300, y: 0, width: 160, height: 56 },
        { id: 'o2', x: 400, y: 20, width: 160, height: 56 },
        // text-collision: a text with no shape around it, over a box
        {
          id: 'tx',
          x: 700,
          y: 12,
          width: 220,
          height: 24,
          shape: 'text',
          label: 'a note that runs over the box'
        },
        { id: 'tb', x: 760, y: 0, width: 100, height: 56 },
        // arrow-crosses-node
        { id: 'a1', x: 0, y: 200 },
        { id: 'c1', x: 200, y: 200 },
        { id: 'b1', x: 400, y: 200 },
        // stranger-in-frame
        {
          id: 'fr',
          x: 700,
          y: 180,
          width: 400,
          height: 140,
          shape: 'frame',
          label: 'Phase',
          props: { around: ['in1'] }
        },
        { id: 'in1', x: 720, y: 220 },
        { id: 's1', x: 960, y: 220 },
        // shared-end: two arrows along one line, there and back
        { id: 'h1', x: 0, y: 420 },
        { id: 'h2', x: 300, y: 420 },
        // arrows-overlap: two unrelated arrows that both run under their nodes
        { id: 'p1', x: 600, y: 420 },
        { id: 'p2', x: 800, y: 420 },
        { id: 'q1', x: 1000, y: 420 },
        { id: 'q2', x: 1200, y: 420 },
        // arrow-crosses-label: an arrow through a frame's name
        {
          id: 'fn',
          x: -10,
          y: 740,
          width: 320,
          height: 130,
          shape: 'frame',
          label: 'A phase with a long name',
          props: { around: ['inn'] }
        },
        { id: 'u', x: 0, y: 620 },
        { id: 'inn', x: 0, y: 800 },
        // backwards: right to left in one row
        { id: 'l1', x: 1500, y: 620 },
        { id: 'r1', x: 1800, y: 620 },
        // small-text: a board too wide to show at its own size
        { id: 'far', x: 2400, y: 0 }
      ],
      [
        { id: 'x-cross', source: 'a1', target: 'b1', router: 'normal' },
        { id: 'x-there', source: 'h1', target: 'h2', router: 'normal' },
        { id: 'x-back', source: 'h2', target: 'h1', router: 'normal' },
        { id: 'x-run1', source: 'p1', target: 'q1', router: 'oneSide' },
        { id: 'x-run2', source: 'p2', target: 'q2', router: 'oneSide' },
        { id: 'x-name', source: 'u', target: 'inn', router: 'normal' },
        { id: 'x-left', source: 'r1', target: 'l1', router: 'normal' }
      ]
    )
    const res = await shown('view_canvas', { path: rows })
    keep('problems', res.png!)
    const problems = res.body.problems as Problem[]
    const named = problems.map((p) => `${p.kind} ${[...p.ids].sort().join(' ')}`.trim())
    for (const expected of [
      'label-cut cut',
      'overlap o1 o2',
      'text-collision tb tx',
      'arrow-crosses-node c1 x-cross',
      'stranger-in-frame fr s1',
      'shared-end x-back x-there',
      'arrows-overlap x-run1 x-run2',
      'arrow-crosses-label fn x-name',
      'backwards x-left',
      'small-text'
    ]) {
      expect(named, expected).toContain(expected)
    }
    expect([...new Set(problems.map((p) => p.kind))].sort()).toHaveLength(10)
    expect((res.body as { scale: number }).scale).toBeLessThan(1)

    // With `ids`, only the problems of those nodes, and the picture is of their area.
    const zoom = await shown('view_canvas', { path: rows, ids: ['o1'] })
    expect(zoom.body.problems).toEqual([{ kind: 'overlap', ids: ['o1', 'o2'] }])
    expect((zoom.body as { scale: number }).scale).toBe(2)
    keep('problems-zoom', zoom.png!)
    expect(await mcp.callRefused('view_canvas', { folder, path: rows, ids: ['nope'] })).toContain(
      'UNKNOWN_ID'
    )

    // A down board: an arrow that goes up is backwards.
    const down = writeBoard(
      'down',
      [
        { id: 'low', x: 0, y: 300 },
        { id: 'high', x: 0, y: 0 }
      ],
      [{ id: 'x-up', source: 'low', target: 'high', router: 'normal' }],
      { layout: 'down' }
    )
    expect((await shown('view_canvas', { path: down })).body.problems).toEqual([
      { kind: 'backwards', ids: ['x-up'] }
    ])

    // A clean board has none.
    const clean = writeBoard(
      'clean',
      [
        { id: 'one', x: 0, y: 0 },
        { id: 'two', x: 240, y: 0 }
      ],
      [{ id: 'x-ok', source: 'one', target: 'two', label: 'then' }]
    )
    expect((await shown('view_canvas', { path: clean })).body.problems).toEqual([])
  })

  test('draws with the window hidden', async () => {
    mkdirSync(join(canvasDir(), 'assets'), { recursive: true })
    writeFileSync(join(canvasDir(), 'assets', 'magenta.png'), solidPng(64, 48, [255, 0, 255]))
    const rel = writeBoard(
      'hidden',
      [
        {
          id: 'card',
          x: 0,
          y: 0,
          width: 240,
          height: 120,
          shape: 'harnu/mockup-card',
          label: 'Checkout',
          props: {
            title: 'Checkout',
            subtitle: 'the payment step',
            status: 'blocked',
            body: 'Waits for the key.'
          }
        },
        {
          id: 'pic',
          x: 320,
          y: 0,
          width: 128,
          height: 96,
          shape: 'image',
          label: 'shot',
          props: { src: 'assets/magenta.png' }
        }
      ],
      [{ id: 'e', source: 'card', target: 'pic' }]
    )

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide())
    expect(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())
    ).toBe(false)
    try {
      const all = await shown('view_canvas', { path: rel })
      keep('hidden', all.png!)
      const picture = all.body as unknown as Picture
      // The image node, drawn: its 128×96 is full of the picture's one colour.
      expect((await pixels(all.png!)).magenta).toBeGreaterThan(
        128 * 96 * picture.scale * picture.scale * 0.8
      )

      // The HTML card, drawn: its text and its red status chip.
      const card = await shown('view_canvas', { path: rel, ids: ['card'] })
      keep('hidden-card', card.png!)
      const found = await pixels(card.png!)
      expect(found.red, 'the status chip').toBeGreaterThan(40)
      expect(found.colours, 'the card’s text').toBeGreaterThan(40)
    } finally {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show())
    }
  })

  test('draws a board whose texts hold characters XML refuses', async () => {
    // Control characters, a coloured terminal line, two noncharacters and each half of an emoji.
    const bad = ['\u0001', '\u000b', '\u001b[31m', '\ufffe', '\uffff', '\ud83d', '\ude00']
    const rel = '.harnu/out/canvas/xml.harnucanvas.json'
    const all = bad.join('x')
    const drawn = await shown('draw_canvas', {
      path: rel,
      open: false,
      ops: [
        { op: 'add_node', shape: 'box', key: 'a', label: `build ${all} FAILED 😀 日本語` },
        {
          op: 'add_node',
          shape: 'box',
          key: 'b',
          label: 'Ship',
          props: { subtitle: `sub ${all}` }
        },
        {
          op: 'add_node',
          shape: 'harnu/mockup-card',
          key: 'c',
          label: 'card',
          props: { title: `t ${all}`, subtitle: `s ${all}`, body: `b ${all}` }
        },
        { op: 'add_node', shape: 'frame', label: `phase ${all}`, props: { around: ['a', 'b'] } },
        { op: 'add_edge', source: 'a', target: 'b', label: `then ${all}` }
      ]
    })
    expect(drawn.body).not.toHaveProperty('pictureError')
    expect(drawn.png).not.toBeNull()
    keep('xml', drawn.png!)
    // The file keeps what the session sent.
    const saved = JSON.parse(readFileSync(join(folder, rel), 'utf8')) as {
      nodes: { label?: string }[]
    }
    expect(saved.nodes.some((n) => n.label === `build ${all} FAILED 😀 日本語`)).toBe(true)
  })

  test('names a card whose text does not fit', async () => {
    const card = (id: string, x: number, height: number, props: Record<string, unknown>) => ({
      id,
      x,
      y: 0,
      width: 240,
      height,
      shape: 'harnu/mockup-card',
      label: id,
      props
    })
    const rel = writeBoard(
      'cards',
      [
        // Too short for its subtitle: the line is sliced.
        card('sliced', 0, 44, { title: 'Checkout', subtitle: 'the payment step' }),
        // Too short for its body: lines are dropped.
        card('dropped', 280, 80, {
          title: 'Checkout',
          subtitle: 'the payment step',
          body: 'one\ntwo\nthree\nfour\nfive'
        }),
        // Everything fits.
        card('fits', 560, 120, {
          title: 'Checkout',
          subtitle: 'the payment step',
          status: 'blocked',
          body: 'Waits for the key.'
        })
      ],
      []
    )
    const res = await shown('view_canvas', { path: rel })
    keep('cards', res.png!)
    expect(res.body.problems).toEqual([
      { kind: 'label-cut', ids: ['sliced'] },
      { kind: 'label-cut', ids: ['dropped'] }
    ])
  })
})
