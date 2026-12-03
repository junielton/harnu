// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import ReviewPane from '../src/renderer/src/components/ReviewPane.vue'
import { useReviewStore } from '../src/renderer/src/stores/review'
import { useReviewSelectionStore } from '../src/renderer/src/stores/review-selection'
import { useViewMemoryStore } from '../src/renderer/src/stores/view-memory'
import { MOVED_SHA, selectionSnapshot, stubReviewApi } from './helpers/review-selection-fixture'
import { stubTakeoverShellTargets } from './helpers/takeover-shell-stub'

/**
 * Tabs shell S-8, AC-30 ("a view comes back as it was"): a trip to another folder unmounts Review while its tab stays,
 * and another folder's Review uses the same stores. Coming back on the same diff must show the same selected lines, the
 * same folded files and the same scroll. On a diff that moved, nothing of the old one is put on a wrong line.
 */

const A = '/repos/harnu'
const B = '/repos/portal'

let next = selectionSnapshot()

beforeEach(() => {
  setActivePinia(createPinia())
  stubReviewApi()
  ;(window as unknown as { api: Record<string, unknown> }).api.reviewLoad = async () => next
  next = selectionSnapshot()
  stubTakeoverShellTargets()
})

afterEach(() => {
  document.body.innerHTML = ''
})

async function pane(host: string): Promise<VueWrapper> {
  const w = mount(ReviewPane, {
    props: { folderPath: A, hostFolder: host, cardSlug: null, prNumber: null },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  await flushPromises()
  await nextTick()
  return w
}

const scroller = (w: VueWrapper) => w.find<HTMLElement>('.overflow-y-auto').element

/** The operator's own state: one line selected, one file folded, the diff scrolled. */
async function setState(w: VueWrapper): Promise<void> {
  const review = useReviewStore()
  review.expanded = Object.fromEntries(review.snapshot!.files.map((f) => [f.path, true]))
  await nextTick()
  const row = w.findAll('article')[0]!.findAll('[data-diff-select]')[2]!
  await row.trigger('mousedown', { button: 0 })
  window.dispatchEvent(new MouseEvent('mouseup'))
  await nextTick()
  review.toggleFile('src/new-name.ts')
  const el = scroller(w)
  el.scrollTop = 120
  el.dispatchEvent(new Event('scroll'))
  await nextTick()
}

describe('Review comes back as it was (AC-30)', () => {
  it('keeps its selected lines, folded files and scroll through a trip to another folder', async () => {
    const review = useReviewStore()
    const selection = useReviewSelectionStore()
    const a = await pane(A)
    await setState(a)
    const sel = selection.live
    expect(sel).toMatchObject({ path: 'src/main/speech.ts', rowFrom: 2 })
    const expanded = { ...review.expanded }
    expect(expanded['src/new-name.ts']).toBe(false)
    a.unmount()

    // Another folder's Review starts from its own seed, with nothing selected.
    const b = await pane(B)
    expect(selection.live).toBeNull()
    expect(scroller(b).scrollTop).toBe(0)
    b.unmount()

    const again = await pane(A)
    expect(review.expanded).toEqual(expanded)
    expect(selection.live).toMatchObject({ path: 'src/main/speech.ts', rowFrom: 2, rowTo: 2 })
    expect(scroller(again).scrollTop).toBe(120)
    again.unmount()
  })

  it('on a diff that moved meanwhile, nothing of the old one comes back', async () => {
    const selection = useReviewSelectionStore()
    const a = await pane(A)
    await setState(a)
    a.unmount()

    next = selectionSnapshot({
      head: { ...(selectionSnapshot() as { head: object }).head, sha: MOVED_SHA }
    })
    const again = await pane(A)
    expect(selection.live).toBeNull()
    expect(useReviewStore().expanded['src/new-name.ts']).not.toBe(false)
    expect(scroller(again).scrollTop).toBe(0)
    again.unmount()
  })

  it('forgets it all when the tab closes', async () => {
    const selection = useReviewSelectionStore()
    const a = await pane(A)
    await setState(a)
    a.unmount()
    useViewMemoryStore().forget(A, 'review')

    const again = await pane(A)
    expect(selection.live).toBeNull()
    expect(scroller(again).scrollTop).toBe(0)
    again.unmount()
  })
})
