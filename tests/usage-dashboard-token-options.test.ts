// @vitest-environment jsdom
/**
 * T54 review: the Tokens metric's "Split by" and "Include cache reads" survive a Range change.
 * A Range change reloads the snapshot, and the loading state unmounts the chart, so the two
 * settings live in `UsageDashboard.vue` (seeded from `DEFAULT_TOKEN_CHART_OPTIONS`), not in
 * the chart.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { i18n } from '@renderer/i18n'
import UsageDashboard from '../src/renderer/src/components/UsageDashboard.vue'
import UsageDashboardStackChart from '../src/renderer/src/components/UsageDashboardStackChart.vue'
import { DEFAULT_TOKEN_CHART_OPTIONS } from '../src/renderer/src/components/usage-dashboard-format'
import type { UsageBiSnapshot } from '../src/preload'

function snapshot(): UsageBiSnapshot {
  return {
    meta: { schemaVersion: 1, generatedAt: '2026-07-08T12:00:00Z', timezone: 'UTC', range: '7d' },
    now: null,
    days: [],
    windows: [],
    models: [],
    projects: [],
    sessions: [],
    heatmap: null
  }
}

let wrapper: VueWrapper | null = null

beforeEach(() => {
  // The dashboard teleports its header icon into the takeover shell's slot.
  const slot = document.createElement('div')
  slot.id = 'takeover-shell-icon'
  document.body.appendChild(slot)
  ;(window as unknown as { api: unknown }).api = {
    usageBiSnapshot: vi.fn(async () => snapshot())
  }
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('Usage Dashboard token chart options', () => {
  it('start from DEFAULT_TOKEN_CHART_OPTIONS', async () => {
    wrapper = mount(UsageDashboard, { global: { plugins: [i18n] } })
    await flushPromises()
    const chart = wrapper.findComponent(UsageDashboardStackChart)
    expect(chart.props('tokenOptions')).toEqual(DEFAULT_TOKEN_CHART_OPTIONS)
  })

  it('keep Split by and Include cache reads across a Range change', async () => {
    wrapper = mount(UsageDashboard, { global: { plugins: [i18n] } })
    await flushPromises()
    const changed = { split: 'model' as const, includeCacheReads: true }
    wrapper.findComponent(UsageDashboardStackChart).vm.$emit('update:tokenOptions', changed)
    await flushPromises()

    const rangeButton = wrapper.findAll('button').find((b) => b.text() === '30d')
    expect(rangeButton).toBeDefined()
    await rangeButton!.trigger('click')
    await flushPromises()

    const chart = wrapper.findComponent(UsageDashboardStackChart)
    expect(chart.exists()).toBe(true)
    expect(chart.props('tokenOptions')).toEqual(changed)
  })
})
