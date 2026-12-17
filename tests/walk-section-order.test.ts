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

function sectionOrder(phase: CheckView['phase']): string[] {
  const w = mount(WalkCheck, {
    props: { check: view(phase), folder: '/repo', imageUrl: (s: string) => s, bigImage: false },
    global: { plugins: [i18n] }
  })
  return w
    .findAll('section[data-dsqa-part]')
    .map((s) => s.attributes('data-dsqa-part') as string)
    .filter((part) => SECTIONS.includes(part))
}

describe('the section order of a served check', () => {
  it('shows Where, then You should see, then Do, then My check', () => {
    expect(sectionOrder('todo')).toEqual(['where', 'see', 'do', 'check'])
  })

  it('keeps the retry state as the steps again, then the expected text', () => {
    expect(sectionOrder('failed')).toEqual(['do', 'see'])
  })
})
