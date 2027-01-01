import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { launchApp } from './fixtures/launch-app'
import { connectMcp, type McpClient } from './fixtures/mcp-client'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { realTmpdir } from '../../helpers/tmp'

/**
 * Where the canvas arrows work (`docs/specs/2026-12-29-canvas-arrows`) and the canvas shapes work
 * (`docs/specs/2026-12-30-canvas-shapes`) meet, in the BUILT app: each test here needs something of
 * both. Every gesture is made with the real pointer and keyboard, and "saved" is the file on disk.
 * The clipboard is the system's, so run this only on a display of its own
 * (`env -u WAYLAND_DISPLAY xvfb-run -a`), as CI does.
 *
 * Set `HARNU_JOINED_CAPTURES` to a directory to keep pictures of the pane.
 *
 * Requires `VITE_HARNU_E2E=1 npm run build` first. NO `--remote-debugging-port` (see `launch-app.ts`).
 */

const WIDTH = 1600
const HEIGHT = 900
const STARTUP_TIMEOUT = 30_000
const CAPTURES = process.env.HARNU_JOINED_CAPTURES ?? ''

interface Point {
  x: number
  y: number
}
interface Box extends Point {
  width: number
  height: number
}
type Cell = Record<string, unknown> & { id: string }
interface SavedNode extends Box {
  id: string
  label?: string
  props?: Record<string, unknown>
}
interface SavedEdge {
  id: string
  source: string
  target: string
  label?: string
  router?: string
  props?: Record<string, unknown>
}
interface SavedDoc {
  nodes: SavedNode[]
  edges: SavedEdge[]
}
/** A board in a folder of its own. */
interface Board {
  folder: string
  path: string
}

let app: ElectronApplication
let page: Page
let userData: string
let mcp: McpClient
const first: Board = { folder: '', path: '' }
const second: Board = { folder: '', path: '' }

// ── The boards ────────────────────────────────────────────────────────────────

const node = (
  id: string,
  x: number,
  y: number,
  label: string,
  more: Record<string, unknown> = {}
): Cell => ({
  id,
  shape: 'box',
  x,
  y,
  width: 140,
  height: 60,
  label,
  origin: 'agent',
  ...more
})

const edge = (
  id: string,
  source: string,
  target: string,
  more: Record<string, unknown> = {}
): Cell => ({ id, source, target, origin: 'agent', ...more })

const PAIR = [node('n-a', 0, 0, 'Alpha'), node('n-b', 360, 0, 'Beta')]

// ── Specs ─────────────────────────────────────────────────────────────────────

test.describe('canvas: where the shapes and the arrows meet', () => {
  test.beforeAll(async () => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-ci-joined-'))
    for (const board of [first, second]) {
      board.folder = mkdtempSync(join(realTmpdir(), 'harnu-ci-joined-board-'))
      seedTranscript(userData, board.folder)
    }
    app = await launchApp({ userData })
    page = await app.firstWindow()
    await startApp()
    await openBoard(second)
    await openBoard(first)
    // Toasts stack over the lower right of the pane and would swallow a gesture there.
    await page.addStyleTag({
      content:
        '[role="region"][aria-live="polite"] { opacity: 0; pointer-events: none !important; }'
    })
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
      for (const dir of [userData, first.folder, second.folder]) {
        if (dir) rmSync(dir, { recursive: true, force: true })
      }
    }).toPass({ timeout: 20_000 })
  })

  test('a copied arrow keeps its heads, its line, its text and where the text is', async () => {
    test.setTimeout(120_000)
    const nodes = [...PAIR, node('n-c', 0, 240, 'Gamma')]
    const edges = [
      edge('e-1', 'n-a', 'n-b', {
        label: 'reads',
        props: {
          style: { line: 'elbow', startHead: 'circle', endHead: 'diamond' },
          path: { labelAt: 0.3 }
        }
      }),
      edge('e-2', 'n-a', 'n-c', {
        label: 'then',
        props: { style: { line: 'curve', endHead: 'bar' }, path: { labelAt: 0.7 } }
      })
    ]
    await showBoard(first, nodes, edges)
    const lengths = [await lineLength('e-1'), await lineLength('e-2')]

    /** `copies` arrows of each, all as the one they were copied from. */
    const expectCopies = (doc: SavedDoc, copies: number): void => {
      for (const from of edges) {
        const made = doc.edges.filter((e) => e.label === from.label && e.id !== from.id)
        expect(made, `copies of ${from.id}`).toHaveLength(copies)
        for (const copy of made) {
          expect(copy.props, `${from.id}: heads, line and place`).toEqual(from.props)
          expect(copy.router).toBeUndefined()
          expect([copy.source, copy.target]).not.toContain('n-a')
        }
      }
    }

    await test.step('pasted on the same board', async () => {
      await page.keyboard.press('Control+a')
      await page.keyboard.press('Control+c')
      await pointAtCorner()
      await page.keyboard.press('Control+v')
      await expect(arrows()).toHaveCount(4)
      expectCopies(await saveAndRead(first), 1)
    })

    await test.step('duplicated with Ctrl+D', async () => {
      await page.keyboard.press('Escape')
      await page.keyboard.press('Control+a')
      await page.keyboard.press('Control+d')
      await expect(arrows()).toHaveCount(8)
      const doc = await saveAndRead(first)
      for (const from of edges) {
        const made = doc.edges.filter((e) => e.label === from.label)
        expect(made).toHaveLength(4)
        for (const copy of made) expect(copy.props).toEqual(from.props)
      }
    })

    await test.step('pasted on a board of another folder', async () => {
      await showBoard(first, nodes, edges)
      await page.keyboard.press('Control+a')
      await page.keyboard.press('Control+c')
      await showBoard(second, [], [])
      await pointAtMiddle()
      await page.keyboard.press('Control+v')
      await expect(arrows()).toHaveCount(2)
      const doc = await saveAndRead(second)
      expect(doc.edges.map((e) => [e.label, e.props])).toEqual(edges.map((e) => [e.label, e.props]))
      // Drawn as they were: the same two lines, somewhere else.
      for (const [i, from] of edges.entries()) {
        const copy = doc.edges.find((e) => e.label === from.label)!
        await expect
          .poll(async () => Math.abs((await lineLength(copy.id)) - lengths[i]))
          .toBeLessThanOrEqual(1)
        expect(await labelText(copy.id)).toBe(from.label)
      }
      await capture('pasted-in-another-folder')
    })
  })

  test('a scroll keeps what is held or written under the pointer', async () => {
    test.setTimeout(150_000)
    const straight = [
      edge('e-1', 'n-a', 'n-b', {
        label: 'reads',
        props: { style: { line: 'straight' }, path: { labelAt: 0.3 } }
      })
    ]

    await test.step('an end being dragged', async () => {
      await showBoard(first, PAIR, straight)
      await clickLine('e-1', 0.7)
      const dot = pane().locator('[data-testid="canvas-end-dot"][data-end="target"]')
      const to = await blank()
      await page.mouse.move(...xy(centre(await boxOf(dot))))
      await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 10 })
      await settled()
      const gap = await endGap(to)
      await scrollBoard(96, -48)
      await settled()
      await expect.poll(async () => Math.abs((await endGap(to)) - gap)).toBeLessThanOrEqual(1)
      await page.mouse.up()
    })

    await test.step('a text sliding', async () => {
      await showBoard(first, PAIR, straight)
      const goal = await lineAt('e-1', 0.5)
      await page.mouse.move(...xy(centre(await pillBox('e-1'))))
      await page.mouse.down()
      await page.mouse.move(goal.x, goal.y, { steps: 6 })
      const off = async (): Promise<number> => distance(centre(await pillBox('e-1')), goal)
      await expect.poll(off).toBeLessThanOrEqual(2)
      const before = await nodeBox('n-a')
      await page.mouse.wheel(48, 0)
      await expect.poll(async () => (await nodeBox('n-a')).x).toBeCloseTo(before.x - 48, 0)
      await expect.poll(off, 'the text stays under the pointer').toBeLessThanOrEqual(2)
      await page.mouse.up()
      const at = (await saveAndRead(first)).edges[0].props as { path: { labelAt: number } }
      expect(at.path.labelAt, 'the line moved left, so the place went on').toBeGreaterThan(0.6)
    })

    await test.step('a text field of an arrow, through a scroll and a zoom', async () => {
      await showBoard(first, PAIR, straight)
      await page.mouse.dblclick(...xy(centre(await pillBox('e-1'))))
      await expect(field()).toBeFocused()
      /** How far the field is from the place of the text on the line. */
      const off = async (): Promise<number> =>
        distance(centre(await boxOf(field())), await lineAt('e-1', 0.3))
      const was = await off()
      expect(was, 'the field opens where the text is').toBeLessThanOrEqual(4)
      await pointAtCorner()
      await scrollBoard(48, 32)
      await expect(field()).toBeFocused()
      await expect.poll(off, 'the field stays on its arrow').toBeLessThanOrEqual(was + 1.5)

      const scale = await viewScale()
      await page.keyboard.down('Control')
      await page.mouse.wheel(0, -100)
      await page.keyboard.up('Control')
      await expect.poll(viewScale).toBeGreaterThan(scale)
      await expect.poll(off, 'and after a zoom').toBeLessThanOrEqual(was + 2)
      await capture('arrow-field-after-scroll-and-zoom')
      await page.keyboard.press('Control+a')
      await page.keyboard.type('writes')
      await page.keyboard.press('Enter')
      expect((await saveAndRead(first)).edges[0].label).toBe('writes')
    })
  })

  test('a clipboard key in the middle of a drag of an arrow does nothing', async () => {
    test.setTimeout(240_000)
    const nodes = [
      node('n-a', 0, 0, 'Alpha'),
      node('n-b', 360, 0, 'Beta'),
      node('n-c', 360, 240, 'Gamma'),
      node('n-d', 0, 240, 'Kept')
    ]
    const edges = [edge('e-1', 'n-a', 'n-b', { label: 'reads' })]
    const dot = '[data-testid="canvas-end-dot"][data-end="target"]'
    const drags = [
      {
        what: 'an end',
        newArrow: false,
        from: async () => centre(await boxOf(pane().locator(dot))),
        to: async () => centre(await nodeBox('n-c')),
        done: (doc: SavedDoc) => expect(doc.edges.map((e) => e.target)).toEqual(['n-c'])
      },
      {
        what: 'a text',
        newArrow: false,
        from: async () => centre(await pillBox('e-1')),
        to: () => lineAt('e-1', 0.8),
        done: (doc: SavedDoc) => {
          const path = doc.edges[0].props?.path as { labelAt: number } | undefined
          expect(path?.labelAt).toBeCloseTo(0.8, 1)
        }
      },
      {
        what: 'a new arrow',
        newArrow: true,
        from: async () => centre(await nodeBox('n-c')),
        to: async () => centre(await nodeBox('n-d')),
        done: (doc: SavedDoc) =>
          expect(doc.edges.map((e) => [e.source, e.target])).toEqual([
            ['n-a', 'n-b'],
            ['n-c', 'n-d']
          ])
      }
    ]

    for (const drag of drags) {
      // `undefined` is the control: the drag on its own.
      for (const key of [undefined, 'c', 'x', 'v', 'd']) {
        await test.step(`${drag.what}, ${key ? `Ctrl+${key}` : 'no key'}`, async () => {
          await showBoard(first, nodes, edges)
          // The clipboard holds a box, so that Ctrl+V has something to paste.
          await clickShape('n-d')
          await page.keyboard.press('Control+c')
          await page.keyboard.press('Escape')
          if (drag.newArrow) {
            await pane().getByTestId('canvas-tool-arrow').click()
          } else {
            // A box beside the arrow, so that the other three keys would have one to take.
            await clickShape('n-c')
            await page.keyboard.down('Shift')
            await page.mouse.click(...xy(await lineAt('e-1', 0.25)))
            await page.keyboard.up('Shift')
            await expect(pane().locator('.x6-widget-selection-box')).toHaveCount(2)
          }
          const from = await drag.from()
          const to = await drag.to()
          await page.mouse.move(from.x, from.y)
          await page.mouse.down()
          await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 })
          if (key) await page.keyboard.press(`Control+${key}`)
          await page.mouse.move(to.x, to.y, { steps: 6 })
          await page.mouse.up()

          const done = await saveAndRead(first)
          drag.done(done)
          expect(done.nodes.map((n) => n.label)).toEqual(['Alpha', 'Beta', 'Gamma', 'Kept'])

          await page.keyboard.press('Control+z')
          expect((await saveAndRead(first)).edges).toEqual(edges)
          await expect(
            pane().getByTestId('diagram-undo'),
            'the drag was the one step'
          ).toBeDisabled()

          await page.keyboard.press('Escape')
          await page.keyboard.press('v')
          await pointAtCorner()
          await page.keyboard.press('Control+v')
          await expect(pane().locator('g.x6-node')).toHaveCount(5)
          const pasted = (await saveAndRead(first)).nodes.at(-1)!
          expect(pasted.label, 'the clipboard kept what it had').toBe('Kept')
        })
      }
    }
  })

  test('what is being written is kept before a save, an export, a copy and a close', async () => {
    test.setTimeout(240_000)
    const edges = [edge('e-1', 'n-a', 'n-b', { label: 'reads' })]
    const fields = [
      {
        kind: 'a box',
        open: async () => page.mouse.dblclick(...xy(centre(await nodeBox('n-a')))),
        shown: () => cellText('n-a'),
        saved: (doc: SavedDoc) => doc.nodes[0].label
      },
      {
        kind: 'an arrow',
        open: async () => page.mouse.dblclick(...xy(centre(await pillBox('e-1')))),
        shown: () => labelText('e-1'),
        saved: (doc: SavedDoc) => doc.edges[0].label
      }
    ]
    const exportItem = async (name: string): Promise<void> => {
      await pane().getByTestId('diagram-export').click()
      await expect(field(), 'the button leaves the keyboard in the field').toBeFocused()
      await page.getByRole('menuitem', { name, exact: true }).click()
    }

    for (const [i, target] of fields.entries()) {
      const write = async (text: string): Promise<void> => {
        await showBoard(first, PAIR, edges)
        await target.open()
        await expect(field()).toBeFocused()
        await page.keyboard.press('Control+a')
        await page.keyboard.type(text)
      }

      await test.step(`${target.kind}: Ctrl+S`, async () => {
        await write('Saved')
        await page.keyboard.press('Control+s')
        await expect(field()).toHaveCount(0)
        await expect.poll(() => target.saved(readBoard(first))).toBe('Saved')
        await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
      })

      await test.step(`${target.kind}: an export`, async () => {
        await write('Vector')
        const to = join(first.folder, `kept-${i}.svg`)
        await app.evaluate(({ dialog }, filePath) => {
          dialog.showSaveDialog = (async () => ({
            canceled: false,
            filePath
          })) as typeof dialog.showSaveDialog
        }, to)
        await exportItem('Save animated SVG…')
        await expect(field()).toHaveCount(0)
        await expect.poll(() => existsSync(to), { timeout: STARTUP_TIMEOUT }).toBe(true)
        expect(await svgTexts(readFileSync(to, 'utf8'))).toContain('Vector')
      })

      await test.step(`${target.kind}: a copy of the picture`, async () => {
        await write('Copied')
        await app.evaluate(({ clipboard }) => clipboard.clear())
        await exportItem('Copy image')
        await expect(field()).toHaveCount(0)
        await expect.poll(target.shown).toBe('Copied')
        await expect.poll(clipboardTypes, { timeout: STARTUP_TIMEOUT }).toContain('image/png')
      })

      await test.step(`${target.kind}: closing the pane`, async () => {
        await write('Closed')
        await page.keyboard.press('Control+Shift+W')
        await expect(field()).toHaveCount(0)
        await expect(pane(), 'unsaved edits keep it open').toBeVisible()
        await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(1)
        await expect.poll(target.shown).toBe('Closed')
        const cancel = page.locator('[data-test="unsaved-cancel"]')
        if (await cancel.count()) await cancel.click()
        await focusPane()
        expect(target.saved(await saveAndRead(first))).toBe('Closed')
      })
    }
  })

  test('a box and an arrow together show what both take, and a choice is one undo step', async () => {
    const nodes = [
      node('n-a', 0, 0, 'Alpha', { props: { style: { tone: 'green', stroke: 'dashed' } } }),
      node('n-b', 0, 220, 'Beta'),
      node('n-c', 360, 220, 'Gamma')
    ]
    const edges = [
      edge('e-1', 'n-b', 'n-c', { props: { style: { tone: 'green', motion: 'flow' } } })
    ]
    await showBoard(first, nodes, edges)
    await clickShape('n-a')
    await page.keyboard.down('Shift')
    await page.mouse.click(...xy(await lineAt('e-1', 0.5)))
    await page.keyboard.up('Shift')
    await expect(pane().locator('.x6-widget-selection-box')).toHaveCount(2)

    const groups = await pane()
      .locator('[data-testid^="canvas-prop-group-"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!.slice(18)))
    expect(groups, 'no Line, no Heads, no box-only group').toEqual(['tone', 'stroke', 'motion'])
    await expect(pane().getByTestId('canvas-content')).toHaveCount(0)
    await expect(pane().getByTestId('canvas-layers')).toBeVisible()

    const checked = (key: string): Promise<string[]> =>
      pane()
        .locator(`[data-testid="canvas-prop-group-${key}"] [aria-checked="true"]`)
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!))
    expect(await checked('tone'), 'both are green').toEqual(['canvas-prop-tone-green'])
    expect(await checked('stroke'), 'dashed and solid differ').toEqual([])
    expect(await checked('motion'), 'still and moving differ').toEqual([])
    await capture('box-and-arrow-panel')

    const styles = (doc: SavedDoc): unknown[] => [
      doc.nodes[0].props?.style,
      doc.edges[0].props?.style
    ]
    const was = styles(readBoard(first))
    for (const [key, value] of [
      ['tone', 'red'],
      ['motion', 'flow']
    ]) {
      await test.step(`a choice of ${key}`, async () => {
        await pane().getByTestId(`canvas-prop-${key}-${value}`).click()
        await expect.poll(() => checked(key)).toEqual([`canvas-prop-${key}-${value}`])
        const now = styles(await saveAndRead(first)) as Record<string, unknown>[]
        expect([now[0][key], now[1][key]]).toEqual([value, value])
        await page.keyboard.press('Control+z')
        expect(styles(await saveAndRead(first))).toEqual(was)
        await expect(pane().getByTestId('diagram-undo'), 'it was the one step').toBeDisabled()
      })
    }
  })

  test('a moving border and moving arrows of a chosen line share the limit of eight', async () => {
    test.setTimeout(90_000)
    const lines = [undefined, 'straight', 'curve', 'elbow', 'curve', 'elbow']
    const moving = { style: { motion: 'flow' } }
    const nodes = [
      ...lines.flatMap((_, i) => [
        node(`l${i}`, 0, i * 90, `Left ${i}`, { width: 100, height: 44 }),
        node(`r${i}`, 360, i * 90 + 30, `Right ${i}`, { width: 100, height: 44 })
      ]),
      node('s1', 560, 0, 'First', { props: moving }),
      node('s2', 560, 110, 'Second', { shape: 'ellipse', height: 80, props: moving }),
      node('s3', 560, 230, 'Third', { shape: 'diamond', height: 110, props: moving }),
      node('s4', 560, 380, 'Fourth', { props: moving })
    ]
    const edges = lines.map((line, i) =>
      edge(`f${i}`, `l${i}`, `r${i}`, {
        props: { style: { motion: 'flow', ...(line ? { line } : {}) } }
      })
    )
    await showBoard(first, nodes, edges)

    const ids = [...edges.map((e) => e.id), 's1', 's2', 's3', 's4']
    const eight = [...edges.map((e) => e.id), 's1', 's2']
    await expect.poll(() => animated(ids)).toEqual(eight)

    await test.step('a line chosen by hand changes nothing of who moves', async () => {
      await clickLine('f0', 0.5)
      await pane().getByTestId('canvas-prop-line-curve').click()
      await expect.poll(() => animated(ids)).toEqual(eight)
    })

    await test.step('and the SVG moves the same eight', async () => {
      const to = join(first.folder, 'eight.svg')
      await app.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = (async () => ({
          canceled: false,
          filePath
        })) as typeof dialog.showSaveDialog
      }, to)
      await page.keyboard.press('Escape')
      await pane().getByTestId('diagram-export').click()
      await page.getByRole('menuitem', { name: 'Save animated SVG…', exact: true }).click()
      await expect.poll(() => existsSync(to), { timeout: STARTUP_TIMEOUT }).toBe(true)
      const flowing = await page.evaluate(
        (text) =>
          new DOMParser().parseFromString(text, 'image/svg+xml').querySelectorAll('.harnu-flow')
            .length,
        readFileSync(to, 'utf8')
      )
      expect(flowing).toBe(8)
    })
  })

  test('a box that grows with its subtitle takes its arrows of every line with it', async () => {
    const lines = [undefined, 'straight', 'curve', 'elbow']
    const style = (line?: string): Record<string, unknown> =>
      line ? { props: { style: { line } } } : {}
    const out = [
      [300, 0],
      [640, 210],
      [300, 440],
      [-40, 210]
    ]
    const into = [
      [-20, 20],
      [620, 20],
      [620, 420],
      [-20, 420]
    ]
    const nodes = [
      node('n-h', 300, 210, 'Hub', { width: 120, height: 40 }),
      ...out.map(([x, y], i) => node(`o${i}`, x, y, `Out ${i}`)),
      ...into.map(([x, y], i) => node(`i${i}`, x, y, `In ${i}`))
    ]
    const edges = [
      ...lines.map((line, i) => edge(`out-${i}`, 'n-h', `o${i}`, style(line))),
      ...lines.map((line, i) => edge(`in-${i}`, `i${i}`, 'n-h', style(line)))
    ]
    await showBoard(first, nodes, edges)

    /** The arrows' ends at the hub that are off its outline, with how far. */
    const off = async (): Promise<string[]> => {
      const box = await nodeBox('n-h')
      const scale = await viewScale()
      const found: string[] = []
      for (const e of edges) {
        const leaves = e.source === 'n-h'
        const end = await lineAt(e.id, leaves ? 0 : 1)
        // A line stops short of its target, under the head.
        const limit = (leaves ? 2 : 4.5) * scale
        const gap = toOutline(end, box)
        if (gap > limit) found.push(`${e.id}: ${gap.toFixed(1)}px`)
      }
      return found
    }
    await expect.poll(off, 'before').toEqual([])
    const before = await nodeBox('n-h')

    await page.mouse.dblclick(...xy(centre(before)))
    await expect(field()).toBeFocused()
    await page.keyboard.press('Tab')
    await page.keyboard.type('a subtitle long enough to widen the box it is in')
    await page.keyboard.press('Enter')
    await expect(field()).toHaveCount(0)
    await settled()

    const grown = await nodeBox('n-h')
    expect(grown.height, 'the box grew').toBeGreaterThan(before.height + 4)
    expect(grown.width).toBeGreaterThan(before.width + 8)
    await expect.poll(off, 'after').toEqual([])
    await capture('grown-box-and-its-arrows')

    await page.keyboard.press('Control+z')
    await expect.poll(async () => (await nodeBox('n-h')).height).toBeCloseTo(before.height, 0)
    await expect.poll(off, 'and back after one undo').toEqual([])
  })
})

// ── The app and the boards on disk ────────────────────────────────────────────

const pane = (): Locator => page.getByTestId('diagram-pane')
const arrows = (): Locator => pane().locator('g.x6-edge')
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

async function startApp(): Promise<void> {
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
}

const folderRow = (board: Board): Locator =>
  page.getByText(basename(board.folder), { exact: true }).first()

/** Put a folder in the app and give it a board, open in a pane of that folder. */
async function openBoard(board: Board): Promise<void> {
  await expect(folderRow(board)).toBeVisible({ timeout: STARTUP_TIMEOUT })
  await mcp.call('adopt_folder', { folder: board.folder })
  await expect
    .poll(async () => JSON.stringify(await mcp.call('get_fleet', {})), { timeout: STARTUP_TIMEOUT })
    .toContain(`"folderAlias":"${basename(board.folder)}"`)
  const drawn = await mcp.call('draw_canvas', {
    folder: board.folder,
    ops: [{ op: 'add_node', shape: 'box', x: 0, y: 0 }]
  })
  expect(drawn.opened).toBe(true)
  board.path = String(drawn.path)
  await folderRow(board).click()
  await expect(pane()).toBeVisible({ timeout: STARTUP_TIMEOUT })
}

/** Put the cells on disk, read them again and fit: a clean board, empty history, Select. */
async function showBoard(
  board: Board,
  nodes: readonly unknown[],
  edges: readonly unknown[]
): Promise<void> {
  // Leave the board on screen clean, so that leaving its folder asks nothing.
  await focusPane()
  await page.keyboard.press('Escape')
  await page.keyboard.press('v')
  await saveIfDirty()
  await folderRow(board).click()
  await expect(pane()).toBeVisible()
  await focusPane()
  await page.keyboard.press('Escape')
  await saveIfDirty()
  writeFileSync(board.path, JSON.stringify({ capycanvas: 1, meta: {}, nodes, edges }, null, 2))
  await pane().getByRole('button', { name: 'Reload canvas', exact: true }).click()
  await expect(pane().locator('g.x6-node')).toHaveCount(nodes.length)
  await expect(arrows()).toHaveCount(edges.length)
  await settled()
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

async function saveAndRead(board: Board): Promise<SavedDoc> {
  await expect(pane().getByTestId('diagram-dirty-dot')).toBeVisible()
  await page.keyboard.press('Control+s')
  await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
  return readBoard(board)
}

const readBoard = (board: Board): SavedDoc =>
  JSON.parse(readFileSync(board.path, 'utf8')) as SavedDoc

async function capture(name: string): Promise<void> {
  if (!CAPTURES) return
  mkdirSync(CAPTURES, { recursive: true })
  await page.waitForTimeout(200)
  await pane().screenshot({ path: join(CAPTURES, `${name}.png`) })
}

// ── What is on screen ─────────────────────────────────────────────────────────

const centre = (b: Box): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })
const xy = (p: Point): [number, number] => [p.x, p.y]
const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y)

/** Distance from `p` to the sides of the rectangle `b`, from inside or outside. */
function toOutline(p: Point, b: Box): number {
  const outside = Math.hypot(
    Math.max(b.x - p.x, 0, p.x - b.x - b.width),
    Math.max(b.y - p.y, 0, p.y - b.y - b.height)
  )
  if (outside > 0) return outside
  return Math.min(p.x - b.x, b.x + b.width - p.x, p.y - b.y, b.y + b.height - p.y)
}

/** Where it is drawn. It retries: a cell is missing for a moment while the pane draws it again. */
async function boxOf(locator: Locator): Promise<Box> {
  let box: Box | null = null
  await expect
    .poll(async () => (box = await locator.boundingBox()), `${String(locator)} on screen`)
    .not.toBeNull()
  return box as unknown as Box
}

const cell = (id: string): Locator => pane().locator(`g[data-cell-id="${id}"]`)
const nodeBox = (id: string): Promise<Box> => boxOf(cell(id).locator(':scope > :first-child'))
const linePath = (id: string): Locator => cell(id).locator('path[marker-end]')

const lineLength = (id: string): Promise<number> =>
  linePath(id).evaluate((el) => (el as SVGPathElement).getTotalLength())

/** The point `ratio` along the drawn line, on screen. */
const lineAt = (id: string, ratio: number): Promise<Point> =>
  linePath(id).evaluate((el, ratio) => {
    const path = el as SVGPathElement
    const m = path.getScreenCTM()!
    const p = path.getPointAtLength(path.getTotalLength() * ratio)
    return { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f }
  }, ratio)

/** How far the end of the arrow being dragged is from the pointer. */
async function endGap(pointer: Point): Promise<number> {
  const end = await arrows()
    .last()
    .locator('path')
    .first()
    .evaluate((el) => {
      const path = el as SVGPathElement
      const p = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM()!)
      return { x: p.x, y: p.y }
    })
  return distance(end, pointer)
}

async function pillBox(id: string): Promise<Box> {
  const pill = cell(id).locator('.x6-edge-label [data-canvas-pill]')
  let box: Box | null = null
  await expect.poll(async () => (box = await pill.boundingBox()), `${id}: its pill`).not.toBeNull()
  return box as unknown as Box
}

const plain = (text: string | null): string => (text ?? '').replace(/\u00a0/g, ' ')

const labelText = async (id: string): Promise<string> =>
  plain(await cell(id).locator('.x6-edge-label text').textContent())

const cellText = async (id: string): Promise<string> =>
  plain(await cell(id).locator('text').first().textContent())

/** The texts an exported SVG holds, one string per text element. */
const svgTexts = async (svg: string): Promise<string[]> =>
  (
    await page.evaluate(
      (text) =>
        [...new DOMParser().parseFromString(text, 'image/svg+xml').querySelectorAll('text')].map(
          (el) => el.textContent ?? ''
        ),
      svg
    )
  ).map(plain)

const clipboardTypes = (): Promise<string[]> =>
  app.evaluate(async ({ clipboard }) => (await clipboard.read()).flatMap((entry) => entry.types))

/** Which of these cells are drawn moving. */
async function animated(ids: readonly string[]): Promise<string[]> {
  const names = await Promise.all(
    ids.map((id) =>
      cell(id)
        .locator(id.startsWith('f') ? 'path[marker-end]' : ':scope > :first-child')
        .evaluate((el) => getComputedStyle(el).animationName)
    )
  )
  return ids.filter((_, i) => names[i] === 'canvas-flow')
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

// ── The pointer ───────────────────────────────────────────────────────────────

/** A point of the board with nothing under it, low and to the right. */
async function blank(): Promise<Point> {
  const host = await boxOf(pane().getByTestId('diagram-canvas-host'))
  const point = { x: host.x + host.width * 0.6, y: host.y + host.height * 0.85 }
  const what = await page.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x, y)
    if (!el?.closest('[data-testid="diagram-canvas-host"]')) return 'not the board'
    return el.closest('.x6-cell') ? 'a cell' : 'blank'
  }, xy(point))
  expect(what, 'the point used as blank board').toBe('blank')
  return point
}

async function pointAtCorner(): Promise<void> {
  await page.mouse.move(...xy(await blank()))
}

async function pointAtMiddle(): Promise<void> {
  await page.mouse.move(...xy(centre(await boxOf(pane().getByTestId('diagram-canvas-host')))))
}

/** Scroll, and wait until the board has moved by as much. */
async function scrollBoard(dx: number, dy: number): Promise<void> {
  const shape = pane().locator('g.x6-node').first()
  const was = await boxOf(shape)
  await page.mouse.wheel(dx, dy)
  await expect
    .poll(
      async () => distance(await boxOf(shape), { x: was.x - dx, y: was.y - dy }),
      `wheel ${dx},${dy}`
    )
    .toBeLessThanOrEqual(1)
}

async function clickLine(id: string, ratio: number): Promise<void> {
  await page.mouse.click(...xy(await lineAt(id, ratio)))
  await expect(pane().locator(`.x6-widget-selection-box[data-cell-id="${id}"]`)).toHaveCount(1)
}

async function clickShape(id: string): Promise<void> {
  await page.mouse.click(...xy(centre(await nodeBox(id))))
  await expect(pane().locator(`.x6-widget-selection-box[data-cell-id="${id}"]`)).toHaveCount(1)
}
