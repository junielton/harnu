// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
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

  // The component sets the geometry inline, which overrides the CSS fallbacks that
  // fleet-ring-styles.test.ts checks. This keeps the two copies equal.
  it('sets the same geometry as the fallbacks in main.css', () => {
    const css = readFileSync(resolve(__dirname, '../src/renderer/src/styles/main.css'), 'utf8')
    const wrapper = mount(FleetRing, { props: { state: 'working' } })
    const style = wrapper.get('.fleet-ring').attributes('style')
    for (const name of ['--ring-size', '--ring-dot', '--ring-stroke']) {
      const fallback = new RegExp(`var\\(${name}, (\\d+px)\\)`).exec(css)?.[1]
      expect(fallback).toBeDefined()
      expect(style).toContain(`${name}: ${fallback};`)
    }
    wrapper.unmount()
  })
})
