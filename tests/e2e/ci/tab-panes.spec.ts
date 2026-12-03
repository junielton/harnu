import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp } from './fixtures/launch-app'

/**
 * Tabs shell S-6 (spec "Tabs", "Saved layout"; AC-25, AC-26). Every side pane is a tab: a browser is one tab of the
 * strip and keeps its own page tabs inside it, and moving or hiding its tab never reloads the page; the panes a folder
 * had in `helpers.json` before the update come back as the tabs of a right-hand group, once.
 *
 * Built app, throwaway `HOME`, neutral folders, a stand-in `claude`, and a local HTTP server that counts how many
 * times each page is requested. Requires `npm run build` first.
 */

const GATEWAY = 'dddddd11-0000-4000-8000-000000000006'
const WEB = 'dddddd21-0000-4000-8000-000000000006'

interface PiniaHost {
  __vue_app__: {
    config: { globalProperties: { $pinia: { _s: Map<string, Record<string, unknown>> } } }
  }
}

let home = ''
let bin = ''
let app: ElectronApplication
let page: Page
let server: Server
let base = ''
const hits = new Map<string, number>()
const folder = (name: string): string => join(home, 'Workspace', 'org', name)
let helpersJson = ''

function seed(): void {
  home = mkdtempSync(join(tmpdir(), 'harnu-tab-panes-'))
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
        uuid: `${sessionId.slice(0, 8)}-0000-4000-8000-0000000000f6`,
        version: '2.1.0'
      }
      writeFileSync(join(dir, `${sessionId}.jsonl`), JSON.stringify(line) + '\n')
      return { path, alias: name, addedAt: new Date().toISOString(), worktrees: [] }
    }
  )
  writeFileSync(
    join(home, 'projects.json'),
    JSON.stringify({ version: 1, projects, hiddenPaths: [] })
  )
  // The side panes `api-gateway` had before the update: a shell, a file and a browser.
  writeFileSync(join(folder('api-gateway'), 'NOTES.md'), '# Notes\n')
  helpersJson = JSON.stringify({
    version: 1,
    byWorktree: {
      [folder('api-gateway')]: {
        splitVisible: true,
        splitRatio: 0.6,
        panes: [
          { id: 'h-old-shell', type: 'shell', cwd: folder('api-gateway'), ratio: 0.34 },
          {
            id: 'h-old-notes',
            type: 'markdown',
            cwd: folder('api-gateway'),
            ratio: 0.33,
            filePath: join(folder('api-gateway'), 'NOTES.md')
          },
          {
            id: 'h-old-web',
            type: 'browser',
            cwd: folder('api-gateway'),
            ratio: 0.33,
            payload: {
              name: '',
              url: `${base}/old`,
              openedBy: 'operator',
              partition: 'operator',
              ownerSessionId: null
            }
          }
        ]
      }
    }
  })
  writeFileSync(join(home, 'helpers.json'), helpersJson)
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nif [ -t 0 ]; then exec sleep 600; fi\nexit 0\n`)
  chmodSync(join(bin, 'claude'), 0o755)
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexit 1\n')
  chmodSync(join(bin, 'docker'), 0o755)
}

async function launch(): Promise<void> {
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
}

async function quit(): Promise<void> {
  if (!app) return
  const proc = app.process()
  await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 10_000))])
  if (proc.exitCode === null) proc.kill('SIGKILL')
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

const loaded = (sessionId: string): Promise<boolean> =>
  page.evaluate((sessionId) => {
    const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
    const s = vue.config.globalProperties.$pinia._s.get('sessions')!
    return !s.foldersLoading && !!(s.findSessionById as (id: string) => unknown)(sessionId)
  }, sessionId)

async function selectFolder(name: string): Promise<void> {
  await page
    .locator(`[data-tree-folder]:has([data-folder-path="${folder(name)}"]) [data-folder-head]`)
    .first()
    .click()
}

const groups = () => page.locator('[data-dsqa-part="tab-group"]')
const tab = (id: string) => page.locator(`[data-tab][data-tab-id="${id}"]`)

/** The native page views main shows over the window, with their bounds. */
function shownViews(): Promise<Array<{ x: number; y: number; width: number; height: number }>> {
  return app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!
    return win.contentView.children
      .filter((v) => v.getVisible() && v.getBounds().width > 1 && v.getBounds().height > 1)
      .map((v) => v.getBounds())
  })
}

test.describe('side panes as tabs (tabs shell S-6)', () => {
  test.beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0]!
      hits.set(path, (hits.get(path) ?? 0) + 1)
      res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
      res.end(`<!doctype html><title>${path}</title><h1>${path}</h1>`)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    seed()
    await launch()
  })

  test.afterAll(async () => {
    await quit()
    server?.close()
    if (home) rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })

  test('old side panes are tabs after the update', async () => {
    test.setTimeout(90_000)
    await selectFolder('api-gateway')
    // The three panes are the tabs of a right-hand group, with their ids, the first one shown.
    for (const id of ['h-old-shell', 'h-old-notes', 'h-old-web'])
      await expect(tab(id)).toHaveCount(1)
    const order = await groups().evaluateAll((els) =>
      els.map((el) =>
        [...el.querySelectorAll('[data-tab]')].map((t) => t.getAttribute('data-tab-id'))
      )
    )
    expect(order[order.length - 1]).toEqual(['h-old-shell', 'h-old-notes', 'h-old-web'])
    const boxes = await groups().evaluateAll((els) => els.map((el) => el.getBoundingClientRect().x))
    expect(boxes[boxes.length - 1]).toBeGreaterThan(boxes[0]!)
    await expect(tab('h-old-shell')).toHaveAttribute('aria-selected', 'true')
    await expect(tab('h-old-shell')).toHaveAttribute('data-tab-kind', 'terminal')
    await expect(tab('h-old-notes')).toHaveAttribute('data-tab-kind', 'file')
    await expect(tab('h-old-web')).toHaveAttribute('data-tab-kind', 'browser')

    // The file reads its target again when shown.
    await tab('h-old-notes').click()
    await expect(page.getByRole('heading', { name: 'Notes' })).toBeVisible()

    // The import is recorded; `helpers.json` stays as it was on disk.
    await expect
      .poll(() => {
        try {
          const saved = JSON.parse(readFileSync(join(home, 'tab-layouts.json'), 'utf8'))
          return JSON.stringify(saved).includes('"importedHelpers":true')
        } catch {
          return false
        }
      })
      .toBe(true)
    expect(readFileSync(join(home, 'helpers.json'), 'utf8')).toBe(helpersJson)

    // Done once: a pane closed after the import does not come back.
    await tab('h-old-notes').hover()
    await tab('h-old-notes').locator('[data-tab-close]').click()
    await expect(tab('h-old-notes')).toHaveCount(0)
    await quit()
    await launch()
    await selectFolder('api-gateway')
    await expect(tab('h-old-shell')).toHaveCount(1)
    await expect(tab('h-old-notes')).toHaveCount(0)
  })

  test('a browser is one tab and keeps its pages', async () => {
    test.setTimeout(120_000)
    await call('sessions', 'select', WEB)
    await expect(page.locator(`[data-tab][data-session-id="${WEB}"]`)).toHaveAttribute(
      'aria-selected',
      'true'
    )
    const opened = (await page.evaluate(
      (url) =>
        (window as unknown as { api: { browserOpen: (p: unknown) => unknown } }).api.browserOpen(
          url
        ),
      { folder: folder('web-api'), url: `${base}/one` }
    )) as { ok: boolean; paneId: string }
    expect(opened.ok).toBe(true)
    const paneId = opened.paneId
    await call('helpers', 'addBrowserHelper', folder('web-api'), {
      paneId,
      name: '',
      url: `${base}/one`,
      openedBy: 'operator',
      partition: 'operator',
      ownerSessionId: null
    })
    await expect(tab(paneId)).toHaveAttribute('aria-selected', 'true')
    await expect.poll(() => hits.get('/one') ?? 0, { timeout: 20_000 }).toBeGreaterThan(0)

    // A second page opens inside the browser, never as a tab of the strip.
    await page.evaluate(
      ([paneId, url]) =>
        (
          window as unknown as { api: { browserTabNew: (p: string, o: unknown) => unknown } }
        ).api.browserTabNew(paneId, { url }),
      [paneId, `${base}/two`] as const
    )
    await expect.poll(() => hits.get('/two') ?? 0, { timeout: 20_000 }).toBeGreaterThan(0)
    await expect(page.locator('[data-tab][data-tab-kind="browser"]')).toHaveCount(1)
    await expect(page.locator('[data-tab]')).toHaveCount(2)
    const loads = { one: hits.get('/one'), two: hits.get('/two') }

    // Its view sits inside its group's body.
    const inside = async (): Promise<void> => {
      const group = groups().filter({ has: tab(paneId) })
      const g = (await group.boundingBox())!
      await expect
        .poll(async () => {
          const views = await shownViews()
          return (
            views.length === 1 &&
            views[0]!.x >= g.x - 1 &&
            views[0]!.y >= g.y - 1 &&
            views[0]!.x + views[0]!.width <= g.x + g.width + 1 &&
            views[0]!.y + views[0]!.height <= g.y + g.height + 1
          )
        })
        .toBe(true)
    }
    await inside()

    // Moved to a group of its own (split): the same page, not loaded again, placed in the new group.
    await groups().first().locator('[data-tab-split]').click()
    await expect(groups()).toHaveCount(2)
    await expect(groups().nth(1).locator(`[data-tab][data-tab-id="${paneId}"]`)).toHaveCount(1)
    await inside()

    // Hidden behind another tab: no page painted; shown again: back where it was, still not loaded again.
    await groups()
      .nth(1)
      .click({ position: { x: 40, y: 60 } })
    await call('helpers', 'addMemoryHelper', folder('web-api'), folder('web-api'))
    await expect.poll(async () => (await shownViews()).length).toBe(0)
    await tab(paneId).click()
    await inside()

    // A maximized neighbour covers it: nothing painted over the cover.
    await call(
      'tabs',
      'toggleMaximize',
      folder('web-api'),
      await groups().first().getAttribute('data-group-id')
    )
    await expect.poll(async () => (await shownViews()).length).toBe(0)
    await call(
      'tabs',
      'toggleMaximize',
      folder('web-api'),
      await groups().first().getAttribute('data-group-id')
    )
    await inside()

    // Another folder on screen: not painted; back: shown again.
    await selectFolder('api-gateway')
    await expect.poll(async () => (await shownViews()).length).toBe(0)
    await selectFolder('web-api')
    await inside()
    expect({ one: hits.get('/one'), two: hits.get('/two') }).toEqual(loads)

    // After a restart the browser comes back as one tab, with both addresses.
    await quit()
    const saved = readFileSync(join(home, 'tab-layouts.json'), 'utf8')
    expect(saved).toContain(`${base}/one`)
    expect(saved).toContain(`${base}/two`)
    await launch()
    await selectFolder('web-api')
    await expect(tab(paneId)).toHaveCount(1)
    await tab(paneId).click()
    await expect
      .poll(() =>
        page.evaluate((paneId) => {
          const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
          const s = vue.config.globalProperties.$pinia._s.get('browser')! as {
            states: Record<string, { tabs?: Array<{ url?: string }> }>
          }
          return (s.states[paneId]?.tabs ?? []).map((t) => t.url ?? '')
        }, paneId)
      )
      .toEqual(
        expect.arrayContaining([expect.stringContaining('/one'), expect.stringContaining('/two')])
      )
  })
})
