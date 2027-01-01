import { describe, it, expect } from 'vitest'
import {
  addOperatorLink,
  chipName,
  fitChips,
  linkEntries,
  linkLabel,
  linksAreForeign,
  linksFull,
  removeOperatorLink,
  type BoxLink,
  hasBoxRow,
  holdsOperatorContent,
  leastRowWidth,
  linkRefProblem,
  rowName,
  runIsForeign,
  runRoom,
  runTitle,
  runWords,
  writeOperatorRun,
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

  it('asks for 10 at each side, 8 between, and each thing it shows; the words end 12 in', () => {
    expect(leastRowWidth(undefined, measure)).toBe(0)
    expect(leastRowWidth({ text: [part('agent', 'a')] }, measure)).toBe(10 + 30 + 10)
    expect(leastRowWidth({ links: [card('T1'), card('T2')] }, measure)).toBe(10 + 28 + 10)
    expect(leastRowWidth({ run: { model: 'sonnet', effort: 'high', by: 'agent' } }, measure)).toBe(
      10 + measure('sonnet · high') + 12
    )
    expect(
      leastRowWidth(
        { text: [part('agent', 'a')], links: [card('T1')], run: { effort: 'low', by: 'agent' } },
        measure
      )
    ).toBe(10 + 30 + 8 + 28 + 8 + measure('low') + 12)
  })
})

// ---- the link chips and the operator's links (canvas links S-3) ------------

describe('which chips fit', () => {
  /** From the left edge: 10, the text button (30) and 8 when there is a text; 10 at the right. */
  const fit = (width: number, chips: number[], text = false, reserved?: number) =>
    fitChips(width, chips, text, reserved)

  it('all of them, 8 apart, when they fit', () => {
    expect(fit(132, [40, 40])).toEqual({ at: [10, 58], more: null })
    expect(fit(132, [30, 40], true)).toEqual({ at: [48], more: { at: 86, hidden: 1 } })
    expect(fit(132, [112])).toEqual({ at: [10], more: null })
    expect(fit(132, [])).toEqual({ at: [], more: null })
  })

  it('else the whole ones that leave room for "+n", which counts the rest', () => {
    expect(fit(132, [113])).toEqual({ at: [], more: { at: 10, hidden: 1 } })
    expect(fit(280, Array(12).fill(50))).toEqual({
      at: [10, 68, 126, 184],
      more: { at: 242, hidden: 8 }
    })
    // The fifth would end at 290, past 270, and four with "+n" end exactly there.
    for (const width of [132, 133, 200, 279, 280, 281, 500]) {
      const got = fit(width, Array(12).fill(50), true)
      const ends = got.more ? got.more.at + 28 : got.at.at(-1)! + 50
      expect(ends).toBeLessThanOrEqual(width - 10)
      expect(got.at.length + (got.more?.hidden ?? 0)).toBe(12)
    }
  })

  it('none at all when "+n" alone does not fit', () => {
    expect(fit(85, [60, 60], true)).toEqual({ at: [], more: null })
    expect(fit(86, [60, 60], true)).toEqual({ at: [], more: { at: 48, hidden: 2 } })
  })

  it('keeps a width free at the right end for what comes there later', () => {
    expect(fit(132, [30, 40], false, 30)).toEqual({ at: [10], more: { at: 48, hidden: 1 } })
    expect(fit(132, [30, 40], false, 0)).toEqual({ at: [10, 48], more: null })
  })
})

describe('the name of a link in the row', () => {
  it('a card’s id, #743, a file’s name, a page’s host, cut past 14 characters', () => {
    const names = (kind: string, ref: string): [string, string] => [
      chipName({ kind, ref } as BoxLink),
      linkLabel({ kind, ref } as BoxLink)
    ]
    expect(names('card', 'BUG-12')).toEqual(['BUG-12', 'BUG-12'])
    expect(names('pr', '743')).toEqual(['#743', '#743'])
    expect(names('file', 'docs/specs/plan.md')).toEqual(['plan.md', 'docs/specs/plan.md'])
    expect(names('file', 'a-very-long-file-name.md')).toEqual([
      'a-very-long-f…',
      'a-very-long-file-name.md'
    ])
    expect(names('url', 'https://example.com/a/b?c=1')[0]).toBe('example.com')
    // A reference that breaks its rule is still drawn, by what it says.
    expect(names('url', 'javascript:x')[0]).toBe('javascript:x')
    expect(names('file', 'docs/')[0]).toBe('docs')
  })
})

describe('what the operator does with links', () => {
  const agent = (ref: string): Record<string, unknown> => card(ref, 'agent')
  const add = (props: Record<string, unknown> | undefined, ref: string) =>
    addOperatorLink(props, { kind: 'card', ref })

  it('adds after the operator’s own and before the agents’', () => {
    expect(add(undefined, 'T1')).toEqual({ links: [card('T1')] })
    const unknown = { kind: 'issue', ref: '9', by: 'agent' }
    expect(add({ text: [], links: [card('T1'), unknown, agent('T2')] }, 'T3')).toEqual({
      text: [],
      links: [card('T1'), unknown, card('T3'), agent('T2')]
    })
  })

  it('makes an agent’s link the operator’s, and changes nothing for one they have', () => {
    const props = { links: [card('T1'), agent('T2'), agent('T3')] }
    expect(add(props, 'T3')).toEqual({ links: [card('T1'), card('T3'), agent('T2')] })
    expect(add(props, 'T1')).toBe(props)
  })

  it('takes no thirteenth, but still takes over an agent’s in a full list', () => {
    const full = { links: [...Array.from({ length: 11 }, (_, i) => card(`T${i}`)), agent('T11')] }
    expect(linksFull(full)).toBe(true)
    expect(add(full, 'T99')).toBe(full)
    expect((add(full, 'T11')!.links as unknown[]).at(-1)).toEqual(card('T11'))
  })

  it('removes the one at a place, whoever set it, and the key with the last', () => {
    const props = { subtitle: 's', links: [card('T1'), agent('T2')] }
    expect(removeOperatorLink(props, 1)).toEqual({ subtitle: 's', links: [card('T1')] })
    expect(removeOperatorLink({ subtitle: 's', links: [card('T1')] }, 0)).toEqual({ subtitle: 's' })
    expect(removeOperatorLink({ links: [card('T1')] }, 0)).toBeUndefined()
    expect(removeOperatorLink(props, 5)).toBe(props)
  })

  it('reads the shown ones with their place, and writes nothing on a newer Harnu’s list', () => {
    const props = { links: [{ kind: 'issue', ref: '9', by: 'agent' }, card('T1')] }
    expect(linkEntries(props)).toEqual([{ at: 1, link: card('T1') }])
    const foreign = { links: 'soon' }
    expect(linksAreForeign(foreign)).toBe(true)
    expect(add(foreign, 'T1')).toBe(foreign)
    expect(removeOperatorLink(foreign, 0)).toBe(foreign)
    expect(linkEntries(foreign)).toEqual([])
  })
})

describe('the model the operator plans (S-5)', () => {
  const agent = { model: 'opus', effort: 'low', by: 'agent' }

  it('makes the whole run the operator’s, also when only one of the two changes', () => {
    expect(writeOperatorRun({ run: agent }, 'effort', 'high')).toEqual({
      run: { model: 'opus', effort: 'high', by: 'operator' }
    })
    expect(writeOperatorRun({ run: agent }, 'model', undefined)).toEqual({
      run: { effort: 'low', by: 'operator' }
    })
    // Pressing what a box already has still makes it theirs.
    expect(writeOperatorRun({ run: agent }, 'model', 'opus')).toEqual({
      run: { ...agent, by: 'operator' }
    })
  })

  it('adds a run to a box without one, and leaves its other props', () => {
    expect(writeOperatorRun(undefined, 'model', 'sonnet')).toEqual({
      run: { model: 'sonnet', by: 'operator' }
    })
    expect(writeOperatorRun({ icon: 'bot' }, 'effort', 'max')).toEqual({
      icon: 'bot',
      run: { effort: 'max', by: 'operator' }
    })
  })

  it('removes the run with the last of the two, and the props with their last key', () => {
    const one = { run: { effort: 'low', by: 'operator' } }
    expect(writeOperatorRun(one, 'effort', undefined)).toBeUndefined()
    expect(writeOperatorRun({ icon: 'bot', ...one }, 'effort', undefined)).toEqual({ icon: 'bot' })
  })

  it('gives back the same props when there is nothing to take, or the run is a newer Harnu’s', () => {
    const none = { icon: 'bot' }
    expect(writeOperatorRun(none, 'model', undefined)).toBe(none)
    for (const run of ['later', ['later'], 3, null]) {
      const props = { run }
      expect(runIsForeign(props), json(run)).toBe(true)
      expect(writeOperatorRun(props, 'model', 'opus')).toBe(props)
    }
    expect(runIsForeign(undefined)).toBe(false)
    expect(runIsForeign({ run: agent })).toBe(false)
  })

  it('writes a clean run: the model, the effort, whose it is, nothing else', () => {
    expect(
      writeOperatorRun({ run: { ...agent, later: true, effort: 'ultra' } }, 'model', 'haiku')
    ).toEqual({ run: { model: 'haiku', by: 'operator' } })
    expect(writeOperatorRun({ run: { ...agent, model: 5 } }, 'effort', 'medium')).toEqual({
      run: { effort: 'medium', by: 'operator' }
    })
    expect(writeOperatorRun({ run: { ...agent, model: '' } }, 'effort', 'max')).toEqual({
      run: { effort: 'max', by: 'operator' }
    })
  })

  it('never brings back, with a press, what a run without a valid author did not show', () => {
    for (const by of [undefined, 'someone', 5]) {
      const run = { model: 'opus', effort: 'low', ...(by === undefined ? {} : { by }) }
      expect(writeOperatorRun({ run }, 'effort', 'medium'), json(run)).toEqual({
        run: { effort: 'medium', by: 'operator' }
      })
      // Nothing of it was on the screen, so there is nothing to take away.
      const props = { run }
      expect(writeOperatorRun(props, 'model', undefined), json(run)).toBe(props)
    }
  })

  it('names the whole run, no name cut', () => {
    expect(runTitle({ model: 'claude-sonnet-5-6', effort: 'high' })).toBe(
      'claude-sonnet-5-6 · high'
    )
    expect(runTitle({ effort: 'low' })).toBe('low')
  })

  it('leaves the words what the text button and "+n" do not take', () => {
    expect(runRoom(132, false, false)).toBe(132 - 22)
    expect(runRoom(132, true, false)).toBe(132 - 22 - 38)
    expect(runRoom(132, true, true)).toBe(132 - 22 - 38 - 36)
    expect(runRoom(40, true, true)).toBe(0)
    // With the words given all of it, "+n" still shows.
    expect(fitChips(132, [60, 60, 60], true, runRoom(132, true, true)).more?.hidden).toBe(3)
  })
})

describe('what the row cuts (S-5 delta 1)', () => {
  const rockets = `abcdefghijkl${'🚀'.repeat(3)}-model`
  const accents = `abcdefghijkl${'e\u0301'.repeat(3)}-model`

  it('counts what a person sees as one character, and splits none', () => {
    expect(rowName(rockets)).toBe('abcdefghijkl🚀…')
    expect(rowName(accents)).toBe(`abcdefghijkle\u0301…`)
    // Fourteen seen characters are whole, however many units they are.
    expect(rowName('🚀'.repeat(14))).toBe('🚀'.repeat(14))
    expect(rowName('🚀'.repeat(15))).toBe(`${'🚀'.repeat(13)}…`)
  })

  it('cuts a model name over 64 in the tooltip, and only then', () => {
    const most = 'm'.repeat(64)
    expect(runTitle({ model: most, effort: 'low' })).toBe(`${most} · low`)
    expect(runTitle({ model: 'm'.repeat(1_000_000) })).toBe(`${'m'.repeat(63)}…`)
    expect(runTitle({ model: `${'m'.repeat(62)}🚀🚀` })).toBe(`${'m'.repeat(62)}…`)
    // One seen character longer than the limit is not split either.
    expect(runTitle({ model: `e${'\u0301'.repeat(500)}` })).toBe('…')
  })

  it('keeps 12 free right of the words for the chips too, and 10 without words', () => {
    // 10 + 100 + 10: the one chip ends at the padding, and with words 8 before them.
    expect(fitChips(120, [100], false)).toEqual({ at: [10], more: null })
    expect(fitChips(170, [100], false, 40).at).toEqual([10])
    expect(fitChips(169, [100], false, 40).at).toEqual([])
  })
})
