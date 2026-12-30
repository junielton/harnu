/**
 * The Automations group cards are packed: each card, in list order, sits in the column that is
 * shortest so far, the leftmost on a tie, 12 px below the card above it (design.md §6
 * "Automations section"). Checked on the boxes the built app draws, in By project and By subject,
 * at 4, 2 and 1 columns, and after everything that moves a card.
 *
 * The expected places are worked out here from the card heights the app drew, not taken from the
 * app's own helper. The store is `quiet` plus five more upkeep automations in `harnu`, so both
 * groupings have cards of unequal height: without that, By subject packs like a plain grid.
 *
 * Needs `npm run build` (or `build:unpack`) first, like every spec in this directory.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp } from './fixtures/launch-app'
import { mkRealTmp } from '../../helpers/tmp'
// @ts-expect-error -- a plain .mjs module shared with scripts/design/verify-automations.mjs
import { writeStore } from './fixtures/automations/store.mjs'

const FRAME = '[data-dsqa="automations-takeover"]'
const CARD = `${FRAME} [data-dsqa-part="card"]`
const GAP = 12
const MIN_COLUMN = 400
/** Takeover widths that give 4, 2 and 1 columns. */
const WIDTHS = [
  { width: 1720, columns: 4 },
  { width: 1000, columns: 2 },
  { width: 640, columns: 1 }
]

let app: ElectronApplication
let page: Page
let userData: string

interface Box {
  label: string
  x: number
  y: number
  w: number
  h: number
}

function readGrid(): Promise<{ width: number; height: number; cards: Box[] }> {
  return page.evaluate((cardSel) => {
    const cards = [...document.querySelectorAll<HTMLElement>(cardSel)]
    const grid = cards[0]?.parentElement
    if (!grid) return { width: 0, height: 0, cards: [] }
    const g = grid.getBoundingClientRect()
    return {
      width: g.width,
      height: g.height,
      cards: cards.map((c) => {
        const r = c.getBoundingClientRect()
        return {
          label: c.getAttribute('aria-label') ?? '',
          x: r.x - g.x,
          y: r.y - g.y,
          w: r.width,
          h: r.height
        }
      })
    }
  }, CARD)
}

const columnsFor = (width: number): number =>
  Math.max(1, Math.floor((width + GAP) / (MIN_COLUMN + GAP)))

/** What is wrong with the grid as drawn: a card off its place, an overlap, a wrong grid height. */
async function faults(): Promise<string[]> {
  const grid = await readGrid()
  if (grid.cards.length === 0) return ['no cards']
  const columns = columnsFor(grid.width)
  const columnWidth = (grid.width - GAP * (columns - 1)) / columns
  const bottoms = Array<number>(columns).fill(0)
  const out: string[] = []
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= 0.5
  for (const card of grid.cards) {
    let column = 0
    for (let i = 1; i < columns; i++) if (bottoms[i] < bottoms[column]) column = i
    const x = column * (columnWidth + GAP)
    const y = bottoms[column]
    if (!near(card.x, x) || !near(card.y, y) || !near(card.w, columnWidth)) {
      out.push(
        `${card.label}: at ${card.x},${card.y} ${card.w} wide, expected ${x},${y} ${columnWidth}`
      )
    }
    bottoms[column] = y + card.h + GAP
  }
  for (const [i, a] of grid.cards.entries()) {
    for (const b of grid.cards.slice(i + 1)) {
      const overlaps =
        a.x < b.x + b.w - 0.5 &&
        b.x < a.x + a.w - 0.5 &&
        a.y < b.y + b.h - 0.5 &&
        b.y < a.y + a.h - 0.5
      if (overlaps) out.push(`${a.label} overlaps ${b.label}`)
    }
  }
  const height = Math.max(...bottoms) - GAP
  if (!near(grid.height, height)) out.push(`grid is ${grid.height} high, expected ${height}`)
  return out
}

async function expectPacked(when: string): Promise<void> {
  await expect.poll(faults, { message: when, timeout: 5000 }).toEqual([])
}

/** Resize the window until the takeover is exactly `width` wide (860 high, as the checker). */
async function sizeFrame(width: number): Promise<void> {
  for (let i = 0; i < 4; i++) {
    const [winW, frameW] = await Promise.all([
      page.evaluate(() => window.innerWidth),
      page.locator(FRAME).evaluate((el) => el.getBoundingClientRect().width)
    ])
    if (Math.abs(frameW - width) <= 0.5) return
    await app.evaluate(
      ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]?.setContentSize(w, 860),
      Math.round(winW + (width - frameW))
    )
    await page.waitForTimeout(150)
  }
  expect(await page.locator(FRAME).evaluate((el) => el.getBoundingClientRect().width)).toBe(width)
}

/** A failed test restarts the worker, so no test leans on an earlier one for the open screen. */
async function openScreen(): Promise<void> {
  if (!(await page.locator(FRAME).isVisible())) {
    await page.locator('[data-dsqa="automations-footer-pill"]').click()
  }
  await expect(page.locator(CARD).first()).toBeVisible()
}

const labels = async (): Promise<string[]> => (await readGrid()).cards.map((c) => c.label)

const groupBy = (grouping: 'project' | 'subject'): Promise<void> =>
  page.locator(`${FRAME} [data-group="${grouping}"]`).click()

/** `harnu` gets five more upkeep automations, so one card of each grouping is much taller. */
function addTallCards(): void {
  const file = join(userData, 'automations.json')
  const store = JSON.parse(readFileSync(file, 'utf8')) as {
    automations: Array<{ id: string; name: string }>
  }
  const base = store.automations.find((a) => a.id === 'changelog-check')!
  for (let i = 2; i <= 6; i++) {
    store.automations.push({ ...base, id: `${base.id}-${i}`, name: `${base.name} ${i}` })
  }
  writeFileSync(file, JSON.stringify(store))
}

test.describe('the Automations cards are packed', () => {
  test.beforeAll(async () => {
    userData = mkRealTmp('harnu-e2e-automations-packed-')
    writeStore('quiet', userData)
    addTallCards()
    app = await launchApp({ userData })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1480, 860)
    })
    // A fresh userData shows the one-time Harnu mod notice; it stamps itself shown on mount.
    await page.waitForTimeout(800)
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
  })

  test.afterAll(async () => {
    await app?.close()
    rmSync(userData, { recursive: true, force: true })
  })

  test('no frame shows the cards unpacked while the screen opens', async () => {
    // One sample after every frame, from before the click: offsets, so an entry transform
    // cannot distort them.
    await page.evaluate(
      ([cardSel, gap, min]) => {
        const seen = { frames: 0, unpacked: 0 }
        Object.assign(window, { __packedFrames: seen })
        const sample = (): void => {
          const cards = [...document.querySelectorAll<HTMLElement>(cardSel as string)]
          const grid = cards[0]?.parentElement
          if (grid && grid.clientWidth > 0) {
            const g = gap as number
            const columns = Math.max(1, Math.floor((grid.clientWidth + g) / ((min as number) + g)))
            const bottoms = Array<number>(columns).fill(0)
            let wrong = false
            for (const c of cards) {
              let column = 0
              for (let i = 1; i < columns; i++) if (bottoms[i] < bottoms[column]) column = i
              if (Math.abs(c.offsetTop - cards[0].offsetTop - bottoms[column]) > 1) wrong = true
              bottoms[column] += c.offsetHeight + g
            }
            seen.frames++
            if (wrong) seen.unpacked++
          }
          requestAnimationFrame(() => setTimeout(sample, 0))
        }
        requestAnimationFrame(() => setTimeout(sample, 0))
      },
      [CARD, GAP, MIN_COLUMN] as const
    )
    await page.locator('[data-dsqa="automations-footer-pill"]').click()
    await expect(page.locator(CARD).first()).toBeVisible()
    await page.waitForTimeout(500)
    const seen = await page.evaluate(
      () =>
        (window as unknown as { __packedFrames: { frames: number; unpacked: number } })
          .__packedFrames
    )
    expect(seen.frames, 'frames with cards on screen').toBeGreaterThan(5)
    expect(seen.unpacked, 'frames with the cards out of place').toBe(0)
  })

  for (const grouping of ['project', 'subject'] as const) {
    test(`By ${grouping} packs at 4, 2 and 1 columns, and after every resize`, async () => {
      await openScreen()
      await groupBy(grouping)
      // Down and back up: a card must also move back when the columns return.
      for (const { width, columns } of [...WIDTHS, ...[...WIDTHS].reverse().slice(1)]) {
        await sizeFrame(width)
        const grid = await readGrid()
        expect(columnsFor(grid.width), `columns at ${width}`).toBe(columns)
        await expectPacked(`By ${grouping} @${width}`)
      }
    })
  }

  test('the cards stay in list order in the document and under Tab', async () => {
    await openScreen()
    await groupBy('project')
    await sizeFrame(1720)
    const inOrder = [
      'api-gateway',
      'data-jobs',
      'example-web',
      'harnu',
      'infra',
      'mobile-app',
      'notes',
      'portal',
      'web-api'
    ]
    expect(await labels()).toEqual(inOrder)

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('/')
    const visited: string[] = []
    for (let i = 0; i < 80 && visited.length < inOrder.length; i++) {
      await page.keyboard.press('Tab')
      const header = await page.evaluate(() => {
        const el = document.activeElement
        if (el?.getAttribute('data-dsqa-part') !== 'project-header') return null
        return el.closest('[data-dsqa-part="card"]')?.getAttribute('aria-label') ?? null
      })
      if (header) visited.push(header)
    }
    expect(visited).toEqual(inOrder)

    await groupBy('subject')
    expect(await labels()).toEqual(['Pull requests', 'Upkeep', 'Alerts', 'Personal'])
  })

  test('the cards stay packed through a search and a grouping switch', async () => {
    await openScreen()
    await sizeFrame(1000)
    await groupBy('project')
    const find = page.locator('[data-dsqa-part="find"] input')
    await find.fill('review')
    await expect.poll(async () => (await labels()).length).toBeLessThan(9)
    await expectPacked('while searching')
    await find.fill('')
    await expect.poll(async () => (await labels()).length).toBe(9)
    await expectPacked('search cleared')
    await find.fill('nothing matches this')
    await expect(page.locator(CARD)).toHaveCount(0)
    await find.fill('')
    await expectPacked('back from no results')
    await groupBy('subject')
    await expectPacked('switched to By subject')
    await groupBy('project')
    await expectPacked('switched to By project')
  })

  test('the cards stay packed when one changes height by itself', async () => {
    await openScreen()
    await sizeFrame(1000)
    await groupBy('project')
    // No store change and no resize: only the card's own size says it moved.
    const grow = (height: number): Promise<void> =>
      page.evaluate(
        ([cardSel, h]) => {
          const card = document.querySelector<HTMLElement>(cardSel as string)!
          card.querySelector('[data-grown]')?.remove()
          if (!h) return
          const block = document.createElement('div')
          block.setAttribute('data-grown', '')
          block.style.height = `${h as number}px`
          card.append(block)
        },
        [CARD, height] as const
      )
    await grow(400)
    await expectPacked('a card grew')
    await grow(0)
    await expectPacked('a card shrank back')
  })

  test('packing again never moves the scroll, and Back returns to it', async () => {
    await openScreen()
    await sizeFrame(640)
    await groupBy('project')
    await expectPacked('before')
    const body = page.locator(`${FRAME} [data-dsqa-part="body"]`)
    const scrollTop = (): Promise<number> => body.evaluate((el) => el.scrollTop)
    await body.evaluate((el) => (el.scrollTop = el.scrollHeight))
    const bottom = await scrollTop()
    expect(bottom, 'the list must be long enough to scroll').toBeGreaterThan(0)

    // A renamed automation draws the list again, so the cards are packed again.
    await page.evaluate(async () => {
      const api = (window as unknown as { api: Record<string, (a: unknown) => Promise<unknown>> })
        .api
      const view = (await api.automationsGet('crash-triage')) as object
      await api.automationsSave({ ...view, name: 'Crash triage, renamed' })
    })
    await expect(page.locator(FRAME).getByText('Crash triage, renamed')).toBeVisible()
    await expectPacked('after a rename')
    expect(await scrollTop()).toBe(bottom)

    await page
      .locator(`${CARD}[aria-label="web-api"] [data-dsqa-part="automation-row"]`)
      .last()
      .click()
    await page.locator('[data-action="back"]').click()
    await expectPacked('back from a detail')
    expect(await scrollTop()).toBe(bottom)
  })

  test('the cards stay packed when one gains or loses a row', async () => {
    await openScreen()
    await sizeFrame(1000)
    await groupBy('project')
    const rowsOf = (label: string): Promise<number> =>
      page.locator(`${CARD}[aria-label="${label}"] [data-dsqa-part="automation-row"]`).count()
    await expectPacked('before')

    const before = await rowsOf('data-jobs')
    await page.evaluate(
      async (folder) => {
        const api = (window as unknown as { api: Record<string, (a: unknown) => Promise<unknown>> })
          .api
        const view = (await api.automationsGet('changelog-check')) as { folders: string[] }
        await api.automationsSave({ ...view, folders: [...view.folders, folder] })
      },
      join(userData, 'work', 'data-jobs')
    )
    await expect.poll(() => rowsOf('data-jobs')).toBe(before + 1)
    await expectPacked('a card gained a row')

    const tall = await rowsOf('harnu')
    await page.evaluate(async () => {
      const api = (window as unknown as { api: Record<string, (a: unknown) => Promise<unknown>> })
        .api
      await api.automationsDelete('changelog-check-6')
    })
    await expect.poll(() => rowsOf('harnu')).toBe(tall - 1)
    await expectPacked('a card lost a row')
  })
})
