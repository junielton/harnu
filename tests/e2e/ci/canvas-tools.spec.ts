import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { launchApp } from './fixtures/launch-app'
import { connectMcp, type McpClient } from './fixtures/mcp-client'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { realTmpdir } from '../../helpers/tmp'

/**
 * T536 U1 + U2 + U3 — every canvas tool, driven with REAL mouse input in the BUILT app (spec
 * §9.3, items 1–9). The toolbar holds eight tools — Hand, Select, Rectangle, Diamond,
 * Ellipse, Arrow, Text, Eraser — and step 8 (U2) covers the two shape tools added after
 * U1: Ellipse (`o`/`4`) and Diamond (`d`/`3`). Step 9 (U3) sets every node style from the
 * properties panel and from the agent (`draw_canvas` `style`). Step 10 (U4) restacks nodes
 * from the panel's Layers group and from the agent (`zIndex`), reading the REAL paint order
 * from X6's DOM (`paintOrder()`), which jsdom cannot prove. Step 11 (U5) styles an arrow
 * from the panel and from the agent (`draw_canvas` `add_edge`/`update_edge` `style`),
 * selecting it with a real click on its drawn line.
 *
 * jsdom cannot reproduce X6's gesture handling: X6 listens for the release on `document`,
 * takes its own `mousedown` listener away until it sees one, and hit-tests through
 * `elementFromPoint`. So this spec launches the built app, opens a seeded board through the
 * same path an agent uses, and drives each tool with `page.mouse` (CDP input events).
 *
 * How the canvas is opened: the MCP control server is switched on through the preload
 * bridge, exactly as `app-boot-mcp.spec.ts` does. The spec then speaks MCP over the loopback
 * HTTP server with the token from `harnu.mcp.json`: `adopt_folder` pins a temp folder and
 * `draw_canvas` seeds four boxes into its default board. `draw_canvas` opens the canvas pane
 * HEADLESSLY (it never selects the folder, so it cannot steal focus); the spec then clicks
 * the folder's sidebar row so the pane is on screen.
 *
 * The folder also gets a one-line Claude transcript under `~/.claude/projects/` before
 * launch. That is the verb's real precondition, not a shortcut: `draw_canvas` resolves the
 * pane's folder from the folders that have session history (`scanFolders`), because the
 * caller is always a session running in one. A pinned folder with no session history gets
 * its board written but `opened: false`.
 *
 * Every result is read back from the saved `.harnucanvas.json` on disk after Ctrl+S, plus UI
 * state (`aria-pressed` on the toolbar, X6's DOM). The steps share one board and run in
 * order, each starting from what the previous one left.
 *
 * Requires `npm run build` first. NO `--remote-debugging-port`: on a built app that flips
 * `is.dev` and sends the renderer to the dev URL (docs/dev/live-verify-second-instance.md).
 *
 * The app is launched with the Wayland hints (`XDG_SESSION_TYPE`, `WAYLAND_DISPLAY`) removed
 * from its environment. On a Wayland workstation Electron otherwise connects to the
 * session's `wayland-0` even under `xvfb-run`, so the window opens on the operator's real
 * desktop: the real pointer then lands in it (measured: clicks that zoomed the board and
 * erased nodes mid-run), and the hidden-until-ready window never paints, so it is never
 * shown. With the hints gone it renders on the X display `xvfb-run` provides, as in CI.
 */

const WIDTH = 1280
const HEIGHT = 800
/**
 * Waits that cover Electron START-UP (window shown, renderer mounted, fleet scanned, pane
 * loaded) get this, not the 5s default: a cold CI runner can take longer than that just to
 * boot. Gesture assertions keep the default — they react to input that was just sent.
 */
const STARTUP_TIMEOUT = 30_000

/** Seeded boxes in world units. No edges, so any A→B pair is free for the Arrow step. */
const SEED = [
  { key: 'A', x: 40, y: 40 },
  { key: 'B', x: 340, y: 40 },
  { key: 'C', x: 40, y: 280 },
  { key: 'D', x: 340, y: 280 }
] as const
const BOX_W = 132
const BOX_H = 52

interface SavedNode {
  id: string
  shape: string
  x: number
  y: number
  width?: number
  height?: number
  label?: string
  origin: string
  zIndex?: number
  props?: { style?: Record<string, unknown> } & Record<string, unknown>
}
interface SavedEdge {
  id: string
  source: string
  target: string
  origin: string
  zIndex?: number
  props?: { style?: Record<string, unknown> } & Record<string, unknown>
}
interface SavedDoc {
  nodes: SavedNode[]
  edges: SavedEdge[]
}

interface Box {
  x: number
  y: number
  width: number
  height: number
}
const centre = (b: Box): { x: number; y: number } => ({
  x: b.x + b.width / 2,
  y: b.y + b.height / 2
})

// ── The spec ──────────────────────────────────────────────────────────────────

let app: ElectronApplication
let page: Page
let userData: string
let folder: string
let boardPath: string
let mcp: McpClient
const idOf: Record<string, string> = {}

test.describe('canvas tools in the built app (T536 U1 + U2 + U3 + U4, spec §9.3)', () => {
  test.beforeAll(async () => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-ci-canvas-'))
    folder = mkdtempSync(join(realTmpdir(), 'harnu-ci-board-'))
    seedTranscript(userData, folder)
    app = await launchApp({ userData })
    await app
      .context()
      .tracing.start({ screenshots: true, snapshots: true })
      .catch(() => {})
    page = await app.firstWindow()
  })

  test.afterAll(async () => {
    await app?.close()
    if (userData) rmSync(userData, { recursive: true, force: true })
    if (folder) rmSync(folder, { recursive: true, force: true })
  })

  test('every U1 tool does what its gesture contract says', async () => {
    const testInfo = test.info()
    let failed = false
    try {
      await openSeededBoard()

      const pane = page.getByTestId('diagram-pane')
      const body = pane.getByTestId('diagram-canvas-host')
      const tool = (id: string): Locator => pane.getByTestId(`canvas-tool-${id}`)
      const nodes = pane.locator('g.x6-node')
      const edges = pane.locator('g.x6-edge')
      const selected = pane.locator('.x6-widget-selection-box')
      const rename = pane.getByTestId('diagram-rename-input')

      await expect(tool('select')).toHaveAttribute('aria-pressed', 'true')
      await expect(nodes).toHaveCount(4)
      const zoom = await viewScale()

      /**
       * A point of the pane body, as fractions of its size, that must be EMPTY board: no
       * cell, no overlay, no toolbar under it. Checked rather than assumed, so a layout
       * change fails here with a clear message instead of as a puzzling gesture result.
       */
      const blankAt = async (fx: number, fy: number): Promise<{ x: number; y: number }> => {
        const r = (await body.boundingBox()) as Box
        const p = { x: r.x + r.width * fx, y: r.y + r.height * fy }
        const what = await page.evaluate(({ x, y }) => {
          const el = document.elementFromPoint(x, y)
          if (!el?.closest('[data-testid="diagram-canvas-host"]')) return 'outside the board'
          return el.closest('g.x6-cell') ? 'a cell' : 'blank'
        }, p)
        expect(what, `(${fx}, ${fy}) of the pane is empty board`).toBe('blank')
        return p
      }

      /**
       * The top-left corner (screen px) of a `w`×`h` px rectangle of the pane body that is
       * EMPTY board all over — sampled on a 4×4 lattice, so no cell, overlay, toast or toolbar
       * is under it. Scanned top-left first, away from the bottom-right where toasts stack.
       * Used where a step needs real room (the board is small in a narrow pane).
       */
      const blankRect = async (w: number, h: number): Promise<{ x: number; y: number }> => {
        const r = (await body.boundingBox()) as Box
        const found = await page.evaluate(
          ({ r, w, h }) => {
            const isBlank = (x: number, y: number): boolean => {
              const el = document.elementFromPoint(x, y)
              return (
                !!el?.closest('[data-testid="diagram-canvas-host"]') && !el.closest('g.x6-cell')
              )
            }
            for (let y = r.y + 4; y + h < r.y + r.height; y += 8) {
              for (let x = r.x + 4; x + w < r.x + r.width; x += 8) {
                let ok = true
                for (let i = 0; i <= 3 && ok; i++)
                  for (let j = 0; j <= 3 && ok; j++) ok = isBlank(x + (w * i) / 3, y + (h * j) / 3)
                if (ok) return { x, y }
              }
            }
            return null
          },
          { r, w, h }
        )
        expect(found, `a ${w}x${h} px empty patch of the board`).not.toBeNull()
        return found as { x: number; y: number }
      }

      await test.step('1. Select: click blank creates nothing; drag blank rubberbands', async () => {
        const blank = await blankAt(0.85, 0.85)
        await page.mouse.click(blank.x, blank.y)
        await expectSavedBoardIsSeed('after a Select click on blank')
        await expect(nodes).toHaveCount(4)
        await expect(rename).toHaveCount(0)
        await expect(pane.getByTestId('diagram-dirty-dot')).toHaveCount(0)

        // A band from above-left of A to below-right of B, starting and ending on blank.
        const a = await nodeBox(idOf.A)
        const b = await nodeBox(idOf.B)
        const from = { x: a.x - 12 * zoom, y: a.y - 12 * zoom }
        const to = { x: b.x + b.width + 12 * zoom, y: b.y + b.height + 12 * zoom }
        await drag(from, to)
        await expectSavedBoardIsSeed('after a Select drag on blank')
        await expect(nodes).toHaveCount(4)
        await expect(selected).toHaveCount(2)
        expect(await selectedIds()).toEqual([idOf.A, idOf.B].sort())
        await expect(pane.getByTestId('diagram-dirty-dot')).toHaveCount(0)
        await expect(tool('select')).toHaveAttribute('aria-pressed', 'true')

        await page.mouse.click(blank.x, blank.y)
        await expect(selected).toHaveCount(0)

        // The first Save of a board nobody has restacked: a plain move of D, Save, and the
        // file gains no `zIndex` at all (the file is as hand-written as the agent left it).
        const seedD = readFileSync(boardPath, 'utf8')
        const d = centre(await nodeBox(idOf.D))
        await drag(d, { x: d.x + 24, y: d.y })
        const movedDoc = await saveAndRead()
        expect(readFileSync(boardPath, 'utf8'), 'the move was saved').not.toBe(seedD)
        expect(
          movedDoc.nodes.filter((n) => 'zIndex' in n).map((n) => n.id),
          'the first Save of an untouched board writes no zIndex'
        ).toEqual([])
      })

      await test.step('2. Rectangle: drag draws a box of that size, then back to Select', async () => {
        await tool('rectangle').click()
        await expect(tool('rectangle')).toHaveAttribute('aria-pressed', 'true')
        const from = await blankAt(0.1, 0.72)
        const to = await blankAt(0.6, 0.84)
        await drag(from, to)
        await expect(rename).toBeFocused()
        await rename.fill('Drawn')
        await rename.press('Enter')
        await expect(tool('select')).toHaveAttribute('aria-pressed', 'true')
        await expect(nodes).toHaveCount(5)

        const doc = await saveAndRead()
        const drawn = doc.nodes.filter((n) => n.label === 'Drawn')
        expect(drawn).toHaveLength(1)
        expect(drawn[0]).toMatchObject({ shape: 'box', origin: 'operator' })
        expect(Math.abs((drawn[0].width ?? 0) - (to.x - from.x) / zoom)).toBeLessThanOrEqual(2)
        expect(Math.abs((drawn[0].height ?? 0) - (to.y - from.y) / zoom)).toBeLessThanOrEqual(2)
      })

      await test.step('3. Arrow: A→B makes one edge; A→blank makes none', async () => {
        await tool('arrow').click()
        await expect(tool('arrow')).toHaveAttribute('aria-pressed', 'true')
        await drag(centre(await nodeBox(idOf.A)), centre(await nodeBox(idOf.B)))
        await expect(edges).toHaveCount(1)
        await expect(pane.getByTestId('diagram-arrow-preview')).toHaveCount(0)
        // A created edge is a creation: the tool drops back to Select (not locked).
        await expect(tool('select')).toHaveAttribute('aria-pressed', 'true')

        await tool('arrow').click()
        await expect(tool('arrow')).toHaveAttribute('aria-pressed', 'true')
        await drag(centre(await nodeBox(idOf.A)), await blankAt(0.85, 0.3))
        await expect(pane.getByTestId('diagram-arrow-preview')).toHaveCount(0)
        await expect(edges).toHaveCount(1)
        // Nothing was created, so the tool stays armed.
        await expect(tool('arrow')).toHaveAttribute('aria-pressed', 'true')

        const doc = await saveAndRead()
        expect(doc.edges).toHaveLength(1)
        expect(doc.edges[0]).toMatchObject({
          source: idOf.A,
          target: idOf.B,
          origin: 'operator'
        })
        await page.keyboard.press('Escape')
        await expect(tool('select')).toHaveAttribute('aria-pressed', 'true')
      })

      await test.step('4. Text: a click places a text node with the typed label', async () => {
        await tool('text').click()
        await expect(tool('text')).toHaveAttribute('aria-pressed', 'true')
        const at = await blankAt(0.5, 0.93)
        await page.mouse.click(at.x, at.y)
        await expect(rename).toBeFocused()
        await rename.fill('hello')
        await rename.press('Enter')
        await expect(tool('select')).toHaveAttribute('aria-pressed', 'true')

        const doc = await saveAndRead()
        const texts = doc.nodes.filter((n) => n.shape === 'text')
        expect(texts).toHaveLength(1)
        expect(texts[0]).toMatchObject({ label: 'hello', origin: 'operator' })
      })

      await test.step('5. Eraser: a stroke across C and D removes both; Ctrl+Z restores them', async () => {
        await tool('eraser').click()
        await expect(tool('eraser')).toHaveAttribute('aria-pressed', 'true')
        const c = await nodeBox(idOf.C)
        const d = await nodeBox(idOf.D)
        const y = c.y + c.height / 2
        await drag({ x: c.x - 16 * zoom, y }, { x: d.x + d.width + 16 * zoom, y })
        await expect(nodes).toHaveCount(6 - 2)
        let doc = await saveAndRead()
        expect(doc.nodes.map((n) => n.id)).not.toContain(idOf.C)
        expect(doc.nodes.map((n) => n.id)).not.toContain(idOf.D)
        expect(doc.nodes.map((n) => n.id)).toContain(idOf.A)
        expect(doc.nodes.map((n) => n.id)).toContain(idOf.B)

        await page.keyboard.press('Control+z')
        await expect(nodes).toHaveCount(6)
        doc = await saveAndRead()
        expect(doc.nodes.map((n) => n.id)).toEqual(expect.arrayContaining([idOf.C, idOf.D]))
        expect(doc.nodes).toHaveLength(6)
        await page.keyboard.press('v')
        await expect(tool('select')).toHaveAttribute('aria-pressed', 'true')
      })

      await test.step('6. Hand: a drag moves the viewport and no node', async () => {
        await tool('hand').click()
        await expect(tool('hand')).toHaveAttribute('aria-pressed', 'true')
        const onDisk = readFileSync(boardPath, 'utf8')
        await expect(nodes).toHaveCount(6)
        await expectStableGeometry(idOf.A)
        const before = await allNodeBoxes()
        // Start ON node A: in Hand that pans too, and must not move the node.
        const start = centre(await nodeBox(idOf.A))
        const delta = { x: 80, y: -40 }
        await drag(start, { x: start.x + delta.x, y: start.y + delta.y })

        const after = await allNodeBoxes()
        expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort())
        for (const id of Object.keys(before)) {
          expect(Math.abs(after[id].x - before[id].x - delta.x), `${id} x`).toBeLessThanOrEqual(1)
          expect(Math.abs(after[id].y - before[id].y - delta.y), `${id} y`).toBeLessThanOrEqual(1)
        }
        // No model edit at all: nothing dirty, the file untouched.
        await expect(pane.getByTestId('diagram-dirty-dot')).toHaveCount(0)
        expect(readFileSync(boardPath, 'utf8')).toBe(onDisk)
        await expect(tool('hand')).toHaveAttribute('aria-pressed', 'true')
      })

      await test.step('7. Shortcuts: r + drag draws a box; Escape returns to Select', async () => {
        await page.keyboard.press('r')
        await expect(tool('rectangle')).toHaveAttribute('aria-pressed', 'true')
        const from = await blankAt(0.1, 0.24)
        const to = await blankAt(0.55, 0.32)
        await drag(from, to)
        await expect(rename).toBeFocused()
        await rename.fill('Keyed')
        await rename.press('Enter')
        await expect(tool('select')).toHaveAttribute('aria-pressed', 'true')

        await page.keyboard.press('r')
        await expect(tool('rectangle')).toHaveAttribute('aria-pressed', 'true')
        await page.keyboard.press('Escape')
        await expect(tool('select')).toHaveAttribute('aria-pressed', 'true')

        const doc = await saveAndRead()
        const keyed = doc.nodes.filter((n) => n.label === 'Keyed')
        expect(keyed).toHaveLength(1)
        expect(keyed[0]).toMatchObject({ shape: 'box', origin: 'operator' })
        expect(Math.abs((keyed[0].width ?? 0) - (to.x - from.x) / zoom)).toBeLessThanOrEqual(2)
        expect(Math.abs((keyed[0].height ?? 0) - (to.y - from.y) / zoom)).toBeLessThanOrEqual(2)
      })

      await test.step('8. Diamond and Ellipse: the toolbar order, o + drag, d + click, Ctrl+D', async () => {
        const order = await pane
          .getByTestId('canvas-toolbar')
          .locator('button[data-testid^="canvas-tool-"]:not([data-testid="canvas-tool-lock"])')
          .evaluateAll((els) =>
            els.map((el) => (el.getAttribute('data-testid') ?? '').replace('canvas-tool-', ''))
          )
        expect(order).toEqual([
          'hand',
          'select',
          'rectangle',
          'diamond',
          'ellipse',
          'arrow',
          'text',
          'eraser'
        ])

        // The number-row shortcuts reach the new tools too; Escape goes back to Select.
        await page.keyboard.press('3')
        await expect(tool('diamond')).toHaveAttribute('aria-pressed', 'true')
        await page.keyboard.press('4')
        await expect(tool('ellipse')).toHaveAttribute('aria-pressed', 'true')
        await page.keyboard.press('Escape')
        await expect(tool('select')).toHaveAttribute('aria-pressed', 'true')

        // Ellipse: the `o` key, then a drag draws an ellipse of the dragged footprint.
        await page.keyboard.press('o')
        await expect(tool('ellipse')).toHaveAttribute('aria-pressed', 'true')
        const patch = await blankRect(90, 50)
        const from = { x: patch.x, y: patch.y }
        const to = { x: patch.x + 90, y: patch.y + 50 }
        await drag(from, to)
        await expect(rename).toBeFocused()
        await rename.fill('Oval')
        await rename.press('Enter')
        await expect(tool('select')).toHaveAttribute('aria-pressed', 'true')

        let doc = await saveAndRead()
        const ovals = doc.nodes.filter((n) => n.label === 'Oval')
        expect(ovals).toHaveLength(1)
        expect(ovals[0]).toMatchObject({ shape: 'ellipse', origin: 'operator' })
        expect(Math.abs((ovals[0].width ?? 0) - (to.x - from.x) / zoom)).toBeLessThanOrEqual(2)
        expect(Math.abs((ovals[0].height ?? 0) - (to.y - from.y) / zoom)).toBeLessThanOrEqual(2)

        // Diamond: the `d` key, then a click places the default 132x80 centred on the click.
        const before = doc.nodes.length
        await page.keyboard.press('d')
        await expect(tool('diamond')).toHaveAttribute('aria-pressed', 'true')
        const room = await blankRect(132 * zoom + 8, 80 * zoom + 8)
        const at = { x: room.x + (132 * zoom + 8) / 2, y: room.y + (80 * zoom + 8) / 2 }
        await page.mouse.click(at.x, at.y)
        await expect(rename).toBeFocused()
        await rename.fill('Choice')
        await rename.press('Enter')
        // A created shape drops the tool back to Select (Lock is off).
        await expect(tool('select')).toHaveAttribute('aria-pressed', 'true')

        doc = await saveAndRead()
        expect(doc.nodes).toHaveLength(before + 1)
        const choices = doc.nodes.filter((n) => n.label === 'Choice')
        expect(choices).toHaveLength(1)
        expect(choices[0]).toMatchObject({ shape: 'diamond', origin: 'operator' })
        expect(choices[0].width).toBe(132)
        expect(choices[0].height).toBe(80)
        // Centred on the click: its rendered box is centred on the click point, to within
        // one grid step (placement snaps).
        const placed = centre(await nodeBox(choices[0].id))
        expect(Math.abs(placed.x - at.x), 'diamond centred on the click (x)').toBeLessThanOrEqual(
          10 * zoom
        )
        expect(Math.abs(placed.y - at.y), 'diamond centred on the click (y)').toBeLessThanOrEqual(
          10 * zoom
        )

        // Ctrl+D with a diamond selected duplicates it, and the copy is the operator's.
        await page.mouse.click(placed.x, placed.y)
        expect(await selectedIds()).toEqual([choices[0].id])
        await page.keyboard.press('Control+d')
        doc = await saveAndRead()
        const diamonds = doc.nodes.filter((n) => n.shape === 'diamond')
        expect(diamonds).toHaveLength(2)
        expect(diamonds.every((n) => n.origin === 'operator')).toBe(true)
        expect(diamonds.every((n) => n.width === 132 && n.height === 80)).toBe(true)
      })

      await test.step('9. Node styles: panel and agent', async () => {
        const undo = pane.getByTestId('diagram-undo')
        const redo = pane.getByTestId('diagram-redo')
        const option = (key: string, value: string): Locator =>
          pane.getByTestId(`canvas-prop-${key}-${value}`)
        /** Click a panel option, opening the collapsed panel first when it is folded away. */
        const pick = async (key: string, value: string): Promise<void> => {
          const opt = option(key, value)
          if (!(await opt.isVisible())) await pane.getByTestId('canvas-properties-toggle').click()
          await opt.click()
          await expect(opt).toHaveAttribute('aria-checked', 'true')
        }
        const transformHandles = pane.locator('.x6-widget-transform-resize')
        const handlesFor = async (id: string, when: string): Promise<void> => {
          await expect(selected, `${when}: one selection box`).toHaveCount(1)
          // Polled: a count of one can still be the previous pick's box for a frame, and
          // the handles are drawn a beat after the box. The exact selection is still the
          // only value that passes.
          await expect.poll(selectedIds, `${when}: the box is A's`).toEqual([id])
          await expect(
            pane.locator('.x6-widget-transform'),
            `${when}: the transform widget`
          ).toHaveCount(1)
          await expect
            .poll(() => transformHandles.count(), `${when}: resize handles`)
            .toBeGreaterThan(0)
        }

        // Select A (Select is the armed tool) and pick every style once. The previous step
        // left a diamond selected and the panel may be re-laying the pane out, so aim at A
        // only once its box has stopped moving.
        await expectStableGeometry(idOf.A)
        // Aim at a part of A that is A: a node an earlier step placed, or the panel, can cover its centre.
        await page.mouse.click(...xy(await ownPoint(idOf.A)))
        await handlesFor(idOf.A, 'A selected, before any pick')
        const handleCount = await transformHandles.count()
        // The body's own size, not the stroke attribute: a repaint that dropped the shape's
        // sizing attrs collapsed the box to 0×0 while every style attribute still read right.
        const bodyBefore = await bodySize(idOf.A)
        expect(bodyBefore.width, "A's body has a width").toBeGreaterThan(0)
        expect(bodyBefore.height, "A's body has a height").toBeGreaterThan(0)
        const sameBody = async (when: string): Promise<void> => {
          expect(await bodySize(idOf.A), `A's body size ${when}`).toEqual(bodyBefore)
        }

        await pick('tone', 'green')
        await handlesFor(idOf.A, 'after the first pick')
        await sameBody('after the first pick')
        expect(await transformHandles.count(), 'resize handle count after a pick').toBe(handleCount)
        for (const [key, value] of [
          ['stroke', 'dashed'],
          ['strokeWidth', 'bold'],
          ['corners', 'sharp'],
          ['fontSize', 'l'],
          ['align', 'left'],
          ['opacity', '50']
        ] as const) {
          await pick(key, value)
          await sameBody(`after picking ${key} ${value}`)
        }
        await handlesFor(idOf.A, 'after the last pick')

        const styleOf = (doc: SavedDoc, id: string): Record<string, unknown> | undefined =>
          doc.nodes.find((n) => n.id === id)?.props?.style
        const all = {
          tone: 'green',
          stroke: 'dashed',
          strokeWidth: 'bold',
          corners: 'sharp',
          fontSize: 'l',
          align: 'left',
          opacity: 50
        }
        let doc = await saveAndRead()
        expect(styleOf(doc, idOf.A)).toEqual(all)
        const rootVar = (name: string): Promise<string> =>
          page.evaluate(
            (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(),
            name
          )
        const green = await rootVar('--color-green')
        expect(green, '--color-green resolves').not.toBe('')
        expect(await bodyStroke(idOf.A), "A's outline is the green tone").toBe(green)

        // One undo step per panel change: a single Ctrl+Z takes back only the last pick.
        await page.keyboard.press('Control+z')
        await handlesFor(idOf.A, 'after Ctrl+Z')
        await sameBody('after Ctrl+Z')
        doc = await saveAndRead()
        const { opacity: _taken, ...withoutOpacity } = all
        expect(styleOf(doc, idOf.A)).toEqual(withoutOpacity)
        await page.keyboard.press('Control+y')
        await handlesFor(idOf.A, 'after Ctrl+Y')
        await page.keyboard.press('Control+z')
        await handlesFor(idOf.A, 'after Ctrl+Z again')
        doc = await saveAndRead()
        expect(styleOf(doc, idOf.A)).toEqual(withoutOpacity)

        // The agent: `style` merges per key; null removes one. The file is the contract.
        const red = await rootVar('--color-red')
        await mcp.call('draw_canvas', {
          folder,
          ops: [{ op: 'update_node', id: idOf.A, style: { tone: 'red', stroke: null } }]
        })
        const { stroke: _removed, ...agentStyle } = withoutOpacity
        doc = JSON.parse(readFileSync(boardPath, 'utf8')) as SavedDoc
        expect(styleOf(doc, idOf.A)).toEqual({ ...agentStyle, tone: 'red' })

        // Close the pane and reopen the board (as `open_file` does for an agent): the
        // reopened pane loads the file and draws A's outline in the new tone.
        // Tabs shell S-6: a pane closes from its tab's X.
        const canvasTab = page.locator('[data-tab][data-tab-kind="canvas"]')
        await canvasTab.hover()
        await canvasTab.locator('[data-tab-close]').click()
        await expect(pane).toHaveCount(0)
        await mcp.call('open_file', { folder, path: boardPath })
        // Tabs shell S-7: closing the last tab brought the Folder View back, and an agent's tab
        // never covers it. The tab waits behind it; clicking the folder shows it, as for the operator.
        await page.getByText(basename(folder), { exact: true }).first().click()
        await expect(pane).toBeVisible({ timeout: STARTUP_TIMEOUT })
        await expect(nodes).not.toHaveCount(0, { timeout: STARTUP_TIMEOUT })
        await expectStableGeometry(idOf.A)
        await expect.poll(() => bodyStroke(idOf.A)).toBe(red)

        // Hovering is not an edit: a reopened board has a fresh history, and sweeping the
        // pointer across every node adds no undo step and dirties nothing.
        await expect(undo, 'a reopened board has nothing to undo').toBeDisabled()
        for (const n of await allNodeBoxes().then(Object.values)) {
          await page.mouse.move(...xy(centre(n)), { steps: 4 })
        }
        await expect(undo, 'hovering added no undo step').toBeDisabled()
        await expect(redo).toBeDisabled()
        await expect(pane.getByTestId('diagram-dirty-dot')).toHaveCount(0)

        // A style the shape does not take, or one in the wrong place, is refused and
        // changes nothing on disk.
        const before = readFileSync(boardPath, 'utf8')
        const refusal = await mcp.callRefused('draw_canvas', {
          folder,
          ops: [
            {
              op: 'add_node',
              shape: 'box',
              x: 700,
              y: 40,
              props: { style: { tone: 'red' } }
            }
          ]
        })
        expect(refusal).toMatch(/^BAD_PROPS/)
        expect(readFileSync(boardPath, 'utf8'), 'a refused call leaves the file alone').toBe(before)

        // A mixed selection offers only the groups every selected node takes.
        const text = doc.nodes.find((n) => n.shape === 'text')
        expect(text, 'the text node from step 4').toBeDefined()
        await page.mouse.click(...xy(await ownPoint(idOf.A)))
        await expect(selected).toHaveCount(1)
        const textAt = centre(await nodeBox((text as SavedNode).id))
        await page.keyboard.down('Shift')
        await page.mouse.click(...xy(textAt))
        await page.keyboard.up('Shift')
        await expect(selected).toHaveCount(2)
        if (!(await option('tone', 'green').isVisible()))
          await pane.getByTestId('canvas-properties-toggle').click()
        await expect(option('tone', 'green')).toBeVisible()
        await expect(option('corners', 'sharp')).toHaveCount(0)
        await expect(option('stroke', 'dashed')).toHaveCount(0)
      })

      await test.step('10. Layers: panel and agent', async () => {
        const L = { L1: '', L2: '', L3: '' }
        const ids = (): string[] => [L.L1, L.L2, L.L3]
        /** The three boxes' relative paint order, bottom → top. */
        const stack = async (): Promise<string[]> =>
          (await paintOrder()).filter((id) => ids().includes(id))
        const layer = async (move: 'back' | 'backward' | 'forward' | 'front'): Promise<void> => {
          const btn = pane.getByTestId(`canvas-layer-${move}`)
          if (!(await btn.isVisible())) await pane.getByTestId('canvas-properties-toggle').click()
          await btn.click()
        }
        /** A screen point `dx`,`dy` world units inside a node's box (zoom from its width). */
        const inside = async (id: string, dx: number, dy: number, w = BOX_W) => {
          const b = await nodeBox(id)
          const s = b.width / w
          return { x: b.x + dx * s, y: b.y + dy * s, s }
        }
        /** The centre of the screen rectangle the three boxes share. */
        const sharedCentre = async (): Promise<{ x: number; y: number }> => {
          const boxes = await Promise.all(ids().map((id) => nodeBox(id)))
          const left = Math.max(...boxes.map((b) => b.x))
          const top = Math.max(...boxes.map((b) => b.y))
          const right = Math.min(...boxes.map((b) => b.x + b.width))
          const bottom = Math.min(...boxes.map((b) => b.y + b.height))
          expect(right - left, 'the three boxes share some width').toBeGreaterThan(4)
          expect(bottom - top, 'the three boxes share some height').toBeGreaterThan(4)
          return { x: (left + right) / 2, y: (top + bottom) / 2 }
        }

        /**
         * Mark every node element now on screen, then wait until none of the marked ones is
         * left: X6 drew every node view again. A DOM-order assertion that was already true
         * before a redraw proves nothing, so each redraw below is awaited this way first.
         */
        const tagNodes = (): Promise<void> =>
          page.evaluate(() =>
            document
              .querySelectorAll('[data-testid="diagram-pane"] g.x6-node')
              .forEach((el) => el.setAttribute('data-pre-redraw', '1'))
          )
        const expectRedrawn = async (what: string): Promise<void> => {
          await expect(
            pane.locator('g.x6-node[data-pre-redraw]'),
            `${what}: every node view was drawn again`
          ).toHaveCount(0, { timeout: STARTUP_TIMEOUT })
        }
        /** Switch the app theme through its store, and wait for the pane to redraw. */
        const setTheme = async (name: string): Promise<void> => {
          await tagNodes()
          await page.evaluate((t) => {
            const app = (
              document.querySelector('#app') as unknown as {
                __vue_app__: {
                  config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } }
                }
              }
            ).__vue_app__
            ;(app.config.globalProperties.$pinia._s.get('theme') as { set(t: string): void }).set(t)
          }, name)
          await expect(page.locator('html')).toHaveAttribute('data-theme', name)
          await expectRedrawn(`theme ${name}`)
        }
        /**
         * Show the board as it is on disk, through the operator's Reload button. (Live
         * propagation of an agent's write into a clean open pane is a known pre-existing gap:
         * `writeCanvasFile` arms the pane's one-shot self-write suppression, so the watcher
         * swallows the change. It is not covered here.) The viewport is kept by a reload, so
         * Fit brings the new boxes into view.
         */
        const reloadBoard = async (): Promise<SavedDoc> => {
          const onDisk = JSON.parse(readFileSync(boardPath, 'utf8')) as SavedDoc
          await tagNodes()
          await pane.getByRole('button', { name: 'Reload canvas', exact: true }).click()
          await expectRedrawn('Reload')
          await expect(nodes).toHaveCount(onDisk.nodes.length, { timeout: STARTUP_TIMEOUT })
          await pane.getByRole('button', { name: 'Fit to view', exact: true }).click()
          await expectStableGeometry(onDisk.nodes[0].id)
          return onDisk
        }

        // The earlier steps' Saves ranked every node (operator-drawn nodes broke file order),
        // so the agent first clears those ranks with `zIndex: null`, then adds three boxes
        // overlapping in that order: a board whose file holds no rank at all.
        await expect(tool('select')).toHaveAttribute('aria-pressed', 'true')
        const ranked = (JSON.parse(readFileSync(boardPath, 'utf8')) as SavedDoc).nodes.filter(
          (n) => typeof n.zIndex === 'number'
        )
        expect(ranked.length, 'the earlier steps left ranked nodes to clear').toBeGreaterThan(0)
        await mcp.call('draw_canvas', {
          folder,
          ops: [
            ...ranked.map((n) => ({ op: 'update_node', id: n.id, zIndex: null })),
            {
              op: 'add_node',
              shape: 'box',
              x: 700,
              y: 500,
              width: BOX_W,
              height: BOX_H,
              label: 'L1'
            },
            {
              op: 'add_node',
              shape: 'box',
              x: 716,
              y: 506,
              width: BOX_W,
              height: BOX_H,
              label: 'L2'
            },
            {
              op: 'add_node',
              shape: 'box',
              x: 732,
              y: 512,
              width: BOX_W,
              height: BOX_H,
              label: 'L3'
            }
          ]
        })
        let doc = JSON.parse(readFileSync(boardPath, 'utf8')) as SavedDoc
        expect(
          doc.nodes.filter((n) => 'zIndex' in n),
          'the agent left no zIndex in the file'
        ).toEqual([])
        for (const n of doc.nodes)
          if (n.label !== undefined && Object.hasOwn(L, n.label))
            L[n.label as keyof typeof L] = n.id
        expect(ids().every(Boolean), 'the agent added L1, L2 and L3').toBe(true)
        doc = await reloadBoard()
        await expectStableGeometry(L.L3)
        expect(
          (await paintOrder()).slice(-3),
          'a fresh load paints L1, L2, L3 in file order'
        ).toEqual(ids())

        // A move of L3 alone never writes a zIndex: an unranked file stays unranked.
        const l3 = await inside(L.L3, BOX_W - 6, BOX_H / 2)
        await drag(l3, { x: l3.x + 20 * l3.s, y: l3.y })
        doc = await saveAndRead()
        expect(
          doc.nodes.filter((n) => 'zIndex' in n).map((n) => n.id),
          'no node carries a zIndex after a plain move'
        ).toEqual([])

        // L1 to the front from the panel: it paints last, and a click on the overlap hits it.
        const l1 = await inside(L.L1, 8, BOX_H / 2)
        await page.mouse.click(l1.x, l1.y)
        await expect.poll(selectedIds, 'L1 is selected').toEqual([L.L1])
        await layer('front')
        await expect.poll(async () => (await paintOrder()).at(-1)).toBe(L.L1)
        const blank = await blankRect(10, 10)
        await page.mouse.click(blank.x + 5, blank.y + 5)
        await expect.poll(selectedIds, 'nothing selected after a blank click').toEqual([])
        const overlap = await sharedCentre()
        await page.mouse.click(overlap.x, overlap.y)
        await expect
          .poll(selectedIds, 'a click on the overlap selects the front box')
          .toEqual([L.L1])

        // A theme switch redraws the pane: L1 stays in front, and the history survives it.
        await setTheme('light')
        await expect.poll(async () => (await paintOrder()).at(-1)).toBe(L.L1)
        await page.mouse.click(overlap.x, overlap.y)
        await page.keyboard.press('Control+z')
        await expect.poll(stack, 'Ctrl+Z puts L1 back under L2 and L3').toEqual(ids())
        await page.keyboard.press('Control+y')
        await expect.poll(stack, 'Ctrl+Y puts L1 on top again').toEqual([L.L2, L.L3, L.L1])
        await setTheme('default-dark')

        // Saving writes a rank on every node, L1 the highest, and none on an edge.
        doc = await saveAndRead()
        expect(
          doc.nodes.every((n) => typeof n.zIndex === 'number'),
          'every node has a zIndex'
        ).toBe(true)
        const l1Rank = doc.nodes.find((n) => n.id === L.L1)?.zIndex ?? 0
        expect(
          doc.nodes.filter((n) => n.id !== L.L1).every((n) => (n.zIndex ?? 0) < l1Rank),
          "L1's rank is strictly above every other node's"
        ).toBe(true)
        const rankOf = (d: SavedDoc, id: string): number =>
          d.nodes.find((n) => n.id === id)?.zIndex ?? Number.NaN
        const ranksAlong = async (d: SavedDoc): Promise<number[]> =>
          (await paintOrder()).map((id) => rankOf(d, id))
        const strictlyUp = (r: number[]): boolean => r.every((v, i) => i === 0 || v > r[i - 1])
        expect(strictlyUp(await ranksAlong(doc)), 'saved ranks rise along the paint order').toBe(
          true
        )
        expect(doc.edges.length, 'the board still has its edge').toBeGreaterThan(0)
        expect(
          doc.edges.some((e) => 'zIndex' in e),
          'no edge has a zIndex'
        ).toBe(false)

        // A box drawn over the stack is the newest: it paints last, saved and reloaded.
        const union = await Promise.all(ids().map((id) => nodeBox(id)))
        const from = {
          x: Math.min(...union.map((b) => b.x)) - 12,
          y: Math.min(...union.map((b) => b.y)) - 12
        }
        const to = await sharedCentre()
        await page.keyboard.press('r')
        await expect(tool('rectangle')).toHaveAttribute('aria-pressed', 'true')
        await drag(from, to)
        await expect(rename).toBeFocused()
        await rename.fill('N')
        await rename.press('Enter')
        doc = await saveAndRead()
        const drawn = doc.nodes.filter((n) => n.label === 'N')
        expect(drawn).toHaveLength(1)
        await expect.poll(async () => (await paintOrder()).at(-1)).toBe(drawn[0].id)
        expect(
          doc.nodes
            .filter((n) => n.id !== drawn[0].id)
            .every((n) => (n.zIndex ?? 0) < (drawn[0].zIndex ?? 0)),
          "N's saved rank is strictly above every other node's"
        ).toBe(true)
        await reloadBoard()
        await expect
          .poll(async () => (await paintOrder()).at(-1), 'N paints last after a reload')
          .toBe(drawn[0].id)
        expect(
          strictlyUp(await ranksAlong(doc)),
          'saved ranks rise along the reloaded paint order'
        ).toBe(true)

        // The agent: zIndex below 1 is refused and changes nothing; a high one restacks.
        const onDisk = readFileSync(boardPath, 'utf8')
        const refused = await mcp.callRefused('draw_canvas', {
          folder,
          ops: [{ op: 'update_node', id: L.L2, zIndex: 0 }]
        })
        expect(refused).toMatch(/^BAD_ARGS/)
        expect(readFileSync(boardPath, 'utf8'), 'a refused zIndex leaves the file alone').toBe(
          onDisk
        )
        await expect(pane.getByTestId('diagram-dirty-dot')).toHaveCount(0)
        await mcp.call('draw_canvas', {
          folder,
          ops: [{ op: 'update_node', id: L.L2, zIndex: 999 }]
        })
        expect(
          (JSON.parse(readFileSync(boardPath, 'utf8')) as SavedDoc).nodes.find((n) => n.id === L.L2)
            ?.zIndex
        ).toBe(999)
        await reloadBoard()
        await expect
          .poll(async () => (await paintOrder()).at(-1), 'zIndex 999 paints L2 last')
          .toBe(L.L2)

        // A mockup card takes Layers but none of the style groups.
        await mcp.call('draw_canvas', {
          folder,
          ops: [
            {
              op: 'add_node',
              shape: 'harnu/mockup-card',
              x: 400,
              y: 600,
              props: { title: 'Layers card' }
            }
          ]
        })
        doc = JSON.parse(readFileSync(boardPath, 'utf8')) as SavedDoc
        const card = doc.nodes.find((n) => n.shape === 'harnu/mockup-card')
        expect(card, 'the mockup card was added').toBeDefined()
        await reloadBoard()
        await expectStableGeometry((card as SavedNode).id)
        await page.mouse.click(...xy(centre(await nodeBox((card as SavedNode).id))))
        await expect.poll(selectedIds).toEqual([(card as SavedNode).id])
        if (!(await pane.getByTestId('canvas-layers').isVisible()))
          await pane.getByTestId('canvas-properties-toggle').click()
        await expect(pane.getByTestId('canvas-layers')).toBeVisible()
        await expect(pane.locator('[data-testid^="canvas-prop-group-"]')).toHaveCount(0)
      })

      await test.step('11. Arrow styles: panel and agent', async () => {
        const undo = pane.getByTestId('diagram-undo')
        const option = (key: string, value: string): Locator =>
          pane.getByTestId(`canvas-prop-${key}-${value}`)
        /** Click a panel option, opening the collapsed panel first when it is folded away. */
        const pick = async (key: string, value: string): Promise<void> => {
          const opt = option(key, value)
          if (!(await opt.isVisible())) await pane.getByTestId('canvas-properties-toggle').click()
          await opt.click()
          await expect(opt).toHaveAttribute('aria-checked', 'true')
        }
        const groupKeys = async (): Promise<string[]> =>
          (
            await pane
              .locator('[data-testid^="canvas-prop-group-"]')
              .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid') ?? ''))
          )
            .map((t) => t.replace('canvas-prop-group-', ''))
            .sort()
        const rootVar = (name: string): Promise<string> =>
          page.evaluate(
            (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(),
            name
          )
        const styleOf = (doc: SavedDoc, id: string): Record<string, unknown> | undefined =>
          doc.edges.find((e) => e.id === id)?.props?.style
        const onDisk = (): SavedDoc => JSON.parse(readFileSync(boardPath, 'utf8')) as SavedDoc
        /**
         * Show the board as it is on disk, through the operator's Reload button (an agent's
         * write does not reach a clean open pane live; see step 10), and wait for every
         * node and edge view to be drawn again. X6 rebuilds the node views too, and a
         * geometry measured while they are being rebuilt is of a view about to be replaced
         * (BUG-242).
         */
        const reloadBoard = async (): Promise<void> => {
          await page.evaluate(() =>
            document
              .querySelectorAll('[data-testid="diagram-pane"] :is(g.x6-node, g.x6-edge)')
              .forEach((el) => el.setAttribute('data-pre-redraw', '1'))
          )
          await pane.getByRole('button', { name: 'Reload canvas', exact: true }).click()
          await expect(
            pane.locator('g.x6-node[data-pre-redraw], g.x6-edge[data-pre-redraw]'),
            'Reload: every node and edge view was drawn again'
          ).toHaveCount(0, { timeout: STARTUP_TIMEOUT })
          await expect(nodes).toHaveCount(onDisk().nodes.length, { timeout: STARTUP_TIMEOUT })
          await expect(edges).toHaveCount(onDisk().edges.length, { timeout: STARTUP_TIMEOUT })
        }
        /** Select the arrow with a real click on the middle of its drawn line. */
        const clickEdge = async (id: string): Promise<void> => {
          const at = await edgeMidpoint(id)
          await page.mouse.click(at.x, at.y)
          await expect.poll(selectedIds, 'the arrow is selected').toEqual([id])
        }

        const warning = await rootVar('--color-warning')
        const red = await rootVar('--color-red')
        expect(warning, '--color-warning resolves').not.toBe('')
        expect(red, '--color-red resolves').not.toBe('')
        await expect(tool('select')).toHaveAttribute('aria-pressed', 'true')

        // The agent draws an amber arrow C → D (A → B holds the operator's arrow from
        // step 3, and a second one there would lie over it).
        await mcp.call('draw_canvas', {
          folder,
          ops: [
            {
              op: 'add_edge',
              source: idOf.C,
              target: idOf.D,
              style: { tone: 'amber' }
            }
          ]
        })
        const seededEdge = onDisk().edges.find((e) => e.source === idOf.C && e.target === idOf.D)
        expect(seededEdge, 'the agent added C → D').toBeDefined()
        const edgeId = (seededEdge as SavedEdge).id
        expect(styleOf(onDisk(), edgeId)).toEqual({ tone: 'amber' })
        await reloadBoard()
        await expect.poll(() => edgeStroke(edgeId), 'the reloaded arrow is amber').toBe(warning)
        expect(await edgeDash(edgeId), 'a styled-by-tone arrow is solid').toBeNull()

        // A click on the middle of the arrow selects it, and the panel offers an arrow's
        // groups only: line, heads, tone, stroke and motion, no Layers, and no accent tone.
        await clickEdge(edgeId)
        if (!(await option('tone', 'amber').isVisible()))
          await pane.getByTestId('canvas-properties-toggle').click()
        await expect(pane.getByTestId('canvas-prop-group-tone')).toBeVisible()
        await expect(pane.getByTestId('canvas-prop-group-stroke')).toBeVisible()
        expect(await groupKeys(), 'an arrow takes line, heads, tone, stroke and motion').toEqual([
          'heads',
          'line',
          'motion',
          'stroke',
          'tone'
        ])
        await expect(pane.getByTestId('canvas-layers')).toHaveCount(0)
        await expect(option('tone', 'accent')).toHaveCount(0)
        await expect(option('tone', 'amber')).toHaveAttribute('aria-checked', 'true')

        // Two panel picks: dotted, then red. The file holds both; the line is drawn.
        await pick('stroke', 'dotted')
        await pick('tone', 'red')
        let doc = await saveAndRead()
        expect(styleOf(doc, edgeId)).toEqual({ tone: 'red', stroke: 'dotted' })
        expect(await edgePathD(edgeId), 'the arrow still has a path').not.toBe('')
        expect(await edgeStroke(edgeId), "the arrow's line is the red tone").toBe(red)
        expect(await edgeDash(edgeId), "the arrow's line is dotted").toBe('2 3')

        // One undo step per pick: a single Ctrl+Z takes back the tone only.
        await page.keyboard.press('Control+z')
        doc = await saveAndRead()
        expect(styleOf(doc, edgeId)).toEqual({ tone: 'amber', stroke: 'dotted' })
        // The line is repainted from the model after the undo, not in the same tick.
        await expect
          .poll(() => edgeStroke(edgeId), 'Ctrl+Z gave the line its amber tone back')
          .toBe(warning)
        expect(await edgeDash(edgeId), 'the undo kept the dotted stroke').toBe('2 3')
        expect(await edgePathD(edgeId), 'the arrow still has a path after Ctrl+Z').not.toBe('')

        // The agent clears the stroke with the pane clean: the file keeps the tone alone,
        // and the reloaded pane draws the arrow solid.
        await expect(pane.getByTestId('diagram-dirty-dot')).toHaveCount(0)
        await mcp.call('draw_canvas', {
          folder,
          ops: [{ op: 'update_edge', id: edgeId, style: { stroke: null } }]
        })
        expect(styleOf(onDisk(), edgeId)).toEqual({ tone: 'amber' })
        await reloadBoard()
        await expect.poll(() => edgeStroke(edgeId), 'the reloaded arrow is amber').toBe(warning)
        expect(await edgeDash(edgeId), 'the reloaded arrow is solid').toBeNull()
        await expect(undo, 'a reloaded board has nothing to undo').toBeDisabled()

        // `accent` is not an arrow tone: the verb refuses it and the file is untouched.
        const before = readFileSync(boardPath, 'utf8')
        const refusal = await mcp.callRefused('draw_canvas', {
          folder,
          ops: [{ op: 'update_edge', id: edgeId, style: { tone: 'accent' } }]
        })
        expect(refusal).toMatch(/^BAD_PROPS/)
        expect(readFileSync(boardPath, 'utf8'), 'a refused call leaves the file alone').toBe(before)

        // A mixed selection (the arrow and box A) offers only what both take: tone and
        // stroke, plus Layers.
        await clickEdge(edgeId)
        const a = await ownPoint(idOf.A)
        await page.keyboard.down('Shift')
        await page.mouse.click(a.x, a.y)
        await page.keyboard.up('Shift')
        await expect
          .poll(selectedIds, 'the arrow and A are selected')
          .toEqual([edgeId, idOf.A].sort())
        if (!(await pane.getByTestId('canvas-layers').isVisible()))
          await pane.getByTestId('canvas-properties-toggle').click()
        await expect(pane.getByTestId('canvas-layers')).toBeVisible()
        // Canvas shapes S-3: the box's border moves too, so motion is shared with the arrow.
        expect(await groupKeys(), 'a mixed selection offers tone, stroke and motion').toEqual([
          'motion',
          'stroke',
          'tone'
        ])
        await expect(option('tone', 'accent')).toHaveCount(0)
      })
    } catch (err) {
      failed = true
      await page?.screenshot({ path: testInfo.outputPath('failure.png') }).catch(() => {})
      throw err
    } finally {
      await app
        .context()
        .tracing.stop(failed ? { path: testInfo.outputPath('trace.zip') } : undefined)
        .catch(() => {})
    }
  })
})

// ── Labels stay inside their shapes (canvas map S-1) ──────────────────────────

/** `n` boxes in one tall column: a board that Fit to view fits by its height. */
function column(n: number, name = 'Step'): Record<string, unknown>[] {
  return Array.from({ length: n }, (_, i) => ({
    op: 'add_node',
    shape: 'box',
    x: 0,
    y: i * 180,
    width: 132,
    height: 52,
    label: `${name} ${i + 1}`
  }))
}

/** Each box's drawn outline in `pane`; the `<g>` around it also holds the invisible ports. */
function outlinesOf(pane: Locator): Promise<Box[]> {
  return pane.locator('g.x6-node > rect').evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    })
  )
}

type Margins = Record<'top' | 'left' | 'right' | 'bottom', number>

/** The room left around the board's boxes; `top` is measured from the toolbar and its hint. */
async function fitMargins(pane: Locator): Promise<Margins> {
  const bar = (await pane.getByTestId('canvas-toolbar').boundingBox()) as Box
  const body = (await pane.getByTestId('diagram-canvas-host').boundingBox()) as Box
  const boxes = await outlinesOf(pane)
  return {
    top: Math.min(...boxes.map((b) => b.y)) - (bar.y + bar.height),
    left: Math.min(...boxes.map((b) => b.x)) - body.x,
    right: body.x + body.width - Math.max(...boxes.map((b) => b.x + b.width)),
    bottom: body.y + body.height - Math.max(...boxes.map((b) => b.y + b.height))
  }
}

/** Room enough to wrap in full. */
const ROOMY = {
  box: { width: 220, height: 110 },
  ellipse: { width: 240, height: 130 },
  diamond: { width: 300, height: 170 }
} as const
const CRAMPED = {
  box: { width: 72, height: 36 },
  ellipse: { width: 100, height: 60 },
  diamond: { width: 100, height: 64 }
} as const
type Kind = keyof typeof ROOMY
type Align = 'left' | 'center' | 'right'
const KINDS: Kind[] = ['box', 'ellipse', 'diamond']
const ALIGNS: Align[] = ['left', 'center', 'right']

interface LabelCase {
  kind: Kind
  align: Align
  label: string
  width: number
  height: number
  /** Whether the whole label fits, or ends in an ellipsis. */
  fits: boolean
}

const LONG = 'Review the findings with the operator before any file changes'
const HUGE =
  'Collect every failing check, rerun it alone, read the log, and only then decide whether the change or the check is wrong'

const CASES: LabelCase[] = [
  ...KINDS.flatMap((kind) =>
    ALIGNS.map((align) => ({
      kind,
      align,
      label: `${align} ${kind}: ${LONG}`,
      ...ROOMY[kind],
      fits: true
    }))
  ),
  ...KINDS.map((kind) => ({
    kind,
    align: 'center' as Align,
    label: `${kind}: ${HUGE}`,
    ...CRAMPED[kind],
    fits: false
  })),
  // A line break already in the label is kept; a word wider than the area breaks.
  {
    kind: 'box',
    align: 'left',
    label: 'First line\nSecond line',
    width: 220,
    height: 110,
    fits: true
  },
  {
    kind: 'box',
    align: 'center',
    label: 'a_very_long_identifier_without_any_space_in_it_at_all',
    width: 180,
    height: 100,
    fits: true
  },
  // Too small for even one line of its own: one line still draws.
  { kind: 'box', align: 'center', label: 'Extra large text', width: 48, height: 32, fits: false }
]

/** The cases laid out on a grid, four to a row. */
function caseOps(cases: LabelCase[]): Record<string, unknown>[] {
  return cases.map((c, i) => ({
    op: 'add_node',
    shape: c.kind,
    x: (i % 4) * 330,
    y: Math.floor(i / 4) * 200,
    width: c.width,
    height: c.height,
    label: c.label,
    ...(c.align === 'center' ? {} : { style: { align: c.align } })
  }))
}

interface Drawn {
  lines: string[]
  rects: Box[]
  body: Box
  title: string | null
}

/** What is really painted for node `id`: each drawn line with its screen box, and the outline's. */
async function drawnLabel(id: string): Promise<Drawn> {
  return page.evaluate((id) => {
    const g = document.querySelector(
      `[data-testid="diagram-pane"] g.x6-node[data-cell-id="${id}"]`
    )!
    const box = (el: Element): { x: number; y: number; width: number; height: number } => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    }
    const text = g.querySelector(':scope > text')!
    const spans = Array.from(text.querySelectorAll('tspan.v-line')).filter(
      (t) => !t.classList.contains('v-empty-line')
    )
    return {
      lines: spans.map((t) => (t.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\n$/, '')),
      rects: spans.map(box),
      body: box(g.querySelector(':scope > rect, :scope > ellipse, :scope > polygon')!),
      title: g.getAttribute('title') ?? g.getAttribute('data-harnu-title')
    }
  }, id)
}

const squeeze = (s: string): string => s.replace(/\s+/g, '')

/** Every corner of every drawn line is inside the outline, and inside the usable area. */
function geometryProblems(c: LabelCase, d: Drawn, zoom: number): string[] {
  const out: string[] = []
  const { x, y, width: w, height: h } = d.body
  const cx = x + w / 2
  const cy = y + h / 2
  const slack = 1
  const area =
    c.kind === 'box'
      ? { l: x + 12 * zoom, r: x + w - 12 * zoom }
      : c.kind === 'ellipse'
        ? { l: cx - 0.35 * w, r: cx + 0.35 * w }
        : { l: cx - 0.25 * w, r: cx + 0.25 * w }
  // A shape smaller than one line still draws it, so only the outline's width binds there.
  const tiny = c.width <= 48
  d.rects.forEach((r, i) => {
    const line = `line ${i + 1} "${d.lines[i]}"`
    for (const [px, py] of [
      [r.x + slack, r.y + slack],
      [r.x + r.width - slack, r.y + slack],
      [r.x + slack, r.y + r.height - slack],
      [r.x + r.width - slack, r.y + r.height - slack]
    ]) {
      const dx = Math.abs(px - cx) / (w / 2)
      const dy = Math.abs(py - cy) / (h / 2)
      const inside =
        c.kind === 'ellipse'
          ? dx * dx + dy * dy <= 1
          : c.kind === 'diamond'
            ? dx + dy <= 1
            : dx <= 1 && dy <= 1
      if (!inside) {
        out.push(`${line} leaves the outline`)
        break
      }
    }
    if (tiny) return
    if (r.x < area.l - slack || r.x + r.width > area.r + slack)
      out.push(`${line} leaves the usable area`)
    if (c.align === 'center' && Math.abs(r.x + r.width / 2 - cx) > 2)
      out.push(`${line} is not centred`)
  })
  if (c.align === 'left' && Math.abs(Math.min(...d.rects.map((r) => r.x)) - area.l) > 2)
    out.push('left-aligned text is not on the area’s left edge')
  if (c.align === 'right' && Math.abs(Math.max(...d.rects.map((r) => r.x + r.width)) - area.r) > 2)
    out.push('right-aligned text is not on the area’s right edge')
  return out
}

/** Everything wrong with how `c` is drawn on node `id`; empty when it is right. */
async function labelProblems(id: string, c: LabelCase): Promise<string[]> {
  const d = await drawnLabel(id)
  if (d.lines.length === 0) return ['nothing is drawn']
  const out = geometryProblems(c, d, await viewScale())
  const shown = squeeze(d.lines.join(''))
  const whole = squeeze(c.label)
  if (c.fits) {
    if (shown !== whole) out.push(`draws "${d.lines.join(' / ')}", not the whole label`)
    if (d.title !== null) out.push('has a tooltip though nothing is cut')
  } else {
    if (!d.lines.at(-1)!.endsWith('…')) out.push('cut without an ellipsis')
    if (!whole.startsWith(shown.replace(/…$/, ''))) out.push(`draws "${d.lines.join(' / ')}"`)
    if (d.title !== c.label) out.push(`tooltip is ${JSON.stringify(d.title)}, not the whole label`)
  }
  return out
}

async function expectLabelRight(id: string, c: LabelCase, when: string): Promise<void> {
  await expect
    .poll(() => labelProblems(id, c), `${when}: ${c.kind} ${c.align} "${c.label.slice(0, 40)}"`)
    .toEqual([])
}

test.describe('canvas boards: labels and fit (canvas map S-1)', () => {
  test.beforeEach(async () => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-ci-canvas-'))
    folder = mkdtempSync(join(realTmpdir(), 'harnu-ci-board-'))
    seedTranscript(userData, folder)
    app = await launchApp({ userData })
    page = await app.firstWindow()
  })

  test.afterEach(async () => {
    // `exit`, not `close`: a board left with unsaved edits would raise the quit confirmation.
    // `close` on the process fires once it and every helper holding its pipes have ended, so
    // nothing is still writing into the folders removed below.
    const child = app?.process()
    if (child && child.exitCode === null) {
      const ended = new Promise<void>((resolve) => child.once('close', () => resolve()))
      await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
      await ended
    }
    // The app's `claude -p /usage` probe can outlive it and write into the profile while it is
    // being removed, so the removal is retried until nothing lands in between.
    await expect(() => {
      if (userData) rmSync(userData, { recursive: true, force: true })
      if (folder) rmSync(folder, { recursive: true, force: true })
    }).toPass({ timeout: 20_000 })
  })

  test('labels stay inside every shape', async () => {
    test.setTimeout(120_000)
    // A far-left marker keeps the first column out from under the properties panel.
    const marker = { op: 'add_node', shape: 'box', x: -600, y: 0, width: 48, height: 32 }
    const ids = await openSeededBoard([...caseOps(CASES), marker])
    const pane = page.getByTestId('diagram-pane')
    const rename = pane.getByTestId('diagram-rename-input')
    await resizeWindow(1600, 900)
    await pane.getByRole('button', { name: 'Fit to view' }).click()
    await expectStableGeometry(ids[0])

    await test.step('as drawn: every shape, every alignment', async () => {
      for (const [i, c] of CASES.entries()) await expectLabelRight(ids[i], c, 'as drawn')
      // The long ones really wrapped, rather than happening to fit on one line.
      for (let i = 0; i < 9; i++) expect((await drawnLabel(ids[i])).lines.length).toBeGreaterThan(1)
      expect((await drawnLabel(ids[12])).lines).toEqual(['First line', 'Second line'])
    })

    await test.step('the app tooltip shows the whole text of a cut label', async () => {
      const at = await ownPoint(ids[9])
      await page.mouse.move(at.x, at.y)
      await expect(page.getByTestId('app-tooltip')).toHaveText(CASES[9].label)
      await page.mouse.move(0, 0)
      await expect(page.getByTestId('app-tooltip')).toHaveCount(0)
    })

    for (const index of [0, 3, 6]) {
      const c = CASES[index]
      const id = ids[index]
      await test.step(`${c.kind}: resize, rename and undo wrap again`, async () => {
        const zoom = await viewScale()
        const at = await ownPoint(id)
        await page.mouse.click(at.x, at.y)
        const handle = pane.locator('.x6-widget-transform-resize[data-position="bottom-right"]')
        await expect(handle).toBeVisible()
        const h = centre((await handle.boundingBox()) as Box)
        await drag(h, { x: h.x - (c.width - 100) * zoom, y: h.y - (c.height - 64) * zoom })
        const before = (await drawnLabel(id)).body.width
        expect(before, 'the node shrank').toBeLessThan((c.width - 40) * zoom)
        await expectLabelRight(id, { ...c, width: 100, height: 64, fits: false }, 'resized smaller')

        await page.keyboard.press('Control+z')
        await expectLabelRight(id, c, 'resize undone')

        const p = await ownPoint(id)
        await page.mouse.dblclick(p.x, p.y)
        await expect(rename).toBeFocused()
        await expect(rename, 'the name field holds the label, not the wrapped lines').toHaveValue(
          c.label
        )
        const renamed = { ...c, label: `renamed ${c.kind}: ${HUGE} ${HUGE} ${HUGE}`, fits: false }
        await rename.fill(renamed.label)
        await rename.press('Enter')
        await expectLabelRight(id, renamed, 'renamed')

        await page.keyboard.press('Control+z')
        await expectLabelRight(id, c, 'rename undone')
        // Clear the selection so the next shape starts with no handles on screen.
        await page.keyboard.press('Escape')
      })
    }
  })

  test('a board first shown from behind a tab is fitted then, and only then', async () => {
    await openSeededBoard(column(6))
    const drawBoard = (name: string, ops: Record<string, unknown>[]): Promise<unknown> =>
      mcp.call('draw_canvas', { folder, path: `.harnu/out/canvas/${name}.harnucanvas.json`, ops })
    // Two boards in a row: the second joins behind the first, which its group goes on showing.
    await drawBoard('front', column(6, 'Front'))
    await drawBoard('behind', column(6, 'Behind'))

    const tab = (name: string): Locator => page.getByRole('tab', { name: `${name}.harnucanvas` })
    const behind = page.getByTestId('diagram-pane').filter({
      has: page.locator('g.x6-node', { hasText: 'Behind 1' })
    })
    await expect(tab('behind'), 'the second board is behind a tab').toHaveAttribute(
      'aria-selected',
      'false'
    )
    await expect(behind.locator('g.x6-node')).toHaveCount(6)
    // An agent writes to it before anyone has looked: the first fit must take that in.
    await drawBoard('behind', [
      { op: 'add_node', shape: 'box', x: 0, y: 1080, width: 132, height: 52, label: 'Behind 7' }
    ])
    await expect(behind.locator('g.x6-node')).toHaveCount(7)

    const nodeRects = (): Promise<Box[]> => outlinesOf(behind)
    const expectInView = async (when: string): Promise<void> => {
      await expect
        .poll(async () => Math.min(...Object.values(await fitMargins(behind))), when)
        .toBeGreaterThanOrEqual(39)
    }

    await test.step('shown for the first time: every node in view, below the toolbar', async () => {
      await tab('behind').click()
      await expect(behind).toBeVisible()
      await expectInView('first shown')
    })

    await test.step('a board the operator zoomed is not fitted again', async () => {
      await behind.getByRole('button', { name: /zoom in/i }).click()
      const zoomed = await nodeRects()
      await tab('front').click()
      await expect(behind).toBeHidden()
      await tab('behind').click()
      await expect(behind).toBeVisible()
      await expect.poll(nodeRects).toEqual(zoomed)
    })

    await test.step('an agent’s write while it is behind keeps the viewport', async () => {
      const [first] = await nodeRects()
      await tab('front').click()
      await drawBoard('behind', [
        { op: 'add_node', shape: 'box', x: 300, y: 0, width: 132, height: 52, label: 'Behind 8' }
      ])
      await tab('behind').click()
      await expect(behind.locator('g.x6-node')).toHaveCount(8)
      await expect.poll(async () => (await nodeRects())[0]).toEqual(first)
    })
  })

  // Canvas map S-2 on top of the fit above: a frame is sized and the arrows are routed while the
  // pane has no size, and the first show must not leave either of them wrong.
  test('a framed board first shown from behind a tab is fitted and routed', async () => {
    await openSeededBoard(column(6))
    const drawBoard = (name: string, ops: Record<string, unknown>[]) =>
      mcp.call('draw_canvas', { folder, path: `.harnu/out/canvas/${name}.harnucanvas.json`, ops })
    const added = (res: Record<string, unknown>): string[] =>
      (res.applied as { id: string }[]).map((a) => a.id)

    await drawBoard('front', column(6, 'Front'))
    const boxes = added(await drawBoard('behind', column(6, 'Behind')))
    const tab = (name: string): Locator => page.getByRole('tab', { name: `${name}.harnucanvas` })
    const behind = page.getByTestId('diagram-pane').filter({
      has: page.locator('g.x6-node', { hasText: 'Behind 1' })
    })
    await expect(tab('behind')).toHaveAttribute('aria-selected', 'false')
    await expect(behind.locator('g.x6-node')).toHaveCount(6)
    const [, ...arrows] = added(
      await drawBoard('behind', [
        { op: 'add_node', shape: 'frame', label: 'A phase', props: { around: boxes.slice(0, 3) } },
        { op: 'add_edge', source: boxes[0], target: boxes[3], label: 'skip' },
        { op: 'add_edge', source: boxes[5], target: boxes[0], label: 'again' }
      ])
    )
    await expect(behind.locator('g.x6-node')).toHaveCount(7)
    await expect(behind.locator('g.x6-edge')).toHaveCount(2)

    await tab('behind').click()
    await expect(behind).toBeVisible()
    await expect
      .poll(async () => Math.min(...Object.values(await fitMargins(behind))), 'first shown')
      .toBeGreaterThanOrEqual(39)

    const lines = (): Promise<(string | null)[]> =>
      Promise.all(
        arrows.map((id) =>
          behind.locator(`g.x6-edge[data-cell-id="${id}"] path`).nth(1).getAttribute('d')
        )
      )
    const firstShown = await lines()
    // A colour change redraws the board in view and moves nothing.
    const fill = behind.locator(`g.x6-node[data-cell-id="${boxes[1]}"] > rect`)
    const plain = await fill.getAttribute('fill')
    await drawBoard('behind', [{ op: 'update_node', id: boxes[1], style: { tone: 'blue' } }])
    await expect(fill).not.toHaveAttribute('fill', plain!)
    await expect
      .poll(lines, 'the arrows routed out of sight are the ones drawn in view')
      .toEqual(firstShown)
  })

  test('wrapping never reaches the file', async () => {
    const cases = CASES.filter((c) => c.align !== 'center' || !c.fits).slice(0, 8)
    const ops = [
      ...caseOps(cases),
      { op: 'add_node', shape: 'box', x: 1320, y: 420, width: 132, height: 52, label: 'Move me' }
    ]
    const ids = await openSeededBoard(ops)
    // The board on screen is wrapped: without that, an unchanged file would prove nothing.
    for (const [i, c] of cases.entries()) await expectLabelRight(ids[i], c, 'opened')
    expect((await drawnLabel(ids[0])).lines.length).toBeGreaterThan(1)

    const before = readFileSync(boardPath, 'utf8')
    const mover = ids[ids.length - 1]
    const at = await ownPoint(mover)
    await drag(at, { x: at.x - 40, y: at.y + 24 })
    await saveAndRead()
    const after = readFileSync(boardPath, 'utf8')

    const moved = (JSON.parse(after) as SavedDoc).nodes.find((n) => n.id === mover)!
    const expected = JSON.parse(before) as SavedDoc & { meta: { updatedAt?: string } }
    const node = expected.nodes.find((n) => n.id === mover)!
    expect([moved.x, moved.y], 'the node moved').not.toEqual([node.x, node.y])
    node.x = moved.x
    node.y = moved.y
    expected.meta.updatedAt = (JSON.parse(after) as typeof expected).meta.updatedAt
    expect(JSON.parse(after), 'only the position and the update time changed').toEqual(expected)
    const changed = after.split('\n').filter((line, i) => line !== before.split('\n')[i])
    expect(after.split('\n')).toHaveLength(before.split('\n').length)
    for (const line of changed) expect(line).toMatch(/"(x|y|updatedAt)":/)
  })

  test('fit clears the toolbar', async () => {
    const ids = await openSeededBoard(column(6))
    const pane = page.getByTestId('diagram-pane')
    const fit = pane.getByRole('button', { name: 'Fit to view' })

    const margins = (): Promise<Margins> => fitMargins(pane)
    const expectClear = async (when: string): Promise<void> => {
      await expect
        .poll(async () => Math.min(...Object.values(await margins())), `${when}: 40px all round`)
        .toBeGreaterThanOrEqual(39)
      const m = await margins()
      // A tall board is fitted by its height, so it sits tight against both margins.
      expect(Math.abs(m.top - 40), `${when}: top margin ${m.top}`).toBeLessThanOrEqual(2)
      expect(Math.abs(m.bottom - 40), `${when}: bottom margin ${m.bottom}`).toBeLessThanOrEqual(2)
    }
    /** Whether the toolbar sits under the zoom cluster rather than beside it. */
    const ownRow = async (): Promise<boolean> => {
      const bar = (await pane.getByTestId('canvas-toolbar').boundingBox()) as Box
      const zoom = (await pane.getByTestId('diagram-zoom').boundingBox()) as Box
      return bar.y >= zoom.y + zoom.height
    }

    await test.step('on first open', async () => {
      await expect(pane.getByTestId('canvas-tool-hint')).toBeVisible()
      await expectClear('first open')
    })

    await test.step('narrow pane: the toolbar has its own row', async () => {
      // 800px is the narrowest the window goes.
      await resizeWindow(800, 758)
      await expect.poll(ownRow).toBe(true)
      await fit.click()
      await expectClear('narrow')
    })

    await test.step('first open in a narrow pane', async () => {
      await page.getByRole('button', { name: /close/i }).first().click()
      await expect(pane).toHaveCount(0)
      const redrawn = await mcp.call('draw_canvas', {
        folder,
        ops: [{ op: 'update_node', id: ids[0], label: 'Step one' }]
      })
      expect(redrawn.opened).toBe(true)
      // It joins the folder's tabs behind the Folder View; the folder row brings it on screen.
      await page.getByText(basename(folder), { exact: true }).first().click()
      await expect(pane).toBeVisible()
      await expect(pane.locator('g.x6-node')).toHaveCount(6)
      expect(await ownRow()).toBe(true)
      await expectClear('narrow, first open')
    })

    await test.step('wide pane: the toolbar shares the row with the zoom cluster', async () => {
      await resizeWindow(1600, 758)
      await expect.poll(ownRow).toBe(false)
      await fit.click()
      await expectClear('wide')
    })

    await test.step('a board too large for the minimum zoom is centred at 20%', async () => {
      await mcp.call('draw_canvas', {
        folder,
        ops: [
          { op: 'clear' },
          { op: 'add_node', shape: 'box', x: 0, y: 0, width: 132, height: 52, label: 'One' },
          {
            op: 'add_node',
            shape: 'box',
            x: 20000,
            y: 12000,
            width: 132,
            height: 52,
            label: 'Far'
          }
        ]
      })
      await expect(pane.locator('g.x6-node')).toHaveCount(2)
      await fit.click()
      await expect(pane.getByTestId('diagram-zoom')).toHaveText('20%')
      const body = (await pane.getByTestId('diagram-canvas-host').boundingBox()) as Box
      await expect
        .poll(async () => {
          const boxes = Object.values(await allNodeBoxes())
          const midX =
            (Math.min(...boxes.map((b) => b.x)) + Math.max(...boxes.map((b) => b.x + b.width))) / 2
          const midY =
            (Math.min(...boxes.map((b) => b.y)) + Math.max(...boxes.map((b) => b.y + b.height))) / 2
          return Math.max(Math.abs(midX - centre(body).x), Math.abs(midY - centre(body).y))
        })
        .toBeLessThanOrEqual(2)
    })
  })
})

// ── Helpers ───────────────────────────────────────────────────────────────────

/** The four boxes the tool steps run on, as `draw_canvas` ops. */
const SEED_OPS: Record<string, unknown>[] = SEED.map((s) => ({
  op: 'add_node',
  shape: 'box',
  x: s.x,
  y: s.y,
  width: BOX_W,
  height: BOX_H,
  label: s.key
}))

/** Resize the window's content and wait for the page to have it. */
async function resizeWindow(width: number, height: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
    [width, height]
  )
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
}

/**
 * Wait for the window, seed the board through MCP, and bring its pane on screen. Returns the
 * node ids in the order of `ops` (the file keeps that order).
 */
async function openSeededBoard(ops = SEED_OPS): Promise<string[]> {
  // The window is created hidden and shows itself on `ready-to-show`. A hidden window
  // produces no frames, and Playwright's actionability checks wait on frames, so nothing
  // is touched before the app has shown it at its default 1280×800.
  await expect
    .poll(
      () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()),
      { timeout: STARTUP_TIMEOUT }
    )
    .toBe(true)

  // `firstWindow()` can hand back the page before `loadFile` commits (an `about:blank` has a
  // visible body too), and a `page.evaluate` then dies with the navigation. The app's own UI
  // is the real "loaded" signal. It is also the bridge's: the renderer tells main it may
  // actuate (`renderer:ready`, which `draw_canvas` needs to open its pane) at the end of
  // `sessions.init()`, synchronously after the folder model loads — so the seeded folder's
  // sidebar row being on screen proves the command bridge is live. Calling the verb any
  // earlier answers `opened: false`.
  const folderRow = page.getByText(basename(folder), { exact: true }).first()
  await expect(folderRow).toBeVisible({ timeout: STARTUP_TIMEOUT })
  await expect
    .poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight]), {
      timeout: STARTUP_TIMEOUT
    })
    .toEqual([WIDTH, HEIGHT])
  // The gestures below are fractions of the pane, written for the pane this window left beside
  // the 300px Fleet rail and its 6px divider, under the 42px Topbar. The rail and the Topbar are
  // gone (tabs shell S-10), so the window gives those pixels back and the canvas pane keeps the
  // size the spec was written for.
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
    [WIDTH - 306, HEIGHT - 42]
  )
  await expect
    .poll(() => page.evaluate(() => window.innerWidth), { timeout: STARTUP_TIMEOUT })
    .toBe(WIDTH - 306)
  await expect
    .poll(
      () => page.evaluate(() => new Promise<boolean>((r) => requestAnimationFrame(() => r(true)))),
      { timeout: STARTUP_TIMEOUT }
    )
    .toBe(true)

  const status = (await page.evaluate(() =>
    (
      window as unknown as { api: { mcpSetEnabled(v: boolean): Promise<unknown> } }
    ).api.mcpSetEnabled(true)
  )) as { enabled: boolean; port: number }
  expect(status.enabled).toBe(true)
  const cfg = JSON.parse(readFileSync(join(userData, 'harnu.mcp.json'), 'utf8')) as {
    mcpServers: Record<string, { headers?: Record<string, string> }>
  }
  const token = String(cfg.mcpServers.harnu?.headers?.Authorization ?? '').replace(/^Bearer /, '')
  expect(token).not.toBe('')
  mcp = await connectMcp(status.port, token)

  await mcp.call('adopt_folder', { folder })
  // The fleet model scans `~/.claude/projects` asynchronously after boot; until it has, the
  // seeded folder is not a session folder yet and `draw_canvas` could not open its pane.
  await expect
    .poll(async () => JSON.stringify(await mcp.call('get_fleet', {})), {
      timeout: STARTUP_TIMEOUT
    })
    .toContain(`"folderAlias":"${basename(folder)}"`)
  const drawn = await mcp.call('draw_canvas', { folder, ops })
  expect(drawn.ok).toBe(true)
  expect(drawn.nodeCount).toBe(ops.length)
  expect(drawn.opened, 'draw_canvas opened the pane').toBe(true)
  boardPath = String(drawn.path)
  const seeded = JSON.parse(readFileSync(boardPath, 'utf8')) as SavedDoc
  expect(
    seeded.nodes.map((n) => n.label ?? ''),
    'the saved labels are the seeded ones, in order'
  ).toEqual(ops.map((o) => o.label ?? ''))
  for (const n of seeded.nodes) idOf[n.label ?? ''] = n.id
  const ids = seeded.nodes.map((n) => n.id)

  // `draw_canvas` opened the pane in the folder's stack without selecting the folder;
  // selecting it (a real click on its sidebar row) puts the stack on screen.
  await folderRow.click()
  const pane = page.getByTestId('diagram-pane')
  await expect(pane).toBeVisible({ timeout: STARTUP_TIMEOUT })
  await expect(pane.getByTestId('canvas-toolbar')).toBeVisible({ timeout: STARTUP_TIMEOUT })
  await expect(pane.locator('g.x6-node')).toHaveCount(ops.length, { timeout: STARTUP_TIMEOUT })
  await dismissToasts()
  // Toasts stack bottom-right. That corner used to be the Fleet rail; it is the canvas pane now,
  // so each later "Canvas saved" would swallow a gesture. Nothing below reads a toast.
  await page.addStyleTag({
    content: '[role="region"][aria-live="polite"] { display: none !important; }'
  })
  // The pane settles (first-open fit) before any geometry is measured.
  await expectStableGeometry(ids[0])
  return ids
}

/**
 * Close every toast on screen. A fresh profile gets the sticky first-run "Harnu mod"
 * disclosure (`timeoutMs: 0`) in the bottom-right corner, and in CI's layout it lies over
 * the lower right of the canvas pane, so a gesture aimed there would land on the toast.
 * Whether it overlaps depends on the machine's layout, which is why this is not a wait for
 * one specific toast: it clears whatever is showing.
 */
async function dismissToasts(): Promise<void> {
  const dismiss = page
    .locator('[role="region"][aria-live="polite"]')
    .getByRole('button', { name: 'Dismiss', exact: true })
  while ((await dismiss.count()) > 0) await dismiss.first().click()
  await expect(dismiss).toHaveCount(0)
}

/**
 * One interactive CLI session whose cwd is `folder`, in the shape `claude` writes, so the
 * folder is a known session folder (the caller of `draw_canvas` always runs in one).
 */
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

/** A real, stepped left-button drag: X6 needs the moves in between to see a drag at all. */
async function drag(from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 12 })
  await page.mouse.up()
}

/** X6's current zoom: the screen scale of its viewport group (world unit → CSS px). */
async function viewScale(): Promise<number> {
  const scale = await page.evaluate(() => {
    const vp = document.querySelector(
      '[data-testid="diagram-pane"] .x6-graph-svg-viewport'
    ) as SVGGraphicsElement | null
    return vp?.getCTM()?.a ?? 0
  })
  expect(scale, 'the X6 viewport has a scale').toBeGreaterThan(0)
  return scale
}

async function nodeBox(id: string): Promise<Box> {
  const box = await page
    .getByTestId('diagram-pane')
    .locator(`g.x6-node[data-cell-id="${id}"]`)
    .boundingBox()
  expect(box, `node ${id} on screen`).not.toBeNull()
  return box as Box
}

async function allNodeBoxes(): Promise<Record<string, Box>> {
  return page.evaluate(() => {
    const out: Record<string, { x: number; y: number; width: number; height: number }> = {}
    document.querySelectorAll('[data-testid="diagram-pane"] g.x6-node').forEach((el) => {
      const r = el.getBoundingClientRect()
      out[el.getAttribute('data-cell-id') ?? ''] = {
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height
      }
    })
    return out
  })
}

/** The `data-cell-id` of every node in DOM order: the real paint order, bottom → top. */
async function paintOrder(): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid="diagram-pane"] g.x6-node')).map(
      (el) => el.getAttribute('data-cell-id') ?? ''
    )
  )
}

async function selectedIds(): Promise<string[]> {
  const ids = await page
    .getByTestId('diagram-pane')
    .locator('.x6-widget-selection-box')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-cell-id') ?? ''))
  return ids.sort()
}

/** Poll until a node's screen box stops changing (window re-layout, first-open fit). */
async function expectStableGeometry(id: string): Promise<void> {
  // X6 time-slices view rendering, so `any node is on screen` does not mean THIS one is:
  // wait for its view before measuring it (a bare `nodeBox` throws while it is missing).
  await expect(
    page.getByTestId('diagram-pane').locator(`g.x6-node[data-cell-id="${id}"]`),
    `node ${id} is rendered`
  ).toHaveCount(1)
  // A view X6 is rebuilding has no box for a moment (`boundingBox()` is null); that is "not
  // settled yet", not a failure, so it is read here and not through `nodeBox`, which throws.
  let last = ''
  await expect
    .poll(async () => {
      const box = await page
        .getByTestId('diagram-pane')
        .locator(`g.x6-node[data-cell-id="${id}"]`)
        .boundingBox()
      const now = JSON.stringify(box)
      const same = box !== null && now === last
      last = now
      return same
    }, `node ${id} has a box and it stops changing`)
    .toBe(true)
}

/**
 * Prove FROM DISK that the board still holds exactly the seeded nodes and no edge. Save is
 * a no-op on a clean board (`save()` returns early unless dirty), so this presses Ctrl+S
 * anyway: a gesture that wrongly created a node made the board dirty, the press writes that
 * node, and the read below fails naming the step. A clean board leaves the file as seeded.
 */
async function expectSavedBoardIsSeed(when: string): Promise<void> {
  await page.keyboard.press('Control+s')
  await expect(page.getByTestId('diagram-pane').getByTestId('diagram-dirty-dot')).toHaveCount(0)
  const doc = JSON.parse(readFileSync(boardPath, 'utf8')) as SavedDoc
  expect(doc.nodes.map((n) => n.id).sort(), `${when}: saved nodes are exactly the seed`).toEqual(
    SEED.map((s) => idOf[s.key]).sort()
  )
  expect(doc.edges, `${when}: saved edges`).toEqual([])
}

/** Ctrl+S, wait for the dirty dot to clear, and read the board back from disk. */
async function saveAndRead(): Promise<SavedDoc> {
  const pane = page.getByTestId('diagram-pane')
  await expect(pane.getByTestId('diagram-dirty-dot')).toBeVisible()
  await page.keyboard.press('Control+s')
  await expect(pane.getByTestId('diagram-dirty-dot')).toHaveCount(0)
  return JSON.parse(readFileSync(boardPath, 'utf8')) as SavedDoc
}

/**
 * A point of node `id` that is the node itself on screen: no other cell, panel or toolbar over it. Scanned on a lattice
 * of its box, so a node an earlier step placed (or the properties panel) over the centre is aimed around, not hit.
 */
async function ownPoint(id: string): Promise<{ x: number; y: number }> {
  const box = await nodeBox(id)
  const point = await page.evaluate(
    ({ id, box }) => {
      for (const fy of [0.5, 0.3, 0.7, 0.15, 0.85])
        for (const fx of [0.5, 0.7, 0.85, 0.3, 0.15]) {
          const x = box.x + box.width * fx
          const y = box.y + box.height * fy
          const cell = document.elementFromPoint(x, y)?.closest('g.x6-cell')
          if (cell?.getAttribute('data-cell-id') === id) return { x, y }
        }
      return null
    },
    { id, box }
  )
  expect(point, `a point of node ${id} that nothing covers`).not.toBeNull()
  return point as { x: number; y: number }
}

/** A point as spread-able `[x, y]` arguments for `page.mouse`. */
function xy(p: { x: number; y: number }): [number, number] {
  return [p.x, p.y]
}

/**
 * The on-screen size of a node's body element (its first SVG child, as in `bodyStroke`),
 * rounded to the pixel. The body's own box ignores the stroke width, so a style change that
 * leaves the geometry alone leaves this unchanged, and a body collapsed to nothing reads 0×0.
 */
async function bodySize(id: string): Promise<{ width: number; height: number }> {
  return page.evaluate((cellId) => {
    const el = document.querySelector(
      `[data-testid="diagram-pane"] g.x6-node[data-cell-id="${cellId}"] > :first-child`
    )
    const r = el?.getBoundingClientRect()
    return { width: Math.round(r?.width ?? 0), height: Math.round(r?.height ?? 0) }
  }, id)
}

/**
 * The arrow's visible line: the `line` selector's `<path>`, the one that carries the
 * arrowhead (`marker-end`). X6 also draws a wide transparent `wrap` path for hit-testing,
 * which has no marker; the `lines` group around them is a `<g>`.
 */
const EDGE_LINE = 'path[marker-end]'

/** The `stroke` attribute of an arrow's visible line, as X6 painted it. */
async function edgeStroke(id: string): Promise<string | null> {
  return page.evaluate(
    ([cellId, sel]) =>
      document
        .querySelector(`[data-testid="diagram-pane"] g.x6-edge[data-cell-id="${cellId}"] ${sel}`)
        ?.getAttribute('stroke') ?? null,
    [id, EDGE_LINE]
  )
}

/** The `stroke-dasharray` attribute of an arrow's visible line; null when it is solid. */
async function edgeDash(id: string): Promise<string | null> {
  return page.evaluate(
    ([cellId, sel]) =>
      document
        .querySelector(`[data-testid="diagram-pane"] g.x6-edge[data-cell-id="${cellId}"] ${sel}`)
        ?.getAttribute('stroke-dasharray') ?? null,
    [id, EDGE_LINE]
  )
}

/** The `d` attribute of an arrow's visible line; the empty string when it has no path. */
async function edgePathD(id: string): Promise<string> {
  return page.evaluate(
    ([cellId, sel]) =>
      document
        .querySelector(`[data-testid="diagram-pane"] g.x6-edge[data-cell-id="${cellId}"] ${sel}`)
        ?.getAttribute('d') ?? '',
    [id, EDGE_LINE]
  )
}

/**
 * One reading of the screen point half way along an arrow's drawn line, measured on the
 * path itself (not its bounding box, which is off the line for a bent route), plus the
 * id of the cell topmost at that point. `null` while the arrow has no drawn line.
 */
async function edgeHit(id: string): Promise<{ x: number; y: number; owner: string | null } | null> {
  return page.evaluate(
    ([cellId, sel]) => {
      const path = document.querySelector(
        `[data-testid="diagram-pane"] g.x6-edge[data-cell-id="${cellId}"] ${sel}`
      ) as SVGGeometryElement | null
      const ctm = path?.getScreenCTM()
      if (!path || !ctm) return null
      const p = path.getPointAtLength(path.getTotalLength() / 2)
      const x = ctm.a * p.x + ctm.c * p.y + ctm.e
      const y = ctm.b * p.x + ctm.d * p.y + ctm.f
      const top = document.elementFromPoint(x, y)
      return { x, y, owner: top?.closest('g.x6-cell')?.getAttribute('data-cell-id') ?? null }
    },
    [id, EDGE_LINE]
  )
}

/**
 * The screen point half way along an arrow's drawn line, once it can be clicked: the
 * line is drawn, the topmost element there belongs to the arrow (so a layout change that
 * put a node or the panel over it still fails, naming that), and the point is the same in
 * two consecutive readings. X6 draws and re-routes edge views in time-sliced jobs and
 * the board can still be re-laid-out after a reload, so a single reading can be of a path
 * that is about to move (BUG-242); waiting for it to hold still is waiting for the state,
 * not for a delay.
 */
async function edgeMidpoint(id: string): Promise<{ x: number; y: number }> {
  let last = ''
  let found: { x: number; y: number } | undefined
  await expect
    .poll(
      async () => {
        const hit = await edgeHit(id)
        const now = JSON.stringify(hit)
        const settled = hit !== null && hit.owner === id && now === last
        last = now
        if (settled) found = { x: hit.x, y: hit.y }
        return settled
      },
      {
        message: `arrow ${id} has a drawn line whose midpoint is on the arrow (not under something else) and holds still`,
        timeout: STARTUP_TIMEOUT
      }
    )
    .toBe(true)
  return found as { x: number; y: number }
}

/**
 * The `stroke` attribute of a node's body element, as X6 painted it. The body is the
 * node's first SVG child (`<rect>`, `<ellipse>` or `<polygon>`) — X6 leaves no selector
 * attribute in the DOM — and the label `<text>` and the ports come after it.
 */
async function bodyStroke(id: string): Promise<string | null> {
  return page.evaluate(
    (cellId) =>
      document
        .querySelector(
          `[data-testid="diagram-pane"] g.x6-node[data-cell-id="${cellId}"] > :first-child`
        )
        ?.getAttribute('stroke') ?? null,
    id
  )
}
