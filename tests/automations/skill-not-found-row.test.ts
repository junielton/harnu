// @vitest-environment jsdom
/**
 * Automations P4, mission step stp-12, ac-4: the automation's row says "Skill not found: /name"
 * in place of its "{when} · {where}" caption, in the warning colour, for the projects the row
 * stands for (PRD §10). Main sends, per project, the names the prompt still names.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import AutomationGroup from '../../src/renderer/src/components/AutomationGroup.vue'
import { i18n } from '../../src/renderer/src/i18n'
import { groupAutomations, skillsNotFoundOf } from '../../src/renderer/src/lib/automations-view'
import type { AutomationView } from '../../src/preload'

function auto(over: Partial<AutomationView> & { id: string }): AutomationView {
  const folders = over.folders ?? ['/work/portal']
  return {
    name: over.id,
    enabled: true,
    subject: 'upkeep',
    origin: { by: 'operator' },
    triggers: [{ kind: 'interval', everyMinutes: 30 }],
    conditions: [],
    do: { kind: 'prompt', prompt: 'Use /land-prs.' },
    folders,
    mode: 'observe',
    model: 'sonnet',
    effort: 'high',
    timeoutSeconds: 1200,
    carryLastResult: false,
    ifMissed: 'skip',
    runOnBoot: false,
    notifyOn: 'failure',
    perFolder: Object.fromEntries(folders.map((f) => [f, { failureStreak: 0, seenKeys: [] }])),
    projects: folders.map((folder) => ({ folder, running: false, usefulThisWeek: 0 })),
    days: [],
    usefulThisWeek: 0,
    ...over
  } as AutomationView
}

const name = (f: string): string => f.split('/').pop() ?? f

describe('Skill not found on the row', () => {
  const a = auto({
    id: 'deps',
    folders: ['/work/portal', '/work/web-api'],
    projects: [
      { folder: '/work/portal', running: false, usefulThisWeek: 0, missingSkills: ['land-prs'] },
      { folder: '/work/web-api', running: false, usefulThisWeek: 0 }
    ]
  })

  it('names the skills missing in the projects the row stands for', () => {
    expect(skillsNotFoundOf(a, null)).toEqual(['land-prs'])
    expect(skillsNotFoundOf(a, '/work/portal')).toEqual(['land-prs'])
    expect(skillsNotFoundOf(a, '/work/web-api')).toEqual([])
    expect(skillsNotFoundOf(auto({ id: 'ok' }), null)).toEqual([])
  })

  it('replaces the caption, in the warning colour, By subject and in the project that misses it', () => {
    for (const grouping of ['subject', 'project'] as const) {
      const groups = groupAutomations([a], grouping, name, 0)
      const w = mount(AutomationGroup, {
        props: { group: groups[0], grouping, nameOf: name },
        global: { plugins: [i18n] }
      })
      const caption = w.find('[data-dsqa-part="automation-caption"]')
      expect(caption.text()).toBe('Skill not found: /land-prs')
      expect(caption.attributes('data-warn')).toBe('')
      expect(caption.classes()).toContain('text-warning')
      expect(caption.attributes('title')).toBe('Skill not found: /land-prs')
      w.unmount()
    }
    const webApi = groupAutomations([a], 'project', name, 0).find(
      (g) => g.folder === '/work/web-api'
    )!
    const w = mount(AutomationGroup, {
      props: { group: webApi, grouping: 'project', nameOf: name },
      global: { plugins: [i18n] }
    })
    const caption = w.find('[data-dsqa-part="automation-caption"]')
    expect(caption.text()).not.toContain('Skill not found')
    expect(caption.attributes('data-warn')).toBeUndefined()
  })

  it('lists several, each with its slash, and reads in pt-BR', () => {
    const many = auto({
      id: 'many',
      projects: [
        { folder: '/work/portal', running: false, usefulThisWeek: 0, missingSkills: ['a', 'b'] }
      ]
    })
    const groups = groupAutomations([many], 'subject', name, 0)
    const w = mount(AutomationGroup, {
      props: { group: groups[0], grouping: 'subject', nameOf: name },
      global: { plugins: [i18n] }
    })
    expect(w.find('[data-dsqa-part="automation-caption"]').text()).toBe('Skill not found: /a, /b')
    w.unmount()
    i18n.global.locale.value = 'pt-BR'
    try {
      const said = i18n.global.t('automations.list.skillNotFound', { name: '/a' })
      expect(said).not.toBe('automations.list.skillNotFound')
      expect(said).toContain('/a')
    } finally {
      i18n.global.locale.value = 'en'
    }
  })
})

describe('Skill not found, in the copy deck and design.md', () => {
  it('is a phase 4 row of PRD §7.15 and named in design.md', () => {
    const root = join(__dirname, '..', '..')
    const prd = readFileSync(join(root, 'docs/prds/automations.md'), 'utf8')
    const row = prd.split('\n').find((l) => l.startsWith('| `automations.list.skillNotFound` '))
    expect(row).toBeDefined()
    const cells = row!.split('|').map((c) => c.trim())
    expect(cells[2]).toBe('Skill not found: {name}')
    expect(cells[4]).toBe('4')
    expect(readFileSync(join(root, 'design.md'), 'utf8')).toContain(
      '`automations.list.skillNotFound`'
    )
  })
})

describe('the client icon on the row (T545 D6)', () => {
  it('an automation on another client ends its name line with the client icon; a Claude row has none', async () => {
    const { createPinia, setActivePinia } = await import('pinia')
    setActivePinia(createPinia())
    const groups = groupAutomations(
      [auto({ id: 'copilot', provider: 'copilot', model: 'auto' }), auto({ id: 'claude' })],
      'subject',
      name,
      0
    )
    const w = mount(AutomationGroup, {
      props: { group: groups[0], grouping: 'subject', nameOf: name },
      global: { plugins: [i18n] }
    })
    const rows = w.findAll('[data-dsqa-part="automation-row"]')
    const byId = (id: string) => rows.find((r) => r.attributes('data-automation-id') === id)!
    const icon = byId('copilot').find('[data-dsqa-part="client-icon"]')
    expect(icon.exists()).toBe(true)
    expect(icon.attributes('aria-label')).toBe('copilot · Experimental')
    expect(icon.attributes('title')).toBe('copilot · Experimental')
    expect(byId('claude').find('[data-dsqa-part="client-icon"]').exists()).toBe(false)
    w.unmount()
  })
})
