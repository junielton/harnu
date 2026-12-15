/**
 * Automations P4 S-7 — `lib/automation-form.ts`, the automation dialog's pure part (AC-17): the
 * draft an automation becomes and the save it gives back, the refusals, the day buttons and the
 * runs-a-week estimate (design.md §6 "Automation dialog").
 */
import { describe, expect, it } from 'vitest'
import {
  draftFrom,
  draftToSave,
  effortOptions,
  NEW_AUTOMATION,
  refusals,
  runsPerWeek,
  toggleDay,
  withIntervalDays
} from '../../src/renderer/src/lib/automation-form'
import type { AutomationView } from '../../src/preload'

const FULL = {
  id: 'pr',
  name: 'PR review',
  enabled: false,
  subject: 'alerts',
  origin: { by: 'operator' },
  triggers: [
    { kind: 'times', days: [1, 2, 3, 4, 5], at: ['08:30', '13:00'] },
    { kind: 'interval', everyMinutes: 45, days: [1, 3] }
  ],
  conditions: [{ kind: 'hours', from: '22:00', to: '06:00' }],
  do: { kind: 'prompt', prompt: 'Review the PR with /land-prs.' },
  folders: ['/work/api-gateway', '/work/portal'],
  mode: 'act',
  model: 'opus',
  effort: 'xhigh',
  timeoutSeconds: 1200,
  carryLastResult: true,
  allowNetwork: true,
  systemPrompt: 'Be brief.',
  ifMissed: 'run-once',
  runOnBoot: true,
  notifyOn: 'found',
  perFolder: {},
  projects: [],
  days: [],
  usefulThisWeek: 0
} as unknown as AutomationView

describe('the draft and the save', () => {
  it('gives back every field the window may write, unchanged', () => {
    expect(draftToSave(draftFrom(FULL))).toEqual({
      id: 'pr',
      name: 'PR review',
      enabled: false,
      subject: 'alerts',
      triggers: FULL.triggers,
      conditions: FULL.conditions,
      do: FULL.do,
      folders: FULL.folders,
      mode: 'act',
      model: 'opus',
      effort: 'xhigh',
      timeoutSeconds: 1200,
      carryLastResult: true,
      allowNetwork: true,
      systemPrompt: 'Be brief.',
      ifMissed: 'run-once',
      runOnBoot: true,
      notifyOn: 'found'
    })
  })

  it('writes no days for an every-day interval', () => {
    const d = draftFrom({ ...FULL, triggers: [{ kind: 'interval', everyMinutes: 30 }] })
    expect(draftToSave(d).triggers).toEqual([{ kind: 'interval', everyMinutes: 30 }])
    const all = withIntervalDays({ kind: 'interval', everyMinutes: 30 }, [0, 1, 2, 3, 4, 5, 6])
    expect(all).toEqual({ kind: 'interval', everyMinutes: 30 })
    expect(withIntervalDays(all, [1, 2])).toEqual({
      kind: 'interval',
      everyMinutes: 30,
      days: [1, 2]
    })
  })

  it('starts a new automation on, every 30 minutes, with the project it was opened from', () => {
    const d = draftFrom(null, '/work/portal')
    expect(d.id).toBeUndefined()
    expect(d.name).toBe('')
    expect(d.enabled).toBe(true)
    expect(d.triggers).toEqual([{ kind: 'interval', everyMinutes: 30 }])
    expect(d.folders).toEqual(['/work/portal'])
    expect(draftFrom(null).folders).toEqual([])
    expect(d.mode).toBe(NEW_AUTOMATION.mode)
    expect(draftToSave(d)).not.toHaveProperty('id')
  })
})

describe('refusals', () => {
  it('names each missing part: name, trigger, prompt, project', () => {
    const empty = { ...draftFrom(null), name: '  ', triggers: [], prompt: ' \n', folders: [] }
    expect(refusals(empty)).toEqual(['name', 'trigger', 'prompt', 'project'])
    expect(refusals(draftFrom(FULL))).toEqual([])
  })
})

describe('day buttons', () => {
  it('toggles a day and refuses to release the last one', () => {
    expect(toggleDay([1, 2], 2)).toEqual([1])
    expect(toggleDay([1], 3)).toEqual([1, 3])
    expect(toggleDay([1], 1)).toBeNull()
  })
})

describe('effort', () => {
  it('offers Low, Medium and High, plus a stored xhigh or max', () => {
    expect(effortOptions('high')).toEqual(['low', 'medium', 'high'])
    expect(effortOptions('xhigh')).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(effortOptions('max')).toEqual(['low', 'medium', 'high', 'max'])
  })
})

describe('runs a week', () => {
  const base = draftFrom(null, '/work/harnu')

  it('counts an interval inside the hours window, as the mockup draws it (378)', () => {
    const d = {
      ...base,
      triggers: [{ kind: 'interval' as const, everyMinutes: 10 }],
      conditions: [{ kind: 'hours' as const, from: '09:00', to: '18:00' }]
    }
    expect(runsPerWeek(d)).toBe(378)
  })

  it('counts only the chosen days of an interval', () => {
    const d = { ...base, triggers: [{ kind: 'interval' as const, everyMinutes: 30, days: [1, 3] }] }
    expect(runsPerWeek(d)).toBe(96)
  })

  it('counts times on their days, inside a window that crosses midnight', () => {
    const times = { kind: 'times' as const, days: [1, 2, 3, 4, 5], at: ['08:30', '13:00'] }
    expect(runsPerWeek({ ...base, triggers: [times] })).toBe(10)
    const night = { kind: 'hours' as const, from: '22:00', to: '09:00' }
    expect(runsPerWeek({ ...base, triggers: [times], conditions: [night] })).toBe(5)
  })

  it('runs once in every project', () => {
    const d = {
      ...base,
      folders: ['/a', '/b', '/c'],
      triggers: [{ kind: 'interval' as const, everyMinutes: 60 }]
    }
    expect(runsPerWeek(d)).toBe(24 * 7 * 3)
  })
})
