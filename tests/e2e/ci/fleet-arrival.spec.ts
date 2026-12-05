import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { launchApp } from './fixtures/launch-app'
import { TEST_SHELL_ENV, quitApp, removeHome, waitForPrompt } from './fixtures/app-lifecycle'
import { realTmpdir } from '../../helpers/tmp'

/**
 * Tabs shell S-4 (spec "The Fleet" → "Opens by itself", "Keyboard focus"; AC-16, AC-17). The Fleet panel
 * opens by itself for a session that fails or gets stuck, never for one that needs input (BUG-2, spec
 * `2026-12-04-needs-you-owns-input` AC-12: Needs you owns those). It opens while the operator types: in a terminal, an editor and a dialog the text arrives whole and
 * the focus never moves; over a browser page in use no key reaches anything but that page, and a click on
 * the covered page closes the panel and gives the page the keyboard back.
 *
 * Built app, throwaway `HOME`, neutral folders. The browser case needs REAL OS input: a native page is a
 * separate webContents that CDP input on the app cannot reach, and only the OS routes a key to the focused
 * one. `xdotool` drives the xvfb display (CI installs it). Requires `npm run build` first.
 */

const PHRASE = 'the quick brown fox jumps over the lazy dog while the fleet opens by itself'

const id = (n: number): string => `bbbbbb${String(n).padStart(2, '0')}-0000-4000-8000-000000000002`
/** The session of the folder on screen, and five of another folder nobody is looking at. */
const OWN = id(0)
const AWAY = [id(1), id(2), id(3), id(4), id(5)]

/** The page-side handles: the app's Pinia, and what `watchTyping` records. */
interface PiniaHost {
  __vue_app__: {
    config: { globalProperties: { $pinia: { _s: Map<string, Record<string, unknown>> } } }
  }
}
interface Probe {
  __lastKeyAt: number
  __panelAt: number
  __appKeys: string
  __typingWatch?: boolean
}

let home = ''
let app: ElectronApplication
let page: Page
let server: Server
let base = ''
const folder = (name: string): string => join(home, 'Workspace', 'org', name)

function seed(): void {
  home = mkdtempSync(join(realTmpdir(), 'harnu-fleet-arrival-'))
  const sessions: Record<string, string[]> = { 'api-gateway': [OWN], 'web-api': AWAY, portal: [] }
  const projects = Object.entries(sessions).map(([name, ids]) => {
    const path = folder(name)
    mkdirSync(path, { recursive: true })
    const dir = join(home, '.claude', 'projects', path.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    for (const sessionId of ids) {
      const line = {
        type: 'user',
        message: { role: 'user', content: `Work in ${name}` },
        cwd: path,
        sessionId,
        timestamp: new Date().toISOString(),
        uuid: `${sessionId.slice(0, 8)}-0000-4000-8000-0000000000f2`,
        version: '2.1.0'
      }
      writeFileSync(join(dir, `${sessionId}.jsonl`), JSON.stringify(line) + '\n')
    }
    return { path, alias: name, addedAt: new Date().toISOString(), worktrees: [] }
  })
  writeFileSync(join(folder('api-gateway'), 'notes.md'), '# Notes\n')
  writeFileSync(
    join(home, 'projects.json'),
    JSON.stringify({ version: 1, projects, hiddenPaths: [] })
  )
}

/**
 * Call one action of a live Pinia store (`window.__vue_app__`'s `$pinia`). Page-side code only: the app's
 * CSP forbids building a function from text.
 */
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

async function setTask(sessionId: string, taskState: string | undefined): Promise<void> {
  await page.evaluate(
    ([sessionId, taskState]) => {
      const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
      const s = vue.config.globalProperties.$pinia._s.get('sessions')!
      const find = s.findSessionById as (id: string) => { taskState?: string }
      find(sessionId).taskState = taskState
    },
    [sessionId, taskState] as const
  )
}

const loaded = (sessionId: string): Promise<boolean> =>
  page.evaluate((sessionId) => {
    const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
    const s = vue.config.globalProperties.$pinia._s.get('sessions')!
    return !s.foldersLoading && !!(s.findSessionById as (id: string) => unknown)(sessionId)
  }, sessionId)

const panel = () => page.locator('[data-fleet-panel]')

async function selectFolder(name: string): Promise<void> {
  await page
    .locator(`[data-tree-folder]:has([data-folder-path="${folder(name)}"]) [data-folder-head]`)
    .first()
    .click()
}

/** Record, in the app, the last key it saw and when the panel appeared. */
async function watchTyping(): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as Probe
    w.__lastKeyAt = 0
    w.__panelAt = 0
    w.__appKeys = ''
    if (!w.__typingWatch) {
      w.__typingWatch = true
      window.addEventListener(
        'keydown',
        (e) => {
          w.__lastKeyAt = performance.now()
          w.__appKeys += e.key
        },
        true
      )
      new MutationObserver(() => {
        if (!w.__panelAt && document.querySelector('[data-fleet-panel]')) {
          w.__panelAt = performance.now()
        }
      }).observe(document.body, { childList: true, subtree: true })
    }
  })
}

/**
 * Type PHRASE where the focus is; a session of another folder stops while the keys go in. Returns the
 * focused element before and after, as a label, and whether the panel appeared mid-typing.
 */
async function typeThroughArrival(
  sessionId: string
): Promise<{ before: string; after: string; midTyping: boolean }> {
  await call('ui', 'closeFleetPanel')
  await watchTyping()
  const label = (): Promise<string> =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      return el ? `${el.tagName}.${el.className}#${el.id}` : 'none'
    })
  const before = await label()
  const typing = page.keyboard.type(PHRASE, { delay: 45 })
  await page.waitForTimeout(400)
  await setTask(sessionId, 'failed')
  await typing
  await expect(panel()).toBeVisible()
  const after = await label()
  const midTyping = await page.evaluate(() => {
    const w = window as unknown as Probe
    return w.__panelAt > 0 && w.__panelAt < w.__lastKeyAt
  })
  return { before, after, midTyping }
}

/** Real OS input on the xvfb display. */
const xdo = (...args: string[]): void => {
  execFileSync('xdotool', args, { env: process.env })
}

async function screenPoint(x: number, y: number): Promise<[number, number]> {
  const b = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.getContentBounds()
  )
  return [Math.round(b.x + x), Math.round(b.y + y)]
}

test.describe('the Fleet opens by itself (tabs shell S-4)', () => {
  test.beforeAll(async () => {
    server = createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html')
      res.end(
        '<title>Page</title><body style="margin:0"><input id="i" style="width:100%;height:600px">' +
          '<script>window.__keys="";addEventListener("keydown",e=>{window.__keys+=e.key},true)</script></body>'
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    seed()
    app = await launchApp({ userData: home, env: TEST_SHELL_ENV })
    page = await app.firstWindow()
    await expect(page.locator('[data-folder-head]').first()).toBeVisible()
    await expect.poll(() => loaded(AWAY[0])).toBe(true)
    // The startup backlog only colours the icon: wait out the boot settle (10 s) before any arrival.
    await page.waitForTimeout(11_000)
    // Startup notices are layers over the window: dismiss them.
    const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true })
    while ((await dismiss.count()) > 0) await dismiss.first().click()
  })

  test.afterAll(async () => {
    // The terminal of the first test is still running, so quitting asks first: stop waiting after a while.
    await quitApp(app)
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
    removeHome(home)
  })

  test('typing is not interrupted', async () => {
    test.setTimeout(120_000)
    await selectFolder('api-gateway')

    await test.step('a terminal', async () => {
      await call('helpers', 'addShellHelper', folder('api-gateway'), folder('api-gateway'))
      const term = page.locator('.xterm').last()
      await expect(term).toBeVisible()
      await waitForPrompt(term)
      await term.click()
      await page.keyboard.type('echo ')
      const r = await typeThroughArrival(AWAY[0])
      await page.keyboard.type(' > out.txt')
      await page.keyboard.press('Enter')
      expect(r.midTyping).toBe(true)
      expect(r.after).toBe(r.before)
      await expect
        .poll(() => {
          try {
            return readFileSync(join(folder('api-gateway'), 'out.txt'), 'utf8')
          } catch {
            return ''
          }
        })
        .toBe(`${PHRASE}\n`)
    })

    await test.step('an editor', async () => {
      const dir = folder('api-gateway')
      await call('helpers', 'addMarkdownHelper', dir, join(dir, 'notes.md'), dir, {
        initialMode: 'edit'
      })
      const editor = page.locator('.code-editor .cm-content').last()
      await expect(editor).toBeVisible()
      await editor.click()
      await page.keyboard.press('Control+End')
      await page.keyboard.press('Enter')
      const r = await typeThroughArrival(AWAY[1])
      expect(r.midTyping).toBe(true)
      expect(r.after).toBe(r.before)
      await expect(editor).toContainText(PHRASE)
    })

    await test.step('a dialog', async () => {
      await call('ui', 'openDialog', 'addFolder')
      const input = page.locator('#add-folder-alias')
      await expect(input).toBeVisible()
      await input.click()
      const r = await typeThroughArrival(AWAY[2])
      expect(r.midTyping).toBe(true)
      expect(r.after).toBe(r.before)
      await expect(input).toHaveValue(PHRASE)
      await page.keyboard.press('Escape')
    })
  })

  test('needs input leaves the panel closed', async () => {
    await call('ui', 'closeFleetPanel')
    // A session nobody is looking at asks the operator something: Needs you owns it, the panel stays shut.
    await call('sessions', 'applyTaskState', AWAY[4], 'needs-input')
    await page.waitForTimeout(3_000)
    await expect(panel()).toHaveCount(0)
    // The same session fails: that opens it.
    await call('sessions', 'applyTaskState', AWAY[4], 'failed')
    await expect(panel()).toBeVisible({ timeout: 3_000 })
    await call('ui', 'closeFleetPanel')
  })

  test('opens over a browser page in use', async () => {
    test.setTimeout(120_000)
    await call('ui', 'closeFleetPanel')
    await selectFolder('portal')
    // The Folder View has no strip (tabs shell S-10): a terminal gives the folder one, then its `+` opens the browser.
    await page.locator('[data-test="folder-view-terminal"]').click()
    await page.locator('[data-strip-menu-trigger="new"]:visible').first().click()
    await page.getByRole('menuitem', { name: 'Browser' }).click()
    const pane = page.getByTestId('browser-pane').last()
    const address = pane.getByTestId('browser-address')
    await expect(address).toBeVisible()
    // Tabs shell S-6: the browser is a tab that fills its group; there is no pane header to expand it from.
    await address.fill(`${base}/page`)
    await address.press('Enter')
    const guestKeys = (): Promise<string> =>
      app.evaluate(async ({ webContents }) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.getURL().endsWith('/page'))
        return guest ? ((await guest.executeJavaScript('window.__keys')) as string) : '<none>'
      })
    // The page is loaded and its key recorder is in place.
    await expect.poll(guestKeys, { timeout: 20_000 }).toBe('')

    // The operator clicks into the page and types: it is in use.
    const host = (await pane.getByTestId('browser-host').boundingBox())!
    const [x, y] = await screenPoint(host.x + 120, host.y + 120)
    xdo('mousemove', String(x), String(y))
    xdo('click', '1')
    await page.waitForTimeout(400)
    xdo('type', '--delay', '40', 'ab')
    await expect.poll(guestKeys).toBe('ab')

    // A session nobody is looking at fails, through the same entry a hook event takes (it raises its
    // toast too): the panel opens over the page, which freezes.
    await watchTyping()
    await call('sessions', 'applyTaskState', AWAY[3], 'failed')
    await expect(panel()).toBeVisible({ timeout: 2_000 })
    await expect(pane.getByTestId('browser-frozen')).toBeVisible()
    // The freeze ends when the page's view hides, and with it the page's keyboard.
    const guestFocused = (): Promise<boolean> =>
      app.evaluate(({ webContents }) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.getURL().endsWith('/page'))
        return guest ? guest.isFocused() : true
      })
    await expect.poll(guestFocused).toBe(false)

    // Keys typed while the page is a still picture reach nothing: not the page, not the app.
    xdo('type', '--delay', '40', 'cd')
    await page.waitForTimeout(500)
    expect(await page.evaluate(() => (window as unknown as Probe).__appKeys)).toBe('')
    expect(await guestKeys()).toBe('ab')
    await expect(panel()).toBeVisible()

    // A click on the covered page closes the panel and gives the page the keyboard back.
    xdo('mousemove', String(x), String(y))
    xdo('click', '1')
    await expect(panel()).toHaveCount(0)
    await expect(pane.getByTestId('browser-frozen')).toHaveCount(0)
    await expect.poll(guestFocused).toBe(true)
    xdo('type', '--delay', '40', 'ef')
    await expect.poll(guestKeys).toBe('abef')
    expect(await page.evaluate(() => (window as unknown as Probe).__appKeys)).toBe('')
  })
})
