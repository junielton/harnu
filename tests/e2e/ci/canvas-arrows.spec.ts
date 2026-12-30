import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { launchApp } from './fixtures/launch-app'
import { connectMcp, type McpClient } from './fixtures/mcp-client'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { realTmpdir } from '../../helpers/tmp'

/**
 * Editing arrows by hand, in the BUILT app (spec `docs/specs/2026-12-29-canvas-arrows/spec.md`,
 * S-2): the dots of a selected arrow, moving an end, drawing an arrow and removing one. Every
 * gesture is made with the real pointer and keyboard, and positions are read from what the browser
 * drew.
 *
 * Set `HARNU_ARROW_CAPTURES` to a directory to keep pictures of the pane, dark and light.
 *
 * Requires `VITE_HARNU_E2E=1 npm run build` first. NO `--remote-debugging-port` (see `launch-app.ts`).
 */

const WIDTH = 1600
const HEIGHT = 900
const STARTUP_TIMEOUT = 30_000
const CAPTURES = process.env.HARNU_ARROW_CAPTURES ?? ''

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
}
interface SavedEdge {
  id: string
  source: string
  target: string
  label?: string
  origin: string
  router?: string
  props?: Record<string, unknown>
}
interface SavedDoc {
  nodes: SavedNode[]
  edges: SavedEdge[]
}

type End = 'source' | 'target'

let app: ElectronApplication
let page: Page
let userData: string
let folder: string
let boardPath = ''
let mcp: McpClient

// ── The board ─────────────────────────────────────────────────────────────────
// Four shapes inside one frame. `e-1` carries a label and a style; `e-2` turns corners and makes
// `n-c` a shape that would repeat an arrow when the target of `e-1` is moved.

const node = (
  id: string,
  shape: string,
  x: number,
  y: number,
  width: number,
  height: number
): Record<string, unknown> => ({ id, shape, x, y, width, height, label: id, origin: 'agent' })

const E1: SavedEdge = {
  id: 'e-1',
  source: 'n-a',
  target: 'n-b',
  label: 'yes',
  origin: 'agent',
  props: { style: { tone: 'green', stroke: 'dashed' } }
}
const E2: SavedEdge = {
  id: 'e-2',
  source: 'n-a',
  target: 'n-c',
  origin: 'agent',
  router: 'manhattan'
}

const BOARD = {
  capycanvas: 1,
  meta: { title: 'arrows' },
  nodes: [
    {
      id: 'n-f',
      shape: 'frame',
      x: -60,
      y: -70,
      width: 580,
      height: 420,
      label: 'Phase',
      origin: 'agent',
      props: { around: ['n-a', 'n-b', 'n-c', 'n-d'] }
    },
    node('n-a', 'box', 0, 0, 140, 60),
    node('n-b', 'box', 320, 0, 140, 60),
    node('n-c', 'box', 100, 220, 140, 60),
    node('n-d', 'diamond', 320, 190, 150, 100)
  ],
  edges: [E1, E2]
}

// ── Specs ─────────────────────────────────────────────────────────────────────

test.describe('canvas arrows by hand (S-2)', () => {
  test.beforeAll(async () => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-ci-arrows-'))
    folder = mkdtempSync(join(realTmpdir(), 'harnu-ci-arrows-board-'))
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

  test('a selected arrow shows its dots', async () => {
    await showBoard()
    const before = await linePaint('e-2')
    expect(await linePathD('e-2'), 'e-2 turns corners').toMatch(/L.*L/)
    await expect(dot('e-2', 'source')).toHaveCount(0)

    await clickLine('e-2')

    for (const end of ['source', 'target'] as const) {
      await expect(dot('e-2', end)).toHaveCount(1)
      await expectDotOnEnd('e-2', end, end === 'source' ? 'n-a' : 'n-c')
    }
    expect(await selectedIds()).toEqual(['e-2'])
    const box = pane().locator('.x6-widget-selection-box[data-cell-id="e-2"]')
    await expect(box, 'the box element stays, unseen').toHaveCount(1)
    await expect(box).toBeHidden()
    expect(await linePaint('e-2'), 'the line is not repainted').toEqual(before)

    const look = await dot('e-2', 'target').evaluate((el) => {
      const s = getComputedStyle(el)
      const root = getComputedStyle(document.documentElement)
      return {
        r: el.getAttribute('r'),
        width: s.strokeWidth,
        stroke: s.stroke,
        fill: s.fill,
        accent: root.getPropertyValue('--color-accent').trim(),
        bg: root.getPropertyValue('--color-bg').trim()
      }
    })
    // 8px across, the 1.5px line included.
    expect(look.r).toBe('3.25')
    expect(look.width).toBe('1.5px')
    expect(look.stroke).toBe(await rgb(look.accent))
    expect(look.fill).toBe(await rgb(look.bg))

    await test.step('the dot under the pointer grows a soft circle', async () => {
      const halo = pane().locator('[data-testid="canvas-dot-halo"]')
      await expect(halo).toHaveCSS('opacity', '0')
      const at = centre(await boxOf(dot('e-2', 'target')))
      await page.mouse.move(at.x, at.y)
      await expect(halo).toHaveCSS('opacity', '0.35')
      expect((await boxOf(halo)).width).toBeCloseTo(20, 0)
      expectNear(centre(await boxOf(halo)), at, 1, 'halo centre')
      expect(await cursorAt(at)).toBe('grab')
    })

    await test.step('several arrows each show their dots', async () => {
      const on = await pointOnLine('e-1')
      await page.keyboard.down('Shift')
      await page.mouse.click(on.x, on.y)
      await page.keyboard.up('Shift')
      expect(await selectedIds()).toEqual(['e-1', 'e-2'])
      await expect(pane().getByTestId('canvas-end-dot')).toHaveCount(4)
      expect(await cursorAt(centre(await boxOf(dot('e-1', 'target'))))).not.toBe('grab')
    })

    await test.step('no dot is part of the board', async () => {
      await expect(pane().locator('.x6-graph [data-testid="canvas-end-dot"]')).toHaveCount(0)
      const svg = await page.evaluate(
        async ([doc, dir]) => {
          const draw = (
            window as unknown as {
              __harnuCanvasPicture: (r: unknown) => Promise<{ ok: boolean; data: string }>
            }
          ).__harnuCanvasPicture
          return (await draw({ doc, dir, size: 'export', format: 'svg' })).data
        },
        [readBoard(), join(folder, '.harnu', 'out', 'canvas')] as const
      )
      expect(svg).toContain('<svg')
      expect(svg).not.toContain('canvas-end-dot')
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
    })

    await test.step('the dots follow a zoom and keep their size', async () => {
      await page.keyboard.press('Escape')
      await clickLine('e-2')
      // Zoomed with the arrow already selected: the dots shown have to follow.
      await setZoom(1.5)
      for (const end of ['source', 'target'] as const) {
        await expectDotOnEnd('e-2', end, end === 'source' ? 'n-a' : 'n-c')
        expect((await boxOf(dot('e-2', end))).width).toBeLessThanOrEqual(8.5)
      }
    })
  })

  test('a press near a line takes the arrow', async () => {
    await showBoard()
    const on = await pointOnLine('e-1')

    await test.step('7px off the line selects it, with a pointer cursor', async () => {
      expect(await cursorAt({ x: on.x, y: on.y + 7 })).toBe('pointer')
      await page.mouse.click(on.x, on.y + 7)
      expect(await selectedIds()).toEqual(['e-1'])
    })

    await test.step('a drag from there does nothing: no selection band, nothing picked', async () => {
      await page.keyboard.press('Escape')
      await drag({ x: on.x, y: on.y + 7 }, { x: on.x + 60, y: on.y + 60 })
      await expect(pane().locator('.x6-widget-selection-rubberband')).toHaveCount(0)
      expect(await selectedIds()).toEqual([])
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
    })

    await test.step('a double-click there places no text', async () => {
      await page.mouse.dblclick(on.x, on.y + 7)
      await expect(pane().getByTestId('diagram-rename-input')).toHaveCount(0)
      await expect(pane().locator('g.x6-node')).toHaveCount(BOARD.nodes.length)
    })

    await test.step('12px off the line is blank board', async () => {
      await page.keyboard.press('Escape')
      await page.mouse.click(on.x, on.y + 12)
      expect(await selectedIds()).toEqual([])
    })
  })

  test('moves either end', async () => {
    test.setTimeout(120_000)
    for (const zoom of [0.5, 1, 1.5]) {
      for (const end of ['target', 'source'] as const) {
        const where = `zoom ${zoom}, ${end}`
        await showBoard()
        await setZoom(zoom)
        await clickLine('e-1')
        const to = end === 'target' ? 'n-d' : 'n-c'
        const box = await nodeBox(to)
        // 20px outside the drawn outline: right of the diamond's vertex, under the box.
        const goal =
          end === 'target'
            ? { x: box.x + box.width + 20, y: box.y + box.height / 2 }
            : { x: box.x + box.width / 2, y: box.y + box.height + 20 }

        await page.mouse.move(...xy(centre(await boxOf(dot('e-1', end)))))
        await page.mouse.down()
        await page.mouse.move(goal.x, goal.y, { steps: 12 })
        await expect(lit(), `${where}: lit before the release`).toHaveAttribute('data-node', to)
        await expect
          .poll(async () => outsideBy(await lineEnd('e-1', end), await nodeBox(to)), where)
          .toBeLessThanOrEqual(2)
        expect(await cursorAt(goal), where).toBe('grabbing')
        await page.mouse.up()
        await expect(lit()).toHaveCount(0)

        const saved = await saveAndRead()
        expect(saved.edges, where).toEqual([{ ...E1, [end]: to }, E2])
        expect(saved.nodes, where).toHaveLength(BOARD.nodes.length)

        await page.keyboard.press('Control+z')
        expect((await saveAndRead()).edges, `${where}: one undo`).toEqual([E1, E2])
      }
    }
  })

  test('an end only connects', async () => {
    test.setTimeout(90_000)
    await showBoard()
    await clickLine('e-1')
    const a = await nodeBox('n-a')
    const zoom = await viewScale()
    /** A board point on screen. */
    const at = (x: number, y: number): Point => ({ x: a.x + x * zoom, y: a.y + y * zoom })
    const host = await boxOf(pane().getByTestId('diagram-canvas-host'))
    const cases: [string, Point, 'blank' | 'refused' | 'kept'][] = [
      ['blank board', at(230, 430), 'blank'],
      ['an empty part of the frame', at(230, 140), 'blank'],
      ['the other end’s shape', centre(await nodeBox('n-a')), 'refused'],
      ['a shape that would repeat an arrow', centre(await nodeBox('n-c')), 'refused'],
      ['outside the pane', { x: host.x - 120, y: host.y + 200 }, 'refused'],
      ['the shape it was on', centre(await nodeBox('n-b')), 'kept']
    ]

    for (const [what, goal, kind] of cases) {
      await test.step(what, async () => {
        const wasEnd = await lineEnd('e-1', 'target')
        await page.mouse.move(...xy(centre(await boxOf(dot('e-1', 'target')))))
        await page.mouse.down()
        await page.mouse.move(goal.x, goal.y, { steps: 12 })
        if (kind === 'kept') {
          await expect(lit()).toHaveAttribute('data-node', 'n-b')
        } else {
          await expect(lit()).toHaveCount(0)
          await expect
            .poll(async () => distance(await lineEnd('e-1', 'target'), goal), `${what}: the tip`)
            .toBeLessThanOrEqual(2)
          expect(await linePathD('e-1'), `${what}: one straight line`).not.toMatch(/[CQ]|L.*L/)
        }
        await page.mouse.up()
        await expect
          .poll(async () => distance(await lineEnd('e-1', 'target'), wasEnd), `${what}: goes back`)
          .toBeLessThanOrEqual(1)
        await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
        await expect(pane().locator('g.x6-node')).toHaveCount(BOARD.nodes.length)
        await expect(pane().locator('g.x6-edge')).toHaveCount(2)
      })
    }

    await test.step('Esc during the drag puts it back', async () => {
      const wasEnd = await lineEnd('e-1', 'target')
      await page.mouse.move(...xy(centre(await boxOf(dot('e-1', 'target')))))
      await page.mouse.down()
      const d = centre(await nodeBox('n-d'))
      await page.mouse.move(d.x, d.y, { steps: 12 })
      await expect(lit()).toHaveAttribute('data-node', 'n-d')
      await page.keyboard.press('Escape')
      await expect(lit()).toHaveCount(0)
      await page.mouse.up()
      await expect
        .poll(async () => distance(await lineEnd('e-1', 'target'), wasEnd))
        .toBeLessThanOrEqual(1)
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
    })

    await test.step('nothing was left to undo', async () => {
      await page.keyboard.press('Control+z')
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
      await expect(pane().locator('g.x6-edge')).toHaveCount(2)
    })
  })

  test('draws an arrow', async () => {
    test.setTimeout(90_000)
    await showBoard()
    const draft = pane().locator('g.x6-edge[data-cell-id="harnu-draft-arrow"]')
    const edges = pane().locator('g.x6-edge')
    const d = await nodeBox('n-d')
    const near = { x: d.x + d.width + 20, y: d.y + d.height / 2 }
    const b = centre(await nodeBox('n-b'))
    const a = await nodeBox('n-a')
    const zoom = await viewScale()
    const blank = { x: a.x + 230 * zoom, y: a.y + 140 * zoom }

    await focusPane()
    await page.keyboard.press('a')
    await test.step('the shape in reach lights before the press', async () => {
      await page.mouse.move(near.x, near.y)
      await expect(lit()).toHaveAttribute('data-node', 'n-d')
      await page.mouse.move(blank.x, blank.y)
      await expect(lit()).toHaveCount(0)
    })

    await test.step('the real arrow, with its head, from the first move', async () => {
      await page.mouse.move(near.x, near.y)
      await page.mouse.down()
      await page.mouse.move(near.x + 3, near.y)
      await expect(draft.locator('path[marker-end]')).toHaveCount(1)
      await expect(pane().getByTestId('diagram-arrow-preview')).toHaveCount(0)
      await page.mouse.move(blank.x, blank.y, { steps: 8 })
      await expect
        .poll(async () => distance(await lineEnd('harnu-draft-arrow', 'target'), blank))
        .toBeLessThanOrEqual(2)
      await page.mouse.move(b.x, b.y, { steps: 8 })
      await expect(lit()).toHaveAttribute('data-node', 'n-b')
      await page.mouse.up()
    })

    await test.step('one arrow, one undo step', async () => {
      await expect(draft).toHaveCount(0)
      await expect(edges).toHaveCount(3)
      const made = (await saveAndRead()).edges[2]
      expect(made).toMatchObject({ source: 'n-d', target: 'n-b', origin: 'operator' })
      await page.keyboard.press('Control+z')
      await expect(edges).toHaveCount(2)
      expect((await saveAndRead()).edges).toEqual([E1, E2])
    })

    await test.step('released on blank board, nothing is left', async () => {
      await focusPane()
      await page.keyboard.press('a')
      await drag(near, blank)
      await expect(draft).toHaveCount(0)
      await expect(edges).toHaveCount(2)
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
    })

    await test.step('a press on blank board starts nothing', async () => {
      await drag(blank, b)
      await expect(edges).toHaveCount(2)
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
    })

    await test.step('a port in Select draws under the same rules', async () => {
      await page.keyboard.press('v')
      const from = await portOf('n-b', 'bottom')
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(blank.x, blank.y, { steps: 8 })
      await expect(draft.locator('path[marker-end]')).toHaveCount(1)
      await page.mouse.up()
      await expect(edges).toHaveCount(2)
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)

      const again = await portOf('n-b', 'bottom')
      await page.mouse.move(again.x, again.y)
      await page.mouse.down()
      await page.mouse.move(near.x, near.y, { steps: 8 })
      await expect(lit()).toHaveAttribute('data-node', 'n-d')
      await page.mouse.up()
      expect((await saveAndRead()).edges[2]).toMatchObject({ source: 'n-b', target: 'n-d' })
    })
  })

  test('removes an arrow', async () => {
    await showBoard()
    const edges = pane().locator('g.x6-edge')
    const undone = async (): Promise<void> => {
      await page.keyboard.press('Control+z')
      await expect(edges).toHaveCount(2)
      expect((await saveAndRead()).edges).toEqual([E1, E2])
    }

    for (const press of ['Delete', 'Backspace']) {
      await test.step(press, async () => {
        await clickLine('e-1')
        await page.keyboard.press(press)
        await expect(edges).toHaveCount(1)
        await expect(pane().getByTestId('canvas-end-dot')).toHaveCount(0)
        await undone()
      })
    }

    await test.step('the Eraser', async () => {
      await focusPane()
      await page.keyboard.press('e')
      const on = await pointOnLine('e-1')
      await page.mouse.click(on.x, on.y)
      await expect(edges).toHaveCount(1)
      await page.keyboard.press('v')
      await undone()
    })

    await test.step('with its shape', async () => {
      const b = await nodeBox('n-b')
      await page.mouse.click(b.x + 14, b.y + 14)
      await page.keyboard.press('Delete')
      await expect(edges).toHaveCount(1)
      await undone()
      await expect(pane().locator('g.x6-node')).toHaveCount(BOARD.nodes.length)
    })
  })

  test('the dots and the lit outline, dark and light', async () => {
    await showBoard()
    for (const theme of ['default-dark', 'light']) {
      await setTheme(theme)
      for (const zoom of [0.5, 1, 1.5] as const) {
        const name = `${theme}-zoom-${zoom}`
        await setZoom(zoom)
        await clickLine('e-1')
        for (const end of ['source', 'target'] as const) {
          await expectDotOnEnd('e-1', end, end === 'source' ? 'n-a' : 'n-b')
        }
        const d = await nodeBox('n-d')
        await page.mouse.move(...xy(centre(await boxOf(dot('e-1', 'target')))))
        await capture(`selected-${name}`)
        await page.mouse.down()
        await page.mouse.move(d.x + d.width + 8, d.y + d.height / 2, { steps: 12 })
        await expect(lit()).toHaveAttribute('data-node', 'n-d')
        await expect(pane().getByTestId('canvas-aim-dot')).toHaveCount(1)
        await capture(`aim-${name}`)
        // Over blank board: no shape lit, a straight line up to the pointer.
        await page.mouse.move(d.x + d.width + 70, d.y - 10, { steps: 6 })
        await expect(lit()).toHaveCount(0)
        await capture(`blank-${name}`)
        await page.keyboard.press('Escape')
        await page.mouse.up()
        await page.keyboard.press('Escape')

        await page.keyboard.press('a')
        const c = await nodeBox('n-c')
        await page.mouse.move(...xy(centre(c)))
        await expect(lit()).toHaveAttribute('data-node', 'n-c')
        await capture(`arrow-tool-before-press-${name}`)
        await page.mouse.down()
        await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2, { steps: 12 })
        await expect(lit()).toHaveAttribute('data-node', 'n-d')
        await capture(`arrow-tool-drawing-${name}`)
        await page.keyboard.press('Escape')
        await page.mouse.up()
        await page.keyboard.press('v')
      }
    }
    await setTheme('default-dark')
  })
})

// ── The pane ──────────────────────────────────────────────────────────────────

const pane = (): Locator => page.getByTestId('diagram-pane')
const lit = (): Locator => pane().locator('[data-testid="canvas-aim-outline"]')
const dot = (edge: string, end: End): Locator =>
  pane().locator(`[data-testid="canvas-end-dot"][data-edge="${edge}"][data-end="${end}"]`)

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

/** Boot the app, open a board through `draw_canvas` and put its pane on screen. */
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
  await pane().getByRole('button', { name: 'Reload canvas', exact: true }).click()
  await expect(pane().locator('g.x6-node')).toHaveCount(BOARD.nodes.length)
  await expect(pane().locator('g.x6-edge')).toHaveCount(BOARD.edges.length)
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
  return readBoard()
}

const readBoard = (): SavedDoc => JSON.parse(readFileSync(boardPath, 'utf8')) as SavedDoc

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
  await pane().getByRole('button', { name: 'Fit to view', exact: true }).click()
  await settled()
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

async function setTheme(theme: string): Promise<void> {
  await page.evaluate((t) => {
    const app = (
      document.querySelector('#app') as unknown as {
        __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } }
      }
    ).__vue_app__
    ;(app.config.globalProperties.$pinia._s.get('theme') as { set(t: string): void }).set(t)
  }, theme)
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  await showBoard()
}

async function capture(name: string): Promise<void> {
  if (!CAPTURES) return
  mkdirSync(CAPTURES, { recursive: true })
  await page.waitForTimeout(200) // the 120ms fade of the dot's circle
  await pane().screenshot({ path: join(CAPTURES, `${name}.png`) })
}

// ── What is on screen ─────────────────────────────────────────────────────────

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox()
  expect(box, `${String(locator)} on screen`).not.toBeNull()
  return box as Box
}

const nodeBox = (id: string): Promise<Box> =>
  boxOf(pane().locator(`g.x6-node[data-cell-id="${id}"] > :first-child`))

const centre = (b: Box): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })
const xy = (p: Point): [number, number] => [p.x, p.y]
const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y)

/** How far `p` is outside the rectangle `b`. */
const outsideBy = (p: Point, b: Box): number =>
  Math.hypot(
    Math.max(b.x - p.x, 0, p.x - b.x - b.width),
    Math.max(b.y - p.y, 0, p.y - b.y - b.height)
  )

function expectNear(a: Point, b: Point, within: number, what: string): void {
  expect(
    distance(a, b),
    `${what}: ${JSON.stringify(a)} against ${JSON.stringify(b)}`
  ).toBeLessThanOrEqual(within)
}

/** The visible line of an arrow: the path that carries the head. */
const linePath = (id: string): Locator =>
  pane().locator(`g.x6-edge[data-cell-id="${id}"] path[marker-end]`)

const linePathD = async (id: string): Promise<string> =>
  (await linePath(id).getAttribute('d')) ?? ''

async function linePaint(id: string): Promise<Record<string, string>> {
  return linePath(id).evaluate((el) => {
    const s = getComputedStyle(el)
    return { stroke: s.stroke, width: s.strokeWidth, animation: s.animationName }
  })
}

/** The point `ratio` along the drawn line, on screen. */
async function lineAt(id: string, ratio: number): Promise<Point> {
  return linePath(id).evaluate((el, ratio) => {
    const path = el as SVGPathElement
    const m = path.getScreenCTM()!
    const p = path.getPointAtLength(path.getTotalLength() * ratio)
    return { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f }
  }, ratio)
}

const lineEnd = (id: string, end: End): Promise<Point> => lineAt(id, end === 'source' ? 0 : 1)

/**
 * The dot is centred on the end of the arrow: on the outline of its shape, where the head's tip
 * is. The line starts exactly there; at the head's end it is drawn a little short, under the head.
 */
async function expectDotOnEnd(edge: string, end: End, node: string): Promise<void> {
  await expect
    .poll(async () => {
      // The box on screen takes in the shape's 1.5px border, and an arrow ends on either edge
      // of it: on the geometry when Harnu routed it, outside the border when the file did.
      const off = toOutline(centre(await boxOf(dot(edge, end))), await nodeBox(node))
      return off - 0.75 * (await viewScale())
    }, `${end} dot on the outline`)
    .toBeLessThanOrEqual(0.5)
  const at = centre(await boxOf(dot(edge, end)))
  const within = end === 'source' ? 1 : 2.5 * (await viewScale())
  expectNear(at, await lineEnd(edge, end), within, `${end} dot on the line's end`)
}

/** Distance from `p` to the sides of the rectangle `b`, from inside or outside. */
const toOutline = (p: Point, b: Box): number => {
  const outside = outsideBy(p, b)
  if (outside > 0) return outside
  return Math.min(p.x - b.x, b.x + b.width - p.x, p.y - b.y, b.y + b.height - p.y)
}

/** A point of line `id` that is clear of every node and at least 14px from every other line. */
async function pointOnLine(id: string): Promise<Point> {
  const others = BOARD.edges.map((e) => e.id).filter((e) => e !== id)
  const samples: Point[] = []
  for (const other of others) {
    for (let i = 0; i <= 40; i++) samples.push(await lineAt(other, i / 40))
  }
  const boxes = await Promise.all(BOARD.nodes.slice(1).map((n) => nodeBox(n.id)))
  for (const ratio of [0.25, 0.7, 0.3, 0.6, 0.4, 0.8, 0.5]) {
    const p = await lineAt(id, ratio)
    const clear =
      samples.every((s) => distance(s, p) >= 14) && boxes.every((b) => outsideBy(p, b) >= 14)
    if (clear) return p
  }
  throw new Error(`no clear point on ${id}`)
}

async function clickLine(id: string): Promise<void> {
  const p = await pointOnLine(id)
  await page.mouse.click(p.x, p.y)
  await expect.poll(selectedIds).toContain(id)
}

async function selectedIds(): Promise<string[]> {
  const ids = await pane()
    .locator('.x6-widget-selection-box')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-cell-id') ?? ''))
  return ids.sort()
}

/** The cursor the operator sees at a screen point, after the pointer is moved there. */
async function cursorAt(p: Point): Promise<string> {
  await page.mouse.move(p.x + 0.5, p.y)
  await page.mouse.move(p.x, p.y)
  return page.evaluate(
    ({ x, y }) => getComputedStyle(document.elementFromPoint(x, y) as Element).cursor,
    p
  )
}

/** Where a shape's port shows: hover the shape, then read the dot. */
async function portOf(id: string, side: string): Promise<Point> {
  const box = await nodeBox(id)
  // The ports show when the pointer enters the shape, so it starts outside.
  await page.mouse.move(box.x - 60, box.y - 60)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 })
  const port = pane().locator(`g.x6-node[data-cell-id="${id}"] circle[port="${side}"]`)
  await expect(port).toBeVisible()
  return centre(await boxOf(port))
}

async function drag(from: Point, to: Point): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 12 })
  await page.mouse.up()
}

/** A `#rrggbb` token as the browser reports it in a computed style. */
async function rgb(value: string): Promise<string> {
  return page.evaluate((v) => {
    const probe = document.createElement('span')
    probe.style.color = v
    document.body.appendChild(probe)
    const out = getComputedStyle(probe).color
    probe.remove()
    return out
  }, value)
}
