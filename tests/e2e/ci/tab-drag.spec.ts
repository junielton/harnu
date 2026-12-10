import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { launchApp } from './fixtures/launch-app'
import { TEST_SHELL_ENV, quitApp, removeHome, waitForPrompt } from './fixtures/app-lifecycle'
import { realTmpdir } from '../../helpers/tmp'

/**
 * Tabs shell S-11 (spec "Tabs", AC-39, AC-40, AC-43). A tab drags to another place in its strip, to another group
 * and to an edge of a group to split it, with the landing place drawn before the drop, also over a terminal, over a
 * browser page and in a scrolled strip. A drag that ends by Esc, outside the window or by losing the window focus
 * changes nothing and leaves nothing drawn. A middle click closes a tab and pastes nothing anywhere.
 *
 * Built app, throwaway `HOME`, neutral folders, a stand-in `claude` that keeps what is typed into it. The pointer is
 * the REAL OS pointer (`xdotool` on the xvfb display): a browser page is a native view that CDP input on the app
 * never reaches. Requires `npm run build` first.
 */

const id = (folder: number, n: number): string =>
  `dddddd${folder.toString(16)}${n.toString(16)}-0000-4000-8000-000000000011`
const GATEWAY = [1, 2, 3].map((n) => id(1, n))
const WEB = [1].map((n) => id(2, n))
/** Twelve sessions, enough to overflow one strip. */
const PORTAL = Array.from({ length: 12 }, (_, n) => id(3, n))
const EXAMPLE = [1, 2].map((n) => id(4, n))
const DOCS = [1, 2, 3].map((n) => id(5, n))
/** The F6 test's own folder: one session, and a page beside it. */
const CONSOLE = [1].map((n) => id(6, n))
/** The close-key test's own folder. */
const ADMIN = [1, 2].map((n) => id(7, n))
/** Delta 1's folder: a session the keyboard comes back to after its page is closed. */
const SHOP = [1].map((n) => id(8, n))
/** Delta 1 item 7's folder: a page the strip menu gives the keyboard back to. */
const STORE = [1].map((n) => id(9, n))
/** Delta 2's folder: a page closed with another page next to it. */
const MALL = [1].map((n) => id(0xa, n))
/** Delta 2 item 2's folder: a shortcut pressed in a page opens something to type in. */
const PLAZA = [1].map((n) => id(0xb, n))
/** Delta 3 item 4's folder: a tooltip shows over a page being typed in. */
const ARCADE = [1].map((n) => id(0xc, n))
/** Delta 3 item 5's folder: pages opened while a layer covers the group. */
const GALLERY = [1].map((n) => id(0xd, n))
/** Delta 4 item 1's folder: tooltips around the page that holds the keyboard. */
const TIPS = [1].map((n) => id(0xe, n))
/** Delta 5's folder: a terminal in one group, two pages in another. */
const DEPOT = [1].map((n) => id(0xf, n))
/** Delta 5's restart variant: the same, on its own. */
const YARD = [1].map((n) => id(0xe, n + 1))
/** Delta 5 item 3's folder: what a person does still moves the keyboard and the active group. */
const WHARF = [1].map((n) => id(0xf, n + 1))

const PROBE = 'PASTE-PROBE-7f3a'

interface PiniaHost {
  __vue_app__: {
    config: { globalProperties: { $pinia: { _s: Map<string, Record<string, unknown>> } } }
  }
}

interface LayoutJson {
  root: unknown
  activeGroupId: string
  groups: Record<string, { tabOrder: string[]; activeTabId: string | null }>
  tabs: Record<string, { kind: string; target?: string }>
}

let home = ''
let bin = ''
let app: ElectronApplication
let page: Page
let server: Server
let base = ''
const hits = new Map<string, number>()
const pageKeys: string[] = []
/** The keys each keys page received, by its path (`/keys`, `/keys/a`, ...). */
const keysBy = new Map<string, string[]>()
const keysOf = (path: string): string => (keysBy.get(path) ?? []).join('')

/**
 * BUG-322: the longest a page may take to get the keyboard after the page in front of it closes. Letters typed before
 * it holds the keyboard may be lost (the known limit, PR #438), never sent elsewhere, so a test that wants every letter
 * waits for that fact, then types. Measured on a 3-core run, 20 runs: a page gets it 25 to 126 ms after the close, a
 * terminal 69 to 125 ms, a page after a layer's Esc 26 to 38 ms. 2 s is about 16 times the slowest, room for a CI
 * runner several times slower, and still a bound a person would call broken if the keyboard took longer.
 */
const KEYBOARD_AFTER_CLOSE_MS = 2_000
/** The page whose address ends with `path` holds the keyboard: main's own word (its web contents is focused). */
const pageHolds = (path: string): Promise<boolean> =>
  app.evaluate(
    ({ webContents }, p) =>
      webContents.getAllWebContents().some((w) => w.getURL().endsWith(p) && w.isFocused()),
    path
  )
/** A terminal holds the keyboard: the app's window has it and a terminal's input is the focused element. */
const terminalHolds = async (): Promise<boolean> =>
  (await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().some((w) => w.webContents.isFocused())
  )) &&
  (await page.evaluate(
    () => document.activeElement?.classList.contains('xterm-helper-textarea') ?? false
  ))
/**
 * Waits until `holds` is true, at most KEYBOARD_AFTER_CLOSE_MS after `since` (the moment of the close), and returns
 * how long it took. Fails when the keyboard never comes, or comes too late.
 */
async function keyboardBackWithin(
  holds: () => Promise<boolean>,
  since: number,
  what: string
): Promise<number> {
  await expect
    .poll(holds, {
      message: `${what}: the keyboard is back within ${KEYBOARD_AFTER_CLOSE_MS} ms of the close`,
      timeout: Math.max(1, KEYBOARD_AFTER_CLOSE_MS - (Date.now() - since)),
      intervals: [10]
    })
    .toBe(true)
  const took = Date.now() - since
  console.log(`[keyboard-after-close] ${what} ${took} ms`)
  return took
}
const folder = (name: string): string => join(home, 'Workspace', 'org', name)

function seed(): void {
  home = mkdtempSync(join(realTmpdir(), 'harnu-tab-drag-'))
  bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  const sessions: Record<string, string[]> = {
    'api-gateway': GATEWAY,
    'web-api': WEB,
    portal: PORTAL,
    'example-web': EXAMPLE,
    'docs-site': DOCS,
    'web-console': CONSOLE,
    'admin-panel': ADMIN,
    'web-shop': SHOP,
    'web-store': STORE,
    'web-mall': MALL,
    'web-plaza': PLAZA,
    'web-arcade': ARCADE,
    'web-gallery': GALLERY,
    'web-tips': TIPS,
    'web-depot': DEPOT,
    'web-yard': YARD,
    'web-wharf': WHARF
  }
  const projects = Object.entries(sessions).map(([name, ids]) => {
    const path = folder(name)
    mkdirSync(path, { recursive: true })
    const dir = join(home, '.claude', 'projects', path.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    ids.forEach((sessionId, i) => {
      const line = {
        type: 'user',
        message: { role: 'user', content: `Task ${i + 1} in ${name}` },
        cwd: path,
        sessionId,
        timestamp: new Date(Date.now() - (ids.length - i) * 60_000).toISOString(),
        uuid: `${sessionId.slice(0, 8)}-0000-4000-8000-0000000000f6`,
        version: '2.1.0'
      }
      writeFileSync(join(dir, `${sessionId}.jsonl`), JSON.stringify(line) + '\n')
    })
    return { path, alias: name, addedAt: new Date().toISOString(), worktrees: [] }
  })
  writeFileSync(
    join(home, 'projects.json'),
    JSON.stringify({ version: 1, projects, hiddenPaths: [] })
  )
  // A stand-in `claude`: it records how it was started, then keeps every line typed into it in `typed-<session>.log`.
  writeFileSync(
    join(bin, 'claude'),
    [
      '#!/bin/sh',
      'echo "$*" >> "$HOME/claude-calls.log"',
      'sid=$(echo "$*" | grep -o "[0-9a-f]\\{8\\}-0000-4000-8000-[0-9a-f]\\{12\\}" | head -n 1)',
      'if [ -t 0 ]; then exec cat >> "$HOME/typed-$sid.log"; fi',
      'exit 0',
      ''
    ].join('\n')
  )
  chmodSync(join(bin, 'claude'), 0o755)
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexit 1\n')
  chmodSync(join(bin, 'docker'), 0o755)
}

const typedLog = (sessionId: string): string => {
  const p = join(home, `typed-${sessionId}.log`)
  return existsSync(p) ? readFileSync(p, 'utf8') : ''
}
const starts = (sessionId: string): number => {
  const p = join(home, 'claude-calls.log')
  return existsSync(p) ? readFileSync(p, 'utf8').split(sessionId).length - 1 : 0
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

function storeValue<T>(store: string, key: string): Promise<T> {
  return page.evaluate(
    ([store, key]) => {
      const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
      const s = vue.config.globalProperties.$pinia._s.get(store)!
      return JSON.parse(JSON.stringify(s[key])) as unknown
    },
    [store, key] as const
  ) as Promise<T>
}

const layoutOf = async (name: string): Promise<LayoutJson> =>
  (await storeValue<Record<string, LayoutJson>>('tabs', 'layouts'))[folder(name)]!

const loaded = (sessionId: string): Promise<boolean> =>
  page.evaluate((sessionId) => {
    const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
    const s = vue.config.globalProperties.$pinia._s.get('sessions')!
    return !s.foldersLoading && !!(s.findSessionById as (id: string) => unknown)(sessionId)
  }, sessionId)

const tabOf = (sessionId: string): Locator =>
  page.locator(`[data-tab][data-session-id="${sessionId}"]`)
const groups = (): Locator => page.locator('[data-tab-layout] [data-group-id]')
const drop = (): Locator => page.locator('[data-tab-drop]')
/** The session ids of a group's strip, in order. */
const stripOf = (group: Locator): Promise<string[]> =>
  group
    .locator('[data-tab]')
    .evaluateAll((els) =>
      els.map(
        (el) => (el as HTMLElement).dataset.sessionId ?? (el as HTMLElement).dataset.tabId ?? ''
      )
    )

async function openSession(sessionId: string): Promise<void> {
  await call('sessions', 'select', sessionId)
  await expect(tabOf(sessionId)).toHaveAttribute('aria-selected', 'true')
}

/**
 * F6 by its keycode. This xdotool (3.20160805) wraps a function key named by keysym in Alt_L, so the app would see
 * Alt+F6 (measured with `xev` on xvfb); keycode 72 is the plain key on the xvfb keymap.
 */
const F6 = '72'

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

async function centre(l: Locator): Promise<{ x: number; y: number }> {
  const b = (await l.boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}

/** Move the OS pointer in small steps, so the app sees a path and not a jump. */
async function glide(
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps = 12
): Promise<void> {
  for (let i = 1; i <= steps; i++) {
    const [x, y] = await screenPoint(
      from.x + ((to.x - from.x) * i) / steps,
      from.y + ((to.y - from.y) * i) / steps
    )
    xdo('mousemove', String(x), String(y))
    await page.waitForTimeout(16)
  }
}

/**
 * Press on `from`, glide to `to`, and hand back before the release: the caller checks what is drawn, then calls the
 * returned function to release.
 */
async function press(
  from: { x: number; y: number },
  to: { x: number; y: number }
): Promise<() => Promise<void>> {
  const [x, y] = await screenPoint(from.x, from.y)
  xdo('mousemove', String(x), String(y))
  await page.waitForTimeout(50)
  xdo('mousedown', '1')
  await glide(from, to)
  return async () => {
    xdo('mouseup', '1')
    await page.waitForTimeout(150)
  }
}

async function dragTo(
  from: { x: number; y: number },
  to: { x: number; y: number },
  expectDrawn: Record<string, string>
): Promise<void> {
  const release = await press(from, to)
  await expect(drop()).toBeVisible()
  for (const [k, v] of Object.entries(expectDrawn)) await expect(drop()).toHaveAttribute(k, v)
  await release()
  await expect(drop()).toHaveCount(0)
}

/** A point inside a body, as a share of its width and height. */
async function bodyPoint(
  group: Locator,
  fx: number,
  fy: number
): Promise<{ x: number; y: number }> {
  const b = (await group.locator('[data-tab-body]').boundingBox())!
  return { x: b.x + b.width * fx, y: b.y + b.height * fy }
}

async function openBrowser(name: string, path: string): Promise<string> {
  const opened = (await page.evaluate(
    (args) =>
      (window as unknown as { api: { browserOpen: (p: unknown) => unknown } }).api.browserOpen(
        args
      ),
    { folder: folder(name), url: `${base}${path}` }
  )) as { ok: boolean; paneId: string }
  expect(opened.ok).toBe(true)
  await call('helpers', 'addBrowserHelper', folder(name), {
    paneId: opened.paneId,
    name: '',
    url: `${base}${path}`,
    openedBy: 'operator',
    partition: 'operator',
    ownerSessionId: null
  })
  await expect(page.locator(`[data-tab][data-tab-id="${opened.paneId}"]`)).toHaveAttribute(
    'aria-selected',
    'true'
  )
  await expect.poll(() => hits.get(path) ?? 0, { timeout: 20_000 }).toBeGreaterThan(0)
  return opened.paneId
}

test.describe('tabs move by mouse (tabs shell S-11)', () => {
  test.beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://probe')
      const path = url.pathname
      hits.set(path, (hits.get(path) ?? 0) + 1)
      // AC-42: the keys page reports every key it receives, and which keys page it is.
      if (path.startsWith('/k/')) {
        const key = decodeURIComponent(path.slice(3))
        pageKeys.push(key)
        const from = url.searchParams.get('from') ?? ''
        keysBy.set(from, [...(keysBy.get(from) ?? []), key])
        res.end('')
        return
      }
      res.setHeader('Content-Type', 'text/html')
      // A page that takes 1.5 s to arrive: it stays loading meanwhile.
      if (path.startsWith('/slow/')) {
        setTimeout(
          () => res.end(`<title>Slow</title><body style="background:#cde">slow</body>`),
          1_500
        )
        return
      }
      if (path === '/keys' || path.startsWith('/keys/')) {
        res.end(
          `<title>Keys</title><body style="margin:0;background:#cde"><h1>keys</h1><script>` +
            // One report at a time, so the keys arrive in the order they were typed.
            `let q = Promise.resolve(); addEventListener('keydown', (e) => { q = q.then(() => ` +
            `fetch('/k/' + encodeURIComponent(e.key) + '?from=' + encodeURIComponent(location.pathname))) })` +
            `</script></body>`
        )
        return
      }
      res.end(
        `<title>Page ${path}</title><body style="margin:0;background:#cde"><h1>${path}</h1></body>`
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    seed()
    app = await launchApp({
      userData: home,
      env: { PATH: `${bin}:${process.env.PATH ?? ''}`, ...TEST_SHELL_ENV }
    })
    page = await app.firstWindow()
    // Room on the screen right of and under the window, for a release outside it.
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]!
      w.setPosition(0, 0)
      w.setContentSize(1100, 760)
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.locator('[data-folder-head]').first()).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => loaded(PORTAL[11]!), { timeout: 20_000 }).toBe(true)
    const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true })
    while ((await dismiss.count()) > 0) await dismiss.first().click()
  })

  test.afterAll(async () => {
    if (app) await quitApp(app)
    await new Promise<void>((resolve) => server?.close(() => resolve()))
    removeHome(home)
  })

  test('drag reorders, moves and splits', async () => {
    test.setTimeout(180_000)
    for (const s of GATEWAY) await openSession(s)
    await expect(groups()).toHaveCount(1)
    const g1 = groups().first()
    expect(await stripOf(g1)).toEqual(GATEWAY)

    // Inside its strip: the first tab after the last one.
    const last = (await tabOf(GATEWAY[2]!).boundingBox())!
    await dragTo(
      await centre(tabOf(GATEWAY[0]!)),
      { x: last.x + last.width - 6, y: last.y + last.height / 2 },
      { 'data-kind': 'strip' }
    )
    expect(await stripOf(g1)).toEqual([GATEWAY[1], GATEWAY[2], GATEWAY[0]])

    // To the right edge of the group, over the terminal it shows: a new group on the right.
    await dragTo(await centre(tabOf(GATEWAY[1]!)), await bodyPoint(g1, 0.95, 0.5), {
      'data-kind': 'edge',
      'data-edge': 'right'
    })
    await expect(groups()).toHaveCount(2)
    expect(await stripOf(groups().nth(1))).toEqual([GATEWAY[1]])

    // Into another group's strip.
    const strip2 = (await groups().nth(1).locator('[data-tab-list]').boundingBox())!
    await dragTo(
      await centre(tabOf(GATEWAY[0]!)),
      { x: strip2.x + strip2.width - 4, y: strip2.y + strip2.height / 2 },
      { 'data-kind': 'strip' }
    )
    expect(await stripOf(groups().nth(1))).toEqual([GATEWAY[1], GATEWAY[0]])

    // To the bottom edge of the right group: it splits down.
    await dragTo(await centre(tabOf(GATEWAY[0]!)), await bodyPoint(groups().nth(1), 0.5, 0.95), {
      'data-kind': 'edge',
      'data-edge': 'bottom'
    })
    await expect(groups()).toHaveCount(3)
    const tree = (await layoutOf('api-gateway')).root as {
      direction: string
      second: { direction: string }
    }
    expect(tree.direction).toBe('row')
    expect(tree.second.direction).toBe('column')

    // Every session that moved is the same session: started once, and it still takes what is typed.
    for (const s of GATEWAY) expect(starts(s)).toBe(1)
    await tabOf(GATEWAY[0]!).click()
    await page.keyboard.type('moved-ok\n')
    await expect.poll(() => typedLog(GATEWAY[0]!)).toContain('moved-ok')

    // Over a browser page: the page is a still picture for the drag and the landing place is drawn over it.
    await openSession(WEB[0]!)
    const paneId = await openBrowser('web-api', '/drag-page')
    // A press shows the tab it presses, so the page goes to a group of its own first (the split button), and the
    // session's tab drags from the other group over it, to the bottom edge of the page's group.
    await groups().first().locator('[data-tab-split]').click()
    await expect(groups()).toHaveCount(2)
    await expect.poll(() => stripOf(groups().nth(1))).toEqual([paneId])
    const loads = hits.get('/drag-page')
    const webGroup = groups().nth(1)
    const release = await press(await centre(tabOf(WEB[0]!)), await bodyPoint(webGroup, 0.5, 0.95))
    await expect(page.getByTestId('browser-frozen')).toBeVisible()
    await expect(drop()).toHaveAttribute('data-kind', 'edge')
    await expect(drop()).toHaveAttribute('data-edge', 'bottom')
    await release()
    await expect(drop()).toHaveCount(0)
    await expect(groups()).toHaveCount(2)
    await expect(page.getByTestId('browser-frozen')).toHaveCount(0)
    expect(await stripOf(groups().nth(1))).toEqual([WEB[0]])
    // The browser stayed where it was and did not load again.
    expect(await stripOf(groups().first())).toEqual([paneId])
    expect(hits.get('/drag-page')).toBe(loads)

    // In a scrolled strip: the last tab lands before the first tab that shows.
    for (const s of PORTAL) await openSession(s)
    const list = groups().first().locator('[data-tab-list]')
    expect(await list.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
    const firstShown = await list.evaluate((el) => {
      const box = el.getBoundingClientRect()
      const tab = [...el.querySelectorAll<HTMLElement>('[data-tab]')].find(
        (t) => t.getBoundingClientRect().left >= box.left - 1
      )!
      return tab.dataset.sessionId!
    })
    const shown = (await tabOf(firstShown).boundingBox())!
    await dragTo(
      await centre(tabOf(PORTAL[11]!)),
      { x: shown.x + 6, y: shown.y + shown.height / 2 },
      { 'data-kind': 'strip' }
    )
    const order = await stripOf(groups().first())
    expect(order.indexOf(PORTAL[11]!)).toBe(order.indexOf(firstShown) - 1)
  })

  test('an interrupted drag changes nothing', async () => {
    test.setTimeout(120_000)
    for (const s of EXAMPLE) await openSession(s)
    await openBrowser('example-web', '/interrupt-page')
    // The page's <title> reaches the saved layout a moment after the load; snapshot only once it has,
    // or a late title write reads as a change the drag made.
    await expect
      .poll(async () => JSON.stringify(await layoutOf('example-web')), { timeout: 20_000 })
      .toContain('"title":"Page /interrupt-page"')
    const before = JSON.stringify(await layoutOf('example-web'))
    const g = groups().first()
    const ends: Array<[string, () => Promise<void>]> = [
      ['Esc', async () => xdo('key', 'Escape')],
      [
        'release outside the window',
        async () => {
          await glide(await bodyPoint(g, 0.95, 0.5), { x: 1160, y: 400 }, 6)
        }
      ],
      [
        'window blur',
        async () => {
          // Another window takes the focus. `BrowserWindow.blur()` alone does nothing on a display with no window
          // manager (xvfb), so the focus has to go somewhere for real.
          await app.evaluate(({ BrowserWindow }) => {
            const other = new BrowserWindow({ x: 1110, y: 0, width: 160, height: 160, show: true })
            ;(globalThis as { __other?: unknown }).__other = other
            other.focus()
          })
          await page.waitForTimeout(300)
        }
      ]
    ]
    for (const [label, end] of ends) {
      const release = await press(await centre(tabOf(EXAMPLE[0]!)), await bodyPoint(g, 0.95, 0.5))
      await expect(drop(), label).toBeVisible()
      await end()
      await release()
      await expect(drop(), label).toHaveCount(0)
      await expect(page.getByTestId('browser-frozen'), label).toHaveCount(0)
      expect(JSON.stringify(await layoutOf('example-web')), label).toBe(before)
      await app.evaluate(({ BrowserWindow }) => {
        const g = globalThis as { __other?: InstanceType<typeof BrowserWindow> }
        g.__other?.destroy()
        delete g.__other
        BrowserWindow.getAllWindows()[0]!.focus()
      })
    }
  })

  // AC-42, with real keys: F6 into a page's group hands the page the keyboard, F6 out of it gives it back.
  test('F6 moves the keyboard into a page and back', async () => {
    test.setTimeout(120_000)
    await openSession(CONSOLE[0]!)
    const paneId = await openBrowser('web-console', '/keys')
    // Only this folder's groups: another folder's layout may stay mounted behind it.
    const mine = (): Locator =>
      page.locator(`[data-tab-layout][data-folder="${folder('web-console')}"] [data-group-id]`)
    await mine().first().locator('[data-tab-split]').click()
    await expect(mine()).toHaveCount(2)
    const [g1, g2] = [mine().nth(0), mine().nth(1)]
    expect(await stripOf(g2)).toEqual([paneId])
    // The keyboard in the session's terminal, by a real click.
    const inTerm = await bodyPoint(g1, 0.5, 0.5)
    const [tx, ty] = await screenPoint(inTerm.x, inTerm.y)
    xdo('mousemove', String(tx), String(ty))
    xdo('click', '1')
    xdo('type', '--delay', '30', 'first')
    xdo('key', 'Return')
    await expect.poll(() => typedLog(CONSOLE[0]!)).toContain('first')

    // F6: the page takes the keyboard.
    xdo('key', F6)
    await page.waitForTimeout(300)
    xdo('type', '--delay', '30', 'abc')
    await expect.poll(() => pageKeys.join('')).toContain('abc')
    expect(typedLog(CONSOLE[0]!)).not.toContain('abc')

    // F6 from the page: back to the session's terminal.
    xdo('key', F6)
    await page.waitForTimeout(300)
    xdo('type', '--delay', '30', 'back')
    xdo('key', 'Return')
    await expect.poll(() => typedLog(CONSOLE[0]!)).toContain('back')
    expect(pageKeys.join('')).not.toContain('back')

    // Shift+F6 both ways.
    xdo('key', `shift+${F6}`)
    await page.waitForTimeout(300)
    xdo('type', '--delay', '30', 'xyz')
    await expect.poll(() => pageKeys.join('')).toContain('xyz')
    xdo('key', `shift+${F6}`)
    await page.waitForTimeout(300)
    xdo('type', '--delay', '30', 'home')
    xdo('key', 'Return')
    await expect.poll(() => typedLog(CONSOLE[0]!)).toContain('home')

    // A real click in the page makes its group the active one.
    expect((await layoutOf('web-console')).activeGroupId).toBe(
      await g1.getAttribute('data-group-id')
    )
    const inPage = await bodyPoint(g2, 0.5, 0.6)
    const [px, py] = await screenPoint(inPage.x, inPage.y)
    xdo('mousemove', String(px), String(py))
    xdo('click', '1')
    await expect
      .poll(async () => (await layoutOf('web-console')).activeGroupId)
      .toBe(await g2.getAttribute('data-group-id'))
  })

  test('middle click closes and pastes nothing', async () => {
    test.setTimeout(120_000)
    for (const s of DOCS) await openSession(s)
    // The keyboard is in a session's terminal, and the X selection holds text a middle click would paste.
    await tabOf(DOCS[0]!).click()
    await page.keyboard.type('ready\n')
    await expect.poll(() => typedLog(DOCS[0]!)).toContain('ready')
    await app.evaluate(({ clipboard }, probe) => clipboard.writeText(probe, 'selection'), PROBE)

    // Middle click on the second tab: it closes, and the third one slides under the pointer.
    const at = await centre(tabOf(DOCS[1]!))
    const [x, y] = await screenPoint(at.x, at.y)
    xdo('mousemove', String(x), String(y))
    await page.waitForTimeout(50)
    xdo('click', '2')
    await expect(tabOf(DOCS[1]!)).toHaveCount(0)
    // Again on the tab now under the pointer.
    xdo('click', '2')
    await expect(tabOf(DOCS[2]!)).toHaveCount(0)
    await expect(tabOf(DOCS[0]!)).toHaveCount(1)

    await page.waitForTimeout(500)
    for (const s of DOCS) expect(typedLog(s)).not.toContain(PROBE)
    const fields = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')]
        .map((el) => el.value)
        .join('\n')
    )
    expect(fields).not.toContain(PROBE)
    // The closed sessions keep running: closing a tab never ends a session.
    for (const s of DOCS.slice(1)) expect(await loaded(s)).toBe(true)
  })
  // Note 1 (AC-41), with real keys: Ctrl+W with the keyboard outside a terminal closes the tab in front and nothing
  // else; it used to run Window › Close too, and quit the app. Ctrl+Shift+W closes tabs from every focus, down to
  // none, and neither key ever closes the window.
  test('the close keys close tabs, never the window', async () => {
    test.setTimeout(120_000)
    const windows = (): Promise<number> =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
    for (const s of ADMIN) await openSession(s)
    const file = join(folder('admin-panel'), 'notes.md')
    writeFileSync(file, '# notes\n')
    await call('helpers', 'addMarkdownHelper', folder('admin-panel'), file, folder('admin-panel'))
    const fileTab = page.locator('[data-tab][data-tab-kind="file"]')
    await expect(fileTab).toHaveAttribute('aria-selected', 'true')
    const mine = (): Locator =>
      page.locator(`[data-tab-layout][data-folder="${folder('admin-panel')}"] [data-tab]`)
    const before = await mine().count()
    // The keyboard in the file pane, by a real click.
    const body = await bodyPoint(
      page
        .locator(`[data-tab-layout][data-folder="${folder('admin-panel')}"] [data-group-id]`)
        .first(),
      0.5,
      0.5
    )
    const [bx, by] = await screenPoint(body.x, body.y)
    xdo('mousemove', String(bx), String(by))
    xdo('click', '1')
    await page.waitForTimeout(200)
    xdo('key', 'ctrl+w')
    await expect(fileTab).toHaveCount(0)
    await page.waitForTimeout(500)
    expect(await windows()).toBe(1)
    expect(await mine().count()).toBe(before - 1)
    // Ctrl+Shift+W from wherever the keyboard went (a session's terminal), down to no tab.
    for (let i = 0; i < before - 1; i++) {
      xdo('key', 'ctrl+shift+w')
      await expect(mine()).toHaveCount(before - 2 - i)
    }
    // Nothing open: both keys again, the window stays.
    xdo('key', 'ctrl+shift+w')
    xdo('key', 'ctrl+w')
    await page.waitForTimeout(800)
    expect(await windows()).toBe(1)
    // The sessions still run: a closed tab never ends a session.
    for (const s of ADMIN) expect(await loaded(s)).toBe(true)
  })
  // S-11 delta 1 (AC-41), with real keys: a page that holds the keyboard and is closed, by the tab key or by Ctrl+W
  // inside the page, gives the keyboard back to what comes up in front, so the next keys arrive.
  test('closing the page that holds the keyboard gives it back', async () => {
    test.setTimeout(120_000)
    await openSession(SHOP[0]!)
    const inPage = async (): Promise<void> => {
      const group = page
        .locator(`[data-tab-layout][data-folder="${folder('web-shop')}"] [data-group-id]`)
        .first()
      const at = await bodyPoint(group, 0.5, 0.6)
      const [x, y] = await screenPoint(at.x, at.y)
      xdo('mousemove', String(x), String(y))
      xdo('click', '1')
      await page.waitForTimeout(300)
    }
    // The page has the keyboard; Ctrl+Shift+W closes its tab.
    const first = await openBrowser('web-shop', '/keys')
    await inPage()
    xdo('type', '--delay', '30', 'pg')
    await expect.poll(() => pageKeys.join('')).toContain('pg')
    // BUG-322: the letters go once the terminal holds the keyboard (a fact, within a bound), and every one arrives.
    let since = Date.now()
    xdo('key', 'ctrl+shift+w')
    await expect(page.locator(`[data-tab][data-tab-id="${first}"]`)).toHaveCount(0)
    await keyboardBackWithin(terminalHolds, since, 'tab key')
    xdo('type', '--delay', '30', 'after-tab-key')
    xdo('key', 'Return')
    await expect.poll(() => typedLog(SHOP[0]!)).toContain('after-tab-key')

    // Again, closed by Ctrl+W inside the page this time.
    const second = await openBrowser('web-shop', '/keys')
    await inPage()
    since = Date.now()
    xdo('key', 'ctrl+w')
    await expect(page.locator(`[data-tab][data-tab-id="${second}"]`)).toHaveCount(0)
    await keyboardBackWithin(terminalHolds, since, 'page key')
    xdo('type', '--delay', '30', 'after-page-key')
    xdo('key', 'Return')
    await expect.poll(() => typedLog(SHOP[0]!)).toContain('after-page-key')

    // Closed by its x, by a middle click and from its menu: the keys typed next arrive the same. Each closer returns
    // the moment it closed.
    const closers: Array<[string, (tabId: string) => Promise<number>]> = [
      [
        'after-x',
        async (tabId) => {
          const x = await centre(
            page.locator(`[data-tab][data-tab-id="${tabId}"] [data-tab-close]`)
          )
          const [sx, sy] = await screenPoint(x.x, x.y)
          xdo('mousemove', String(sx), String(sy))
          const at = Date.now()
          xdo('click', '1')
          return at
        }
      ],
      [
        'after-middle',
        async (tabId) => {
          const at = await centre(page.locator(`[data-tab][data-tab-id="${tabId}"]`))
          const [sx, sy] = await screenPoint(at.x, at.y)
          xdo('mousemove', String(sx), String(sy))
          const now = Date.now()
          xdo('click', '2')
          return now
        }
      ],
      [
        'after-menu',
        async (tabId) => {
          const at = await centre(page.locator(`[data-tab][data-tab-id="${tabId}"]`))
          const [sx, sy] = await screenPoint(at.x, at.y)
          xdo('mousemove', String(sx), String(sy))
          xdo('click', '3')
          const item = page.locator('[role="menu"] [data-menu-id="tab-close"]')
          await expect(item).toBeVisible()
          const now = Date.now()
          await item.click()
          return now
        }
      ]
    ]
    for (const [word, closeIt] of closers) {
      const paneId = await openBrowser('web-shop', '/keys')
      await inPage()
      const closedAt = await closeIt(paneId)
      await expect(page.locator(`[data-tab][data-tab-id="${paneId}"]`)).toHaveCount(0)
      await keyboardBackWithin(terminalHolds, closedAt, word)
      xdo('type', '--delay', '30', word)
      xdo('key', 'Return')
      await expect.poll(() => typedLog(SHOP[0]!)).toContain(word)
    }
  })
  // S-11 delta 1 item 7, with a real click and real keys: a strip menu opened while a page has the keyboard gives it
  // back to that page when Esc or the menu's own button closes it. Chromium moves the keyboard to the app before the
  // click is seen, so only the page's own focus and blur can say which page had it.
  test('a strip menu gives the keyboard back to the page that had it', async () => {
    test.setTimeout(120_000)
    await openSession(STORE[0]!)
    await openBrowser('web-store', '/keys')
    const group = page
      .locator(`[data-tab-layout][data-folder="${folder('web-store')}"] [data-group-id]`)
      .first()
    const realClick = async (x: number, y: number): Promise<void> => {
      const [sx, sy] = await screenPoint(x, y)
      xdo('mousemove', String(sx), String(sy))
      xdo('click', '1')
      await page.waitForTimeout(300)
    }
    const inPage = await bodyPoint(group, 0.5, 0.6)
    await realClick(inPage.x, inPage.y)
    xdo('type', '--delay', '30', 'k1')
    await expect.poll(() => pageKeys.join('')).toContain('k1')

    const trigger = group.locator('[data-strip-menu-trigger]').first()
    const menu = page.locator('[data-strip-menu]')
    const at = await centre(trigger)
    // Esc closes the menu: the next letters reach the page.
    await realClick(at.x, at.y)
    await expect(menu).toHaveCount(1)
    let since = Date.now()
    xdo('key', 'Escape')
    await expect(menu).toHaveCount(0)
    // BUG-322: the letters go once the page holds the keyboard again (a fact, within a bound).
    await keyboardBackWithin(() => pageHolds('/keys'), since, 'menu esc')
    xdo('type', '--delay', '30', 'esc')
    await expect.poll(() => pageKeys.join('')).toContain('esc')

    // The menu's own button closes it: the same.
    await realClick(at.x, at.y)
    await expect(menu).toHaveCount(1)
    since = Date.now()
    await realClick(at.x, at.y)
    await expect(menu).toHaveCount(0)
    await keyboardBackWithin(() => pageHolds('/keys'), since, 'menu button')
    xdo('type', '--delay', '30', 'btn')
    await expect.poll(() => pageKeys.join('')).toContain('btn')
  })
  // S-11 delta 2 item 1 (AC-41), with real keys: the page that holds the keyboard closes with another page next in its
  // group. Whoever closes it, the page that comes up takes the keyboard: the next letters reach it.
  test('a page closed with a page next gives that page the keyboard', async () => {
    test.setTimeout(180_000)
    await openSession(MALL[0]!)
    const group = (): Locator =>
      page.locator(`[data-tab-layout][data-folder="${folder('web-mall')}"] [data-group-id]`).first()
    const realClick = async (x: number, y: number, button = '1'): Promise<void> => {
      const [sx, sy] = await screenPoint(x, y)
      xdo('mousemove', String(sx), String(sy))
      xdo('click', button)
    }
    const tabAt = (tabId: string): Locator => page.locator(`[data-tab][data-tab-id="${tabId}"]`)
    // BUG-322: each closer returns the moment it closed. The word goes once the page next holds the keyboard (a fact,
    // within KEYBOARD_AFTER_CLOSE_MS of the close), and every letter must arrive. Typing before that asked for more
    // than the app promises: letters in the first moment after a close may be lost (never sent elsewhere).
    const closeAt = async (x: number, y: number, button: string): Promise<number> => {
      const [sx, sy] = await screenPoint(x, y)
      xdo('mousemove', String(sx), String(sy))
      const now = Date.now()
      xdo('click', button)
      return now
    }
    const keyClose = (key: string): number => {
      const now = Date.now()
      xdo('key', key)
      return now
    }
    const closers: Array<[string, (tabId: string) => Promise<number>]> = [
      ['ctrlshiftw', async () => keyClose('ctrl+shift+w')],
      ['ctrlw', async () => keyClose('ctrl+w')],
      [
        'xbutton',
        async (tabId) => {
          const at = await centre(tabAt(tabId).locator('[data-tab-close]'))
          return closeAt(at.x, at.y, '1')
        }
      ],
      [
        'middle',
        async (tabId) => {
          const at = await centre(tabAt(tabId))
          return closeAt(at.x, at.y, '2')
        }
      ],
      [
        'menu',
        async (tabId) => {
          const at = await centre(tabAt(tabId))
          await realClick(at.x, at.y, '3')
          const item = page.locator('[role="menu"] [data-menu-id="tab-close"]')
          await expect(item).toBeVisible()
          const box = (await item.boundingBox())!
          return closeAt(box.x + box.width / 2, box.y + box.height / 2, '1')
        }
      ],
      // The page goes from main (an agent's browser_close, a page that closes): the renderer drops its pane.
      [
        'itself',
        async (tabId) => {
          const now = Date.now()
          await call('helpers', 'removeHelper', folder('web-mall'), tabId)
          return now
        }
      ]
    ]
    // The page that stays next to the one closed each time.
    const stays = await openBrowser('web-mall', '/keys/stays')
    for (const [word, closeIt] of closers) {
      const closed = await openBrowser('web-mall', `/keys/${word}`)
      const at = await bodyPoint(group(), 0.5, 0.6)
      await realClick(at.x, at.y)
      await expect.poll(() => pageHolds(`/keys/${word}`), { message: word }).toBe(true)
      xdo('type', '--delay', '30', 'in')
      await expect.poll(() => keysOf(`/keys/${word}`)).toContain('in')
      const closedAt = await closeIt(closed)
      await expect(tabAt(closed)).toHaveCount(0)
      await expect(tabAt(stays)).toHaveAttribute('aria-selected', 'true')
      await keyboardBackWithin(() => pageHolds('/keys/stays'), closedAt, word)
      xdo('type', '--delay', '30', word)
      await expect.poll(() => keysOf('/keys/stays'), { message: word }).toContain(word)
    }
  })
  // S-11 delta 2 item 2, with real keys: the jump palette opened by its shortcut from a page takes the keyboard, and
  // Esc gives it back to the page.
  test('a shortcut pressed in a page opens a palette that takes the keyboard', async () => {
    test.setTimeout(120_000)
    await openSession(PLAZA[0]!)
    await openBrowser('web-plaza', '/keys/jump')
    const group = page
      .locator(`[data-tab-layout][data-folder="${folder('web-plaza')}"] [data-group-id]`)
      .first()
    const at = await bodyPoint(group, 0.5, 0.6)
    const [sx, sy] = await screenPoint(at.x, at.y)
    xdo('mousemove', String(sx), String(sy))
    xdo('click', '1')
    await page.waitForTimeout(300)
    xdo('type', '--delay', '30', 'p0')
    await expect.poll(() => keysOf('/keys/jump')).toContain('p0')

    const palette = page.locator('[data-sidebar-jump-palette]')
    const input = page.locator('[data-sidebar-jump-input]')
    xdo('key', 'ctrl+shift+f')
    await expect(palette).toHaveCount(1)
    await page.waitForTimeout(300)
    xdo('type', '--delay', '30', 'plaza')
    await expect(input).toHaveValue('plaza')
    expect(keysOf('/keys/jump')).not.toContain('plaza')
    let since = Date.now()
    xdo('key', 'Escape')
    await expect(palette).toHaveCount(0)
    // BUG-322: the letters go once the page holds the keyboard again (a fact, within a bound).
    await keyboardBackWithin(() => pageHolds('/keys/jump'), since, 'palette esc')
    xdo('type', '--delay', '30', 'back')
    await expect.poll(() => keysOf('/keys/jump')).toContain('back')
    expect(keysOf('/keys/jump')).not.toContain('Escape')

    // S-11 delta 3, item 1: Settings focuses a button, not a field. It still holds the keyboard: Esc closes it, and
    // the page gets the keyboard back.
    const settings = page.locator('[role="dialog"][aria-labelledby="settings-dialog-title"]')
    xdo('key', 'ctrl+comma')
    await expect(settings).toHaveCount(1)
    await page.waitForTimeout(300)
    since = Date.now()
    xdo('key', 'Escape')
    await expect(settings).toHaveCount(0)
    await keyboardBackWithin(() => pageHolds('/keys/jump'), since, 'settings esc')
    xdo('type', '--delay', '30', 'again')
    await expect.poll(() => keysOf('/keys/jump')).toContain('again')
    expect(keysOf('/keys/jump')).not.toContain('Escape')
  })

  // S-11 delta 3, item 4: the pointer rests on a tab while the operator types in a page. Its tooltip shows over the
  // page; the page keeps the keyboard, and every letter typed while the tooltip shows reaches it.
  test('a tooltip over a page being typed in takes no keys', async () => {
    test.setTimeout(120_000)
    await openSession(ARCADE[0]!)
    // A long address: its tab's tooltip wraps onto three lines and reaches down over the page, as a terminal's path does.
    const other = await openBrowser(
      'web-arcade',
      `/keys/tipother/${'a-long-path-segment/'.repeat(6)}end`
    )
    await openBrowser('web-arcade', '/keys/tip')
    const group = page
      .locator(`[data-tab-layout][data-folder="${folder('web-arcade')}"] [data-group-id]`)
      .first()
    const at = await bodyPoint(group, 0.5, 0.6)
    const [sx, sy] = await screenPoint(at.x, at.y)
    xdo('mousemove', String(sx), String(sy), 'click', '1')
    await page.waitForTimeout(300)
    xdo('type', '--delay', '30', 'p0')
    await expect.poll(() => keysOf('/keys/tip')).toContain('p0')
    // The pointer comes to rest on the other page's tab: its tooltip shows over the page.
    const tab = await centre(page.locator(`[data-tab][data-tab-id="${other}"]`))
    const [tx, ty] = await screenPoint(tab.x, tab.y)
    xdo('mousemove', String(tx), String(ty))
    const tip = page.getByTestId('app-tooltip')
    await expect(tip).toBeVisible()
    // Since delta 4 it opens beside the page that holds the keyboard, never over it (the test below): what is
    // proven here is that a tooltip showing takes no key from that page.
    xdo('type', '--delay', '30', 'tooltip')
    await expect(page.getByTestId('app-tooltip')).toBeVisible()
    await expect.poll(() => keysOf('/keys/tip')).toContain('tooltip')
  })

  // S-11 delta 3, item 5: a page opened while a layer covers its group is never drawn over the layer, whether it
  // paints at once or loads for a while: its native view stays hidden, the group's background in its place, until the
  // layer closes. Main samples the view every few milliseconds, as a frame grabber would.
  test('a page opened under a layer is never drawn over it', async () => {
    test.setTimeout(120_000)
    await openSession(GALLERY[0]!)
    await call('ui', 'openSettings')
    const settings = page.locator('[role="dialog"][aria-labelledby="settings-dialog-title"]')
    await expect(settings).toHaveCount(1)
    const startSampling = (): Promise<void> =>
      app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows()[0]!
        const before = new Set(w.contentView.children)
        const g = globalThis as unknown as {
          shown: number
          sampler: ReturnType<typeof setInterval>
        }
        g.shown = 0
        g.sampler = setInterval(() => {
          for (const v of w.contentView.children) {
            if (before.has(v) || !(v as unknown as { getVisible(): boolean }).getVisible()) continue
            // A new page waits for its place parked as a 1×1 view in the window's corner: not a page on screen.
            const b = v.getBounds()
            if (b.width > 1 || b.height > 1) g.shown++
          }
        }, 4)
      })
    const stopSampling = (): Promise<number> =>
      app.evaluate(() => {
        const g = globalThis as unknown as {
          shown: number
          sampler: ReturnType<typeof setInterval>
        }
        clearInterval(g.sampler)
        return g.shown
      })
    for (const path of ['/gallery/new', '/slow/gallery']) {
      await startSampling()
      await openBrowser('web-gallery', path)
      await page.waitForTimeout(path.startsWith('/slow/') ? 2_000 : 600)
      expect(await stopSampling(), path).toBe(0)
    }
    // The layer closes: the page is back.
    await page.keyboard.press('Escape')
    await expect(settings).toHaveCount(0)
    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]!.contentView.children.some(
            (v) =>
              (v as unknown as { getVisible(): boolean }).getVisible() &&
              (v as unknown as { webContents?: { getURL(): string } }).webContents
                ?.getURL()
                .includes('/slow/gallery')
          )
        )
      )
      .toBe(true)
  })

  // S-11 delta 4, item 1: a tooltip draws under the page that holds the keyboard, so it must not open over it. Each
  // icon-only toolbar button and a long tab, with Floating panels off and on, in a group at the top of the window and
  // in one below another: the tooltip's box never meets the page's, and its text is whole or ends in an ellipsis.
  test('a tooltip never opens over the page that holds the keyboard', async () => {
    test.setTimeout(240_000)
    await openSession(TIPS[0]!)
    const layout = page.locator(`[data-tab-layout][data-folder="${folder('web-tips')}"]`)
    const buttons = [
      'Back',
      'Forward',
      'Reload',
      'Device mode',
      'Zoom out',
      'Reset zoom to 100%',
      'Zoom in'
    ]
    const meets = (
      a: { x: number; y: number; width: number; height: number },
      b: { x: number; y: number; width: number; height: number }
    ): boolean =>
      a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
    const hoverAndRead = async (target: Locator, group: Locator, what: string): Promise<void> => {
      const c = await centre(target)
      const [x, y] = await screenPoint(c.x, c.y)
      xdo('mousemove', String(x), String(y))
      const tip = page.getByTestId('app-tooltip')
      await expect(tip, what).toBeVisible()
      await expect.poll(async () => (await tip.boundingBox()) !== null).toBe(true)
      await page.waitForTimeout(80)
      const tipBox = (await tip.boundingBox())!
      const hostBox = (await group
        .getByTestId('browser-host')
        .filter({ visible: true })
        .boundingBox())!
      expect(
        meets(tipBox, hostBox),
        `${what}: tooltip ${JSON.stringify(tipBox)} over the page ${JSON.stringify(hostBox)}`
      ).toBe(false)
      // Read whole, or ended in an ellipsis inside the room there is.
      expect(
        await tip.evaluate(
          (el) =>
            el.scrollHeight <= el.clientHeight + 1 || (el as HTMLElement).dataset.clamped === 'true'
        ),
        what
      ).toBe(true)
    }
    const longPath = `/keys/tiplong/${'a-long-path-segment/'.repeat(6)}end`
    for (const floating of [false, true]) {
      await call('settings', 'setFloatingPanels', floating)
      for (const where of ['top', 'below'] as const) {
        const label = `floating ${floating ? 'on' : 'off'}, group ${where}`
        let keys: string
        let long: string
        if (where === 'top') {
          long = await openBrowser('web-tips', longPath)
          keys = await openBrowser('web-tips', '/keys/tipbar')
        } else {
          keys = await openBrowser('web-tips', '/keys/tipbar')
          // Shift+split: a group below takes the page.
          await layout
            .locator('[data-group-id]')
            .first()
            .locator('[data-tab-split]')
            .click({ modifiers: ['Shift'] })
          await expect(layout.locator('[data-group-id]')).toHaveCount(2)
          long = await openBrowser('web-tips', longPath)
          await page.locator(`[data-tab][data-tab-id="${keys}"]`).click()
        }
        const group = layout.locator('[data-group-id]', {
          has: page.locator(`[data-tab][data-tab-id="${keys}"]`)
        })
        await expect(group.locator(`[data-tab][data-tab-id="${long}"]`), label).toHaveCount(1)
        // The page takes the keyboard by a real click.
        const host = group.getByTestId('browser-host').filter({ visible: true })
        await expect(async () => {
          const c = await centre(host)
          const [x, y] = await screenPoint(c.x, c.y)
          xdo('mousemove', String(x), String(y), 'click', '1')
          const focused = await app.evaluate(({ webContents }) =>
            webContents
              .getAllWebContents()
              .some((w) => w.getURL().endsWith('/keys/tipbar') && w.isFocused())
          )
          expect(focused).toBe(true)
        }).toPass({ timeout: 15_000 })
        for (const name of buttons)
          await hoverAndRead(
            // The reset button's name is its visible percent; its tooltip is the title.
            name === 'Reset zoom to 100%'
              ? group.getByTestId('browser-zoom-percent').filter({ visible: true })
              : group.getByRole('button', { name, exact: true }),
            group,
            `${label}: ${name}`
          )
        await hoverAndRead(
          group.locator(`[data-tab][data-tab-id="${long}"]`),
          group,
          `${label}: long tab`
        )
        // Still the page's keyboard: hovering takes nothing.
        expect(
          await app.evaluate(({ webContents }) =>
            webContents
              .getAllWebContents()
              .some((w) => w.getURL().endsWith('/keys/tipbar') && w.isFocused())
          ),
          label
        ).toBe(true)
        await call('helpers', 'removeHelper', folder('web-tips'), long)
        await call('helpers', 'removeHelper', folder('web-tips'), keys)
        await expect(layout.locator('[data-group-id]')).toHaveCount(1)
      }
    }
    await call('settings', 'setFloatingPanels', false)
  })

  // S-11 delta 5: a page that held the keyboard closes, and the letters typed at once went to a terminal in ANOTHER
  // group, which became the active one. A click in a page left the app's focus on that terminal; when the window got
  // the keyboard back, the terminal took the focus again and its group with it. Nothing covers the page here.
  test('a page closed never sends the letters to a terminal in another group', async () => {
    test.setTimeout(240_000)
    const sid = DEPOT[0]!
    // Playwright emulates the focus (the app's document always says it has it, and fires no blur or focus): the real
    // focus events are what this test is about.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false })
    await openSession(sid)
    // The terminal is a shell, as in the verifier's kit.
    const shell = (await call(
      'helpers',
      'addShellHelper',
      folder('web-depot'),
      folder('web-depot')
    )) as string
    await expect(page.locator(`[data-tab][data-tab-id="${shell}"]`)).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await waitForPrompt(page.locator('.xterm').last())
    const layout = page.locator(`[data-tab-layout][data-folder="${folder('web-depot')}"]`)
    const groupOf = (tabId: string): Locator =>
      layout.locator('[data-group-id]', { has: page.locator(`[data-tab][data-tab-id="${tabId}"]`) })
    const tabAt = (tabId: string): Locator => page.locator(`[data-tab][data-tab-id="${tabId}"]`)
    // Page 2, then a split: the pages' group on the right, the terminal's on the left.
    const second = await openBrowser('web-depot', '/keys/second')
    await layout.locator('[data-group-id]').first().locator('[data-tab-split]').click()
    await expect(layout.locator('[data-group-id]')).toHaveCount(2)
    const terminalGroup = layout.locator('[data-group-id]', { has: tabOf(sid) })
    await page.locator(`[data-tab][data-tab-id="${shell}"]`).click()
    const screen = (): Promise<string> =>
      terminalGroup.locator('.xterm-rows').filter({ visible: true }).innerText()
    await expect(groupOf(second)).toHaveCount(1)
    const realClick = async (x: number, y: number, button = '1'): Promise<void> => {
      const [sx, sy] = await screenPoint(x, y)
      xdo('mousemove', String(sx), String(sy), 'click', button)
    }
    // The word and Enter go in the same xdotool call as the closer: nothing waits for the tab to go.
    const typeNow = (word: string): string[] => ['type', '--delay', '30', `${word}\n`]
    const clickAndType = async (
      x: number,
      y: number,
      button: string,
      word: string
    ): Promise<void> => {
      const [sx, sy] = await screenPoint(x, y)
      xdo('mousemove', String(sx), String(sy), 'click', button, ...typeNow(word))
    }
    const closers: Array<[string, (tabId: string, word: string) => Promise<void>]> = [
      [
        'qxbuttonz',
        async (tabId, word) => {
          const at = await centre(tabAt(tabId).locator('[data-tab-close]'))
          await clickAndType(at.x, at.y, '1', word)
        }
      ],
      ['qctrlwz', async (_t, word) => xdo('key', 'ctrl+w', ...typeNow(word))],
      ['qctrlshiftwz', async (_t, word) => xdo('key', 'ctrl+shift+w', ...typeNow(word))],
      [
        'qmiddlez',
        async (tabId, word) => {
          const at = await centre(tabAt(tabId))
          await clickAndType(at.x, at.y, '2', word)
        }
      ],
      [
        'qmenuz',
        async (tabId, word) => {
          const at = await centre(tabAt(tabId))
          await realClick(at.x, at.y, '3')
          const item = page.locator('[role="menu"] [data-menu-id="tab-close"]')
          await expect(item).toBeVisible()
          const box = (await item.boundingBox())!
          await clickAndType(box.x + box.width / 2, box.y + box.height / 2, '1', word)
        }
      ]
    ]
    for (const [word, closeIt] of closers) {
      // Page 1 joins page 2 in the pages' group.
      await page.locator(`[data-tab][data-tab-id="${second}"]`).click()
      const first = await openBrowser('web-depot', `/keys/${word}`)
      await expect(groupOf(first), word).toHaveCount(1)
      await expect(groupOf(first).locator(`[data-tab][data-tab-id="${second}"]`), word).toHaveCount(
        1
      )
      // Click the terminal, then inside page 1: the page holds the keyboard.
      const t = await bodyPoint(terminalGroup, 0.5, 0.5)
      await realClick(t.x, t.y)
      await page.waitForTimeout(300)
      const p = await bodyPoint(groupOf(first), 0.5, 0.6)
      await realClick(p.x, p.y)
      await page.waitForTimeout(300)
      xdo('type', '--delay', '30', 'in')
      await expect.poll(() => keysOf(`/keys/${word}`), { message: word }).toContain('in')
      const pagesGroup = await groupOf(first).getAttribute('data-group-id')
      await closeIt(first, word)
      await expect(tabAt(first), word).toHaveCount(0)
      // Page 2 is what comes up and takes the keyboard (BUG-322: a fact, within a bound of the tab going).
      await keyboardBackWithin(() => pageHolds('/keys/second'), Date.now(), word)
      await page.waitForTimeout(1_500)
      // The letters typed at once: never in the terminal, and the pages' group stays the active one. Some may be lost
      // (the known limit, PR #438), so nothing is asked of page 2 for them.
      expect.soft(await screen(), word).not.toContain(word.slice(1))
      expect.soft(typedLog(sid), word).not.toContain(word.slice(1))
      await expect
        .soft(layout.locator(`[data-group-id="${pagesGroup}"]`), word)
        .toHaveAttribute('data-active', '')
      // Typed now that page 2 holds the keyboard, every letter reaches it.
      xdo('type', '--delay', '30', `${word}2`)
      await expect.soft.poll(() => keysOf('/keys/second'), { message: word }).toContain(`${word}2`)
    }
  })

  // S-11 delta 5 item 3: with the app letting go of its focus when a page takes the keyboard, what a person does still
  // moves the keyboard and the active group: a real click in either group, Shift+Tab out of the page's toolbar into
  // the terminal's group, and a terminal whose strip menu closes by Esc gets its keys back.
  test('a click, Tab or a menu still moves the keyboard and the active group', async () => {
    test.setTimeout(180_000)
    const sid = WHARF[0]!
    // The real focus events, as in the test above (Playwright otherwise emulates them).
    await (
      await page.context().newCDPSession(page)
    ).send('Emulation.setFocusEmulationEnabled', {
      enabled: false
    })
    await openSession(sid)
    const shell = (await call(
      'helpers',
      'addShellHelper',
      folder('web-wharf'),
      folder('web-wharf')
    )) as string
    await expect(page.locator(`[data-tab][data-tab-id="${shell}"]`)).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await waitForPrompt(page.locator('.xterm').last())
    const layout = page.locator(`[data-tab-layout][data-folder="${folder('web-wharf')}"]`)
    const pageId = await openBrowser('web-wharf', '/keys/wharf')
    await layout.locator('[data-group-id]').first().locator('[data-tab-split]').click()
    await expect(layout.locator('[data-group-id]')).toHaveCount(2)
    const pagesGroup = layout.locator('[data-group-id]', {
      has: page.locator(`[data-tab][data-tab-id="${pageId}"]`)
    })
    const terminalGroup = layout.locator('[data-group-id]', { has: tabOf(sid) })
    await page.locator(`[data-tab][data-tab-id="${shell}"]`).click()
    const screen = (): Promise<string> =>
      terminalGroup.locator('.xterm-rows').filter({ visible: true }).innerText()
    const realClick = async (x: number, y: number): Promise<void> => {
      const [sx, sy] = await screenPoint(x, y)
      xdo('mousemove', String(sx), String(sy), 'click', '1')
      await page.waitForTimeout(300)
    }
    const inTerminal = await bodyPoint(terminalGroup, 0.5, 0.5)
    const inPage = await bodyPoint(pagesGroup, 0.5, 0.6)

    // A real click in the page: its group is the active one, and it has the letters.
    await realClick(inTerminal.x, inTerminal.y)
    await realClick(inPage.x, inPage.y)
    xdo('type', '--delay', '30', 'pa')
    await expect.poll(() => keysOf('/keys/wharf')).toContain('pa')
    await expect(pagesGroup).toHaveAttribute('data-active', '')

    // A real click in the terminal: its group, and the letters.
    await realClick(inTerminal.x, inTerminal.y)
    await expect(terminalGroup).toHaveAttribute('data-active', '')
    xdo('type', '--delay', '30', 'qclickz')
    await expect.poll(screen).toContain('qclickz')
    expect(keysOf('/keys/wharf')).not.toContain('qclickz')
    xdo('key', 'ctrl+u')

    // The terminal's strip menu, closed by Esc: the terminal has its keys back.
    const trigger = terminalGroup.locator('[data-strip-menu-trigger]').first()
    const at = await centre(trigger)
    await realClick(at.x, at.y)
    await expect(page.locator('[data-strip-menu]')).toHaveCount(1)
    xdo('key', 'Escape')
    await expect(page.locator('[data-strip-menu]')).toHaveCount(0)
    await page.waitForTimeout(300)
    xdo('type', '--delay', '30', 'qmenuz')
    await expect.poll(screen).toContain('qmenuz')
    xdo('key', 'ctrl+u')

    // Shift+Tab from the page's address bar walks back into the terminal's group, which becomes the active one.
    await realClick(inPage.x, inPage.y)
    xdo('type', '--delay', '30', 'pb')
    await expect.poll(() => keysOf('/keys/wharf')).toContain('pb')
    const address = pagesGroup
      .locator('[data-testid="browser-address-view"], [data-testid="browser-address"]')
      .first()
    const a = await centre(address)
    await realClick(a.x, a.y)
    await expect(pagesGroup).toHaveAttribute('data-active', '')
    const groupOfFocus = (): Promise<string | null> =>
      page.evaluate(
        () =>
          (document.activeElement?.closest('[data-group-id]') as HTMLElement | null)?.dataset
            .groupId ?? null
      )
    const terminalGroupId = await terminalGroup.getAttribute('data-group-id')
    for (let i = 0; i < 30 && (await groupOfFocus()) !== terminalGroupId; i++) {
      xdo('key', 'shift+Tab')
      await page.waitForTimeout(80)
    }
    expect(await groupOfFocus()).toBe(terminalGroupId)
    await expect(terminalGroup).toHaveAttribute('data-active', '')
  })

  // The same with page 2 never loaded, the verifier's state: after a restart, pages come back discarded, and the one
  // that comes up after the close loads only then. Nothing can take the keyboard at once, so the app's window gets it
  // back. One restart per closer. Last in the file: it relaunches the app.
  test('a page closed with a page next that never loaded never sends the letters elsewhere', async () => {
    test.setTimeout(420_000)
    const sid = YARD[0]!
    const layout = (): Locator =>
      page.locator(`[data-tab-layout][data-folder="${folder('web-yard')}"]`)
    const groupOf = (tabId: string): Locator =>
      layout().locator('[data-group-id]', {
        has: page.locator(`[data-tab][data-tab-id="${tabId}"]`)
      })
    const tabAt = (tabId: string): Locator => page.locator(`[data-tab][data-tab-id="${tabId}"]`)
    const shellTab = (): Locator =>
      layout()
        .locator('[data-group-id]', { has: tabOf(sid) })
        .locator('[data-tab]:not([data-session-id])')
    await openSession(sid)
    // The shell and the session on the left, page 2 alone on the right.
    const shell = (await call(
      'helpers',
      'addShellHelper',
      folder('web-yard'),
      folder('web-yard')
    )) as string
    await expect(tabAt(shell)).toHaveAttribute('aria-selected', 'true')
    const second = await openBrowser('web-yard', '/keys/second-yard')
    await layout().locator('[data-group-id]').first().locator('[data-tab-split]').click()
    await expect(layout().locator('[data-group-id]')).toHaveCount(2)
    await expect(groupOf(second).locator(`[data-tab][data-tab-id="${shell}"]`)).toHaveCount(0)
    const restart = async (): Promise<void> => {
      // Let the layout and the pages be saved, then close by the window and wait until the app is gone.
      await page.waitForTimeout(2_000)
      await quitApp(app)
      app = await launchApp({
        userData: home,
        env: { PATH: `${bin}:${process.env.PATH ?? ''}`, ...TEST_SHELL_ENV }
      })
      page = await app.firstWindow()
      await app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows()[0]!
        w.setPosition(0, 0)
        w.setContentSize(1100, 760)
      })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      // The real focus events, as in the test above.
      await (
        await page.context().newCDPSession(page)
      ).send('Emulation.setFocusEmulationEnabled', {
        enabled: false
      })
      await expect(page.locator('[data-folder-head]').first()).toBeVisible({ timeout: 20_000 })
      await expect.poll(() => loaded(sid), { timeout: 20_000 }).toBe(true)
      const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true })
      while ((await dismiss.count()) > 0) await dismiss.first().click()
    }
    const realClick = async (x: number, y: number, button = '1'): Promise<void> => {
      const [sx, sy] = await screenPoint(x, y)
      xdo('mousemove', String(sx), String(sy), 'click', button)
    }
    const typeNow = (word: string): string[] => ['type', '--delay', '30', `${word}\n`]
    const clickAndType = async (
      x: number,
      y: number,
      button: string,
      word: string
    ): Promise<void> => {
      const [sx, sy] = await screenPoint(x, y)
      xdo('mousemove', String(sx), String(sy), 'click', button, ...typeNow(word))
    }
    const closers: Array<[string, (tabId: string, word: string) => Promise<void>]> = [
      [
        'qrxbuttonz',
        async (tabId, word) => {
          const at = await centre(tabAt(tabId).locator('[data-tab-close]'))
          await clickAndType(at.x, at.y, '1', word)
        }
      ],
      ['qrctrlwz', async (_t, word) => xdo('key', 'ctrl+w', ...typeNow(word))],
      ['qrctrlshiftwz', async (_t, word) => xdo('key', 'ctrl+shift+w', ...typeNow(word))],
      [
        'qrmiddlez',
        async (tabId, word) => {
          const at = await centre(tabAt(tabId))
          await clickAndType(at.x, at.y, '2', word)
        }
      ],
      [
        'qrmenuz',
        async (tabId, word) => {
          const at = await centre(tabAt(tabId))
          await realClick(at.x, at.y, '3')
          const item = page.locator('[role="menu"] [data-menu-id="tab-close"]')
          await expect(item).toBeVisible()
          const box = (await item.boundingBox())!
          await clickAndType(box.x + box.width / 2, box.y + box.height / 2, '1', word)
        }
      ]
    ]
    for (const [word, closeIt] of closers) {
      await tabAt(second).click()
      const first = await openBrowser('web-yard', `/keys/${word}`)
      await expect(groupOf(first).locator(`[data-tab][data-tab-id="${second}"]`), word).toHaveCount(
        1
      )
      await restart()
      await call('sessions', 'select', sid)
      await expect(layout()).toBeVisible()
      await expect(tabAt(first), word).toHaveAttribute('aria-selected', 'true')
      const loadsBefore = hits.get('/keys/second-yard') ?? 0
      // The terminal: the shell tab of the left group, then a real click in it.
      await shellTab().click()
      const terminalGroup = layout().locator('[data-group-id]', { has: tabOf(sid) })
      await waitForPrompt(terminalGroup.locator('.xterm').filter({ visible: true }))
      const t = await bodyPoint(terminalGroup, 0.5, 0.5)
      await realClick(t.x, t.y)
      await page.waitForTimeout(300)
      // Page 1 comes back when shown; a real click in it, then it holds the keyboard.
      const p = await bodyPoint(groupOf(first), 0.5, 0.6)
      await expect(async () => {
        await realClick(p.x, p.y)
        await page.waitForTimeout(300)
        xdo('type', '--delay', '30', 'in')
        expect(keysOf(`/keys/${word}`)).toContain('in')
      }).toPass({ timeout: 20_000 })
      const pagesGroup = await groupOf(first).getAttribute('data-group-id')
      await closeIt(first, word)
      await expect(tabAt(first), word).toHaveCount(0)
      await page.waitForTimeout(2_000)
      // Never in the terminal; the pages' group stays the active one; page 2 loads now (its letters may be lost).
      const screen = await terminalGroup
        .locator('.xterm-rows')
        .filter({ visible: true })
        .innerText()
      expect.soft(screen, word).not.toContain(word.slice(1))
      expect.soft(typedLog(sid), word).not.toContain(word.slice(1))
      await expect
        .soft(layout().locator(`[data-group-id="${pagesGroup}"]`), word)
        .toHaveAttribute('data-active', '')
      expect.soft(hits.get('/keys/second-yard') ?? 0, word).toBeGreaterThan(loadsBefore)
    }
  })
})
