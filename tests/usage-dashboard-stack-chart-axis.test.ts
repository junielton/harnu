// @vitest-environment jsdom
/**
 * The stacked chart's y axis stays put while its columns scroll sideways (30+ day ranges):
 * the axis labels and the gridlines live outside the horizontal scroll container.
 *
 * The bars are drawn to that axis: the row reserves its own room for the totals and the day
 * labels, so a bar never shrinks to make space for them. jsdom has no layout, so these tests
 * check the declared sizes, not the rendered pixels.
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

function mountChart(metric: ChartMetric, chartDays = days(30)): VueWrapper {
  wrapper = mount(UsageDashboardStackChart, {
    props: {
      days: chartDays,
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

describe('Usage Dashboard stacked chart bar room', () => {
  const px = (el: Element, prop: 'height' | 'bottom'): number =>
    parseFloat((el as HTMLElement).style[prop])
  /** The 100% gridline sits this far above the zero line (CHART_H). */
  const SCALE_PX = 190

  function layout(chart: VueWrapper): { zero: number; above: number; dayRooms: number[] } {
    const row = chart.get('.overflow-x-auto').element.firstElementChild!
    const zero = px(chart.findAll('[data-testid="chart-gridline"]')[3].element, 'bottom') - SCALE_PX
    const tallest = Math.max(
      ...chart.findAll('[data-testid="chart-bar"]').map((b) => {
        const own = px(b.element, 'height')
        if (!Number.isNaN(own)) return own
        return [...b.element.children].reduce((sum, seg) => sum + px(seg, 'height'), 0)
      })
    )
    return {
      zero,
      above: px(row, 'height') - tallest - zero,
      dayRooms: chart
        .findAll('[data-testid="chart-day-label"]')
        .map((label) => px(label.element, 'height'))
    }
  }

  it.each<[string, ChartMetric, number]>([
    ['7 days of cost', 'cost', 7],
    ['30 days of cost', 'cost', 30],
    ['30 days of tokens', 'tokens', 30],
    ['30 days of sessions', 'sessions', 30]
  ])('draws the tallest bar at full scale and never shrinks a bar: %s', (_name, metric, n) => {
    const bars = mountChart(metric, days(n)).findAll('[data-testid="chart-bar"]')
    expect(bars).toHaveLength(n)
    for (const bar of bars) {
      expect(px(bar.element, 'height')).toBe(SCALE_PX)
      expect(bar.classes()).toContain('shrink-0')
    }
  })

  it.each([
    ['upright', 7, 20],
    ['rotated', 30, 45]
  ])(
    'puts the zero line on top of the day labels and keeps room for %s totals',
    (_name, n, room) => {
      const { zero, above, dayRooms } = layout(mountChart('cost', days(n)))
      expect(dayRooms).toEqual(Array(n).fill(zero))
      expect(above).toBeGreaterThanOrEqual(room)
    }
  )

  it('keeps the same rooms around a weekly-reset column that passes 100%', () => {
    const plain = layout(mountChart('rate', days(30)))
    wrapper?.unmount()
    const reset = days(30)
    reset[10].weeklyReset = { atMs: 0, prePct: 88, postPct: 34 }
    const chart = mountChart('rate', reset)
    expect(chart.findAll('[data-testid="chart-bar"]')[10].classes()).toContain('shrink-0')
    const { zero, above, dayRooms } = layout(chart)
    expect(zero).toBe(plain.zero)
    expect(dayRooms).toEqual(plain.dayRooms)
    expect(above).toBeGreaterThanOrEqual(45)
  })
})
