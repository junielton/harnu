// @vitest-environment jsdom
/**
 * Automations P4, mission step stp-12: the owed Needs you rows read in both locales (ac-2, ac-3).
 * The section draws any row main sends; these are the sentences its new kinds name.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { questionOf } from '../../src/renderer/src/components/AutomationsNeedsYou.vue'
import { i18n } from '../../src/renderer/src/i18n'
import type { Translate } from '../../src/renderer/src/lib/automations-view'
import type { NeedsRow } from '../../src/preload'

const t = i18n.global.t as unknown as Translate

function row(key: string, params: Record<string, string>): NeedsRow {
  return {
    id: 'x',
    kind: 'transient',
    tone: 'amber',
    since: 0,
    subjects: [],
    actions: ['open', 'tryAgain'],
    text: { key, params },
    ask: ''
  } as NeedsRow
}

afterEach(() => {
  i18n.global.locale.value = 'en'
})

describe('the owed rows, in words', () => {
  it('a transient failure past 24 hours', () => {
    expect(
      questionOf(row('automations.needs.transient', { name: 'PR review', project: 'portal' }), t)
    ).toBe('PR review has hit network or service errors for 24 hours in portal')
    expect(
      questionOf(row('automations.needs.transientMany', { name: 'PR review', n: '3' }), t)
    ).toBe('PR review has hit network or service errors for 24 hours in 3 projects')
  })

  it('a usage limit whose reset is more than 5 hours away', () => {
    expect(
      questionOf(row('automations.needs.usageLimit', { name: 'PR review', time: '17:00' }), t)
    ).toBe('Usage limit reached, so PR review waits until 17:00')
    expect(questionOf(row('automations.needs.usageLimitMany', { n: '4', time: '17:00' }), t)).toBe(
      'Usage limit reached, so 4 automations wait until 17:00'
    )
  })

  it('has every sentence in pt-BR too', () => {
    i18n.global.locale.value = 'pt-BR'
    for (const key of [
      'automations.needs.transient',
      'automations.needs.transientMany',
      'automations.needs.usageLimit',
      'automations.needs.usageLimitMany'
    ]) {
      const said = questionOf(row(key, { name: 'N', project: 'p', n: '2', time: '17:00' }), t)
      expect(said).not.toBe(key)
      expect(said).not.toMatch(/\{\w+\}/)
    }
  })
})
