import { test, expect, type ElectronApplication, type Page, type TestInfo } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp } from './fixtures/launch-app'
import { TEST_SHELL_ENV, quitApp, removeHome } from './fixtures/app-lifecycle'
import { realTmpdir } from '../../helpers/tmp'

/**
 * BUG-334: a tab group that is expanded to the window, or maximized, says so and offers the way out. The strip shows
 * an exit button beside Split, and an expanded view also shows the show-sidebar button. Both are checked in a real
 * browser because the claims are about geometry: the button stays visible in a full strip, shares the centre line of
 * Split and the dots, and moves neither when it appears.
 *
 * Built app, throwaway `HOME`, neutral folders, a stand-in `claude` that sleeps. Requires `npm run build` first.
 */

const TITLES = [
  'Checkout rewrite',
  'Retry failed webhooks',
  'Rate limiter by account',
  'Invoice page',
  'Export to CSV',
  'Search filters',
  'Release notes',
  'Login audit',
  'Cache warmup',
  'Queue metrics',
  'Signup form',
  'Webhook secrets',
  'Order history',
  'Dark mode pass',
  'Upload limits',
  'Audit trail'
]
const sessionId = (n: number): string =>
  `dddddd${n.toString(16).padStart(2, '0')}-0000-4000-8000-000000000334`
const SESSIONS = TITLES.map((_, n) => sessionId(n))

interface PiniaHost {
  __vue_app__: {
    config: { globalProperties: { $pinia: { _s: Map<string, Record<string, unknown>> } } }
  }
}

let home = ''
let bin = ''
let app: ElectronApplication
let page: Page
const folder = (): string => join(home, 'Workspace', 'org', 'web-api')

function seed(): void {
  home = mkdtempSync(join(realTmpdir(), 'harnu-expanded-exit-'))
  bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  const path = folder()
  mkdirSync(path, { recursive: true })
  const dir = join(home, '.claude', 'projects', path.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(dir, { recursive: true })
  SESSIONS.forEach((id, i) => {
    const line = {
      type: 'user',
      message: { role: 'user', content: TITLES[i] },
      cwd: path,
      sessionId: id,
      timestamp: new Date(Date.now() - (SESSIONS.length - i) * 60_000).toISOString(),
      uuid: `${id.slice(0, 8)}-0000-4000-8000-0000000000f5`,
      version: '2.1.0'
    }
    writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify(line) + '\n')
  })
  writeFileSync(
    join(home, 'projects.json'),
    JSON.stringify({
      version: 1,
      projects: [{ path, alias: 'web-api', addedAt: new Date().toISOString(), worktrees: [] }],
      hiddenPaths: []
    })
  )
  // A stand-in `claude`: a few neutral lines, then it waits like a live session.
  writeFileSync(
    join(bin, 'claude'),
    [
      '#!/bin/sh',
      "printf '> add the empty state to the orders page\\n\\n  Reading src/pages/orders\\n  Done: the empty state is in.\\n\\n> '",
      'if [ -t 0 ]; then exec cat >/dev/null; fi',
      'exit 0',
      ''
    ].join('\n')
  )
  chmodSync(join(bin, 'claude'), 0o755)
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexit 1\n')
  chmodSync(join(bin, 'docker'), 0o755)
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

const loaded = (id: string): Promise<boolean> =>
  page.evaluate((id) => {
    const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
    const s = vue.config.globalProperties.$pinia._s.get('sessions')!
    return !s.foldersLoading && !!(s.findSessionById as (id: string) => unknown)(id)
  }, id)

/** Open a session the way a sidebar row does. */
async function open(id: string): Promise<void> {
  await call('sessions', 'select', id)
  await expect(
    page.locator(`[data-tab][data-session-id="${id}"][aria-selected="true"]`)
  ).toBeVisible()
}

const groups = () => page.locator('[data-dsqa-part="tab-group"]')
/** The group drawn over the others (maximized or expanded), else the only one. */
const wide = () => page.locator('[data-dsqa-part="tab-group"][data-maximized]')
const active = () => page.locator('[data-dsqa-part="tab-group"][data-active]')
/** The left group: one tab, so its strip has an empty part (a full strip has none outside macOS). */
const sparse = () => groups().first()
const sidebar = () => page.locator('[data-sidebar]')
const exitButtons = () => page.locator('[data-strip-exit]')

/** `Expand to window` from the menu of the tab `group` shows. The group is made the active one first. */
async function expandFromTabMenu(group = active()): Promise<void> {
  const tab = group.locator('[data-tab][aria-selected="true"]')
  await tab.click()
  await tab.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Expand to window' }).click()
  await expect(page.locator('[data-app-shell]')).toHaveAttribute('data-expand', '')
}

async function collapsedSidebar(): Promise<boolean> {
  return page.evaluate(() => {
    const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
    return !!vue.config.globalProperties.$pinia._s.get('layout')!.sidebarCollapsed
  })
}

async function shot(info: TestInfo, name: string): Promise<void> {
  await page.screenshot({ path: info.outputPath(`${name}.png`) })
}

type Box = { x: number; y: number; width: number; height: number }
const box = async (selector: ReturnType<Page['locator']>): Promise<Box> =>
  (await selector.boundingBox())!
const centreY = (b: Box): number => b.y + b.height / 2

test.describe('expanded and maximized groups: the way out (BUG-334)', () => {
  test.beforeAll(async () => {
    seed()
    app = await launchApp({
      userData: home,
      env: { PATH: `${bin}:${process.env.PATH ?? ''}`, ...TEST_SHELL_ENV }
    })
    page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800)
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.locator('[data-folder-head]').first()).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => loaded(SESSIONS.at(-1)!), { timeout: 20_000 }).toBe(true)
    const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true })
    while ((await dismiss.count()) > 0) await dismiss.first().click()

    // Two groups side by side; the right one holds enough tabs to overflow its strip.
    await open(SESSIONS[0]!)
    await open(SESSIONS[1]!)
    await active().locator('[data-tab-split]').click()
    await expect(groups()).toHaveCount(2)
    for (const id of SESSIONS.slice(2)) await open(id)
  })

  test.afterAll(async () => {
    if (app) await quitApp(app)
    if (home) removeHome(home)
  })

  test('a split layout has no exit button', async ({}, info) => {
    await expect(exitButtons()).toHaveCount(0)
    await shot(info, 'normal')
  })

  test('an expanded view shows both ways out, and the exit button returns to the split', async ({}, info) => {
    const split = active().locator('[data-tab-split]')
    const dots = active().locator('[aria-label="Views of this folder"]')
    const before = { split: await box(split), dots: await box(dots) }

    await expandFromTabMenu()
    const exit = wide().locator('[data-strip-exit]')
    await expect(exit).toBeVisible()
    await expect(exitButtons()).toHaveCount(1)
    await expect(exit).toHaveAttribute('aria-label', 'Exit expanded view')
    await expect(wide().locator('[data-strip-show-sidebar]')).toBeVisible()
    await shot(info, 'expanded')

    // The strip is full (it overflows): the button is still wholly inside it.
    const list = wide().locator('[data-tab-list]')
    expect(await list.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    const strip = await box(wide().locator('[data-dsqa-part="tab-strip"]'))
    const e = await box(exit)
    const s = await box(split)
    const d = await box(dots)
    expect(e.x).toBeGreaterThanOrEqual(strip.x)
    expect(e.x + e.width).toBeLessThanOrEqual(s.x)
    expect(e.width).toBe(22)
    expect(e.height).toBe(22)
    expect(centreY(e)).toBeCloseTo(centreY(s), 1)
    expect(centreY(e)).toBeCloseTo(centreY(d), 1)

    await exit.click()
    await expect(page.locator('[data-app-shell]')).not.toHaveAttribute('data-expand', '')
    await expect(exitButtons()).toHaveCount(0)
    await expect(groups()).toHaveCount(2)
    // Split and the dots are back where they were: the button never pushed them.
    expect(await box(split)).toEqual(before.split)
    expect(await box(dots)).toEqual(before.dots)
  })

  for (const way of ['the shortcut', 'the show-sidebar button'] as const) {
    for (const collapsed of [false, true]) {
      test(`${way} leaves the expanded view and shows the sidebar (${collapsed ? 'collapsed' : 'open'} before)`, async () => {
        await call('layout', 'setSidebarCollapsed', collapsed)
        await expandFromTabMenu()
        if (way === 'the shortcut') {
          // From the strip, not a terminal: the renderer's own binding of the menu accelerator.
          await wide().locator('[data-tab][aria-selected="true"]').focus()
          await page.keyboard.press('Control+b')
        } else await wide().locator('[data-strip-show-sidebar]').click()
        await expect(page.locator('[data-app-shell]')).not.toHaveAttribute('data-expand', '')
        expect(await collapsedSidebar()).toBe(false)
        await expect(sidebar()).toBeVisible()
      })
    }
  }

  test('a double click on the empty strip leaves the expanded view', async () => {
    await expandFromTabMenu(sparse())
    await wide().locator('[data-strip-drag]').dblclick()
    await expect(page.locator('[data-app-shell]')).not.toHaveAttribute('data-expand', '')
    await expect(exitButtons()).toHaveCount(0)
  })

  test('a maximized group says so and restores the split', async ({}, info) => {
    const split = sparse().locator('[data-tab-split]')
    const before = await box(split)
    await sparse().locator('[data-strip-drag]').dblclick()
    const exit = wide().locator('[data-strip-exit]')
    await expect(exit).toBeVisible()
    await expect(exit).toHaveAttribute('aria-label', 'Restore group')
    await expect(wide().locator('[data-strip-show-sidebar]')).toHaveCount(0)
    expect(centreY(await box(exit))).toBeCloseTo(centreY(await box(split)), 1)
    await shot(info, 'maximized')

    await exit.click()
    await expect(wide()).toHaveCount(0)
    await expect(exitButtons()).toHaveCount(0)
    expect(await box(split)).toEqual(before)
  })

  test('a double click on the exit button leaves once and does not maximize again', async () => {
    await sparse().locator('[data-strip-drag]').dblclick()
    await wide().locator('[data-strip-exit]').dblclick()
    await page.waitForTimeout(300)
    await expect(wide()).toHaveCount(0)
  })
})
