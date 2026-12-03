import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp } from './fixtures/launch-app'

/**
 * Tabs shell S-5 (spec "Tabs", "Splits and sizes", "Saved layout"; AC-19, AC-20, AC-22, AC-23). The main area
 * shows the tab groups of the folder on screen: they split right and down, resize by their dividers and never get
 * under 280px by 160px; each folder keeps its own layout, also after a restart, and a session resumes only when it
 * is shown; nothing in a strip moves under the pointer; a full strip scrolls.
 *
 * Built app, throwaway `HOME`, neutral folders, a stand-in `claude` that logs its arguments and sleeps. Requires
 * `npm run build` first.
 */

const id = (folder: number, n: number): string => `cccccc${folder}${n}-0000-4000-8000-000000000005`
const GATEWAY = [1, 2, 3].map((n) => id(1, n))
const WEB = [1, 2, 3].map((n) => id(2, n))
/** Twelve sessions, enough to overflow one strip. */
const PORTAL = Array.from(
  { length: 12 },
  (_, n) => `cccccc3${n.toString(16)}-0000-4000-8000-000000000005`
)
/** Two sessions of their own, for the close that reshapes the groups. */
const EXAMPLE = [1, 2].map((n) => id(4, n))
/** Three sessions of their own, for groups nested three deep. */
const DOCS = [1, 2, 3].map((n) => id(5, n))
/** Three sessions of their own, so the hover test runs alone too. */
const STATUS = [1, 2, 3].map((n) => id(6, n))
/** Two sessions of their own, for the keys of a focused tab. */
const HELP = [1, 2].map((n) => id(7, n))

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
const callLog = (): string => join(home, 'claude-calls.log')

function seed(): void {
  home = mkdtempSync(join(tmpdir(), 'harnu-tab-groups-'))
  bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  const sessions: Record<string, string[]> = {
    'api-gateway': GATEWAY,
    'web-api': WEB,
    portal: PORTAL,
    'example-web': EXAMPLE,
    'docs-site': DOCS,
    'status-page': STATUS,
    'help-center': HELP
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
        uuid: `${sessionId.slice(0, 8)}-0000-4000-8000-0000000000f5`,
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
  // A stand-in `claude`: it records how it was started, then waits like a live session and keeps every line typed
  // into it in `typed-<session>.log`, so a test can tell which session got the keys.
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
  await expect.poll(() => loaded(PORTAL[11]!), { timeout: 20_000 }).toBe(true)
  const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true })
  while ((await dismiss.count()) > 0) await dismiss.first().click()
}

async function quit(): Promise<void> {
  if (!app) return
  // A live session keeps the app asking before it quits: stop waiting after a while.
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

/** Open a session the way a sidebar row does. */
async function open(sessionId: string): Promise<void> {
  await call('sessions', 'select', sessionId)
  await expect(
    page.locator(`[data-tab][data-session-id="${sessionId}"][aria-selected="true"]`)
  ).toBeVisible()
}

async function selectFolder(name: string): Promise<void> {
  await page
    .locator(`[data-tree-folder]:has([data-folder-path="${folder(name)}"]) [data-folder-head]`)
    .first()
    .click()
}

const groups = () => page.locator('[data-dsqa-part="tab-group"]')

type Box = { x: number; y: number; width: number; height: number }
async function boxes(): Promise<Box[]> {
  return groups().evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    })
  )
}

/** Drag a divider by its centre to (x, y) in steps, as a hand would. */
async function drag(divider: ReturnType<Page['locator']>, x: number, y: number): Promise<void> {
  const b = (await divider.boundingBox())!
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  await page.mouse.down()
  await page.mouse.move(x, y, { steps: 12 })
  await page.mouse.up()
}

function expectMinimum(all: Box[]): void {
  for (const b of all) {
    expect(b.width).toBeGreaterThanOrEqual(279.5)
    expect(b.height).toBeGreaterThanOrEqual(159.5)
  }
}

test.describe('tab groups (tabs shell S-5)', () => {
  test.beforeAll(async () => {
    seed()
    await launch()
  })

  test.afterAll(async () => {
    await quit()
    if (home) rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })

  test('splits both ways and keeps the minimum size', async () => {
    test.setTimeout(90_000)
    for (const s of GATEWAY) await open(s)
    await expect(groups()).toHaveCount(1)

    // Split right: a new group on the right takes the active tab.
    await groups().first().locator('[data-tab-split]').click()
    await expect(groups()).toHaveCount(2)
    let [left, right] = await boxes()
    expect(right!.x).toBeGreaterThan(left!.x + left!.width - 2)
    await expect(
      groups().nth(1).locator(`[data-tab][data-session-id="${GATEWAY[2]}"]`)
    ).toHaveAttribute('aria-selected', 'true')

    // Shift+split: a group below.
    await groups()
      .nth(1)
      .locator('[data-tab-split]')
      .click({ modifiers: ['Shift'] })
    await expect(groups()).toHaveCount(3)
    const [, top, bottom] = await boxes()
    expect(bottom!.y).toBeGreaterThan(top!.y + top!.height - 2)
    expect(Math.abs(bottom!.x - top!.x)).toBeLessThan(1)

    // Dividers drag, never past the minimum: far left, far right, far up, far down.
    const vertical = page.locator('[data-split-divider][aria-orientation="vertical"]').first()
    const horizontal = page.locator('[data-split-divider][aria-orientation="horizontal"]').first()
    await drag(vertical, 0, 400)
    expectMinimum(await boxes())
    ;[left] = await boxes()
    expect(left!.width).toBeLessThan(300)
    await drag(vertical, 1279, 400)
    expectMinimum(await boxes())
    await drag(horizontal, 900, 0)
    expectMinimum(await boxes())
    await drag(horizontal, 900, 799)
    expectMinimum(await boxes())

    // A double click resets a divider to half and half.
    await vertical.dblclick()
    ;[left, right] = await boxes()
    expect(Math.abs(left!.width - right!.width)).toBeLessThan(3)

    // A group too narrow to split in two is refused with a notice, and nothing changes.
    await drag(vertical, 0, 400)
    await groups().first().locator('[data-tab-split]').click()
    await expect(page.getByText('Not enough room to split this group')).toBeVisible()
    await expect(groups()).toHaveCount(3)
    expectMinimum(await boxes())
  })

  test('a nested group keeps its minimum when an outer divider or the window squeezes it', async () => {
    test.setTimeout(90_000)
    for (const s of DOCS) await open(s)
    // Shift+split twice: the third session goes below, then the second below the first, inside the top half.
    await groups()
      .first()
      .locator('[data-tab-split]')
      .click({ modifiers: ['Shift'] })
    await expect(groups()).toHaveCount(2)
    await groups()
      .first()
      .locator('[data-tab-split]')
      .click({ modifiers: ['Shift'] })
    await expect(groups()).toHaveCount(3)
    const outer = page.locator('[data-tab-layout] > [data-split-id] > [data-split-divider]')
    // DOM order: the inner split (inside the outer one's first side) draws its divider first.
    const inner = page.locator('[data-split-divider][aria-orientation="horizontal"]').first()
    await expect(outer).toHaveCount(1)
    // The inner divider as high as it goes, then the outer one too: the top group keeps 160px.
    await drag(inner, 900, 0)
    expectMinimum(await boxes())
    await drag(outer, 900, 0)
    expectMinimum(await boxes())

    // The smallest window (500px tall) has no room for three groups of 160px: each keeps its size, and the area
    // scrolls to reach them.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 500)
    })
    const area = page.locator('[data-tab-layout]')
    await expect
      .poll(() => area.evaluate((el) => el.clientHeight), { timeout: 5_000 })
      .toBeLessThan(483)
    expectMinimum(await boxes())
    expect(await area.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800)
    })
    await expect.poll(() => area.evaluate((el) => el.clientHeight)).toBeGreaterThan(600)
  })

  test('each folder gets its layout back', async () => {
    test.setTimeout(120_000)
    for (const s of WEB) await open(s)
    // WEB[2] goes right; WEB[1] then shows on the left, and WEB[0] stays a tab nobody shows.
    await groups().first().locator('[data-tab-split]').click()
    await expect(groups()).toHaveCount(2)
    const vertical = page.locator('[data-split-divider][aria-orientation="vertical"]').first()
    const before = await boxes()
    await drag(vertical, before[0]!.x + (before[0]!.width + before[1]!.width) * 0.35, 400)
    await groups().first().locator(`[data-tab][data-session-id="${WEB[1]}"]`).click()
    const webBoxes = await boxes()
    const share = webBoxes[0]!.width / (webBoxes[0]!.width + webBoxes[1]!.width)
    expect(share).toBeGreaterThan(0.3)
    expect(share).toBeLessThan(0.4)

    // Another folder shows its own groups.
    await open(PORTAL[0]!)
    await expect(groups()).toHaveCount(1)
    await expect(page.locator(`[data-tab][data-session-id="${WEB[1]}"]`)).toHaveCount(0)

    // Back to the first: its two groups, as they were.
    await selectFolder('web-api')
    await expect(groups()).toHaveCount(2)
    expect(await boxes()).toEqual(webBoxes)
    await expect(
      groups().nth(0).locator(`[data-tab][data-session-id="${WEB[1]}"]`)
    ).toHaveAttribute('aria-selected', 'true')
    await expect(
      groups().nth(1).locator(`[data-tab][data-session-id="${WEB[2]}"]`)
    ).toHaveAttribute('aria-selected', 'true')

    // A restart: the folder comes back with its groups, order, sizes and active tabs.
    await quit()
    const logBefore = existsSync(callLog()) ? readFileSync(callLog(), 'utf8') : ''
    await launch()
    await expect(groups()).toHaveCount(0) // nothing is selected at startup (NG-8)
    await selectFolder('web-api')
    await expect(groups()).toHaveCount(2)
    const order = await groups().evaluateAll((els) =>
      els.map((el) =>
        [...el.querySelectorAll('[data-tab]')].map((t) => t.getAttribute('data-session-id'))
      )
    )
    expect(order).toEqual([[WEB[0], WEB[1]], [WEB[2]]])
    const after = await boxes()
    expect(after[0]!.width / (after[0]!.width + after[1]!.width)).toBeCloseTo(share, 2)
    await expect(
      groups().nth(0).locator(`[data-tab][data-session-id="${WEB[1]}"]`)
    ).toHaveAttribute('aria-selected', 'true')
    await expect(
      groups().nth(1).locator(`[data-tab][data-session-id="${WEB[2]}"]`)
    ).toHaveAttribute('aria-selected', 'true')

    // Only the sessions shown resumed after the restart.
    await expect
      .poll(() =>
        existsSync(callLog()) ? readFileSync(callLog(), 'utf8').slice(logBefore.length) : ''
      )
      .toContain(WEB[2])
    await page.waitForTimeout(1500)
    const resumed = readFileSync(callLog(), 'utf8').slice(logBefore.length)
    expect(resumed).toContain(WEB[1])
    expect(resumed).toContain(WEB[2])
    expect(resumed).not.toContain(WEB[0])
  })

  test('hover moves nothing in the strip', async () => {
    test.setTimeout(60_000)
    // Two groups of its own: the first keeps two tabs, the third session goes right.
    for (const s of STATUS) await open(s)
    await groups().first().locator('[data-tab-split]').click()
    await expect(groups()).toHaveCount(2)
    const strip = groups().first().locator('[data-dsqa-part="tab-strip"]')
    const measure = (): Promise<
      Array<{ key: string; x: number; y: number; w: number; h: number; cy: number }>
    > =>
      strip.evaluate((root) => {
        const items = root.querySelectorAll(
          '[data-tab], [data-tab-glyph], [data-tab-title], [data-tab-close], [data-tab-split]'
        )
        return [...items].map((el, i) => {
          const r = el.getBoundingClientRect()
          return {
            key: `${i}:${el.getAttribute('data-tab-id') ?? el.tagName}`,
            x: r.x,
            y: r.y,
            w: r.width,
            h: r.height,
            cy: r.y + r.height / 2
          }
        })
      })
    await page.mouse.move(5, 790)
    const rest = await measure()
    const stripBox = (await strip.boundingBox())!
    const centre = stripBox.y + stripBox.height / 2

    // The close button keeps its 16px at rest, on every tab.
    const closes = await strip
      .locator('[data-tab-close]')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width))
    expect(closes.length).toBe(2)
    for (const w of closes) expect(w).toBe(16)

    // Every item sits on the strip's centre line.
    for (const item of rest) {
      if (item.h >= stripBox.height - 2) continue // a tab fills the strip's height
      expect(Math.abs(item.cy - centre)).toBeLessThanOrEqual(0.75)
    }

    // The pointer on each tab, and on each close button, moves nothing.
    const tabs = strip.locator('[data-tab]')
    for (let i = 0; i < (await tabs.count()); i++) {
      await tabs.nth(i).hover()
      expect(await measure()).toEqual(rest)
      await tabs.nth(i).locator('[data-tab-close]').hover()
      expect(await measure()).toEqual(rest)
    }
    await strip.locator('[data-tab-split]').hover()
    expect(await measure()).toEqual(rest)
  })

  test('a group that closes leaves every tab with its own terminal', async () => {
    test.setTimeout(90_000)
    const [task1, task2] = EXAMPLE as [string, string]
    const typed = (sessionId: string): string => {
      const file = join(home, `typed-${sessionId}.log`)
      return existsSync(file) ? readFileSync(file, 'utf8') : ''
    }
    await open(task1)
    await open(task2)
    await expect
      .poll(() => (existsSync(callLog()) ? readFileSync(callLog(), 'utf8') : ''))
      .toContain(task2)

    // Split right (Task 2 goes right), split the right group down, close Task 1: the left group closes.
    await groups().first().locator('[data-tab-split]').click()
    await expect(groups()).toHaveCount(2)
    await groups()
      .nth(1)
      .locator('[data-tab-split]')
      .click({ modifiers: ['Shift'] })
    await expect(groups()).toHaveCount(3)
    await page.locator(`[data-tab][data-session-id="${task1}"] [data-tab-close]`).click()
    await expect(groups()).toHaveCount(2)

    // The group whose active tab is Task 2 holds one terminal, and what is typed there reaches Task 2.
    const shows2 = page.locator(
      `[data-dsqa-part="tab-group"]:has([data-tab][data-session-id="${task2}"][aria-selected="true"])`
    )
    await expect(shows2).toHaveCount(1)
    await expect(shows2.locator('.xterm')).toHaveCount(1)
    const box = (await shows2.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await page.keyboard.type('probe-after-close\n')
    await expect.poll(() => typed(task2)).toContain('probe-after-close')
    expect(typed(task1)).not.toContain('probe-after-close')
  })

  test('the keys of a focused tab stay in the strip, and Enter types into its session', async () => {
    test.setTimeout(90_000)
    const [first, second] = HELP as [string, string]
    const typed = (sessionId: string): string => {
      const file = join(home, `typed-${sessionId}.log`)
      return existsSync(file) ? readFileSync(file, 'utf8') : ''
    }
    await open(first)
    await open(second)
    const onScreen = (): Promise<unknown> =>
      page.evaluate(() => {
        const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
        const s = vue.config.globalProperties.$pinia._s.get('sessions')!
        // The folder on screen: the selected session's, or the folder selected on its own.
        const id = s.selectedId as string | null
        const session = id
          ? (s.findSessionById as (id: string) => { projectPath: string } | null)(id)
          : null
        return session?.projectPath ?? s.selectedFolderPath
      })
    expect(await onScreen()).toBe(folder('help-center'))

    // A keyboard user on the strip: the arrows walk the tabs, Enter hands the keys to the session shown.
    await page.locator(`[data-tab][data-session-id="${second}"]`).focus()
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowLeft')
    await expect(page.locator(`[data-tab][data-session-id="${first}"]`)).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await expect
      .poll(() => (existsSync(callLog()) ? readFileSync(callLog(), 'utf8') : ''))
      .toContain(first)
    await page.keyboard.press('Enter')
    await page.keyboard.type('word-from-the-strip\n')

    // The word reached the session of that tab, and the sidebar did not move the folder on screen.
    await expect.poll(() => typed(first)).toContain('word-from-the-strip')
    expect(typed(second)).not.toContain('word-from-the-strip')
    expect(await onScreen()).toBe(folder('help-center'))
  })

  test('a full strip scrolls', async () => {
    test.setTimeout(90_000)
    for (const s of PORTAL) await open(s)
    await expect(groups()).toHaveCount(1)
    const group = groups().first()
    const list = group.locator('[data-tab-list]')
    const split = group.locator('[data-tab-split]')
    const overflow = await list.evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(overflow).toBeGreaterThan(0)

    const inView = async (sessionId: string): Promise<boolean> => {
      const tab = (await group.locator(`[data-tab][data-session-id="${sessionId}"]`).boundingBox())!
      const view = (await list.boundingBox())!
      return tab.x >= view.x - 0.5 && tab.x + tab.width <= view.x + view.width + 0.5
    }
    await expect.poll(() => inView(PORTAL[11]!)).toBe(true)
    const splitAt = (await split.boundingBox())!

    // Scrolled to the start, the split button has not moved.
    await list.evaluate((el) => (el.scrollLeft = 0))
    expect(await split.boundingBox()).toEqual(splitAt)

    // Focusing the last tab again brings it into view; the split button stays.
    await open(PORTAL[0]!)
    await open(PORTAL[11]!)
    await expect.poll(() => inView(PORTAL[11]!)).toBe(true)
    expect(await split.boundingBox()).toEqual(splitAt)
  })
})
