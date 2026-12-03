// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import RoadmapBoard from '../src/renderer/src/components/RoadmapBoard.vue'
import { stubTakeoverShellTargets } from './helpers/takeover-shell-stub'

/**
 * Tabs shell S-8, AC-30 ("a view comes back as it was"): one folder's tabs are mounted at a time, so a trip to another
 * folder unmounts the board while its tab stays. Coming back must show the same filter text, kind chips, group,
 * worktree scope and scroll (both axes), and the text of a half-written New card. Closing the tab forgets them.
 */

const A = '/work/acme'
const B = '/work/portal'

function card(slug: string, column: string, kind = 'bug') {
  return {
    id: slug.toUpperCase(),
    slug,
    title: `Card ${slug}`,
    status: column,
    rawStatus: column,
    column,
    blocked: false,
    evidence: [],
    deps: [],
    kind,
    complexity: 'standard',
    priority: 'high',
    provenance: { author: 'human', at: '2026-08-25T00:00:00Z' },
    body: 'Body.',
    malformed: false
  }
}

const CARDS = [
  card('rate-limit', 'backlog'),
  card('rate-cache', 'backlog', 'feature'),
  card('login', 'ready', 'chore')
]

let pinia: Pinia

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  const api: Record<string, unknown> = {
    roadmapLoad: vi.fn(async (path: string) => ({
      repoKey: path === A ? 'acme' : 'portal',
      cards: CARDS
    })),
    worktreeBranches: vi.fn(async () => []),
    roadmapCardTemplates: vi.fn(async () => ({ bug: 'BUG TEMPLATE', feature: 'FEATURE TEMPLATE' }))
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (t, k: string) =>
      k in t ? t[k] : k.startsWith('on') ? () => () => {} : (t[k] = vi.fn(async () => null))
  })
  localStorage.clear()
  stubTakeoverShellTargets()
})

afterEach(() => {
  document.body.innerHTML = ''
})

async function board(folder: string): Promise<VueWrapper> {
  const w = mount(RoadmapBoard, {
    props: { folderPath: folder, hostFolder: folder, repoLabel: folder.split('/').pop() },
    global: { plugins: [pinia, i18n] },
    attachTo: document.body
  })
  await flushPromises()
  return w
}

/** The filter bar's "+ New card" button. */
const newCard = (w: VueWrapper) => w.findAll('button').find((b) => b.text().includes('New card'))!
const search = (w: VueWrapper) => w.find<HTMLInputElement>('input[type="text"], input:not([type])')
/** The board's horizontal scroller and its column scrollers. */
const scroller = (w: VueWrapper) => w.find<HTMLElement>('.overflow-x-auto').element
const columns = (w: VueWrapper) =>
  w.findAll<HTMLElement>('.overflow-x-auto .overflow-y-auto').map((c) => c.element)

/** Scroll `el` as a browser does: the position moves, then a `scroll` event fires. */
function scrollTo(el: HTMLElement, axis: 'scrollLeft' | 'scrollTop', to: number): void {
  el[axis] = to
  el.dispatchEvent(new Event('scroll'))
}

describe('the board comes back as it was (AC-30)', () => {
  it('keeps its filter text and scroll through a trip to another folder', async () => {
    const a = await board(A)
    await search(a).setValue('rate')
    expect(a.text()).toContain('Card rate-limit')
    expect(a.text()).not.toContain('Card login')
    scrollTo(scroller(a), 'scrollLeft', 140)
    scrollTo(columns(a)[0]!, 'scrollTop', 60)
    a.unmount()

    // Another folder's board starts clean: nothing of acme's shows there.
    const b = await board(B)
    expect(search(b).element.value).toBe('')
    expect(b.text()).toContain('Card login')
    expect(scroller(b).scrollLeft).toBe(0)
    b.unmount()

    // Back in acme: the same filter and the same place.
    const again = await board(A)
    expect(search(again).element.value).toBe('rate')
    expect(again.text()).not.toContain('Card login')
    await flushPromises()
    expect(scroller(again).scrollLeft).toBe(140)
    expect(columns(again)[0]!.scrollTop).toBe(60)
    again.unmount()
  })

  it('forgets it all when the tab closes', async () => {
    const { useViewMemoryStore } = await import('../src/renderer/src/stores/view-memory')
    const a = await board(A)
    await search(a).setValue('rate')
    scrollTo(scroller(a), 'scrollLeft', 140)
    a.unmount()
    useViewMemoryStore().forget(A, 'roadmap')

    const again = await board(A)
    expect(search(again).element.value).toBe('')
    expect(scroller(again).scrollLeft).toBe(0)
    again.unmount()
  })

  it('keeps the text of a half-written New card; a cancel clears it', async () => {
    const a = await board(A)
    await newCard(a).trigger('click')
    await flushPromises()
    const title = () => document.querySelector<HTMLInputElement>('[role="dialog"] input')!
    title().value = 'Retry the upload'
    title().dispatchEvent(new Event('input'))
    const body = () => document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!
    body().value = 'Steps: upload twice.'
    body().dispatchEvent(new Event('input'))
    await flushPromises()
    // A folder switch: the board, and its dialog, go away.
    a.unmount()
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    const again = await board(A)
    await newCard(again).trigger('click')
    await flushPromises()
    expect(title().value).toBe('Retry the upload')
    expect(body().value).toBe('Steps: upload twice.')

    // A cancel (with the discard the dirty dialog asks for) clears the text.
    const { useUiStore } = await import('../src/renderer/src/stores/ui')
    document
      .querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    const toast = useUiStore().toasts.at(-1)
    toast?.action?.handler()
    await flushPromises()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await newCard(again).trigger('click')
    await flushPromises()
    expect(title().value).toBe('')
    expect(body().value).toBe('BUG TEMPLATE')
    again.unmount()
  })
})
