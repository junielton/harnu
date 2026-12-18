import type { Terminal } from '@xterm/xterm'

/**
 * Build an xterm `ITheme` from the live CSS variables on `<html>`.
 *
 * Reads the active theme's tokens (set by `stores/theme.ts` via `data-theme`)
 * straight from `getComputedStyle`, so it always reflects the current theme.
 * Beyond the core surfaces it maps the full 16-colour ANSI palette
 * (`--term-ansi-*`, defined per theme in `styles/themes.css`) — without this,
 * Claude/bash output keeps xterm's built-in palette regardless of theme.
 *
 * Shared by `TerminalPane.vue` and `HelperPane.vue`. Both call it on terminal
 * construction, again from a per-instance `theme.current` watch (TerminalPane's
 * T-3.5; HelperPane's mirror added in T60/BUG-7) to recolour every live terminal
 * — attached or detached — on theme switch, AND once more from each pane's
 * re-attach path (`attachLiveTerminal` / `attachLiveHelper`) so a terminal that
 * was detached and unmounted during a theme switch self-heals when it returns.
 */
export function themeFromCss(): NonNullable<Terminal['options']['theme']> {
  const css = getComputedStyle(document.documentElement)
  const v = (name: string): string => css.getPropertyValue(name).trim() || '#000'
  return {
    background: v('--color-bg'),
    foreground: v('--color-text'),
    cursor: v('--color-accent'),
    cursorAccent: v('--color-bg'),
    selectionBackground: v('--color-accent-soft'),

    black: v('--term-ansi-black'),
    red: v('--term-ansi-red'),
    green: v('--term-ansi-green'),
    yellow: v('--term-ansi-yellow'),
    blue: v('--term-ansi-blue'),
    magenta: v('--term-ansi-magenta'),
    cyan: v('--term-ansi-cyan'),
    white: v('--term-ansi-white'),
    brightBlack: v('--term-ansi-bright-black'),
    brightRed: v('--term-ansi-bright-red'),
    brightGreen: v('--term-ansi-bright-green'),
    brightYellow: v('--term-ansi-bright-yellow'),
    brightBlue: v('--term-ansi-bright-blue'),
    brightMagenta: v('--term-ansi-bright-magenta'),
    brightCyan: v('--term-ansi-bright-cyan'),
    brightWhite: v('--term-ansi-bright-white')
  }
}

/** The formats the host's screen model reads as written: the ones xterm parses without a canvas. */
const PLAIN_COLOR =
  /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$|^rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*(?:,\s*[\d.]+\s*)?\)$/i

/**
 * A theme colour in a form the host can read. Any other CSS format an extension theme uses is
 * resolved as xterm does it, on a canvas. One xterm would refuse (translucent, or no colour at all)
 * goes as written, so both keep their default.
 */
function readable(css: string): string {
  if (PLAIN_COLOR.test(css)) return css
  const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  if (!context) return css
  // A canvas ignores a colour it cannot read, so what is left then is not a string.
  context.fillStyle = context.createLinearGradient(0, 0, 1, 1)
  context.fillStyle = css
  if (typeof context.fillStyle !== 'string') return css
  context.fillRect(0, 0, 1, 1)
  const [r, g, b, alpha] = context.getImageData(0, 0, 1, 1).data
  if (alpha !== 255) return css
  return `#${[r, g, b].map((n) => n!.toString(16).padStart(2, '0')).join('')}`
}

/** The last cell measured and the last looks sent: a hidden terminal measures nothing. */
let cell: { width: number; height: number } | undefined
let sent: string | undefined

/** What xterm's renderer draws a cell at, which is what a window report would say. */
function cellOf(term: Terminal): { width: number; height: number } | undefined {
  const drawn = (
    term as unknown as {
      _core?: {
        _renderService?: { dimensions?: { css?: { cell?: { width: number; height: number } } } }
      }
    }
  )._core?._renderService?.dimensions?.css?.cell
  if (!drawn || !(drawn.width > 0) || !(drawn.height > 0)) return undefined
  return { width: drawn.width, height: drawn.height }
}

/**
 * Tell the PTY host how a terminal looks here: its screen models are the only answerer of a
 * program's colour and size queries (spec 2026-12-09 typing path, S-5a). Called on a theme change
 * and, with the terminal once it is measured, before a PTY is created for it.
 */
export function publishTerminalLooks(term?: Terminal): void {
  if (typeof getComputedStyle !== 'function') return
  if (term) cell = cellOf(term) ?? cell
  const colors = Object.fromEntries(
    Object.entries(themeFromCss() as Record<string, string>).map(([name, css]) => [
      name,
      readable(css)
    ])
  )
  const looks = { colors, ...(cell ? { cell } : {}) }
  const text = JSON.stringify(looks)
  if (text === sent) return
  sent = text
  window.api?.ptyTheme?.(looks)
}
