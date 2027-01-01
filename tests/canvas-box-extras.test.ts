import { describe, it, expect } from 'vitest'
import {
  hasBoxRow,
  holdsOperatorContent,
  leastRowWidth,
  linkRefProblem,
  rowName,
  runWords,
  shownLinks,
  shownParts,
  shownRun,
  writeBoxExtras,
  type BoxExtraFields
} from '../src/shared/canvas-box-extras'

/**
 * Canvas links and texts S-1: the one module that knows the three keys of a box — what is shown,
 * what is kept without being understood, the order, the limits and the measures of the row. The
 * verb-level criteria are in `mcp-canvas-extras.test.ts`; these pin the module the pane will share.
 */

const json = (v: unknown): string => JSON.stringify(v)

function written(
  props: Record<string, unknown> | undefined,
  fields: BoxExtraFields
): Record<string, unknown> | undefined {
  const res = writeBoxExtras(props, fields)
  if (!res.ok) throw new Error(`${res.code}: ${res.error}`)
  return res.props
}

const refused = (props: Record<string, unknown> | undefined, fields: BoxExtraFields): string => {
  const res = writeBoxExtras(props, fields)
  return res.ok ? 'written' : res.code
}

const part = (by: string, body: string): Record<string, unknown> => ({ by, body })
const card = (ref: string, by = 'operator'): Record<string, unknown> => ({ kind: 'card', ref, by })

describe('what is shown', () => {
  it('only parts, links and runs with a known author and a known form', () => {
    expect(
      shownParts([part('agent', 'a'), part('robot', 'b'), { body: 'c' }, { by: 'operator' }, 'd'])
    ).toEqual([{ by: 'agent', body: 'a' }])
    expect(
      shownLinks([
        card('T1'),
        { kind: 'issue', ref: '9', by: 'agent' },
        card('T2', 'robot'),
        { kind: 'url', ref: 'ftp://nowhere', by: 'agent' }
      ])
    ).toEqual([card('T1'), { kind: 'url', ref: 'ftp://nowhere', by: 'agent' }])
    expect(shownRun({ model: 'sonnet', effort: 'max2', by: 'agent' })).toEqual({
      model: 'sonnet',
      by: 'agent'
    })
    expect(shownRun({ model: 'sonnet', by: 'robot' })).toBeUndefined()
    expect(shownRun('sonnet')).toBeUndefined()
    expect(shownParts('plain')).toEqual([])
  })

  it('a row is there for anything shown, and for nothing else', () => {
    expect(hasBoxRow(undefined)).toBe(false)
    expect(hasBoxRow({ subtitle: 'x', text: [] })).toBe(false)
    expect(hasBoxRow({ text: [part('robot', 'b')] })).toBe(false)
    expect(hasBoxRow({ text: [part('agent', 'b')] })).toBe(true)
    expect(hasBoxRow({ links: [card('T1')] })).toBe(true)
    expect(hasBoxRow({ run: { effort: 'low', by: 'agent' } })).toBe(true)
  })
})

describe('what is the operator’s', () => {
  it.each([
    ['their part', { text: [part('operator', 'a')] }],
    ['a part with no known author', { text: [part('robot', 'a')] }],
    [
      'an agent part with a key this version does not know',
      { text: [{ ...part('agent', 'a'), pinned: true }] }
    ],
    ['a text that is no list', { text: 'plain' }],
    ['their link', { links: [card('T1')] }],
    ['a link of another kind', { links: [{ kind: 'issue', ref: '1', by: 'agent' }] }],
    ['links that are no list', { links: {} }],
    ['their run', { run: { model: 'opus', by: 'operator' } }],
    ['a run with an effort this version does not know', { run: { effort: 'max2', by: 'agent' } }],
    [
      'a run with a key this version does not know',
      { run: { model: 'opus', budget: 1, by: 'agent' } }
    ],
    ['a run that is no object', { run: 'opus' }]
  ])('%s', (_name, props) => {
    expect(holdsOperatorContent(props)).toBe(true)
  })

  it('what a session wrote is not', () => {
    expect(holdsOperatorContent(undefined)).toBe(false)
    expect(
      holdsOperatorContent({
        text: [part('agent', 'a')],
        links: [card('T1', 'agent')],
        run: { model: 'opus', effort: 'high', by: 'agent' }
      })
    ).toBe(false)
  })
})

describe('writes', () => {
  it('keeps what it may not change in the same order, and appends', () => {
    const odd = part('robot', 'odd')
    const props = { text: [part('agent', 'one'), odd, part('operator', 'two')] }
    const next = written(props, { replaceText: 'new' })!
    expect(json(next.text)).toBe(json([odd, part('operator', 'two'), part('agent', 'new')]))
    expect(json(written(props, { addText: 'three' })!.text)).toBe(
      json([...props.text, part('agent', 'three')])
    )
  })

  it('removes a key that becomes empty, and leaves no props behind', () => {
    expect(written({ text: [part('agent', 'a')] }, { replaceText: null })).toBeUndefined()
    expect(written({ links: [card('T1', 'agent')] }, { links: [] })).toBeUndefined()
    expect(written({ run: { model: 'x', by: 'agent' } }, { run: { model: null } })).toBeUndefined()
    expect(written(undefined, { replaceText: null, links: null, run: null })).toBeUndefined()
  })

  it('a removal or a shorter text is allowed past what a session may fill', () => {
    const many = Array.from({ length: 16 }, (_, i) => part('operator', `o${i}`))
    const props = { text: [...many, part('agent', 'x'.repeat(400)), part('agent', 'y')] }
    expect(refused(props, { replaceText: 'z' })).toBe('written')
    expect(refused(props, { replaceText: null })).toBe('written')
    expect(refused(props, { addText: 'z' })).toBe('BAD_PROPS')

    const links = Array.from({ length: 9 }, (_, i) => card(`T${i}`))
    const full = { links: [...links, card('T100', 'agent')] }
    expect(refused(full, { links: [] })).toBe('written')
    expect(refused(full, { links: [{ kind: 'card', ref: 'T100' }] })).toBe('written')
    expect(refused(full, { links: [{ kind: 'card', ref: 'T101' }] })).toBe('BAD_PROPS')
  })
})

describe('references', () => {
  it.each([
    ['card', 'T1028'],
    ['card', 'BUG-12'],
    ['pr', '1'],
    ['pr', '1234567'],
    ['file', 'docs/plan.md'],
    ['file', 'a..b/c.git.md'],
    ['url', 'http://example.test/a?b=1'],
    ['url', 'https://example.test']
  ])('%s takes %s', (kind, ref) => {
    expect(linkRefProblem(kind, ref)).toBeNull()
  })

  it.each([
    ['card', '1028'],
    ['card', 'T'],
    ['card', 'T-1-2'],
    ['pr', '12345678'],
    ['pr', '#12'],
    ['file', '/etc/passwd'],
    ['file', 'C:\\x'],
    ['file', '\\\\host\\share'],
    ['file', 'a/../b'],
    ['file', 'a\\..\\b'],
    ['file', '.git/config'],
    ['file', 'sub/.GIT/config'],
    ['file', 'x'.repeat(1001)],
    ['url', 'ftp://example.test'],
    ['url', 'javascript:alert(1)'],
    ['url', 'http:example.test'],
    ['url', 'https://exa mple.test'],
    ['url', `https://example.test/${'x'.repeat(2000)}`],
    ['issue', '1']
  ])('%s refuses %s', (kind, ref) => {
    expect(linkRefProblem(kind, ref)).toEqual(expect.any(String))
  })
})

describe('the measures of the row', () => {
  const measure = (text: string): number => text.length * 6

  it('cuts a long name to thirteen and an ellipsis', () => {
    expect(rowName('x'.repeat(14))).toBe('x'.repeat(14))
    expect(rowName('x'.repeat(15))).toBe(`${'x'.repeat(13)}…`)
    expect(runWords({ model: 'claude-sonnet-5-6', effort: 'high' })).toBe('claude-sonnet… · high')
    expect(runWords({ effort: 'low' })).toBe('low')
    expect(runWords({ model: 'opus' })).toBe('opus')
  })

  it('asks for 10 at each side, 8 between, and each thing it shows', () => {
    expect(leastRowWidth(undefined, measure)).toBe(0)
    expect(leastRowWidth({ text: [part('agent', 'a')] }, measure)).toBe(10 + 30 + 10)
    expect(leastRowWidth({ links: [card('T1'), card('T2')] }, measure)).toBe(10 + 28 + 10)
    expect(leastRowWidth({ run: { model: 'sonnet', effort: 'high', by: 'agent' } }, measure)).toBe(
      10 + measure('sonnet · high') + 10
    )
    expect(
      leastRowWidth(
        { text: [part('agent', 'a')], links: [card('T1')], run: { effort: 'low', by: 'agent' } },
        measure
      )
    ).toBe(10 + 30 + 8 + 28 + 8 + measure('low') + 10)
  })
})
