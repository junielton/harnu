// @vitest-environment jsdom
/**
 * T897: the one component that draws a session's glyph. Expectations follow the "Session status"
 * table of design.md §6.
 */
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { i18n } from '@renderer/i18n'
import SessionStatusDot from '../src/renderer/src/components/SessionStatusDot.vue'
import type { RowGlyph } from '../src/renderer/src/components/session-dot'

const render = (glyph: RowGlyph, slotSize?: 6 | 12 | 13): ReturnType<typeof mount> =>
  mount(SessionStatusDot, { props: { glyph, slotSize }, global: { plugins: [i18n] } })

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

describe('SessionStatusDot', () => {
  it.each([
    ['cloud', 'svg.lucide-cloud'],
    ['parked', 'svg.lucide-moon'],
    ['working', '.anim-pulse-dot.bg-green'],
    ['needs-input', '.anim-attention-dot.bg-warning'],
    ['failed', '.bg-red'],
    ['stuck', '.border-red'],
    ['no-signal', 'svg.lucide-wifi-off[data-test="session-dot-no-signal"]'],
    ['unknown', '.border-dashed[data-test="session-dot-unknown"]'],
    ['completed', 'svg.lucide-check'],
    ['archived', '.border-text-4.opacity-55'],
    ['idle', '.bg-text-4']
  ] as const)('draws the %s glyph with an accessible name', (glyph, selector) => {
    const wrapper = render(glyph)
    expect(wrapper.get(selector).attributes('aria-label')).toBeTruthy()
    wrapper.unmount()
  })

  it.each([
    [undefined, 'size-3'],
    [13, 'size-[13px]'],
    [6, 'size-1.5']
  ] as const)('keeps a fixed slot for slot size %s', (slotSize, className) => {
    const wrapper = render('idle', slotSize)
    expect(wrapper.classes()).toContain(className)
    wrapper.unmount()
  })
})
