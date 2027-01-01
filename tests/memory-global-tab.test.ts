// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import MemoryPane from '../src/renderer/src/components/MemoryPane.vue'
import MemoryReview from '../src/renderer/src/components/MemoryReview.vue'
import { useHelpersStore } from '@renderer/stores/helpers'
import { useUiStore } from '@renderer/stores/ui'
import { i18n } from '@renderer/i18n'

/**
 * Memory U4 S-4, the "global" tab: what waits for the operator is all on screen before the Accept
 * button, what was accepted can be read and retired, and every answer says where the file is.
 */

const WT = '/home/user/example-web'
const ROOT = '/home/user/.harnu/global'

interface Listed {
  accepted: Record<string, unknown>[]
  pending: Record<string, unknown>[]
}

const pending = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  kind: 'rule',
  title: `Title ${id}`,
  slug: `title-${id}`,
  body: `Body ${id}`,
  note: null,
  originLabel: 'example-web',
  proposedBy: 'agent',
  proposedAt: '2026-12-02T10:00:00.000Z',
  version: `v-${id}`,
  ...over
})

const accepted = (slug: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  page: `global/rules/${slug}`,
  kind: 'rule',
  title: `Accepted ${slug}`,
  originLabel: 'web-api',
  promotedAt: '2026-12-03T10:00:00.000Z',
  file: `${ROOT}/rules/${slug}.md`,
  ...over
})

let listed: Listed
let changed: (() => void) | null
let api: Record<string, ReturnType<typeof vi.fn>>
let wrapper: VueWrapper | null = null

const drop = (id: string): void => {
  listed = { ...listed, pending: listed.pending.filter((p) => p.id !== id) }
}

beforeEach(() => {
  setActivePinia(createPinia())
  i18n.global.locale.value = 'en'
  listed = { accepted: [], pending: [] }
  changed = null
  api = {
    // Over IPC every answer is a copy.
    memoryGlobalList: vi.fn(async () => ({ ok: true, data: structuredClone(listed) })),
    memoryGlobalAccept: vi.fn(async (id: string) => {
      drop(id)
      return { ok: true, data: { page: 'global/rules/retry-once' } }
    }),
    memoryGlobalReject: vi.fn(async (id: string) => {
      drop(id)
      return { ok: true, data: { id, file: `${ROOT}/rejected/${id}.md` } }
    }),
    memoryGlobalRetire: vi.fn(async (page: string) => {
      listed = { ...listed, accepted: listed.accepted.filter((a) => a.page !== page) }
      return { ok: true, data: { page, file: `${ROOT}/retired/retry-once.md` } }
    }),
    onMemoryGlobalChanged: vi.fn((cb: () => void) => {
      changed = cb
      return () => undefined
    }),
    memoryRead: vi.fn(async () => ({ ok: true, data: { exists: false } })),
    memoryConsolidationView: vi.fn(async () => ({ ok: false })),
    memoryProposals: vi.fn(async () => ({ ok: true, data: { parked: [], applied: [] } })),
    memoryImport: vi.fn(async () => ({ ok: true, checkout: WT, state: { phase: 'idle' } })),
    onMemoryImportChanged: vi.fn(() => () => undefined)
  }
  ;(window as unknown as { api: unknown }).api = api
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

/** The tab as the operator sees it, with "Shared with every project" unfolded. */
async function open(): Promise<VueWrapper> {
  wrapper = mount(MemoryReview, {
    props: { folder: WT, worktreePath: WT },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  await flushPromises()
  await wrapper.find('[data-testid="memory-fold-shared"]').trigger('click')
  await flushPromises()
  return wrapper
}

const rowOf = (key: string): ReturnType<VueWrapper['find']> =>
  wrapper!.find(`[data-proposal="${key}"]`)
const act = async (key: string, action: string): Promise<void> => {
  await rowOf(key).find(`[data-act="${action}"]`).trigger('click')
  await flushPromises()
}
const toasts = (): { kind: string; title: string; description?: string }[] => useUiStore().toasts

describe('the tab in the pane', () => {
  it('is the last one and shows in a project with no memory of its own', async () => {
    wrapper = mount(MemoryPane, {
      props: { pane: { id: 'h1', type: 'memory', folder: WT }, worktreePath: WT } as never,
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    await flushPromises()
    const names = wrapper.findAll('[role="tab"]').map((t) => t.text())
    expect(names).toEqual(['now', 'decisions', 'sessions', 'graph', 'review'])

    await wrapper.findAll('[role="tab"]')[4].trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain(i18n.global.t('memoryPane.review.nothing'))
    expect(wrapper.text()).not.toContain(i18n.global.t('memoryPane.empty.title'))
  })
})

describe('a proposal that waits', () => {
  it('shows everything that would travel before the Accept button', async () => {
    const body = 'First line.\n\nSecond line, long enough to matter.'
    listed.pending = [pending('p-aaaaaaaa', { body, note: 'Seen twice today.' })]
    await open()

    const row = rowOf('p-aaaaaaaa')
    const text = row.text()
    expect(text).toContain('Title p-aaaaaaaa')
    expect(text).toContain('Rule')
    expect(text).toContain('example-web')
    expect(text).toContain('global/rules/title-p-aaaaaaaa')
    expect(text).toContain('Seen twice today.')
    expect(row.element.textContent).toContain(body)
    expect(row.find('[data-act="toggle"]').element.tagName).not.toBe('BUTTON')

    const bodyEl = row.find('[data-testid="memory-row-body"]').element
    const acceptEl = row.find('[data-act="accept"]').element
    expect(bodyEl.compareDocumentPosition(acceptEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(row.find('[data-act="reject"]').exists()).toBe(true)
  })

  it('renders the model’s text as text', async () => {
    const body = '<img src=x onerror=alert(1)> [open](https://example.test)'
    listed.pending = [pending('p-aaaaaaaa', { title: '<b>bold</b>', body })]
    await open()
    const el = rowOf('p-aaaaaaaa').element
    expect(el.querySelector('img, a, b')).toBeNull()
    expect(el.textContent).toContain(body)
  })

  it('accept says where the page is', async () => {
    listed.pending = [pending('p-aaaaaaaa')]
    await open()
    await act('p-aaaaaaaa', 'accept')

    // The version of what was on screen goes back with the answer.
    expect(api.memoryGlobalAccept).toHaveBeenCalledWith('p-aaaaaaaa', 'v-p-aaaaaaaa')
    expect(rowOf('p-aaaaaaaa').exists()).toBe(false)
    expect(toasts()).toMatchObject([
      {
        kind: 'success',
        title: i18n.global.t('memoryPane.global.toast.accepted'),
        description: '~/.harnu/global/rules/retry-once.md'
      }
    ])
  })

  it('reject says where the proposal went', async () => {
    listed.pending = [pending('p-aaaaaaaa')]
    await open()
    await act('p-aaaaaaaa', 'reject')

    expect(api.memoryGlobalReject).toHaveBeenCalledWith('p-aaaaaaaa')
    expect(toasts()).toMatchObject([
      {
        kind: 'success',
        title: i18n.global.t('memoryPane.global.toast.rejected'),
        description: '~/.harnu/global/rejected/p-aaaaaaaa.md'
      }
    ])
  })

  it.each(['en', 'pt-BR'] as const)(
    'a privacy refusal names the kinds and the way on, and keeps the row (%s)',
    async (locale) => {
      i18n.global.locale.value = locale
      listed.pending = [pending('p-aaaaaaaa')]
      api.memoryGlobalAccept = vi.fn(async () => ({
        ok: false,
        error: 'PROMOTE_PRIVACY',
        detail: 'refused',
        kinds: ['denylist', 'remote-url']
      }))
      await open()
      await act('p-aaaaaaaa', 'accept')

      const said = rowOf('p-aaaaaaaa').find('[role="alert"]').text()
      expect(said).toContain(i18n.global.t('memoryPane.global.privacyKind.denylist'))
      expect(said).toContain(i18n.global.t('memoryPane.global.privacyKind.remote-url'))
      expect(said).not.toContain('refused')
      expect(rowOf('p-aaaaaaaa').exists()).toBe(true)
      expect(toasts()).toEqual([])
    }
  )

  it('a proposal answered elsewhere says so and goes', async () => {
    listed.pending = [pending('p-aaaaaaaa')]
    api.memoryGlobalReject = vi.fn(async () => {
      drop('p-aaaaaaaa')
      return { ok: false, error: 'PROPOSAL_NOT_FOUND', detail: 'gone' }
    })
    await open()
    await act('p-aaaaaaaa', 'reject')
    expect(wrapper!.find('[role="status"]').text()).toBe(
      i18n.global.t('memoryPane.global.refused.PROPOSAL_NOT_FOUND')
    )
    expect(rowOf('p-aaaaaaaa').exists()).toBe(false)
  })

  it('appears when the global memory changes', async () => {
    await open()
    expect(wrapper!.text()).toContain(i18n.global.t('memoryPane.review.nothing'))
    listed.pending = [pending('p-bbbbbbbb')]
    changed!()
    await flushPromises()
    expect(rowOf('p-bbbbbbbb').exists()).toBe(true)
  })
})

describe('an accepted page', () => {
  it('comes after what waits, with its origin, and retire says where it went', async () => {
    listed.pending = [pending('p-aaaaaaaa')]
    listed.accepted = [accepted('newer'), accepted('older')]
    await open()

    const keys = wrapper!.findAll('[data-proposal]').map((r) => r.attributes('data-proposal'))
    expect(keys).toEqual(['p-aaaaaaaa', 'global/rules/newer', 'global/rules/older'])
    expect(rowOf('global/rules/newer').text()).toContain('web-api')
    for (const action of ['open', 'retire']) {
      const cell = rowOf('global/rules/newer').find(`[data-act="${action}"]`)
      expect(cell.attributes('title')).toBeTruthy()
      expect(cell.attributes('aria-label')).toBe(cell.attributes('title'))
    }

    const openPane = vi.spyOn(useHelpersStore(), 'addMarkdownHelper').mockImplementation(() => '')
    await act('global/rules/newer', 'open')
    expect(openPane).toHaveBeenCalledWith(WT, `${ROOT}/rules/newer.md`, WT)

    await act('global/rules/newer', 'retire')
    expect(api.memoryGlobalRetire).toHaveBeenCalledWith('global/rules/newer')
    expect(rowOf('global/rules/newer').exists()).toBe(false)
    expect(toasts()).toMatchObject([
      {
        kind: 'success',
        title: i18n.global.t('memoryPane.global.toast.retired'),
        description: '~/.harnu/global/retired/retry-once.md'
      }
    ])
  })
})

describe('a held key answers once', () => {
  /** A key held down: the browser clicks the focused button on each repeat it is not told to ignore. */
  async function hold(times: number): Promise<void> {
    for (let i = 0; i < times; i++) {
      const el = document.activeElement as HTMLElement
      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        repeat: i > 0,
        bubbles: true,
        cancelable: true
      })
      if (el.dispatchEvent(event) && el.tagName === 'BUTTON') el.click()
      await flushPromises()
    }
  }
  const three = (): Record<string, unknown>[] =>
    ['p-aaaaaaaa', 'p-bbbbbbbb', 'p-cccccccc'].map((id) => pending(id))

  it('accepts one of three pages', async () => {
    listed.pending = three()
    await open()
    ;(rowOf('p-aaaaaaaa').find('[data-act="accept"]').element as HTMLElement).focus()
    await hold(8)
    expect(api.memoryGlobalAccept).toHaveBeenCalledTimes(1)
    const next = rowOf('p-bbbbbbbb').element
    expect(document.activeElement).toBe(next)
    expect(next.getAttribute('tabindex')).toBe('-1')
    expect(next.getAttribute('aria-label')).toBe('Title p-bbbbbbbb')
  })

  it.each(['accept', 'reject'])('a repeating key does not press %s', async (action) => {
    listed.pending = three()
    await open()
    ;(rowOf('p-bbbbbbbb').find(`[data-act="${action}"]`).element as HTMLElement).focus()
    for (const repeat of [false, true]) {
      const event = new KeyboardEvent('keydown', { key: 'Enter', repeat, cancelable: true })
      document.activeElement!.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(repeat)
    }
  })

  it('nor Retire', async () => {
    listed.accepted = [accepted('retry-once')]
    await open()
    const event = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, cancelable: true })
    rowOf('global/rules/retry-once').find('[data-act="retire"]').element.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it('leaves the focus to the pane after the last one that waits', async () => {
    listed = { pending: [pending('p-aaaaaaaa')], accepted: [accepted('retry-once')] }
    await open()
    await act('p-aaaaaaaa', 'accept')
    expect(wrapper!.emitted('spent')).toBeTruthy()
    // Never on a button of what was already shared.
    expect((document.activeElement as HTMLElement).tagName).not.toBe('BUTTON')
  })
})

describe('what an answer says in its row', () => {
  it.each(['en', 'pt-BR'] as const)(
    'an end date refuses Accept in words of its own, with the way out (%s)',
    async (locale) => {
      i18n.global.locale.value = locale
      listed.pending = [pending('p-aaaaaaaa')]
      api.memoryGlobalAccept = vi.fn(async () => ({
        ok: false,
        error: 'PROMOTE_NOT_PROMOTABLE',
        detail: 'refused'
      }))
      await open()
      await act('p-aaaaaaaa', 'accept')

      const said = rowOf('p-aaaaaaaa').find('[role="alert"]').text()
      expect(said).toContain(
        locale === 'en' ? 'Take the date off and accept again' : 'Tire a data e aceite de novo'
      )
      expect(said).toContain(locale === 'en' ? 'keep the rule in this project' : 'neste projeto')
      expect(said).not.toContain(i18n.global.t('memoryPane.global.refused.FAILED'))
      expect(rowOf('p-aaaaaaaa').exists()).toBe(true)
    }
  )

  const refused = async (): Promise<unknown> => ({
    ok: false,
    error: 'PROMOTE_PRIVACY',
    detail: 'refused',
    kinds: ['tracker-key'],
    where: ['file name', 'text']
  })

  it.each(['en', 'pt-BR'] as const)(
    'a refusal is in the refused row, and says where (%s)',
    async (locale) => {
      i18n.global.locale.value = locale
      const where = ['file name', 'text']
        .map((field) => i18n.global.t(`memoryPane.global.privacyField.${field}`))
        .join(', ')
      listed.pending = [pending('p-aaaaaaaa'), pending('p-bbbbbbbb')]
      api.memoryGlobalAccept = vi.fn(refused)
      await open()
      await act('p-bbbbbbbb', 'accept')

      const alert = rowOf('p-bbbbbbbb').find('[role="alert"]')
      expect(alert.text()).toContain(where)
      const button = rowOf('p-bbbbbbbb').find('[data-act="accept"]').element
      expect(button.compareDocumentPosition(alert.element)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
      expect(wrapper!.findAll('[role="alert"]')).toHaveLength(1)
      expect(wrapper!.find('[role="status"]').exists()).toBe(false)
    }
  )

  it('reads the buttons as busy without taking them away', async () => {
    listed.pending = [pending('p-aaaaaaaa')]
    let done = (): void => {}
    api.memoryGlobalAccept = vi.fn(
      () => new Promise((resolve) => (done = () => resolve({ ok: false, error: 'FAILED' })))
    )
    await open()
    const button = rowOf('p-aaaaaaaa').find('[data-act="accept"]')
    await button.trigger('click')
    expect(button.attributes('aria-disabled')).toBe('true')
    expect(button.attributes('disabled')).toBeUndefined()
    await button.trigger('click')
    expect(api.memoryGlobalAccept).toHaveBeenCalledTimes(1)
    done()
    await flushPromises()
    expect(button.attributes('aria-disabled')).toBeUndefined()
  })

  it('says when the proposal could not be cleared', async () => {
    listed.pending = [pending('p-aaaaaaaa')]
    api.memoryGlobalAccept = vi.fn(async () => ({
      ok: true,
      data: { page: 'global/rules/retry-once', uncleared: true }
    }))
    await open()
    await act('p-aaaaaaaa', 'accept')
    expect(wrapper!.text()).toContain(i18n.global.t('memoryPane.global.uncleared'))
    expect(toasts()).toHaveLength(1)
  })

  it('warns that a proposal quotes a tool', async () => {
    listed.pending = [pending('p-aaaaaaaa', { tainted: true }), pending('p-bbbbbbbb')]
    await open()
    const warning = i18n.global.t('memoryPane.proposed.reason.tainted')
    expect(rowOf('p-aaaaaaaa').text()).toContain(warning)
    expect(rowOf('p-bbbbbbbb').text()).not.toContain(warning)
  })
})
