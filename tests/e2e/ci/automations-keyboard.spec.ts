/**
 * Automations P4 S-8, AC-20: in the built app with a fixture store, the whole screen works with
 * the keyboard only as in PRD §7.17 (design.md "Keyboard and accessibility"), and no element's
 * box changes when the pointer enters a card, row or button.
 *
 * The store is the `quiet` fixture (`fixtures/automations/store.mjs`): eleven automations in
 * nine projects, none of which runs while the test is open. Only the takeover is opened with the
 * pointer (its footer pill); everything after that is keys, and focus is read from the document.
 *
 * Needs `npm run build` (or `build:unpack`) first, like every spec in this directory.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp } from './fixtures/launch-app'
// @ts-expect-error -- a plain .mjs module shared with scripts/design/verify-automations.mjs
import { writeStore } from './fixtures/automations/store.mjs'

const FRAME = '[data-dsqa="automations-takeover"]'
const ROW = `${FRAME} [data-dsqa-part="automation-row"]`

let app: ElectronApplication
let page: Page
let userData: string

/** What has the focus: its `data-dsqa-part`, its automation id and its place among the rows. */
function focused(): Promise<{ part: string | null; id: string | null; row: number; tag: string }> {
  return page.evaluate((rowSel) => {
    const el = document.activeElement as HTMLElement | null
    return {
      part: el?.getAttribute('data-dsqa-part') ?? null,
      id: el?.getAttribute('data-automation-id') ?? null,
      row: el ? [...document.querySelectorAll(rowSel)].indexOf(el) : -1,
      tag: el?.tagName.toLowerCase() ?? 'none'
    }
  }, ROW)
}

/** Press Tab until a row of the list has the focus (at most `max` stops). */
async function tabToFirstRow(max = 40): Promise<number> {
  // A fixed start: blur() keeps Chromium's sequential focus starting point where the last test
  // left it, so start from the search in the header, the screen's first stop after `/`.
  await page.keyboard.press('/')
  for (let i = 1; i <= max; i++) {
    await page.keyboard.press('Tab')
    if ((await focused()).row >= 0) return i
  }
  throw new Error(`no automation row took the focus in ${max} Tab stops`)
}

async function openTakeover(): Promise<void> {
  await page.locator('[data-dsqa="automations-footer-pill"]').click()
  await expect(page.locator(FRAME)).toBeVisible()
  await expect(page.locator(ROW).first()).toBeVisible()
  // Start from the document, as a keyboard user who just arrived.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
}

test.describe('keyboard and hover', () => {
  test.beforeAll(async () => {
    userData = mkdtempSync(join(tmpdir(), 'harnu-e2e-automations-keyboard-'))
    writeStore('quiet', userData)
    app = await launchApp({ userData })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1480, 900)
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

  test.beforeEach(async () => {
    if (!(await page.locator(FRAME).isVisible())) await openTakeover()
    // Every test starts as a keyboard user who just arrived: nothing focused, list at the top.
    await page.evaluate((frame) => {
      ;(document.activeElement as HTMLElement | null)?.blur()
      const body = document.querySelector(`${frame} [data-dsqa-part="body"]`)
      if (body) body.scrollTop = 0
    }, FRAME)
  })

  test('/ focuses the search, Esc clears it, then Esc closes the takeover', async () => {
    await page.keyboard.press('/')
    const find = page.locator(`[data-dsqa-part="find"] input`)
    await expect(find).toBeFocused()
    await page.keyboard.type('dependency')
    await expect(page.locator(ROW)).toHaveCount(2)
    await page.keyboard.press('Escape')
    await expect(find).toHaveValue('')
    await expect(page.locator(FRAME)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator(FRAME)).toHaveCount(0)
  })

  test('Tab reaches a row in one stop per row, ↑ and ↓ move between rows', async () => {
    await tabToFirstRow()
    const first = await focused()
    expect(first.row).toBe(0)
    await page.keyboard.press('ArrowDown')
    expect((await focused()).row).toBe(1)
    await page.keyboard.press('ArrowDown')
    expect((await focused()).row).toBe(2)
    await page.keyboard.press('ArrowUp')
    expect((await focused()).row).toBe(1)
    // Tab leaves the row for the next stop: a row is one stop, its insides are not stops.
    await page.keyboard.press('Tab')
    const next = await focused()
    expect(next.row === 2 || next.part === 'project-header').toBe(true)
  })

  test('Enter opens a row, Esc goes back with the focus on that row', async () => {
    await tabToFirstRow()
    await page.keyboard.press('ArrowDown')
    const opener = await focused()
    expect(opener.row).toBe(1)
    await page.keyboard.press('Enter')
    await expect(page.locator(`${FRAME} [data-dsqa-part="automation-detail"]`)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator(`${FRAME} [data-dsqa-part="automation-detail"]`)).toHaveCount(0)
    await expect(page.locator(FRAME)).toBeVisible()
    expect((await focused()).row).toBe(1)
  })

  test('← and → move between the two options of By project / By subject, Enter chooses', async () => {
    const options = page.locator(`${FRAME} [data-dsqa-part="group-toggle"] button`)
    await expect(options).toHaveCount(2)
    await options.first().focus()
    await page.keyboard.press('ArrowRight')
    await expect(options.nth(1)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(options.nth(1)).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('ArrowLeft')
    await expect(options.first()).toBeFocused()
    await page.keyboard.press('Space')
    await expect(options.first()).toHaveAttribute('aria-pressed', 'true')
  })

  test('the focus ring is 2 px --color-accent at offset 2', async () => {
    await tabToFirstRow()
    // The row's colour transition carries outline-color too; read the ring once it settles.
    await page.waitForTimeout(250)
    const ring = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement
      const st = getComputedStyle(el)
      const probe = document.createElement('i')
      probe.style.color = 'var(--color-accent)'
      document.body.appendChild(probe)
      const accent = getComputedStyle(probe).color
      probe.remove()
      return {
        width: st.outlineWidth,
        offset: st.outlineOffset,
        style: st.outlineStyle,
        color: st.outlineColor,
        accent
      }
    })
    expect(ring.style).toBe('solid')
    expect(ring.width).toBe('2px')
    expect(ring.offset).toBe('2px')
    expect(ring.color).toBe(ring.accent)
  })

  test('hover changes no box: cards, rows and buttons', async () => {
    await page.mouse.move(0, 0)
    const targets = page.locator(
      `${FRAME} [data-dsqa-part="automation-row"], ${FRAME} [data-dsqa-part="project-header"], ${FRAME} button`
    )
    const n = await targets.count()
    expect(n, 'the main screen must have cards, rows and buttons to hover').toBeGreaterThan(10)

    const boxes = (): Promise<string[]> =>
      page.evaluate((frame) => {
        const root = document.querySelector(frame)!.parentElement!
        return [...root.querySelectorAll<HTMLElement>('*')].map((el) => {
          const r = el.getBoundingClientRect()
          return `${r.x.toFixed(1)},${r.y.toFixed(1)},${r.width.toFixed(1)},${r.height.toFixed(1)}`
        })
      }, FRAME)

    const before = await boxes()
    const moved: string[] = []
    // Only targets wholly on screen: hovering one below the fold would scroll, which moves
    // every box for a reason that is not the hover.
    const onScreen: boolean[] = await targets.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect()
        if (!r.width || !r.height) return false
        let clip = { top: 0, bottom: innerHeight, left: 0, right: innerWidth }
        for (let p = el.parentElement; p; p = p.parentElement) {
          const o = getComputedStyle(p).overflowY
          if (o === 'auto' || o === 'scroll' || o === 'hidden') {
            const pr = p.getBoundingClientRect()
            clip = {
              top: Math.max(clip.top, pr.top),
              bottom: Math.min(clip.bottom, pr.bottom),
              left: Math.max(clip.left, pr.left),
              right: Math.min(clip.right, pr.right)
            }
          }
        }
        return (
          r.top >= clip.top &&
          r.bottom <= clip.bottom &&
          r.left >= clip.left &&
          r.right <= clip.right
        )
      })
    )
    expect(onScreen.filter(Boolean).length, 'enough targets on screen to hover').toBeGreaterThan(10)
    for (let i = 0; i < n; i++) {
      if (!onScreen[i]) continue
      const target = targets.nth(i)
      await target.hover()
      // Past the hover transition (--dur, 140 ms).
      await page.waitForTimeout(180)
      const during = await boxes()
      if (during.length !== before.length) {
        moved.push(`#${i}: ${during.length - before.length} elements appeared on hover`)
      } else {
        const changed = during.filter((b, k) => b !== before[k]).length
        if (changed) moved.push(`#${i}: ${changed} boxes changed on hover`)
      }
      await page.mouse.move(0, 0)
      await page.waitForTimeout(180)
    }
    expect(moved, moved.join('\n')).toEqual([])
  })
})
