import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { launchApp } from './fixtures/launch-app'
import { connectMcp, type McpClient } from './fixtures/mcp-client'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { realTmpdir } from '../../helpers/tmp'

/**
 * The planned model of a canvas box, in the BUILT app (spec
 * `docs/specs/2026-12-30-canvas-links-text/spec.md`, S-5). Every gesture is made with the real
 * pointer and keyboard, and "saved" is the file on disk. `claude` is stood in for, so that a
 * session started by any of it would leave a line behind.
 *
 * Set `HARNU_MODEL_CAPTURES` to a directory to keep pictures of the pane.
 *
 * Requires `VITE_HARNU_E2E=1 npm run build` first. NO `--remote-debugging-port` (see `launch-app.ts`).
 */

const WIDTH = 1600
const HEIGHT = 900
const STARTUP_TIMEOUT = 30_000
const CAPTURES = process.env.HARNU_MODEL_CAPTURES ?? ''
const LONG = 'a-model-name-of-sixty-four-characters-which-the-file-takes-whole'
const LONG_CUT = `${LONG.slice(0, 13)}…`

interface Point {
  x: number
  y: number
}
interface Box extends Point {
  width: number
  height: number
}
interface Run {
  model?: string
  effort?: string
  by: string
}
interface SavedNode {
  id: string
  x: number
  y: number
  width?: number
  height?: number
  props?: { run?: unknown }
}

let app: ElectronApplication
let page: Page
let mcp: McpClient
let userData: string
let folder: string
let bin: string
let boardPath = ''

const node = (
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

const agentRun = (model?: string, effort?: string): { run: Run } => ({
  run: { ...(model ? { model } : {}), ...(effort ? { effort } : {}), by: 'agent' }
})
const operator = (model?: string, effort?: string): Run => ({
  ...(model ? { model } : {}),
  ...(effort ? { effort } : {}),
  by: 'operator'
})

test.describe('the planned model of a canvas box (links S-5)', () => {
  test.beforeAll(async () => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-ci-model-'))
    folder = mkdtempSync(join(realTmpdir(), 'harnu-ci-model-board-'))
    bin = mkdtempSync(join(realTmpdir(), 'harnu-ci-model-bin-'))
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho "$*" >> '${bin}/claude.log'\nexit 0\n`)
    chmodSync(join(bin, 'claude'), 0o755)
    seedTranscript(userData, folder)
    app = await launchApp({
      userData,
      env: { SHELL: '/bin/false', PATH: `${bin}:${process.env.PATH ?? ''}` }
    })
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
      for (const dir of [userData, folder, bin]) {
        if (dir) rmSync(dir, { recursive: true, force: true })
      }
    }).toPass({ timeout: 20_000 })
  })

  test('plans a model', async () => {
    test.setTimeout(180_000)
    await showBoard([
      node('n-one', 0, 0, 200, 56, 'One'),
      node('n-a', 0, 140, 200, 80, 'A', agentRun('opus', 'low')),
      node('n-b', 240, 140, 200, 80, 'B', agentRun('sonnet', 'max')),
      node('n-c', 480, 140, 200, 56, 'C'),
      node('n-agent', 0, 280, 200, 80, 'Agent', agentRun('opus', 'low')),
      node('n-own', 240, 280, 200, 80, 'Own', { run: operator('my-own/model[1m]') }),
      node('n-new', 480, 280, 200, 80, 'Newer', { run: 'made by a newer Harnu' })
    ])
    const started = claudeCalls()
    const sessions = await sessionIds()

    await test.step('on one box: set, changed and taken away, and the popover stays open', async () => {
      await select('n-one')
      await modelButton().click()
      await expect(picker()).toBeVisible()
      await expect(picker()).toContainText('Planned only. It does not start a session.')
      await expect(options()).toHaveText([
        'opus',
        'sonnet',
        'haiku',
        'fable',
        'low',
        'medium',
        'high',
        'xhigh',
        'max'
      ])
      await expect(pressed()).toHaveCount(0)

      await option('sonnet').click()
      await expect(words('n-one')).toHaveText('sonnet')
      await option('high').click()
      await expect(words('n-one')).toHaveText('sonnet · high')
      await expect(pressed()).toHaveText(['sonnet', 'high'])
      await option('haiku').click()
      await expect(words('n-one')).toHaveText('haiku · high')
      await capture('one-box')
      await option('haiku').click()
      await expect(words('n-one')).toHaveText('high')
      await option('high').click()
      await expect(words('n-one')).toHaveCount(0)
      await expect(picker()).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(picker()).toHaveCount(0)
      await expect(modelButton()).toBeFocused()
    })

    await test.step('each of the five presses was one undo step', async () => {
      for (const said of ['high', 'haiku · high', 'sonnet · high', 'sonnet']) {
        await undo()
        await expect(words('n-one')).toHaveText(said)
      }
      await undo()
      await expect(words('n-one')).toHaveCount(0)
      // Nothing else to undo. (The pane stays marked unsaved, as after any undo to the start.)
      await expect(pane().getByTestId('diagram-undo')).toBeDisabled()
      for (let i = 0; i < 2; i++) await redo()
      await expect(words('n-one')).toHaveText('sonnet · high')
      await save()
      expect(saved('n-one').props?.run).toEqual(operator('sonnet', 'high'))
    })

    const three = ['n-a', 'n-b', 'n-c']
    const said = (): Promise<(string | null)[]> =>
      Promise.all(
        three.map((id) =>
          words(id)
            .allTextContents()
            .then((t) => t[0] ?? null)
        )
      )

    await test.step('on three boxes that differ: nothing is pressed, one press is for all', async () => {
      await selectAll(three)
      await modelButton().click()
      await expect(pressed()).toHaveCount(0)
      await option('fable').click()
      await expect.poll(said).toEqual(['fable · low', 'fable · max', 'fable'])
      await expect(pressed()).toHaveText(['fable'])
      await option('medium').click()
      await expect.poll(said).toEqual(Array(3).fill('fable · medium'))
      await expect(pressed()).toHaveText(['fable', 'medium'])
      await capture('three-boxes')
      await page.keyboard.press('Escape')

      await undo()
      await expect.poll(said).toEqual(['fable · low', 'fable · max', 'fable'])
      await undo()
      await expect.poll(said).toEqual(['opus · low', 'sonnet · max', null])
      await redo()
      await redo()
      await expect.poll(said).toEqual(Array(3).fill('fable · medium'))
    })

    await test.step('a pressed one is taken away from all three', async () => {
      await selectAll(three)
      await modelButton().click()
      await option('fable').click()
      await expect.poll(said).toEqual(Array(3).fill('medium'))
      // Saving from inside the popover, which a press on the Save button would close.
      await page.keyboard.press('Control+s')
      await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
      for (const id of three) expect(saved(id).props?.run).toEqual(operator(undefined, 'medium'))
      await option('medium').click()
      await expect.poll(said).toEqual([null, null, null])
      await save()
      for (const id of three) expect(saved(id).props, id).toBeUndefined()
      await page.keyboard.press('Escape')
      await undo()
      await expect.poll(said).toEqual(Array(3).fill('medium'))
    })

    await test.step('only the effort of an agent’s run changes: all of it is the operator’s', async () => {
      await select('n-agent')
      await modelButton().click()
      await expect(pressed()).toHaveText(['opus', 'low'])
      await option('xhigh').click()
      await expect(words('n-agent')).toHaveText('opus · xhigh')
      await page.keyboard.press('Escape')
      await save()
      expect(saved('n-agent').props?.run).toEqual(operator('opus', 'xhigh'))
      const refused = await mcp.callRefused('draw_canvas', {
        folder,
        path: relative(),
        ops: [{ op: 'update_node', id: 'n-agent', run: { model: 'haiku' } }]
      })
      expect(refused).toContain('OPERATOR_OWNED')
    })

    await test.step('the file, the screen and read_canvas agree, also after reopen', async () => {
      await save()
      await reload()
      const read = await mcp.call('read_canvas', { folder, path: relative() })
      const shapes = read.shapes as { id: string; run?: Run }[]
      for (const [id, run, shown] of [
        ['n-one', operator('sonnet', 'high'), 'sonnet · high'],
        ['n-a', operator(undefined, 'medium'), 'medium'],
        ['n-b', operator(undefined, 'medium'), 'medium'],
        ['n-c', operator(undefined, 'medium'), 'medium'],
        ['n-agent', operator('opus', 'xhigh'), 'opus · xhigh'],
        ['n-own', operator('my-own/model[1m]'), 'my-own/model[…']
      ] as const) {
        expect(saved(id).props?.run, `${id} in the file`).toEqual(run)
        expect(shapes.find((s) => s.id === id)?.run, `${id} in read_canvas`).toEqual(run)
        await expect(words(id)).toHaveText(shown)
      }
    })

    await test.step('taking both away lets a session set one again', async () => {
      await select('n-agent')
      await modelButton().click()
      await option('opus').click()
      await option('xhigh').click()
      await expect(words('n-agent')).toHaveCount(0)
      await page.keyboard.press('Escape')
      await save()
      expect(saved('n-agent').props).toBeUndefined()
      await mcp.call('draw_canvas', {
        folder,
        path: relative(),
        ops: [{ op: 'update_node', id: 'n-agent', run: { model: 'haiku', effort: 'low' } }]
      })
      await expect(words('n-agent')).toHaveText('haiku · low')
      expect(saved('n-agent').props?.run).toEqual({ model: 'haiku', effort: 'low', by: 'agent' })
    })

    await test.step('a model the list does not have is shown first, as written', async () => {
      await select('n-own')
      await modelButton().click()
      await expect(options().first()).toHaveText('my-own/model[1m]')
      await expect(pressed()).toHaveText(['my-own/model[1m]'])
      await capture('own-model')
      await page.keyboard.press('Escape')
      // With a box that does not have it, it is not offered: the boxes do not share it.
      await selectAll(['n-own', 'n-one'])
      await modelButton().click()
      await expect(options().first()).toHaveText('opus')
      await expect(pressed()).toHaveCount(0)
      await page.keyboard.press('Escape')
    })

    await test.step('the keyboard: arrows go round the two rows, Enter presses, Tab closes', async () => {
      await select('n-c')
      await modelButton().focus()
      await page.keyboard.press('Enter')
      // The effort it has is the first pressed option.
      await expect(option('medium')).toBeFocused()
      await page.keyboard.press('ArrowRight')
      await expect(option('high')).toBeFocused()
      await page.keyboard.press('ArrowUp')
      await expect(option('haiku')).toBeFocused()
      await page.keyboard.press('ArrowUp')
      await expect(option('haiku')).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(words('n-c')).toHaveText('haiku · medium')
      await expect(option('haiku')).toBeFocused()
      // A key of the board does nothing while the popover is open.
      await page.keyboard.press('Delete')
      await expect(cell('n-c')).toHaveCount(1)
      await page.keyboard.press('Tab')
      await expect(picker()).toHaveCount(0)
      await expect(modelButton()).toBeFocused()
    })

    await test.step('a run made by a newer Harnu is neither shown nor written', async () => {
      await select('n-new')
      await expect(modelButton()).toHaveAttribute('aria-disabled', 'true')
      await expect(modelButton()).toHaveAttribute('title', 'This content was made by a newer Harnu')
      // Forced: a person can press it, and nothing opens.
      await modelButton().click({ force: true })
      await expect(picker()).toHaveCount(0)
      await save()
      expect(saved('n-new').props?.run).toBe('made by a newer Harnu')
    })

    expect(claudeCalls(), 'no session was started').toBe(started)
    expect(await sessionIds()).toEqual(sessions)
  })

  test('the model has room', async () => {
    test.setTimeout(180_000)
    const links = ['docs/plan.md', 'src/app.ts', 'notes.md'].map((ref) => ({
      kind: 'file',
      ref,
      by: 'operator'
    }))
    const text = [{ by: 'operator', body: 'Made up.' }]
    await showBoard([
      node('n-grow', 0, 0, 132, 80, 'Grows', { text, links }),
      node('n-long', 0, 160, 280, 80, 'Long', { text, links, run: operator(LONG, 'high') }),
      node('n-wide', 340, 0, 420, 80, 'Wide', { text, links, run: operator('sonnet', 'medium') }),
      node('n-end', 340, 160, 200, 80, 'End', {
        run: operator('opus', 'max'),
        style: { align: 'right' }
      })
    ])

    await test.step('a box of 132 that gains a model grows until the words are whole', async () => {
      await select('n-grow')
      await modelButton().click()
      await option('sonnet').click()
      await option('medium').click()
      await page.keyboard.press('Escape')
      await expect(words('n-grow')).toHaveText('sonnet · medium')
      await save()
      expect(saved('n-grow').width).toBeGreaterThan(132)
      await expectRow('n-grow')
      await capture('grown')
      // One undo step each, the growth with it.
      await undo()
      await undo()
      await save()
      expect(saved('n-grow').width).toBe(132)
      await redo()
      await redo()
      await expect(words('n-grow')).toHaveText('sonnet · medium')
    })

    await test.step('the words end where a right-aligned name ends, 12 in from the edge', async () => {
      const scale = await viewScale()
      const body = await nodeBox('n-end')
      const from = async (locator: Locator): Promise<number> => {
        const at = await boxOf(locator)
        return (body.x + body.width - (at.x + at.width)) / scale
      }
      const ofWords = await from(words('n-end'))
      const ofName = await from(cell('n-end').locator(':scope > text').first())
      expect(ofWords, 'from the edge of the box').toBeGreaterThanOrEqual(11.5)
      expect(Math.abs(ofWords - ofName), 'and in line with the name').toBeLessThan(1)
    })

    await test.step('made narrower by hand, it loses chips first, then words', async () => {
      await expect(chips('n-wide')).toHaveCount(3)
      await expect(words('n-wide')).toHaveText('sonnet · medium')
      await expectRow('n-wide')
      await narrow('n-wide', 250)
      await expect(words('n-wide')).toHaveText('sonnet · medium')
      expect(await chips('n-wide').count()).toBeLessThan(3)
      await expect(more('n-wide')).toHaveCount(1)
      await expectRow('n-wide')
      await narrow('n-wide', 132)
      await expect(words('n-wide')).toHaveText(/^sonn.*…$/)
      await expect(chips('n-wide')).toHaveCount(0)
      await expect(more('n-wide')).toHaveText('+3')
      await expectRow('n-wide')
      await capture('narrowed')
    })

    await test.step('a name of 64 characters is cut, and whole in the tooltip', async () => {
      await expect(words('n-long')).toHaveText(`${LONG_CUT} · high`)
      await expect(said('n-long')).toHaveAttribute('aria-label', `${LONG} · high`)
      // The tooltip of a row's words, as of its chips, is the browser's own, from this title.
      await expect(said('n-long').locator(':scope > title')).toHaveText(`${LONG} · high`)
      await expectRow('n-long')
      await capture('long-name')
    })

    await test.step('the pictures show the words drawn, and no more', async () => {
      const svg = await exportSvg(join(folder, 'model.svg'))
      expect(svg).toContain(`${LONG_CUT} · high`)
      expect(svg).not.toContain(LONG)
    })

    await test.step('a press on the words is a press on the box, and it can be taken away', async () => {
      await focusPane()
      await page.keyboard.press('Escape')
      await pressOn(said('n-long'))
      await expect(pane().locator('.x6-widget-selection-box')).toHaveCount(1)
      await modelButton().click()
      await expect(options().first()).toHaveText(LONG)
      await option(LONG).click()
      await expect(words('n-long')).toHaveText('high')
      await save()
      expect(saved('n-long').props?.run).toEqual(operator(undefined, 'high'))
    })
  })
})

// ── The board and the pane ────────────────────────────────────────────────────

const pane = (): Locator => page.getByTestId('diagram-pane').first()
const picker = (): Locator => page.getByTestId('canvas-run-picker')
const options = (): Locator => picker().getByTestId('canvas-run-option')
const option = (value: string): Locator =>
  picker().getByRole('button', { name: value, exact: true })
const pressed = (): Locator => picker().locator('[aria-pressed="true"]')
const modelButton = (): Locator => pane().getByTestId('canvas-content-model')

const cell = (id: string): Locator => pane().locator(`g.x6-node[data-cell-id="${id}"]`)
const chips = (id: string): Locator => cell(id).locator('[data-canvas-link-chip]:visible')
const more = (id: string): Locator => cell(id).locator('[data-canvas-link-more]:visible')
/** The words' element, which holds the tooltip, and the words as drawn. */
const said = (id: string): Locator => cell(id).locator('[data-canvas-run]:visible')
const words = (id: string): Locator => said(id).locator('text')
const nodeBox = (id: string): Promise<Box> => boxOf(cell(id).locator(':scope > :first-child'))

async function boxOf(locator: Locator): Promise<Box> {
  let at: Box | null = null
  await expect
    .poll(async () => (at = await locator.boundingBox()), `${String(locator)} on screen`)
    .not.toBeNull()
  return at as unknown as Box
}

const centre = (b: Box): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })

async function pressOn(locator: Locator): Promise<void> {
  const at = centre(await boxOf(locator))
  await page.mouse.click(at.x, at.y)
}

/** The words lie inside the row, end 12 from the box's right edge, and nothing lies over them. */
async function expectRow(id: string): Promise<void> {
  const body = await nodeBox(id)
  const scale = await viewScale()
  const at = await boxOf(words(id))
  const right = body.x + body.width - 12 * scale
  expect(Math.abs(at.x + at.width - right), 'they end 12 from the right edge').toBeLessThan(
    1.5 * scale
  )
  expect(at.y).toBeGreaterThanOrEqual(body.y + body.height - 24 * scale)
  expect(at.y + at.height).toBeLessThanOrEqual(body.y + body.height)
  const off = Math.abs(at.y + at.height / 2 - (body.y + body.height - 12 * scale))
  expect(off, 'they are centred in the row').toBeLessThanOrEqual(1.5 * scale)
  const before = await cell(id)
    .locator(
      '[data-canvas-link-chip]:visible, [data-canvas-link-more]:visible, [data-canvas-text-button]:visible'
    )
    .all()
  expect(before.length).toBeGreaterThan(0)
  for (const part of before) {
    const other = await boxOf(part)
    expect(other.x + other.width, 'nothing lies over the words').toBeLessThanOrEqual(at.x + 0.5)
  }
}

/** Drag the box's bottom right handle until it is about `width` wide, as the grid allows. */
async function narrow(id: string, width: number): Promise<void> {
  await select(id)
  const handle = pane().locator('.x6-widget-transform-resize[data-position="bottom-right"]')
  const at = centre(await boxOf(handle))
  const body = await nodeBox(id)
  const scale = await viewScale()
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x - (body.width - width * scale), at.y, { steps: 12 })
  await page.mouse.up()
  await settled()
  await save()
  expect(
    Math.abs((saved(id).width as number) - width),
    `${id} is ${width} wide`
  ).toBeLessThanOrEqual(16)
}

async function viewScale(): Promise<number> {
  return pane()
    .locator('.x6-graph-svg-viewport')
    .evaluate((el) => (el as SVGGraphicsElement).getCTM()!.a)
}

const claudeCalls = (): number =>
  existsSync(join(bin, 'claude.log'))
    ? readFileSync(join(bin, 'claude.log'), 'utf8').split('\n').length - 1
    : 0

async function sessionIds(): Promise<string[]> {
  const fleet = JSON.stringify(await mcp.call('get_fleet', {}))
  return [...fleet.matchAll(/"sessionId":"([^"]+)"/g)].map((m) => m[1]).sort()
}

async function undo(): Promise<void> {
  await pane().getByTestId('diagram-undo').click()
}
async function redo(): Promise<void> {
  await pane().getByTestId('diagram-redo').click()
}

async function save(): Promise<void> {
  if ((await pane().getByTestId('diagram-dirty-dot').count()) > 0) {
    await pane().getByTestId('diagram-save').click()
  }
  await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
}

const relative = (): string => boardPath.slice(folder.length + 1)

function saved(id: string): SavedNode {
  const doc = JSON.parse(readFileSync(boardPath, 'utf8')) as { nodes: SavedNode[] }
  const found = doc.nodes.find((n) => n.id === id)
  expect(found, `${id} in the file`).toBeDefined()
  return found as SavedNode
}

async function capture(name: string): Promise<void> {
  if (!CAPTURES) return
  mkdirSync(CAPTURES, { recursive: true })
  await page.waitForTimeout(200)
  await page.screenshot({ path: join(CAPTURES, `${name}.png`) })
}

async function exportSvg(to: string): Promise<string> {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({
      canceled: false,
      filePath
    })) as typeof dialog.showSaveDialog
  }, to)
  await pane().getByTestId('diagram-export').click()
  await page
    .getByRole('menu', { name: 'Export board' })
    .getByRole('menuitem', { name: 'Save animated SVG…' })
    .click()
  await expect(page.getByText('SVG saved', { exact: true }).first()).toBeAttached()
  return readFileSync(to, 'utf8')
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

async function reload(): Promise<void> {
  const shape = await pane().locator('g.x6-node').first().elementHandle()
  await pane().getByRole('button', { name: 'Reload canvas', exact: true }).click()
  await page.waitForFunction((el) => !el?.isConnected, shape)
  await pane().getByRole('button', { name: 'Fit to view', exact: true }).click()
  await settled()
  await focusPane()
  await page.keyboard.press('Escape')
}

async function showBoard(nodes: readonly Record<string, unknown>[]): Promise<void> {
  await focusPane()
  await page.keyboard.press('Escape')
  await page.keyboard.press('v')
  await save()
  writeFileSync(
    boardPath,
    JSON.stringify({ capycanvas: 1, meta: { title: 'model' }, nodes, edges: [] }, null, 2)
  )
  await reload()
  await expect(pane().locator('g.x6-node')).toHaveCount(nodes.length)
}

/** Click this shape near its top right corner, where nothing of it takes a press. */
async function select(id: string): Promise<void> {
  await focusPane()
  await page.keyboard.press('Escape')
  const at = await nodeBox(id)
  await page.mouse.click(at.x + at.width * 0.75, at.y + 6)
  await expect(pane().locator('.x6-widget-selection-box')).toHaveCount(1)
}

/** The first by a click, the others added with Shift. */
async function selectAll(ids: readonly string[]): Promise<void> {
  await select(ids[0])
  await page.keyboard.down('Shift')
  for (const id of ids.slice(1)) {
    const at = await nodeBox(id)
    await page.mouse.click(at.x + at.width * 0.75, at.y + 6)
  }
  await page.keyboard.up('Shift')
  await expect(pane().locator('.x6-widget-selection-box')).toHaveCount(ids.length)
}

// ── The project ───────────────────────────────────────────────────────────────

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
}
