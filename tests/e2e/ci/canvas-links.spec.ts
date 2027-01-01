import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { launchApp } from './fixtures/launch-app'
import { connectMcp, type McpClient } from './fixtures/mcp-client'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { realTmpdir } from '../../helpers/tmp'

/**
 * The links of a canvas box on the board, in the BUILT app (spec
 * `docs/specs/2026-12-30-canvas-links-text/spec.md`, S-3). Every gesture is made with the real
 * pointer and keyboard, and "saved" is the file on disk. What a press opens is read from the
 * screen; the system browser is stood in for, and the page a link names is served here, so that a
 * request for it can be counted.
 *
 * Set `HARNU_LINK_CAPTURES` to a directory to keep pictures of the pane.
 *
 * Requires `VITE_HARNU_E2E=1 npm run build` first. NO `--remote-debugging-port` (see `launch-app.ts`).
 */

const WIDTH = 1600
const HEIGHT = 900
const STARTUP_TIMEOUT = 30_000
const CAPTURES = process.env.HARNU_LINK_CAPTURES ?? ''
const REPO = 'example-org/example-web'

interface Point {
  x: number
  y: number
}
interface Box extends Point {
  width: number
  height: number
}
interface Link {
  kind: string
  ref: string
  by: string
}
interface SavedNode {
  id: string
  x: number
  y: number
  width?: number
  height?: number
  props?: { links?: Link[] }
}

let app: ElectronApplication
let page: Page
let mcp: McpClient
let userData: string
let folder: string
let outside: string
let boardPath = ''
let server: Server
let pageUrl = ''
let hits = 0
/** The stand-in `gh`: what it answers, and every call made to it. */
let ghDir = ''

// ── Boards and links ──────────────────────────────────────────────────────────

const link = (kind: string, ref: string, by = 'operator'): Link => ({ kind, ref, by })
const card = (ref: string): Link => link('card', ref)
const pr = (ref: string): Link => link('pr', ref)
const file = (ref: string): Link => link('file', ref)
const url = (ref: string): Link => link('url', ref)

const box = (
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  label: string,
  links?: Link[],
  extra?: Record<string, unknown>
): Record<string, unknown> => ({
  id,
  shape: 'box',
  x,
  y,
  width,
  height,
  label,
  origin: 'agent',
  ...(links || extra ? { props: { ...(links ? { links } : {}), ...extra } } : {})
})

/** Twelve links of every kind, in the order a box keeps them. */
const twelve = (): Link[] => [
  card('T101'),
  card('T102'),
  pr('743'),
  file('docs/plan.md'),
  url(pageUrl),
  card('BUG-7'),
  file('src/app.ts'),
  pr('12'),
  file('.harnu/out/draft.md'),
  file('docs/flow.harnucanvas.json'),
  url('https://example.com/docs/a-very-long-page-of-notes'),
  pr('1234567')
]

// ── Specs ─────────────────────────────────────────────────────────────────────

test.describe('canvas box links on the board (links S-3)', () => {
  test.beforeAll(async () => {
    server = createServer((_req, res) => {
      hits += 1
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('<!doctype html><title>Notes page</title><h1>Notes page</h1>')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    pageUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/docs`

    userData = mkdtempSync(join(realTmpdir(), 'harnu-ci-links-'))
    folder = mkdtempSync(join(realTmpdir(), 'harnu-ci-links-board-'))
    outside = mkdtempSync(join(realTmpdir(), 'harnu-ci-links-out-'))
    seedProject()
    seedTranscript(userData, folder)
    // No test of this file reaches GitHub: the app finds this `gh` first on its PATH.
    ghDir = seedGh()
    app = await launchApp({
      userData,
      env: { SHELL: '/bin/false', PATH: `${ghDir}:${process.env.PATH ?? ''}` }
    })
    page = await app.firstWindow()
    await openPane()
    await watchTheMainProcess()
  })

  test.afterAll(async () => {
    // `exit`, not `close`: a board left with unsaved edits would raise the quit confirmation.
    const child = app?.process()
    if (child && child.exitCode === null) {
      const ended = new Promise<void>((resolve) => child.once('close', () => resolve()))
      await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
      await ended
    }
    server?.closeAllConnections()
    server?.close()
    await expect(() => {
      for (const dir of [userData, folder, outside, ghDir]) {
        if (dir) rmSync(dir, { recursive: true, force: true })
      }
    }).toPass({ timeout: 20_000 })
  })

  test('adds links', async () => {
    test.setTimeout(180_000)
    await showBoard([box('n-a', 0, 0, 280, 80, 'Plan')])

    const added: Link[] = [
      card('T102'),
      card('BUG-7'),
      file('docs/plan.md'),
      pr('743'),
      url(pageUrl)
    ]

    await test.step('a card by its id and by its title, a file by its path, a pull request, a page', async () => {
      await select('n-a')
      await linksButton().click()
      await expect(field()).toBeFocused()

      await field().fill('t102')
      await expect(results().first()).toContainText('Add the search box')
      await page.keyboard.press('Enter')
      await expect(rows()).toHaveCount(1)

      await field().fill('letter search')
      await expect(results().first()).toContainText('BUG-7')
      await page.keyboard.press('Enter')
      await expect(rows()).toHaveCount(2)

      await field().fill('plan docs')
      await expect(results().first()).toContainText('docs/plan.md')
      await results().first().click()
      await expect(rows()).toHaveCount(3)

      await field().fill('#743')
      await expect(results()).toHaveCount(1)
      await page.keyboard.press('Enter')
      await expect(rows()).toHaveCount(4)

      await field().fill(pageUrl)
      await expect(results()).toHaveCount(1)
      await page.keyboard.press('Enter')
      await expect(rows()).toHaveCount(5)
      await expect(field()).toBeFocused()
      await capture('added')
      await page.keyboard.press('Escape')
      await expect(popover()).toHaveCount(0)
      await expect(linksButton()).toBeFocused()
    })

    await test.step('each add was one undo step, and the file says what the screen does', async () => {
      for (let left = 4; left >= 0; left--) {
        await undo()
        await expect.poll(() => linksOnScreen()).toBe(left)
      }
      await expect(undoButton()).toBeDisabled()
      for (let there = 1; there <= 5; there++) {
        await redo()
        await expect.poll(() => linksOnScreen()).toBe(there)
      }
      await save()
      expect(saved('n-a').props?.links).toEqual(added)
      await reload()
      await select('n-a')
      await linksButton().click()
      await expect(rows()).toHaveCount(5)
      await expect(rows().nth(0)).toContainText('T102')
      await expect(rows().nth(1)).toContainText('BUG-7')
      await expect(rows().nth(2)).toContainText('docs/plan.md')
      await expect(rows().nth(3)).toContainText('#743')
      await expect(rows().nth(4)).toContainText(pageUrl)
    })

    await test.step('each is removed in one undo step, and the focus goes to the next row', async () => {
      for (let left = 4; left >= 0; left--) {
        await rows().first().getByTestId('canvas-link-remove').click()
        await expect(rows()).toHaveCount(left)
        if (left > 0) await expect(rows().first().getByTestId('canvas-link-remove')).toBeFocused()
        else await expect(field()).toBeFocused()
      }
      await page.keyboard.press('Escape')
      await undo()
      await expect.poll(() => linksOnScreen()).toBe(1)
      await redo()
      await expect.poll(() => linksOnScreen()).toBe(0)
      await save()
      expect(saved('n-a').props?.links).toBeUndefined()
      await reload()
      await expect(chips('n-a')).toHaveCount(0)
    })

    await test.step('a small box grows in the same step, and keeps its size when emptied', async () => {
      // 40 high holds the name, but not the name and a row.
      await showBoard([box('n-small', 0, 0, 132, 40, 'Ship')])
      await select('n-small')
      await linksButton().click()
      await field().fill('T101')
      await expect(results().first()).toContainText('Rate limit the API')
      await page.keyboard.press('Enter')
      await expect(rows()).toHaveCount(1)
      await page.keyboard.press('Escape')
      await save()
      const grown = saved('n-small')
      expect(grown.height).toBeGreaterThan(40)
      await undo()
      await save()
      expect([saved('n-small').width, saved('n-small').height]).toEqual([132, 40])
      // One step took both: the link went with the growth.
      expect(saved('n-small').props?.links).toBeUndefined()
      await redo()
      await select('n-small')
      await linksButton().click()
      await rows().first().getByTestId('canvas-link-remove').click()
      await page.keyboard.press('Escape')
      await save()
      expect(saved('n-small').height).toBe(grown.height)
    })

    await test.step('one an agent set becomes the operator’s, and the twelfth fills the list', async () => {
      const eleven = twelve()
        .slice(1, 11)
        .concat(link('card', 'T101', 'agent'))
      await showBoard([box('n-full', 0, 0, 280, 80, 'Plan', eleven)])
      await select('n-full')
      await linksButton().click()
      await field().fill('T101')
      await expect(results().first()).toContainText('Rate limit the API')
      await page.keyboard.press('Enter')
      await expect(rows()).toHaveCount(11)
      await field().fill('#99')
      await expect(results()).toHaveCount(1)
      await page.keyboard.press('Enter')
      await expect(rows()).toHaveCount(12)
      await expect(popover()).toContainText('This box has 12 links, the most it holds.')
      await field().fill('#100')
      await expect(results()).toHaveCount(0)
      await page.keyboard.press('Escape')
      await save()
      const links = saved('n-full').props!.links!
      expect(links.filter((l) => l.ref === 'T101')).toEqual([card('T101')])
      expect(links).toHaveLength(12)
    })
  })

  test('opens links', async () => {
    test.setTimeout(180_000)
    const board = [
      box('n-card', 0, 0, 280, 80, 'Card', [card('T102')]),
      box('n-pr', 320, 0, 280, 80, 'Pull', [pr('743')]),
      box('n-file', 0, 120, 280, 80, 'File', [file('docs/plan.md')]),
      box('n-board', 320, 120, 280, 80, 'Board', [file('docs/flow.harnucanvas.json')]),
      box('n-page', 0, 240, 280, 80, 'Page', [url(pageUrl)]),
      box('n-many', 320, 240, 132, 80, 'Many', twelve())
    ]
    await showBoard(board)
    await forget()

    await test.step('opening the board asked for no page and no file', async () => {
      await page.waitForTimeout(1000)
      expect(await asked()).toEqual({ links: 0, reads: 0, external: [] })
      expect(hits).toBe(0)
    })

    await test.step('a chip has the whole reference as its name, and a press selects nothing', async () => {
      // A card's and a pull request's name also says how the work is going (S-4).
      await expect(chips('n-card')).toHaveAccessibleName('T102 · Ready')
      await expect(chips('n-pr')).toHaveAccessibleName('#743 · Status not known')
      await expect(chips('n-file')).toHaveAccessibleName('docs/plan.md')
      await expect(chips('n-page')).toHaveAccessibleName(pageUrl)
    })

    await test.step('a card opens its detail on the board of the project', async () => {
      await pressOn(chips('n-card'))
      const detail = page.getByRole('dialog', { name: 'Add the search box' })
      await expect(detail).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(detail).toHaveCount(0)
      await backToBoard()
      await expect(pane().locator('.x6-widget-selection-box')).toHaveCount(0)
    })

    await test.step('a pull request opens its GitHub page', async () => {
      await pressOn(chips('n-pr'))
      await expect
        .poll(async () => (await asked()).external)
        .toEqual([`https://github.com/${REPO}/pull/743`])
    })

    await test.step('a file opens in the viewer and a board in a canvas pane', async () => {
      await pressOn(chips('n-file'))
      await expect(tabsOf('file')).toHaveCount(1)
      await expect(page.getByRole('heading', { name: 'Release plan' })).toBeVisible()
      await backToBoard()
      await pressOn(chips('n-board'))
      await expect(tabsOf('canvas')).toHaveCount(2)
      await closeTab(tabsOf('canvas').nth(1))
      await backToBoard()
    })

    await test.step('a page opens in a browser pane', async () => {
      await pressOn(chips('n-page'))
      await expect(tabsOf('browser')).toHaveCount(1)
      await expect.poll(() => hits).toBeGreaterThan(0)
      await closeTab(tabsOf('browser'))
      await backToBoard()
    })

    await test.step('Hand opens too, and a double-click on a chip never opens the name', async () => {
      await focusPane()
      await page.keyboard.press('h')
      await forget()
      await pressOn(chips('n-pr'))
      await expect.poll(async () => (await asked()).external.length).toBe(1)
      await forget()
      const at = centre(await boxOf(chips('n-pr')))
      await page.mouse.dblclick(at.x, at.y)
      await expect(pane().getByTestId('diagram-rename-input')).toHaveCount(0)
      await focusPane()
      await page.keyboard.press('v')
      // The second press of the two opens nothing more.
      await page.waitForTimeout(500)
      expect((await asked()).external).toHaveLength(1)
    })

    await test.step('a drag that starts on a chip moves the box and opens nothing', async () => {
      await forget()
      const before = await nodeBox('n-card')
      const from = centre(await boxOf(chips('n-card')))
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(from.x + 40, from.y + 30, { steps: 6 })
      await page.mouse.up()
      await expect.poll(async () => (await nodeBox('n-card')).x).toBeGreaterThan(before.x + 20)
      await expect(page.getByRole('dialog', { name: 'Add the search box' })).toHaveCount(0)
      expect((await asked()).links).toBe(0)
      await undo()
    })

    await test.step('"+n" opens the list under the box, and leaves the selection', async () => {
      await select('n-card')
      const plus = more('n-many')
      await expect(plus).toBeVisible()
      await pressOn(plus)
      await expect(popover()).toBeVisible()
      await expect(rows()).toHaveCount(12)
      await expect(pane().locator('.x6-widget-selection-box')).toHaveCount(1)
      const under = await nodeBox('n-many')
      const at = await boxOf(page.getByTestId('canvas-panel-popover'))
      const area = await boxOf(pane().getByTestId('diagram-canvas-host'))
      expect(at.x).toBeGreaterThanOrEqual(area.x + 11.5)
      expect(at.x + at.width).toBeLessThanOrEqual(area.x + area.width - 11.5)
      // 4px under the box, or moved up to stay in the pane.
      expect(at.y).toBeLessThanOrEqual(under.y + under.height + 4.5)
      expect(at.y + at.height).toBeLessThanOrEqual(area.y + area.height - 11.5)
      await capture('more')
      await page.keyboard.press('Escape')
      await expect(popover()).toHaveCount(0)
    })
  })

  test('a link cannot leave', async () => {
    test.setTimeout(180_000)
    const cases: [Link, string][] = [
      [file('../escape.md'), "This link can't be opened."],
      [file(join(outside, 'secret.md')), "This link can't be opened."],
      [file('.git/config'), "This link can't be opened."],
      [file('docs/away.md'), 'This file is outside the project.'],
      [file('docs/away-dir/secret.md'), 'This file is outside the project.'],
      [file('docs/gitlink.md'), 'This file is outside the project.'],
      [url('file:///etc/hostname'), "This link can't be opened."],
      [url('javascript:alert(1)'), "This link can't be opened."],
      [url('ftp://example.com/x'), "This link can't be opened."],
      [url(pageUrl.replace('://', '://user:secret@')), "This link can't be opened."],
      [card('T55'), 'T55 is not on the board any more.'],
      [card('T999'), 'T999 is not on the board any more.'],
      [file('docs/gone.md'), 'gone.md does not exist any more.']
    ]
    await showBoard(
      cases.map(([l], i) =>
        box(`n-${i}`, (i % 4) * 240, Math.floor(i / 4) * 120, 200, 80, `Case ${i + 1}`, [l])
      )
    )
    await forget()
    hits = 0

    const tabs = await page.locator('[data-tab]').count()
    for (const [i, [, says]] of cases.entries()) {
      await test.step(`case ${i + 1}: ${says}`, async () => {
        await pressOn(chips(`n-${i}`))
        await expect(page.getByText(says, { exact: true })).toBeVisible()
        await expect(page.locator('[data-tab]')).toHaveCount(tabs)
        await expect(page.getByRole('dialog')).toHaveCount(0)
        const did = await asked()
        expect([did.reads, did.external]).toEqual([0, []])
        expect(hits).toBe(0)
        await dismissToasts()
        // The next case may say the same: wait until this one is gone.
        await expect(page.getByText(says, { exact: true })).toHaveCount(0)
      })
    }
    await expectUntouched()

    await test.step('from the list too', async () => {
      await select('n-3')
      await linksButton().click()
      await rows().first().getByTestId('canvas-link-open').click()
      await expect(
        page.getByText('This file is outside the project.', { exact: true })
      ).toBeVisible()
      await expect(page.locator('[data-tab]')).toHaveCount(tabs)
      await dismissToasts()
      await page.keyboard.press('Escape')
    })
  })

  test('chips fit', async () => {
    test.setTimeout(240_000)

    await test.step('what shows is whole, the rest is counted, and nothing passes the edge', async () => {
      await showBoard([
        box('n-narrow', 0, 0, 132, 80, 'Narrow', twelve()),
        box('n-wide', 200, 0, 280, 80, 'Wide', twelve()),
        box('n-text', 520, 0, 280, 80, 'With a text', twelve(), {
          text: [{ by: 'operator', body: 'A plan.' }]
        })
      ])
      for (const id of ['n-narrow', 'n-wide', 'n-text']) {
        const shown = await chips(id).count()
        await expect(more(id)).toHaveText(`+${12 - shown}`)
        await expectWhole(id)
      }
      expect(await chips('n-wide').count()).toBeGreaterThan(await chips('n-narrow').count())
      await capture('fit')
    })

    await test.step('the exported picture keeps every chip inside its box', async () => {
      const svg = await exportSvg(join(outside, 'board.svg'))
      const out = await page.evaluate((source) => {
        const holder = document.createElement('div')
        holder.style.cssText = 'position:fixed;left:-10000px;top:0'
        holder.innerHTML = source.slice(source.indexOf('<svg'))
        document.body.append(holder)
        // The export drops `data-*`: the boxes are known by their size on the board.
        const bodies = [...holder.querySelectorAll('rect')]
          .filter(
            (r) =>
              r.getAttribute('height') === '80' &&
              ['132', '280'].includes(r.getAttribute('width') ?? '')
          )
          .map((r) => r.getBoundingClientRect())
        const names = [...holder.querySelectorAll('text')].filter((t) =>
          /^(\+\d+|#\d+|T\d+|BUG-\d+|plan\.md|app\.ts|127\.0\.0\.1)/.test(t.textContent ?? '')
        )
        const loose = names.filter((t) => {
          const at = t.getBoundingClientRect()
          return !bodies.some(
            (b) =>
              at.left >= b.left && at.right <= b.right && at.top >= b.top && at.bottom <= b.bottom
          )
        })
        holder.remove()
        return {
          boxes: bodies.length,
          names: names.length,
          loose: loose.map((t) => t.textContent)
        }
      }, svg)
      expect(out.boxes).toBe(3)
      expect(out.loose).toEqual([])
      // At least a chip and a "+n" on each of the three boxes.
      expect(out.names).toBeGreaterThanOrEqual(5)
    })

    await test.step('in the picture and the PNG the chips change only the box’s own row', async () => {
      for (const width of [132, 280]) {
        // A box that has a row already, so that only the chips differ between the two.
        const text = { text: [{ by: 'operator', body: 'A plan.' }] }
        await showBoard([box('n-one', 0, 0, width, 80, 'One', undefined, text)])
        const plain = [await picture(), await exportPng(join(outside, `plain-${width}.png`))]
        await showBoard([box('n-one', 0, 0, width, 80, 'One', twelve(), text)])
        const linked = [await picture(), await exportPng(join(outside, `linked-${width}.png`))]
        for (const i of [0, 1]) {
          const { ink, changed } = await difference(plain[i], linked[i])
          expect(changed, 'the chips are drawn').not.toBeNull()
          expect(changed!.left).toBeGreaterThanOrEqual(ink.left)
          expect(changed!.right).toBeLessThanOrEqual(ink.right)
          expect(changed!.bottom).toBeLessThanOrEqual(ink.bottom)
          // The row is the bottom 24 of 80.
          expect(changed!.top).toBeGreaterThan(ink.top + (ink.bottom - ink.top) * 0.65)
        }
      }
    })

    const hidden = twelve()
    await test.step('each link behind "+n" opens from the list, by press', async () => {
      await showBoard([box('n-many', 0, 0, 132, 80, 'Many', twelve())])
      const shown = await chips('n-many').count()
      for (let i = shown; i < 12; i++) {
        await forget()
        await pressOn(more('n-many'))
        await rows().nth(i).getByTestId('canvas-link-open').click()
        await expectOpened(hidden[i])
      }
    })

    await test.step('and by keyboard alone', async () => {
      await showBoard([box('n-many', 0, 0, 132, 80, 'Many', twelve())])
      const shown = await chips('n-many').count()
      for (const i of [shown, 5, 6, 10, 11].filter((at) => at >= shown)) {
        await forget()
        await focusPane()
        await page.keyboard.press('Escape')
        await page.keyboard.press('Control+a')
        await expect(linksButton()).toBeVisible()
        await tabTo(linksButton())
        await page.keyboard.press('Enter')
        await expect(field()).toBeFocused()
        await tabTo(rows().nth(i).getByTestId('canvas-link-open'))
        await page.keyboard.press('Enter')
        await expectOpened(hidden[i])
      }
    })
  })

  test('no next step with the links list open, and a next step copies no links', async () => {
    const ghosts = pane().getByTestId('canvas-ghost')
    await showBoard([
      box('n-a', 0, 0, 132, 52, 'Here', [card('T102')]),
      box('n-b', 0, 160, 132, 80, 'There', twelve())
    ])
    const held = async (): Promise<void> => {
      await page.keyboard.down('Control')
      await page.keyboard.press('ArrowRight')
    }

    await select('n-a')
    await linksButton().click()
    await expect(popover()).toBeVisible()
    await held()
    await expect(ghosts).toHaveCount(0)
    await page.keyboard.up('Control')
    await page.keyboard.press('Escape')

    // The list of another box: the selection stays where it was.
    await pressOn(more('n-b'))
    await expect(popover()).toBeVisible()
    await held()
    await expect(ghosts).toHaveCount(0)
    await page.keyboard.up('Control')
    await page.keyboard.press('Escape')
    await expect(popover()).toHaveCount(0)

    await held()
    await expect(ghosts).toHaveCount(1)
    await page.keyboard.up('Control')
    await expect(ghosts).toHaveCount(0)
    await page.keyboard.press('Escape')
    await save()
    const nodes = (JSON.parse(readFileSync(boardPath, 'utf8')) as { nodes: SavedNode[] }).nodes
    const made = nodes.filter((n) => n.id !== 'n-a' && n.id !== 'n-b')
    expect(made).toHaveLength(1)
    expect(made[0].props?.links).toBeUndefined()
    expect(saved('n-a').props?.links).toHaveLength(1)
  })

  test('a board of another repository opens neither this roadmap nor this stack', async () => {
    const nested = join(folder, 'vendor', 'web-api')
    put(
      join(nested, '.harnu', 'memory', 'roadmap', 'their-card.md'),
      '---\nid: T900\ntitle: Their card\nstatus: backlog\nkind: feature\n---\nBody.\n'
    )
    for (const args of [
      ['init', '-q'],
      ['remote', 'add', 'origin', 'https://github.com/example-org/web-api.git']
    ]) {
      execFileSync('git', ['-C', nested, ...args], { stdio: 'ignore' })
    }
    const map = box('n-theirs', 0, 0, 280, 80, 'Theirs', [card('T900'), pr('12')])
    put(
      join(nested, 'docs', 'canvas', 'map.harnucanvas.json'),
      JSON.stringify({ capycanvas: 1, meta: { title: 'map' }, nodes: [map], edges: [] })
    )
    await showBoard([
      box('n-a', 0, 0, 280, 80, 'Theirs', [file('vendor/web-api/docs/canvas/map.harnucanvas.json')])
    ])
    await pressOn(chips('n-a'))
    await expect(tabsOf('canvas')).toHaveCount(2)
    const theirs = page.locator(
      '[data-testid="diagram-pane"]:visible g[data-cell-id="n-theirs"] [data-canvas-link-chip]'
    )
    await dismissToasts()
    await forget()

    await pressOn(theirs.nth(0))
    await expect(
      page.getByText('That card is in another project.', { exact: true }).first()
    ).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await dismissToasts()

    await pressOn(theirs.nth(1))
    await expect
      .poll(async () => (await asked()).external)
      .toEqual(['https://github.com/example-org/web-api/pull/12'])

    await closeTab(tabsOf('canvas').nth(1))
    await backToBoard()
    rmSync(join(folder, 'vendor'), { recursive: true, force: true })
  })

  test('an export holds only what is drawn', async () => {
    const long = card('PROJECTALPHA-1234567')
    const notes = file('docs/private-notes/plan-for-the-year.md')
    const secret = url('https://internal.example.com/team/page?token=SECRETQUERY')
    const all = [long, notes, secret, pr('1234567'), ...twelve()]
    await showBoard([
      box('n-a', 0, 0, 280, 80, 'Card and file', [long, notes]),
      box('n-b', 0, 120, 280, 80, 'Page', [secret, pr('1234567')]),
      box('n-c', 0, 240, 132, 80, 'Behind', twelve())
    ])
    // In the pane the tooltip keeps the whole address.
    await expect(chips('n-b').first()).toHaveAttribute('aria-label', secret.ref)
    const svg = await exportSvg(join(folder, 'only-drawn.svg'))
    const { drawn, titles } = await page.evaluate((text) => {
      const doc = new DOMParser().parseFromString(text, 'image/svg+xml')
      const words = (tag: string): string[] =>
        [...doc.getElementsByTagName(tag)].map((el) => el.textContent ?? '')
      return { drawn: words('text'), titles: words('title') }
    }, svg)
    for (const name of ['PROJECTALPHA-…', 'plan-for-the-…', 'internal.exam…', '#1234567']) {
      expect(drawn).toContain(name)
      expect(titles).toContain(name)
    }
    // A reference that is longer than what its chip says is nowhere in the file.
    const whole = all.map((l) => l.ref).filter((ref) => !drawn.includes(ref) && ref.length > 7)
    for (const ref of [...whole, 'SECRETQUERY', 'private-notes', 'team/page']) {
      expect(svg, ref).not.toContain(ref)
    }
    for (const title of titles) {
      expect(drawn.includes(title) || /^\d+ more links?$/.test(title), title).toBe(true)
    }
  })

  // ── How linked work is going (links S-4) ────────────────────────────────────

  test('follows the work', async () => {
    test.setTimeout(300_000)
    ghPrs([openPr(1)])
    cardFile('roadmap', 'follow-me', 'T300', 'Follow me', 'backlog')
    cardFile('roadmap', 'delete-me', 'T301', 'Delete me', 'review')
    await showBoard([
      box('n-work', 0, 0, 280, 80, 'Work', [card('T300'), pr('1'), pr('999')]),
      box('n-gone', 320, 0, 280, 80, 'Gone', [card('T301'), card('T55'), card('T999')])
    ])
    const shape = await cell('n-work').elementHandle()

    await test.step('each chip says how its work is going, and a dot says it too', async () => {
      await expectStates('n-work', ['backlog', 'open', 'unknown'])
      await expectStates('n-gone', ['review', 'not-on-board', 'not-on-board'])
      await expect(chips('n-work').nth(0)).toHaveAccessibleName('T300 · Backlog')
      await expect(chips('n-work').nth(1)).toHaveAccessibleName('#1 · Open')
      await expect(chips('n-work').nth(2)).toHaveAccessibleName('#999 · Status not known')
      await expect(chips('n-gone').nth(1)).toHaveAccessibleName('T55 · Not on the board')
      await expect(chips('n-work').nth(0).locator('title')).toHaveText('T300 · Backlog')
      await capture('states')
    })

    await test.step('a card that moves changes its dot, with no reload', async () => {
      cardFile('roadmap', 'follow-me', 'T300', 'Follow me', 'in-progress')
      await expectStates('n-work', ['in-progress', 'open', 'unknown'])
      await expect(chips('n-work').nth(0)).toHaveAccessibleName('T300 · In Progress')
    })

    await test.step('an archived card and a deleted one are not on the board', async () => {
      mkdirSync(join(folder, '.harnu', 'memory', 'roadmap-archive'), { recursive: true })
      renameSync(
        join(folder, '.harnu', 'memory', 'roadmap', 'follow-me.md'),
        join(folder, '.harnu', 'memory', 'roadmap-archive', 'follow-me.md')
      )
      unlinkSync(join(folder, '.harnu', 'memory', 'roadmap', 'delete-me.md'))
      await expectStates('n-work', ['not-on-board', 'open', 'unknown'])
      await expectStates('n-gone', ['not-on-board', 'not-on-board', 'not-on-board'])
    })

    await test.step('a pull request that is merged changes its dot, with no other screen open', async () => {
      ghPrs([{ ...openPr(1), state: 'MERGED' }])
      await expect(dots('n-work').nth(1)).toHaveAttribute('data-state', 'merged', {
        timeout: 150_000
      })
      await expect(chips('n-work').nth(1)).toHaveAccessibleName('#1 · Merged')
    })

    // The same drawing all along: nothing was loaded again.
    expect(await shape!.evaluate((el) => el.isConnected)).toBe(true)
    await expectUntouched()
  })

  test('a status is only shown', async () => {
    test.setTimeout(180_000)
    ghPrs([openPr(1)])
    cardFile('roadmap', 'only-shown', 'T302', 'Only shown', 'backlog')
    await showBoard(
      [box('n-a', 0, 0, 280, 80, 'From', [card('T302')]), box('n-b', 420, 200, 200, 60, 'To')],
      [{ id: 'e-1', source: 'n-a', target: 'n-b', origin: 'agent' }]
    )
    await expectStates('n-a', ['backlog'])
    await settled()
    const file = readFileSync(boardPath, 'utf8')
    const route = await arrowPaths()
    expect(route.length).toBeGreaterThan(0)
    const before = await picture()
    const svg = plainSvg(await exportSvg(join(outside, 'status-before.svg')))

    cardFile('roadmap', 'only-shown', 'T302', 'Only shown', 'done')
    await expectStates('n-a', ['done'])

    await expectUntouched()
    expect(readFileSync(boardPath, 'utf8')).toBe(file)
    expect(await arrowPaths()).toEqual(route)
    expect(await picture()).toBe(before)
    const after = plainSvg(await exportSvg(join(outside, 'status-after.svg')))
    expect(after).toBe(svg)
    expect(after).not.toMatch(/Backlog|Done|harnuDot|link-dot/)
  })

  test('failed checks and closed are told by shape', async () => {
    test.setTimeout(240_000)
    const failed = [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' }]
    ghPrs([
      openPr(11),
      { ...openPr(12), isDraft: true, statusCheckRollup: failed },
      { ...openPr(13), statusCheckRollup: failed },
      { ...openPr(14), state: 'CLOSED' }
    ])
    const marked = ['open', 'draft-failing', 'open-failing', 'closed', 'unknown']
    const shapes = ['dot', 'cross', 'cross', 'cross', 'dot']
    const colors = [null, '--color-red', '--color-red', '--color-text-4', null]
    const refs = ['11', '12', '13', '14', '999']
    // One box each, so that every chip is on the board.
    await showBoard(
      refs.map((ref, i) => box(`n-mark-${ref}`, i * 160, 0, 132, 60, marked[i], [pr(ref)]))
    )
    for (const [i, ref] of refs.entries()) await expectStates(`n-mark-${ref}`, [marked[i]])

    await test.step('on the chip, in the place of the dot', async () => {
      let place: { x: number; y: number } | null = null
      for (const [i, ref] of refs.entries()) {
        const mark = await markOf(dots(`n-mark-${ref}`))
        expect(mark.shape, marked[i]).toBe(shapes[i])
        if (colors[i]) expect(mark.color, marked[i]).toBe(await themeColor(colors[i]!))
        const chip = await boxOf(chips(`n-mark-${ref}`).first())
        const centre = { x: mark.x - chip.x, y: mark.y - chip.y }
        place ??= centre
        expect(centre.x, marked[i]).toBeCloseTo(place.x, 1)
        expect(centre.y, marked[i]).toBeCloseTo(place.y, 1)
        // 6 by 6, stroke and all, at this zoom.
        expect(mark.size / (await viewScale()), marked[i]).toBeCloseTo(6, 0)
      }
    })

    await test.step('and in the row of the list', async () => {
      await showBoard([box('n-marks', 0, 0, 132, 60, 'Marks', refs.map(pr))])
      await pressOn(more('n-marks'))
      await expect(rows()).toHaveCount(refs.length)
      for (const [i, state] of marked.entries()) {
        const mark = rows().nth(i).getByTestId('canvas-link-dot')
        await expect(mark).toHaveAttribute('data-state', state, { timeout: 90_000 })
        await expect(mark.locator('svg')).toHaveCount(shapes[i] === 'cross' ? 1 : 0)
        const size = await mark.evaluate((el) => el.getBoundingClientRect().width)
        expect(size, state).toBeCloseTo(6, 0)
        if (colors[i]) {
          const color = await mark.evaluate((el) => getComputedStyle(el).color)
          expect(color, state).toBe(await themeColor(colors[i]!))
        }
      }
      await page.keyboard.press('Escape')
    })
  })

  test('state in the list', async () => {
    test.setTimeout(300_000)
    const failed = [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' }]
    ghPrs([openPr(2), { ...openPr(1234567), statusCheckRollup: failed }])
    const many = [
      file('docs/plan.md'),
      card('T101'),
      card('T102'),
      url(pageUrl),
      card('BUG-7'),
      file('src/app.ts'),
      pr('2'),
      pr('1234567')
    ]
    await showBoard([box('n-list', 0, 0, 132, 80, 'Many', many)])
    expect(await chips('n-list').count()).toBeLessThan(3)

    await test.step('a link behind "+n" shows its state in the popover', async () => {
      await pressOn(more('n-list'))
      await expect(rows()).toHaveCount(many.length)
      await expect(rowState(1)).toHaveText('Backlog')
      await expect(rowState(2)).toHaveText('Ready')
      await expect(rowState(4)).toHaveText('Review')
      await expect(rowState(6)).toHaveText('Open', { timeout: 150_000 })
      await expect(rows().nth(6).getByTestId('canvas-link-dot')).toHaveAttribute(
        'data-state',
        'open'
      )
      for (const plain of [0, 3, 5]) await expect(rowState(plain)).toHaveCount(0)
      // A short reference says which one the row is: long words never cut it.
      await expect(rowState(7)).toHaveText('Open, checks failing')
      for (const stated of [1, 2, 4, 6, 7]) {
        const cut = await rows()
          .nth(stated)
          .getByTestId('canvas-link-name')
          .evaluate((el) => el.scrollWidth - el.clientWidth)
        expect(cut, `row ${stated}`).toBeLessThanOrEqual(0)
      }
      await capture('list')
      await page.keyboard.press('Escape')
    })

    await test.step('with the read paused, what was read stays', async () => {
      const asked = ghReads()
      ghFails(true)
      // The next read fails with GitHub's secondary limit, which pauses the reads.
      await expect.poll(() => ghReads(), { timeout: 150_000 }).toBeGreaterThan(asked)
      await page.waitForTimeout(2000)
      await reload()
      await pressOn(more('n-list'))
      await expect(rowState(6)).toHaveText('Open')
      await page.keyboard.press('Escape')
      ghFails(false)
    })
  })

  test('a card written a moment before opens', async () => {
    test.setTimeout(120_000)
    await showBoard([box('n-late', 0, 0, 280, 80, 'Late', [card('T102'), card('T304')])])
    // The board of the project is open once, so that its list is loaded.
    await pressOn(chips('n-late').nth(0))
    const first = page.getByRole('dialog', { name: 'Add the search box' })
    await expect(first).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(first).toHaveCount(0)
    await backToBoard()

    cardFile('roadmap', 'just-now', 'T304', 'Written just now', 'backlog')
    await pressOn(chips('n-late').nth(1))
    await expect(page.getByRole('dialog', { name: 'Written just now' })).toBeVisible()
    await expect(page.getByText('T304 is not on the board any more.')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await backToBoard()
  })

  // Last in the file: it swaps the cards folder, and the roadmap board's own watcher, which is not
  // this slice's, does not follow a folder that is removed and made again.
  test('follows the cards through a checkout', async () => {
    test.setTimeout(240_000)
    // Only tracked cards in the folder, so that a checkout removes it and makes it again.
    const roadmap = join(folder, '.harnu', 'memory', 'roadmap')
    const kept = `${roadmap}-kept`
    renameSync(roadmap, kept)
    const git = (...args: string[]): void => {
      const who = ['-c', 'user.name=t', '-c', 'user.email=t@example.test']
      execFileSync('git', ['-C', folder, ...who, ...args], { stdio: 'ignore' })
    }
    const branch = (name: string, slug: string, column: string): void => {
      git('checkout', '-q', '-b', name)
      cardFile('roadmap', slug, 'T320', 'Switched', column)
      git('add', '-f', roadmap)
      git('commit', '-q', '-m', name)
      git('checkout', '-q', '-')
    }
    try {
      git('commit', '-q', '--allow-empty', '-m', 'seed')
      branch('cards-one', 'moving', 'ready')
      branch('cards-two', 'moved', 'review')
      git('checkout', '-q', 'cards-one')
      await showBoard([box('n-switch', 0, 0, 280, 80, 'Switch', [card('T320')])])
      await expectStates('n-switch', ['ready'])

      for (let i = 1; i <= 10; i++) {
        await test.step(`checkout ${i}`, async () => {
          git('checkout', '-q', 'cards-two')
          await expectStates('n-switch', ['review'])
          cardFile('roadmap', 'moved', 'T320', 'Switched', 'done')
          await expectStates('n-switch', ['done'])
          git('checkout', '-q', '-f', 'cards-one')
          await expectStates('n-switch', ['ready'])
        })
      }
      await expectUntouched()
    } finally {
      rmSync(roadmap, { recursive: true, force: true })
      renameSync(kept, roadmap)
    }
  })
})

// ── What opens ────────────────────────────────────────────────────────────────

/** The link did what its kind does; then the board is back, with nothing open over it. */
async function expectOpened(l: Link): Promise<void> {
  if (l.kind === 'card') {
    const detail = page.getByRole('dialog', {
      name: { T101: 'Rate limit the API', T102: 'Add the search box' }[l.ref] ?? /Search loses/
    })
    await expect(detail).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(detail).toHaveCount(0)
  } else if (l.kind === 'pr') {
    await expect
      .poll(async () => (await asked()).external)
      .toEqual([`https://github.com/${REPO}/pull/${l.ref}`])
  } else if (l.kind === 'url') {
    await expect(tabsOf('browser')).toHaveCount(1)
    await closeTab(tabsOf('browser'))
  } else if (l.ref.endsWith('.harnucanvas.json')) {
    await expect(tabsOf('canvas')).toHaveCount(2)
    await closeTab(tabsOf('canvas').nth(1))
  } else {
    await expect(tabsOf('file')).toHaveCount(1)
    await closeTab(tabsOf('file'))
  }
  await backToBoard()
  if ((await popover().count()) > 0) await page.keyboard.press('Escape')
}

const tabsOf = (kind: string): Locator => page.locator(`[data-tab][data-tab-kind="${kind}"]`)

async function closeTab(tab: Locator): Promise<void> {
  await tab.hover()
  await tab.getByRole('button', { name: /^Close/ }).click()
}

async function backToBoard(): Promise<void> {
  await tabsOf('canvas').first().click()
  await expect(pane()).toBeVisible()
  await settled()
}

/** `Tab` until this has the focus. */
async function tabTo(target: Locator): Promise<void> {
  for (let i = 0; i < 80; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  await expect(target).toBeFocused()
}

async function dismissToasts(): Promise<void> {
  const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true })
  await expect(async () => {
    while ((await dismiss.count()) > 0) await dismiss.first().click({ timeout: 2000 })
  }).toPass()
}

// ── The main process ──────────────────────────────────────────────────────────

/** Stand in for the system browser, and count what the window asks the main process to read. */
async function watchTheMainProcess(): Promise<void> {
  await app.evaluate(({ ipcMain, shell }) => {
    const seen = { links: 0, reads: 0, external: [] as string[] }
    ;(globalThis as unknown as { seen: typeof seen }).seen = seen
    shell.openExternal = async (to: string) => {
      seen.external.push(to)
    }
    type Handler = (...args: unknown[]) => unknown
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers
    for (const [channel, count] of [
      ['canvas:links', 'links'],
      ['markdown:read', 'reads']
    ] as const) {
      const real = handlers.get(channel)
      if (!real) continue
      handlers.set(channel, (...args) => {
        seen[count] += 1
        return real(...args)
      })
    }
  })
}

const asked = (): Promise<{ links: number; reads: number; external: string[] }> =>
  app.evaluate(() => (globalThis as unknown as { seen: never }).seen)

async function forget(): Promise<void> {
  await app.evaluate(() => {
    const { seen } = globalThis as unknown as {
      seen: { links: number; reads: number; external: string[] }
    }
    seen.links = 0
    seen.reads = 0
    seen.external.length = 0
  })
}

// ── The board and the pane ────────────────────────────────────────────────────

const pane = (): Locator => page.getByTestId('diagram-pane').first()
const popover = (): Locator => page.getByTestId('canvas-links-popover')
const field = (): Locator => popover().getByTestId('canvas-links-field')
const results = (): Locator => popover().getByTestId('canvas-link-result')
const rows = (): Locator => popover().getByTestId('canvas-link-row')
const linksButton = (): Locator => pane().getByTestId('canvas-content-links')
const undoButton = (): Locator => pane().getByTestId('diagram-undo')

const cell = (id: string): Locator => pane().locator(`g.x6-node[data-cell-id="${id}"]`)
/** The chips that show, without the "+n". */
const chips = (id: string): Locator => cell(id).locator('[data-canvas-link-chip]:visible')
const more = (id: string): Locator => cell(id).locator('[data-canvas-link-more]:visible')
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

/** Every chip and the "+n" lie inside the box, 10 from its right edge, and none over another. */
async function expectWhole(id: string): Promise<void> {
  const body = await nodeBox(id)
  const scale = await viewScale()
  const drawnChips = await cell(id)
    .locator('[data-canvas-link-chip]:visible, [data-canvas-link-more]:visible')
    .all()
  expect(drawnChips.length).toBeGreaterThan(0)
  let right = body.x
  for (const chip of drawnChips) {
    const at = await boxOf(chip)
    expect(at.x, 'no chip lies over the one before it').toBeGreaterThanOrEqual(right - 0.5)
    expect(at.y).toBeGreaterThanOrEqual(body.y + body.height - 24 * scale)
    expect(at.y + at.height).toBeLessThanOrEqual(body.y + body.height)
    right = at.x + at.width
    // The name, too, is inside its chip.
    const name = await boxOf(chip.locator('text'))
    expect(name.x).toBeGreaterThanOrEqual(at.x)
    expect(name.x + name.width).toBeLessThanOrEqual(at.x + at.width + 0.5)
    // Every name, "+n" too, sits in the middle of its chip.
    const off = Math.abs(name.y + name.height / 2 - (at.y + at.height / 2))
    expect(off, 'the name is centred in its chip').toBeLessThanOrEqual(1.5 * scale)
  }
  expect(right).toBeLessThanOrEqual(body.x + body.width - 10 * scale + 1)
}

/** Where two pictures differ, and where the first has anything but its ground. */
async function difference(
  before: string,
  after: string
): Promise<{
  ink: { left: number; top: number; right: number; bottom: number }
  changed: { left: number; top: number; right: number; bottom: number } | null
}> {
  return page.evaluate(
    async ([a, b]) => {
      const read = async (data: string): Promise<ImageData> => {
        const img = new Image()
        img.src = `data:image/png;base64,${data}`
        await img.decode()
        const canvas = document.createElement('canvas')
        canvas.width = img.width
        canvas.height = img.height
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(img, 0, 0)
        return ctx.getImageData(0, 0, img.width, img.height)
      }
      const [x, y] = [await read(a), await read(b)]
      if (x.width !== y.width || x.height !== y.height)
        throw new Error('the pictures differ in size')
      const bounds = (hit: (at: number) => boolean) => {
        let found: { left: number; top: number; right: number; bottom: number } | null = null
        for (let row = 0; row < x.height; row++) {
          for (let col = 0; col < x.width; col++) {
            if (!hit((row * x.width + col) * 4)) continue
            found ??= { left: col, top: row, right: col, bottom: row }
            found.left = Math.min(found.left, col)
            found.right = Math.max(found.right, col)
            found.bottom = row
          }
        }
        return found
      }
      const apart = (d: Uint8ClampedArray, i: number, e: Uint8ClampedArray, j: number): boolean =>
        [0, 1, 2, 3].some((c) => Math.abs(d[i + c] - e[j + c]) > 12)
      return {
        ink: bounds((i) => apart(x.data, i, x.data, 0))!,
        changed: bounds((i) => apart(x.data, i, y.data, i))
      }
    },
    [before, after]
  )
}

async function picture(): Promise<string> {
  const res = await mcp.send('view_canvas', { folder, path: basenameOfBoard() })
  expect(res.isError, res.text).toBe(false)
  const image = res.content.find((c) => c.type === 'image')
  expect(image?.data, 'the picture').toBeTruthy()
  return image!.data!
}

async function exportWith(item: string, done: string, to: string): Promise<Buffer> {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({
      canceled: false,
      filePath
    })) as typeof dialog.showSaveDialog
  }, to)
  await pane().getByTestId('diagram-export').click()
  await page
    .getByRole('menu', { name: 'Export board' })
    .getByRole('menuitem', { name: item })
    .click()
  await expect(page.getByText(done, { exact: true }).first()).toBeAttached()
  const bytes = readFileSync(to)
  await dismissToasts()
  return bytes
}

const exportSvg = async (to: string): Promise<string> =>
  (await exportWith('Save animated SVG…', 'SVG saved', to)).toString('utf8')
const exportPng = async (to: string): Promise<string> =>
  (await exportWith('Save PNG…', 'PNG saved', to)).toString('base64')

/** The links of `n-a` as the board shows them: the chips, and what "+n" counts. One read, so that
 *  a redraw cannot come between the two. */
const linksOnScreen = (): Promise<number> =>
  cell('n-a').evaluate((el) => {
    const drawn = (selector: string): Element[] =>
      [...el.querySelectorAll(selector)].filter((found) => found.getBoundingClientRect().width > 0)
    const hidden = drawn('[data-canvas-link-more]')[0]?.textContent ?? ''
    return drawn('[data-canvas-link-chip]').length + Number(hidden.replace('+', ''))
  })

async function undo(): Promise<void> {
  await undoButton().click()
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

async function expectUntouched(): Promise<void> {
  await expect(pane().getByTestId('diagram-dirty-dot')).toHaveCount(0)
  await expect(undoButton()).toBeDisabled()
}

const basenameOfBoard = (): string => boardPath.slice(folder.length + 1)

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

async function showBoard(
  nodes: readonly Record<string, unknown>[],
  edges: readonly Record<string, unknown>[] = []
): Promise<void> {
  await focusPane()
  await page.keyboard.press('Escape')
  await page.keyboard.press('v')
  await save()
  writeFileSync(
    boardPath,
    JSON.stringify({ capycanvas: 1, meta: { title: 'links' }, nodes, edges }, null, 2)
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

async function viewScale(): Promise<number> {
  return pane()
    .locator('.x6-graph-svg-viewport')
    .evaluate((el) => (el as SVGGraphicsElement).getCTM()!.a)
}

// ── The stand-in for GitHub ───────────────────────────────────────────────────

const openPr = (number: number): Record<string, unknown> => ({
  number,
  title: `Made up ${number}`,
  state: 'OPEN',
  isDraft: false,
  headRefName: `card/${number}`,
  baseRefName: 'main',
  statusCheckRollup: []
})

function seedGh(): string {
  const dir = mkdtempSync(join(realTmpdir(), 'harnu-ci-links-gh-'))
  const reset = Math.floor(Date.now() / 1000) + 3600
  const limit = { limit: 5000, remaining: 4999, used: 1, reset }
  writeFileSync(
    join(dir, 'rate.json'),
    JSON.stringify({ resources: { core: limit, graphql: limit } })
  )
  writeFileSync(join(dir, 'open.json'), '[]')
  writeFileSync(join(dir, 'all.json'), '[]')
  writeFileSync(
    join(dir, 'gh'),
    [
      '#!/bin/sh',
      `d='${dir}'`,
      'echo "$*" >> "$d/calls.log"',
      'case "$*" in',
      '  "api rate_limit"*) cat "$d/rate.json" ;;',
      '  "pr list"*)',
      '    if [ -f "$d/fail" ]; then echo "You have exceeded a secondary rate limit." >&2; exit 1; fi',
      '    case "$*" in *"--state open"*) cat "$d/open.json" ;; *) cat "$d/all.json" ;; esac ;;',
      "  *) echo '[]' ;;",
      'esac',
      ''
    ].join('\n'),
    { mode: 0o755 }
  )
  return dir
}

function ghPrs(prs: Record<string, unknown>[]): void {
  ghFails(false)
  writeFileSync(join(ghDir, 'open.json'), JSON.stringify(prs.filter((p) => p.state === 'OPEN')))
  writeFileSync(join(ghDir, 'all.json'), JSON.stringify(prs))
}

function ghFails(fails: boolean): void {
  if (fails) writeFileSync(join(ghDir, 'fail'), '')
  else rmSync(join(ghDir, 'fail'), { force: true })
}

/** How many shared reads were asked of it. */
const ghReads = (): number =>
  readFileSync(join(ghDir, 'calls.log'), 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('pr list --state open')).length

const dots = (id: string): Locator => cell(id).locator('[data-canvas-link-dot]')
const rowState = (i: number): Locator => rows().nth(i).getByTestId('canvas-link-state')

/** A chip's mark as it is drawn: what it is, its colour, and where it stands on screen. */
const markOf = (
  mark: Locator
): Promise<{ shape: string; color: string; x: number; y: number; size: number }> =>
  mark.evaluate((el) => {
    const seen = [el, ...el.querySelectorAll('circle, path')].filter(
      (part): part is SVGGraphicsElement =>
        (part.localName === 'circle' || part.localName === 'path') &&
        getComputedStyle(part).display !== 'none'
    )
    const top = seen[seen.length - 1]
    const cross = top.localName === 'path'
    const style = getComputedStyle(top)
    const at = top.getBoundingClientRect()
    const scale = (top as SVGGraphicsElement).getScreenCTM()!.a
    // A dot's colour is its fill inside a ring of the box's; a cross is a stroke.
    const line = parseFloat(style.strokeWidth) * scale
    // An empty dot is a ring: its line is part of its 6px, not a border of the box's fill.
    const ring = top.getAttribute('r') === '2.5'
    return {
      shape: cross ? 'cross' : 'dot',
      color: cross ? style.stroke : style.fill,
      x: at.x + at.width / 2,
      y: at.y + at.height / 2,
      size: cross || ring ? at.width + line : at.width - line
    }
  })

/** A theme's colour, as a computed style writes it. */
const themeColor = (name: string): Promise<string> =>
  page.evaluate((token) => {
    const probe = document.body.appendChild(document.createElement('div'))
    probe.style.color = `var(${token})`
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  }, name)

async function expectStates(id: string, states: string[]): Promise<void> {
  // A pull request's state may wait for the next shared read, about a minute after the last.
  await expect
    .poll(() => dots(id).evaluateAll((els) => els.map((el) => el.getAttribute('data-state'))), {
      timeout: 90_000
    })
    .toEqual(states)
}

const arrowPaths = (): Promise<string[]> =>
  pane()
    .locator('g.x6-edge path')
    .evaluateAll((paths) => paths.map((p) => p.getAttribute('d') ?? ''))

/** An exported SVG without the ids that each export makes anew. */
const plainSvg = (svg: string): string =>
  svg.replace(/\b(id|href|xlink:href)="[^"]*"/g, '').replace(/url\(#[^)]*\)/g, '')

// ── The project ───────────────────────────────────────────────────────────────

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

function cardFile(dir: string, slug: string, id: string, title: string, status: string): void {
  put(
    join(folder, '.harnu', 'memory', dir, `${slug}.md`),
    `---\nid: ${id}\ntitle: ${title}\nstatus: ${status}\nkind: feature\n---\nBody of ${id}.\n`
  )
}

/** A made-up project: a git checkout with a GitHub remote, cards, files and three bad links. */
function seedProject(): void {
  const git = (...args: string[]): void => {
    execFileSync('git', ['-C', folder, ...args], { stdio: 'ignore' })
  }
  git('init', '-q')
  git('remote', 'add', 'origin', `https://github.com/${REPO}.git`)
  cardFile('roadmap', 'rate-limit', 'T101', 'Rate limit the API', 'backlog')
  cardFile('roadmap', 'search-box', 'T102', 'Add the search box', 'ready')
  cardFile('roadmap', 'search-letter', 'BUG-7', 'Search loses the last letter', 'review')
  cardFile('roadmap-archive', 'old-login', 'T55', 'Old login page', 'done')
  put(join(folder, 'docs', 'plan.md'), '# Release plan\n\nShip on Friday.\n')
  put(
    join(folder, 'docs', 'flow.harnucanvas.json'),
    JSON.stringify({ capycanvas: 1, meta: { title: 'flow' }, nodes: [], edges: [] })
  )
  put(join(folder, 'src', 'app.ts'), 'export const app = 1\n')
  put(join(folder, '.harnu', 'out', 'draft.md'), '# Draft\n')
  put(join(outside, 'secret.md'), '# Secret\n')
  put(join(outside, 'escape.md'), '# Escape\n')
  symlinkSync(join(outside, 'secret.md'), join(folder, 'docs', 'away.md'))
  symlinkSync(outside, join(folder, 'docs', 'away-dir'))
  symlinkSync(join(folder, '.git', 'config'), join(folder, 'docs', 'gitlink.md'))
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
}
