import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp } from './fixtures/launch-app'
import { quitApp, removeHome } from './fixtures/app-lifecycle'
import { realTmpdir } from '../../helpers/tmp'

/**
 * Tabs shell S-8 (AC-29, AC-30, AC-31) in the built app: the Roadmap board opens as a focused tab of the folder it
 * was asked from, a second door focuses it instead of opening another, Esc leaves it open, and each folder keeps its
 * own board. The PR stack and Review are left to the unit suite: they need `gh` and a git repo.
 *
 * Built app, throwaway `HOME`, neutral folders, a stand-in `claude`. Requires `npm run build` first.
 */

const GATEWAY = 'dddddd11-0000-4000-8000-000000000008'
const WEB = 'dddddd21-0000-4000-8000-000000000008'

interface PiniaHost {
  __vue_app__: {
    config: { globalProperties: { $pinia: { _s: Map<string, Record<string, unknown>> } } }
  }
}

let home = ''
let bin = ''
let app: ElectronApplication
let page: Page
const folder = (name: string): string => join(home, 'Workspace', 'org', name)

function seed(): void {
  home = mkdtempSync(join(realTmpdir(), 'harnu-view-tabs-'))
  bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  const projects = Object.entries({ 'api-gateway': GATEWAY, 'web-api': WEB }).map(
    ([name, sessionId]) => {
      const path = folder(name)
      mkdirSync(path, { recursive: true })
      const dir = join(home, '.claude', 'projects', path.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(dir, { recursive: true })
      const line = {
        type: 'user',
        message: { role: 'user', content: `Task in ${name}` },
        cwd: path,
        sessionId,
        timestamp: new Date(Date.now() - 60_000).toISOString(),
        uuid: `${sessionId.slice(0, 8)}-0000-4000-8000-0000000000f8`,
        version: '2.1.0'
      }
      writeFileSync(join(dir, `${sessionId}.jsonl`), JSON.stringify(line) + '\n')
      // Enough cards that the board scrolls both ways.
      const roadmap = join(path, '.harnu', 'memory', 'roadmap')
      mkdirSync(roadmap, { recursive: true })
      for (let i = 1; i <= 24; i++) {
        writeFileSync(
          join(roadmap, `card-${i}.md`),
          `---\nid: T${i}\ntitle: Card ${i} of ${name}\nstatus: backlog\nkind: bug\n---\nBody.\n`
        )
      }
      return { path, alias: name, addedAt: new Date().toISOString(), worktrees: [] }
    }
  )
  writeFileSync(
    join(home, 'projects.json'),
    JSON.stringify({ version: 1, projects, hiddenPaths: [] })
  )
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nif [ -t 0 ]; then exec sleep 600; fi\nexit 0\n`)
  chmodSync(join(bin, 'claude'), 0o755)
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexit 1\n')
  chmodSync(join(bin, 'docker'), 0o755)
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n')
  chmodSync(join(bin, 'gh'), 0o755)
}

const loaded = (sessionId: string): Promise<boolean> =>
  page.evaluate((sessionId) => {
    const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
    const s = vue.config.globalProperties.$pinia._s.get('sessions')!
    return !s.foldersLoading && !!(s.findSessionById as (id: string) => unknown)(sessionId)
  }, sessionId)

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

/** The view tabs of `path`'s layout: kind and the folder its payload shows. */
function viewTabs(path: string): Promise<Array<{ id: string; kind: string; folder: unknown }>> {
  return page.evaluate((path) => {
    const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
    const tabs = vue.config.globalProperties.$pinia._s.get('tabs')! as unknown as {
      layouts: Record<
        string,
        { tabs: Record<string, { id: string; kind: string; payload?: { folderPath?: string } }> }
      >
    }
    return Object.values(tabs.layouts[path]?.tabs ?? {})
      .filter((t) => ['roadmap', 'pr-stack', 'review'].includes(t.kind))
      .map((t) => ({ id: t.id, kind: t.kind, folder: t.payload?.folderPath }))
  }, path)
}

async function selectFolder(name: string): Promise<void> {
  await page
    .locator(`[data-tree-folder]:has([data-folder-path="${folder(name)}"]) [data-folder-head]`)
    .first()
    .click()
}

/** The board's tab body as the operator sees it: drawn and visible in a group. */
const board = () => page.locator('[data-dsqa-part="tab-group"] [data-pane-type="roadmap"]')

test.describe('the folder views as tabs (tabs shell S-8)', () => {
  test.beforeAll(async () => {
    seed()
    app = await launchApp({
      userData: home,
      env: { PATH: `${bin}:${process.env.PATH ?? ''}`, SHELL: '/bin/sh' }
    })
    page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800)
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.locator('[data-folder-head]').first()).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => loaded(WEB), { timeout: 20_000 }).toBe(true)
    const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true })
    while ((await dismiss.count()) > 0) await dismiss.first().click()
  })

  test.afterAll(async () => {
    await quitApp(app)
    removeHome(home)
  })

  test('the board is a tab of its folder, focused by every door, kept by Esc', async () => {
    test.setTimeout(90_000)
    const gateway = folder('api-gateway')
    const web = folder('web-api')

    await selectFolder('api-gateway')
    await call('ui', 'openRoadmap', gateway, 'api-gateway')
    await expect(board()).toBeVisible({ timeout: 15_000 })
    await expect
      .poll(() => viewTabs(gateway))
      .toEqual([expect.objectContaining({ kind: 'roadmap', folder: gateway })])
    const [first] = await viewTabs(gateway)
    // The tab is in the strip and is the one its group shows.
    await expect(page.locator(`[data-tab][data-tab-id="${first!.id}"]`)).toHaveAttribute(
      'aria-selected',
      'true'
    )

    // Esc no longer closes it.
    await board().click({ position: { x: 20, y: 60 } })
    await page.keyboard.press('Escape')
    await expect(board()).toBeVisible()
    expect(await viewTabs(gateway)).toHaveLength(1)

    // A second door focuses the same tab instead of opening another.
    await call('ui', 'openNavigableView', 'roadmap', { folderPath: gateway })
    await expect(board()).toBeVisible()
    expect((await viewTabs(gateway)).map((t) => t.id)).toEqual([first!.id])

    // Another folder gets its own board; this one keeps showing its folder.
    await selectFolder('web-api')
    await call('ui', 'openRoadmap', web, 'web-api')
    await expect
      .poll(() => viewTabs(web))
      .toEqual([expect.objectContaining({ kind: 'roadmap', folder: web })])
    await selectFolder('api-gateway')
    await expect(board()).toBeVisible({ timeout: 15_000 })
    expect(await viewTabs(gateway)).toEqual([
      expect.objectContaining({ id: first!.id, kind: 'roadmap', folder: gateway })
    ])
  })
  test('the board comes back as it was: after a trip to another folder, and after its tab is hidden', async () => {
    test.setTimeout(90_000)
    const gateway = folder('api-gateway')
    await selectFolder('api-gateway')
    await call('ui', 'openRoadmap', gateway, 'api-gateway')
    await expect(board()).toBeVisible({ timeout: 15_000 })
    const search = board().locator('[data-view-toolbar="roadmap-filter"] input').first()
    const columns = board().locator('.overflow-x-auto .overflow-y-auto').first()
    const scroller = board().locator('.overflow-x-auto').first()
    await expect(columns).toBeVisible({ timeout: 15_000 })

    await search.fill('Card 1')
    await scroller.evaluate((el) => (el.scrollLeft = 120))
    await columns.evaluate((el) => (el.scrollTop = 90))
    const where = async () => ({
      text: await search.inputValue(),
      x: await scroller.evaluate((el) => el.scrollLeft),
      y: await columns.evaluate((el) => el.scrollTop)
    })
    const set = await where()
    expect(set.text).toBe('Card 1')
    expect(set.x).toBeGreaterThan(0)
    expect(set.y).toBeGreaterThan(0)

    // A trip to another folder and back.
    await selectFolder('web-api')
    // web-api's own board (the first test opened it), with nothing of api-gateway's filter.
    await expect(board()).toContainText('of web-api', { timeout: 15_000 })
    await expect(search).toHaveValue('')
    await selectFolder('api-gateway')
    await expect(board()).toBeVisible({ timeout: 15_000 })
    await expect.poll(where, { timeout: 15_000 }).toEqual(set)

    // Its tab hidden behind another tab of the group, then shown again.
    const [roadmapTab] = await viewTabs(gateway)
    const strip = page.locator(`[data-tab][data-tab-id="${roadmapTab!.id}"]`)
    // The folder's session opens as another tab of the group, over the board.
    await page.getByText('Task in api-gateway', { exact: true }).click()
    await expect(board()).toBeHidden()
    await strip.click()
    await expect(board()).toBeVisible()
    await expect.poll(where, { timeout: 15_000 }).toEqual(set)
  })
})
