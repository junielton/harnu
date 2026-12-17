/**
 * Automations P4, step "Interval triggers take days" (ac-5): `describeAutomation` names an
 * interval's days only when they are not every day, from the `automations.rule.*` keys alone
 * (design.md "Rule sentences (`describeAutomation`)"): "Every 30 minutes" / "Every 30 minutes, on
 * weekdays" in the rule, "Weekdays, every 30 minutes" in a row. The times shapes it shares the
 * day words with are pinned too, so both kinds of trigger read the same days the same way.
 */
import { describe, it, expect } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import {
  describeAutomation,
  describeTrigger,
  describeWhen,
  type ClockTrigger
} from '../src/renderer/src/lib/automations-view'

const make = (locale: 'en' | 'pt-BR') =>
  createI18n({ legacy: false, locale, messages: { en, 'pt-BR': ptBR } as never }).global.t

const t = make('en')
const interval = (everyMinutes: number, days?: number[]): ClockTrigger =>
  days ? { kind: 'interval', everyMinutes, days } : { kind: 'interval', everyMinutes }
const times = (days: number[], at: string[]): ClockTrigger => ({ kind: 'times', days, at })

describe('ac-5: the rule sentence names an interval’s days only when not every day', () => {
  it('an every-day interval has no days phrase, stored with no days or with all seven', () => {
    expect(describeWhen(interval(30), t)).toBe('Every 30 minutes')
    expect(describeWhen(interval(30, [0, 1, 2, 3, 4, 5, 6]), t)).toBe('Every 30 minutes')
    expect(describeWhen(interval(10), t, 'row')).toBe('Every 10 minutes')
    expect(describeWhen(interval(60), t)).toBe('Every hour')
    expect(describeWhen(interval(120), t)).toBe('Every 2 hours')
  })

  it('an interval on chosen days ends the rule with them', () => {
    expect(describeWhen(interval(30, [1, 2, 3, 4, 5]), t)).toBe('Every 30 minutes, on weekdays')
    expect(describeWhen(interval(120, [0, 6]), t)).toBe('Every 2 hours, on weekends')
    expect(describeWhen(interval(60, [1, 3, 5]), t)).toBe(
      'Every hour, on Mondays, Wednesdays and Fridays'
    )
    expect(describeWhen(interval(30, [1, 4]), t)).toBe('Every 30 minutes, on Mondays and Thursdays')
  })

  it('names the days in the order of the dialog’s day buttons, Monday first', () => {
    expect(describeWhen(interval(45, [0, 1]), t)).toBe('Every 45 minutes, on Mondays and Sundays')
  })

  it('a row starts with the days instead', () => {
    expect(describeWhen(interval(30, [1, 2, 3, 4, 5]), t, 'row')).toBe('Weekdays, every 30 minutes')
    expect(describeWhen(interval(120, [0, 6]), t, 'row')).toBe('Weekends, every 2 hours')
    expect(describeWhen(interval(60, [2]), t, 'row')).toBe('Tuesdays, every hour')
  })

  it('reads the same in pt-BR', () => {
    const pt = make('pt-BR')
    expect(describeWhen(interval(30), pt)).toBe('A cada 30 minutos')
    expect(describeWhen(interval(30, [1, 2, 3, 4, 5]), pt)).toBe('A cada 30 minutos, em dias úteis')
    expect(describeWhen(interval(30, [1, 2, 3, 4, 5]), pt, 'row')).toBe(
      'Em dias úteis, a cada 30 minutos'
    )
  })

  it('describeAutomation draws the first clock trigger, and nothing without one', () => {
    expect(describeAutomation({ triggers: [interval(30, [1, 2, 3, 4, 5])] }, t)).toBe(
      'Every 30 minutes, on weekdays'
    )
    expect(describeAutomation({ triggers: [] }, t)).toBe('')
  })
})

describe('the times shapes share the day words', () => {
  it('one time a day', () => {
    expect(describeWhen(times([0, 1, 2, 3, 4, 5, 6], ['07:00']), t)).toBe('Every day at 07:00')
    expect(describeWhen(times([1], ['09:00']), t)).toBe('Mondays at 09:00')
    expect(describeWhen(times([1, 2, 3, 4, 5], ['18:00']), t, 'row')).toBe('Weekdays at 18:00')
  })

  it('several times: the list in the rule, a count in a row', () => {
    const three = times([1, 2, 3, 4, 5], ['18:00', '08:30', '13:00'])
    expect(describeWhen(three, t)).toBe('Weekdays at 08:30, 13:00 and 18:00')
    expect(describeWhen(three, t, 'row')).toBe('Weekdays, 3 times a day')
    expect(describeWhen(times([0, 1, 2, 3, 4, 5, 6], ['08:00', '12:00', '16:00']), t, 'row')).toBe(
      '3 times a day'
    )
  })
})

describe('a card trigger names its column', () => {
  it('names a board column by its label', () => {
    expect(describeTrigger({ kind: 'card', on: 'moved', to: 'in-progress' } as never, t)).toBe(
      'A card moves to In progress'
    )
  })

  it('names a column it has no label for by its raw name, not by an i18n key path', () => {
    expect(describeTrigger({ kind: 'card', on: 'moved', to: 'shipped' } as never, t)).toBe(
      'A card moves to shipped'
    )
  })
})
