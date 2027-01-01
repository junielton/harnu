import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dropEndedDecisions } from '../src/main/mcp/handoff-core'
import {
  HANDOFF_MAX_CHARS,
  NOTES_END,
  branchWords,
  deriveHandoff,
  handoffLabelsFor,
  lastConclusionFromDigest,
  lastSessionFromDigest,
  pickBootPage,
  pickNext,
  rankDecisions,
  renderBootBlock,
  type HandoffInput,
  type HandoffLabels,
  type NextSources
} from '../src/main/mcp/handoff-core'
import { parseEntries } from '../src/main/mcp/memory-entries'
import { renderDigest } from '../src/main/mcp/digest-core'
import { emptyFacts } from '../src/main/mcp/digest-transcript'
import { buildMemoryWrite } from '../src/main/mcp/memory-core'
import { findViolations } from '../scripts/ci/english-gate-core.mjs'

const root = (path: string): string => fileURLToPath(new URL(`../${path}`, import.meta.url))
const read = (path: string): string => readFileSync(root(path), 'utf8')
const labelFile = (locale: string): Record<string, string> =>
  JSON.parse(read(`src/main/handoff-labels/${locale}.json`)) as Record<string, string>

const SESSION = '7d2ce4e5-af5f-48d9-b20c-ade2f1608e8c'
const PAGE = 'sessions/2026-12-23-7d2ce4e5'

function full(over: Partial<HandoffInput> = {}): HandoffInput {
  return {
    now: '2026-12-23T15:02:11.000Z',
    sessionId: SESSION,
    ...handoffLabelsFor('en'),
    branch: {
      name: 'card/PROJ-231-read-handoff',
      base: 'card/PROJ-230-wave-1',
      ahead: 3,
      uncommitted: 2,
      lastCommit: {
        shortHash: '3a4d73a',
        subject: 'docs(adr): add the decision record',
        at: '2026-12-23T13:01:00.000Z'
      }
    },
    pr: {
      number: 187,
      title: 'Memory read handoff spec',
      state: 'open',
      ci: 'green',
      observedAt: '2026-12-23T14:58:30.000Z'
    },
    files: [
      { path: 'docs/specs/handoff/spec.md', added: 412, deleted: 0 },
      { path: 'src/main/memory-handoff.ts', added: 10, deleted: 4 }
    ],
    next: {
      text: 'Mission mnt-0a1b2c3d step stp-4: Write the handoff spec · you: review the builder check',
      source: 'mission'
    },
    lastSession: {
      conclusion: 'The derivation is in place and the bench passes.',
      questions: ['Should the notes cap grow?'],
      page: PAGE
    },
    questions: [
      {
        id: 'D-2',
        text: 'Inject for agent-dispatched sessions?',
        origin: 'spec 2026-11-04-handoff, open'
      }
    ],
    failed: [{ text: 'Reverted `1a2b3c4` feat(memory): inject through argv', ref: '1a2b3c4' }],
    decisions: [{ id: 'e-1a2b3c4d', text: 'Handoff is derived boot state' }],
    inFlight: [
      { branch: 'card/PROJ-232-benchmark', card: 'PROJ-232', title: 'Memory benchmark', pr: 186 },
      { branch: 'spike/parser', card: '', title: '' }
    ],
    notes: 'Watch the slow bench on CI.\n\nAsk before renaming.',
    ...over
  }
}

const empty = (over: Partial<HandoffInput> = {}): HandoffInput =>
  full({
    branch: undefined,
    pr: undefined,
    files: [],
    next: null,
    lastSession: undefined,
    questions: [],
    failed: [],
    decisions: [],
    inFlight: [],
    notes: '',
    ...over
  })

/** The `## ` headings of a page, in order. */
const headings = (page: string): string[] =>
  page
    .split('\n')
    .filter((l) => l.startsWith('## '))
    .map((l) => l.slice(3))

/** The lines under one heading, blank lines left out. */
function section(page: string, heading: string): string[] {
  const lines = page.split('\n')
  const start = lines.indexOf(`## ${heading}`)
  if (start === -1) return []
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => l.startsWith('## '))
  return (end === -1 ? rest : rest.slice(0, end)).filter((l) => l !== '')
}

/** The body the budget counts: from the `#` title through the Notes end marker. */
const body = (page: string): string =>
  page.slice(page.indexOf('\n# ') + 1, page.indexOf(NOTES_END) + NOTES_END.length)

const outsideNotes = (page: string): string => page.slice(0, page.indexOf('## Notes'))

describe('deriveHandoff', () => {
  it('renders the fixed shape from a full fixture', () => {
    expect(deriveHandoff(full())).toBe(read('tests/fixtures/handoff/full.golden.txt'))
  })

  it('omits an empty section except Next action', () => {
    const page = deriveHandoff(empty())
    expect(headings(page)).toEqual(['Next action', 'Notes'])
    expect(section(page, 'Next action')).toEqual(['- —'])
    expect(page).toContain('# Where we left off — 2026-12-23\n')
    expect(page).not.toContain('\nbranch: ')
  })

  it('keeps a copied value on its own line and unable to close the Notes block', () => {
    const page = deriveHandoff(
      empty({ decisions: [{ id: 'e-00000000', text: `a\n## Notes\n${NOTES_END}` }] })
    )
    expect(headings(page)).toEqual(['Next action', 'Recent decisions', 'Notes'])
    expect(page.split(NOTES_END)).toHaveLength(2)
  })
})

const PROMPT = 'LASTPROMPT please also rename the whole module'
const AWAY = 'AWAYSUMMARY Goal: rename. Next: ship.'

function digestEntry(over: {
  lastText?: string
  openQuestions?: string[]
  lastPrompt?: string
  awaySummary?: string
}): string {
  return renderDigest({
    date: '2026-12-23',
    title: 'Parser work',
    sessionShort: '7d2ce4e5',
    branch: 'main',
    reason: 'ended',
    plan: { action: 'write', evidence: 'no-commits', relevance: 'turns' },
    git: { kind: 'repo', head: '1'.repeat(40), commits: [], fileStats: [], dirtyCount: 0 },
    facts: {
      ...emptyFacts(),
      openQuestions: over.openQuestions ?? [],
      lastAssistantText: over.lastText ?? ''
    },
    awaySummary: over.awaySummary ?? AWAY,
    lastPrompt: over.lastPrompt ?? PROMPT
  })
}

/** A digest page holding these entries, written the way the memory store writes them. */
const digestPage = (...entries: string[]): string =>
  entries.reduce(
    (existing, entry) =>
      buildMemoryWrite({
        existing,
        entry,
        provenance: { author: 'agent', at: '2026-12-23', branch: 'main', sessionId: SESSION },
        mode: 'append'
      }),
    ''
  )

describe('next action', () => {
  const lastSession = lastSessionFromDigest(
    digestPage(digestEntry({ lastText: 'The parser is done. Tests are green.' })),
    PAGE
  )
  const pr = (ci: 'red' | 'running' | 'green'): NextSources['pr'] => ({
    number: 187,
    title: 'Memory read handoff spec',
    state: 'open',
    ci,
    observedAt: '2026-12-23T14:58:30.000Z'
  })
  const all: NextSources = {
    mission: { id: 'mnt-0a1b2c3d', step: 'stp-4', title: 'Write the spec', ask: 'review it' },
    card: { slug: 'PROJ-231', line: 'Run the blind check' },
    pr: pr('red'),
    uncommitted: 2,
    lastSession
  }
  const rungs: [string, NextSources, string, string][] = [
    ['mission', all, 'mission', 'Mission mnt-0a1b2c3d step stp-4: Write the spec · you: review it'],
    ['card', { ...all, mission: undefined }, 'card', 'Run the blind check (card PROJ-231)'],
    [
      'red PR',
      { ...all, mission: undefined, card: undefined },
      'pr',
      'PR #187 Memory read handoff spec: CI red'
    ],
    [
      'running PR',
      { ...all, mission: undefined, card: undefined, pr: pr('running') },
      'pr',
      'PR #187 Memory read handoff spec: CI running'
    ],
    [
      'uncommitted',
      { ...all, mission: undefined, card: undefined, pr: pr('green') },
      'uncommitted',
      '2 uncommitted files'
    ],
    // A PR that is no longer open has no checks left to act on.
    [
      'merged PR with red CI',
      { ...all, mission: undefined, card: undefined, pr: { ...pr('red')!, state: 'merged' } },
      'uncommitted',
      '2 uncommitted files'
    ],
    [
      'closed PR with running CI',
      { ...all, mission: undefined, card: undefined, pr: { ...pr('running')!, state: 'closed' } },
      'uncommitted',
      '2 uncommitted files'
    ]
  ]

  it('next action follows the priority and never copies a prompt', () => {
    const { labels } = handoffLabelsFor('en')
    for (const [name, sources, source, text] of rungs) {
      expect(pickNext(sources, labels), name).toEqual({ source, text })
      const page = deriveHandoff(
        full({ next: pickNext(sources, labels), lastSession: sources.lastSession, notes: '' })
      )
      expect(section(page, 'Next action'), name).toEqual([`- ${text}`])
      expect(outsideNotes(page), name).not.toContain('LASTPROMPT')
      expect(outsideNotes(page), name).not.toContain('AWAYSUMMARY')
    }
    expect(pickNext({ uncommitted: 0 }, labels)).toBeNull()
  })

  it.each([
    ['en', '1 uncommitted file', '2 uncommitted files'],
    ['pt-BR', '1 arquivo sem commit', '2 arquivos sem commit']
  ])('counts one file in the singular, %s', (locale, one, two) => {
    const handoff = handoffLabelsFor(locale)
    const branch = full().branch!
    for (const [uncommitted, said] of [
      [1, one],
      [2, two]
    ] as const) {
      expect(pickNext({ uncommitted }, handoff.labels)?.text).toBe(said)
      const page = deriveHandoff(full({ ...handoff, branch: { ...branch, uncommitted } }))
      expect(page).toContain(` · ${said}\n`)
    }
  })
})

describe('labels', () => {
  const headingKeys = [
    'branch',
    'pullRequest',
    'filesTouched',
    'nextAction',
    'lastSession',
    'openQuestions',
    'failedApproaches',
    'recentDecisions',
    'branchesInFlight',
    'notes'
  ]

  it('labels follow the app locale', () => {
    const en = labelFile('en')
    const pt = labelFile('pt-BR')
    expect(Object.keys(pt).sort()).toEqual(Object.keys(en).sort())
    for (const [locale, file] of [
      ['en', en],
      ['pt-BR', pt]
    ] as const) {
      const page = deriveHandoff(full(handoffLabelsFor(locale)))
      expect(page).toContain(`\nlocale: ${locale}\n`)
      expect(headings(page)).toEqual(headingKeys.map((k) => file[k]))
      expect(page).toContain(`\n# ${file.title} — `)
      for (const k of ['base', 'commitsAhead', 'uncommitted', 'lastKnown', 'hoursAgo'])
        expect(page, `${locale} ${k}`).toContain(file[k])
    }
    const br = handoffLabelsFor('pt-BR')
    const committed = (at: string): string =>
      deriveHandoff(
        full({
          ...br,
          branch: { ...full().branch!, lastCommit: { shortHash: '3a4d73a', subject: 's', at } }
        })
      )
    const recent = committed('2026-12-23T14:32:11.000Z')
    expect(recent).toContain(`${pt.last} \`3a4d73a\``)
    expect(recent).toContain(`(30 ${pt.minAgo})`)
    expect(committed('2026-12-01T15:02:11.000Z')).toContain(`(22 ${pt.daysAgo})`)
    const asked = pickNext(
      {
        uncommitted: 0,
        mission: { id: 'mnt-0a1b2c3d', step: 'stp-4', title: 'Spec', ask: 'ASK' }
      },
      br.labels
    )
    expect(deriveHandoff(full({ ...br, next: asked }))).toContain(` · ${pt.you} ASK`)

    expect(handoffLabelsFor('xx').locale).toBe('en')
    expect(handoffLabelsFor('xx').labels as HandoffLabels).toEqual(en)

    const portuguese = `// n\u00e3o fa\u00e7a isso\n`
    const scan = (path: string): unknown[] => findViolations([{ path, text: portuguese }])
    expect(scan('src/main/handoff-labels/pt-BR.json')).toEqual([])
    expect(scan('src/main/handoff-labels/en.json')).toHaveLength(1)
    expect(scan('src/main/mcp/handoff-core.ts')).toHaveLength(1)
  })
})

describe('budget', () => {
  const rows = <T>(n: number, row: (i: number) => T): T[] =>
    Array.from({ length: n }, (_, i) => row(i))
  const heavy = (notes: number): HandoffInput =>
    full({
      files: rows(20, (i) => ({
        path: `src/${'f'.repeat(90)}${i}.ts`,
        added: 3,
        deleted: 1
      })),
      questions: rows(6, (i) => ({ id: `D-${i}`, text: 'q'.repeat(400), origin: 'session' })),
      failed: rows(4, (i) => ({ text: `Reverted \`abc000${i}\` ${'f'.repeat(120)}`, ref: '' })),
      decisions: rows(6, (i) => ({ id: `e-0000000${i}`, text: 'd'.repeat(120) })),
      inFlight: rows(6, (i) => ({ branch: `feat/${'b'.repeat(120)}-${i}`, card: '', title: '' })),
      notes: 'n'.repeat(notes)
    })

  /** How far down the F-4 overflow order a page went. */
  function stage(page: string): boolean[] {
    const has = (h: string): boolean => headings(page).includes(h)
    const rowsOf = (h: string): number => section(page, h).length
    return [
      !has('Branches in flight'),
      !has('Recent decisions'),
      !has('Failed approaches'),
      !has('Last session'),
      rowsOf('Files touched') === 5,
      rowsOf('Open questions') === 2,
      body(page)
        .split('\n')
        .filter((l) => !/^n+$/.test(l))
        .every((l) => l.length <= 160)
    ]
  }

  it('overflow shrinks in order and keeps the head', () => {
    const uncut = deriveHandoff(heavy(0))
    expect(section(uncut, 'Files touched')).toHaveLength(15)
    expect(section(uncut, 'Open questions')).toHaveLength(5)
    expect(section(uncut, 'Failed approaches')).toHaveLength(3)
    expect(section(uncut, 'Recent decisions')).toHaveLength(5)
    expect(section(uncut, 'Branches in flight')).toHaveLength(5)

    const seen: number[] = []
    for (let notes = 0; notes <= 5_400; notes += 50) {
      const page = deriveHandoff(heavy(notes))
      expect(body(page).length, `notes ${notes}`).toBeLessThanOrEqual(HANDOFF_MAX_CHARS)
      for (const h of ['Branch', 'Pull request', 'Next action', 'Notes'])
        expect(headings(page), `notes ${notes}`).toContain(h)
      expect(page).toContain('\n# Where we left off — ')
      const flags = stage(page)
      const depth = flags.includes(false) ? flags.indexOf(false) : flags.length
      // Nothing later in the order is cut while an earlier step has not been taken.
      expect(flags.slice(depth).some(Boolean), `notes ${notes}: ${flags.join()}`).toBe(false)
      seen.push(depth)
    }
    expect(seen).toEqual([...seen].sort((a, b) => a - b))
    // Every step of the order was observed on its own, from nothing cut to all seven taken.
    expect([...new Set(seen)]).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  })

  it('cuts the text of a borrowed question, never its age, at the last overflow step', () => {
    const input = heavy(5_400)
    const at = new Date(Date.parse(input.now) - 2 * 3_600_000).toISOString()
    const question = 'q'.repeat(400)
    const page = deriveHandoff({
      ...input,
      questions: [],
      next: { text: question, source: 'session', at },
      lastSession: { conclusion: '', questions: [question], page: 'sessions/s', at }
    })
    for (const heading of ['Next action', 'Open questions']) {
      const [row] = section(page, heading)
      expect(row, heading).toMatch(/… · 2 h ago$/)
      expect(row.length, heading).toBe(160)
    }
  })

  it('cuts the title too at the last overflow step', () => {
    const long = { ...heavy(5_400), branch: { ...full().branch!, name: `feat/${'t'.repeat(300)}` } }
    const title = deriveHandoff(long)
      .split('\n')
      .find((l) => l.startsWith('# '))!
    expect(title.length).toBeLessThanOrEqual(160)
  })
})

/** A `decisions.md` with one entry per row, oldest first. */
function decisions(
  rows: {
    id: string
    title: string
    validFrom: string
    watches?: string[]
    supersededBy?: string
  }[]
): string {
  return rows.reduce(
    (existing, r) =>
      buildMemoryWrite({
        existing,
        entry: r.title,
        meta: {
          id: r.id,
          validFrom: r.validFrom,
          ...(r.watches ? { watches: r.watches } : {}),
          ...(r.supersededBy ? { supersededBy: r.supersededBy } : {})
        },
        provenance: { author: 'agent', at: r.validFrom },
        mode: 'append'
      }),
    '# Decisions\n'
  )
}

describe('recent decisions', () => {
  it('recent decisions by watches and path overlap', () => {
    const page = decisions([
      { id: 'e-00000001', title: 'Path watch', validFrom: '2026-01-01', watches: ['src/main/'] },
      { id: 'e-00000002', title: 'Word watch', validFrom: '2026-02-01', watches: ['handoff'] },
      {
        id: 'e-00000003',
        title: 'Replaced',
        validFrom: '2026-12-01',
        watches: ['handoff'],
        supersededBy: 'e-00000004'
      },
      { id: 'e-00000004', title: 'Unwatched new', validFrom: '2026-12-02' },
      { id: 'e-00000005', title: 'Elsewhere', validFrom: '2026-12-03', watches: ['billing'] },
      { id: 'e-00000006', title: 'Old', validFrom: '2025-01-01' },
      { id: 'e-00000007', title: 'Middle', validFrom: '2026-06-01' }
    ])
    const topics = branchWords('card/PROJ-231-spec-u2-read-handoff')
    expect(topics).toEqual(['proj', 'spec', 'read', 'handoff'])
    const rank = (text: string, paths: string[]): ReturnType<typeof rankDecisions> =>
      rankDecisions(
        parseEntries(text).map((e) => ({ ...e, page: 'decisions' })),
        new Set(),
        { paths, topics }
      )
    const ranked = rank(page, ['src/main/mcp/handoff-core.ts'])
    expect(ranked.map((d) => d.id)).toEqual([
      'e-00000002',
      'e-00000001',
      'e-00000005',
      'e-00000004',
      'e-00000007'
    ])
    expect(ranked[0].text).toBe('Word watch')
    expect(rank('', [])).toEqual([])
  })
})

describe('last session', () => {
  const long = `${'The migration ran and every table kept its rows. '.repeat(12)}Done.`

  it('last session comes from the digest and never from a prompt', () => {
    const { labels } = handoffLabelsFor('en')
    const page = digestPage(
      digestEntry({ lastText: 'An earlier digest of this day.', openQuestions: ['Old one?'] }),
      digestEntry({
        lastText: long,
        openQuestions: ['Should the old table go?', 'Keep the flag?']
      })
    )
    const lastSession = lastSessionFromDigest(page, PAGE)
    expect(lastSession).toEqual({
      conclusion: long,
      questions: ['Should the old table go?', 'Keep the flag?'],
      page: PAGE
    })

    const next = pickNext({ uncommitted: 0, lastSession }, labels)
    expect(next).toEqual({ source: 'session', text: '"Should the old table go?"' })
    const out = deriveHandoff(empty({ lastSession, next }))
    expect(headings(out)).toEqual(['Next action', 'Last session', 'Open questions', 'Notes'])
    const [quote] = section(out, 'Last session')
    const quoted = quote.slice(2, quote.indexOf(' ([['))
    expect(quoted.length).toBeLessThanOrEqual(300)
    expect(long.startsWith(quoted.replace(/…$/, ''))).toBe(true)
    expect(long[quoted.replace(/…$/, '').length]).toBe(' ')
    expect(quote).toContain(`([[${PAGE}]])`)
    expect(section(out, 'Open questions')).toEqual([
      '- Should the old table go? (session)',
      '- Keep the flag? (session)'
    ])
    expect(out).not.toContain('LASTPROMPT')
    expect(out).not.toContain('AWAYSUMMARY')
    expect(out).not.toContain('Old one?')

    const noQuestions = lastSessionFromDigest(digestPage(digestEntry({ lastText: long })), PAGE)
    expect(pickNext({ uncommitted: 0, lastSession: noQuestions }, labels)).toEqual({
      source: 'session',
      text: '"The migration ran and every table kept its rows."'
    })
    const oneSentence = pickNext(
      { uncommitted: 0, lastSession: { conclusion: 'w'.repeat(400), questions: [], page: PAGE } },
      labels
    )
    expect(oneSentence!.text.length).toBeLessThanOrEqual(160)

    // A digest with neither a last message nor a question gives no section.
    expect(lastSessionFromDigest(digestPage(digestEntry({})), PAGE)).toBeUndefined()
    expect(lastSessionFromDigest('', PAGE)).toBeUndefined()
  })

  it('renders no empty quote when the digest has questions and no last message', () => {
    const lastSession = { conclusion: '', questions: ['Keep it?'], page: PAGE }
    const out = deriveHandoff(empty({ lastSession }))
    expect(headings(out)).toEqual(['Next action', 'Open questions', 'Notes'])
  })

  it('says how old a quote borrowed from an earlier session is', () => {
    const lastSession = {
      conclusion: 'The parser is done.',
      questions: [],
      page: PAGE,
      at: '2026-12-23T13:02:11.000Z'
    }
    expect(section(deriveHandoff(empty({ lastSession })), 'Last session')).toEqual([
      `> The parser is done. ([[${PAGE}]]) · 2 h ago`
    ])
  })

  it('quotes the newest entry that concluded, past one that only asks', () => {
    const entry = (heading: string, said: string): string =>
      `_Session \`7d2ce4e5\` · ended · auto-digest · evidence: commits_\n\n## ${heading}\n\n> ${said}`
    const page = [
      entry('Last message', 'The first.'),
      entry('Last message', 'The second.'),
      entry('Open questions', '- Keep it?')
    ].join('\n\n')
    expect(lastConclusionFromDigest(page, PAGE)?.conclusion).toBe('The second.')
  })

  it('a borrowed question carries its age, with or without a conclusion', () => {
    const borrowed = {
      questions: ['Keep it?'],
      page: PAGE,
      at: '2026-12-23T13:02:11.000Z'
    }
    for (const conclusion of ['', 'The parser is done.']) {
      const lastSession = { ...borrowed, conclusion }
      const next = pickNext({ uncommitted: 0, lastSession }, handoffLabelsFor('en').labels)
      const out = deriveHandoff(empty({ lastSession, next }))
      expect(section(out, 'Open questions')).toEqual(['- Keep it? (session) · 2 h ago'])
      expect(section(out, 'Next action')).toEqual(['- "Keep it?" · 2 h ago'])
    }
    // The ending session's own question is current: no age.
    const lastSession = { conclusion: '', questions: ['Keep it?'], page: PAGE }
    const next = pickNext({ uncommitted: 0, lastSession }, handoffLabelsFor('en').labels)
    const out = deriveHandoff(empty({ lastSession, next }))
    expect(section(out, 'Open questions')).toEqual(['- Keep it? (session)'])
    expect(section(out, 'Next action')).toEqual(['- "Keep it?"'])
  })

  it('a heavy session keeps its conclusion', () => {
    const conclusion = `The importer is finished. ${'It was checked twice. '.repeat(60)}`
    const page = renderDigest({
      date: '2026-12-23',
      title: 'Importer work',
      sessionShort: '7d2ce4e5',
      branch: 'main',
      reason: 'ended',
      plan: { action: 'write', evidence: 'no-commits', relevance: 'turns' },
      git: { kind: 'repo', head: '1'.repeat(40), commits: [], fileStats: [], dirtyCount: 0 },
      facts: {
        ...emptyFacts(),
        asked: Array.from({ length: 10 }, (_, i) => ({
          question: `${i}`.padEnd(299, 'q') + '?',
          answer: `${i}`.padEnd(300, 'a')
        })),
        lastAssistantText: conclusion
      },
      awaySummary: 'r'.repeat(1_500),
      lastPrompt: 'l'.repeat(500)
    })
    expect(page.length).toBeLessThanOrEqual(8_000)
    const last = lastSessionFromDigest(page, PAGE)!
    expect(last.conclusion.startsWith('The importer is finished.')).toBe(true)
    expect(last.conclusion.length).toBeLessThanOrEqual(300)
    // Cut on a word boundary, not inside a word.
    expect(conclusion[last.conclusion.replace(/…$/, '').length]).toBe(' ')
    expect(section(deriveHandoff(empty({ lastSession: last })), 'Last session')).toHaveLength(1)
  })

  it('masks a secret the digest page still holds', () => {
    const token = ['ghp', 'x1'.repeat(18)].join('_')
    const page = `# T\n\n_Session \`7d2ce4e5\` · ended · auto-digest · evidence: no-commits_\n\n## Open questions\n\n> - Revoke ${token}?\n\n## Last message\n\n> I used ${token} once.\n`
    const last = lastSessionFromDigest(page, PAGE)!
    expect(JSON.stringify(last)).not.toContain(token)
    expect(last.conclusion).toContain('[redacted:github-token]')
  })
})

describe('a page saved with CRLF endings', () => {
  const page = (branch: string, at: string): string =>
    `---\r\nkind: handoff\r\nschema: 1\r\ngenerated: ${at}\r\nbranch: ${branch}\r\n---\r\n\r\nbody\r\n`

  it('is still a handoff, so a newer one on another branch is named', () => {
    const picked = pickBootPage({
      hot: page('card/PROJ-232', '2026-12-23T16:00:00.000Z'),
      snapshot: page('card/PROJ-231', '2026-12-23T15:00:00.000Z')
    })
    expect(picked?.newer).toEqual({
      branch: 'card/PROJ-232',
      generated: '2026-12-23T16:00:00.000Z'
    })
  })
})

describe('pickBootPage', () => {
  const page = (branch: string, generated: string, body: string): string =>
    `---\nkind: handoff\nschema: 1\ngenerated: ${generated}\nbranch: ${branch}\nlocale: en\n---\n\n${body}\n`
  const render = (picked: ReturnType<typeof pickBootPage>): string =>
    renderBootBlock({
      sessionId: SESSION,
      source: 'startup',
      cwd: '/work/example-web',
      hot: picked!.page,
      newer: picked!.newer
    })

  it('boot picks the snapshot of the starting branch', () => {
    const mine = page('card/PROJ-231-read', '2026-12-23T15:00:00Z', 'MINE-BODY')
    const theirs = page('card/PROJ-232-other', '2026-12-23T16:00:00Z', 'OTHER-BODY')

    // A snapshot of the starting branch wins, and a newer page of another branch is only named.
    const picked = pickBootPage({ snapshot: mine, hot: theirs })
    expect(picked?.fromSnapshot).toBe(true)
    const block = render(picked)
    expect(block).toContain('MINE-BODY')
    expect(block).not.toContain('OTHER-BODY')
    const header = block.slice(0, block.indexOf('<harnu-handoff>'))
    expect(header).toContain('card/PROJ-232-other')
    expect(header).toContain('2026-12-23 16:00 UTC')

    // With none, hot.md.
    const fallback = pickBootPage({ hot: theirs })
    expect(fallback).toEqual({ page: theirs, fromSnapshot: false })

    // Nothing is named when hot.md is older, or is this branch's own.
    const older = page('card/PROJ-232-other', '2026-12-23T14:00:00Z', 'OTHER-BODY')
    expect(pickBootPage({ snapshot: mine, hot: older })?.newer).toBeUndefined()
    const same = page('card/PROJ-231-read', '2026-12-23T16:00:00Z', 'OTHER-BODY')
    expect(pickBootPage({ snapshot: mine, hot: same })?.newer).toBeUndefined()

    expect(pickBootPage({})).toBeNull()
  })
})

describe('a handoff read after its decisions ended', () => {
  const ended = (id: string): string => `- ${id} · Old way ([[decisions]]) · expires=2026-12-01`
  const page = (rows: string[]): string =>
    [
      '## Next action',
      '',
      '- ship',
      '',
      '## Recent decisions',
      '',
      ...rows,
      '',
      '## Notes',
      '',
      '<!-- notes -->'
    ].join('\n')

  it('leaves the heading out when every row under it ended', () => {
    const told = dropEndedDecisions(page([ended('e-00000001'), ended('e-00000002')]), '2026-12-30')
    expect(told).toBe(
      ['## Next action', '', '- ship', '', '## Notes', '', '<!-- notes -->'].join('\n')
    )
  })

  it('keeps the heading while one row holds', () => {
    const kept = '- e-00000002 · Kept ([[decisions]])'
    const told = dropEndedDecisions(page([ended('e-00000001'), kept]), '2026-12-30')
    expect(told).toBe(page([kept]))
  })
})
