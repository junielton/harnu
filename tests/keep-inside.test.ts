import { describe, it, expect } from 'vitest'
import { shiftInside } from '../src/renderer/src/lib/keep-inside'

/** Tabs shell S-8: a popover of a view moves just enough to sit inside its tab, never further. */
describe('shiftInside', () => {
  const tab = { left: 100, right: 380 }

  it('leaves a popover that fits where it is', () => {
    expect(shiftInside({ left: 120, right: 300 }, tab)).toBe(0)
  })

  it('moves a popover that reaches past the right edge to the left', () => {
    expect(shiftInside({ left: 200, right: 450 }, tab)).toBe(-78)
  })

  it('moves a popover that reaches past the left edge to the right', () => {
    expect(shiftInside({ left: -82, right: 206 }, tab)).toBe(190)
  })

  it('puts the left edge in view when the popover is wider than the tab', () => {
    expect(shiftInside({ left: 50, right: 450 }, tab)).toBe(58)
  })
})
