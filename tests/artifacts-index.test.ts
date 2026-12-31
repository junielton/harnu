// @vitest-environment jsdom
/**
 * Artifacts S-4: the Artifacts index (docs/specs/2026-12-30-artifacts/spec.md).
 *
 * The real `TabLayout`, `TerminalPane`, seal, popover, stores and tab sync run; `window.api` stands for main, and
 * xterm, the font metrics and the system calls are faked. Main's own half is in `artifacts-open.test.ts` and
 * `artifacts-remove.test.ts`; row geometry is measured in the running app.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* ---- The dot's colours ------------------------------------------------------------------------------------- */

const themesCss = readFileSync(
  join(__dirname, '../src/renderer/src/styles/themes.css'),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '')

/** The declarations of every block opened by `selector {`, later ones winning. */
function declarations(selector: string): Record<string, string> {
  const out: Record<string, string> = {}
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const [, body] of themesCss.matchAll(new RegExp(`^${escaped}\\s*\\{([^}]*)\\}`, 'gm'))) {
    for (const [, name, value] of body!.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
      out[name!] = value!.replace(/\s+/g, ' ').trim()
    }
  }
  return out
}

const base = { ...declarations('@theme'), ...declarations(':root') }
const THEMES = [
  'default',
  ...[...themesCss.matchAll(/^:root\[data-theme='([^']+)'\]/gm)].map((m) => m[1]!)
]

type Triple = [number, number, number]

const linear = (channel: number): number => {
  const c = channel / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}
const encode = (c: number): number => {
  const x = Math.min(1, Math.max(0, c))
  return 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)
}
function toOklab(color: Triple): Triple {
  const [r, g, b] = color.map(linear) as Triple
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ]
}
function fromOklab([L, a, b]: Triple): Triple {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    encode(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    encode(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    encode(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  ]
}

/** A theme's colour for a token: a hex, a `var()`, or the `color-mix(in oklab, a, b N%)` the sheet uses. */
function colour(theme: string, value: string): Triple {
  const hex = value.match(/^#([0-9a-f]{6})$/i)?.[1]
  if (hex) return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Triple
  const own = theme === 'default' ? {} : declarations(`:root[data-theme='${theme}']`)
  const ref = value.match(/^var\((--[\w-]+)\)$/)?.[1]
  if (ref) return colour(theme, own[ref] ?? base[ref]!)
  const mix = value.match(/^color-mix\(in oklab, (var\([^)]+\)), (var\([^)]+\)) (\d+)%\)$/)
  if (!mix) throw new Error(`cannot read the colour: ${value}`)
  const [a, b] = [mix[1]!, mix[2]!].map((v) => toOklab(colour(theme, v)))
  const p = Number(mix[3]) / 100
  return fromOklab(a!.map((v, i) => v * (1 - p) + b![i]! * p) as Triple)
}

function contrast(a: Triple, b: Triple): number {
  const luminance = (c: Triple): number => {
    const [r, g, b] = c.map(linear) as Triple
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

describe('dot contrast in every theme', () => {
  it('reads all 13 themes', () => expect(THEMES).toHaveLength(13))

  // The popover is `--color-surface-2`; a hovered or highlighted row is `--color-surface`.
  it.each(
    THEMES.flatMap((theme) =>
      ['--color-artifact-new', '--color-artifact-open'].map((token) => [theme, token])
    )
  )('%s %s reaches 3:1 on a row at rest and hovered', (theme, token) => {
    const dot = colour(theme!, `var(${token})`)
    for (const row of ['--color-surface-2', '--color-surface']) {
      expect(contrast(dot, colour(theme!, `var(${row})`)), row).toBeGreaterThanOrEqual(3)
    }
  })
})
