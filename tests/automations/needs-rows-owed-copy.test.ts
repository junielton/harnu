// @vitest-environment jsdom
/**
 * Automations P4, mission step stp-12: the owed Needs you rows read in both locales (ac-2, ac-3).
 * The section draws any row main sends; these are the sentences its new kinds name.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { questionOf } from '../../src/renderer/src/components/AutomationsNeedsYou.vue'
import { i18n } from '../../src/renderer/src/i18n'
import { detailStrip, type Translate } from '../../src/renderer/src/lib/automations-view'
import type { AutomationView, NeedsRow } from '../../src/preload'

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

describe('the owed rows, in the copy deck and design.md', () => {
  const ROOT = join(__dirname, '..', '..')
  const KEYS: Record<string, string> = {
    'automations.needs.transient':
      '{name} has hit network or service errors for 24 hours in {project}',
    'automations.needs.transientMany':
      '{name} has hit network or service errors for 24 hours in {n} projects',
    'automations.needs.usageLimit': 'Usage limit reached, so {name} waits until {time}',
    'automations.needs.usageLimitMany': 'Usage limit reached, so {n} automations wait until {time}'
  }

  it('are phase 4 rows of PRD §7.15 and named in design.md', () => {
    const prd = readFileSync(join(ROOT, 'docs/prds/automations.md'), 'utf8')
    const design = readFileSync(join(ROOT, 'design.md'), 'utf8')
    for (const [key, english] of Object.entries(KEYS)) {
      const row = prd.split('\n').find((l) => l.startsWith(`| \`${key}\` `))
      expect(row, `PRD §7.15 row for ${key}`).toBeDefined()
      const cells = row!.split('|').map((c) => c.trim())
      expect(cells[2], `PRD §7.15 ${key}`).toBe(english)
      expect(cells[4], `PRD §7.15 ${key} phase`).toBe('4')
      const short = key.replace(/^automations\.needs\./, '.')
      expect(
        design.includes(`\`${key}\``) || design.includes(`\`${short}\``),
        `design.md names ${key}`
      ).toBe(true)
    }
  })
})

describe('the owed rows and the automation detail', () => {
  it('never name the paused strip, which stands for a pause the operator must act on', () => {
    const a = {
      id: 'a',
      enabled: true,
      folders: ['/w/x', '/w/y'],
      perFolder: {
        '/w/x': { failureStreak: 0, seenKeys: [], paused: { why: 'transient', since: 0 } },
        '/w/y': { failureStreak: 0, seenKeys: [], paused: { why: 'folder-gone', since: 5 } }
      }
    } as unknown as AutomationView
    const clock = { ...row('automations.needs.transient', {}), id: 'transient:a', since: 0 }
    const gone = {
      ...row('automations.needs.folderGone', { project: 'y' }),
      id: 'folder-gone:/w/y',
      kind: 'folder-gone',
      since: 5,
      actions: ['chooseFolder']
    } as NeedsRow
    for (const r of [clock]) r.subjects = [{ automationId: 'a', name: 'a', folders: ['/w/x'] }]
    gone.subjects = [{ automationId: 'a', name: 'a', folders: ['/w/y'] }]
    expect(detailStrip(a, [clock, gone])).toEqual({
      kind: 'paused',
      row: gone,
      action: 'chooseFolder'
    })
  })
})
