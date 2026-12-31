// @vitest-environment jsdom
/**
 * Return here by session (spec docs/specs/2026-12-02-your-move-by-session, slice S-2): in mode
 * Live the panel lists one row per session, the ask that has waited longest on the row, and a
 * click opens it. The pure half (grouping, held order, paging) is tested on the view model; the
 * rendered half mounts the zone. Box geometry (no shift) and the keyboard run in the built app:
 * tests/e2e/ci/return-here-by-session.spec.ts.
 *
 * Neutral vocabulary only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import { i18n } from '@renderer/i18n'
import type { CardView } from '../../src/main/your-move/core'
import SidebarReturnZone from '../../src/renderer/src/components/SidebarReturnZone.vue'
import {
  QUEUE_PAGE,
  SESSION_PAGE,
  SESSIONLESS_KEY,
  formatAge,
  groupBySession,
  inHeldOrder,
  nextFocusAfter,
  orderOf,
  queueCards,
  shownSessions
} from '../../src/renderer/src/lib/your-move-view'
import { useLayoutStore } from '../../src/renderer/src/stores/layout'
import { useYourMoveStore } from '../../src/renderer/src/stores/your-move'

const NAMES: Record<string, string> = {
  'sess-a': 'Webhook retry policy',
  'sess-b': 'Checkout tax rounding',
  'sess-c': 'Audit log retention'
}
const FOLDERS: Record<string, string> = {
  'sess-a': 'api-gateway',
  'sess-b': 'example-web',
  'sess-c': 'portal'
}

// The zone names a session only through the id index (BUG-261): no folder scan.
const sessionsFake = vi.hoisted(() => ({
  forgottenSessions: [] as unknown[],
  allSessions: [] as unknown[],
  index: new Map<string, unknown>(),
  activateSession: vi.fn((_id: string) => true),
  markSessionSeen: vi.fn(),
  folderAliasOf: vi.fn((_id: string) => ''),
  rowIdOf: (id: string) => id,
  get sessionIndex() {
    return this.index
  }
}))
vi.mock('../../src/renderer/src/stores/sessions', () => ({ useSessionsStore: () => sessionsFake }))
vi.mock('../../src/renderer/src/stores/missions', () => ({
  useMissionsStore: () => ({ openMissionDropdown: vi.fn() })
}))

const NOW = 1_800_000_000_000
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

let seq = 0
const card = (sessionId: string, age: number, over: Partial<CardView> = {}): CardView => ({
  id: over.id ?? `card-${seq + 1}`,
  sessionId,
  folder: `/org/proj/${FOLDERS[sessionId] ?? 'www'}`,
  kind: 'go_no_go',
  ask: `Ask ${++seq} of ${sessionId}`,
  source: 'judge',
  lane: 'live',
  openedAt: NOW - age,
  updatedAt: NOW - age,
  answerable: true,
  optionDeliverable: [],
  ...over
})

let wrapper: VueWrapper | null = null
let list: CardView[] = []
let changed: (() => void) | null = null
let exitCard: ReturnType<typeof vi.fn>

function seedNames(ids: Iterable<string>): void {
  sessionsFake.index = new Map(
    [...ids].map((id) => [
      id,
      {
        session: { sessionId: id, summary: NAMES[id] ?? `Session ${id}` },
        folderAlias: FOLDERS[id] ?? 'www'
      }
    ])
  )
  sessionsFake.allSessions = [...sessionsFake.index.values()].map(
    (v) => (v as { session: unknown }).session
  )
}

async function mountZone(cards: CardView[], open = true): Promise<VueWrapper> {
  list = cards
  seedNames(new Set(cards.map((c) => c.sessionId)))
  exitCard = vi.fn(async (args: { cardId: string }) => {
    list = list.map((c) =>
      c.id === args.cardId ? { ...c, closedAt: NOW, closedBy: 'not-for-me' as const } : c
    )
    return { ok: true }
  })
  ;(window as unknown as { api: unknown }).api = {
    yourMoveList: vi.fn(async () => structuredClone(list)),
    yourMovePrefsGet: vi.fn(async () => ({ mode: 'live' })),
    onYourMoveChanged: vi.fn((cb: () => void) => {
      changed = cb
      return () => undefined
    }),
    yourMoveExit: exitCard,
    shellOpenExternal: vi.fn(async () => undefined)
  }
  wrapper = mount(SidebarReturnZone, { attachTo: document.body, global: { plugins: [i18n] } })
  await flushPromises()
  // An empty dock section folds itself: the operator opens it once there is something in it.
  useLayoutStore().returnHereOpen = open
  await nextTick()
  return wrapper
}

/** Main re-lists: the store refreshes as it does on `yourMove:changed`. */
async function relist(cards: CardView[]): Promise<void> {
  list = cards
  seedNames(new Set(cards.map((c) => c.sessionId)))
  changed?.()
  await flushPromises()
  await nextTick()
}

const sessionEls = (w: VueWrapper) => w.findAll('[data-ym-session]')
const sessionIds = (w: VueWrapper): string[] =>
  sessionEls(w).map((s) => s.attributes('data-ym-session')!)
const sessionEl = (w: VueWrapper, id: string) => w.get(`[data-ym-session="${id}"]`)
const headRow = (w: VueWrapper, id: string) => sessionEl(w, id).get('[data-ym-row]')
const bodies = (w: VueWrapper) => w.findAll('[data-testid="your-move-card"]')
const bodyIds = (w: VueWrapper): string[] => bodies(w).map((b) => b.attributes('data-card-id')!)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  setActivePinia(createPinia())
  seq = 0
  changed = null
  sessionsFake.forgottenSessions = []
  sessionsFake.activateSession.mockClear()
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.useRealTimers()
  delete (window as unknown as { api?: unknown }).api
})

describe('grouping', () => {
  it('groups the open live cards by session, oldest waiting session first and oldest card first', () => {
    const cards = [
      card('sess-b', 2 * DAY, { id: 'b1' }),
      card('sess-a', 8 * DAY, { id: 'a1' }),
      card('sess-a', 3 * HOUR, { id: 'a2' }),
      card('sess-c', 10 * MIN, { id: 'c1' }),
      card('sess-b', 5 * DAY, { id: 'b0' }),
      card('sess-c', 9 * DAY, { id: 'gone', closedAt: NOW, closedBy: 'answered' }),
      card('sess-c', 9 * DAY, { id: 'observe', lane: 'observe' })
    ]
    const groups = groupBySession(queueCards(cards))
    expect(groups.map((g) => g.sessionId)).toEqual(['sess-a', 'sess-b', 'sess-c'])
    expect(groups.map((g) => g.cards.map((c) => c.id))).toEqual([
      ['a1', 'a2'],
      ['b0', 'b1'],
      ['c1']
    ])
  })

  it('every open live card is reachable from exactly one group', () => {
    const sessions = ['sess-a', 'sess-b', 'sess-c', 'sess-d', 'sess-e']
    const cards = Array.from({ length: 64 }, (_, i) =>
      card(sessions[(i * 7) % sessions.length], ((i * 37) % 97) * HOUR + i)
    )
    const queue = queueCards(cards)
    const groups = groupBySession(queue)
    const seen = groups.flatMap((g) => g.cards.map((c) => c.id))
    expect(seen.slice().sort()).toEqual(queue.map((c) => c.id).sort())
    expect(new Set(seen).size).toBe(seen.length)
    for (const g of groups) expect(g.cards.every((c) => c.sessionId === g.sessionId)).toBe(true)
  })

  it('renders one row per session that has an open live card, in that order', async () => {
    const w = await mountZone([
      card('sess-b', 2 * DAY, { id: 'b1' }),
      card('sess-a', 8 * DAY, { id: 'a1' }),
      card('sess-a', 3 * HOUR, { id: 'a2' }),
      card('sess-c', 10 * MIN, { id: 'c1' }),
      card('sess-c', 1 * DAY, { id: 'closed', closedAt: NOW - 1, closedBy: 'answered' })
    ])
    expect(sessionIds(w)).toEqual(['sess-a', 'sess-b', 'sess-c'])
    // A closed row holds the ask that has waited longest, not every card.
    expect(sessionEl(w, 'sess-a').get('[data-ym-ask]').text()).toBe('Ask 2 of sess-a')
    // Every open live card is reachable from exactly one row: open them all and count.
    for (const id of sessionIds(w)) {
      if (sessionEl(w, id).attributes('data-open') !== 'true') await headRow(w, id).trigger('click')
    }
    const reach = [
      ...bodyIds(w),
      ...w.findAll('[data-ym-card]').map((r) => r.attributes('data-ym-card')!)
    ]
    expect(reach.slice().sort()).toEqual(['a1', 'a2', 'b1', 'c1'].sort())
  })

  it('a closed row shows the name, the folder, the oldest ask, its age and the count above 1', async () => {
    const w = await mountZone([
      card('sess-a', 8 * DAY + 3 * HOUR, { id: 'a1', ask: 'Pick Redis or Postgres' }),
      card('sess-a', 3 * HOUR, { id: 'a2' }),
      card('sess-c', 47 * MIN, { id: 'c1', ask: 'Keep audit logs for 1 year?' })
    ])
    const a = sessionEl(w, 'sess-a')
    expect(a.get('[data-ym-name]').text()).toBe('Webhook retry policy')
    expect(a.get('[data-ym-folder]').text()).toBe('api-gateway')
    expect(a.get('[data-ym-ask]').text()).toBe('Pick Redis or Postgres')
    expect(a.get('[data-ym-age]').text()).toBe('8d')
    expect(a.get('[data-ym-count]').text()).toBe('2')
    const c = sessionEl(w, 'sess-c')
    expect(c.get('[data-ym-age]').text()).toBe('47m')
    // One card: no count is drawn, but its box stays (delta 1 A: no :empty toggle).
    expect(c.get('[data-ym-count]').classes()).toContain('ym-cnt-off')
    expect(c.get('[data-ym-count]').attributes('aria-hidden')).toBe('true')
    expect(a.get('[data-ym-count]').classes()).not.toContain('ym-cnt-off')
    // The full clock is in the tooltip, and the row is named for assistive tech.
    const row = headRow(w, 'sess-a')
    expect(row.attributes('title')).toContain('8d 03h 00m')
    expect(row.attributes('aria-label')).toContain('Webhook retry policy')
    expect(row.attributes('aria-label')).toContain('2 cards')
  })

  it('a row age shows its largest unit only', () => {
    expect(formatAge(30_000)).toBe('0m')
    expect(formatAge(47 * MIN)).toBe('47m')
    expect(formatAge(3 * HOUR + 59 * MIN)).toBe('3h')
    expect(formatAge(8 * DAY + 23 * HOUR)).toBe('8d')
  })

  it('model-written text on a row renders as literal text', async () => {
    const ask = '<img src=x onerror="boom()"> Merge **now**'
    const w = await mountZone([card('sess-a', DAY, { ask })])
    expect(sessionEl(w, 'sess-a').get('[data-ym-ask]').text()).toBe(ask)
    expect(w.find('img').exists()).toBe(false)
  })
})

describe('opening', () => {
  const three = (): CardView[] => [
    card('sess-a', 8 * DAY, { id: 'a1', context: 'Redis is already in the stack.' }),
    card('sess-a', 5 * DAY, { id: 'a2' }),
    card('sess-a', 2 * DAY, { id: 'a3' }),
    card('sess-b', 1 * DAY, { id: 'b1' })
  ]

  it('a closed row renders no card body', async () => {
    const w = await mountZone(three())
    expect(bodies(w)).toHaveLength(0)
    expect(w.findAll('[data-ym-card]')).toHaveLength(0)
  })

  it('one click opens the oldest card with its buttons, the others are rows below it', async () => {
    const w = await mountZone(three())
    await headRow(w, 'sess-a').trigger('click')
    expect(sessionEl(w, 'sess-a').attributes('data-open')).toBe('true')
    expect(headRow(w, 'sess-a').attributes('aria-expanded')).toBe('true')
    expect(bodyIds(w)).toEqual(['a1'])
    const body = bodies(w)[0]
    expect(body.text()).toContain('Redis is already in the stack.')
    expect(body.findAll('button').map((b) => b.text())).toEqual([
      'Go',
      'No-go',
      'Open session',
      'Not for me',
      'Already handled'
    ])
    const rows = sessionEl(w, 'sess-a').findAll('[data-ym-card]')
    expect(rows.map((r) => r.attributes('data-ym-card'))).toEqual(['a2', 'a3'])
    // The other session stays closed.
    expect(sessionEl(w, 'sess-b').attributes('data-open')).toBe('false')
  })

  it('a click on a card row opens it in place without closing any other', async () => {
    const w = await mountZone(three())
    await headRow(w, 'sess-a').trigger('click')
    await sessionEl(w, 'sess-a').get('[data-ym-card="a3"] [data-ym-row]').trigger('click')
    expect(bodyIds(w)).toEqual(['a1', 'a3'])
    await sessionEl(w, 'sess-a').get('[data-ym-card="a2"] [data-ym-row]').trigger('click')
    expect(bodyIds(w)).toEqual(['a1', 'a2', 'a3'])
    // Opening another session closes nothing either.
    await headRow(w, 'sess-b').trigger('click')
    expect(bodyIds(w)).toEqual(['a1', 'a2', 'a3', 'b1'])
    // A second click on a card row closes only that card.
    await sessionEl(w, 'sess-a').get('[data-ym-card="a2"] [data-ym-row]').trigger('click')
    expect(bodyIds(w)).toEqual(['a1', 'a3', 'b1'])
  })

  it('a panel with a single session starts it open', async () => {
    const w = await mountZone([card('sess-c', HOUR, { id: 'c1' })])
    expect(sessionEl(w, 'sess-c').attributes('data-open')).toBe('true')
    expect(bodyIds(w)).toEqual(['c1'])
  })

  it('an exit still closes the card and logs its label; a failed write keeps the card', async () => {
    const w = await mountZone(three())
    await headRow(w, 'sess-a').trigger('click')
    exitCard.mockResolvedValueOnce({ ok: false, reason: 'write failed' })
    const exit = (): ReturnType<VueWrapper['get']> =>
      bodies(w)[0]
        .findAll('button')
        .find((b) => b.text() === 'Not for me')!
    await exit().trigger('click')
    await flushPromises()
    expect(bodies(w)[0].get('[data-testid="your-move-exit-error"]').text()).toContain('still here')
    await exit().trigger('click')
    await flushPromises()
    await nextTick()
    expect(exitCard).toHaveBeenLastCalledWith({ cardId: 'a1', label: 'not-for-me' })
    expect(useYourMoveStore().count).toBe(3)
    // Nobody is in the panel: the card leaves and the next one becomes the row's ask.
    expect(sessionEl(w, 'sess-a').get('[data-ym-ask]').text()).toBe('Ask 2 of sess-a')
    expect(sessionsFake.activateSession).not.toHaveBeenCalled()
  })
})

describe('held at zero', () => {
  it('the last card answered with the pointer in stays in place, and goes once the pointer leaves', async () => {
    const w = await mountZone([card('sess-a', 3 * HOUR, { id: 'only' })])
    const section = w.get('[data-dock="return-here"]')
    section.element.dispatchEvent(new Event('pointerenter'))
    const body = w.get('[data-testid="your-move-card"][data-card-id="only"]')
    await body
      .findAll('button')
      .find((b) => b.text() === 'Not for me')!
      .trigger('click')
    await flushPromises()
    // No card is open any more, yet the section, its head and the held card are still there.
    expect(useYourMoveStore().sessionCount).toBe(0)
    expect(w.find('[data-dock="return-here"]').exists()).toBe(true)
    expect(w.get('[data-dock-head]').attributes('aria-expanded')).toBe('true')
    const held = w.get('[data-testid="your-move-card"][data-card-id="only"]')
    expect(held.classes()).toContain('ym-done')
    expect(held.text()).toContain('Not for me')
    expect(held.findAll('button')).toHaveLength(0)

    section.element.dispatchEvent(new Event('pointerleave'))
    await new Promise((r) => setTimeout(r, 260))
    await flushPromises()
    expect(w.find('[data-dock="return-here"]').exists()).toBe(false)
  })

  it('a section folded away with the pointer in does not keep holding cards once it is back', async () => {
    const w = await mountZone([card('sess-a', 3 * HOUR, { id: 'only' })])
    w.get('[data-dock="return-here"]').element.dispatchEvent(new Event('pointerenter'))
    await w
      .get('[data-testid="your-move-card"][data-card-id="only"]')
      .findAll('button')
      .find((b) => b.text() === 'Not for me')!
      .trigger('click')
    await flushPromises()
    // The head folds the held card away: the section unmounts under the pointer, no pointerleave.
    await w.get('[data-dock-head]').trigger('click')
    await nextTick()
    expect(w.find('[data-dock="return-here"]').exists()).toBe(false)

    // Later a card arrives and the panel is opened from the keyboard, the pointer elsewhere.
    const next = card('sess-b', HOUR, { id: 'b1' })
    await relist([next])
    useLayoutStore().returnHereOpen = true
    await nextTick()
    expect(bodyIds(w)).toEqual(['b1'])

    // Main closes it: nobody is in the panel, so it leaves at once instead of being held.
    await relist([{ ...next, closedAt: NOW, closedBy: 'not-for-me' }])
    expect(w.find('[data-dock="return-here"]').exists()).toBe(false)
  })

  it('a focusout just before unmount arms no timer on the unmounted panel', async () => {
    const w = await mountZone([card('sess-a', HOUR, { id: 'a1' }), card('sess-b', MIN)])
    const spy = vi.spyOn(globalThis, 'setTimeout')
    w.get('[data-dock="return-here"]').element.dispatchEvent(new FocusEvent('focusout'))
    w.unmount()
    wrapper = null
    await new Promise((r) => setTimeout(r, 20))
    expect(spy.mock.calls.filter(([, ms]) => ms === 200)).toHaveLength(0)
    spy.mockRestore()
  })
})

describe('dock count', () => {
  it('the dock head counts sessions, and its tooltip and accessible name count cards', async () => {
    const w = await mountZone([
      card('sess-a', 8 * DAY, { id: 'a1' }),
      card('sess-a', 3 * HOUR, { id: 'a2' }),
      card('sess-a', 2 * HOUR, { id: 'a3' }),
      card('sess-b', 2 * DAY, { id: 'b1' }),
      card('sess-c', 3_723_000, { id: 'c1' })
    ])
    const head = w.get('[data-dock-head]')
    const count = w.get('[data-testid="your-move-eyebrow"]')
    expect(count.text()).toContain('3')
    expect(count.text()).not.toContain('5')
    expect(count.text()).toContain('8d 00h 00m')
    expect(head.attributes('title')).toContain('3 sessions')
    expect(head.attributes('title')).toContain('5 cards')
    expect(head.attributes('aria-label')).toContain('Return here')
    expect(head.attributes('aria-label')).toContain('3 sessions')
    expect(head.attributes('aria-label')).toContain('5 cards')
    expect(useYourMoveStore().sessionCount).toBe(3)
  })

  it('one session with one card says so in the singular', async () => {
    const w = await mountZone([card('sess-a', HOUR, { id: 'a1' })])
    const head = w.get('[data-dock-head]')
    expect(head.attributes('title')).toContain('1 session,')
    expect(head.attributes('title')).toContain('1 card')
  })
})

describe('stable order', () => {
  it('holds the order it opened with and appends what arrives', () => {
    const before = groupBySession(
      queueCards([
        card('sess-a', 5 * DAY, { id: 'a1' }),
        card('sess-a', HOUR, { id: 'a2' }),
        card('sess-b', 2 * DAY, { id: 'b1' })
      ])
    )
    const held = orderOf(before)
    // a1 is answered (sess-a's oldest is now 1h, younger than sess-b), a new card and a new
    // session arrive. Natural order would put sess-b first; the held order does not move.
    const after = groupBySession(
      queueCards([
        card('sess-a', HOUR, { id: 'a2' }),
        card('sess-b', 2 * DAY, { id: 'b1' }),
        card('sess-c', 3 * DAY, { id: 'c1' }),
        card('sess-a', 6 * DAY, { id: 'a0' })
      ])
    )
    // Natural order: sess-a (a0, 6d), sess-c (3d), sess-b (2d).
    expect(after.map((g) => g.sessionId)).toEqual(['sess-a', 'sess-c', 'sess-b'])
    const shown = inHeldOrder(after, held)
    expect(shown.map((g) => g.sessionId)).toEqual(['sess-a', 'sess-b', 'sess-c'])
    // Inside a session too: the new card joins at the end, even when it is older.
    expect(shown[0].cards.map((c) => c.id)).toEqual(['a2', 'a0'])
    // Without a held order it is the natural order.
    expect(inHeldOrder(after, null).map((g) => g.sessionId)).toEqual(['sess-a', 'sess-c', 'sess-b'])
  })

  it('a card that arrives while the panel is open joins at the end; reopening re-sorts', async () => {
    const w = await mountZone([
      card('sess-a', 5 * DAY, { id: 'a1' }),
      card('sess-b', 2 * DAY, { id: 'b1' })
    ])
    expect(sessionIds(w)).toEqual(['sess-a', 'sess-b'])
    // A session older than both arrives, and sess-a's only card is replaced by a young one.
    await relist([
      card('sess-a', 10 * MIN, { id: 'a2' }),
      card('sess-b', 2 * DAY, { id: 'b1' }),
      card('sess-c', 9 * DAY, { id: 'c1' })
    ])
    expect(sessionIds(w)).toEqual(['sess-a', 'sess-b', 'sess-c'])
    // Fold and open the panel again: now it is oldest first.
    await w.get('[data-dock-head]').trigger('click')
    await w.get('[data-dock-head]').trigger('click')
    await nextTick()
    expect(sessionIds(w)).toEqual(['sess-c', 'sess-b', 'sess-a'])
  })
})

describe('bounded', () => {
  const big = (): CardView[] =>
    Array.from({ length: 1_500 }, (_, i) =>
      card(`sess-${i % 300}`, (1_500 - i) * MIN, { id: `big-${i}` })
    )

  it('with 1,500 open cards over 300 sessions it renders at most 50 rows until more are asked for', async () => {
    const w = await mountZone(big())
    expect(SESSION_PAGE).toBe(50)
    expect(sessionEls(w)).toHaveLength(SESSION_PAGE)
    // A closed row renders no hidden card: no body and no card row anywhere.
    expect(bodies(w)).toHaveLength(0)
    expect(w.findAll('[data-ym-card]')).toHaveLength(0)
    // The head still counts every session.
    expect(w.get('[data-testid="your-move-eyebrow"]').text()).toContain('300')
    const more = w.get('[data-testid="your-move-more"]')
    expect(more.text()).toContain('50')
    expect(more.text()).toContain('250')
    await more.trigger('click')
    expect(sessionEls(w)).toHaveLength(2 * SESSION_PAGE)
  })

  it('an open session renders at most 25 cards until more are asked for', async () => {
    const cards = Array.from({ length: 60 }, (_, i) =>
      card('sess-a', (100 - i) * HOUR, { id: `a-${i}` })
    ).concat([card('sess-b', HOUR, { id: 'b1' })])
    const w = await mountZone(cards)
    await headRow(w, 'sess-a').trigger('click')
    const a = sessionEl(w, 'sess-a')
    // The open card plus the rows below it.
    expect(QUEUE_PAGE).toBe(25)
    expect(
      a.findAll('[data-testid="your-move-card"]').length + a.findAll('[data-ym-card]').length
    ).toBe(QUEUE_PAGE)
    const more = a.get('[data-testid="your-move-more-cards"]')
    expect(more.text()).toContain('25')
    expect(more.text()).toContain('35')
    await more.trigger('click')
    expect(a.findAll('[data-ym-card]').length + 1).toBe(2 * QUEUE_PAGE)
  })

  it('one 1 s tick writes no text on rows whose ages did not change', async () => {
    const w = await mountZone(big())
    let writes = 0
    const observer = new MutationObserver((records) => {
      for (const r of records) writes += r.type === 'characterData' ? 1 : r.addedNodes.length
    })
    observer.observe(w.element, { childList: true, characterData: true, subtree: true })
    const yourMove = useYourMoveStore()
    yourMove.now += 1_000
    await nextTick()
    await nextTick()
    observer.disconnect()
    // Ages are whole minutes plus 0 s: one second later no row's largest unit changed; the dock
    // head's own clock (minutes) did not change either.
    expect(writes).toBe(0)
  })
})

// ---- delta 1 (verifier findings A to D on PR #423) ----

const press = (el: Element, key: string, opts: KeyboardEventInit = {}): void => {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts }))
}
const tabStops = (w: VueWrapper): number =>
  [...w.get('[data-dock-body]').element.querySelectorAll<HTMLElement>('button, [tabindex]')].filter(
    (el) => el.tabIndex >= 0
  ).length

describe('count box (delta 1 A)', () => {
  it('the count never goes empty when it drops to one: its figure is replaced, then hidden', async () => {
    const w = await mountZone([
      card('sess-a', 5 * DAY, { id: 'a1' }),
      card('sess-a', 4 * DAY, { id: 'a2' }),
      card('sess-b', DAY, { id: 'b1' })
    ])
    const el = sessionEl(w, 'sess-a').get('[data-ym-count]').element
    expect(el.textContent).toBe('2')
    expect(el.classList.contains('ym-cnt-off')).toBe(false)
    const records: MutationRecord[] = []
    const observer = new MutationObserver((r) => records.push(...r))
    observer.observe(el, { childList: true, characterData: true, subtree: true })
    await relist([card('sess-a', 4 * DAY, { id: 'a2' }), card('sess-b', DAY, { id: 'b1' })])
    records.push(...observer.takeRecords())
    observer.disconnect()
    // The same element; every change that removed its text put a text in its place.
    expect(sessionEl(w, 'sess-a').get('[data-ym-count]').element).toBe(el)
    expect(records.length).toBeGreaterThan(0)
    for (const r of records) {
      if (r.type === 'childList' && r.removedNodes.length > 0) {
        expect([...r.addedNodes].some((n) => n.nodeType === Node.TEXT_NODE)).toBe(true)
      }
    }
    expect(el.textContent).toBe('1')
    expect(el.classList.contains('ym-cnt-off')).toBe(true)
  })

  it('no stylesheet rule restyles an empty count', () => {
    const css = readFileSync('src/renderer/src/styles/main.css', 'utf8')
    expect(css).not.toMatch(/\.ym-cnt:empty/)
    expect(css).toMatch(/\.ym-cnt-off\s*\{[^}]*visibility:\s*hidden/)
  })
})

describe('arrivals wait (delta 1 B)', () => {
  const g = (sessionId: string, ids: string[]) => ({
    sessionId,
    cards: ids.map((id) => card(sessionId, HOUR, { id }))
  })

  it('while held, a card for an open session is counted at once and drawn when both leave', () => {
    const prev = shownSessions([g('sess-a', ['a1', 'a2']), g('sess-b', ['b1'])], [], false)
    const live = [g('sess-a', ['a1', 'a2', 'a3']), g('sess-b', ['b1', 'b2']), g('sess-c', ['c1'])]
    const held = shownSessions(live, prev, true, new Set(['sess-a']))
    expect(held.map((s) => s.sessionId)).toEqual(['sess-a', 'sess-b', 'sess-c'])
    // The open session draws no new row, but its count has the card.
    expect(held[0].cards.map((c) => c.card.id)).toEqual(['a1', 'a2'])
    expect(held[0].waiting).toBe(1)
    expect(held[0].left).toBe(3)
    // A closed session draws no card row at all: the card joins at once.
    expect(held[1].cards.map((c) => c.card.id)).toEqual(['b1', 'b2'])
    expect(held[1].waiting).toBe(0)
    // A new session joins at the end at once: nothing is below it.
    expect(held[2].cards.map((c) => c.card.id)).toEqual(['c1'])
    // Both left: it joins at the end of its session.
    const out = shownSessions(live, held, false, new Set(['sess-a']))
    expect(out[0].cards.map((c) => c.card.id)).toEqual(['a1', 'a2', 'a3'])
    expect(out[0].waiting).toBe(0)
  })

  it('a session whose drawn cards are all dealt with stays, and focus stays on it while one waits', () => {
    const prev = shownSessions([g('sess-a', ['a1']), g('sess-b', ['b1'])], [], false)
    const held = shownSessions(
      [g('sess-a', ['a9']), g('sess-b', ['b1'])],
      prev,
      true,
      new Set(['sess-a'])
    )
    expect(held[0].cards).toEqual([expect.objectContaining({ gone: true })])
    expect(held[0].waiting).toBe(1)
    expect(held[0].left).toBe(1)
    expect(nextFocusAfter(held, 'a1')).toEqual({ row: 'sess-a' })
  })

  it('in the panel: the count and the head change at once, the row comes when both leave', async () => {
    const base = [
      card('sess-a', 5 * DAY, { id: 'a1' }),
      card('sess-a', 4 * DAY, { id: 'a2' }),
      card('sess-b', DAY, { id: 'b1' })
    ]
    const w = await mountZone(base)
    await headRow(w, 'sess-a').trigger('click')
    const section = w.get('[data-dock="return-here"]').element
    section.dispatchEvent(new Event('pointerenter'))
    await relist([...base, card('sess-a', MIN, { id: 'a3' })])
    const rows = (): string[] =>
      sessionEl(w, 'sess-a')
        .findAll('[data-ym-card]')
        .map((r) => r.attributes('data-ym-card')!)
    expect(rows()).toEqual(['a2'])
    expect(sessionEl(w, 'sess-a').get('[data-ym-count]').text()).toBe('3')
    expect(w.get('[data-dock-head]').attributes('title')).toContain('4 cards')
    section.dispatchEvent(new Event('pointerleave'))
    await new Promise((r) => setTimeout(r, 260))
    await flushPromises()
    expect(rows()).toEqual(['a2', 'a3'])
  })

  it('closing and opening the session while held draws the waiting card', async () => {
    const base = [card('sess-a', 5 * DAY, { id: 'a1' }), card('sess-b', DAY, { id: 'b1' })]
    const w = await mountZone(base)
    await headRow(w, 'sess-a').trigger('click')
    w.get('[data-dock="return-here"]').element.dispatchEvent(new Event('pointerenter'))
    await relist([...base, card('sess-a', MIN, { id: 'a3' })])
    expect(sessionEl(w, 'sess-a').findAll('[data-ym-card]')).toHaveLength(0)
    await headRow(w, 'sess-a').trigger('click')
    await headRow(w, 'sess-a').trigger('click')
    expect(
      sessionEl(w, 'sess-a')
        .findAll('[data-ym-card]')
        .map((r) => r.attributes('data-ym-card'))
    ).toEqual(['a3'])
  })
})

describe('panel keys stay in the panel (delta 1 C)', () => {
  let seen: string[] = []
  const spy = (e: KeyboardEvent): void => {
    seen.push(`${e.ctrlKey ? 'Ctrl+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.key}`)
  }
  beforeEach(() => {
    seen = []
    window.addEventListener('keydown', spy)
  })
  afterEach(() => window.removeEventListener('keydown', spy))

  it('the keys the panel uses never reach the window; chords and other keys do', async () => {
    const w = await mountZone([
      card('sess-a', 5 * DAY, { id: 'a1' }),
      card('sess-a', 4 * DAY, { id: 'a2' }),
      card('sess-b', DAY, { id: 'b1' })
    ])
    const row = headRow(w, 'sess-a').element as HTMLElement
    row.focus()
    for (const k of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ']) {
      press(document.activeElement!, k)
    }
    row.focus()
    press(row, 'ArrowRight')
    await flushPromises()
    expect(headRow(w, 'sess-a').attributes('aria-expanded')).toBe('true')
    // The open card's buttons: Enter and Space press them, the arrows walk them.
    const action = sessionEl(w, 'sess-a').get('[data-ym-action]').element
    for (const k of ['Enter', ' ', 'ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Escape']) {
      press(action, k)
    }
    await flushPromises()
    press(row, 'Escape')
    await flushPromises()
    expect(headRow(w, 'sess-a').attributes('aria-expanded')).toBe('false')
    expect(seen).toEqual([])
    // What the panel does not use goes on to the app.
    press(row, 'Escape')
    press(row, 'ArrowDown', { ctrlKey: true })
    press(row, 'F', { ctrlKey: true, shiftKey: true })
    press(row, 'a')
    press(row, 'Tab')
    press(row, 'F2')
    expect(seen).toEqual(['Escape', 'Ctrl+ArrowDown', 'Ctrl+Shift+F', 'a', 'Tab', 'F2'])
    // A chord moves nothing in the panel.
    expect(document.activeElement).toBe(row)
  })
})

describe('show more by keyboard (delta 1 D)', () => {
  it('"Show N more" sessions is the last stop of the arrow walk; it shows them and focuses the first new row', async () => {
    const w = await mountZone(
      Array.from({ length: 60 }, (_, i) => card(`sess-${i}`, (100 - i) * HOUR, { id: `s-${i}` }))
    )
    const first = headRow(w, 'sess-0').element as HTMLElement
    first.focus()
    press(first, 'End')
    const more = w.get('[data-testid="your-move-more"]').element as HTMLElement
    expect(document.activeElement).toBe(more)
    expect(tabStops(w)).toBe(1)
    press(more, 'ArrowUp')
    expect(document.activeElement).toBe(headRow(w, 'sess-49').element)
    press(document.activeElement!, 'ArrowDown')
    expect(document.activeElement).toBe(more)
    more.click()
    await flushPromises()
    await nextTick()
    expect(sessionEls(w)).toHaveLength(60)
    expect(document.activeElement).toBe(headRow(w, 'sess-50').element)
    expect(tabStops(w)).toBe(1)
  })

  it('the cards "Show N more" of an open session follows its last card row; it focuses the first new card', async () => {
    const w = await mountZone(
      Array.from({ length: 30 }, (_, i) =>
        card('sess-a', (100 - i) * HOUR, { id: `a-${i}` })
      ).concat([card('sess-b', HOUR, { id: 'b1' })])
    )
    await headRow(w, 'sess-a').trigger('click')
    const row = headRow(w, 'sess-a').element as HTMLElement
    row.focus()
    for (let i = 0; i < QUEUE_PAGE; i++) press(document.activeElement!, 'ArrowDown')
    const more = w.get('[data-testid="your-move-more-cards"]').element as HTMLElement
    expect(document.activeElement).toBe(more)
    press(more, 'ArrowDown')
    expect(document.activeElement).toBe(headRow(w, 'sess-b').element)
    press(document.activeElement!, 'ArrowUp')
    expect(document.activeElement).toBe(more)
    more.click()
    await flushPromises()
    await nextTick()
    expect(document.activeElement).toBe(
      sessionEl(w, 'sess-a').get('[data-ym-card="a-25"] [data-ym-row]').element
    )
    expect(tabStops(w)).toBe(1)
  })
})

describe('cards with no session (automations, watchdogs)', () => {
  const needs = (over: Partial<CardView> = {}): CardView =>
    card('', 3 * HOUR, {
      id: 'n1',
      source: 'automations',
      kind: 'provide',
      ask: 'nightly-triage failed 3 times in api-gateway',
      needs: { rowId: 'failures:nightly-triage', action: 'tryAgain' },
      ...over
    })
  const offer = (over: Partial<CardView> = {}): CardView =>
    card('', HOUR, {
      id: 'w1',
      source: 'watchdogs',
      ask: '2 old delivery watchdogs are no longer needed',
      askKey: { key: 'automations.update.row', params: { n: '2' } },
      ...over
    })
  const automationsRow = (w: VueWrapper) => sessionEl(w, SESSIONLESS_KEY)

  it('keeps them in one group of their own, every card still in exactly one group', () => {
    const queue = queueCards([card('sess-a', DAY, { id: 'a1' }), needs(), offer()])
    const groups = groupBySession(queue)
    expect(groups.map((g) => g.sessionId)).toEqual(['sess-a', SESSIONLESS_KEY])
    expect(groups.map((g) => g.cards.map((c) => c.id))).toEqual([['a1'], ['n1', 'w1']])
  })

  it('names the row Automations, with no folder and no empty key', async () => {
    const w = await mountZone([card('sess-a', DAY, { id: 'a1' }), needs(), offer()])
    const row = automationsRow(w)
    expect(row.get('[data-ym-name]').text()).toBe('Automations')
    expect(row.find('[data-ym-folder]').exists()).toBe(false)
    expect(row.get('[data-ym-count]').text()).toBe('2')
    expect(row.get('[data-ym-ask]').text()).toBe('nightly-triage failed 3 times in api-gateway')
    const head = row.get('[data-ym-row]')
    expect(head.attributes('data-ym-key')).toBe(SESSIONLESS_KEY)
    expect(head.attributes('title')).toContain('Automations\n2 cards')
    expect(head.attributes('title')).not.toContain('·')
    expect(head.attributes('aria-label')).toContain('Automations, 2 cards')
  })

  it('renders the plural ask of a system card from its own key', async () => {
    const w = await mountZone([offer({ ask: 'fallback' })])
    expect(automationsRow(w).get('[data-ym-ask]').text()).toBe(
      '2 old delivery watchdogs are no longer needed'
    )
  })

  it('counts the row in the dock head, and only real sessions in its tooltip', async () => {
    const w = await mountZone([card('sess-a', DAY, { id: 'a1' }), needs(), offer()])
    const head = w.get('[data-dock-head]')
    expect(head.text()).toContain('2')
    expect(head.attributes('title')).toBe('1 session, 3 cards waiting')
    await relist([needs(), offer()])
    expect(w.get('[data-dock-head]').attributes('title')).toBe('2 cards waiting')
  })

  it('gives the watchdogs offer its why line, its two buttons and no exits', async () => {
    const w = await mountZone([offer()])
    const body = w.get('[data-card-id="w1"]')
    expect(body.text()).toContain('Harnu now watches missions by itself, without using Claude')
    expect(body.findAll('button').map((b) => b.text())).toEqual(['Keep them', 'Review'])
  })

  it('moves the focus on once Keep them has dealt with the offer', async () => {
    const w = await mountZone([offer(), card('sess-a', MIN, { id: 'a1' })])
    const keepCall = vi.fn(async () => undefined)
    ;(window.api as unknown as Record<string, unknown>).schedulerWatchdogsKeep = keepCall
    await automationsRow(w).get('[data-ym-row]').trigger('click')
    await nextTick()
    const keep = w.get('[data-card-id="w1"] button')
    ;(keep.element as HTMLElement).focus()
    await keep.trigger('click')
    await flushPromises()
    expect(keepCall).toHaveBeenCalled()
    expect(document.activeElement?.getAttribute('data-ym-key')).toBe('sess-a')
  })

  it('gives an Automations card its solving button and both exits', async () => {
    const w = await mountZone([needs()])
    const body = w.get('[data-card-id="n1"]')
    expect(body.findAll('button').map((b) => b.text())).toEqual([
      'Try again',
      'Not for me',
      'Already handled'
    ])
  })
})
