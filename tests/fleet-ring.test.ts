// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import FleetRing from '../src/renderer/src/components/FleetRing.vue'

describe('FleetRing', () => {
  it.each([
    ['working', true, true],
    ['needs-input', false, true],
    ['stuck', true, true],
    ['errored', false, true],
    ['done', false, true],
    ['idle', false, false]
  ] as const)('draws the layers for %s', (state, arc, dot) => {
    const wrapper = mount(FleetRing, { props: { state } })
    const ring = wrapper.get(`.fleet-ring--${state}`)
    expect(ring.get('.fleet-ring-track').exists()).toBe(true)
    expect(ring.find('.fleet-ring-arc').exists()).toBe(arc)
    expect(ring.find('.fleet-ring-dot').exists()).toBe(dot)
    expect(ring.attributes('aria-hidden')).toBe('true')
    wrapper.unmount()
  })

  it('exposes a labelled ring as an image', () => {
    const wrapper = mount(FleetRing, { props: { state: 'working', label: 'Active' } })
    const ring = wrapper.get('[role="img"]')
    expect(ring.attributes('aria-label')).toBe('Active')
    expect(ring.attributes('aria-hidden')).toBeUndefined()
    wrapper.unmount()
  })
})
