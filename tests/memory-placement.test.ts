// @vitest-environment jsdom
/**
 * Memory first use (spec docs/specs/2026-12-29-memory-first-use/spec.md), where the safe store's
 * pieces sit: AC-18 and AC-19, the checks line. The pane is mounted against a fake main.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import en from '../src/renderer/src/i18n/en.json'
import MemoryPane from '../src/renderer/src/components/MemoryPane.vue'
import { useUiStore } from '@renderer/stores/ui'
import { useMemoryStore } from '@renderer/stores/memory'

const REPO = '/home/user/example-web'

const entry = (id: string, title: string): object => ({
  id,
  page: 'decisions',
  title,
  file: `${REPO}/.harnu/memory/decisions.md`
})
const ROWS = [
  {
    flag: { entryId: 'e-bbbbbbbb', kind: 'clash', detail: 'd', other: 'e-cccccccc' },
    entryIds: ['e-bbbbbbbb', 'e-cccccccc'],
    entries: [
      entry('e-bbbbbbbb', 'Dates are stored in local time'),
      entry('e-cccccccc', 'Dates are stored in UTC')
    ]
  },
  {
    flag: { entryId: 'e-aaaaaaaa', kind: 'code-gone', detail: 'src/old.ts was deleted' },
    entryIds: ['e-aaaaaaaa'],
    entries: [entry('e-aaaaaaaa', 'Search reads the old list')],
    path: 'src/old.ts'
  }
]

let api: Record<string, ReturnType<typeof vi.fn>>
let wrappers: VueWrapper[] = []

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  i18n.global.locale.value = 'en'
  api = {
    memoryRead: vi.fn(async () => ({
      ok: true,
      data: { exists: true, hot: '# Hot', decisions: '# Decisions', timeline: [], index: null }
    })),
    memoryChecks: vi.fn(async () => ({
      ok: true,
      data: { rows: structuredClone(ROWS), gitMissing: false }
    })),
    memoryProposals: vi.fn(async () => ({
      ok: true,
      data: {
        parked: [
          {
            id: 'p1',
            title: 'Local',
            body: 'Body',
            kind: 'rule',
            digest: 'sessions/2026-11-10-00000001',
            digestMissing: false,
            spans: [],
            duplicate: false,
            weak: false,
            replaces: null,
            replacedBy: null,
            reason: 'rule'
          }
        ],
        applied: []
      }
    })),
    memoryProposalsWaiting: vi.fn(async () => ({ ok: true, data: [] })),
    memoryGlobalList: vi.fn(async () => ({ ok: true, data: { pending: [], accepted: [] } })),
    memoryConsolidationView: vi.fn(async () => ({ ok: false, code: 'outside-roots' })),
    memoryImport: vi.fn(async () => ({ ok: true, checkout: REPO, state: { phase: 'idle' } })),
    onMemoryImportChanged: vi.fn(() => () => undefined),
    foldersLoad: vi.fn(async () => []),
    userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: [] }))
  }
  ;(window as unknown as { api: unknown }).api = api
})

afterEach(() => {
  wrappers.forEach((w) => w.unmount())
  wrappers = []
  document.body.innerHTML = ''
})

async function pane(): Promise<VueWrapper> {
  const wrapper = mount(MemoryPane, {
    props: { pane: { id: 'h1', type: 'memory', folder: REPO }, worktreePath: REPO } as never,
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}

const tabs = (w: VueWrapper): ReturnType<VueWrapper['findAll']> => w.findAll('[role="tab"]')

describe('the checks in the pane', () => {
  it('checks live in review', async () => {
    const w = await pane()
    await tabs(w)[1].trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="memory-checks-line"]').exists()).toBe(false)

    await tabs(w)[4].trigger('click')
    await flushPromises()
    const review = w.find('[data-testid="memory-body"]')
    const line = review.find('[data-testid="memory-checks-line"]')
    expect(line.exists()).toBe(true)
    // Between what waits and the two folded lists.
    const order = review
      .findAll(
        '[data-proposal], [data-testid="memory-checks-line"], [data-testid="memory-fold-applied"]'
      )
      .map((el) => el.attributes('data-testid') ?? el.attributes('data-proposal'))
    expect(order).toEqual(['p1', 'memory-checks-line', 'memory-fold-applied'])

    await line.find('[data-act="checks"]').trigger('click')
    expect(line.element.textContent!.trim().endsWith(en.memoryPane.checks.fixHint)).toBe(true)
    for (const button of line.findAll('[data-act="dismiss"]')) {
      expect(button.attributes('title')).toBe(en.memoryPane.checks.dismissHint)
    }
    expect(line.findAll('[data-act="dismiss"]')).toHaveLength(2)
  })

  it('flagged entries count on the tab and never notify', async () => {
    const memory = useMemoryStore()
    const toasts = useUiStore()
    const w = await pane()
    // One waits for a yes, three need a look.
    const count = tabs(w)[4].find('[data-testid="memory-review-count"]')
    expect(count.text()).toBe('4')
    await memory.loadWaiting()
    expect(memory.waiting).toEqual([])
    expect(toasts.toasts).toEqual([])
    expect(Object.keys(api).filter((k) => /notif|activity/i.test(k))).toEqual([])
  })
})
