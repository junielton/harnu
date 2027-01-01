import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { launchApp } from './fixtures/launch-app'
import { connectMcp, type McpClient } from './fixtures/mcp-client'
import { plainBrowser, type PlainBrowser } from './fixtures/plain-browser'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { realTmpdir } from '../../helpers/tmp'

/**
 * Canvas export S-1 and S-2 — the board leaves the pane, in the BUILT app (spec
 * `docs/specs/2026-12-28-canvas-export/spec.md`, AC-1 to AC-5 and AC-7 to AC-9).
 *
 * The SVG is judged outside Harnu: in a browser of its own (`fixtures/plain-browser.ts`), served
 * over HTTP with a policy that allows nothing but the file's own styles and images.
 *
 * The tests run in order in one app. The system's save dialog is replaced in the main process, so
 * the test says where the operator saved and reads what the app proposed.
 *
 * Requires `npm run build` first. NO `--remote-debugging-port` (see `launch-app.ts`).
 */

const WIDTH = 1600
const HEIGHT = 900
const STARTUP_TIMEOUT = 30_000
const NOW = '2026-12-28T12:00:00.000Z'

let app: ElectronApplication
let page: Page
let userData: string
let folder: string
let mcp: McpClient

const canvasDir = (): string => join(folder, '.harnu', 'out', 'canvas')
const boardPath = (name: string): string => join(canvasDir(), `${name}.harnucanvas.json`)

/** The board last opened: a second board may sit in another tab group, both on screen. */
let current = ''
const pane = (): Locator =>
  page.getByTestId('diagram-pane').filter({
    has: page.getByText(`${current}.harnucanvas.json`, { exact: true }),
    visible: true
  })
const exportButton = (): Locator => pane().getByTestId('diagram-export')
const menu = (): Locator => page.getByRole('menu', { name: 'Export board' })
const item = (name: string): Locator => menu().getByRole('menuitem', { name })
const toast = (title: string): Locator => page.getByText(title, { exact: true })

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

function writeBoard(
  name: string,
  nodes: FileNode[],
  edges: {
    id: string
    source: string
    target: string
    label?: string
    props?: Record<string, unknown>
  }[] = []
): string {
  mkdirSync(canvasDir(), { recursive: true })
  const doc = {
    capycanvas: 1,
    meta: { createdAt: NOW, updatedAt: NOW },
    nodes: nodes.map((n) => ({
      shape: 'box',
      width: 160,
      height: 56,
      label: n.id,
      origin: 'agent',
      ...n
    })),
    edges: edges.map((e) => ({ origin: 'agent', ...e }))
  }
  writeFileSync(boardPath(name), JSON.stringify(doc, null, 2))
  return boardPath(name)
}

/** What a camera or an editor writes into a picture it saves. */
const PRIVATE = '/home/someone/private/holiday.png GPS 12.5,-41.3'

function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(data.length + 12)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'ascii')
  data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)) >>> 0, data.length + 8)
  return out
}

/** `png` with a text chunk before its end. */
const withText = (png: Buffer): Buffer =>
  Buffer.concat([
    png.subarray(0, -12),
    pngChunk('tEXt', Buffer.from(`Comment\0${PRIVATE}`, 'latin1')),
    png.subarray(-12)
  ])

/** `jpeg` with an EXIF block: turned a quarter (orientation 6), and {@link PRIVATE}. */
function withExif(jpeg: Buffer): Buffer {
  const words = Buffer.from(`${PRIVATE}\0`, 'latin1')
  const tiff = Buffer.alloc(8 + 2 + 2 * 12 + 4)
  tiff.write('II', 0, 'ascii')
  tiff.writeUInt16LE(42, 2)
  tiff.writeUInt32LE(8, 4)
  tiff.writeUInt16LE(2, 8)
  // ImageDescription (ASCII, after the directory), then Orientation (SHORT).
  tiff.writeUInt16LE(0x010e, 10)
  tiff.writeUInt16LE(2, 12)
  tiff.writeUInt32LE(words.length, 14)
  tiff.writeUInt32LE(tiff.length, 18)
  tiff.writeUInt16LE(0x0112, 22)
  tiff.writeUInt16LE(3, 24)
  tiff.writeUInt32LE(1, 26)
  tiff.writeUInt16LE(6, 30)
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff, words])
  const head = Buffer.from([0xff, 0xe1, 0, 0])
  head.writeUInt16BE(body.length + 2, 2)
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)])
}

/** A solid-colour PNG, built here so the spec holds no binary fixture. */
function solidPng(width: number, height: number, [r, g, b]: number[]): Buffer {
  const chunk = pngChunk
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

function pngSize(bytes: Buffer): { width: number; height: number } {
  expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

/**
 * Read back in the page: the corner's colour, how many pixels of the outer 40px ring differ from
 * it (the picture leaves 48px of bare background, where a dot grid would show), and how many
 * pixels of the whole picture are magenta.
 */
async function pixels(png: Buffer): Promise<{ corner: number[]; ring: number; magenta: number }> {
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
    const corner = [all[0], all[1], all[2], all[3]]
    let ring = 0
    let magenta = 0
    for (let y = 0; y < img.height; y++) {
      for (let x = 0; x < img.width; x++) {
        const i = (y * img.width + x) * 4
        if (all[i] > 240 && all[i + 1] < 15 && all[i + 2] > 240) magenta++
        const rim = x < 40 || y < 40 || x >= img.width - 40 || y >= img.height - 40
        if (rim && corner.some((v, c) => Math.abs(all[i + c] - v) > 2)) ring++
      }
    }
    return { corner, ring, magenta }
  }, png.toString('base64'))
}

/** The theme's `--color-bg`, as the page paints it. */
async function background(): Promise<number[]> {
  return page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--color-bg')
    ctx.fillRect(0, 0, 1, 1)
    return [...ctx.getImageData(0, 0, 1, 1).data]
  })
}

/** Replaces the system's save dialog: `target` is where the operator saves, `null` cancels. */
async function answerDialog(target: string | null): Promise<void> {
  await app.evaluate(({ dialog }, filePath) => {
    const g = globalThis as { __saveDialogs?: unknown[] }
    g.__saveDialogs = []
    dialog.showSaveDialog = (async (...args: unknown[]) => {
      g.__saveDialogs!.push(args[args.length - 1])
      return filePath === null ? { canceled: true, filePath: '' } : { canceled: false, filePath }
    }) as typeof dialog.showSaveDialog
  }, target)
}

const dialogs = (): Promise<{ defaultPath?: string }[]> =>
  app.evaluate(
    () => (globalThis as { __saveDialogs?: { defaultPath?: string }[] }).__saveDialogs ?? []
  )

/** What the clipboard holds as a PNG, base64, or `null`. */
const clipboardPng = (): Promise<string | null> =>
  app.evaluate(async ({ clipboard }) => {
    for (const entry of await clipboard.read()) {
      if (!entry.types.includes('image/png')) continue
      const blob = (await entry.getType('image/png')) as Blob
      return Buffer.from(await blob.arrayBuffer()).toString('base64')
    }
    return null
  })

async function save(to: string): Promise<Buffer> {
  await answerDialog(to)
  await exportButton().click()
  await item('Save PNG…').click()
  await expect.poll(() => existsSync(to), { timeout: STARTUP_TIMEOUT }).toBe(true)
  await expect(toast('PNG saved').first()).toBeVisible()
  return readFileSync(to)
}

async function saveSvg(to: string): Promise<string> {
  await answerDialog(to)
  await exportButton().click()
  await item('Save animated SVG…').click()
  await expect.poll(() => existsSync(to), { timeout: STARTUP_TIMEOUT }).toBe(true)
  await expect(toast('SVG saved').first()).toBeVisible()
  return readFileSync(to, 'utf8')
}

/** What a site that trusts nothing sends: the file's own styles and embedded images only. */
const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; sandbox"

/** Serves `files` by path, every answer under {@link CSP}. */
async function serve(files: Record<string, string>): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => {
    const body = files[req.url ?? '']
    const type = req.url?.endsWith('.svg') ? 'image/svg+xml' : 'text/html; charset=utf-8'
    res.writeHead(body === undefined ? 404 : 200, {
      'content-type': type,
      'content-security-policy': CSP
    })
    res.end(body ?? '')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address() as { port: number }
  return { url: `http://127.0.0.1:${address.port}`, server }
}

interface Area {
  x: number
  y: number
  width: number
  height: number
}

/**
 * The pixels that differ between two pictures of one size by more than `by` in a channel: how many
 * fall inside each of `areas`, and how many outside all of them.
 */
async function differing(
  a: Buffer,
  b: Buffer,
  areas: Area[],
  by = 24
): Promise<{ inside: number[]; outside: number; total: number }> {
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
      if (one.width !== two.width || one.height !== two.height) {
        throw new Error(`${one.width}x${one.height} is not ${two.width}x${two.height}`)
      }
      const inside = args.areas.map(() => 0)
      let outside = 0
      for (let i = 0; i < one.data.length; i += 4) {
        if (![0, 1, 2].some((c) => Math.abs(one.data[i + c] - two.data[i + c]) > args.by)) continue
        const x = (i / 4) % one.width
        const y = Math.floor(i / 4 / one.width)
        const at = args.areas.findIndex(
          (r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height
        )
        if (at < 0) outside++
        else inside[at]++
      }
      return { inside, outside, total: one.width * one.height }
    },
    { a: a.toString('base64'), b: b.toString('base64'), areas, by }
  )
}

/** Two frames of the page's picture, 300 ms apart. */
async function frames(outside: Page, size: { width: number; height: number }): Promise<Buffer[]> {
  const shot = (): Promise<Buffer> =>
    outside.screenshot({ clip: { x: 0, y: 0, ...size }, scale: 'css' })
  const first = await shot()
  await outside.waitForTimeout(300)
  return [first, await shot()]
}

/** A page that shows `/<name>.svg` as an image, `width` by `height` CSS pixels. */
const imagePage = (name: string, width: number, height: number): string =>
  `<!doctype html><html><body style="margin:0;overflow:hidden">` +
  `<img src="/${name}.svg" style="display:block;width:${width}px;height:${height}px"></body></html>`

/** The size the file says it is, in board units. */
function svgSize(svg: string): { width: number; height: number } {
  const root = /^<svg[^>]*>/.exec(svg)?.[0] ?? ''
  const read = (name: string): number => Number(new RegExp(` ${name}="([^"]+)"`).exec(root)?.[1])
  return { width: read('width'), height: read('height') }
}

interface Line {
  text: string
  width: number
  x: number
  y: number
}

/** Every line of SVG text under `root`: how wide it is drawn, and where it starts in `root`. */
function linesIn(root: Element): Line[] {
  const toRoot = (root as SVGGraphicsElement).getScreenCTM()!.inverse()
  return [...root.querySelectorAll('text')].flatMap((text) => {
    const spans = [...text.querySelectorAll(':scope > tspan')]
    return (spans.length ? spans : [text])
      .map((el) => el as SVGTextContentElement)
      .filter((el) => (el.textContent ?? '').trim() && getComputedStyle(el).fillOpacity !== '0')
      .map((el) => {
        const start = el.getStartPositionOfChar(0)
        const at = start.matrixTransform(toRoot.multiply(el.getScreenCTM()!))
        return {
          // The board's lines join words with no-break spaces.
          text: el.textContent!.replace(/\u00a0/g, ' '),
          width: el.getEndPositionOfChar(el.getNumberOfChars() - 1).x - start.x,
          x: at.x,
          y: at.y
        }
      })
  })
}

type LineBox = { text: string; left: number; right: number; y: number }

/**
 * Where each line of text stands, edge to edge, in the board's units. A line written right to left
 * starts at its right edge, so both edges are read from every character. The characters XML refuses
 * are left out: the file does not hold them. Writing direction can put one that starts a line in
 * the middle of it; the file closes that room, on the side away from the point the line hangs from.
 */
function boxesIn(root: Element): LineBox[] {
  const toRoot = (root as SVGGraphicsElement).getScreenCTM()!.inverse()
  // XML takes a tab and the two line breaks of the control characters, and no half of a pair.
  const refused = (char: string): boolean => {
    const code = char.codePointAt(0)!
    if (code < 0x20) return ![0x9, 0xa, 0xd].includes(code)
    return (code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff
  }
  return [...root.querySelectorAll('text')].flatMap((text) => {
    const spans = [...text.querySelectorAll(':scope > tspan')]
    return (spans.length ? spans : [text])
      .map((el) => el as SVGTextContentElement)
      .filter((el) => (el.textContent ?? '').trim() && getComputedStyle(el).fillOpacity !== '0')
      .flatMap((el) => {
        const matrix = toRoot.multiply(el.getScreenCTM()!)
        const edges: number[] = []
        const dropped: { left: number; right: number }[] = []
        const kept: string[] = []
        let at = 0
        // The browser does not count a form feed as a character.
        for (const char of el.textContent!.split('\f').join('')) {
          const box = el.getExtentOfChar(at)
          at += char.length
          const xs = [box.x, box.x + box.width].map(
            (x) => new DOMPoint(x, box.y).matrixTransform(matrix).x
          )
          if (refused(char)) dropped.push({ left: xs[0], right: xs[1] })
          else {
            kept.push(char)
            edges.push(...xs)
          }
        }
        const left = Math.min(...edges)
        const right = Math.max(...edges)
        // A line with no room of its own shows nothing.
        if (!(right - left > 0.01)) return []
        const gap = dropped
          .filter((room) => room.left > left - 0.1 && room.right < right + 0.1)
          .reduce((sum, room) => sum + room.right - room.left, 0)
        const share = { middle: 0.5, end: 1 }[getComputedStyle(el).textAnchor] ?? 0
        return [
          {
            // A parser reads a carriage return back as a line feed: both draw as a space.
            text: kept.join('').replace(/[\t\n\r\u00a0]/g, ' '),
            left: left + gap * share,
            right: right - gap * (1 - share),
            y: el.getStartPositionOfChar(0).matrixTransform(matrix).y
          }
        ]
      })
  })
}

/** The lines of `drawn` that `shown` does not have within 1 unit, with how far off they are. */
function movedLines(drawn: LineBox[], shown: LineBox[]): object[] {
  return drawn.flatMap((line) => {
    // Two lines may read alike once the refused characters are gone: take the nearest.
    const off = (other: LineBox): number =>
      Math.abs(other.left - line.left) +
      Math.abs(other.right - line.right) +
      Math.abs(other.y - line.y) * 10
    const same = shown.filter((l) => l.text === line.text).sort((a, b) => off(a) - off(b))[0]
    if (!same) return [{ text: line.text, missing: true }]
    const stays = (['left', 'right', 'y'] as const).every(
      (edge) => Math.abs(same[edge] - line[edge]) < 1
    )
    if (stays) return []
    const by = (edge: 'left' | 'right' | 'y'): number => Math.round(same[edge] - line[edge])
    return [{ text: line.text, left: by('left'), right: by('right'), y: by('y') }]
  })
}

async function open(name: string): Promise<void> {
  current = name
  await mcp.call('open_file', { folder, path: boardPath(name) })
  await page.getByText(basename(folder), { exact: true }).first().click()
  // A board an agent opened behind the one shown says so before its name, until it is seen.
  const named = new RegExp(`(^|not seen yet )${name}\\.harnucanvas`)
  const tab = page.getByRole('tab', { name: named })
  await tab.first().click()
  await expect(pane()).toHaveCount(1)
}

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
    message: { role: 'user', content: 'Export the board.' }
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

test.describe('canvas export: the board leaves the pane', () => {
  test.beforeAll(async () => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-ci-export-'))
    folder = mkdtempSync(join(realTmpdir(), 'harnu-ci-export-board-'))
    seedTranscript(userData, folder)
    app = await launchApp({ userData })
    page = await app.firstWindow()
    await connect()
  })

  test.afterAll(async () => {
    // The boards keep unsaved edits, so quitting asks first: answer it.
    await app?.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const options = args[args.length - 1] as { cancelId?: number }
        return { response: options.cancelId === 0 ? 1 : 0, checkboxChecked: false }
      }) as typeof dialog.showMessageBox
    })
    await app?.close()
    await expect(() => {
      if (userData) rmSync(userData, { recursive: true, force: true })
      if (folder) rmSync(folder, { recursive: true, force: true })
    }).toPass({ timeout: 20_000 })
  })

  test('saves a PNG of the board as shown', async () => {
    writeBoard(
      'shown',
      [
        { id: 'plan', x: 0, y: 0, label: 'Plan' },
        { id: 'build', x: 280, y: 0, label: 'Build' }
      ],
      [{ id: 'e1', source: 'plan', target: 'build', label: 'then' }]
    )
    await open('shown')

    const before = await save(join(folder, 'saved-before.png'))
    // What the app proposed: the board's name.
    const [proposed] = await dialogs()
    expect(basename(proposed.defaultPath ?? '')).toBe('shown.png')
    // 2 pixels per board unit: 440 x 56 of board, 24 units around it.
    expect(pngSize(before)).toEqual({ width: (440 + 48) * 2, height: (56 + 48) * 2 })
    const plain = await pixels(before)
    expect(plain.corner, 'the theme’s solid background').toEqual(await background())
    expect(plain.ring, 'no grid dot or toolbar in the margin').toBe(0)

    // A selected and hovered node adds no handle, outline or port to the picture.
    await pane().locator('g.x6-node[data-cell-id="plan"]').click()
    await pane().locator('g.x6-node[data-cell-id="plan"]').hover()
    const selected = await save(join(folder, 'saved-selected.png'))
    expect(selected.equals(before), 'the selection is not in the picture').toBe(true)

    // An unsaved node is: it widens the picture, and the file does not learn of it.
    const file = readFileSync(boardPath('shown'))
    await pane().getByRole('button', { name: 'Rectangle', exact: false }).click()
    const host = (await pane().getByTestId('diagram-canvas-host').boundingBox())!
    // Bottom left: toasts sit at the bottom right.
    await page.mouse.click(host.x + 90, host.y + host.height - 80)
    // A name being typed is committed by the export.
    await page.getByTestId('diagram-rename-input').fill('Unsaved')
    const unsaved = await save(join(folder, 'saved-unsaved.png'))
    expect(pngSize(unsaved).width).toBeGreaterThan(pngSize(before).width)
    expect(pngSize(unsaved).height).toBeGreaterThan(pngSize(before).height)
    expect(readFileSync(boardPath('shown')).equals(file), 'the board file is untouched').toBe(true)
    await expect(pane().getByTestId('diagram-dirty-dot')).toBeVisible()
    await expect(pane().getByTestId('diagram-save')).toBeEnabled()
    await expect(pane().locator('g.x6-node', { hasText: 'Unsaved' })).toHaveCount(1)

    // Cancelling says nothing and writes nothing.
    await expect(toast('PNG saved')).toHaveCount(0, { timeout: 10_000 })
    await answerDialog(null)
    await exportButton().click()
    await item('Save PNG…').click()
    await expect.poll(async () => (await dialogs()).length).toBe(1)
    await expect(exportButton()).toBeEnabled()
    await expect(toast('PNG saved')).toHaveCount(0)
    await expect(toast("Couldn't save the PNG")).toHaveCount(0)

    // A save that fails says why.
    await answerDialog(join(folder, 'no-such-folder', 'x.png'))
    await exportButton().click()
    await item('Save PNG…').click()
    await expect(toast("Couldn't save the PNG").first()).toBeVisible()
    await expect(page.getByText('ENOENT', { exact: false }).first()).toBeVisible()
  })

  test('copies the board as an image', async () => {
    writeBoard('copied', [
      { id: 'one', x: 0, y: 0, label: 'One' },
      { id: 'two', x: 0, y: 140, label: 'Two' }
    ])
    await open('copied')
    await app.evaluate(({ clipboard }) => clipboard.clear())

    await exportButton().click()
    await item('Copy image').click()
    await expect(toast('Image copied').first()).toBeVisible()
    const copied = await clipboardPng()
    expect(copied, 'a PNG is on the clipboard').not.toBeNull()
    const png = Buffer.from(copied!, 'base64')
    expect(pngSize(png)).toEqual({ width: (160 + 48) * 2, height: (196 + 48) * 2 })
    // The clipboard re-encodes the picture, so it is compared by what it shows.
    const saved = await save(join(folder, 'copied.png'))
    expect(await pixels(png)).toEqual(await pixels(saved))

    // A copy that fails says why.
    await app.evaluate(({ clipboard }) => {
      const g = globalThis as { __write?: typeof clipboard.write }
      g.__write = clipboard.write.bind(clipboard)
      clipboard.write = async () => {
        throw new Error('the clipboard is busy')
      }
    })
    await exportButton().click()
    await item('Copy image').click()
    await expect(toast("Couldn't copy the image").first()).toBeVisible()
    await expect(page.getByText('the clipboard is busy', { exact: false }).first()).toBeVisible()
    await app.evaluate(({ clipboard }) => {
      clipboard.write = (globalThis as { __write?: typeof clipboard.write }).__write!
    })

    // A board wider than the session's picture may be: what is copied has the export's size.
    writeBoard('copied-wide', [
      { id: 'left', x: 0, y: 0, label: 'Left' },
      { id: 'right', x: 1200, y: 0, label: 'Right' }
    ])
    await open('copied-wide')
    await app.evaluate(({ clipboard }) => clipboard.clear())
    await exportButton().click()
    await item('Copy image').click()
    await expect.poll(clipboardPng, { timeout: STARTUP_TIMEOUT }).not.toBeNull()
    expect(pngSize(Buffer.from((await clipboardPng())!, 'base64'))).toEqual({
      width: (1360 + 48) * 2,
      height: (56 + 48) * 2
    })
  })

  // The first open of a pane is its own case: the menu has no place yet. One fresh pane per key.
  for (const key of ['Enter', 'Space', 'ArrowDown']) {
    test(`the first keyboard open focuses a row: ${key}`, async () => {
      const name = `first-${key.toLowerCase()}`
      writeBoard(name, [{ id: 'solo', x: 0, y: 0, label: 'Solo' }])
      await open(name)
      await exportButton().focus()
      await page.keyboard.press(key)
      await expect(item('Copy image')).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(menu()).toBeHidden()
    })
  }

  test('the export menu', async () => {
    writeBoard('menu', [{ id: 'solo', x: 0, y: 0, label: 'Solo' }])
    await open('menu')
    const button = exportButton()
    await expect(button).toHaveAccessibleName('Export board')
    await expect(button).toHaveAttribute('title', 'Export board')

    // Mouse: it opens and closes, and no header button moves.
    const boxes = (): Promise<{ x: number; y: number; width: number; height: number }[]> =>
      pane()
        .locator('header button')
        .evaluateAll((all) =>
          all.map((el) => {
            const { x, y, width, height } = el.getBoundingClientRect()
            return { x, y, width, height }
          })
        )
    const shut = await boxes()
    expect(shut).toHaveLength(5)
    for (const box of shut) expect([box.width, box.height]).toEqual([18, 18])
    // One line, equal gaps.
    for (const box of shut) expect(box.y + box.height / 2).toBe(shut[0].y + shut[0].height / 2)
    const gaps = shut.slice(1).map((box, i) => box.x - (shut[i].x + shut[i].width))
    for (const gap of gaps) expect(gap).toBeCloseTo(gaps[0], 1)
    // The export button is the one before Reload.
    await expect(pane().locator('header button').nth(3)).toHaveAttribute(
      'data-testid',
      'diagram-export'
    )
    await button.click()
    await expect(menu()).toBeVisible()
    await expect(menu().getByRole('menuitem')).toHaveText([
      'Copy image',
      'Save PNG…',
      'Save animated SVG…'
    ])
    expect(await boxes()).toEqual(shut)
    const under = (await menu().boundingBox())!
    expect(under.y).toBeGreaterThanOrEqual(shut[3].y + shut[3].height)
    await button.click()
    await expect(menu()).toBeHidden()

    // A click outside closes it.
    await button.click()
    await pane()
      .getByTestId('diagram-canvas-host')
      .click({ position: { x: 20, y: 200 } })
    await expect(menu()).toBeHidden()

    // Keyboard.
    for (const key of ['Enter', 'Space', 'ArrowDown']) {
      await button.focus()
      await page.keyboard.press(key)
      await expect(item('Copy image'), key).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(menu()).toBeHidden()
      await expect(button, `focus is back after ${key}`).toBeFocused()
    }
    await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowDown')
    await expect(item('Save PNG…')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(item('Save animated SVG…')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(item('Copy image'), 'it wraps').toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(item('Save animated SVG…')).toBeFocused()
    await page.keyboard.press('Home')
    await expect(item('Copy image')).toBeFocused()
    await page.keyboard.press('End')
    await expect(item('Save animated SVG…')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(menu()).toBeHidden()

    await app.evaluate(({ clipboard }) => clipboard.clear())
    await button.focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await expect.poll(clipboardPng, { timeout: STARTUP_TIMEOUT }).not.toBeNull()
    await expect(menu()).toBeHidden()
    // The button is busy while the picture is drawn, and keeps the keyboard.
    await expect(toast('Image copied').last()).toBeVisible()
    await expect(button, 'the focus stays after an export').toBeFocused()

    // Esc with the menu open by the mouse closes the menu and leaves the tool alone.
    await pane().getByRole('button', { name: 'Hand', exact: false }).click()
    await button.click()
    await page.keyboard.press('Escape')
    await expect(menu()).toBeHidden()
    await expect(pane().getByRole('button', { name: 'Hand', exact: false })).toHaveAttribute(
      'aria-pressed',
      'true'
    )

    // It follows its neighbours in a dark and a light theme.
    for (const theme of ['default-dark', 'light', 'tokyo-night']) {
      await page.evaluate((id) => document.documentElement.setAttribute('data-theme', id), theme)
      await page.mouse.move(0, 0)
      // Polled: the colours are in a 150ms transition just after a hover or a theme change.
      const colours = (): Promise<string[]> =>
        pane()
          .locator('header button:not([disabled])')
          .evaluateAll((all) => all.map((el) => getComputedStyle(el).color))
      await expect
        .poll(async () => new Set(await colours()).size, { message: `${theme}: one idle colour` })
        .toBe(1)
      expect((await colours()).length, `${theme}: export and reload are idle`).toBe(2)
    }
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'default-dark'))

    // Disabled on an empty board, enabled by its first node, saved or not.
    writeBoard('nothing', [])
    await open('nothing')
    await expect(exportButton()).toBeDisabled()
    await expect(exportButton()).toHaveAttribute('title', 'Export board')
    await pane()
      .getByTestId('diagram-canvas-host')
      .dblclick({ position: { x: 300, y: 300 } })
    await page.getByTestId('diagram-rename-input').fill('First')
    await page.keyboard.press('Enter')
    await expect(exportButton()).toBeEnabled()
    await pane().getByTestId('diagram-undo').click()
    await expect(exportButton()).toBeDisabled()
  })

  test('draws a large board and a board with a picture at 2 pixels per unit', async () => {
    mkdirSync(join(canvasDir(), 'assets'), { recursive: true })
    writeFileSync(join(canvasDir(), 'assets', 'magenta.png'), solidPng(40, 40, [255, 0, 255]))
    writeBoard('pictured', [
      { id: 'note', x: 0, y: 0, label: 'Note' },
      {
        id: 'shot',
        x: 220,
        y: 0,
        width: 120,
        height: 120,
        shape: 'image',
        label: 'Shot',
        props: { src: 'assets/magenta.png' }
      },
      {
        id: 'card',
        x: 380,
        y: 0,
        width: 280,
        height: 120,
        shape: 'harnu/mockup-card',
        label: '',
        props: { title: 'Export', body: 'A card drawn as HTML', badge: 'draft' }
      }
    ])
    await open('pictured')
    const pictured = await save(join(folder, 'pictured.png'))
    expect((await pixels(pictured)).magenta, 'the image is in it').toBeGreaterThan(10_000)

    writeBoard(
      'hundred',
      Array.from({ length: 100 }, (_, i) => ({
        id: `n${i}`,
        x: (i % 10) * 220,
        y: Math.floor(i / 10) * 140,
        label: `Step ${i + 1}`
      })),
      Array.from({ length: 99 }, (_, i) => ({ id: `e${i}`, source: `n${i}`, target: `n${i + 1}` }))
    )
    await open('hundred')
    const started = Date.now()
    const hundred = await save(join(folder, 'hundred.png'))
    test.info().annotations.push({
      type: 'large-board-export-ms',
      description: String(Date.now() - started)
    })
    expect(pngSize(hundred).width).toBeGreaterThan(4000)

    // The verb writes the same size from the saved file, and `ids` keeps only those nodes.
    const all = await mcp.call('export_canvas', {
      folder,
      path: boardPath('hundred'),
      format: 'png'
    })
    expect(all.path).toBe(join(canvasDir(), 'exports', 'hundred.png'))
    expect(all).toMatchObject({ format: 'png', scale: 2, ...pngSize(hundred) })
    expect(all.bytes).toBe(readFileSync(String(all.path)).length)
    const two = await mcp.call('export_canvas', {
      folder,
      path: boardPath('hundred'),
      format: 'png',
      ids: ['n0', 'n2'],
      out: 'two.png'
    })
    expect(two).toMatchObject({ width: (600 + 48) * 2, height: (56 + 48) * 2, scale: 2 })
    // n1 stands between them and is not named: nothing but background is drawn in its place.
    const gap = await page.evaluate(
      async (data) => {
        const img = new Image()
        img.src = `data:image/png;base64,${data}`
        await img.decode()
        const canvas = document.createElement('canvas')
        canvas.width = img.width
        canvas.height = img.height
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(img, 0, 0)
        const { data: rgba } = ctx.getImageData((220 + 24) * 2, 0, 160 * 2, img.height)
        const first = `${rgba[0]},${rgba[1]},${rgba[2]}`
        let other = 0
        for (let i = 0; i < rgba.length; i += 4)
          if (`${rgba[i]},${rgba[i + 1]},${rgba[i + 2]}` !== first) other++
        return other
      },
      readFileSync(join(folder, 'two.png')).toString('base64')
    )
    expect(gap).toBe(0)

    // A board too wide for 2 is drawn with a side of 8192 px.
    writeBoard('wide', [
      { id: 'left', x: 0, y: 0 },
      { id: 'right', x: 6000, y: 0 }
    ])
    const wide = await mcp.call('export_canvas', {
      folder,
      path: boardPath('wide'),
      format: 'png'
    })
    expect(wide.width).toBe(8192)
    expect(pngSize(readFileSync(String(wide.path))).width).toBe(8192)
  })

  test('the SVG moves outside Harnu', async () => {
    const flow = { style: { motion: 'flow' } }
    writeBoard(
      'moving',
      [
        { id: 'a', x: 0, y: 0, label: 'Plan' },
        { id: 'b', x: 400, y: 0, label: 'Build' },
        { id: 'c', x: 0, y: 160, label: 'Check' },
        { id: 'd', x: 400, y: 160, label: 'Ship' }
      ],
      [
        { id: 'go', source: 'a', target: 'b', props: flow },
        {
          id: 'later',
          source: 'c',
          target: 'd',
          label: 'later',
          props: { style: { stroke: 'dashed', tone: 'amber' } }
        }
      ]
    )
    await open('moving')
    const png = await save(join(folder, 'moving.png'))
    const svg = await saveSvg(join(folder, 'moving.svg'))
    const [proposed] = await dialogs()
    expect(basename(proposed.defaultPath ?? '')).toBe('moving.svg')
    // The board's own size, in board units: the PNG has 2 pixels for each.
    const size = svgSize(svg)
    expect(size).toEqual({ width: 608, height: 264 })
    expect(svg).toContain(`viewBox="-24 -24 608 264"`)

    // Shown at the PNG's size, so the two compare pixel by pixel.
    const shown = { width: size.width * 2, height: size.height * 2 }
    const { url, server } = await serve({
      '/': imagePage('moving', shown.width, shown.height),
      '/moving.svg': svg
    })
    // Where the moving arrow runs: from Plan's right side to Build's left, in picture pixels.
    const arrow = { x: (160 + 24) * 2 - 4, y: (28 + 24) * 2 - 14, width: 480 + 8, height: 28 }
    let plain: PlainBrowser | undefined
    let resting: PlainBrowser | undefined
    try {
      plain = await plainBrowser(`${url}/`, shown)
      const outside = plain.page
      const [one, two] = await frames(outside, shown)
      const moved = await differing(one, two, [arrow])
      expect(moved.inside[0], 'the dashes move').toBeGreaterThan(100)
      expect(moved.outside, 'and nothing else does').toBe(0)

      // The frame looks like the pane's PNG: the arrow that moves aside, at most its letters'
      // edges differ.
      const likeness = await differing(one, png, [arrow], 40)
      expect(likeness.outside / likeness.total).toBeLessThan(0.01)

      // An emulated preference never reaches an image's document; the browser's own does.
      resting = await plainBrowser(`${url}/`, shown, ['--force-prefers-reduced-motion'])
      const [still, stillLater] = await frames(resting.page, shown)
      expect(await differing(still, stillLater, [arrow])).toMatchObject({ inside: [0], outside: 0 })
      // Standing still, its dashes are those of a picture of it.
      expect((await differing(still, png, [], 40)).outside / likeness.total).toBeLessThan(0.02)

      // Opened on its own, the file is the whole document.
      await outside.goto(`${url}/moving.svg`)
      const natural = { width: size.width, height: size.height }
      const half = { x: 180, y: 45, width: 250, height: 16 }
      const [first, second] = await frames(outside, natural)
      const direct = await differing(first, second, [half])
      expect(direct.inside[0]).toBeGreaterThan(20)
      expect(direct.outside).toBe(0)
      await outside.emulateMedia({ reducedMotion: 'reduce' })
      const [third, fourth] = await frames(outside, natural)
      expect(await differing(third, fourth, [half])).toMatchObject({ inside: [0], outside: 0 })
    } finally {
      await plain?.close()
      await resting?.close()
      server.close()
    }

    // Only the first eight flow arrows of the file move, as in the pane, also with `ids`.
    const rows = Array.from({ length: 10 }, (_, i) => i)
    writeBoard(
      'flows',
      rows.flatMap((i) => [
        { id: `l${i}`, x: 0, y: i * 100, label: `Left ${i}` },
        { id: `r${i}`, x: 400, y: i * 100, label: `Right ${i}` }
      ]),
      rows.map((i) => ({ id: `f${i}`, source: `l${i}`, target: `r${i}`, props: flow }))
    )
    const exported = async (ids?: string[]): Promise<string> => {
      const res = await mcp.call('export_canvas', {
        folder,
        path: boardPath('flows'),
        format: 'svg',
        ...(ids ? { ids } : {})
      })
      return readFileSync(String(res.path), 'utf8')
    }
    const moving = async (svg: string, count: number): Promise<boolean[]> => {
      const full = svgSize(svg)
      const { url, server } = await serve({
        '/': imagePage('flows', full.width, full.height),
        '/flows.svg': svg
      })
      const browser = await plainBrowser(`${url}/`, full)
      try {
        const [one, two] = await frames(browser.page, full)
        const bands = Array.from({ length: count }, (_, i) => ({
          x: 180,
          y: i * 100 + 28 + 24 - 8,
          width: 250,
          height: 16
        }))
        const diff = await differing(one, two, bands)
        expect(diff.outside).toBe(0)
        return diff.inside.map((n) => n > 0)
      } finally {
        await browser.close()
        server.close()
      }
    }
    expect(await moving(await exported(), 10)).toEqual(rows.map((i) => i < 8))
    // The first and the tenth alone: the tenth still does not move.
    const two = await exported(['l0', 'r0', 'l9', 'r9'])
    expect(two).not.toContain('Left 1')
    const full = svgSize(two)
    const { url: twoUrl, server: twoServer } = await serve({
      '/': imagePage('two', full.width, full.height),
      '/two.svg': two
    })
    const browser = await plainBrowser(`${twoUrl}/`, full)
    try {
      const [one, later] = await frames(browser.page, full)
      const diff = await differing(one, later, [
        { x: 180, y: 44, width: 250, height: 16 },
        { x: 180, y: 944, width: 250, height: 16 }
      ])
      expect(diff.inside[0]).toBeGreaterThan(20)
      expect(diff.inside[1]).toBe(0)
      expect(diff.outside).toBe(0)
    } finally {
      await browser.close()
      twoServer.close()
    }
  })

  test('the SVG stands alone', async () => {
    mkdirSync(join(canvasDir(), 'assets'), { recursive: true })
    writeFileSync(join(canvasDir(), 'assets', 'magenta.png'), solidPng(40, 40, [255, 0, 255]))
    // A drawing as another program leaves it: script, handler, links out and a path of its own.
    writeFileSync(
      join(canvasDir(), 'assets', 'drawing.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" onload="alert(1)"' +
        ' data-export-filename="/home/someone/private/drawing.png">' +
        '<script>alert(1)</script><rect width="40" height="40" fill="#00ff00"/>' +
        '<image href="http://example.invalid/x.png" width="4" height="4"/></svg>'
    )
    writeBoard(
      'alone',
      [
        { id: 'markup', x: 0, y: 0, width: 300, label: '<script>alert(1)</script>' },
        { id: 'quotes', x: 340, y: 0, width: 300, label: `"&' a < b > c ]]>` },
        {
          id: 'control',
          x: 680,
          y: 0,
          width: 300,
          label: 'bell\u0007 esc\u001b[31mred\ud800 end'
        },
        { id: 'clean', x: 1020, y: 0, width: 300, label: 'bell esc[31mred end' },
        {
          id: 'photo',
          x: 0,
          y: 140,
          width: 120,
          height: 120,
          shape: 'image',
          label: 'Photo',
          props: { src: 'assets/magenta.png' }
        },
        {
          id: 'drawing',
          x: 160,
          y: 140,
          width: 120,
          height: 120,
          shape: 'image',
          label: 'Drawing',
          props: { src: 'assets/drawing.svg' }
        },
        {
          id: 'gone',
          x: 320,
          y: 140,
          width: 120,
          height: 80,
          shape: 'image',
          label: 'Gone',
          props: { src: 'assets/no-such.png' }
        },
        {
          id: 'card',
          x: 480,
          y: 140,
          width: 280,
          height: 120,
          shape: 'harnu/mockup-card',
          label: '',
          props: { title: 'Card <i>title</i>', body: 'var(--x) url(http://example.invalid/y)' }
        }
      ],
      [
        { id: 'e1', source: 'markup', target: 'photo', label: '<b>&"' },
        { id: 'e2', source: 'quotes', target: 'card', props: { style: { motion: 'flow' } } }
      ]
    )
    await open('alone')
    const svg = await saveSvg(join(folder, 'alone.svg'))

    const file = await page.evaluate((text) => {
      const doc = new DOMParser().parseFromString(text, 'image/svg+xml')
      const all = [doc.documentElement, ...doc.documentElement.querySelectorAll('*')]
      return {
        error: doc.getElementsByTagName('parsererror')[0]?.textContent ?? null,
        names: [...new Set(all.map((el) => el.localName))],
        attributes: all.flatMap((el) => [...el.attributes].map((a) => [a.name, a.value])),
        // The board's lines join words with no-break spaces, as the pane draws them.
        text: [...doc.querySelectorAll('text')].map((el) =>
          (el.textContent ?? '').replace(/\u00a0/g, ' ')
        ),
        all: doc.documentElement.textContent ?? '',
        controlWidths: [...doc.querySelectorAll('[textLength]')]
          .filter((el) => (el.textContent ?? '').replace(/\u00a0/g, ' ') === 'bell esc[31mred end')
          .map((el) => Number(el.getAttribute('textLength')))
      }
    }, svg)
    expect(file.error, 'valid XML, control characters and all').toBeNull()
    // `body` would be merged into the body of a page that holds the SVG inline.
    for (const name of [
      'script',
      'a',
      'iframe',
      'object',
      'embed',
      'use',
      'link',
      'title',
      'body'
    ]) {
      expect(file.names, name).not.toContain(name)
    }
    const names = file.attributes.map(([name]) => name)
    expect(names.filter((name) => name.startsWith('on'))).toEqual([])
    expect(names.filter((name) => name.startsWith('data-'))).toEqual([])
    expect(names).not.toContain('title')
    const values = (name: string): string[] =>
      file.attributes.filter(([n]) => n === name).map(([, value]) => value)
    expect([...new Set(values('class'))]).toEqual(['harnu-flow'])

    // Every reference stays inside the file.
    const ids = values('id')
    expect(ids.length).toBeGreaterThan(0)
    const prefix = /^h[0-9a-z]+-/.exec(ids[0])![0]
    expect(ids.filter((id) => !id.startsWith(prefix))).toEqual([])
    for (const [name, value] of file.attributes) {
      for (const [, to] of value.matchAll(/url\((?:&quot;|["'])?([^"')]*)/g)) {
        expect(to.startsWith('#'), `${name}: ${value}`).toBe(true)
        expect(ids, `${name}: ${value}`).toContain(to.slice(1))
      }
      if (name === 'href' || name === 'xlink:href') {
        expect(value.startsWith('data:image/'), value.slice(0, 40)).toBe(true)
        expect(value.startsWith('data:image/svg'), 'an SVG image is carried as pixels').toBe(false)
      }
    }
    const images = values('xlink:href').concat(values('href'))
    expect(images).toHaveLength(2)
    const inside = [
      svg,
      ...images.map((url) => Buffer.from(url.split(',')[1], 'base64').toString('latin1'))
    ].join('\n')
    for (const secret of [folder, userData, homedir(), '/home/someone', 'file:', 'alert(1)"']) {
      expect(inside, secret).not.toContain(secret)
    }
    // The card's own prose is text, so what it says is in the file as words, and only there.
    expect(svg).not.toContain('var(--color')
    expect(svg.split('var(').length, 'the card body’s words').toBe(2)
    expect(svg.split('example.invalid').length, 'the card body’s words').toBe(2)
    expect(svg).not.toContain('<script')

    // Labels are words, not markup.
    expect(file.text).toContain('<script>alert(1)</script>')
    expect(file.text).toContain(`"&' a < b > c ]]>`)
    expect(file.text).toContain('bell esc[31mred end')
    // And take the room of the words the file holds, not of those it could not.
    expect(file.controlWidths).toHaveLength(2)
    expect(Math.abs(file.controlWidths[0] - file.controlWidths[1])).toBeLessThan(0.5)
    expect(file.text).toContain('<b>&"')
    expect(file.all).toContain('Card <i>title</i>')

    // The SVG drawing is in it, as pixels: its green shows.
    const { url, server } = await serve({
      '/': imagePage('alone', svgSize(svg).width, svgSize(svg).height),
      '/alone.svg': svg
    })
    const browser = await plainBrowser(`${url}/`, svgSize(svg))
    try {
      const shot = await browser.page.screenshot({ scale: 'css' })
      const green = await page.evaluate(async (data) => {
        const img = new Image()
        img.src = `data:image/png;base64,${data}`
        await img.decode()
        const canvas = document.createElement('canvas')
        canvas.width = img.width
        canvas.height = img.height
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(img, 0, 0)
        const all = ctx.getImageData(0, 0, img.width, img.height).data
        let count = 0
        for (let i = 0; i < all.length; i += 4)
          if (all[i] < 15 && all[i + 1] > 240 && all[i + 2] < 15) count++
        return count
      }, shot.toString('base64'))
      expect(green).toBeGreaterThan(5_000)
      expect((await pixels(shot)).magenta).toBeGreaterThan(5_000)
    } finally {
      await browser.close()
      server.close()
    }

    // Two exports in one HTML page do not share an id.
    const other = await saveSvg(join(folder, 'alone-again.svg'))
    const moving = readFileSync(join(folder, 'moving.svg'), 'utf8')
    expect(other, 'the same board gives the same file').toBe(svg)
    const clash = await page.evaluate(
      ([one, two]) => {
        const read = (text: string): string[] =>
          [...new DOMParser().parseFromString(text, 'image/svg+xml').querySelectorAll('[id]')].map(
            (el) => el.id
          )
        const first = new Set(read(one))
        return read(two).filter((id) => first.has(id))
      },
      [svg, moving]
    )
    expect(clash).toEqual([])

    // Small: a style is written only when it says something.
    expect(svg).not.toContain('fill-opacity:1;')
    expect(svg).not.toContain('font-style:normal')
    for (const count of [20, 100]) {
      writeBoard(
        `size-${count}`,
        Array.from({ length: count }, (_, i) => ({
          id: `n${i}`,
          x: (i % 10) * 220,
          y: Math.floor(i / 10) * 140,
          label: `Step ${i + 1}`
        })),
        Array.from({ length: count - 1 }, (_, i) => ({
          id: `e${i}`,
          source: `n${i}`,
          target: `n${i + 1}`
        }))
      )
      const res = await mcp.call('export_canvas', {
        folder,
        path: boardPath(`size-${count}`),
        format: 'svg'
      })
      test
        .info()
        .annotations.push({ type: `svg-bytes-${count}-nodes`, description: `${res.bytes}` })
      console.log(`svg of ${count} nodes: ${res.bytes} bytes`)
      expect(Number(res.bytes)).toBeLessThan(count * 1500)
    }
  })

  test('text keeps its width in another font', async () => {
    writeBoard(
      'lettering',
      [
        {
          id: 'long',
          x: 0,
          y: 0,
          width: 180,
          height: 80,
          label: 'Collect the answers of every team'
        },
        {
          id: 'sub',
          x: 260,
          y: 0,
          width: 220,
          height: 60,
          label: 'Review queue',
          props: { subtitle: 'waits for a second reader', icon: 'user' }
        },
        {
          id: 'choice',
          x: 0,
          y: 160,
          width: 200,
          height: 120,
          shape: 'diamond',
          label: 'Approved?'
        },
        {
          id: 'note',
          x: 260,
          y: 200,
          width: 220,
          height: 24,
          shape: 'text',
          label: 'A note in the margin',
          props: { style: { align: 'right', fontSize: 'l' } }
        },
        {
          id: 'phase',
          x: -18,
          y: -34,
          width: 516,
          height: 132,
          shape: 'frame',
          label: 'First phase of the work',
          props: { around: ['long', 'sub'] }
        },
        { id: 'gap', x: 520, y: 200, width: 160, height: 90, label: 'Above\n\nBelow' },
        {
          id: 'card',
          x: 520,
          y: 0,
          width: 240,
          height: 140,
          shape: 'harnu/mockup-card',
          label: '',
          props: {
            title: 'A rather long card title',
            status: 'in progress',
            subtitle: 'The second line of the card',
            body: 'The body of a card is HTML, so it wraps inside its own box when a font is wider.'
          }
        }
      ],
      [{ id: 'e1', source: 'long', target: 'choice', label: 'sends it on' }]
    )
    await open('lettering')
    const drawn = await pane().locator('.x6-graph-svg-viewport').evaluate(linesIn)
    const svg = await saveSvg(join(folder, 'lettering.svg'))

    // Firefox keeps a `textLength` on a `<text>` only, so every line is one. CI has no Firefox:
    // this structure is what stands for it.
    const lines = await page.evaluate((text) => {
      const doc = new DOMParser().parseFromString(text, 'image/svg+xml')
      const texts = [...doc.querySelectorAll('text')]
      return {
        onSpans: doc.querySelectorAll('tspan[textLength], tspan[lengthAdjust]').length,
        unheld: texts.filter(
          (el) =>
            !el.getAttribute('textLength') ||
            el.getAttribute('lengthAdjust') !== 'spacingAndGlyphs' ||
            el.children.length > 0
        ).length,
        count: texts.length
      }
    }, svg)
    expect(lines).toEqual({ onSpans: 0, unheld: 0, count: drawn.length })

    // Inline, so a style of the page can put another font in place of every one in the file.
    const size = svgSize(svg)
    const { url, server } = await serve({
      '/': `<!doctype html><html><head><style>
        body { margin: 0 }
        svg, svg text, svg tspan, svg foreignObject * { font-family: monospace !important }
      </style></head><body>${svg}</body></html>`
    })
    const browser = await plainBrowser(`${url}/`, size)
    try {
      const outside = browser.page
      const read = (): Promise<Line[]> => outside.locator('body > svg').evaluate(linesIn)
      const shown = await read()
      const byText = (lines: Line[]): string[] => lines.map((l) => l.text).sort()
      expect(byText(shown)).toEqual(byText(drawn))
      for (const word of ['Review queue', 'First phase of the work', 'sends it on', 'Approved?']) {
        expect(byText(shown)).toContain(word)
      }
      expect(byText(shown).some((text) => text.startsWith('waits for'))).toBe(true)
      for (const line of drawn) {
        const same = shown.find((l) => l.text === line.text)!
        expect(Math.abs(same.width - line.width), line.text).toBeLessThan(1.5)
        expect(Math.abs(same.x - line.x), `${line.text}: x`).toBeLessThan(1)
        expect(Math.abs(same.y - line.y), `${line.text}: y`).toBeLessThan(1)
      }

      // The font really is another: with the widths taken out, the lines are wider.
      await outside.locator('body > svg').evaluate((root) => {
        for (const el of root.querySelectorAll('[textLength]')) el.removeAttribute('textLength')
      })
      const loose = await read()
      const ratio = loose.reduce((n, l) => n + l.width, 0) / shown.reduce((n, l) => n + l.width, 0)
      expect(ratio).toBeGreaterThan(1.1)

      // A card's text is HTML: it lays itself out again inside the card.
      const card = await outside.locator('body > svg foreignObject').evaluate((frame) => {
        const root = frame.querySelector('div')!.getBoundingClientRect()
        return [...frame.querySelectorAll('div div, span, p')].map((el) => {
          const box = el.getBoundingClientRect()
          return {
            text: el.textContent,
            past: box.right - root.right,
            spills: el.scrollWidth - el.clientWidth,
            clipped: getComputedStyle(el).overflow === 'hidden'
          }
        })
      })
      for (const part of card) {
        expect(part.past, `${part.text} stays in the card`).toBeLessThanOrEqual(0.5)
        // What no longer fits is cut inside its own box, never drawn outside it.
        if (!part.clipped) expect(part.spills, `${part.text} fits its box`).toBeLessThanOrEqual(1)
      }
    } finally {
      await browser.close()
      server.close()
    }
  })

  test('a line written right to left stays where the pane has it', async () => {
    // Hebrew and Arabic words, written as escapes.
    const peace = '\u05e9\u05dc\u05d5\u05dd'
    const world = '\u05e2\u05d5\u05dc\u05dd'
    const team = '\u05e6\u05d5\u05d5\u05ea'
    const hello = '\u0645\u0631\u062d\u0628\u0627'
    const all = '\u0628\u0627\u0644\u0639\u0627\u0644\u0645'
    const labels = [
      `${peace} ${world}`,
      `${hello} ${all}`,
      `Deploy ${peace}`,
      `${world} deploy`,
      `3 ${team} ${peace}`,
      `42 items ${hello}`,
      `\u0001${team} ${world}`,
      `${peace} ${team}\u001b`,
      `\u001bleading ${world}`,
      `trailing ${team}\u0001`,
      `${peace} ${world} ${team} ${peace} ${world} ${team} and ${hello} ${all} again`
    ]
    const aligned = ['left', 'center', 'right'].flatMap((align, column) =>
      [
        `${world} ${team} ${align}`,
        `${align} ${all} ${hello}`,
        `\u0001${hello} ${align}\u001b`
      ].map((label, row) => ({
        id: `${align}${row}`,
        x: column * 260,
        y: 420 + row * 70,
        width: 220,
        height: 40,
        shape: 'text',
        label,
        props: { style: { align } }
      }))
    )
    writeBoard(
      'leftward',
      [
        ...labels.map((label, i) => ({
          id: `b${i}`,
          x: (i % 4) * 260,
          y: Math.floor(i / 4) * 130,
          width: 180,
          height: 90,
          label
        })),
        ...aligned,
        {
          id: 'sub',
          x: 0,
          y: 660,
          width: 240,
          height: 70,
          label: `${team} ${all}`,
          props: { subtitle: `${peace} ${hello} 7`, icon: 'user' }
        },
        { id: 'far', x: 620, y: 660, width: 160, height: 70, label: 'Far' },
        {
          id: 'phase',
          x: -20,
          y: 620,
          width: 280,
          height: 130,
          shape: 'frame',
          label: `${world} ${hello} 2`,
          props: { around: ['sub'] }
        }
      ],
      [{ id: 'e1', source: 'sub', target: 'far', label: `${all} ${peace}` }]
    )
    await open('leftward')
    const drawn = await pane().locator('.x6-graph-svg-viewport').evaluate(boxesIn)
    const svg = await saveSvg(join(folder, 'leftward.svg'))
    expect(drawn.length).toBeGreaterThan(labels.length + aligned.length + 4)

    // As saved, and with another font in place of every one in the file.
    for (const font of ['', 'svg text { font-family: monospace !important }']) {
      const { url, server } = await serve({
        '/': `<!doctype html><meta charset="utf-8"><style>body { margin: 0 } ${font}</style>${svg}`
      })
      const browser = await plainBrowser(`${url}/`, svgSize(svg))
      try {
        const shown = await browser.page.locator('body > svg').evaluate(boxesIn)
        expect(shown.map((l) => l.text).sort()).toEqual(drawn.map((l) => l.text).sort())
        const moved = movedLines(drawn, shown)
        expect(moved, font || 'as saved').toEqual([])
      } finally {
        await browser.close()
        server.close()
      }
    }
  })

  test('no character in a label stops the export', async () => {
    const codes = (from: number, to: number): number[] =>
      Array.from({ length: to - from + 1 }, (_, i) => from + i)
    const odd: [string, string][] = [
      ...[
        ...codes(0x00, 0x1f),
        ...codes(0x7f, 0x9f),
        0xad,
        ...codes(0x200b, 0x200f),
        ...codes(0x2028, 0x202e),
        ...codes(0x2060, 0x2069),
        0xfeff,
        0xfffe,
        0xffff
      ].map((code): [string, string] => [
        code.toString(16).padStart(4, '0'),
        String.fromCharCode(code)
      ]),
      ['half', '\ud800'],
      ['family', '\ud83d\udc69\u200d\ud83d\udc69\u200d\ud83d\udc67'],
      ['mark', 'e\u0301']
    ]
    const labels = [
      ...odd.flatMap(([name, char]) => [`${char}s${name}`, `m${char}${name}`, `e${name}${char}`]),
      'two  spaces',
      'a\ttab',
      // Lines of nothing but such characters.
      '\f\f',
      '\u0001\u0002',
      '\u200b\u200b',
      '\u0007\f\u001b',
      'above\n\f\nbelow'
    ]
    writeBoard(
      'sweep',
      [
        ...labels.map((label, i) => ({
          id: `t${i}`,
          x: (i % 6) * 200,
          y: Math.floor(i / 6) * 40,
          width: 180,
          height: 24,
          shape: 'text',
          label
        })),
        {
          id: 'boxed',
          x: 1240,
          y: 40,
          width: 200,
          height: 80,
          label: 'ab\fcd',
          props: { subtitle: 'sub\ftitle', icon: 'user' }
        },
        { id: 'far', x: 1640, y: 40, width: 120, height: 80, label: '\fledger' },
        {
          id: 'phase',
          x: 1220,
          y: 0,
          width: 240,
          height: 140,
          shape: 'frame',
          label: 'na\fme',
          props: { around: ['boxed'] }
        }
      ],
      [{ id: 'e1', source: 'boxed', target: 'far', label: 'ar\frow\f' }]
    )
    await open('sweep')
    const drawn = await pane().locator('.x6-graph-svg-viewport').evaluate(boxesIn)
    expect(drawn.length).toBeGreaterThan(odd.length * 2.5)

    const res = await mcp.call('export_canvas', { folder, path: boardPath('sweep'), format: 'svg' })
    expect(res, JSON.stringify(res)).toMatchObject({ ok: true })
    const svg = readFileSync(String(res.path), 'utf8')
    const broken = await page.evaluate(
      (text) =>
        new DOMParser().parseFromString(text, 'image/svg+xml').querySelector('parsererror')
          ?.textContent ?? '',
      svg
    )
    expect(broken).toBe('')

    const { url, server } = await serve({
      '/': `<!doctype html><meta charset="utf-8"><style>body { margin: 0 }</style>${svg}`
    })
    const browser = await plainBrowser(`${url}/`, { width: 1200, height: 800 })
    try {
      const shown = await browser.page.locator('body > svg').evaluate(boxesIn)
      expect(movedLines(drawn, shown)).toEqual([])
    } finally {
      await browser.close()
      server.close()
    }

    // The other pictures of the same board.
    for (const call of [
      mcp.call('export_canvas', { folder, path: boardPath('sweep'), format: 'png' }),
      mcp.call('view_canvas', { folder, path: boardPath('sweep') })
    ]) {
      expect(await call).toMatchObject({ ok: true })
    }
  })

  test('a line that cannot be measured does not stop the export', async () => {
    writeBoard('unmeasured', [
      { id: 'a', x: 0, y: 0, width: 220, height: 90, label: 'first line\nboom goes here' },
      { id: 'b', x: 300, y: 0, width: 220, height: 90, label: 'another box' }
    ])
    // The browser's own measuring throws for one line: first its characters, then its box too.
    const plant = (box: boolean): Promise<void> =>
      page.evaluate((alsoBox) => {
        const names = ['getExtentOfChar', 'getStartPositionOfChar', 'getSubStringLength']
        const kept: [object, string, unknown][] = []
        const fail = (proto: object, name: string): void => {
          const real = (proto as Record<string, (...args: unknown[]) => unknown>)[name]
          kept.push([proto, name, real])
          ;(proto as Record<string, unknown>)[name] = function (this: Element, ...args: unknown[]) {
            const line = this.localName === 'tspan' && this.textContent!.includes('boom')
            if (line) throw new DOMException('planted', 'IndexSizeError')
            return real.apply(this, args)
          }
        }
        const text = SVGTextContentElement.prototype
        if (!alsoBox) fail(text, names[0])
        else for (const name of names) fail(text, name)
        if (alsoBox) fail(SVGGraphicsElement.prototype, 'getBBox')
        ;(window as { unplant?: () => void }).unplant = () => {
          for (const [proto, name, real] of kept.reverse()) {
            ;(proto as Record<string, unknown>)[name] = real
          }
        }
      }, box)

    await open('unmeasured')
    const drawn = await pane().locator('.x6-graph-svg-viewport').evaluate(boxesIn)

    for (const alsoBox of [false, true]) {
      await plant(alsoBox)
      try {
        const res = await mcp.call('export_canvas', {
          folder,
          path: boardPath('unmeasured'),
          format: 'svg',
          out: `unmeasured-${alsoBox}.svg`
        })
        expect(res, JSON.stringify(res)).toMatchObject({ ok: true })
        const svg = readFileSync(String(res.path), 'utf8')
        const { url, server } = await serve({
          '/': `<!doctype html><meta charset="utf-8"><style>body { margin: 0 }</style>${svg}`
        })
        const browser = await plainBrowser(`${url}/`, svgSize(svg))
        try {
          const shown = await browser.page.locator('body > svg').evaluate(boxesIn)
          expect(shown).toHaveLength(3)
          expect(movedLines(drawn, shown), `box too: ${alsoBox}`).toEqual([])
        } finally {
          await browser.close()
          server.close()
        }
      } finally {
        await page.evaluate(() => (window as { unplant?: () => void }).unplant!())
      }
    }
  })

  test('the SVG leaves the page it is put in alone', async () => {
    writeBoard('carded', [
      {
        id: 'card',
        x: 0,
        y: 0,
        width: 240,
        height: 120,
        shape: 'harnu/mockup-card',
        label: '',
        props: { title: 'Card', body: 'Words' }
      }
    ])
    writeBoard('plain', [{ id: 'box', x: 0, y: 0, label: 'Box' }])
    // With a card on the board, and without one.
    for (const name of ['carded', 'plain']) {
      const res = await mcp.call('export_canvas', {
        folder,
        path: boardPath(name),
        format: 'svg'
      })
      const svg = readFileSync(String(res.path), 'utf8')
      const { url, server } = await serve({
        '/':
          '<!doctype html><html><head><style>' +
          'body { margin: 7px; color: rgb(1, 2, 3); font-family: serif }' +
          `</style></head><body>${svg}</body></html>`
      })
      const browser = await plainBrowser(`${url}/`, { width: 800, height: 600 })
      try {
        const body = await browser.page.evaluate(() => {
          const style = getComputedStyle(document.body)
          return {
            attributes: document.body.getAttributeNames(),
            margin: style.margin,
            color: style.color,
            font: style.fontFamily
          }
        })
        expect(body, name).toEqual({
          attributes: [],
          margin: '7px',
          color: 'rgb(1, 2, 3)',
          font: 'serif'
        })
      } finally {
        await browser.close()
        server.close()
      }
    }
  })

  test('the SVG holds the board as shown, and the verb says its size', async () => {
    writeBoard('draft', [{ id: 'kept', x: 0, y: 0, label: 'Saved' }])
    await open('draft')

    // The verb, through the window: one unit a pixel, and the size the file has.
    const res = await mcp.call('export_canvas', {
      folder,
      path: boardPath('draft'),
      format: 'svg'
    })
    const written = readFileSync(String(res.path), 'utf8')
    expect(res.scale).toBe(1)
    expect({ width: res.width, height: res.height }).toEqual(svgSize(written))
    expect(res.bytes).toBe(Buffer.byteLength(written))

    // The pane: an edit nothing has saved is in the file it writes.
    const file = readFileSync(boardPath('draft'))
    await pane().getByRole('button', { name: 'Rectangle', exact: false }).click()
    const host = (await pane().getByTestId('diagram-canvas-host').boundingBox())!
    await page.mouse.click(host.x + 90, host.y + host.height - 80)
    await page.getByTestId('diagram-rename-input').fill('Drafted')
    const svg = await saveSvg(join(folder, 'draft.svg'))
    expect(svg).toContain('>Drafted<')
    expect(svgSize(svg).height).toBeGreaterThan(svgSize(written).height)
    expect(readFileSync(boardPath('draft')).equals(file), 'the board file is untouched').toBe(true)
  })

  test('the SVG carries pictures, not what was written inside them', async () => {
    const assets = join(canvasDir(), 'assets')
    mkdirSync(assets, { recursive: true })
    // Left half red, right half blue: turned a quarter, red is on top.
    const jpeg = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 40
      canvas.height = 20
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#ff0000'
      ctx.fillRect(0, 0, 20, 20)
      ctx.fillStyle = '#0000ff'
      ctx.fillRect(20, 0, 20, 20)
      return canvas.toDataURL('image/jpeg', 0.95).split(',')[1]
    })
    writeFileSync(join(assets, 'noted.png'), withText(solidPng(40, 40, [255, 0, 255])))
    writeFileSync(join(assets, 'turned.jpg'), withExif(Buffer.from(jpeg, 'base64')))
    writeFileSync(
      join(assets, 'dot.gif'),
      Buffer.from('R0lGODlhAQABAIAAAP8AAP///yH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64')
    )
    // A drawing that calls itself a PNG: no picture can be made of it.
    writeFileSync(
      join(assets, 'fake.png'),
      '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><script>alert(1)</script></svg>'
    )
    writeBoard(
      'pictures',
      ['noted.png', 'turned.jpg', 'dot.gif', 'fake.png'].map((src, i) => ({
        id: `p${i}`,
        x: i * 160,
        y: 0,
        width: 120,
        height: 120,
        shape: 'image',
        label: src,
        props: { src: `assets/${src}` }
      }))
    )
    await open('pictures')
    const svg = await saveSvg(join(folder, 'pictures.svg'))
    const urls = [...svg.matchAll(/(?:xlink:)?href="(data:[^"]*)"/g)].map((m) => m[1])
    expect(urls.map((url) => url.slice(0, url.indexOf(';')))).toEqual([
      'data:image/png',
      'data:image/jpeg',
      'data:image/png'
    ])
    for (const url of urls) {
      const bytes = Buffer.from(url.split(',')[1], 'base64').toString('latin1')
      for (const word of ['someone', 'GPS', 'Exif', 'tEXt', '<script']) {
        expect(bytes, word).not.toContain(word)
      }
    }
    // Its own pixels, and the turn the camera asked for.
    const read = await page.evaluate(
      (list) =>
        Promise.all(
          list.map(async (url) => {
            const img = new Image()
            img.src = url
            await img.decode()
            const canvas = document.createElement('canvas')
            canvas.width = img.naturalWidth
            canvas.height = img.naturalHeight
            const ctx = canvas.getContext('2d')!
            ctx.drawImage(img, 0, 0)
            const at = (y: number): string =>
              [...ctx.getImageData(0, y, 1, 1).data.slice(0, 3)]
                .map((v) => (v > 200 ? 'f' : v < 55 ? '0' : '?'))
                .join('')
            return {
              size: [canvas.width, canvas.height],
              top: at(2),
              bottom: at(canvas.height - 3)
            }
          })
        ),
      urls
    )
    expect(read[0].size).toEqual([40, 40])
    expect(read[1]).toEqual({ size: [20, 40], top: 'f00', bottom: '00f' })
    expect(read[2].size).toEqual([1, 1])
  })

  test('the SVG writes what shows through as opacity', async () => {
    const tones = ['green', 'amber', 'red', 'blue', 'purple', 'muted']
    writeBoard(
      'tones',
      tones.map((tone, i) => ({
        id: tone,
        x: (i % 3) * 200,
        y: Math.floor(i / 3) * 100,
        label: tone,
        props: { style: { tone, opacity: i === 0 ? 50 : 100 } }
      }))
    )
    await open('tones')
    const png = await save(join(folder, 'tones.png'))
    const svg = await saveSvg(join(folder, 'tones.svg'))
    // Programs that do not read `rgba()` in an SVG paint it black.
    expect(svg).not.toMatch(/rgba\(|color\(|transparent/)
    expect(svg).toMatch(/fill-opacity:0?\.\d/)

    const size = svgSize(svg)
    const shown = { width: size.width * 2, height: size.height * 2 }
    const { url, server } = await serve({
      '/': imagePage('tones', shown.width, shown.height),
      '/tones.svg': svg
    })
    const browser = await plainBrowser(`${url}/`, shown)
    try {
      const shot = await browser.page.screenshot({
        clip: { x: 0, y: 0, ...shown },
        scale: 'css'
      })
      const likeness = await differing(shot, png, [], 12)
      expect(likeness.outside / likeness.total).toBeLessThan(0.01)
    } finally {
      await browser.close()
      server.close()
    }
  })
})
