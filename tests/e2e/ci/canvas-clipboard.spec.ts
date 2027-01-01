import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { launchApp } from './fixtures/launch-app'
import { connectMcp, type McpClient } from './fixtures/mcp-client'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { realTmpdir } from '../../helpers/tmp'

/** The Portuguese texts as the app ships them, so this file holds none of its own. */
const ptBR = (
  JSON.parse(
    readFileSync(join(__dirname, '../../../src/renderer/src/i18n/pt-BR.json'), 'utf8')
  ) as { diagramPane: { clipboard: Record<'broken' | 'image' | 'leftOut', string> } }
).diagramPane.clipboard

/**
 * Copy, cut, paste and duplicate on a board, in the BUILT app (spec
 * `docs/specs/2026-12-30-canvas-shapes/spec.md`, S-4). The clipboard is the system's, so run this
 * only on a display of its own (`env -u WAYLAND_DISPLAY xvfb-run -a`), as CI does. Every gesture
 * is made with the real pointer and keyboard, and "saved" is the file on disk.
 *
 * Set `HARNU_CLIPBOARD_CAPTURES` to a directory to keep pictures of the pane.
 *
 * Requires `VITE_HARNU_E2E=1 npm run build` first. NO `--remote-debugging-port` (see `launch-app.ts`).
 */

const WIDTH = 1600
const HEIGHT = 900
const STARTUP_TIMEOUT = 30_000
const CAPTURES = process.env.HARNU_CLIPBOARD_CAPTURES ?? ''
const ENTRY = 'application/x-harnu-canvas'

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

interface Point {
  x: number
  y: number
}
interface SavedNode {
  id: string
  shape: string
  x: number
  y: number
  width: number
  height: number
  label?: string
  origin: string
  zIndex?: number
  props?: Record<string, unknown>
}
interface SavedEdge {
  id: string
  source: string
  target: string
  label?: string
  router?: string
  origin: string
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
  shape: string,
  x: number,
  y: number,
  width: number,
  height: number,
  label: string,
  more: Record<string, unknown> = {}
): Record<string, unknown> => ({
  id,
  shape,
  x,
  y,
  width,
  height,
  label,
  origin: 'agent',
  ...more
})

const edge = (
  id: string,
  source: string,
  target: string,
  more: Record<string, unknown> = {}
): Record<string, unknown> => ({ id, source, target, origin: 'agent', ...more })

/** A box, a card and a box with content, joined, and a fourth box they point at. */
const SHAPES = [
  node('n-a', 'box', 0, 0, 132, 52, 'Alpha', { zIndex: 3, props: { style: { tone: 'green' } } }),
  node('n-c', 'harnu/mockup-card', 220, 0, 200, 120, 'Card', {
    zIndex: 1,
    props: { title: 'Card', status: 'draft' }
  }),
  node('n-b', 'box', 0, 180, 160, 64, 'Beta', {
    zIndex: 2,
    props: { subtitle: 'two', icon: 'wrench', extra: { keep: 1 } }
  }),
  node('n-d', 'box', 560, 180, 132, 52, 'Delta', { zIndex: 4 })
]
const ARROWS = [
  edge('e-1', 'n-a', 'n-c', { label: 'reads', router: 'normal', props: { weight: 2 } }),
  edge('e-2', 'n-c', 'n-b', { props: { style: { stroke: 'dashed' } } }),
  edge('e-3', 'n-b', 'n-d', { label: 'out' })
]

// ── Specs ─────────────────────────────────────────────────────────────────────

test.describe('canvas clipboard by hand (S-4)', () => {
  test.beforeAll(async () => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-ci-clip-'))
    for (const board of [first, second]) {
      board.folder = mkdtempSync(join(realTmpdir(), 'harnu-ci-clip-board-'))
      seedTranscript(userData, board.folder)
    }
    app = await launchApp({ userData })
    page = await app.firstWindow()
    await startApp()
    await openBoard(second)
    await openBoard(first)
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

  test('copies shapes with arrows', async () => {
    await showBoard(first, SHAPES, ARROWS)
    await rubberband({ x: -30, y: -30 }, { x: 460, y: 260 })
    await expect.poll(selectedShapes).toEqual(['n-a', 'n-b', 'n-c'])
    await page.keyboard.press('Control+c')
    // The shapes span 0..420 by 0..244: their middle goes under the pointer.
    await pointAt({ x: 250, y: 422 })
    await page.keyboard.press('Control+v')
    await expect(shapes()).toHaveCount(7)

    const doc = await saveAndRead(first)
    expect(doc.nodes).toHaveLength(7)
    expect(doc.edges).toHaveLength(5)
    const copies = doc.nodes.filter((n) => !SHAPES.some((s) => s.id === n.id))
    const arrows = doc.edges.filter((e) => !ARROWS.some((s) => s.id === e.id))
    expect(copies).toHaveLength(3)
    expect(arrows).toHaveLength(2)
    const of = (label: string): SavedNode => copies.find((n) => n.label === label)!
    for (const [label, from] of [
      ['Alpha', 'n-a'],
      ['Card', 'n-c'],
      ['Beta', 'n-b']
    ]) {
      const original = doc.nodes.find((n) => n.id === from)!
      const copy = of(label)
      expect(copy.origin, label).toBe('operator')
      expect(original.origin, label).toBe('agent')
      expect(Math.abs(copy.x - original.x - 40), label).toBeLessThanOrEqual(1)
      expect(Math.abs(copy.y - original.y - 300), label).toBeLessThanOrEqual(1)
      expect([copy.shape, copy.width, copy.height, copy.props], label).toEqual([
        original.shape,
        original.width,
        original.height,
        original.props
      ])
    }
    // The same order among them, above everything that was there.
    const z = (label: string): number => of(label).zIndex!
    expect([z('Card') < z('Beta'), z('Beta') < z('Alpha'), z('Card') > 4]).toEqual([
      true,
      true,
      true
    ])
    const reads = arrows.find((e) => e.label === 'reads')!
    expect([reads.source, reads.target, reads.router, reads.props]).toEqual([
      of('Alpha').id,
      of('Card').id,
      'normal',
      { weight: 2 }
    ])
    const dashed = arrows.find((e) => e.label !== 'reads')!
    expect([dashed.source, dashed.target, dashed.props]).toEqual([
      of('Card').id,
      of('Beta').id,
      { style: { stroke: 'dashed' } }
    ])
    expect(arrows.map((e) => e.origin)).toEqual(['operator', 'operator'])
    expect(await selectedShapes()).toEqual(copies.map((n) => n.id).sort())
    await capture('copies-shapes-with-arrows')

    // One undo step.
    await page.keyboard.press('Control+z')
    await expect(shapes()).toHaveCount(4)
    await expect(arrowCells()).toHaveCount(3)
    await page.keyboard.press('Control+Shift+z')
    await expect(shapes()).toHaveCount(7)
    await expect(arrowCells()).toHaveCount(5)
  })

  test('pastes into another board', async () => {
    const pictured = [
      node('n-a', 'box', 0, 0, 132, 52, 'Alpha'),
      node('n-p', 'image', 220, 0, 96, 96, '', { props: { src: 'assets/pic.png' } })
    ]
    writeAsset(first, 'pic.png')
    rmSync(join(second.folder, '.harnu', 'out', 'canvas', 'assets'), {
      recursive: true,
      force: true
    })

    await showBoard(first, pictured, [edge('e-1', 'n-a', 'n-p')])
    await expectDrawn(1)
    await rubberband({ x: -30, y: -30 }, { x: 350, y: 120 })
    await expect.poll(selectedShapes).toEqual(['n-a', 'n-p'])
    await page.keyboard.press('Control+c')

    await test.step('into a pane of another folder', async () => {
      await showBoard(second, [], [])
      await pointAtMiddle()
      await page.keyboard.press('Control+v')
      await expect(shapes()).toHaveCount(2)
      await expectDrawn(1)
      const doc = await saveAndRead(second)
      expect(doc.edges).toHaveLength(1)
      expect(doc.nodes.find((n) => n.shape === 'image')!.props).toEqual({
        src: 'assets/board-1.png'
      })
      expect(assetsOf(second)).toEqual(['board-1.png'])
      expect(readFileSync(join(assetsDir(second), 'board-1.png')).toString('base64')).toBe(PNG)
      // Reopen: close the pane and open the board again, as `open_file` does for a session.
      await page
        .locator('[data-tab-close]:visible')
        .and(page.getByRole('button', { name: /board\.harnucanvas\.json/ }))
        .click()
      await expect(page.locator('[data-testid="diagram-pane"]:visible')).toHaveCount(0)
      await mcp.call('open_file', { folder: second.folder, path: second.path })
      await folderRow(second).click()
      await expect(shapes()).toHaveCount(2)
      await expectDrawn(1)
      await capture('pastes-into-another-board')
    })

    await test.step('in the same folder no second file is written', async () => {
      await showBoard(first, [], [])
      await pointAtMiddle()
      await page.keyboard.press('Control+v')
      await expect(shapes()).toHaveCount(2)
      await expectDrawn(1)
      const doc = await saveAndRead(first)
      expect(doc.nodes.find((n) => n.shape === 'image')!.props).toEqual({ src: 'assets/pic.png' })
      expect(assetsOf(first)).toEqual(['pic.png'])
    })
  })

  test('where a paste lands', async () => {
    await showBoard(
      first,
      [
        node('n-p', 'box', 0, 0, 132, 52, 'P'),
        node('n-q', 'box', 0, 160, 132, 52, 'Q'),
        node('n-r', 'box', 320, 160, 132, 52, 'R')
      ],
      [edge('e-1', 'n-p', 'n-q'), edge('e-2', 'n-q', 'n-r')]
    )
    await clickShape('n-p')
    await page.keyboard.press('Control+c')

    /** The middle of the newest copy of P, in board points. */
    const landed = async (count: number): Promise<Point> => {
      await expect(shapes()).toHaveCount(count)
      const doc = await saveAndRead(first)
      const copy = doc.nodes[doc.nodes.length - 1]
      return { x: copy.x + copy.width / 2, y: copy.y + copy.height / 2 }
    }
    const near = (got: Point, want: Point, what: string): void => {
      expect(Math.abs(got.x - want.x), `${what}: x ${got.x} for ${want.x}`).toBeLessThanOrEqual(1.5)
      expect(Math.abs(got.y - want.y), `${what}: y ${got.y} for ${want.y}`).toBeLessThanOrEqual(1.5)
    }
    const paste = (): Promise<void> => page.keyboard.press('Control+v')

    const target = { x: 260, y: 20 }
    await pointAt(target)
    await paste()
    near(await landed(4), target, 'under the pointer')
    await pointAt({ x: target.x + 5, y: target.y - 4 })
    await paste()
    near(await landed(5), { x: target.x + 24, y: target.y + 24 }, 'the second in the same place')
    await paste()
    near(await landed(6), { x: target.x + 48, y: target.y + 48 }, 'the third')

    const other = { x: target.x + 40, y: target.y + 90 }
    await pointAt(other)
    await paste()
    near(await landed(7), other, 'somewhere else starts again')

    const header = await boxOf(pane().getByRole('button', { name: 'Reload canvas' }))
    await page.mouse.move(header.x + 2, header.y + 2)
    await paste()
    const host = await boxOf(pane().getByTestId('diagram-canvas-host'))
    near(
      await landed(8),
      await toBoard({ x: host.x + host.width / 2, y: host.y + host.height / 2 }),
      'off the board, the middle of the view'
    )

    await test.step('cut takes every arrow of what it removes, and brings back its own', async () => {
      await showBoard(
        first,
        [
          node('n-p', 'box', 0, 0, 132, 52, 'P'),
          node('n-q', 'box', 0, 160, 132, 52, 'Q'),
          node('n-r', 'box', 320, 160, 132, 52, 'R')
        ],
        [edge('e-1', 'n-p', 'n-q'), edge('e-2', 'n-q', 'n-r')]
      )
      await rubberband({ x: -30, y: -30 }, { x: 180, y: 240 })
      await expect.poll(selectedShapes).toEqual(['n-p', 'n-q'])
      await page.keyboard.press('Control+x')
      await expect(shapes()).toHaveCount(1)
      await expect(arrowCells()).toHaveCount(0)
      await page.keyboard.press('Control+z')
      await expect(shapes()).toHaveCount(3)
      await expect(arrowCells()).toHaveCount(2)
      await page.keyboard.press('Control+Shift+z')
      await expect(shapes()).toHaveCount(1)
      await pointAt({ x: 60, y: 100 })
      await paste()
      await expect(shapes()).toHaveCount(3)
      const doc = await saveAndRead(first)
      expect(doc.edges).toHaveLength(1)
      expect(doc.nodes.map((n) => n.label).sort()).toEqual(['P', 'Q', 'R'])
    })
  })

  test('the last copy wins', async () => {
    const named = [
      node('n-b', 'box', 0, 180, 132, 52, 'Beta'),
      node('n-c', 'box', 260, 0, 132, 52, 'Card\ntwo'),
      node('n-a', 'box', 0, 0, 132, 52, 'Alpha'),
      node('n-x', 'box', 260, 180, 132, 52, ''),
      node('n-t', 'text', 520, 0, 100, 24, 'Note')
    ]
    await showBoard(first, named, [])
    await rubberband({ x: -30, y: -30 }, { x: 420, y: 260 })
    await page.keyboard.press('Control+c')
    expect(await clipboardText()).toBe('Alpha\nCard two\nBeta')

    await test.step('with nothing to take, the clipboard keeps what it had', async () => {
      await app.evaluate(async ({ clipboard }) => await clipboard.writeText('kept'))
      await page.keyboard.press('Escape')
      await page.keyboard.press('Control+c')
      await page.keyboard.press('Control+x')
      expect(await clipboardText()).toBe('kept')
      await expect(shapes()).toHaveCount(named.length)
      await rubberband({ x: -30, y: -30 }, { x: 420, y: 260 })
      await page.keyboard.press('Control+c')
    })

    await test.step('an image copied outside after the shapes is what is pasted', async () => {
      await app.evaluate(async ({ clipboard, ClipboardItem }, data) => {
        const blob = new Blob([Buffer.from(data, 'base64')], { type: 'image/png' })
        await clipboard.write([new ClipboardItem({ 'image/png': blob })])
      }, PNG)
      await pointAtMiddle()
      await page.keyboard.press('Control+v')
      await expect(shapes()).toHaveCount(6)
      const doc = await saveAndRead(first)
      expect(doc.nodes.filter((n) => n.shape === 'image')).toHaveLength(1)
    })

    await test.step('in an open field the keys act on the text only', async () => {
      await showBoard(first, named, [])
      await clickShape('n-a')
      await page.keyboard.press('Control+c')
      const fields: [string, () => Promise<void>][] = [
        ['the name of a box', () => openName('n-a')],
        [
          'the subtitle of a box',
          async () => {
            await openName('n-a')
            await page.keyboard.press('Tab')
          }
        ],
        ['a text', () => openName('n-t')]
      ]
      for (const [what, open] of fields) {
        await open()
        const field = pane().getByTestId('diagram-rename-input')
        await field.fill('typed here')
        await page.keyboard.press('Control+a')
        await page.keyboard.press('Control+c')
        expect(await clipboardText(), what).toBe('typed here')
        await page.keyboard.press('Control+x')
        await expect(field, what).toHaveValue('')
        await page.keyboard.press('Control+v')
        await expect(field, what).toHaveValue('typed here')
        await page.keyboard.press('Control+d')
        await expect(shapes(), what).toHaveCount(named.length)
        await page.keyboard.press('Escape')
        await expect(shapes(), what).toHaveCount(named.length)
      }
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
    })

    await test.step('with the icon popover open the board takes no paste', async () => {
      await clickShape('n-a')
      await page.keyboard.press('Control+c')
      await pane().getByTestId('canvas-content-icon').click()
      await expect(page.getByTestId('canvas-icon-picker')).toBeVisible()
      await page.keyboard.press('Control+v')
      await page.keyboard.press('Control+x')
      await page.waitForTimeout(300)
      await expect(shapes()).toHaveCount(named.length)
      await page.keyboard.press('Escape')
    })
  })

  test('duplicates with arrows', async () => {
    await showBoard(first, SHAPES, ARROWS)
    await app.evaluate(async ({ clipboard }) => await clipboard.writeText('left alone'))
    await rubberband({ x: -30, y: -30 }, { x: 460, y: 260 })
    await page.keyboard.press('Control+d')
    await expect(shapes()).toHaveCount(7)
    await expect(arrowCells()).toHaveCount(5)
    const doc = await saveAndRead(first)
    const copies = doc.nodes.filter((n) => !SHAPES.some((s) => s.id === n.id))
    expect(copies.map((n) => [n.label, n.x, n.y, n.origin]).sort()).toEqual([
      ['Alpha', 16, 16, 'operator'],
      ['Beta', 16, 196, 'operator'],
      ['Card', 236, 16, 'operator']
    ])
    expect(await selectedShapes()).toEqual(copies.map((n) => n.id).sort())
    expect(await clipboardText()).toBe('left alone')
    await page.keyboard.press('Control+z')
    await expect(shapes()).toHaveCount(4)
    await expect(arrowCells()).toHaveCount(3)

    await test.step('at the limit of a board it adds nothing and says so', async () => {
      await showBoard(first, heavyBoard(), [])
      await clickShape('n-heavy')
      await page.keyboard.press('Control+d')
      await expect(toast('This board is full, so nothing was added.')).toBeVisible()
      await expect(shapes()).toHaveCount(2)
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
    })
  })

  test('says why it refused', async () => {
    writeAsset(first, 'pic.png')
    const resting = [node('n-a', 'box', 0, 0, 132, 52, 'Alpha')]
    await showBoard(first, resting, [])
    const before = readFileSync(first.path, 'utf8')
    const assets = assetsOf(first)

    const entry = (nodes: unknown[], images: Record<string, unknown> = {}): string =>
      JSON.stringify({
        version: 1,
        copyId: randomUUID(),
        assets: 'elsewhere',
        nodes,
        edges: [],
        images
      })
    const picture = (i: number, src: string): unknown =>
      node(`p-${i}`, 'image', i * 10, 0, 48, 48, '', { props: { src } })
    const many = Array.from({ length: 21 }, (_, i) => `assets/p${i}.png`)
    const url = `data:image/png;base64,${PNG}`

    const refusals: { entry: string; en: string; pt: string }[] = [
      {
        entry: '{"version":1,',
        en: "These shapes can't be pasted.",
        pt: ptBR.broken
      },
      {
        entry: entry([picture(1, '../out.png')], { '../out.png': url }),
        en: "These shapes can't be pasted.",
        pt: ptBR.broken
      },
      {
        entry: entry(
          Array.from({ length: 2001 }, (_, i) => node(`b-${i}`, 'box', 0, 0, 48, 32, ''))
        ),
        en: 'This board is full, so nothing was added.',
        pt: 'Este quadro está cheio; nada foi adicionado.'
      },
      {
        entry: entry(
          many.map((src, i) => picture(i, src)),
          Object.fromEntries(many.map((src) => [src, url]))
        ),
        en: 'You can paste 20 images at a time. Nothing was added.',
        pt: 'Você pode colar 20 imagens por vez. Nada foi adicionado.'
      },
      {
        entry: entry([picture(1, 'assets/bad.png')], {
          'assets/bad.png': 'data:image/png;base64,bm90IGEgcG5n'
        }),
        en: "Couldn't add an image, so nothing was pasted.",
        pt: ptBR.image
      }
    ]

    for (const locale of ['en', 'pt-BR'] as const) {
      await setLocale(locale)
      for (const refusal of refusals) {
        const said = locale === 'en' ? refusal.en : refusal.pt
        await putEntry(refusal.entry)
        await focusPane()
        await page.keyboard.press('Control+v')
        await expect(toast(said).last(), said).toBeVisible()
        await expect(shapes(), said).toHaveCount(1)
        expect(readFileSync(first.path, 'utf8'), said).toBe(before)
        expect(assetsOf(first), said).toEqual(assets)
        await capture(`refused-${locale}-${refusals.indexOf(refusal)}`)
        await dismissToasts()
      }

      // A copy that has to leave an image out says so.
      const gone = picture(9, 'assets/gone.png') as Record<string, unknown>
      await showBoard(first, [...resting, { ...gone, x: 200 }], [])
      // Only the unreadable image selected: there is nothing to take.
      await app.evaluate(async ({ clipboard }) => await clipboard.writeText('kept'))
      await clickShape('p-9')
      await page.keyboard.press('Control+x')
      expect(await clipboardText()).toBe('kept')
      await expect(shapes()).toHaveCount(2)
      await dismissToasts()
      await page.keyboard.press('Escape')
      await rubberband({ x: -30, y: -30 }, { x: 320, y: 120 })
      await page.keyboard.press('Control+c')
      const left =
        locale === 'en'
          ? "Images left out because they can't be read: 1"
          : ptBR.leftOut.replace('{n}', '1')
      await expect(toast(left)).toBeVisible()
      expect(await clipboardText()).toBe('Alpha')
      // A cut leaves it on the board.
      await page.keyboard.press('Control+x')
      await expect(shapes()).toHaveCount(1)
      await dismissToasts()
      await page.keyboard.press('Control+z')
      await saveIfDirty()
      await showBoard(first, resting, [])
    }
    await setLocale('en')
  })

  test('a place no board can draw leaves the board working', async () => {
    writeAsset(first, 'pic.png')
    await showBoard(first, [node('n-a', 'box', 0, 0, 132, 52, 'Alpha')], [])
    const before = readFileSync(first.path, 'utf8')
    const assets = assetsOf(first)

    await putEntry(
      JSON.stringify({
        version: 1,
        copyId: randomUUID(),
        assets: 'elsewhere',
        nodes: [
          node('n-1', 'box', 1e308, 0, 1e308, 52, 'Far'),
          node('n-2', 'image', 0, 0, 48, 48, '', { props: { src: 'assets/in.png' } })
        ],
        edges: [],
        images: { 'assets/in.png': `data:image/png;base64,${PNG}` }
      })
    )
    await focusPane()
    await page.keyboard.press('Control+v')
    await expect(toast("These shapes can't be pasted.")).toBeVisible()
    await expect(shapes()).toHaveCount(1)
    expect(readFileSync(first.path, 'utf8')).toBe(before)
    expect(assetsOf(first)).toEqual(assets)
    await capture('refuses-a-far-place')
    await dismissToasts()

    // Drawing, undo and Save go on as before.
    const draw = async (from: Point, to: Point): Promise<void> => {
      await focusPane()
      await page.keyboard.press('r')
      await rubberband(from, to)
      await expect(pane().getByTestId('diagram-rename-input')).toBeFocused()
      await page.keyboard.press('Enter')
    }
    await draw({ x: 200, y: 0 }, { x: 340, y: 60 })
    await expect(shapes()).toHaveCount(2)
    await page.keyboard.press('Control+z')
    await expect(shapes()).toHaveCount(1)
    await draw({ x: 200, y: 100 }, { x: 340, y: 160 })
    await expect(shapes()).toHaveCount(2)
    const doc = await saveAndRead(first)
    expect(doc.nodes.map((n) => [n.id === 'n-a', n.y])).toEqual([
      [true, 0],
      [false, 100]
    ])
  })

  test('pastes a picture on a board with a space in its name', async () => {
    const spaced: Board = {
      folder: first.folder,
      path: join(dirname(first.path), 'my board.harnucanvas.json')
    }
    rmSync(assetsDir(spaced), { recursive: true, force: true })
    // One board pane on screen: close the other board's tab, then open this one as a session does.
    await showBoard(first, [], [])
    await page
      .locator('[data-tab-close]:visible')
      .and(page.getByRole('button', { name: /board\.harnucanvas\.json/ }))
      .click()
    await expect(page.locator('[data-testid="diagram-pane"]:visible')).toHaveCount(0)
    writeFileSync(spaced.path, JSON.stringify({ capycanvas: 1, meta: {}, nodes: [], edges: [] }))
    await mcp.call('open_file', { folder: spaced.folder, path: spaced.path })
    await folderRow(first).click()
    await expect(pane()).toBeVisible()
    await settled()

    await app.evaluate(async ({ clipboard, ClipboardItem }, data) => {
      const blob = new Blob([Buffer.from(data, 'base64')], { type: 'image/png' })
      await clipboard.write([new ClipboardItem({ 'image/png': blob })])
    }, PNG)
    await focusPane()
    await pointAtMiddle()
    await page.keyboard.press('Control+v')
    await page.waitForTimeout(1500)
    await capture('pastes-a-picture-on-a-spaced-board')
    await expect(shapes()).toHaveCount(1)
    const doc = await saveAndRead(spaced)
    expect(doc.nodes[0].props).toEqual({ src: 'assets/my-board-1.png' })
    expect(assetsOf(spaced)).toEqual(['my-board-1.png'])
  })
})

// ── Helpers ───────────────────────────────────────────────────────────────────

/** The one board pane on screen. */
const pane = (): Locator => page.locator('[data-testid="diagram-pane"]:visible').first()
const shapes = (): Locator => pane().locator('g.x6-node')
const arrowCells = (): Locator => pane().locator('g.x6-edge')
const toast = (text: string): Locator =>
  page.locator('[role="region"][aria-live="polite"]').getByText(text, { exact: true })

async function dismissToasts(): Promise<void> {
  await page.evaluate(() => {
    const ui = (
      document.querySelector('#app') as unknown as {
        __vue_app__: {
          config: {
            globalProperties: {
              $pinia: { _s: Map<string, { toasts: { id: string }[] } & Record<string, unknown>> }
            }
          }
        }
      }
    ).__vue_app__.config.globalProperties.$pinia._s.get('ui')!
    ui.toasts.splice(0)
  })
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

const assetsDir = (board: Board): string => join(dirname(board.path), 'assets')
const assetsOf = (board: Board): string[] =>
  existsSync(assetsDir(board)) ? readdirSync(assetsDir(board)).sort() : []
function writeAsset(board: Board, name: string): void {
  mkdirSync(assetsDir(board), { recursive: true })
  writeFileSync(join(assetsDir(board), name), Buffer.from(PNG, 'base64'))
}

/** The board on screen: its file holding `nodes` and `edges`, read again, at 100%. */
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
  await reload(board)
}

/** Read the file again and fit it. */
async function reload(board: Board): Promise<void> {
  await pane()
    .getByRole('button', { name: /^(Reload canvas|Recarregar canvas)$/ })
    .click()
  await expect(shapes()).toHaveCount(readBoard(board).nodes.length)
  await settled()
  await pane()
    .getByRole('button', { name: /^(Fit to view|Ajustar à tela)$/ })
    .click()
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
  if ((await page.locator('[data-testid="diagram-pane"]:visible').count()) === 0) return
  await pane()
    .getByTestId('diagram-canvas-host')
    .evaluate((el) => (el.parentElement as HTMLElement).focus())
}

async function saveIfDirty(): Promise<void> {
  if ((await page.locator('[data-testid="diagram-pane"]:visible').count()) === 0) return
  if ((await pane().getByTestId('diagram-dirty-dot').count()) === 0) return
  await focusPane()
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

/** Where it is drawn. It retries: a cell is missing for a moment while the pane draws it again. */
async function boxOf(
  locator: Locator
): Promise<{ x: number; y: number; width: number; height: number }> {
  let box: { x: number; y: number; width: number; height: number } | null = null
  await expect
    .poll(async () => (box = await locator.boundingBox()), `${String(locator)} on screen`)
    .not.toBeNull()
  return box as unknown as { x: number; y: number; width: number; height: number }
}

/** A board point in window pixels, and back. */
async function convert(point: Point, back: boolean): Promise<Point> {
  return pane()
    .locator('.x6-graph-svg-viewport')
    .evaluate(
      (el, [at, inverse]) => {
        const matrix = (el as unknown as SVGGraphicsElement).getScreenCTM()!
        const used = inverse ? matrix.inverse() : matrix
        const out = new DOMPoint(at.x, at.y).matrixTransform(used)
        return { x: out.x, y: out.y }
      },
      [point, back] as const
    )
}
const toScreen = (point: Point): Promise<Point> => convert(point, false)
const toBoard = (point: Point): Promise<Point> => convert(point, true)

async function pointAt(point: Point): Promise<void> {
  const at = await toScreen(point)
  await page.mouse.move(at.x, at.y)
}

async function pointAtMiddle(): Promise<void> {
  const host = await boxOf(pane().getByTestId('diagram-canvas-host'))
  await page.mouse.move(host.x + host.width / 2, host.y + host.height / 2)
}

/** Pull a selection box from one board point to another. */
async function rubberband(from: Point, to: Point): Promise<void> {
  const [a, b] = [await toScreen(from), await toScreen(to)]
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 8 })
  await page.mouse.up()
}

const shape = (id: string): Locator => pane().locator(`g.x6-node[data-cell-id="${id}"]`)

async function clickShape(id: string): Promise<void> {
  const box = await boxOf(shape(id))
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect.poll(selectedShapes).toEqual([id])
}

async function openName(id: string): Promise<void> {
  const box = await boxOf(shape(id))
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
  await expect(pane().getByTestId('diagram-rename-input')).toBeFocused()
}

/** The ids of the shapes in the selection, arrows left aside. */
async function selectedShapes(): Promise<string[]> {
  return pane().evaluate((el) => {
    const nodes = new Set(
      [...el.querySelectorAll('g.x6-node')].map((n) => n.getAttribute('data-cell-id'))
    )
    return [...el.querySelectorAll('.x6-widget-selection-box[data-cell-id]')]
      .map((box) => box.getAttribute('data-cell-id')!)
      .filter((id) => nodes.has(id))
      .sort()
  })
}

/** How many pictures the board draws from their own bytes. */
async function expectDrawn(count: number): Promise<void> {
  await expect(pane().locator('g.x6-node image[*|href^="data:image/png"]')).toHaveCount(count)
}

const clipboardText = (): Promise<string> =>
  app.evaluate(async ({ clipboard }) => await clipboard.readText())

/** Put an entry of this build's type on the system clipboard, as another program could. */
async function putEntry(text: string): Promise<void> {
  await page.evaluate(
    ([type, value]) => {
      window.addEventListener(
        'copy',
        (ev) => {
          ev.preventDefault()
          ev.stopImmediatePropagation()
          ev.clipboardData!.setData(type, value)
        },
        { capture: true, once: true }
      )
      document.execCommand('copy')
    },
    [ENTRY, text] as const
  )
}

/** Two boxes whose file is a few hundred bytes short of a board's limit on disk. */
function heavyBoard(): Record<string, unknown>[] {
  return [
    node('n-heavy', 'box', 0, 0, 132, 52, 'Heavy', {
      props: { blob: 'x'.repeat(1_100_000) }
    }),
    node('n-other', 'box', 260, 0, 132, 52, 'Other', {
      props: { blob: 'y'.repeat(2 * 1024 * 1024 - 1_100_000 - 1500) }
    })
  ]
}

async function setLocale(locale: string): Promise<void> {
  await page.evaluate((next) => {
    const app = (
      document.querySelector('#app') as unknown as {
        __vue_app__: { config: { globalProperties: { $i18n: { locale: string } } } }
      }
    ).__vue_app__
    app.config.globalProperties.$i18n.locale = next
  }, locale)
}

async function capture(name: string): Promise<void> {
  if (!CAPTURES) return
  mkdirSync(CAPTURES, { recursive: true })
  await page.waitForTimeout(200)
  await page.screenshot({ path: join(CAPTURES, `${name}.png`) })
}
