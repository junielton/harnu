import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { AddressInfo } from 'node:net'
import { launchApp } from './ci/fixtures/launch-app'
import { seedDialogWorld, seedLaunchEnv, type DialogSeed } from './ci/fixtures/dialog-seed'

/**
 * browser-tabs S-4 / AC-22, AC-40, AC-41 — the tab chords, the login shared across the tabs of a pane, and the strip's `+` menu's
 * Browser row adding a tab. S-7 / AC-34 — every child of the pane header on one vertical centre line.
 *
 * Launches the BUILT app on a throwaway `userData` (the `ci` fixtures: it never touches the operator's running
 * Harnu), serves two tiny pages from a local HTTP server (one sets a cookie, the other records the cookie it was
 * sent) and drives the real pane. Requires `npm run build` first.
 *
 * Run: `npx playwright test --project=smoke tests/e2e/browser-tabs.spec.ts`
 */

let seed: DialogSeed
let app: ElectronApplication
let page: Page
let server: Server
let base = ''
/** `path → Cookie header` of every request the server saw, in order. */
const seen: Array<{ path: string; cookie: string }> = []

const tabs = () => page.getByTestId('browser-tab')

/**
 * Expand the browser pane's group to the window, or leave the expanded view: the entry of the tab's right-click menu
 * (tabs shell S-11) that took over the pane header's expand button.
 */
async function toggleExpand(): Promise<void> {
  await page.locator('[data-tab][data-tab-kind="browser"]').first().click({ button: 'right' })
  await page.locator('[role="menu"] [data-menu-id="tab-expand"]').click()
}
const address = () => page.getByTestId('browser-address')

/** Click the seeded folder in the sidebar: its tabs, or its Folder View when it has none. */
async function showFolderTabs(): Promise<void> {
  await page
    .locator(`[data-tree-folder]:has([data-folder-path="${seed.repo}"]) [data-folder-head]`)
    .click()
}

async function openBrowserPane(): Promise<void> {
  await showFolderTabs()
  await page.locator('[data-strip-menu-trigger="new"]:visible').first().click()
  await page.getByRole('menuitem', { name: 'Browser' }).click()
  await expect(address()).toBeVisible()
  // The helper stack is narrow: expand the pane to the window so every tab fits in the strip.
  await toggleExpand()
}

async function go(url: string): Promise<void> {
  await address().fill(url)
  await address().press('Enter')
}

/** Close every tab of `kind` by its X (the side pane's own close button went with S-6). */
async function closeTabs(kind: string): Promise<void> {
  const tabsOf = page.locator(`[data-tab][data-tab-kind="${kind}"]`)
  while ((await tabsOf.count()) > 0) {
    const before = await tabsOf.count()
    // A tab behind another shows its X only once it is in front.
    await tabsOf.first().click()
    await tabsOf.first().locator('[data-tab-close]').click()
    await expect(tabsOf).toHaveCount(before - 1)
  }
}

/** Close every browser tab, and the shells {@link narrowBySplits} opened. */
async function closePanes(): Promise<void> {
  await closeTabs('browser')
  // The strip's Terminal entry opens a shell: a folder terminal (a session tab) or a terminal tab. No other session
  // is opened here.
  await closeTabs('session')
  await closeTabs('terminal')
}

/** The width of the browser pane, in px. */
const paneWidth = async (): Promise<number> =>
  (await page.getByTestId('browser-pane').boundingBox())?.width ?? 0

/**
 * Make the browser's group narrow the way tabs do it now (S-6 removed the narrow side stack): open a shell in the
 * browser's group, then split that shell into a new group on the right, `times` times. Each split halves what is left.
 */
async function narrowBySplits(times: number): Promise<void> {
  for (let i = 0; i < times; i++) {
    const wide = await paneWidth()
    // The left-most strip is the browser's group.
    await page.locator('[data-strip-menu-trigger="new"]:visible').first().click()
    await page.getByRole('menuitem', { name: 'Terminal' }).click()
    await expect(page.locator('[data-tab]:not([data-tab-kind="browser"])')).toHaveCount(i + 1)
    // The new shell is the tab in front of the active group.
    await page
      .locator('[data-tab][data-active-group]:not([data-tab-kind="browser"])')
      .click({ button: 'right' })
    await page.locator('[role="menu"] [data-menu-id="tab-split-right"]').click()
    // The browser is in front of its group again, and narrower.
    await page.locator('[data-tab][data-tab-kind="browser"]').first().click()
    await expect.poll(paneWidth).toBeLessThan(wide - 100)
  }
}

test.describe('browser tabs (browser-tabs S-4)', () => {
  test.beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push({ path: req.url ?? '', cookie: req.headers.cookie ?? '' })
      if (req.url === '/login') {
        res.setHeader('Set-Cookie', 'sid=abc123; Path=/; HttpOnly')
        res.setHeader('Content-Type', 'text/html')
        res.end('<title>Login</title><body>signed in</body>')
        return
      }
      res.setHeader('Content-Type', 'text/html')
      res.end('<title>Page</title><body>page</body>')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

    seed = seedDialogWorld({ worktrees: 1 })
    app = await launchApp({ userData: seed.userData, env: seedLaunchEnv(seed) })
    page = await app.firstWindow()
    await expect(page.locator('body')).toBeVisible()
  })

  test.afterAll(async () => {
    await app?.close()
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
    if (seed) rmSync(seed.root, { recursive: true, force: true })
  })

  test.afterEach(async () => {
    await closePanes()
  })

  test('keys', async () => {
    await openBrowserPane()
    await go(`${base}/one`)
    await expect(tabs()).toHaveCount(0) // one tab: no strip

    await test.step('Ctrl+T from the pane chrome adds a tab and focuses its address field', async () => {
      await address().press('Control+t')
      await expect(page.getByTestId('browser-tab-strip')).toBeVisible()
      await expect(tabs()).toHaveCount(2)
      await expect(address()).toBeFocused()
      // Full mode: each tab is drawn at the layout's 168px (not at the width of its text), and + follows the last
      // tab. Polled: the expanded pane is still settling for a moment.
      await expect
        .poll(async () => {
          const boxes = await tabs().evaluateAll((els) =>
            els.map((el) => {
              const b = el.getBoundingClientRect()
              return { left: b.left, width: b.width }
            })
          )
          const plus = await page.getByTestId('browser-tab-new').boundingBox()
          const last = boxes[boxes.length - 1]!
          return Math.max(
            ...boxes.map((b) => Math.abs(b.width - 168)),
            Math.abs(plus!.x - (last.left + last.width + 4))
          )
        })
        .toBeLessThanOrEqual(1)
    })

    await test.step('Ctrl+Tab and Ctrl+Shift+Tab move between tabs', async () => {
      const active = () => page.locator('[data-testid="browser-tab"][data-active="true"]')
      const second = await tabs().nth(1).getAttribute('data-tab-id')
      await expect(active()).toHaveAttribute('data-tab-id', second!)
      await address().press('Control+Tab')
      await expect(active()).not.toHaveAttribute('data-tab-id', second!)
      await address().press('Control+Shift+Tab')
      await expect(active()).toHaveAttribute('data-tab-id', second!)
    })

    await test.step('Ctrl+W closes the tab, not the session', async () => {
      await address().press('Control+w')
      await expect(tabs()).toHaveCount(0) // back to one tab
      // The selection survived: the folder's tab strip (with its `+`) only shows while a folder is selected, and
      // close-session clears the selection. (The sidebar row is not a safe witness: it collapses while the pane expands.)
      await expect(page.locator('[data-strip-menu-trigger="new"]').first()).toBeVisible()
      await expect(page.getByTestId('browser-pane')).toBeVisible()
    })

    await test.step('the chords reach main before the page when the page has the focus', async () => {
      const before = await app.evaluate(({ webContents }) => webContents.getAllWebContents().length)
      await app.evaluate(({ webContents }, origin) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.getURL().startsWith(origin))
        if (!guest) throw new Error('no guest page')
        guest.focus()
        guest.sendInputEvent({ type: 'keyDown', keyCode: 'T', modifiers: ['control'] })
        guest.sendInputEvent({ type: 'keyUp', keyCode: 'T', modifiers: ['control'] })
      }, base)
      await expect(page.getByTestId('browser-tab-strip')).toBeVisible()
      await expect(tabs()).toHaveCount(2)
      expect(before).toBeGreaterThan(0)
      // Ctrl+W from the page closes the pane's active tab (the app's close-session never sees it). Take the keyboard
      // out of the pane chrome first, so only the page's chord path can do it.
      await address().evaluate((el: HTMLInputElement) => el.blur())
      await app.evaluate(({ webContents }, origin) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.getURL().startsWith(origin))
        if (!guest) throw new Error('no guest page')
        guest.sendInputEvent({ type: 'keyDown', keyCode: 'W', modifiers: ['control'] })
        guest.sendInputEvent({ type: 'keyUp', keyCode: 'W', modifiers: ['control'] })
      }, base)
      await expect(tabs()).toHaveCount(0)
    })
  })

  test('login shared across tabs', async () => {
    seen.length = 0
    await openBrowserPane()
    await go(`${base}/login`)
    await expect.poll(() => seen.some((s) => s.path === '/login')).toBe(true)

    await address().press('Control+t')
    await expect(tabs()).toHaveCount(2)
    await go(`${base}/whoami`)
    await expect.poll(() => seen.some((s) => s.path === '/whoami')).toBe(true)
    // Another tab of the same operator pane sent the cookie the first tab's page set.
    expect(seen.find((s) => s.path === '/whoami')!.cookie).toContain('sid=abc123')

    await test.step('the agent partition never holds it', async () => {
      const cookies = await app.evaluate(async ({ session }, origin) => {
        const operator = await session
          .fromPartition('persist:harnu-browser')
          .cookies.get({ url: origin })
        const agent = await session
          .fromPartition('persist:harnu-browser-agent')
          .cookies.get({ url: origin })
        return { operator: operator.map((c) => c.name), agent: agent.map((c) => c.name) }
      }, base)
      expect(cookies.operator).toContain('sid')
      expect(cookies.agent).not.toContain('sid')
    })
  })

  test('the strip menu focuses new tab', async () => {
    await openBrowserPane()
    await go(`${base}/home`)
    await expect(tabs()).toHaveCount(0)
    // Take the focus off the field, then pick Browser in the strip's `+` menu again.
    await address().evaluate((el: HTMLInputElement) => el.blur())
    await page.locator('[data-strip-menu-trigger="new"]:visible').first().click()
    await page.getByRole('menuitem', { name: 'Browser' }).click()
    await expect(tabs()).toHaveCount(2)
    await expect(page.getByTestId('browser-pane')).toHaveCount(1) // a tab, not one more pane
    await expect(address()).toBeFocused()
  })
  test('one centre line', async () => {
    /** The vertical centre of every child of the pane header (and of the strip's own children), in px. */
    const centres = (): Promise<Array<{ what: string; centre: number }>> =>
      page.evaluate(() => {
        const header = document.querySelector('[data-dsqa-part="header"]')
        if (!header) throw new Error('no pane header')
        const out: Array<{ what: string; centre: number }> = []
        const visit = (el: Element, what: string): void => {
          const r = el.getBoundingClientRect()
          const pos = getComputedStyle(el).position
          // Screen-reader-only nodes (1px, absolute) are not part of the visual row.
          if (r.width === 0 || r.height === 0 || pos === 'absolute') return
          out.push({ what, centre: r.top + r.height / 2 })
        }
        for (const child of Array.from(header.children)) {
          const id = child.getAttribute('data-testid') ?? child.tagName.toLowerCase()
          visit(child, id)
          if (child.getAttribute('data-testid') === 'browser-tab-strip') {
            const list = child.querySelector('[data-testid="browser-tab-list"]')
            for (const tab of Array.from(list?.children ?? [])) visit(tab, 'tab')
            for (const el of Array.from(child.children)) {
              if (el !== list) visit(el, el.getAttribute('data-testid') ?? el.tagName.toLowerCase())
            }
          }
          // A chip wrapper holds the icon and its buttons as children of its own.
          if (
            child.getAttribute('data-testid') === 'agent-connection-chip' ||
            child.getAttribute('data-testid') === 'browser-chip'
          ) {
            for (const el of Array.from(child.children)) {
              visit(el, el.getAttribute('data-testid') ?? el.tagName.toLowerCase())
            }
          }
        }
        return out
      })
    const expectOneLine = async (state: string): Promise<void> => {
      const rows = await centres()
      expect(rows.length, `${state}: header children measured`).toBeGreaterThan(3)
      const spread = Math.max(...rows.map((r) => r.centre)) - Math.min(...rows.map((r) => r.centre))
      expect(spread, `${state}: ${JSON.stringify(rows)}`).toBeLessThanOrEqual(0.5)
    }

    await test.step('single', async () => {
      await openBrowserPane()
      await go(`${base}/one`)
      await expect(tabs()).toHaveCount(0)
      await expectOneLine('single')
    })

    await test.step('tabs', async () => {
      await address().press('Control+t')
      await expect(tabs()).toHaveCount(2)
      await expectOneLine('tabs')
    })

    await test.step('overflow', async () => {
      // Eight tabs, the most a pane holds.
      for (let i = 0; i < 6; i++) await address().press('Control+t')
      await expect(tabs().first()).toBeVisible()
      // Out of the expanded view, in a group split narrow (the narrow side stack went with S-6): with the sidebar
      // hidden, two splits leave the browser a quarter of the window, about 320px, and eight tabs no longer fit.
      await toggleExpand()
      await page.getByRole('button', { name: 'Hide sidebar' }).click()
      try {
        await narrowBySplits(2)
        await expect(page.getByTestId('browser-tab-more')).toBeVisible()
        await expectOneLine('overflow')
      } finally {
        await page.getByRole('button', { name: 'Show sidebar' }).first().click()
      }
    })

    await test.step('agent', async () => {
      await closePanes()
      // One transcript in the folder so the control server tracks it (its fleet scan reads `~/.claude/projects`). Written here, not in `beforeAll`: a listed session changes the sidebar the other tests click through.
      const slug = seed.repo.replace(/[^a-zA-Z0-9]/g, '-')
      const sessionId = '00000000-0000-4000-8000-0000000000a7'
      mkdirSync(join(seed.userData, '.claude', 'projects', slug), { recursive: true })
      writeFileSync(
        join(seed.userData, '.claude', 'projects', slug, `${sessionId}.jsonl`),
        JSON.stringify({
          type: 'user',
          cwd: seed.repo,
          sessionId,
          gitBranch: 'main',
          timestamp: new Date().toISOString(),
          message: { role: 'user', content: 'hello' }
        }) + '\n'
      )
      // Enable the control server and let an "agent" open a pane in the folder: its header carries the icon.
      await page.evaluate(() =>
        (
          window as unknown as { api: { mcpSetEnabled(v: boolean): Promise<unknown> } }
        ).api.mcpSetEnabled(true)
      )
      const cfg = JSON.parse(readFileSync(join(seed.userData, 'harnu.mcp.json'), 'utf8')) as {
        mcpServers: Record<string, { url: string; headers?: Record<string, string> }>
      }
      const harnu = Object.values(cfg.mcpServers)[0]!
      const client = new Client({ name: 'browser-tabs-e2e', version: '0.0.0' })
      await client.connect(
        new StreamableHTTPClientTransport(new URL(harnu.url), {
          requestInit: { headers: harnu.headers ?? {} }
        })
      )
      try {
        // The control server's scan picks the seeded transcript up a moment after boot: retry until the folder is known.
        await expect
          .poll(
            async () => {
              const res = await client.callTool({
                name: 'browser_open',
                arguments: { folder: seed.repo, url: `${base}/agent` }
              })
              return res.isError === true ? JSON.stringify(res.content) : 'opened'
            },
            { timeout: 15_000 }
          )
          .toBe('opened')
        // An agent's first tab waits behind the Folder View: a click on the folder shows the tabs.
        await showFolderTabs()
        await expect(page.getByTestId('agent-icon')).toBeVisible()
        await expectOneLine('agent')
      } finally {
        await client.close()
      }
    })
  })
  test('agent icon spacing', async () => {
    // S-7 delta 1: strip -> icon -> Disconnect is the mockup's group: 4px from the strip, no gap to Disconnect.
    const sessionId = '00000000-0000-4000-8000-0000000000a7'
    const slug = seed.repo.replace(/[^a-zA-Z0-9]/g, '-')
    mkdirSync(join(seed.userData, '.claude', 'projects', slug), { recursive: true })
    writeFileSync(
      join(seed.userData, '.claude', 'projects', slug, `${sessionId}.jsonl`),
      JSON.stringify({
        type: 'user',
        cwd: seed.repo,
        sessionId,
        gitBranch: 'main',
        timestamp: new Date().toISOString(),
        message: { role: 'user', content: 'hello' }
      }) + '\n'
    )
    await page.evaluate(() =>
      (
        window as unknown as { api: { mcpSetEnabled(v: boolean): Promise<unknown> } }
      ).api.mcpSetEnabled(true)
    )
    const cfg = JSON.parse(readFileSync(join(seed.userData, 'harnu.mcp.json'), 'utf8')) as {
      mcpServers: Record<string, { url: string; headers?: Record<string, string> }>
    }
    const harnu = Object.values(cfg.mcpServers)[0]!
    const client = new Client({ name: 'browser-tabs-e2e-spacing', version: '0.0.0' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(harnu.url), {
        requestInit: { headers: harnu.headers ?? {} }
      })
    )
    try {
      await page
        .locator(`[data-tree-folder]:has([data-folder-path="${seed.repo}"]) [data-folder-head]`)
        .click()
      await expect
        .poll(
          async () => {
            const res = await client.callTool({
              name: 'browser_open',
              arguments: { folder: seed.repo, url: `${base}/agent` }
            })
            return res.isError === true ? JSON.stringify(res.content) : 'opened'
          },
          { timeout: 15_000 }
        )
        .toBe('opened')
      // An agent's first tab waits behind the Folder View: a click on the folder shows the tabs.
      await showFolderTabs()
      await expect(page.getByTestId('agent-icon')).toBeVisible()
      await address().press('Control+t')
      await expect(tabs()).toHaveCount(2)
      // In a group split narrow, as the old side stack was.
      await narrowBySplits(1)
      const box = async (id: string) => {
        const b = await page.getByTestId(id).boundingBox()
        if (!b) throw new Error(`no box for ${id}`)
        return b
      }
      // Polled: the expanded pane is still settling for a moment after the new tab.
      const gaps = async (): Promise<{ stripToIcon: number; iconToDisconnect: number }> => {
        const strip = await box('browser-tab-strip')
        const icon = await box('agent-icon')
        const disconnect = await box('agent-disconnect')
        return {
          stripToIcon: icon.x - (strip.x + strip.width),
          iconToDisconnect: disconnect.x - (icon.x + icon.width)
        }
      }
      await expect
        .poll(async () => Math.abs((await gaps()).stripToIcon - 4), { message: 'strip to icon' })
        .toBeLessThanOrEqual(1)
      await expect
        .poll(async () => Math.abs((await gaps()).iconToDisconnect), {
          message: 'icon to Disconnect'
        })
        .toBeLessThanOrEqual(1)
    } finally {
      await client.close()
    }
  })
})
