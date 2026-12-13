// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '../src/renderer/src/i18n'
import ToastStack from '../src/renderer/src/components/ToastStack.vue'
import { useUiStore } from '../src/renderer/src/stores/ui'

/**
 * T902: a dismissed toast stays in the DOM while it fades. It must not be clickable or read out in
 * that window, or a "dismiss what is left" loop finds a button that is about to vanish.
 */
describe('a leaving toast', () => {
  beforeEach(() => setActivePinia(createPinia()))
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('is inert and hidden from assistive tech from the moment it is dismissed', async () => {
    const ui = useUiStore()
    const w = mount(ToastStack, {
      attachTo: document.body,
      global: { plugins: [i18n], stubs: { TransitionGroup: false } }
    })
    const id = ui.pushToast({ kind: 'info', title: 'Going', timeoutMs: 0, persist: false })
    await nextTick()
    const toast = w.get('[role="status"]').element as HTMLElement
    expect(toast.getAttribute('aria-hidden')).toBeNull()
    ui.dismissToast(id)
    await nextTick()
    expect(toast.isConnected).toBe(true)
    expect(toast.getAttribute('aria-hidden')).toBe('true')
    expect(toast.inert).toBe(true)
    w.unmount()
  })
})
