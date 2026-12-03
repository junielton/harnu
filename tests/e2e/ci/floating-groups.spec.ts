import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp } from './fixtures/launch-app'
import { TEST_SHELL_ENV, quitApp, removeHome } from './fixtures/app-lifecycle'

/**
 * Tabs shell S-12 (spec "Floating panels setting · Each group is an island"; AC-44, AC-45). With Floating panels on,
 * every tab group is an island: its own border and rounded corners, `--float-gap` from every neighbour at any depth of
 * splits, from the sidebar and from the window edge, no line between groups at rest. The gap is the resize handle: it
 * drags 1:1 with a real mouse, shows the grip on hover, resets on a double click, never lets a group under 280×160,
 * and the keyboard walks the groups as it does without the setting.
 *
 * Built app, throwaway `HOME`, neutral folders, a stand-in `claude` that waits. Requires `npm run build` first. Set
 * `HARNU_EVIDENCE_DIR` to keep the captures.
 */

const SESSIONS = Array.from({ length: 6 }, (_, n) => `eeeeee1${n}-0000-4000-8000-000000000012`)
const EVIDENCE = process.env.HARNU_EVIDENCE_DIR ?? ''

interface PiniaHost {
  __vue_app__: {
    config: { globalProperties: { $pinia: { _s: Map<string, Record<string, unknown>> } } }
  }
}

let home = ''
let app: ElectronApplication
let page: Page
const folder = (name: string): string => join(home, 'Workspace', 'org', name)

function seed(): void {
  home = mkdtempSync(join(tmpdir(), 'harnu-floating-groups-'))
  const bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  const path = folder('api-gateway')
  mkdirSync(path, { recursive: true })
  const dir = join(home, '.claude', 'projects', path.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(dir, { recursive: true })
  SESSIONS.forEach((sessionId, i) => {
    const line = {
      type: 'user',
      message: { role: 'user', content: `Task ${i + 1} in api-gateway` },
      cwd: path,
      sessionId,
      timestamp: new Date(Date.now() - (SESSIONS.length - i) * 60_000).toISOString(),
      uuid: `${sessionId.slice(0, 8)}-0000-4000-8000-0000000000f5`,
      version: '2.1.0'
    }
    writeFileSync(join(dir, `${sessionId}.jsonl`), JSON.stringify(line) + '\n')
  })
  writeFileSync(
    join(home, 'projects.json'),
    JSON.stringify({
      version: 1,
      projects: [{ path, alias: 'api-gateway', addedAt: new Date().toISOString(), worktrees: [] }],
      hiddenPaths: []
    })
  )
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexec sleep 600\n')
  chmodSync(join(bin, 'claude'), 0o755)
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexit 1\n')
  chmodSync(join(bin, 'docker'), 0o755)
  process.env.HARNU_FLOATING_BIN = bin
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

/** The folder's layout as the store holds it: the split tree with its saved ratios, and the active group. */
function layoutNow(): Promise<{ root: unknown; activeGroupId: string }> {
  return page.evaluate((path) => {
    const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
    const s = vue.config.globalProperties.$pinia._s.get('tabs')!
    const l = (s.layoutOf as (f: string) => { root: unknown; activeGroupId: string })(path)
    return JSON.parse(JSON.stringify({ root: l.root, activeGroupId: l.activeGroupId }))
  }, folder('api-gateway'))
}

const groups = () => page.locator('[data-dsqa-part="tab-group"]')
/** The divider of the outermost split: the left column of three groups against the right group. */
const outer = () => page.locator('[data-tab-layout] > [data-split-id] > [data-split-divider]')
/** The divider between the top-left group and the bottom-left one. */
const middle = () =>
  page.locator('[data-tab-layout] > [data-split-id] > div > [data-split-id] > [data-split-divider]')

type Box = { x: number; y: number; width: number; height: number; right: number; bottom: number }
async function boxes(): Promise<Box[]> {
  return groups().evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }
    })
  )
}

async function box(locator: Locator): Promise<Box> {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }
  })
}

/** A CSS length token of `<html>`, in px. */
function token(name: string): Promise<number> {
  return page.evaluate(
    (name) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)),
    name
  )
}

/** The colour a token resolves to, as the browser writes a computed colour. */
function colourOf(name: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement('div')
    probe.style.backgroundColor = `var(${name})`
    document.body.appendChild(probe)
    const out = getComputedStyle(probe).backgroundColor
    probe.remove()
    return out
  }, name)
}

function expectMinimum(all: Box[]): void {
  for (const b of all) {
    expect(b.width).toBeGreaterThanOrEqual(279.5)
    expect(b.height).toBeGreaterThanOrEqual(159.5)
  }
}

async function capture(name: string): Promise<void> {
  if (!EVIDENCE) return
  mkdirSync(EVIDENCE, { recursive: true })
  await page.screenshot({ path: join(EVIDENCE, `${name}.png`) })
}

/**
 * Every pair of groups that face each other across a split, side by side (`x`) or one above the other (`y`), with the
 * space between them. Two boxes face each other when they overlap on the other axis and nothing sits between them.
 */
function neighbours(all: Box[]): Array<{ axis: 'x' | 'y'; space: number }> {
  const out: Array<{ axis: 'x' | 'y'; space: number }> = []
  for (const a of all) {
    for (const b of all) {
      if (a === b) continue
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y)
      const overlapX = Math.min(a.right, b.right) - Math.max(a.x, b.x)
      if (overlapY > 1 && b.x >= a.right - 0.5 && b.x - a.right < 20)
        out.push({ axis: 'x', space: b.x - a.right })
      if (overlapX > 1 && b.y >= a.bottom - 0.5 && b.y - a.bottom < 20)
        out.push({ axis: 'y', space: b.y - a.bottom })
    }
  }
  return out
}

test.describe('floating tab groups (tabs shell S-12)', () => {
  test.beforeAll(async () => {
    seed()
    app = await launchApp({
      userData: home,
      env: {
        PATH: `${process.env.HARNU_FLOATING_BIN}:${process.env.PATH ?? ''}`,
        ...TEST_SHELL_ENV
      }
    })
    page = await app.firstWindow()
    // Wide enough for the top-left group to split again; the tests measure at 1280 and 1600.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1600, 900)
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.locator('[data-folder-head]').first()).toBeVisible({ timeout: 20_000 })
    const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true })
    while ((await dismiss.count()) > 0) await dismiss.first().click()

    // Four groups, split both ways and three deep: right; below the left one; right of the top-left one.
    for (const s of SESSIONS) {
      await call('sessions', 'select', s)
      await expect(
        page.locator(`[data-tab][data-session-id="${s}"][aria-selected="true"]`)
      ).toBeVisible()
    }
    await groups().first().locator('[data-tab-split]').click()
    await expect(groups()).toHaveCount(2)
    await groups()
      .first()
      .locator('[data-tab-split]')
      .click({ modifiers: ['Shift'] })
    await expect(groups()).toHaveCount(3)
    await groups().first().locator('[data-tab-split]').click()
    await expect(groups()).toHaveCount(4)
    await call('settings', 'setFloatingPanels', true)
    await expect(page.locator('html[data-floating="on"]')).toHaveCount(1)
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800)
    })
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1280)
  })

  test.afterAll(async () => {
    await quitApp(app)
    removeHome(home)
  })

  test('each group is an island', async () => {
    await page.mouse.move(640, 795)
    const gap = await token('--float-gap')
    const radius = await token('--float-radius')
    expect(gap).toBeGreaterThan(0)
    const border = await colourOf('--color-border')
    await capture('ac44-four-groups-w1280')

    // Every group: its own 1px border in --border on all four sides, and the island's rounded corners.
    const looks = await groups().evaluateAll((els) =>
      els.map((el) => {
        const cs = getComputedStyle(el)
        return {
          widths: [
            cs.borderTopWidth,
            cs.borderRightWidth,
            cs.borderBottomWidth,
            cs.borderLeftWidth
          ],
          colour: cs.borderTopColor,
          radius: [
            cs.borderTopLeftRadius,
            cs.borderTopRightRadius,
            cs.borderBottomRightRadius,
            cs.borderBottomLeftRadius
          ]
        }
      })
    )
    expect(looks).toHaveLength(4)
    for (const l of looks) {
      expect(l.widths).toEqual(['1px', '1px', '1px', '1px'])
      expect(l.colour).toBe(border)
      expect(l.radius).toEqual(Array(4).fill(`${radius}px`))
    }

    // The middle column is not an island around the islands: no ancestor of a group draws a border.
    const framed = await groups()
      .first()
      .evaluate((el) => {
        const out: string[] = []
        for (let p = el.parentElement; p && !p.hasAttribute('data-columns'); p = p.parentElement) {
          const cs = getComputedStyle(p)
          if (parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderLeftWidth) > 0)
            out.push(p.tagName + (p.getAttribute('data-island') ?? ''))
        }
        return out
      })
    expect(framed).toEqual([])

    // The space between every two groups that face each other is the gap, side by side and one above the other.
    const all = await boxes()
    const pairs = neighbours(all)
    expect(pairs.filter((p) => p.axis === 'x').length).toBeGreaterThanOrEqual(2)
    expect(pairs.filter((p) => p.axis === 'y').length).toBeGreaterThanOrEqual(1)
    for (const p of pairs) expect(p.space, `${p.axis} gap`).toBeCloseTo(gap, 1)

    // The same gap to the sidebar island, to the window's top and right edges, and above the footer.
    const sidebar = await box(page.locator('[data-island="sidebar-list"]'))
    const footer = await box(page.locator('footer:has([data-footer-left])'))
    const width = await page.evaluate(() => window.innerWidth)
    const left = Math.min(...all.map((b) => b.x))
    const top = Math.min(...all.map((b) => b.y))
    const right = Math.max(...all.map((b) => b.right))
    const bottom = Math.max(...all.map((b) => b.bottom))
    expect(left - sidebar.right).toBeCloseTo(gap, 1)
    expect(top).toBeCloseTo(gap, 1)
    expect(width - right).toBeCloseTo(gap, 1)
    expect(footer.y - bottom).toBeCloseTo(gap, 1)

    // No line between groups at rest: every divider and its grip paint nothing.
    const fills = await page
      .locator('[data-split-divider]')
      .evaluateAll((els) =>
        els.flatMap((el) =>
          [el, ...el.querySelectorAll('*')].map((n) => getComputedStyle(n).backgroundColor)
        )
      )
    expect(fills.length).toBeGreaterThanOrEqual(3)
    for (const f of fills) expect(f).toBe('rgba(0, 0, 0, 0)')

    // At 1600 too.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1600, 900)
    })
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1600)
    await expect
      .poll(async () => Math.max(...(await boxes()).map((b) => b.right)))
      .toBeCloseTo(1600 - gap, 1)
    for (const p of neighbours(await boxes())) expect(p.space).toBeCloseTo(gap, 1)
    await capture('ac44-four-groups-w1600')
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800)
    })
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1280)
  })

  test('the gap is the handle', async () => {
    test.setTimeout(90_000)
    const gap = await token('--float-gap')
    const accentLine = await colourOf('--color-accent-line')

    // At rest the divider is the gap itself.
    let d = await box(outer())
    expect(d.width).toBeCloseTo(gap, 1)
    expect((await box(middle())).height).toBeCloseTo(gap, 1)

    // Hover: the grip shows in --accent-line, centred in the gap, and the pointer says what it drags.
    const cx = d.x + d.width / 2
    // A quarter of the way down, away from the T junction with the split inside the left column.
    const cy = d.y + d.height / 4
    await page.mouse.move(cx, cy)
    const grip = outer().locator('[data-split-grip]')
    await expect
      .poll(() => grip.evaluate((el) => getComputedStyle(el).backgroundColor))
      .toBe(accentLine)
    const g = await box(grip)
    expect(g.x + g.width / 2).toBeCloseTo(cx, 0)
    expect(g.height).toBeGreaterThan(g.width)
    expect(
      await page.evaluate(([x, y]) => getComputedStyle(document.elementFromPoint(x, y)!).cursor, [
        cx,
        cy
      ] as const)
    ).toBe('col-resize')
    await capture('ac45-grip-hover')

    // The hit area is the gap and one border pixel each side: a point 2px inside a group is the group's, not the
    // handle's.
    const inside = await page.evaluate(
      ([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-split-divider]'),
      [d.x - 3, cy] as const
    )
    expect(inside).toBe(false)
    const border = await page.evaluate(
      ([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-split-divider]'),
      [d.x - 0.5, cy] as const
    )
    expect(border).toBe(true)

    // A real drag, grabbed off centre: the divider moves exactly as far as the pointer, from the first move.
    const grabX = d.x + 0.5
    await page.mouse.move(grabX, cy)
    await page.mouse.down()
    // Rightwards: at 1280 the left column already sits at its minimum (two groups and the gap).
    await page.mouse.move(grabX + 30, cy, { steps: 6 })
    expect((await box(outer())).x).toBeCloseTo(d.x + 30, 0)
    await page.mouse.move(grabX + 70, cy, { steps: 6 })
    expect((await box(outer())).x).toBeCloseTo(d.x + 70, 0)
    await page.mouse.up()
    expect((await box(outer())).x).toBeCloseTo(d.x + 70, 0)
    for (const p of neighbours(await boxes())) expect(p.space).toBeCloseTo(gap, 1)

    // Far left and far right, far up and far down: no group under 280×160, the gap counted.
    for (const x of [0, 1279]) {
      d = await box(outer())
      await page.mouse.move(d.x + d.width / 2, cy)
      await page.mouse.down()
      await page.mouse.move(x, cy, { steps: 12 })
      await page.mouse.up()
      expectMinimum(await boxes())
    }
    for (const y of [0, 799]) {
      const m = await box(middle())
      await page.mouse.move(m.x + m.width / 2, m.y + m.height / 2)
      await page.mouse.down()
      await page.mouse.move(m.x + m.width / 2, y, { steps: 12 })
      await page.mouse.up()
      expectMinimum(await boxes())
    }
    // Squeezed to the minimum, the nested groups still keep the gap between them.
    for (const p of neighbours(await boxes())) expect(p.space).toBeCloseTo(gap, 1)

    // A double click puts the outer split back at half and half, or as near as both minimums allow: at 1280 half is
    // narrower than the left column's two groups and the gap, so the column keeps exactly that.
    await outer().dblclick()
    let [first, , , last] = await boxes()
    expect(last!.x - gap - first!.x).toBeCloseTo(2 * 280 + gap, 0)
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1600, 900)
    })
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1600)
    await outer().dblclick()
    ;[first, , , last] = await boxes()
    expect(Math.abs(last!.x - gap - first!.x - last!.width)).toBeLessThan(1.5)
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800)
    })
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1280)

    // The keyboard walks the four groups as it does without the setting.
    await groups()
      .first()
      .locator('[data-tab-body]')
      .click({ position: { x: 40, y: 40 } })
    const seen = new Set<string>()
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('F6')
      seen.add((await layoutNow()).activeGroupId)
    }
    expect(seen.size).toBe(4)

    // Turning the setting off and on never changes a saved ratio.
    const before = (await layoutNow()).root
    await call('settings', 'setFloatingPanels', false)
    await page.waitForTimeout(300)
    await call('settings', 'setFloatingPanels', true)
    await page.waitForTimeout(300)
    expect((await layoutNow()).root).toEqual(before)
  })

  test('a window too small for the groups scrolls with the app scrollbar', async () => {
    // S-12 delta 1: the layout area used the system scrollbar, a light track in the dark themes. It takes the app's
    // own look in every theme, with the setting on and off: thin, nothing drawn at rest, a --border-2 thumb on hover.
    const layoutArea = page.locator('[data-tab-layout]')
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(800, 600)
    })
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(800)
    await page.waitForTimeout(300)
    // `transparent` as the browser writes a computed colour.
    const transparent = 'rgba(0, 0, 0, 0)'
    for (const theme of ['default-dark', 'github-light']) {
      await call('theme', 'set', theme)
      for (const floating of [true, false]) {
        await call('settings', 'setFloatingPanels', floating)
        await page.waitForTimeout(300)
        const scroll = await layoutArea.evaluate((el) => ({
          scrolls: el.scrollWidth > el.clientWidth
        }))
        expect(scroll.scrolls, `${theme}, floating ${floating}: the layout scrolls`).toBe(true)

        // The pointer leaves the layout area (to the footer); hover settles a frame later, so poll.
        await page.mouse.move(2, 590)
        expect(
          await layoutArea.evaluate((el) => getComputedStyle(el).scrollbarWidth),
          `${theme}, floating ${floating}: a thin scrollbar`
        ).toBe('thin')
        await expect
          .poll(() => layoutArea.evaluate((el) => getComputedStyle(el).scrollbarColor), {
            message: `${theme}, floating ${floating}: nothing drawn at rest`
          })
          .toBe(`${transparent} ${transparent}`)

        const area = await box(layoutArea)
        await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2)
        const thumb = await colourOf('--color-border-2')
        await expect
          .poll(() => layoutArea.evaluate((el) => getComputedStyle(el).scrollbarColor), {
            message: `${theme}, floating ${floating}: the thumb shows on hover`
          })
          .toBe(`${thumb} ${transparent}`)
        await capture(`delta1-scrollbar-${theme}-${floating ? 'floating' : 'flat'}-800`)
      }
    }
    await call('theme', 'set', 'default-dark')
    await call('settings', 'setFloatingPanels', true)
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800)
    })
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1280)
  })
})
