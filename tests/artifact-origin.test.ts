/**
 * Artifacts S-2 ("Show the owner"): the rules behind the owner icon, the terminal seal and the owner's mark on
 * a session tab (docs/specs/2026-12-30-artifacts/spec.md).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* ---- AC-66: the colours against what they sit on, measured from the tokens themselves ------------- */

const THEMES_CSS = readFileSync(join(__dirname, '../src/renderer/src/styles/themes.css'), 'utf8')
const code = THEMES_CSS.replace(/\/\*[\s\S]*?\*\//g, '')

/** The declarations of every block opened by `selector {`, later ones winning. */
function declarations(selector: string): Record<string, string> {
  const out: Record<string, string> = {}
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const [, body] of code.matchAll(new RegExp(`^${escaped}\\s*\\{([^}]*)\\}`, 'gm'))) {
    for (const [, name, value] of body!.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
      out[name!] = value!.replace(/\s+/g, ' ').trim()
    }
  }
  return out
}

const base = { ...declarations('@theme'), ...declarations(':root') }
/** The base theme (`default`, no override block) and the twelve that override it. */
const THEMES = [
  'default',
  ...[...code.matchAll(/^:root\[data-theme='([^']+)'\]\s*\{/gm)].map((m) => m[1]!)
]

type Rgb = [number, number, number]
type Colour = { rgb: Rgb; alpha: number }

const linear = (channel: number): number => {
  const c = channel / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}
const gamma = (v: number): number => {
  const c = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055
  return Math.min(255, Math.max(0, c * 255))
}

function toOklab([R, G, B]: Rgb): Rgb {
  const [r, g, b] = [linear(R), linear(G), linear(B)]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ]
}

function fromOklab([L, A, B]: Rgb): Rgb {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3
  return [
    gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    gamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  ]
}

/** What a theme resolves a token to: hex, `rgba()`, one `var()`, or `color-mix(in oklab, var(a), var(b) N%)`. */
function colour(theme: string, value: string): Colour {
  const token = (name: string): Colour => {
    const own = theme === 'default' ? {} : declarations(`:root[data-theme='${theme}']`)
    const found = own[name] ?? base[name]
    if (found === undefined) throw new Error(`${theme}: no ${name}`)
    return colour(theme, found)
  }
  const ref = value.match(/^var\((--[\w-]+)\)$/)?.[1]
  if (ref) return token(ref)
  const hex = value.match(/^#([0-9a-f]{6})$/i)?.[1]
  if (hex) {
    return { rgb: [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb, alpha: 1 }
  }
  const rgba = value.match(/^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/)
  if (rgba) return { rgb: [+rgba[1]!, +rgba[2]!, +rgba[3]!], alpha: +rgba[4]! }
  const mix = value.match(
    /^color-mix\( ?in oklab, var\((--[\w-]+)\), var\((--[\w-]+)\) (\d+)% ?\)$/
  )
  if (mix) {
    const a = toOklab(token(mix[1]!).rgb)
    const b = toOklab(token(mix[2]!).rgb)
    const n = +mix[3]! / 100
    return { rgb: fromOklab(a.map((v, i) => v * (1 - n) + b[i]! * n) as Rgb), alpha: 1 }
  }
  throw new Error(`${theme}: cannot read the colour "${value}"`)
}

const solid = (theme: string, token: string): Rgb => colour(theme, `var(${token})`).rgb

const over = (top: Colour, under: Rgb): Rgb =>
  top.rgb.map((v, i) => v * top.alpha + under[i]! * (1 - top.alpha)) as Rgb

function contrast(a: Rgb, b: Rgb): number {
  const lum = ([r, g, bl]: Rgb): number =>
    0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(bl)
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

/** Everything a mark is drawn over: the pane bar, a tab (shown, hidden, unseen) and the seal, at rest and hovered. */
function grounds(theme: string): Record<string, Rgb> {
  return {
    'pane bar': solid(theme, '--color-surface'),
    'shown tab': solid(theme, '--color-bg'),
    'hidden tab': solid(theme, '--color-sidebar'),
    'unseen tab': over(colour(theme, 'var(--color-accent-soft)'), solid(theme, '--color-sidebar')),
    'seal, and a hovered row': solid(theme, '--color-surface-2')
  }
}

const worst = (theme: string, mark: Rgb): number =>
  Math.min(...Object.values(grounds(theme)).map((g) => contrast(mark, g)))

describe('contrast in every theme', () => {
  it('measures the thirteen themes of the app', () => {
    expect(THEMES).toHaveLength(13)
  })

  it.each(THEMES)('%s: "its session" reaches 3:1 on the bar, the tab and the seal', (theme) => {
    for (const [name, ground] of Object.entries(grounds(theme))) {
      expect(contrast(solid(theme, '--color-artifact-own'), ground), name).toBeGreaterThanOrEqual(3)
    }
  })

  it.each(THEMES)('%s: "another session" reaches 3:1, and so does the glyph inside it', (theme) => {
    const warning = solid(theme, '--color-warning')
    for (const [name, ground] of Object.entries(grounds(theme))) {
      expect(contrast(warning, ground), name).toBeGreaterThanOrEqual(3)
    }
    expect(contrast(solid(theme, '--color-bg'), warning)).toBeGreaterThanOrEqual(3)
  })

  it.each(THEMES)('%s: the unknown mark reaches 3:1 on the pane bar', (theme) => {
    const mark = solid(theme, '--color-artifact-unknown')
    expect(contrast(mark, solid(theme, '--color-surface'))).toBeGreaterThanOrEqual(3)
  })

  // Spec "Darker mix": the accent itself wherever it passes, else the smallest step of 5 that does.
  it.each(THEMES)('%s: mixes the accent darker only where it must, and no more', (theme) => {
    const own = theme === 'default' ? {} : declarations(`:root[data-theme='${theme}']`)
    const value = own['--color-artifact-own'] ?? base['--color-artifact-own']
    const accent = solid(theme, '--color-accent')
    if (worst(theme, accent) >= 3) {
      expect(value).toBe('var(--color-accent)')
      return
    }
    const n = Number(value!.match(/var\(--color-text\) (\d+)%/)?.[1])
    expect(n % 5).toBe(0)
    const less =
      n === 5
        ? accent
        : colour(theme, `color-mix(in oklab, var(--color-accent), var(--color-text) ${n - 5}%)`).rgb
    expect(worst(theme, less)).toBeLessThan(3)
  })
})
