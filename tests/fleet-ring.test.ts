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

/**
 * BUG-344. Three stacked CSS boxes each snap to the pixel grid on their own, and the orbiting one gets its
 * own compositor layer, so at a fractional UI zoom (13.2px ring) the dot sat off the centre of the orbit.
 * One SVG is one coordinate system: whatever the zoom does, it does to track, arc and dot alike.
 */
describe('FleetRing drawing (one SVG)', () => {
  const STATES = ['working', 'needs-input', 'stuck', 'errored', 'done', 'idle'] as const

  it.each(STATES)('draws %s as one inline SVG with every layer centred in one viewBox', (state) => {
    const wrapper = mount(FleetRing, { props: { state } })
    const svgs = wrapper.element.querySelectorAll('svg')
    expect(svgs).toHaveLength(1)
    const svg = svgs[0]
    expect(svg.classList.contains('fleet-ring')).toBe(true)
    expect(svg.classList.contains(`fleet-ring--${state}`)).toBe(true)
    expect(svg.getAttribute('viewBox')).toBe('0 0 12 12')
    expect(svg.getAttribute('width')).toBe('12')
    expect(svg.getAttribute('height')).toBe('12')
    // Nothing is drawn outside the SVG: no HTML box is left to snap on its own.
    expect(wrapper.element.querySelectorAll('span')).toHaveLength(0)

    const circles = [...svg.querySelectorAll('circle')]
    for (const circle of circles) {
      expect([circle.getAttribute('cx'), circle.getAttribute('cy')]).toEqual(['6', '6'])
    }
    const track = svg.querySelector('circle.fleet-ring-track')
    expect([track?.getAttribute('r'), track?.getAttribute('stroke-width')]).toEqual(['5', '2'])
    wrapper.unmount()
  })

  it.each([
    ['working', 1],
    ['stuck', 2]
  ] as const)('rotates %s as a group of %i quarter arc(s) on the track radius', (state, count) => {
    const wrapper = mount(FleetRing, { props: { state } })
    const arc = wrapper.element.querySelector('svg > g.fleet-ring-arc')
    expect(arc?.getAttribute('stroke-width')).toBe('2')
    // 45 degrees either side of 9 o'clock (and of 3 o'clock for stuck): where a CSS side border ends.
    expect([...(arc?.querySelectorAll('path') ?? [])].map((p) => p.getAttribute('d'))).toEqual(
      [
        'M 2.4645 9.5355 A 5 5 0 0 1 2.4645 2.4645',
        'M 9.5355 2.4645 A 5 5 0 0 1 9.5355 9.5355'
      ].slice(0, count)
    )
    wrapper.unmount()
  })

  it('keeps the dot 4px, and outlines it for stuck', () => {
    const solid = mount(FleetRing, { props: { state: 'working' } })
    expect(solid.get('circle.fleet-ring-dot').attributes('r')).toBe('2')
    const hollow = mount(FleetRing, { props: { state: 'stuck' } })
    const dot = hollow.get('circle.fleet-ring-dot')
    // 1px outline whose outer edge is still the 4px circle.
    expect([dot.attributes('r'), dot.attributes('stroke-width')]).toEqual(['1.5', '1'])
    solid.unmount()
    hollow.unmount()
  })
})
