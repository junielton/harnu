// @vitest-environment jsdom
/**
 * T931: a served check reads top-down as "where to go, what to look for, what to do, what the session
 * checks". The real `WalkCheck` is mounted and the DOM order of its `data-dsqa-part` sections is pinned.
 */
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import WalkCheck from '../src/renderer/src/components/WalkCheck.vue'
import { segments, type CheckView } from '../src/renderer/src/lib/walk-view'
import { i18n } from '@renderer/i18n'

function view(phase: CheckView['phase']): CheckView {
  return {
    checkId: 'c1',
    n: 1,
    total: 2,
    title: 'Typing narrows the list',
    phase,
    blocking: false,
    blocksLine: null,
    undo: null,
    undoParts: null,
    lastTime: null,
    do: [{ n: 1, text: segments('Type be.'), block: null }],
    where: { text: 'The search box of the list.', path: null, approximate: false, links: [] },
    see: { passes: segments('The list shows 2 rows.'), notLine: null, images: [], table: [] },
    icheck: { kind: 'nothing', why: 'Needs eyes.' },
    lost: false,
    simpler: null,
    correction: null,
    reported: null,
    evidence: null,
    explain: {
      open: false,
      prepared: false,
      order: [],
      foldEdge: false,
      more: [],
      teach: null,
      extras: []
    },
    door: null,
    asking: { explain: false, simpler: false }
  } as unknown as CheckView
}

const SECTIONS = ['where', 'see', 'do', 'check']

function mountCheck(check: CheckView) {
  return mount(WalkCheck, {
    props: { check, folder: '/repo', imageUrl: (s: string) => s, bigImage: false },
    global: { plugins: [i18n] }
  })
}

function sectionOrder(phase: CheckView['phase']): string[] {
  return mountCheck(view(phase))
    .findAll('section[data-dsqa-part]')
    .map((s) => s.attributes('data-dsqa-part') as string)
    .filter((part) => SECTIONS.includes(part))
}

describe('the section order of a served check', () => {
  it('shows Where, then You should see, then Do, then My check', () => {
    expect(sectionOrder('todo')).toEqual(['where', 'see', 'do', 'check'])
  })

  it('shows the expected text, under its eyebrow, above the steps on a retry', () => {
    expect(sectionOrder('failed')).toEqual(['see', 'do'])

    const see = mountCheck(view('failed')).get('section[data-dsqa-part="see"]')
    expect(see.find('.eyebrow').exists()).toBe(true)
    expect(see.get('.eyebrow').text()).toBe(i18n.global.t('testWalk.section.see'))
    expect(see.text()).toContain('The list shows 2 rows.')
  })

  it('leaves the Not line, the table and the images out of a retry', () => {
    const check = view('failed')
    check.see = {
      passes: segments('The list shows 2 rows.'),
      notLine: segments('The list is empty.'),
      images: [{ src: 'shot.png', alt: 'The list', caption: 'Expected' }],
      table: [{ item: 'Row', shows: 'Beta', source: 'Notes' }]
    }
    const see = mountCheck(check).get('section[data-dsqa-part="see"]')
    expect(see.find('.not').exists()).toBe(false)
    expect(see.find('table').exists()).toBe(false)
    expect(see.find('figure').exists()).toBe(false)
  })
})
