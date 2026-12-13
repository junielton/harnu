import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * T54 S-2 — the Usage Dashboard's token-type colours. Every theme block must define all four
 * (a missing one resolves `var()` to nothing and the bar segment turns transparent), and
 * design.md §9 must list them, since it is the source of truth for every token.
 */
const CSS = readFileSync(join(__dirname, '../src/renderer/src/styles/themes.css'), 'utf8')
const DESIGN = readFileSync(join(__dirname, '../design.md'), 'utf8')

const TOKEN_TYPE_COLORS = [
  '--color-tok-input',
  '--color-tok-output',
  '--color-tok-cache-write',
  '--color-tok-cache-read'
]

/** Each `@theme {` (with the base `:root` after it) / `:root[data-theme='x'] {` block. */
function themeBlocks(css: string): string[] {
  const starts = [...css.matchAll(/(?:^@theme|^:root\[data-theme='[^']+'\])\s*\{/gm)]
  return starts.map((m, i) => {
    const from = m.index as number
    const to = i + 1 < starts.length ? (starts[i + 1].index as number) : css.length
    return css.slice(from, to)
  })
}

describe('themes.css — token-type colours', () => {
  it('every theme defines the token-type colors', () => {
    const blocks = themeBlocks(CSS)
    expect(blocks).toHaveLength(13)
    for (const block of blocks) {
      for (const token of TOKEN_TYPE_COLORS) expect(block).toContain(`${token}:`)
    }
  })

  it('keeps them out of @theme (read only through var())', () => {
    const theme = CSS.slice(CSS.indexOf('@theme {'), CSS.indexOf('\n}\n', CSS.indexOf('@theme {')))
    for (const token of TOKEN_TYPE_COLORS) expect(theme).not.toContain(`${token}:`)
  })

  it.each(TOKEN_TYPE_COLORS)('design.md §9 lists %s', (token) => {
    const section9 = DESIGN.slice(DESIGN.indexOf('## 9. Tokens (CSS)'))
    expect(section9).toContain(`${token}:`)
    expect(section9).toContain('`' + token + '`')
  })
})
