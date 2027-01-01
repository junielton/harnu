/**
 * T624 S-2 — `memory_query` ranks its answer and adds the pages one link away: the pure ranking
 * (`memory-rank-core.ts`) and `queryMemory`, its shell. Pages are invented; the fs tests work under
 * a tmp dir.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import {
  rankMemoryQuery,
  substringMatcher,
  type PageHits,
  type PageMatcher,
  type RankedAnswer
} from '../src/main/mcp/memory-rank-core'
import { buildLinkIndex, parsePage } from '../src/main/mcp/memory-links-core'
import { queryMemory, refreshLinkIndex } from '../src/main/mcp/memory-store'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'
import { realTmpdir } from './helpers/tmp'

const broken = vi.hoisted(() => ({ assemble: false }))
const matched = vi.hoisted(() => ({ pages: 0 }))
vi.mock('../src/main/mcp/memory-rank-core', async (original) => {
  const core = await original<typeof import('../src/main/mcp/memory-rank-core')>()
  const substringMatcher: typeof core.substringMatcher = (query) => {
    const match = core.substringMatcher(query)
    return (file) => {
      matched.pages++
      return match(file)
    }
  }
  return { ...core, substringMatcher }
})
// S-3: `queryMemory` matches its kept pages through `readKept`, which these count as well.
vi.mock('../src/main/mcp/memory-words-core', async (original) => {
  const core = await original<typeof import('../src/main/mcp/memory-words-core')>()
  const wordSearch: typeof core.wordSearch = (query, asking) => {
    const search = core.wordSearch(query, asking)
    return {
      ...search,
      readKept: (...args) => {
        matched.pages++
        search.readKept(...args)
      }
    }
  }
  return { ...core, wordSearch }
})
vi.mock('../src/main/mcp/memory-links-core', async (original) => {
  const core = await original<typeof import('../src/main/mcp/memory-links-core')>()
  const assembleIndex: typeof core.assembleIndex = (entries, builtAt) => {
    if (broken.assemble) throw new Error('the index cannot be built')
    return core.assembleIndex(entries, builtAt)
  }
  return { ...core, assembleIndex }
})

const NOW = Date.parse('2026-01-10T12:00:00Z')

let root: string
let dir: string

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-rank-'))
  dir = path.join(root, 'memory')
})
afterEach(async () => {
  broken.assemble = false
  await fs.rm(root, { recursive: true, force: true })
})

async function write(files: Record<string, string>): Promise<void> {
  for (const [page, content] of Object.entries(files)) {
    const file = path.join(dir, `${page}.md`)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, content)
  }
}

/** The ranking of `files` for `query`, as the shell feeds it. */
function rank(
  files: Record<string, string>,
  query: string,
  opts: { graph?: boolean; limit?: number; match?: PageMatcher; reverse?: boolean } = {}
): RankedAnswer {
  const match = opts.match ?? substringMatcher(query)
  const hits: PageHits[] = []
  for (const [page, content] of Object.entries(files)) {
    const found = match({ page, content })
    if (!found) continue
    const { kind, title } = parsePage({ page, content, mtimeMs: 0, size: 0 })
    hits.push({ page, kind, title, ...found })
  }
  if (opts.reverse) hits.reverse()
  const sources = Object.entries(files).map(([page, content]) => ({
    page,
    content,
    mtimeMs: 0,
    size: content.length
  }))
  return rankMemoryQuery({
    hits,
    index: buildLinkIndex(sources, NOW),
    contentOf: (page) => files[page],
    graph: opts.graph ?? true,
    ...(opts.limit === undefined ? {} : { limit: opts.limit })
  })
}

const ids = (rows: readonly { page: string }[]): string[] => rows.map((r) => r.page)
const distinct = (rows: readonly { page: string }[]): string[] => [...new Set(ids(rows))]
const pad = (n: number): string => String(n).padStart(2, '0')

describe('AC-13 — tiers', () => {
  it('maintained pages outrank episodic ones without hiding them', () => {
    const answer = rank(
      {
        'archive/2026-01-01-aaaa1111': '# A digest\n\nWe talked about the poller.\n',
        decisions: '# Decisions\n\nKeep the poller.\n'
      },
      'poller'
    )
    expect(ids(answer.pages)).toEqual(['decisions', 'archive/2026-01-01-aaaa1111'])
    expect(ids(answer.matches)).toEqual(['decisions', 'archive/2026-01-01-aaaa1111'])
    expect(answer.pages[0]).toEqual({
      page: 'decisions',
      title: 'Decisions',
      kind: 'decisions',
      scope: 'repo',
      via: 'hit',
      hits: 1,
      score: 0.0161
    })
    // Second in lexical order (by page id), first by tier.
    expect(answer.pages[1]).toMatchObject({ kind: 'archive', score: 0.0082 })
  })

  it('a weekly page with many hits does not push out the page that answers', () => {
    const weekly = `# Rollup 2026-W01\n\n${Array.from(
      { length: 60 },
      (_, i) => `- 2026-01-0${(i % 7) + 1} s${pad(i)}: the poller came up again\n`
    ).join('')}`
    const answer = rank(
      {
        'sessions/rollup-2026-W01': weekly,
        'pages/decision-poller': '# Keep the poller\n\nThe poller stays, pushes are lossy.\n'
      },
      'poller'
    )
    expect(ids(answer.pages)).toEqual(['pages/decision-poller', 'sessions/rollup-2026-W01'])
    expect(answer.matches[0].page).toBe('pages/decision-poller')
    expect(distinct(answer.matches)).toEqual(ids(answer.pages))
    // The two lines of the decision and the 8 a page gives.
    expect(answer.matches).toHaveLength(10)
    expect(answer.truncated).toBe(true)
  })
})

describe('AC-14 — links', () => {
  const files = {
    decisions:
      '# Decisions\n\n## Sleep\n\nHibernation parks cold sessions, see [[T9-monitor]].\n\n## Other\n\nUnrelated, see [[T8-other]].\n',
    'roadmap/T9-monitor':
      '---\nstatus: done\n---\n\n# System monitor\n\nThe gauge, see [[T7-far]].\n',
    'roadmap/T8-other': '# Another card\n',
    'roadmap/T7-far': '# Two hops away\n'
  }

  it('expansion adds one-hop neighbours marked via link', () => {
    const answer = rank(files, 'hibernation')
    expect(answer.pages).toEqual([
      expect.objectContaining({ page: 'decisions', via: 'hit', hits: 1, score: 0.0164 }),
      {
        page: 'roadmap/T9-monitor',
        title: 'System monitor',
        kind: 'card',
        scope: 'repo',
        via: 'link',
        from: ['decisions'],
        hits: 0,
        score: 0.0131
      }
    ])
    expect(answer.matches).toEqual([
      {
        page: 'decisions',
        line: 5,
        text: 'Hibernation parks cold sessions, see [[T9-monitor]].',
        via: 'hit',
        scope: 'repo'
      },
      {
        page: 'roadmap/T9-monitor',
        line: 5,
        text: '# System monitor',
        via: 'link',
        from: ['decisions'],
        scope: 'repo'
      }
    ])
    // The other section's link and the page two hops away stay out.
    expect(ids(answer.pages)).not.toContain('roadmap/T8-other')
    expect(ids(answer.pages)).not.toContain('roadmap/T7-far')
    expect(ids(rank(files, 'hibernation', { graph: false }).pages)).toEqual(['decisions'])
  })

  it('follows back-links, names at most three seeds and marks a hit neighbour as a hit', () => {
    const seed = (n: number): string => `# S${n}\n\nneedle, see [[target]].\n`
    const answer = rank(
      {
        'sessions/a': seed(1),
        'sessions/b': seed(2),
        'sessions/c': seed(3),
        'sessions/d': seed(4),
        'learning/target': 'No heading here.\n',
        'learning/back': '# Points back\n\nsee [[sessions/a]]\n'
      },
      'needle'
    )
    const target = answer.pages.find((p) => p.page === 'learning/target')!
    expect(target.from).toEqual(['sessions/a', 'sessions/b', 'sessions/c'])
    // A page with no `# ` heading gives its first line.
    expect(answer.matches.find((m) => m.page === 'learning/target')).toMatchObject({
      line: 1,
      text: 'No heading here.'
    })
    expect(answer.pages.find((p) => p.page === 'learning/back')).toMatchObject({ via: 'link' })

    const both = rank(
      { decisions: '# D\n\nneedle [[pages/rule-a]]\n', 'pages/rule-a': '# A\n\nneedle\n' },
      'needle'
    )
    for (const page of both.pages) {
      expect(page.via).toBe('hit')
      expect(page.from).toBeUndefined()
      expect(page.score).toBeGreaterThan(0.03)
    }
  })
})

describe('AC-14 — the line that stands for a linked page', () => {
  /** The line each of `pages` answers when one decision links them all. */
  const lineOf = (pages: Record<string, string>): Record<string, [number, string]> => {
    const links = Object.keys(pages)
      .map((page) => `[[${page}]]`)
      .join(' ')
    const answer = rank({ decisions: `# D\n\nzulu ${links}\n`, ...pages }, 'zulu')
    return Object.fromEntries(
      answer.matches.filter((m) => m.via === 'link').map((m) => [m.page, [m.line, m.text]])
    )
  }

  it('is its title, at the line that holds it, when it has no # heading', () => {
    expect(
      lineOf({
        'roadmap/T1-plain':
          '---\nid: T1\ntitle: Plain card\nstatus: backlog\n---\n\n## Summary\n\nText.\n',
        'roadmap/T2-quoted': '---\ntitle: "Quoted: a card"\n---\n\n## Summary\n',
        'roadmap/T3-headed': '---\ntitle: Listed name\n---\n\n# The heading\n'
      })
    ).toEqual({
      'roadmap/T1-plain': [3, 'Plain card'],
      'roadmap/T2-quoted': [2, 'Quoted: a card'],
      'roadmap/T3-headed': [5, '# The heading']
    })
  })

  it('is the first line of its body that is not blank when it has no title either', () => {
    expect(
      lineOf({
        'roadmap/T4-untitled': '---\nstatus: backlog\n---\n\n## Summary\n\nText.\n',
        'roadmap/T5-folded': '---\ntitle: >\n  folded\n---\n\n\nFirst words.\n',
        'learning/late': '\n\nLate words.\n'
      })
    ).toEqual({
      'roadmap/T4-untitled': [5, '## Summary'],
      'roadmap/T5-folded': [7, 'First words.'],
      'learning/late': [3, 'Late words.']
    })
  })

  it('never takes a comment in a code fence for its heading', () => {
    expect(
      lineOf({
        'learning/fenced': '```sh\n# remove the old build first\n```\n\n# The real heading\n',
        'learning/only-fence': 'Steps.\n\n```sh\n# remove the old build first\n```\n'
      })
    ).toEqual({
      'learning/fenced': [5, '# The real heading'],
      'learning/only-fence': [1, 'Steps.']
    })
  })
})

describe('AC-15 — every hit is ranked', () => {
  it('ranking is not biased by file order', async () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 60; i++) files[`sessions/2026-01-01-n${pad(i)}`] = '# d\n\nneedle\n'
    // Read last, after sixty lines that already fill the match cap.
    files['learning/zz-answer'] = '# The answer\n\nneedle\nneedle\nneedle\n'
    await write(files)

    const answer = await queryMemory(dir, 'needle')

    expect(answer.pages?.[0]?.page).toBe('learning/zz-answer')
    expect(answer.matches[0].page).toBe('learning/zz-answer')
  })

  it('orders pages by what the matcher weighs, whatever it matches', () => {
    // The matcher is the only part that reads lines: another one reorders the answer.
    const match: PageMatcher = ({ page, content }) => ({
      weight: content.length,
      lines: [1],
      matches: [{ page, line: 1, text: 'x' }]
    })
    const answer = rank({ 'sessions/a': 'short', 'sessions/b': 'much longer' }, 'any', { match })
    expect(ids(answer.pages)).toEqual(['sessions/b', 'sessions/a'])
  })
})

describe('AC-16 — bounds', () => {
  const links = (targets: string[]): string => targets.map((t) => `[[${t}]]`).join(' ')

  it('results are bounded', () => {
    const many: Record<string, string> = {}
    for (let i = 0; i < 25; i++) many[`sessions/s${pad(i)}`] = '# s\n\nneedle\n'
    expect(rank(many, 'needle').pages).toHaveLength(10)
    expect(rank(many, 'needle', { limit: 3 }).pages).toHaveLength(3)
    expect(rank(many, 'needle', { limit: 3 }).truncated).toBe(true)
    expect(rank(many, 'needle', { limit: 20 }).pages).toHaveLength(20)

    // 10 seeds: the eleventh page in lexical order reaches nothing. The second seed links nothing,
    // so the links' half of the answer has room for an eleventh one.
    const seeds: Record<string, string> = {}
    for (let i = 0; i < 11; i++) {
      seeds[`sessions/s${pad(i)}`] =
        `# s\n\n${'needle\n'.repeat(11 - i)}${i === 1 ? '' : links([`pages/rule-n${pad(i)}`])}\n`
      seeds[`pages/rule-n${pad(i)}`] = '# n\n'
    }
    const reached = ids(rank(seeds, 'needle', { limit: 20 }).pages)
    expect(reached).toContain('pages/rule-n09')
    expect(reached).not.toContain('pages/rule-n10')

    // 5 neighbours per seed, in their sorted order.
    const hub: Record<string, string> = {
      decisions: `# D\n\nneedle ${links(['t7', 't6', 't5', 't4', 't3', 't2', 't1'])}\n`
    }
    for (let i = 1; i <= 7; i++) hub[`learning/t${i}`] = '# t\n'
    expect(ids(rank(hub, 'needle', { limit: 20 }).pages)).toEqual([
      'decisions',
      'learning/t1',
      'learning/t2',
      'learning/t3',
      'learning/t4',
      'learning/t5'
    ])

    // 20 neighbours in all: the fifth seed's five get nothing from their link. They are hits too, so
    // they are listed either way, with the lower score.
    const wide: Record<string, string> = {}
    for (let s = 0; s < 5; s++) {
      const targets = Array.from({ length: 5 }, (_, i) => `pages/rule-t${s}${i}`)
      wide[`decisions-${s}`] = `# d\n\n${'needle\n'.repeat(10 - s)}needle ${links(targets)}\n`
      for (const t of targets) wide[t] = '# t\n'
    }
    wide['pages/rule-t00'] = '# t\n\nneedle\n'
    wide['pages/rule-t40'] = '# t\n\nneedle\n'
    const answer = rank(wide, 'needle', { limit: 20 })
    const score = (page: string): number => answer.pages.find((p) => p.page === page)!.score
    // Both are hits at the end of the lexical order; only the kept neighbour gets the second term.
    expect(score('pages/rule-t00')).toBeGreaterThan(score('pages/rule-t40') * 1.5)
    expect(ids(answer.pages)).not.toContain('pages/rule-t41')

    // At most 50 lines, and every listed page keeps one.
    const loud: Record<string, string> = {}
    for (let i = 0; i < 12; i++) loud[`sessions/l${pad(i)}`] = `# l\n\n${'needle\n'.repeat(30)}`
    const capped = rank(loud, 'needle')
    expect(capped.matches).toHaveLength(50)
    expect(capped.truncated).toBe(true)
    expect(distinct(capped.matches)).toEqual(ids(capped.pages))

    const schema = MCP_TOOLS.find((t) => t.name === 'memory_query')!.inputSchema
    const base = { folder: '/r', query: 'q' }
    for (const limit of [0, 21, 1.5]) {
      expect(schema.safeParse({ ...base, limit }).success, String(limit)).toBe(false)
    }
    for (const limit of [1, 20]) {
      expect(schema.safeParse({ ...base, limit }).data).toMatchObject({ limit })
    }
    expect(schema.safeParse({ ...base, graph: false }).data).toMatchObject({ graph: false })
  })

  it('a truncated flag only when lines were dropped', () => {
    const answer = rank({ 'sessions/a': '# a\n\nneedle\n' }, 'needle')
    expect(answer.matches).toHaveLength(1)
    expect(answer.truncated).toBe(false)
  })
})

describe('delta 1 — linked pages never push every hit out', () => {
  /** `n` digests holding the words, each linking five cards of its own. */
  const crowd = (n: number): Record<string, string> => {
    const files: Record<string, string> = {}
    for (let d = 0; d < n; d++) {
      const own = Array.from({ length: 5 }, (_, i) => d * 5 + i + 1)
      files[`sessions/s${d}`] = `# d\n\nzoom glitch ${own.map((c) => `[[T${c}]]`).join(' ')}\n`
      for (const c of own) files[`roadmap/T${c}-card`] = `# card ${c}\n`
    }
    return files
  }
  const hits = (a: RankedAnswer): string[] => ids(a.pages.filter((p) => p.via === 'hit'))
  const linked = (a: RankedAnswer): number => a.pages.filter((p) => p.via === 'link').length

  it('keeps both digests among ten linked cards, in score order', () => {
    const answer = rank(crowd(2), 'zoom glitch')
    expect(answer.pages).toHaveLength(10)
    expect(hits(answer)).toEqual(['sessions/s0', 'sessions/s1'])
    // Fewer hit pages than the other half: links fill the room.
    expect(linked(answer)).toBe(8)
    const scores = answer.pages.map((p) => p.score)
    expect(scores).toEqual([...scores].sort((a, b) => b - a))
    expect(answer.matches.filter((m) => m.via === 'hit').map((m) => m.page)).toEqual([
      'sessions/s0',
      'sessions/s1'
    ])
    expect(distinct(answer.matches)).toEqual(ids(answer.pages))
  })

  it('gives the one place of limit 1 to the best hit page', () => {
    const answer = rank(crowd(2), 'zoom glitch', { limit: 1 })
    expect(ids(answer.pages)).toEqual(['sessions/s0'])
    expect(answer.pages[0].via).toBe('hit')
    expect(answer.truncated).toBe(true)
  })

  it('rounds half an odd limit down', () => {
    const three = rank(crowd(2), 'zoom glitch', { limit: 3 })
    expect([hits(three).length, linked(three)]).toEqual([2, 1])
    const five = rank(crowd(3), 'zoom glitch', { limit: 5 })
    expect([hits(five).length, linked(five)]).toEqual([3, 2])
    // All the hit pages are in, so the cap no longer holds the links back.
    const room = rank(crowd(2), 'zoom glitch', { limit: 5 })
    expect([hits(room).length, linked(room)]).toEqual([2, 3])
  })

  it('splits the answer in halves with as many hit pages as the room, or one more', () => {
    for (const n of [5, 6]) {
      const answer = rank(crowd(n), 'zoom glitch')
      expect([hits(answer).length, linked(answer)], `${n} digests`).toEqual([5, 5])
    }
  })

  it('has nothing to add when there is no hit', () => {
    expect(rank(crowd(2), 'absent words')).toEqual({ pages: [], matches: [], truncated: false })
  })

  it('counts a page that is a hit and a neighbour as a hit', () => {
    const files = { ...crowd(2), 'roadmap/T1-card': '# card 1\n\nzoom glitch\n' }
    const answer = rank(files, 'zoom glitch', { limit: 2 })
    // Both are also one link from another hit, and neither takes the links' half.
    expect(answer.pages.map((p) => [p.page, p.via])).toEqual([
      ['roadmap/T1-card', 'hit'],
      ['sessions/s0', 'hit']
    ])
  })
})

describe('Q5 — the size of an answer', () => {
  it('cuts a long title, of a hit and of a linked page', () => {
    const long = 'x'.repeat(500)
    const answer = rank(
      {
        decisions: `# ${long}\n\nneedle [[pages/rule-a]]\n`,
        'pages/rule-a': `# ${long}\n`
      },
      'needle'
    )
    for (const page of answer.pages) {
      expect([...page.title], page.page).toHaveLength(120)
      expect(page.title.endsWith('…')).toBe(true)
    }
    expect(answer.pages).toHaveLength(2)
  })
})

describe('AC-17 — stable, and old readers keep their fields', () => {
  const entry = (text: string, meta: string): string =>
    `${text}\n\n> entry: ${meta}\n> provenance: author=agent · at=2026-01-05 · branch=main\n\n`
  const typed = (id: string, title: string, extra = ''): string =>
    `---\nid: ${id}\nkind: decision\ntitle: ${title}\nvalid_from: 2026-01-01\nauthor: agent\n${extra}---\n\n# ${title}\n\nPoll every minute.\n\n> provenance: author=agent · at=2026-01-05 · branch=main\n`

  it('ranking is deterministic and keeps the old match fields', async () => {
    await write({
      decisions:
        '# Decisions\n\n' +
        entry('## Poll every minute', 'e-11111111 · superseded_by=e-22222222') +
        entry('## Poll on push', 'e-22222222 · supersedes=e-11111111'),
      'pages/decision-old': typed('e-33333333', 'Old cadence', 'superseded_by: e-44444444\n'),
      'pages/decision-new': typed('e-44444444', 'New cadence', 'supersedes: e-33333333\n'),
      'sessions/2026-01-01-aaaa1111': `# loud\n\n${'poll every minute\n'.repeat(60)}`
    })

    const first = await queryMemory(dir, 'every minute')
    const again = await queryMemory(dir, 'every minute')

    expect(again).toEqual(first)
    expect(first.pages!.map((p) => p.score)).toEqual(
      first.pages!.map((p) => Number(p.score.toFixed(4)))
    )
    const onDecisions = first.matches.find((m) => m.page === 'decisions')!
    expect(onDecisions.supersededBy).toMatchObject({ id: 'e-22222222', page: 'decisions' })
    const onTyped = first.matches.find((m) => m.page === 'pages/decision-old')!
    expect(onTyped.supersededBy).toMatchObject({ id: 'e-44444444', page: 'pages/decision-new' })
    expect(onTyped).toMatchObject({ line: expect.any(Number), text: 'Poll every minute.' })
    expect(distinct(first.matches).slice(0, 5)).toEqual(ids(first.pages!).slice(0, 5))
  })

  it('breaks a tie by page id, in any order of hits', () => {
    // A hit first in lexical order and a neighbour first by link, same tier: the same score.
    const files = {
      'pages/rule-z': '# z\n\nneedle [[decisions]]\n',
      decisions: '# D\n'
    }
    const answer = rank(files, 'needle')
    expect(ids(answer.pages)).toEqual(['decisions', 'pages/rule-z'])
    expect(answer.pages[0].score).toBe(answer.pages[1].score)
    expect(rank(files, 'needle', { reverse: true })).toEqual(answer)
  })
})

describe('pages that are out of search', () => {
  it('a retracted page is neither a hit nor a neighbour', async () => {
    await write({
      decisions: '# Decisions\n\nneedle, see [[pages/rule-gone]].\n',
      'pages/rule-gone':
        '---\nid: e-55555555\nkind: rule\ntitle: Gone\nvalid_from: 2026-01-01\nauthor: agent\nretracted: 2026-01-02\n---\n\n# Gone\n\nneedle\n'
    })
    const answer = await queryMemory(dir, 'needle')
    expect(answer.graph).toBe('on')
    expect(ids(answer.pages ?? [])).toEqual(['decisions'])
    expect(ids(answer.matches)).toEqual(['decisions'])
  })
})

describe('Q2 — never worse than the lexical answer', () => {
  const files = {
    decisions: '# Decisions\n\nneedle, see [[T9-card]].\n',
    'roadmap/T9-card': '# The card\n'
  }
  const linkFile = (): string => path.join(dir, '.index', 'links.json')

  it('builds a missing or broken index and answers with links', async () => {
    await write(files)
    const first = await queryMemory(dir, 'needle')
    expect(first.graph).toBe('on')
    expect(ids(first.pages ?? [])).toEqual(['decisions', 'roadmap/T9-card'])

    await fs.writeFile(linkFile(), '{ not json')
    expect(await queryMemory(dir, 'needle')).toEqual(first)
  })

  it('answers with links when the index cannot be written', async () => {
    await write(files)
    await fs.writeFile(path.join(dir, '.index'), 'a file where the directory should be')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const answer = await queryMemory(dir, 'needle')
    warn.mockRestore()
    expect(answer.graph).toBe('on')
    expect(ids(answer.pages ?? [])).toEqual(['decisions', 'roadmap/T9-card'])
  })

  it('answers lexically, and says unavailable, when the index cannot be built', async () => {
    await write(files)
    broken.assemble = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const answer = await queryMemory(dir, 'needle')
    warn.mockRestore()
    expect(answer.graph).toBe('unavailable')
    expect(ids(answer.pages ?? [])).toEqual(['decisions'])
    expect(ids(answer.matches)).toEqual(['decisions'])
  })

  it.skipIf(process.platform === 'win32')(
    'does not wait for an index that is too slow to read',
    async () => {
      await write(files)
      await fs.mkdir(path.join(dir, '.index'))
      // A named pipe: reading it blocks until somebody writes, as a stalled disk would.
      execFileSync('mkfifo', [linkFile()])

      const answer = await queryMemory(dir, 'needle', { indexBudgetMs: 100 })

      try {
        expect(answer.graph).toBe('unavailable')
        expect(ids(answer.pages ?? [])).toEqual(['decisions'])
      } finally {
        // Let the stalled read finish before the folder goes. Only a read that stalled opens the
        // pipe: writing into it otherwise would block.
        if (answer.graph === 'unavailable') {
          await fs.writeFile(linkFile(), '{}')
          await refreshLinkIndex(dir, NOW)
        }
      }
    },
    20_000
  )

  it('graph false says off', async () => {
    await write(files)
    const answer = await queryMemory(dir, 'needle', { graph: false })
    expect(answer.graph).toBe('off')
    expect(ids(answer.pages ?? [])).toEqual(['decisions'])
  })

  it('writes nothing for a caller that may not write', async () => {
    await write(files)
    const answer = await queryMemory(dir, 'needle', { persist: false })
    expect(answer.graph).toBe('on')
    expect(ids(answer.pages ?? [])).toEqual(['decisions', 'roadmap/T9-card'])
    await expect(fs.lstat(path.join(dir, '.index'))).rejects.toThrow()

    // Nor when an index is already there and still true: not even the file that hides it.
    await refreshLinkIndex(dir, NOW)
    const ignore = path.join(dir, '.index', '.gitignore')
    await fs.rm(ignore)
    await queryMemory(dir, 'needle', { persist: false })
    await expect(fs.lstat(ignore)).rejects.toThrow()
  })

  it('an absent memory answers empty and creates nothing', async () => {
    const answer = await queryMemory(dir, 'needle')
    expect(answer).toEqual({ graph: 'on', pages: [], matches: [], truncated: false })
    await expect(fs.lstat(dir)).rejects.toThrow()
  })
})

describe('Q6 — the search gives the event loop turns', () => {
  it('turns between pages while it matches', async () => {
    const pages: Record<string, string> = {}
    for (let i = 0; i < 2_000; i++) pages[`sessions/2026-01-01-n${i}`] = '# d\n\nneedle\n'
    await write(pages)

    // The most pages matched in one stretch, between two turns of the event loop.
    let most = 0
    let running = true
    const beat = (): void => {
      most = Math.max(most, matched.pages)
      matched.pages = 0
      if (running) setImmediate(beat)
    }
    matched.pages = 0
    setImmediate(beat)
    await queryMemory(dir, 'needle')
    running = false
    // The stretch still open when the answer came.
    most = Math.max(most, matched.pages)

    expect(most).toBeGreaterThan(0)
    expect(most).toBeLessThanOrEqual(64)
  }, 60_000)
})
