import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { rmSync } from 'node:fs'
import { PNG } from 'pngjs'
import { launchApp } from './fixtures/launch-app'
import { DAY, HEAD, PANEL, seedYourMoveWorld, type World } from './fixtures/your-move-world'

/**
 * Return here by session, the open session's hairlines (design.md §6 "RETURN HERE in Your move
 * mode Live": "--border hairlines above and below painted"; delta 2, part 1 on PR #423). The
 * pixel row just above and just below an open session must be `--color-border` in the BUILT app,
 * in default dark and Light, at 100% zoom: the first session at scroll 0, a middle one at scroll
 * 0, the same one scrolled so the previous session's sticky name line is pushed against it, and
 * scrolled so it is the last session in view.
 *
 *   xvfb-run -a npx playwright test --project=ci tests/e2e/ci/return-here-hairline.spec.ts
 *
 * Neutral vocabulary only.
 */

const sid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

let world: World
let app: ElectronApplication
let page: Page

test.beforeAll(async () => {
  world = seedYourMoveWorld(
    ['portal', 'example-web'],
    Array.from({ length: 20 }, (_, i) => ({
      id: sid(i + 1),
      folder: i % 2 ? 'example-web' : 'portal',
      title: `ProjectAlpha task ${i + 1}`,
      cards: [
        { age: (40 - i) * DAY, kind: 'check', ask: `Check the Acme import ${i + 1}` },
        { age: (39 - i) * DAY, kind: 'check', ask: `Check PROJ-231 part ${i + 1}` }
      ]
    }))
  )
  app = await launchApp({
    userData: world.home,
    env: { PATH: `${world.bin}:${process.env.PATH ?? ''}`, SHELL: '/bin/sh' }
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900)
  })
  await expect(page.locator(HEAD)).toBeVisible({ timeout: 20_000 })
})

test.afterAll(async () => {
  await app?.close()
  if (world) rmSync(world.root, { recursive: true, force: true })
})

/** The colour of one device pixel in the middle of the panel, as `#rrggbb`. */
async function pixel(x: number, y: number): Promise<string> {
  const png = PNG.sync.read(await page.screenshot({ clip: { x, y, width: 1, height: 1 } }))
  return '#' + [0, 1, 2].map((i) => png.data[i].toString(16).padStart(2, '0')).join('')
}

/** Scroll the panel so the open session's top (or bottom) sits `at` px from the scroller's edge. */
type Place = { label: string; n: number; scroll: 'none' | 'top' | 'bottom'; at?: number }
const PLACES: Place[] = [
  { label: 'first session, scroll 0', n: 1, scroll: 'none' },
  { label: 'middle session, scroll 0', n: 4, scroll: 'none' },
  { label: 'first in view, previous name line pushed', n: 6, scroll: 'top', at: 10 },
  { label: 'last in view, scrolled', n: 9, scroll: 'bottom', at: 6 }
]

for (const theme of ['default-dark', 'light']) {
  test(`open session hairlines are painted (${theme})`, async () => {
    await page.evaluate((t) => {
      localStorage.setItem('om2tab.sidebarWidth', '280')
      localStorage.setItem('om2tab.theme', t)
    }, theme)
    await page.reload()
    await expect(page.locator(HEAD)).toBeVisible({ timeout: 20_000 })
    expect(await page.evaluate(() => window.devicePixelRatio)).toBe(1)
    if ((await page.locator(HEAD).getAttribute('aria-expanded')) !== 'true') {
      await page.locator(HEAD).click()
    }
    const border = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--color-border').trim()
    )
    expect(border).toMatch(/^#[0-9a-f]{6}$/)

    const seen: string[] = []
    for (const p of PLACES) {
      const row = page.locator(`${PANEL} [data-ym-row][data-ym-key="${sid(p.n)}"]`)
      await page.locator(`${PANEL} [data-dock-body]`).evaluate((el) => (el.scrollTop = 0))
      await row.scrollIntoViewIfNeeded()
      await row.click()
      await expect(row).toHaveAttribute('aria-expanded', 'true')
      await page.locator(`${PANEL} [data-dock-body]`).evaluate(
        (el, [k, scroll, at]) => {
          const s = document.querySelector(`[data-ym-session="${k}"]`)!.getBoundingClientRect()
          const b = el.getBoundingClientRect()
          if (scroll === 'none') el.scrollTop = 0
          if (scroll === 'top') el.scrollTop += s.top - b.top - Number(at)
          if (scroll === 'bottom') el.scrollTop += s.bottom - b.bottom + Number(at)
        },
        [sid(p.n), p.scroll, p.at ?? 0] as const
      )
      // Nothing hovered or focused: the rows' own states are not under test here.
      await page.mouse.move(1300, 880)
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.waitForTimeout(150)
      const g = await page.evaluate(
        ([P, k]) => {
          const s = document.querySelector(`${P} [data-ym-session="${k}"]`)!
          const r = s.getBoundingClientRect()
          const b = document.querySelector(`${P} [data-dock-body]`)!.getBoundingClientRect()
          return {
            top: r.top,
            bottom: r.bottom,
            x: r.left + r.width / 2,
            scTop: b.top,
            scBottom: b.bottom
          }
        },
        [PANEL, sid(p.n)] as const
      )
      // The 1px line above lands on the device row just before the box's snapped top; the line
      // below on the row of its snapped bottom. Both rows must be inside the scroller.
      const above = Math.round(g.top) - 1
      const below = Math.round(g.bottom)
      expect(above, `${p.label}: line above in view`).toBeGreaterThanOrEqual(Math.ceil(g.scTop))
      expect(below, `${p.label}: line below in view`).toBeLessThan(Math.floor(g.scBottom))
      seen.push(`${p.label}: above ${await pixel(g.x, above)}, below ${await pixel(g.x, below)}`)
      // Close it again, so the next place starts from a panel with nothing open.
      await row.click()
      await expect(row).toHaveAttribute('aria-expanded', 'false')
    }
    expect(seen).toEqual(PLACES.map((p) => `${p.label}: above ${border}, below ${border}`))
  })
}
