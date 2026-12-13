// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { i18n } from '../src/renderer/src/i18n'
import CardMoveArt from '../src/renderer/src/components/CardMoveArt.vue'

/**
 * T874: the card-move toast's mini-board. Two tall wordless columns, theme colours only,
 * and under reduced motion the end frame with no animation at all (AC-3, AC-4, AC-7).
 */
function setReducedMotion(on: boolean): void {
  window.matchMedia = vi
    .fn()
    .mockReturnValue({ matches: on }) as unknown as typeof window.matchMedia
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('CardMoveArt', () => {
  it('is one role="img" with a name, two wordless columns and no text (delta 2)', () => {
    setReducedMotion(true)
    const w = mount(CardMoveArt, { global: { plugins: [i18n] } })
    const svg = w.get('svg')
    expect(svg.attributes('role')).toBe('img')
    expect(svg.attributes('aria-label')).toBeTruthy()
    expect(w.findAll('rect.fill-bg')).toHaveLength(2)
    expect(w.findAll('text')).toHaveLength(0)
  })

  it('has tall columns: a fixed 300 x 100 viewBox, 3 ghost cards per column (delta 2)', () => {
    setReducedMotion(true)
    const w = mount(CardMoveArt, { global: { plugins: [i18n] } })
    // A fixed viewBox fixes the art's height from the first frame: the stack never shifts.
    expect(w.get('svg').attributes('viewBox')).toBe('0 0 300 100')
    expect(w.findAll('rect.fill-surface-2')).toHaveLength(6)
  })

  it('colours only through theme utilities: no raw colour in fill or stroke attributes', () => {
    setReducedMotion(true)
    const html = mount(CardMoveArt, { global: { plugins: [i18n] } }).html()
    expect(html).not.toMatch(/(fill|stroke)="(#|rgb|hsl)/)
    expect(html).not.toMatch(/#[0-9a-f]{3,8}\b/i)
  })

  it('under reduced motion sits on its end frame and never animates', () => {
    setReducedMotion(true)
    const animate = vi.fn()
    ;(SVGElement.prototype as unknown as { animate: unknown }).animate = animate
    const w = mount(CardMoveArt, { global: { plugins: [i18n] } })
    expect(animate).not.toHaveBeenCalled()
    const mover = w.findAll('g').at(-1)!
    // Left column to right column (delta 2: two columns, 156 viewBox units apart).
    expect((mover.element as SVGGElement).style.transform).toBe('translate(156px, 0)')
  })

  it('with motion, waits for the toast entrance plus 300 ms, then moves for 1400 ms', () => {
    setReducedMotion(false)
    document.documentElement.style.setProperty('--dur-enter', '400ms')
    const animate = vi.fn().mockReturnValue({ cancel: vi.fn() })
    ;(SVGElement.prototype as unknown as { animate: unknown }).animate = animate
    mount(CardMoveArt, { global: { plugins: [i18n] } })
    const [, moveOpts] = animate.mock.calls[0]
    expect(moveOpts).toMatchObject({ delay: 700, duration: 1400 })
    const [, breatheOpts] = animate.mock.calls[1]
    expect(breatheOpts.delay).toBe(700 + 1400)
  })

  it('mirrors the board for a backward move', () => {
    setReducedMotion(true)
    const w = mount(CardMoveArt, { props: { backward: true }, global: { plugins: [i18n] } })
    expect(w.get('svg > g').attributes('transform')).toBe('matrix(-1 0 0 1 300 0)')
  })
})
