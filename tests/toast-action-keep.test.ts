// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { i18n } from '../src/renderer/src/i18n'
import ToastStack from '../src/renderer/src/components/ToastStack.vue'
import { KEEP_TOAST, useUiStore } from '../src/renderer/src/stores/ui'

/**
 * A handler keeps its toast only by returning `KEEP_TOAST`. Anything else dismisses, `false`
 * included: "Go to session" returns `false` when the session is gone.
 */
describe('what an action handler returns', () => {
  beforeEach(() => setActivePinia(createPinia()))
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it.each([
    ['nothing', () => {}, 0],
    ['false', () => false, 0],
    ['a promise of false', async () => false, 0],
    ['KEEP_TOAST', () => KEEP_TOAST, 1],
    ['a promise of KEEP_TOAST', async () => KEEP_TOAST, 1]
  ])('%s', async (_what, handler, left) => {
    const ui = useUiStore()
    const w = mount(ToastStack, { attachTo: document.body, global: { plugins: [i18n] } })
    ui.pushToast({ kind: 'info', title: 't', timeoutMs: 0, action: { label: 'Go', handler } })
    await nextTick()
    await w.get('button').trigger('click')
    await flushPromises()
    expect(ui.toasts).toHaveLength(left)
    w.unmount()
  })
})
