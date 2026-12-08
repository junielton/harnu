import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { TERMINAL_LINE_HEIGHT } from '../src/renderer/src/lib/terminal-line-height'
import { measureCells } from '../src/renderer/src/lib/terminalMetrics'

/**
 * BUG-327: a terminal row 1.55× the font's line box stretched block art (the Claude Code
 * mascot) and cost rows. One constant feeds the xterm option of session and helper terminals
 * and the span `measureCells` sizes the grid with; if they disagree the grid is sized for rows
 * of another height and the last row clips.
 */

const read = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8')

const CONSUMERS = [
  'src/renderer/src/lib/session-host.ts',
  'src/renderer/src/lib/terminalMetrics.ts',
  'src/renderer/src/components/HelperPane.vue'
]

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('terminal line height', () => {
  it('is the font line box (1.0), so block characters join with no gap', () => {
    expect(TERMINAL_LINE_HEIGHT).toBe(1)
  })

  it.each(CONSUMERS)('%s reads the shared constant and hardcodes no line height', (rel) => {
    const src = read(rel)
    expect(src).toMatch(
      /import \{[^}]*\bTERMINAL_LINE_HEIGHT\b[^}]*\} from '[^']*terminal-line-height'/
    )
    expect(src).not.toMatch(/lineHeight:\s*[\d.]+/)
    expect(src).not.toMatch(/const lineHeight\s*=\s*[\d.]+/)
  })

  it('measureCells sizes the grid with the same line height xterm draws', () => {
    let css = ''
    vi.stubGlobal('document', {
      documentElement: {},
      createElement: () => ({
        style: {
          set cssText(v: string) {
            css = v
          }
        },
        textContent: '',
        getBoundingClientRect: () => ({ width: 80, height: 16 })
      })
    })
    vi.stubGlobal('getComputedStyle', () => ({
      getPropertyValue: () => 'monospace',
      paddingLeft: '0',
      paddingRight: '0',
      paddingTop: '0',
      paddingBottom: '0'
    }))
    const host = {
      appendChild: () => {},
      removeChild: () => {},
      clientWidth: 800,
      clientHeight: 600
    } as unknown as HTMLElement
    const dims = measureCells(host)
    expect(css).toContain(`line-height:${TERMINAL_LINE_HEIGHT};`)
    // 600px host / 16px rows → 37 whole rows: the last row is never a partial one.
    expect(dims.rows).toBe(37)
  })
})
