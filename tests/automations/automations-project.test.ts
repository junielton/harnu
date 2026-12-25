// @vitest-environment jsdom
/**
 * Automations P4 S-6 — the project detail (AC-16, design.md §6 "Project detail", PRD §7.13): its
 * automations in one card and _What happened here_ for 7 days, from one `automations:projectRuns`
 * call; **New here** opens the dialog with the project filled in; back returns the scroll
 * position and the focus to the card that opened the detail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AutomationsView from '../../src/renderer/src/components/AutomationsView.vue'
import { i18n } from '../../src/renderer/src/i18n'
import { useAutomationsStore } from '../../src/renderer/src/stores/automations'
import type { AutomationRun, AutomationView } from '../../src/preload'

/** Wednesday 2026-12-09, 15:00 local. */
const NOW = new Date(2026, 11, 9, 15, 0).getTime()
const at = (day: number, h: number, m: number): number => new Date(2026, 11, day, h, m).getTime()

const API = '/work/api-gateway'
const PORTAL = '/work/portal'
const WEB = '/work/example-web'

function auto(over: Partial<AutomationView> & { id: string }): AutomationView {
  const folders = over.folders ?? [WEB]
  return {
    name: over.id,
    enabled: true,
    subject: 'prs',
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
    days: Array.from({ length: 14 }, (_, i) => ({
      date: `2026-11-${String(26 + i).padStart(2, '0')}`,
      useful: 0,
      nothing: 0,
      failed: 0,
      skipped: 0,
      unknown: 0
    })),
    usefulThisWeek: 0,
    ...over
  } as AutomationView
}

function run(
  workerId: string,
  startedAt: number,
  over: Partial<AutomationRun> & Pick<AutomationRun, 'status'>
): AutomationRun {
  return {
    workerId,
    startedAt,
    endedAt: startedAt + 60_000,
    durationMs: 60_000,
    result: '',
    terminalReason: 'completed',
    numTurns: 1,
    costUsd: 0,
    tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
    denials: [],
    folder: WEB,
    asked: true,
    ...over
  } as AutomationRun
}

/** Many projects, so the body scrolls; two automations live in example-web. */
const LIST = [
  auto({ id: 'pr-review', name: 'PR review', folders: [WEB, API] }),
  auto({ id: 'replies', name: 'Reply to reviewers', folders: [WEB] }),
  auto({ id: 'deps', name: 'Dependency check', folders: [PORTAL] })
]

const PROJECT_RUNS: AutomationRun[] = [
  run('pr-review', at(9, 12, 27), {
    status: 'ok',
    useful: true,
    summary: 'Asked sam for changes on #418'
  }),
  run('replies', at(9, 11, 0), { status: 'ok', useful: false }),
  run('replies', at(8, 16, 49), {
    status: 'ok',
    useful: true,
    summary: 'Replied to sam on #412'
  }),
  run('pr-review', at(8, 16, 2), { status: 'ok', useful: true, summary: 'Approved #415' })
]

function stubApi() {
  const api = {
    automationsList: vi.fn(async () => ({ items: LIST })),
    automationsNeeds: vi.fn(async () => []),
    automationsRuns: vi.fn(async () => []),
    automationsProjectRuns: vi.fn(async () => PROJECT_RUNS),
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

async function open() {
  const api = stubApi()
  const w = mount(AutomationsView, { global: { plugins: [i18n] }, attachTo: document.body })
  mounted.push(w)
  await settle()
  return { w, api }
}

const projectHeader = (w: VueWrapper, folder: string): DOMWrapper<Element> =>
  w.get(`[data-dsqa-part=card][data-folder="${folder}"] [data-dsqa-part=project-header]`)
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

describe('project', () => {
  it('lists its automations and 7 days of their runs from one projectRuns call', async () => {
    const { w, api } = await open()
    await projectHeader(w, WEB).trigger('click')
    await settle()

    expect(useAutomationsStore().nav).toEqual({ view: 'project', id: WEB })
    const detail = w.get('[data-dsqa-part=project-detail]')
    expect(api.automationsProjectRuns).toHaveBeenCalledTimes(1)
    expect(api.automationsProjectRuns).toHaveBeenCalledWith(WEB, 7)
    // One call for the project, never one run file per automation.
    expect(api.automationsRuns).not.toHaveBeenCalled()

    expect(detail.get('[data-dsqa-part=title]').text()).toBe('example-web')
    expect(detail.get('[data-dsqa-part=title-block]').text()).toContain('2 automations')
    const cards = detail.findAll('[data-dsqa-part=card]')
    expect(cards).toHaveLength(1)
    expect(cards[0].findAll('[data-dsqa-part=automation-name]').map((n) => n.text())).toEqual([
      'PR review',
      'Reply to reviewers'
    ])

    const happened = detail.get('[data-dsqa-part=runs]')
    expect(happened.get('h3').text()).toBe('What happened here')
    expect(happened.findAll('[data-dsqa-part=day-label]').map((d) => d.text())).toEqual([
      'Today',
      'Yesterday'
    ])
    const rows = happened.findAll('[data-dsqa-part=run-row]')
    expect(rows.map((r) => r.get('[data-dsqa-part=run-automation]').text())).toEqual([
      'PR review',
      'Reply to reviewers',
      'PR review'
    ])
    expect(rows[0].text()).toContain('Asked sam for changes on #418')
    expect(happened.findAll('[data-dsqa-part=quiet-line]').map((q) => q.text())).toEqual([
      'Checked 1 time, found nothing new.'
    ])
  })

  it('opens an automation from the project card', async () => {
    const { w } = await open()
    await projectHeader(w, WEB).trigger('click')
    await settle()
    await w
      .get(
        '[data-dsqa-part=project-detail] [data-dsqa-part=automation-row][data-automation-id=replies]'
      )
      .trigger('click')
    await settle()
    expect(useAutomationsStore().nav).toEqual({ view: 'automation', id: 'replies' })
  })

  it('New here opens the dialog with the project filled in', async () => {
    const { w } = await open()
    await projectHeader(w, WEB).trigger('click')
    await settle()
    const newHere = actions().get('[data-action=new-here]')
    expect(newHere.text()).toBe('New here')
    await newHere.trigger('click')
    document.querySelector<HTMLElement>('[data-menu-item=automation]')!.click()
    expect(useAutomationsStore().dialog).toEqual({ kind: 'new', folder: WEB })
  })

  it('back returns the scroll position and the focus to the card that opened it', async () => {
    const { w } = await open()
    const body = (): HTMLElement => w.get('[data-dsqa-part=body]').element as HTMLElement
    body().scrollTop = 120
    const header = projectHeader(w, PORTAL)
    ;(header.element as HTMLElement).focus()
    await header.trigger('click')
    await settle()
    expect(w.find('[data-dsqa-part=project-detail]').exists()).toBe(true)

    await actions().get('[data-action=back]').trigger('click')
    await settle()
    expect(useAutomationsStore().nav).toEqual({ view: 'main' })
    expect(body().scrollTop).toBe(120)
    expect(document.activeElement).toBe(projectHeader(w, PORTAL).element)
  })

  it('back from an automation opened by its row returns the focus to that row', async () => {
    const { w } = await open()
    const body = (): HTMLElement => w.get('[data-dsqa-part=body]').element as HTMLElement
    body().scrollTop = 64
    const row = (): DOMWrapper<Element> =>
      w.get(`[data-dsqa-part=card][data-folder="${API}"] [data-automation-id=pr-review]`)
    await row().trigger('click')
    await settle()
    expect(useAutomationsStore().nav).toEqual({ view: 'automation', id: 'pr-review' })

    await actions().get('[data-action=back]').trigger('click')
    await settle()
    expect(body().scrollTop).toBe(64)
    expect(document.activeElement).toBe(row().element)
  })
})
