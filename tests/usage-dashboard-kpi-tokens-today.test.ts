// @vitest-environment jsdom
/**
 * T54 review: "Tokens today" shows a dash, like "Cost today", until today has a priced request.
 * A usage-history rollup creates today's row before the first request (no sessions, empty
 * tokens); that row must not read as `0`.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { i18n } from '@renderer/i18n'
import UsageDashboardKpiStrip from '../src/renderer/src/components/UsageDashboardKpiStrip.vue'
import { localDayKeyMs } from '../src/renderer/src/components/usage-dashboard-format'
import type { UsageBiDay, UsageBiSnapshot } from '../src/preload'

function today(over: Partial<UsageBiDay>): UsageBiDay {
  return {
    day: localDayKeyMs(Date.now()),
    peak5hPct: 12,
    peak7dPct: 30,
    costUsd: 0,
    costByModel: {},
    tokens: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    tokensByModel: {},
    sessionsWorked: 0,
    dominantModel: null,
    estimated: false,
    weeklyReset: null,
    ...over
  }
}

function snapshot(days: UsageBiDay[]): UsageBiSnapshot {
  return {
    meta: { schemaVersion: 1, generatedAt: '2026-07-08T12:00:00Z', timezone: 'UTC', range: '7d' },
    now: null,
    days,
    windows: [],
    models: [],
    projects: [],
    sessions: [],
    heatmap: null
  }
}

function tokensTodayValue(w: VueWrapper): string {
  const label = i18n.global.t('usageDashboard.kpi.tokensToday')
  const card = w.findAll('div.anim-fade-in').find((c) => c.text().startsWith(label))
  expect(card).toBeDefined()
  return card!.find('span.tabular-nums').text()
}

let wrapper: VueWrapper | null = null
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

describe('KPI strip: Tokens today', () => {
  it('shows a dash for a rollup-only row with no sessions yet', () => {
    wrapper = mount(UsageDashboardKpiStrip, {
      props: { snapshot: snapshot([today({})]) },
      global: { plugins: [i18n] }
    })
    expect(tokensTodayValue(wrapper)).toBe('—')
  })

  it('shows the count once today has a session', () => {
    wrapper = mount(UsageDashboardKpiStrip, {
      props: {
        snapshot: snapshot([
          today({
            sessionsWorked: 1,
            tokens: { inputTokens: 100, outputTokens: 400, cacheReadTokens: 0, cacheWriteTokens: 0 }
          })
        ])
      },
      global: { plugins: [i18n] }
    })
    expect(tokensTodayValue(wrapper)).not.toBe('—')
  })
})
