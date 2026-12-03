import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { execFile, execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { launchApp } from './fixtures/launch-app'

/**
 * Tabs shell S-7 (spec "Tabs" → "Opened by an agent", D-2; AC-27). What an agent opens never takes the focus, never
 * changes the active group and never covers what a group shows. The operator types in a terminal, then in a browser
 * page, each the only tab of the only group; an agent opens a file mid-typing, which splits a second group off on the
 * right (D-2). Every key arrives where it was typed, and the operator's tab is still the one its group shows.
 *
 * Built app, throwaway `HOME`, neutral folders, a stand-in `claude`. The browser case needs REAL OS input (`xdotool`
 * on the xvfb display), as `fleet-arrival.spec.ts`. Requires `npm run build` first.
 */

const PHRASE = 'the quick brown fox jumps over the lazy dog while an agent opens a tab'
const GATEWAY = 'cccccc11-0000-4000-8000-000000000007'
const WEB = 'cccccc21-0000-4000-8000-000000000007'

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
const folder = (name: string): string => join(home, 'Workspace', 'org', name)

function seed(): void {
  home = mkdtempSync(join(tmpdir(), 'harnu-agent-tabs-'))
  bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  const projects = Object.entries({ 'api-gateway': GATEWAY, 'web-api': WEB }).map(
    ([name, sessionId]) => {
      const path = folder(name)
      mkdirSync(path, { recursive: true })
      writeFileSync(join(path, 'report.md'), '# Report\n')
      const dir = join(home, '.claude', 'projects', path.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(dir, { recursive: true })
      const line = {
        type: 'user',
        message: { role: 'user', content: `Task in ${name}` },
        cwd: path,
        sessionId,
        timestamp: new Date(Date.now() - 60_000).toISOString(),
        uuid: `${sessionId.slice(0, 8)}-0000-4000-8000-0000000000f7`,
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
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nif [ -t 0 ]; then exec sleep 600; fi\nexit 0\n`)
  chmodSync(join(bin, 'claude'), 0o755)
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexit 1\n')
  chmodSync(join(bin, 'docker'), 0o755)
}

/** Call one action of a live Pinia store. Page-side only: the app's CSP forbids building a function from text. */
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

/** The agent's `open_file`: what `command-dispatch.ts` calls for the verb, stamped `origin: 'agent'`. */
function agentOpensFile(name: string): Promise<unknown> {
  const dir = folder(name)
  return call('helpers', 'addMarkdownHelper', dir, join(dir, 'report.md'), dir, {
    origin: 'agent'
  })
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

/** The tab ids of each group on screen, left to right. */
function tabsByGroup(): Promise<string[][]> {
  return groups().evaluateAll((els) =>
    els.map((el) =>
      [...el.querySelectorAll('[data-tab]')].map((t) => t.getAttribute('data-tab-id') ?? '')
    )
  )
}

const focusLabel = (): Promise<string> =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    return el ? `${el.tagName}.${el.className}#${el.id}` : 'none'
  })

/** Real OS input on the xvfb display. */
const xdo = (...args: string[]): void => {
  execFileSync('xdotool', args, { env: process.env })
}
const xdoAsync = (...args: string[]): Promise<void> =>
  new Promise((resolve, reject) =>
    execFile('xdotool', args, { env: process.env }, (err) => (err ? reject(err) : resolve()))
  )

async function screenPoint(x: number, y: number): Promise<[number, number]> {
  const b = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.getContentBounds()
  )
  return [Math.round(b.x + x), Math.round(b.y + y)]
}

test.describe('agent tabs never take the keyboard (tabs shell S-7)', () => {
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
    // A terminal is still running, so quitting asks first: stop waiting after a while.
    if (app) {
      const proc = app.process()
      await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 10_000))])
      if (proc.exitCode === null) proc.kill('SIGKILL')
    }
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
    if (home) rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })

  test('a terminal being typed in', async () => {
    test.setTimeout(90_000)
    const dir = folder('api-gateway')
    await selectFolder('api-gateway')
    const term = (await call('helpers', 'addShellHelper', dir, dir)) as string
    await expect(tab(term)).toHaveAttribute('aria-selected', 'true')
    const xterm = page.locator('.xterm').last()
    await expect(xterm).toBeVisible()
    await xterm.click()
    await page.waitForTimeout(1500) // the shell's prompt
    await page.keyboard.type('echo ')
    const before = await focusLabel()

    // The agent opens a file while the keys go in.
    const typing = page.keyboard.type(PHRASE, { delay: 45 })
    await page.waitForTimeout(600)
    const file = (await agentOpensFile('api-gateway')) as string
    await typing
    await page.keyboard.type(' > out.txt')
    await page.keyboard.press('Enter')

    expect(await focusLabel()).toBe(before)
    await expect
      .poll(() => {
        try {
          return readFileSync(join(dir, 'out.txt'), 'utf8')
        } catch {
          return ''
        }
      })
      .toBe(`${PHRASE}\n`)
    // D-2: the only group stays and keeps its terminal shown; the file is a second group on its right.
    expect(await tabsByGroup()).toEqual([[term], [file]])
    await expect(tab(term)).toHaveAttribute('aria-selected', 'true')
    await expect(tab(file)).toHaveAttribute('aria-selected', 'true')
    const boxes = await groups().evaluateAll((els) => els.map((el) => el.getBoundingClientRect().x))
    expect(boxes[1]).toBeGreaterThan(boxes[0]!)
  })

  test('a browser page in use', async () => {
    test.setTimeout(90_000)
    const dir = folder('web-api')
    await selectFolder('web-api')
    const opened = (await page.evaluate(
      (url) =>
        (window as unknown as { api: { browserOpen: (p: unknown) => unknown } }).api.browserOpen(
          url
        ),
      { folder: dir, url: `${base}/page` }
    )) as { ok: boolean; paneId: string }
    expect(opened.ok).toBe(true)
    const web = opened.paneId
    await call('helpers', 'addBrowserHelper', dir, {
      paneId: web,
      name: '',
      url: `${base}/page`,
      openedBy: 'operator',
      partition: 'operator',
      ownerSessionId: null
    })
    await expect(tab(web)).toHaveAttribute('aria-selected', 'true')
    await page.waitForTimeout(1500)
    const guest = (expr: string): Promise<unknown> =>
      app.evaluate(async ({ webContents }, expr) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith('/page'))
        return wc ? wc.executeJavaScript(expr) : '<none>'
      }, expr)
    const guestFocused = (): Promise<boolean> =>
      app.evaluate(({ webContents }) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith('/page'))
        return wc ? wc.isFocused() : false
      })

    // The operator clicks into the page and types: it is in use.
    const host = (await page.getByTestId('browser-host').last().boundingBox())!
    const [x, y] = await screenPoint(host.x + 120, host.y + 120)
    xdo('mousemove', String(x), String(y))
    xdo('click', '1')
    await page.waitForTimeout(400)
    xdo('type', '--delay', '40', 'ab')
    await expect.poll(() => guest('window.__keys')).toBe('ab')

    // The agent opens a file while the keys go in.
    const typing = xdoAsync('type', '--delay', '60', 'cdefghijklmnop')
    await page.waitForTimeout(300)
    const file = (await agentOpensFile('web-api')) as string
    await typing
    await expect.poll(() => guest('window.__keys')).toBe('abcdefghijklmnop')
    expect(await guestFocused()).toBe(true)
    expect(await tabsByGroup()).toEqual([[web], [file]])
    await expect(tab(web)).toHaveAttribute('aria-selected', 'true')
    xdo('type', '--delay', '40', 'qr')
    await expect.poll(() => guest('window.__keys')).toBe('abcdefghijklmnopqr')
  })
})
