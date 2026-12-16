import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const css = readFileSync('src/renderer/src/styles/main.css', 'utf8')

/** The declaration block for a selector, up to its closing brace. */
function block(selector: string): string {
  const i = css.indexOf(selector)
  expect(i, `selector not found: ${selector}`).toBeGreaterThan(-1)
  return css.slice(i, css.indexOf('}', i))
}

/**
 * The Fleet state ring (design.md §7). This replaced the card border ring —
 * a masked `.anim-ring::before` plus an `<svg><rect>` animating
 * `stroke-dashoffset` — with a badge built from a rotated border, which
 * is what lets the minimized rail render the whole fleet in 44px.
 *
 * These tests carry forward the INTENT of the retired
 * `.ring-stuck`/`ring-travel` assertions (BUG-51), re-expressed against the
 * new anatomy rather than dropped with the mechanism they guarded.
 */
describe('fleet state ring styles', () => {
  it('stuck is STILL and BROKEN — the contrast against errored (BUG-51)', () => {
    // Still: it was running and it stopped. Motion here would say "running".
    expect(block('.fleet-ring--stuck .fleet-ring-arc')).not.toMatch(/animation:/)
    expect(block('.fleet-ring--stuck .fleet-ring-track')).not.toMatch(/animation:/)

    // Broken: the two arcs themselves are pinned by fleet-ring.test.ts; here, that they are red.
    expect(block('.fleet-ring--stuck .fleet-ring-arc')).toMatch(/stroke:\s*var\(--color-red\)/)

    // errored is the unbroken one, and equally still.
    expect(block('.fleet-ring--errored .fleet-ring-track')).not.toMatch(/animation:/)
  })

  it('errored and done are still; only working and needs-input move', () => {
    for (const sel of ['.fleet-ring--errored', '.fleet-ring--done']) {
      expect(css.slice(css.indexOf(sel), css.indexOf(sel) + 400)).not.toMatch(/animation:/)
    }
    expect(block('.fleet-ring--working .fleet-ring-arc')).toMatch(/animation:\s*spin/)
    expect(block('.fleet-ring--needs-input .fleet-ring-track')).toMatch(/animation:\s*ring-breathe/)
  })

  it('working reuses the shared `spin` keyframe — no bespoke duplicate', () => {
    expect(css).toMatch(/@keyframes spin\b/)
    expect(css).not.toMatch(/@keyframes ring-spin\b/)
  })

  it('keeps `ring-breathe`, which the drop-target affordance also consumes', () => {
    expect(css).toMatch(/@keyframes ring-breathe\b/)
    expect(block('.anim-drop-pulse')).toMatch(/ring-breathe/)
  })

  it('the retired card border-ring mechanism is fully gone', () => {
    for (const dead of ['.anim-ring', '.ring-svg', '.ring-path', '@keyframes ring-travel']) {
      // Prose in comments may still explain what was replaced; only real
      // rule/at-rule declarations must be absent.
      const asDeclaration = new RegExp(
        `^\\s*\\${dead.startsWith('@') ? '' : ''}${dead.replace(/[.@]/g, '\\$&')}[\\s,{]`,
        'm'
      )
      expect(css, `${dead} still declared`).not.toMatch(asDeclaration)
    }
  })

  it('no layer gets a compositor layer of its own — that is what pulled the arc off the dot', () => {
    const rules = [...css.matchAll(/^\.fleet-ring[^{]*\{[^}]*\}/gm)].map((m) => m[0])
    expect(rules.length).toBeGreaterThan(10)
    expect(rules.join('\n')).not.toMatch(/will-change|translateZ|translate3d/)
  })

  it('the orbit turns about the viewBox centre', () => {
    expect(block('.fleet-ring--working .fleet-ring-arc')).toMatch(/transform-origin:\s*center/)
  })

  it('reduced motion still stops the orbit and the breathe', () => {
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce) {\n  *,'))
    expect(reduced).toMatch(/animation-duration:\s*0\.01ms !important/)
    expect(reduced).toMatch(/animation-iteration-count:\s*1 !important/)
  })
})
