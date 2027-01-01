/**
 * T624 S-1 — the pure half of the memory link index (`memory-links-core.ts`): parsing
 * `[[wiki-links]]`, resolving them to page ids, building the index and reading neighbours.
 * The contract is the spec's "Formats the slices build to" (memory U4).
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import {
  buildLinkIndex,
  neighbours,
  parseLinkIndex,
  parseLinks,
  parsePage,
  renderLinkIndex,
  type LinkIndex,
  type PageSource
} from '../src/main/mcp/memory-links-core'

const NOW = Date.parse('2026-01-10T12:00:00Z')
const FIXTURE = path.join(__dirname, 'fixtures/memory-graph')

const src = (page: string, content: string): PageSource => ({
  page,
  content,
  mtimeMs: 1,
  size: content.length
})

const build = (pages: Record<string, string>): LinkIndex =>
  buildLinkIndex(
    Object.entries(pages).map(([page, content]) => src(page, content)),
    NOW
  )

const targets = (index: LinkIndex): string[] => index.edges.map((e) => `${e.from} > ${e.to}`)

function fixtureSources(): PageSource[] {
  return (readdirSync(FIXTURE, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.md'))
    .map((f) =>
      src(f.replaceAll(path.sep, '/').slice(0, -3), readFileSync(path.join(FIXTURE, f), 'utf8'))
    )
}

describe('AC-3 — parseLinks', () => {
  it('parses wiki-links in body and frontmatter and skips code', () => {
    const content = [
      '---', // 1
      "evidence: ['[[sessions/a]]']", // 2
      'title: a # not a heading', // 3
      '---', // 4
      'Intro [[plain]] and [[target|an alias]] and [[target#A heading]].', // 5
      '# First', // 6
      'Both [[target#h|al]] and a table [[cell\\|shown]].', // 7
      'Empty [[]] and [[ ]] and [[|alias]] and [[#only]].', // 8
      '```md', // 9
      '[[fenced]]', // 10
      '# not a heading', // 11
      '~~~', // 12: another character does not close it
      '[[fenced-too]]', // 13
      '````', // 14: at least as long closes it
      'Inline `[[span]]`, ``a ` [[double]] ``, and after [[after]].', // 15
      '## Second', // 16
      '   ~~~~', // 17
      '[[tilde]]', // 18
      '~~~', // 19: too short
      '[[still-tilde]]', // 20
      '~~~~~', // 21
      'A lone ` backtick keeps [[lone]] and `` [[unmatched]] here', // 22
      '```inline``` [[not-a-fence]]', // 23
      'An escaped \\` opens nothing: [[escaped]] `', // 24
      '#nospace [[hashtag]]', // 25
      '```', // 26: unclosed, to the end
      '[[never]]' // 27
    ].join('\r\n')

    expect(parseLinks(content)).toEqual([
      { raw: 'sessions/a', line: 2, section: 0 },
      { raw: 'plain', line: 5, section: 0 },
      { raw: 'target|an alias', line: 5, section: 0 },
      { raw: 'target#A heading', line: 5, section: 0 },
      { raw: 'target#h|al', line: 7, section: 1 },
      { raw: 'cell|shown', line: 7, section: 1 },
      { raw: 'after', line: 15, section: 1 },
      { raw: 'lone', line: 22, section: 2 },
      { raw: 'unmatched', line: 22, section: 2 },
      { raw: 'not-a-fence', line: 23, section: 2 },
      { raw: 'escaped', line: 24, section: 2 },
      { raw: 'hashtag', line: 25, section: 2 }
    ])
  })

  it('reads an unclosed leading --- as body, not frontmatter', () => {
    expect(parseLinks('---\n# A rule\n[[x]]')).toEqual([{ raw: 'x', line: 3, section: 1 }])
  })
})

describe('a fence opened on a list line', () => {
  const links = (lines: string[]): string[] => parseLinks(lines.join('\n')).map((l) => l.raw)

  it('closes inside its item and hides nothing after it', () => {
    for (const marker of ['-', '*', '+', '1.', '12)', '- -', '1. -']) {
      const pad = ' '.repeat(marker.length + 1)
      const content = [
        '# Plan',
        '',
        `${marker} \`\`\`sh`,
        `${pad}npm test [[inside]]`,
        `${pad}\`\`\``,
        '',
        'The store is [[decisions]].',
        '',
        '## Later',
        '',
        'See [[T1]].'
      ].join('\n')
      expect(links([content]), marker).toEqual(['decisions', 'T1'])
      expect(parsePage(src('hot', content)).headings, marker).toEqual([1, 9])
    }
  })

  it('works in a nested list, whatever its indentation', () => {
    expect(links(['- a', '  - ```sh', '    [[in]]', '    ```', '[[out]]'])).toEqual(['out'])
    expect(links(['- a', '  - b', '    - ~~~', '      [[in]]', '      ~~~', '[[out]]'])).toEqual([
      'out'
    ])
  })

  it('takes a closing line up to three spaces past the item text, and no further', () => {
    expect(links(['- ```', '     ```', '  [[out]]'])).toEqual(['out'])
    expect(links(['- ```', '      ```', '  [[in]]', '  ```', '[[out]]'])).toEqual(['out'])
    expect(links(['- ```', '', '  [[in]]', '  ```', '[[out]]'])).toEqual(['out'])
  })

  it('ends with its item when nothing closes it', () => {
    expect(links(['- ```', '  [[in]]', 'Back [[out]].'])).toEqual(['out'])
    expect(links(['- ```', '  [[in]]', '- next [[out]]'])).toEqual(['out'])
    // A fence outside the item is a new one, as CommonMark reads it.
    expect(links(['- ```', '```', '[[in]]'])).toEqual([])
  })

  it('reads a very long fence run in one pass, whatever follows it', () => {
    // A lone CR or a line separator stays inside its line, and `.` stops at both.
    const run = '`'.repeat(60_000)
    for (const line of [`${run}\u2028`, `${run.replaceAll('`', '~')}\rx`, `- ${run}\u2028`]) {
      const started = performance.now()
      const found = links([line, '  [[in]]'])
      expect(performance.now() - started).toBeLessThan(200)
      // And the line is the fence CommonMark reads in it.
      expect(found).toEqual([])
    }
  })

  it('takes a tab to the next column stop of four', () => {
    expect(links(['-\t```', '\t[[in]]', '\t```', '[[out]]'])).toEqual(['out'])
    expect(links(['-\t```', '  [[out]]'])).toEqual(['out'])
  })

  it('lets no number but 1 interrupt a paragraph', () => {
    expect(links(['w', '2. ```sh', '   [[a]]'])).toEqual(['a'])
    expect(links(['# H', 'w [[a]]', '   12) ~~~', '      [[b]]'])).toEqual(['a', 'b'])
    // `1.` may, and any number may after a blank line or another item.
    expect(links(['w', '1. ```sh', '   [[in]]', '   ```', '[[out]]'])).toEqual(['out'])
    expect(links(['w', '', '2. ```sh', '   [[in]]', '   ```', '[[out]]'])).toEqual(['out'])
    expect(links(['1. a', '2. ```sh', '   [[in]]', '   ```', '[[out]]'])).toEqual(['out'])
    expect(links(['1. a', 'lazy', '2. ```sh', '   [[in]]', '   ```', '[[out]]'])).toEqual(['out'])
  })

  it('leaves a line that only starts like a list as text', () => {
    expect(
      links([
        '-``` [[a]]',
        '      [[b]]',
        '1.5 ``` [[c]]',
        '      [[d]]',
        '- see ``` [[e]]',
        '      [[f]]',
        '- ```x``` [[g]]',
        '      [[h]]',
        '**```** [[i]]',
        '-     ```',
        '      [[j]]',
        '* * *',
        '      [[k]]'
      ])
    ).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k'])
  })
})

describe('a page named like an object property', () => {
  it('is kept like any other', () => {
    const index = build({
      ['__proto__']: '[[a]]',
      constructor: '[[a]]',
      a: '[[__proto__]] and [[constructor]]'
    })

    expect(Object.keys(index.pages)).toEqual(['__proto__', 'a', 'constructor'])
    expect(index.unresolved).toEqual([])
    expect(index.edges.map((e) => `${e.from} > ${e.to}`)).toEqual([
      '__proto__ > a',
      'a > __proto__',
      'a > constructor',
      'constructor > a'
    ])
    expect(neighbours(index, '__proto__')).toEqual(['a'])
    expect(neighbours(index, 'toString')).toEqual([])
    const stored = parseLinkIndex(renderLinkIndex(index))!
    expect(Object.keys(stored.pages)).toEqual(Object.keys(index.pages))
  })
})

describe('AC-4 — resolution', () => {
  it('resolves exact, stem and card-id targets and reports the rest', () => {
    const index = build({
      'sessions/from': [
        '[[roadmap/T10-graph]]', // 1 exact
        '[[t10-GRAPH.md#h|alias]]', // 2 stem, any case
        '[[T11]]', // 3 card id
        '[[BUG-7]]', // 4 card id
        '[[t11]]', // 5 a card id is case-sensitive
        '[[twin]]', // 6 two stems
        '[[T12]]', // 7 two cards
        '[[gone]]', // 8 none
        '[[sessions/from]]', // 9 itself
        '[[from]]', // 10 itself, by stem
        '[[index]] [[where]] [[Index.md]] [[where|x]]', // 11 dropped
        '[[global/rules/a-rule]]' // 12 the global layer, not read yet
      ].join('\n'),
      'roadmap/T10-graph': '',
      'roadmap/T11-store': '',
      'roadmap/T12-one': '',
      'roadmap/T12-two': '',
      'roadmap/T120-other': '',
      'roadmap/BUG-7-crash': '',
      'sessions/twin': '',
      'archive/twin': '',
      'learning/a-rule': ''
    })

    expect(index.edges.map((e) => [e.line, e.to])).toEqual([
      [1, 'roadmap/T10-graph'],
      [2, 'roadmap/T10-graph'],
      [3, 'roadmap/T11-store'],
      [4, 'roadmap/BUG-7-crash']
    ])
    expect(index.unresolved.map((u) => [u.line, u.target, u.reason, u.candidates])).toEqual([
      [5, 't11', 'missing', []],
      [6, 'twin', 'ambiguous', ['archive/twin', 'sessions/twin']],
      [7, 'T12', 'ambiguous', ['roadmap/T12-one', 'roadmap/T12-two']],
      [8, 'gone', 'missing', []],
      [12, 'global/rules/a-rule', 'missing', []]
    ])
  })

  it('takes a whole stem before a card id', () => {
    const index = build({
      hot: '[[T5]]',
      'learning/T5': '',
      'roadmap/T5-a-card': ''
    })
    expect(targets(index)).toEqual(['hot > learning/T5'])
  })

  it('a digest link written with its directory reaches the moved digest', () => {
    const index = build({
      'pages/gotcha-a': "---\nevidence: ['[[sessions/2026-01-01-abcd1234]]']\n---\n",
      'roadmap/T1-a': '[[sessions/2026-01-02-abcd1234]]\n[[docs/2026-01-01-abcd1234]]',
      'archive/2026-01-01-abcd1234': '',
      // The `-2` copy of a name is another page.
      'archive/2026-01-01-abcd1234-2': '',
      'archive/2026-01-02-abcd1234-2': ''
    })
    expect(targets(index)).toEqual(['pages/gotcha-a > archive/2026-01-01-abcd1234'])
    // A path outside the memory's own directories is not a memory page.
    expect(index.unresolved.map((u) => u.target)).toEqual([
      'sessions/2026-01-02-abcd1234',
      'docs/2026-01-01-abcd1234'
    ])
  })
})

describe('AC-5 — the derived catalog', () => {
  it('the derived catalog is never a node', () => {
    const index = build({
      index: '[[T1-a]] [[T2-b]] [[no-such-page]]',
      where: '[[T1-a]]',
      'roadmap/T1-a': '[[T2-b]] [[index]]',
      'roadmap/T2-b': '[[where]]'
    })
    expect(Object.keys(index.pages)).toEqual(['roadmap/T1-a', 'roadmap/T2-b'])
    expect(neighbours(index, 'roadmap/T1-a')).toEqual(['roadmap/T2-b'])
    expect(neighbours(index, 'roadmap/T2-b')).toEqual(['roadmap/T1-a'])
    expect(index.unresolved).toEqual([])
  })
})

describe('AC-6 — neighbours', () => {
  const index = build({
    decisions: [
      '# Decisions', // 1: section 1
      '[[a]]', // 2
      '## One', // 3: section 2
      'a hit with no link', // 4
      '[[c]] [[b]]', // 5
      '## Two', // 6: section 3
      '[[d]] [[b]]' // 7
    ].join('\n'),
    'sessions/a': '',
    'sessions/b': '[[far]]',
    'sessions/c': '',
    'sessions/d': '',
    'sessions/back': '[[decisions]] [[decisions]]',
    'sessions/far': ''
  })

  it('neighbours are section-local out-edges plus back-edges, one hop', () => {
    expect(neighbours(index, 'decisions', { lines: [4] })).toEqual([
      'sessions/b',
      'sessions/back',
      'sessions/c'
    ])
    expect(neighbours(index, 'decisions', { lines: [2, 7] })).toEqual([
      'sessions/a',
      'sessions/b',
      'sessions/back',
      'sessions/d'
    ])
    // Every section, deduplicated, and never `far`, which is two hops away.
    expect(neighbours(index, 'decisions')).toEqual([
      'sessions/a',
      'sessions/b',
      'sessions/back',
      'sessions/c',
      'sessions/d'
    ])
    // No hit line, no out-edge: only what links here.
    expect(neighbours(index, 'decisions', { lines: [] })).toEqual(['sessions/back'])
    expect(neighbours(index, 'sessions/b', { lines: [] })).toEqual(['decisions'])
    expect(neighbours(index, 'sessions/nowhere')).toEqual([])
  })
})

describe('pages and their kind', () => {
  it('takes the kind from the directory, a frontmatter kind over it, and a title', () => {
    const index = build({
      hot: '# Where we left off\n',
      decisions: '',
      notes: 'no heading',
      'roadmap/T1-a': "---\ntitle: 'It''s quoted'\nkind: standard\n---\n# Heading\n",
      'sessions/rollup-2026-W01': '# Rollup 2026-W01\n',
      'archive/x': '---\nkind: decision\ntitle: "Double \\"quoted\\""\n---\n',
      'archive/y': '---\nnested:\n  kind: rule\n---\n```\n# in a fence\n```\n## Two\n# The title\n',
      'learning/l': '',
      'pages/concept-z': '',
      'pages/gotcha-w': '---\nkind: rule\n---\n'
    })
    expect(Object.entries(index.pages).map(([id, p]) => [id, p.kind, p.title])).toEqual([
      ['archive/x', 'decision', 'Double "quoted"'],
      ['archive/y', 'archive', 'The title'],
      ['decisions', 'decisions', 'decisions'],
      ['hot', 'hot', 'Where we left off'],
      ['learning/l', 'learning', 'learning/l'],
      ['notes', 'other', 'notes'],
      ['pages/concept-z', 'concept', 'pages/concept-z'],
      ['pages/gotcha-w', 'rule', 'pages/gotcha-w'],
      ['roadmap/T1-a', 'card', "It's quoted"],
      ['sessions/rollup-2026-W01', 'session', 'Rollup 2026-W01']
    ])
  })
})

describe('AC-7 — determinism', () => {
  it('the build is deterministic', () => {
    const sources = fixtureSources().concat(
      src('sessions/z-unresolved', '[[zz]] [[aa]]\n[[mm]]'),
      src('sessions/a-unresolved', '[[zz]]')
    )
    const first = buildLinkIndex(sources, NOW)
    const second = buildLinkIndex([...sources].reverse(), NOW)

    expect(JSON.stringify(second.edges)).toBe(JSON.stringify(first.edges))
    expect(JSON.stringify(second.unresolved)).toBe(JSON.stringify(first.unresolved))
    expect(JSON.stringify(second)).toBe(JSON.stringify(first))
    expect(first.unresolved.map((u) => `${u.from} ${u.line} ${u.target}`)).toEqual([
      'sessions/a-unresolved 1 zz',
      'sessions/z-unresolved 1 aa',
      'sessions/z-unresolved 1 zz',
      'sessions/z-unresolved 2 mm'
    ])
    expect(first.schema).toBe(1)
    expect(first.builtAt).toBe('2026-01-10T12:00:00.000Z')
  })
})

/** A deterministic corpus: no clock, no randomness. */
function corpus(count: number): PageSource[] {
  const pad = (n: number): string => String(n).padStart(5, '0')
  const filler = 'Some words about the work, `code` and a [link](x.md) that is not one.\n'.repeat(
    60
  )
  return Array.from({ length: count }, (_, i) => {
    const dir = i % 3 === 0 ? 'roadmap' : i % 3 === 1 ? 'sessions' : 'archive'
    const page = dir === 'roadmap' ? `roadmap/T${i}-card` : `${dir}/2026-01-01-${pad(i)}`
    const links =
      i % 2 === 0 ? `[[T${(i * 7) % count}]]` : `[[2026-01-01-${pad((i * 11) % count)}|note]]`
    return src(
      page,
      `---\nid: T${i}\ntitle: 'Page ${i}'\n---\n# Page ${i}\n\n${filler}## Links\n\n${links}\n\n\`\`\`\n[[in-a-fence]]\n\`\`\`\n`
    )
  })
}

describe('AC-11 — speed', () => {
  it('building the index for 2,100 pages stays under 500 ms', () => {
    const sources = corpus(2_100)
    const start = performance.now()
    const index = buildLinkIndex(sources, NOW)
    const elapsed = performance.now() - start

    expect(Object.keys(index.pages)).toHaveLength(2_100)
    expect(index.edges.length + index.unresolved.length).toBeGreaterThanOrEqual(1_100)
    expect(elapsed).toBeLessThan(500)
  })
})

describe('AC-12 — the committed fixture', () => {
  it('the committed fixture exercises every rule and has zero unresolved links', () => {
    const sources = fixtureSources()
    const index = buildLinkIndex(sources, NOW)
    expect(index.unresolved).toEqual([])

    const content = new Map(sources.map((s) => [s.page, s.content]))
    /** Every edge with the link as it was written. */
    const written = Object.entries(index.pages).flatMap(([from, page]) =>
      page.links.map((link) => ({
        from,
        raw: link.raw,
        target: link.raw.split('|')[0].split('#')[0].trim(),
        to: index.edges.find((e) => e.from === from && e.line === link.line)?.to,
        line: content.get(from)?.split('\n')[link.line - 1] ?? ''
      }))
    )
    const lastOf = (id: string): string => id.slice(id.lastIndexOf('/') + 1)
    // Rule 2: the page id as written. Rule 3: its stem. Rule 4: a bare card id.
    expect(written.some((w) => w.raw === 'roadmap/T10-memory-graph|the graph card' && w.to)).toBe(
      true
    )
    expect(written.some((w) => w.target === w.to)).toBe(true)
    expect(written.some((w) => w.to && w.target !== w.to && lastOf(w.to) === w.target)).toBe(true)
    expect(written.some((w) => w.target === 'T11')).toBe(true)
    expect(targets(index)).toContain('roadmap/T10-memory-graph > roadmap/T11-link-store')
    // An alias, a heading, and an `evidence:` line in the frontmatter of a decision.
    expect(written.some((w) => w.raw.includes('|'))).toBe(true)
    expect(written.some((w) => w.raw.includes('#'))).toBe(true)
    const inFrontmatter = written.find((w) => w.line.startsWith('evidence: [['))
    expect(inFrontmatter?.from).toBe('archive/cache-invalidation')
    expect(index.pages['archive/cache-invalidation'].kind).toBe('decision')
    expect(inFrontmatter?.to).toBe('archive/2025-12-30-ee11ff22')
    // A link inside a fence that must be skipped.
    expect(content.get('decisions')).toContain('[[no-such-page-in-a-fence]]')
    expect(written.map((w) => w.raw)).not.toContain('no-such-page-in-a-fence')
    // P1 a typed page, P2 a weekly page, a session like its directory.
    expect(index.pages['pages/gotcha-atomic-writes'].kind).toBe('gotcha')
    expect(index.pages['sessions/rollup-2026-W01'].kind).toBe('session')
    expect(targets(index)).toContain('sessions/rollup-2026-W01 > archive/2025-12-30-ee11ff22')
    expect(Object.keys(index.pages)).not.toContain('index')
    expect(Object.keys(index.pages)).not.toContain('where')
  })
})
