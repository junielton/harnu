import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { validateWalkScript, type WalkProbe } from '../src/shared/walk-schema'
import { createWalkProbe } from '../src/main/walk/walk-links'
import { realTmpdir } from './helpers/tmp'

/** A complete, valid `check` walk (neutral sample data). */
function script(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: 'Search box on the notes list',
    purpose: 'check',
    source: { kind: 'feature', text: 'A search box that filters the notes list as you type.' },
    checks: [check()],
    ...over
  }
}

function check(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'c1',
    title: 'Typing narrows the list',
    why: 'The box filters notes as you type; it is the whole feature.',
    where: { text: 'example-web, Notes page' },
    do: [{ text: 'Open the Notes page and type `standup`.', see: 'Only two notes stay.' }],
    passes: 'The list shows exactly 2 rows.',
    fails: 'More than 2 rows or an empty list.',
    check: { how: 'curl the preview and count the rows' },
    ...over
  }
}

function rules(input: unknown, probe: WalkProbe): string[] {
  const r = validateWalkScript(input, probe)
  return r.ok ? [] : r.violations.map((v) => `${v.path} ${v.rule}`)
}

let dir: string
let probe: WalkProbe

beforeEach(() => {
  dir = mkdtempSync(join(realTmpdir(), 'walk-schema-'))
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'src', 'filter.ts'), 'export {}\n')
  mkdirSync(join(dir, 'docs'), { recursive: true })
  writeFileSync(join(dir, 'docs', 'ok.png'), Buffer.alloc(1024))
  writeFileSync(join(dir, 'docs', 'big.png'), Buffer.alloc(2 * 1024 * 1024 + 1))
  probe = createWalkProbe({
    folder: dir,
    knownFolders: [dir, '/work/other'],
    cardSlugs: () => ['t100-card'],
    mission: () => null,
    imageRoots: []
  })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('walk script schema', () => {
  it('refuses an http(s) URL in prose and says where it belongs (BUG-293)', () => {
    const urlIn = (field: string, c: Record<string, unknown>): string[] =>
      rules(script({ checks: [c] }), probe).filter((r) => r.includes('URL_IN_PROSE'))
    // a step's text, `passes`, `fails` and `undo` are prose: a URL there is refused, at its own path
    expect(
      urlIn(
        'do',
        check({ do: [{ text: 'Open http://localhost:8000/notes now.', see: 'A list.' }] })
      )
    ).toEqual(['$.checks[0].do[0].text URL_IN_PROSE'])
    expect(urlIn('passes', check({ passes: 'It redirects to https://example.com/ok.' }))).toEqual([
      '$.checks[0].passes URL_IN_PROSE'
    ])
    expect(urlIn('fails', check({ fails: 'A 404 on https://example.com/missing.' }))).toEqual([
      '$.checks[0].fails URL_IN_PROSE'
    ])
    expect(urlIn('undo', check({ undo: 'Reset it at http://localhost:8000/reset.' }))).toEqual([
      '$.checks[0].undo URL_IN_PROSE'
    ])
    // a URL inside a backtick chip is still a URL in prose
    expect(
      urlIn('do', check({ do: [{ text: 'Open `http://localhost:8000`.', see: 'A page.' }] }))
    ).toEqual(['$.checks[0].do[0].text URL_IN_PROSE'])
    // the script is refused whole, and the message names the two homes
    const r = validateWalkScript(
      script({ checks: [check({ passes: 'See https://example.com/x.' })] }),
      probe
    )
    expect(r.ok).toBe(false)
    if (!r.ok) {
      const v = r.violations.find((x) => x.rule === 'URL_IN_PROSE')!
      expect(v.message).toMatch(/where\.links/)
      expect(v.message).toMatch(/block/)
    }
    // the same URL as a `where.links` entry is the right home: accepted
    expect(
      rules(
        script({
          checks: [
            check({
              where: {
                text: 'example-web, Notes page',
                links: [
                  {
                    label: 'Notes page',
                    kind: 'url',
                    target: 'http://localhost:8000/notes',
                    checked: { status: 'unchecked', at: '2026-11-18T10:00:00Z' }
                  }
                ]
              }
            })
          ]
        }),
        probe
      )
    ).toEqual([])
    // a command in a block is the right home for a command; the block text is not prose
    expect(
      rules(
        script({
          checks: [
            check({
              do: [
                {
                  text: 'Run this in a terminal.',
                  see: 'JSON comes back.',
                  block: { text: 'curl http://localhost:8000/health' }
                }
              ]
            })
          ]
        }),
        probe
      )
    ).toEqual([])
  })

  it('accepts an undo with a copy chip and the old plain string', () => {
    expect(
      rules(
        script({ checks: [check({ undo: 'Run `./bin/reset --seed` to restore the data.' })] }),
        probe
      )
    ).toEqual([])
    expect(rules(script({ checks: [check({ undo: 'Clear the search box.' })] }), probe)).toEqual([])
    // a chip in `undo` that looks like a secret is refused like any other chip
    expect(
      rules(
        script({
          checks: [check({ undo: 'Run `export TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789`.' })]
        }),
        probe
      )
    ).toContain('$.checks[0].undo SECRET')
  })

  it('accepts a complete script', () => {
    const r = validateWalkScript(script(), probe)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.script.purpose).toBe('check')
  })

  it('refuses an incomplete check, one violation per rule', () => {
    const bare = check()
    delete bare.where
    delete bare.passes
    delete bare.fails
    delete bare.check
    bare.do = [{ text: 'Open it.' }]
    const r = validateWalkScript(script({ checks: [bare] }), probe)
    expect(r.ok).toBe(false)
    const got = rules(script({ checks: [bare] }), probe)
    expect(got).toEqual(
      expect.arrayContaining([
        '$.checks[0].where MISSING',
        '$.checks[0].do[0].see MISSING',
        '$.checks[0].passes MISSING',
        '$.checks[0].fails MISSING',
        '$.checks[0].check NO_CHECK_OR_NOTHING_FROM_HERE'
      ])
    )
    // one violation per rule: the same rule at the same path is never listed twice
    expect(new Set(got).size).toBe(got.length)

    // `nothingFromHere` satisfies the "agent check" rule; both together do not
    expect(
      rules(
        script({ checks: [check({ check: undefined, nothingFromHere: 'Needs eyes.' })] }),
        probe
      )
    ).toEqual([])
    expect(rules(script({ checks: [check({ nothingFromHere: 'Needs eyes.' })] }), probe)).toContain(
      '$.checks[0].check BOTH_CHECK_AND_NOTHING_FROM_HERE'
    )

    // a `learn` walk: `fails` is optional and `teach` is accepted
    const learn = check({
      teach: { what: 'A debounced filter.', why: 'The list is small.' },
      more: 'Why this matters.'
    })
    delete learn.fails
    expect(rules(script({ purpose: 'learn', checks: [learn] }), probe)).toEqual([])
    // the same check in a `check` walk misses `fails`
    expect(rules(script({ purpose: 'check', checks: [learn] }), probe)).toContain(
      '$.checks[0].fails MISSING'
    )
  })

  it('accepts a `guide` walk: steps only, `fails` optional, no `teach` (T924)', () => {
    const steps = check()
    delete steps.fails
    const r = validateWalkScript(script({ purpose: 'guide', checks: [steps] }), probe)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.script.purpose).toBe('guide')
    // a guide walk carries no teaching prose: explanation is on demand (Explain more)
    expect(
      rules(
        script({ purpose: 'guide', checks: [check({ teach: { what: 'A debounced filter.' } })] }),
        probe
      )
    ).toContain('$.checks[0].teach NOT_IN_GUIDE')
    // `more` is the on-demand answer and stays allowed
    expect(
      rules(script({ purpose: 'guide', checks: [check({ more: 'Why this matters.' })] }), probe)
    ).toEqual([])
    // an unknown purpose is still refused
    expect(rules(script({ purpose: 'demo' }), probe)).toContain('$.purpose BAD_VALUE')
  })

  it('enforces the caps, counts and cross-check rules', () => {
    const long = 'x'.repeat(300)
    const got = rules(
      script({
        checks: [
          check({
            title: 'T'.repeat(51),
            passes: long,
            do: Array.from({ length: 9 }, () => ({ text: 'a', see: 'b' })),
            blocks: ['c9']
          }),
          check({ id: 'c1' })
        ]
      }),
      probe
    )
    expect(got).toEqual(
      expect.arrayContaining([
        '$.checks[0].title TOO_LONG',
        '$.checks[0].passes TOO_LONG',
        '$.checks[0].do TOO_MANY',
        '$.checks[0].blocks UNKNOWN_CHECK',
        '$.checks[1].id DUPLICATE_ID'
      ])
    )
    // a blocked check must come later
    const back = rules(
      script({ checks: [check({ id: 'c1' }), check({ id: 'c2', blocks: ['c1'] })] }),
      probe
    )
    expect(back).toContain('$.checks[1].blocks NOT_LATER')
    // a refused script is refused whole: a non-object is one violation
    expect(rules('nope', probe)).toEqual(['$ NOT_AN_OBJECT'])
  })

  it('refuses an unopenable link, an emoji, a secret and a placeholder', () => {
    const links = [
      { label: 'ok file', kind: 'file', target: 'src/filter.ts', line: 3 },
      { label: 'ghost', kind: 'file', target: 'src/nope.ts' },
      { label: 'escape', kind: 'file', target: '../outside.ts' },
      { label: 'pr', kind: 'pr', target: '101' },
      { label: 'bad pr', kind: 'pr', target: 'abc' },
      {
        label: 'url',
        kind: 'url',
        target: 'https://example.org/x',
        checked: { status: 'ok', at: '2026-11-17T21:10:00Z' }
      },
      { label: 'url no checked', kind: 'url', target: 'https://example.org/y' },
      {
        label: 'js',
        kind: 'url',
        target: 'javascript:alert(1)',
        checked: { status: 'ok', at: '2026-11-17T21:10:00Z' }
      },
      { label: 'folder', kind: 'folder', target: '/work/other' },
      { label: 'unknown folder', kind: 'folder', target: '/work/unknown' }
    ]
    const got = rules(script({ checks: [check({ where: { text: 'here', links } })] }), probe)
    const at = (i: number): string => `$.checks[0].where.links[${i}]`
    expect(got).toEqual(
      expect.arrayContaining([
        `${at(1)}.target FILE_NOT_FOUND`,
        `${at(2)}.target FILE_NOT_FOUND`,
        `${at(4)}.target PR_NOT_A_NUMBER`,
        `${at(6)}.checked MISSING`,
        `${at(7)}.target URL_NOT_HTTP`,
        `${at(9)}.target FOLDER_UNKNOWN`
      ])
    )
    for (const i of [0, 3, 5, 8]) expect(got.some((g) => g.startsWith(at(i)))).toBe(false)

    // a `where` that names no place is refused on its own text, not only when `where` is absent
    expect(rules(script({ checks: [check({ where: {} })] }), probe)).toContain(
      '$.checks[0].where.text MISSING'
    )
    expect(rules(script({ checks: [check({ where: { text: '  ' } })] }), probe)).toContain(
      '$.checks[0].where.text MISSING'
    )

    // a click path needs `approximate`
    expect(
      rules(script({ checks: [check({ where: { text: 'here', path: 'Menu > Notes' } })] }), probe)
    ).toContain('$.checks[0].where.approximate MISSING')
    expect(
      rules(
        script({
          checks: [check({ where: { text: 'here', path: 'Menu > Notes', approximate: false } })]
        }),
        probe
      )
    ).toEqual([])

    // images: inside the jail and at most 2 MB
    const img = (src: string): Record<string, unknown> => ({ src, alt: 'a', kind: 'expected' })
    const imgs = rules(
      script({ checks: [check({ images: [img('docs/ok.png'), img('docs/big.png')] })] }),
      probe
    )
    expect(imgs).toEqual(['$.checks[0].images[1].src IMAGE_TOO_BIG'])
    expect(rules(script({ checks: [check({ images: [img('/etc/passwd.png')] })] }), probe)).toEqual(
      ['$.checks[0].images[0].src IMAGE_OUTSIDE_JAIL']
    )
    expect(
      rules(script({ checks: [check({ images: [img('docs/missing.png')] })] }), probe)
    ).toEqual(['$.checks[0].images[0].src IMAGE_MISSING'])

    // an image reached through a symlink that leaves the jail is outside it
    const outside = mkdtempSync(join(realTmpdir(), 'walk-outside-'))
    writeFileSync(join(outside, 'x.png'), Buffer.alloc(10))
    symlinkSync(outside, join(dir, 'docs', 'link'))
    expect(rules(script({ checks: [check({ images: [img('docs/link/x.png')] })] }), probe)).toEqual(
      ['$.checks[0].images[0].src IMAGE_OUTSIDE_JAIL']
    )
    rmSync(outside, { recursive: true, force: true })

    // an emoji, a secret-looking value and a <placeholder> in a command
    const text = rules(
      script({
        title: 'Search box 🚀',
        checks: [
          check({
            passes: 'It works ✅',
            do: [
              {
                text: 'Run it.',
                see: 'Output.',
                block: { text: 'curl -H "Authorization: Bearer abcdef1234567890abcdef" localhost' }
              },
              { text: 'Run it.', see: 'Output.', block: { text: 'git checkout <branch-name>' } }
            ],
            check: { how: 'export API_TOKEN=abcdef1234567890abcdef then run' }
          })
        ]
      }),
      probe
    )
    expect(text).toEqual(
      expect.arrayContaining([
        '$.title EMOJI',
        '$.checks[0].passes EMOJI',
        '$.checks[0].do[0].block.text SECRET',
        '$.checks[0].do[1].block.text PLACEHOLDER_IN_COMMAND',
        '$.checks[0].check.how SECRET'
      ])
    )
  })

  it('validates pre-closed rows and the left-out list', () => {
    const closed = check({ id: 'c2', status: 'verified', evidence: 'Seen in the PR.' })
    expect(rules(script({ checks: [check(), closed] }), probe)).toEqual([])
    expect(
      rules(script({ checks: [check({ id: 'c2', status: 'caveat', evidence: 'Seen.' })] }), probe)
    ).toContain('$.checks[0].openPr MISSING')
    expect(rules(script({ checks: [check({ id: 'c2', status: 'verified' })] }), probe)).toContain(
      '$.checks[0].evidence MISSING'
    )
    expect(
      rules(script({ leftOut: [{ text: 'Rename the file', owner: 'someone' }] }), probe)
    ).toContain('$.leftOut[0].owner BAD_VALUE')
  })
})

// The rules the spec's conformance matrix cites by name (guided walks S-7, AC-38). Each is also exercised inside the
// broader tests above; these say the one rule in the words the matrix uses.
describe('walk script schema: the rules the matrix cites by name', () => {
  const withBlock = (text: string): Record<string, unknown> =>
    script({ checks: [check({ do: [{ text: 'Run it.', see: 'Output.', block: { text } }] })] })

  it('refuses a secret', () => {
    expect(
      rules(withBlock('curl -H "Authorization: Bearer abcdef1234567890abcdef" localhost'), probe)
    ).toContain('$.checks[0].do[0].block.text SECRET')
    expect(
      rules(
        script({ checks: [check({ check: { how: 'export API_TOKEN=abcdef1234567890abcdef' } })] }),
        probe
      )
    ).toContain('$.checks[0].check.how SECRET')
    expect(rules(withBlock('curl localhost:3000/notes'), probe)).toEqual([])
  })

  it('refuses an emoji', () => {
    expect(rules(script({ title: 'Search box 🚀' }), probe)).toContain('$.title EMOJI')
    expect(rules(script({ checks: [check({ passes: 'It works ✅' })] }), probe)).toContain(
      '$.checks[0].passes EMOJI'
    )
    // the six glyph characters are plain text, never an emoji
    expect(rules(script({ checks: [check({ passes: '✓ ✗ ! - ⚑ ?' })] }), probe)).toEqual([])
  })

  it('refuses a placeholder', () => {
    expect(rules(withBlock('git checkout <branch-name>'), probe)).toContain(
      '$.checks[0].do[0].block.text PLACEHOLDER_IN_COMMAND'
    )
    expect(rules(withBlock('git checkout feature/notes-search'), probe)).toEqual([])
  })

  it('accepts a pre-closed row', () => {
    const closed = check({ id: 'c2', status: 'verified', evidence: 'Seen in the PR.' })
    expect(rules(script({ checks: [check(), closed] }), probe)).toEqual([])
    // a closed row without its evidence is refused
    expect(rules(script({ checks: [check({ id: 'c2', status: 'verified' })] }), probe)).toContain(
      '$.checks[0].evidence MISSING'
    )
  })

  it('accepts a pre-closed row and left out', () => {
    const closed = check({ id: 'c2', status: 'verified', evidence: 'Seen in the PR.' })
    const out = [
      { text: 'Rename the file', owner: 'ours' },
      { text: 'Pick the colour', owner: 'decision' }
    ]
    expect(rules(script({ checks: [check(), closed], leftOut: out }), probe)).toEqual([])
    // a decision is not a step: it goes to leftOut with an owner of `decision`; an unknown owner is refused
    expect(rules(script({ leftOut: [{ text: 'Rename it', owner: 'someone' }] }), probe)).toContain(
      '$.leftOut[0].owner BAD_VALUE'
    )
  })

  it('requires where', () => {
    const bare = check()
    delete bare.where
    expect(rules(script({ checks: [bare] }), probe)).toContain('$.checks[0].where MISSING')
    expect(rules(script({ checks: [check({ where: { text: '  ' } })] }), probe)).toContain(
      '$.checks[0].where.text MISSING'
    )
  })

  it('requires check or nothingFromHere', () => {
    expect(rules(script({ checks: [check({ check: undefined })] }), probe)).toContain(
      '$.checks[0].check NO_CHECK_OR_NOTHING_FROM_HERE'
    )
    expect(
      rules(
        script({ checks: [check({ check: undefined, nothingFromHere: 'Needs eyes.' })] }),
        probe
      )
    ).toEqual([])
  })

  it('requires approximate on a click path', () => {
    expect(
      rules(script({ checks: [check({ where: { text: 'here', path: 'Menu > Notes' } })] }), probe)
    ).toContain('$.checks[0].where.approximate MISSING')
    for (const approximate of [true, false])
      expect(
        rules(
          script({
            checks: [check({ where: { text: 'here', path: 'Menu > Notes', approximate } })]
          }),
          probe
        )
      ).toEqual([])
  })

  it('caps do items', () => {
    const items = (n: number): Record<string, unknown>[] =>
      Array.from({ length: n }, () => ({ text: 'a', see: 'b' }))
    expect(rules(script({ checks: [check({ do: items(8) })] }), probe)).toEqual([])
    expect(rules(script({ checks: [check({ do: items(9) })] }), probe)).toContain(
      '$.checks[0].do TOO_MANY'
    )
  })

  it('caps the table', () => {
    const rows = (n: number): Record<string, unknown>[] =>
      Array.from({ length: n }, (_, i) => ({
        item: `row ${i}`,
        shows: 'a value',
        source: 'the spec'
      }))
    expect(rules(script({ checks: [check({ table: rows(12) })] }), probe)).toEqual([])
    expect(rules(script({ checks: [check({ table: rows(13) })] }), probe)).toContain(
      '$.checks[0].table TOO_MANY'
    )
  })
})
