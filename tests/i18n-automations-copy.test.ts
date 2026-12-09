/**
 * Automations phase 4, slice S-1 (docs/specs/2026-12-08-automations-p4-screen/spec.md, AC-3).
 *
 * The phase 4 screen is built by later slices (S-4 to S-7) that may not touch the locale files
 * or `design.md`, so everything they draw has to exist before them:
 *
 * - every key of the spec's "Phase 4 copy" table, with that English, in `en.json` and `pt-BR.json`;
 * - PRD §7.15 (the copy deck) carries a Phase column; every phase 4 row exists in both locale
 *   files with the deck's English, and the deck states the phase 4 copy, not phase 5's world;
 * - keys of parts phase 4 does not build (workers, bots, ideas, the New menu) are not added yet;
 * - `design.md` records the PRD §7.18 changes phase 4 builds, with no new colour token, and
 *   `ui/Button` offers the 24 and 28 px takeover sizes it records.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect } from 'vitest'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'

const ROOT = resolve(__dirname, '..')
const read = (p: string): string => readFileSync(resolve(ROOT, p), 'utf8')

const PRD = read('docs/prds/automations.md')
const SPEC = read('docs/specs/2026-12-08-automations-p4-screen/spec.md')
const DESIGN = read('design.md')
const THEMES = read('src/renderer/src/styles/themes.css')
const BUTTON = read('src/renderer/src/components/ui/Button.vue')

/** The spec's "Phase 4 copy" table, one key per entry, with its phase 4 English. */
const PHASE4_COPY: Record<string, string> = {
  'automations.detail.quiet': 'Checked {n} times, found nothing new.',
  'automations.caption': 'Runs on the clock. Events come later.',
  'automations.detail.offSince': 'Off since {date}. It does not run.',
  'automations.needs.signIn': '{service} sign-in expired, so {name} is paused',
  'automations.needs.signInMany': '{service} sign-in expired, so {n} automations are paused',
  'automations.needs.failures': '{name} failed 3 times in {project}',
  'automations.needs.failuresMany': '{name} failed 3 times in {n} projects',
  'automations.needs.folderGone': '{project} was not found',
  'automations.needs.folderGoneLast':
    '{project} was not found, and it is the only project of {name}. Delete {name} or choose a folder.',
  'automations.needs.open': 'Open',
  'automations.needs.tryAgain': 'Try again',
  'automations.needs.chooseFolder': 'Choose folder',
  'automations.needs.removeHere': 'Remove it here',
  'automations.needs.review': 'Review',
  'automations.summary.running': '{n} running',
  'automations.summary.needYou': '{n} need you',
  'automations.bars.label': 'Last 14 days: {n} useful runs, {f} failures',
  'automations.detail.inProjects': 'In {n} projects',
  'automations.detail.stop': 'Stop',
  'automations.project.happened': 'What happened here',
  'automations.delete.title': 'Delete {name}?',
  'automations.delete.body':
    'It stops now and never runs again. Its run history and day counts are deleted. Its projects, their files and any session it started are kept.',
  'automations.delete.cancel': 'Cancel',
  'automations.delete.confirm': 'Delete',
  // "(phase 3's read-only message, moved)"
  'automations.readOnly': 'Automations are read-only.'
}

/** PRD §7.15 keys that a part phase 4 builds draws (spec, "What this phase builds of PRD §7"). */
const BUILT_FROM_DECK = [
  'automations.title',
  'automations.summary.quiet',
  'automations.find',
  'automations.new',
  'automations.newHere',
  'automations.needs.title',
  'automations.needs.signIn',
  'automations.needs.more',
  'automations.needs.copyCommand',
  'automations.state.running',
  'automations.state.paused',
  'automations.state.off',
  'automations.list.def',
  'automations.list.bySubject',
  'automations.list.byProject',
  'automations.list.useful',
  'automations.subject.prs',
  'automations.subject.upkeep',
  'automations.subject.alerts',
  'automations.subject.personal',
  'automations.caption',
  'automations.empty.title',
  'automations.empty.line',
  'automations.search.none',
  'automations.detail.didTitle',
  'automations.detail.quiet',
  'automations.detail.rule',
  'automations.detail.runNow',
  'automations.detail.offSince',
  'automations.form.when',
  'automations.form.whenHint',
  'automations.form.onlyIf',
  'automations.form.do',
  'automations.form.allowed',
  'automations.form.readOnly',
  'automations.form.act',
  'automations.form.actWarnLead',
  'automations.form.actWarn',
  'automations.form.more',
  'automations.form.missedRun',
  'automations.form.missedSkip',
  'automations.form.tellFailure',
  'automations.form.tellFound',
  'automations.form.estimate',
  'automations.form.create',
  'automations.update.row',
  'automations.update.why',
  'automations.update.keep',
  'automations.update.remove',
  'footer.automations.needYou'
]

/** Parts phase 4 does not build (NG-1, D-1): their keys arrive with their phase. */
const LATER_PREFIXES = [
  'automations.menu',
  'automations.bots',
  'automations.workers',
  'automations.worker',
  'automations.bot',
  'automations.ideas',
  'automations.ownedBy',
  'automations.needs.answer',
  'automations.needs.proposals',
  'automations.needs.confirmEnd',
  'automations.needs.confirmYes',
  'automations.needs.confirmNo',
  'automations.state.asleep',
  'automations.state.working',
  'automations.state.needsYou',
  'automations.state.stopped',
  'automations.state.finished',
  'automations.summary.working',
  'footer.automations.working'
]

type Dict = Record<string, unknown>

function lookup(dict: unknown, key: string): unknown {
  let node: unknown = dict
  for (const part of key.split('.')) {
    if (node === null || typeof node !== 'object') return undefined
    node = (node as Dict)[part]
  }
  return node
}

/** vue-i18n plural messages are "singular | plural"; the deck writes the last branch. */
const lastBranch = (msg: string): string => msg.split(' | ').at(-1) ?? msg
const placeholders = (msg: string): string[] =>
  [...new Set([...msg.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort()

/** The text between a heading and the next heading of the same or a higher level. */
function section(md: string, heading: string): string {
  const lines = md.split('\n')
  const start = lines.findIndex((l) => l.trim() === heading)
  if (start < 0) return ''
  const level = heading.match(/^#+/)?.[0].length ?? 0
  const end = lines.findIndex(
    (l, i) => i > start && /^#+ /.test(l) && (l.match(/^#+/)?.[0].length ?? 9) <= level
  )
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n')
}

interface DeckRow {
  english: string
  drawn: string
  phase: string
}

/** PRD §7.15's first table: `| \`key\` | English | Drawn | Phase |`. Later tables are notes. */
function copyDeck(): Map<string, DeckRow> {
  const rows = new Map<string, DeckRow>()
  const lines = section(PRD, '### 7.15 Copy deck').split('\n')
  const first = lines.findIndex((l) => l.startsWith('|'))
  const after = lines.findIndex((l, i) => i > first && !l.startsWith('|'))
  for (const line of lines.slice(first, after < 0 ? undefined : after)) {
    const cells = line.split('|').map((c) => c.trim())
    const key = cells[1]?.match(/^`([^`]+)`$/)?.[1]
    if (!key) continue
    rows.set(key, { english: cells[2] ?? '', drawn: cells[3] ?? '', phase: cells[4] ?? '' })
  }
  return rows
}

const DECK = copyDeck()

describe('copy deck', () => {
  it('every key of the phase 4 copy is in en.json with the spec’s English, and in pt-BR.json', () => {
    for (const [key, english] of Object.entries(PHASE4_COPY)) {
      const enValue = lookup(en, key)
      expect(typeof enValue, `en.json ${key}`).toBe('string')
      expect(lastBranch(enValue as string), `en.json ${key}`).toBe(english)
      const ptValue = lookup(ptBR, key)
      expect(typeof ptValue, `pt-BR.json ${key}`).toBe('string')
      expect((ptValue as string).trim().length, `pt-BR.json ${key}`).toBeGreaterThan(0)
      expect(placeholders(ptValue as string), `pt-BR.json ${key} placeholders`).toEqual(
        placeholders(enValue as string)
      )
    }
  })

  it('the spec states the English this test pins', () => {
    const table = section(SPEC, '#### Phase 4 copy')
    for (const [key, english] of Object.entries(PHASE4_COPY)) {
      if (key === 'automations.readOnly') continue // "(phase 3's read-only message, moved)"
      expect(table.includes(english), `spec Phase 4 copy has ${key}: ${english}`).toBe(true)
    }
    expect(lookup(en, 'scheduler.readOnly')).toBe(PHASE4_COPY['automations.readOnly'])
  })

  it('PRD §7.15 matches the phase 4 copy', () => {
    for (const [key, english] of Object.entries(PHASE4_COPY)) {
      const row = DECK.get(key)
      expect(row, `PRD §7.15 has a row for ${key}`).toBeDefined()
      expect(row!.english, `PRD §7.15 ${key}`).toBe(english)
      expect(row!.phase, `PRD §7.15 ${key} phase`).toBe('4')
    }
    // The phase 5 wording the phase 4 copy replaces is no longer the deck's English.
    const english = [...DECK.values()].map((r) => r.english).join('\n')
    expect(english).not.toContain('Checked GitHub {n} times')
    expect(english).not.toContain('It is not watching GitHub.')
    expect(DECK.get('automations.caption')?.english).not.toContain('Listening to GitHub')
  })

  it('every PRD §7.15 row names its phase, and every key can live in a JSON file', () => {
    expect(DECK.size).toBeGreaterThan(100)
    for (const [key, row] of DECK) {
      expect(['4', '5', '6', '7', '8'], `PRD §7.15 ${key} phase`).toContain(row.phase)
      expect(['yes', 'no'], `PRD §7.15 ${key} drawn`).toContain(row.drawn)
      // A key cannot be both a message and the parent of another key.
      for (const other of DECK.keys())
        expect(other.startsWith(key + '.'), `${key} is a message and a parent of ${other}`).toBe(
          false
        )
    }
  })

  it('every phase 4 row of PRD §7.15 is in both locale files with the deck’s English', () => {
    const phase4 = [...DECK].filter(([, r]) => r.phase === '4')
    expect(phase4.length).toBeGreaterThan(80)
    for (const [key, row] of phase4) {
      const enValue = lookup(en, key)
      expect(typeof enValue, `en.json ${key}`).toBe('string')
      expect(lastBranch(enValue as string), `en.json ${key}`).toBe(row.english)
      const ptValue = lookup(ptBR, key)
      expect(typeof ptValue, `pt-BR.json ${key}`).toBe('string')
      expect(placeholders(ptValue as string), `pt-BR.json ${key} placeholders`).toEqual(
        placeholders(enValue as string)
      )
    }
  })

  it('every §7.15 key a built part draws is a phase 4 row', () => {
    for (const key of BUILT_FROM_DECK) {
      expect(DECK.get(key)?.phase, `PRD §7.15 ${key}`).toBe('4')
      expect(typeof lookup(en, key), `en.json ${key}`).toBe('string')
      expect(typeof lookup(ptBR, key), `pt-BR.json ${key}`).toBe('string')
    }
  })

  it('keys of parts phase 4 does not build are not added yet', () => {
    for (const prefix of LATER_PREFIXES) {
      expect(lookup(en, prefix), `en.json ${prefix}`).toBeUndefined()
      expect(lookup(ptBR, prefix), `pt-BR.json ${prefix}`).toBeUndefined()
      for (const [key, row] of DECK)
        if (key === prefix || key.startsWith(prefix + '.'))
          expect(row.phase, `PRD §7.15 ${key}`).not.toBe('4')
    }
  })

  describe('design.md', () => {
    const icons = section(DESIGN, '### Key app icons')
    const takeover = section(DESIGN, '### Automations (takeover)')
    const pill = section(DESIGN, '### Automations footer pill (StatusFooter.vue)')
    const buttons = section(DESIGN, '### Buttons')
    const voice = section(DESIGN, '## 8. Voice & copy')

    it('§5 names the phase 4 icons', () => {
      for (const icon of ['workflow', 'repeat', 'hand'])
        expect(icons, `§5 Key app icons: ${icon}`).toMatch(new RegExp('^\\| `' + icon + '`', 'm'))
    })

    it('§6 "Automations (takeover)" replaces "Scheduler (takeover)" and draws the phase 4 parts', () => {
      expect(DESIGN).not.toMatch(/^### Scheduler \(takeover\)/m)
      expect(takeover.length).toBeGreaterThan(4000)
      for (const part of [
        '#### Frame',
        '#### Needs you',
        '#### Automations section',
        '#### 14-day bars',
        '#### First use, quiet, search',
        '#### Automation detail',
        '#### Project detail',
        '#### Automation dialog',
        '#### Trigger list',
        '#### Delete',
        '#### Motion',
        '#### Keyboard and accessibility',
        '#### Prompt field — skill mentions (`SchedulerPromptField.vue`)'
      ])
        expect(takeover, `Automations (takeover) has ${part}`).toContain(part)
      // The width steps of PRD §7.4.
      expect(takeover).toContain('1000 and under')
      expect(takeover).toContain('760 and under')
      // What phase 4 does not build leaves no gap (spec NG-1, D-1, D-2, NG-2).
      expect(takeover).toMatch(/no gap/i)
    })

    it('§6 "Buttons" records the 24 and 28 px takeover sizes', () => {
      expect(buttons).toMatch(/`xs`[^\n]*24/)
      expect(buttons).toMatch(/`sm`[^\n]*28/)
    })

    it('§6 footer: the Automations pill replaces the Scheduler pill', () => {
      expect(DESIGN).not.toMatch(/^### Scheduler footer pill/m)
      expect(pill).toContain('workflow')
      expect(pill).toContain('footer.automations.running')
      expect(pill).toContain('footer.automations.needYou')
    })

    it('§8 lists the words this feature does not use', () => {
      for (const word of [
        'cron',
        'tick',
        'payload',
        'precheck',
        'dedupe',
        'spawn',
        'idle',
        'hibernated',
        'agent'
      ])
        expect(voice, `§8 word list: ${word}`).toMatch(new RegExp('`' + word + '`'))
      expect(voice).toContain('Automations')
    })

    it('adds no colour token: every colour the phase 4 sections name is in themes.css', () => {
      const declared = new Set([...THEMES.matchAll(/(--color-[a-z0-9-]+)\s*:/g)].map((m) => m[1]))
      const named = new Set([...(takeover + pill).matchAll(/--color-[a-z0-9-]+/g)].map((m) => m[0]))
      expect(named.size).toBeGreaterThan(8)
      for (const token of named) expect(declared.has(token), `${token} in themes.css`).toBe(true)
    })
  })

  it('ui/Button offers the 24 and 28 px sizes design.md records', () => {
    expect(BUTTON).toMatch(/size\?: 'md' \| 'sm' \| 'xs' \| 'icon'/)
    const rule = (cls: string): string =>
      BUTTON.match(new RegExp(`\\.${cls} \\{([^}]*)\\}`))?.[1] ?? ''
    expect(rule('btn-sm')).toMatch(/height: 28px/)
    expect(rule('btn-xs')).toMatch(/height: 24px/)
    expect(rule('btn-xs')).toMatch(/font-size: 11\.5px/)
  })
})
