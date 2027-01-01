import {
  test,
  expect,
  type ElectronApplication,
  type Locator,
  type Page,
  type TestInfo
} from '@playwright/test'
import { launchApp } from './fixtures/launch-app'
import { connectMcp, type McpClient } from './fixtures/mcp-client'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { realTmpdir } from '../../helpers/tmp'

/**
 * Canvas map S-2 — the look of a board, in the BUILT app: icons and subtitles, frames, the two new
 * tones, arrows that go around things, pills and the moving path (spec
 * `docs/specs/2026-12-22-canvas-map/spec.md`, AC-15, AC-16, AC-17, AC-24, AC-26).
 *
 * Boards are drawn through `draw_canvas`, as a session draws them. Everything about an arrow is
 * measured on the path the browser actually drew (`getPointAtLength`), in board units, not on the
 * router's own numbers.
 *
 * Set `HARNU_LOOK_CAPTURES` to a directory to keep the AC-15 captures, one per theme.
 *
 * Requires `npm run build` first. NO `--remote-debugging-port` (see `launch-app.ts`).
 */

const WIDTH = 1600
const HEIGHT = 900
const STARTUP_TIMEOUT = 30_000
const CAPTURES = process.env.HARNU_LOOK_CAPTURES ?? ''

interface Box {
  x: number
  y: number
  width: number
  height: number
}
interface Point {
  x: number
  y: number
}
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
  props?: Record<string, unknown> & { style?: Record<string, unknown>; around?: string[] }
}
interface SavedEdge {
  id: string
  source: string
  target: string
  label?: string
  origin: string
  router?: string
  props?: { style?: Record<string, unknown> }
}
interface SavedDoc {
  capycanvas: number
  meta: Record<string, unknown>
  nodes: SavedNode[]
  edges: SavedEdge[]
}

let app: ElectronApplication
let page: Page
let userData: string
let folder: string
let boardPath = ''
let mcp: McpClient

// ── Board fixtures ────────────────────────────────────────────────────────────

/** A node of a fixture: `key` names it for edges and frames, the rest is the `add_node` op. */
interface NodeFixture {
  key: string
  x: number
  y: number
  width: number
  height: number
  shape?: string
  label: string
  props?: Record<string, unknown>
  tone?: string
}
interface EdgeFixture {
  key: string
  from: string
  to: string
  label?: string
  style?: Record<string, unknown>
}
interface FrameFixture {
  key: string
  label: string
  around: string[]
  tone?: string
}
interface BoardFixture {
  nodes: NodeFixture[]
  frames?: FrameFixture[]
  edges: EdgeFixture[]
}
interface Drawn {
  ids: Record<string, string>
}

/**
 * AC-15: one box of each icon position (beside the text under 120px high, above it from 120px),
 * subtitles, a framed phase, curved arrows, pills, a moving arrow and both new tones.
 */
const LOOK_BOARD: BoardFixture = {
  nodes: [
    {
      key: 'plan',
      x: 0,
      y: 90,
      width: 170,
      height: 136,
      label: 'Plan',
      props: { icon: 'target', subtitle: 'approved by you' },
      tone: 'blue'
    },
    {
      key: 'split',
      x: 250,
      y: 90,
      width: 170,
      height: 136,
      label: 'Split',
      props: { icon: 'split', subtitle: 'three fronts' },
      tone: 'amber'
    },
    {
      key: 'code',
      x: 510,
      y: 0,
      width: 220,
      height: 72,
      label: 'Code',
      props: { icon: 'code', subtitle: 'changes the app' },
      tone: 'green'
    },
    {
      key: 'tests',
      x: 510,
      y: 122,
      width: 220,
      height: 72,
      label: 'Tests',
      props: { icon: 'test-tube', subtitle: 'prove the change' },
      tone: 'green'
    },
    {
      key: 'docs',
      x: 510,
      y: 244,
      width: 220,
      height: 72,
      label: 'Docs',
      props: { icon: 'file-text', subtitle: 'explain the use' },
      tone: 'green'
    },
    {
      key: 'check',
      x: 820,
      y: 90,
      width: 170,
      height: 136,
      label: 'Check',
      props: { icon: 'shield-check', subtitle: 'another session reads it' },
      tone: 'purple'
    },
    {
      key: 'ship',
      x: 1090,
      y: 0,
      width: 170,
      height: 136,
      label: 'Publish',
      props: { icon: 'rocket', subtitle: 'the new version is out' },
      tone: 'blue'
    },
    {
      key: 'you',
      x: 1090,
      y: 190,
      width: 170,
      height: 136,
      label: 'You decide',
      props: { icon: 'user', subtitle: 'only when in doubt' },
      tone: 'red'
    }
  ],
  frames: [
    { key: 'phase', label: 'At the same time', around: ['code', 'tests', 'docs'], tone: 'green' }
  ],
  edges: [
    { key: 'e-plan', from: 'plan', to: 'split' },
    { key: 'e-code', from: 'split', to: 'code', style: { motion: 'flow', tone: 'amber' } },
    { key: 'e-tests', from: 'split', to: 'tests' },
    { key: 'e-docs', from: 'split', to: 'docs' },
    { key: 'e-code-check', from: 'code', to: 'check' },
    { key: 'e-tests-check', from: 'tests', to: 'check' },
    { key: 'e-docs-check', from: 'docs', to: 'check' },
    { key: 'e-ship', from: 'check', to: 'ship', label: 'passed', style: { tone: 'green' } },
    { key: 'e-you', from: 'check', to: 'you', label: 'in doubt', style: { tone: 'amber' } },
    {
      key: 'e-back',
      from: 'check',
      to: 'split',
      label: 'did not pass',
      style: { tone: 'red', stroke: 'dashed' }
    }
  ]
}

const plain = (
  key: string,
  x: number,
  y: number,
  extra: Partial<NodeFixture> = {}
): NodeFixture => ({ key, x, y, width: 132, height: 56, label: key, ...extra })

/** AC-16: a node, a frame's name and a second frame sit where a plain curve would pass. */
const CROSSING_BOARD: BoardFixture = {
  nodes: [
    plain('start', 0, 0),
    plain('between', 220, 0),
    plain('end', 440, 0),
    plain('inside', 220, 260),
    plain('other', 420, 260),
    plain('far', 700, 420)
  ],
  frames: [{ key: 'phase', label: 'A phase with a long name', around: ['inside', 'other'] }],
  edges: [
    { key: 'e-past', from: 'start', to: 'end' },
    { key: 'e-enter', from: 'start', to: 'inside' },
    { key: 'e-down', from: 'between', to: 'inside' },
    { key: 'e-leave', from: 'other', to: 'far' },
    { key: 'e-back', from: 'far', to: 'between' }
  ]
}

/** AC-24: a fork from a diamond, a merge, a loop back and a wrap to a second row. */
const APART_BOARD: BoardFixture = {
  nodes: [
    plain('start', 0, 60),
    plain('decide', 230, 30, { shape: 'diamond', width: 150, height: 116 }),
    plain('yes', 480, 0),
    plain('no', 480, 120),
    plain('merge', 710, 60),
    plain('next', 0, 340),
    plain('work', 230, 340),
    plain('last', 480, 340)
  ],
  edges: [
    { key: 'e1', from: 'start', to: 'decide' },
    { key: 'e-yes', from: 'decide', to: 'yes', label: 'yes' },
    { key: 'e-no', from: 'decide', to: 'no', label: 'no', style: { tone: 'red' } },
    { key: 'm1', from: 'yes', to: 'merge' },
    { key: 'm2', from: 'no', to: 'merge' },
    { key: 'e-loop', from: 'no', to: 'decide', label: 'again', style: { tone: 'amber' } },
    { key: 'e-wrap', from: 'merge', to: 'next' },
    { key: 'e2', from: 'next', to: 'work' },
    { key: 'e3', from: 'work', to: 'last' },
    { key: 'e-up', from: 'last', to: 'merge', label: 'back', style: { stroke: 'dashed' } },
    { key: 'e-far', from: 'last', to: 'start' }
  ]
}

/** AC-17: ten moving arrows and one that does not ask to move. */
const MOTION_BOARD: BoardFixture = {
  nodes: [
    plain('hub', 0, 280),
    ...Array.from({ length: 11 }, (_, i) => plain(`n${i}`, 420, i * 90))
  ],
  edges: Array.from({ length: 11 }, (_, i) => ({
    key: `e${i}`,
    from: 'hub',
    to: `n${i}`,
    ...(i === 3 ? {} : { style: { motion: 'flow' } })
  }))
}

/** A box with an icon and no colour, above it and beside it, next to a muted and a toned one. */
const ICON_BOARD: BoardFixture = {
  nodes: [
    {
      key: 'tall',
      x: 0,
      y: 0,
      width: 170,
      height: 136,
      label: 'No colour',
      props: { icon: 'target', subtitle: 'icon above' }
    },
    {
      key: 'short',
      x: 210,
      y: 32,
      width: 190,
      height: 72,
      label: 'No colour',
      props: { icon: 'code', subtitle: 'icon beside' }
    },
    {
      key: 'muted',
      x: 440,
      y: 32,
      width: 190,
      height: 72,
      label: 'Muted',
      props: { icon: 'clock', subtitle: 'as before' },
      tone: 'muted'
    },
    {
      key: 'green',
      x: 670,
      y: 32,
      width: 190,
      height: 72,
      label: 'Green',
      props: { icon: 'rocket', subtitle: 'as before' },
      tone: 'green'
    }
  ],
  edges: [{ key: 'e1', from: 'tall', to: 'short' }]
}

/** AC-26: two framed boxes and one outside them. */
const HAND_BOARD: BoardFixture = {
  nodes: [plain('a', 0, 0), plain('b', 0, 200), plain('out', 420, 100)],
  frames: [{ key: 'phase', label: 'Phase one', around: ['a', 'b'] }],
  edges: [{ key: 'e1', from: 'a', to: 'out' }]
}

// ── Specs ─────────────────────────────────────────────────────────────────────

test.describe.configure({ mode: 'serial' })

test.describe('canvas boards: the look (canvas map S-2)', () => {
  test.beforeAll(async () => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-ci-look-'))
    folder = mkdtempSync(join(realTmpdir(), 'harnu-ci-look-board-'))
    seedTranscript(userData, folder)
    app = await launchApp({ userData })
    page = await app.firstWindow()
    await openPane()
  })

  test.afterAll(async () => {
    await app?.close()
    // The app's `claude -p /usage` probe can outlive it and write into the profile while it is
    // being removed, so the removal is retried until nothing lands in between.
    await expect(() => {
      if (userData) rmSync(userData, { recursive: true, force: true })
      if (folder) rmSync(folder, { recursive: true, force: true })
    }).toPass({ timeout: 20_000 })
  })

  test('a board draws its look in the default and the light theme', async () => {
    const testInfo = test.info()
    const { ids } = await showBoard(LOOK_BOARD)

    for (const theme of ['default-dark', 'light']) {
      await setTheme(theme)
      const where = (what: string): string => `${theme}: ${what}`
      const colors = await tokens(['blue', 'blue-soft', 'purple', 'purple-soft', 'text-3'])

      expect(await bodyPaint(ids.plan), where('blue box')).toEqual({
        fill: colors['blue-soft'],
        stroke: colors.blue
      })
      expect(await bodyPaint(ids.check), where('purple box')).toEqual({
        fill: colors['purple-soft'],
        stroke: colors.purple
      })

      // An icon from 120px up sits 14px under the top edge, centred; the text starts below it.
      const tall = await parts(ids.plan)
      expect(tall.icon, where('icon above')).not.toBeNull()
      expectNear(tall.icon!.y - tall.box.y, 14, 1.5, where('top icon: from the top'))
      expectNear(midX(tall.icon!), midX(tall.box), 1.5, where('top icon: centred'))
      expect(tall.name.y, where('name under the icon')).toBeGreaterThanOrEqual(tall.box.y + 44)
      expectNear(midX(tall.name), midX(tall.box), 1.5, where('name centred'))
      expectNear(midX(tall.sub!), midX(tall.box), 1.5, where('subtitle centred'))

      // Under 120px it sits 12px from the left, centred vertically, with the text beside it.
      const short = await parts(ids.code)
      expectNear(short.icon!.x - short.box.x, 12, 1.5, where('side icon: from the left'))
      expectNear(midY(short.icon!), midY(short.box), 1.5, where('side icon: centred'))
      expectNear(short.name.x - short.box.x, 48, 2, where('side icon: name starts'))
      expectNear(short.sub!.x - short.box.x, 48, 2, where('side icon: subtitle starts'))
      // The name and the subtitle are centred together on the box.
      expectNear((short.name.y + bottom(short.sub!)) / 2, midY(short.box), 2, where('text block'))
      expect(short.nameWeight, where('name weight')).toBe('600')
      expect(short.subFill, where('subtitle colour')).toBe(colors['text-3'])
      expect(short.subSize, where('subtitle size')).toBe('11')

      // The frame: dashed, under everything.
      const frame = await framePaint(ids.phase)
      expect(frame.dash, where('frame dash')).toBe('6 5')
      expect(await paintOrder(), where('frame paints first')).toContain(ids.phase)
      expect((await paintOrder())[0], where('frame paints first')).toBe(ids.phase)

      // A curve between facing sides, and a pill in the arrow's colour.
      expect(await pathD(ids['e-plan']), where('curve')).toContain('C')
      const pill = await pillOf(ids['e-ship'])
      expect(pill, where('pill')).not.toBeNull()
      expectNear(pill!.pill.height, 24, 1, where('pill height'))
      expectNear(pill!.pill.width - pill!.text.width, 22, 3, where('pill width'))
      expectNear(midX(pill!.pill), midX(pill!.text), 1, where('pill text centred, x'))
      expectNear(midY(pill!.pill), midY(pill!.text), 1.5, where('pill text centred, y'))
      expect(pill!.stroke, where('pill outline')).toBe(await lineStroke(ids['e-ship']))
      expect(pill!.textFill, where('pill text colour')).toBe(await lineStroke(ids['e-ship']))

      await capture(testInfo, `look-${theme === 'light' ? 'light' : 'default'}`)
    }
    await setTheme('default-dark')
  })

  test('an icon on a box with no tone draws in the secondary text colour', async () => {
    const testInfo = test.info()
    const { ids } = await showBoard(ICON_BOARD)
    const pictures: string[] = []

    for (const theme of ['default-dark', 'light']) {
      await setTheme(theme)
      const name = theme === 'light' ? 'light' : 'default'
      const colors = await tokens(['text-2', 'text-3', 'border', 'border-2', 'green'])
      const strokes = async (key: string): Promise<(string | null)[]> => [
        await page
          .locator(`[data-testid="diagram-pane"] g[data-cell-id="${ids[key]}"] [data-canvas-icon]`)
          .getAttribute('stroke'),
        (await bodyPaint(ids[key])).stroke
      ]

      // [icon, outline]
      for (const key of ['tall', 'short']) {
        expect(await strokes(key), `${theme}: ${key}`).toEqual([
          colors['text-2'],
          colors['border-2']
        ])
      }
      expect(await strokes('muted'), `${theme}: muted`).toEqual([colors['text-3'], colors.border])
      expect(await strokes('green'), `${theme}: green`).toEqual([colors.green, colors.green])

      await capture(testInfo, `icons-${name}`)
      // The picture a session gets back, after a change that moves nothing. The two calls differ
      // on purpose: an identical one is answered with the first call's picture.
      const same = theme === 'light' ? { y: 0 } : { x: 0 }
      const drawn = await mcp.send('draw_canvas', {
        folder,
        ops: [{ op: 'update_node', id: ids.tall, ...same }]
      })
      const picture = drawn.content.find((c) => c.type === 'image')
      expect(picture?.data, `${theme}: no picture, ${drawn.text}`).toBeTruthy()
      await keep(testInfo, `icons-${name}-picture`, Buffer.from(picture!.data!, 'base64'))
      pictures.push(picture!.data!)
    }
    expect(pictures[1], 'the light theme picture').not.toBe(pictures[0])
    await setTheme('default-dark')
  })

  test('curves never cross a node', async () => {
    const { ids } = await showBoard(CROSSING_BOARD)
    await expectNothingCrossed(CROSSING_BOARD, ids)
    // Entering and leaving a frame of its own does not stop an arrow being a curve.
    expect(await pathD(ids['e-leave']), 'leaving its own frame is a curve').toContain('C')

    // Move the node in the way out of it: the arrow that went around it becomes straight again.
    const straight = await pathD(ids['e-past'])
    await mcp.call('draw_canvas', {
      folder,
      ops: [{ op: 'update_node', id: ids.between, y: -300 }]
    })
    await reload()
    await expect.poll(() => pathD(ids['e-past']), 'routed again').not.toBe(straight)
    await expectNothingCrossed(CROSSING_BOARD, ids)
  })

  test('arrows stay apart', async () => {
    const { ids } = await showBoard(APART_BOARD)
    await expectApart(APART_BOARD, ids, 'rows')
    await expectNothingCrossed(APART_BOARD, ids)

    // The same board read top to bottom: x and y swapped, and the file says `down`.
    const doc = readBoard()
    for (const n of doc.nodes) {
      ;[n.x, n.y] = [n.y, n.x]
      ;[n.width, n.height] = [n.height, n.width]
    }
    doc.meta.layout = 'down'
    writeFileSync(boardPath, JSON.stringify(doc, null, 2))
    await reload()
    await expectApart(APART_BOARD, ids, 'down')
    await expectNothingCrossed(APART_BOARD, ids)
  })

  test('only the path in progress moves', async () => {
    const { ids } = await showBoard(MOTION_BOARD)
    const flows = MOTION_BOARD.edges.filter((e) => e.style).map((e) => ids[e.key])
    expect(flows).toHaveLength(10)
    const still = ids.e3

    for (const [i, id] of flows.entries()) {
      await expect
        .poll(async () => (await motionOf(id)).dash, `flow ${i} dashes`)
        .toBe('10px, 14px')
      expect((await motionOf(id)).animation, `flow ${i}`).toBe(i < 8 ? 'canvas-flow' : 'none')
    }
    expect(await motionOf(still), 'an arrow without motion').toEqual({
      animation: 'none',
      dash: 'none',
      offset: '0px'
    })
    expect((await motionOf(flows[0])).duration ?? '1.1s').toBe('1.1s')

    // It really moves, and towards the end of the arrow: the dash offset keeps changing.
    const before = (await motionOf(flows[0])).offset
    await expect.poll(async () => (await motionOf(flows[0])).offset).not.toBe(before)

    await page.emulateMedia({ reducedMotion: 'reduce' })
    for (const id of flows) {
      await expect.poll(async () => (await motionOf(id)).animation, 'stands still').toBe('none')
      expect((await motionOf(id)).dash, 'the same dashes').toBe('10px, 14px')
    }
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  })

  test('a frame by hand', async () => {
    const { ids } = await showBoard(HAND_BOARD)
    const pane = page.getByTestId('diagram-pane')
    const frame = ids.phase
    const tool = (id: string): Locator => pane.getByTestId(`canvas-tool-${id}`)
    const option = (key: string, value: string): Locator =>
      pane.getByTestId(`canvas-prop-${key}-${value}`)
    const pick = async (key: string, value: string): Promise<void> => {
      const opt = option(key, value)
      if (!(await opt.isVisible())) await pane.getByTestId('canvas-properties-toggle').click()
      await opt.click()
      await expect(opt).toHaveAttribute('aria-checked', 'true')
    }
    const before = readBoard()
    const savedFrame = (doc: SavedDoc): SavedNode => doc.nodes.find((n) => n.id === frame)!

    const box = await nodeBox(frame)
    /** A point of the frame's left outline, halfway down. */
    const outline = { x: box.x + 1, y: box.y + box.height / 2 }
    /** A point inside the frame where no node and no arrow is. */
    const inside = { x: box.x + box.width / 2, y: box.y + box.height / 2 }

    await test.step('a press inside goes to the board, not to the frame', async () => {
      await page.mouse.click(inside.x, inside.y)
      await expect(pane.locator('.x6-widget-selection-box')).toHaveCount(0)
    })

    await test.step('the outline selects it, and it cannot be moved or resized', async () => {
      await page.mouse.click(outline.x, outline.y)
      await expect.poll(selectedIds).toEqual([frame])
      await drag(outline, { x: outline.x + 80, y: outline.y + 40 })
      expect(await nodeBox(frame)).toEqual(box)
      await page.mouse.click(outline.x, outline.y)
      await expect(pane.locator('.x6-widget-transform')).toHaveCount(0)
      await expect(pane.getByTestId('diagram-dirty-dot')).toHaveCount(0)
    })

    await test.step('it cannot be duplicated', async () => {
      await page.keyboard.press('Control+d')
      await expect(pane.locator('g.x6-node')).toHaveCount(4)
    })

    await test.step('the panel sets its tone, both new ones, and offers no layers', async () => {
      await pick('tone', 'blue')
      await pick('tone', 'purple')
      await expect(pane.getByRole('button', { name: 'Bring to front' })).toHaveCount(0)
      await expect(option('stroke', 'dashed')).toHaveCount(0)
      const doc = await saveAndRead()
      expect(savedFrame(doc).props?.style).toEqual({ tone: 'purple' })
      expect(doc.nodes[0].id, 'the frame stays first in the file').toBe(frame)
      expect('zIndex' in savedFrame(doc)).toBe(false)
    })

    await test.step('its name selects it and renames it', async () => {
      const text = pane.locator(`g.x6-node[data-cell-id="${frame}"] text`)
      // The canvas redraws a restyled cell a frame later: wait for it before measuring.
      const { purple } = await tokens(['purple'])
      await expect(text).toHaveAttribute('fill', purple)
      const name = (await text.boundingBox()) as Box
      await page.mouse.dblclick(midX(name), midY(name))
      const input = pane.getByTestId('diagram-rename-input')
      await expect(input).toBeFocused()
      const field = (await input.boundingBox()) as Box
      expect(field.height, 'the input sits on the name, not over the frame').toBeLessThan(40)
      await input.fill('Renamed phase')
      await input.press('Enter')
      const doc = await saveAndRead()
      expect(savedFrame(doc).label).toBe('Renamed phase')
      expect(savedFrame(doc).props?.around).toEqual(savedFrame(before).props?.around)
    })

    await test.step('a selection band never picks it', async () => {
      await page.mouse.click(inside.x, inside.y)
      const host = (await pane.getByTestId('diagram-canvas-host').boundingBox()) as Box
      const all = Object.values(await allNodeBoxes())
      const right = Math.max(...all.map((b) => b.x + b.width))
      const low = Math.max(...all.map((b) => b.y + b.height))
      await drag(
        { x: Math.max(host.x + 4, box.x - 30), y: low + 24 },
        { x: right + 24, y: box.y - 16 }
      )
      // A band picks nodes only, never an arrow (`rubberEdge` is off).
      await expect.poll(selectedIds).toEqual([ids.a, ids.b, ids.out].sort())
    })

    await test.step('dragging a node of a selection that holds it leaves it in place', async () => {
      await page.mouse.click(inside.x, inside.y)
      await page.mouse.click(outline.x, outline.y)
      const node = await nodeBox(ids.out)
      await page.keyboard.down('Shift')
      await page.mouse.click(midX(node), midY(node))
      await page.keyboard.up('Shift')
      await expect.poll(selectedIds).toEqual([frame, ids.out].sort())
      await drag({ x: midX(node), y: midY(node) }, { x: midX(node) + 64, y: midY(node) })
      const doc = await saveAndRead()
      expect([savedFrame(doc).x, savedFrame(doc).y]).toEqual([
        savedFrame(before).x,
        savedFrame(before).y
      ])
      expect(doc.nodes.find((n) => n.id === ids.out)!.x).toBeGreaterThan(
        before.nodes.find((n) => n.id === ids.out)!.x
      )
      await page.mouse.click(inside.x, inside.y)
    })

    await test.step('no arrow starts or ends on it', async () => {
      for (const [from, to] of [
        [outline, await centreOf(ids.out)],
        [await centreOf(ids.out), outline]
      ]) {
        await tool('arrow').click()
        await drag(from, to)
        await page.keyboard.press('Escape')
      }
      await expect(pane.locator('g.x6-edge')).toHaveCount(1)
    })

    await test.step('the eraser takes it only on its outline or name', async () => {
      await tool('eraser').click()
      await drag({ x: inside.x - 30, y: inside.y }, { x: inside.x + 30, y: inside.y })
      await expect(pane.locator('g.x6-node')).toHaveCount(4)
      await page.mouse.click(outline.x, outline.y)
      await expect(pane.locator('g.x6-node')).toHaveCount(3)
      await pane.getByTestId('diagram-undo').click()
      await expect(pane.locator('g.x6-node')).toHaveCount(4)
      await page.keyboard.press('v')
    })

    await test.step('delete removes the frame and leaves its nodes', async () => {
      await page.mouse.click(outline.x, outline.y)
      await expect.poll(selectedIds).toEqual([frame])
      await page.keyboard.press('Delete')
      const doc = await saveAndRead()
      expect(doc.nodes.map((n) => n.id).sort()).toEqual([ids.a, ids.b, ids.out].sort())
    })

    await test.step('the panel sets an arrow moving', async () => {
      const at = await pointOnEdge(ids.e1, 0.5)
      await page.mouse.click(at.x, at.y)
      await pick('tone', 'blue')
      await pick('motion', 'flow')
      const doc = await saveAndRead()
      expect(doc.edges[0].props?.style).toEqual({ tone: 'blue', motion: 'flow' })
      await expect.poll(async () => (await motionOf(ids.e1)).animation).toBe('canvas-flow')
      await pick('motion', 'none')
      const still = await saveAndRead()
      expect(still.edges[0].props?.style).toEqual({ tone: 'blue' })
    })
  })
})

// ── Measuring what was drawn ──────────────────────────────────────────────────

const midX = (b: Box): number => b.x + b.width / 2
const midY = (b: Box): number => b.y + b.height / 2
const bottom = (b: Box): number => b.y + b.height

function expectNear(actual: number, expected: number, within: number, what: string): void {
  expect(Math.abs(actual - expected), `${what}: ${actual} vs ${expected}`).toBeLessThanOrEqual(
    within
  )
}

/** A node's parts in BOARD units, relative to the board's origin. */
async function parts(id: string): Promise<{
  box: Box
  icon: Box | null
  name: Box
  sub: Box | null
  nameWeight: string
  subFill: string
  subSize: string
}> {
  return page.evaluate((id) => {
    const pane = document.querySelector('[data-testid="diagram-pane"]')!
    const viewport = pane.querySelector('.x6-graph-svg-viewport') as SVGGraphicsElement
    const toBoard = viewport.getScreenCTM()!.inverse()
    const rect = (el: Element) => {
      const r = el.getBoundingClientRect()
      const a = new DOMPoint(r.x, r.y).matrixTransform(toBoard)
      const b = new DOMPoint(r.right, r.bottom).matrixTransform(toBoard)
      return { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y }
    }
    const node = pane.querySelector(`g.x6-node[data-cell-id="${id}"]`)!
    const texts = Array.from(node.querySelectorAll('text'))
    const icon = node.querySelector('[data-canvas-icon]')
    const [name, sub] = texts
    // The icon's 24×24 frame, not the ink of its paths.
    const frame = icon?.querySelector('[data-canvas-icon-frame]') ?? null
    return {
      box: rect(node.querySelector(':scope > rect')!),
      icon: frame ? rect(frame) : null,
      name: rect(name),
      sub: sub ? rect(sub) : null,
      nameWeight: name.getAttribute('font-weight') ?? '',
      subFill: sub?.getAttribute('fill') ?? '',
      subSize: sub?.getAttribute('font-size') ?? ''
    }
  }, id)
}

async function tokens(names: string[]): Promise<Record<string, string>> {
  return page.evaluate((names) => {
    const style = getComputedStyle(document.documentElement)
    return Object.fromEntries(
      names.map((n) => [n, style.getPropertyValue(`--color-${n}`).trim()])
    ) as Record<string, string>
  }, names)
}

async function bodyPaint(id: string): Promise<{ fill: string | null; stroke: string | null }> {
  return page
    .locator(`[data-testid="diagram-pane"] g.x6-node[data-cell-id="${id}"] > rect`)
    .first()
    .evaluate((el) => ({ fill: el.getAttribute('fill'), stroke: el.getAttribute('stroke') }))
}

async function framePaint(id: string): Promise<{ dash: string | null }> {
  return page
    .locator(`[data-testid="diagram-pane"] g.x6-node[data-cell-id="${id}"] rect[stroke-dasharray]`)
    .first()
    .evaluate((el) => ({ dash: el.getAttribute('stroke-dasharray') }))
}

const edgeLine = (id: string): Locator =>
  page.locator(`[data-testid="diagram-pane"] g.x6-edge[data-cell-id="${id}"] path`).nth(2)

async function pathD(id: string): Promise<string> {
  return (await edgeLine(id).getAttribute('d')) ?? ''
}

async function lineStroke(id: string): Promise<string | null> {
  return edgeLine(id).getAttribute('stroke')
}

async function motionOf(
  id: string
): Promise<{ animation: string; dash: string; offset: string; duration?: string }> {
  const read = await edgeLine(id).evaluate((el) => {
    const s = getComputedStyle(el)
    return {
      animation: s.animationName,
      dash: s.strokeDasharray,
      offset: s.strokeDashoffset,
      duration: s.animationDuration
    }
  })
  // The duration only means something while an animation is named.
  if (read.animation === 'none') {
    return { animation: read.animation, dash: read.dash, offset: read.offset }
  }
  return read
}

async function pillOf(
  id: string
): Promise<{ pill: Box; text: Box; stroke: string | null; textFill: string | null } | null> {
  return page.evaluate((id) => {
    const pane = document.querySelector('[data-testid="diagram-pane"]')!
    const viewport = pane.querySelector('.x6-graph-svg-viewport') as SVGGraphicsElement
    const scale = viewport.getScreenCTM()!.a
    const edge = pane.querySelector(`g.x6-edge[data-cell-id="${id}"]`)!
    const pill = edge.querySelector('[data-canvas-pill]')
    const text = pill?.parentElement?.querySelector('text') ?? null
    if (!pill || !text) return null
    const rect = (el: Element) => {
      const r = el.getBoundingClientRect()
      return { x: r.x / scale, y: r.y / scale, width: r.width / scale, height: r.height / scale }
    }
    return {
      pill: rect(pill),
      text: rect(text),
      stroke: pill.getAttribute('stroke'),
      textFill: text.getAttribute('fill')
    }
  }, id)
}

interface DrawnLine {
  /** Points every ~2 board units along the drawn path, start to end. */
  points: Point[]
  /** The straight pieces of the path (its `L` commands, and a flat curve). */
  runs: [Point, Point][]
}

/** Every arrow as the browser drew it, in board units. */
async function drawnLines(ids: string[]): Promise<Record<string, DrawnLine>> {
  return page.evaluate((ids) => {
    const pane = document.querySelector('[data-testid="diagram-pane"]')!
    const out: Record<string, DrawnLine> = {}
    for (const id of ids) {
      const path = pane.querySelectorAll(
        `g.x6-edge[data-cell-id="${id}"] path`
      )[1] as SVGPathElement
      const total = path.getTotalLength()
      const points: Point[] = []
      for (let d = 0; d < total; d += 2) {
        const p = path.getPointAtLength(d)
        points.push({ x: p.x, y: p.y })
      }
      const last = path.getPointAtLength(total)
      points.push({ x: last.x, y: last.y })
      // Walk the commands: an `L` is a straight piece, whatever rounds its corners.
      const runs: [Point, Point][] = []
      let at = { x: 0, y: 0 }
      for (const [, op, body] of (path.getAttribute('d') ?? '').matchAll(/([MLCQ])([^MLCQZ]*)/g)) {
        const nums = body
          .trim()
          .split(/[\s,]+/)
          .map(Number)
        const to = { x: nums[nums.length - 2], y: nums[nums.length - 1] }
        const flat = [nums.filter((_, i) => i % 2 === 1), nums.filter((_, i) => i % 2 === 0)].map(
          (v, i) => v.every((n) => Math.abs(n - (i === 0 ? at.y : at.x)) < 0.5)
        )
        if (op === 'L' || (op === 'C' && (flat[0] || flat[1]))) runs.push([at, to])
        at = to
      }
      out[id] = { points, runs }
    }
    return out
  }, ids)
}

/** No arrow passes inside a node that is not one of its ends, or over a frame's name. */
async function expectNothingCrossed(
  board: BoardFixture,
  ids: Record<string, string>
): Promise<void> {
  const nodes = new Map(readBoard().nodes.map((n) => [n.id, n]))
  const names = await page.evaluate(() => {
    const pane = document.querySelector('[data-testid="diagram-pane"]')!
    const viewport = pane.querySelector('.x6-graph-svg-viewport') as SVGGraphicsElement
    const toBoard = viewport.getScreenCTM()!.inverse()
    return Array.from(pane.querySelectorAll('g.x6-node [data-canvas-frame-name]')).map((el) => {
      const r = el.getBoundingClientRect()
      const a = new DOMPoint(r.x, r.y).matrixTransform(toBoard)
      const b = new DOMPoint(r.right, r.bottom).matrixTransform(toBoard)
      return { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y }
    })
  })
  expect(names, 'every frame name is on the board').toHaveLength(board.frames?.length ?? 0)
  await expect
    .poll(async () => {
      const lines = await drawnLines(board.edges.map((e) => ids[e.key]))
      const crossed: string[] = []
      for (const e of board.edges) {
        const inside = (b: Box): boolean =>
          lines[ids[e.key]].points.some(
            (p) => p.x > b.x + 2 && p.x < b.x + b.width - 2 && p.y > b.y + 2 && p.y < bottom(b) - 2
          )
        for (const n of board.nodes) {
          if (n.key === e.from || n.key === e.to) continue
          const saved = nodes.get(ids[n.key])!
          const b = { x: saved.x, y: saved.y, width: saved.width!, height: saved.height! }
          if (inside(b)) crossed.push(`${e.key} crosses ${n.key}`)
        }
        for (const name of names) if (inside(name)) crossed.push(`${e.key} crosses a frame name`)
      }
      return crossed
    })
    .toEqual([])
}

/** AC-24's three rules, on the drawn lines. */
async function expectApart(
  board: BoardFixture,
  ids: Record<string, string>,
  when: string
): Promise<void> {
  const problems = async (): Promise<string[]> => {
    const lines = await drawnLines(board.edges.map((e) => ids[e.key]))
    const out: string[] = []
    const diamonds = new Set(board.nodes.filter((n) => n.shape === 'diamond').map((n) => n.key))
    /** How far two straight pieces run beside each other, closer than `gap`. */
    const beside = (a: [Point, Point], b: [Point, Point], gap: number): number => {
      for (const axis of ['x', 'y'] as const) {
        const cross = axis === 'x' ? 'y' : 'x'
        const along = (s: [Point, Point]): boolean => Math.abs(s[0][cross] - s[1][cross]) < 0.5
        if (!along(a) || !along(b) || Math.abs(a[0][cross] - b[0][cross]) >= gap) continue
        return (
          Math.min(Math.max(a[0][axis], a[1][axis]), Math.max(b[0][axis], b[1][axis])) -
          Math.max(Math.min(a[0][axis], a[1][axis]), Math.min(b[0][axis], b[1][axis]))
        )
      }
      return 0
    }
    const shared = (a: DrawnLine, b: DrawnLine, gap: number): number =>
      Math.max(0, ...a.runs.flatMap((r) => b.runs.map((s) => beside(r, s, gap))))

    for (const [i, e] of board.edges.entries()) {
      const line = lines[ids[e.key]]
      const head = line.points[line.points.length - 1]
      for (const [j, f] of board.edges.entries()) {
        if (i === j) continue
        const other = lines[ids[f.key]]
        const leaves = other.points[0]
        const gap = Math.hypot(head.x - leaves.x, head.y - leaves.y)
        if (gap < 8) out.push(`${e.key}'s head is ${gap.toFixed(1)}px from where ${f.key} leaves`)
        if (j < i) continue
        if (e.from === f.from && diamonds.has(e.from) && e.label !== f.label) {
          const run = shared(line, other, 2)
          if (run > 1) out.push(`${e.key} and ${f.key} share a line for ${run.toFixed(0)}px`)
        }
        const commonEnd = [e.from, e.to].some((n) => n === f.from || n === f.to)
        if (!commonEnd) {
          const run = shared(line, other, 16)
          if (run > 24) out.push(`${e.key} and ${f.key} run together for ${run.toFixed(0)}px`)
        }
      }
    }
    return out
  }
  await expect.poll(problems, `${when}: arrows apart`).toEqual([])
}

// ── Driving the app ───────────────────────────────────────────────────────────

/** Boot, switch the control server on, adopt the folder, and put the board pane on screen. */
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
  await expect(page.getByTestId('diagram-pane')).toBeVisible({ timeout: STARTUP_TIMEOUT })
  await page.addStyleTag({
    content: '[role="region"][aria-live="polite"] { display: none !important; }'
  })
}

/** Replace the board with a fixture, reload the pane and fit it. Returns every key's real id. */
async function showBoard(board: BoardFixture): Promise<Drawn> {
  const ids: Record<string, string> = {}
  // `clear` empties the board but keeps its meta, and an earlier test may have set the direction.
  const doc = readBoard()
  delete doc.meta.layout
  writeFileSync(boardPath, JSON.stringify(doc, null, 2))
  const nodes = await mcp.call('draw_canvas', {
    folder,
    ops: [
      { op: 'clear' },
      ...board.nodes.map((n) => ({
        op: 'add_node',
        shape: n.shape ?? 'box',
        x: n.x,
        y: n.y,
        width: n.width,
        height: n.height,
        label: n.label,
        ...(n.props ? { props: n.props } : {}),
        ...(n.tone ? { style: { tone: n.tone } } : {})
      }))
    ]
  })
  const added = (res: Record<string, unknown>): string[] =>
    (res.applied as { op: string; id?: string }[])
      .filter((a) => a.op.startsWith('add_'))
      .map((a) => a.id!)
  added(nodes).forEach((id, i) => (ids[board.nodes[i].key] = id))
  const frames = board.frames ?? []
  const rest = await mcp.call('draw_canvas', {
    folder,
    ops: [
      ...frames.map((f) => ({
        op: 'add_node',
        shape: 'frame',
        label: f.label,
        props: { around: f.around.map((k) => ids[k]) },
        ...(f.tone ? { style: { tone: f.tone } } : {})
      })),
      ...board.edges.map((e) => ({
        op: 'add_edge',
        source: ids[e.from],
        target: ids[e.to],
        ...(e.label ? { label: e.label } : {}),
        ...(e.style ? { style: e.style } : {})
      }))
    ]
  })
  added(rest).forEach((id, i) => {
    ids[i < frames.length ? frames[i].key : board.edges[i - frames.length].key] = id
  })
  await reload()
  const pane = page.getByTestId('diagram-pane')
  await expect(pane.locator('g.x6-node')).toHaveCount(board.nodes.length + frames.length)
  await expect(pane.locator('g.x6-edge')).toHaveCount(board.edges.length)
  return { ids }
}

/** Read the file again (the operator's Reload button) and fit the board. */
async function reload(): Promise<void> {
  const pane = page.getByTestId('diagram-pane')
  await pane.getByRole('button', { name: 'Reload canvas', exact: true }).click()
  await pane.getByRole('button', { name: 'Fit to view', exact: true }).click()
  // X6 draws in frames: wait until two in a row leave the board's markup as it was.
  let last = ''
  await expect
    .poll(async () => {
      const now = await pane.locator('.x6-graph-svg-viewport').evaluate((el) => el.outerHTML)
      const stable = now === last
      last = now
      return stable
    })
    .toBe(true)
}

async function setTheme(name: string): Promise<void> {
  await page.evaluate((t) => {
    const app = (
      document.querySelector('#app') as unknown as {
        __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } }
      }
    ).__vue_app__
    ;(app.config.globalProperties.$pinia._s.get('theme') as { set(t: string): void }).set(t)
  }, name)
  await expect(page.locator('html')).toHaveAttribute('data-theme', name)
  await reload()
}

async function capture(testInfo: TestInfo, name: string): Promise<void> {
  await keep(testInfo, name, await page.getByTestId('diagram-pane').screenshot())
}

/** Attach a PNG to the report, and write it to the captures directory when one is named. */
async function keep(testInfo: TestInfo, name: string, shot: Buffer): Promise<void> {
  const file = `${name}.png`
  await testInfo.attach(file, { body: shot, contentType: 'image/png' })
  if (CAPTURES) {
    mkdirSync(CAPTURES, { recursive: true })
    writeFileSync(join(CAPTURES, file), shot)
  }
}

async function drag(from: Point, to: Point): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 12 })
  await page.mouse.up()
}

async function nodeBox(id: string): Promise<Box> {
  const box = await page
    .getByTestId('diagram-pane')
    .locator(`g.x6-node[data-cell-id="${id}"]`)
    .boundingBox()
  expect(box, `node ${id} on screen`).not.toBeNull()
  return box as Box
}

async function centreOf(id: string): Promise<Point> {
  const b = await nodeBox(id)
  return { x: midX(b), y: midY(b) }
}

async function allNodeBoxes(): Promise<Record<string, Box>> {
  return page.evaluate(() => {
    const out: Record<string, Box> = {}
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

/** A screen point on an arrow's drawn line. */
async function pointOnEdge(id: string, ratio: number): Promise<Point> {
  return edgeLine(id).evaluate((el, ratio) => {
    const path = el as SVGPathElement
    const p = path.getPointAtLength(path.getTotalLength() * ratio)
    const at = new DOMPoint(p.x, p.y).matrixTransform(path.getScreenCTM()!)
    return { x: at.x, y: at.y }
  }, ratio)
}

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

function readBoard(): SavedDoc {
  return JSON.parse(readFileSync(boardPath, 'utf8')) as SavedDoc
}

async function saveAndRead(): Promise<SavedDoc> {
  const pane = page.getByTestId('diagram-pane')
  await page.keyboard.press('Control+s')
  await expect(pane.getByTestId('diagram-dirty-dot')).toHaveCount(0)
  return readBoard()
}

/** One CLI session whose cwd is `folder`, so `draw_canvas` knows the folder. */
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
