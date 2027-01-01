/**
 * Memory U3 S-1 — the typed page model: the page gate (AC-1) and the file format (AC-2).
 * Real fs under a tmp dir where a refusal code is the store's; everything else is pure.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { parseMemoryPage } from '../src/main/mcp/memory-core'
import { mintEntryId } from '../src/main/mcp/memory-entries'
import { parseMemoryAppend } from '../src/main/mcp/validate'
import {
  markPageRetracted,
  markPageSuperseded,
  parseTypedPage,
  pickPageName,
  renderTypedPage,
  slugForTitle,
  type TypedPageFields
} from '../src/main/mcp/memory-pages-core'
import { appendMemoryEntry, readMemoryList, readMemoryPage } from '../src/main/mcp/memory-store'
import { realTmpdir } from './helpers/tmp'

let dir: string
const NOW = Date.parse('2026-11-04T10:00:00Z')

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-pages-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('page gate accepts pages/<kind>-<slug> only', () => {
  it.each(['decision', 'gotcha', 'rule', 'concept'])('accepts a %s page', (kind) => {
    const res = parseMemoryPage(`pages/${kind}-typed-pages`)
    expect(res).toEqual({
      ok: true,
      value: {
        page: `pages/${kind}-typed-pages`,
        file: `pages/${kind}-typed-pages.md`,
        mode: 'append',
        requireExists: false,
        appendable: true
      }
    })
  })

  it('canonicalizes a trailing .md', () => {
    const res = parseMemoryPage('pages/decision-typed-pages.md')
    expect(res.ok && res.value.page).toBe('pages/decision-typed-pages')
  })

  it.each([
    'pages',
    'pages/decision/x',
    'pages/opinion-x',
    'pages/decision',
    'pages/decision-',
    'pages/Decision-x',
    'pages/decision-Typed',
    'pages/decision-a--b',
    'pages/decision-a.b',
    'pages/../decision-x'
  ])('refuses %s', (page) => {
    expect(parseMemoryPage(page).ok).toBe(false)
  })

  it('the store answers a third segment and an unknown kind with BAD_PAGE', async () => {
    for (const page of ['pages/decision/x', 'pages/opinion-x']) {
      expect(await readMemoryPage(dir, page)).toMatchObject({ ok: false, error: 'BAD_PAGE' })
      const res = await appendMemoryEntry({
        memoryDir: dir,
        page,
        entry: 'x',
        author: 'agent',
        now: NOW
      })
      expect(res).toMatchObject({ ok: false, error: 'BAD_PAGE' })
    }
  })
})

const LINK = '[[sessions/2026-11-04-7d2ce4e5]]'
const TITLE = 'Typed pages live under pages/ with a kind prefix'

const FULL: TypedPageFields = {
  id: 'e-1a2b3c4d',
  kind: 'decision',
  title: TITLE,
  valid_from: '2026-11-04',
  author: 'worker',
  evidence: [LINK, '[[pages/rule-never-bare-git-stash]]'],
  watches: ['src/main/mcp/memory-store.ts', 'memory'],
  supersedes: 'e-0f0f0f0f',
  superseded_by: 'e-2b2b2b2b',
  retracted: '2026-11-05',
  proposal: 'p-2026-11-04-0001',
  taint: 'tool-output'
}

const KEYS = Object.keys(FULL)

async function writeTyped(extra: Record<string, unknown> = {}) {
  return appendMemoryEntry({
    memoryDir: dir,
    page: 'pages/decision-typed-pages',
    entry: 'Because the page gate takes two segments.',
    title: TITLE,
    evidence: [LINK],
    author: 'agent',
    now: NOW,
    ...extra
  })
}

const readPageFile = (page: string): Promise<string> =>
  fs.readFile(path.join(dir, `${page}.md`), 'utf8')

describe('typed page frontmatter round-trips and requires evidence', () => {
  it('yields the same fields in the same key order', () => {
    const text = renderTypedPage(
      FULL,
      'Body line.\n\n> provenance: author=worker · at=2026-11-04\n'
    )
    const parsed = parseTypedPage(text)
    expect(parsed?.fields).toEqual(FULL)
    expect(Object.keys(parsed!.fields)).toEqual(KEYS)
    expect(parsed!.body).toBe('Body line.\n\n> provenance: author=worker · at=2026-11-04\n')
    const written = text.split('\n---\n')[0].split('\n').slice(1)
    expect(written.map((l) => l.split(':')[0])).toEqual(KEYS)
    expect(written).toContain(`evidence: ['${LINK}', '[[pages/rule-never-bare-git-stash]]']`)
    expect(written).toContain('watches: [src/main/mcp/memory-store.ts, memory]')
    expect(written).toContain(`title: ${TITLE}`)
  })

  it('leaves out the optional keys a page does not have', () => {
    const { id, kind, title, valid_from, author, evidence } = FULL
    const bare = { id, kind, title, valid_from, author, evidence }
    const parsed = parseTypedPage(renderTypedPage(bare, 'x\n'))
    expect(parsed?.fields).toEqual(bare)
    expect(Object.keys(parsed!.fields)).toEqual(Object.keys(bare))
  })

  it.each([
    'Use: a colon',
    'A # that is not a comment',
    '"Quoted" title',
    "It's quoted",
    '[bracketed] start',
    'true',
    '2026',
    'ends with a colon:',
    'back\\slash and "quote": both',
    'pasted\u2028line separator',
    'pasted\u2029paragraph separator'
  ])('round-trips the title %s', (title) => {
    const parsed = parseTypedPage(renderTypedPage({ ...FULL, title }, 'x\n'))
    expect(parsed?.fields.title).toBe(title)
  })

  it('round-trips watches that a flow list would otherwise break', () => {
    const watches = ['app/[id]/page.tsx', "it's", '@scope/pkg/', 'memory']
    const parsed = parseTypedPage(renderTypedPage({ ...FULL, watches }, 'x\n'))
    expect(parsed?.fields.watches).toEqual(watches)
  })

  it('reads the block lists and quotes an editor rewrites frontmatter into', () => {
    const text = [
      '---',
      'id: e-1a2b3c4d',
      'kind: rule',
      'title: "Never bare git stash"',
      'valid_from: 2026-11-04',
      'author: human',
      'evidence:',
      `  - "${LINK}"`,
      'watches:',
      '  - src/main/',
      '---',
      '',
      'Body'
    ].join('\r\n')
    expect(parseTypedPage(text)?.fields).toMatchObject({
      title: 'Never bare git stash',
      evidence: [LINK],
      watches: ['src/main/']
    })
  })

  it('is not a typed page without the frontmatter it needs', () => {
    expect(parseTypedPage('# A note\n')).toBeNull()
    expect(parseTypedPage('---\nkind: opinion\n---\n')).toBeNull()
  })

  it('slugs a title: lowercased, folded to dashes, trimmed, cut to 60', () => {
    expect(slugForTitle('  Never `git stash` -- ever!  ')).toBe('never-git-stash-ever')
    expect(slugForTitle('Café naïve façade')).toBe('cafe-naive-facade')
    expect(slugForTitle('x'.repeat(59) + ' tail')).toBe('x'.repeat(59))
    expect(slugForTitle('y'.repeat(80))).toBe('y'.repeat(60))
    expect(slugForTitle('!!!')).toBe('untitled')
  })

  it('gives a taken slug -2, then -3', () => {
    const taken = new Set(['rule-a-b'])
    expect(pickPageName('rule', 'A b', taken)).toBe('rule-a-b-2')
    taken.add('rule-a-b-2')
    expect(pickPageName('rule', 'A b', taken)).toBe('rule-a-b-3')
    expect(pickPageName('gotcha', 'A b', taken)).toBe('gotcha-a-b')
  })

  it('the store writes the page under its title slug, with its id and provenance', async () => {
    const res = await writeTyped({ watches: ['src/main/mcp/', ' two words '] })
    const page = `pages/decision-${slugForTitle(TITLE)}`
    const id = mintEntryId(`${TITLE}\nBecause the page gate takes two segments.`, '2026-11-04')
    expect(res).toMatchObject({ ok: true, page, file: `${page}.md`, entryId: id })
    const text = await readPageFile(page)
    expect(parseTypedPage(text)?.fields).toEqual({
      id,
      kind: 'decision',
      title: TITLE,
      valid_from: '2026-11-04',
      author: 'agent',
      evidence: [LINK],
      watches: ['src/main/mcp/', 'two-words']
    })
    expect(text).toMatch(
      /\n---\n\nBecause the page gate takes two segments\.\n\n> provenance: author=agent · at=2026-11-04\n$/
    )
  })

  it('hashes the id from the title and the body as given', async () => {
    const res = await writeTyped({ entry: '\n    an indented first line' })
    expect(res).toMatchObject({
      ok: true,
      entryId: mintEntryId(`${TITLE}\n\n    an indented first line`, '2026-11-04')
    })
  })

  it('a second page of the same title is a new file, never an overwrite', async () => {
    const first = await writeTyped()
    const before = await readPageFile((first as { page: string }).page)
    const second = await writeTyped()
    expect(second).toMatchObject({ ok: true, page: `pages/decision-${slugForTitle(TITLE)}-2` })
    expect((second as { entryId: string }).entryId).not.toBe((first as { entryId: string }).entryId)
    expect(await readPageFile((first as { page: string }).page)).toBe(before)
  })

  it('keeps the date, proposal and taint consolidation gives a page', async () => {
    const res = await writeTyped({
      validFrom: '2026-11-01',
      proposal: 'p-2026-11-04-0001',
      taint: 'tool-output'
    })
    if (!res.ok) throw new Error(res.detail)
    expect(res.entryId).toBe(
      mintEntryId(`${TITLE}\nBecause the page gate takes two segments.`, '2026-11-01')
    )
    expect(parseTypedPage(await readPageFile(res.page))?.fields).toMatchObject({
      valid_from: '2026-11-01',
      proposal: 'p-2026-11-04-0001',
      taint: 'tool-output'
    })
  })

  // A token shape, assembled here so no credential-shaped literal is committed.
  const TOKEN = 'ghp_' + 'a'.repeat(36)

  it.each([
    ['no evidence', { evidence: undefined }],
    ['empty evidence', { evidence: [] }],
    ['six links', { evidence: Array.from({ length: 6 }, () => LINK) }],
    ['a bare page id', { evidence: ['sessions/2026-11-04-7d2ce4e5'] }],
    ['a label form', { evidence: ['[[sessions/x|label]]'] }],
    ['a .md suffix', { evidence: ['[[sessions/x.md]]'] }],
    ['a page the gate refuses', { evidence: [LINK, '[[pages/opinion-x]]'] }],
    ['no title', { title: undefined }],
    ['a two-line title', { title: 'one\ntwo' }],
    ['an over-long title', { title: 'x'.repeat(121) }],
    ['a secret in the title', { title: `Use ${TOKEN}` }],
    ['a secret in the body', { entry: `Use ${TOKEN}` }],
    ['a secret in a watch', { watches: [TOKEN] }],
    ['a date that is not one', { validFrom: '2026-11-01\nauthor: human' }]
  ])('refuses %s with BAD_ENTRY and writes nothing', async (_name, extra) => {
    const res = await writeTyped(extra)
    expect(res).toMatchObject({ ok: false, error: 'BAD_ENTRY' })
    expect(await fs.readdir(dir)).toEqual([])
    if (!res.ok) expect(res.detail).not.toContain(TOKEN)
  })
})

describe('a byte order mark at the start of a typed page', () => {
  const page = (eol: string): string =>
    '\ufeff' +
    renderTypedPage(
      {
        id: 'e-1a2b3c4d',
        kind: 'rule',
        title: 'Never a bare git stash',
        valid_from: '2026-11-04',
        author: 'agent',
        evidence: ['[[decisions]]']
      },
      'The stash stack is shared.\n'
    ).replace(/\n/g, eol)

  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n']
  ])('is read past (%s)', (_name, eol) => {
    expect(parseTypedPage(page(eol))?.fields.id).toBe('e-1a2b3c4d')
  })

  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n']
  ])('stays in the file when only superseded_by is added (%s)', (_name, eol) => {
    const marked = markPageSuperseded(page(eol), 'e-99999999', new Set())
    expect(marked).not.toBeNull()
    expect(marked!.startsWith('\ufeff---')).toBe(true)
    expect(marked!.replace(`superseded_by: e-99999999${eol}`, '')).toBe(page(eol))
  })
})

describe('the one writer of retracted (memory U3 S-5, K1)', () => {
  const page = (eol: string, over: Partial<TypedPageFields> = {}): string =>
    renderTypedPage(
      {
        id: 'e-1a2b3c4d',
        kind: 'rule',
        title: 'Never a bare git stash',
        valid_from: '2026-11-04',
        author: 'worker',
        evidence: ['[[decisions]]'],
        proposal: 'p-2026-11-04-0001',
        ...over
      },
      'The stash stack is shared.\n'
    ).replace(/\n/g, eol)

  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n']
  ])('adds the key before proposal and changes no other line (%s)', (_name, eol) => {
    const marked = markPageRetracted(page(eol), '2026-11-10')!
    expect(marked).toContain(`retracted: 2026-11-10${eol}proposal: p-2026-11-04-0001`)
    expect(marked.replace(`retracted: 2026-11-10${eol}`, '')).toBe(page(eol))
    expect(parseTypedPage(marked)?.fields.retracted).toBe('2026-11-10')
  })

  it('keeps superseded_by above it', () => {
    const marked = markPageRetracted(page('\n', { superseded_by: 'e-99999999' }), '2026-11-10')!
    expect(marked).toContain('superseded_by: e-99999999\nretracted: 2026-11-10\n')
  })

  it('writes nothing on a page already retracted, or one that is not typed', () => {
    expect(markPageRetracted(markPageRetracted(page('\n'), '2026-11-10')!, '2026-11-11')).toBeNull()
    expect(markPageRetracted('# Decisions\n', '2026-11-10')).toBeNull()
    expect(markPageRetracted(page('\n'), '2026-11-10\nauthor: human')).toBeNull()
  })
})

describe('the pages list and a typed page that does not parse', () => {
  it('says the row is unreadable, and says nothing on a page that parses', async () => {
    const pages = path.join(dir, 'pages')
    await fs.mkdir(pages, { recursive: true })
    const good = renderTypedPage(
      {
        id: 'e-1a2b3c4d',
        kind: 'rule',
        title: 'A rule that reads',
        valid_from: '2026-11-04',
        author: 'agent',
        evidence: ['[[decisions]]']
      },
      'Body.\n'
    )
    await fs.writeFile(path.join(pages, 'rule-good.md'), good)
    // Two hand edits that leave a page unparsable.
    await fs.writeFile(path.join(pages, 'rule-blank-first.md'), `\n${good}`)
    await fs.writeFile(path.join(pages, 'rule-no-author.md'), good.replace('author: agent\n', ''))

    const res = await readMemoryList(dir, { view: 'pages' })

    const unreadable = 'frontmatter does not parse'
    expect(res.ok && res.items).toEqual([
      { page: 'pages/rule-blank-first', title: 'rule-blank-first', unreadable },
      { page: 'pages/rule-good', title: 'A rule that reads' },
      { page: 'pages/rule-no-author', title: 'rule-no-author', unreadable }
    ])
  })
})

describe('the gate takes what the store takes', () => {
  const args = (extra: Record<string, unknown>): Record<string, unknown> => ({
    folder: '/work/example-web',
    page: 'pages/rule-x',
    entry: 'Body.',
    title: 'A title',
    evidence: ['[[decisions]]'],
    ...extra
  })
  const links = (n: number): string[] => Array.from({ length: n }, () => '[[decisions]]')

  it.each([
    ['a title of 120 characters', { title: 'x'.repeat(120) }],
    ['120 characters inside spaces', { title: `  ${'x'.repeat(120)}  ` }],
    ['five links', { evidence: links(5) }]
  ])('accepts %s', (_name, extra) => {
    expect(parseMemoryAppend(args(extra)).ok).toBe(true)
  })

  it.each([
    ['a title of 121 characters', { title: 'x'.repeat(121) }],
    ['six links', { evidence: links(6) }]
  ])('refuses %s with BAD_ARGS, so nobody is asked to approve it', (_name, extra) => {
    expect(parseMemoryAppend(args(extra))).toMatchObject({ ok: false, error: 'BAD_ARGS' })
  })
})

describe('a watch that YAML would read as something other than a string', () => {
  const WATCHES = ['null', 'True', 'no', '1', '1.5', '1e5', '0x1F', '0o17', '.inf', '.NaN']
  const page = renderTypedPage(
    {
      id: 'e-1a2b3c4d',
      kind: 'rule',
      title: 'Quoted watches',
      valid_from: '2026-11-04',
      author: 'agent',
      evidence: ['[[decisions]]'],
      watches: [...WATCHES, 'wake', 'src/main/pty.ts']
    },
    'Body.\n'
  )

  it('is written quoted, and a word or a path stays plain', () => {
    const quoted = WATCHES.map((w) => `'${w}'`).join(', ')
    expect(page).toContain(`watches: [${quoted}, wake, src/main/pty.ts]\n`)
  })

  it('reads back as the same strings', () => {
    expect(parseTypedPage(page)?.fields.watches).toEqual([...WATCHES, 'wake', 'src/main/pty.ts'])
  })
})

describe('the refusal of a page with too many segments', () => {
  const detail = (page: string): string => {
    const res = parseMemoryPage(page)
    return res.ok ? '' : res.detail
  }

  it.each(['pages/rule/x', 'pages/rule/x/y'])('names the typed page shape for %s', (page) => {
    expect(detail(page)).toContain('pages/<decision|gotcha|rule|concept>-<slug>')
  })

  it('says only what it said before for another directory', () => {
    expect(detail('roadmap/a/b')).toBe('page has too many path segments')
  })
})
