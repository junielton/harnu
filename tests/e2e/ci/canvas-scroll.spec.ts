import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { launchApp } from './fixtures/launch-app'
import { connectMcp, type McpClient } from './fixtures/mcp-client'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { realTmpdir } from '../../helpers/tmp'

/**
 * Scrolling the board, in the BUILT app (spec `docs/specs/2026-12-30-canvas-shapes/spec.md`,
 * S-2). Every gesture is made with the real pointer, wheel and keyboard, and positions are read
 * from what the browser drew.
 *
 * Set `HARNU_SCROLL_CAPTURES` to a directory to keep pictures of the pane and the distances
 * measured between a moving end and the pointer.
 *
 * Requires `VITE_HARNU_E2E=1 npm run build` first. NO `--remote-debugging-port` (see `launch-app.ts`).
 */

const WIDTH = 1600
const HEIGHT = 900
const STARTUP_TIMEOUT = 30_000
const CAPTURES = process.env.HARNU_SCROLL_CAPTURES ?? ''

interface Point {
  x: number
  y: number
}
interface Box extends Point {
  width: number
  height: number
}
interface SavedNode {
  id: string
  x: number
  y: number
  width: number
  height: number
}
interface SavedDoc {
  nodes: SavedNode[]
}

let app: ElectronApplication
let page: Page
let userData: string
let folder: string
let boardPath = ''
let mcp: McpClient
const measured: string[] = []

// ── The board ─────────────────────────────────────────────────────────────────

const node = (
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  label: string
): Record<string, unknown> => ({
  id,
  shape: 'box',
  x,
  y,
  width,
  height,
  label,
  origin: 'agent'
})

const BOARD = {
  capycanvas: 1,
  meta: { title: 'scroll' },
  nodes: [
    node('n-plain', 0, 0, 128, 48, 'Plan'),
    node('n-two', 256, 0, 192, 64, 'Build'),
    node('n-third', 0, 176, 128, 48, 'Ship')
  ],
  edges: []
}

// ── Specs ─────────────────────────────────────────────────────────────────────

test.describe('canvas scroll (S-2)', () => {
  test.beforeAll(async () => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-ci-scroll-'))
    folder = mkdtempSync(join(realTmpdir(), 'harnu-ci-scroll-board-'))
    seedTranscript(userData, folder)
    app = await launchApp({ userData })
    page = await app.firstWindow()
    await openPane()
  })

  test.afterAll(async () => {
    if (CAPTURES && measured.length) {
      mkdirSync(CAPTURES, { recursive: true })
      writeFileSync(join(CAPTURES, 'measured.txt'), `${measured.join('\n')}\n`)
    }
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

  test('scroll moves the board', async () => {
    await showBoard()

    for (const tool of ['select', 'hand', 'rectangle']) {
      await test.step(`both axes, and sideways with Shift, in the ${tool} tool`, async () => {
        await pane().getByTestId(`canvas-tool-${tool}`).click()
        await page.mouse.move(...xy(await blank()))
        await scrollMoves([40, 24], { x: -40, y: -24 })
        await scrollMoves([-40, -24], { x: 40, y: 24 })
        await page.keyboard.down('Shift')
        await scrollMoves([0, 48], { x: -48, y: 0 })
        await scrollMoves([0, -48], { x: 48, y: 0 })
        await page.keyboard.up('Shift')
      })
    }

    await test.step('with the focus outside the pane', async () => {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
      await page.mouse.move(...xy(await blank()))
      await scrollMoves([32, 64], { x: -32, y: -64 })
    })

    await test.step('no undo step and nothing unsaved', async () => {
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
      await expect(pane().getByTestId('diagram-undo')).toBeDisabled()
    })

    await test.step('Ctrl and scroll zooms at the pointer, and the percentage says so', async () => {
      await showBoard()
      const at = centre(await nodeBox('n-plain'))
      await page.mouse.move(at.x, at.y)
      await page.keyboard.down('Control')
      for (const direction of [-1, 1, 1]) {
        const was = await viewScale()
        await page.mouse.wheel(0, 100 * direction)
        await expect.poll(viewScale).not.toBe(was)
        await settled()
        const now = await viewScale()
        await expect(pane().getByTestId('diagram-zoom')).toHaveText(`${Math.round(now * 100)}%`)
        expectNear(centre(await nodeBox('n-plain')), at, 1.5, 'the point under the pointer')
      }
      await page.keyboard.up('Control')
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
      await expect(pane().getByTestId('diagram-undo')).toBeDisabled()
    })
  })

  test('scroll with something else going on', async () => {
    test.setTimeout(240_000)
    const scroll: Point = { x: 96, y: 48 }

    for (const zoom of [0.5, 1, 1.5] as const) {
      await test.step(`zoom ${zoom}: a shape being dragged`, async () => {
        await showBoard()
        await setZoom(zoom)
        const grab = centre(await nodeBox('n-plain'))
        await page.mouse.move(grab.x, grab.y)
        await page.mouse.down()
        await page.mouse.move(grab.x + 96, grab.y + 96, { steps: 6 })
        await expect
          .poll(async () => distance(centre(await nodeBox('n-plain')), at(grab, 96, 96)))
          .toBeLessThanOrEqual(1)
        await scrollBoard(scroll.x, scroll.y)
        await follows(`zoom ${zoom} drag`, async () =>
          distance(centre(await nodeBox('n-plain')), at(grab, 96, 96))
        )
        await page.mouse.up()
      })

      await test.step(`zoom ${zoom}: a shape being resized`, async () => {
        await showBoard()
        await setZoom(zoom)
        const box = await nodeBox('n-two')
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
        const handle = pane().locator('.x6-widget-transform-resize[data-position="bottom-right"]')
        const grab = centre(await boxOf(handle))
        await page.mouse.move(grab.x, grab.y)
        await page.mouse.down()
        const to = at(grab, 96, 48)
        await page.mouse.move(to.x, to.y, { steps: 6 })
        const corner = async (): Promise<Point> => {
          const b = await nodeBox('n-two')
          return { x: b.x + b.width, y: b.y + b.height }
        }
        await settled()
        const was = minus(await corner(), to)
        await scrollBoard(scroll.x, scroll.y)
        await follows(`zoom ${zoom} resize`, async () => distance(minus(await corner(), to), was))
        // The corner that is not being pulled went with the board.
        expectNear(await nodeBox('n-two'), at(box, -scroll.x, -scroll.y), 1.5, 'the fixed corner')
        await page.mouse.up()
      })

      await test.step(`zoom ${zoom}: an arrow being drawn`, async () => {
        await showBoard()
        await setZoom(zoom)
        await pane().getByTestId('canvas-tool-arrow').click()
        const from = centre(await nodeBox('n-plain'))
        const to = await blank()
        await page.mouse.move(from.x, from.y)
        await page.mouse.down()
        await page.mouse.move(to.x, to.y, { steps: 10 })
        // The line stops short of the pointer, under its head: by the same gap, on its own line.
        await settled()
        const gap = (await drawnEnd(to)).short
        expect(gap, 'the line reaches the pointer').toBeLessThanOrEqual(2.5 * zoom + 1)
        await scrollBoard(scroll.x, -scroll.y)
        await follows(`zoom ${zoom} arrow`, async () => {
          const end = await drawnEnd(to)
          return Math.max(Math.abs(end.short - gap), end.aside)
        })
        await page.mouse.up()
      })

      for (const [kind, moving] of [
        ['selection box', 'select'],
        ['new shape', 'rectangle']
      ] as const) {
        await test.step(`zoom ${zoom}: a ${kind} being pulled`, async () => {
          await showBoard()
          await setZoom(zoom)
          await pane().getByTestId(`canvas-tool-${moving}`).click()
          const start = await blank()
          // No scroll below leaves the box flat: a flat one is drawn as its two borders.
          const to = at(start, -64, -32)
          await page.mouse.move(start.x, start.y)
          await page.mouse.down()
          await page.mouse.move(to.x, to.y, { steps: 6 })
          const band =
            moving === 'select'
              ? pane().locator('.x6-widget-selection-rubberband')
              : pane().getByTestId('diagram-draw-preview')
          const cornersAre = async (first: Point): Promise<number> =>
            offCorners(await boxOf(band), first, to)
          await expect.poll(() => cornersAre(start)).toBeLessThanOrEqual(2)
          // Once growing the box, once carrying the first corner past the pointer.
          await scrollBoard(scroll.x, scroll.y)
          await follows(`zoom ${zoom} ${kind}`, () => cornersAre(at(start, -96, -48)), 2)
          await scrollBoard(-scroll.x * 3, -scroll.y * 3)
          await follows(`zoom ${zoom} ${kind}, flipped`, () => cornersAre(at(start, 192, 96)), 2)
          await scrollBoard(scroll.x * 2, scroll.y * 2)
          await follows(`zoom ${zoom} ${kind}, back`, () => cornersAre(start), 2)
          await page.mouse.up()
        })
      }
    }

    await test.step('several shapes being dragged together', async () => {
      await showBoard()
      const plain = centre(await nodeBox('n-plain'))
      const build = centre(await nodeBox('n-two'))
      await page.mouse.click(plain.x, plain.y)
      await page.keyboard.down('Shift')
      await page.mouse.click(build.x, build.y)
      await page.keyboard.up('Shift')
      await expect(pane().locator('.x6-widget-selection-box')).toHaveCount(2)
      await page.mouse.move(plain.x, plain.y)
      await page.mouse.down()
      await page.mouse.move(plain.x + 96, plain.y + 96, { steps: 6 })
      await settled()
      // The grid may hold the shapes a few pixels off the pointer: the same few after a scroll.
      const offs = async (): Promise<Point[]> => [
        minus(centre(await nodeBox('n-plain')), at(plain, 96, 96)),
        minus(centre(await nodeBox('n-two')), at(build, 96, 96))
      ]
      const was = await offs()
      await scrollBoard(scroll.x, scroll.y)
      await follows('several shapes', async () =>
        Math.max(...(await offs()).map((off, i) => distance(off, was[i])))
      )
      await page.mouse.up()
    })

    await test.step('an arrow’s end being moved', async () => {
      await showBoard()
      await pane().getByTestId('canvas-tool-arrow').click()
      await page.mouse.move(...xy(centre(await nodeBox('n-plain'))))
      await page.mouse.down()
      await page.mouse.move(...xy(centre(await nodeBox('n-two'))), { steps: 10 })
      await page.mouse.up()
      await expect(pane().locator('g.x6-edge')).toHaveCount(1)
      const dot = pane().locator('[data-testid="canvas-end-dot"][data-end="target"]')
      const to = await blank()
      await page.mouse.move(...xy(centre(await boxOf(dot))))
      await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 10 })
      await settled()
      const gap = (await drawnEnd(to)).short
      await scrollBoard(scroll.x, -scroll.y)
      await follows('an arrow’s end', async () => {
        const end = await drawnEnd(to)
        return Math.max(Math.abs(end.short - gap), end.aside)
      })
      await page.mouse.up()
    })

    await test.step('the first corner of a new shape is where the file has it', async () => {
      await showBoard()
      await pane().getByTestId('canvas-tool-rectangle').click()
      const start = await blank()
      const to = at(start, 64, 48)
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 6 })
      await scrollBoard(96, 48)
      await page.mouse.up()
      await page.keyboard.press('Escape')
      const made = (await saveAndRead()).nodes.find((n) => !BOARD.nodes.some((b) => b.id === n.id))!
      expect([made.width, made.height]).toEqual([160, 96])
    })

    await test.step('a scroll over the toolbar of a drag moves the board too', async () => {
      await showBoard()
      const grab = centre(await nodeBox('n-plain'))
      await page.mouse.move(grab.x, grab.y)
      await page.mouse.down()
      const over = centre(await boxOf(pane().getByTestId('canvas-toolbar')))
      await page.mouse.move(over.x, over.y, { steps: 8 })
      await scrollBoard(0, 48)
      await page.mouse.up()
    })

    await test.step('the name’s field stays open and on its shape', async () => {
      await showBoard()
      const box = await nodeBox('n-two')
      await page.mouse.dblclick(...xy(centre(box)))
      await expect(field()).toBeFocused()
      const gap = minus(centre(await boxOf(field())), centre(box))
      await page.mouse.move(...xy(await blank()))
      await scrollMoves([48, 32], { x: -48, y: -32 }, 'n-two')
      await expect(field()).toBeFocused()
      await expect(field()).toHaveValue('Build')
      await expect
        .poll(async () =>
          distance(minus(centre(await boxOf(field())), centre(await nodeBox('n-two'))), gap)
        )
        .toBeLessThanOrEqual(1.5)
      await page.keyboard.press('Escape')
    })

    for (const how of ['Hand tool', 'held Space', 'right button'] as const) {
      await test.step(`a scroll adds to a drag with the ${how}`, async () => {
        await showBoard()
        const was = await nodeBox('n-plain')
        const start = await blank()
        if (how === 'Hand tool') await pane().getByTestId('canvas-tool-hand').click()
        if (how === 'held Space') await page.keyboard.down('Space')
        const button = how === 'right button' ? 'right' : 'left'
        await page.mouse.move(start.x, start.y)
        await page.mouse.down({ button })
        await page.mouse.move(start.x - 48, start.y - 32, { steps: 4 })
        await expect.poll(async () => (await nodeBox('n-plain')).x).toBeCloseTo(was.x - 48, 0)
        await page.mouse.wheel(0, 96)
        await expect.poll(async () => (await nodeBox('n-plain')).y).toBeCloseTo(was.y - 32 - 96, 0)
        await page.mouse.move(start.x - 80, start.y - 32, { steps: 4 })
        await expect
          .poll(async () => distance(await nodeBox('n-plain'), at(was, -80, -128)))
          .toBeLessThanOrEqual(1)
        await page.mouse.up({ button })
        if (how === 'held Space') await page.keyboard.up('Space')
      })
    }

    await test.step('with the Eraser held, a scroll marks nothing until the next move', async () => {
      await showBoard()
      await pane().getByTestId('canvas-tool-eraser').click()
      const start = await blank()
      const target = centre(await nodeBox('n-plain'))
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.wheel(target.x - start.x, target.y - start.y)
      await expect
        .poll(async () => distance(centre(await nodeBox('n-plain')), start))
        .toBeLessThanOrEqual(1)
      await page.waitForTimeout(150)
      await expect(pane().locator('.canvas-erase-mark')).toHaveCount(0)
      await page.mouse.move(start.x + 12, start.y)
      await expect(pane().locator('.canvas-erase-mark')).toHaveCount(1)
      await page.mouse.up()
      await expect(pane().locator('g.x6-node')).toHaveCount(BOARD.nodes.length - 1)
      await page.keyboard.press('Control+z')
      await expect(pane().locator('g.x6-node')).toHaveCount(BOARD.nodes.length)
    })

    await test.step('a scroll over what floats on the board does not move or zoom it', async () => {
      await showBoard()
      const third = await nodeBox('n-third')
      const stays = async (what: string, over: Locator): Promise<void> => {
        await page.mouse.move(...xy(centre(await boxOf(over))))
        const before = [await nodeBox('n-third'), await viewScale()]
        await page.mouse.wheel(30, 30)
        await page.keyboard.down('Control')
        await page.mouse.wheel(0, -100)
        await page.keyboard.up('Control')
        await page.waitForTimeout(200)
        expect([await nodeBox('n-third'), await viewScale()], what).toEqual(before)
      }
      await stays('the toolbar', pane().getByTestId('canvas-toolbar'))
      await stays('the zoom buttons', pane().getByTestId('diagram-zoom'))
      await select('n-plain')
      await stays('the panel', pane().getByTestId('canvas-properties'))
      await pane().getByTestId('canvas-content-icon').click()
      await stays('a popover', pane().getByTestId('canvas-icon-picker'))
      await page.keyboard.press('Escape')
      await pane().getByTestId('diagram-export').click()
      await stays('a menu', page.getByRole('menu'))
      await page.keyboard.press('Escape')
      await page.mouse.dblclick(...xy(centre(await nodeBox('n-two'))))
      await stays('an open text field', field())
      await expect(field()).toBeFocused()
      await page.keyboard.press('Escape')
      expectNear(await nodeBox('n-third'), third, 0.5, 'the board never moved')
    })
  })
})

// ── Helpers ───────────────────────────────────────────────────────────────────

const pane = (): Locator => page.getByTestId('diagram-pane')
const field = (): Locator => pane().getByTestId('diagram-rename-input')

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

/** Put the fixture on disk, read it again and fit it: a clean board, empty history, Select. */
async function showBoard(): Promise<void> {
  await focusPane()
  await page.keyboard.press('Escape')
  await page.keyboard.press('v')
  await saveIfDirty()
  writeFileSync(boardPath, JSON.stringify(BOARD, null, 2))
  // The same count of shapes is on screen before the file is read again, so wait for one of the
  // drawn shapes to be replaced.
  const drawn = await pane().locator('g.x6-node').first().elementHandle()
  await pane()
    .getByRole('button', { name: /^(Reload canvas|Recarregar canvas)$/ })
    .click()
  await page.waitForFunction((el) => !el?.isConnected, drawn)
  await expect(pane().locator('g.x6-node')).toHaveCount(BOARD.nodes.length)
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

async function saveIfDirty(): Promise<void> {
  if ((await pane().getByTestId('diagram-dirty-dot').count()) === 0) return
  await page.keyboard.press('Control+s')
  await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
}

async function saveAndRead(): Promise<SavedDoc> {
  await expect(pane().getByTestId('diagram-dirty-dot')).toBeVisible()
  await page.keyboard.press('Control+s')
  await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
  return JSON.parse(readFileSync(boardPath, 'utf8')) as SavedDoc
}

async function viewScale(): Promise<number> {
  return page.evaluate(
    () =>
      (
        document.querySelector(
          '[data-testid="diagram-pane"] .x6-graph-svg-viewport'
        ) as SVGGraphicsElement
      ).getCTM()!.a
  )
}

/**
 * Zoom to exactly 0.5, 1 or 1.5 from a fitted board (scale 1). The wheel rounds to steps of 0.05,
 * the button multiplies by 1.2: four wheel notches out reach 0.5, and five buttons in plus one
 * notch reach 1.5.
 */
async function setZoom(zoom: 0.5 | 1 | 1.5): Promise<void> {
  expect(await viewScale(), 'the board fits at 100%').toBeCloseTo(1, 5)
  if (zoom === 1) return
  const host = await boxOf(pane().getByTestId('diagram-canvas-host'))
  await page.mouse.move(host.x + host.width / 2, host.y + host.height / 2)
  const notch = async (direction: 1 | -1): Promise<void> => {
    const was = await viewScale()
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, 100 * direction)
    await page.keyboard.up('Control')
    await expect.poll(viewScale).not.toBe(was)
  }
  for (let i = 0; i < 4; i++) await notch(1)
  if (zoom === 1.5) {
    for (let i = 0; i < 5; i++) {
      await pane().getByRole('button', { name: 'Zoom in', exact: true }).click()
    }
    await page.mouse.move(host.x + host.width / 2, host.y + host.height / 2)
    await notch(-1)
  }
  await settled()
  expect(await viewScale()).toBeCloseTo(zoom, 5)
}

/** A point of the board with nothing on it or floating over it, low and to the right. */
async function blank(): Promise<Point> {
  const host = await boxOf(pane().getByTestId('diagram-canvas-host'))
  const point = { x: host.x + host.width * 0.72, y: host.y + host.height * 0.72 }
  const what = await page.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x, y)
    if (!el?.closest('[data-testid="diagram-canvas-host"]')) return 'not the board'
    return el.closest('.x6-cell') ? 'a cell' : 'blank'
  }, xy(point))
  expect(what, 'the point used as blank board').toBe('blank')
  return point
}

/** Scroll, and wait for a shape nobody is holding to have gone with the board. */
async function scrollBoard(dx: number, dy: number): Promise<void> {
  await scrollMoves([dx, dy], { x: -dx, y: -dy }, 'n-third')
}

/** Scroll by `by` and expect the shape to have gone `gone` on screen. */
async function scrollMoves(by: [number, number], gone: Point, id = 'n-plain'): Promise<void> {
  const was = await nodeBox(id)
  await page.mouse.wheel(...by)
  await expect
    .poll(async () => distance(await nodeBox(id), at(was, gone.x, gone.y)), `wheel ${by}`)
    .toBeLessThanOrEqual(1)
}

/** The moving end is `off` px from the pointer: within `limit`, once the scroll is drawn. */
async function follows(what: string, off: () => Promise<number>, limit = 1): Promise<void> {
  await settled()
  await expect.poll(off, what).toBeLessThanOrEqual(limit)
  measured.push(`${what}: ${(await off()).toFixed(2)} px from the pointer`)
  if (/zoom (0\.5|1|1\.5) (drag|selection box)$/.test(what)) await capture(what)
}

/** How far the drawn box's corners are from the two it should be pulled between. */
function offCorners(box: Box, first: Point, pointer: Point): number {
  return Math.max(
    Math.abs(box.x - Math.min(first.x, pointer.x)),
    Math.abs(box.y - Math.min(first.y, pointer.y)),
    Math.abs(box.x + box.width - Math.max(first.x, pointer.x)),
    Math.abs(box.y + box.height - Math.max(first.y, pointer.y))
  )
}

/**
 * The end of the arrow being drawn, against `pointer`: how far short of it the line stops, and
 * how far to the side of the line's own direction the pointer is. Both in screen pixels.
 */
async function drawnEnd(pointer: Point): Promise<{ short: number; aside: number }> {
  return page.evaluate(([x, y]) => {
    const path = [...document.querySelectorAll('[data-testid="diagram-pane"] g.x6-edge')]
      .at(-1)!
      .querySelector('path')!
    const m = path.getScreenCTM()!
    const onScreen = (length: number): { x: number; y: number } => {
      const p = path.getPointAtLength(length)
      return { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f }
    }
    const total = path.getTotalLength()
    const end = onScreen(total)
    const before = onScreen(total - 1)
    const size = Math.hypot(end.x - before.x, end.y - before.y)
    const along = { x: (end.x - before.x) / size, y: (end.y - before.y) / size }
    const rest = { x: x - end.x, y: y - end.y }
    return {
      short: rest.x * along.x + rest.y * along.y,
      aside: Math.abs(rest.x * along.y - rest.y * along.x)
    }
  }, xy(pointer))
}

async function capture(name: string): Promise<void> {
  if (!CAPTURES) return
  mkdirSync(CAPTURES, { recursive: true })
  await pane().screenshot({ path: join(CAPTURES, `${name.replace(/[ .]+/g, '-')}.png`) })
}

async function select(id: string): Promise<void> {
  await focusPane()
  await page.keyboard.press('Escape')
  const box = await nodeBox(id)
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 6)
  await expect(pane().getByTestId('canvas-properties')).toBeVisible()
}

/** Where it is drawn. It retries: the pane redraws on its own when the file changes. */
async function boxOf(locator: Locator): Promise<Box> {
  let box: Box | null = null
  await expect
    .poll(async () => (box = await locator.boundingBox()), `${String(locator)} on screen`)
    .not.toBeNull()
  return box as unknown as Box
}

const nodeBox = (id: string): Promise<Box> =>
  boxOf(pane().locator(`g.x6-node[data-cell-id="${id}"] > :first-child`))

const centre = (b: Box): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })
const xy = (p: Point): [number, number] => [p.x, p.y]
const at = (p: Point, dx: number, dy: number): Point => ({ x: p.x + dx, y: p.y + dy })
const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y })
const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y)
const expectNear = (a: Point, b: Point, limit: number, what: string): void =>
  expect(distance(a, b), what).toBeLessThanOrEqual(limit)
