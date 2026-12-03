import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp } from './fixtures/launch-app'

/**
 * Tabs shell S-8 in a narrow group (design.md §6 "Views as tabs", "Narrow groups"). The board, the PR stack and Review
 * were drawn for the whole window; as tabs they live in groups as narrow as 280px, where nothing they offer may become
 * unreachable. Their controls row and toolbars wrap instead of clipping, and no label breaks inside itself. On one line
 * the board's filter field is centred: it used to scroll sideways behind a scrollbar shown only on hover, which took
 * 8px off the bottom of the bar (the field sat 1px under the top line and 10px over the bottom one).
 *
 * Built app, throwaway `HOME`, one neutral git folder, a stand-in `claude`, `gh` and `docker` that exit 1. Requires
 * `npm run build` first.
 */

const SESSION = 'dddddd31-0000-4000-8000-000000000008'

interface PiniaHost {
  __vue_app__: {
    config: { globalProperties: { $pinia: { _s: Map<string, Record<string, unknown>> } } }
  }
}

let home = ''
let bin = ''
let app: ElectronApplication
let page: Page
const gateway = (): string => join(home, 'Workspace', 'org', 'api-gateway')

function seed(): void {
  home = mkdtempSync(join(tmpdir(), 'harnu-view-tabs-narrow-'))
  bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  const path = gateway()
  mkdirSync(path, { recursive: true })
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'qa',
    GIT_AUTHOR_EMAIL: 'qa@example.com',
    GIT_COMMITTER_NAME: 'qa',
    GIT_COMMITTER_EMAIL: 'qa@example.com'
  }
  const git = (...args: string[]): void => {
    execFileSync('git', ['-C', path, ...args], { env, stdio: 'ignore' })
  }
  git('init', '-q', '-b', 'main')
  writeFileSync(join(path, 'README.md'), '# api-gateway\n')
  git('add', '.')
  git('commit', '-qm', 'init')
  git('checkout', '-qb', 'feat/limiter')
  writeFileSync(join(path, 'limiter.ts'), 'export const limit = 100\n')
  git('add', '.')
  git('commit', '-qm', 'feat: limiter')

  const dir = join(home, '.claude', 'projects', path.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(dir, { recursive: true })
  const line = {
    type: 'user',
    message: { role: 'user', content: 'Rate limiter' },
    cwd: path,
    sessionId: SESSION,
    timestamp: new Date(Date.now() - 60_000).toISOString(),
    uuid: 'dddddd31-0000-4000-8000-0000000000f8',
    version: '2.1.0'
  }
  writeFileSync(join(dir, `${SESSION}.jsonl`), JSON.stringify(line) + '\n')
  writeFileSync(
    join(home, 'projects.json'),
    JSON.stringify({
      version: 1,
      projects: [{ path, alias: 'api-gateway', addedAt: new Date().toISOString(), worktrees: [] }],
      hiddenPaths: []
    })
  )
  for (const [name, body] of [
    ['claude', 'if [ -t 0 ]; then exec sleep 600; fi\nexit 0'],
    ['docker', 'exit 1'],
    ['gh', 'exit 1']
  ] as const) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(bin, name), 0o755)
  }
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

/** Puts the root divider so the group on `side` is `width` px wide. */
async function sizeGroup(side: 0 | 1, width: number): Promise<void> {
  const path = gateway()
  await page.evaluate(
    ([path, side, width]) => {
      const split = document.querySelector<HTMLElement>('[data-split-id]')!
      const total = split.getBoundingClientRect().width - 1
      const ratio = side === 0 ? width / total : 1 - width / total
      const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
      const tabs = vue.config.globalProperties.$pinia._s.get('tabs')!
      const update = tabs.update as (
        folder: string,
        op: (l: { root: Record<string, unknown> }) => unknown
      ) => unknown
      update(path, (l) => ({ ...l, root: { ...l.root, ratio } }))
    },
    [path, side, width] as const
  )
  await expect
    .poll(() =>
      page.evaluate((side) => {
        const sides = document.querySelectorAll<HTMLElement>(
          '[data-split-id] > div:not([data-split-divider])'
        )
        return Math.round(sides[side]!.getBoundingClientRect().width)
      }, side)
    )
    .toBe(width)
}

/**
 * What the operator cannot reach in the visible `kind` view's header and toolbars: every control less than fully
 * inside the view and its clipping ancestors, and every label broken onto two lines.
 */
function unreachable(kind: string): Promise<string[]> {
  return page.evaluate((kind) => {
    const view = [...document.querySelectorAll<HTMLElement>(`[data-view-tab="${kind}"]`)].find(
      (v) => v.offsetParent !== null
    )
    if (!view) return [`no visible ${kind} view`]
    const rows = view.querySelectorAll<HTMLElement>(
      '[data-view-tab-header], [data-view-toolbar], [data-view-toolbar] *, [data-view-tab-header] *'
    )
    const problems: string[] = []
    for (const el of rows) {
      if (!el.matches('button, input, select, label, span') || el.offsetParent === null) continue
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue
      const name = (el.textContent || el.getAttribute('aria-label') || el.tagName)
        .trim()
        .slice(0, 30)
      let left = r.left
      let right = r.right
      for (let a = el.parentElement; a && a !== view.parentElement; a = a.parentElement) {
        if (getComputedStyle(a).overflowX === 'visible') continue
        const ar = a.getBoundingClientRect()
        left = Math.max(left, ar.left)
        right = Math.min(right, ar.right)
      }
      // A label that truncates on purpose (`truncate`) names the subject only; it is shown in the view's body too.
      if (!el.classList.contains('truncate') && right - left < r.width - 0.5)
        problems.push(`clipped: ${name}`)
      const text = [...el.childNodes].find((n) => n.nodeType === 3 && n.textContent!.trim() !== '')
      if (text && !el.classList.contains('truncate')) {
        const range = document.createRange()
        range.selectNodeContents(text)
        const tops = new Set([...range.getClientRects()].map((q) => Math.round(q.top)))
        if (tops.size > 1) problems.push(`broken label: ${name}`)
      }
    }
    for (const bar of view.querySelectorAll<HTMLElement>('[data-view-toolbar]')) {
      if (bar.scrollWidth > bar.clientWidth) problems.push('a toolbar scrolls sideways')
    }
    return problems
  }, kind)
}

/**
 * The visible `kind` view's controls row, on one line: the text baselines that differ from the first by more than
 * 0.5px, and the controls (buttons, icons) whose centre is more than 0.75px off the row's centre. A text baseline is
 * read from its font's own metrics, so a monospace label and a sans label compare truly.
 */
function misaligned(kind: string): Promise<string[]> {
  return page.evaluate((kind) => {
    const view = [...document.querySelectorAll<HTMLElement>(`[data-view-tab="${kind}"]`)].find(
      (v) => v.offsetParent !== null
    )
    const row = view?.querySelector<HTMLElement>('[data-view-tab-header]')
    if (!row) return [`no visible ${kind} header`]
    const rr = row.getBoundingClientRect()
    const mid = rr.top + (rr.height - 1) / 2
    const problems: string[] = []
    const baselines: Array<[string, number]> = []
    for (const el of row.querySelectorAll<HTMLElement>('*')) {
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue
      if (el.matches('button, svg') && !el.parentElement?.closest('button')) {
        const off = r.top + r.height / 2 - mid
        if (Math.abs(off) > 0.75) problems.push(`centre ${el.tagName} ${off.toFixed(2)}`)
      }
      const text = [...el.childNodes].find((n) => n.nodeType === 3 && n.textContent!.trim() !== '')
      if (!text) continue
      const range = document.createRange()
      range.selectNodeContents(text)
      const box = range.getClientRects()[0]
      if (!box) continue
      const cs = getComputedStyle(el)
      const probe = document.createElement('div')
      probe.style.cssText = `position:absolute;left:-9999px;top:0;white-space:nowrap;line-height:normal;font-family:${cs.fontFamily};font-size:${cs.fontSize};font-weight:${cs.fontWeight}`
      probe.innerHTML = '<span>Xg</span><span style="display:inline-block;width:0;height:0"></span>'
      document.body.appendChild(probe)
      const sample = document.createRange()
      sample.selectNodeContents(probe.firstChild!.firstChild!)
      const ascent =
        (probe.lastChild as HTMLElement).getBoundingClientRect().bottom -
        sample.getClientRects()[0]!.top
      probe.remove()
      baselines.push([text.textContent!.trim().slice(0, 20), box.top + ascent])
    }
    const first = baselines[0]
    for (const [name, y] of baselines.slice(1)) {
      if (first && Math.abs(y - first[1]) > 0.5) {
        problems.push(`baseline ${name} ${(y - first[1]).toFixed(2)} from ${first[0]}`)
      }
    }
    return problems
  }, kind)
}

/** How far the popover `selector` reaches past the visible `kind` view, on each side (0 when it fits). */
function overflowOf(
  kind: string,
  selector: string
): Promise<{ left: number; right: number } | string> {
  return page.evaluate(
    ([kind, selector]) => {
      const view = [...document.querySelectorAll<HTMLElement>(`[data-view-tab="${kind}"]`)].find(
        (v) => v.offsetParent !== null
      )
      const pop = view?.querySelector<HTMLElement>(selector)
      if (!view || !pop) return `no ${selector} in the ${kind} view`
      const v = view.getBoundingClientRect()
      const r = pop.getBoundingClientRect()
      const round = (n: number): number => Math.max(0, Math.round(n * 10) / 10)
      return { left: round(v.left - r.left), right: round(r.right - v.right) }
    },
    [kind, selector] as const
  )
}

test.describe('the folder views in a narrow group (tabs shell S-8)', () => {
  // One app for the whole file: each test builds on the split and the views the one before it opened.
  test.describe.configure({ mode: 'serial' })
  test.beforeAll(async () => {
    seed()
    app = await launchApp({
      userData: home,
      env: { PATH: `${bin}:${process.env.PATH ?? ''}`, SHELL: '/bin/sh' }
    })
    page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1600, 900)
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.locator('[data-folder-head]').first()).toBeVisible({ timeout: 20_000 })
    const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true })
    while ((await dismiss.count()) > 0) await dismiss.first().click()
  })

  test.afterAll(async () => {
    if (app) {
      const proc = app.process()
      await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 10_000))])
      if (proc.exitCode === null) proc.kill('SIGKILL')
    }
    if (home) rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })

  test('the filter field is centred, and at 280px nothing is clipped or broken', async () => {
    test.setTimeout(120_000)
    const path = gateway()
    await page
      .locator(`[data-tree-folder]:has([data-folder-path="${path}"]) [data-folder-head]`)
      .first()
      .click()
    await call('ui', 'openRoadmap', path, 'api-gateway')
    const bar = page.locator('[data-view-tab="roadmap"] [data-view-toolbar="roadmap-filter"]')
    await expect(bar).toBeVisible({ timeout: 15_000 })

    // One wide group: the bar is one line, and the search field sits in its middle.
    const gaps = await bar.evaluate((el) => {
      const b = el.getBoundingClientRect()
      const f = el.querySelector('input')!.parentElement!.getBoundingClientRect()
      const lines = new Set(
        [...el.children].map((c) =>
          Math.round(c.getBoundingClientRect().top + c.getBoundingClientRect().height / 2)
        )
      )
      return { lines: lines.size, above: f.top - b.top, below: b.bottom - 1 - f.bottom }
    })
    expect(gaps.lines).toBe(1)
    expect(Math.abs(gaps.above - gaps.below)).toBeLessThanOrEqual(0.5)

    // Two groups: the board in the first, the PR stack and Review in the second.
    await page.locator('[data-tab-split]').first().click()
    await call('ui', 'openPrStack', path, 'api-gateway')
    await expect(page.locator('[data-view-tab="pr-stack"]')).toBeVisible({ timeout: 15_000 })
    await call('ui', 'openReview', path, null)
    await expect(page.locator('[data-view-tab="review"]')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('[data-view-tab="review"] section').first()).toBeVisible({
      timeout: 15_000
    })

    await sizeGroup(0, 280)
    expect(await unreachable('roadmap')).toEqual([])

    await sizeGroup(1, 280)
    expect(await unreachable('review')).toEqual([])
    await page.locator('[data-tab][data-tab-kind="pr-stack"]').click()
    await expect(page.locator('[data-view-tab="pr-stack"]')).toBeVisible()
    expect(await unreachable('pr-stack')).toEqual([])
  })

  test('each controls row on one line: equal baselines, centred controls, nothing moves on hover', async () => {
    test.setTimeout(120_000)
    await sizeGroup(0, 660)
    await sizeGroup(1, 660)
    for (const kind of ['roadmap', 'pr-stack', 'review']) {
      if (kind !== 'roadmap') await page.locator(`[data-tab][data-tab-kind="${kind}"]`).click()
      const header = page.locator(`[data-view-tab="${kind}"] [data-view-tab-header]`)
      await expect(header).toBeVisible()
      await page.mouse.move(2, 450)
      expect(await header.evaluate((el) => el.getBoundingClientRect().height)).toBe(40)
      expect(await misaligned(kind), kind).toEqual([])

      const boxes = (): Promise<string> =>
        header.evaluate((el) =>
          JSON.stringify(
            [...el.querySelectorAll('button, span, svg')].map((e) => {
              const r = e.getBoundingClientRect()
              return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10)
            })
          )
        )
      const before = await boxes()
      for (const button of await header.locator('button').all()) {
        if (!(await button.isVisible())) continue
        await button.hover()
        expect(await boxes(), kind).toBe(before)
      }
    }
  })

  test('a popover of a view stays inside a 280px group', async () => {
    test.setTimeout(120_000)
    const path = gateway()
    const fits = { left: 0, right: 0 }

    await sizeGroup(0, 280)
    await page.locator('[data-view-tab="roadmap"] [data-testid="wip-chip"]').click()
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))))
    expect(await overflowOf('roadmap', '[data-testid="wip-panel"]')).toEqual(fits)
    await page.keyboard.press('Escape')

    await sizeGroup(1, 280)
    await page.locator('[data-tab][data-tab-kind="pr-stack"]').click()
    const stack = page.locator('[data-view-tab="pr-stack"]')
    await expect(stack).toBeVisible()
    // The filter bar shows over a canvas with PRs; `gh` is stubbed out here, so the canvas gets one PR to show.
    await page.evaluate((path) => {
      const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
      const s = vue.config.globalProperties.$pinia._s.get('prStack')!
      const pr = {
        number: 251,
        title: 'Rate limiter',
        branch: 'feat/limiter',
        base: 'main',
        state: 'open',
        isDraft: false,
        mergeable: true,
        reviewDecision: null,
        ci: 'passing',
        checks: [],
        url: 'https://github.com/org/api-gateway/pull/251',
        author: 'qa',
        updatedAt: null,
        headOid: null
      }
      const node = { pr, parent: null, children: [], baseKind: 'default', depth: 0 }
      s.refreshFailure = null
      s.snapshot = {
        repoPath: path,
        defaultBranch: 'main',
        graph: { defaultBranch: 'main', nodes: [node], chains: [[251]] },
        placements: [{ id: '251', x: 0, y: 0 }],
        edges: [],
        worktrees: [],
        kpis: { open: 1, chains: 1, readyToMerge: 0, needsRetarget: 0, stagingTips: 1 },
        world: { width: 400, height: 400 },
        shape: 'narrow',
        fetchedAt: Date.now(),
        ghAvailable: true,
        ghFailure: null,
        behind: {}
      }
    }, path)
    await stack.getByRole('textbox', { name: 'Filter pull requests' }).focus()
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))))
    expect(await overflowOf('pr-stack', '[data-dsqa="pr-stack-filter-suggest"]')).toEqual(fits)
    await page.keyboard.press('Escape')
    for (const facet of await stack.locator('button[aria-haspopup="menu"]').all()) {
      await facet.click()
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))))
      const name = (await facet.textContent())?.trim()
      expect(await overflowOf('pr-stack', '[data-dsqa="pr-stack-filter-menu"]'), name).toEqual(fits)
      await facet.click()
    }
  })
})
