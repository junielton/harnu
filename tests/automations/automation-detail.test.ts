// @vitest-environment jsdom
/**
 * Automations P4 S-6 — the automation detail (AC-15, design.md §6 "Automation detail", PRD §7.11):
 * the strip only when paused or off, and its one button (`needsAct` with the row's solving
 * action, or `setEnabled` for **Turn on**); _What it did_ with the useful runs one per row and one
 * "nothing new" line per day; one open row at a time; the running run first with **Stop**; _The
 * rule_ in the same sentences as the row and the dialog; _In {n} projects_ with Paused in red.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AutomationsView from '../../src/renderer/src/components/AutomationsView.vue'
import { i18n } from '../../src/renderer/src/i18n'
import { useAutomationsStore } from '../../src/renderer/src/stores/automations'
import {
  describeAutomation,
  runKindOf,
  type Translate
} from '../../src/renderer/src/lib/automations-view'
import { runKind } from '../../src/main/scheduler-core'
import type { AutomationRun, AutomationView, NeedsRow } from '../../src/preload'

/** Wednesday 2026-12-09, 15:00 local. */
const NOW = new Date(2026, 11, 9, 15, 0).getTime()
const at = (day: number, h: number, m: number): number => new Date(2026, 11, day, h, m).getTime()

const API = '/work/api-gateway'
const WEB = '/work/example-web'

function auto(over: Partial<AutomationView> & { id: string }): AutomationView {
  const folders = over.folders ?? [API, WEB]
  return {
    name: over.id,
    enabled: true,
    subject: 'prs',
    origin: { by: 'operator' },
    triggers: [{ kind: 'interval', everyMinutes: 30, days: [1, 2, 3, 4, 5] }],
    conditions: [{ kind: 'hours', from: '09:00', to: '18:00' }],
    do: { kind: 'prompt', prompt: 'Review the PRs that wait for you and leave a verdict.' },
    folders,
    mode: 'act',
    model: 'sonnet',
    effort: 'high',
    timeoutSeconds: 1200,
    carryLastResult: false,
    ifMissed: 'skip',
    runOnBoot: false,
    notifyOn: 'failure',
    perFolder: Object.fromEntries(folders.map((f) => [f, { failureStreak: 0, seenKeys: [] }])),
    projects: folders.map((folder, i) => ({ folder, running: false, usefulThisWeek: 4 - i })),
    days: Array.from({ length: 14 }, (_, i) => ({
      date: `2026-11-${String(26 + i).padStart(2, '0')}`,
      useful: i % 3,
      nothing: 2,
      failed: 0,
      skipped: 0,
      unknown: 0
    })),
    usefulThisWeek: 7,
    ...over
  } as AutomationView
}

function run(
  startedAt: number,
  over: Partial<AutomationRun> & Pick<AutomationRun, 'status'>
): AutomationRun {
  return {
    workerId: 'pr-review',
    startedAt,
    endedAt: startedAt + 134_000,
    durationMs: 134_000,
    result: '',
    terminalReason: 'completed',
    numTurns: 3,
    costUsd: 0,
    tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
    denials: [],
    folder: API,
    asked: true,
    ...over
  } as AutomationRun
}

/** Newest first, as a run file is read and sorted. */
const RUNS: AutomationRun[] = [
  run(at(9, 13, 30), {
    status: 'ok',
    useful: true,
    summary: 'Approved #97, single sign-on for guests',
    result: '**Approved #97.** Nothing to change.',
    folder: WEB
  }),
  run(at(9, 13, 0), { status: 'ok', useful: false }),
  run(at(9, 12, 30), { status: 'skipped', skipReason: 'condition' }),
  run(at(9, 12, 27), {
    status: 'ok',
    useful: true,
    summary: 'Asked sam for changes on #418',
    result: '**Changes requested on #418.** Two findings.'
  }),
  run(at(9, 12, 0), { status: 'ok', useful: false }),
  run(at(9, 11, 30), { status: 'skipped', skipReason: 'queued' }),
  run(at(9, 11, 0), { status: 'ok', asked: undefined, result: 'old run' }),
  run(at(9, 10, 36), { status: 'error', result: 'claude exited with code 1' }),
  run(at(8, 16, 2), {
    status: 'ok',
    useful: true,
    summary: 'Approved #415, lighter product images',
    result: 'Approved.'
  }),
  run(at(8, 15, 0), { status: 'ok', useful: false }),
  run(at(8, 14, 0), { status: 'ok', useful: false })
]

function needsRow(over: Partial<NeedsRow> & Pick<NeedsRow, 'id' | 'kind'>): NeedsRow {
  return {
    tone: 'red',
    since: NOW - 3_600_000,
    subjects: [{ automationId: 'pr-review', name: 'PR review', folders: [API] }],
    actions: ['open', 'tryAgain'],
    text: { key: 'automations.needs.failures', params: { name: 'PR review', project: 'api' } },
    ask: 'PR review failed 3 times in api',
    ...over
  } as NeedsRow
}

interface World {
  items: AutomationView[]
  needs?: NeedsRow[]
  runs?: AutomationRun[]
}

function stubApi(world: World) {
  const api = {
    automationsList: vi.fn(async () => ({ items: world.items })),
    automationsNeeds: vi.fn(async () => world.needs ?? []),
    automationsRuns: vi.fn(async () => world.runs ?? []),
    automationsProjectRuns: vi.fn(async () => []),
    automationsSetEnabled: vi.fn(async (id: string, enabled: boolean) => ({
      ...world.items.find((a) => a.id === id),
      enabled
    })),
    automationsNeedsAct: vi.fn(async () => ({ ok: true })),
    automationsStopRun: vi.fn(async () => {}),
    automationsRunNow: vi.fn(async () => []),
    dialogOpenDirectory: vi.fn(async () => ({ path: '/work/portal' })),
    onAutomationsChanged: vi.fn(() => () => {}),
    onAutomationsNeedsChanged: vi.fn(() => () => {})
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(target: Record<string, unknown>, key: string) {
      return key in target ? target[key] : () => () => {}
    }
  })
  return api
}

const mounted: VueWrapper[] = []

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await flushPromises()
}

/** Mount the takeover and open one automation's detail. */
async function openDetail(world: World, id = 'pr-review') {
  const api = stubApi(world)
  const w = mount(AutomationsView, { global: { plugins: [i18n] }, attachTo: document.body })
  mounted.push(w)
  await settle()
  useAutomationsStore().open('automation', id)
  await settle()
  return { w, api }
}

const t = i18n.global.t as unknown as Translate
const actions = (): DOMWrapper<Element> =>
  new DOMWrapper(document.body).get('#takeover-shell-actions')

beforeEach(() => {
  document.body.innerHTML =
    '<div id="takeover-shell-icon"></div><div id="takeover-shell-actions"></div>'
  localStorage.clear()
  setActivePinia(createPinia())
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount()
  vi.useRealTimers()
})

describe('detail', () => {
  it('opens on the automation: header actions, title block and the large bars', async () => {
    const { w, api } = await openDetail({ items: [auto({ id: 'pr-review', name: 'PR review' })] })
    expect(w.find('[data-dsqa-part=automation-detail]').exists()).toBe(true)
    expect(w.get('[data-dsqa-part=title]').text()).toBe('PR review')
    expect(w.get('[data-dsqa-part=figure]').text()).toBe('7')
    expect(w.find('[data-dsqa-part=day-bars][data-size=lg]').exists()).toBe(true)
    // The detail reads the automation's own runs once; the main screen never does (R-13).
    expect(api.automationsRuns).toHaveBeenCalledTimes(1)
    expect(api.automationsRuns).toHaveBeenCalledWith('pr-review')
    const head = actions()
    expect(head.find('[data-action=run-now]').exists()).toBe(true)
    expect(head.find('[data-action=edit]').exists()).toBe(true)
    expect(head.get('[data-action=delete]').attributes('aria-label')).toBe('Delete')
    expect(head.find('[data-dsqa-part=switch]').exists()).toBe(true)
  })

  it('shows no strip for a healthy automation, nor for a transient back-off', async () => {
    const transient = auto({ id: 'pr-review' })
    transient.perFolder[API] = {
      failureStreak: 1,
      seenKeys: [],
      paused: { why: 'transient', since: NOW - 60_000, retryAt: NOW + 60_000, attempts: 1 }
    }
    const { w } = await openDetail({ items: [transient] })
    expect(w.find('[data-dsqa-part=strip]').exists()).toBe(false)
  })

  it('shows the off strip, whose Turn on calls setEnabled', async () => {
    const { w, api } = await openDetail({
      items: [auto({ id: 'pr-review', enabled: false })],
      runs: RUNS
    })
    const strip = w.get('[data-dsqa-part=strip]')
    expect(strip.attributes('data-kind')).toBe('off')
    expect(strip.text()).toContain('It does not run.')
    const button = strip.get('button')
    expect(button.text()).toBe('Turn on')
    await button.trigger('click')
    await settle()
    expect(api.automationsSetEnabled).toHaveBeenCalledWith('pr-review', true)
    expect(api.automationsNeedsAct).not.toHaveBeenCalled()
  })

  it('dates the off strip from when it was turned off, not from its last run (delta 1)', async () => {
    // Turned off on Monday 2026-12-07; its last run is today, Wednesday.
    const { w } = await openDetail({
      items: [auto({ id: 'pr-review', enabled: false, offAt: at(7, 10, 0) })],
      runs: RUNS
    })
    expect(w.get('[data-dsqa-part=strip]').text()).toContain('Off since Monday. It does not run.')
  })

  it('shows the paused strip with its row cause, and the button is the row solving action', async () => {
    const paused = auto({ id: 'pr-review' })
    paused.perFolder[API] = {
      failureStreak: 3,
      seenKeys: [],
      paused: { why: 'failures', since: NOW - 3_600_000 }
    }
    const row = needsRow({ id: 'failures:pr-review', kind: 'failures' })
    const { w, api } = await openDetail({ items: [paused], needs: [row] })
    const strip = w.get('[data-dsqa-part=strip]')
    expect(strip.attributes('data-kind')).toBe('paused')
    expect(strip.text()).toContain('PR review failed 3 times in api')
    const button = strip.get('button')
    expect(button.text()).toBe('Try again')
    await button.trigger('click')
    await settle()
    expect(api.automationsNeedsAct).toHaveBeenCalledWith({
      rowId: 'failures:pr-review',
      action: 'tryAgain'
    })
    expect(api.automationsSetEnabled).not.toHaveBeenCalled()
  })

  it('says a sign-in pause in its own words and copies the command', async () => {
    const paused = auto({ id: 'pr-review' })
    paused.perFolder[API] = {
      failureStreak: 1,
      seenKeys: [],
      paused: { why: 'sign-in', since: NOW - 60_000, service: 'gh' } as never
    }
    const row = needsRow({
      id: 'signin:gh',
      kind: 'signin',
      actions: ['open', 'copyCommand'],
      service: 'gh',
      command: 'gh auth login',
      text: { key: 'automations.needs.signIn', params: { service: 'GitHub', name: 'PR review' } }
    } as Partial<NeedsRow> & Pick<NeedsRow, 'id' | 'kind'>)
    const { w, api } = await openDetail({ items: [paused], needs: [row] })
    const strip = w.get('[data-dsqa-part=strip]')
    expect(strip.text()).toContain('GitHub sign-in expired, so this is paused.')
    expect(strip.text()).toContain('Run the command in a terminal. It resumes by itself.')
    await strip.get('button').trigger('click')
    await settle()
    expect(api.automationsNeedsAct).toHaveBeenCalledWith({
      rowId: 'signin:gh',
      action: 'copyCommand'
    })
  })

  it('asks for the folder before Choose folder, and sends it with the row', async () => {
    const paused = auto({ id: 'pr-review' })
    paused.perFolder[API] = {
      failureStreak: 0,
      seenKeys: [],
      paused: { why: 'folder-gone', since: NOW - 60_000 }
    }
    const row = needsRow({
      id: `folder-gone:${API}`,
      kind: 'folder-gone',
      tone: 'amber',
      actions: ['removeHere', 'chooseFolder'],
      folder: API,
      text: { key: 'automations.needs.folderGone', params: { project: 'api-gateway' } }
    } as Partial<NeedsRow> & Pick<NeedsRow, 'id' | 'kind'>)
    const { w, api } = await openDetail({ items: [paused], needs: [row] })
    const button = w.get('[data-dsqa-part=strip] button')
    expect(button.text()).toBe('Choose folder')
    await button.trigger('click')
    await settle()
    expect(api.dialogOpenDirectory).toHaveBeenCalledTimes(1)
    expect(api.automationsNeedsAct).toHaveBeenCalledWith({
      rowId: `folder-gone:${API}`,
      action: 'chooseFolder',
      folder: '/work/portal'
    })
  })

  it('lists the useful runs one per row and one nothing-new line per day', async () => {
    const { w } = await openDetail({ items: [auto({ id: 'pr-review' })], runs: RUNS })
    const runs = w.get('[data-dsqa-part=runs]')
    expect(runs.findAll('[data-dsqa-part=day-label]').map((d) => d.text())).toEqual([
      'Today',
      'Yesterday'
    ])
    const rows = runs.findAll('[data-dsqa-part=run-row]')
    expect(rows.map((r) => r.attributes('data-kind'))).toEqual([
      'useful',
      'useful',
      'failed',
      'useful'
    ])
    expect(rows[0].get('[data-dsqa-part=run-time]').text()).toBe('13:30')
    expect(rows[0].get('[data-dsqa-part=run-project]').text()).toBe('example-web')
    expect(rows[0].text()).toContain('Approved #97, single sign-on for guests')
    // Nothing and a failed condition count toward the day's quiet line; a queued skip and a run
    // from before the update do not, and neither gets a row of its own.
    expect(runs.findAll('[data-dsqa-part=quiet-line]').map((q) => q.text())).toEqual([
      'Checked 3 times, found nothing new.',
      'Checked 2 times, found nothing new.'
    ])
    expect(runs.text()).not.toContain('old run')
  })

  it('keeps one run open at a time, and renders its result as markdown', async () => {
    const { w } = await openDetail({ items: [auto({ id: 'pr-review' })], runs: RUNS })
    const rows = (): DOMWrapper<Element>[] => w.findAll('[data-dsqa-part=run-row]')
    expect(w.findAll('[data-dsqa-part=run-result]')).toHaveLength(0)
    await rows()[0].trigger('click')
    expect(rows()[0].attributes('aria-expanded')).toBe('true')
    expect(w.findAll('[data-dsqa-part=run-result]')).toHaveLength(1)
    expect(w.get('[data-dsqa-part=run-result] strong').text()).toBe('Approved #97.')

    await rows()[1].trigger('click')
    expect(rows().map((r) => r.attributes('aria-expanded'))).toEqual([
      'false',
      'true',
      'false',
      'false'
    ])
    expect(w.findAll('[data-dsqa-part=run-result]')).toHaveLength(1)
    expect(w.get('[data-dsqa-part=run-result]').text()).toContain('Changes requested on #418.')
    expect(w.get('[data-dsqa-part=run-meta]').text()).toContain('Ran on the clock at 12:27')

    await rows()[1].trigger('click')
    expect(w.findAll('[data-dsqa-part=run-result]')).toHaveLength(0)
  })

  it("says an event run's trigger line, and how many events joined it (P5 S-6, R-6)", async () => {
    const line = 'Trigger: review requested · org/repo#418 · 4be1c02'
    const { w } = await openDetail({
      items: [auto({ id: 'pr-review' })],
      runs: [
        run(at(9, 12, 27), {
          status: 'ok',
          useful: true,
          summary: 'Reviewed #418',
          result: 'Reviewed.',
          trigger: { key: 'k3', line, also: ['k1', 'k2'] }
        })
      ]
    })
    await w.findAll('[data-dsqa-part=run-row]')[0].trigger('click')
    const meta = w.get('[data-dsqa-part=run-meta]').text()
    expect(meta).toContain(t('automations.detail.ranOnEvent', { line, time: '12:27' }))
    expect(meta).toContain(t('automations.detail.joined', { n: 2 }, 2))
    expect(meta).not.toContain('Ran on the clock')
  })

  it('puts a run in progress first, with Stop for its project', async () => {
    const busy = auto({ id: 'pr-review' })
    busy.projects = busy.projects.map((p) => (p.folder === WEB ? { ...p, running: true } : p))
    const { w, api } = await openDetail({ items: [busy], runs: RUNS })
    const runs = w.get('[data-dsqa-part=runs]')
    const first = runs.get('[data-dsqa-part=running-row]')
    expect(
      runs.element.querySelector('[data-dsqa-part=running-row], [data-dsqa-part=run-row]')
    ).toBe(first.element)
    expect(first.text()).toContain('Running')
    expect(first.text()).toContain('example-web')
    const stop = first.get('[data-action=stop]')
    expect(stop.text()).toBe('Stop')
    await stop.trigger('click')
    await settle()
    expect(api.automationsStopRun).toHaveBeenCalledWith('pr-review', WEB)
  })

  it('writes the rule in the same sentences as the row and the dialog', async () => {
    const a = auto({ id: 'pr-review' })
    const { w } = await openDetail({ items: [a] })
    const pairs = w.findAll('[data-dsqa-part=rule] [data-dsqa-part=rule-pair]')
    const read = Object.fromEntries(
      pairs.map((p) => [
        p.get('[data-dsqa-part=rule-label]').text(),
        p.get('[data-dsqa-part=rule-text]').text()
      ])
    )
    expect(read.When).toBe(describeAutomation(a, t, 'rule'))
    expect(read).toEqual({
      When: 'Every 30 minutes, on weekdays',
      'Only if': 'Between 09:00 and 18:00',
      Do: 'Review the PRs that wait for you and leave a verdict.',
      'Allowed to': 'Make changes without asking you',
      'Tells you': 'Only when it cannot work',
      'Runs on': 'sonnet, high effort, up to 20 minutes'
    })
  })

  it('reads a read-only automation and an every-day time trigger the same way', async () => {
    const a = auto({
      id: 'notes',
      triggers: [{ kind: 'times', days: [0, 1, 2, 3, 4, 5, 6], at: ['07:00'] }],
      conditions: [],
      mode: 'observe',
      notifyOn: 'found',
      model: 'opus',
      effort: 'max',
      timeoutSeconds: 61
    })
    const { w } = await openDetail({ items: [a] }, 'notes')
    const texts = w
      .findAll('[data-dsqa-part=rule] [data-dsqa-part=rule-pair]')
      .map((p) => p.get('[data-dsqa-part=rule-text]').text())
    // No condition, no Only if line.
    expect(texts).toEqual([
      'Every day at 07:00',
      'Review the PRs that wait for you and leave a verdict.',
      'Read only',
      'When it finds something',
      'opus, max effort, up to 2 minutes'
    ])
  })

  it('lists the projects with this week, and Paused in red', async () => {
    const a = auto({ id: 'pr-review' })
    a.perFolder[WEB] = {
      failureStreak: 3,
      seenKeys: [],
      paused: { why: 'failures', since: NOW - 60_000 }
    }
    const { w } = await openDetail({ items: [a] })
    const card = w.get('[data-dsqa-part=in-projects]')
    expect(card.get('h3').text()).toBe('In 2 projects')
    const rows = card.findAll('[data-dsqa-part=project-row]')
    expect(rows.map((r) => r.get('[data-dsqa-part=project-name]').text())).toEqual([
      'api-gateway',
      'example-web'
    ])
    expect(rows[0].get('[data-dsqa-part=project-state]').text()).toBe('4 this week')
    const paused = rows[1].get('[data-dsqa-part=project-state]')
    expect(paused.text()).toBe('Paused')
    expect(paused.classes()).toContain('text-red')
  })

  it('classifies a run as main does', () => {
    const cases = [
      { status: 'ok', asked: true, useful: true },
      { status: 'ok', asked: true, useful: false },
      { status: 'ok' },
      { status: 'error', asked: true },
      { status: 'timeout' },
      { status: 'skipped' },
      { status: 'stopped', asked: true }
    ] as const
    for (const c of cases) expect(runKindOf(c), JSON.stringify(c)).toBe(runKind(c))
  })

  it('goes back to the main screen on Esc', async () => {
    const { w } = await openDetail({ items: [auto({ id: 'pr-review' })] })
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settle()
    expect(useAutomationsStore().nav).toEqual({ view: 'main' })
    expect(w.find('[data-dsqa-part=automation-detail]').exists()).toBe(false)
  })
})
