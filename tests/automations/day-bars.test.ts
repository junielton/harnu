// @vitest-environment jsdom
/**
 * Automations P4 S-4 — the 14-day bars (design.md §6 "Automations (takeover)" → "14-day bars"):
 * one image with a label, two sizes, a useful day's height against the busiest day (at least 6 px),
 * a failed day red, a day with nothing or only runs from before the update a 2 px mark.
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import DayBars from '../../src/renderer/src/components/ui/DayBars.vue'
import { i18n } from '../../src/renderer/src/i18n'
import { DAY_BARS_SIZE, dayBars } from '../../src/renderer/src/lib/automations-view'
import type { AutomationView } from '../../src/preload'

type Day = AutomationView['days'][number]

function day(over: Partial<Day> = {}): Day {
  return { date: '2026-12-09', useful: 0, nothing: 0, failed: 0, skipped: 0, unknown: 0, ...over }
}

function fortnight(over: Record<number, Partial<Day>>): Day[] {
  return Array.from({ length: 14 }, (_, i) => day(over[i]))
}

describe('day bars', () => {
  it('scales useful days against the busiest one, at least 6 px', () => {
    const bars = dayBars(fortnight({ 0: { useful: 1 }, 1: { useful: 4 }, 2: { useful: 2 } }), 'sm')
    expect(bars.slice(0, 3)).toEqual([
      { kind: 'useful', height: 6 },
      { kind: 'useful', height: 16 },
      { kind: 'useful', height: 8 }
    ])
    expect(dayBars(fortnight({ 0: { useful: 4 } }), 'lg')[0]).toEqual({
      kind: 'useful',
      height: 32
    })
  })

  it('draws nothing and unknown-only days as the 2 px mark, and a failed day red', () => {
    const bars = dayBars(
      fortnight({ 0: { nothing: 3 }, 1: { unknown: 5 }, 2: { failed: 1 }, 3: { skipped: 2 } }),
      'sm'
    )
    expect(bars[0]).toEqual({ kind: 'none', height: 2 })
    expect(bars[1]).toEqual({ kind: 'none', height: 2 })
    expect(bars[2]).toEqual({ kind: 'failed', height: 6 })
    expect(bars[3]).toEqual({ kind: 'none', height: 2 })
  })

  it('keeps the two sizes of the design', () => {
    expect(DAY_BARS_SIZE.sm).toEqual({ width: 68, height: 16, bar: 3, gap: 2 })
    expect(DAY_BARS_SIZE.lg).toEqual({ width: 109, height: 32, bar: 5, gap: 3 })
  })

  it('is one image with a label, in either size', () => {
    const days = fortnight({ 5: { useful: 11 }, 6: { failed: 1 } })
    const sm = mount(DayBars, { props: { days }, global: { plugins: [i18n] } })
    expect(sm.attributes('role')).toBe('img')
    expect(sm.attributes('aria-label')).toBe('Last 14 days: 11 useful runs, 1 failures')
    expect(sm.attributes('data-size')).toBe('sm')
    expect(sm.findAll('[data-dsqa-part=day-bar]')).toHaveLength(14)
    const lg = mount(DayBars, { props: { days, size: 'lg' }, global: { plugins: [i18n] } })
    expect(lg.attributes('data-size')).toBe('lg')
    expect(lg.findAll('[data-dsqa-part=day-bar]')).toHaveLength(14)
  })
})
