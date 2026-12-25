// @vitest-environment jsdom
/**
 * Automations P4 S-5 — Needs you on the takeover (AC-13; design.md §6 "Automations (takeover)" →
 * "Needs you", spec §Needs you).
 *
 * At most 4 rows, then "Show {n} more". No row has a dismiss: a row leaves when its cause does.
 * The button that solves a row is the last one and `soft`, the others `ghost`. Each button does
 * what the spec's table says: Open goes to the automation, Copy command / Try again / Remove it
 * here / Keep them ask main through `automations:needsAct`, Choose folder asks for a folder first,
 * and Review opens the old watchdogs dialog over this takeover. An `automations` Your move card
 * shows the row's solving action instead of the session's Open session. A row that appears while
 * the takeover is open is announced once, in a polite live region.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AutomationsView from '../../src/renderer/src/components/AutomationsView.vue'
import YourMoveCard from '../../src/renderer/src/components/YourMoveCard.vue'
import { watchdogReviewRequested } from '../../src/renderer/src/components/WatchdogReviewDialog.vue'
import { i18n } from '../../src/renderer/src/i18n'
import { useAutomationsStore } from '../../src/renderer/src/stores/automations'
import { buttonsFor } from '../../src/renderer/src/lib/your-move-view'
import type { AutomationView, NeedsRow } from '../../src/preload'
import type { CardView } from '../../src/main/your-move/core'

const sessionsFake = vi.hoisted(() => ({
  folders: [] as unknown[],
  allSessions: [] as unknown[],
  sessionIndex: new Map(),
  activateSession: vi.fn((_id: string) => true)
}))
vi.mock('../../src/renderer/src/stores/sessions', () => ({ useSessionsStore: () => sessionsFake }))
vi.mock('../../src/renderer/src/stores/missions', () => ({
  useMissionsStore: () => ({ openMissionDropdown: vi.fn() })
}))

const NOW = 1_800_000_000_000
const MIN = 60_000

function auto(over: Partial<AutomationView> & { id: string }): AutomationView {
  const folders = over.folders ?? ['/work/api-gateway']
  return {
    name: over.id,
    enabled: true,
    subject: 'upkeep',
    origin: { by: 'operator' },
    triggers: [{ kind: 'interval', everyMinutes: 30 }],
    conditions: [],
    do: { kind: 'prompt', prompt: 'Check the build.' },
    folders,
    mode: 'observe',
    model: 'sonnet',
    effort: 'high',
    timeoutSeconds: 1200,
    carryLastResult: false,
    ifMissed: 'skip',
    runOnBoot: false,
    notifyOn: 'failure',
    perFolder: Object.fromEntries(folders.map((f) => [f, { failureStreak: 0, seenKeys: [] }])),
    projects: folders.map((folder) => ({ folder, running: false, usefulThisWeek: 0 })),
    days: [],
    usefulThisWeek: 0,
    ...over
  } as AutomationView
}

const ITEMS = [
  auto({ id: 'pr', name: 'PR review', subject: 'prs', folders: ['/work/portal', '/work/web-api'] }),
  auto({ id: 'deps', name: 'Dependency check', folders: ['/work/api-gateway', '/work/gone'] })
]

function row(over: Partial<NeedsRow> & Pick<NeedsRow, 'id' | 'kind'>): NeedsRow {
  return {
    tone: 'red',
    since: NOW - 21 * MIN,
    subjects: [],
    actions: ['open'],
    text: { key: 'automations.needs.folderGone', params: { project: over.id } },
    ask: over.id,
    ...over
  } as NeedsRow
}

const SIGNIN = row({
  id: 'signin:gh',
  kind: 'signin',
  since: NOW - 21 * MIN,
  subjects: [{ automationId: 'pr', name: 'PR review', folders: ['/work/portal', '/work/web-api'] }],
  actions: ['open', 'copyCommand'],
  text: { key: 'automations.needs.signIn', params: { service: 'GitHub', name: 'PR review' } },
  ask: 'GitHub sign-in expired, so PR review is paused',
  service: 'gh',
  command: 'gh auth login'
})
const FAILURES = row({
  id: 'failures:deps',
  kind: 'failures',
  since: NOW - 10 * MIN,
  subjects: [{ automationId: 'deps', name: 'Dependency check', folders: ['/work/api-gateway'] }],
  actions: ['open', 'tryAgain'],
  text: {
    key: 'automations.needs.failures',
    params: { name: 'Dependency check', project: 'api-gateway' }
  },
  ask: 'Dependency check failed 3 times in api-gateway'
})
const GONE = row({
  id: 'folder-gone:/work/gone',
  kind: 'folder-gone',
  tone: 'amber',
  since: NOW - 60 * MIN,
  subjects: [{ automationId: 'deps', name: 'Dependency check', folders: ['/work/gone'] }],
  actions: ['removeHere', 'chooseFolder'],
  text: { key: 'automations.needs.folderGone', params: { project: 'gone' } },
  ask: 'gone was not found',
  folder: '/work/gone',
  lastOf: []
})
const WATCHDOGS = row({
  id: 'watchdogs',
  kind: 'watchdogs',
  tone: 'amber',
  since: NOW - 120 * MIN,
  subjects: [],
  actions: ['keep', 'review'],
  text: { key: 'automations.update.row', params: { n: '18' } },
  ask: '18 old delivery watchdogs are no longer needed'
})
const FOUR = [SIGNIN, FAILURES, GONE, WATCHDOGS]

/** Six distinct folder-gone rows, for the "Show {n} more" cut. */
const SIX = Array.from({ length: 6 }, (_, i) =>
  row({
    id: `folder-gone:/work/p${i}`,
    kind: 'folder-gone',
    tone: 'amber',
    since: NOW - (60 - i) * MIN,
    subjects: [{ automationId: 'deps', name: 'Dependency check', folders: [`/work/p${i}`] }],
    actions: ['removeHere', 'chooseFolder'],
    text: { key: 'automations.needs.folderGone', params: { project: `p${i}` } },
    ask: `p${i} was not found`,
    folder: `/work/p${i}`,
    lastOf: []
  })
)

let pushNeeds: ((rows: NeedsRow[]) => void) | null = null

function stubApi(
  needs: NeedsRow[],
  opts: { readOnly?: string; picked?: string | null } = {}
): Record<string, ReturnType<typeof vi.fn>> {
  pushNeeds = null
  const api = {
    automationsList: vi.fn(async () => ({
      items: ITEMS,
      ...(opts.readOnly ? { readOnly: opts.readOnly } : {})
    })),
    automationsNeeds: vi.fn(async () => needs),
    // The detail screen (S-6) that Open reaches reads a run list; main always answers an array.
    automationsRuns: vi.fn(async () => []),
    automationsProjectRuns: vi.fn(async () => []),
    automationsNeedsAct: vi.fn(async (req: { action: string }) =>
      req.action === 'copyCommand' ? { ok: true, command: 'gh auth login' } : { ok: true }
    ),
    dialogOpenDirectory: vi.fn(async () => ({
      path: opts.picked === undefined ? '/work/new' : opts.picked
    })),
    schedulerWatchdogRows: vi.fn(async () => [
      { id: 'w1', name: 'Watch the delivery', folder: '/work/portal', everyMinutes: 30 }
    ]),
    onAutomationsChanged: vi.fn(() => () => {}),
    onAutomationsNeedsChanged: vi.fn((cb: (rows: NeedsRow[]) => void) => {
      pushNeeds = cb
      return () => {}
    })
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(target: Record<string, unknown>, key: string) {
      if (key in target) return target[key]
      return key.startsWith('on') ? () => () => {} : vi.fn(async () => null)
    }
  })
  return api as unknown as Record<string, ReturnType<typeof vi.fn>>
}

const mounted: VueWrapper[] = []

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await flushPromises()
}

async function open(): Promise<VueWrapper> {
  const w = mount(AutomationsView, { global: { plugins: [i18n] }, attachTo: document.body })
  mounted.push(w)
  await settle()
  return w
}

const rows = (w: VueWrapper) => w.findAll('[data-dsqa-part="needs-row"]')
const rowById = (w: VueWrapper, id: string) =>
  w.get(`[data-dsqa-part="needs-row"][data-row-id="${id}"]`)
const buttonsOf = (r: DOMWrapper<Element>) => r.findAll('[data-dsqa-part="needs-actions"] button')
const labels = (r: DOMWrapper<Element>) => buttonsOf(r).map((b) => b.text().trim())
async function press(r: DOMWrapper<Element>, label: string): Promise<void> {
  const b = buttonsOf(r).find((x) => x.text().trim() === label)
  expect(b, label).toBeTruthy()
  await b!.trigger('click')
  await settle()
}

beforeEach(() => {
  document.body.innerHTML =
    '<div id="takeover-shell-icon"></div><div id="takeover-shell-actions"></div>'
  localStorage.clear()
  setActivePinia(createPinia())
  watchdogReviewRequested.value = false
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})

afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount()
  vi.useRealTimers()
  watchdogReviewRequested.value = false
})

describe('rows and actions', () => {
  it('shows at most 4 rows, then "Show {n} more", which shows the rest', async () => {
    stubApi(SIX)
    const w = await open()
    expect(rows(w)).toHaveLength(4)
    expect(rows(w).map((r) => r.attributes('data-row-id'))).toEqual(
      SIX.slice(0, 4).map((r) => r.id)
    )
    const more = w.get('[data-dsqa-part="needs-more"]')
    expect(more.text()).toBe('Show 2 more')
    // The section count is every row, not the four shown.
    expect(w.get('[data-section="needs"] [data-dsqa-part="section-count"]').text()).toBe('6')
    await more.trigger('click')
    expect(rows(w)).toHaveLength(6)
    expect(w.find('[data-dsqa-part="needs-more"]').exists()).toBe(false)
  })

  it('has no "Show more" row at 4 rows or fewer, and no section with none', async () => {
    stubApi(FOUR)
    const w = await open()
    expect(rows(w)).toHaveLength(4)
    expect(w.find('[data-dsqa-part="needs-more"]').exists()).toBe(false)

    while (mounted.length) mounted.pop()?.unmount()
    stubApi([])
    const quiet = await open()
    expect(quiet.find('[data-section="needs"]').exists()).toBe(false)
  })

  it('draws dot, avatar, question over source, then the buttons', async () => {
    stubApi(FOUR)
    const w = await open()
    const r = rowById(w, 'signin:gh')
    const parts = r.findAll('[data-dsqa-part]').map((p) => p.attributes('data-dsqa-part'))
    expect(parts.indexOf('state-dot')).toBeLessThan(parts.indexOf('avatar'))
    expect(parts.indexOf('avatar')).toBeLessThan(parts.indexOf('needs-question'))
    expect(parts.indexOf('needs-question')).toBeLessThan(parts.indexOf('needs-source'))
    expect(parts.indexOf('needs-source')).toBeLessThan(parts.indexOf('needs-actions'))
    expect(r.get('[data-dsqa-part="state-dot"]').classes()).toContain('bg-red')
    expect(rowById(w, 'watchdogs').get('[data-dsqa-part="state-dot"]').classes()).toContain(
      'bg-warning'
    )
    expect(r.get('[data-dsqa-part="needs-question"]').text()).toBe(
      'GitHub sign-in expired, so PR review is paused'
    )
    expect(r.get('[data-dsqa-part="needs-source"]').text()).toBe(
      'Automation in 2 projects · 21m ago'
    )
    expect(rowById(w, 'watchdogs').get('[data-dsqa-part="needs-source"]').text()).toBe(
      'Harnu now watches missions by itself, without using Claude'
    )
  })

  it('offers no dismiss; the solving button is last and soft, the others ghost', async () => {
    stubApi(FOUR)
    const w = await open()
    expect(labels(rowById(w, 'signin:gh'))).toEqual(['Open', 'Copy command'])
    expect(labels(rowById(w, 'failures:deps'))).toEqual(['Open', 'Try again'])
    expect(labels(rowById(w, 'folder-gone:/work/gone'))).toEqual([
      'Remove it here',
      'Choose folder'
    ])
    expect(labels(rowById(w, 'watchdogs'))).toEqual(['Keep them', 'Review'])
    for (const r of rows(w)) {
      const bs = buttonsOf(r)
      // Every control in the row is one of its actions: nothing dismisses it.
      expect(r.findAll('button')).toHaveLength(bs.length)
      for (const b of r.findAll('button')) {
        expect(b.text() + (b.attributes('aria-label') ?? '')).not.toMatch(/dismiss|close|hide/i)
      }
      const last = bs[bs.length - 1]
      expect(last.attributes('data-variant')).toBe('soft')
      expect(last.classes()).toContain('bg-surface')
      for (const b of bs.slice(0, -1)) {
        expect(b.attributes('data-variant')).toBe('ghost')
        expect(b.classes()).toContain('bg-transparent')
      }
      for (const b of bs) expect(b.classes()).toContain('btn-xs')
    }
  })

  it('Open goes to the automation the row names', async () => {
    stubApi(FOUR)
    const w = await open()
    await press(rowById(w, 'failures:deps'), 'Open')
    expect(useAutomationsStore().nav).toEqual({ view: 'automation', id: 'deps' })
  })

  it('Copy command, Try again, Remove it here and Keep them ask main for that row', async () => {
    const api = stubApi(FOUR)
    const w = await open()
    await press(rowById(w, 'signin:gh'), 'Copy command')
    await press(rowById(w, 'failures:deps'), 'Try again')
    await press(rowById(w, 'folder-gone:/work/gone'), 'Remove it here')
    await press(rowById(w, 'watchdogs'), 'Keep them')
    expect(api.automationsNeedsAct.mock.calls.map((c) => c[0])).toEqual([
      { rowId: 'signin:gh', action: 'copyCommand' },
      { rowId: 'failures:deps', action: 'tryAgain' },
      { rowId: 'folder-gone:/work/gone', action: 'removeHere' },
      { rowId: 'watchdogs', action: 'keep' }
    ])
  })

  it('Choose folder asks for a folder, then sends it; a cancelled pick sends nothing', async () => {
    const api = stubApi(FOUR)
    const w = await open()
    await press(rowById(w, 'folder-gone:/work/gone'), 'Choose folder')
    expect(api.dialogOpenDirectory).toHaveBeenCalledTimes(1)
    expect(api.automationsNeedsAct).toHaveBeenLastCalledWith({
      rowId: 'folder-gone:/work/gone',
      action: 'chooseFolder',
      folder: '/work/new'
    })

    while (mounted.length) mounted.pop()?.unmount()
    const cancelled = stubApi(FOUR, { picked: null })
    const again = await open()
    await press(rowById(again, 'folder-gone:/work/gone'), 'Choose folder')
    expect(cancelled.dialogOpenDirectory).toHaveBeenCalledTimes(1)
    expect(cancelled.automationsNeedsAct).not.toHaveBeenCalled()
  })

  it('Review mounts the old watchdogs dialog over the new takeover', async () => {
    const api = stubApi(FOUR)
    const w = await open()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await press(rowById(w, 'watchdogs'), 'Review')
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog?.textContent).toContain('Old delivery watchdogs')
    expect(api.schedulerWatchdogRows).toHaveBeenCalled()
    // Review is the window's own: it asks main for nothing.
    expect(api.automationsNeedsAct).not.toHaveBeenCalled()
  })

  it('a bot’s suggestions: who, how many and since when; Review is not the watchdogs’', async () => {
    const suggests = (n: string): NeedsRow =>
      row({
        id: `proposals:b${n}`,
        kind: 'proposals',
        tone: 'amber',
        actions: ['review'],
        text: { key: 'automations.needs.proposals', params: { bot: 'Ada', n } }
      })
    const api = stubApi([suggests('1'), suggests('2')])
    const w = await open()
    const said = (part: string): string[] =>
      rows(w).map((r) => r.get(`[data-dsqa-part="${part}"]`).text())
    expect(said('needs-question')).toEqual(['Ada suggests 1 change', 'Ada suggests 2 changes'])
    expect(said('needs-source')).toEqual(['21m ago', '21m ago'])
    expect(rows(w)[0].get('[data-dsqa-part="avatar"]').classes()).toContain('fh-magenta')
    expect(labels(rows(w)[0])).toEqual(['Review'])
    await press(rows(w)[0], 'Review')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(watchdogReviewRequested.value).toBe(false)
    expect(api.automationsNeedsAct).not.toHaveBeenCalled()
  })

  it("opens the dialog when the Your move card's Review asked before the takeover mounted", async () => {
    stubApi(FOUR)
    watchdogReviewRequested.value = true
    await open()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      'Old delivery watchdogs'
    )
    expect(watchdogReviewRequested.value).toBe(false)
  })

  it('disables every button while the store is read-only, with the reason as tooltip', async () => {
    const api = stubApi(FOUR, { readOnly: 'automations.json is version 9.' })
    const w = await open()
    for (const r of rows(w)) {
      for (const b of buttonsOf(r)) {
        expect(b.attributes('disabled')).toBeDefined()
        expect(b.attributes('title')).toBe('Automations are read-only.')
      }
    }
    await buttonsOf(rowById(w, 'failures:deps'))[1].trigger('click')
    await settle()
    expect(api.automationsNeedsAct).not.toHaveBeenCalled()
  })

  it('announces a new row once, in a polite live region', async () => {
    stubApi([FAILURES])
    const w = await open()
    const live = w.get('[data-dsqa-part="needs-live"]')
    expect(live.attributes('aria-live')).toBe('polite')
    // A row already there when the takeover opened is not news.
    expect(live.text()).toBe('')
    // The section itself is not a live region: only the news is read out.
    expect(w.get('[data-section="needs"]').attributes('aria-live')).toBeUndefined()

    pushNeeds!([SIGNIN, FAILURES])
    await settle()
    expect(live.text()).toBe('GitHub sign-in expired, so PR review is paused')

    // The same rows again (a re-send, a re-order): nothing new to say.
    pushNeeds!([FAILURES, SIGNIN])
    await settle()
    expect(live.text()).toBe('GitHub sign-in expired, so PR review is paused')

    // A second new row replaces the announcement with itself only.
    pushNeeds!([SIGNIN, FAILURES, WATCHDOGS])
    await settle()
    expect(live.text()).toBe('18 old delivery watchdogs are no longer needed')
  })

  it('announces the first row exactly once when the takeover opened with none', async () => {
    stubApi([])
    const w = await open()
    const live = w.get('[data-dsqa-part="needs-live"]')
    // Nothing is set up for Needs you until a row exists, and nothing is announced.
    expect(w.find('[data-section="needs"]').exists()).toBe(false)
    expect(live.text()).toBe('')

    // Count every write to the live region: one announcement is one change to its text.
    let writes = 0
    const observer = new MutationObserver((records) => {
      writes += records.length
    })
    observer.observe(live.element, { childList: true, characterData: true, subtree: true })

    pushNeeds!([SIGNIN])
    await settle()
    observer.takeRecords().forEach(() => writes++)
    expect(w.find('[data-section="needs"]').exists()).toBe(true)
    expect(live.text()).toBe('GitHub sign-in expired, so PR review is paused')
    expect(writes).toBe(1)

    // The same row sent again says nothing more.
    pushNeeds!([SIGNIN])
    await settle()
    observer.takeRecords().forEach(() => writes++)
    expect(live.text()).toBe('GitHub sign-in expired, so PR review is paused')
    expect(writes).toBe(1)
    observer.disconnect()
  })
})

describe('rows and actions · the Your move card', () => {
  function card(over: Partial<CardView> = {}): CardView {
    return {
      id: 'c-auto',
      sessionId: '',
      folder: '/work/portal',
      kind: 'check',
      ask: 'Dependency check failed 3 times in api-gateway',
      askKey: {
        key: 'automations.needs.failures',
        params: { name: 'Dependency check', project: 'api-gateway' }
      },
      source: 'automations',
      sourceKey: 'failures:deps@1',
      lane: 'live',
      openedAt: NOW - 5 * MIN,
      updatedAt: NOW - 5 * MIN,
      answerable: false,
      optionDeliverable: [],
      needs: { rowId: 'failures:deps', action: 'tryAgain' },
      ...over
    } as unknown as CardView
  }

  it("offers the row's solving action instead of Open session", () => {
    expect(buttonsFor(card()).map((b) => [b.labelKey, b.action])).toEqual([
      [
        'automations.needs.tryAgain',
        { type: 'needs-act', needs: { rowId: 'failures:deps', action: 'tryAgain' } }
      ]
    ])
    expect(
      buttonsFor(
        card({
          needs: { rowId: 'signin:gh', action: 'copyCommand', command: 'gh auth login' }
        } as Partial<CardView>)
      ).map((b) => b.labelKey)
    ).toEqual(['automations.needs.copyCommand'])
    expect(
      buttonsFor(
        card({
          needs: { rowId: 'folder-gone:/work/gone', action: 'chooseFolder', folder: '/work/gone' }
        } as Partial<CardView>)
      ).map((b) => b.labelKey)
    ).toEqual(['automations.needs.chooseFolder'])
    // A card without its pointer has nothing to offer, and still no session to open.
    expect(buttonsFor(card({ needs: undefined } as Partial<CardView>))).toEqual([])
  })

  it('offers both answers of the many-events row, Run all first (R-11)', () => {
    const needs = { rowId: 'many-events:prs', action: 'onlyNewest', also: ['runAll'] }
    const buttons = buttonsFor(card({ kind: 'decide', needs } as unknown as Partial<CardView>))
    expect(buttons.map((b) => [b.labelKey, b.action])).toEqual([
      [
        'automations.needs.runAll',
        { type: 'needs-act', needs: { rowId: 'many-events:prs', action: 'runAll' } }
      ],
      [
        'automations.needs.onlyNewest',
        { type: 'needs-act', needs: { rowId: 'many-events:prs', action: 'onlyNewest' } }
      ]
    ])
    expect(new Set(buttons.map((b) => b.id)).size).toBe(2)
  })

  async function mountCard(c: CardView): Promise<VueWrapper> {
    const w = mount(YourMoveCard, {
      props: { card: c, expanded: true },
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    mounted.push(w)
    await settle()
    return w
  }

  it('acts on the cause from the card, as the row does', async () => {
    const api = stubApi(FOUR)
    const w = await mountCard(card())
    const texts = w.findAll('button').map((b) => b.text().trim())
    expect(texts).toContain('Try again')
    expect(texts).not.toContain('Open session')
    // No session: the card's header names the project only.
    expect(w.text()).not.toContain(' · ')
    await w
      .findAll('button')
      .find((b) => b.text().trim() === 'Try again')!
      .trigger('click')
    await settle()
    expect(api.automationsNeedsAct).toHaveBeenCalledWith({
      rowId: 'failures:deps',
      action: 'tryAgain'
    })
  })

  it('asks for a folder first on Choose folder', async () => {
    const api = stubApi(FOUR)
    const w = await mountCard(
      card({
        needs: { rowId: 'folder-gone:/work/gone', action: 'chooseFolder', folder: '/work/gone' }
      } as Partial<CardView>)
    )
    await w
      .findAll('button')
      .find((b) => b.text().trim() === 'Choose folder')!
      .trigger('click')
    await settle()
    expect(api.dialogOpenDirectory).toHaveBeenCalledTimes(1)
    expect(api.automationsNeedsAct).toHaveBeenCalledWith({
      rowId: 'folder-gone:/work/gone',
      action: 'chooseFolder',
      folder: '/work/new'
    })
  })
})
