import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { realTmpdir } from '../../helpers/tmp'
import { join } from 'node:path'
import { launchApp } from './fixtures/launch-app'
import { TEST_SHELL_ENV, quitApp, removeHome } from './fixtures/app-lifecycle'

/**
 * New session from its two menus (design.md §6 "Four menus, one job each"): a tab strip's `+` and the folder's
 * right-click menu. The `+` menu gives the keyboard back to the terminal on screen, then opens the New session dialog;
 * when Start closes it, the dialog hands focus back to that terminal, and focus inside a terminal selects its session.
 * The new session must still be the selected one afterwards, as with ⌘N. The folder menu opens the same dialog for the
 * right-clicked folder, and the new session's row is on screen even when that folder was collapsed.
 *
 * Built app, throwaway `HOME`, two neutral folders, a stand-in `claude`. Requires `npm run build` first.
 */

interface PiniaHost {
  __vue_app__: {
    config: { globalProperties: { $pinia: { _s: Map<string, Record<string, unknown>> } } }
  }
}

const SESSION = 'cccccc11-0000-4000-8000-000000000099'
const OTHER_SESSION = 'cccccc11-0000-4000-8000-000000000098'

let home = ''
let bin = ''
let other = ''
let app: ElectronApplication
let page: Page

function seed(): void {
  home = mkdtempSync(join(realTmpdir(), 'harnu-new-session-dialog-'))
  bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  const folder = (name: string, sessionId: string): string => {
    const path = join(home, 'Workspace', 'org', name)
    mkdirSync(path, { recursive: true })
    const dir = join(home, '.claude', 'projects', path.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    const line = {
      type: 'user',
      message: { role: 'user', content: `Task 1 in ${name}` },
      cwd: path,
      sessionId,
      timestamp: new Date().toISOString(),
      uuid: 'cccccc11-0000-4000-8000-0000000000f5',
      version: '2.1.0'
    }
    writeFileSync(join(dir, `${sessionId}.jsonl`), JSON.stringify(line) + '\n')
    return path
  }
  const path = folder('api-gateway', SESSION)
  other = folder('web-api', OTHER_SESSION)
  writeFileSync(
    join(home, 'projects.json'),
    JSON.stringify({
      version: 1,
      projects: [
        { path, alias: 'api-gateway', addedAt: new Date().toISOString(), worktrees: [] },
        { path: other, alias: 'web-api', addedAt: new Date().toISOString(), worktrees: [] }
      ],
      hiddenPaths: []
    })
  )
  // A stand-in `claude` that waits like a live session.
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexec sleep 600\n')
  chmodSync(join(bin, 'claude'), 0o755)
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexit 1\n')
  chmodSync(join(bin, 'docker'), 0o755)
}

const selectedId = (): Promise<string | null> =>
  page.evaluate(() => {
    const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
    return vue.config.globalProperties.$pinia._s.get('sessions')!.selectedId as string | null
  })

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
})

test.afterAll(async () => {
  await quitApp(app)
  removeHome(home)
})

test('Start in the dialog opened from the strip + menu selects the new session', async () => {
  const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true })
  while ((await dismiss.count()) > 0) await dismiss.first().click()
  await page.evaluate((id) => {
    const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
    const sessions = vue.config.globalProperties.$pinia._s.get('sessions')!
    ;(sessions.select as (id: string) => void)(id)
  }, SESSION)
  await expect(page.locator(`[data-tab][data-session-id="${SESSION}"]`)).toBeVisible()
  // The operator works in the session's terminal: it has the keyboard when the menu opens.
  const terminal = page.locator('.xterm-helper-textarea').first()
  await expect(terminal).toBeAttached()
  // The terminal may still be booting: click until it takes the keyboard.
  await expect(async () => {
    await page.locator('.xterm').first().click()
    await expect(terminal).toBeFocused({ timeout: 500 })
  }).toPass({ timeout: 10_000 })

  await page.locator('[data-dsqa-part="tab-strip"] [data-strip-menu-trigger="new"]').first().click()
  await page.locator('[data-strip-menu="new"] [data-menu-item="new-session"]').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await dialog.locator('footer button').last().click()
  await expect(dialog).toHaveCount(0)

  await expect.poll(selectedId).toMatch(/^synthetic-/)
  // It stays selected: the focus handed back to the old terminal does not take the selection back.
  await page.waitForTimeout(500)
  expect(await selectedId()).toMatch(/^synthetic-/)
  await expect(
    page.locator(`[data-tab][data-session-id="${await selectedId()}"][aria-selected="true"]`)
  ).toBeVisible()
})

test('New session on a folder right-click opens the dialog for that folder and shows the new row', async () => {
  const head = page.locator(`[data-folder-head][data-folder-path="${other}"]`)
  // A folded folder keeps its rows in the DOM, clipped and inert: its disclosure says whether they are on screen.
  const otherRowFolded = page.locator(
    `aside [data-folder-content][data-open="false"] [data-session-id="${OTHER_SESSION}"]`
  )
  // Fold the folder that is not the active one, so the new row has to be revealed.
  await page.evaluate((path) => {
    const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
    const sessions = vue.config.globalProperties.$pinia._s.get('sessions')!
    ;(sessions.findFolderByPath as (p: string) => { expanded: boolean })(path).expanded = false
  }, other)
  await expect(otherRowFolded).toHaveCount(1)
  const before = await selectedId()

  await head.click({ button: 'right' })
  const rows = page.locator('[role="menu"] > [data-menu-item]')
  await expect(rows.first()).toHaveAttribute('data-menu-item', 'new-session')
  await rows.first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.locator(`[title="${other}"]`)).toBeVisible()
  await dialog.locator('footer button').last().click()
  await expect(dialog).toHaveCount(0)

  await expect.poll(selectedId).not.toBe(before)
  // It stays selected, as from the strip's `+`. No tab is asserted: a session started in a folder that is not on screen
  // gets none today (the tab layer drops it or takes the selection back), for every way of starting one.
  await page.waitForTimeout(500)
  const created = await selectedId()
  expect(created).toMatch(/^synthetic-/)
  const newRow = page.locator(
    `aside [data-folder-content][data-open="true"] [data-session-id="${created}"][data-selected="true"]`
  )
  await expect(newRow).toBeInViewport()
  await expect(otherRowFolded).toHaveCount(0)
})
