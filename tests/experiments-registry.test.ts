import { describe, it, expect } from 'vitest'
import { EXPERIMENTS, type ExperimentDef } from '../src/shared/experiments'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'

/**
 * T1088 — the decision date is part of the feature. This test reads today's date and the real
 * registry, so a CI run goes red on the day after an experiment's date: ship it or delete it.
 */

/** Today on this machine's calendar, as `YYYY-MM-DD`. */
function today(now = new Date()): string {
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
}

/** A real calendar day written `YYYY-MM-DD` (`2027-02-30` is not one). */
function isDay(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const ms = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value)
}

/** One line per experiment with no decision date, or with one that has passed. */
function dateProblems(list: readonly ExperimentDef[], on: string): string[] {
  return list.flatMap((e) => {
    if (!isDay(e.decideBy)) {
      return [`${e.id}: no decision date (YYYY-MM-DD). Ship it or delete it.`]
    }
    if (e.decideBy < on) {
      return [`${e.id}: its decision date ${e.decideBy} has passed. Ship it or delete it.`]
    }
    return []
  })
}

const fixture = (id: string, decideBy?: string): ExperimentDef => ({
  id,
  nameKey: `experiments.${id}.name`,
  hintKey: `experiments.${id}.hint`,
  decideBy: decideBy as string
})

/** The string at a dotted key, or undefined. */
function at(locale: unknown, key: string): unknown {
  return key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], locale)
}

describe('the decision date gate', () => {
  it('every experiment in the registry has a decision date that has not passed', () => {
    expect(dateProblems(EXPERIMENTS, today())).toEqual([])
  })

  it('fails for a date in the past, saying ship it or delete it', () => {
    expect(dateProblems([fixture('old-idea', '2026-01-01')], today())).toEqual([
      'old-idea: its decision date 2026-01-01 has passed. Ship it or delete it.'
    ])
  })

  it('still passes on the decision day itself, and fails the day after', () => {
    const list = [fixture('idea', '2027-03-10')]
    expect(dateProblems(list, '2027-03-10')).toEqual([])
    expect(dateProblems(list, '2027-03-11')).toHaveLength(1)
  })

  it('fails for a missing date and for one that is not a calendar day', () => {
    const list = [fixture('none'), fixture('soon', 'soon'), fixture('feb', '2027-02-30')]
    expect(dateProblems(list, today())).toEqual([
      'none: no decision date (YYYY-MM-DD). Ship it or delete it.',
      'soon: no decision date (YYYY-MM-DD). Ship it or delete it.',
      'feb: no decision date (YYYY-MM-DD). Ship it or delete it.'
    ])
  })

  it('reads the local calendar day', () => {
    expect(today(new Date(2027, 0, 5, 23, 59))).toBe('2027-01-05')
  })
})

describe('registry entries', () => {
  it('have unique ids and i18n keys that exist in both locales', () => {
    const ids = EXPERIMENTS.map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const e of EXPERIMENTS) {
      for (const key of [e.nameKey, e.hintKey, e.resultKey].filter(Boolean) as string[]) {
        expect(at(en, key), `en: ${key}`).toEqual(expect.any(String))
        expect(at(ptBR, key), `pt-BR: ${key}`).toEqual(expect.any(String))
      }
    }
  })
})
