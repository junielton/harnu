import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { execFile, execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { launchApp } from './fixtures/launch-app'
import { TEST_SHELL_ENV, quitApp, removeHome, waitForPrompt } from './fixtures/app-lifecycle'
import { connectMcp, type McpClient } from './fixtures/mcp-client'
import { realTmpdir } from '../../helpers/tmp'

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
const PORTAL = 'cccccc31-0000-4000-8000-000000000007'

/** A page that does all it can to take the keyboard: an autofocused field, `window.focus()`, again a moment later. */
const GRABBER =
  '<title>Agent</title><body><input id="i" autofocus>' +
  '<script>const grab=()=>{window.focus();document.getElementById("i").focus()};grab();setTimeout(grab,150)</script></body>'
/** A page that records every key it receives. */
const RECORDER =
  '<title>Page</title><body style="margin:0"><input id="i" style="width:100%;height:600px">' +
  '<script>window.__keys="";addEventListener("keydown",e=>{window.__keys+=e.key},true)</script></body>'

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
let mcp: McpClient
const folder = (name: string): string => join(home, 'Workspace', 'org', name)

function seed(): void {
  home = mkdtempSync(join(realTmpdir(), 'harnu-agent-tabs-'))
  bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  const projects = Object.entries({ 'api-gateway': GATEWAY, 'web-api': WEB, portal: PORTAL }).map(
    ([name, sessionId]) => {
      const path = folder(name)
      mkdirSync(path, { recursive: true })
      writeFileSync(join(path, 'report.md'), '# Report\n')
      writeFileSync(join(path, 'notes.md'), '')
      writeFileSync(join(path, 'panel.html'), GRABBER)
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
  // A session says it is up (`session-started` in its folder), then writes what its terminal received, line by line,
  // to `session-keys.txt`.
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/sh\nif [ -t 0 ]; then : > session-started; exec cat > session-keys.txt; fi\nexit 0\n`
  )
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

/** A real OS click in the middle of what `locator` draws: the window gets the OS focus, the element the keyboard. */
async function realClick(locator: ReturnType<Page['locator']>): Promise<void> {
  const box = (await locator.boundingBox())!
  const [x, y] = await screenPoint(
    box.x + Math.min(120, box.width / 2),
    box.y + Math.min(60, box.height / 2)
  )
  xdo('mousemove', String(x), String(y))
  xdo('click', '1')
  await page.waitForTimeout(300)
}

/**
 * Whether the terminal `xterm` draws holds the keyboard: its input is the app's focused element, and the app's window
 * has the OS focus, so a real key reaches it.
 */
async function terminalHasKeyboard(xterm: ReturnType<Page['locator']>): Promise<boolean> {
  const inTerminal = await xterm.evaluate(
    (el) => document.hasFocus() && !!document.activeElement && el.contains(document.activeElement)
  )
  if (!inTerminal) return false
  return app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    return !!w && w.isFocused() && w.webContents.isFocused()
  })
}

/**
 * A real click in the terminal, again until the terminal holds the keyboard (S-11 delta 2, item 5): a click that lands
 * while the layout still moves leaves the keyboard where it was (the sidebar's folder row), and keys typed then never
 * reach the terminal.
 */
async function clickUntilTerminalHasKeyboard(xterm: ReturnType<Page['locator']>): Promise<void> {
  await expect(async () => {
    if (await terminalHasKeyboard(xterm)) return
    await realClick(xterm)
    expect(await terminalHasKeyboard(xterm)).toBe(true)
  }).toPass({ timeout: 15_000 })
}

/** Whether the browser page at a url ending in `suffix` holds the keyboard. */
function pageHasKeyboard(suffix: string): Promise<boolean> {
  return app.evaluate(({ webContents }, suffix) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith(suffix))
    return !!wc && wc.isFocused()
  }, suffix)
}

/** A real click in the page, again until it holds the keyboard: as for a terminal, keys typed before then are lost. */
async function clickUntilPageHasKeyboard(
  host: ReturnType<Page['locator']>,
  suffix: string
): Promise<void> {
  await expect(async () => {
    if (await pageHasKeyboard(suffix)) return
    await realClick(host)
    expect(await pageHasKeyboard(suffix)).toBe(true)
  }).toPass({ timeout: 15_000 })
}

/**
 * 70 ms between keys, a fast person. xdotool (3.20160805) waits only half of `--delay`, hence the doubled number.
 * Typing without a pause queued keys faster than a slow runner could take them, so the window never got to the
 * agent's request and the case timed out (BUG-372).
 */
const KEY_DELAY_ARG = '140'

/**
 * Real OS keys, typed at a person's pace for as long as `work` runs; returns what was typed. Letters only, so a
 * target that wraps lines can be read back with its whitespace removed.
 */
async function typeWhile(work: () => Promise<void>): Promise<string> {
  let done = false
  let failure: unknown = null
  const running = work()
    .catch((err: unknown) => {
      failure = err
    })
    .finally(() => {
      done = true
    })
  const letters = 'abcdefghijklmnopqrstuvwxyz'
  let typed = ''
  for (let i = 0; !done; i += 1) {
    const chunk = letters.slice(i % 20, (i % 20) + 6)
    await xdoAsync('type', '--delay', KEY_DELAY_ARG, chunk)
    typed += chunk
  }
  await running
  if (failure) throw failure
  return typed
}

/**
 * An agent drives browser panes of `dir`, every one of them a page that grabs the keyboard: `browser_open` with a url,
 * a path and inline html, a tab added with `background: false`, `browser_navigate` through a redirect and a reload,
 * then the read and input verbs on each pane. The panes are closed at the end.
 */
async function agentDrivesBrowsers(dir: string): Promise<void> {
  const panes: string[] = []
  const open = async (args: Record<string, unknown>): Promise<string> => {
    const ack = await mcp.call('browser_open', { folder: dir, ...args })
    panes.push(String(ack.paneId))
    return String(ack.paneId)
  }
  try {
    const first = await open({ url: `${base}/agent` })
    await open({ path: join(dir, 'panel.html') })
    await open({ html: GRABBER, name: 'focus-probe' })
    for (const paneId of panes) {
      const snap = await mcp.call('browser_snapshot', { paneId })
      // Its answer is an image block, not JSON.
      const shot = await mcp.send('browser_screenshot', { paneId })
      expect(shot.isError, `browser_screenshot refused: ${shot.text}`).toBe(false)
      await mcp.call('browser_eval', {
        paneId,
        expression: 'window.focus(); document.getElementById("i")?.focus(); 1'
      })
      const ref = /textbox[^\n]*\[ref=(s\d+e\d+)\]/.exec(String(snap.text ?? ''))?.[1]
      if (ref) {
        // An input verb may be refused on a pane's first page (PANE_INPUT_NOT_READY); it must not take the
        // keyboard either way.
        await mcp.send('browser_fill', { paneId, fields: [{ ref, value: 'x' }] })
        await mcp.send('browser_click', { paneId, ref })
        await mcp.send('browser_type', { paneId, ref, text: 'y' })
      }
    }
    await mcp.call('browser_open', {
      folder: dir,
      paneId: first,
      url: `${base}/agent?tab=2`,
      background: false
    })
    await mcp.call('browser_navigate', {
      paneId: first,
      url: `${base}/redirect`,
      waitUntil: 'load'
    })
    await mcp.call('browser_navigate', { paneId: first, action: 'reload', waitUntil: 'load' })
    // The pane the agent just drove: still read without taking the keyboard.
    const after = await mcp.call('browser_snapshot', { paneId: first })
    // Input is ready after a reload: the input verbs work without the operator's keyboard.
    const box = /textbox[^\n]*\[ref=(s\d+e\d+)\]/.exec(String(after.text ?? ''))?.[1]
    expect(box, 'the reloaded page has its text box').toBeTruthy()
    for (const [verb, args] of [
      ['browser_click', { ref: box }],
      ['browser_type', { ref: box, text: 'q' }],
      ['browser_press', { ref: box, keys: ['End'] }]
    ] as const) {
      const ack = await mcp.send(verb, { paneId: first, ...args })
      expect(ack.isError, `${verb} refused: ${ack.text}`).toBe(false)
    }
    const typedInPage = await mcp.call('browser_eval', {
      paneId: first,
      expression: 'document.getElementById("i").value'
    })
    expect(typedInPage.value).toBe('q')
    const shot = await mcp.send('browser_screenshot', { paneId: first })
    expect(shot.isError, `browser_screenshot refused: ${shot.text}`).toBe(false)
    await mcp.call('browser_eval', { paneId: first, expression: 'window.focus(); 1' })
  } finally {
    for (const paneId of panes) await mcp.send('browser_close', { paneId })
  }
}

/** A file's text, or '' while it does not exist yet. */
function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

/** What `target` shows, whitespace removed: an editor wraps long lines. */
const flat = async (target: ReturnType<Page['locator']>): Promise<string> =>
  (await target.innerText()).replace(/\s/g, '')

async function screenPoint(x: number, y: number): Promise<[number, number]> {
  const b = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.getContentBounds()
  )
  return [Math.round(b.x + x), Math.round(b.y + y)]
}

test.describe('agent tabs never take the keyboard (tabs shell S-7)', () => {
  test.beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url?.startsWith('/redirect')) {
        res.statusCode = 302
        res.setHeader('Location', '/agent?from=redirect')
        res.end()
        return
      }
      res.setHeader('Content-Type', 'text/html')
      res.end(req.url?.startsWith('/agent') ? GRABBER : RECORDER)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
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
    await expect.poll(() => loaded(WEB), { timeout: 20_000 }).toBe(true)
    const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true })
    while ((await dismiss.count()) > 0) await dismiss.first().click()

    // The agent's side: Harnu's MCP server, as a session reaches it.
    const status = (await page.evaluate(() =>
      (
        window as unknown as { api: { mcpSetEnabled(v: boolean): Promise<unknown> } }
      ).api.mcpSetEnabled(true)
    )) as { enabled: boolean; port: number }
    expect(status.enabled).toBe(true)
    const cfg = JSON.parse(readFileSync(join(home, 'harnu.mcp.json'), 'utf8')) as {
      mcpServers: Record<string, { headers?: Record<string, string> }>
    }
    const token = String(cfg.mcpServers.harnu?.headers?.Authorization ?? '').replace(/^Bearer /, '')
    mcp = await connectMcp(status.port, token)
  })

  test.afterAll(async () => {
    // A terminal is still running, so quitting asks first: stop waiting after a while.
    await quitApp(app)
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
    removeHome(home)
  })

  test('a terminal being typed in', async () => {
    test.setTimeout(90_000)
    const dir = folder('api-gateway')
    await selectFolder('api-gateway')
    const term = (await call('helpers', 'addShellHelper', dir, dir)) as string
    await expect(tab(term)).toHaveAttribute('aria-selected', 'true')
    const xterm = page.locator('.xterm').last()
    await expect(xterm).toBeVisible()
    await waitForPrompt(xterm)
    await xterm.click()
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
    const guest = (expr: string): Promise<unknown> =>
      app.evaluate(async ({ webContents }, expr) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith('/page'))
        return wc ? wc.executeJavaScript(expr) : '<none>'
      }, expr)
    // The page is loaded and its key recorder is in place.
    await expect.poll(() => guest('window.__keys'), { timeout: 20_000 }).toBe('')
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

  test.describe('an agent driving browser panes never takes the keyboard (AC-27)', () => {
    const dir = (): string => folder('portal')

    test('a session being typed in', async () => {
      test.setTimeout(120_000)
      await selectFolder('portal')
      await call('sessions', 'select', PORTAL)
      // From then on the session's terminal holds every key typed, even before it reads them.
      await expect
        .poll(() => existsSync(join(dir(), 'session-started')), { timeout: 20_000 })
        .toBe(true)
      const xterm = page.locator('.xterm:visible').first()
      await expect(xterm).toBeVisible()
      await clickUntilTerminalHasKeyboard(xterm)
      const typed = await typeWhile(() => agentDrivesBrowsers(dir()))
      xdo('key', 'Return')
      await expect.poll(() => readText(join(dir(), 'session-keys.txt'))).toBe(`${typed}\n`)
    })

    test('a terminal being typed in', async () => {
      test.setTimeout(120_000)
      await selectFolder('portal')
      const term = (await call('helpers', 'addShellHelper', dir(), dir())) as string
      await expect(tab(term)).toHaveAttribute('aria-selected', 'true')
      const xterm = page.locator('.xterm:visible').first()
      await waitForPrompt(xterm)
      await clickUntilTerminalHasKeyboard(xterm)
      xdo('type', 'echo ')
      const typed = await typeWhile(() => agentDrivesBrowsers(dir()))
      xdo('type', ' > keys.txt')
      xdo('key', 'Return')
      await expect.poll(() => readText(join(dir(), 'keys.txt'))).toBe(`${typed}\n`)
    })

    test('another browser page being typed in', async () => {
      test.setTimeout(120_000)
      await selectFolder('portal')
      const opened = (await page.evaluate(
        (url) =>
          (window as unknown as { api: { browserOpen: (p: unknown) => unknown } }).api.browserOpen(
            url
          ),
        { folder: dir(), url: `${base}/op` }
      )) as { ok: boolean; paneId: string }
      expect(opened.ok).toBe(true)
      await call('helpers', 'addBrowserHelper', dir(), {
        paneId: opened.paneId,
        name: '',
        url: `${base}/op`,
        openedBy: 'operator',
        partition: 'operator',
        ownerSessionId: null
      })
      await expect(tab(opened.paneId)).toHaveAttribute('aria-selected', 'true')
      const keys = (): Promise<unknown> =>
        app.evaluate(async ({ webContents }) => {
          const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith('/op'))
          return wc ? wc.executeJavaScript('window.__keys') : '<none>'
        })
      await expect.poll(keys, { timeout: 20_000 }).toBe('')
      await clickUntilPageHasKeyboard(page.getByTestId('browser-host').last(), '/op')
      const typed = await typeWhile(() => agentDrivesBrowsers(dir()))
      await expect.poll(keys, { timeout: 10_000 }).toBe(typed)
    })

    test('a file being edited', async () => {
      test.setTimeout(120_000)
      await selectFolder('portal')
      const file = (await call(
        'helpers',
        'addMarkdownHelper',
        dir(),
        join(dir(), 'notes.md'),
        dir(),
        {
          initialMode: 'edit'
        }
      )) as string
      await expect(tab(file)).toHaveAttribute('aria-selected', 'true')
      const editor = page.locator('.cm-content:visible').first()
      await expect(editor).toBeVisible()
      await realClick(editor)
      const typed = await typeWhile(() => agentDrivesBrowsers(dir()))
      await expect.poll(() => flat(editor), { timeout: 10_000 }).toContain(typed)
    })
  })
})
