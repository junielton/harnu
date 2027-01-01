import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { launchApp } from './fixtures/launch-app'
import { connectMcp, type McpClient } from './fixtures/mcp-client'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { realTmpdir } from '../../helpers/tmp'

/**
 * The text of a canvas box, opened, written and folded on the board, in the BUILT app (spec
 * `docs/specs/2026-12-30-canvas-links-text/spec.md`, S-2). Every gesture is made with the real
 * pointer and keyboard, positions are read from what the browser drew, and "saved" is the file on
 * disk.
 *
 * Set `HARNU_TEXT_CAPTURES` to a directory to keep pictures of the pane.
 *
 * Requires `VITE_HARNU_E2E=1 npm run build` first. NO `--remote-debugging-port` (see `launch-app.ts`).
 */

const WIDTH = 1600
const HEIGHT = 900
const STARTUP_TIMEOUT = 30_000
const CAPTURES = process.env.HARNU_TEXT_CAPTURES ?? ''

interface Point {
  x: number
  y: number
}
interface Box extends Point {
  width: number
  height: number
}
interface Part {
  by: string
  body: string
}
interface SavedNode {
  id: string
  x: number
  y: number
  width?: number
  height?: number
  label?: string
  props?: { text?: Part[]; links?: unknown[]; icon?: string; subtitle?: string }
}
interface SavedDoc {
  nodes: SavedNode[]
  edges: unknown[]
}

let app: ElectronApplication
let page: Page
let userData: string
let folder: string
let boardPath = ''
let mcp: McpClient

// ── Boards ────────────────────────────────────────────────────────────────────

const box = (
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  label: string,
  props?: Record<string, unknown>
): Record<string, unknown> => ({
  id,
  shape: 'box',
  x,
  y,
  width,
  height,
  label,
  origin: 'agent',
  ...(props ? { props } : {})
})

const mine = (...bodies: string[]): Part[] => bodies.map((body) => ({ by: 'operator', body }))
const theirs = (...bodies: string[]): Part[] => bodies.map((body) => ({ by: 'agent', body }))

const SHORT = 'First paragraph of the plan.\n\nSecond paragraph.'
const LONG = Array.from(
  { length: 12 },
  (_, i) => `Part ${i + 1} says what happens at step ${i + 1}, in a sentence long enough to wrap.`
)

const OPEN_BOARD = [
  box('n-short', 0, 0, 200, 80, 'Plan', { text: mine(SHORT) }),
  box('n-long', 320, 0, 200, 80, 'Build', { text: mine(...LONG) }),
  box('n-other', 0, 260, 132, 52, 'Ship')
]
const OPEN_EDGES = [
  { id: 'e-1', source: 'n-short', target: 'n-long', label: 'then', origin: 'agent' },
  { id: 'e-2', source: 'n-short', target: 'n-other', origin: 'agent' }
]

// ── Specs ─────────────────────────────────────────────────────────────────────

test.describe('canvas box text on the board (links S-2)', () => {
  test.beforeAll(async () => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-ci-text-'))
    folder = mkdtempSync(join(realTmpdir(), 'harnu-ci-text-board-'))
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

  test('opens over the board', async () => {
    test.setTimeout(120_000)
    await showBoard(OPEN_BOARD, OPEN_EDGES)

    await test.step('the button opens the text and folds it, and nothing moves', async () => {
      await expect(textButton('n-short')).toHaveAccessibleName('Open the text')
      await expect(textButton('n-other')).toHaveCount(0)
      const at = await drawn()
      await press('n-short')
      await expect(sheet()).toBeVisible()
      await expect(sheet()).toContainText('First paragraph of the plan.')
      await expect(textButton('n-short')).toHaveAccessibleName('Fold the text')
      expect(await drawn()).toEqual(at)
      await press('n-short')
      await expect(sheet()).toHaveCount(0)
      await expect(textButton('n-short')).toHaveAccessibleName('Open the text')
      expect(await drawn()).toEqual(at)
      await expectUntouched()
    })

    await test.step('a press on the button selects nothing and keeps what is selected', async () => {
      const handles = pane().locator('.x6-widget-transform')
      const selected = pane().locator('.x6-widget-selection-box')
      await press('n-short')
      await expect(sheet()).toBeVisible()
      await expect(selected).toHaveCount(0)
      await expect(handles).toHaveCount(0)
      await fold().click()
      await select('n-other')
      await expect(handles).toHaveCount(1)
      const theirs = await boxOf(handles)
      await press('n-short')
      await expect(sheet()).toBeVisible()
      await expect(selected).toHaveAttribute('data-cell-id', 'n-other')
      await expect(handles).toHaveCount(1)
      expect(await boxOf(handles), 'the handles stay on their box').toEqual(theirs)
      await press('n-short')
      await expect(sheet()).toHaveCount(0)
      await expect(handles).toHaveCount(1)
      await expectUntouched()
      await focusPane()
      await page.keyboard.press('Escape')
    })

    await test.step('a long text scrolls in the sheet and moves nothing', async () => {
      await press('n-long')
      const at = await drawn()
      const view = await boardAt()
      await page.mouse.move(...xy(centre(await boxOf(sheet()))))
      for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 120)
      await expect.poll(() => scrollTopOfSheet()).toBeGreaterThan(0)
      await settled()
      expect(await boardAt(), 'the end of the sheet does not scroll the board').toEqual(view)
      expect(await drawn()).toEqual(at)
      await fold().click()
      await expect(sheet()).toHaveCount(0)
      expect(await drawn()).toEqual(at)
      await expectUntouched()
    })

    await test.step('one at a time; Esc folds; a press on the board does not', async () => {
      await press('n-short')
      await press('n-long')
      await expect(sheet()).toHaveCount(1)
      await expect(sheet()).toContainText('Part 1 says')
      await expect(textButton('n-short')).toHaveAccessibleName('Open the text')
      await clickBlank()
      await expect(sheet()).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(sheet()).toHaveCount(0)
      await expectUntouched()
    })

    await test.step('a double-click on the row opens once and never writes the name', async () => {
      await page.mouse.dblclick(...xy(centre(await boxOf(textButton('n-short')))))
      await expect(sheet()).toBeVisible()
      await expect(pane().getByTestId('diagram-rename-input')).toHaveCount(0)
      await fold().click()
      const row = await nodeBox('n-short')
      await page.mouse.dblclick(row.x + row.width - 30, row.y + row.height - 8)
      await expect(pane().getByTestId('diagram-rename-input')).toHaveCount(0)
      await expectUntouched()
    })

    await test.step('a jitter under 4px opens and moves nothing', async () => {
      const at = await drawn()
      const from = centre(await boxOf(textButton('n-short')))
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(from.x + 2, from.y + 2)
      await page.mouse.up()
      await expect(sheet()).toBeVisible()
      expect(await drawn()).toEqual(at)
      await expectUntouched()
      await fold().click()
    })

    await test.step('a drag that starts on the button moves the box and opens nothing', async () => {
      const was = await nodeBox('n-short')
      const from = centre(await boxOf(textButton('n-short')))
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(from.x + 40, from.y + 40, { steps: 8 })
      await page.mouse.up()
      await settled()
      const now = await nodeBox('n-short')
      expect(now.x - was.x).toBeGreaterThan(25)
      expect(now.y - was.y).toBeGreaterThan(25)
      await expect(sheet()).toHaveCount(0)
      await expect(pane().getByTestId('diagram-dirty-dot')).toBeVisible()
      await page.keyboard.press('Control+z')
      await settled()
      expect(await nodeBox('n-short')).toEqual(was)
    })

    await test.step('in Hand the button opens too, and a drag moves only the view', async () => {
      await showBoard(OPEN_BOARD, OPEN_EDGES)
      await page.keyboard.press('h')
      await press('n-short')
      await expect(sheet()).toBeVisible()
      await press('n-short')
      await expect(sheet()).toHaveCount(0)
      const view = await boardAt()
      const from = centre(await boxOf(textButton('n-short')))
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(from.x + 2, from.y + 2)
      await page.mouse.up()
      await expect(sheet()).toBeVisible()
      await settled()
      expect(await boardAt(), 'a jitter does not pan').toEqual(view)
      await press('n-short')
      await expect(sheet()).toHaveCount(0)
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(from.x + 50, from.y + 30, { steps: 8 })
      await page.mouse.up()
      await expect.poll(boardAt).not.toEqual(view)
      await expect(sheet()).toHaveCount(0)
      await expectUntouched()
      await page.keyboard.press('v')
    })

    await test.step('a reload keeps it open, deleting the box folds it', async () => {
      await showBoard(OPEN_BOARD, OPEN_EDGES)
      await press('n-short')
      await reloadButton().click()
      await settled()
      await expect(sheet()).toContainText('First paragraph of the plan.')
      await writeBoard([box('n-short', 0, 0, 200, 80, 'Plan'), ...OPEN_BOARD.slice(1)], OPEN_EDGES)
      await reloadButton().click()
      await expect(sheet()).toHaveCount(0)
      await showBoard(OPEN_BOARD, OPEN_EDGES)
      await press('n-short')
      const node = await nodeBox('n-short')
      await page.mouse.click(node.x + node.width - 12, node.y + 8)
      await focusPane()
      await page.keyboard.press('Delete')
      await expect(pane().locator('g.x6-node[data-cell-id="n-short"]')).toHaveCount(0)
      await expect(sheet()).toHaveCount(0)
      await page.keyboard.press('Control+z')
    })
  })

  test('writes a text', async () => {
    test.setTimeout(120_000)
    await showBoard([box('n-blank', 0, 0, 200, 80, 'Notes')])

    await test.step('the panel opens an empty field; Ctrl+Enter keeps, one undo step', async () => {
      await select('n-blank')
      await expect(panelText()).toHaveAccessibleName('Open the text')
      await panelText().click()
      await expect(textField()).toBeFocused()
      await expect(textField()).toHaveValue('')
      await expect(pane().getByTestId('diagram-dirty-dot')).toBeVisible()
      await typeLines(['First paragraph.', '', 'Second paragraph.', '', '- one', '- two'])
      await page.keyboard.press('Control+Enter')
      await expect(textField()).toHaveCount(0)
      await expect(parts()).toHaveCount(1)
      await expect(sheet().locator('li')).toHaveCount(2)
      await expect(sheet().locator('p')).toHaveCount(2)
      const kept = saved(await saveAndRead(), 'n-blank')
      expect(kept.props?.text).toEqual(
        mine('First paragraph.\n\nSecond paragraph.\n\n- one\n- two')
      )
      await page.keyboard.press('Control+z')
      expect(saved(await saveAndRead(), 'n-blank').props?.text).toBeUndefined()
      await expect(sheet()).toHaveCount(0)
      await page.keyboard.press('Control+Shift+z')
      expect(saved(await saveAndRead(), 'n-blank').props?.text).toEqual(kept.props?.text)
    })

    await test.step('a press outside the field keeps', async () => {
      await press('n-blank')
      await writeBelow().click()
      await page.keyboard.type('More to do.')
      await clickBlank()
      await expect(textField()).toHaveCount(0)
      await expect(parts()).toHaveCount(2)
      await expect(sheet()).toBeVisible()
      expect(saved(await saveAndRead(), 'n-blank').props?.text).toHaveLength(2)
      await page.keyboard.press('Control+z')
      expect(saved(await saveAndRead(), 'n-blank').props?.text).toHaveLength(1)
      await page.keyboard.press('Control+Shift+z')
    })

    await test.step('Esc throws away and leaves the sheet open', async () => {
      await saveIfDirty()
      await parts().nth(1).dblclick()
      await expect(textField()).toHaveValue('More to do.')
      await page.keyboard.type(' Never.')
      await page.keyboard.press('Escape')
      await expect(textField()).toHaveCount(0)
      await expect(sheet()).toBeVisible()
      await expect(parts().nth(1)).toHaveText('More to do.')
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
    })

    await test.step('Enter on a part changes it, in one undo step', async () => {
      await parts().nth(1).focus()
      await page.keyboard.press('Enter')
      await expect(textField()).toBeFocused()
      await page.keyboard.press('Control+a')
      await page.keyboard.type('Less to do.')
      await page.keyboard.press('Control+Enter')
      expect(saved(await saveAndRead(), 'n-blank').props?.text?.[1].body).toBe('Less to do.')
      await page.keyboard.press('Control+z')
      expect(saved(await saveAndRead(), 'n-blank').props?.text?.[1].body).toBe('More to do.')
      await page.keyboard.press('Control+Shift+z')
    })

    await test.step('a visit that changes nothing adds no step', async () => {
      await saveIfDirty()
      await reload()
      await press('n-blank')
      await parts().nth(0).dblclick()
      await page.keyboard.press('Control+Enter')
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
      await expect(pane().getByTestId('diagram-undo')).toBeDisabled()
    })

    await test.step('an empty part leaves the file, the last one leaves the button', async () => {
      for (const left of [1, 0]) {
        await parts().nth(0).dblclick()
        await page.keyboard.press('Control+a')
        await page.keyboard.type('   ')
        await page.keyboard.press('Control+Enter')
        await expect(parts()).toHaveCount(left)
        expect(saved(await saveAndRead(), 'n-blank').props?.text ?? []).toHaveLength(left)
      }
      await expect(sheet()).toBeVisible()
      await expect(writeBelow()).toBeVisible()
      await page.keyboard.press('Control+z')
      await expect(parts()).toHaveCount(1)
    })

    await test.step('after reopen the file and the screen agree', async () => {
      await saveIfDirty()
      await writeBelow().click()
      await typeLines(['Last one, with **bold**.'])
      await page.keyboard.press('Control+Enter')
      const file = saved(await saveAndRead(), 'n-blank')
      await page.keyboard.press('Escape')
      await reload()
      await press('n-blank')
      await expect(parts()).toHaveCount(file.props!.text!.length)
      await expect(parts().nth(0)).toContainText('Less to do.')
      await expect(parts().nth(1).locator('strong')).toHaveText('bold')
      await fold().click()
    })
  })

  test('whose words', async () => {
    test.setTimeout(120_000)
    await showBoard([
      box('n-both', 0, 0, 200, 80, 'Review', {
        text: [...theirs('The session wrote this.'), ...mine('I wrote this.')]
      })
    ])

    await test.step("an agent's part says so, the operator's says nothing", async () => {
      await press('n-both')
      await expect(parts()).toHaveCount(2)
      await expect(agentCaption(0)).toHaveText('Added by an agent')
      await expect(agentCaption(1)).toHaveCount(0)
    })

    await test.step("a changed part is the operator's, and replaceText leaves it", async () => {
      await parts().nth(0).dblclick()
      await page.keyboard.press('Control+a')
      await page.keyboard.type('I corrected this.')
      await page.keyboard.press('Control+Enter')
      await expect(agentCaption(0)).toHaveCount(0)
      expect(saved(await saveAndRead(), 'n-both').props?.text).toEqual(
        mine('I corrected this.', 'I wrote this.')
      )
      await agentWrites({ replaceText: 'Said again by the session.' }, 'n-both')
      await expect(parts()).toHaveCount(3)
      expect(saved(readBoard(), 'n-both').props?.text).toEqual([
        ...mine('I corrected this.', 'I wrote this.'),
        ...theirs('Said again by the session.')
      ])
    })

    for (const typed of [' And more.', '']) {
      const what = typed ? 'changed' : 'opened and not yet changed'
      await test.step(`a session's write while a field is ${what}`, async () => {
        await saveIfDirty()
        await expect(sheet()).toBeVisible()
        await parts().nth(1).dblclick()
        if (typed) await page.keyboard.type(typed)
        const held = await textField().inputValue()
        await agentWrites({ addText: `From the session while ${what}.` }, 'n-both')
        await expect(pane().getByTestId('diagram-stale-banner')).toBeVisible()
        await expect(textField()).toBeFocused()
        await expect(textField()).toHaveValue(held)
        if (!typed) await page.keyboard.type(' Kept anyway.')
        const kept = await textField().inputValue()
        await page.keyboard.press('Control+Enter')
        const after = saved(await saveAndRead(), 'n-both')
        expect(after.props?.text?.[1]).toEqual(mine(kept)[0])
        await reloadIfStale()
      })
    }
  })

  test('the row has room', async () => {
    test.setTimeout(150_000)
    const TWO_LINES = { icon: 'wrench', subtitle: 'two hours' }

    await test.step('name, subtitle and icon do not meet the row', async () => {
      await showBoard(
        [57, 120, 200].map((h, i) =>
          box(`n-${h}`, i * 260, 0, 200, h, 'Build', { ...TWO_LINES, text: mine(SHORT) })
        )
      )
      for (const h of [57, 120, 200]) {
        const line = await boxOf(rowLine(`n-${h}`))
        const over = [
          textOf(`n-${h}`, 'Build'),
          pane().locator(`g.x6-node[data-cell-id="n-${h}"] [data-canvas-icon-frame]`),
          ...(h >= 120 ? [textOf(`n-${h}`, 'two hours')] : [])
        ]
        for (const part of over) {
          const at = await boxOf(part)
          expect(at.y + at.height, `${h}: above the line`).toBeLessThanOrEqual(line.y + 0.5)
        }
        const button = await boxOf(textButton(`n-${h}`))
        const node = await nodeBox(`n-${h}`)
        expect(button.y, `${h}: button under the line`).toBeGreaterThanOrEqual(line.y)
        expect(button.y + button.height).toBeLessThanOrEqual(node.y + node.height + 0.5)
      }
      await capture('row-heights')
    })

    await test.step('a box grows only when its content and the row do not fit', async () => {
      await showBoard([
        box('n-fits', 0, 0, 200, 120, 'Plan'),
        box('n-tight', 260, 0, 200, 64, 'Build', TWO_LINES),
        box('n-thin', 520, 0, 48, 80, '')
      ])
      for (const id of ['n-fits', 'n-tight', 'n-thin']) {
        await select(id)
        await panelText().click()
        await page.keyboard.type('A note.')
        await page.keyboard.press('Control+Enter')
        await page.keyboard.press('Escape')
      }
      const after = await saveAndRead()
      const size = (id: string): [number, number, number | undefined, number | undefined] => {
        const n = saved(after, id)
        return [n.x, n.y, n.width, n.height]
      }
      expect(size('n-fits')).toEqual([0, 0, 200, 120])
      expect(size('n-tight')).toEqual([260, 0, 200, 81])
      expect(size('n-thin')).toEqual([520, 0, 50, 80])
      // The growth is part of the act's undo step: three acts, three steps.
      for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z')
      const back = await saveAndRead()
      expect(saved(back, 'n-tight').height).toBe(64)
      expect(saved(back, 'n-thin').width).toBe(48)
      await expect(pane().getByTestId('diagram-undo')).toBeDisabled()
    })

    await test.step('a box with links only has the row and no text button', async () => {
      await showBoard([
        box('n-links', 0, 0, 160, 80, 'Docs', {
          links: [{ kind: 'url', ref: 'https://example.invalid/a', by: 'agent' }]
        }),
        box('n-none', 240, 0, 160, 80, 'Bare')
      ])
      await expect(rowLine('n-links')).toHaveCount(1)
      await expect(textButton('n-links')).toHaveCount(0)
      await expect(rowLine('n-none')).toHaveCount(0)
    })

    await test.step('the picture and the exports show the row, folded', async () => {
      const board = [box('n-a', 0, 0, 160, 80, '', { text: mine(SHORT) })]
      const bare = [box('n-a', 0, 0, 160, 80, '')]
      // The middle line of the glyph, 10 + 14..24 across and 12 down the row, at scale 2 inside
      // the picture's 24px margin.
      const glyph = { x: (24 + 10 + 19) * 2, y: (24 + 80 - 24 + 12) * 2 }
      const rule = { x: (24 + 100) * 2, y: (24 + 80 - 24) * 2 }
      await showBoard(bare)
      const without = await picture()
      await showBoard(board)
      await press('n-a')
      // Said here, so that a press lost to a redraw does not read as an export that folds.
      await expect(sheet()).toBeVisible()
      const withRow = await picture()
      expect(await darkAt(without, glyph), 'no glyph without a text').toBe(false)
      expect(await darkAt(withRow, glyph), 'the glyph is in the picture').toBe(true)
      expect(await darkAt(without, rule)).toBe(false)
      expect(await darkAt(withRow, rule), 'the line is in the picture').toBe(true)

      const folded = 'M6 9l3 3-3 3M14 6h10M14 12h10M14 18h6'
      const svg = await exportSvg(join(folder, 'row.svg'))
      expect(svg).toContain(folded)
      const png = await exportPng(join(folder, 'row.png'))
      expect(await darkAt(png, glyph)).toBe(true)
      expect(await darkAt(png, rule)).toBe(true)
      await expect(sheet(), 'the export leaves the sheet as it is').toBeVisible()
    })
  })

  test('fits and follows', async () => {
    test.setTimeout(180_000)
    await showBoard([box('n-long', 0, 0, 200, 80, 'Build', { text: mine(...LONG) })])
    const small = await page.addStyleTag({
      content:
        '[data-testid="diagram-pane"] { width: 420px !important; height: 320px !important; flex: none !important; }'
    })
    try {
      await expect.poll(async () => Math.round((await boxOf(pane())).width)).toBe(420)
      for (const zoom of [0.5, 1, 2] as const) {
        await test.step(`inside the pane at zoom ${zoom}`, async () => {
          await reload()
          await zoomTo(zoom)
          await press('n-long')
          await expectInset()
          await expect.poll(async () => Math.round((await boxOf(sheet())).width)).toBe(360)
          const hidden = await sheet().evaluate((el) => {
            const scroller = el.querySelector('[data-canvas-sheet-scroll]') ?? el
            return scroller.scrollHeight - scroller.clientHeight
          })
          expect(hidden, 'the text is longer than the pane').toBeGreaterThan(100)
          await capture(`sheet-zoom-${zoom}`)
          await fold().click()
        })
      }

      await test.step('it follows its box through scroll and zoom, and hides with it', async () => {
        await reload()
        await press('n-long')
        const offset = async (): Promise<Point> => {
          const s = await boxOf(sheet())
          const n = await nodeBox('n-long')
          return { x: Math.round(s.x - n.x), y: Math.round(s.y - n.y) }
        }
        const host = await boxOf(pane().getByTestId('diagram-canvas-host'))
        await page.mouse.move(host.x + host.width - 6, host.y + host.height - 6)
        const view = await boardAt()
        const was = await boxOf(sheet())
        await page.mouse.wheel(0, 40)
        await expect.poll(boardAt).toEqual({ x: view.x, y: view.y - 40 })
        await expect.poll(async () => (await boxOf(sheet())).y).toBeLessThanOrEqual(was.y)
        await expectInset()
        for (let i = 0; i < 20; i++) await page.mouse.wheel(400, 0)
        await expect(sheet()).toBeHidden()
        for (let i = 0; i < 20; i++) await page.mouse.wheel(-400, 0)
        await expect(sheet()).toBeVisible()
        await reload()
        // The Escape that `reload` ends with folded it.
        await press('n-long')
        await page.mouse.move(host.x + host.width - 6, host.y + host.height - 6)
        const before = await offset()
        await page.keyboard.down('Control')
        await page.mouse.wheel(0, 100)
        await page.keyboard.up('Control')
        await settled()
        await expectInset()
        expect(await offset(), 'it went with its box').not.toEqual(before)
        await fold().click()
      })

      for (const [locale, names] of [
        ['en', ['Open the text', 'Fold the text', 'Fold the text', 'Write below']],
        ['pt-BR', ['Abrir o texto', 'Recolher o texto', 'Recolher o texto', 'Escrever abaixo']]
      ] as const) {
        await test.step(`by keyboard alone, with names and tooltips (${locale})`, async () => {
          await setLocale(locale)
          await reload()
          await expect(textButton('n-long')).toHaveAccessibleName(names[0])
          await expect.poll(() => tooltipOf(textButton('n-long'))).toBe(names[0])
          await select('n-long')
          const toggle = pane().getByTestId('canvas-properties-toggle')
          if (await toggle.isVisible()) {
            await toggle.focus()
            await page.keyboard.press('Enter')
          }
          await expect(panelText()).toHaveAccessibleName(names[0])
          await expect.poll(() => tooltipOf(panelText())).toBe(names[0])
          await panelText().focus()
          await page.keyboard.press('Enter')
          await expect(sheet()).toBeVisible()
          await expect(sheet()).toHaveRole('dialog')
          await expect(sheet()).toHaveAccessibleName('Build')
          await expect.poll(() => tooltipOf(panelText())).toBe(names[1])
          await expect(fold()).toBeFocused()
          await expect.poll(() => tooltipOf(fold())).toBe(names[2])
          await expect(fold()).toHaveAccessibleName(names[2])
          await page.keyboard.press('Tab')
          await expect(parts().nth(0)).toBeFocused()
          await page.keyboard.press('Shift+Tab')
          await expect(fold()).toBeFocused()
          for (let i = 0; i < LONG.length + 1; i++) await page.keyboard.press('Tab')
          await expect(writeBelow()).toBeFocused()
          await expect(writeBelow()).toHaveAccessibleName(names[3])
          await expect.poll(() => tooltipOf(writeBelow())).toBe(names[3])
          // No board key acts from the sheet.
          await page.keyboard.press('Delete')
          await page.keyboard.press('Backspace')
          await page.keyboard.press('h')
          await expect(pane().locator('g.x6-node')).toHaveCount(1)
          await expect(pane().getByTestId('canvas-tool-select')).toHaveAttribute(
            'aria-pressed',
            'true'
          )
          await page.keyboard.press('Escape')
          await expect(sheet()).toHaveCount(0)
          await expect(panelText()).toBeFocused()
          await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
        })
      }
    } finally {
      await small.evaluate((el) => (el as HTMLElement).remove())
      await setLocale('en')
    }
  })

  test('fetches no image', async () => {
    test.setTimeout(90_000)
    const asked: string[] = []
    const record = (url: string): void => {
      if (/example\.invalid|pixel-relative|data:image\/png;base64,iVBOR/.test(url)) asked.push(url)
    }
    page.on('request', (request) => record(request.url()))
    const PIXEL =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=='
    await showBoard([
      box('n-images', 0, 0, 200, 80, 'Shots', {
        text: theirs(
          '![a web picture](https://example.invalid/web.png)',
          `![a data picture](${PIXEL})`,
          '![a relative picture](assets/pixel-relative.png)',
          [
            '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>',
            '<style>*{position:fixed;inset:0}</style>',
            '[run](javascript:window.__pwned=3) [data](data:text/html,<script>1</script>)',
            '```\nunclosed fence'
          ].join('\n\n'),
          `${'w'.repeat(20_000)}\n\nمرحبا بالعالم`
        )
      })
    ])
    await press('n-images')
    for (const alt of ['a web picture', 'a data picture', 'a relative picture']) {
      await expect(sheet()).toContainText(alt)
    }
    await expect(sheet().locator('img')).toHaveCount(0)
    await expect(sheet().locator('script, style, iframe')).toHaveCount(0)
    await expect(sheet().locator('[onerror]')).toHaveCount(0)
    const hrefs = await sheet()
      .locator('a')
      .evaluateAll((els) => els.map((el) => el.getAttribute('href') ?? ''))
    expect(hrefs.filter((h) => /^(javascript|data):/i.test(h))).toEqual([])
    const wide = await sheet().evaluate((el) => {
      const scroller = el.querySelector('[data-canvas-sheet-scroll]') ?? el
      return scroller.scrollWidth - scroller.clientWidth
    })
    expect(wide, 'one long word does not widen the sheet').toBeLessThanOrEqual(0)
    await settled()
    await page.waitForTimeout(500)
    expect(asked).toEqual([])
    expect(
      await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)
    ).toBeUndefined()
    await capture('hostile')
    await fold().click()
  })

  test('always room to write', async () => {
    test.setTimeout(120_000)
    await showBoard([box('n-full', 0, 0, 200, 80, 'Log')])

    await test.step('after the most a session may write, the operator adds a part', async () => {
      const most = Array.from({ length: 16 }, (_, i) => `${i}`.padEnd(750, '.'))
      const res = await mcp.send('draw_canvas', {
        folder,
        path: basenameOfBoard(),
        open: false,
        ops: most.map((body) => ({ op: 'update_node', id: 'n-full', addText: body }))
      })
      expect(res.isError, res.text).toBe(false)
      await reload()
      await press('n-full')
      await expect(parts()).toHaveCount(16)
      await expect(writeBelow()).toBeEnabled()
      await writeBelow().click()
      await page.keyboard.type('Mine, after theirs.')
      await page.keyboard.press('Control+Enter')
      const text = saved(await saveAndRead(), 'n-full').props!.text!
      expect(text).toHaveLength(17)
      expect(text[16]).toEqual(mine('Mine, after theirs.')[0])
    })

    await test.step('near the limit the field says how many are left', async () => {
      await page.keyboard.press('Escape')
      await showBoard([box('n-full', 0, 0, 200, 80, 'Log', { text: mine('a'.repeat(3900)) })])
      await press('n-full')
      await parts().nth(0).dblclick()
      await expect(sheet().getByTestId('canvas-text-left')).toHaveText('100 characters left')
      await page.keyboard.press('Control+End')
      await page.keyboard.insertText('b'.repeat(400))
      await expect(textField()).toHaveValue('a'.repeat(3900) + 'b'.repeat(100))
      await expect(sheet().getByTestId('canvas-text-left')).toHaveText('0 characters left')
      await page.keyboard.press('Escape')
    })

    for (const [why, full] of [
      ['20 parts', Array.from({ length: 20 }, (_, i) => `part ${i}`)],
      ['16000 characters', Array.from({ length: 4 }, () => 'a'.repeat(4000))]
    ] as const) {
      await test.step(`on a box with ${why} "Write below" is disabled and says why`, async () => {
        await showBoard([box('n-full', 0, 0, 200, 80, 'Log', { text: mine(...full) })])
        await press('n-full')
        await expect(writeBelow()).toHaveAttribute('aria-disabled', 'true')
        await expect(writeBelow()).toHaveAttribute('title', 'This text is full')
        await writeBelow().click({ force: true })
        await expect(textField()).toHaveCount(0)
        await fold().click()
      })
    }
  })

  test('a press made while writing is not lost', async () => {
    test.setTimeout(240_000)
    const link = 'https://example.invalid/docs'
    const words = 'Third part with some words to select.'
    const board = [
      box('n-note', 0, 0, 200, 80, 'Notes', {
        text: mine('First part.', `Second part, with [a link](${link}).`, words)
      })
    ]
    const part = (at: number): Locator => sheet().locator(`[data-canvas-part="${at}"]`)
    /** A new field with this many lines the kept text will not have. */
    const writeAndGrow = async (extra: number): Promise<void> => {
      await writeBelow().click()
      await typeLines(['Being written.', ...Array<string>(extra).fill('')])
    }
    /** Move the view so that the box stands at the foot of the pane: its sheet then opens above. */
    const toTheFoot = async (): Promise<void> => {
      const host = await boxOf(pane().getByTestId('diagram-canvas-host'))
      const at = await nodeBox('n-note')
      const foot = host.y + host.height - 60
      // Over a blank part of the board: a wheel on a floating bar moves nothing.
      await page.mouse.move(host.x + 160, host.y + host.height / 2)
      await page.mouse.wheel(0, -(foot - (at.y + at.height)))
      await expect.poll(async () => (await nodeBox('n-note')).y).toBeGreaterThan(at.y + 100)
      await settled()
    }

    for (const held of [0, 110, 400]) {
      for (const extra of [1, 5]) {
        await test.step(`"Write below", held ${held} ms, ${extra} lines`, async () => {
          await showBoard(board)
          await press('n-note')
          await writeAndGrow(extra)
          await pressHeld(writeBelow(), held)
          await expect(parts()).toHaveCount(4)
          await expect(textField()).toHaveValue('')
          await expect(textField()).toBeFocused()
          await page.keyboard.press('Escape')
        })

        await test.step(`"Fold" of a sheet above, held ${held} ms, ${extra} lines`, async () => {
          await showBoard(board)
          await toTheFoot()
          await press('n-note')
          // The sheet is placed once it knows how high it is.
          await expect
            .poll(async () => (await boxOf(sheet())).y)
            .toBeLessThan((await nodeBox('n-note')).y)
          await writeAndGrow(extra)
          await pressHeld(fold(), held)
          await expect(sheet()).toHaveCount(0)
          expect(saved(await saveAndRead(), 'n-note').props?.text).toHaveLength(4)
        })
      }
    }

    for (const where of ['under', 'above']) {
      await test.step(`a double-click on a later part, the sheet ${where} the box`, async () => {
        await showBoard(board)
        if (where === 'above') await toTheFoot()
        await press('n-note')
        await part(0).dblclick()
        await expect(textField()).toHaveValue('First part.')
        for (let i = 0; i < 5; i++) await page.keyboard.press('Enter')
        await doubleClickByHand(part(2))
        await expect(textField()).toHaveValue(words)
        await expect(textField()).toBeFocused()
        await expect(part(0)).toContainText('First part.')
        await expect(pane().getByTestId('diagram-rename-input')).toHaveCount(0)
        await page.keyboard.press('Escape')
      })
    }

    await test.step('a press on another part keeps, and the focus goes to it', async () => {
      await showBoard(board)
      await press('n-note')
      await writeAndGrow(5)
      await pressHeld(part(1), 110)
      await expect(textField()).toHaveCount(0)
      await expect(part(1)).toBeFocused()
      await expect(parts()).toHaveCount(4)
    })

    await test.step('a press on a link keeps and opens the link', async () => {
      await app.evaluate(({ shell }) => {
        const opened: string[] = []
        Object.assign(globalThis, { harnuOpened: opened })
        shell.openExternal = async (url) => {
          opened.push(url)
        }
      })
      await showBoard(board)
      await press('n-note')
      await part(0).dblclick()
      for (let i = 0; i < 5; i++) await page.keyboard.press('Enter')
      await pressHeld(sheet().getByRole('link', { name: 'a link' }), 110)
      await expect(textField()).toHaveCount(0)
      await expect
        .poll(() => app.evaluate(() => (globalThis as { harnuOpened?: string[] }).harnuOpened))
        .toEqual([link])
    })

    await test.step('a drag in another part selects words, and keeps', async () => {
      await showBoard(board)
      await press('n-note')
      await writeAndGrow(5)
      const text = await boxOf(part(2).locator('p'))
      await page.mouse.move(text.x + 2, text.y + 6)
      await page.mouse.down()
      await page.mouse.move(text.x + 120, text.y + 6, { steps: 8 })
      await page.mouse.up()
      await expect(textField()).toHaveCount(0)
      const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '')
      expect(selected).toContain('Third part')
      await fold().click()
    })
  })

  test('the keyboard stays in the sheet', async () => {
    test.setTimeout(120_000)
    await showBoard([box('n-keys', 0, 0, 200, 80, 'Keys', { text: mine('One.', 'Two.') })])

    await test.step('an undo takes the focused part: undo, redo, Save and Esc go on', async () => {
      await press('n-keys')
      await writeBelow().click()
      await page.keyboard.type('Three.')
      await page.keyboard.press('Control+Enter')
      await expect(parts().nth(2)).toBeFocused()
      await page.keyboard.press('Control+z')
      await expect(parts()).toHaveCount(2)
      await expect(writeBelow()).toBeFocused()
      await page.keyboard.press('Control+Shift+z')
      await expect(parts()).toHaveCount(3)
      await page.keyboard.press('Control+s')
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
      expect(saved(readBoard(), 'n-keys').props?.text).toHaveLength(3)
      await page.keyboard.press('Escape')
      await expect(sheet()).toHaveCount(0)
    })

    await test.step("a session's write takes the focused part", async () => {
      await showBoard([box('n-keys', 0, 0, 200, 80, 'Keys', { text: theirs('One.', 'Two.') })])
      await press('n-keys')
      await parts().nth(1).focus()
      await agentWrites({ replaceText: 'Only this now.' }, 'n-keys')
      await expect(parts()).toHaveCount(1)
      await expect(writeBelow()).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(sheet()).toHaveCount(0)
    })

    await test.step('with another part in its place, the focus goes there', async () => {
      await showBoard([
        box('n-keys', 0, 0, 200, 80, 'Keys', {
          text: [...theirs('Theirs.'), ...mine('Mine.')]
        })
      ])
      await press('n-keys')
      await parts().nth(0).focus()
      await agentWrites({ replaceText: 'Said again.' }, 'n-keys')
      await expect(parts().nth(0)).toHaveText('Mine.')
      await expect(parts().nth(0)).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(sheet()).toHaveCount(0)
    })
  })

  test('Ctrl+S while writing keeps and saves', async () => {
    test.setTimeout(120_000)
    await showBoard([
      box('n-text', 0, 0, 200, 80, 'Plan', { text: mine('Already here.') }),
      box('n-move', 320, 0, 132, 52, 'Move')
    ])
    const was = saved(readBoard(), 'n-move')
    const from = centre(await nodeBox('n-move'))
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x, from.y + 80, { steps: 8 })
    await page.mouse.up()
    await expect(pane().getByTestId('diagram-dirty-dot')).toBeVisible()
    await press('n-text')
    await writeBelow().click()
    await page.keyboard.type('Saved by the keys.')
    await page.keyboard.press('Control+s')
    await expect(textField()).toHaveCount(0)
    await expect(parts().nth(1)).toBeFocused()
    await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
    const doc = readBoard()
    expect(saved(doc, 'n-text').props?.text).toEqual(mine('Already here.', 'Saved by the keys.'))
    expect(saved(doc, 'n-move').y).toBeGreaterThan(was.y)

    await writeBelow().click()
    await page.keyboard.press('Control+s')
    await expect(textField()).toHaveCount(0)
    await expect(writeBelow()).toBeFocused()
    await expect(parts()).toHaveCount(2)
  })

  test('says how it works and keeps line breaks', async () => {
    test.setTimeout(120_000)
    const hint = (): Locator => sheet().getByTestId('canvas-text-hint')
    const counter = (): Locator => sheet().getByTestId('canvas-text-left')
    // Tall enough that a full field does not fit under it in the sheet's 420px.
    await showBoard([
      box('n-how', 0, 0, 200, 80, 'How', { text: mine('Here already.\n\nTwo.\n\nThree.') })
    ])
    await press('n-how')

    await test.step('a part says how it is changed', async () => {
      await expect.poll(() => tooltipOf(parts().nth(0))).toBe('Double-click to change')
      await expect(parts().nth(0)).toHaveAccessibleDescription('Press Enter to change')
    })

    await test.step('the open field says how to keep and discard', async () => {
      await expect(hint()).toHaveCount(0)
      await writeBelow().click()
      await expect(hint()).toHaveText('Ctrl+Enter to keep, Esc to discard')
      await textField().fill('x'.repeat(3700))
      await expect(counter()).toHaveCount(0)
      const below = await laidOutAt(writeBelow())
      await textField().fill('x'.repeat(3850))
      await expect(counter()).toHaveText('150 characters left')
      await expect(counter(), 'the line is not below the fold of the sheet').toBeInViewport({
        ratio: 1
      })
      expect(await laidOutAt(writeBelow()), 'nothing below moves').toBe(below)
      const line = await boxOf(hint())
      // Both start on one line. How many lines the words take is the system font's doing.
      expect(Math.abs((await boxOf(counter())).y - line.y), 'one line').toBeLessThan(1)
      await setLocale('pt-BR')
      await expect(hint()).toHaveText('Ctrl+Enter mantém, Esc descarta')
      expect(await hint().evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      // A wider system font than this machine's: spaced letters stand in for one.
      const wide = await page.addStyleTag({
        content: '[data-testid="canvas-text-sheet"] p { letter-spacing: 1.5px; }'
      })
      await textField().fill('x'.repeat(3700))
      await expect(counter()).toHaveCount(0)
      const under = await laidOutAt(writeBelow())
      await textField().fill('x'.repeat(3850))
      await expect(counter()).toHaveText('150 caracteres restantes')
      expect(await laidOutAt(writeBelow()), 'nothing below moves in a wide font').toBe(under)
      expect(
        await hint().evaluate((el) => el.scrollWidth <= el.clientWidth),
        'the words are not cut'
      ).toBe(true)
      expect(Math.abs((await boxOf(counter())).y - (await boxOf(hint())).y)).toBeLessThan(1)
      await wide.evaluate((el) => (el as unknown as Element).remove())
      await setLocale('en')
      await page.keyboard.press('Escape')
    })

    await test.step('one Enter is one line break, and the file keeps the source', async () => {
      await writeBelow().click()
      await typeLines(['Goals', 'ship the API', 'write the docs'])
      await page.keyboard.press('Control+Enter')
      expect(await parts().nth(1).innerText()).toBe('Goals\nship the API\nwrite the docs')
      expect(saved(await saveAndRead(), 'n-how').props?.text?.[1].body).toBe(
        'Goals\nship the API\nwrite the docs'
      )
    })

    await test.step('an emptied part is removed, and the field opens on the one chosen', async () => {
      await showBoard([box('n-how', 0, 0, 200, 80, 'How', { text: mine('one', 'two', 'three') })])
      await press('n-how')
      await parts().nth(0).dblclick()
      await page.keyboard.press('Control+a')
      await page.keyboard.press('Backspace')
      await page.keyboard.press('Tab')
      await page.keyboard.press('Enter')
      await expect(textField()).toHaveValue('two')
      await expect(parts()).toHaveCount(1)
      await page.keyboard.press('Escape')
    })
  })

  test('a selection made beside an emptied part stays', async () => {
    await showBoard([
      box('n-sel', 0, 0, 200, 80, 'Notes', {
        text: mine('First part.', 'Second part.', 'Third part with some words to select.')
      })
    ])
    await press('n-sel')
    await parts().nth(0).dblclick()
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Backspace')
    const text = await boxOf(sheet().locator('[data-canvas-part="2"] p'))
    await page.mouse.move(text.x + 2, text.y + 6)
    await page.mouse.down()
    await page.mouse.move(text.x + 120, text.y + 6, { steps: 8 })
    await page.mouse.up()
    await expect(textField()).toHaveCount(0)
    await expect(parts()).toHaveCount(2)
    await sheetStill()
    const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '')
    expect(selected).toContain('Third part')
    await fold().click()
  })

  test('the sheet scrollbar leaves the field open', async () => {
    await showBoard([
      box('n-bar', 0, 0, 200, 80, 'Long', {
        text: mine(...Array.from({ length: 12 }, (_, i) => `${LONG[i]} ${LONG[i]}`))
      })
    ])
    await press('n-bar')
    await writeBelow().click()
    await page.keyboard.type('Being written.')
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft')
    const caret = (): Promise<number> =>
      textField().evaluate((el) => (el as unknown as HTMLTextAreaElement).selectionStart)
    const at = await caret()
    const scroller = sheet().locator('[data-canvas-sheet-scroll]')
    await sheetStill()
    const was = await scrollTopOfSheet()
    const rect = await boxOf(scroller)
    const bar = await scroller.evaluate((el) => {
      const h = el as unknown as HTMLElement
      return {
        width: h.offsetWidth - h.clientWidth,
        // Where the middle of the thumb stands, as a share of the track.
        thumb: (h.scrollTop + h.clientHeight / 2) / h.scrollHeight
      }
    })
    expect(bar.width, 'the sheet has a scrollbar to drag').toBeGreaterThan(0)
    const x = rect.x + rect.width - bar.width / 2
    const y = rect.y + rect.height * bar.thumb
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y - 60, { steps: 8 })
    await page.mouse.up()
    await expect.poll(scrollTopOfSheet, 'the drag was on the scrollbar').toBeLessThan(was)
    await sheetStill()
    await expect(textField()).toHaveValue('Being written.')
    await expect(textField()).toBeFocused()
    expect(await caret()).toBe(at)
    await page.keyboard.press('Escape')
    await fold().click()
  })

  test('in a narrow sheet the caption does not run under the count', async () => {
    await showBoard([box('n-thin', 0, 0, 200, 80, 'Thin', { text: mine('x') })])
    await press('n-thin')
    await setLocale('pt-BR')
    // A pane about 220 wide leaves the sheet 196.
    const narrow = await page.addStyleTag({
      content: '[data-testid="canvas-text-sheet"] { width: 196px !important; }'
    })
    await writeBelow().click()
    const hint = sheet().getByTestId('canvas-text-hint')
    await textField().fill('x'.repeat(3700))
    const below = await laidOutAt(writeBelow())
    await textField().fill('x'.repeat(3900))
    const count = sheet().getByTestId('canvas-text-left')
    await expect(count).toHaveText('100 caracteres restantes')
    expect(
      await hint.evaluate((el) => el.scrollWidth <= el.clientWidth),
      'no word sticks out'
    ).toBe(true)
    expect(await laidOutAt(writeBelow()), 'nothing below moves').toBe(below)
    const words = await boxOf(hint)
    const left = await boxOf(count)
    const apart = left.y >= words.y + words.height - 1 || left.x >= words.x + words.width - 1
    expect(apart, 'the count stands beside the words or under them').toBe(true)
    await page.keyboard.press('Escape')
    await narrow.evaluate((el) => (el as unknown as Element).remove())
    await setLocale('en')
    await fold().click()
  })

  test('what is wide scrolls, and a low box draws no row', async () => {
    test.setTimeout(120_000)
    const deep = Array.from({ length: 40 }, (_, i) => `${'  '.repeat(i)}- level ${i}`).join('\n')

    await test.step('a deep list scrolls sideways inside the sheet', async () => {
      await showBoard([box('n-deep', 0, 0, 200, 80, 'Deep', { text: mine(deep) })])
      await press('n-deep')
      const scroller = sheet().locator('[data-canvas-sheet-scroll]')
      expect(await scroller.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(100)
      const view = await boardAt()
      await page.mouse.move(...xy(centre(await boxOf(sheet()))))
      await page.mouse.wheel(600, 0)
      await expect.poll(() => scroller.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
      await settled()
      expect(await boardAt()).toEqual(view)
      await fold().click()
    })

    await test.step('a box lower than its row draws none, and "Text" still opens it', async () => {
      await showBoard([
        box('n-low', 0, 0, 200, 20, 'Tiny', { text: mine('Still here.') }),
        box('n-ok', 0, 120, 200, 80, 'Plan', { text: mine('x') })
      ])
      await expect(textButton('n-ok')).toBeVisible()
      await expect(textButton('n-low')).toBeHidden()
      await expect(rowLine('n-low')).toBeHidden()
      const svg = await exportSvg(join(folder, 'low.svg'))
      const glyph = 'M6 9l3 3-3 3M14 6h10M14 12h10M14 18h6'
      expect(svg.split(glyph).length - 1, 'one row is drawn, not two').toBe(1)
      await select('n-low')
      await panelText().click()
      await expect(sheet()).toContainText('Still here.')
      await fold().click()
      await expectUntouched()
    })
  })
})

// ── What is on screen ─────────────────────────────────────────────────────────

const pane = (): Locator => page.getByTestId('diagram-pane')
const sheet = (): Locator => pane().getByTestId('canvas-text-sheet')
const fold = (): Locator => sheet().getByTestId('canvas-text-fold')
const parts = (): Locator => sheet().getByTestId('canvas-text-part')
const textField = (): Locator => sheet().getByTestId('canvas-text-field')
const writeBelow = (): Locator => sheet().getByTestId('canvas-text-write')
const panelText = (): Locator => pane().getByTestId('canvas-content-text')
const reloadButton = (): Locator =>
  pane().getByRole('button', { name: /^(Reload canvas|Recarregar canvas)$/ })
/** The caption over the `at`-th part, when it is an agent's. */
const agentCaption = (at: number): Locator =>
  sheet().getByTestId('canvas-text-entry').nth(at).getByTestId('canvas-text-agent')

const cell = (id: string): Locator => pane().locator(`g.x6-node[data-cell-id="${id}"]`)
const textButton = (id: string): Locator => cell(id).locator('[data-canvas-text-button]')
const rowLine = (id: string): Locator => cell(id).locator('[data-canvas-row-line]')
const textOf = (id: string, text: string): Locator =>
  cell(id).locator('text').filter({ hasText: text })
const nodeBox = (id: string): Promise<Box> => boxOf(cell(id).locator(':scope > :first-child'))

/** The tooltip of a control. While one rests on it, the app's tooltip layer parks `title`. */
const tooltipOf = (locator: Locator): Promise<string> =>
  locator.evaluate((el) => el.getAttribute('title') || el.getAttribute('data-harnu-title') || '')

/** Where it is drawn. It retries: the pane redraws on its own when the file changes. */
async function boxOf(locator: Locator): Promise<Box> {
  let at: Box | null = null
  await expect
    .poll(async () => (at = await locator.boundingBox()), `${String(locator)} on screen`)
    .not.toBeNull()
  return at as unknown as Box
}

const centre = (b: Box): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })
const xy = (p: Point): [number, number] => [p.x, p.y]

/** A press and release on the box's text button. */
async function press(id: string): Promise<void> {
  await page.mouse.click(...xy(centre(await boxOf(textButton(id)))))
}

/** Every shape's place and size, and every arrow's path, as drawn. */
async function drawn(): Promise<string> {
  return pane()
    .locator('.x6-graph-svg-viewport')
    .evaluate((root) =>
      [...root.querySelectorAll('g.x6-node, g.x6-edge')]
        .map((g) => {
          const id = g.getAttribute('data-cell-id')
          if (g.classList.contains('x6-edge')) {
            return `${id} ${[...g.querySelectorAll('path')].map((p) => p.getAttribute('d')).join(' ')}`
          }
          const body = g.firstElementChild!
          return `${id} ${g.getAttribute('transform')} ${body.getAttribute('width')}x${body.getAttribute('height')}`
        })
        .sort()
        .join('\n')
    )
}

const boardAt = (): Promise<Point> =>
  pane()
    .locator('.x6-graph-svg-viewport')
    .evaluate((el) => {
      const { e, f } = (el as SVGGraphicsElement).getCTM()!
      return { x: Math.round(e), y: Math.round(f) }
    })

const scrollTopOfSheet = (): Promise<number> =>
  sheet().evaluate((el) => (el.querySelector('[data-canvas-sheet-scroll]') ?? el).scrollTop)

/** The sheet stands 12px inside the board area of the pane. */
async function expectInset(): Promise<void> {
  const area = await boxOf(pane().getByTestId('diagram-canvas-host'))
  await expect
    .poll(async () => {
      const s = await boxOf(sheet())
      return Math.min(
        s.x - area.x,
        s.y - area.y,
        area.x + area.width - (s.x + s.width),
        area.y + area.height - (s.y + s.height)
      )
    }, 'space between the sheet and the pane')
    .toBeGreaterThanOrEqual(11.5)
}

async function expectUntouched(): Promise<void> {
  await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
  await expect(pane().getByTestId('diagram-undo')).toBeDisabled()
}

/** A real press and release on this, with the button held that long. */
async function pressHeld(locator: Locator, ms: number): Promise<void> {
  await sheetStill()
  await page.mouse.move(...xy(centre(await boxOf(locator))))
  await page.mouse.down()
  if (ms) await page.waitForTimeout(ms)
  await page.mouse.up()
}

/** Two frames: a sheet that just changed height has moved to its new place. */
async function sheetStill(): Promise<void> {
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  )
}

const laidOutAt = (locator: Locator): Promise<number> =>
  locator.evaluate((el) => (el as HTMLElement).offsetTop)

/** A double-click as a hand makes it: time passes between its two presses. */
async function doubleClickByHand(locator: Locator): Promise<void> {
  await sheetStill()
  await page.mouse.move(...xy(centre(await boxOf(locator))))
  await page.mouse.down()
  await page.mouse.up()
  await page.waitForTimeout(120)
  await page.mouse.down({ clickCount: 2 })
  await page.mouse.up({ clickCount: 2 })
}

async function typeLines(lines: readonly string[]): Promise<void> {
  for (const [i, line] of lines.entries()) {
    if (i > 0) await page.keyboard.press('Enter')
    if (line) await page.keyboard.type(line)
  }
}

async function capture(name: string): Promise<void> {
  if (!CAPTURES) return
  mkdirSync(CAPTURES, { recursive: true })
  await page.waitForTimeout(200)
  await pane().screenshot({ path: join(CAPTURES, `${name}.png`) })
}

// ── Pictures and exports ──────────────────────────────────────────────────────

/** The picture `view_canvas` draws of the board, base64. */
async function picture(): Promise<string> {
  const res = await mcp.send('view_canvas', { folder, path: basenameOfBoard() })
  expect(res.isError, res.text).toBe(false)
  const image = res.content.find((c) => c.type === 'image')
  expect(image?.data, 'the picture').toBeTruthy()
  return image!.data!
}

/** Is this pixel of the PNG clearly not a box's fill or the board's ground? */
async function darkAt(png: string, at: Point): Promise<boolean> {
  return page.evaluate(
    async ({ data, x, y }) => {
      const img = new Image()
      img.src = `data:image/png;base64,${data}`
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = img.width
      canvas.height = img.height
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(img, 0, 0)
      const pixel = (px: number, py: number): number[] => [...ctx.getImageData(px, py, 1, 1).data]
      // Against the box's own fill, read a little above the row in a place with nothing on it.
      const fill = pixel(Math.round(x), Math.round(y) - 10)
      let most = 0
      for (let dy = -2; dy <= 2; dy++) {
        const here = pixel(Math.round(x), Math.round(y) + dy)
        most = Math.max(most, ...[0, 1, 2].map((i) => Math.abs(here[i] - fill[i])))
      }
      return most > 12
    },
    { data: png, x: at.x, y: at.y }
  )
}

async function answerDialog(target: string): Promise<void> {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({
      canceled: false,
      filePath
    })) as typeof dialog.showSaveDialog
  }, target)
}

async function exportWith(item: string, done: string, to: string): Promise<Buffer> {
  await answerDialog(to)
  await pane().getByTestId('diagram-export').click()
  await page
    .getByRole('menu', { name: 'Export board' })
    .getByRole('menuitem', { name: item })
    .click()
  await expect(page.getByText(done, { exact: true }).first()).toBeAttached()
  return readFileSync(to)
}

const exportSvg = async (to: string): Promise<string> =>
  (await exportWith('Save animated SVG…', 'SVG saved', to)).toString('utf8')
const exportPng = async (to: string): Promise<string> =>
  (await exportWith('Save PNG…', 'PNG saved', to)).toString('base64')

// ── The board and the pane ────────────────────────────────────────────────────

const basenameOfBoard = (): string => boardPath.slice(folder.length + 1)
const readBoard = (): SavedDoc => JSON.parse(readFileSync(boardPath, 'utf8')) as SavedDoc

function saved(doc: SavedDoc, id: string): SavedNode {
  const found = doc.nodes.find((n) => n.id === id)
  expect(found, `${id} in the file`).toBeDefined()
  return found as SavedNode
}

function writeBoard(
  nodes: readonly Record<string, unknown>[],
  edges: readonly unknown[] = []
): void {
  writeFileSync(
    boardPath,
    JSON.stringify({ capycanvas: 1, meta: { title: 'text' }, nodes, edges }, null, 2)
  )
}

/** What a session writes on a box, while the pane is open. */
async function agentWrites(fields: Record<string, unknown>, id: string): Promise<void> {
  const res = await mcp.send('draw_canvas', {
    folder,
    path: basenameOfBoard(),
    open: false,
    ops: [{ op: 'update_node', id, ...fields }]
  })
  expect(res.isError, res.text).toBe(false)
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

async function reloadIfStale(): Promise<void> {
  if ((await pane().getByTestId('diagram-stale-banner').count()) === 0) return
  await reloadButton().click()
  await settled()
}

async function reload(): Promise<void> {
  // The same count of shapes is on screen before the file is read again, so wait for one of the
  // drawn shapes to be replaced.
  const shape = await pane().locator('g.x6-node').first().elementHandle()
  await reloadButton().click()
  await page.waitForFunction((el) => !el?.isConnected, shape)
  await expect(pane().locator('g.x6-node')).toHaveCount(readBoard().nodes.length)
  await pane()
    .getByRole('button', { name: /^(Fit to view|Ajustar à tela)$/ })
    .click()
  await settled()
  await focusPane()
  await page.keyboard.press('Escape')
}

/** This board, freshly read, fitted, with nothing selected, nothing open and nothing unsaved. */
async function showBoard(
  nodes: readonly Record<string, unknown>[],
  edges: readonly unknown[] = []
): Promise<void> {
  await focusPane()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.keyboard.press('v')
  await saveIfDirty()
  writeBoard(nodes, edges)
  await reload()
  if ((await sheet().count()) > 0) await fold().click()
}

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

async function focusPane(): Promise<void> {
  await pane()
    .getByTestId('diagram-canvas-host')
    .evaluate((el) => (el.parentElement as HTMLElement).focus())
}

/** Click this shape near its top right corner, where nothing of it takes a press. */
async function select(id: string): Promise<void> {
  await focusPane()
  await page.keyboard.press('Escape')
  const at = await nodeBox(id)
  await page.mouse.click(at.x + at.width * 0.75, at.y + 6)
  await expect(pane().locator('.x6-widget-selection-box')).toHaveCount(1)
}

/** A press on the board with nothing under it, far from where a sheet goes. */
async function clickBlank(): Promise<void> {
  const host = await boxOf(pane().getByTestId('diagram-canvas-host'))
  await page.mouse.click(host.x + host.width - 40, host.y + host.height - 40)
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

/** From a fitted board (scale 1): 0.5 by four wheel notches out, about 2 by four presses in. */
async function zoomTo(zoom: 0.5 | 1 | 2): Promise<void> {
  expect(await viewScale(), 'the board fits at 100%').toBeCloseTo(1, 5)
  const host = await boxOf(pane().getByTestId('diagram-canvas-host'))
  if (zoom === 2) {
    for (let i = 0; i < 4; i++) {
      await pane().getByRole('button', { name: 'Zoom in', exact: true }).click()
    }
  }
  if (zoom === 0.5) {
    await page.mouse.move(host.x + host.width / 2, host.y + host.height / 2)
    for (let i = 0; i < 4; i++) {
      const was = await viewScale()
      await page.keyboard.down('Control')
      await page.mouse.wheel(0, 100)
      await page.keyboard.up('Control')
      await expect.poll(viewScale).not.toBe(was)
    }
  }
  await settled()
  expect(await viewScale()).toBeGreaterThan(zoom * 0.95)
  expect(await viewScale()).toBeLessThan(zoom * 1.08)
}

async function setLocale(locale: string): Promise<void> {
  await page.evaluate((next) => {
    const root = document.querySelector('#app') as unknown as {
      __vue_app__: { config: { globalProperties: { $i18n: { locale: string } } } }
    }
    root.__vue_app__.config.globalProperties.$i18n.locale = next
  }, locale)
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
    message: { role: 'user', content: 'Write on the board.' }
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
  const made = await mcp.call('draw_canvas', {
    folder,
    ops: [{ op: 'add_node', shape: 'box', x: 0, y: 0 }]
  })
  expect(made.opened).toBe(true)
  boardPath = String(made.path)
  await folderRow.click()
  await expect(pane()).toBeVisible({ timeout: STARTUP_TIMEOUT })
  // Toasts stack over the lower right of the pane and would swallow a gesture there.
  await page.addStyleTag({
    content: '[role="region"][aria-live="polite"] { display: none !important; }'
  })
}
