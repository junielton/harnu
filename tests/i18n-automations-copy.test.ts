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
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, it, expect } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import { BOT_REFUSAL_ENGLISH, BOT_SANDBOX_ENGLISH } from '../src/main/bots/bot-sessions'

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
  // Rewritten by phase 5 (S-7): the screen runs on events now.
  'automations.caption':
    'Runs on the clock and on GitHub, session, mission, card and file events. Nothing runs while Harnu is closed.',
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
  'automations.ideas',
  'automations.ownedBy',
  'automations.needs.answer',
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
      // The phase 4 spec pins the phase 4 caption; phase 5 rewrote it (PRD §7.15, the rewrite table).
      if (key === 'automations.caption') continue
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
    expect(DECK.get('automations.caption')?.english).not.toContain('Events come later')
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

  /**
   * Delta 1: the sentences `describeAutomation` draws (spec "The rule" and "{when} · {where}"),
   * rebuilt from keys only, word for word as the mockup draws them. Every key here is a phase 4 row
   * of PRD §7.15 and design.md maps each sentence shape to its key.
   */
  describe('describeAutomation sentences', () => {
    const RULE_KEYS = [
      'row',
      'list',
      'listItem',
      ...[0, 1, 2, 3, 4, 5, 6].map((d) => `day.${d}`),
      ...[0, 1, 2, 3, 4, 5, 6].map((d) => `dayLead.${d}`),
      'lead.everyDay',
      'lead.weekdays',
      'lead.weekends',
      'lead.days',
      'on.weekdays',
      'on.weekends',
      'on.days',
      'everyMinutes',
      'everyHours',
      'everyMinutesOn',
      'everyHoursOn',
      'leadMinutes',
      'leadHours',
      'at',
      'timesADay',
      'timesADayAll',
      'between',
      'runsOn',
      'effort.low',
      'effort.medium',
      'effort.high',
      'effort.xhigh',
      'effort.max',
      'act'
    ].map((k) => `automations.rule.${k}`)

    const make = (locale: 'en' | 'pt-BR') =>
      createI18n({ legacy: false, locale, messages: { en, 'pt-BR': ptBR } as never }).global.t

    /** The same composition `describeAutomation` does, with keys only. */
    function sentences(locale: 'en' | 'pt-BR'): Record<string, string> {
      const t = make(locale)
      const r = (k: string, named: Record<string, unknown> = {}, n?: number): string =>
        n === undefined ? t(`automations.rule.${k}`, named) : t(`automations.rule.${k}`, named, n)
      const list = (items: string[]): string =>
        items.length < 2
          ? (items[0] ?? '')
          : r('list', {
              items: items
                .slice(1, -1)
                .reduce((acc, next) => r('listItem', { items: acc, next }), items[0]),
              last: items.at(-1)
            })
      const weekdays = r('lead.weekdays')
      return {
        everyTen: r('everyMinutes', { n: 10 }),
        everyHour: r('everyHours', { n: 1 }, 1),
        everyTwoHours: r('everyHours', { n: 2 }, 2),
        everyDayAt: r('at', { lead: r('lead.everyDay'), times: '07:00' }),
        mondaysAt: r('at', { lead: r('lead.days', { days: r('dayLead.1') }), times: '09:00' }),
        sundaysAt: r('at', { lead: r('lead.days', { days: r('dayLead.0') }), times: '09:00' }),
        weekdaysAt: r('at', { lead: weekdays, times: '18:00' }),
        weekdaysAtThree: r('at', { lead: weekdays, times: list(['08:30', '13:00', '18:00']) }),
        weekdaysThreeTimes: r('timesADay', { lead: weekdays, n: 3 }),
        weekdaysEvery30: r('leadMinutes', { lead: weekdays, n: 30 }),
        every30OnWeekdays: r('everyMinutesOn', { n: 30, on: r('on.weekdays') }),
        every30OnNamed: r('everyMinutesOn', {
          n: 30,
          on: r('on.days', { days: list([r('day.1'), r('day.4')]) })
        }),
        between: r('between', { from: '09:00', to: '18:00' }),
        runsOn: r('runsOn', { model: 'sonnet', effort: r('effort.high'), n: 20 }, 20),
        runsOnXhigh: r('runsOn', { model: 'opus', effort: r('effort.xhigh'), n: 20 }, 20),
        runsOnMax: r('runsOn', { model: 'opus', effort: r('effort.max'), n: 1 }, 1),
        every2HoursOnWeekdays: r('everyHoursOn', { n: 2, on: r('on.weekdays') }, 2),
        every30OnWeekends: r('everyMinutesOn', { n: 30, on: r('on.weekends') }),
        everyHourOnNamed: r(
          'everyHoursOn',
          {
            n: 1,
            on: r('on.days', { days: list([r('day.1'), r('day.3'), r('day.5')]) })
          },
          1
        ),
        rowEvery30Weekends: r('leadMinutes', { lead: r('lead.weekends'), n: 30 }),
        rowEvery2HoursWeekdays: r('leadHours', { lead: weekdays, n: 2 }, 2),
        act: r('act'),
        rowTwoProjects: t('automations.rule.row', {
          when: r('at', { lead: r('lead.days', { days: r('dayLead.1') }), times: '09:00' }),
          where: t('automations.list.projects', { n: 2 })
        }),
        rowOneProject: t('automations.rule.row', {
          when: r('at', { lead: r('lead.everyDay'), times: '07:00' }),
          where: 'infra'
        })
      }
    }

    it('every rule key is in en.json and pt-BR.json with the same placeholders', () => {
      for (const key of RULE_KEYS) {
        const english = lookup(en, key)
        const portuguese = lookup(ptBR, key)
        expect(typeof english, `en.json ${key}`).toBe('string')
        expect(typeof portuguese, `pt-BR.json ${key}`).toBe('string')
        expect(placeholders(portuguese as string), `pt-BR.json ${key} placeholders`).toEqual(
          placeholders(english as string)
        )
      }
    })

    it('the keys rebuild the mockup’s sentences word for word', () => {
      expect(sentences('en')).toEqual({
        everyTen: 'Every 10 minutes',
        everyHour: 'Every hour',
        everyTwoHours: 'Every 2 hours',
        everyDayAt: 'Every day at 07:00',
        mondaysAt: 'Mondays at 09:00',
        sundaysAt: 'Sundays at 09:00',
        weekdaysAt: 'Weekdays at 18:00',
        weekdaysAtThree: 'Weekdays at 08:30, 13:00 and 18:00',
        weekdaysThreeTimes: 'Weekdays, 3 times a day',
        weekdaysEvery30: 'Weekdays, every 30 minutes',
        every30OnWeekdays: 'Every 30 minutes, on weekdays',
        every30OnNamed: 'Every 30 minutes, on Mondays and Thursdays',
        between: 'Between 09:00 and 18:00',
        runsOn: 'sonnet, high effort, up to 20 minutes',
        runsOnXhigh: 'opus, extra high effort, up to 20 minutes',
        runsOnMax: 'opus, max effort, up to 1 minute',
        every2HoursOnWeekdays: 'Every 2 hours, on weekdays',
        every30OnWeekends: 'Every 30 minutes, on weekends',
        everyHourOnNamed: 'Every hour, on Mondays, Wednesdays and Fridays',
        rowEvery30Weekends: 'Weekends, every 30 minutes',
        rowEvery2HoursWeekdays: 'Weekdays, every 2 hours',
        act: 'Make changes without asking you',
        rowTwoProjects: 'Mondays at 09:00 · 2 projects',
        rowOneProject: 'Every day at 07:00 · infra'
      })
    })

    it('every Portuguese sentence is filled in, with no brace or English left', () => {
      for (const [name, text] of Object.entries(sentences('pt-BR'))) {
        expect(text, name).not.toMatch(/[{}]|automations\./)
        expect(text, name).not.toMatch(/\b(Every|Weekdays|Mondays|times a day|effort|and)\b/)
      }
    })

    it('every rule key is a phase 4 row of PRD §7.15 with the en.json English', () => {
      for (const key of RULE_KEYS) {
        const row = DECK.get(key)
        expect(row, `PRD §7.15 row ${key}`).toBeDefined()
        expect(row?.phase, `${key} phase`).toBe('4')
        expect(row?.english, `${key} English`).toBe(
          lastBranch(lookup(en, key) as string).replaceAll('|', '\\|')
        )
      }
    })

    it('design.md maps each sentence shape to its key', () => {
      const table = section(DESIGN, '#### Rule sentences (`describeAutomation`)')
      expect(
        table.length,
        'design.md "#### Rule sentences (`describeAutomation`)"'
      ).toBeGreaterThan(800)
      for (const key of RULE_KEYS.filter((k) => !/\.(day|dayLead)\.\d$/.test(k)))
        expect(table, `design.md names ${key}`).toContain(
          '`' + key.replace('automations.', '') + '`'
        )
      for (const text of [
        'Weekdays, every 30 minutes',
        'Every 30 minutes, on weekdays',
        'Weekdays at 08:30, 13:00 and 18:00',
        'Weekdays, 3 times a day'
      ])
        expect(table).toContain(text)
    })

    it('design.md has a line for each interval shape: every day, and on chosen days', () => {
      const table = section(DESIGN, '#### Rule sentences (`describeAutomation`)')
      for (const text of [
        'Interval, every day',
        'Interval, chosen days',
        'Every 30 minutes, on weekdays',
        'Every 2 hours, on Mondays and Thursdays'
      ])
        expect(table, `design.md interval shapes mention ${text}`).toContain(text)
      // The days follow the times trigger's summary, and the four interval keys are used now.
      expect(table).not.toMatch(/stay unused|have no wording|has no days/)
    })

    it('design.md says how the dialog shows an effort of xhigh or max', () => {
      const dialog = section(DESIGN, '#### Automation dialog')
      expect(dialog.length, 'design.md "#### Automation dialog"').toBeGreaterThan(800)
      for (const needle of ['xhigh', 'max', 'form.effortXhigh', 'form.effortMax', 'selected'])
        expect(dialog, `automation dialog mentions ${needle}`).toContain(needle)
    })
  })

  describe('effort beyond the dialog’s three', () => {
    const t = (locale: 'en' | 'pt-BR') =>
      createI18n({ legacy: false, locale, messages: { en, 'pt-BR': ptBR } as never }).global.t
    const FORM_KEYS = ['automations.form.effortXhigh', 'automations.form.effortMax']

    it('the dialog has a label for an effort it keeps selected: xhigh and max', () => {
      for (const key of FORM_KEYS) {
        expect(typeof lookup(en, key), `en.json ${key}`).toBe('string')
        expect(typeof lookup(ptBR, key), `pt-BR.json ${key}`).toBe('string')
      }
      expect(t('en')('automations.form.effortXhigh')).toBe('Extra high')
      expect(t('en')('automations.form.effortMax')).toBe('Max')
    })

    it('the form labels are phase 4 rows of PRD §7.15 with the en.json English', () => {
      for (const key of FORM_KEYS) {
        const row = DECK.get(key)
        expect(row, `PRD §7.15 row ${key}`).toBeDefined()
        expect(row?.phase, `${key} phase`).toBe('4')
        expect(row?.english, `${key} English`).toBe(lookup(en, key))
      }
    })

    it('Portuguese words for them follow the words for low, medium and high', () => {
      const pt = t('pt-BR')
      expect(pt('automations.rule.effort.xhigh')).toBe('extra alto')
      expect(pt('automations.rule.effort.max')).toBe('máximo')
      expect(pt('automations.form.effortXhigh')).toBe('Extra alto')
      expect(pt('automations.form.effortMax')).toBe('Máximo')
    })
  })

  it('design.md §6 specifies the By project / By subject switch and who builds it', () => {
    const sw = section(DESIGN, '#### Grouping switch')
    expect(sw.length, 'design.md "#### Grouping switch"').toBeGreaterThan(600)
    for (const needle of [
      '24',
      '22',
      '--radius-sm',
      '--color-border-2',
      '--color-text-3',
      '--color-surface-2',
      'aria-pressed',
      'role="group"',
      '←',
      'focus',
      '2 px',
      'S-4'
    ])
      expect(sw, `grouping switch mentions ${needle}`).toContain(needle)
  })
})

/**
 * Automations phase 8 (AC-28): from its slice S-3 on, every phase 8 string the app uses is in both
 * locale files with the deck's English. Used means written out in the source, or one of the refusals
 * main picks by key (`automations.bot.${key}`).
 */
describe('bots', () => {
  const SRC = resolve(ROOT, 'src')
  const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.(ts|vue)$/.test(f))
    .map((f) => readFileSync(join(SRC, f), 'utf8'))
  const phase8 = [...DECK].filter(([, row]) => row.phase === '8').map(([key]) => key)
  const flat = (node: unknown, at: string): string[] =>
    typeof node === 'object' && node !== null
      ? Object.entries(node).flatMap(([k, v]) => flat(v, at ? `${at}.${k}` : k))
      : [at]
  const refusals = { ...BOT_REFUSAL_ENGLISH, ...BOT_SANDBOX_ENGLISH }

  const used = new Set([
    ...Object.keys(refusals).map((k) => `automations.bot.${k}`),
    ...phase8.filter((key) => sources.some((s) => new RegExp(`['"\`]${key}['"\`]`).test(s))),
    // Written out, whether the deck has it or not.
    ...sources.flatMap((s) =>
      [...s.matchAll(/['"`](automations\.bots?\.[\w.]*\w)['"`]/g)].map((m) => m[1])
    )
  ])

  it('every phase 8 string the app uses is the deck’s, in both locale files', () => {
    expect(used.size).toBeGreaterThanOrEqual(10)
    for (const key of used) {
      const row = DECK.get(key)
      expect(row, `PRD §7.15 row ${key}`).toBeDefined()
      const value = lookup(en, key)
      const pt = lookup(ptBR, key)
      expect(typeof pt, `pt-BR.json ${key}`).toBe('string')
      // Only a string that counts may have a singular: "singular | plural", the deck writes the plural.
      const counts = row!.english.includes('{n}')
      const counted = counts && [value, pt].some((m) => String(m).includes(' | '))
      expect(counted ? lastBranch(String(value)) : value, `en.json ${key}`).toBe(row!.english)
      for (const [file, message] of Object.entries({ 'en.json': value, 'pt-BR.json': pt })) {
        const branches = String(message).split(' | ')
        expect(branches, `${file} ${key}`).toHaveLength(counted ? 2 : 1)
        for (const branch of branches) {
          expect(placeholders(branch), `${file} ${key}`).toEqual(placeholders(row!.english))
        }
      }
    }
  })

  it('what is in the locale files is the deck’s too, and is used', () => {
    for (const key of flat(lookup(en, 'automations.bot'), 'automations.bot')) {
      expect(DECK.get(key)?.english, `PRD §7.15 row ${key}`).toBe(lookup(en, key))
      expect(used, `${key} is used`).toContain(key)
    }
  })

  it('what main prints in a terminal is the same English', () => {
    for (const [key, english] of Object.entries(refusals))
      expect(DECK.get(`automations.bot.${key}`)?.english, key).toBe(english)
  })
})
