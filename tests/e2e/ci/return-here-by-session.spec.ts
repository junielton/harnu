import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mkRealTmp } from '../../helpers/tmp'
import { launchApp } from './fixtures/launch-app'
import {
  connectControlServer,
  moved,
  startFrames,
  stopFrames,
  type CallVerb
} from './fixtures/your-move-world'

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
  menu: '00000000-0000-4000-8000-0000000000b4',
  // No card at boot: cards arrive for them through the control server (delta 1 A and B).
  refund: '00000000-0000-4000-8000-0000000000c1',
  phone: '00000000-0000-4000-8000-0000000000c2',
  exportLog: '00000000-0000-4000-8000-0000000000c3',
  dash: '00000000-0000-4000-8000-0000000000c4',
  gift: '00000000-0000-4000-8000-0000000000c5',
  after: '00000000-0000-4000-8000-0000000000c6'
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
  const root = mkRealTmp('harnu-return-here-')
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
  transcript(web, S.refund, 'Refund rounding')
  transcript(portal, S.phone, 'Menu on small screens')
  transcript(gateway, S.exportLog, 'Audit export')
  transcript(gateway, S.dash, 'Retry dashboard')
  transcript(web, S.gift, 'Gift card rounding')
  transcript(portal, S.after, 'Footer links')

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
    // The age the panel shows; the last activity is the seed moment, so boot does not close
    // the 8-day-old asks as idle (7 days, BUG-308). Same rule as fixtures/your-move-world.ts.
    openedAt: now - age,
    updatedAt: now,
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
const folderOf = (alias: string): string => join(world.root, 'Workspace', 'org', alias)

/**
 * What the panel's keys must never touch (delta 1 C): the sidebar tree's keyboard cursor, its
 * expanded rows, the selected session, and the terminal focus.
 */
function sidebarState(): Promise<Record<string, unknown>> {
  return page.evaluate(() => {
    const host = document.querySelector('#app') as unknown as {
      __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } }
    }
    const s = host.__vue_app__.config.globalProperties.$pinia._s.get('sessions') as {
      keyboardCursor: unknown
      selectedId: string | null
    }
    const expanded = [...document.querySelectorAll('[aria-expanded="true"]')]
      .filter((e) => !e.closest('[data-dock]'))
      .map((e) => e.getAttribute('aria-label') ?? e.textContent?.trim() ?? '')
    return {
      cursor: JSON.stringify(s.keyboardCursor ?? null),
      selected: s.selectedId ?? null,
      expanded,
      terminal: !!document.activeElement?.closest('.xterm')
    }
  })
}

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
  if ((await head.getAttribute('aria-expanded')) === 'true') {
    await head.click()
    await expect(head).toHaveAttribute('aria-expanded', 'false')
  }
  await head.click()
  await openPanel()
  for (const k of await keys()) {
    if ((await row(k).getAttribute('aria-expanded')) === 'true') await row(k).click()
  }
  await leavePanel()
  const sidebar = await sidebarState()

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
  // The arrows walked the panel only (delta 1 C).
  expect(await sidebarState()).toEqual(sidebar)

  // An app shortcut still works from inside the panel: Ctrl+Shift+F opens the jump palette.
  await page.keyboard.press('Control+Shift+F')
  const jump = page.locator('[role="dialog"]').filter({ has: page.locator('input') })
  await expect(jump).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(jump).toHaveCount(0)
  await row(order[0]).focus()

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

  /** Answered: the button is gone, and the focus is on a row or the head again. */
  const focusMoved = (): Promise<void> =>
    expect
      .poll(async () => {
        const k = await active()
        return k === 'head' || (await keys()).includes(k)
      })
      .toBe(true)

  // Answering moves focus to the session's next card...
  await answerFocused()
  await expect.poll(active).toBe(second)
  // ...then, when the session has no card left, to the next session (run alone, the first test
  // has not answered one of this session's cards: answer what is left of it first)...
  for (let i = 0; i < 5; i++) {
    await answerFocused()
    await focusMoved()
    if (!(await active()).startsWith('card-')) break
  }
  await expect.poll(active).toBe(order[1])
  // ...and after the last card of the last session, to the dock head.
  const sessionsLeft = (await keys()).filter((k) => !k.startsWith('card-')).length
  for (let i = 0; i < sessionsLeft + 2 && (await active()) !== 'head'; i++) {
    await answerFocused()
    await focusMoved()
  }
  await expect.poll(active).toBe('head')
  // Enter on rows and on card buttons, Esc, Left and Right: none reached the sidebar (delta 1 C).
  expect(await sidebarState()).toEqual(sidebar)
})

/** File a card the real way, through the control server's `your_move` verb. */
let verb: CallVerb | null = null
async function file(sessionId: string, folder: string, ask: string): Promise<void> {
  verb ??= await connectControlServer(page, world)
  await verb('your_move', { folder: folderOf(folder), sessionId, kind: 'check', ask })
}
const cardIdOf = (ask: string): Promise<string> =>
  page.evaluate(async (text) => {
    const api = (
      window as unknown as {
        api: { yourMoveList(): Promise<{ id: string; ask: string; closedAt?: number }[]> }
      }
    ).api
    return (await api.yourMoveList()).find((c) => c.ask === text && c.closedAt === undefined)!.id
  }, ask)
const exitByMain = (cardId: string): Promise<unknown> =>
  page.evaluate(
    (id) =>
      (
        window as unknown as {
          api: { yourMoveExit(a: { cardId: string; label: string }): Promise<unknown> }
        }
      ).api.yourMoveExit({ cardId: id, label: 'already-handled' }),
    cardId
  )
const countOf = (sessionId: string) =>
  page.locator(`${PANEL} [data-ym-session="${sessionId}"] [data-ym-count]`)

/** The keys of `sessions` (and their card rows) among the panel's keys, in order. */
const only = (all: string[], sessions: string[]): string[] =>
  all.filter((k) => sessions.includes(k))
const cardsInTitle = async (): Promise<number> =>
  Number(/(\d+) cards/.exec((await page.locator(HEAD).getAttribute('title')) ?? '')?.[1] ?? NaN)

test('count drop', async () => {
  // Three sessions get cards while the panel is closed: two of them two cards each.
  await leavePanel()
  await file(S.refund, 'example-web', 'Check the rounding on a refund')
  await file(S.refund, 'example-web', 'Check the rounding on a discount')
  await file(S.phone, 'portal', 'Check the menu on a phone')
  await file(S.phone, 'portal', 'Check the menu with high contrast')
  await file(S.exportLog, 'api-gateway', 'Check the audit export')
  await openPanel()
  const mine = [S.refund, S.phone, S.exportLog]
  await expect.poll(async () => only(await keys(), mine)).toEqual(mine)
  await row(S.refund).click()
  await expect(row(S.refund)).toHaveAttribute('aria-expanded', 'true')
  await expect(countOf(S.refund)).toHaveText('2')
  await expect(countOf(S.refund)).toBeVisible()

  // The count drops from 2 to 1 as a card is answered with the pointer on it: no row moves, in
  // any frame (the verifier saw every row below jump 2px for one frame).
  const handled = page
    .locator(`${PANEL} [data-ym-session="${S.refund}"] > [data-testid="your-move-card"]`)
    .getByRole('button', { name: 'Already handled' })
  await handled.scrollIntoViewIfNeeded()
  await handled.hover()
  const all = await keys()
  await startFrames(page)
  await handled.click()
  await page.waitForTimeout(500)
  let rec = await stopFrames(page)
  expect(rec.frames).toBeGreaterThan(5)
  expect(moved(rec, [...all, '__head'])).toEqual([])
  await expect(countOf(S.refund)).toBeHidden()

  // Main closes the other card of that open session while the pointer is still in: its row
  // keeps its place, and no row moves in any frame.
  const second = await cardIdOf('Check the rounding on a discount')
  expect(all).toContain(second)
  await startFrames(page)
  await exitByMain(second)
  await page.waitForTimeout(500)
  rec = await stopFrames(page)
  expect(moved(rec, [...all, '__head'])).toEqual([])
  expect(await keys()).toEqual(all)

  // Main closes a card of a CLOSED session (2 to 1) under a pointer resting on a row below it.
  // (hover() scrolls the row into the panel first: a pointer below the fold would have left it.)
  await row(S.exportLog).hover()
  await page.waitForTimeout(100)
  await startFrames(page)
  await exitByMain(await cardIdOf('Check the menu on a phone'))
  await page.waitForTimeout(500)
  rec = await stopFrames(page)
  expect(moved(rec, [...all, '__head'])).toEqual([])
  await expect(countOf(S.phone)).toBeHidden()
})

test('arrival waits', async () => {
  // A session with one card, and one below it; the panel opened afresh, the first one open.
  await leavePanel()
  await file(S.gift, 'example-web', 'Check the rounding on a gift card')
  await file(S.after, 'portal', 'Check the footer links')
  const head = page.locator(HEAD)
  if ((await head.getAttribute('aria-expanded')) === 'true') await head.click()
  await openPanel()
  await expect.poll(async () => only(await keys(), [S.gift, S.after])).toEqual([S.gift, S.after])
  if ((await row(S.gift).getAttribute('aria-expanded')) !== 'true') await row(S.gift).click()
  await expect(row(S.gift)).toHaveAttribute('aria-expanded', 'true')
  await row(S.gift).hover()
  const all = await keys()
  const cards = await cardsInTitle()

  // Two cards arrive for the open session, and one for a session the panel does not show yet.
  await startFrames(page)
  await file(S.gift, 'example-web', 'Check the rounding on a voucher')
  await file(S.gift, 'example-web', 'Check the rounding on a store credit')
  await file(S.dash, 'api-gateway', 'Check the retry dashboard again')
  // The count and the dock's tooltip change at once...
  await expect(countOf(S.gift)).toHaveText('3')
  await expect.poll(cardsInTitle).toBe(cards + 3)
  // ...a new session joins at the end...
  await expect.poll(keys).toEqual([...all, S.dash])
  await page.waitForTimeout(300)
  const rec = await stopFrames(page)
  // ...and no row that was there moved: the cards for the open session are not drawn yet.
  expect(moved(rec, [...all, '__head'])).toEqual([])
  const gift = page.locator(`${PANEL} [data-ym-session="${S.gift}"]`)
  await expect(gift.locator('[data-ym-card]')).toHaveCount(0)

  // The pointer and the focus leave: they join at the end of their session.
  await leavePanel()
  await expect(gift.locator('[data-ym-card]')).toHaveCount(2)
  await expect(gift.locator('[data-ym-card]').last()).toContainText('store credit')
})

test('dock head keys', async () => {
  // The tree's keyboard cursor sits on a folder (delta 2, finding F): Enter on the dock head used
  // to fold or unfold that folder as well as the panel.
  await leavePanel()
  await page.locator('body').focus()
  await page.keyboard.press('ArrowDown')
  await expect.poll(async () => (await sidebarState()).cursor).not.toBe('null')
  const sidebar = await sidebarState()

  const head = page.locator(HEAD)
  await head.focus()
  const was = await head.getAttribute('aria-expanded')
  const flip = (v: string | null): string => (v === 'true' ? 'false' : 'true')
  // Enter and Space press the head: the panel folds or opens, and nothing else moves.
  await page.keyboard.press('Enter')
  await expect(head).toHaveAttribute('aria-expanded', flip(was))
  expect(await sidebarState()).toEqual(sidebar)
  await page.keyboard.press('Space')
  await expect(head).toHaveAttribute('aria-expanded', was ?? 'false')
  expect(await sidebarState()).toEqual(sidebar)

  // A chord still reaches the app from the head: Ctrl+Shift+F opens the jump palette.
  await head.focus()
  await page.keyboard.press('Control+Shift+F')
  const jump = page.locator('[role="dialog"]').filter({ has: page.locator('input') })
  await expect(jump).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(jump).toHaveCount(0)
})
