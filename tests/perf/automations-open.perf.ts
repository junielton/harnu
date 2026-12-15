// @vitest-environment jsdom
/**
 * Automations P4 S-4, AC-12 — opening the Automations takeover with 50 automations takes under
 * 50 ms (R-13). Measured from `mount` until the rows are on screen, with `automations:list` and
 * `automations:needs` answering at once, so the time is the window's own: the store, the grouping
 * and the render. The median of several opens, after one warm-up that compiles the components.
 *
 * A regression guard, not AC-12's measurement. Operator decision, 2026-12-09 (spec Amendments):
 * AC-12's 50 ms is measured in the built app, in S-8's app check. This jsdom guard keeps 50 ms
 * locally and allows 75 ms on CI: under Vue's dev build, cloning the 1,400 bars Appendix A counts
 * costs about 16 ms on its own, and CI's median stayed at 54 ms after three perf passes.
 */
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AutomationsView from '../../src/renderer/src/components/AutomationsView.vue'
import { i18n } from '../../src/renderer/src/i18n'
import type { AutomationView } from '../../src/preload'

const COUNT = 50
const BUDGET_MS = process.env.CI ? 75 : 50
const RUNS = 7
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

async function openOnce(): Promise<number> {
  document.body.innerHTML =
    '<div id="takeover-shell-icon"></div><div id="takeover-shell-actions"></div>'
  setActivePinia(createPinia())
  const start = performance.now()
  const w = mount(AutomationsView, { global: { plugins: [i18n] } })
  while (w.findAll('[data-dsqa-part=automation-row]').length === 0) await flushPromises()
  const ms = performance.now() - start
  expect(w.findAll('[data-dsqa-part=card]').length).toBeGreaterThan(0)
  w.unmount()
  return ms
}

describe('open', () => {
  it(`opens the takeover with ${COUNT} automations in under ${BUDGET_MS} ms`, async () => {
    stubApi()
    await openOnce()
    const times: number[] = []
    for (let i = 0; i < RUNS; i++) times.push(await openOnce())
    times.sort((a, b) => a - b)
    const median = times[Math.floor(times.length / 2)]
    console.info(
      `[perf] automations open: median ${median.toFixed(1)} ms over ${RUNS} (${times
        .map((t) => t.toFixed(1))
        .join(', ')})`
    )
    expect(median).toBeLessThan(BUDGET_MS)
  })
})
