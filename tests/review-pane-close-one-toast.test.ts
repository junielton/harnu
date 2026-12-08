// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '../src/renderer/src/i18n'
import ReviewPane from '../src/renderer/src/components/ReviewPane.vue'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useReviewStore } from '../src/renderer/src/stores/review'
import { useRoadmapStore } from '../src/renderer/src/stores/roadmap'
import { selectionSnapshot, stubReviewApi } from './helpers/review-selection-fixture'
import { stubTakeoverShellTargets } from './helpers/takeover-shell-stub'
import en from '../src/renderer/src/i18n/en.json'

/**
 * T874 delta 1 (F1): Close in the Review pane is one action, so it shows one toast. The pane's own
 * "T705 closed" says it; the card-move toast ("T705 moved to Done") must not stack on top of it.
 */
let wrapper: VueWrapper | null = null

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('Review pane Close', () => {
  it('shows only the close toast, not a second card-move toast', async () => {
    setActivePinia(createPinia())
    stubReviewApi()
    const api = (window as unknown as { api: Record<string, unknown> }).api
    const reviewCard = {
      id: 'T705',
      slug: 't705',
      title: 'Trim the sidebar header',
      status: 'review',
      column: 'review',
      evidence: ['PR #1']
    }
    api.roadmapLoad = async () => ({ repoKey: 'harnu', cards: [reviewCard] })
    api.roadmapCloseCard = async () => ({ ok: true, epic: false })
    stubTakeoverShellTargets()
    await useRoadmapStore().open('/repos/harnu')
    const ui = useUiStore()
    useReviewStore().snapshot = selectionSnapshot()
    ui.openReview('/repos/harnu', 't705')
    wrapper = mount(ReviewPane, {
      props: { folderPath: '/repos/harnu', cardSlug: 't705', prNumber: null },
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    await flushPromises()

    const close = wrapper.findAll('button').find((b) => b.text() === en.review.closeCard)
    expect(close).toBeTruthy()
    await close!.trigger('click')
    await flushPromises()

    expect(ui.toasts.map((t) => t.title)).toEqual(['T705 closed'])
  })
})
