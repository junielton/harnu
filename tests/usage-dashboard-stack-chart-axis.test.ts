// @vitest-environment jsdom
/**
 * The stacked chart's y axis stays put while its columns scroll sideways (30+ day ranges):
 * the axis labels and the gridlines live outside the horizontal scroll container.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { i18n } from '@renderer/i18n'
import UsageDashboardStackChart from '../src/renderer/src/components/UsageDashboardStackChart.vue'
import {
  DEFAULT_TOKEN_CHART_OPTIONS,
  type ChartMetric
} from '../src/renderer/src/components/usage-dashboard-format'
import type { UsageBiDay } from '../src/preload'

const MODEL = 'claude-opus-4-8'

function days(count: number): UsageBiDay[] {
  const tokens = {
    inputTokens: 1_000_000,
    outputTokens: 2_000_000,
    cacheReadTokens: 0,
    cacheWriteTokens: 1_000_000
  }
  return Array.from({ length: count }, (_, i) => ({
    day: new Date(Date.UTC(2026, 5, 1 + i)).toISOString().slice(0, 10),
    peak5hPct: 40,
    peak7dPct: 60,
    costUsd: 100,
    costByModel: { [MODEL]: 100 },
    tokens,
    tokensByModel: { [MODEL]: tokens },
    sessionsWorked: 4,
    dominantModel: MODEL,
    estimated: false,
    weeklyReset: null
  }))
}

let wrapper: VueWrapper | null = null

function mountChart(metric: ChartMetric): VueWrapper {
  wrapper = mount(UsageDashboardStackChart, {
    props: {
      days: days(30),
      metric,
      visibleModels: new Set([MODEL]),
      todayDay: '2026-06-30',
      highlightedDay: null,
      tokenOptions: DEFAULT_TOKEN_CHART_OPTIONS
    },
    global: { plugins: [i18n] }
  })
  return wrapper
}

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

describe('Usage Dashboard stacked chart y axis', () => {
  it.each<[ChartMetric, string[]]>([
    ['cost', ['$25', '$50', '$75', '$100']],
    ['tokens', ['1.0M', '2.0M', '3.0M', '4.0M']],
    ['rate', ['25%', '50%', '75%', '100%']],
    ['sessions', ['1', '2', '3', '4']]
  ])('keeps the %s labels and gridlines out of the scrolled columns', (metric, expected) => {
    const chart = mountChart(metric)
    const scroller = chart.get('.overflow-x-auto').element
    expect(scroller.textContent).toContain('06-30')

    const labels = chart.findAll('[data-testid="chart-axis-label"]')
    expect(labels.map((l) => l.text())).toEqual(expected)
    expect(labels.some((l) => scroller.contains(l.element))).toBe(false)

    const lines = chart.findAll('[data-testid="chart-gridline"]')
    expect(lines).toHaveLength(expected.length)
    expect(lines.some((l) => scroller.contains(l.element))).toBe(false)
  })
})
