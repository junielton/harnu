import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  compare,
  parseAppendixA,
  parseAt,
  parseColor,
  resolveTokens
} from '../../scripts/design/verify-automations-core.mjs'

/**
 * The Appendix A checker of the Automations mockup (phase 4 spec, slice S-0). The core is
 * pure: it reads the PRD's measurement table, resolves `--color-*` tokens through
 * `themes.css`, and decides whether one measured value matches what a row expects. The
 * script (`scripts/design/verify-automations.mjs`) only opens pages in Electron's Chromium
 * and feeds the core what it measured.
 */

const ROOT = resolve(__dirname, '../..')
const THEMES = readFileSync(resolve(ROOT, 'src/renderer/src/styles/themes.css'), 'utf8')
const PRD = readFileSync(resolve(ROOT, 'docs/prds/automations.md'), 'utf8')
const TOKENS = resolveTokens(THEMES)

describe('compare', () => {
  it('passes a pixel value within 1 px and fails one 2 px off', () => {
    const row = { property: 'height', expected: '40px' }
    expect(compare(row, 40, TOKENS).pass).toBe(true)
    expect(compare(row, 40.6, TOKENS).pass).toBe(true)
    expect(compare(row, 41, TOKENS).pass).toBe(true)
    expect(compare(row, 39, TOKENS).pass).toBe(true)
    expect(compare(row, '40px', TOKENS).pass).toBe(true)
    expect(compare(row, 42, TOKENS).pass).toBe(false)
    expect(compare(row, 38, TOKENS).pass).toBe(false)
    expect(compare(row, '42px', TOKENS).pass).toBe(false)
  })

  it('passes the colour of the token a row names and fails the colour of another token', () => {
    const surface = { property: 'background-color', expected: '--color-surface' }
    expect(compare(surface, 'rgb(49, 50, 68)', TOKENS).pass).toBe(true)
    expect(compare(surface, 'rgb(243, 139, 168)', TOKENS).pass).toBe(false)

    const red = { property: 'color', expected: '--color-red' }
    expect(compare(red, 'rgb(243, 139, 168)', TOKENS).pass).toBe(true)
    expect(compare(red, 'rgb(249, 226, 175)', TOKENS).pass).toBe(false)

    const line = { property: 'border-top-color', expected: '--color-red-line' }
    expect(compare(line, 'rgba(243, 139, 168, 0.3)', TOKENS).pass).toBe(true)
    expect(compare(line, 'rgba(249, 226, 175, 0.3)', TOKENS).pass).toBe(false)
    expect(compare(line, 'rgb(243, 139, 168)', TOKENS).pass).toBe(false)
  })

  it('fails a token themes.css does not define, and says so', () => {
    const res = compare({ property: 'color', expected: '--color-nope' }, 'rgb(0, 0, 0)', TOKENS)
    expect(res.pass).toBe(false)
    expect(res.reason).toMatch(/--color-nope/)
  })

  it('compares counts exactly', () => {
    const row = { property: 'count', expected: '3' }
    expect(compare(row, 3, TOKENS).pass).toBe(true)
    expect(compare(row, 2, TOKENS).pass).toBe(false)
    expect(compare(row, 4, TOKENS).pass).toBe(false)
    expect(compare({ property: 'count', expected: '0' }, 0, TOKENS).pass).toBe(true)
  })

  it('compares plain numbers and keywords as they are', () => {
    expect(compare({ property: 'opacity', expected: '0.55' }, '0.55', TOKENS).pass).toBe(true)
    expect(compare({ property: 'opacity', expected: '0.55' }, '1', TOKENS).pass).toBe(false)
    expect(compare({ property: 'font-weight', expected: '600' }, '600', TOKENS).pass).toBe(true)
    expect(compare({ property: 'font-weight', expected: '600' }, '500', TOKENS).pass).toBe(false)
    expect(
      compare({ property: 'border-top-style', expected: 'dashed' }, 'dashed', TOKENS).pass
    ).toBe(true)
    expect(
      compare({ property: 'border-top-style', expected: 'dashed' }, 'solid', TOKENS).pass
    ).toBe(false)
  })

  it('fails a row whose selector matched nothing visible', () => {
    const res = compare({ property: 'height', expected: '40px' }, null, TOKENS)
    expect(res.pass).toBe(false)
    expect(res.reason).toMatch(/no visible match/)
  })

  it('resolves tokens from the catppuccin-mocha block over @theme, following var()', () => {
    expect(TOKENS.get('--color-surface')).toBe('#313244')
    expect(TOKENS.get('--color-warning-line')).toBe('rgba(249, 226, 175, 0.3)')
    const css = `@theme { --a: #111111; --b: var(--a); }
      :root[data-theme='catppuccin-mocha'] { --a: #222222; }
      :root[data-theme='other'] { --a: #333333; }`
    const t = resolveTokens(css)
    expect(t.get('--a')).toBe('#222222')
    expect(t.get('--b')).toBe('#222222')
  })

  it('parses hex, rgb and rgba colours to the same shape', () => {
    expect(parseColor('#313244')).toEqual({ r: 49, g: 50, b: 68, a: 1 })
    expect(parseColor('rgb(49, 50, 68)')).toEqual({ r: 49, g: 50, b: 68, a: 1 })
    expect(parseColor('rgba(243, 139, 168, 0.3)')).toEqual({ r: 243, g: 139, b: 168, a: 0.3 })
    expect(parseColor('dashed')).toBeNull()
  })

  it('reads every Appendix A row of the PRD with a unique id and a screen:state@width', () => {
    const rows = parseAppendixA(PRD)
    expect(rows.length).toBeGreaterThanOrEqual(196)
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length)
    const first = rows.find((r) => r.id === 'M-001')
    expect(first).toMatchObject({ selector: '.top', property: 'height', expected: '40px' })
    for (const r of rows) {
      expect(r.screen).toMatch(/^[a-z-]+$/)
      expect(r.state).toMatch(/^[a-z0-9-]+$/)
      expect([1232, 880, 640]).toContain(r.width)
    }
    expect(parseAt('`overview:p4-empty@640`')).toEqual({
      screen: 'overview',
      state: 'p4-empty',
      width: 640
    })
  })
})
