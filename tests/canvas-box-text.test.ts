import { describe, it, expect } from 'vitest'
import {
  MAX_PART_CHARS,
  MAX_TEXT_CHARS,
  partRoom,
  textEntries,
  textFull,
  textIsForeign,
  writeOperatorPart
} from '../src/shared/canvas-box-extras'

/** What the operator writes in a box's text by hand (links S-2). */

const agent = (body: string): Record<string, unknown> => ({ by: 'agent', body })
const mine = (body: string): Record<string, unknown> => ({ by: 'operator', body })

describe('writeOperatorPart', () => {
  it("adds a part as the operator's, beside what the box holds", () => {
    const props = { icon: 'bug', text: [agent('a')] }
    expect(writeOperatorPart(props, null, 'b')).toEqual({
      icon: 'bug',
      text: [agent('a'), mine('b')]
    })
    expect(writeOperatorPart(undefined, null, 'b')).toEqual({ text: [mine('b')] })
  })

  it("makes an agent's part the operator's only when the words change", () => {
    const props = { text: [agent('a')] }
    expect(writeOperatorPart(props, 0, 'a')).toBe(props)
    expect(writeOperatorPart(props, 0, 'a2')).toEqual({ text: [mine('a2')] })
  })

  it('removes a part left with spaces only, and the key with the last one', () => {
    const props = { subtitle: 's', text: [mine('a'), mine('b')] }
    expect(writeOperatorPart(props, 0, ' \n ')).toEqual({ subtitle: 's', text: [mine('b')] })
    expect(writeOperatorPart({ text: [mine('a')] }, 0, '')).toBeUndefined()
    expect(writeOperatorPart(props, null, '  ')).toBe(props)
  })

  it('leaves an entry this version does not understand in its place', () => {
    const odd = { by: 'someone', body: 'kept' }
    const props = { text: [odd, agent('a'), 7] }
    // The place is the one `textEntries` gives, counted in the whole list.
    expect(textEntries(props)).toEqual([{ at: 1, part: agent('a') }])
    expect(writeOperatorPart(props, 1, '')).toEqual({ text: [odd, 7] })
    expect(writeOperatorPart(props, null, 'b')).toEqual({
      text: [odd, agent('a'), 7, mine('b')]
    })
  })

  it('writes nothing on a text a newer Harnu made', () => {
    const props = { text: 'a string' }
    expect(textIsForeign(props)).toBe(true)
    expect(writeOperatorPart(props, null, 'b')).toBe(props)
    expect(textIsForeign({ text: [] })).toBe(false)
    expect(textIsForeign(undefined)).toBe(false)
  })
})

describe('the limits of a text', () => {
  const full = 'a'.repeat(MAX_PART_CHARS)

  it('gives a part the room of a part and of the box', () => {
    expect(partRoom(undefined, null)).toBe(MAX_PART_CHARS)
    const nearly = { text: [mine(full), mine(full), mine(full), mine('a'.repeat(3900))] }
    expect(partRoom(nearly, null)).toBe(MAX_TEXT_CHARS - 3 * MAX_PART_CHARS - 3900)
    expect(partRoom(nearly, 3)).toBe(MAX_PART_CHARS)
  })

  it('never cuts a part that a file holds past the limit', () => {
    expect(partRoom({ text: [mine('a'.repeat(5000))] }, 0)).toBe(5000)
  })

  it('is full at 20 parts or 16,000 characters, whoever wrote them', () => {
    expect(textFull({ text: Array(19).fill(agent('a')) })).toBe(false)
    expect(textFull({ text: Array(20).fill(agent('a')) })).toBe(true)
    expect(textFull({ text: Array(4).fill(mine(full)) })).toBe(true)
  })
})
