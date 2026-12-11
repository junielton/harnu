import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { JSDOM } from 'jsdom'
import {
  APP_PHASE,
  FULL_ONLY_STATES,
  compare,
  parseAppendixA,
  parseAt,
  parseColor,
  phaseProblems,
  planRun,
  resolveTokens,
  skippedLine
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

const MOCKUP = resolve(ROOT, 'docs/design/automations')
const APP_MAP_PATH = resolve(MOCKUP, 'app-map.json')
type AppMap = {
  frame?: string
  themeStorageKey?: string
  selectors: Record<string, string>
  states: Record<string, { fixture?: string; steps?: unknown[]; frame?: string }>
}
const APP_MAP: AppMap = existsSync(APP_MAP_PATH)
  ? JSON.parse(readFileSync(APP_MAP_PATH, 'utf8'))
  : { selectors: {}, states: {} }
const MOCKUP_JSON = JSON.parse(readFileSync(resolve(MOCKUP, 'mockup.json'), 'utf8')) as {
  screens: { id: string; states: string[] }[]
}

const P4_OVERVIEW = ['p4', 'p4-empty', 'p4-quiet', 'p4-search', 'p4-new-automation']
const P4_AUTOMATION = ['p4-edit-trigger', 'p4-edit-more', 'p4-edit-interval', 'p4-edit-times']

function screenDoc(screen: string): Document {
  const html = readFileSync(resolve(MOCKUP, 'screens', `${screen}.html`), 'utf8')
  return new JSDOM(html).window.document
}

/**
 * The elements a state draws, read from the markup the way the mockup's own CSS shows them:
 * an element shows in a state when every `[data-on]` around it lists the state; in a `p4`
 * state, nothing marked `[data-phase]` (a part a later phase ships) shows.
 */
function drawn(doc: Document, state: string, selector: string): Element[] {
  return [...doc.querySelectorAll(selector)].filter((el) => {
    for (let a: Element | null = el; a; a = a.parentElement) {
      const on = a.getAttribute('data-on')
      if (on !== null && !on.split(/\s+/).includes(state)) return false
      if (/^(p4|after-update)/.test(state) && a.hasAttribute('data-phase')) return false
    }
    return true
  })
}

const text = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()

describe('phases', () => {
  const rows = parseAppendixA(PRD)
  const byId = new Map(rows.map((r) => [r.id, r]))

  it('every Appendix A row names its phase: 4, or the later phase that ships its part', () => {
    const bad = rows.filter((r) => ![4, 6, 7, 8].includes(r.phase as number)).map((r) => r.id)
    expect(bad).toEqual([])
  })

  it('no phase 4 row names a state of the full drawings', () => {
    const bad = rows
      .filter((r) => r.phase === 4 && FULL_ONLY_STATES.includes(`${r.screen}:${r.state}`))
      .map((r) => `${r.id} ${r.at}`)
    expect(bad).toEqual([])
  })

  it('overview:by-project is gone and its rows measure the By project default', () => {
    expect(rows.filter((r) => r.screen === 'overview' && r.state === 'by-project')).toEqual([])
    for (const id of ['M-098', 'M-099', 'M-100'])
      expect(['default', 'p4']).toContain(byId.get(id)?.state)
    const overview = MOCKUP_JSON.screens.find((s) => s.id === 'overview')!
    expect(overview.states).not.toContain('by-project')
    expect(overview.states).toContain('by-subject')
  })

  it('the By subject rows measure overview:by-subject', () => {
    for (let n = 64; n <= 78; n++) {
      const row = byId.get(`M-0${n}`)
      expect(`${row?.id} ${row?.screen}:${row?.state}`).toBe(`M-0${n} overview:by-subject`)
    }
  })

  it('every state the mockup declares is drawn by its CSS and listed in mockup.json', () => {
    for (const screen of ['overview', 'automation', 'footer-pill']) {
      const html = readFileSync(resolve(MOCKUP, 'screens', `${screen}.html`), 'utf8')
      const declared = /data-states="([^"]*)"/.exec(html)![1].split(/\s+/)
      const listed = MOCKUP_JSON.screens.find((s) => s.id === screen)!.states
      expect(declared).toEqual(listed)
      for (const state of declared)
        expect(html).toContain(`[data-state='${state}'] [data-on~='${state}']`)
    }
    const overview = MOCKUP_JSON.screens.find((s) => s.id === 'overview')!.states
    const automation = MOCKUP_JSON.screens.find((s) => s.id === 'automation')!.states
    for (const s of P4_OVERVIEW) expect(overview).toContain(s)
    for (const s of P4_AUTOMATION) expect(automation).toContain(s)
  })

  it('overview:default draws By project, overview:by-subject draws By subject', () => {
    const doc = screenDoc('overview')
    for (const state of ['default', 'p4']) {
      expect(drawn(doc, state, '[data-dsqa-part=project-header]').length).toBeGreaterThan(0)
      const pressed = drawn(doc, state, '.seg [aria-pressed=true]').map(text)
      expect(pressed).toEqual(['By project'])
      expect(text(drawn(doc, state, '.seg button')[0])).toBe('By project')
    }
    expect(drawn(doc, 'by-subject', '[data-dsqa-part=project-header]')).toEqual([])
    expect(drawn(doc, 'by-subject', '.gh').length).toBeGreaterThan(0)
    expect(drawn(doc, 'by-subject', '.seg [aria-pressed=true]').map(text)).toEqual(['By subject'])
  })

  it('the p4 states draw what D-1, D-2 and NG-2 decided', () => {
    const doc = screenDoc('overview')
    const later = [
      '[data-dsqa-part=bot-card]',
      '[data-dsqa-part=worker-card]',
      '[data-dsqa-part=workers-empty]',
      '[data-dsqa-part=idea]',
      '[data-dsqa-part=new-menu]',
      '.av.bot',
      '[data-dsqa-part=project-header] .chip'
    ]
    for (const state of P4_OVERVIEW) {
      for (const sel of later)
        expect(`${state} ${sel}: ${drawn(doc, state, sel).length}`).toBe(`${state} ${sel}: 0`)
      const sections = drawn(doc, state, 'section.sec').map((s) => s.getAttribute('aria-label'))
      for (const name of sections) expect(['Needs you', 'Automations']).toContain(name)
      // D-1: New opens the automation dialog; there is no menu yet.
      const news = drawn(doc, state, '[data-dsqa-part=new-button]')
      if (state !== 'p4-empty') expect(news.length).toBe(1)
      for (const b of news) {
        expect(b.getAttribute('data-goto')).toBe('overview?state=p4-new-automation')
        expect(b.hasAttribute('aria-haspopup')).toBe(false)
      }
      for (const sum of drawn(doc, state, '.top .sum')) expect(text(sum)).not.toMatch(/working/)
    }
    // D-2: one first-use card, the automation one.
    const cards = drawn(doc, 'p4-empty', '.first .card')
    expect(cards.length).toBe(1)
    expect(text(cards[0])).toMatch(/automation/i)
    expect(drawn(doc, 'p4-new-automation', '.dlg').length).toBe(1)

    // NG-2: the trigger list shows the Time group only.
    const auto = screenDoc('automation')
    const groups = drawn(auto, 'p4-edit-trigger', '[data-dsqa-part=trigger-picker] .eb').map(text)
    expect(groups).toEqual(['Time'])
    expect(drawn(auto, 'p4-edit-more', '.dlg').length).toBe(1)

    // No event trigger anywhere phase 4 is drawn: every trigger row runs on the clock.
    const timed = /^(Every|On |Weekdays|Mondays|Sundays|Daily)/
    for (const state of P4_OVERVIEW)
      for (const t of drawn(doc, state, '.trig')) expect(text(t)).toMatch(timed)
    for (const state of ['default', 'edit', 'delete', ...P4_AUTOMATION])
      for (const t of drawn(auto, state, '.trig')) expect(text(t)).toMatch(timed)
  })

  it('the p4 edit states draw both When modes open (operator decision 2026-12-09)', () => {
    const auto = screenDoc('automation')
    const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
    const pressed = (state: string) =>
      drawn(auto, state, '[data-dsqa-part=day-buttons] button').map((b) => [
        text(b),
        b.getAttribute('aria-pressed')
      ])
    for (const state of ['p4-edit-interval', 'p4-edit-times']) {
      // The mode switch lists the two Time kinds, the same words as the trigger list.
      expect(
        drawn(auto, state, '[data-dsqa-part=when-editor] .seg button').map(text),
        state
      ).toEqual(['Every few minutes or hours', 'On days and times'])
      expect(drawn(auto, state, '[data-dsqa-part=day-buttons] button').map(text), state).toEqual(
        DAYS
      )
      expect(drawn(auto, state, '[data-dsqa-part=trigger-picker]'), state).toEqual([])
    }

    // Interval mode: the minutes field, and the day buttons with every day on (the default).
    expect(
      drawn(auto, 'p4-edit-interval', '[data-dsqa-part=when-editor] .seg [aria-pressed=true]').map(
        text
      )
    ).toEqual(['Every few minutes or hours'])
    expect(drawn(auto, 'p4-edit-interval', '[data-dsqa-part=minutes-field] input').length).toBe(1)
    expect(drawn(auto, 'p4-edit-interval', '[data-dsqa-part=time-list]')).toEqual([])
    expect(pressed('p4-edit-interval')).toEqual(DAYS.map((d) => [d, 'true']))
    // An interval on every day reads with no days phrase; one variant line shows weekdays.
    expect(drawn(auto, 'p4-edit-interval', '.trig').map(text)).toEqual(['Every 30 minutes'])
    const variant = drawn(auto, 'p4-edit-interval', '[data-dsqa-part=days-variant]').map(text)
    expect(variant.length).toBe(1)
    expect(variant[0]).toMatch(/Weekdays, every 30 minutes/)

    // Days and times mode: day buttons plus the list of times, as phase 3 has it.
    expect(
      drawn(auto, 'p4-edit-times', '[data-dsqa-part=when-editor] .seg [aria-pressed=true]').map(
        text
      )
    ).toEqual(['On days and times'])
    expect(drawn(auto, 'p4-edit-times', '[data-dsqa-part=minutes-field]')).toEqual([])
    expect(pressed('p4-edit-times')).toEqual(
      DAYS.map((d) => [d, ['Sat', 'Sun'].includes(d) ? 'false' : 'true'])
    )
    expect(drawn(auto, 'p4-edit-times', '[data-dsqa-part=time-field] input').length).toBe(2)
    expect(
      drawn(auto, 'p4-edit-times', '[data-dsqa-part=time-list] [data-action=add-time]').map(text)
    ).toEqual(['Add a time'])
    expect(drawn(auto, 'p4-edit-times', '.trig').map(text)).toEqual(['Weekdays at 08:30, 13:00'])

    // Both are registered where the p4 states are.
    const rows = parseAppendixA(PRD)
    for (const state of ['p4-edit-interval', 'p4-edit-times']) {
      expect(
        rows.filter((r) => r.screen === 'automation' && r.state === state && r.phase === APP_PHASE)
          .length,
        state
      ).toBeGreaterThan(0)
      expect(APP_MAP.states[`automation:${state}`], state).toBeDefined()
    }
  })

  it('days on intervals are recorded in the PRD and as a spec amendment', () => {
    expect(PRD).toMatch(/Every few minutes or hours[^\n]*optional days[^\n]*every day/i)
    const spec = readFileSync(
      resolve(ROOT, 'docs/specs/2026-12-08-automations-p4-screen/spec.md'),
      'utf8'
    )
    const amendment = spec
      .split('\n')
      .find((l) => l.startsWith('| 2026-12-09') && /interval triggers take days/i.test(l))
    expect(amendment).toBeDefined()
    expect(amendment).toMatch(/operator/)
    expect(amendment).toMatch(/stp-15/)
    expect(amendment).toMatch(/stp-16/)
  })

  it('the after-update, automation and footer pill states are drawn as phase 4 ships', () => {
    const doc = screenDoc('overview')
    for (const state of ['after-update', 'after-update-review']) {
      for (const sel of [
        '[data-dsqa-part=bot-card]',
        '[data-dsqa-part=worker-card]',
        '[data-dsqa-part=idea]',
        '.av.bot',
        '[data-dsqa-part=project-header] .chip'
      ])
        expect(`${state} ${sel}: ${drawn(doc, state, sel).length}`).toBe(`${state} ${sel}: 0`)
      expect(drawn(doc, state, '[data-dsqa-part=needs-row]').map(text).join(' ')).not.toMatch(
        /worker/i
      )
      for (const sum of drawn(doc, state, '.top .sum')) expect(text(sum)).not.toMatch(/working/)
    }
    const auto = screenDoc('automation')
    for (const state of [
      'default',
      'run-open',
      'failing',
      'off',
      'edit',
      'delete',
      ...P4_AUTOMATION
    ]) {
      const all = drawn(auto, state, '.shell > *').map(text).join(' ')
      expect(all, state).not.toMatch(
        /Checked GitHub|No Claude used|watching GitHub|review is requested/
      )
    }
    const pill = screenDoc('footer-pill')
    expect(drawn(pill, 'working', '.fp').map(text)).toEqual(['1 running'])
  })

  it('every state a phase 4 row names has an app-map.json entry, and every selector a mapping', () => {
    const p4 = rows.filter((r) => r.phase === APP_PHASE)
    expect(p4.length).toBeGreaterThan(0)
    for (const r of p4) {
      const entry = APP_MAP.states[`${r.screen}:${r.state}`]
      expect(`${r.id} ${r.screen}:${r.state} ${entry ? 'mapped' : 'missing'}`).toBe(
        `${r.id} ${r.screen}:${r.state} mapped`
      )
      expect(typeof entry.fixture).toBe('string')
      expect(Array.isArray(entry.steps)).toBe(true)
      expect(APP_MAP.selectors[r.selector], `${r.id} ${r.selector}`).toMatch(/\S/)
    }
    expect(phaseProblems(rows, APP_MAP)).toEqual([])
  })

  it('phaseProblems names each disagreement between the table and app-map.json', () => {
    const row = (over: Record<string, unknown>) => ({
      id: 'M-900',
      at: 'overview:p4@1232',
      screen: 'overview',
      state: 'p4',
      width: 1232,
      selector: '.top',
      property: 'height',
      expected: '40px',
      phase: 4,
      ...over
    })
    const map = {
      selectors: { '.top': '[data-dsqa-part=header]' },
      states: { 'overview:p4': { fixture: 'f', steps: [] } }
    }
    expect(phaseProblems([row({})], map)).toEqual([])
    const problems = phaseProblems(
      [
        row({ id: 'M-901', phase: null }),
        row({ id: 'M-902', state: 'default', at: 'overview:default@1232' }),
        row({ id: 'M-903', phase: 6, state: 'by-project', at: 'overview:by-project@1232' }),
        row({ id: 'M-904', state: 'p4-quiet', at: 'overview:p4-quiet@1232' }),
        row({ id: 'M-905', selector: '.nope' }),
        row({ id: 'M-906', at: 'overview:p4@1000', width: 1000 })
      ],
      map
    ).join('\n')
    expect(problems).toMatch(/M-901 .*phase/)
    expect(problems).toMatch(/M-902 .*overview:default/)
    expect(problems).toMatch(/M-903 .*by-project/)
    expect(problems).toMatch(/M-904 .*app-map.*overview:p4-quiet/)
    expect(problems).toMatch(/M-905 .*\.nope/)
    expect(problems).toMatch(/M-906 .*1000/)
  })

  it('--app skips the rows of later phases and prints how many', () => {
    const plan = planRun(rows, { app: true })
    const later = rows.filter((r) => r.phase !== APP_PHASE)
    expect(later.length).toBeGreaterThan(0)
    expect(plan.skipped.map((r: { id: string }) => r.id)).toEqual(later.map((r) => r.id))
    expect(plan.rowCount).toBe(rows.length - later.length)
    for (const run of plan.runs) for (const r of run.rows) expect(r.phase).toBe(APP_PHASE)
    expect(skippedLine(plan.skipped)).toMatch(
      new RegExp(`^Skipped ${later.length} rows of phases 6, 7 and 8`)
    )

    const cli = spawnSync(
      process.execPath,
      [resolve(ROOT, 'scripts/design/verify-automations.mjs'), '--app', '--plan'],
      { encoding: 'utf8' }
    )
    expect(cli.stderr).toBe('')
    expect(cli.status).toBe(0)
    expect(cli.stdout).toContain(skippedLine(plan.skipped))
    expect(planRun(rows, { app: false }).rowCount).toBe(rows.length)
  })
})
