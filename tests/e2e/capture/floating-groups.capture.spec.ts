import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp } from '../ci/fixtures/launch-app'
import { TEST_SHELL_ENV, quitApp, removeHome } from '../ci/fixtures/app-lifecycle'
import { realTmpdir } from '../../helpers/tmp'

/**
 * Tabs shell S-12 (AC-46): the same screens, captured the same way at two commits, so the base and the head of the
 * slice can be compared pixel for pixel. Skipped unless `HARNU_CAPTURE_DIR` names where the PNGs go:
 *
 *   npm run build
 *   HARNU_CAPTURE_DIR=/tmp/caps/head xvfb-run -a npx playwright test --project=smoke \
 *     tests/e2e/capture/floating-groups.capture.spec.ts
 *
 * then `node tests/e2e/capture/compare-captures.mjs /tmp/caps/base /tmp/caps/head`. Every screen is captured with
 * Floating panels off and on, in a dark and a light theme, at 1280 and 1600. Built app, throwaway `HOME`, neutral
 * folders, a stand-in `claude` that prints nothing, fixed timestamps so nothing on screen depends on the clock.
 */

const OUT = process.env.HARNU_CAPTURE_DIR ?? ''
const SIZES = [
  [1280, 800],
  [1600, 900]
] as const
const THEMES = ['default-dark', 'github-light'] as const

const ids = (folder: number, count: number): string[] =>
  Array.from({ length: count }, (_, n) => `dddddd${folder}${n}-0000-4000-8000-000000000012`)
const GATEWAY = ids(1, 6)
const WEB = ids(2, 1)

interface PiniaHost {
  __vue_app__: {
    config: { globalProperties: { $pinia: { _s: Map<string, Record<string, unknown>> } } }
  }
}

let home = ''
let app: ElectronApplication
let page: Page
const folder = (name: string): string => join(home, 'Workspace', 'org', name)

function seed(): void {
  // A fixed path, not a random one: the Folder View prints it, and both runs must draw the same text.
  home = join(realTmpdir(), 'harnu-floating-capture')
  rmSync(home, { recursive: true, force: true })
  mkdirSync(home, { recursive: true })
  const bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  const sessions: Record<string, string[]> = { 'api-gateway': GATEWAY, 'web-api': WEB, portal: [] }
  const projects = Object.entries(sessions).map(([name, list]) => {
    const path = folder(name)
    mkdirSync(path, { recursive: true })
    const dir = join(home, '.claude', 'projects', path.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    list.forEach((sessionId, i) => {
      const line = {
        type: 'user',
        message: { role: 'user', content: `Task ${i + 1} in ${name}` },
        cwd: path,
        sessionId,
        timestamp: `2026-11-0${i + 1}T10:00:00.000Z`,
        uuid: `${sessionId.slice(0, 8)}-0000-4000-8000-0000000000f5`,
        version: '2.1.0'
      }
      writeFileSync(join(dir, `${sessionId}.jsonl`), JSON.stringify(line) + '\n')
    })
    return { path, alias: name, addedAt: '2026-11-01T09:00:00.000Z', worktrees: [] }
  })
  writeFileSync(
    join(home, 'projects.json'),
    JSON.stringify({ version: 1, projects, hiddenPaths: [] })
  )
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexec sleep 600\n')
  chmodSync(join(bin, 'claude'), 0o755)
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexit 1\n')
  chmodSync(join(bin, 'docker'), 0o755)
  process.env.HARNU_CAPTURE_BIN = bin
}

function call(store: string, action: string, ...args: unknown[]): Promise<unknown> {
  return page.evaluate(
    ([store, action, args]) => {
      const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
      const s = vue.config.globalProperties.$pinia._s.get(store)!
      return (s[action] as (...a: unknown[]) => unknown)(...args)
    },
    [store, action, args] as const
  )
}

const groups = () => page.locator('[data-dsqa-part="tab-group"]')

async function open(sessionId: string): Promise<void> {
  await call('sessions', 'select', sessionId)
  await expect(
    page.locator(`[data-tab][data-session-id="${sessionId}"][aria-selected="true"]`)
  ).toBeVisible()
}

async function shoot(name: string): Promise<void> {
  // Pointer away from everything, the caret out of every terminal, two frames for the last layout.
  await page.mouse.move(640, 790)
  await page.mouse.move(2, 790)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.waitForTimeout(600)
  for (const theme of THEMES) {
    await call('theme', 'set', theme)
    for (const floating of [false, true]) {
      await call('settings', 'setFloatingPanels', floating)
      for (const [w, h] of SIZES) {
        await app.evaluate(
          ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]?.setContentSize(w, h),
          [w, h] as const
        )
        await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(w)
        await page.waitForTimeout(500)
        await page.screenshot({
          path: join(OUT, `${name}-${theme}-${w}-${floating ? 'floating' : 'flat'}.png`)
        })
      }
    }
  }
  await call('theme', 'set', 'default-dark')
  await call('settings', 'setFloatingPanels', false)
}

test.describe('floating groups captures (tabs shell S-12)', () => {
  test.skip(!OUT, 'HARNU_CAPTURE_DIR is not set')

  test.beforeAll(async () => {
    mkdirSync(OUT, { recursive: true })
    seed()
    app = await launchApp({
      userData: home,
      env: {
        PATH: `${process.env.HARNU_CAPTURE_BIN}:${process.env.PATH ?? ''}`,
        ...TEST_SHELL_ENV
      }
    })
    page = await app.firstWindow()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.locator('[data-folder-head]').first()).toBeVisible({ timeout: 20_000 })
    const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true })
    while ((await dismiss.count()) > 0) await dismiss.first().click()
    // By name, not by activity: the order the stand-in sessions start in is not the same from run to run.
    await call('sessions', 'setSessionSort', 'name')
  })

  test.afterAll(async () => {
    if (app) await quitApp(app)
    removeHome(home)
  })

  test('captures every screen', async () => {
    test.setTimeout(240_000)
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800)
    )
    // The Folder View: a folder with no tab.
    await page
      .locator(
        `[data-tree-folder]:has([data-folder-path="${folder('portal')}"]) [data-folder-head]`
      )
      .first()
      .click()
    await expect(page.locator('[data-tab]')).toHaveCount(0)
    await shoot('folder-view')

    // One group.
    await open(WEB[0]!)
    await expect(groups()).toHaveCount(1)
    await shoot('one-group')

    // Four groups split both ways, three deep: right; below the left one; right of the top-left one.
    for (const s of GATEWAY) await open(s)
    await groups().first().locator('[data-tab-split]').click()
    await expect(groups()).toHaveCount(2)
    await groups()
      .first()
      .locator('[data-tab-split]')
      .click({ modifiers: ['Shift'] })
    await expect(groups()).toHaveCount(3)
    await groups().first().locator('[data-tab-split]').click()
    await expect(groups()).toHaveCount(4)
    await shoot('four-groups')

    // The top-left group maximized over the others.
    await call('tabs', 'toggleMaximize', folder('api-gateway'), await firstGroupId())
    await shoot('maximized')
    await call('tabs', 'toggleMaximize', folder('api-gateway'), await firstGroupId())

    // The sidebar hidden.
    await call('layout', 'toggleSidebar')
    await shoot('sidebar-hidden')
    await call('layout', 'toggleSidebar')
  })
})

function firstGroupId(): Promise<string> {
  return groups()
    .first()
    .evaluate((el) => el.getAttribute('data-group-id') ?? '')
}
