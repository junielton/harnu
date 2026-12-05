import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp } from './fixtures/launch-app'
import { TEST_SHELL_ENV, quitApp, removeHome } from './fixtures/app-lifecycle'
import { realTmpdir } from '../../helpers/tmp'

/**
 * Tabs shell S-10, AC-37 ("File… opens the Explorer with its search focused"), in the built app: after File… the
 * next key typed lands in the Explorer's search, whether the Explorer is new or was behind another tab of its group
 * (a terminal, which takes the keyboard when it opens). Text already in the search is selected, so the key replaces it.
 *
 * Built app, throwaway `HOME`, a neutral folder and a stand-in `claude`. Requires `npm run build` first.
 */

const GATEWAY = 'dddddd11-0000-4000-8000-000000000037'

interface PiniaHost {
  __vue_app__: {
    config: { globalProperties: { $pinia: { _s: Map<string, Record<string, unknown>> } } }
  }
}

let home = ''
let app: ElectronApplication
let page: Page
const gateway = (): string => join(home, 'Workspace', 'org', 'api-gateway')

function seed(): void {
  home = mkdtempSync(join(realTmpdir(), 'harnu-explorer-focus-'))
  const bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  mkdirSync(gateway(), { recursive: true })
  writeFileSync(join(gateway(), 'README.md'), '# api-gateway\n')
  const dir = join(home, '.claude', 'projects', gateway().replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(dir, { recursive: true })
  const line = {
    type: 'user',
    message: { role: 'user', content: 'Rate limit middleware' },
    cwd: gateway(),
    sessionId: GATEWAY,
    timestamp: new Date(Date.now() - 60_000).toISOString(),
    uuid: `${GATEWAY.slice(0, 8)}-0000-4000-8000-0000000000f7`,
    version: '2.1.0'
  }
  writeFileSync(join(dir, `${GATEWAY}.jsonl`), JSON.stringify(line) + '\n')
  writeFileSync(
    join(home, 'projects.json'),
    JSON.stringify({
      version: 1,
      projects: [
        { path: gateway(), alias: 'api-gateway', addedAt: new Date().toISOString(), worktrees: [] }
      ],
      hiddenPaths: []
    })
  )
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nif [ -t 0 ]; then exec sleep 600; fi\nexit 0\n`)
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

const loaded = (): Promise<boolean> =>
  page.evaluate((sessionId) => {
    const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
    const s = vue.config.globalProperties.$pinia._s.get('sessions')!
    return !s.foldersLoading && !!(s.findSessionById as (id: string) => unknown)(sessionId)
  }, GATEWAY)

const search = () => page.locator('[data-tab-pane][data-pane-type="explorer"] input').first()

async function plus(item: string): Promise<void> {
  await page.locator('[data-dsqa-part="tab-strip"] [data-strip-menu-trigger="new"]').first().click()
  await page.locator(`[data-strip-menu="new"] [data-menu-item="${item}"]`).click()
}

test.describe('File… puts the keyboard in the Explorer search (AC-37)', () => {
  test.beforeAll(async () => {
    seed()
    app = await launchApp({
      userData: home,
      env: { PATH: `${join(home, 'bin')}:${process.env.PATH ?? ''}`, ...TEST_SHELL_ENV }
    })
    page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800)
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.locator('[data-folder-head]').first()).toBeVisible({ timeout: 20_000 })
    await expect.poll(loaded, { timeout: 20_000 }).toBe(true)
    const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true })
    while ((await dismiss.count()) > 0) await dismiss.first().click()
    await call('sessions', 'select', GATEWAY)
    await expect(page.locator(`[data-tab][data-session-id="${GATEWAY}"]`)).toBeVisible()
  })

  test.afterAll(async () => {
    await quitApp(app)
    removeHome(home)
  })

  test('a letter typed after File… lands in the search, new or behind a terminal', async () => {
    // New: the Explorer opens with its search focused.
    await plus('file')
    await expect(search()).toBeVisible()
    await page.keyboard.type('a')
    await expect(search()).toHaveValue('a')

    // Behind a terminal of its group, twice in a row: the search takes the keyboard, its text selected.
    for (const key of ['b', 'c']) {
      await plus('terminal')
      await expect(search()).toBeHidden()
      await plus('file')
      await expect(search()).toBeVisible()
      await page.keyboard.type(key)
      await expect(search()).toHaveValue(key)
    }
  })
})
