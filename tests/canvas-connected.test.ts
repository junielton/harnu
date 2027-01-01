import { describe, expect, it } from 'vitest'
import { connectedTo } from '../src/renderer/src/components/canvas/canvas-connected'

/**
 * What "Select connected" reaches (arrows spec, S-9). Shapes are the ids a walk goes through,
 * so a frame, which is not one, is only ever the far end of an arrow.
 */
const arrow = (id: string, source: string, target: string) => ({ id, source, target })
const reached = (...args: Parameters<typeof connectedTo>): string[] => connectedTo(...args).sort()

describe('connectedTo', () => {
  // a → b ← c, b → d, and a flow of its own x → y.
  const shapes = ['a', 'b', 'c', 'd', 'lone', 'x', 'y']
  const arrows = [
    arrow('ab', 'a', 'b'),
    arrow('cb', 'c', 'b'),
    arrow('bd', 'b', 'd'),
    arrow('xy', 'x', 'y')
  ]
  const flow = ['a', 'ab', 'b', 'bd', 'c', 'cb', 'd']

  it.each(['a', 'b', 'c', 'd'])('follows arrows both ways, from the shape %s', (start) => {
    expect(reached(shapes, arrows, start)).toEqual(flow)
  })

  it.each(['ab', 'cb', 'bd'])('starts at both ends of the arrow %s, itself included', (start) => {
    expect(reached(shapes, arrows, start)).toEqual(flow)
  })

  it('keeps to its own flow', () => {
    expect(reached(shapes, arrows, 'y')).toEqual(['x', 'xy', 'y'])
  })

  it('gives a shape with no arrows itself alone', () => {
    expect(reached(shapes, arrows, 'lone')).toEqual(['lone'])
  })

  it('gives nothing for an id that is neither', () => {
    expect(reached(shapes, arrows, 'gone')).toEqual([])
  })

  it('takes a loop once', () => {
    expect(reached(['a'], [arrow('aa', 'a', 'a')], 'a')).toEqual(['a', 'aa'])
    expect(reached(['a'], [arrow('aa', 'a', 'a')], 'aa')).toEqual(['a', 'aa'])
  })

  it('takes both of two arrows between the same shapes', () => {
    const twins = [arrow('1', 'a', 'b'), arrow('2', 'b', 'a')]
    expect(reached(['a', 'b'], twins, '1')).toEqual(['1', '2', 'a', 'b'])
  })

  // `f` is a frame: not among the shapes.
  const framed = [arrow('af', 'a', 'f'), arrow('fg', 'f', 'g'), arrow('ff', 'f', 'h')]

  it('selects an arrow to a frame and goes no further', () => {
    expect(reached(['a', 'g', 'h'], framed, 'a')).toEqual(['a', 'af'])
    expect(reached(['a', 'g', 'h'], framed, 'g')).toEqual(['fg', 'g'])
  })

  it('from an arrow to a frame, walks from its other end only', () => {
    expect(reached(['a', 'g', 'h'], framed, 'af')).toEqual(['a', 'af'])
  })

  it('takes an arrow between two ends that are no shapes alone', () => {
    expect(reached(['a'], [arrow('fg', 'f', 'g')], 'fg')).toEqual(['fg'])
  })

  const chain = Array.from({ length: 5000 }, (_, i) => `n${i}`)
  const links = chain.slice(1).map((id, i) => arrow(`e${i}`, chain[i], id))

  it.each([
    ['chain', links],
    ['ring', [...links, arrow('back', chain[4999], chain[0])]]
  ])('walks a %s of 5,000 shapes from either end', (_name, edges) => {
    for (const start of ['n0', 'n4999']) {
      const began = performance.now()
      const found = connectedTo(chain, edges, start)
      // A walk that reads every arrow for every shape takes seconds here.
      expect(performance.now() - began).toBeLessThan(500)
      expect(found).toHaveLength(chain.length + edges.length)
      expect(new Set(found).size).toBe(found.length)
    }
  })
})
