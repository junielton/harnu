/**
 * Automations P4 S-8 delta 2 (AC-19, M-163): a classic scrollbar does not narrow the Automations
 * layout. Linux, Windows, and a Mac with a mouse draw 15 px scrollbars that take room from the
 * scroller; the overlay scrollbars of a Mac without a mouse take none. The takeover's scrolling
 * body keeps the content width of the mockup either way (design.md, Automations "Takeover").
 *
 * The app is launched WITHOUT the checker's overlay pin, and on macOS with classic scrollbars
 * forced for this process only (`-AppleShowScrollBars Always`, Cocoa's argument domain; the
 * operator's setting is never written). The test first proves the body really draws a classic
 * scrollbar, so it can never pass on an overlay one.
 *
 * Needs `npm run build` (or `build:unpack`) first, like every spec in this directory.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { rmSync } from 'node:fs'
import { launchApp } from './fixtures/launch-app'
import { mkRealTmp } from '../../helpers/tmp'
// @ts-expect-error -- a plain .mjs module shared with scripts/design/verify-automations.mjs
import { writeStore } from './fixtures/automations/store.mjs'

const FRAME = '[data-dsqa="automations-takeover"]'
const BODY = `${FRAME} [data-dsqa-part="body"]`
const CLASSIC = process.platform === 'darwin' ? ['-AppleShowScrollBars', 'Always'] : []

let app: ElectronApplication
let page: Page
let userData: string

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

/** The body's scrollbar width and the width of what `selector` names inside it. */
function measure(selector: string): Promise<{ bar: number; overflows: boolean; width: number }> {
  return page.evaluate(
    ([bodySel, sel]) => {
      const body = document.querySelector(bodySel) as HTMLElement
      const el = body.querySelector(sel) as HTMLElement
      return {
        bar: body.offsetWidth - body.clientWidth,
        overflows: body.scrollHeight > body.clientHeight,
        width: el.getBoundingClientRect().width
      }
    },
    [BODY, selector]
  )
}

test.describe('a classic scrollbar does not narrow the Automations layout', () => {
  test.beforeAll(async () => {
    userData = mkRealTmp('harnu-e2e-automations-scrollbar-')
    writeStore('quiet', userData)
    app = await launchApp({ userData, args: CLASSIC })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    // A fresh userData shows the one-time Harnu mod notice; it stamps itself shown on mount.
    await page.waitForTimeout(800)
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await page.locator('[data-dsqa="automations-footer-pill"]').click()
    await expect(page.locator(FRAME)).toBeVisible()
    // PR review's page: its run list is long enough that the body always scrolls.
    await page
      .locator(`${FRAME} [data-dsqa-part="automation-row"][data-automation-id="pr-review"]`)
      .first()
      .click()
    await expect(page.locator(`${FRAME} [data-dsqa-part="side-column"]`)).toBeVisible()
  })

  test.afterAll(async () => {
    await app?.close()
    rmSync(userData, { recursive: true, force: true })
  })

  test('the side column of an automation is 844 at 880 (M-163)', async () => {
    await sizeFrame(880)
    const m = await measure('[data-dsqa-part="side-column"]')
    expect(m.overflows, 'the fixture must make the body scroll').toBe(true)
    expect(
      m.bar,
      'the body must draw a classic scrollbar, or this test proves nothing'
    ).toBeGreaterThan(0)
    expect(
      Math.abs(m.width - 844),
      `side column ${m.width}px with a ${m.bar}px scrollbar`
    ).toBeLessThanOrEqual(1)
  })

  test('the two columns of an automation keep their widths at 1232', async () => {
    await sizeFrame(1232)
    const m = await measure('[data-dsqa-part="columns"]')
    expect(m.bar).toBeGreaterThan(0)
    expect(Math.abs(m.width - 1196), `columns ${m.width}px`).toBeLessThanOrEqual(1)
    const side = await measure('[data-dsqa-part="side-column"]')
    expect(Math.abs(side.width - 340)).toBeLessThanOrEqual(1)
  })

  test('the body never scrolls sideways, on the detail or the main screen', async () => {
    const sideways = (): Promise<{ bar: number; extra: number }> =>
      page.evaluate((bodySel) => {
        const body = document.querySelector(bodySel) as HTMLElement
        return {
          bar: body.offsetWidth - body.clientWidth,
          extra: body.scrollWidth - body.clientWidth
        }
      }, BODY)
    for (const width of [1232, 880, 640]) {
      await sizeFrame(width)
      const m = await sideways()
      expect(m.bar, `detail @${width}: a classic scrollbar`).toBeGreaterThan(0)
      expect(m.extra, `detail @${width} scrolls sideways by ${m.extra}px`).toBeLessThanOrEqual(0)
    }
    await page.locator('[data-action="back"]').first().click()
    await expect(page.locator(`${FRAME} [data-dsqa-part="automation-row"]`).first()).toBeVisible()
    for (const width of [1232, 880, 640]) {
      await sizeFrame(width)
      const m = await sideways()
      expect(m.extra, `main @${width} scrolls sideways by ${m.extra}px`).toBeLessThanOrEqual(0)
    }
  })
})
