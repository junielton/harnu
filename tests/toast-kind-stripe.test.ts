// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { i18n } from '../src/renderer/src/i18n'
import Toast from '../src/renderer/src/components/Toast.vue'
import type { ToastKind } from '../src/renderer/src/stores/ui'

/**
 * T902: the 2px kind stripe is set with a LEFT-side colour utility. An all-sides `border-*`
 * colour loses to `border-border-2` in the cascade and paints the stripe grey.
 */
describe('toast kind stripe', () => {
  it.each([
    ['info', 'border-l-accent'],
    ['success', 'border-l-green'],
    ['warning', 'border-l-warning'],
    ['danger', 'border-l-red']
  ] as [ToastKind, string][])('%s uses %s', (kind, stripe) => {
    const w = mount(Toast, {
      props: { toast: { id: '1', kind, title: 't' } },
      global: { plugins: [i18n] }
    })
    const classes = w.classes()
    expect(classes).toContain(stripe)
    expect(classes).toContain('border-l-2')
    expect(classes).not.toContain(stripe.replace('border-l-', 'border-'))
  })
})
