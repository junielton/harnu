import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { launchApp } from './fixtures/launch-app'
import { connectMcp, type McpClient } from './fixtures/mcp-client'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { realTmpdir } from '../../helpers/tmp'

/**
 * A box's subtitle and icon written by hand, in the BUILT app (spec
 * `docs/specs/2026-12-30-canvas-shapes/spec.md`, S-1). Every gesture is made with the real pointer
 * and keyboard, positions are read from what the browser drew, and "saved" is the file on disk.
 *
 * Set `HARNU_CONTENT_CAPTURES` to a directory to keep pictures of the pane, dark and light.
 *
 * Requires `VITE_HARNU_E2E=1 npm run build` first. NO `--remote-debugging-port` (see `launch-app.ts`).
 */

const WIDTH = 1600
const HEIGHT = 900
const STARTUP_TIMEOUT = 30_000
const CAPTURES = process.env.HARNU_CONTENT_CAPTURES ?? ''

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
  width?: number
  height?: number
  label?: string
  props?: { icon?: string; subtitle?: string; style?: Record<string, unknown> }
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

// ── The board ─────────────────────────────────────────────────────────────────

const node = (
  id: string,
  shape: string,
  x: number,
  y: number,
  width: number,
  height: number,
  label: string,
  props?: Record<string, unknown>
): Record<string, unknown> => ({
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

const BOARD = {
  capycanvas: 1,
  meta: { title: 'content' },
  nodes: [
    node('n-plain', 'box', 0, 0, 132, 52, 'Plan'),
    node('n-two', 'box', 260, 0, 200, 64, 'Build', { icon: 'wrench', subtitle: 'two hours' }),
    node('n-third', 'box', 0, 180, 132, 52, 'Ship'),
    node('n-oval', 'ellipse', 260, 180, 132, 60, 'Start')
  ],
  edges: [{ id: 'e-1', source: 'n-plain', target: 'n-two', origin: 'agent' }]
}

// ── Specs ─────────────────────────────────────────────────────────────────────

test.describe('canvas box content by hand (S-1)', () => {
  test.beforeAll(async () => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-ci-content-'))
    folder = mkdtempSync(join(realTmpdir(), 'harnu-ci-content-board-'))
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

  test('writes a subtitle', async () => {
    await showBoard()

    await test.step('a double-click on the subtitle line opens the subtitle', async () => {
      await page.mouse.dblclick(...xy(centre(await boxOf(textOf('n-two', 'two hours')))))
      await expect(field()).toHaveAccessibleName('Box subtitle')
      await expect(field()).toHaveValue('two hours')
      await expectOnLine('two hours', 'n-two')
      await page.keyboard.press('Escape')
      await expect(field()).toHaveCount(0)
    })

    await test.step('elsewhere on the box opens the name', async () => {
      const box = await nodeBox('n-two')
      for (const at of [
        centre(await boxOf(textOf('n-two', 'Build'))),
        { x: box.x + 8, y: box.y + box.height - 4 }
      ]) {
        await page.mouse.dblclick(...xy(at))
        await expect(field()).toHaveAccessibleName('Rename this node')
        await expect(field()).toHaveValue('Build')
        await page.keyboard.press('Escape')
      }
    })

    await test.step('Tab goes to the subtitle and Shift+Tab back, also on a plain box', async () => {
      for (const id of ['n-two', 'n-plain']) {
        await openName(id)
        await page.keyboard.press('Tab')
        await expect(field(), id).toHaveAccessibleName('Box subtitle')
        await expect(field(), id).toHaveAttribute('placeholder', 'Subtitle')
        await expect(field(), id).toBeFocused()
        await page.keyboard.press('Shift+Tab')
        await expect(field(), id).toHaveAccessibleName('Rename this node')
        await expect(field(), id).toBeFocused()
        await page.keyboard.press('Escape')
      }
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
    })

    await test.step('a zoom leaves the field open and on its line', async () => {
      await openName('n-two')
      await page.keyboard.press('Tab')
      const was = await viewScale()
      const at = centre(await boxOf(field()))
      await page.mouse.move(at.x, at.y + 60)
      await page.keyboard.down('Control')
      await page.mouse.wheel(0, -100)
      await page.keyboard.up('Control')
      await expect.poll(viewScale).not.toBe(was)
      await settled()
      await expect(field()).toHaveAccessibleName('Box subtitle')
      await expectOnLine('two hours', 'n-two')
      await page.keyboard.press('Escape')
    })

    await test.step('a line break in pasted text becomes a space', async () => {
      await showBoard()
      await openName('n-two')
      await page.keyboard.press('Tab')
      await app.evaluate(({ clipboard }) => clipboard.writeText('one\ntwo\r\nthree'))
      await page.keyboard.press('Control+v')
      await expect(field()).toHaveValue('one two three')
      await page.keyboard.press('Enter')
      expect(saved(await saveAndRead(), 'n-two').props?.subtitle).toBe('one two three')
      await expect(pane().locator('g.x6-node')).toHaveCount(BOARD.nodes.length)
    })

    await test.step('Tab in the name of an ellipse keeps it and opens nothing', async () => {
      await showBoard()
      await openName('n-oval')
      await page.keyboard.type('Begin')
      await page.keyboard.press('Tab')
      await expect(field()).toHaveCount(0)
      await expect(textOf('n-oval', 'Begin')).toHaveCount(1)
      expect(saved(await saveAndRead(), 'n-oval').label).toBe('Begin')
    })
  })

  test('keeps or cancels a subtitle', async () => {
    await showBoard()

    await test.step('a name and a subtitle are one undo step, kept by Enter', async () => {
      await openName('n-two')
      await page.keyboard.type('Compile')
      await page.keyboard.press('Tab')
      await page.keyboard.type('one hour')
      await page.keyboard.press('Enter')
      await expect(field()).toHaveCount(0)
      const after = saved(await saveAndRead(), 'n-two')
      expect([after.label, after.props?.subtitle]).toEqual(['Compile', 'one hour'])
      await page.keyboard.press('Control+z')
      const before = saved(await saveAndRead(), 'n-two')
      expect([before.label, before.props?.subtitle]).toEqual(['Build', 'two hours'])
    })

    await test.step('a click elsewhere keeps both', async () => {
      await showBoard()
      await openName('n-plain')
      await page.keyboard.type('Scope')
      await page.keyboard.press('Tab')
      await page.keyboard.type('first')
      await clickBlank()
      await expect(field()).toHaveCount(0)
      const after = saved(await saveAndRead(), 'n-plain')
      expect([after.label, after.props?.subtitle]).toEqual(['Scope', 'first'])
    })

    await test.step('Esc in the subtitle keeps the held name only', async () => {
      await showBoard()
      await openName('n-two')
      await page.keyboard.type('Compile')
      await page.keyboard.press('Tab')
      await page.keyboard.type('never')
      await page.keyboard.press('Escape')
      const after = saved(await saveAndRead(), 'n-two')
      expect([after.label, after.props?.subtitle]).toEqual(['Compile', 'two hours'])
      await expect(textOf('n-two', 'two hours')).toHaveCount(1)
    })

    await test.step('an empty subtitle leaves the file', async () => {
      await showBoard()
      await openName('n-two')
      await page.keyboard.press('Tab')
      await page.keyboard.press('Delete')
      await page.keyboard.press('Enter')
      const after = saved(await saveAndRead(), 'n-two')
      expect(after.props).toEqual({ icon: 'wrench' })
    })

    await test.step('a visit that changes nothing adds no step', async () => {
      await showBoard()
      await openName('n-two')
      await page.keyboard.press('Tab')
      await page.keyboard.press('Enter')
      await openName('n-plain')
      await page.keyboard.press('Tab')
      await page.keyboard.press('Enter')
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
      await expect(pane().getByTestId('diagram-undo')).toBeDisabled()
    })

    await test.step('after reopen the file and the screen agree', async () => {
      await showBoard()
      await openName('n-third')
      await page.keyboard.press('Tab')
      await page.keyboard.type('later')
      await page.keyboard.press('Enter')
      const after = saved(await saveAndRead(), 'n-third')
      await reload()
      expect(after.props?.subtitle).toBe('later')
      await expect(textOf('n-third', 'later')).toHaveCount(1)
      const box = await nodeBox('n-third')
      const scale = await viewScale()
      expect(box.width / scale).toBeCloseTo(after.width! + 1.5, 0)
      expect(box.height / scale).toBeCloseTo(after.height! + 1.5, 0)
    })
  })

  test('chooses an icon', async () => {
    test.setTimeout(90_000)
    await showBoard()

    await test.step('one box: set, change and remove, each one undo step', async () => {
      await select('n-plain')
      for (const [pick, want] of [
        ['bug', 'bug'],
        ['rocket', 'rocket'],
        ['none', undefined]
      ] as const) {
        const before = saved(readBoard(), 'n-plain')
        await iconButton().click()
        await picker().getByTestId(`canvas-icon-${pick}`).click()
        await expect(picker()).toHaveCount(0)
        const after = saved(await saveAndRead(), 'n-plain')
        expect(after.props?.icon, pick).toBe(want)
        await page.keyboard.press('Control+z')
        expect(saved(await saveAndRead(), 'n-plain'), `${pick}: one undo`).toEqual(before)
        await page.keyboard.press('Control+Shift+z')
        expect(saved(await saveAndRead(), 'n-plain'), `${pick}: redo`).toEqual(after)
      }
      await expect(iconFrame('n-plain')).toHaveCount(0)
    })

    await test.step('three boxes at once, in one undo step', async () => {
      await showBoard()
      await select('n-plain', 'n-two', 'n-third')
      for (const pick of ['flag', 'none']) {
        const before = readBoard()
        await iconButton().click()
        await picker().getByTestId(`canvas-icon-${pick}`).click()
        const after = await saveAndRead()
        for (const id of ['n-plain', 'n-two', 'n-third']) {
          expect(saved(after, id).props?.icon, `${pick} ${id}`).toBe(
            pick === 'none' ? undefined : pick
          )
        }
        await page.keyboard.press('Control+z')
        expect((await saveAndRead()).nodes, `${pick}: one undo`).toEqual(before.nodes)
        await page.keyboard.press('Control+Shift+z')
        expect((await saveAndRead()).nodes).toEqual(after.nodes)
      }
      await showBoard()
      await select('n-plain', 'n-two', 'n-third')
      await iconButton().click()
      await picker().getByTestId('canvas-icon-flag').click()
      await saveAndRead()
      await reload()
      for (const id of ['n-plain', 'n-two', 'n-third']) await expect(iconFrame(id)).toHaveCount(1)
      await expect(iconFrame('n-oval')).toHaveCount(0)
    })

    await test.step('by keyboard alone', async () => {
      await showBoard()
      await select('n-two')
      await iconButton().focus()
      await page.keyboard.press('Enter')
      const option = (name: string): Locator => picker().getByTestId(`canvas-icon-${name}`)
      // It opens on the checked option.
      await expect(option('wrench')).toBeFocused()
      await expect(option('wrench')).toHaveAttribute('aria-checked', 'true')
      // `wrench` is the fifth of its row: one more to the right, then no further.
      await page.keyboard.press('ArrowRight')
      await expect(option('package')).toBeFocused()
      await page.keyboard.press('ArrowRight')
      await expect(option('package')).toBeFocused()
      for (let i = 0; i < 9; i++) await page.keyboard.press('ArrowLeft')
      await expect(option('code')).toBeFocused()
      for (let i = 0; i < 9; i++) await page.keyboard.press('ArrowUp')
      await expect(option('none')).toBeFocused()
      await page.keyboard.press('ArrowUp')
      await expect(option('none')).toBeFocused()
      await page.keyboard.press('ArrowDown')
      await expect(option('target')).toBeFocused()
      for (let i = 0; i < 9; i++) await page.keyboard.press('ArrowDown')
      await expect(option('triangle-alert')).toBeFocused()

      await page.keyboard.press('Delete')
      await page.keyboard.press('Backspace')
      await expect(pane().locator('g.x6-node')).toHaveCount(BOARD.nodes.length)

      await page.keyboard.press('Escape')
      await expect(picker()).toHaveCount(0)
      await expect(iconButton()).toBeFocused()
      expect(await selectedIds()).toEqual(['n-two'])
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)

      await page.keyboard.press('Enter')
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('Enter')
      await expect(picker()).toHaveCount(0)
      expect(saved(await saveAndRead(), 'n-two').props?.icon).toBe('package')
    })

    await test.step('not offered with an ellipse or an arrow selected', async () => {
      await showBoard()
      await select('n-oval')
      await expect(pane().getByTestId('canvas-properties')).toBeVisible()
      await expect(pane().getByTestId('canvas-content')).toHaveCount(0)
      await select('n-plain', 'n-oval')
      await expect(pane().getByTestId('canvas-content')).toHaveCount(0)
      await select('n-plain')
      await expect(pane().getByTestId('canvas-content')).toHaveCount(1)
      await page.keyboard.press('Control+a')
      await expect(pane().getByTestId('canvas-content')).toHaveCount(0)
    })
  })

  test('controls fit', async () => {
    test.setTimeout(90_000)
    await showBoard()
    // The pane itself at 320 × 300, whatever the window holds it in.
    const small = await page.addStyleTag({
      content:
        '[data-testid="diagram-pane"] { width: 320px !important; height: 300px !important; flex: none !important; }'
    })
    try {
      for (const [locale, names] of [
        ['en', ['Choose an icon', 'Write the subtitle', 'No icon', 'Test tube']],
        ['pt-BR', ['Escolher um ícone', 'Escrever o subtítulo', 'Sem ícone', 'Tubo de ensaio']]
      ] as const) {
        await setLocale(locale)
        await showBoard()
        await expect.poll(async () => Math.round((await boxOf(pane())).width)).toBe(320)
        expect(Math.round((await boxOf(pane())).height)).toBe(300)
        await select('n-two')
        const toggle = pane().getByTestId('canvas-properties-toggle')
        await expect(toggle).toBeVisible()
        const fixed = [
          pane().getByTestId('canvas-toolbar'),
          pane().getByTestId('diagram-zoom'),
          toggle
        ]
        const before = await Promise.all(fixed.map(boxOf))
        await toggle.click()
        const panel = pane().locator('[data-canvas-panel]')
        await expectInside(panel, `${locale}: panel`)
        expect(await gapUnder(panel), `${locale}: under the panel`).toBeGreaterThanOrEqual(11.5)
        expect(await Promise.all(fixed.map(boxOf)), `${locale}: the panel moved nothing`).toEqual(
          before
        )
        const panelBox = await boxOf(panel)
        await iconButton().click()
        await expectInside(picker(), `${locale}: popover`)
        expect(await boxOf(panel), `${locale}: the popover moved nothing`).toEqual(panelBox)
        expect(await Promise.all(fixed.map(boxOf))).toEqual(before)

        for (const [at, name] of [
          iconButton(),
          pane().getByTestId('canvas-content-subtitle'),
          picker().getByTestId('canvas-icon-none'),
          picker().getByTestId('canvas-icon-test-tube')
        ].map((l, i) => [l, names[i]] as const)) {
          await expect(at).toHaveAccessibleName(name)
          await expect(at).toHaveAttribute('title', name)
        }
        // The app tooltip holds the `title` of whatever the pointer is over.
        await page.mouse.move(0, 0)
        for (const cell of await picker().getByRole('radio').all()) {
          expect(await cell.getAttribute('title')).toBeTruthy()
          expect(await cell.getAttribute('aria-label')).toBeTruthy()
        }
        await capture(`small-${locale}`)
        await page.keyboard.press('Escape')
      }
    } finally {
      await small.evaluate((el) => (el as HTMLElement).remove())
      await setLocale('en')
    }
  })

  test('the icon popover follows the pane', async () => {
    await showBoard()
    await select('n-two')
    await iconButton().click()
    await expect(picker()).toBeVisible()

    const short = await page.addStyleTag({
      content: '[data-testid="diagram-pane"] { height: 260px !important; flex: none !important; }'
    })
    try {
      await expect.poll(() => gapUnder(picker())).toBeGreaterThanOrEqual(11.5)
    } finally {
      await short.evaluate((el) => (el as HTMLElement).remove())
    }

    // Narrow enough for the panel to fold away, and its Icon button with it.
    const narrow = await page.addStyleTag({
      content: '[data-testid="diagram-pane"] { width: 320px !important; flex: none !important; }'
    })
    try {
      await expect(picker()).toBeHidden()
    } finally {
      await narrow.evaluate((el) => (el as HTMLElement).remove())
    }
  })

  test('where the fields sit', async () => {
    test.setTimeout(120_000)
    await showBoard()
    const subtitle = (): Locator => pane().getByTestId('canvas-content-subtitle')

    await test.step('the button opens the field, with a subtitle and without', async () => {
      await select('n-two')
      await subtitle().click()
      await expect(field()).toHaveValue('two hours')
      await expect(field()).toBeFocused()
      await page.keyboard.press('Escape')
      await select('n-third')
      await subtitle().click()
      await expect(field()).toHaveValue('')
      await expect(field()).toBeFocused()
      await page.keyboard.press('Escape')
    })

    await test.step('and is disabled with two boxes selected', async () => {
      await select('n-two', 'n-third')
      await expect(subtitle()).toHaveAttribute('aria-disabled', 'true')
      await expect(subtitle()).toHaveAttribute('title', 'Select one box to write its subtitle')
      await subtitle().click({ force: true })
      await expect(field()).toHaveCount(0)
    })

    for (const zoom of [0.5, 1, 1.5] as const) {
      await test.step(`on its line at zoom ${zoom}`, async () => {
        await showBoard()
        await setZoom(zoom)
        await select('n-two')
        await subtitle().click()
        await expectOnLine('two hours', 'n-two')
        const sizes = await page.evaluate(() => {
          const input = document.querySelector('[data-testid="diagram-rename-input"]')!
          return Number.parseFloat(getComputedStyle(input).fontSize)
        })
        expect(sizes).toBeCloseTo(11 * zoom, 1)
        const box = await boxOf(field())
        expect(box.width).toBeGreaterThanOrEqual(48)
        expect(box.height).toBeGreaterThanOrEqual(20)
        await capture(`sub-field-${zoom}`)
        await page.keyboard.press('Escape')

        await openName('n-two')
        const name = await boxOf(field())
        const icon = await boxOf(iconFrame('n-two'))
        const sub = await boxOf(textOf('n-two', 'two hours'))
        expect(overlaps(name, sub), 'the subtitle stays in sight').toBe(false)
        expect(overlaps(name, icon), 'the icon stays in sight').toBe(false)
        await capture(`name-field-${zoom}`)
        await page.keyboard.press('Escape')
      })
    }

    await test.step('the name moves up while an empty subtitle is written, and back', async () => {
      await showBoard()
      await openName('n-third')
      const whole = await boxOf(field())
      const box = await nodeBox('n-third')
      expect(whole.width, 'a plain box’s name field covers it').toBeCloseTo(box.width - 1.5, 0)
      await page.keyboard.press('Escape')

      // Room for two lines, so the name has somewhere to go.
      await select('n-third')
      await page.keyboard.press('Escape')
      writeBoard(BOARD.nodes.map((n) => (n.id === 'n-third' ? { ...n, height: 64 } : n)))
      await reload()
      const rest = centre(await boxOf(textOf('n-third', 'Ship'))).y
      await select('n-third')
      await subtitle().click()
      await expect
        .poll(async () => centre(await boxOf(textOf('n-third', 'Ship'))).y)
        .toBeLessThan(rest - 4)
      await page.keyboard.press('Enter')
      await expect
        .poll(async () => centre(await boxOf(textOf('n-third', 'Ship'))).y)
        .toBeCloseTo(rest, 0)
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
    })

    await test.step('in a box too low for both lines the field is just under it', async () => {
      await showBoard()
      await select('n-plain')
      await subtitle().click()
      const box = await nodeBox('n-plain')
      const at = await boxOf(field())
      // The body's 1.5px border adds 0.75px below the box.
      expect(at.y - (box.y + box.height - 0.75)).toBeCloseTo(4, 0)
      expect(centre(at).x).toBeCloseTo(centre(box).x, 0)
      await page.keyboard.type('low')
      expect((await boxOf(field())).y, 'it stays there while written').toBeCloseTo(at.y, 0)
      await page.keyboard.press('Escape')
    })
  })

  test('scroll with a subtitle open', async () => {
    test.setTimeout(90_000)
    await showBoard()
    const boardAt = (): Promise<Point> =>
      pane()
        .locator('.x6-graph-svg-viewport')
        .evaluate((el) => {
          const { e, f } = (el as SVGGraphicsElement).getCTM()!
          return { x: e, y: f }
        })

    await test.step('a plain scroll keeps the field open and on its line', async () => {
      await openName('n-two')
      await page.keyboard.press('Tab')
      for (const [dx, dy] of [
        [0, 90],
        [-60, -40]
      ]) {
        const from = await boardAt()
        const at = centre(await boxOf(field()))
        await page.mouse.move(at.x, at.y + 90)
        await page.mouse.wheel(dx, dy)
        await expect.poll(boardAt).toEqual({ x: from.x - dx, y: from.y - dy })
        await settled()
        await expect(field()).toHaveAccessibleName('Box subtitle')
        await expect(field()).toBeFocused()
        await expectOnLine('two hours', 'n-two')
        const now = centre(await boxOf(field()))
        expect(now.x, 'it went with the board').toBeCloseTo(at.x - dx, 0)
        expect(now.y, 'it went with the board').toBeCloseTo(at.y - dy, 0)
      }
      // The visit is still the same one: what is typed now is kept.
      await page.keyboard.type('one hour')
      await page.keyboard.press('Enter')
      expect(saved(await saveAndRead(), 'n-two').props?.subtitle).toBe('one hour')
    })

    await test.step('over the icon popover it scrolls the popover and not the board', async () => {
      // A pane too low for the whole popover, so that it has something to scroll.
      const low = await page.addStyleTag({
        content:
          '[data-testid="diagram-pane"] { width: 600px !important; height: 190px !important; flex: none !important; }'
      })
      try {
        await showBoard()
        await select('n-two')
        await iconButton().click()
        const scrolled = (): Promise<number> => picker().evaluate((el) => el.scrollTop)
        const hidden = await picker().evaluate((el) => el.scrollHeight - el.clientHeight)
        expect(hidden, 'the popover has more than it shows').toBeGreaterThan(40)
        const from = await boardAt()
        await page.mouse.move(...xy(centre(await boxOf(picker()))))
        await page.mouse.wheel(0, 30)
        await expect.poll(scrolled).toBeGreaterThan(0)
        // Past its end too: what is left over does not go to the board.
        for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 200)
        await expect.poll(scrolled).toBeGreaterThanOrEqual(hidden - 1)
        await page.mouse.wheel(0, 200)
        await page.waitForTimeout(300)
        expect(await boardAt()).toEqual(from)
        await expect(picker()).toBeVisible()
      } finally {
        await low.evaluate((el) => (el as Element).remove())
        await page.keyboard.press('Escape')
      }
    })
  })

  test('leaves a visit half way', async () => {
    test.setTimeout(120_000)

    const half = async (): Promise<void> => {
      await showBoard()
      await openName('n-two')
      await page.keyboard.type('Compile')
      await page.keyboard.press('Tab')
      await page.keyboard.type('one hour')
      await expect(pane().getByTestId('diagram-dirty-dot')).toBeVisible()
    }
    const both = (doc: SavedDoc): unknown[] => [
      saved(doc, 'n-two').label,
      saved(doc, 'n-two').props?.subtitle
    ]

    await test.step('Save', async () => {
      await half()
      await page.keyboard.press('Control+s')
      await expect(field()).toHaveCount(0)
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
      expect(both(readBoard())).toEqual(['Compile', 'one hour'])
    })

    await test.step('the Save button', async () => {
      await half()
      await pane().getByTestId('diagram-save').click()
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
      expect(both(readBoard())).toEqual(['Compile', 'one hour'])
    })

    await test.step('an export', async () => {
      await half()
      await pane().getByRole('button', { name: 'Export board', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Copy image', exact: true }).click()
      await expect(page.getByText('Image copied').first()).toHaveCount(1)
      await expect(field()).toHaveCount(0)
      await expect(textOf('n-two', 'one hour')).toHaveCount(1)
      expect(both(await saveAndRead())).toEqual(['Compile', 'one hour'])
    })

    await test.step('closing the pane', async () => {
      await half()
      await page
        .locator('[role="tab"]')
        .filter({ hasText: basename(boardPath) })
        .locator('[data-tab-close]')
        .click()
      await expect(pane()).toBeVisible()
      await expect(field()).toHaveCount(0)
      expect(both(await saveAndRead())).toEqual(['Compile', 'one hour'])
    })

    await test.step('a session changes the file', async () => {
      await half()
      await mcp.call('draw_canvas', {
        folder,
        path: boardPath,
        ops: [{ op: 'add_node', shape: 'box', x: 600, y: 0, label: 'From a session' }]
      })
      await expect(pane().getByText('This canvas changed on disk.')).toBeVisible()
      await expect(field()).toHaveValue('one hour')
      await page.keyboard.press('Enter')
      await expect(textOf('n-two', 'Compile')).toHaveCount(1)
      await expect(textOf('n-two', 'one hour')).toHaveCount(1)
      expect(both(await saveAndRead())).toEqual(['Compile', 'one hour'])
    })
  })
})

// ── Helpers ───────────────────────────────────────────────────────────────────

const pane = (): Locator => page.getByTestId('diagram-pane')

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
  writeBoard(BOARD.nodes)
  await reload()
}

function writeBoard(nodes: readonly Record<string, unknown>[]): void {
  writeFileSync(boardPath, JSON.stringify({ ...BOARD, nodes }, null, 2))
}

/** Read the file again and fit it. */
async function reload(): Promise<void> {
  // The same count of shapes is on screen before the file is read again, so wait for one of the
  // drawn shapes to be replaced.
  const drawn = await pane().locator('g.x6-node').first().elementHandle()
  await pane()
    .getByRole('button', { name: /^(Reload canvas|Recarregar canvas)$/ })
    .click()
  await page.waitForFunction((el) => !el?.isConnected, drawn)
  await expect(pane().locator('g.x6-node')).toHaveCount(readBoard().nodes.length)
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

function saved(doc: SavedDoc, id: string): SavedNode {
  const found = doc.nodes.find((n) => n.id === id)
  expect(found, `${id} in the file`).toBeDefined()
  return found as SavedNode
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
  await pane().screenshot({ path: join(CAPTURES, `${name}.png`) })
}

// ── What is on screen ─────────────────────────────────────────────────────────

const field = (): Locator => pane().getByTestId('diagram-rename-input')
const picker = (): Locator => pane().getByTestId('canvas-icon-picker')
const iconButton = (): Locator => pane().getByTestId('canvas-content-icon')

const textOf = (id: string, text: string): Locator =>
  pane().locator(`g.x6-node[data-cell-id="${id}"] text`).filter({ hasText: text })

const iconFrame = (id: string): Locator =>
  pane().locator(`g.x6-node[data-cell-id="${id}"] [data-canvas-icon-frame]`)

/** How far above the bottom of the pane it ends. */
async function gapUnder(locator: Locator): Promise<number> {
  const inner = await boxOf(locator)
  const outer = await boxOf(pane())
  return outer.y + outer.height - (inner.y + inner.height)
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

const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** The open field is on the drawn subtitle: same middle line, and its text starts where it does. */
async function expectOnLine(text: string, id: string): Promise<void> {
  await expect
    .poll(async () => {
      const line = await boxOf(textOf(id, text))
      const at = await boxOf(field())
      const align = await field().evaluate((el) => getComputedStyle(el).textAlign)
      // A left-aligned field starts 5px (its border and padding) before the text.
      const across = align === 'left' ? line.x - (at.x + 5) : centre(line).x - centre(at).x
      return Math.max(Math.abs(centre(line).y - centre(at).y), Math.abs(across))
    }, `the field on "${text}"`)
    .toBeLessThanOrEqual(1.5)
}

async function expectInside(at: Locator, what: string): Promise<void> {
  await expect(at, what).toBeVisible()
  const outer = await boxOf(pane())
  const inner = await boxOf(at)
  expect(inner.x, what).toBeGreaterThanOrEqual(outer.x)
  expect(inner.y, what).toBeGreaterThanOrEqual(outer.y)
  expect(inner.x + inner.width, what).toBeLessThanOrEqual(outer.x + outer.width)
  expect(inner.y + inner.height, what).toBeLessThanOrEqual(outer.y + outer.height)
}

/** A double-click on the name, which is above the subtitle and the middle of a plain box. */
async function openName(id: string): Promise<void> {
  const label = readBoard().nodes.find((n) => n.id === id)!.label!
  await page.mouse.dblclick(...xy(centre(await boxOf(textOf(id, label)))))
  await expect(field()).toBeFocused()
}

/** Click these shapes, the first alone and the others with Shift, in their top left part. */
async function select(...ids: string[]): Promise<void> {
  await focusPane()
  await page.keyboard.press('Escape')
  for (const [i, id] of ids.entries()) {
    const box = await nodeBox(id)
    if (i > 0) await page.keyboard.down('Shift')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 6)
    if (i > 0) await page.keyboard.up('Shift')
  }
  await expect.poll(selectedIds).toEqual([...ids].sort())
}

/** A press on the board with nothing under it. */
async function clickBlank(): Promise<void> {
  const host = await boxOf(pane().getByTestId('diagram-canvas-host'))
  await page.mouse.click(host.x + host.width - 40, host.y + host.height - 40)
}

async function selectedIds(): Promise<string[]> {
  const ids = await pane()
    .locator('.x6-widget-selection-box')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-cell-id') ?? ''))
  return ids.sort()
}
