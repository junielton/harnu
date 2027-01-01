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

    // Changed by S-6: a drag of the line shapes the arrow.
    await test.step('a drag from there is the line’s: no selection band, nothing picked', async () => {
      await page.keyboard.press('Escape')
      const before = await linePathD('e-1')
      await drag({ x: on.x, y: on.y + 7 }, { x: on.x + 60, y: on.y + 60 })
      await expect(pane().locator('.x6-widget-selection-rubberband')).toHaveCount(0)
      expect(await selectedIds()).toEqual([])
      await expect.poll(() => linePathD('e-1'), 'the line is bent').not.toBe(before)
      await focusPane()
      await page.keyboard.press('Control+z')
      await expect.poll(() => linePathD('e-1'), 'and one undo takes it back').toBe(before)
      await saveIfDirty()
    })

    // Changed by S-3: the input that opens here is now the arrow's own text.
    await test.step('a double-click there places no text on the board', async () => {
      await page.mouse.dblclick(on.x, on.y + 7)
      await expect(pane().getByTestId('diagram-rename-input')).toHaveValue('yes')
      await page.keyboard.press('Escape')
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

  // ── S-3 · Write on an arrow and slide its text ────────────────────────────

  test('writes on an arrow', async () => {
    test.setTimeout(150_000)
    const input = pane().getByTestId('diagram-rename-input')
    const nodes = pane().locator('g.x6-node')
    await showBoard(WRITE_BOARD)

    await test.step('a double-click on the text opens it in its own pill', async () => {
      const was = await pillBox('e-1')
      await page.mouse.dblclick(...xy(centre(was)))
      await expect(input).toHaveValue('yes')
      await expect(input).toBeFocused()
      const box = await boxOf(input)
      expectNear(centre(box), centre(was), 1.5, 'the input sits on the text')
      // The pill is 24 high; the browser pads the box of a stroked path, so not `was.height`.
      expect(box.height).toBeCloseTo(24, 0)
      expect(await input.evaluate((el) => getComputedStyle(el).fontSize)).toBe('11px')
      await expect(input).toHaveAttribute('maxlength', '2000')
      // A round pill with one ring, its own border.
      const shape = await input.evaluate((el) => {
        const css = getComputedStyle(el)
        return { radius: parseFloat(css.borderTopLeftRadius), outline: css.outlineStyle }
      })
      expect(shape.radius).toBeGreaterThanOrEqual(12)
      expect(shape.outline).toBe('none')
      // The pill under it is not seen twice.
      await expect(pane().locator('g.x6-edge[data-cell-id="e-1"] .x6-edge-label')).toBeHidden()
    })

    await test.step('a click inside it does not close it', async () => {
      await page.mouse.click(...xy(centre(await boxOf(input))))
      await expect(input).toBeFocused()
      await page.keyboard.press('Control+a')
    })

    await test.step('it widens while typing', async () => {
      const before = (await boxOf(input)).width
      await page.keyboard.type('a much longer text than before')
      await expect.poll(async () => (await boxOf(input)).width).toBeGreaterThan(before + 60)
    })

    await test.step('Enter keeps it: one undo step, saved, the same after a reopen', async () => {
      await page.keyboard.press('Enter')
      await expect(input).toHaveCount(0)
      await expect.poll(() => labelText('e-1')).toBe('a much longer text than before')
      const saved = await saveAndRead()
      expect(saved.edges[0]).toEqual({ ...E1, label: 'a much longer text than before' })
      await page.keyboard.press('Control+z')
      await expect.poll(() => labelText('e-1')).toBe('yes')
      expect((await saveAndRead()).edges[0]).toEqual(E1)
      await page.keyboard.press('Control+Shift+z')
      await saveAndRead()
      await reopen()
      expect(await labelText('e-1')).toBe('a much longer text than before')
    })

    await test.step('Esc throws the text away', async () => {
      await showBoard(WRITE_BOARD)
      await page.mouse.dblclick(...xy(centre(await pillBox('e-1'))))
      await page.keyboard.type('thrown')
      await page.keyboard.press('Escape')
      await expect(input).toHaveCount(0)
      expect(await labelText('e-1')).toBe('yes')
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
    })

    await test.step('a click elsewhere keeps it', async () => {
      await page.mouse.dblclick(...xy(centre(await pillBox('e-1'))))
      await page.keyboard.type('kept')
      const b = await nodeBox('n-b')
      await page.mouse.click(b.x + b.width + 60, b.y + 10)
      await expect(input).toHaveCount(0)
      expect((await saveAndRead()).edges[0].label).toBe('kept')
    })

    await test.step('a click on another arrow keeps it too', async () => {
      await showBoard(WRITE_BOARD)
      await page.mouse.dblclick(...xy(centre(await pillBox('e-1'))))
      await page.keyboard.type('held')
      const on = await pointOnLine('e-2')
      await page.mouse.click(on.x, on.y)
      await expect(input).toHaveCount(0)
      expect(await labelText('e-1')).toBe('held')
    })

    await test.step('Enter with one arrow selected writes on a bare line, at its middle', async () => {
      await showBoard(WRITE_BOARD)
      await clickLine('e-3')
      await page.keyboard.press('Enter')
      await expect(input).toHaveValue('')
      expectNear(centre(await boxOf(input)), await lineAt('e-3', 0.5), 4, 'at the middle')
      await page.keyboard.type('hi')
      await page.keyboard.press('Enter')
      await expect.poll(() => labelText('e-3')).toBe('hi')
      expect(await shareOf('e-3'), 'where it was typed').toBeCloseTo(0.5, 1)
      const saved = await saveAndRead()
      expect(saved.edges[2].label).toBe('hi')
      await page.keyboard.press('Control+z')
      expect((await saveAndRead()).edges[2]).toEqual(E3)
    })

    await test.step('where the router would put it far away, the place typed at is stored', async () => {
      // Another line crosses this one in the middle: the router moves a text off it.
      await showBoard(CROSSED_BOARD)
      await clickLine('e-4')
      await page.keyboard.press('Enter')
      await page.keyboard.type('mid')
      await page.keyboard.press('Enter')
      const saved = await saveAndRead()
      expect(saved.edges[0]).toEqual({ ...E4, label: 'mid', props: { path: { labelAt: 0.5 } } })
      await expect.poll(() => shareOf('e-4')).toBeCloseTo(0.5, 1)
      await page.keyboard.press('Control+z')
      expect((await saveAndRead()).edges[0], 'one undo takes both').toEqual(E4)
    })

    await test.step('an empty text removes the label and its place, one undo step', async () => {
      await showBoard(PLACED_BOARD)
      await page.mouse.dblclick(...xy(centre(await pillBox('e-1'))))
      await page.keyboard.type('   ')
      await page.keyboard.press('Enter')
      await expect(pane().locator('g.x6-edge[data-cell-id="e-1"] .x6-edge-label')).toHaveCount(0)
      const saved = await saveAndRead()
      const { label: _label, ...bare } = E1
      void _label
      expect(saved.edges[0]).toEqual(bare)
      await reopen()
      await expect(pane().locator('g.x6-edge[data-cell-id="e-1"] .x6-edge-label')).toHaveCount(0)

      await showBoard(PLACED_BOARD)
      await page.mouse.dblclick(...xy(centre(await pillBox('e-1'))))
      await page.keyboard.press('Delete')
      await page.keyboard.press('Enter')
      await saveAndRead()
      await page.keyboard.press('Control+z')
      expect((await saveAndRead()).edges[0]).toEqual(PLACED_BOARD.edges[0])
      await expect.poll(() => labelText('e-1')).toBe('yes')
    })

    await test.step('7px off the line writes too, at any zoom, and places no text', async () => {
      for (const zoom of [0.5, 1.5] as const) {
        await showBoard(WRITE_BOARD)
        await setZoom(zoom)
        const on = await pointOnLine('e-1')
        await page.mouse.dblclick(on.x, on.y + 7)
        await expect(input, `zoom ${zoom}`).toHaveValue('yes')
        // The input is the pill at this zoom too.
        expect((await boxOf(input)).height).toBeCloseTo(24 * zoom, 0)
        await page.keyboard.press('Escape')
        await expect(nodes).toHaveCount(WRITE_BOARD.nodes.length)
      }
    })

    await test.step('7px off far along the line writes too', async () => {
      await showBoard(WRITE_BOARD)
      const on = await lineAt('e-1', 0.8)
      await page.mouse.dblclick(on.x, on.y + 7)
      await expect(input).toHaveValue('yes')
      await page.keyboard.press('Escape')
    })

    for (const [tool, press] of [
      ['Hand', 'h'],
      ['Arrow', 'a']
    ]) {
      await test.step(`a double-click writes in ${tool}`, async () => {
        await showBoard(WRITE_BOARD)
        await focusPane()
        await page.keyboard.press(press)
        const on = await pointOnLine('e-1')
        await page.mouse.dblclick(on.x, on.y)
        await expect(input).toHaveValue('yes')
        await page.keyboard.press('Escape')
        await expect(nodes).toHaveCount(WRITE_BOARD.nodes.length)
        await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
        await page.keyboard.press('v')
      })
    }

    await test.step('two slow clicks are two clicks', async () => {
      await showBoard(WRITE_BOARD)
      const on = await pointOnLine('e-1')
      await page.mouse.click(on.x, on.y)
      await page.waitForTimeout(500)
      await page.mouse.click(on.x, on.y)
      await expect(input).toHaveCount(0)
    })
  })

  test('slides the text', async () => {
    test.setTimeout(150_000)
    await showBoard(PLACED_BOARD)
    const line = await linePathD('e-1')

    await test.step('an unselected arrow: the text follows the line and nothing else', async () => {
      await expect.poll(() => shareOf('e-1')).toBeCloseTo(0.3, 1)
      const goal = await lineAt('e-1', 0.8)
      await page.mouse.move(...xy(centre(await pillBox('e-1'))))
      expect(await cursorAt(centre(await pillBox('e-1')))).toBe('grab')
      await page.mouse.down()
      // 40px off the line: the text stays on it.
      await page.mouse.move(goal.x, goal.y + 40, { steps: 10 })
      await expectLabelOnLine('e-1', 0.8)
      expect(await cursorAt({ x: goal.x, y: goal.y + 40 })).toBe('grabbing')
      expect(await linePathD('e-1'), 'no end moves').toBe(line)
      await page.mouse.up()
      expect(await selectedIds()).toEqual([])
      await expect(pane().getByTestId('canvas-end-dot')).toHaveCount(0)
      const saved = await saveAndRead()
      const at = (saved.edges[0].props as { path: { labelAt: number } }).path.labelAt
      expect(at).toBeCloseTo(0.8, 1)
      expect(saved.edges[0]).toEqual({ ...E1, props: { ...E1.props, path: { labelAt: at } } })
      expect(saved.edges[1]).toEqual(E2)

      await page.keyboard.press('Control+z')
      expect((await saveAndRead()).edges[0]).toEqual(PLACED_BOARD.edges[0])
    })

    await test.step('the text stays under the pointer all along the line', async () => {
      await showBoard(PLACED_BOARD)
      await page.mouse.move(...xy(centre(await pillBox('e-1'))))
      await page.mouse.down()
      for (const share of [0.2, 0.75, 0.9]) {
        const goal = await lineAt('e-1', share)
        await page.mouse.move(goal.x, goal.y, { steps: 4 })
        await expect
          .poll(async () => distance(centre(await pillBox('e-1')), goal), `at ${share}`)
          .toBeLessThanOrEqual(2)
      }
      await page.keyboard.press('Escape')
      await page.mouse.up()
    })

    await test.step('Esc puts it back', async () => {
      await showBoard(PLACED_BOARD)
      await page.mouse.move(...xy(centre(await pillBox('e-1'))))
      await page.mouse.down()
      await page.mouse.move(...xy(await lineAt('e-1', 0.9)), { steps: 8 })
      await page.keyboard.press('Escape')
      await expectLabelOnLine('e-1', 0.3)
      await page.mouse.up()
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
    })

    await test.step('a selected arrow stays selected, and past its end the text stops', async () => {
      await clickLine('e-1')
      await page.mouse.move(...xy(centre(await pillBox('e-1'))))
      await page.mouse.down()
      const start = await lineAt('e-1', 0)
      await page.mouse.move(start.x - 200, start.y, { steps: 10 })
      await expectLabelOnLine('e-1', 0)
      await page.mouse.up()
      expect(await selectedIds()).toEqual(['e-1'])
      await expect(pane().getByTestId('canvas-end-dot')).toHaveCount(2)
      expect((await saveAndRead()).edges[0].props?.path).toEqual({ labelAt: 0 })
    })

    await test.step('after a shape moves, and after a reopen, at the same share', async () => {
      await showBoard(PLACED_BOARD)
      await setZoom(1.5)
      await page.mouse.move(...xy(centre(await pillBox('e-1'))))
      await page.mouse.down()
      await page.mouse.move(...xy(await lineAt('e-1', 0.75)), { steps: 8 })
      await page.mouse.up()
      await expectLabelOnLine('e-1', 0.75)
      await showBoard({ ...PLACED_BOARD, edges: (await saveAndRead()).edges })
      await expectLabelOnLine('e-1', 0.75)

      const b = await nodeBox('n-b')
      await drag({ x: b.x + 14, y: b.y + 14 }, { x: b.x + 14, y: b.y + 130 })
      await settled()
      expect(await linePathD('e-1')).not.toBe(line)
      await expectLabelOnLine('e-1', 0.75)
      await saveAndRead()
      await reopen()
      await expectLabelOnLine('e-1', 0.75)
    })
  })

  test('gives the text back', async () => {
    await showBoard(WRITE_BOARD)
    const button = pane().getByRole('button', { name: 'Automatic text place', exact: true })
    await expect(button, 'no arrow selected').toHaveCount(0)

    const home = centre(await pillBox('e-1'))
    await clickLine('e-1')
    await expect(button).toBeDisabled()
    const groups = await pane()
      .getByTestId('canvas-properties')
      .locator('[role="group"], [role="radiogroup"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')))
    expect(groups.at(-1), 'the last group').toBe('canvas-actions')

    await page.mouse.move(...xy(home))
    await page.mouse.down()
    await page.mouse.move(...xy(await lineAt('e-1', 0.8)), { steps: 8 })
    await page.mouse.up()
    await expect(button).toBeEnabled()
    await saveAndRead()

    await button.click()
    await expect(button).toBeDisabled()
    await expect.poll(async () => distance(centre(await pillBox('e-1')), home)).toBeLessThan(1)
    const saved = await saveAndRead()
    expect(JSON.stringify(saved.edges[0])).toBe(JSON.stringify(E1))

    // With no click on the board in between: the keys still reach the pane.
    await page.keyboard.press('Control+z')
    await expect(button, 'one undo step').toBeEnabled()
    await expectLabelOnLine('e-1', 0.8)

    await test.step('two arrows selected: no actions', async () => {
      const on = await pointOnLine('e-2')
      await page.keyboard.down('Shift')
      await page.mouse.click(on.x, on.y)
      await page.keyboard.up('Shift')
      await expect(pane().getByTestId('canvas-actions')).toHaveCount(0)
    })
  })

  test('takes a text half under a shape by its rectangle', async () => {
    test.setTimeout(150_000)
    const input = pane().getByTestId('diagram-rename-input')
    // At 0 the text sits on the outline of `n-a`, at 1 on the outline of `n-b`: half of the pill
    // is under the shape, which is drawn over it.
    for (const zoom of [0.5, 1, 1.5] as const) {
      for (const [labelAt, under] of [
        [0, 'n-a'],
        [1, 'n-b']
      ] as const) {
        const at = `zoom ${zoom}, text at ${labelAt}`
        const board = {
          ...BOARD,
          edges: [{ ...E1, props: { ...E1.props, path: { labelAt } } }, E2]
        }
        await showBoard(board)
        await setZoom(zoom)
        const pill = await pillBox('e-1')
        const hidden = {
          // Within the 12px of the outline that a text under a shape still takes.
          x: centre(pill).x + (labelAt === 0 ? -1 : 1) * Math.min(pill.width * 0.3, 10),
          y: centre(pill).y
        }
        expect(
          await page.evaluate(
            ({ x, y }) =>
              document.elementFromPoint(x, y)?.closest('.x6-node')?.getAttribute('data-cell-id'),
            hidden
          ),
          `${at}: the shape is over that half`
        ).toBe(under)

        for (const [from, what] of [
          [hidden, 'the half under the shape'],
          [centre(pill), 'the middle of the text']
        ] as const) {
          await showBoard(board)
          await setZoom(zoom)
          const shape = await nodeBox(under)
          expect(await cursorAt(from), `${at}: ${what}`).toBe('grab')
          await drag(from, await lineAt('e-1', 0.5))
          await expectLabelOnLine('e-1', 0.5)
          expect(await nodeBox(under), `${at}: the shape stays`).toEqual(shape)
        }

        await showBoard(board)
        await setZoom(zoom)
        await page.mouse.dblclick(hidden.x, hidden.y)
        await expect(input, `${at}: a double-click writes on the arrow`).toHaveValue('yes')
        await page.keyboard.press('Escape')
      }
    }
  })

  test('keeps a text being written', async () => {
    const input = pane().getByTestId('diagram-rename-input')
    const dirty = pane().getByTestId('diagram-dirty-dot')
    const write = async (text: string): Promise<void> => {
      await showBoard(WRITE_BOARD)
      await page.mouse.dblclick(...xy(centre(await pillBox('e-1'))))
      await expect(input).toBeFocused()
      await page.keyboard.type(text)
    }

    await test.step('through Ctrl+S, which saves it', async () => {
      await write('kept by a save')
      await page.keyboard.press('Control+s')
      await expect(input).toHaveCount(0)
      await expect.poll(() => readBoard().edges[0].label).toBe('kept by a save')
      await expect(dirty).toHaveCount(0)
    })

    await test.step('through an export', async () => {
      await write('kept by an export')
      await pane().getByTestId('diagram-export').click()
      await expect(input, 'the button leaves the keyboard where it was').toBeFocused()
      await page.getByRole('menuitem', { name: 'Copy image', exact: true }).click()
      await expect(input).toHaveCount(0)
      await expect.poll(() => labelText('e-1')).toBe('kept by an export')
      await expect(dirty).toHaveCount(1)
    })

    // Last: a pane that asked before closing is left with its question on screen.
    await test.step('through closing the pane, which then asks', async () => {
      await write('kept by a close')
      await page.keyboard.press('Control+Shift+W')
      await expect(input).toHaveCount(0)
      await expect(pane(), 'unsaved edits keep it open').toBeVisible()
      await expect(dirty).toHaveCount(1)
      await expect.poll(() => labelText('e-1')).toBe('kept by a close')
    })
  })

  test('tells a double press from two presses', async () => {
    const input = pane().getByTestId('diagram-rename-input')
    // `e-1` runs level, so a step in x stays on it.
    const presses = async (apart: number, held?: string): Promise<void> => {
      await showBoard(WRITE_BOARD)
      const on = await pointOnLine('e-1')
      if (held) await page.keyboard.down(held)
      await page.mouse.click(on.x, on.y)
      await page.mouse.click(on.x + apart, on.y)
      if (held) await page.keyboard.up(held)
    }

    await test.step('5px apart is one', async () => {
      await presses(5)
      await expect(input).toHaveValue('yes')
      await page.keyboard.press('Escape')
    })
    await test.step('10px apart is two', async () => {
      await presses(10)
      await expect(input).toHaveCount(0)
    })
    for (const held of ['Shift', 'Control', 'Meta']) {
      await test.step(`with ${held} held it writes nothing`, async () => {
        await presses(0, held)
        await expect(input).toHaveCount(0)
      })
    }

    await test.step('Enter on a focused button of the panel presses the button', async () => {
      await showBoard(WRITE_BOARD)
      await clickLine('e-1')
      const amber = pane().getByTestId('canvas-prop-tone-amber')
      await amber.focus()
      await page.keyboard.press('Enter')
      await expect(amber).toHaveAttribute('aria-checked', 'true')
      await expect(input).toHaveCount(0)
    })
  })

  test('keeps the place a session gave a text it has not written yet', async () => {
    const input = pane().getByTestId('diagram-rename-input')
    const board = {
      ...BOARD,
      edges: [E1, E2, { ...E3, props: { path: { labelAt: 0.3 } } }]
    }
    await showBoard(board)
    await clickLine('e-3')
    await page.keyboard.press('Enter')
    await expect(input).toHaveValue('')
    expectNear(centre(await boxOf(input)), await lineAt('e-3', 0.3), 4, 'typed at its place')
    await page.keyboard.type('hi')
    await page.keyboard.press('Enter')
    await expect.poll(() => labelText('e-3')).toBe('hi')
    expect((await saveAndRead()).edges[2].props).toEqual({ path: { labelAt: 0.3 } })
    expect(await shareOf('e-3')).toBeCloseTo(0.3, 1)
  })

  test('heads draw everywhere', async () => {
    test.setTimeout(150_000)
    for (const theme of ['default-dark', 'light']) {
      await useTheme(theme)
      await showBoard(headBoard())
      await expectHeads('[data-testid="diagram-pane"] .x6-graph-svg', `${theme}, the pane`)

      // The line of each arrow is level: its two ends and its heads, from what the pane drew.
      const drawn = await drawnArrows('[data-testid="diagram-pane"] .x6-graph-svg')
      const ends: { from: Point; toward: number; ink: string }[] = []
      for (const [i, row] of HEAD_ROWS.entries()) {
        const span = await pane()
          .locator(
            `g.x6-edge[data-cell-id="e-h${i}"] path:not([stroke="transparent"]):not(.canvas-select-band)`
          )
          .first()
          .evaluate((el) => {
            const line = el as SVGPathElement
            const a = line.getPointAtLength(0)
            const b = line.getPointAtLength(line.getTotalLength())
            return [
              { x: a.x, y: a.y },
              { x: b.x, y: b.y }
            ]
          })
        const ink = await rgb(await token(row.token))
        const { start, end } = drawn.find((a) => a.colour === ink)!
        // Its tip, or its far edge, is on the outline, within the outline's own half width; an
        // end without a head has its line there.
        const tips = [
          start ? span[0].x - start.refX + start.from : span[0].x,
          end ? span[1].x - end.refX - end.from : span[1].x
        ]
        // The bar is drawn 4 before the end.
        const short = row.head === 'bar' ? 4 : 0
        expect(Math.abs(tips[0] - 80 - short), `${theme}: ${row.tone} at 80`).toBeLessThan(0.8)
        expect(Math.abs(260 - short - tips[1]), `${theme}: ${row.tone} at 260`).toBeLessThan(0.8)
        ends.push({ from: { x: 80, y: span[0].y }, toward: 1, ink })
        ends.push({ from: { x: 260, y: span[1].y }, toward: -1, ink })
      }

      const svg = await pictureOf('svg')
      await page.evaluate((svg) => {
        const host = document.createElement('div')
        host.id = 'head-svg'
        host.style.cssText = 'position:fixed;left:-30000px;top:0'
        host.innerHTML = svg.slice(svg.indexOf('<svg'))
        document.body.appendChild(host)
      }, svg)
      await expectHeads('#head-svg', `${theme}, the SVG`)
      await page.evaluate(() => document.getElementById('head-svg')!.remove())

      const frame = svg
        .match(/viewBox="([^"]+)"/)![1]
        .split(' ')
        .map(Number)
      for (const kind of ['session', 'png'] as const) {
        const picture = await pictureOf(kind)
        const found = await headInk(picture, frame, ends)
        const reached = await headInk(picture, frame, ends, [1.5, 2, 2.5], [0])
        found.forEach((count, i) => {
          const row = HEAD_ROWS[Math.floor(i / 2)]
          const bare = row.head === 'none' || (row.head === null && i % 2 === 0)
          const what = `${theme}, ${kind}: the ${i % 2 ? 'end' : 'start'} of the ${row.tone} arrow`
          if (bare) expect(count, what).toBe(0)
          else expect(count, what).toBeGreaterThan(3)
          // The line runs on behind a bar, to the shape.
          if (row.head === 'bar') expect(reached[i], `${what}: the line`).toBeGreaterThan(0)
        })
      }
    }
    await useTheme('default-dark')

    await test.step('an unknown value draws as the default and stays in the file', async () => {
      const style = { startHead: 'star', endHead: 'comet' }
      await showBoard({ ...BOARD, edges: [{ ...E1, props: { style } }, E2] })
      await expect(linePath('e-1')).toHaveAttribute('marker-end', /url/)
      await expect(linePath('e-1')).not.toHaveAttribute('marker-start')
      const b = await nodeBox('n-b')
      await drag({ x: b.x + 14, y: b.y + 14 }, { x: b.x + 14, y: b.y + 60 })
      expect((await saveAndRead()).edges[0].props).toEqual({ style })
    })
  })

  test('chooses heads', async () => {
    test.setTimeout(150_000)
    await showBoard()
    const panel = pane().getByTestId('canvas-properties')
    const startBtn = pane().getByTestId('canvas-head-start')
    const endBtn = pane().getByTestId('canvas-head-end')
    // The popover is on the page, above the panes, like the export menu.
    const popover = page.getByTestId('canvas-panel-popover')
    const option = (value: Head): Locator => page.getByTestId(`canvas-head-option-${value}`)
    const headOf = (id: string, end: 'start' | 'end'): Promise<string> =>
      pane()
        .locator(
          `g.x6-edge[data-cell-id="${id}"] path:not([stroke="transparent"]):not(.canvas-select-band)`
        )
        .first()
        .evaluate((line, end) => {
          // A repaint replaces the line: ask again.
          if (!line.ownerSVGElement) return 'repainting'
          const url = line.getAttribute(end === 'start' ? 'marker-start' : 'marker-end')
          if (!url) return 'none'
          const id = url.match(/url\(#(.+?)\)/)![1]
          const marker = line.ownerSVGElement!.querySelector(`marker[id="${id}"]`)!
          return marker.firstElementChild!.getAttribute('d') ?? 'circle'
        }, end)
    const d: Record<Head, RegExp> = {
      none: /^none$/,
      arrow: /^M 0 0 L 8 -3/,
      triangle: /^M 0 0 L 10 -4\.5/,
      circle: /^circle$/,
      diamond: /^M 0 0 L 6 -4\.5/,
      bar: /^M 4 -7/
    }
    const focused = (locator: Locator): Promise<void> => expect(locator).toBeFocused()

    await test.step('the Heads group comes after Line, with a drawing of each head', async () => {
      await clickLine('e-1')
      const groups = panel.locator('[data-testid^="canvas-prop-group-"]')
      await expect(groups.first()).toHaveAttribute('data-testid', 'canvas-prop-group-line')
      await expect(groups.nth(1)).toHaveAttribute('data-testid', 'canvas-prop-group-heads')
      await expect(panel.getByText('Heads', { exact: true })).toBeVisible()
      for (const [button, name] of [
        [startBtn, 'Start of the arrow'],
        [endBtn, 'End of the arrow']
      ] as const) {
        await expect(button).toHaveAttribute('title', name)
        await expect(button).toHaveAttribute('aria-label', name)
        await expect(button).toHaveAttribute('aria-haspopup', 'true')
        await expect(button).toHaveAttribute('aria-expanded', 'false')
        expect((await boxOf(button)).width).toBeCloseTo(24, 0)
        expect((await boxOf(button)).height).toBeCloseTo(24, 0)
        expect((await boxOf(button.locator('svg'))).width).toBeCloseTo(16, 0)
      }
      await expect(startBtn).toHaveAttribute('data-head', 'none')
      await expect(endBtn).toHaveAttribute('data-head', 'arrow')
    })

    await test.step('the popover has the six heads in two rows of three, beside the panel', async () => {
      await endBtn.click()
      await expect(popover).toBeVisible()
      await expect(endBtn).toHaveAttribute('aria-expanded', 'true')
      const names = ['None', 'Arrow', 'Outlined triangle', 'Circle', 'Diamond', 'Bar']
      // The popover opens scaled down: measure it at rest.
      await expect.poll(async () => (await boxOf(option('none'))).width).toBeCloseTo(24, 1)
      const boxes: Box[] = []
      for (const [i, value] of HEADS.entries()) {
        await expect(option(value)).toHaveAttribute('title', names[i])
        await expect(option(value)).toHaveAttribute('aria-label', names[i])
        await expect(option(value)).toHaveAttribute('aria-checked', String(value === 'arrow'))
        boxes.push(await boxOf(option(value)))
        expect(boxes[i].width).toBeCloseTo(24, 0)
        expect(boxes[i].height).toBeCloseTo(24, 0)
        await expect(option(value).locator('svg')).toHaveCount(1)
      }
      expect(boxes[1].y).toBeCloseTo(boxes[0].y, 0)
      expect(boxes[2].y).toBeCloseTo(boxes[0].y, 0)
      expect(boxes[3].y).toBeGreaterThan(boxes[0].y + 23)
      expect(boxes[3].x).toBeCloseTo(boxes[0].x, 0)
      expect(boxes[5].y).toBeCloseTo(boxes[3].y, 0)

      const surface = await boxOf(panel.locator('[role="group"]').first())
      const box = await boxOf(popover)
      const view = await boxOf(pane().getByTestId('diagram-canvas-host'))
      expect(box.x - (surface.x + surface.width)).toBeCloseTo(8, 0)
      expect(box.y).toBeGreaterThanOrEqual(view.y)
      expect(box.y + box.height).toBeLessThanOrEqual(view.y + view.height)
      expect(box.x + box.width).toBeLessThanOrEqual(view.x + view.width)
      await focused(option('arrow'))
      await capture('heads-popover')
    })

    await test.step('a choice draws it, closes the popover and gives the focus back', async () => {
      await option('diamond').click()
      await expect(popover).toHaveCount(0)
      await focused(endBtn)
      await expect.poll(() => headOf('e-1', 'end')).toMatch(d.diamond)
      await expect(endBtn).toHaveAttribute('data-head', 'diamond')
      expect(await selectedIds()).toEqual(['e-1'])
      expect((await saveAndRead()).edges[0].props).toEqual({
        style: { tone: 'green', stroke: 'dashed', endHead: 'diamond' }
      })
    })

    await test.step('a press anywhere else closes it, and so does Esc', async () => {
      await startBtn.click()
      await expect(popover).toBeVisible()
      await endBtn.click()
      await expect(popover).toHaveCount(1)
      await expect(startBtn).toHaveAttribute('aria-expanded', 'false')
      await expect(endBtn).toHaveAttribute('aria-expanded', 'true')
      const view = await boxOf(pane().getByTestId('diagram-canvas-host'))
      await page.mouse.click(view.x + view.width - 20, view.y + view.height - 20)
      await expect(popover).toHaveCount(0)

      await clickLine('e-1')
      await startBtn.click()
      await page.keyboard.press('Escape')
      await expect(popover).toHaveCount(0)
      await focused(startBtn)
      // The Esc was the popover's: the arrow is still selected.
      expect(await selectedIds()).toEqual(['e-1'])
      // Pressing its own button again closes it.
      await startBtn.click()
      await startBtn.click()
      await expect(popover).toHaveCount(0)
    })

    await test.step('all of it by keyboard', async () => {
      await startBtn.focus()
      await page.keyboard.press('Enter')
      await focused(option('none'))
      for (const [key, value] of [
        ['ArrowRight', 'arrow'],
        ['ArrowDown', 'diamond'],
        ['ArrowRight', 'bar'],
        ['ArrowRight', 'none'],
        ['ArrowLeft', 'bar'],
        ['ArrowUp', 'triangle']
      ] as const) {
        await page.keyboard.press(key)
        await focused(option(value))
      }
      // The keys moved inside the popover only: the arrow is where it was.
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
      await page.keyboard.press('Space')
      await expect(popover).toHaveCount(0)
      await focused(startBtn)
      await expect.poll(() => headOf('e-1', 'start')).toMatch(d.triangle)

      await page.keyboard.press('Space')
      await expect(popover).toBeVisible()
      await page.keyboard.press('Tab')
      await expect(popover).toHaveCount(0)
      await expect(endBtn).toHaveAttribute('aria-expanded', 'false')

      await endBtn.focus()
      await page.keyboard.press('Enter')
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('Enter')
      await expect(popover).toHaveCount(0)
      await expect.poll(() => headOf('e-1', 'end')).toMatch(d.circle)
      // Enter on the button opens the popover, not the text of the arrow.
      await expect(pane().getByTestId('diagram-rename-input')).toHaveCount(0)
    })

    await test.step('several arrows: an empty button, one choice, one undo step', async () => {
      await showBoard()
      await clickLine('e-1')
      await endBtn.click()
      await option('bar').click()
      const on = await pointOnLine('e-2')
      await page.keyboard.down('Shift')
      await page.mouse.click(on.x, on.y)
      await page.keyboard.up('Shift')
      expect(await selectedIds()).toEqual(['e-1', 'e-2'])
      await expect(endBtn).toHaveAttribute('data-head', 'mixed')
      await expect(endBtn.locator('svg')).toHaveCount(0)
      await expect(startBtn).toHaveAttribute('data-head', 'none')
      await expect(endBtn).toHaveAttribute('aria-label', 'End of the arrow')
      await endBtn.click()
      await expect(popover.locator('[aria-checked="true"]')).toHaveCount(0)
      await focused(option('none'))
      await option('circle').click()
      for (const id of ['e-1', 'e-2'])
        await expect.poll(() => headOf(id, 'end'), id).toMatch(d.circle)
      await expect(endBtn).toHaveAttribute('data-head', 'circle')
      await page.keyboard.press('Control+z')
      await expect.poll(() => headOf('e-1', 'end')).toMatch(d.bar)
      await expect.poll(() => headOf('e-2', 'end')).toMatch(d.arrow)
    })

    await test.step('the default takes its key out, and none takes the head away', async () => {
      await showBoard()
      await clickLine('e-1')
      for (const [button, value] of [
        [endBtn, 'none'],
        [startBtn, 'bar'],
        [startBtn, 'none'],
        [endBtn, 'arrow']
      ] as const) {
        await button.click()
        await option(value).click()
        const end = button === startBtn ? 'start' : 'end'
        await expect.poll(() => headOf('e-1', end), `${end} ${value}`).toMatch(d[value])
      }
      await expect(pane().locator('g.x6-edge[data-cell-id="e-1"] [marker-start]')).toHaveCount(0)
      expect((await saveAndRead()).edges[0].props).toEqual(E1.props)
    })

    await test.step('every button of the panel has a tooltip and a name', async () => {
      await endBtn.click()
      const controls = [panel, popover].flatMap((at) => [
        at.getByRole('button'),
        at.getByRole('radio')
      ])
      for (const button of (await Promise.all(controls.map((c) => c.all()))).flat()) {
        const title = await button.getAttribute('title')
        expect(title).toBeTruthy()
        expect(title).not.toContain('diagramPane.')
        await expect(button).toHaveAttribute('aria-label', title!)
      }
      await page.keyboard.press('Escape')
    })

    await test.step('a narrow pane keeps the popover inside', async () => {
      await useSize(800, 600)
      await showBoard()
      await clickLine('e-1')
      const toggle = pane().getByTestId('canvas-properties-toggle')
      if (await toggle.isVisible()) await toggle.click()
      await endBtn.click()
      const box = await boxOf(popover)
      const view = await boxOf(pane().getByTestId('diagram-canvas-host'))
      expect(box.x + box.width).toBeLessThanOrEqual(view.x + view.width)
      expect(box.y + box.height).toBeLessThanOrEqual(view.y + view.height)
      expect(box.x).toBeGreaterThanOrEqual(view.x)
      expect(box.y).toBeGreaterThanOrEqual(view.y)
      await page.keyboard.press('Escape')
      await useSize(WIDTH, HEIGHT)
    })
  })

  test('reverses an arrow', async () => {
    test.setTimeout(150_000)
    // A level line with a router of its own: the same line whichever way the arrow points.
    const placed = {
      ...E1,
      router: 'manhattan',
      props: { style: { tone: 'green', stroke: 'dashed' }, path: { labelAt: 0.2 } }
    }
    const board = { ...BOARD, edges: [placed, E2] }
    const reverse = pane().getByTestId('canvas-action-reverse')
    const actions = pane().getByTestId('canvas-actions').getByRole('button')
    const nearShape = async (end: End, shape: string, what: string): Promise<void> => {
      const box = await nodeBox(shape)
      await expect.poll(async () => outsideBy(await lineEnd('e-1', end), box), what).toBeLessThan(4)
    }
    const ends = (edge: SavedEdge): [string, string] => [edge.source, edge.target]
    const pillAt = async (): Promise<Point> => centre(await pillBox('e-1'))

    await showBoard(board)
    await clickLine('e-1')
    const before = await pillAt()
    const route = await linePathD('e-1')

    await test.step('it is the first action, with its name and tooltip', async () => {
      await expect(actions.first()).toHaveAttribute('data-testid', 'canvas-action-reverse')
      await expect(reverse).toHaveAttribute('title', 'Reverse arrow')
      await expect(reverse).toHaveAttribute('aria-label', 'Reverse arrow')
      await expect(reverse).toBeEnabled()
    })

    let byHand: SavedEdge
    await test.step('the ends swap, the head goes to the other shape, the text stays', async () => {
      await nearShape('target', 'n-b', 'before: the head is at the second box')
      await reverse.click()
      await nearShape('target', 'n-a', 'after: the head is at the first box')
      await nearShape('source', 'n-b', 'and the line leaves the second')
      await expect.poll(async () => distance(await pillAt(), before)).toBeLessThan(2)
      await expect(pane().locator('g.x6-edge[data-cell-id="e-1"] [marker-start]')).toHaveCount(0)
      expect(await selectedIds()).toEqual(['e-1'])
      byHand = (await saveAndRead()).edges[0]
      expect(ends(byHand)).toEqual(['n-b', 'n-a'])
      expect(byHand.props).toEqual({
        style: { tone: 'green', stroke: 'dashed' },
        path: { labelAt: 0.8 }
      })
    })

    await test.step('it is one undo step', async () => {
      await page.keyboard.press('Control+z')
      await nearShape('target', 'n-b', 'undone')
      await expect.poll(async () => distance(await pillAt(), before)).toBeLessThan(2)
      await expect.poll(() => linePathD('e-1')).toBe(route)
      const undone = (await saveAndRead()).edges[0]
      expect(ends(undone)).toEqual(['n-a', 'n-b'])
      expect(undone.props).toEqual(placed.props)
      await page.keyboard.press('Control+Shift+Z')
      await nearShape('target', 'n-a', 'redone')
      expect((await saveAndRead()).edges[0]).toEqual(byHand)
    })

    await test.step('by keyboard', async () => {
      await clickLine('e-1')
      await reverse.focus()
      await page.keyboard.press('Enter')
      await nearShape('target', 'n-b', 'reversed again')
      await expect(pane().getByTestId('diagram-rename-input')).toHaveCount(0)
      expect(ends((await saveAndRead()).edges[0])).toEqual(['n-a', 'n-b'])
    })

    await test.step('an automatic arrow is routed again for its new direction', async () => {
      await showBoard()
      await clickLine('e-1')
      const forward = await linePathD('e-1')
      await reverse.click()
      await nearShape('source', 'n-b', 'it leaves the second box')
      await nearShape('target', 'n-a', 'and reaches the first')
      // Against the flow of the board, so it goes round it.
      expect(await linePathD('e-1')).not.toBe(forward)
      await expectLabelOnLine('e-1', 0.5)
    })

    await test.step('a session that swaps both ends gets the same file', async () => {
      const swap = async (more: Record<string, unknown> = {}): Promise<SavedDoc> => {
        writeFileSync(boardPath, JSON.stringify({ ...board, edges: shown.edges }, null, 2))
        // Two writes a few ms apart leave the pane's file watcher deaf to every later one
        // (chokidar drops the second event), and a later test waits for a session's write.
        await page.waitForTimeout(250)
        const res = await mcp.call('draw_canvas', {
          folder,
          ops: [{ op: 'update_edge', id: 'e-1', source: 'n-b', target: 'n-a', ...more }]
        })
        expect(res.ok).toBe(true)
        return readBoard()
      }
      await showBoard(board)
      expect((await swap()).edges[0]).toEqual(byHand)

      const both = { ...board, edges: [placed, E2, E_BACK] }
      await showBoard(both)
      // A style it has already, so that this call is not answered from the one above.
      const accepted = await swap({ style: { tone: 'green' } })
      expect(accepted.edges[0]).toEqual(byHand)
      expect(accepted.edges).toHaveLength(3)
    })

    await test.step('not when an arrow already goes the other way', async () => {
      await showBoard({ ...board, edges: [placed, E2, E_BACK] })
      await clickLine('e-1')
      await expect(reverse).toBeDisabled()
      await expect(reverse).toHaveAttribute('title', 'An arrow already goes the other way')
      await expect(reverse).toHaveAttribute('aria-label', 'Reverse arrow')
      await reverse.hover({ force: true })
      await expect(page.getByTestId('app-tooltip')).toHaveText(
        'An arrow already goes the other way'
      )
      await reverse.click({ force: true })
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
    })

    await test.step('nor on an arrow that joins a shape to itself', async () => {
      await showBoard({ ...BOARD, edges: [{ ...E1, id: 'e-1', target: 'n-a' }] })
      await clickLine('e-1')
      await expect(reverse).toBeDisabled()
      await expect(reverse).toHaveAttribute('title', 'Reverse arrow')
    })
  })

  test('reverse follows the ends of the arrow', async () => {
    test.setTimeout(150_000)
    const reverse = pane().getByTestId('canvas-action-reverse')
    const E_X: SavedEdge = { id: 'e-x', source: 'n-d', target: 'n-a', origin: 'agent' }
    const taken = async (when: string): Promise<void> => {
      await expect(reverse, when).toBeDisabled()
      await expect(reverse, when).toHaveAttribute('title', 'An arrow already goes the other way')
    }
    const free = async (when: string): Promise<void> => {
      await expect(reverse, when).toBeEnabled()
      await expect(reverse, when).toHaveAttribute('title', 'Reverse arrow')
    }
    const moveSource = async (edge: string, to: string): Promise<void> => {
      const from = centre(await boxOf(dot(edge, 'source')))
      await drag(from, centre(await nodeBox(to)))
    }
    const ends = async (id: string): Promise<[string, string]> => {
      const edge = (await saveAndRead()).edges.find((e) => e.id === id)!
      return [edge.source, edge.target]
    }

    await test.step('an end moved makes the opposite arrow appear', async () => {
      await showBoard({ ...BOARD, edges: [E1, E_X] })
      await clickLine('e-x')
      await free('from the diamond to the first box')
      await moveSource('e-x', 'n-b')
      await taken('now the opposite of e-1')
      await page.keyboard.press('Control+z')
      await free('after undo')
      await page.keyboard.press('Control+Shift+Z')
      await taken('after redo')
      expect(await ends('e-x')).toEqual(['n-b', 'n-a'])
    })

    await test.step('an end moved makes it go away, and Reverse works', async () => {
      await showBoard({ ...BOARD, edges: [E1, E_BACK] })
      await clickLine('e-back')
      await taken('the opposite of e-1')
      await moveSource('e-back', 'n-d')
      await free('it leaves the diamond now')
      await page.keyboard.press('Control+z')
      await taken('after undo')
      await page.keyboard.press('Control+Shift+Z')
      await free('after redo')
      await reverse.click()
      expect(await ends('e-back')).toEqual(['n-a', 'n-d'])
    })

    await test.step('the opposite arrow is deleted', async () => {
      await showBoard({ ...BOARD, edges: [E1, E_BACK] })
      await clickLine('e-1')
      await page.keyboard.press('Delete')
      shown = { ...BOARD, edges: [E_BACK] }
      await clickLine('e-back')
      await free('alone')
      await page.keyboard.press('Control+z')
      shown = { ...BOARD, edges: [E1, E_BACK] }
      await expect.poll(async () => (await saveAndRead()).edges.length).toBe(2)
      await page.keyboard.press('Escape')
      await clickLine('e-back')
      await taken('it is back')
    })

    await test.step('a session writes', async () => {
      await showBoard({ ...BOARD, edges: [E1, E_BACK] })
      await clickLine('e-back')
      await taken('before the write')
      const res = await mcp.call('draw_canvas', {
        folder,
        ops: [{ op: 'update_edge', id: 'e-1', target: 'n-d' }]
      })
      expect(res.ok).toBe(true)
      await expect(reverse, 'the board is read again').toHaveCount(0)
      await settled()
      shown = { ...BOARD, edges: [{ ...E1, target: 'n-d' }, E_BACK] }
      await clickLine('e-back')
      await free('no arrow goes the other way any more')
    })
  })

  test('gives a text under a shape the press only near the outline', async () => {
    test.setTimeout(150_000)
    const board = {
      ...BOARD,
      // 30 apart, with a text far wider than the gap: it lies under both boxes.
      nodes: [node('n-a', 'box', 0, 0, 140, 60), node('n-b', 'box', 170, 0, 140, 60)],
      edges: [{ ...E1, label: 'a text that is much wider than the gap it sits in' }]
    }
    for (const zoom of [0.5, 1, 1.5] as const) {
      /** A point `deep` screen px inside the right side of `n-a`, on the arrow's line. */
      const inside = async (deep: number): Promise<Point> => {
        await showBoard(board)
        await setZoom(zoom)
        const box = await nodeBox('n-a')
        const at = { x: box.x + box.width - deep, y: box.y + box.height / 2 }
        const pill = await pillBox('e-1')
        expect(pill.x, `zoom ${zoom}: the text reaches that far`).toBeLessThan(at.x - 1)
        expect(
          await page.evaluate(
            ({ x, y }) =>
              document.elementFromPoint(x, y)?.closest('.x6-node')?.getAttribute('data-cell-id'),
            at
          )
        ).toBe('n-a')
        return at
      }

      const near = await inside(10)
      expect(await cursorAt(near), `zoom ${zoom}, 10px inside: the text`).toBe('grab')
      const shape = await nodeBox('n-a')
      await drag(near, { x: near.x + 20, y: near.y })
      expect(await nodeBox('n-a'), `zoom ${zoom}, 10px inside: the box stays`).toEqual(shape)

      const deep = await inside(14)
      expect(await cursorAt(deep), `zoom ${zoom}, 14px inside: the shape`).not.toBe('grab')
      const before = await nodeBox('n-a')
      await drag(deep, { x: deep.x, y: deep.y + 60 })
      await expect
        .poll(async () => (await nodeBox('n-a')).y, `zoom ${zoom}, 14px inside: the box moves`)
        .toBeGreaterThan(before.y + 20)

      const middle = await inside(70 * zoom)
      await page.mouse.dblclick(middle.x, middle.y)
      await expect(
        pane().getByTestId('diagram-rename-input'),
        `zoom ${zoom}: a double-click in the middle names the box`
      ).toHaveValue('n-a')
      await page.keyboard.press('Escape')
    }
  })

  test('gives the keyboard back when a session closes the popover of the heads', async () => {
    await showBoard()
    await clickLine('e-1')
    await pane().getByTestId('canvas-head-end').click()
    const popover = page.getByTestId('canvas-panel-popover')
    await expect(popover.getByTestId('canvas-head-option-arrow')).toBeFocused()
    const res = await mcp.call('draw_canvas', {
      folder,
      ops: [{ op: 'update_node', id: 'n-c', label: 'read again' }]
    })
    expect(res.ok).toBe(true)
    await expect(popover).toHaveCount(0)
    await expect(pane().locator('[data-canvas-viewport]')).toBeFocused()
    await page.keyboard.press('a')
    await expect(pane().getByTestId('canvas-tool-arrow')).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('v')
  })

  // ── S-5 · The line of an arrow ──────────────────────────────────────────────

  test('chooses automatic', async () => {
    test.setTimeout(150_000)
    const nodes = [
      node('n-a', 'box', 0, 0, 140, 60),
      node('n-b', 'box', 320, 0, 140, 60),
      node('n-c', 'box', 100, 220, 140, 60)
    ]
    const bare = [
      { id: 'e-place', source: 'n-a', target: 'n-b', label: 'yes', origin: 'agent' },
      { id: 'e-router', source: 'n-a', target: 'n-c', origin: 'agent' },
      { id: 'e-line', source: 'n-c', target: 'n-b', label: 'go', origin: 'agent' }
    ]
    const shaped = [
      { ...bare[0], props: { path: { labelAt: 0.2 } } },
      { ...bare[1], router: 'manhattan' },
      { ...bare[2], props: { style: { line: 'straight' } } }
    ]
    const ids = bare.map((e) => e.id)
    const drawnPaths = async (): Promise<string[]> => Promise.all(ids.map(linePathD))
    const textPlaces = async (): Promise<Point[]> =>
      Promise.all(['e-place', 'e-line'].map(async (id) => centre(await pillBox(id))))

    await showBoard({ ...BOARD, nodes, edges: bare })
    const harnu = await drawnPaths()
    const harnuText = await textPlaces()

    await showBoard({ ...BOARD, nodes, edges: shaped })
    const before = await drawnPaths()
    expect(before[1]).not.toBe(harnu[1])
    expect(before[2]).not.toBe(harnu[2])

    const panel = pane().getByTestId('canvas-properties')
    const automatic = panel.getByTestId('canvas-prop-line-auto')
    const current: [string, string][] = [
      ['e-place', 'true'],
      ['e-router', 'false'],
      ['e-line', 'false']
    ]
    for (const [id, checked] of current) {
      await clickLine(id)
      await expect(panel.getByText('Line', { exact: true })).toBeVisible()
      await expect(automatic).toHaveAttribute('title', 'Automatic')
      await expect(automatic, `${id}: is Automatic the current line`).toHaveAttribute(
        'aria-checked',
        checked
      )
      await automatic.click()
      await expect(automatic).toHaveAttribute('aria-checked', 'true')
    }

    await expect.poll(drawnPaths).toEqual(harnu)
    for (const [i, at] of (await textPlaces()).entries()) {
      expectNear(at, harnuText[i], 1, `the text of arrow ${i}, after Automatic`)
    }
    const saved = await saveAndRead()
    expect(saved.edges).toEqual(bare)
    await reopen()
    expect(await drawnPaths()).toEqual(harnu)
  })

  test('the same path everywhere', async () => {
    test.setTimeout(150_000)
    // A straight arrow crosses a curve at the middle of both, where their texts sit, and an
    // elbow runs through a shape: what a picture and `problems` can only get from the path drawn.
    const tone = { 'e-straight': 'amber', 'e-curve': 'red', 'e-elbow': 'blue', 'e-auto': 'green' }
    const colour = { amber: '--color-warning', red: '--color-red', blue: '--color-blue' }
    const arrow = (id: keyof typeof tone, source: string, target: string, line?: string) => ({
      id,
      source,
      target,
      label: id.slice(2),
      origin: 'agent',
      props: { style: { tone: tone[id], ...(line ? { line } : {}) } }
    })
    const board = {
      ...BOARD,
      nodes: [
        node('n-a', 'box', 0, 0, 140, 60),
        node('n-b', 'box', 360, 240, 140, 60),
        node('n-c', 'box', 0, 240, 140, 60),
        node('n-d', 'box', 360, 0, 140, 60),
        node('n-e', 'box', 0, 360, 140, 60),
        node('n-f', 'box', 360, 440, 140, 60),
        node('n-x', 'box', 170, 370, 50, 40),
        node('n-g', 'box', 600, 0, 140, 60),
        node('n-h', 'box', 600, 240, 140, 60)
      ],
      edges: [
        arrow('e-curve', 'n-c', 'n-d', 'curve'),
        // After the curve in the file, so its text is the one on top where the two meet.
        arrow('e-straight', 'n-a', 'n-b', 'straight'),
        arrow('e-elbow', 'n-e', 'n-f', 'elbow'),
        arrow('e-auto', 'n-g', 'n-h')
      ]
    }
    const ids = Object.keys(tone)
    // Each call differs: a call repeated word for word is answered with the first answer again.
    let asked = 0
    const problemsNow = async (): Promise<{ kind: string; ids: string[] }[]> => {
      const answer = await mcp.call('draw_canvas', {
        folder,
        ops: [{ op: 'update_node', id: 'n-x', zIndex: ++asked }]
      })
      expect(answer.ok).toBe(true)
      await settled()
      return answer.problems as { kind: string; ids: string[] }[]
    }
    const crossed = (arrow: string, owner: string) => ({
      kind: 'arrow-crosses-label',
      ids: [arrow, owner]
    })

    await showBoard(board)
    const atMiddle = await problemsNow()
    expect(atMiddle).toContainEqual({ kind: 'arrow-crosses-node', ids: ['e-elbow', 'n-x'] })
    expect(atMiddle).toContainEqual(crossed('e-curve', 'e-straight'))

    // The straight arrow's text, slid by hand a fifth of the way along its line.
    await showBoard(board)
    await drag(centre(await pillBox('e-straight')), await lineAt('e-straight', 0.2))
    await expectLabelOnLine('e-straight', 0.2)
    const file = await saveAndRead()
    const stored = file.edges.find((e) => e.id === 'e-straight')!.props!.path as { labelAt: number }
    expect(stored.labelAt).toBeCloseTo(0.2, 1)
    await reopen()
    await expectLabelOnLine('e-straight', 0.2)
    const moved = await problemsNow()
    expect(moved).toContainEqual({ kind: 'arrow-crosses-node', ids: ['e-elbow', 'n-x'] })
    expect(moved).toContainEqual(crossed('e-straight', 'e-curve'))
    expect(moved).not.toContainEqual(crossed('e-curve', 'e-straight'))

    // What the pane drew, in board units: each line, its text and points along it.
    await expectLabelOnLine('e-straight', 0.2)
    await capture('s5-every-line')
    const onPane = await Promise.all(
      ids.map(async (id) => ({
        id,
        d: await linePathD(id),
        text: await label(id).getAttribute('transform'),
        ...(await pane()
          .locator(`g.x6-edge[data-cell-id="${id}"]`)
          .evaluate((edge) => {
            const line = edge.querySelector('path[marker-end]') as SVGPathElement
            const text = edge.querySelector('.x6-edge-label') as SVGGElement
            const pill = text.querySelector('[data-canvas-pill]') as SVGGraphicsElement
            const at = text.transform.baseVal.consolidate()!.matrix
            const box = pill.getBBox()
            const rect = { x: at.e + box.x, y: at.f + box.y, width: box.width, height: box.height }
            const along = Array.from({ length: 41 }, (_, i) => {
              const p = line.getPointAtLength((line.getTotalLength() * (i + 2)) / 45)
              return { x: p.x, y: p.y }
            })
            return { rect, along }
          }))
      }))
    )

    const svg = await pictureOf('svg')
    await page.evaluate((svg) => {
      const host = document.createElement('div')
      host.id = 'line-svg'
      host.style.cssText = 'position:fixed;left:-30000px;top:0'
      host.innerHTML = svg.slice(svg.indexOf('<svg'))
      document.body.appendChild(host)
    }, svg)
    // The file keeps no cell ids: its arrow lines are the pane's lines, its texts in their places.
    const inSvg = await page.evaluate(() => ({
      lines: [...document.querySelectorAll('#line-svg path[marker-end]')].map((el) =>
        el.getAttribute('d')
      ),
      places: [...document.querySelectorAll('#line-svg g[transform]')].map((el) =>
        el.getAttribute('transform')
      )
    }))
    expect(inSvg.lines.sort(), 'the SVG draws the lines of the pane').toEqual(
      onPane.map((arrow) => arrow.d).sort()
    )
    for (const { id, text } of onPane) {
      expect(inSvg.places, `SVG: the text of ${id}`).toContain(text)
    }
    await page.evaluate(() => document.getElementById('line-svg')!.remove())

    const frame = svg
      .match(/viewBox="([^"]+)"/)![1]
      .split(' ')
      .map(Number)
    const inks = await Promise.all(
      ids.map(async (id) => {
        const name = tone[id as keyof typeof tone]
        return rgb(await token(colour[name as keyof typeof colour] ?? `--color-${name}`))
      })
    )
    // A text's tag and a shape are painted over a line.
    const above = [...onPane.map((arrow) => arrow.rect), ...(board.nodes as unknown as Box[])]
    const hidden = (p: Point): boolean =>
      above.some(
        (b) => p.x > b.x - 2 && p.x < b.x + b.width + 2 && p.y > b.y - 2 && p.y < b.y + b.height + 2
      )
    for (const kind of ['session', 'png'] as const) {
      const picture = await pictureOf(kind)
      for (const [i, { id, along, rect }] of onPane.entries()) {
        const clear = along.filter((p) => !hidden(p))
        expect(clear.length, `${id}: points of its line with nothing over them`).toBeGreaterThan(20)
        // Where another arrow runs over this one, its own colour is not there.
        const found = await inkAt(picture, frame, clear, inks[i])
        expect(found / clear.length, `${kind}: ${id} runs where the pane drew it`).toBeGreaterThan(
          0.9
        )
        // The tag of the text: its top and bottom borders, clear of the rounded corners.
        const border = [0, rect.height].flatMap((dy) =>
          Array.from({ length: 9 }, (_, n) => ({
            x: rect.x + 8 + ((rect.width - 16) * n) / 8,
            y: rect.y + dy
          }))
        )
        expect(
          (await inkAt(picture, frame, border, inks[i])) / border.length,
          `${kind}: the text of ${id} is where the pane drew it`
        ).toBeGreaterThan(0.75)
      }
    }

    // A shape the curve bows into and the straight line between its two ends misses: only the
    // path that is drawn can tell.
    await showBoard({
      ...BOARD,
      nodes: [
        node('n-a', 'box', 0, 0, 140, 60),
        node('n-b', 'box', 540, 300, 140, 60),
        node('n-y', 'box', 196, 28, 28, 16),
        // `problemsNow` restacks it to get an answer; it is out of every arrow's way.
        node('n-x', 'box', 0, 600, 50, 40)
      ],
      edges: [
        {
          id: 'e-bow',
          source: 'n-a',
          target: 'n-b',
          origin: 'agent',
          props: { style: { line: 'curve' } }
        }
      ]
    })
    expect((await problemsNow()).map((p) => [p.kind, p.ids])).toContainEqual([
      'arrow-crosses-node',
      ['e-bow', 'n-y']
    ])
  })

  test('bends an arrow', async () => {
    test.setTimeout(240_000)
    const arrow: SavedEdge = { id: 'e-b', source: 'n-a', target: 'n-b', origin: 'agent' }
    await showBoard(shapeBoard([node('n-a', 'box', 0, 0, 140, 60), far('n-b')], [arrow]))
    await clickLine('e-b')
    await expect(pathDot('e-b'), 'one dot to add a bend with').toHaveCount(1)
    await expect(pathDot('e-b', 'add')).toHaveCount(1)
    expectNear(centre(await boxOf(pathDot('e-b', 'add'))), await lineAt('e-b', 0.5), 1.5, 'middle')
    expect(await cursorAt(centre(await boxOf(pathDot('e-b', 'add'))))).toBe('grab')

    await test.step('from the middle dot', async () => {
      const before = await boardNow()
      await drag(centre(await boxOf(pathDot('e-b', 'add'))), await screenAt({ x: 200, y: 180 }))
      await expectBends('e-b', [{ x: 200, y: 180 }])
      await expect(pathDot('e-b', 'bend')).toHaveCount(1)
      await expectOnLine('e-b', { x: 200, y: 180 })
      await expectOneStep(before)
    })

    await test.step('from the line itself, away from any dot', async () => {
      const before = await boardNow()
      const press = await lineAt('e-b', 0.12)
      for (const d of await pathDot('e-b').all()) {
        expect(distance(centre(await boxOf(d)), press)).toBeGreaterThan(12)
      }
      await drag(press, await screenAt({ x: 140, y: 140 }))
      await expectBends('e-b', [
        { x: 140, y: 140 },
        { x: 200, y: 180 }
      ])
      await expectOneStep(before)
    })

    await test.step('a press on the line that does not move only selects', async () => {
      const before = await inFile('e-b')
      const press = await lineAt('e-b', 0.9)
      await page.mouse.click(press.x, press.y)
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
      expect(await inFile('e-b')).toEqual(before)
    })

    await test.step('a bend moves', async () => {
      const before = await boardNow()
      await drag(centre(await boxOf(pathDot('e-b', 'bend', 1))), await screenAt({ x: 300, y: 100 }))
      await expectBends('e-b', [
        { x: 140, y: 140 },
        { x: 300, y: 100 }
      ])
      await expectOnLine('e-b', { x: 300, y: 100 })
      await expectOneStep(before)
    })

    await test.step('a double-click removes one', async () => {
      const before = await boardNow()
      const at = centre(await boxOf(pathDot('e-b', 'bend', 0)))
      await page.mouse.dblclick(at.x, at.y)
      await expectBends('e-b', [{ x: 300, y: 100 }])
      await expect(pane().getByTestId('diagram-rename-input')).toHaveCount(0)
      await expectOneStep(before)
    })

    await test.step('after Save and reopen the path is the same', async () => {
      await settled()
      const drawn = await linePathD('e-b')
      await reopen()
      expect(await linePathD('e-b')).toBe(drawn)
    })

    await test.step('brought back to the straight line, the bend goes', async () => {
      await showBoard(
        shapeBoard(shown.nodes as never, [
          { ...arrow, props: { path: { bends: [{ x: 300, y: 100 }] } } }
        ])
      )
      await clickLine('e-b')
      const before = await boardNow()
      // The two ends of a straight line through one bend at the line between the centres.
      const a = { x: 70, y: 30 }
      const b = { x: 470, y: 270 }
      // 4 px off that line: inside the 6 that count as back on it.
      const length = distance(a, b)
      const on = {
        x: a.x + (b.x - a.x) * 0.6 - ((b.y - a.y) / length) * 4,
        y: a.y + (b.y - a.y) * 0.6 + ((b.x - a.x) / length) * 4
      }
      await drag(centre(await boxOf(pathDot('e-b', 'bend', 0))), await screenAt(on))
      await expect.poll(() => pathDot('e-b', 'bend').count()).toBe(0)
      const saved = await saveAndRead()
      const path = saved.edges[0].props?.path as { bends?: unknown } | undefined
      expect(path?.bends, 'no bend left in the file').toBeUndefined()
      await expectOneStep(before)
    })

    const edge = await inFile('e-b')
    expect([edge.source, edge.target], 'no end moved').toEqual(['n-a', 'n-b'])
  })

  test('moves a run', async () => {
    test.setTimeout(240_000)
    await showBoard(runBoard())
    const automatic = await linePathD('e-r')
    expect(automatic, 'Harnu turns corners here').toMatch(/L.*L.*L/)
    await clickLine('e-r')
    // The first stretch is too short for a dot.
    await expect(pathDot('e-r', 'run')).toHaveCount(3)
    const level = (): Locator => pathDot('e-r', 'run', 2)
    expectNear(
      centre(await boxOf(level())),
      await screenAt({ x: 333, y: 156 }),
      2,
      'middle of the level run'
    )

    await test.step('the run follows the pointer', async () => {
      const before = await boardNow()
      await drag(centre(await boxOf(level())), await screenAt({ x: 333, y: 110 }))
      await expectRuns('e-r', [
        { axis: 'v', at: 156, moved: false },
        { axis: 'h', at: 110, moved: true }
      ])
      await expectOnLine('e-r', { x: 333, y: 110 })
      await expect(level()).toHaveAttribute('data-kept', 'true')
      await expectOneStep(before)
    })

    await test.step('a double-click gives it back', async () => {
      const before = await boardNow()
      const at = centre(await boxOf(level()))
      await page.mouse.dblclick(at.x, at.y)
      await expect.poll(() => linePathD('e-r')).toBe(automatic)
      const saved = await saveAndRead()
      expect(saved.edges[0].props?.path).toBeUndefined()
      await expectOneStep(before)
    })

    await test.step('7 px from the next level run it stays apart', async () => {
      await showBoard(runBoard())
      await clickLine('e-r')
      await drag(centre(await boxOf(level())), await screenAt({ x: 333, y: 37 }))
      await expectRuns('e-r', [
        { axis: 'v', at: 156, moved: false },
        { axis: 'h', at: 37, moved: true }
      ])
    })

    await test.step('5 px from it, the two become one', async () => {
      await showBoard(runBoard())
      await clickLine('e-r')
      const before = await boardNow()
      await drag(centre(await boxOf(level())), await screenAt({ x: 333, y: 35 }))
      await expectRuns('e-r', [{ axis: 'h', at: 30, moved: true }])
      await expectOneStep(before)
    })

    await test.step('the line itself moves the run that was pressed', async () => {
      await showBoard(runBoard())
      await clickLine('e-r')
      await drag(await screenAt({ x: 156, y: 120 }), await screenAt({ x: 250, y: 120 }))
      await expectRuns('e-r', [
        { axis: 'v', at: 250, moved: true },
        { axis: 'h', at: 156, moved: false }
      ])
      const drawn = await linePathD('e-r')
      await reopen()
      expect(await linePathD('e-r'), 'the same path after Save and reopen').toBe(drawn)
    })
  })

  test('back to automatic', async () => {
    test.setTimeout(180_000)
    const bent: SavedEdge = {
      id: 'e-b',
      source: 'n-c',
      target: 'n-e',
      label: 'go',
      origin: 'agent'
    }
    const run: SavedEdge = { id: 'e-r', source: 'n-a', target: 'n-b', label: 'on', origin: 'agent' }
    const nodes = [
      node('n-a', 'box', 0, 0, 140, 60),
      node('n-x', 'box', 220, 0, 140, 60),
      node('n-b', 'box', 440, 0, 140, 60),
      node('n-c', 'box', 0, 300, 140, 60),
      node('n-e', 'box', 440, 480, 140, 60)
    ]
    const ids = ['e-b', 'e-r']
    const paths = (): Promise<string[]> => Promise.all(ids.map(linePathD))
    // In board coordinates: the two boards are not fitted to the same place.
    const textAt = async (id: string): Promise<Point> => onBoardAt(centre(await pillBox(id)))
    const texts = (): Promise<Point[]> => Promise.all(ids.map(textAt))

    await showBoard(shapeBoard(nodes, [bent, run]))
    const harnu = await paths()
    const harnuText = await texts()

    await showBoard(
      shapeBoard(nodes, [
        { ...bent, props: { path: { bends: [{ x: 200, y: 520 }], labelAt: 0.2 } } },
        { ...run, props: { path: { runs: [{ axis: 'h', at: -90, moved: true }], labelAt: 0.3 } } }
      ])
    )
    const shaped = await paths()
    expect(shaped[0]).not.toBe(harnu[0])
    expect(shaped[1]).not.toBe(harnu[1])

    const panel = pane().getByTestId('canvas-properties')
    const automatic = panel.getByTestId('canvas-prop-line-auto')
    const current = { 'e-b': 'curve', 'e-r': 'elbow' }
    for (const [i, id] of ids.entries()) {
      await clickLine(id)
      await expect(automatic, `${id}: Automatic is not the current line`).toHaveAttribute(
        'aria-checked',
        'false'
      )
      await expect(panel.getByTestId(`canvas-prop-line-${current[id as 'e-b']}`)).toHaveAttribute(
        'aria-checked',
        'true'
      )
      const before = await boardNow()
      await automatic.click()
      await expect(automatic).toHaveAttribute('aria-checked', 'true')
      await expect.poll(() => linePathD(id)).toBe(harnu[i])
      await expect
        .poll(async () => distance(await textAt(id), harnuText[i]), {
          message: `${id}: the text's place`
        })
        .toBeLessThanOrEqual(1)
      expect((await saveAndRead()).edges[i].props).toBeUndefined()
      await expectOneStep(before)
    }
    // The last redo is still being drawn.
    await expect.poll(paths).toEqual(harnu)
  })

  test('when something else changes', async () => {
    test.setTimeout(300_000)
    const bends = [
      { x: 180, y: 140 },
      { x: 300, y: 200 }
    ]
    const runs = [
      { axis: 'h', at: 120, moved: true },
      { axis: 'v', at: 260, moved: true },
      { axis: 'h', at: 170, moved: true }
    ]
    const board = (path: Record<string, unknown>, line?: string): typeof BOARD =>
      shapeBoard(
        [node('n-a', 'box', 0, 0, 140, 60), far('n-b'), node('n-c', 'box', 0, 300, 140, 60)],
        [
          {
            id: 'e-s',
            source: 'n-a',
            target: 'n-b',
            origin: 'agent',
            props: { path, ...(line ? { style: { line } } : {}) }
          }
        ]
      )
    const panel = pane().getByTestId('canvas-properties')
    /** Do `what` on a fresh board of each kind, and read the path it leaves. */
    type Left = { bends: unknown; runs: unknown }
    const row = async (
      name: string,
      what: () => Promise<void>,
      after: Left | ((dx: number, dy: number) => Left),
      line?: string
    ): Promise<void> => {
      for (const kind of ['bends', 'runs'] as const) {
        await test.step(`${name}: ${kind}`, async () => {
          await showBoard(board(kind === 'bends' ? { bends } : { runs }, line))
          await clickLine('e-s')
          const before = await boardNow()
          await what()
          // A drag may snap to another shape: ask the file how far the first shape went.
          const [was, now] = [before.nodes[0], (await boardNow()).nodes[0]] as Point[]
          const left = typeof after === 'function' ? after(now.x - was.x, now.y - was.y) : after
          expect((await boardNow()).edges[0].props?.path).toEqual(left[kind])
          await expectOneStep(before)
        })
      }
    }
    const pick = (line: string) => (): Promise<void> =>
      panel.getByTestId(`canvas-prop-line-${line}`).click()
    const moveShape = async (id: string, dx: number, dy: number): Promise<void> => {
      const from = centre(await nodeBox(id))
      await drag(from, { x: from.x + dx, y: from.y + dy })
    }

    await row('one end’s shape moves', () => moveShape('n-a', -40, 20), {
      bends: { bends },
      runs: { runs }
    })
    await row(
      'one end’s shape is resized',
      async () => {
        const at = centre(await nodeBox('n-b'))
        await page.mouse.click(at.x, at.y)
        const handle = centre(
          await boxOf(pane().locator('.x6-widget-transform-resize[data-position="bottom-right"]'))
        )
        await drag(handle, { x: handle.x + 40, y: handle.y + 30 })
      },
      { bends: { bends }, runs: { runs } }
    )
    await row(
      'both ends’ shapes move together',
      async () => {
        const a = centre(await nodeBox('n-a'))
        const b = centre(await nodeBox('n-b'))
        await page.mouse.click(a.x, a.y)
        await page.keyboard.down('Shift')
        await page.mouse.click(b.x, b.y)
        await page.keyboard.up('Shift')
        await drag(a, { x: a.x + 50, y: a.y + 40 })
        const moved = (await boardNow()).nodes as unknown as (Point & { id: string })[]
        expect(moved[1].x - 400, 'both went the same way').toBeCloseTo(moved[0].x, 5)
        expect(moved[1].y - 240, 'both went the same way').toBeCloseTo(moved[0].y, 5)
        expect(moved[0].x, 'and they did move').toBeGreaterThan(20)
      },
      (dx, dy) => ({
        bends: { bends: bends.map((p) => ({ x: p.x + dx, y: p.y + dy })) },
        runs: { runs: runs.map((r) => ({ ...r, at: r.at + (r.axis === 'h' ? dy : dx) })) }
      })
    )
    await row(
      'an end is moved to another shape',
      async () => drag(centre(await boxOf(dot('e-s', 'target'))), centre(await nodeBox('n-c'))),
      { bends: { bends }, runs: undefined }
    )
    await row('the arrow is reversed', () => panel.getByTestId('canvas-action-reverse').click(), {
      bends: { bends: [...bends].reverse() },
      runs: { runs: [...runs].reverse() }
    })
    await row('the line is set to straight', pick('straight'), {
      bends: { bends },
      runs: undefined
    })
    // The button of the line an arrow already shows does nothing, so it starts straight.
    await row(
      'the line is set to curve',
      pick('curve'),
      { bends: { bends }, runs: undefined },
      'straight'
    )
    await row(
      'the line is set to elbow',
      pick('elbow'),
      { bends: undefined, runs: { runs } },
      'straight'
    )
    await row('the line is set to automatic', pick('auto'), { bends: undefined, runs: undefined })

    await test.step('an end over blank board: the arrow keeps going through its bends', async () => {
      await showBoard(board({ bends }))
      await clickLine('e-s')
      const from = centre(await boxOf(dot('e-s', 'target')))
      const to = await screenAt({ x: 300, y: 330 })
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 12 })
      await expect(pathDot('e-s'), 'only the end dots show').toHaveCount(0)
      await expectOnLine('e-s', bends[0])
      await expectOnLine('e-s', bends[1])
      expectNear(await lineEnd('e-s', 'target'), to, 6, 'the tip under the pointer')
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
    })
  })

  test('a clipboard key in the middle of a shaping drag does nothing', async () => {
    test.setTimeout(240_000)
    const arrow: SavedEdge = {
      id: 'e-k',
      source: 'n-a',
      target: 'n-b',
      label: 'reads',
      origin: 'agent'
    }
    const board = shapeBoard(
      [node('n-a', 'box', 0, 0, 140, 60), far('n-b'), node('n-c', 'box', 0, 300, 140, 60)],
      [arrow]
    )
    const drags = [
      {
        // The key comes after the press and before the pointer has moved.
        what: 'the text, not moved yet',
        from: async () => centre(await pillBox('e-k')),
        early: true,
        to: () => lineAt('e-k', 0.8),
        done: (path: { labelAt?: number; bends?: unknown[] }) =>
          expect(path.labelAt).toBeCloseTo(0.8, 1)
      },
      {
        what: 'a bend',
        from: async () => centre(await boxOf(pathDot('e-k', 'add'))),
        early: false,
        to: () => screenAt({ x: 300, y: 80 }),
        done: (path: { labelAt?: number; bends?: unknown[] }) => expect(path.bends).toHaveLength(1)
      }
    ]

    for (const how of drags) {
      // `undefined` is the control: the drag on its own.
      for (const key of [
        undefined,
        'Control+c',
        'Control+x',
        'Control+v',
        'Control+d',
        'Control+Insert',
        'Shift+Insert'
      ]) {
        await test.step(`${how.what}, ${key ?? 'no key'}`, async () => {
          await showBoard(board)
          // The clipboard holds a box, so that a paste has something to place.
          const held = centre(await nodeBox('n-c'))
          await page.mouse.click(held.x, held.y)
          await page.keyboard.press('Control+c')
          await page.keyboard.press('Escape')
          await clickLine('e-k')
          const from = await how.from()
          const to = await how.to()
          await page.mouse.move(from.x, from.y)
          await page.mouse.down()
          if (!how.early) {
            await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 })
          }
          if (key) await page.keyboard.press(key)
          await page.mouse.move(to.x, to.y, { steps: 6 })
          await page.mouse.up()

          const saved = await saveAndRead()
          expect(saved.nodes, 'nothing pasted or cut').toHaveLength(3)
          expect(saved.edges).toHaveLength(1)
          how.done((saved.edges[0].props?.path ?? {}) as { labelAt?: number })
        })
      }
    }
  })

  test('draws click by click', async () => {
    test.setTimeout(240_000)
    const board = shapeBoard(
      [node('n-a', 'box', 0, 0, 140, 60), far('n-b'), node('n-c', 'box', 0, 300, 140, 60)],
      []
    )
    const draft = linePath('harnu-draft-arrow')
    const tool = pane().getByTestId('canvas-tool-arrow')
    const dirty = pane().getByTestId('diagram-dirty-dot')
    const writer = pane().getByTestId('diagram-rename-input')
    const click = async (at: Point): Promise<void> => {
      await page.mouse.click(...xy(await screenAt(at)))
      // Two presses on purpose, not one double one.
      await page.waitForTimeout(450)
    }
    const hover = async (at: Point): Promise<void> =>
      page.mouse.move(...xy(await screenAt(at)), { steps: 4 })
    const a = { x: 70, y: 30 }
    const b = { x: 470, y: 270 }
    const first = { x: 260, y: 40 }
    const second = { x: 260, y: 200 }

    /** Nothing was made, and a click on blank board adds nothing either. */
    const givenUp = async (): Promise<void> => {
      await expect(draft).toHaveCount(0)
      await hover({ x: 320, y: 120 })
      await expect(draft).toHaveCount(0)
      await expect(pane().locator('g.x6-edge')).toHaveCount(0)
      await expect(pane().locator('g.x6-node')).toHaveCount(3)
      await expect(dirty).toHaveCount(0)
    }

    await showBoard(board)
    await tool.click()

    await test.step('a shape, two clicks on blank board and another shape', async () => {
      const before = await boardNow()
      await click(a)
      await hover(first)
      await expect(draft, 'the arrow follows the pointer').toHaveCount(1)
      await click(first)
      await click(second)
      await hover({ x: 330, y: 150 })
      await expectOnLine('harnu-draft-arrow', first)
      await expectOnLine('harnu-draft-arrow', second)
      expect(await boardNow(), 'nothing is on the board yet').toEqual(before)
      await click(b)
      await expect(draft).toHaveCount(0)
      const saved = await saveAndRead()
      expect(saved.edges).toHaveLength(1)
      expect(saved.edges[0]).toMatchObject({
        source: 'n-a',
        target: 'n-b',
        origin: 'operator',
        props: { path: { bends: [first, second] } }
      })
      await expectOnLine(saved.edges[0].id, first)
      await expectOnLine(saved.edges[0].id, second)
      expect(await selectedIds()).toEqual([saved.edges[0].id])
      await expectOneStep(before)
    })

    const start = async (): Promise<void> => {
      await showBoard(board)
      await tool.click()
      await click(a)
    }

    await test.step('Esc after the second click', async () => {
      await start()
      await click(first)
      await page.keyboard.press('Escape')
      await givenUp()
      await expect(tool).toHaveAttribute('aria-pressed', 'true')
    })

    await test.step('a double-click on the first shape opens its name', async () => {
      await showBoard(board)
      await tool.click()
      await page.mouse.dblclick(...xy(await screenAt(a)))
      await expect(writer).toHaveValue('n-a')
      await page.keyboard.press('Escape')
      await givenUp()
    })

    await test.step('a double-click on blank board, with no text placed', async () => {
      await start()
      await click(first)
      await page.mouse.dblclick(...xy(await screenAt(second)))
      await expect(writer).toHaveCount(0)
      await givenUp()
    })

    await test.step('a switch of tool', async () => {
      await start()
      await click(first)
      await pane().getByTestId('canvas-tool-select').click()
      await givenUp()
    })

    await test.step('Space moves the board and the arrow waits', async () => {
      await start()
      await click(first)
      const before = await screenAt(a)
      await page.keyboard.down('Space')
      // A click with Space held belongs to the board too.
      await click({ x: 330, y: 120 })
      const from = await screenAt({ x: 330, y: 120 })
      await drag(from, { x: from.x + 60, y: from.y + 40 })
      await page.keyboard.up('Space')
      expect(distance(await screenAt(a), before), 'the board moved').toBeGreaterThan(40)
      await expect(draft).toHaveCount(1)
      await page.waitForTimeout(450)
      await click(second)
      await click(b)
      const saved = await saveAndRead()
      expect(saved.edges).toHaveLength(1)
      expect(saved.edges[0].props).toEqual({ path: { bends: [first, second] } })
    })

    await test.step('another tool chosen while Space is held gives it up', async () => {
      await start()
      await click(first)
      await page.keyboard.down('Space')
      // By the toolbar: a tool letter does nothing while Space is held.
      await pane().getByTestId('canvas-tool-select').click()
      await page.keyboard.up('Space')
      await givenUp()
    })

    await test.step('the pane losing focus', async () => {
      await start()
      await page.evaluate(() => {
        const field = document.body.appendChild(document.createElement('input'))
        field.focus()
        field.remove()
      })
      await givenUp()
    })

    await test.step('the first shape refuses, a line takes a bend, and 20 is the most', async () => {
      await start()
      await click({ x: 100, y: 40 })
      await click(b)
      const one = (await saveAndRead()).edges[0]
      expect(one.props, 'a click on the first shape added no bend').toBeUndefined()

      await tool.click()
      await click({ x: 70, y: 330 })
      // A point of the arrow already there.
      const line = await onBoardAt(await lineAt(one.id, 0.5))
      await click(line)
      const more = Array.from({ length: 19 }, (_, i) => ({ x: 200 + i * 12, y: 340 }))
      for (const at of [...more, { x: 300, y: 380 }]) await click(at)
      await click(b)
      const saved = await saveAndRead()
      const path = saved.edges[1].props?.path as { bends: Point[] }
      expect(path.bends).toHaveLength(20)
      expect(distance(path.bends[0], line)).toBeLessThanOrEqual(2)
      expect(path.bends.at(-1)).toEqual(more.at(-1))
    })

    await test.step('an arrow the same way refuses', async () => {
      await tool.click()
      await click(a)
      await click(b)
      await expect(draft, 'still drawing').toHaveCount(1)
      await page.keyboard.press('Escape')
      await expect(pane().locator('g.x6-edge')).toHaveCount(2)
    })
  })

  test('an end is drawn on the outline', async () => {
    test.setTimeout(150_000)
    const kinds = ['box', 'ellipse', 'diamond', 'text', 'image'] as const
    const [W, H, R] = [150, 90, 7]
    const nodes: Record<string, unknown>[] = []
    const add = (id: string, kind: string, x: number, y: number, extra = {}): void => {
      const props = kind === 'image' ? { props: { src: 'assets/dot.png' } } : {}
      nodes.push({ ...node(id, kind, x, y, W, H), ...props, ...extra })
    }
    /** Arrow id → the shapes of its two ends. */
    const joins = new Map<string, [string, string]>()
    const edges: SavedEdge[] = []
    const link = (id: string, source: string, target: string, props: object = {}): void => {
      const { style, path } = props as { style?: object; path?: object }
      joins.set(id, [source, target])
      edges.push({
        id,
        source,
        target,
        origin: 'agent',
        props: { style: { endHead: 'none', ...style }, ...(path ? { path } : {}) }
      })
    }
    kinds.forEach((kind, i) => {
      const y = i * 600
      // A pair almost level and one almost upright: their ends sit a fraction of a unit off a
      // vertex of an ellipse or a diamond.
      add(`s-${kind}`, kind, 0, y)
      add(`t-${kind}`, kind, 360, y + 2)
      add(`u-${kind}`, kind, 700, y)
      add(`v-${kind}`, kind, 702, y + 260)
      // Further off level, where the end on an ellipse falls in the same place.
      add(`m-${kind}`, kind, 1100, y)
      add(`n-${kind}`, kind, 1460, y + 18)
      link(`off-${kind}`, `m-${kind}`, `n-${kind}`, { style: { line: 'straight' } })
      const [cx, cy] = [360 + W / 2, y + 2 + H / 2]
      const flat = (id: string, props?: object): void =>
        link(`${id}-${kind}`, `s-${kind}`, `t-${kind}`, props)
      flat('straight', { style: { line: 'straight' } })
      flat('curve', { style: { line: 'curve' } })
      flat('elbow', { style: { line: 'elbow' } })
      flat('auto')
      flat('bend', { style: { line: 'straight' }, path: { bends: [{ x: 300, y: cy - 1 }] } })
      flat('spline', { style: { line: 'curve' }, path: { bends: [{ x: 300, y: cy - 1 }] } })
      flat('run', { style: { line: 'elbow' }, path: { runs: [{ axis: 'h', at: cy + 1 }] } })
      flat('corner-run', { style: { line: 'elbow' }, path: { runs: [{ axis: 'h', at: y + 7 }] } })
      // A bend on the ray from the centre through a point half a unit in from a corner.
      const through = (p: Point): { x: number; y: number } => ({
        x: cx + 3 * (p.x - cx),
        y: cy + 3 * (p.y - cy)
      })
      if (kind !== 'ellipse' && kind !== 'diamond') {
        const in_ = kind === 'box' ? R - Math.sqrt(R * R - (R - 0.5) ** 2) : 0
        flat('near-left', {
          style: { line: 'straight' },
          path: { bends: [through({ x: 360 + 0.5, y: y + 2 + in_ })] }
        })
        flat('near-top', {
          style: { line: 'straight' },
          path: { bends: [through({ x: 360 + in_, y: y + 2 + 0.5 })] }
        })
      }
      const upright = (id: string, props?: object): void =>
        link(`${id}-${kind}`, `u-${kind}`, `v-${kind}`, props)
      upright('down', { style: { line: 'straight' } })
      upright('down-bend', {
        style: { line: 'straight' },
        path: { bends: [{ x: 702 + W / 2 - 1, y: y + 200 }] }
      })
      upright('down-run', {
        style: { line: 'elbow' },
        path: { runs: [{ axis: 'v', at: 702 + W / 2 + 1 }] }
      })
    })
    // A text wider than its shape does not move the place an end is measured from.
    const long = 'a label that is much wider than the shape it is written in'
    add('w-a', 'box', 0, 3000, { width: 60 })
    add('w-b', 'box', 360, 3000, { width: 60, label: long })
    link('wide', 'w-a', 'w-b', { style: { line: 'straight' } })

    const assets = join(folder, '.harnu', 'out', 'canvas', 'assets')
    mkdirSync(assets, { recursive: true })
    writeFileSync(
      join(assets, 'dot.png'),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64'
      )
    )
    const board = { ...BOARD, nodes: nodes as never, edges }
    await showBoard(board)

    const outlineOf = (id: string): Point[] => {
      const n = nodes.find((n) => n.id === id) as unknown as Box & { shape: string }
      const [hw, hh] = [n.width / 2, n.height / 2]
      const [x, y] = [n.x + hw, n.y + hh]
      const turn = Array.from({ length: 2000 }, (_, i) => (i / 2000) * 2 * Math.PI)
      return turn.map((a) => {
        const [dx, dy] = [Math.cos(a), Math.sin(a)]
        const r = n.shape === 'box' ? R : 0
        if (n.shape === 'ellipse') return { x: x + hw * dx, y: y + hh * dy }
        if (n.shape === 'diamond') {
          const k = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh)
          return { x: x + dx * k, y: y + dy * k }
        }
        // The rectangle, its corners rounded: out to the sharp edge, then back to the quarter.
        const k = 1 / Math.max(Math.abs(dx) / hw, Math.abs(dy) / hh)
        const [px, py] = [dx * k, dy * k]
        const [fx, fy] = [hw - r, hh - r]
        if (Math.abs(px) <= fx || Math.abs(py) <= fy) return { x: x + px, y: y + py }
        const [qx, qy] = [Math.sign(px) * fx, Math.sign(py) * fy]
        const [vx, vy] = [px - qx, py - qy]
        const length = Math.hypot(vx, vy) || 1
        return { x: x + qx + (vx / length) * r, y: y + qy + (vy / length) * r }
      })
    }
    const endsOf = (d: string): [Point, Point] => {
      const n = d.match(/-?[\d.]+(e-?\d+)?/g)!.map(Number)
      return [
        { x: n[0], y: n[1] },
        { x: n[n.length - 2], y: n[n.length - 1] }
      ]
    }
    const lines = new Map<string, string>()
    const off: string[] = []
    for (const [id, shapes] of joins) {
      // An arrow with no head has no marker to find its line by: the last of its three paths.
      const line = pane().locator(`g.x6-edge[data-cell-id="${id}"] path`).nth(2)
      const d = (await line.getAttribute('d')) ?? ''
      lines.set(id, d)
      endsOf(d).forEach((point, end) => {
        const far = Math.min(...outlineOf(shapes[end]).map((p) => distance(p, point)))
        if (far > 1.5) off.push(`${id} ${end ? 'target' : 'source'} ${far.toFixed(1)}`)
      })
    }
    expect(off, 'ends that are not on their outline').toEqual([])

    const svg = await pictureOf('svg')
    const inSvg = await page.evaluate((svg) => {
      const doc = new DOMParser().parseFromString(svg.slice(svg.indexOf('<svg')), 'image/svg+xml')
      return [...doc.querySelectorAll('path[marker-end], path')]
        .map((el) => el.getAttribute('d')!)
        .filter(Boolean)
    }, svg)
    for (const [id, d] of lines) expect(inSvg, `the SVG draws ${id} as the pane`).toContain(d)

    // In the pictures a head that ends inside a shape is painted over: one arrow to each vertex.
    const tips = kinds.flatMap((kind) => [`bend-${kind}`, `down-${kind}`])
    const headed = edges
      .filter((e) => tips.includes(e.id))
      .map((e) => ({ ...e, props: { ...e.props, style: { line: 'straight' } } }))
    await showBoard({ ...board, edges: headed })
    const frame = (await pictureOf('svg'))
      .match(/viewBox="([^"]+)"/)![1]
      .split(' ')
      .map(Number)
    const ink = await rgb(await token('--color-accent'))
    const heads = await Promise.all(
      tips.map(async (id) => {
        const [, tip] = endsOf(lines.get(id)!)
        // A head reaches back from its tip, against the way the arrow goes.
        return id.startsWith('down')
          ? Array.from({ length: 6 }, (_, i) => ({ x: tip.x - 3, y: tip.y - 5 - i })).concat(
              Array.from({ length: 6 }, (_, i) => ({ x: tip.x + 3, y: tip.y - 5 - i }))
            )
          : Array.from({ length: 6 }, (_, i) => ({ x: tip.x - 5 - i, y: tip.y - 3 })).concat(
              Array.from({ length: 6 }, (_, i) => ({ x: tip.x - 5 - i, y: tip.y + 3 }))
            )
      })
    )
    for (const kind of ['session', 'png'] as const) {
      const picture = await pictureOf(kind)
      for (const [i, id] of tips.entries()) {
        expect(
          await inkAt(picture, frame, heads[i], ink),
          `${kind}: the head of ${id} is in sight`
        ).toBeGreaterThan(6)
      }
    }
  })

  test('a path too large to draw is left alone', async () => {
    const arrows = (paths: Record<string, object | undefined>): SavedEdge[] =>
      Object.entries(paths).map(([id, path], i) => ({
        id,
        source: `a-${i}`,
        target: `b-${i}`,
        origin: 'agent',
        props: { style: { line: id === 'e-far' ? 'curve' : 'elbow' }, ...(path ? { path } : {}) }
      }))
    const nodes = Array.from({ length: 3 }, (_, i) => [
      node(`a-${i}`, 'box', 0, i * 200, 140, 60),
      node(`b-${i}`, 'box', 400, i * 200 + 90, 140, 60)
    ]).flat() as never
    const run = { axis: 'h', at: 40, moved: true }
    const hostile = {
      'e-far': { bends: [{ x: 1e308, y: -1e308 }] },
      'e-away': { runs: [{ ...run, at: 1e308 }] },
      'e-many': { runs: Array.from({ length: 5000 }, (_, i) => ({ ...run, at: i })) }
    }
    const ids = Object.keys(hostile)
    await showBoard({
      ...BOARD,
      nodes,
      edges: arrows(Object.fromEntries(ids.map((id) => [id, undefined])))
    })
    const plain = await Promise.all(ids.map(linePathD))

    await showBoard({ ...BOARD, nodes, edges: arrows(hostile) })
    for (const [i, id] of ids.entries()) {
      expect(await linePathD(id), `${id} draws as if it had no path`).toBe(plain[i])
    }
    // The pointer over a line, and a press on it, are answered.
    await clickLine('e-far')
    expect(await selectedIds()).toEqual(['e-far'])
    await drag(await nodeBox('b-0').then(centre), { x: 900, y: 500 })
    const saved = await saveAndRead()
    for (const id of ids) {
      expect(saved.edges.find((e) => e.id === id)!.props!.path, `${id} stays in the file`).toEqual(
        hostile[id as keyof typeof hostile]
      )
    }
  })

  test('what a press, a release and a key leave alone', async () => {
    test.setTimeout(240_000)
    const bend = { x: 300, y: 80 }
    const board = shapeBoard(
      [node('n-a', 'box', 0, 0, 140, 60), far('n-b'), node('n-c', 'box', 0, 420, 140, 60)],
      [
        {
          id: 'e-b',
          origin: 'agent',
          source: 'n-a',
          target: 'n-b',
          props: { path: { bends: [bend] } }
        },
        {
          id: 'e-r',
          origin: 'agent',
          source: 'n-c',
          target: 'n-b',
          props: { style: { line: 'elbow' } }
        }
      ]
    )
    const writer = pane().getByTestId('diagram-rename-input')
    const dirty = pane().getByTestId('diagram-dirty-dot')
    const edges = pane().locator('g.x6-edge')
    const untouched = async (): Promise<void> => {
      await expect(writer).toHaveCount(0)
      await expect(edges).toHaveCount(2)
      await expect(dirty).toHaveCount(0)
    }

    await showBoard(board)
    // Neither dot has anything to undo, so the double press is a press on the line: it writes.
    for (const [what, edge, dot] of [
      ['a double-click on a filled dot writes', 'e-b', pathDot('e-b', 'add', 0)],
      ['a double-click on a run nobody moved writes', 'e-r', pathDot('e-r', 'run', 1)]
    ] as const) {
      await test.step(what, async () => {
        await clickLine(edge)
        await page.waitForTimeout(450)
        const was = await linePathD(edge)
        await page.mouse.dblclick(...xy(centre(await boxOf(dot))))
        await expect(writer).toBeVisible()
        await page.keyboard.press('Escape')
        await expect.poll(() => linePathD(edge)).toBe(was)
        await untouched()
      })
    }

    await test.step('the text written from the middle of a selected arrow is kept', async () => {
      const straight: SavedEdge = { id: 'e-s', source: 'n-a', target: 'n-b', origin: 'agent' }
      await showBoard(shapeBoard([node('n-a', 'box', 0, 0, 140, 60), far('n-b')], [straight]))
      await clickLine('e-s')
      await page.waitForTimeout(450)
      const before = await boardNow()
      await page.mouse.dblclick(...xy(centre(await boxOf(pathDot('e-s', 'add', 0)))))
      await expect(writer).toBeVisible()
      await page.keyboard.type('mid')
      await page.keyboard.press('Enter')
      await expect.poll(() => labelText('e-s')).toBe('mid')
      const edge = (await saveAndRead()).edges[0]
      expect([edge.label, edge.props?.path], 'the text, and no bend').toEqual(['mid', undefined])
      await expectOneStep(before)
    })

    await showBoard(board)
    const host = await boxOf(pane().getByTestId('diagram-canvas-host'))
    const out = { x: host.x - 120, y: host.y + 200 }
    for (const [what, edge, dot] of [
      ['a bend released outside the pane', 'e-b', pathDot('e-b', 'bend', 0)],
      ['a run released outside the pane', 'e-r', pathDot('e-r', 'run', 1)]
    ] as const) {
      await test.step(what, async () => {
        await clickLine(edge)
        await page.waitForTimeout(450)
        const was = await linePathD(edge)
        await drag(centre(await boxOf(dot)), out)
        await expect.poll(() => linePathD(edge)).toBe(was)
        await untouched()
      })
    }

    await test.step('Enter, Delete and Backspace during a drag', async () => {
      await clickLine('e-b')
      await page.waitForTimeout(450)
      const at = centre(await boxOf(pathDot('e-b', 'bend', 0)))
      await page.mouse.move(at.x, at.y)
      await page.mouse.down()
      await page.mouse.move(at.x + 40, at.y + 40, { steps: 4 })
      for (const key of ['Enter', 'Delete', 'Backspace']) {
        await page.keyboard.press(key)
        await expect(writer).toHaveCount(0)
        await expect(edges).toHaveCount(2)
      }
      await page.mouse.move(at.x + 60, at.y + 60, { steps: 4 })
      await page.mouse.up()
      const path = (await inFile('e-b')).props?.path as { bends: Point[] }
      expectNear(await screenAt(path.bends[0]), { x: at.x + 60, y: at.y + 60 }, 2, 'the drag')
    })

    const click = async (at: Point): Promise<void> => {
      await page.mouse.click(...xy(await screenAt(at)))
      await page.waitForTimeout(450)
    }
    const arrowTool = async (): Promise<void> => {
      await showBoard(shapeBoard([node('n-a', 'box', 0, 0, 140, 60), far('n-b')], []))
      await pane().getByTestId('canvas-tool-arrow').click()
      await click({ x: 70, y: 30 })
    }

    await test.step('two clicks on the same place make one bend', async () => {
      await arrowTool()
      await click(bend)
      await click({ x: bend.x + 2, y: bend.y + 2 })
      await click({ x: 470, y: 270 })
      const saved = await saveAndRead()
      expect(saved.edges[0].props).toEqual({ path: { bends: [bend] } })
    })

    await test.step('a double-click that ends an arrow opens no name', async () => {
      await arrowTool()
      await page.mouse.dblclick(...xy(await screenAt({ x: 470, y: 270 })))
      await page.waitForTimeout(450)
      await expect(edges).toHaveCount(1)
      await expect(writer).toHaveCount(0)
    })
  })

  test('a dot keeps to the line under a long text', async () => {
    const arrow: SavedEdge = {
      id: 'e-long',
      source: 'n-a',
      target: 'n-b',
      label: 'send the order to the warehouse',
      origin: 'agent'
    }
    const bend = { x: 300, y: 80 }
    const board = shapeBoard(
      [node('n-a', 'box', 0, 0, 140, 60), far('n-b')],
      [{ ...arrow, props: { path: { bends: [bend] } } }]
    )
    await showBoard(board)
    const { share } = await nearestShare('e-long', await screenAt(bend))
    await showBoard({
      ...board,
      edges: [{ ...arrow, props: { path: { bends: [bend], labelAt: share } } }]
    })
    await clickLine('e-long')
    const dot = centre(await boxOf(pathDot('e-long', 'bend', 0)))
    const pill = await label('e-long')
      .locator('[data-canvas-pill]')
      .evaluate((el) => el.getBoundingClientRect().toJSON() as Box)
    expect(outsideBy(dot, pill), 'the dot keeps 10 px from the text').toBeGreaterThanOrEqual(9.5)
    expect((await nearestShare('e-long', dot)).off, 'and sits on the line').toBeLessThanOrEqual(1)
  })

  test('text and dots do not mix', async () => {
    test.setTimeout(240_000)
    const arrow: SavedEdge = {
      id: 'e-t',
      source: 'n-a',
      target: 'n-b',
      label: 'send the order',
      origin: 'agent'
    }
    const bare: SavedEdge = { id: 'e-w', source: 'n-c', target: 'n-d', origin: 'agent' }
    const bend = { x: 300, y: 80 }
    const board = shapeBoard(
      [
        node('n-a', 'box', 0, 0, 140, 60),
        far('n-b'),
        node('n-c', 'box', 0, 420, 140, 60),
        node('n-d', 'box', 440, 420, 140, 60)
      ],
      [{ ...arrow, props: { path: { bends: [bend] } } }, bare]
    )
    await showBoard(board)
    // The text is put on the bend itself.
    const share = (await nearestShare('e-t', await screenAt(bend))).share
    await showBoard({
      ...board,
      edges: [{ ...arrow, props: { path: { bends: [bend], labelAt: share } } }, bare]
    })
    await clickLine('e-t')
    const clear = async (dot: Locator): Promise<void> => {
      const at = centre(await boxOf(dot))
      // The pill itself: Playwright's box also takes its outline in.
      const pill = await label('e-t')
        .locator('[data-canvas-pill]')
        .evaluate((el) => el.getBoundingClientRect().toJSON() as Box)
      expect(outsideBy(at, pill), 'the dot keeps 10 px from the text').toBeGreaterThanOrEqual(9.5)
    }
    await clear(pathDot('e-t', 'bend', 0))

    await test.step('a press on the text slides it', async () => {
      const at = centre(await pillBox('e-t'))
      const to = await lineAt('e-t', 0.3)
      await drag(at, to)
      const saved = await saveAndRead()
      const path = saved.edges[0].props?.path as { bends: unknown; labelAt: number }
      expect(path.bends).toEqual([bend])
      expect(path.labelAt).not.toBeCloseTo(share, 1)
    })

    await test.step('a press on the dot moves the bend, not the text', async () => {
      const before = (await inFile('e-t')).props?.path as { labelAt: number }
      const from = centre(await boxOf(pathDot('e-t', 'bend', 0)))
      const scale = await viewScale()
      await drag(from, { x: from.x + 30 * scale, y: from.y + 20 * scale })
      const path = (await saveAndRead()).edges[0].props?.path
      expect(path).toEqual({ bends: [{ x: 330, y: 100 }], labelAt: before.labelAt })
    })

    await test.step('bending an arrow with a text stores where the text was', async () => {
      await showBoard(shapeBoard(board.nodes as never, [arrow, bare]))
      await clickLine('e-t')
      const was = await shareOf('e-t')
      const add = centre(await boxOf(pathDot('e-t', 'add')))
      await clear(pathDot('e-t', 'add'))
      await drag(add, { x: add.x + 60, y: add.y - 70 })
      const path = (await saveAndRead()).edges[0].props?.path as { labelAt: number }
      expect(path.labelAt).toBeCloseTo(was, 1)
      await expectLabelOnLine('e-t', path.labelAt)
    })

    await test.step('bend, write, Enter: the text stays where it was written', async () => {
      await clickLine('e-w')
      const add = centre(await boxOf(pathDot('e-w', 'add')))
      await drag(add, { x: add.x + 40, y: add.y - 80 })
      await expect(pathDot('e-w', 'bend')).toHaveCount(1)
      const press = await lineAt('e-w', 0.2)
      await page.mouse.dblclick(press.x, press.y)
      const writer = pane().getByTestId('diagram-rename-input')
      await expect(writer).toBeVisible()
      const wrote = centre(await boxOf(writer))
      await page.keyboard.type('paid')
      await page.keyboard.press('Enter')
      expectNear(centre(await pillBox('e-w')), wrote, 2, 'the text, after Enter')
      await saveAndRead()
      await reopen()
      expectNear(centre(await pillBox('e-w')), wrote, 2, 'the text, after Save and reopen')
    })
  })

  test('next step from the keyboard', async () => {
    test.setTimeout(240_000)
    const lone = (x = 0): typeof BOARD => shapeBoard([node('n-a', 'box', x, 0, 140, 60)], [])
    const ghosts = (): Locator => pane().getByTestId('canvas-ghost')
    const outlines = (): Locator => pane().getByTestId('canvas-ghost-outline')
    const writer = pane().getByTestId('diagram-rename-input')
    const dirty = pane().getByTestId('diagram-dirty-dot')
    const cells = pane().locator('g.x6-node')
    const select = async (id: string): Promise<void> => {
      await page.mouse.click(...xy(centre(await nodeBox(id))))
      await expect.poll(selectedIds).toEqual([id])
    }
    const ghostsAt = async (places: Point[], what: string): Promise<void> => {
      await expect(outlines()).toHaveCount(places.length)
      const scale = await viewScale()
      for (const [i, place] of places.entries()) {
        // The box the browser reports takes the 1.5 px line in: its centre does not move.
        const box = await boxOf(outlines().nth(i))
        const middle = await screenAt({ x: place.x + 70, y: place.y + 30 })
        expectNear(centre(box), middle, 1, `${what}: ghost ${i}`)
        expect(box.width, `${what}: its width`).toBeCloseTo(140 * scale + 1.5, 0)
      }
    }
    const nothingMade = async (count: number): Promise<void> => {
      await expect(ghosts()).toHaveCount(0)
      await page.keyboard.up('Control')
      await expect(cells).toHaveCount(count)
      await expect(writer).toHaveCount(0)
    }
    /** Ctrl held, and the ghost of one step to the right on screen. */
    const oneGhost = async (): Promise<void> => {
      await page.keyboard.down('Control')
      await page.keyboard.press('ArrowRight')
      await expect(ghosts()).toHaveCount(1)
    }

    for (const [key, first, both] of [
      [
        'ArrowRight',
        [236, 0],
        [
          [236, -50],
          [236, 50]
        ]
      ],
      [
        'ArrowLeft',
        [-236, 0],
        [
          [-236, -50],
          [-236, 50]
        ]
      ],
      [
        'ArrowDown',
        [0, 156],
        [
          [-90, 156],
          [90, 156]
        ]
      ],
      [
        'ArrowUp',
        [0, -156],
        [
          [-90, -156],
          [90, -156]
        ]
      ]
    ] as const) {
      await test.step(`${key}: a ghost, a second, and both made in one step`, async () => {
        await showBoard(lone())
        await select('n-a')
        const before = await boardNow()
        const at = ([x, y]: readonly [number, number]): Point => ({ x, y })
        await page.keyboard.down('Control')
        await page.keyboard.press(key)
        await ghostsAt([at(first)], key)
        await page.keyboard.press(key)
        await ghostsAt(both.map(at), key)
        await expect(cells, 'nothing is made while Ctrl is held').toHaveCount(1)
        await expect(dirty).toHaveCount(0)
        await page.keyboard.up('Control')

        await expect(ghosts()).toHaveCount(0)
        await expect(cells).toHaveCount(3)
        await expect(writer).toBeFocused()
        await expect(writer).toHaveValue('')
        const [chosen] = await selectedIds()
        expectNear(
          centre(await boxOf(writer)),
          centre(await nodeBox(chosen)),
          2,
          'the name open on the shape selected'
        )
        await page.keyboard.press('Escape')
        const made = await boardNow()
        const added = made.nodes.filter((n) => n.id !== 'n-a') as unknown as Record<
          string,
          unknown
        >[]
        expect(added).toEqual(
          both.map(([x, y]) => ({
            id: expect.any(String),
            shape: 'box',
            x,
            y,
            width: 140,
            height: 60,
            label: '',
            origin: 'operator'
          }))
        )
        expect(chosen, 'the first: topmost or leftmost').toBe(added[0].id)
        expect(made.edges).toEqual(
          added.map((n) => ({
            id: expect.any(String),
            source: 'n-a',
            target: n.id,
            origin: 'operator',
            // To the left the arrow is made with the elbow line, so that a flow reads level.
            ...(key === 'ArrowLeft' ? { props: { style: { line: 'elbow' } } } : {})
          }))
        )
        await focusPane()
        await page.keyboard.press('Control+z')
        expect(await boardNow(), 'one undo takes shapes and arrows').toEqual(before)
        await page.keyboard.press('Control+Shift+z')
        expect(await boardNow(), 'one redo makes them again').toEqual(made)
        await settled()
      })
    }

    await test.step('the ghost: outline, line and head in the third text colour', async () => {
      await showBoard(lone())
      await select('n-a')
      await oneGhost()
      const colour = await rgb(await token('--color-text-3'))
      await expect(pane().getByTestId('canvas-ghosts')).toHaveCSS('opacity', '0.55')
      for (const part of ['canvas-ghost-outline', 'canvas-ghost-line', 'canvas-ghost-head']) {
        const drawn = pane().getByTestId(part)
        await expect(drawn, part).toHaveCSS('stroke', colour)
        await expect(drawn, part).toHaveCSS('stroke-width', '1.5px')
        await expect(drawn, part).toHaveCSS('fill', 'none')
      }
      await capture('next-step-one')
      await page.keyboard.press('Escape')
      await nothingMade(1)
    })

    await test.step('the ghost line is the arrow that gets made', async () => {
      /** Points along a drawn path, on screen. */
      /** Shapes the board takes the new arrows round. */
      const crowded = shapeBoard(
        [
          node('n-a', 'box', 0, 0, 140, 60),
          node('n-b', 'box', 236, 40, 140, 60),
          node('n-c', 'ellipse', 260, -160, 120, 60),
          node('n-d', 'box', -40, 150, 140, 60),
          node('n-e', 'diamond', -300, -40, 140, 100)
        ],
        []
      )
      // On an empty board every ghost is the arrow that gets made, whichever way and however many.
      const empty = (['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'] as const).flatMap((key) =>
        ([1, 3, 6] as const).map((times) => [lone(), key, times] as const)
      )
      for (const [board, key, times] of [
        ...empty,
        [crowded, 'ArrowRight', 3],
        [crowded, 'ArrowLeft', 3],
        [crowded, 'ArrowDown', 3],
        [crowded, 'ArrowUp', 3]
      ] as (readonly [typeof BOARD, string, number])[]) {
        await showBoard(board)
        await select('n-a')
        await page.keyboard.down('Control')
        for (let i = 0; i < times; i++) await page.keyboard.press(key)
        await expect(ghosts()).toHaveCount(times)
        const shown: Point[][] = []
        for (let i = 0; i < times; i++) {
          shown.push(await along(pane().getByTestId('canvas-ghost-line').nth(i), 3000))
        }
        for (const line of await pane()
          .getByTestId('canvas-ghost-line')
          .evaluateAll((lines) => lines.map((line) => line.getAttribute('d')))) {
          expect(line, `${key} × ${times}: a whole path`).not.toContain('NaN')
        }
        await page.keyboard.up('Control')
        await expect(writer).toBeFocused()
        await page.keyboard.press('Escape')
        await settled()
        await expect(
          pane().locator('.x6-widget-transform'),
          'no resize handles are left on the shape the arrows leave'
        ).toHaveCount(0)
        // On the crowded board some arrows are left to the library's search for a way round,
        // which exists only once they are on the board: their ghosts are plain cornered lines.
        if (board === crowded) continue
        for (const [i, edge] of (await boardNow()).edges.entries()) {
          // The made line stops short of the shape, under its head: it lies on the ghost's.
          for (const point of await along(linePath(edge.id), 100)) {
            const off = Math.min(...shown[i].map((p) => distance(p, point)))
            expect(off, `${key} × ${times}, arrow ${i}`).toBeLessThanOrEqual(2)
          }
        }
      }
    })

    await test.step('up to six, and another arrow key starts again', async () => {
      await showBoard(lone())
      await select('n-a')
      await page.keyboard.down('Control')
      for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowRight')
      await expect(ghosts()).toHaveCount(6)
      await page.keyboard.press('ArrowLeft')
      await ghostsAt([{ x: -236, y: 0 }], 'the other way')
      await page.keyboard.press('Escape')
      await nothingMade(1)
      await expect(dirty).toHaveCount(0)
      expect(await selectedIds(), 'Esc keeps the selection').toEqual(['n-a'])
    })

    await test.step('a held key is one press', async () => {
      await showBoard(lone())
      await select('n-a')
      await page.keyboard.down('Control')
      for (let i = 0; i < 3; i++) await page.keyboard.down('ArrowRight')
      await expect(ghosts()).toHaveCount(1)
      await page.keyboard.up('ArrowRight')
      await page.keyboard.press('Escape')
      await nothingMade(1)
    })

    await test.step('with no room, nothing shows and nothing is made', async () => {
      await showBoard(
        shapeBoard([node('n-a', 'box', 0, 0, 140, 60), node('n-w', 'box', 200, -10, 2300, 80)], [])
      )
      await select('n-a')
      await page.keyboard.down('Control')
      await page.keyboard.press('ArrowRight')
      await expect(ghosts()).toHaveCount(0)
      await nothingMade(2)
      await expect(dirty).toHaveCount(0)
    })

    await test.step('inside the frame of the shape left, which grows', async () => {
      const framed = shapeBoard([node('n-a', 'box', 0, 0, 140, 60)], [])
      framed.nodes.unshift({
        id: 'n-f',
        shape: 'frame',
        x: -18,
        y: -34,
        width: 176,
        height: 112,
        label: 'Phase',
        origin: 'agent',
        props: { around: ['n-a'] }
      })
      await showBoard(framed)
      await select('n-a')
      const before = await boardNow()
      await page.keyboard.down('Control')
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('ArrowRight')
      await expect(ghosts()).toHaveCount(2)
      await page.keyboard.up('Control')
      await expect(writer).toBeFocused()
      await page.keyboard.press('Escape')
      const made = await boardNow()
      const frame = made.nodes[0] as unknown as Box & { props: { around: string[] } }
      const added = made.nodes.filter((n) => n.id !== 'n-a' && n.id !== 'n-f').map((n) => n.id)
      expect(frame.props.around).toEqual(['n-a', ...added])
      // The new ones are 236..376 × -50..110: 18 beside and under them, 34 over.
      expect([frame.x, frame.y, frame.width, frame.height]).toEqual([-18, -84, 412, 212])
      await focusPane()
      await page.keyboard.press('Control+z')
      expect(await boardNow(), 'one undo takes the growth too').toEqual(before)
    })

    await test.step('anything else throws the ghosts away and does its own work', async () => {
      await showBoard(lone())
      await select('n-a')
      await oneGhost()
      const host = await boxOf(pane().getByTestId('diagram-canvas-host'))
      await page.mouse.click(host.x + 20, host.y + host.height - 20)
      await nothingMade(1)
      expect(await selectedIds(), 'the press cleared the selection').toEqual([])

      await select('n-a')
      await oneGhost()
      await page.keyboard.press('a')
      await expect(ghosts()).toHaveCount(0)
      await expect.poll(selectedIds).toEqual(['n-a'])
      await nothingMade(1)

      await oneGhost()
      await page.keyboard.press('s')
      await nothingMade(1)
      await expect(dirty, 'ghosts are not unsaved work').toHaveCount(0)

      // Something to take back: Ctrl+Z does it, and the ghosts are gone.
      const was = await nodeBox('n-a')
      await drag(centre(was), { x: centre(was).x, y: centre(was).y + 40 })
      await expect(dirty).toBeVisible()
      await focusPane()
      await oneGhost()
      await page.keyboard.press('z')
      await nothingMade(1)
      await expect.poll(async () => (await nodeBox('n-a')).y).toBeCloseTo(was.y, 0)

      await oneGhost()
      await pane()
        .getByTestId('diagram-canvas-host')
        .evaluate(() => {
          ;(document.activeElement as HTMLElement).blur()
        })
      await nothingMade(1)

      const write = (y: number): Promise<unknown> =>
        mcp.call('draw_canvas', { folder, ops: [{ op: 'add_node', shape: 'box', x: 0, y }] })
      // With unsaved work the pane does not redraw: the ghosts go all the same.
      await focusPane()
      await oneGhost()
      await write(200)
      await expect(ghosts()).toHaveCount(0)
      await nothingMade(1)

      await showBoard(lone())
      await expect(cells).toHaveCount(1)
      await select('n-a')
      await oneGhost()
      // Another place: an identical call is not applied twice.
      await write(260)
      await expect(cells).toHaveCount(2)
      await nothingMade(2)
    })

    await test.step('with a name being written, the keys are the field’s', async () => {
      await showBoard(lone())
      await page.mouse.dblclick(...xy(centre(await nodeBox('n-a'))))
      await expect(writer).toBeFocused()
      await page.keyboard.down('Control')
      await page.keyboard.press('ArrowRight')
      await expect(ghosts()).toHaveCount(0)
      await page.keyboard.up('Control')
      await expect(writer).toBeFocused()
      await expect(cells).toHaveCount(1)
      await page.keyboard.press('Escape')
    })

    await test.step('a step out of view is scrolled to, at the same zoom', async () => {
      await showBoard(lone())
      const host = await boxOf(pane().getByTestId('diagram-canvas-host'))
      const shape = await nodeBox('n-a')
      await page.mouse.move(host.x + host.width / 2, host.y + host.height / 2)
      // The shape ends 12 px from the right edge.
      await page.mouse.wheel(-(host.x + host.width - 12 - shape.x - shape.width), 0)
      await expect
        .poll(async () => (await nodeBox('n-a')).x)
        .toBeGreaterThan(host.x + host.width - shape.width - 20)
      await select('n-a')
      const scale = await viewScale()
      await oneGhost()
      expect((await nodeBox('n-a')).x, 'the ghost alone moves nothing').toBeGreaterThan(
        host.x + host.width - shape.width - 20
      )
      await page.keyboard.up('Control')
      await expect(writer).toBeFocused()
      await settled()
      const [chosen] = await selectedIds()
      const made = await nodeBox(chosen)
      const right = made.x + made.width
      expect(right, 'just enough').toBeLessThanOrEqual(host.x + host.width)
      expect(right, 'just enough').toBeGreaterThan(host.x + host.width - 16)
      expect(await viewScale()).toBe(scale)
      await page.keyboard.press('Escape')
    })
  })

  test('next step to the left', async () => {
    test.setTimeout(240_000)
    const writer = pane().getByTestId('diagram-rename-input')
    const cells = pane().locator('g.x6-node')
    const elbow = { style: { line: 'elbow' } }
    const select = async (id: string): Promise<void> => {
      await page.mouse.click(...xy(centre(await nodeBox(id))))
      await expect.poll(selectedIds).toEqual([id])
    }
    /** Ctrl and Left `times` times, Ctrl let go, and the name of the new shape closed. */
    const leftward = async (times: number): Promise<void> => {
      await page.keyboard.down('Control')
      for (let i = 0; i < times; i++) await page.keyboard.press('ArrowLeft')
      await page.keyboard.up('Control')
      await expect(writer).toBeFocused()
      await page.keyboard.press('Escape')
      await settled()
    }
    /** The heights an arrow's line runs through: one for a straight, level line. */
    const heights = (id: string): Promise<number[]> =>
      linePath(id).evaluate((el) => {
        const path = el as unknown as SVGPathElement
        const total = path.getTotalLength()
        return Array.from({ length: 41 }, (_, i) =>
          Math.round(path.getPointAtLength((total * i) / 40).y)
        ).filter((y, i, all) => all.indexOf(y) === i)
      })

    await test.step('from a box, an ellipse and a diamond', async () => {
      for (const [shape, width, height] of [
        ['box', 140, 60],
        ['ellipse', 140, 60],
        ['diamond', 160, 100]
      ] as const) {
        for (const times of [1, 2, 3, 6]) {
          const what = `${times} from the ${shape}`
          await showBoard(shapeBoard([node('n-a', shape, 0, 0, width, height)], []))
          await select('n-a')
          await page.keyboard.down('Control')
          for (let i = 0; i < times; i++) await page.keyboard.press('ArrowLeft')
          await expect(pane().getByTestId('canvas-ghost')).toHaveCount(times)
          const shown: Point[][] = []
          for (let i = 0; i < times; i++) {
            const line = pane().getByTestId('canvas-ghost-line').nth(i)
            shown.push(await along(line, 3000))
          }
          await page.keyboard.up('Control')
          await expect(writer).toBeFocused()
          await page.keyboard.press('Escape')
          await settled()
          const made = (await boardNow()).edges
          // The two outer arrows of six stay automatic: their elbow would leave by the top or
          // the bottom, not by the left side.
          expect(
            made.map((e) => e.props),
            what
          ).toEqual(made.map((_, i) => (times === 6 && (i === 0 || i === 5) ? undefined : elbow)))
          for (const [i, edge] of made.entries()) {
            for (const point of await along(linePath(edge.id), 100)) {
              const off = Math.min(...shown[i].map((p) => distance(p, point)))
              expect(off, `${what}, arrow ${i}`).toBeLessThanOrEqual(2)
            }
          }
          if (times === 1) expect(await heights(made[0].id), what).toHaveLength(1)
        }
      }
    })

    await test.step('a shape in the way keeps the arrow automatic', async () => {
      await showBoard(
        shapeBoard([node('n-a', 'box', 0, 0, 140, 60), node('n-w', 'box', -60, 20, 20, 20)], [])
      )
      await select('n-a')
      await leftward(1)
      expect((await boardNow()).edges.map((e) => e.props)).toEqual([undefined])
    })

    await test.step('a frame around the shape is not in the way', async () => {
      await showBoard(
        shapeBoard(
          [
            {
              ...node('n-f', 'frame', -30, -40, 200, 130),
              props: { around: ['n-a'] }
            },
            node('n-a', 'box', 0, 0, 140, 60)
          ],
          []
        )
      )
      await select('n-a')
      await leftward(1)
      expect((await boardNow()).edges.map((e) => e.props)).toEqual([elbow])
    })

    await test.step('right, up and down stay automatic', async () => {
      for (const key of ['ArrowRight', 'ArrowUp', 'ArrowDown']) {
        await showBoard(shapeBoard([node('n-a', 'box', 0, 0, 140, 60)], []))
        await select('n-a')
        await page.keyboard.down('Control')
        await page.keyboard.press(key)
        await page.keyboard.up('Control')
        await expect(writer).toBeFocused()
        await page.keyboard.press('Escape')
        await settled()
        expect(
          (await boardNow()).edges.map((e) => e.props),
          key
        ).toEqual([undefined])
      }
    })

    await test.step('Elbow in the panel, and Automatic gives the loop back', async () => {
      await showBoard(shapeBoard([node('n-a', 'box', 0, 0, 140, 60)], []))
      await select('n-a')
      await leftward(3)
      await focusPane()
      await page.keyboard.press('Control+z')
      await expect(cells, 'one undo step').toHaveCount(1)
      await page.keyboard.press('Control+Shift+z')
      await expect(cells).toHaveCount(4)
      const middle = (await boardNow()).edges[1]
      const elbowed = await linePath(middle.id).getAttribute('d')
      // Past the halfway turn, where no other arrow runs.
      await page.mouse.click(...xy(await lineAt(middle.id, 0.8)))
      await expect.poll(selectedIds).toEqual([middle.id])
      await expect(pane().getByTestId('canvas-prop-line-elbow')).toHaveAttribute(
        'aria-checked',
        'true'
      )
      await pane().getByTestId('canvas-prop-line-auto').click()
      await expect(linePath(middle.id)).not.toHaveAttribute('d', elbowed!)
      expect((await boardNow()).edges[1].props).toBeUndefined()
    })

    await test.step('ten steps to the left read as one line, and stay so', async () => {
      await showBoard(shapeBoard([node('n-a', 'box', 0, 0, 140, 60)], []))
      await select('n-a')
      for (let i = 0; i < 10; i++) await leftward(1)
      const saved = await saveAndRead()
      expect(saved.edges.map((e) => e.props)).toEqual(Array(10).fill(elbow))
      await showBoard(saved as unknown as typeof BOARD)
      expect((await boardNow()).edges.map((e) => e.props)).toEqual(Array(10).fill(elbow))
      for (const theme of ['default-dark', 'light']) {
        await useTheme(theme)
        const level: number[] = []
        for (const edge of saved.edges) level.push(...(await heights(edge.id)))
        expect([...new Set(level)], theme).toHaveLength(1)
        await pane().getByRole('button', { name: 'Fit to view', exact: true }).click()
        await settled()
        await capture(`flow10-left-${theme}`)
      }
      await useTheme('default-dark')
    })
  })

  test('no next step with a menu or popover open', async () => {
    const ghosts = (): Locator => pane().getByTestId('canvas-ghost')
    const cells = pane().locator('g.x6-node')
    const select = async (): Promise<void> => {
      await showBoard(shapeBoard([node('n-a', 'box', 0, 0, 140, 60)], []))
      await page.mouse.click(...xy(centre(await nodeBox('n-a'))))
      await expect.poll(selectedIds).toEqual(['n-a'])
    }
    /** Ctrl and each arrow key shows nothing and makes nothing. */
    const nothing = async (what: string): Promise<void> => {
      for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown']) {
        await page.keyboard.down('Control')
        await page.keyboard.press(key)
        await expect(ghosts(), `${what}, ${key}`).toHaveCount(0)
        await page.keyboard.up('Control')
      }
      await expect(cells, what).toHaveCount(1)
    }

    await test.step('the Export menu', async () => {
      await select()
      await pane().getByTestId('diagram-export').click()
      await expect(page.getByRole('menu', { name: 'Export board' })).toBeVisible()
      await nothing('the Export menu')
      await page.keyboard.press('Escape')
      await expect(page.getByRole('menu', { name: 'Export board' })).toHaveCount(0)
    })

    await test.step('the Properties panel of a narrow pane', async () => {
      // Narrow enough for the panel to fold away into its button.
      const narrow = await page.addStyleTag({
        content: '[data-testid="diagram-pane"] { width: 320px !important; flex: none !important; }'
      })
      await select()
      const toggle = pane().getByTestId('canvas-properties-toggle')
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await nothing('the open panel')
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await page.keyboard.down('Control')
      await page.keyboard.press('ArrowDown')
      await expect(ghosts(), 'closed again').toHaveCount(1)
      await page.keyboard.press('Escape')
      await page.keyboard.up('Control')
      await narrow.evaluate((el) => (el as HTMLElement).remove())
    })
  })

  test('next step beside an open text', async () => {
    test.setTimeout(180_000)
    const props = {
      text: [{ by: 'operator', body: 'A plan with a [link](https://example.com).' }],
      links: [{ kind: 'url', ref: 'https://example.com', by: 'operator' }],
      run: { model: 'sonnet', by: 'operator' }
    }
    const board = (): typeof BOARD =>
      shapeBoard([{ ...node('n-a', 'box', 0, 0, 200, 80), props }], [])
    const ghosts = (): Locator => pane().getByTestId('canvas-ghost')
    const writer = pane().getByTestId('diagram-rename-input')
    const cells = pane().locator('g.x6-node')
    const sheet = pane().getByTestId('canvas-text-sheet')
    const field = sheet.getByTestId('canvas-text-field')
    const textButton = pane().locator('g.x6-node[data-cell-id="n-a"] [data-canvas-text-button]')
    const press = async (target: Locator): Promise<void> => {
      await page.mouse.click(...xy(centre(await boxOf(target))))
    }
    /** `n-a` selected, its text open over the board. */
    const opened = async (): Promise<void> => {
      await showBoard(board())
      // Above the row: the box itself.
      const a = await nodeBox('n-a')
      await page.mouse.click(a.x + a.width / 2, a.y + a.height / 4)
      await expect.poll(selectedIds).toEqual(['n-a'])
      await press(textButton)
      await expect(sheet).toBeVisible()
    }
    /** A press on the selected box: the keyboard is the board's again. */
    const backToBoard = async (): Promise<void> => {
      const a = await nodeBox('n-a')
      await page.mouse.click(a.x + 12, a.y + a.height / 4)
      await expect.poll(selectedIds).toEqual(['n-a'])
    }

    await test.step('with the keyboard in the sheet, the keys are the sheet’s', async () => {
      await opened()
      const inside: [string, Locator][] = [
        ['the fold button', sheet.getByTestId('canvas-text-fold')],
        ['a part', sheet.locator('[data-canvas-part="0"]')],
        ['a link', sheet.getByRole('link', { name: 'link' })],
        ['Write below', sheet.getByTestId('canvas-text-write')]
      ]
      for (const [what, target] of inside) {
        await target.focus()
        await expect(target, what).toBeFocused()
        for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown']) {
          await page.keyboard.down('Control')
          await page.keyboard.press(key)
          await expect(ghosts(), `${what}, ${key}: no ghost`).toHaveCount(0)
          await page.keyboard.up('Control')
        }
        await expect(cells, what).toHaveCount(1)
        await expect(writer).toHaveCount(0)
        await expect(target, `${what} keeps the keyboard`).toBeFocused()
      }
      await press(sheet.getByTestId('canvas-text-write'))
      await expect(field).toBeFocused()
      await page.keyboard.type('one two')
      await page.keyboard.press('Control+ArrowLeft')
      await expect(ghosts(), 'in the field: no ghost').toHaveCount(0)
      await page.keyboard.type('X')
      await expect(field, 'the caret went back a word').toHaveValue('one Xtwo')
      await page.keyboard.press('Escape')
    })

    await test.step('with the keyboard back on the board, the gesture works', async () => {
      await opened()
      await backToBoard()
      await expect(sheet).toBeVisible()
      await page.keyboard.down('Control')
      await page.keyboard.press('ArrowRight')
      await expect(ghosts()).toHaveCount(1)
      await expect(sheet, 'the first press throws nothing away').toBeVisible()
      // From the outline, row included; the sheet floating there does not push it out.
      const scale = await viewScale()
      const box = await boxOf(pane().getByTestId('canvas-ghost-outline'))
      expectNear(centre(box), await screenAt({ x: 396, y: 40 }), 1, 'the ghost')
      expect(box.height).toBeCloseTo(80 * scale + 1.5, 0)
      await page.keyboard.press('Escape')
      await expect(ghosts()).toHaveCount(0)
      await expect(sheet, 'Esc takes the ghost only').toBeVisible()
      await page.keyboard.up('Control')

      await page.keyboard.down('Control')
      await page.keyboard.press('ArrowRight')
      await page.keyboard.up('Control')
      await expect(cells).toHaveCount(2)
      await expect(writer).toBeFocused()
      await expect(sheet, 'the text stays open').toContainText('A plan with a')
      // The name is open where it can be seen, not under the sheet.
      expect(
        await writer.evaluate((el) => {
          const r = el.getBoundingClientRect()
          return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el
        })
      ).toBe(true)
      await page.keyboard.press('Escape')
      const made = (await boardNow()).nodes.filter((n) => n.id !== 'n-a')
      expect(made).toEqual([
        {
          id: expect.any(String),
          shape: 'box',
          x: 296,
          y: 0,
          width: 200,
          height: 80,
          label: '',
          origin: 'operator'
        }
      ])
    })

    await test.step('undo takes the new shapes first, then the text', async () => {
      await opened()
      await press(sheet.getByTestId('canvas-text-write'))
      await page.keyboard.type('Written before the step.')
      await page.keyboard.press('Control+Enter')
      await expect(sheet).toContainText('Written before the step.')
      const written = await boardNow()
      await backToBoard()
      await page.keyboard.down('Control')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.up('Control')
      await expect(writer).toBeFocused()
      await page.keyboard.press('Escape')
      await focusPane()
      await page.keyboard.press('Control+z')
      expect(await boardNow(), 'the new shape goes, the text stays').toEqual(written)
      await expect(sheet).toContainText('Written before the step.')
      await page.keyboard.press('Control+z')
      await expect(sheet).not.toContainText('Written before the step.')
      expect((await boardNow()).nodes).toEqual(board().nodes)
    })
  })

  test('puts a step in the middle', async () => {
    const framed = {
      id: 'n-f',
      shape: 'frame',
      x: -40,
      y: -60,
      width: 680,
      height: 220,
      label: 'Phase',
      origin: 'agent',
      props: { around: ['n-a', 'n-b'] }
    }
    const first: SavedEdge = {
      id: 'e-1',
      source: 'n-a',
      target: 'n-b',
      label: 'sends',
      origin: 'agent',
      router: 'manhattan',
      props: {
        style: { tone: 'green', motion: 'flow', startHead: 'circle', endHead: 'diamond' },
        path: { labelAt: 0.25 }
      }
    }
    const other: SavedEdge = { id: 'e-2', source: 'n-c', target: 'n-d', origin: 'agent' }
    const board = shapeBoard(
      [
        framed,
        node('n-a', 'box', 0, 0, 120, 60),
        node('n-b', 'box', 480, 0, 120, 60),
        node('n-s', 'box', 200, 200, 80, 40),
        node('n-t', 'box', 340, 200, 80, 40),
        node('n-c', 'box', 0, 300, 120, 60),
        node('n-d', 'box', 480, 300, 120, 60)
      ],
      [first, other]
    )
    const light = pane().locator('[data-testid="canvas-lit-arrow"]')
    const litLine = light.locator('path[vector-effect]')
    /** Press on `id` and carry it, still held, until the pointer is at `at`. */
    const hold = async (id: string, at: Point): Promise<void> => {
      await page.mouse.move(...xy(centre(await nodeBox(id))))
      await page.mouse.down()
      await page.mouse.move(...xy(at), { steps: 8 })
    }
    /** The pointer `off` screen pixels under the middle of the arrow. */
    const under = async (off: number): Promise<Point> => {
      const at = await lineAt('e-1', 0.5)
      return { x: at.x, y: at.y + off }
    }
    const moved = (before: SavedDoc, after: SavedDoc, id: string): void => {
      expect(after.nodes.find((n) => n.id === id)).not.toEqual(
        before.nodes.find((n) => n.id === id)
      )
    }
    /** The release moved the shape `id` and changed no arrow. */
    const onlyMoved = async (before: SavedDoc, id: string): Promise<void> => {
      await expect(light).toHaveCount(0)
      const after = await boardNow()
      expect(after.edges).toEqual(before.edges)
      moved(before, after, id)
    }

    await test.step('lights the line within 8 px on screen, at every zoom', async () => {
      for (const zoom of [0.5, 1, 1.5] as const) {
        await showBoard(board)
        await setZoom(zoom)
        const drawn = await linePathD('e-1')
        await hold('n-s', await under(7))
        await expect(light, `7 px at ${zoom}`).toHaveAttribute('data-edge', 'e-1')
        await expect(litLine).toHaveCSS('stroke', await rgb(await token('--color-accent')))
        await expect(litLine).toHaveCSS('stroke-width', '2.5px')
        await expect(litLine).toHaveAttribute('vector-effect', 'non-scaling-stroke')
        expect(await linePathD('e-1'), 'lighting moves no line').toBe(drawn)
        await capture(`step-lit-${zoom}`)
        await page.mouse.move(...xy(await under(9)))
        await expect(light, `9 px at ${zoom}`).toHaveCount(0)
        await page.mouse.move(...xy(await under(-7)))
        await expect(light, `7 px over, at ${zoom}`).toHaveCount(1)
        expect(await linePathD('e-1'), 'putting out moves no line').toBe(drawn)
        await page.mouse.move(...xy(await under(60)))
        await expect(light).toHaveCount(0)
        await page.mouse.up()
      }
    })

    await test.step('a curve lights where it is drawn, not across its ends', async () => {
      const curve: SavedEdge = {
        id: 'e-1',
        source: 'n-a',
        target: 'n-b',
        origin: 'agent',
        props: { style: { line: 'curve' } }
      }
      await showBoard(
        shapeBoard(
          [
            node('n-a', 'box', 0, 0, 120, 60),
            node('n-b', 'box', 440, 220, 120, 60),
            node('n-s', 'box', 20, 300, 80, 40)
          ],
          [curve]
        )
      )
      // A quarter along, the S is far from the straight line between its ends.
      const onCurve = await lineAt('e-1', 0.25)
      const [from, to] = [await lineAt('e-1', 0), await lineAt('e-1', 1)]
      const onChord = { x: from.x + (to.x - from.x) / 4, y: from.y + (to.y - from.y) / 4 }
      expect(distance(onCurve, onChord), 'the two are apart').toBeGreaterThan(20)
      await hold('n-s', onChord)
      await expect(light).toHaveCount(0)
      await page.mouse.move(...xy(onCurve), { steps: 4 })
      await expect(light).toHaveAttribute('data-edge', 'e-1')
      await page.mouse.up()
      await expect(pane().locator('g.x6-edge')).toHaveCount(2)
    })

    await test.step('released off the line, the shape only moves', async () => {
      await showBoard(board)
      const before = await boardNow()
      await hold('n-s', await under(0))
      await expect(light).toHaveCount(1)
      await page.mouse.move(...xy(await under(40)))
      await page.mouse.up()
      await onlyMoved(before, 'n-s')
    })

    await test.step('released on the line, the shape is the middle step, in one undo step', async () => {
      await showBoard(board)
      const before = await boardNow()
      await hold('n-s', await under(3))
      await expect(light).toHaveCount(1)
      const dropped = await nodeBox('n-s')
      await page.mouse.up()
      await expect(light).toHaveCount(0)
      await expect(pane().locator('g.x6-edge')).toHaveCount(3)
      const after = await boardNow()
      expect(after.edges).toEqual([
        {
          id: 'e-1',
          source: 'n-a',
          target: 'n-s',
          label: 'sends',
          origin: 'agent',
          props: { style: { tone: 'green', motion: 'flow', startHead: 'circle' } }
        },
        other,
        {
          id: 'e-3',
          source: 'n-s',
          target: 'n-b',
          origin: 'operator',
          props: { style: { tone: 'green', motion: 'flow', endHead: 'diamond' } }
        }
      ])
      const at = await nodeBox('n-s')
      expectNear(at, dropped, 0.5, 'the shape stays where it was dropped')
      moved(before, after, 'n-s')
      expect(after.nodes.filter((n) => n.id !== 'n-s')).toEqual(
        before.nodes.filter((n) => n.id !== 'n-s')
      )
      await settled()
      expect(await linePaint('e-3')).toEqual(await linePaint('e-1'))
      await capture('step-made')

      await focusPane()
      await page.keyboard.press('Control+z')
      expect(JSON.stringify(await boardNow()), 'one undo takes it all back').toBe(
        JSON.stringify(before)
      )
      await page.keyboard.press('Control+Shift+z')
      expect(JSON.stringify(await boardNow()), 'one redo makes it again').toBe(
        JSON.stringify(after)
      )
      await settled()
      expect(await linePaint('e-3'), 'the new arrow is redone in its style').toEqual(
        await linePaint('e-1')
      )
    })

    await test.step('a shape with an arrow of its own only moves', async () => {
      await showBoard(board)
      const before = await boardNow()
      await hold('n-c', await under(0))
      await expect(light).toHaveCount(0)
      await page.mouse.up()
      await onlyMoved(before, 'n-c')
    })

    await test.step('a frame lights nothing, and stays', async () => {
      await showBoard(
        shapeBoard(
          [
            node('n-a', 'box', 0, 0, 120, 60),
            node('n-b', 'box', 480, 0, 120, 60),
            { ...framed, x: 200, y: 160, width: 200, height: 120, props: { around: [] } }
          ],
          [first]
        )
      )
      const before = await boardNow()
      const frame = await nodeBox('n-f')
      await page.mouse.move(frame.x + 20, frame.y + frame.height - 20)
      await page.mouse.down()
      await page.mouse.move(...xy(await under(0)), { steps: 8 })
      await expect(light).toHaveCount(0)
      await page.mouse.up()
      // A drag never moves a frame.
      await expect(light).toHaveCount(0)
      expect(await boardNow()).toEqual(before)
    })

    await test.step('several selected, dragged by any one of them, light nothing', async () => {
      const three = shapeBoard(
        [
          ...(board.nodes as unknown as Record<string, unknown>[]),
          node('n-u', 'box', 260, 270, 80, 40)
        ],
        [first, other]
      )
      // The shapes picked, which one is pressed, and where in it.
      const drags: [string[], string, 'middle' | 'corner'][] = [
        [['n-s', 'n-t'], 'n-s', 'middle'],
        [['n-s', 'n-t'], 'n-t', 'middle'],
        [['n-s', 'n-t'], 'n-t', 'corner'],
        [['n-s', 'n-t', 'n-u'], 'n-s', 'middle'],
        [['n-s', 'n-t', 'n-u'], 'n-t', 'middle'],
        [['n-s', 'n-t', 'n-u'], 'n-u', 'middle']
      ]
      for (const [picked, pressed, where] of drags) {
        const what = `${picked.length} selected, ${pressed} by its ${where}`
        await showBoard(three)
        const before = await boardNow()
        await page.mouse.click(...xy(centre(await nodeBox(picked[0]))))
        await page.keyboard.down('Shift')
        for (const id of picked.slice(1)) await page.mouse.click(...xy(centre(await nodeBox(id))))
        await page.keyboard.up('Shift')
        await expect.poll(selectedIds).toEqual(picked)
        const box = await nodeBox(pressed)
        const from = where === 'middle' ? centre(box) : { x: box.x + 12, y: box.y + 9 }
        await page.mouse.move(from.x, from.y)
        await page.mouse.down()
        await page.mouse.move(...xy(await under(0)), { steps: 8 })
        await expect(light, what).toHaveCount(0)
        await page.mouse.up()
        await onlyMoved(before, pressed)
      }
    })

    await test.step('a shape selected with an arrow lights nothing', async () => {
      await showBoard(board)
      const before = await boardNow()
      await page.mouse.click(...xy(centre(await nodeBox('n-s'))))
      await page.keyboard.down('Shift')
      await page.mouse.click(...xy(await lineAt('e-2', 0.5)))
      await page.keyboard.up('Shift')
      await expect.poll(selectedIds).toEqual(['e-2', 'n-s'])
      await hold('n-s', await under(0))
      await expect(light).toHaveCount(0)
      await page.mouse.up()
      await onlyMoved(before, 'n-s')
    })

    await test.step('a shape dragged alone lights the line, selected or not', async () => {
      for (const select of ['n-s', 'n-t']) {
        await showBoard(board)
        await page.mouse.click(...xy(centre(await nodeBox(select))))
        await expect.poll(selectedIds).toEqual([select])
        await hold('n-s', await under(0))
        await expect(light, `${select} selected`).toHaveAttribute('data-edge', 'e-1')
        await page.mouse.move(...xy(await under(40)))
        await page.mouse.up()
      }
    })

    await test.step('Esc and a lost pointer put the line out for the rest of the drag', async () => {
      for (const what of ['Esc', 'blur'] as const) {
        await showBoard(board)
        const before = await boardNow()
        await hold('n-s', await under(0))
        await expect(light, what).toHaveCount(1)
        if (what === 'Esc') await page.keyboard.press('Escape')
        else await page.evaluate(() => window.dispatchEvent(new Event('blur')))
        await expect(light, what).toHaveCount(0)
        await page.mouse.move(...xy(await under(2)), { steps: 2 })
        await expect(light, what).toHaveCount(0)
        await page.mouse.up()
        await onlyMoved(before, 'n-s')
      }
    })

    await test.step('of two lines as near, the one on top; else the nearest', async () => {
      const across: SavedEdge = { id: 'e-v', source: 'n-c', target: 'n-d', origin: 'agent' }
      const crossed = shapeBoard(
        [
          node('n-a', 'box', 0, 150, 120, 60),
          node('n-b', 'box', 480, 150, 120, 60),
          node('n-c', 'box', 240, 0, 120, 60),
          node('n-d', 'box', 240, 340, 120, 60),
          node('n-s', 'box', 40, 300, 80, 40)
        ],
        [{ id: 'e-1', source: 'n-a', target: 'n-b', origin: 'agent' }, across]
      )
      await showBoard(crossed)
      const cross = await screenAt({ x: 300, y: 180 })
      await hold('n-s', cross)
      await expect(light).toHaveAttribute('data-edge', 'e-v')
      await page.mouse.move(cross.x + 6, cross.y)
      await expect(light).toHaveAttribute('data-edge', 'e-1')
      await page.mouse.move(cross.x, cross.y + 6)
      await expect(light).toHaveAttribute('data-edge', 'e-v')
      await page.mouse.move(cross.x + 60, cross.y + 60)
      await page.mouse.up()
    })

    await test.step('a board read again under the press takes no step', async () => {
      await showBoard(board)
      const grab = centre(await nodeBox('n-s'))
      const line = await under(0)
      await page.mouse.move(grab.x, grab.y)
      await page.mouse.down()
      // The board has no unsaved edit yet, so the pane reads the session's write at once.
      await mcp.call('draw_canvas', {
        folder,
        ops: [{ op: 'add_node', shape: 'box', x: 0, y: 380 }]
      })
      await expect(pane().locator('g.x6-node')).toHaveCount(board.nodes.length + 1)
      await settled()
      await page.mouse.move(line.x, line.y, { steps: 8 })
      await expect(light).toHaveCount(0)
      await page.mouse.up()
      await expect(pane().locator('g.x6-edge')).toHaveCount(2)
    })

    await test.step('an arrow a session removed while the shape was held takes no step', async () => {
      await showBoard(board)
      const before = await boardNow()
      await hold('n-s', await under(0))
      await expect(light).toHaveCount(1)
      await mcp.call('draw_canvas', { folder, ops: [{ op: 'remove_edge', id: 'e-1' }] })
      await expect(pane().getByTestId('diagram-stale-banner')).toBeVisible()
      await expect(light).toHaveCount(0)
      await page.mouse.move(...xy(await under(2)), { steps: 2 })
      await page.mouse.up()
      await onlyMoved(before, 'n-s')
    })
  })

  test('only a deliberate drag of one free shape takes a step', async () => {
    const plain: SavedEdge = { id: 'e-1', source: 'n-a', target: 'n-b', origin: 'agent' }
    const named: SavedEdge = { ...plain, label: 'sends' }
    const other: SavedEdge = { id: 'e-2', source: 'n-c', target: 'n-d', origin: 'agent' }
    const ends = [node('n-a', 'box', 0, 0, 120, 60), node('n-b', 'box', 480, 0, 120, 60)]
    const board = shapeBoard(
      [
        ...ends,
        node('n-s', 'box', 200, 200, 80, 40),
        node('n-c', 'box', 0, 300, 120, 60),
        node('n-d', 'box', 480, 300, 120, 60)
      ],
      [named, other]
    )
    const light = pane().locator('[data-testid="canvas-lit-arrow"]')
    const press = async (at: Point): Promise<void> => {
      await page.mouse.move(at.x, at.y)
      await page.mouse.down()
    }
    const hold = async (id: string, at: Point): Promise<void> => {
      await press(centre(await nodeBox(id)))
      await page.mouse.move(at.x, at.y, { steps: 8 })
    }
    const under = async (off: number): Promise<Point> => {
      const at = await lineAt('e-1', 0.5)
      return { x: at.x, y: at.y + off }
    }
    /** The release changed no arrow. */
    const noStep = async (before: SavedDoc, what: string): Promise<void> => {
      await expect(light, what).toHaveCount(0)
      expect((await boardNow()).edges, what).toEqual(before.edges)
    }

    await test.step('nothing lights until the pointer has gone 8 px from the press', async () => {
      // A little off the line's middle, so that the first pixel of movement already snaps it.
      // Straight: an automatic line would go round the shape.
      const straight = { ...plain, props: { style: { line: 'straight' } } }
      const lying = shapeBoard([...ends, node('n-s', 'box', 263, 5, 80, 40)], [straight])
      for (const by of [1, 2, 5, 7]) {
        await showBoard(lying)
        const before = await boardNow()
        const at = centre(await nodeBox('n-s'))
        await press(at)
        await page.mouse.move(at.x + by, at.y)
        await expect(light, `${by} px`).toHaveCount(0)
        await page.mouse.up()
        await noStep(before, `${by} px`)
      }
      await showBoard(lying)
      const at = centre(await nodeBox('n-s'))
      await press(at)
      await page.mouse.move(at.x + 8, at.y)
      await expect(light, '8 px').toHaveCount(1)
      await page.mouse.move(at.x + 24, at.y, { steps: 4 })
      await page.mouse.move(at.x, at.y, { steps: 4 })
      await expect(light, 'back where it was pressed').toHaveCount(1)
      await page.mouse.up()
      await expect(pane().locator('g.x6-edge')).toHaveCount(2)
    })

    await test.step('Esc before any line is lit makes the drag only a move', async () => {
      await showBoard(board)
      const before = await boardNow()
      await hold('n-s', await under(60))
      await expect(light).toHaveCount(0)
      await page.keyboard.press('Escape')
      await page.mouse.move(...xy(await under(0)), { steps: 6 })
      await expect(light).toHaveCount(0)
      await page.mouse.up()
      await noStep(before, 'Esc')
    })

    await test.step('another button does nothing while a line is lit', async () => {
      for (const button of ['right', 'middle'] as const) {
        await showBoard(board)
        const before = await boardNow()
        await hold('n-s', await under(0))
        await expect(light).toHaveCount(1)
        await page.mouse.down({ button })
        await page.mouse.up({ button })
        await expect(light, button).toHaveCount(1)
        expect(await pane().locator('g.x6-edge').count(), button).toBe(before.edges.length)
        await page.mouse.move(...xy(await under(3)), { steps: 2 })
        await expect(light, `${button}, still held`).toHaveCount(1)
        await page.mouse.up()
        await expect(pane().locator('g.x6-edge'), button).toHaveCount(3)
      }
    })

    await test.step('removing the held shape puts the line out at once', async () => {
      for (const key of ['Delete', 'Backspace', 'Control+x']) {
        await showBoard(board)
        const before = await boardNow()
        await page.mouse.click(...xy(centre(await nodeBox('n-s'))))
        await hold('n-s', await under(0))
        await expect(light, key).toHaveCount(1)
        await page.keyboard.press(key)
        await expect(pane().locator('g.x6-node')).toHaveCount(board.nodes.length - 1)
        await expect(light, key).toHaveCount(0)
        await page.mouse.up()
        await noStep(before, key)
      }
    })

    await test.step('a shape with only an arrow coming in lights nothing', async () => {
      await showBoard(board)
      const before = await boardNow()
      await hold('n-d', await under(0))
      await expect(light).toHaveCount(0)
      await page.mouse.up()
      await noStep(before, 'incoming')
    })

    await test.step('a tool switched in the middle ends the offer', async () => {
      await showBoard(board)
      const before = await boardNow()
      await hold('n-s', await under(0))
      await expect(light).toHaveCount(1)
      await page.keyboard.press('h')
      await expect(light).toHaveCount(0)
      await page.mouse.move(...xy(await under(2)), { steps: 2 })
      await expect(light).toHaveCount(0)
      await page.mouse.up()
      await page.keyboard.press('v')
      await noStep(before, 'tool')
    })

    await test.step('a move with no button down ends the offer', async () => {
      await showBoard(board)
      const before = await boardNow()
      await hold('n-s', await under(0))
      await expect(light).toHaveCount(1)
      await page.evaluate(
        ([x, y]) =>
          document
            .elementFromPoint(x, y)!
            .dispatchEvent(
              new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y, buttons: 0 })
            ),
        xy(await under(1))
      )
      await expect(light).toHaveCount(0)
      await page.mouse.up()
      await noStep(before, 'no button')
    })

    await test.step('over a toolbar the pointer is on no line', async () => {
      await showBoard(board)
      const before = await boardNow()
      const tools = await boxOf(pane().getByTestId('canvas-toolbar').getByRole('toolbar'))
      // Scroll the board until the arrow runs under the middle of the toolbar.
      const host = await boxOf(pane().getByTestId('diagram-canvas-host'))
      await page.mouse.move(host.x + host.width / 2, host.y + host.height / 2)
      const line = await under(0)
      await page.mouse.wheel(0, line.y - (tools.y + tools.height / 2))
      await settled()
      const over = await lineAt('e-1', 0.5)
      expect(outsideBy({ x: over.x, y: over.y }, tools), 'the arrow is under the toolbar').toBe(0)
      await hold('n-s', over)
      await expect(light).toHaveCount(0)
      await page.mouse.up()
      await noStep(before, 'toolbar')
    })

    await test.step('zoom and scroll under a still pointer move the lit line with them', async () => {
      await showBoard(board)
      await hold('n-s', await under(0))
      await expect(light).toHaveCount(1)
      await page.mouse.wheel(0, 120)
      await expect(light, 'scrolled away').toHaveCount(0)
      await page.mouse.wheel(0, -120)
      await expect(light, 'scrolled back').toHaveCount(1)
      // The wheel brings a mouse move of its own with it. Pressing the zoom button from code
      // brings none: only the zoom itself can tell the pane that the line has moved.
      const zoom = (name: string): Promise<void> =>
        pane()
          .getByRole('button', { name, exact: true })
          .evaluate((el) => (el as HTMLElement).click())
      await zoom('Zoom in')
      await expect(light, 'zoomed away').toHaveCount(0)
      await zoom('Zoom out')
      await expect(light, 'zoomed back').toHaveCount(1)
      for (const ratio of [0, 1]) {
        const lit = await light.locator('path[vector-effect]').evaluate((el, ratio) => {
          const path = el as unknown as SVGPathElement
          const m = path.getScreenCTM()!
          const p = path.getPointAtLength(path.getTotalLength() * ratio)
          return { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f }
        }, ratio)
        expectNear(lit, await lineAt('e-1', ratio), 1, 'the lit line stays on the line')
      }
      await page.keyboard.press('Escape')
      await page.mouse.up()
    })

    await test.step('the lit line is not drawn over the text', async () => {
      await showBoard(board)
      await hold('n-s', await under(0))
      await expect(light).toHaveCount(1)
      const mask = await light.locator('mask').getAttribute('id')
      await expect(light).toHaveAttribute('mask', `url(#${mask})`)
      const cut = light.locator('mask rect[fill="black"]')
      // The mask is in the overlay's own pixels.
      const body = await light.evaluate((el) => {
        const { x, y } = (el as SVGGElement).ownerSVGElement!.getBoundingClientRect()
        return { x, y }
      })
      // The pill's own rectangle; its border is outside it.
      const pill = await pane()
        .locator('g.x6-edge[data-cell-id="e-1"] [data-canvas-pill]')
        .evaluate((el) => {
          const { x, y, width, height } = el.getBoundingClientRect()
          return { x, y, width, height }
        })
      for (const [name, want] of [
        ['x', pill.x - body.x],
        ['y', pill.y - body.y],
        ['width', pill.width],
        ['height', pill.height]
      ] as const) {
        expect(Math.abs(Number(await cut.getAttribute(name)) - want), name).toBeLessThan(1)
      }
      await page.keyboard.press('Escape')
      await page.mouse.up()
    })

    await test.step('a loop can be lit', async () => {
      const loop: SavedEdge = { id: 'e-1', source: 'n-a', target: 'n-a', origin: 'agent' }
      await showBoard(shapeBoard([...ends, node('n-s', 'box', 200, 200, 80, 40)], [loop]))
      await hold('n-s', await lineAt('e-1', 0.5))
      await expect(light).toHaveAttribute('data-edge', 'e-1')
      await page.mouse.up()
      const { edges } = await boardNow()
      expect(edges.map((e) => [e.source, e.target])).toEqual([
        ['n-a', 'n-s'],
        ['n-s', 'n-a']
      ])
    })

    await test.step("an arrow that ends in the shape's own frame can be lit", async () => {
      const frame = {
        id: 'n-f',
        shape: 'frame',
        x: -40,
        y: -60,
        width: 680,
        height: 260,
        label: 'Phase',
        origin: 'agent',
        props: { around: ['n-b', 'n-s'] }
      }
      const fromFrame: SavedEdge = { id: 'e-1', source: 'n-f', target: 'n-b', origin: 'agent' }
      await showBoard(
        shapeBoard([frame, ends[1], node('n-s', 'box', 200, 120, 80, 40)], [fromFrame])
      )
      await hold('n-s', await lineAt('e-1', 0.5))
      await expect(light).toHaveAttribute('data-edge', 'e-1')
      await page.mouse.up()
      await expect(pane().locator('g.x6-edge')).toHaveCount(2)
    })

    await test.step('a drag with the middle button lights nothing and ends on release', async () => {
      await showBoard(board)
      const before = await boardNow()
      const from = centre(await nodeBox('n-s'))
      await page.mouse.move(from.x, from.y)
      await page.mouse.down({ button: 'middle' })
      await page.mouse.move(...xy(await under(0)), { steps: 8 })
      await expect(light).toHaveCount(0)
      await page.mouse.up({ button: 'middle' })
      await settled()
      const released = await nodeBox('n-s')
      // Nothing is held: the shape stays where it was let go while the pointer goes on.
      await page.mouse.move(released.x + 200, released.y + 150, { steps: 6 })
      await settled()
      expect(await nodeBox('n-s'), 'the shape stays').toEqual(released)
      await noStep(before, 'middle button')
    })
  })

  test('slides the text along a big S curve as the pointer goes', async () => {
    const curve: SavedEdge = {
      id: 'e-1',
      source: 'n-a',
      target: 'n-b',
      label: 'sends',
      origin: 'agent',
      props: { style: { line: 'curve' } }
    }
    await showBoard(
      shapeBoard(
        [node('n-a', 'box', 0, 0, 120, 60), node('n-b', 'box', 520, 460, 120, 60)],
        [curve]
      )
    )
    const pill = pane().locator('g.x6-edge[data-cell-id="e-1"] [data-canvas-pill]')
    for (const share of [0.12, 0.25, 0.75]) {
      const to = await lineAt('e-1', share)
      await page.mouse.move(...xy(centre(await boxOf(pill))))
      await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 12 })
      await page.mouse.up()
      await settled()
      expectNear(centre(await boxOf(pill)), to, 2.5, `at ${share}`)
    }
  })

  // Last of this group: the pane is gone when it ends.
  test('selects what is connected', async () => {
    const frame = {
      id: 'n-f',
      shape: 'frame',
      x: 620,
      y: 200,
      width: 220,
      height: 140,
      label: 'Phase',
      origin: 'agent',
      props: { around: ['n-in'] }
    }
    const edge = (
      id: string,
      source: string,
      target: string,
      props?: Record<string, unknown>
    ): SavedEdge => ({ id, source, target, origin: 'agent', ...(props ? { props } : {}) })
    const shaped = (line: string, path: Record<string, unknown>): Record<string, unknown> => ({
      style: { line },
      path
    })
    // `n-a → n-b ← n-c` and `n-b → n-d`, so the walk has to follow arrows both ways. `n-d`
    // reaches the frame, and the frame reaches `n-g`; `n-in` only stands inside the frame.
    // `n-x → n-y` is a flow of its own.
    const board = shapeBoard(
      [
        frame,
        node('n-a', 'box', 0, 0, 140, 60),
        node('n-b', 'box', 320, 0, 140, 60),
        node('n-c', 'box', 640, 0, 140, 60),
        node('n-d', 'box', 320, 220, 140, 60),
        node('n-in', 'box', 660, 240, 140, 60),
        node('n-g', 'box', 960, 240, 140, 60),
        node('n-x', 'box', 0, 420, 140, 60),
        node('n-y', 'box', 320, 420, 140, 60)
      ],
      [
        edge('e-1', 'n-a', 'n-b', shaped('straight', { bends: [{ x: 230, y: -60 }] })),
        edge('e-2', 'n-c', 'n-b', shaped('elbow', { runs: [{ axis: 'h', at: -90, moved: true }] })),
        edge('e-3', 'n-b', 'n-d'),
        edge('e-4', 'n-d', 'n-f'),
        edge('e-5', 'n-f', 'n-g'),
        edge('e-x', 'n-x', 'n-y', shaped('curve', { bends: [{ x: 230, y: 520 }] }))
      ]
    )
    const FLOW = ['e-1', 'e-2', 'e-3', 'e-4', 'n-a', 'n-b', 'n-c', 'n-d']
    const button = pane().getByTestId('canvas-action-select-connected')
    const view = (): Promise<string | null> =>
      pane().locator('.x6-graph-svg-viewport').getAttribute('transform')
    const clickShape = async (id: string): Promise<void> => {
      await focusPane()
      await page.keyboard.press('Escape')
      await page.mouse.click(...xy(centre(await nodeBox(id))))
      await expect.poll(selectedIds).toEqual([id])
    }
    const clickArrow = async (id: string): Promise<void> => {
      await focusPane()
      await page.keyboard.press('Escape')
      await clickLine(id)
      await expect.poll(selectedIds).toEqual([id])
    }

    await showBoard(board)
    const untouched = await boardNow()

    await test.step('from a shape: both ways, and no further than a frame', async () => {
      await clickShape('n-a')
      await expect(button).toHaveAttribute('title', 'Select connected')
      await expect(button).toHaveAttribute('aria-label', 'Select connected')
      await expect(button).toBeEnabled()
      const shown = await view()
      await button.click()
      await expect.poll(selectedIds).toEqual(FLOW)
      await expect(button, 'several are selected').toHaveCount(0)
      expect(await view(), 'the view does not move').toBe(shown)
    })

    await test.step('from an arrow, by the keyboard: the same flow', async () => {
      await clickArrow('e-2')
      await button.focus()
      await page.keyboard.press('Enter')
      await expect.poll(selectedIds).toEqual(FLOW)
      // Its far end is the frame: the walk has its near end alone to start from.
      await clickArrow('e-4')
      await button.click()
      await expect.poll(selectedIds).toEqual(FLOW)
    })

    await test.step('from the other side of the frame, and in a flow of its own', async () => {
      await clickShape('n-g')
      await button.click()
      await expect.poll(selectedIds).toEqual(['e-5', 'n-g'])
      await clickArrow('e-5')
      await button.click()
      await expect.poll(selectedIds).toEqual(['e-5', 'n-g'])
      await clickShape('n-x')
      await button.click()
      await expect.poll(selectedIds).toEqual(['e-x', 'n-x', 'n-y'])
    })

    await test.step('selecting is not a change', async () => {
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
      await focusPane()
      await page.keyboard.press('Control+z')
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
      expect(await boardNow()).toEqual(untouched)
    })

    await test.step('a shape with no arrows: disabled, says why, nothing moves', async () => {
      await clickShape('n-a')
      const connected = await boxOf(button)
      const panel = await boxOf(pane().getByTestId('canvas-properties'))
      await clickShape('n-in')
      await expect(button).toBeDisabled()
      await expect(button).toHaveAttribute('title', 'This shape has no arrows')
      await expect(button).toHaveAttribute('aria-label', 'Select connected')
      expect(await boxOf(button), 'the button stays put').toEqual(connected)
      expect(await boxOf(pane().getByTestId('canvas-properties')), 'so does the panel').toEqual(
        panel
      )
      await page.mouse.move(...xy(centre(connected)))
      await expect(page.getByTestId('app-tooltip')).toHaveText('This shape has no arrows')
      await page.mouse.click(...xy(centre(connected)))
      expect(await selectedIds()).toEqual(['n-in'])
    })

    await test.step('no button for a frame, or for two shapes', async () => {
      await focusPane()
      await page.keyboard.press('Escape')
      const outline = await nodeBox('n-f')
      await page.mouse.click(outline.x + outline.width / 2, outline.y + outline.height - 1)
      await expect.poll(selectedIds).toEqual(['n-f'])
      await expect(button).toHaveCount(0)
      await clickShape('n-a')
      await page.keyboard.down('Shift')
      await page.mouse.click(...xy(centre(await nodeBox('n-b'))))
      await page.keyboard.up('Shift')
      await expect.poll(selectedIds).toEqual(['n-a', 'n-b'])
      await expect(button).toHaveCount(0)
    })

    await test.step('moving the selection moves its hand-made paths, in one step', async () => {
      await showBoard(board)
      const before = await boardNow()
      await clickShape('n-a')
      await button.click()
      await expect.poll(selectedIds).toEqual(FLOW)
      // A shape in the middle: over the leftmost ones sits the panel.
      const from = centre(await nodeBox('n-d'))
      await drag(from, { x: from.x + 90, y: from.y + 70 })
      await settled()

      const after = await boardNow()
      const at = (doc: SavedDoc, id: string): Point =>
        doc.nodes.find((n) => n.id === id) as unknown as Point
      const moved = (id: string): Point => ({
        x: at(after, id).x - at(before, id).x,
        y: at(after, id).y - at(before, id).y
      })
      const by = moved('n-a')
      expect(Math.hypot(by.x, by.y), 'it moved').toBeGreaterThan(40)
      for (const id of ['n-b', 'n-c', 'n-d']) expect(moved(id), id).toEqual(by)
      for (const id of ['n-f', 'n-in', 'n-g', 'n-x', 'n-y']) {
        expect(moved(id), id).toEqual({ x: 0, y: 0 })
      }
      const path = (doc: SavedDoc, id: string): unknown =>
        doc.edges.find((e) => e.id === id)?.props?.path
      expect(path(after, 'e-1'), 'the bend moved').toEqual({
        bends: [{ x: 230 + by.x, y: -60 + by.y }]
      })
      expect(path(after, 'e-2'), 'the run moved').toEqual({
        runs: [{ axis: 'h', at: -90 + by.y, moved: true }]
      })
      expect(path(after, 'e-x'), 'the other flow is left alone').toEqual(path(before, 'e-x'))
      await expectOneStep(before)
    })
  })

  test('shows a selection in the look of the app', async () => {
    const board = shapeBoard(
      [
        node('n-a', 'box', 0, 0, 140, 60),
        node('n-b', 'box', 320, 0, 140, 60),
        node('n-c', 'box', 320, 190, 140, 60)
      ],
      [
        { id: 'e-1', source: 'n-a', target: 'n-b', origin: 'agent' },
        { id: 'e-2', source: 'n-a', target: 'n-c', origin: 'agent' }
      ]
    )
    const EVERYTHING = ['e-1', 'e-2', 'n-a', 'n-b', 'n-c']
    const CLEAR = 'rgba(0, 0, 0, 0)'
    /** A colour token as the browser computes it. */
    const token = (name: string): Promise<string> =>
      page.evaluate((name) => {
        const probe = document.body.appendChild(document.createElement('div'))
        probe.style.color = `var(${name})`
        const colour = getComputedStyle(probe).color
        probe.remove()
        return colour
      }, name)
    const look = (target: Locator): Promise<Record<string, string>> =>
      target.evaluate((el) => {
        const s = getComputedStyle(el)
        return {
          border: `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}`,
          sides: s.borderWidth,
          shadow: s.boxShadow,
          fill: s.backgroundColor,
          opacity: s.opacity
        }
      })
    const edge = (id: string): Locator => pane().locator(`g.x6-edge[data-cell-id="${id}"]`)
    const paths = (
      id: string
    ): Promise<{ stroke: string; width: string; effect: string; pointer: string; d: string }[]> =>
      edge(id)
        .locator('path')
        .evaluateAll((all) =>
          all.map((p) => {
            const s = getComputedStyle(p)
            return {
              stroke: s.stroke,
              width: s.strokeWidth,
              effect: s.vectorEffect,
              pointer: s.pointerEvents,
              d: p.getAttribute('d') ?? ''
            }
          })
        )
    /** The band, and the two paths an arrow had: the one that takes the pointer and the line. */
    const banded = async (id: string): Promise<boolean> => (await paths(id))[0].stroke !== 'none'
    const boxFor = (id: string): Locator =>
      pane().locator(`.x6-widget-selection-box[data-cell-id="${id}"]`)
    const frameAround = pane().locator('.x6-widget-selection-inner')
    const expectOut = async (outer: Locator, inner: Box, by: number): Promise<void> => {
      const o = await boxOf(outer)
      for (const [side, gap] of [
        ['left', inner.x - o.x],
        ['top', inner.y - o.y],
        ['right', o.x + o.width - inner.x - inner.width],
        ['bottom', o.y + o.height - inner.y - inner.height]
      ] as const) {
        expect(Math.abs(gap - by), `${side}: ${gap}px out, not ${by}`).toBeLessThan(1.5)
      }
    }
    const selectAll = async (): Promise<void> => {
      await focusPane()
      await page.keyboard.press('Control+a')
      await expect.poll(selectedIds).toEqual(EVERYTHING)
    }

    await showBoard(board)
    const untouched = await boardNow()
    const picture = await pictureOf('session')

    for (const theme of ['default-dark', 'light']) {
      await useTheme(theme)
      await showBoard(board)
      const accent = await token('--color-accent')
      const line = await token('--color-accent-line')
      const plain = await paths('e-1')
      expect(plain, 'the band, the pointer path and the line').toHaveLength(3)

      for (const zoom of [0.5, 1, 1.5] as const) {
        await test.step(`several, ${theme} at ${zoom}`, async () => {
          await focusPane()
          await page.keyboard.press('Escape')
          await setZoom(zoom)
          await selectAll()
          for (const id of ['n-a', 'n-b', 'n-c']) {
            expect(await look(boxFor(id)), id).toMatchObject({
              border: `1px solid ${accent}`,
              sides: '1px',
              shadow: 'none',
              fill: CLEAR
            })
            await expectOut(boxFor(id), await nodeBox(id), 4)
          }
          expect(await look(frameAround)).toMatchObject({
            border: `1px dashed ${line}`,
            sides: '1px',
            shadow: 'none',
            fill: CLEAR
          })
          const boxes = await Promise.all(['n-a', 'n-b', 'n-c'].map(nodeBox))
          const left = Math.min(...boxes.map((b) => b.x))
          const top = Math.min(...boxes.map((b) => b.y))
          const right = Math.max(...boxes.map((b) => b.x + b.width))
          const bottom = Math.max(...boxes.map((b) => b.y + b.height))
          await expectOut(
            frameAround,
            { x: left, y: top, width: right - left, height: bottom - top },
            8
          )
          for (const id of ['e-1', 'e-2']) {
            const [band, pointer, drawn] = await paths(id)
            expect(band, id).toMatchObject({
              stroke: line,
              width: '6px',
              effect: 'non-scaling-stroke',
              pointer: 'none'
            })
            expect(band.d, 'it runs where the line runs').toBe(drawn.d)
            expect(pointer.width, 'the pointer area is as it was').toBe('16px')
            expect(drawn.stroke, 'the arrow keeps its colour').toBe(plain[2].stroke)
            expect(drawn.width).toBe(plain[2].width)
          }
        })
      }

      await test.step(`one arrow alone has no band, ${theme}`, async () => {
        await focusPane()
        await page.keyboard.press('Escape')
        await setZoom(1)
        expect(await banded('e-1'), 'nothing selected').toBe(false)
        await clickLine('e-1')
        await expect.poll(selectedIds).toEqual(['e-1'])
        expect(await banded('e-1')).toBe(false)
        const second = await pointOnLine('e-2')
        await page.keyboard.down('Shift')
        await page.mouse.click(second.x, second.y)
        await expect.poll(selectedIds).toEqual(['e-1', 'e-2'])
        expect(await banded('e-1'), 'two arrows').toBe(true)
        expect(await banded('e-2')).toBe(true)
        await page.mouse.click(second.x, second.y)
        await page.keyboard.up('Shift')
        await expect.poll(selectedIds).toEqual(['e-1'])
        expect(await banded('e-1'), 'alone again').toBe(false)
        expect(await banded('e-2'), 'no longer selected').toBe(false)
      })

      await test.step(`the box being dragged and the handles, ${theme}`, async () => {
        await focusPane()
        await page.keyboard.press('Escape')
        const a = await nodeBox('n-a')
        const c = await nodeBox('n-c')
        await page.mouse.move(a.x - 30, a.y - 30)
        await page.mouse.down()
        await page.mouse.move(c.x + c.width + 30, c.y + c.height + 30, { steps: 6 })
        expect(await look(pane().locator('.x6-widget-selection-rubberband'))).toMatchObject({
          border: `1px solid ${line}`,
          shadow: 'none',
          fill: await token('--color-accent-soft'),
          opacity: '1'
        })
        await page.mouse.up()
        // The box takes shapes; it never took arrows.
        await expect.poll(selectedIds).toEqual(['n-a', 'n-b', 'n-c'])

        await focusPane()
        await page.keyboard.press('Escape')
        await page.mouse.click(...xy(centre(await nodeBox('n-a'))))
        await expect.poll(selectedIds).toEqual(['n-a'])
        expect((await look(pane().locator('.x6-widget-transform'))).border).toContain(CLEAR)
        expect((await look(boxFor('n-a'))).border).toBe(`1px solid ${accent}`)
        const handle = pane().locator('.x6-widget-transform-resize[data-position="bottom-right"]')
        expect(await look(handle)).toMatchObject({
          border: `1px solid ${accent}`,
          shadow: 'none',
          fill: await token('--color-bg')
        })
        const dot = await boxOf(handle)
        expect([dot.width, dot.height], 'the handle keeps its size').toEqual([10, 10])
      })
    }

    await test.step('arrows that are made selected have the band too', async () => {
      await selectAll()
      await page.keyboard.press('Control+c')
      await page.keyboard.press('Control+v')
      await expect.poll(async () => (await selectedIds()).length).toBe(5)
      const pasted = (await selectedIds()).filter((id) => !EVERYTHING.includes(id))
      expect(pasted, 'the copies are what is selected').toHaveLength(5)
      await expect(pane().locator('g.x6-edge'), 'the copies are drawn').toHaveCount(4)
      const arrows: string[] = []
      for (const id of pasted) if (await edge(id).count()) arrows.push(id)
      expect(arrows).toHaveLength(2)
      for (const id of arrows) await expect.poll(() => banded(id)).toBe(true)
      expect(await banded('e-1'), 'the originals are not selected').toBe(false)
      await page.keyboard.press('Control+z')
      expect(await boardNow(), 'the paste is undone').toEqual(untouched)

      await selectAll()
      await useTheme('light')
      await expect
        .poll(async () => (await paths('e-1'))[0].stroke, { message: 'after a redraw' })
        .toBe(await token('--color-accent-line'))
      await useTheme('default-dark')
    })

    await test.step('the look is not part of the board', async () => {
      await selectAll()
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
      const line = await token('--color-accent-line')
      const svg = await pictureOf('svg')
      expect(svg, 'the export has no band').not.toContain(line)
      expect(svg).not.toContain('canvas-select-band')
      await page.keyboard.press('Control+z')
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
      expect(await boardNow()).toEqual(untouched)
    })
    await useTheme('default-dark')
    await showBoard(board)
    await selectAll()
    expect(await pictureOf('session'), 'nor does the picture a session gets').toBe(picture)
  })

  test('keeps a held resize handle in the accent, hovered or not', async () => {
    await showBoard(shapeBoard([node('n-a', 'box', 0, 0, 140, 60)], []))
    await page.mouse.click(...xy(centre(await nodeBox('n-a'))))
    await expect.poll(selectedIds).toEqual(['n-a'])
    const handle = pane().locator('.x6-widget-transform-resize[data-position="bottom-right"]')
    const accent = await rgb(await token('--color-accent'))
    const hover = await rgb(await token('--color-surface-2'))

    const at = centre(await boxOf(handle))
    await page.mouse.move(...xy(at))
    await expect(handle, 'under the pointer, not held').toHaveCSS('background-color', hover)

    await page.mouse.down()
    await expect(handle, 'held').toHaveCSS('background-color', accent)
    await page.mouse.move(at.x + 60, at.y + 40, { steps: 6 })
    // The size snaps to the grid, so the handle can sit a few pixels off the pointer.
    await page.mouse.move(...xy(centre(await boxOf(handle))))
    expect(await handle.evaluate((el) => el.matches(':hover')), 'still under the pointer').toBe(
      true
    )
    await expect(handle, 'held and under the pointer').toHaveCSS('background-color', accent)

    // Far past the smallest size the shape can take, the handle stays and the pointer leaves it.
    await page.mouse.move(at.x - 400, at.y - 300, { steps: 6 })
    // Past the other corner the library hands the hold to another handle.
    const held = pane().locator('.x6-widget-transform-active-handle')
    expect(await held.evaluate((el) => el.matches(':hover')), 'left behind').toBe(false)
    await expect(held, 'held, the pointer elsewhere').toHaveCSS('background-color', accent)
    await page.mouse.up()
  })

  test('takes a step out', async () => {
    const other: SavedEdge = { id: 'e-0', source: 'n-c', target: 'n-d', origin: 'agent' }
    const into: SavedEdge = {
      id: 'e-1',
      source: 'n-a',
      target: 'n-s',
      label: 'sends',
      origin: 'agent',
      router: 'manhattan',
      props: {
        style: { tone: 'green', motion: 'flow', startHead: 'circle' },
        path: { labelAt: 0.25, bends: [{ x: 180, y: 90 }] }
      }
    }
    const out: SavedEdge = {
      id: 'e-2',
      source: 'n-s',
      target: 'n-b',
      label: 'gets',
      origin: 'agent',
      props: { style: { tone: 'red', stroke: 'dashed', endHead: 'diamond' } }
    }
    const last: SavedEdge = { id: 'e-3', source: 'n-d', target: 'n-b', origin: 'agent' }
    const joined: SavedEdge = {
      id: 'e-1',
      source: 'n-a',
      target: 'n-b',
      label: 'sends',
      origin: 'agent',
      props: { style: { tone: 'green', motion: 'flow', startHead: 'circle', endHead: 'diamond' } }
    }
    const shapes = [
      node('n-a', 'box', 0, 0, 120, 60),
      node('n-s', 'box', 240, 0, 120, 60),
      node('n-b', 'box', 480, 0, 120, 60),
      node('n-c', 'box', 0, 200, 120, 60),
      node('n-d', 'box', 480, 200, 120, 60)
    ]
    const flow = shapeBoard(shapes, [other, into, out, last])
    const edges = pane().locator('g.x6-edge')
    const nodes = pane().locator('g.x6-node')

    /** Click inside the shape `id`, clear of its name and of its lines. */
    const pick = async (id: string, more = false): Promise<void> => {
      const box = await nodeBox(id)
      if (more) await page.keyboard.down('Shift')
      await page.mouse.click(box.x + 14, box.y + 14)
      if (more) await page.keyboard.up('Shift')
      await expect.poll(selectedIds).toContain(id)
    }
    /** Save, and read the file's own text but for the stamp a Save leaves. */
    const asWritten = async (): Promise<string> => {
      await expect(pane().getByTestId('diagram-dirty-dot')).toBeVisible()
      await saveIfDirty()
      return readFileSync(boardPath, 'utf8').replace(/"updatedAt":\s*"[^"]*"/, '')
    }

    for (const key of ['Delete', 'Backspace']) {
      await test.step(`${key} joins the neighbours, in one undo step`, async () => {
        await showBoard(flow)
        // A move taken back, so that the file compared below is one the pane wrote.
        const c = centre(await nodeBox('n-c'))
        await drag(c, { x: c.x + 40, y: c.y + 40 })
        await page.keyboard.press('Control+z')
        const before = await asWritten()

        await pick('n-s')
        await page.keyboard.press(key)
        await expect(nodes).toHaveCount(4)
        await expect(edges).toHaveCount(3)
        await expect.poll(selectedIds, { message: 'nothing is selected' }).toEqual([])
        await expect(pane().locator('g.x6-edge').getByText('gets')).toHaveCount(0)
        await expect(pane().locator('g.x6-edge[data-cell-id="e-1"]')).toContainText('sends')

        await page.keyboard.press('Control+z')
        await expect(nodes).toHaveCount(5)
        await expect(edges).toHaveCount(4)
        expect(await asWritten(), 'one undo gives the file back').toBe(before)

        await page.keyboard.press('Control+Shift+z')
        await expect(edges).toHaveCount(3)
        const after = await boardNow()
        expect(after.edges).toEqual([other, joined, last])
        expect(after.nodes.map((n) => n.id)).toEqual(['n-a', 'n-b', 'n-c', 'n-d'])
      })
    }

    const back: SavedEdge = { id: 'e-4', source: 'n-b', target: 'n-a', origin: 'agent' }
    await test.step('joins although the neighbours are joined the other way', async () => {
      await showBoard(shapeBoard(shapes, [other, into, out, last, back]))
      await pick('n-s')
      await page.keyboard.press('Delete')
      await expect(edges).toHaveCount(4)
      expect((await boardNow()).edges).toEqual([other, joined, last, back])
    })

    /** What `act` leaves on `board`: the arrows it keeps are kept as they were. */
    const asToday = async (
      what: string,
      board: typeof BOARD,
      act: () => Promise<void>,
      kept: SavedEdge[]
    ): Promise<void> => {
      await test.step(`deletes as today: ${what}`, async () => {
        await showBoard(board)
        await act()
        await expect(edges).toHaveCount(kept.length)
        expect((await boardNow()).edges).toEqual(kept)
      })
    }
    const key = (name: string, id: string) => async (): Promise<void> => {
      await pick(id)
      await page.keyboard.press(name)
    }

    const second: SavedEdge = { id: 'e-4', source: 'n-c', target: 'n-s', origin: 'agent' }
    await asToday(
      'two arrows in',
      shapeBoard(shapes, [other, into, out, second]),
      key('Delete', 'n-s'),
      [other]
    )
    await asToday(
      'two shapes selected',
      flow,
      async () => {
        await pick('n-s')
        await pick('n-c', true)
        await page.keyboard.press('Delete')
      },
      [last]
    )
    await asToday(
      'the shape and one of its arrows selected',
      flow,
      async () => {
        await pick('n-s')
        const on = await pointOnLine('e-1')
        await page.keyboard.down('Shift')
        await page.mouse.click(on.x, on.y)
        await page.keyboard.up('Shift')
        await expect.poll(selectedIds).toEqual(['e-1', 'n-s'])
        await page.keyboard.press('Delete')
      },
      [other, last]
    )
    const direct: SavedEdge = { id: 'e-4', source: 'n-a', target: 'n-b', origin: 'agent' }
    await asToday(
      'the neighbours already joined',
      shapeBoard(shapes, [other, into, out, last, direct]),
      key('Delete', 'n-s'),
      [other, last, direct]
    )
    await asToday(
      'a loop on the shape',
      shapeBoard(shapes, [other, { id: 'e-4', source: 'n-s', target: 'n-s', origin: 'agent' }]),
      key('Delete', 'n-s'),
      [other]
    )
    await asToday(
      'the Eraser',
      flow,
      async () => {
        await page.keyboard.press('e')
        const box = await nodeBox('n-s')
        await page.mouse.click(box.x + 14, box.y + 14)
        await page.keyboard.press('v')
      },
      [other, last]
    )
    await asToday('a cut', flow, key('Control+x', 'n-s'), [other, last])

    const frame = {
      id: 'n-f',
      shape: 'frame',
      x: 200,
      y: -60,
      width: 200,
      height: 180,
      label: 'Phase',
      origin: 'agent',
      props: { around: [] }
    }
    await asToday(
      'a frame with one arrow in and one out',
      shapeBoard(
        [frame, shapes[0], shapes[2]],
        [
          { id: 'e-1', source: 'n-a', target: 'n-f', origin: 'agent' },
          { id: 'e-2', source: 'n-f', target: 'n-b', origin: 'agent' }
        ]
      ),
      async () => {
        const box = await nodeBox('n-f')
        await page.mouse.click(box.x + box.width / 2, box.y + box.height - 1)
        await expect.poll(selectedIds).toEqual(['n-f'])
        await page.keyboard.press('Delete')
        await expect(nodes).toHaveCount(2)
      },
      []
    )
  })

  test('finds the right path of an arrow among its three', async () => {
    const board = shapeBoard(
      [
        node('n-a', 'box', 0, 0, 140, 60),
        node('n-b', 'box', 320, 0, 140, 60),
        node('n-c', 'box', 320, 190, 140, 60),
        node('n-d', 'box', 0, 190, 140, 60)
      ],
      [
        { id: 'e-1', source: 'n-a', target: 'n-b', label: 'yes', origin: 'agent' },
        {
          id: 'e-2',
          source: 'n-a',
          target: 'n-c',
          origin: 'agent',
          props: { style: { motion: 'flow' } }
        },
        {
          id: 'e-3',
          source: 'n-d',
          target: 'n-c',
          origin: 'agent',
          props: { style: { stroke: 'dashed', tone: 'red' } }
        }
      ]
    )
    await showBoard(board)
    const ids = ['e-1', 'e-2', 'e-3']
    await focusPane()
    await page.keyboard.press('Control+a')
    await expect.poll(async () => (await selectedIds()).length).toBe(7)
    const lines = await Promise.all(ids.map(linePathD))

    await test.step('the moving line is the line', async () => {
      const animated = await pane()
        .locator('g.x6-edge[data-cell-id="e-2"] path')
        .evaluateAll((all) => all.map((p) => getComputedStyle(p).animationName))
      expect(animated).toEqual(['none', 'none', 'canvas-flow'])
    })

    await test.step('the exported SVG has the line of each arrow, once', async () => {
      const inSvg = await page.evaluate(
        ([svg, lines]) => {
          const host = document.body.appendChild(document.createElement('div'))
          host.innerHTML = svg as string
          const all = [...host.querySelectorAll('path')].filter((p) => !p.closest('marker, defs'))
          const result = {
            perArrow: (lines as string[]).map(
              (d) => all.filter((p) => p.getAttribute('d') === d).length
            ),
            unpainted: all.filter((p) => {
              const s = getComputedStyle(p)
              return s.stroke === 'none' && s.fill === 'none'
            }).length,
            moving: all
              .filter((p) => p.classList.contains('harnu-flow'))
              .map((p) => p.getAttribute('d'))
          }
          host.remove()
          return result
        },
        [await pictureOf('svg'), lines] as const
      )
      expect(inSvg).toEqual({ perArrow: [1, 1, 1], unpainted: 0, moving: [lines[1]] })
    })

    await test.step('the pictures measure the line', async () => {
      await page.evaluate(() => {
        const proto = SVGGeometryElement.prototype
        const real = proto.getTotalLength
        const seen: string[] = []
        Object.assign(window, { __measured: seen, __real: real })
        proto.getTotalLength = function (this: SVGGeometryElement): number {
          if (this.closest('.x6-edge')) {
            const band = this.classList.contains('canvas-select-band')
            const wide = this.getAttribute('stroke') === 'transparent'
            seen.push(band ? 'band' : wide ? 'wide' : 'line')
          }
          return real.call(this)
        }
      })
      await pictureOf('session')
      const measured = await page.evaluate(() => {
        const w = window as unknown as { __measured: string[]; __real: () => number }
        SVGGeometryElement.prototype.getTotalLength = w.__real
        return w.__measured
      })
      expect([...new Set(measured)]).toEqual(['line'])
    })
  })

  test('closes a pane in the middle of a drag and leaves nothing behind', async () => {
    const errors: string[] = []
    const heard = (e: Error): void => void errors.push(e.message)
    page.on('pageerror', heard)
    const arrow: SavedEdge = { id: 'e-1', source: 'n-a', target: 'n-b', origin: 'agent' }
    await showBoard(
      shapeBoard(
        [
          node('n-a', 'box', 0, 0, 120, 60),
          node('n-b', 'box', 480, 0, 120, 60),
          node('n-s', 'box', 200, 200, 80, 40)
        ],
        [arrow]
      )
    )
    const before = await boardNow()
    const light = page.locator('[data-testid="canvas-lit-arrow"]')
    await page.mouse.move(...xy(centre(await nodeBox('n-s'))))
    await page.mouse.down()
    await page.mouse.move(...xy(await lineAt('e-1', 0.5)), { steps: 8 })
    await expect(light).toHaveCount(1)
    await page
      .locator('[data-tab][data-tab-kind="canvas"] [data-tab-close]')
      .evaluate((el) => (el as HTMLElement).click())
    // The drag has moved the shape, so the pane asks. The toast is hidden on these runs.
    await page
      .locator('[role="region"][aria-live="polite"] button', { hasText: 'Discard' })
      .evaluate((el) => (el as HTMLElement).click())
    await expect(pane()).toHaveCount(0)
    await page.mouse.move(400, 300, { steps: 4 })
    await page.mouse.up()
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await page.keyboard.press('Escape')
    await expect(light).toHaveCount(0)
    // Nothing of the drag reached the file.
    expect(readBoard().edges).toEqual(before.edges)
    expect(errors).toEqual([])
    page.off('pageerror', heard)
  })
})

// ── The S-3 boards ────────────────────────────────────────────────────────────

const E3: SavedEdge = { id: 'e-3', source: 'n-b', target: 'n-d', origin: 'agent' }
const E4: SavedEdge = { id: 'e-4', source: 'n-a', target: 'n-b', origin: 'agent' }
const E5: SavedEdge = { id: 'e-5', source: 'n-c', target: 'n-d', origin: 'agent' }
/** The opposite of `e-1`. */
const E_BACK: SavedEdge = { id: 'e-back', source: 'n-b', target: 'n-a', origin: 'agent' }

/** The first board and a bare line Harnu routes itself. */
const WRITE_BOARD = { ...BOARD, edges: [E1, E2, E3] }
/** The first board with a stored place on `e-1`. */
const PLACED_BOARD = {
  ...BOARD,
  edges: [{ ...E1, props: { ...E1.props, path: { labelAt: 0.3 } } }, E2]
}
/** Two bare lines crossing in their middles, so the router puts a text of one elsewhere. */
const CROSSED_BOARD = {
  ...BOARD,
  nodes: [
    { ...BOARD.nodes[0], width: 560, height: 420 },
    node('n-a', 'box', 0, 0, 140, 60),
    node('n-b', 'box', 320, 220, 140, 60),
    node('n-c', 'box', 0, 220, 140, 60),
    node('n-d', 'box', 320, 0, 140, 60)
  ],
  edges: [E4, E5]
}

// ── S-4 · Heads at both ends ──────────────────────────────────────────────

const HEADS = ['none', 'arrow', 'triangle', 'circle', 'diamond', 'bar'] as const
type Head = (typeof HEADS)[number]

/** One arrow per head, the same head at both ends, and each arrow in a tone of its own. */
const HEAD_ROWS = [
  { head: 'none', tone: 'green', token: '--color-green' },
  { head: 'arrow', tone: 'amber', token: '--color-warning' },
  { head: 'triangle', tone: 'red', token: '--color-red' },
  { head: 'circle', tone: 'blue', token: '--color-blue' },
  { head: 'diamond', tone: 'purple', token: '--color-purple' },
  { head: 'bar', tone: 'muted', token: '--color-text-3' },
  // An arrow with neither key, as every board before this one.
  { head: null, tone: 'default', token: '--color-accent' }
] as const

const headBoard = (): typeof BOARD => ({
  ...BOARD,
  nodes: HEAD_ROWS.flatMap((_, i) => [
    node(`n-l${i}`, 'box', 0, i * 130, 80, 40),
    node(`n-r${i}`, 'box', 260, i * 130, 80, 40)
  ]),
  edges: HEAD_ROWS.map((row, i) => ({
    id: `e-h${i}`,
    source: `n-l${i}`,
    target: `n-r${i}`,
    origin: 'agent',
    props: {
      style: {
        tone: row.tone,
        ...(row.head === null ? {} : { startHead: row.head, endHead: row.head })
      }
    }
  }))
})

/** What a marker draws, as far as a person can tell two heads apart. */
interface DrawnHead {
  shape: 'path' | 'circle'
  along: number
  across: number
  /** Where its nearest point to the end of the line is. */
  from: number
  /** Where its marker puts that end of the line, along the head's own axis. */
  refX: number
  fill: string
  stroke: string
  strokeWidth: string
}
interface DrawnArrow {
  colour: string
  start: DrawnHead | null
  end: DrawnHead | null
}

/** Every arrow line under `selector`, by colour, with the heads its markers draw. */
const drawnArrows = (selector: string): Promise<DrawnArrow[]> =>
  page.evaluate((selector) => {
    const root = document.querySelector(selector)!
    const headOf = (line: Element, attribute: string): DrawnHead | null => {
      const id = line.getAttribute(attribute)?.match(/url\(#(.+?)\)/)?.[1]
      if (!id) return null
      const child = root.querySelector(`marker[id="${id}"] > *`)!
      const refX = Number(child.parentElement!.getAttribute('refX'))
      const css = getComputedStyle(child)
      const look = { fill: css.fill, stroke: css.stroke, strokeWidth: css.strokeWidth, refX }
      if (child.localName === 'circle') {
        const r = Number(child.getAttribute('r'))
        const from = Number(child.getAttribute('cx')) - r
        return { shape: 'circle', along: 2 * r, across: 2 * r, from, ...look }
      }
      const numbers = child
        .getAttribute('d')!
        .match(/-?\d+(\.\d+)?/g)!
        .map(Number)
      const xs = numbers.filter((_, i) => i % 2 === 0)
      const ys = numbers.filter((_, i) => i % 2 === 1)
      return {
        shape: 'path',
        along: Math.max(...xs) - Math.min(...xs),
        across: Math.max(...ys) - Math.min(...ys),
        from: Math.min(...xs),
        ...look
      }
    }
    return [...root.querySelectorAll('path')]
      .filter((p) => !p.closest('defs') && p.getAttribute('d'))
      .filter((p) => {
        const css = getComputedStyle(p)
        return css.fill === 'none' && css.stroke !== 'none' && !/^rgba\(.*, 0\)$/.test(css.stroke)
      })
      .map((p) => ({
        colour: getComputedStyle(p).stroke,
        start: headOf(p, 'marker-start'),
        end: headOf(p, 'marker-end')
      }))
  }, selector)

/** The head each name draws, in the arrow's colour `ink` on a board of colour `paper`. */
function expectedHead(head: Head, ink: string, paper: string): Partial<DrawnHead> | null {
  if (head === 'none') return null
  if (head === 'arrow') return { shape: 'path', along: 8, across: 6, fill: ink, stroke: ink }
  if (head === 'triangle') {
    return {
      shape: 'path',
      along: 10,
      across: 9,
      from: 0,
      fill: paper,
      stroke: ink,
      strokeWidth: '1.5px'
    }
  }
  if (head === 'circle') {
    return {
      shape: 'circle',
      along: 8,
      across: 8,
      from: 0,
      fill: paper,
      stroke: ink,
      strokeWidth: '1.5px'
    }
  }
  if (head === 'diamond') return { shape: 'path', along: 12, across: 9, from: 0, fill: ink }
  return { shape: 'path', along: 0, across: 14, from: 4, stroke: ink, strokeWidth: '2px' }
}

async function expectHeads(selector: string, what: string): Promise<void> {
  const paper = await rgb(await token('--color-bg'))
  const drawn = await drawnArrows(selector)
  for (const row of HEAD_ROWS) {
    const ink = await rgb(await token(row.token))
    const arrow = drawn.find((a) => a.colour === ink)
    expect(arrow, `${what}: the ${row.tone} arrow`).toBeDefined()
    const [start, end] = row.head === null ? ['none', 'arrow'] : [row.head, row.head]
    for (const [name, got] of [
      [start, arrow!.start],
      [end, arrow!.end]
    ] as const) {
      const want = expectedHead(name as Head, ink, paper)
      if (want === null) expect(got, `${what}: ${row.tone} draws no head`).toBeNull()
      else expect(got, `${what}: the ${name} of the ${row.tone} arrow`).toMatchObject(want)
    }
  }
}

const token = (name: string): Promise<string> =>
  page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name)

/** The picture of the saved board: what a session gets, the PNG, or the SVG. */
async function pictureOf(kind: 'session' | 'png' | 'svg'): Promise<string> {
  return page.evaluate(
    async ([doc, dir, kind]) => {
      const draw = (
        window as unknown as {
          __harnuCanvasPicture: (r: unknown) => Promise<{ ok: boolean; data: string }>
        }
      ).__harnuCanvasPicture
      const size = kind === 'session' ? {} : { size: 'export' }
      const format = kind === 'svg' ? { format: 'svg' } : {}
      return (await draw({ doc, dir, ...size, ...format })).data
    },
    [readBoard(), join(folder, '.harnu', 'out', 'canvas'), kind] as const
  )
}

/** How many of `points`, in board units, have a pixel of `ink` within a unit of them. */
async function inkAt(png: string, frame: number[], points: Point[], ink: string): Promise<number> {
  return page.evaluate(
    async ([png, frame, points, ink]) => {
      const image = new Image()
      image.src = `data:image/png;base64,${png}`
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const context = canvas.getContext('2d')!
      context.drawImage(image, 0, 0)
      const [x0, y0, width] = frame
      const scale = image.width / width
      const reach = Math.ceil(scale)
      const want = ink.match(/\d+/g)!.map(Number)
      return points.filter(({ x, y }) => {
        const { data } = context.getImageData(
          Math.round((x - x0) * scale) - reach,
          Math.round((y - y0) * scale) - reach,
          2 * reach + 1,
          2 * reach + 1
        )
        for (let i = 0; i < data.length; i += 4) {
          if (want.every((v, c) => Math.abs(data[i + c] - v) < 60)) return true
        }
        return false
      }).length
    },
    [png, frame, points, ink] as const
  )
}

/**
 * How many pixels of the arrow's colour sit beside the line within 13 units of each end, where
 * only a head can put them. `frame` is the SVG's `viewBox`, the same area the PNGs are painted of.
 */
async function headInk(
  png: string,
  frame: number[],
  ends: { from: Point; toward: number; ink: string }[],
  alongs = Array.from({ length: 23 }, (_, i) => 2 + i / 2),
  acrosses = [-6, -5, -4, -3, -2.5, -2, 2, 2.5, 3, 4, 5, 6]
): Promise<number[]> {
  return page.evaluate(
    async ([png, frame, ends, alongs, acrosses]) => {
      const image = new Image()
      image.src = `data:image/png;base64,${png}`
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const context = canvas.getContext('2d')!
      context.drawImage(image, 0, 0)
      const [x0, y0, width] = frame
      const scale = image.width / width
      return ends.map(({ from, toward, ink }) => {
        const want = ink.match(/\d+/g)!.map(Number)
        let found = 0
        for (const along of alongs) {
          for (const across of acrosses) {
            const x = Math.round((from.x + toward * along - x0) * scale)
            const y = Math.round((from.y + across - y0) * scale)
            const [r, g, b] = context.getImageData(x, y, 1, 1).data
            if ([r, g, b].every((v, i) => Math.abs(v - want[i]) < 40)) found++
          }
        }
        return found
      })
    },
    [png, frame, ends, alongs, acrosses] as const
  )
}

// ── Shaping a path (arrows spec, S-6) ─────────────────────────────────────────

const pathDot = (edge: string, kind?: 'bend' | 'add' | 'run', at?: number): Locator =>
  pane().locator(
    `[data-testid="canvas-path-dot"][data-edge="${edge}"]` +
      (kind ? `[data-kind="${kind}"]` : '') +
      (at === undefined ? '' : `[data-at="${at}"]`)
  )

const shapeBoard = (nodes: Record<string, unknown>[], edges: SavedEdge[]): typeof BOARD => ({
  ...BOARD,
  nodes: nodes as never,
  edges
})

/** The box diagonal from one at the origin. */
const far = (id: string): Record<string, unknown> => node(id, 'box', 400, 240, 140, 60)

/** One cornered automatic arrow: right at y 30, down at x 156, right at y 156, down at x 510. */
const runBoard = (): typeof BOARD =>
  shapeBoard(
    [
      node('n-a', 'box', 0, 0, 140, 60),
      node('n-x', 'box', 220, 0, 140, 60),
      node('n-b', 'box', 440, 0, 140, 60),
      node('n-c', 'box', 0, 200, 140, 60),
      node('n-d', 'box', 220, 200, 140, 60),
      node('n-e', 'box', 440, 200, 140, 60)
    ],
    [{ id: 'e-r', source: 'n-a', target: 'n-e', origin: 'agent' }]
  )

/** A point of the board, on screen. */
async function screenAt(p: Point): Promise<Point> {
  return pane()
    .locator('.x6-graph-svg-viewport')
    .evaluate((el, p) => {
      const m = (el as SVGGraphicsElement).getScreenCTM()!
      return { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f }
    }, p)
}

/** A point of the screen, on the board. */
async function onBoardAt(p: Point): Promise<Point> {
  const origin = await screenAt({ x: 0, y: 0 })
  const scale = await viewScale()
  return { x: (p.x - origin.x) / scale, y: (p.y - origin.y) / scale }
}

/** The drawn line goes through a point of the board. */
async function expectOnLine(id: string, at: Point): Promise<void> {
  const p = await screenAt(at)
  await expect
    .poll(async () => (await nearestShare(id, p)).off, `${id} through ${JSON.stringify(at)}`)
    .toBeLessThanOrEqual(1.5)
}

/** The share of the drawn line nearest to a screen point, and how far off it is. */
async function nearestShare(id: string, at: Point): Promise<{ share: number; off: number }> {
  return linePath(id).evaluate((el, at) => {
    const path = el as SVGPathElement
    const m = path.getScreenCTM()!
    const total = path.getTotalLength()
    let best = { share: 0, off: Infinity }
    for (let i = 0; i <= 2000; i++) {
      const p = path.getPointAtLength((total * i) / 2000)
      const off = Math.hypot(m.a * p.x + m.c * p.y + m.e - at.x, m.b * p.x + m.d * p.y + m.f - at.y)
      if (off < best.off) best = { share: i / 2000, off }
    }
    return best
  }, at)
}

/** The arrow as the file would hold it now: saved first when the board has changed. */
async function inFile(id: string): Promise<SavedEdge> {
  await saveIfDirty()
  const edge = readBoard().edges.find((e) => e.id === id)
  expect(edge, `${id} in the file`).toBeDefined()
  return edge as SavedEdge
}

async function expectBends(id: string, bends: Point[]): Promise<void> {
  await expect(pathDot(id, 'bend')).toHaveCount(bends.length)
  const path = (await inFile(id)).props?.path as { bends: Point[] } | undefined
  expect(path?.bends.length).toBe(bends.length)
  // A pointer lands on a pixel: one unit of the board either way.
  for (const [i, bend] of bends.entries()) expectNear(path!.bends[i], bend, 1.5, `bend ${i}`)
}

async function expectRuns(
  id: string,
  runs: { axis: 'h' | 'v'; at: number; moved: boolean }[]
): Promise<void> {
  await expect(pane().getByTestId('diagram-dirty-dot')).toBeVisible()
  const path = (await inFile(id)).props?.path as { runs: typeof runs } | undefined
  expect(path?.runs.map((r) => [r.axis, r.moved])).toEqual(runs.map((r) => [r.axis, r.moved]))
  for (const [i, run] of runs.entries()) {
    expect(Math.abs(path!.runs[i].at - run.at), `run ${i} at ${path!.runs[i].at}`).toBeLessThan(1.5)
  }
}

/** What is on the board, as the file would hold it now; a Save also stamps `meta`. */
async function boardNow(): Promise<SavedDoc> {
  await saveIfDirty()
  const { nodes, edges } = readBoard()
  return { nodes, edges }
}

/** The gesture just made is one step: undo gives `before` back, redo what it made. */
async function expectOneStep(before: SavedDoc): Promise<void> {
  const after = await boardNow()
  expect(after).not.toEqual(before)
  await focusPane()
  await page.keyboard.press('Control+z')
  expect(await boardNow(), 'one undo takes it all back').toEqual(before)
  await page.keyboard.press('Control+Shift+z')
  expect(await boardNow(), 'one redo makes it again').toEqual(after)
  // The file is written from the graph; the line is drawn a frame later, and the next press
  // must read the new one.
  await settled()
}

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

/** Size the window, and with it the pane. */
async function useSize(width: number, height: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
    [width, height]
  )
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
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

/** The board a test put on screen: what `pointOnLine` has to keep clear of. */
let shown = BOARD

/** Put the fixture on disk, read it again and fit it: a clean board, empty history, Select. */
async function showBoard(board: typeof BOARD = BOARD): Promise<void> {
  shown = board
  await focusPane()
  await page.keyboard.press('Escape')
  await page.keyboard.press('v')
  await saveIfDirty()
  writeFileSync(boardPath, JSON.stringify(board, null, 2))
  await reopen()
  await settled()
  await focusPane()
  await page.keyboard.press('Escape')
}

/** Read the file again, as a reopened pane would, and fit it. */
async function reopen(): Promise<void> {
  await pane().getByRole('button', { name: 'Reload canvas', exact: true }).click()
  await expect(pane().locator('g.x6-node')).toHaveCount(shown.nodes.length)
  await expect(pane().locator('g.x6-edge')).toHaveCount(shown.edges.length)
  await pane().getByRole('button', { name: 'Fit to view', exact: true }).click()
  await settled()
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
  await useTheme(theme)
  await showBoard()
}

async function useTheme(theme: string): Promise<void> {
  await page.evaluate((t) => {
    const app = (
      document.querySelector('#app') as unknown as {
        __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } }
      }
    ).__vue_app__
    ;(app.config.globalProperties.$pinia._s.get('theme') as { set(t: string): void }).set(t)
  }, theme)
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
}

async function capture(name: string): Promise<void> {
  if (!CAPTURES) return
  mkdirSync(CAPTURES, { recursive: true })
  await page.waitForTimeout(200) // the 120ms fade of the dot's circle
  await pane().screenshot({ path: join(CAPTURES, `${name}.png`) })
}

// ── What is on screen ─────────────────────────────────────────────────────────

async function boxOf(locator: Locator): Promise<Box> {
  // It retries: a cell is missing for a moment while the pane draws it again.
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
const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y)

/** `count` steps along a drawn path, in screen pixels from the board's origin: a scroll moves none. */
const along = async (drawn: Locator, count: number): Promise<Point[]> => {
  const origin = await screenAt({ x: 0, y: 0 })
  const points = await drawn.evaluate((el, samples) => {
    const path = el as unknown as SVGPathElement
    const m = path.getScreenCTM()!
    const total = path.getTotalLength()
    return Array.from({ length: samples + 1 }, (_, i) => {
      const p = path.getPointAtLength((total * i) / samples)
      return { x: p.x * m.a + p.y * m.c + m.e, y: p.x * m.b + p.y * m.d + m.f }
    })
  }, count)
  return points.map((p) => ({ x: p.x - origin.x, y: p.y - origin.y }))
}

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
  const others = shown.edges.map((e) => e.id).filter((e) => e !== id)
  const samples: Point[] = []
  for (const other of others) {
    for (let i = 0; i <= 40; i++) samples.push(await lineAt(other, i / 40))
  }
  const boxes = await Promise.all(shown.nodes.slice(1).map((n) => nodeBox(n.id as string)))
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

// ── An arrow's text, as drawn ─────────────────────────────────────────────────

const label = (id: string): Locator =>
  pane().locator(`g.x6-edge[data-cell-id="${id}"] .x6-edge-label`)

/** Waits for it: X6 redraws a label a frame after its arrow changes. */
async function pillBox(id: string): Promise<Box> {
  const pill = label(id).locator('[data-canvas-pill]')
  let box: Box | null = null
  await expect.poll(async () => (box = await pill.boundingBox()), `${id}: its pill`).not.toBeNull()
  return box as unknown as Box
}

const labelText = async (id: string): Promise<string> =>
  ((await label(id).locator('text').textContent()) ?? '').replace(/\u00a0/g, ' ')

/** The share of the drawn line's length nearest to the middle of the text, and how far off. */
async function nearestOnLine(id: string): Promise<{ share: number; off: number }> {
  const at = centre(await pillBox(id))
  return linePath(id).evaluate((el, at) => {
    const path = el as SVGPathElement
    const m = path.getScreenCTM()!
    const total = path.getTotalLength()
    let best = { share: 0, off: Infinity }
    for (let i = 0; i <= 1000; i++) {
      const p = path.getPointAtLength((total * i) / 1000)
      const off = Math.hypot(m.a * p.x + m.c * p.y + m.e - at.x, m.b * p.x + m.d * p.y + m.f - at.y)
      if (off < best.off) best = { share: i / 1000, off }
    }
    return best
  }, at)
}

const shareOf = async (id: string): Promise<number> => (await nearestOnLine(id)).share

/** The text is on the line, at this share of it. The drawn line stops short, under its head. */
async function expectLabelOnLine(id: string, share: number): Promise<void> {
  await expect.poll(() => shareOf(id), `${id}: the share of the line`).toBeCloseTo(share, 1)
  expect((await nearestOnLine(id)).off, `${id}: the text on the line`).toBeLessThanOrEqual(1.5)
}
