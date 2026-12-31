// @vitest-environment jsdom
/**
 * Automations P4 S-4, AC-12 — opening the Automations takeover with 50 automations takes under
 * 50 ms (R-13). Measured from `mount` until the rows are on screen, with `automations:list` and
 * `automations:needs` answering at once, so the time is the window's own: the store, the grouping
 * and the render.
 *
 * A regression guard, not AC-12's measurement. Operator decision, 2026-12-09 (spec Amendments):
 * AC-12's 50 ms is measured in the built app, in S-8's app check.
 *
 * The guard has no limit in ms. On CI the same code took a median of 44 to 86 ms, by the runner it
 * got, so any limit was red on a slow one or let a real slowdown through on a fast one. It compares
 * with {@link Reference} instead: the same rows drawn by hand, opened in turn with the takeover, so
 * whatever slows the machine slows both.
 */
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, type VNode } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AutomationsView from '../../src/renderer/src/components/AutomationsView.vue'
import { i18n } from '../../src/renderer/src/i18n'
import type { AutomationView } from '../../src/preload'

const COUNT = 50
/**
 * On an M-series Mac, Node 22 and 24, at full speed, on its background cores and on a loaded machine
 * (opens of 18 to 126 ms), the takeover took 1.40 to 1.64 times the reference, alone and after other
 * files of the suite. With two things the perf passes took out put back, the bars as Vue nodes and a
 * lucide component per row, it took 1.99 to 2.16.
 * On CI (ubuntu-latest, Node 22), 8 runs of this file took 1.50 to 1.71.
 */
const LIMIT = 1.9
const ROUNDS = 7
/** Opens of each in a round. The first pays for what the other left on the heap: it does not count. */
const PER_ROUND = 5
const SUBJECTS = ['prs', 'upkeep', 'alerts', 'personal'] as const
const PROJECTS = ['api-gateway', 'web-api', 'portal', 'example-web', 'data-jobs', 'infra']

function automation(i: number): AutomationView {
  const folders = PROJECTS.filter((_, j) => (i + j) % 3 === 0).map((p) => `/work/${p}`)
  return {
    id: `a${i}`,
    name: `Automation number ${i} that checks something every so often`,
    enabled: i % 9 !== 0,
    subject: SUBJECTS[i % SUBJECTS.length],
    origin: { by: 'operator' },
    triggers:
      i % 2 === 0
        ? [{ kind: 'interval', everyMinutes: 30, days: [1, 2, 3, 4, 5] }]
        : [{ kind: 'times', days: [1, 4], at: ['09:00', '13:00'] }],
    conditions: [],
    do: { kind: 'prompt', prompt: `Prompt ${i}: look at the open pull requests and the build.` },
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
    projects: folders.map((folder, j) => ({
      folder,
      running: (i + j) % 11 === 0,
      usefulThisWeek: j
    })),
    days: Array.from({ length: 14 }, (_, d) => ({
      date: `2026-11-${String(26 + d).padStart(2, '0')}`,
      useful: (i * d) % 5,
      nothing: d % 3,
      failed: d === 13 && i % 7 === 0 ? 1 : 0,
      skipped: 0,
      unknown: 0
    })),
    lastUsefulAt: Date.now() - i * 3_600_000,
    usefulThisWeek: i % 12
  } as AutomationView
}

const ITEMS = Array.from({ length: COUNT }, (_, i) => automation(i))

function stubApi(): void {
  const api = {
    automationsList: vi.fn(async () => ({ items: ITEMS })),
    automationsNeeds: vi.fn(async () => []),
    automationsRuns: vi.fn(async () => {
      throw new Error('opening must not read a run file')
    }),
    onAutomationsChanged: vi.fn(() => () => {}),
    onAutomationsNeedsChanged: vi.fn(() => () => {})
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(target: Record<string, unknown>, key: string) {
      return key in target ? target[key] : () => () => {}
    }
  })
}

const ROWS = ITEMS.flatMap((item) => item.folders.map((folder) => ({ item, folder })))
const BARS = document.createElement('div')
BARS.innerHTML = '<i data-part="bar" class="u h-12"></i>'.repeat(14)

/**
 * What the takeover has to put on screen, and nothing of how it does it: a button per row with its
 * texts drawn by Vue, and its 14 bars cloned. It shares no code with the app, so a slowdown there
 * cannot slow it too.
 */
const Reference = defineComponent({
  setup: () => () =>
    h(
      'section',
      ROWS.map(({ item, folder }): VNode =>
        h(
          'button',
          { type: 'button', 'data-part': 'row', class: 'flex h-12 w-full items-center' },
          [
            h('span', { 'aria-hidden': 'true', class: 'flex size-6 flex-none' }),
            h('span', { class: 'flex min-w-0 flex-1 flex-col' }, [
              h('span', { class: 'truncate text-text', title: item.name }, item.name),
              h('span', { class: 'truncate text-text-3' }, folder)
            ]),
            h('span', {
              role: 'img',
              'aria-label': item.name,
              class: 'day-bars',
              onVnodeMounted: ({ el }: VNode) =>
                (el as HTMLElement).replaceChildren(...BARS.cloneNode(true).childNodes)
            }),
            h('span', { class: 'flex w-[58px] flex-none' }, 'now')
          ]
        )
      )
    )
})

/** From `mount` until the rows are on screen. */
async function timed(component: typeof AutomationsView | typeof Reference, row: string) {
  document.body.innerHTML =
    '<div id="takeover-shell-icon"></div><div id="takeover-shell-actions"></div>'
  setActivePinia(createPinia())
  const start = performance.now()
  const w = mount(component as typeof Reference, { global: { plugins: [i18n] } })
  while (w.findAll(row).length === 0) await flushPromises()
  const ms = performance.now() - start
  expect(w.findAll(row)).toHaveLength(ROWS.length)
  w.unmount()
  return ms
}
const openOnce = (): Promise<number> => timed(AutomationsView, '[data-dsqa-part=automation-row]')
const referenceOnce = (): Promise<number> => timed(Reference, '[data-part=row]')

const median = (values: number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!

describe('open', () => {
  it(`opens the takeover with ${COUNT} automations in under ${LIMIT} times the reference`, async () => {
    stubApi()
    const several = async (once: () => Promise<number>): Promise<number> => {
      const times: number[] = []
      for (let i = 0; i < PER_ROUND; i++) times.push(await once())
      return median(times.slice(1))
    }
    // The first two rounds compile the components.
    for (let i = 0; i < 2; i++) await several(referenceOnce).then(() => several(openOnce))
    const rounds: { open: number; reference: number; ratio: number }[] = []
    for (let i = 0; i < ROUNDS; i++) {
      const reference = await several(referenceOnce)
      const open = await several(openOnce)
      rounds.push({ open, reference, ratio: open / reference })
    }
    const ratio = median(rounds.map((r) => r.ratio))
    console.info(
      `[perf] automations open: ${ratio.toFixed(2)} times the reference (${rounds
        .map((r) => `${r.open.toFixed(1)}/${r.reference.toFixed(1)}`)
        .join(', ')} ms)`
    )
    expect(ratio).toBeLessThan(LIMIT)
  })
})
