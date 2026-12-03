import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { rmSync } from 'node:fs'
import { launchApp } from './fixtures/launch-app'
import {
  DAY,
  HEAD,
  HOUR,
  PANEL,
  seedYourMoveWorld,
  type SeedSession,
  type World
} from './fixtures/your-move-world'

/**
 * Return here by session, "Show N more" by keyboard (spec AC-16 and AC-17, delta 1 D on PR #423):
 * with 60 sessions the panel draws 50, and an open session draws 25 of its cards. Both "Show N
 * more" buttons are stops of the arrow walk, End reaches the last one, and Enter shows more and
 * puts the focus on the first new row, while the panel stays one tab stop. Keyboard only.
 *
 *   xvfb-run -a npx playwright test --project=ci tests/e2e/ci/return-here-more.spec.ts
 *
 * Neutral vocabulary only.
 */

const sid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const FOLDERS = ['api-gateway', 'example-web', 'portal', 'web-api']

let world: World
let app: ElectronApplication
let page: Page

test.beforeAll(async () => {
  // Session 1 waits longest and holds 30 cards; sessions 2 to 60 hold one each.
  const sessions: SeedSession[] = Array.from({ length: 60 }, (_, i) => ({
    id: sid(i + 1),
    folder: FOLDERS[i % FOLDERS.length],
    title: `ProjectAlpha task ${i + 1}`,
    cards:
      i === 0
        ? Array.from({ length: 30 }, (_, j) => ({
            id: `deep-${j + 1}`,
            age: 90 * DAY - j * HOUR,
            kind: 'check',
            ask: `Check step ${j + 1} of the Acme import`
          }))
        : [
            {
              id: `one-${i + 1}`,
              age: (60 - i) * DAY,
              kind: 'check',
              ask: `Check PROJ-231 part ${i + 1}`
            }
          ]
  }))
  world = seedYourMoveWorld(FOLDERS, sessions)
  app = await launchApp({
    userData: world.home,
    env: { PATH: `${world.bin}:${process.env.PATH ?? ''}`, SHELL: '/bin/sh' }
  })
  page = await app.firstWindow()
  await expect(page.locator('body')).toBeVisible()
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900)
  })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.locator(HEAD)).toBeVisible({ timeout: 20_000 })
  await expect(page.locator(`${PANEL} [data-testid="your-move-eyebrow"]`)).toContainText('60')
})

test.afterAll(async () => {
  await app?.close()
  if (world) rmSync(world.root, { recursive: true, force: true })
})

const active = (): Promise<string> =>
  page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null
    if (!a) return ''
    if (a.matches('[data-dock-head]')) return 'head'
    return a.dataset.testid ?? a.dataset.ymKey ?? a.tagName
  })
const tabStops = (): Promise<number> =>
  page.evaluate(
    (panel) =>
      [
        ...document.querySelectorAll<HTMLElement>(
          `${panel} [data-dock-body] :is(button, [tabindex], a[href], input)`
        )
      ].filter((el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled).length,
    PANEL
  )

test('show more by keyboard', async () => {
  // Reach the panel with the keyboard alone: the dock head, Enter to open it, Tab into it.
  await page.locator(HEAD).focus()
  if ((await page.locator(HEAD).getAttribute('aria-expanded')) !== 'true') {
    await page.keyboard.press('Enter')
  }
  await expect(page.locator(HEAD)).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Tab')
  expect(await active()).toBe(sid(1))
  expect(await page.locator(`${PANEL} [data-ym-session]`).count()).toBe(50)

  // End reaches "Show 10 more", the last stop; Enter shows them and focuses session 51.
  await page.keyboard.press('End')
  expect(await active()).toBe('your-move-more')
  expect(await tabStops()).toBe(1)
  await page.keyboard.press('Enter')
  await expect.poll(active).toBe(sid(51))
  expect(await page.locator(`${PANEL} [data-ym-session]`).count()).toBe(60)
  await page.keyboard.press('End')
  expect(await active()).toBe(sid(60))
  expect(await tabStops()).toBe(1)

  // Session 1 holds 30 cards: open it, walk down past its 24 card rows to its "Show 5 more".
  await page.keyboard.press('Home')
  expect(await active()).toBe(sid(1))
  await page.keyboard.press('Enter')
  await expect(page.locator(`${PANEL} [data-ym-key="${sid(1)}"]`)).toHaveAttribute(
    'aria-expanded',
    'true'
  )
  for (let i = 0; i < 25; i++) await page.keyboard.press('ArrowDown')
  expect(await active()).toBe('your-move-more-cards')
  await page.keyboard.press('ArrowDown')
  expect(await active()).toBe(sid(2))
  await page.keyboard.press('ArrowUp')
  expect(await active()).toBe('your-move-more-cards')
  await page.keyboard.press('Enter')
  await expect.poll(active).toBe('deep-26')
  expect(await tabStops()).toBe(1)
  await page.keyboard.press('End')
  expect(await active()).toBe(sid(60))
})
