/**
 * The pure core of the Appendix A checker (Automations phase 4 spec, slice S-0).
 *
 * `docs/prds/automations.md` ends with a measurement table: each row names a place
 * (`screen:state@width`), a selector, a property and the value the drawing must show. The
 * shell (`verify-automations.mjs`) opens those places in Electron's Chromium, measures, and
 * asks this module whether each measured value holds. Nothing here touches a browser or
 * the file system: text in, verdicts out, so every rule is unit-tested
 * (`tests/design/verify-automations-core.test.ts`).
 */

/** Pixel values pass within this many CSS pixels of what a row expects. */
export const PX_TOLERANCE = 1

/** The widths the PRD draws every screen at (PRD §7.1). */
export const WIDTHS = [1232, 880, 640]

/** The theme the mockup's `tokens.css` copies (PRD §7.1). */
export const MOCKUP_THEME = 'catppuccin-mocha'

/** The phase whose rows the built app is measured against without `--phase` (spec AC-19). */
export const APP_PHASE = 4

/**
 * States of the full drawings that draw what phase 4 does not ship (the New menu, three
 * first-use cards, four trigger groups, bots, workers and ideas). A phase 4 row never names
 * one: it names the matching `p4` state instead (spec AC-2).
 */
export const FULL_ONLY_STATES = [
  'overview:default',
  'overview:empty',
  'overview:quiet',
  'overview:search',
  'overview:new-automation',
  'automation:edit-trigger',
  'automation:edit-more'
]

const stripTicks = (s) => s.trim().replace(/^`(.*)`$/, '$1')

/** `overview:p4-empty@640` (backticks allowed) → `{ screen, state, width }`, or null. */
export function parseAt(at) {
  const m = /^([a-z-]+):([a-z0-9-]+)@(\d+)$/.exec(stripTicks(at))
  if (!m) return null
  return { screen: m[1], state: m[2], width: Number(m[3]) }
}

/** Split one Markdown table line into trimmed cells (no leading/trailing empty cell). */
function cells(line) {
  const parts = line.trim().split('|')
  return parts.slice(1, parts.length - 1).map((c) => c.trim())
}

/**
 * Reads the measurement table of the PRD's "Appendix A. Measurements". Columns are found
 * by their header name, so the table may gain a column (Phase) without breaking the reader.
 * Each row: `{ id, at, screen, state, width, selector, property, expected, phase }`, where
 * `phase` is a number, or null when the table has no Phase column or the cell is empty.
 */
export function parseAppendixA(markdown) {
  const start = markdown.search(/^## Appendix A\b/m)
  if (start < 0) return []
  const lines = markdown.slice(start).split('\n')
  const rows = []
  let header = null
  for (const line of lines) {
    if (!line.trim().startsWith('|')) {
      if (header && rows.length) break
      continue
    }
    const c = cells(line)
    if (!header) {
      header = c.map((h) => h.toLowerCase())
      continue
    }
    if (c.every((x) => /^:?-+:?$/.test(x))) continue
    const get = (name) => {
      const i = header.indexOf(name)
      return i < 0 ? '' : stripTicks(c[i] ?? '')
    }
    const at = get('at')
    const where = parseAt(at)
    const phaseCell = get('phase')
    rows.push({
      id: get('id'),
      at,
      screen: where?.screen ?? null,
      state: where?.state ?? null,
      width: where?.width ?? null,
      selector: get('selector'),
      property: get('property'),
      expected: get('expected'),
      phase: phaseCell === '' ? null : Number(phaseCell)
    })
  }
  return rows
}

/** Removes `/* … *\/` comments. */
const uncomment = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')

/** Every `--name: value` declaration of a block body, in order. */
function declarations(body) {
  const out = []
  for (const decl of body.split(';')) {
    const m = /^\s*(--[\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(decl)
    if (m) out.push([m[1], m[2].replace(/\s+/g, ' ')])
  }
  return out
}

/**
 * The token values a theme resolves to: `@theme`, then the plain `:root` block, then the
 * theme's own `:root[data-theme='…']` block, each overriding the one before; `var(--x)`
 * references are followed after the overlay, so they read the theme's values.
 */
export function resolveTokens(themesCss, theme = MOCKUP_THEME) {
  const css = uncomment(themesCss)
  const raw = new Map()
  const layers = { theme: [], root: [], named: [] }
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const head = m[1].trim()
    if (/^@theme\b/.test(head)) layers.theme.push(m[2])
    else if (head === ':root') layers.root.push(m[2])
    else if (head.replace(/["']/g, "'") === `:root[data-theme='${theme}']`) layers.named.push(m[2])
  }
  for (const body of [...layers.theme, ...layers.root, ...layers.named])
    for (const [name, value] of declarations(body)) raw.set(name, value)
  const resolved = new Map()
  const resolve = (name, seen = new Set()) => {
    if (resolved.has(name)) return resolved.get(name)
    const value = raw.get(name)
    if (value === undefined || seen.has(name)) return undefined
    seen.add(name)
    const out = value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)/g, (_, ref, fallback) => {
      const v = resolve(ref, seen)
      return v ?? fallback ?? `var(${ref})`
    })
    resolved.set(name, out)
    return out
  }
  for (const name of raw.keys()) resolve(name)
  return resolved
}

/** `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()` → `{ r, g, b, a }`; anything else → null. */
export function parseColor(value) {
  if (typeof value !== 'string') return null
  const s = value.trim().toLowerCase()
  let m = /^#([0-9a-f]{3,8})$/.exec(s)
  if (m) {
    let h = m[1]
    if (h.length === 3 || h.length === 4) h = [...h].map((x) => x + x).join('')
    if (h.length !== 6 && h.length !== 8) return null
    const n = (i) => parseInt(h.slice(i, i + 2), 16)
    return {
      r: n(0),
      g: n(2),
      b: n(4),
      a: h.length === 8 ? Math.round((n(6) / 255) * 1000) / 1000 : 1
    }
  }
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(s)
  if (m) {
    let a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : Number(m[4])
    a = Math.round(a * 1000) / 1000
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a }
  }
  return null
}

const sameColor = (x, y) =>
  Math.abs(x.r - y.r) <= 1 &&
  Math.abs(x.g - y.g) <= 1 &&
  Math.abs(x.b - y.b) <= 1 &&
  Math.abs(x.a - y.a) <= 0.01

const asPx = (v) => {
  if (typeof v === 'number') return v
  const m = /^(-?[\d.]+)px$/.exec(String(v).trim())
  return m ? Number(m[1]) : NaN
}

/**
 * Does a measured value hold what a row expects? `measured` is what the page reported:
 * a number of pixels for boxes and offsets, a number for `count`, a computed-style string
 * otherwise, or null when no visible element matched. Returns `{ pass, reason }`.
 *
 * - `--token`: the measured colour equals the token's colour in the theme (`tokens`).
 * - `Npx`: within `PX_TOLERANCE` pixels.
 * - `count`: exactly.
 * - a bare number (opacity, font-weight): within 0.001.
 * - anything else (a keyword): the same string.
 */
export function compare(row, measured, tokens) {
  const { property, expected } = row
  if (property === 'count') {
    const want = Number(expected)
    const got = Number(measured ?? 0)
    return got === want
      ? { pass: true, reason: '' }
      : { pass: false, reason: `count ${got}, expected ${want}` }
  }
  if (measured === null || measured === undefined)
    return { pass: false, reason: 'no visible match for the selector' }
  if (expected.startsWith('--')) {
    const value = tokens.get(expected)
    if (value === undefined)
      return { pass: false, reason: `${expected} is not defined in themes.css` }
    const want = parseColor(value)
    const got = parseColor(String(measured))
    if (!want) return { pass: false, reason: `${expected} (${value}) is not a colour` }
    if (!got) return { pass: false, reason: `measured ${measured} is not a colour` }
    return sameColor(want, got)
      ? { pass: true, reason: '' }
      : { pass: false, reason: `measured ${measured}, ${expected} is ${value}` }
  }
  if (/px$/.test(expected)) {
    const want = asPx(expected)
    const got = asPx(measured)
    if (Number.isNaN(got)) return { pass: false, reason: `measured ${measured} is not a length` }
    return Math.abs(got - want) <= PX_TOLERANCE
      ? { pass: true, reason: '' }
      : { pass: false, reason: `measured ${round(got)}px, expected ${expected}` }
  }
  if (/^-?[\d.]+$/.test(expected)) {
    const got = Number(String(measured).trim())
    return Math.abs(got - Number(expected)) <= 0.001
      ? { pass: true, reason: '' }
      : { pass: false, reason: `measured ${measured}, expected ${expected}` }
  }
  return String(measured).trim() === expected
    ? { pass: true, reason: '' }
    : { pass: false, reason: `measured ${measured}, expected ${expected}` }
}

const round = (n) => Math.round(n * 100) / 100

/**
 * Rows whose part the app does not have yet, by the slice of the phase 8 spec that brings it. They are named
 * on every run that would measure them, and that slice takes them off this list. S-9: the connectors.
 */
export const WAITING = {
  'S-9': ['M-208', 'M-209', 'M-210', 'M-211', 'M-212', 'M-213', 'M-214', 'M-215']
}
const WAITS_FOR = new Map(Object.entries(WAITING).flatMap(([by, ids]) => ids.map((id) => [id, by])))

/** The states of `--only`: one `screen:state`, or a list with commas. */
export const onlyStates = (only) =>
  only
    ? only
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : []

/**
 * Groups rows into pages to open: one per `screen:state@width`, in table order. With
 * `app`, only rows of `phase` run; those of other phases are returned as `skipped` and those of
 * `WAITING` as `waiting`. `only` keeps the states it lists.
 * Returns `{ runs: [{ screen, state, width, rows }], rowCount, skipped, waiting }`.
 */
export function planRun(rows, { app = false, only = null, phase = APP_PHASE } = {}) {
  const states = onlyStates(only)
  const runs = new Map()
  const skipped = []
  const waiting = []
  let rowCount = 0
  for (const row of rows) {
    if (only && !states.includes(`${row.screen}:${row.state}`)) continue
    if (app && row.phase !== phase) {
      skipped.push(row)
      continue
    }
    if (app && WAITS_FOR.has(row.id)) {
      waiting.push(row)
      continue
    }
    const key = `${row.screen}:${row.state}@${row.width}`
    if (!runs.has(key))
      runs.set(key, { screen: row.screen, state: row.state, width: row.width, rows: [] })
    runs.get(key).rows.push(row)
    rowCount++
  }
  return { runs: [...runs.values()], rowCount, skipped, waiting }
}

/** One line per slice that rows wait for, naming each row. */
export function waitingLines(waiting) {
  return Object.keys(WAITING).flatMap((by) => {
    const ids = waiting.filter((r) => WAITS_FOR.get(r.id) === by).map((r) => r.id)
    return ids.length ? [`Waiting for ${by}, not measured: ${ids.join(', ')}.`] : []
  })
}

/** The line `--app` prints about the rows of other phases it did not measure. */
export function skippedLine(skipped, phase = APP_PHASE) {
  const phases = [...new Set(skipped.map((r) => r.phase))].sort((a, b) => a - b)
  const list =
    phases.length > 1
      ? `${phases.slice(0, -1).join(', ')} and ${phases[phases.length - 1]}`
      : String(phases[0] ?? '')
  return skipped.length
    ? `Skipped ${skipped.length} rows of phase${phases.length > 1 ? 's' : ''} ${list}: the app builds phase ${phase}.`
    : `Skipped 0 rows: every row is phase ${phase}.`
}

/** The phases a row may name: 4 builds the screen; 6, 7 and 8 bring workers, ideas and bots. */
export const PHASES = [4, 6, 7, 8]

/**
 * Every disagreement between the Appendix A table and `app-map.json` (spec AC-2), as one
 * line each, naming the row: a row with no phase or a width the PRD does not draw, a row on
 * the retired `overview:by-project`, a phase 4 row on a full drawing, and a row of `asked` (the rows
 * that run in the app; every phase 4 row when it is left out) whose state or selector the map does not
 * carry to the app. Empty when they agree.
 */
export function phaseProblems(rows, appMap, asked) {
  const mapped = new Set(asked ?? rows.filter((r) => r.phase === APP_PHASE))
  const out = []
  const states = appMap?.states ?? {}
  const selectors = appMap?.selectors ?? {}
  for (const r of rows) {
    const key = `${r.screen}:${r.state}`
    if (!PHASES.includes(r.phase))
      out.push(`${r.id} has no phase (expected one of ${PHASES.join(', ')})`)
    if (!WIDTHS.includes(r.width))
      out.push(`${r.id} measures at ${r.width}, not one of ${WIDTHS.join(', ')}`)
    if (key === 'overview:by-project')
      out.push(`${r.id} names overview:by-project, which is retired: By project is the default`)
    if (r.phase === APP_PHASE && FULL_ONLY_STATES.includes(key))
      out.push(`${r.id} is phase ${APP_PHASE} but names ${key}, a full drawing; use its p4 state`)
    if (!mapped.has(r)) continue
    const entry = states[key]
    if (!entry || typeof entry.fixture !== 'string' || !Array.isArray(entry.steps))
      out.push(`${r.id} has no app-map.json fixture and steps for ${key}`)
    if (!selectors[r.selector]) out.push(`${r.id} has no app-map.json selector for ${r.selector}`)
  }
  return out
}
