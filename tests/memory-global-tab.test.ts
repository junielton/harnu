// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import MemoryPane from '../src/renderer/src/components/MemoryPane.vue'
import MemoryGlobalLane from '../src/renderer/src/components/MemoryGlobalLane.vue'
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

async function open(): Promise<VueWrapper> {
  wrapper = mount(MemoryGlobalLane, {
    props: { worktreePath: WT },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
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
  it('sits before Proposed and shows in a project with no memory of its own', async () => {
    wrapper = mount(MemoryPane, {
      props: { pane: { id: 'h1', type: 'memory', folder: WT }, worktreePath: WT } as never,
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    await flushPromises()
    const names = wrapper.findAll('[role="tab"]').map((t) => t.text())
    expect(names).toEqual(['hot', 'decisions', 'timeline', 'graph', 'global'])

    await wrapper.findAll('[role="tab"]')[4].trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain(i18n.global.t('memoryPane.global.empty'))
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

    expect(api.memoryGlobalAccept).toHaveBeenCalledWith('p-aaaaaaaa')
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

      const said = wrapper!.find('[role="status"]').text()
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
    expect(wrapper!.text()).toContain(i18n.global.t('memoryPane.global.empty'))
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
