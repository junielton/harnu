import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp } from './fixtures/launch-app'

/**
 * Return here by session (spec docs/specs/2026-12-02-your-move-by-session, AC-14 and AC-16): in
 * mode Live the panel lists one row per session. Hover, focus, opening and answering must move
 * no row that the operator is looking at, and the panel is one tab stop driven by the arrows.
 * jsdom has no box model, so this launches the BUILT app on a seeded world (cards written
 * straight into the Your move store) and measures real boxes in Chromium.
 *
 *   xvfb-run -a npx playwright test --project=ci tests/e2e/ci/return-here-by-session.spec.ts
 *
 * Neutral vocabulary only.
 */

const S = {
  webhook: '00000000-0000-4000-8000-0000000000b1',
  tax: '00000000-0000-4000-8000-0000000000b2',
  audit: '00000000-0000-4000-8000-0000000000b3',
  menu: '00000000-0000-4000-8000-0000000000b4'
}

interface World {
  root: string
  home: string
  bin: string
}

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

function seedWorld(): World {
  const root = mkdtempSync(join(tmpdir(), 'harnu-return-here-'))
  const home = join(root, 'home')
  const bin = join(root, 'bin')
  const gateway = join(root, 'Workspace', 'org', 'api-gateway')
  const web = join(root, 'Workspace', 'org', 'example-web')
  const portal = join(root, 'Workspace', 'org', 'portal')
  for (const dir of [home, bin, gateway, web, portal]) mkdirSync(dir, { recursive: true })

  const now = Date.now()
  const addedAt = new Date(now - 10 * DAY).toISOString()
  writeFileSync(
    join(home, 'projects.json'),
    JSON.stringify({
      version: 1,
      projects: [
        { path: gateway, alias: 'api-gateway', addedAt, worktrees: [] },
        { path: web, alias: 'example-web', addedAt, worktrees: [] },
        { path: portal, alias: 'portal', addedAt, worktrees: [] }
      ],
      hiddenPaths: []
    })
  )

  const transcript = (cwd: string, id: string, title: string): void => {
    const dir = join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    const base = { sessionId: id, cwd, gitBranch: '', entrypoint: 'cli', timestamp: addedAt }
    const lines = [
      // An operator entry: boot closes the judge cards of sessions nobody typed in (BUG-300).
      {
        ...base,
        type: 'user',
        origin: { kind: 'human' },
        message: { role: 'user', content: title }
      },
      {
        ...base,
        type: 'assistant',
        message: {
          role: 'assistant',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Waiting on you.' }]
        }
      }
    ]
    writeFileSync(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  }
  transcript(gateway, S.webhook, 'Webhook retry policy')
  transcript(web, S.tax, 'Checkout tax rounding')
  transcript(gateway, S.audit, 'Audit log retention')
  transcript(portal, S.menu, 'Menu keyboard navigation')

  let n = 0
  const card = (
    sessionId: string,
    folder: string,
    age: number,
    kind: string,
    ask: string,
    extra: Record<string, unknown> = {}
  ): Record<string, unknown> => ({
    id: `card-${++n}`,
    sessionId,
    folder,
    kind,
    ask,
    source: 'judge',
    lane: 'live',
    openedAt: now - age,
    updatedAt: now - age,
    ...extra
  })
  const cards = [
    card(S.webhook, gateway, 8 * DAY, 'decide', 'Pick where failed webhooks wait for a retry', {
      context:
        'Redis is already in the stack and expires keys by itself. Postgres survives a restart and can be queried by support, but needs a cleanup job.',
      blocks: 'the retry worker',
      options: ['Redis', 'Postgres'],
      recommended: 'Redis'
    }),
    card(S.webhook, gateway, 7 * DAY, 'go_no_go', 'Merge the retry worker into main?', {
      context: 'All checks pass. One reviewer approved.'
    }),
    card(S.webhook, gateway, 6 * DAY, 'check', 'Check that the dashboard shows retries'),
    card(S.tax, web, 5 * DAY, 'decide', 'Round tax per line or on the order total', {
      options: ['Per line', 'On the total']
    }),
    card(S.audit, gateway, 2 * DAY, 'decide', 'Keep audit logs for 1 year or 2 years', {
      options: ['1 year', '2 years'],
      context: 'Two years costs about 3 times more storage.'
    }),
    card(S.menu, portal, 3 * HOUR, 'check', 'Check the menu with a screen reader')
  ]
  writeFileSync(join(home, 'your-move.json'), JSON.stringify({ version: 1, cards, cursors: {} }))
  writeFileSync(
    join(home, 'your-move-prefs.json'),
    JSON.stringify({
      version: 1,
      mode: 'live',
      disabledFolders: [],
      firstRunNoticeSeen: true,
      midTurnLive: false
    })
  )

  const shim = (name: string, body: string): void => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  // A stand-in `claude` that never answers a judge: nothing files or closes a card by itself.
  shim('claude', 'if [ -t 0 ]; then exec sleep 600; fi\nexit 1')
  shim('docker', 'exit 1')
  return { root, home, bin }
}

let world: World
let app: ElectronApplication
let page: Page

const PANEL = '[data-dock="return-here"]'
const HEAD = `${PANEL} [data-dock-head]`

test.beforeAll(async () => {
  world = seedWorld()
  app = await launchApp({
    userData: world.home,
    env: { PATH: `${world.bin}:${process.env.PATH ?? ''}`, SHELL: '/bin/sh' }
  })
  page = await app.firstWindow()
  await expect(page.locator('body')).toBeVisible()
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900)
  })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.locator(HEAD)).toBeVisible({ timeout: 20_000 })
  await expect(page.locator(`${PANEL} [data-testid="your-move-eyebrow"]`)).toContainText('4')
})

test.afterAll(async () => {
  await app?.close()
  if (world) rmSync(world.root, { recursive: true, force: true })
})

/** Every row's unrounded top, keyed by its row key (a session id or a card id). */
async function tops(): Promise<Record<string, number>> {
  return page.evaluate((panel) => {
    const out: Record<string, number> = {}
    for (const el of document.querySelectorAll<HTMLElement>(`${panel} [data-ym-row]`)) {
      out[el.dataset.ymKey!] = el.getBoundingClientRect().top
    }
    return out
  }, PANEL)
}

/** The keys in display order, top to bottom. */
async function keys(): Promise<string[]> {
  return page.evaluate(
    (panel) =>
      [...document.querySelectorAll<HTMLElement>(`${panel} [data-ym-row]`)].map(
        (el) => el.dataset.ymKey!
      ),
    PANEL
  )
}

const row = (key: string) => page.locator(`${PANEL} [data-ym-row][data-ym-key="${key}"]`)
const active = (): Promise<string> =>
  page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null
    if (!a) return ''
    if (a.matches('[data-dock-head]')) return 'head'
    return a.dataset.ymKey ?? a.textContent?.trim() ?? ''
  })

async function openPanel(): Promise<void> {
  const head = page.locator(HEAD)
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click()
  await expect(head).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator(`${PANEL} [data-ym-session]`).first()).toBeVisible()
}

async function leavePanel(): Promise<void> {
  await page.mouse.move(900, 450)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
}

test('no shift', async () => {
  await openPanel()
  const order = await keys()
  expect(order.slice(0, 4)).toEqual([S.webhook, S.tax, S.audit, S.menu])
  const rest = await tops()

  // Hover a row: nothing moves.
  const box = (await row(S.tax).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  expect(await tops()).toEqual(rest)
  // Keyboard focus on another row: nothing moves.
  await row(S.audit).focus()
  expect(await tops()).toEqual(rest)

  // Open a session: the clicked row and every row above it keep their y; rows below go down.
  await row(S.tax).click()
  await expect(row(S.tax)).toHaveAttribute('aria-expanded', 'true')
  let now = await tops()
  expect(now[S.webhook]).toBe(rest[S.webhook])
  expect(now[S.tax]).toBe(rest[S.tax])
  expect(now[S.audit]).toBeGreaterThan(rest[S.audit])

  // Open the first session: the clicked row and the one above stay put; its other cards are rows.
  await row(S.webhook).click()
  now = await tops()
  expect(now[S.webhook]).toBe(rest[S.webhook])
  const cardRows = (await keys()).filter((k) => k.startsWith('card-'))
  expect(cardRows).toEqual(['card-2', 'card-3'])

  // Open a card in place: the clicked row and everything above it keep their y.
  const beforeCard = await tops()
  await row('card-2').click()
  await expect(row('card-2')).toHaveAttribute('aria-expanded', 'true')
  now = await tops()
  for (const k of [S.webhook, 'card-2']) expect(now[k]).toBe(beforeCard[k])

  // Answer a card with the pointer in the panel: nothing moves and the card keeps its height.
  const body = page.locator(`${PANEL} [data-testid="your-move-card"][data-card-id="card-2"]`)
  const handled = body.getByRole('button', { name: 'Already handled' })
  // Playwright scrolls a target into view before it clicks: do it first, so only the app can move rows.
  await handled.scrollIntoViewIfNeeded()
  const h = await body.evaluate((el) => el.getBoundingClientRect().height)
  const beforeAnswer = await tops()
  const sessionsBefore = await page.locator(`${PANEL} [data-ym-session]`).count()
  await handled.click()
  await expect(body).toContainText('Already handled')
  await expect(body.getByRole('button', { name: 'Already handled' })).toHaveCount(0)
  expect(await tops()).toEqual(beforeAnswer)
  // Unrounded: the mockup's trap was a rounded offsetHeight growing the card by a fraction.
  expect(await body.evaluate((el) => el.getBoundingClientRect().height)).toBe(h)
  // The counts drop at once.
  await expect(row(S.webhook).locator('xpath=..').locator('[data-ym-count]')).toHaveText('2')
  expect(await page.locator(`${PANEL} [data-ym-session]`).count()).toBe(sessionsBefore)

  // Hover and keyboard focus over the held card still move nothing.
  // (A row already on screen: Playwright would scroll one below the fold into view first.)
  await row(S.webhook).hover()
  expect(await tops()).toEqual(beforeAnswer)
  await row(S.webhook).focus()
  expect(await tops()).toEqual(beforeAnswer)

  // Pointer and focus both leave: the answered card goes, what stays does not jump.
  await leavePanel()
  await expect(body).toHaveCount(0)
  expect((await keys()).includes('card-2')).toBe(false)
})

test('keyboard', async () => {
  // Fresh order: fold and open again, everything closed.
  await leavePanel()
  const head = page.locator(HEAD)
  await head.click()
  await expect(head).toHaveAttribute('aria-expanded', 'false')
  await head.click()
  await openPanel()
  for (const k of await keys()) {
    if ((await row(k).getAttribute('aria-expanded')) === 'true') await row(k).click()
  }
  await leavePanel()

  // One tab stop: exactly one focusable element in the panel body, and Tab from the head lands on it.
  const tabbable = (): Promise<number> =>
    page.evaluate(
      (panel) =>
        [
          ...document.querySelectorAll<HTMLElement>(
            `${panel} [data-dock-body] :is(button, [tabindex], a[href], input)`
          )
        ].filter((el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled).length,
      PANEL
    )
  expect(await tabbable()).toBe(1)
  await head.focus()
  await page.keyboard.press('Tab')
  const order = await keys()
  expect(await active()).toBe(order[0])

  await page.keyboard.press('ArrowDown')
  expect(await active()).toBe(order[1])
  await page.keyboard.press('End')
  expect(await active()).toBe(order[order.length - 1])
  await page.keyboard.press('Home')
  expect(await active()).toBe(order[0])
  await page.keyboard.press('ArrowUp')
  expect(await active()).toBe(order[0])

  // Enter opens; Right enters the buttons; Left goes back; Esc closes.
  await page.keyboard.press('Enter')
  await expect(row(order[0])).toHaveAttribute('aria-expanded', 'true')
  expect(await tabbable()).toBe(1)
  await page.keyboard.press('ArrowRight')
  const first = await active()
  expect(first).not.toBe(order[0])
  await page.keyboard.press('ArrowRight')
  expect(await active()).not.toBe(first)
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  expect(await active()).toBe(order[0])
  await page.keyboard.press('Escape')
  await expect(row(order[0])).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('ArrowRight')
  await expect(row(order[0])).toHaveAttribute('aria-expanded', 'true')

  // Down reaches the session's other card; Left from it goes back to the session.
  await page.keyboard.press('ArrowDown')
  const second = await active()
  expect(second.startsWith('card-')).toBe(true)
  await page.keyboard.press('ArrowLeft')
  expect(await active()).toBe(order[0])

  /** Open the focused row if needed, walk to Already handled with Right, press it. */
  async function answerFocused(): Promise<void> {
    const k = await active()
    if ((await row(k).getAttribute('aria-expanded')) !== 'true') await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowRight')
    for (let i = 0; i < 10 && (await active()) !== 'Already handled'; i++) {
      await page.keyboard.press('ArrowRight')
    }
    expect(await active()).toBe('Already handled')
    await page.keyboard.press('Enter')
  }

  // Answering moves focus to the session's next card...
  await answerFocused()
  await expect.poll(active).toBe(second)
  // ...then, when the session has no card left, to the next session...
  await answerFocused()
  await expect.poll(active).toBe(order[1])
  // ...and after the last card of the last session, to the dock head.
  const sessionsLeft = (await keys()).filter((k) => !k.startsWith('card-')).length
  for (let i = 0; i < sessionsLeft + 2 && (await active()) !== 'head'; i++) {
    await answerFocused()
    await page.waitForTimeout(50)
  }
  await expect.poll(active).toBe('head')
})
