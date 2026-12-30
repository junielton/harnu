// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import MemoryReview from '../src/renderer/src/components/MemoryReview.vue'
import MemoryPane from '../src/renderer/src/components/MemoryPane.vue'
import { useMemoryStore } from '@renderer/stores/memory'
import { i18n } from '@renderer/i18n'

/**
 * Memory U3 S-5 — this project's proposals in the "review" tab: what a row says, what it never does
 * with a model's text, the way out of every refusal and where the focus lands.
 */

const WT = '/home/user/example-web'

const row = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  title: `Title ${id}`,
  body: `Body ${id}`,
  kind: 'decision',
  digest: 'sessions/2026-11-10-00000001',
  digestMissing: false,
  spans: ['d2'],
  duplicate: false,
  weak: false,
  replaces: null,
  replacedBy: null,
  ...over
})

const parked = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> =>
  row(id, { reason: 'approval-on', ...over })
const applied = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> =>
  row(id, { page: `pages/decision-${id}`, ...over })

let lane: { parked: unknown[]; applied: unknown[]; unreadable?: string }
let api: Record<string, ReturnType<typeof vi.fn>>
let wrapper: VueWrapper | null = null

/** Takes the row out of the lane, as main does when the operator answers it. */
const answered = (key: 'parked' | 'applied', id: string): void => {
  lane = { ...lane, [key]: (lane[key] as { id: string }[]).filter((r) => r.id !== id) }
}

beforeEach(() => {
  setActivePinia(createPinia())
  i18n.global.locale.value = 'en'
  lane = { parked: [], applied: [] }
  api = {
    memoryProposals: vi.fn(async () => ({ ok: true, data: lane })),
    memoryProposalAccept: vi.fn(async (args: { id: string }) => {
      answered('parked', args.id)
      return { ok: true }
    }),
    memoryProposalReject: vi.fn(async (_: string, id: string) => {
      answered('parked', id)
      return { ok: true }
    }),
    memoryProposalRevert: vi.fn(async (_: string, id: string) => {
      answered('applied', id)
      return { ok: true }
    }),
    memoryPageRead: vi.fn(async (_: string, page: string) => ({
      ok: true,
      content: `---\nid: e-00000001\ntitle: x\n---\n\n# The page at ${page}`
    })),
    onMemoryProposalsChanged: vi.fn(() => () => undefined),
    // The review tab holds the lessons for every project too: none here.
    memoryGlobalList: vi.fn(async () => ({ ok: true, data: { pending: [], accepted: [] } })),
    onMemoryGlobalChanged: vi.fn(() => () => undefined),
    memoryConsolidationView: vi.fn(async () => ({ ok: false })),
    // The import strip under the Timeline asks for its state as the pane mounts.
    memoryImport: vi.fn(async () => ({ ok: true, checkout: WT, state: { phase: 'idle' } })),
    onMemoryImportChanged: vi.fn(() => () => undefined)
  }
  ;(window as unknown as { api: unknown }).api = api
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

/** The tab as the operator sees it, with "Applied here" unfolded. */
async function open(): Promise<VueWrapper> {
  wrapper = mount(MemoryReview, {
    props: { folder: WT, worktreePath: WT },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  await flushPromises()
  const applied = wrapper.find('[data-testid="memory-fold-applied"]')
  if (applied.exists()) await applied.trigger('click')
  await flushPromises()
  return wrapper
}

const rowOf = (id: string): ReturnType<VueWrapper['find']> =>
  wrapper!.find(`[data-proposal="${id}"]`)
const act = async (id: string, action: string): Promise<void> => {
  await rowOf(id).find(`[data-act="${action}"]`).trigger('click')
  await flushPromises()
}
const expand = (id: string): Promise<void> => act(id, 'toggle')

describe('a row', () => {
  it('says the title, the kind and what it replaces, and shows body and evidence on demand', async () => {
    lane.parked = [parked('p1', { replaces: { id: 'e-1', title: 'The old one' } })]
    await open()

    expect(rowOf('p1').text()).toContain('Title p1')
    expect(rowOf('p1').text()).toContain('Decision')
    expect(rowOf('p1').text()).toContain('The old one')
    expect(rowOf('p1').text()).not.toContain('Body p1')

    await expand('p1')

    expect(rowOf('p1').text()).toContain('Body p1')
    expect(rowOf('p1').find('[data-act="evidence"]').exists()).toBe(true)
  })

  it('renders the model’s text as text: no HTML, no link, no code block', async () => {
    const body = '<img src=x onerror=alert(1)> [open](https://example.test) \n```\nrm -rf /\n```'
    lane.parked = [parked('p1', { title: '<b>bold</b> [x](https://example.test)', body })]
    await open()
    await expand('p1')

    const el = rowOf('p1').element
    expect(el.querySelector('img, a, b, code, pre')).toBeNull()
    expect(el.textContent).toContain('<b>bold</b> [x](https://example.test)')
    expect(el.textContent).toContain('<img src=x onerror=alert(1)>')
  })

  it('says why a parked one waits and what accept will do; only a weak match can keep both', async () => {
    const replaces = { id: 'e-1', title: 'The old one' }
    lane.parked = [
      parked('p1', { reason: 'rule' }),
      parked('p2', { reason: 'weak-match', replaces, weak: true })
    ]
    await open()

    expect(rowOf('p1').text()).toContain(i18n.global.t('memoryPane.proposed.reason.rule'))
    expect(rowOf('p1').find('[data-act="accept"]').exists()).toBe(true)
    expect(rowOf('p1').find('[data-act="keep-both"]').exists()).toBe(false)
    expect(rowOf('p2').text()).toContain('The old one')
    expect(rowOf('p2').find('[data-act="replace"]').exists()).toBe(true)
    expect(rowOf('p2').find('[data-act="keep-both"]').exists()).toBe(true)
    expect(rowOf('p2').find('[data-act="accept"]').exists()).toBe(false)

    await act('p2', 'keep-both')
    expect(api.memoryProposalAccept).toHaveBeenLastCalledWith({
      folder: WT,
      id: 'p2',
      replaces: 'e-1',
      keepBoth: true
    })
  })

  it('offers Replace and Keep both for any weak match, and says why it waits and why it is weak', async () => {
    const replaces = { id: 'e-1', title: 'The old one' }
    lane.parked = [
      parked('p1', { reason: 'rule', replaces, weak: true }),
      parked('p2', { reason: 'rule', replaces })
    ]
    await open()
    const weak = i18n.global.t('memoryPane.proposed.reason.weak-match')

    expect(rowOf('p1').text()).toContain(i18n.global.t('memoryPane.proposed.reason.rule'))
    expect(rowOf('p1').text()).toContain(weak)
    expect(rowOf('p1').text()).toContain(i18n.global.t('memoryPane.proposed.effect.weak'))
    expect(rowOf('p1').text()).toContain(
      i18n.global.t('memoryPane.proposed.mayReplace', { title: 'The old one' })
    )
    expect(rowOf('p1').find('[data-act="replace"]').exists()).toBe(true)
    expect(rowOf('p1').find('[data-act="keep-both"]').exists()).toBe(true)
    expect(rowOf('p1').find('[data-act="accept"]').exists()).toBe(false)
    expect(rowOf('p2').text()).not.toContain(weak)
    expect(rowOf('p2').find('[data-act="accept"]').exists()).toBe(true)
    expect(rowOf('p2').find('[data-act="keep-both"]').exists()).toBe(false)
  })

  it('says the page it would have replaced is gone, instead of a reason about it', async () => {
    lane.parked = [parked('p1', { reason: 'supersedes-human-or-agent' })]
    await open()

    expect(rowOf('p1').text()).toContain(i18n.global.t('memoryPane.proposed.targetGone'))
    expect(rowOf('p1').text()).not.toContain(
      i18n.global.t('memoryPane.proposed.reason.supersedes-human-or-agent')
    )
  })

  it('keeps an edit in progress when another row is answered', async () => {
    lane.parked = [parked('p1'), parked('p2')]
    await open()
    await act('p1', 'edit')
    await rowOf('p1').find('textarea').setValue('Half a sentence')

    await act('p2', 'reject')

    expect((rowOf('p1').find('textarea').element as HTMLTextAreaElement).value).toBe(
      'Half a sentence'
    )
  })

  it('offers only reject for one whose page already exists', async () => {
    lane.parked = [parked('p1', { duplicate: true })]
    await open()

    expect(rowOf('p1').find('[data-act="accept"]').exists()).toBe(false)
    expect(rowOf('p1').find('[data-act="edit"]').exists()).toBe(true)
    expect(rowOf('p1').find('[data-act="reject"]').exists()).toBe(true)
  })

  it('accepts the edited title and body', async () => {
    lane.parked = [parked('p1')]
    await open()
    await act('p1', 'edit')

    await rowOf('p1').find('input').setValue('A better title')
    await rowOf('p1').find('textarea').setValue('A better body.')
    await act('p1', 'accept')

    expect(api.memoryProposalAccept).toHaveBeenLastCalledWith({
      folder: WT,
      id: 'p1',
      replaces: null,
      edit: { title: 'A better title', body: 'A better body.' }
    })
  })

  it('offers no revert for a replaced one, and says which page replaced it', async () => {
    lane.applied = [applied('p2'), applied('p1', { replacedBy: { title: 'Title p2' } })]
    await open()

    expect(rowOf('p2').find('[data-act="revert"]').exists()).toBe(true)
    expect(rowOf('p1').find('[data-act="revert"]').exists()).toBe(false)
    expect(rowOf('p1').text()).toContain('Title p2')
  })

  it('shows a digest that is gone as missing, never as something to click', async () => {
    lane.applied = [applied('p1', { digestMissing: true })]
    await open()
    await expand('p1')

    expect(rowOf('p1').find('[data-act="evidence"]').exists()).toBe(false)
    expect(rowOf('p1').text()).toContain('2026-11-10-00000001')
    expect(rowOf('p1').text()).toContain(i18n.global.t('memoryPane.proposed.digestMissing'))
  })

  it('opens its page without the frontmatter, and comes back to its button', async () => {
    lane.applied = [applied('p1')]
    await open()

    await act('p1', 'open')

    expect(api.memoryPageRead).toHaveBeenCalledWith(WT, 'pages/decision-p1')
    const view = wrapper!.find('[data-testid="memory-page-view"]')
    expect(view.text()).toContain('The page at pages/decision-p1')
    expect(view.text()).not.toContain('e-00000001')

    await view.find('[data-act="back"]').trigger('click')
    await flushPromises()

    expect(document.activeElement).toBe(rowOf('p1').find('[data-act="open"]').element)
  })
})

describe('the focus and the refusals', () => {
  const focused = (): string | null | undefined =>
    document.activeElement?.closest('[data-proposal]')?.getAttribute('data-proposal')

  it('lands on the next row after an accept, a reject and a revert', async () => {
    lane = {
      parked: [parked('p1'), parked('p2')],
      applied: [applied('p3'), applied('p4'), applied('p5')]
    }
    await open()

    await act('p1', 'accept')
    expect(focused()).toBe('p2')
    // Nothing waits after it: the pane takes the focus. Applied rows are another list.
    await act('p2', 'reject')
    expect(wrapper!.emitted('spent')).toBeTruthy()
    await act('p4', 'revert')
    expect(focused()).toBe('p5')
    await act('p5', 'revert')
    expect(focused()).toBe('p3')
  })

  it.each(['GONE', 'CHANGED', 'DUPLICATE', 'REPLACED', 'FAILED'])(
    'says in words what a %s refusal means, and reads the lane again',
    async (code) => {
      lane.parked = [parked('p1')]
      api.memoryProposalAccept.mockResolvedValueOnce({ ok: false, code })
      await open()

      await act('p1', 'accept')

      expect(wrapper!.find('[role="status"]').text()).toBe(
        i18n.global.t(`memoryPane.proposed.refused.${code}`)
      )
      expect(api.memoryProposals).toHaveBeenCalledTimes(2)
    }
  )

  it('names the file it cannot read instead of saying nothing waits', async () => {
    lane.unreadable = 'proposals/2026-10.jsonl'
    await open()

    expect(wrapper!.text()).toContain('proposals/2026-10.jsonl')
    expect(wrapper!.text()).not.toContain(i18n.global.t('memoryPane.review.nothing'))
  })

  it('says nothing waits when both lists are empty', async () => {
    await open()

    expect(wrapper!.text()).toContain(i18n.global.t('memoryPane.review.nothing'))
  })
})

describe('the pane’s review tab', () => {
  it('shows the lane under the sweep line, when Needs you asks for the tab', async () => {
    Object.assign(api, {
      memoryRead: vi.fn(async () => ({ ok: true, data: { exists: false } })),
      memoryConsolidationView: vi.fn(async () => ({
        ok: true,
        data: { enabled: false, approval: false, waiting: 1, applied: 0, pending: 0 }
      }))
    })
    lane.parked = [parked('p1')]
    wrapper = mount(MemoryPane, {
      props: { pane: { id: 'h1', type: 'memory', folder: WT }, worktreePath: WT } as never,
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    await flushPromises()

    useMemoryStore().proposedAsked = WT
    await flushPromises()

    expect(wrapper.find('[data-testid="memory-sweep-line"]').exists()).toBe(true)
    expect(rowOf('p1').exists()).toBe(true)
  })

  async function pane(view: () => Record<string, unknown>): Promise<VueWrapper> {
    Object.assign(api, {
      memoryRead: vi.fn(async () => ({ ok: true, data: { exists: false } })),
      memoryConsolidationView: vi.fn(async () => ({
        ok: true,
        data: {
          enabled: false,
          approval: false,
          waiting: 0,
          applied: 0,
          pending: 0,
          ...view()
        }
      }))
    })
    wrapper = mount(MemoryPane, {
      props: { pane: { id: 'h1', type: 'memory', folder: WT }, worktreePath: WT } as never,
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    await flushPromises()
    useMemoryStore().proposedAsked = WT
    await flushPromises()
    return wrapper
  }

  it.each([
    ['en', '1 waiting for you'],
    ['pt-BR', '1 esperando você']
  ])('counts a parked proposal in the lane’s words (%s)', async (locale, words) => {
    i18n.global.locale.value = locale as 'en'
    const report = {
      kind: 'memory-sweep',
      at: '2026-11-10T10:00:00.000Z',
      sessionId: '00000001-0000-4000-8000-000000000001',
      digest: '2026-11-10-00000001.md',
      status: 'ok',
      proposed: 2,
      applied: 1,
      parked: 1,
      refused: 0,
      tokens: 0,
      costUsd: 0,
      watermark: null
    }
    await pane(() => ({ enabled: true, lastReport: report }))

    expect(wrapper!.find('[data-testid="memory-sweep-line"]').text()).toContain(words)
  })

  it('keeps the focus in the pane when the last row is answered', async () => {
    lane.parked = [parked('p1')]
    await pane(() => ({ waiting: lane.parked.length }))

    await act('p1', 'reject')

    expect(wrapper!.find('[data-testid="memory-sweep-line"]').exists()).toBe(true)
    expect(wrapper!.element.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(document.body)
  })
})

describe('what a row says before Accept', () => {
  const t = (key: string): string => i18n.global.t(`memoryPane.proposed.${key}`)
  const old = (entry: boolean): object => ({
    id: 'e-1',
    title: 'The old one',
    entry,
    seen: 'abc\nThe old one'
  })

  it('sends back the old text it showed, and says when that text changed', async () => {
    lane.parked = [parked('p1', { replaces: old(false) })]
    api.memoryProposalAccept.mockResolvedValue({ ok: false, code: 'OLD_CHANGED' })
    await open()

    await act('p1', 'accept')

    expect(api.memoryProposalAccept).toHaveBeenLastCalledWith({
      folder: WT,
      id: 'p1',
      replaces: 'e-1',
      seen: 'abc\nThe old one'
    })
    expect(wrapper!.find('[role="status"]').text()).toBe(
      'The old text changed since this row was read. Read it again before you accept.'
    )
    expect(api.memoryProposals.mock.calls.length).toBeGreaterThan(1)
  })

  it('names the file that could not be written', async () => {
    lane.applied = [applied('a1')]
    api.memoryProposalRevert.mockResolvedValue({
      ok: false,
      code: 'FAILED',
      file: 'pages/decision-a1.md'
    })
    await open()

    await act('a1', 'revert')

    expect(wrapper!.find('[role="status"]').text()).toBe(
      "Harnu couldn't write pages/decision-a1.md in this project's memory. Nothing was done."
    )
  })

  it('says the operator took this back before', async () => {
    lane.parked = [parked('p1', { reason: 'taken-back' })]
    await open()

    expect(rowOf('p1').text()).toContain('You took this back before.')
  })

  it('says an entry of decisions.md stays in the file, and a page is retired', async () => {
    lane.parked = [
      parked('p1', { reason: 'supersedes-human-or-agent', replaces: old(true) }),
      parked('p2', { reason: 'weak-match', replaces: old(true), weak: true }),
      parked('p3', { reason: 'supersedes-human-or-agent', replaces: old(false) })
    ]
    await open()

    expect(rowOf('p1').text()).toContain(t('effect.acceptReplacingEntry'))
    expect(rowOf('p2').text()).toContain(t('effect.weakEntry'))
    expect(rowOf('p3').text()).toContain(t('effect.acceptReplacing'))
    expect(t('effect.acceptReplacingEntry')).toContain('stays in decisions.md')
    expect(t('effect.weakEntry')).toContain('stays in the file')
  })

  it('says one thing at a time about a duplicate: edit it first, then that it goes beside', async () => {
    const first = t('duplicate')
    const beside = 'Accept writes it beside the page that already exists; nothing is replaced.'
    lane.parked = [parked('p1', { duplicate: true })]
    await open()
    const says = (): boolean[] => [first, beside].map((s) => rowOf('p1').text().includes(s))
    expect(says()).toEqual([true, false])

    await act('p1', 'edit')
    const input = rowOf('p1').find('input')
    const textarea = rowOf('p1').find('textarea')
    const title = (input.element as HTMLInputElement).value
    const body = (textarea.element as HTMLTextAreaElement).value
    expect(says()).toEqual([true, false])

    // What the main process takes for the same page is the same here.
    await input.setValue(`  ${title.toUpperCase()}. `)
    await textarea.setValue(`${body}\n\n> provenance: author=worker · at=2026-12-01`)
    expect(says()).toEqual([true, false])
    // U+2028 ends a line there too, so the stamp under it is not part of the text.
    await textarea.setValue(`${body}\u2028> provenance: author=worker · at=2026-12-01`)
    expect(says()).toEqual([true, false])

    // A character nobody sees is stripped before the edit is compared.
    await textarea.setValue(`${body}\u200B`)
    expect(says()).toEqual([true, false])

    await textarea.setValue('Other words.')
    expect(says()).toEqual([false, true])

    await textarea.setValue(body)
    await input.setValue('Another title altogether')
    expect(says()).toEqual([false, true])
  })

  it('opens the digest a row came from, not the page it wrote', async () => {
    lane.applied = [applied('a1')]
    await open()
    await expand('a1')

    await act('a1', 'evidence')

    expect(api.memoryPageRead).toHaveBeenLastCalledWith(WT, 'sessions/2026-11-10-00000001')
  })
})

describe('the focus after a row changes shape', () => {
  const focused = (): Element | null => document.activeElement
  const el = (id: string, selector: string): Element => rowOf(id).find(selector).element

  it('goes to the Title field on Edit and back to Edit on Cancel', async () => {
    lane.parked = [parked('p1')]
    await open()

    await act('p1', 'edit')
    expect(focused()).toBe(el('p1', 'input'))

    await act('p1', 'cancel')
    expect(focused()).toBe(el('p1', '[data-act="edit"]'))
  })

  it.each(['open', 'evidence'])(
    'goes to Back when a page is shown, and back to %s when it closes',
    async (opener) => {
      lane.applied = [applied('a1')]
      await open()
      await expand('a1')

      await act('a1', opener)
      expect(focused()).toBe(wrapper!.find('[data-act="back"]').element)

      await wrapper!.find('[data-act="back"]').trigger('click')
      await flushPromises()
      expect(focused()).toBe(el('a1', `[data-act="${opener}"]`))
    }
  )
})
