// @vitest-environment jsdom
/**
 * Automations P4 S-5 — the Automations footer pill (AC-14; design.md §6 "Automations footer
 * pill", PRD §7.14). It replaces the Scheduler's clock icon in the same place and is the one item
 * of the footer's right cluster that writes its state as words: "Automations" when quiet,
 * "{n} running" with the green dot, "{n} need you" with the amber dot, which wins over running.
 * A click toggles the takeover. The counts come from the Automations store, which the footer keeps
 * live even while the takeover was never opened.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import StatusFooter from '../src/renderer/src/components/StatusFooter.vue'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { i18n } from '@renderer/i18n'
import type { AutomationsChange, AutomationView, NeedsRow } from '../src/preload'

function auto(id: string, running = false): AutomationView {
  return {
    id,
    name: id,
    enabled: true,
    subject: 'upkeep',
    folders: ['/work/portal'],
    perFolder: { '/work/portal': { failureStreak: 0, seenKeys: [] } },
    projects: [{ folder: '/work/portal', running, usefulThisWeek: 0 }],
    days: [],
    usefulThisWeek: 0
  } as unknown as AutomationView
}

function need(id: string): NeedsRow {
  return {
    id,
    kind: 'failures',
    tone: 'red',
    since: 1,
    subjects: [],
    actions: ['open', 'tryAgain'],
    text: { key: 'automations.needs.failures', params: { name: id, project: 'portal' } },
    ask: id
  } as NeedsRow
}

let pushNeeds: ((rows: NeedsRow[]) => void) | null
let pushChange: ((c: AutomationsChange) => void) | null

function stubApi(items: AutomationView[], needs: NeedsRow[]): void {
  pushNeeds = null
  pushChange = null
  const none = (): (() => void) => () => {}
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {
      automationsList: vi.fn(async () => ({ items })),
      automationsNeeds: vi.fn(async () => needs),
      onAutomationsChanged: (cb: (c: AutomationsChange) => void) => {
        pushChange = cb
        return () => {}
      },
      onAutomationsNeedsChanged: (cb: (rows: NeedsRow[]) => void) => {
        pushNeeds = cb
        return () => {}
      },
      reaperSnapshot: vi.fn(async () => null),
      reaperJournal: vi.fn(async () => []),
      reaperPrefs: vi.fn(async () => ({ dehydrateIdleDays: 7 })),
      containersSnapshot: vi.fn(async () => null),
      gcSnapshot: vi.fn(async () => null),
      gcJobs: vi.fn(async () => [])
    } as Record<string, unknown>,
    {
      get: (target, key: string) => {
        if (key in target) return target[key]
        return key.startsWith('on') ? none : vi.fn(async () => null)
      }
    }
  )
}

async function mountFooter(items: AutomationView[], needs: NeedsRow[]): Promise<VueWrapper> {
  stubApi(items, needs)
  const w = mount(StatusFooter, { global: { plugins: [i18n] } })
  for (let i = 0; i < 4; i++) await flushPromises()
  return w
}

const pill = (w: VueWrapper) => w.get('[data-dsqa="automations-footer-pill"]')

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('pill', () => {
  it('reads "Automations" with the workflow icon when quiet', async () => {
    const w = await mountFooter([auto('a')], [])
    const p = pill(w)
    expect(p.element.tagName).toBe('BUTTON')
    expect(p.text()).toBe('Automations')
    expect(p.find('svg.lucide-workflow').exists()).toBe(true)
    expect(p.find('[data-dsqa-part="pill-dot"]').exists()).toBe(false)
    expect(p.classes()).toContain('text-text-4')
    expect(p.attributes('aria-label')).toBe('Open Automations')
    expect(p.attributes('title')).toContain('Open Automations')
    // The same slot the Scheduler's icon held: after memory, before Cleanup.
    expect(p.attributes('data-footer-item')).toBe('scheduler')
    expect(w.find('[data-dsqa="scheduler-footer-pill"]').exists()).toBe(false)
  })

  it('reads "{n} running" with the green dot while runs are in progress', async () => {
    const w = await mountFooter([auto('a', true), auto('b', true), auto('c')], [])
    const p = pill(w)
    expect(p.text()).toBe('2 running')
    expect(p.classes()).toContain('text-green')
    const dot = p.get('[data-dsqa-part="pill-dot"]')
    expect(dot.classes()).toEqual(expect.arrayContaining(['bg-green', 'anim-pulse-halo']))
    expect(p.find('svg.lucide-workflow').exists()).toBe(false)
    // The aria-label replaces the text, so it carries the state for a screen reader.
    expect(p.attributes('aria-label')).toBe('Open Automations, 2 running')
    expect(p.attributes('title')).toContain('Open Automations')
    expect(p.attributes('title')).not.toContain('running')
  })

  it('reads "{n} need you" with the amber dot, which wins over running', async () => {
    const w = await mountFooter([auto('a', true)], [need('x'), need('y')])
    const p = pill(w)
    expect(p.text()).toBe('2 need you')
    expect(p.text()).not.toContain('running')
    expect(p.classes()).toContain('text-warning')
    const dot = p.get('[data-dsqa-part="pill-dot"]')
    expect(dot.classes()).toEqual(expect.arrayContaining(['bg-warning', 'anim-attention-blink']))
    expect(dot.classes()).not.toContain('bg-green')
  })

  it('says one need in the singular', async () => {
    const w = await mountFooter([], [need('x')])
    expect(pill(w).text()).toBe('1 needs you')
    expect(pill(w).attributes('aria-label')).toBe('Open Automations, 1 needs you')
  })

  it('follows the pushes while the takeover is closed', async () => {
    const w = await mountFooter([auto('a')], [])
    expect(pill(w).text()).toBe('Automations')
    pushChange!({ items: [auto('a', true)], removed: [] })
    await flushPromises()
    expect(pill(w).text()).toBe('1 running')
    pushNeeds!([need('x')])
    await flushPromises()
    expect(pill(w).text()).toBe('1 needs you')
    expect(pill(w).attributes('aria-label')).toBe('Open Automations, 1 needs you')
    pushNeeds!([])
    pushChange!({ items: [auto('a')], removed: [] })
    await flushPromises()
    expect(pill(w).text()).toBe('Automations')
  })

  it('toggles the takeover, and inks accent with aria-pressed while it is open', async () => {
    const w = await mountFooter([auto('a')], [need('x')])
    const ui = useUiStore()
    expect(ui.schedulerOpen).toBe(false)
    expect(pill(w).attributes('aria-pressed')).toBe('false')
    await pill(w).trigger('click')
    expect(ui.schedulerOpen).toBe(true)
    expect(pill(w).attributes('aria-pressed')).toBe('true')
    expect(pill(w).classes()).toContain('text-accent')
    await pill(w).trigger('click')
    expect(ui.schedulerOpen).toBe(false)
    expect(pill(w).attributes('aria-pressed')).toBe('false')
  })
})
