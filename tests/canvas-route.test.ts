import { describe, expect, it } from 'vitest'

import {
  routeArrows,
  rowsOf,
  sidePoint,
  straightRuns,
  type Point,
  type Route,
  type RouteArrow,
  type RouteFrame,
  type RouteInput,
  type RouteNode
} from '../src/renderer/src/components/canvas/canvas-route'
import { TOGETHER, drawn, passesInside, together } from './helpers/canvas-route-boards'
import release from './fixtures/canvas-route-label-board.json'

/**
 * Canvas map S-2 — arrow routing, as pure geometry (spec "Arrows"). The same rules are measured on
 * the drawn board by `tests/e2e/ci/canvas-look.spec.ts`.
 */

const node = (
  id: string,
  x: number,
  y: number,
  width = 100,
  height = 40,
  shape = 'box'
): RouteNode => ({ id, shape, x, y, width, height })
const arrow = (source: string, target: string, look = ''): RouteArrow => ({
  id: `${source}-${target}`,
  source,
  target,
  look
})
const route = (input: RouteInput): Record<string, Route> =>
  Object.fromEntries(routeArrows(input).map((r) => [r.id, r]))
const only = (nodes: RouteNode[], a = 'a', b = 'b', extra: Partial<RouteInput> = {}): Route =>
  route({ nodes, arrows: [arrow(a, b)], ...extra })[`${a}-${b}`]
const ends = (r: Route): unknown => [r.start, r.end]

describe('rows', () => {
  it('a row ends at a clear band of 84px or more', () => {
    const rows = rowsOf([
      node('a', 0, 0),
      node('b', 200, 30),
      node('c', 400, 153),
      node('d', 0, 277)
    ])
    // a, b and c chain: 40→30 overlaps, 70→153 is 83px (same row), 193→277 is 84px (new row).
    expect([rows.get('a'), rows.get('b'), rows.get('c'), rows.get('d')]).toEqual([0, 0, 0, 1])
  })
})

describe('side points', () => {
  it('lie on the outline of a diamond and an ellipse, not on their bounding box', () => {
    const diamond = node('d', 0, 0, 120, 90, 'diamond')
    expect(sidePoint(diamond, 'left', 0.5)).toEqual({ x: 0, y: 45 })
    const low = sidePoint(diamond, 'bottom', 2 / 3)
    expect([Math.round(low.x), Math.round(low.y)]).toEqual([80, 75])
    const oval = sidePoint(node('o', 0, 0, 100, 100, 'ellipse'), 'top', 0.9)
    expect([oval.x, Math.round(oval.y)]).toEqual([90, 20])
  })
})

describe('the shape of each case', () => {
  it('draws a curve right to left to a target ahead in the same row', () => {
    const r = only([node('a', 0, 0), node('b', 200, 0)])
    expect(r.kind).toBe('curve')
    expect(r.curve).toBe('H')
    expect(ends(r)).toEqual([
      { side: 'right', x: 100, y: 20 },
      { side: 'left', x: 200, y: 20 }
    ])
  })

  it('goes over the row when a node is in the way', () => {
    const r = only([node('a', 0, 0), node('m', 150, 0), node('b', 300, 0)])
    expect(r.kind).toBe('path')
    expect([r.start.side, r.end.side]).toEqual(['top', 'top'])
    expect(r.turns).toEqual([
      { x: 50, y: -44 },
      { x: 350, y: -44 }
    ])
  })

  it('goes under the row to a target wholly to the left', () => {
    const r = only([node('a', 300, 0), node('b', 0, 0)])
    expect([r.start.side, r.end.side]).toEqual(['bottom', 'bottom'])
    expect(r.turns).toEqual([
      { x: 350, y: 70 },
      { x: 50, y: 70 }
    ])
  })

  it('curves between the facing sides of two nodes one above the other', () => {
    const r = only([node('a', 0, 0), node('b', 0, 100)])
    expect(r).toMatchObject({ kind: 'curve', curve: 'V' })
    expect([r.start.side, r.end.side]).toEqual(['bottom', 'top'])
  })

  it('curves right to left to another row that starts within 260px ahead', () => {
    const r = only([node('a', 0, 0), node('b', 360, 300)])
    expect([r.kind, r.start.side, r.end.side]).toEqual(['curve', 'right', 'left'])
  })

  it('takes the gap above the target row when the curve has something in the way', () => {
    const r = only([node('a', 0, 0), node('m', 200, 150, 100, 60), node('b', 360, 300)])
    expect(r.kind).toBe('path')
    for (const turn of r.turns) expect(turn.y === 256 || turn.x === 116).toBe(true)
  })

  it('wraps back to the start of the next row through the gap', () => {
    const r = only([node('a', 900, 0), node('b', 0, 300)])
    expect(r.kind).toBe('path')
    expect([r.start.side, r.end.side]).toEqual(['bottom', 'top'])
    expect(r.turns).toEqual([
      { x: 950, y: 256 },
      { x: 50, y: 256 }
    ])
  })

  it('leaves a loop, a wrap and a skip to the same rules with x and y swapped on a down board', () => {
    const rows = only([node('a', 0, 0), node('m', 150, 0), node('b', 300, 0)])
    const down = only(
      [node('a', 0, 0, 40, 100), node('m', 0, 150, 40, 100), node('b', 0, 300, 40, 100)],
      'a',
      'b',
      { layout: 'down' }
    )
    expect([down.start.side, down.end.side]).toEqual(['left', 'left'])
    expect(down.turns).toEqual(rows.turns.map((p) => ({ x: p.y, y: p.x })))
  })
})

describe('cost', () => {
  const ahead = [node('a', 0, 0), node('b', 400, 0)]
  const frame = (around: string[]): RouteInput['frames'] => [
    { id: 'f', x: 180, y: -20, width: 140, height: 80, around }
  ]

  it('goes round a frame that holds neither end', () => {
    expect(only(ahead, 'a', 'b', { frames: frame([]) }).kind).toBe('path')
  })

  it('stays a curve into a frame of its own', () => {
    expect(only(ahead, 'a', 'b', { frames: frame(['b']) }).kind).toBe('curve')
  })

  it('goes round a frame name', () => {
    const r = only(ahead, 'a', 'b', {
      frames: [
        {
          id: 'f',
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          around: ['a'],
          name: { x: 220, y: 10, width: 60, height: 14 }
        }
      ]
    })
    expect(r.kind).toBe('path')
  })

  it('does not treat a node that holds both ends as being in the way', () => {
    const r = only([node('card', -50, -50, 600, 160), ...ahead])
    expect(r.kind).toBe('curve')
  })

  it('leaves it to the search when every shape passes inside a node', () => {
    const r = only([node('a', 0, 0), node('wall', 350, -200, 200, 440), node('b', 400, 0)])
    expect(r.kind).toBe('search')
    expect(r.labelAt).toBe(0.5)
  })

  it('skips an arrow with no node at an end, or from a node to itself', () => {
    expect(routeArrows({ nodes: ahead, arrows: [arrow('a', 'ghost'), arrow('a', 'a')] })).toEqual(
      []
    )
  })
})

describe('ends and pills', () => {
  it('gives arrivals a third and departures two thirds of a side that has both', () => {
    const r = route({
      nodes: [node('a', 0, 0), node('b', 0, 100)],
      arrows: [arrow('a', 'b'), arrow('b', 'a')]
    })
    for (const id of ['a-b', 'b-a']) {
      expect(r[id].start.x).toBeCloseTo(200 / 3, 1)
      expect(r[id].end.x).toBeCloseTo(100 / 3, 1)
    }
  })

  it('puts a pill in the middle, and moves it when the middle is taken', () => {
    const pill = { width: 60, height: 24 }
    const nodes = [node('a', 0, 0), node('b', 300, 200), node('c', 0, 200), node('d', 300, 0)]
    const alone = route({ nodes, arrows: [{ ...arrow('a', 'b'), pill }] })
    expect(alone['a-b'].labelAt).toBe(0.5)
    // Two arrows that cross in their middles: neither pill may cover the other line.
    const crossed = route({
      nodes,
      arrows: [
        { ...arrow('a', 'b'), pill },
        { ...arrow('c', 'd'), pill }
      ]
    })
    expect([crossed['a-b'].labelAt, crossed['c-d'].labelAt]).toEqual([0.35, 0.35])
  })
})

describe('a stored label place', () => {
  const pill = { width: 60, height: 24 }
  // Two arrows on one path: their pills cannot both be in the middle.
  const nodes = [node('a', 0, 0), node('b', 400, 0)]
  const twin = (id: string, extra: Partial<RouteArrow> = {}): RouteArrow => ({
    ...arrow('a', 'b'),
    id,
    pill,
    ...extra
  })
  const pair = (second: Partial<RouteArrow> = {}, layout?: 'down'): Record<string, Route> =>
    route({ nodes, arrows: [twin('one'), twin('two', second)], ...(layout ? { layout } : {}) })
  const lines = (r: Record<string, Route>): unknown =>
    Object.values(r).map((line) => ({ ...line, labelAt: undefined }))

  it('wins over the seven spots, and the other labels keep clear of it', () => {
    const free = pair()
    expect(free.one.labelAt).toBe(0.5)
    expect(free.two.labelAt).not.toBe(0.5)

    const stored = pair({ labelAt: 0.5 })
    expect(stored.two.labelAt).toBe(0.5)
    // The first of the file gives way, and no line moves.
    expect(stored.one.labelAt).not.toBe(0.5)
    expect(lines(stored)).toEqual(lines(free))
  })

  it('is kept as it is, off the seven spots and in a board that reads down', () => {
    expect(pair({ labelAt: 0.91 }).two.labelAt).toBe(0.91)
    expect(pair({ labelAt: 0 }, 'down').two.labelAt).toBe(0)
  })
})

describe('arrows stay apart (AC-24)', () => {
  const small = (id: string, x: number, y: number): RouteNode => node(id, x, y, 132, 56)
  const nodes = [
    small('start', 0, 60),
    node('decide', 230, 30, 150, 116, 'diamond'),
    small('yes', 480, 0),
    small('no', 480, 120),
    small('merge', 710, 60),
    small('next', 0, 340),
    small('work', 230, 340),
    small('last', 480, 340)
  ]
  const arrows = [
    arrow('start', 'decide'),
    arrow('decide', 'yes', 'yes'),
    arrow('decide', 'no', 'no'),
    arrow('yes', 'merge'),
    arrow('no', 'merge'),
    arrow('no', 'decide', 'again'),
    arrow('merge', 'next'),
    arrow('next', 'work'),
    arrow('work', 'last'),
    arrow('last', 'merge', 'back'),
    arrow('last', 'start')
  ]

  const beside = (a: [Point, Point], b: [Point, Point], gap: number): number => {
    for (const axis of ['x', 'y'] as const) {
      const cross = axis === 'x' ? 'y' : 'x'
      const along = (s: [Point, Point]): boolean => Math.abs(s[0][cross] - s[1][cross]) < 0.5
      if (!along(a) || !along(b) || Math.abs(a[0][cross] - b[0][cross]) >= gap) continue
      return (
        Math.min(Math.max(a[0][axis], a[1][axis]), Math.max(b[0][axis], b[1][axis])) -
        Math.max(Math.min(a[0][axis], a[1][axis]), Math.min(b[0][axis], b[1][axis]))
      )
    }
    return 0
  }

  it.each(['rows', 'down'] as const)('on a %s board', (layout) => {
    const laid =
      layout === 'rows'
        ? nodes
        : nodes.map((n) => ({ ...n, x: n.y, y: n.x, width: n.height, height: n.width }))
    const routes = routeArrows({ nodes: laid, arrows, layout })
    expect(routes).toHaveLength(arrows.length)
    expect(routes.filter((r) => r.kind === 'search')).toEqual([])
    const problems: string[] = []
    for (const [i, r] of routes.entries()) {
      const a = arrows[i]
      for (const [j, s] of routes.entries()) {
        if (i === j) continue
        const b = arrows[j]
        if (Math.hypot(r.end.x - s.start.x, r.end.y - s.start.y) < 8) {
          problems.push(`${r.id} lands where ${s.id} leaves`)
        }
        if (j < i) continue
        const shared = (gap: number): number =>
          Math.max(
            0,
            ...straightRuns(r).flatMap((p) => straightRuns(s).map((q) => beside(p, q, gap)))
          )
        if (a.source === b.source && a.source === 'decide' && a.look !== b.look && shared(2) > 1) {
          problems.push(`${r.id} and ${s.id} share a line`)
        }
        const common = [a.source, a.target].some((n) => n === b.source || n === b.target)
        if (!common && shared(16) > 24) problems.push(`${r.id} and ${s.id} run together`)
      }
    }
    expect(problems).toEqual([])
  })
})

/** A frame as Harnu sizes it: its nodes plus 18px at the sides and bottom and 34px on top. */
function framed(nodes: readonly RouteNode[], id: string, around: string[]): RouteFrame {
  const inside = nodes.filter((n) => around.includes(n.id))
  const x = Math.min(...inside.map((n) => n.x)) - 18
  const y = Math.min(...inside.map((n) => n.y)) - 34
  const width = Math.max(...inside.map((n) => n.x + n.width)) + 18 - x
  const height = Math.max(...inside.map((n) => n.y + n.height)) + 18 - y
  return {
    id,
    x,
    y,
    width,
    height,
    around,
    name: { x: x + 14, y: y + 3, width: 45, height: 15 }
  }
}
const card = (id: string, x: number, y: number): RouteNode => node(id, x, y, 160, 72)

describe('unrelated arrows never read as one line', () => {
  // The smallest board on which a second session saw one arrow disappear under another.
  const nodes = [
    card('s2', 220, 6),
    card('s3', 440, 0),
    card('s7', 1320, 0),
    card('s8', 0, 200),
    card('s9', 220, 206),
    card('s12', 880, 200),
    node('s13', 1100, 206, 170, 100, 'diamond'),
    card('s18', 440, 400)
  ]
  const frames = [framed(nodes, 'intake', ['s2', 's3']), framed(nodes, 'design', ['s9', 's12'])]
  const arrows = [
    arrow('s7', 's8'),
    { ...arrow('s13', 's3', 'redo amber'), pill: { width: 48, height: 24 } },
    { ...arrow('s2', 's18', 'also'), pill: { width: 46, height: 24 } }
  ]

  it('keeps every pair of these three apart', () => {
    const routes = routeArrows({ nodes, frames, arrows })
    expect(routes.map((r) => r.kind)).not.toContain('search')
    const shared = routes.flatMap((r, i) =>
      routes
        .slice(i + 1)
        .map((s) => ({ pair: `${r.id} ${s.id}`, length: together(drawn(r), drawn(s)).length }))
    )
    expect(shared.filter((p) => p.length > TOGETHER)).toEqual([])
  })
})

describe('no long way round when a short one is free', () => {
  const nodes = [
    card('idea', 0, 0),
    card('spec', 220, 0),
    card('build', 440, 0),
    node('ok', 660, -20, 170, 112, 'diamond'),
    card('fix', 440, 200),
    card('pr', 880, 0),
    card('review', 660, 200),
    card('ship', 880, 200)
  ]
  const arrows = [
    arrow('idea', 'spec'),
    arrow('spec', 'build'),
    arrow('build', 'ok'),
    arrow('ok', 'pr', 'yes green'),
    arrow('ok', 'fix', 'no red'),
    arrow('fix', 'build', 'again'),
    arrow('pr', 'review'),
    arrow('review', 'ship', 'approved'),
    arrow('review', 'fix', 'changes amber')
  ]

  it('goes round the nearer end of a wide board when both ways are over the cap', () => {
    // Two rows up: only the ways round the whole board, and both are far past 1500px too long.
    const wide = [
      card('a', 0, 0),
      card('t', 2300, 0),
      card('z', 4000, 0),
      card('m', 0, 200),
      card('s', 2300, 400)
    ]
    const back = route({ nodes: wide, arrows: [arrow('s', 't')] })['s-t']
    expect(Math.max(...back.turns.map((p) => p.x))).toBeGreaterThan(4160)
  })

  it('takes the loop back through the gap between the rows', () => {
    const back = route({ nodes, arrows })['fix-build']
    expect([back.start.side, back.end.side]).toEqual(['top', 'bottom'])
    for (const p of [back.start, ...back.turns, back.end]) {
      expect(p.y).toBeGreaterThanOrEqual(72)
      expect(p.y).toBeLessThanOrEqual(200)
    }
  })
})

/** A board as the second session wrote it: a label gives the arrow its pill and its look. */
function labelled(source: string, target: string, label = '', tone = 'default'): RouteArrow {
  return {
    ...arrow(source, target, JSON.stringify([label, tone])),
    ...(label ? { pill: { width: 22 + label.length * 7, height: 24 } } : {})
  }
}

describe('two arrows leaving one side of a node start together', () => {
  // The second session's fork and merge board: "redo" and "back" both leave the top of w4.
  const small = (id: string, x: number, y: number): RouteNode => node(id, x, y, 132, 56)
  const ask = (id: string, x: number, y: number): RouteNode => node(id, x, y, 160, 116, 'diamond')
  const nodes = [
    small('in', 0, 130),
    ask('route', 200, 100),
    small('a', 460, 0),
    small('b', 460, 130),
    small('c', 460, 260),
    small('join', 700, 130),
    ask('gate', 900, 100),
    small('w1', 0, 460),
    small('w2', 220, 460),
    small('w3', 440, 460),
    small('w4', 660, 460)
  ]
  const arrows = [
    labelled('in', 'route'),
    labelled('route', 'a', 'one'),
    labelled('route', 'b', 'two'),
    labelled('route', 'c', 'three'),
    labelled('a', 'join'),
    labelled('b', 'join'),
    labelled('c', 'join'),
    labelled('join', 'gate'),
    labelled('gate', 'route', 'loop'),
    labelled('gate', 'w1', 'wrap'),
    labelled('w1', 'w2'),
    labelled('w2', 'w3'),
    labelled('w3', 'w4'),
    labelled('w4', 'in', 'back'),
    labelled('w4', 'join', 'redo'),
    labelled('c', 'route', 'retry')
  ]

  it('does not cut through a frame just because the fork is forgiven', () => {
    // Three rows. The only short way from "n01" to "n22" is a curve through a phase it has no
    // part in: dearer than the way round, forgiven fork or not.
    const card = (id: string, col: number, row: number): RouteNode =>
      node(id, col * 220, row * 200, 160, 72)
    const grid = [0, 1, 2].flatMap((row) =>
      [0, 1, 2, 3].map((col) => card(`n${row}${col}`, col, row))
    )
    // Wide enough to close the gap a straight path would use.
    grid[5].width = 180
    const phase = framed(grid, 'phase', ['n10', 'n11', 'n12'])
    const also = route({
      nodes: grid,
      frames: [phase],
      arrows: [labelled('n01', 'n02'), labelled('n01', 'n22', 'also')]
    })['n01-n22']
    expect(drawn(also).some(([p, q]) => passesInside([[p, q]], phase))).toBe(false)
  })

  /** How far two arrows of the board run as one line, with `w4` moved or reshaped. */
  const shared = (w4: Partial<RouteNode>): number => {
    const moved = nodes.map((n) => (n.id === 'w4' ? { ...n, ...w4 } : n))
    const drawnBy = route({ nodes: moved, arrows })
    return together(drawn(drawnBy['w4-in']), drawn(drawnBy['w4-join'])).length
  }

  it('never forgives a diamond: its "redo" goes round rather than under its "back"', () => {
    expect(shared({ shape: 'diamond', y: 430, width: 160, height: 116 })).toBeLessThanOrEqual(
      TOGETHER
    )
  })

  it('forgives no more than 96px of a shared start', () => {
    // Lower in its row, "w4" would share 142px with its sibling on the way straight up.
    expect(shared({ y: 540 })).toBeLessThanOrEqual(96)
  })

  it('forgives nothing to an arrow that would not go round the board', () => {
    // "no" and "yes" leave one box. Keeping "yes" apart costs a short way, so it keeps apart.
    const tall = [
      node('from', 0, 0, 132, 88),
      node('mid', 0, 200, 180, 88),
      node('near', 780, 400, 132, 72),
      node('far', 260, 1000, 160, 56)
    ]
    const drawnBy = route({
      nodes: tall,
      arrows: [labelled('from', 'near', 'no', 'red'), labelled('from', 'far', 'yes', 'green')]
    })
    const both = together(drawn(drawnBy['from-near']), drawn(drawnBy['from-far']))
    expect(both.length).toBeLessThanOrEqual(TOGETHER)
  })

  it('goes straight up to a node above, not round the board', () => {
    const redo = route({ nodes, arrows })['w4-join']
    expect([redo.start.side, redo.end.side]).toEqual(['top', 'bottom'])
  })
})

describe('an arrow does not hug a node that is not its end', () => {
  // The 20-step board: three built at the same time, two decisions and the loops back.
  const step = (id: string, col: number, y: number): RouteNode => node(id, col * 290, y, 210, 72)
  const ask = (id: string, col: number, y: number): RouteNode =>
    node(id, col * 290 + 30, y - 29, 150, 130, 'diamond')
  const top = ['idea', 'spec', 'review'].map((id, col) => step(id, col, 0))
  const low = ['pr', 'read', 'ci'].map((id, col) => step(id, col, 720))
  const nodes = [
    ...top,
    ask('approved', 3, 0),
    step('plan', 4, 0),
    step('api', 0, 260),
    step('ui', 0, 370),
    step('data', 0, 480),
    step('merge', 1, 370),
    step('unit', 2, 370),
    step('e2e', 3, 370),
    ask('green', 4, 370),
    step('fix', 4, 530),
    ...low,
    ask('ready', 3, 720),
    step('land', 4, 720),
    step('ship', 5, 720),
    step('tell', 6, 720)
  ]
  const frames = [framed(nodes, 'build', ['api', 'ui', 'data'])]
  const chain = (...ids: string[]): RouteArrow[] =>
    ids.slice(1).map((id, i) => labelled(ids[i], id))
  const arrows = [
    ...chain('idea', 'spec', 'review', 'approved'),
    labelled('approved', 'plan', 'yes', 'green'),
    labelled('approved', 'spec', 'change it', 'red'),
    labelled('plan', 'api'),
    labelled('plan', 'ui'),
    labelled('plan', 'data'),
    labelled('api', 'merge'),
    labelled('ui', 'merge'),
    labelled('data', 'merge'),
    ...chain('merge', 'unit', 'e2e', 'green'),
    labelled('green', 'fix', 'no', 'red'),
    labelled('fix', 'e2e', 'again', 'red'),
    labelled('green', 'pr', 'yes', 'green'),
    ...chain('pr', 'read', 'ci', 'ready'),
    labelled('ready', 'land', 'yes', 'green'),
    labelled('ready', 'pr', 'no', 'red'),
    ...chain('land', 'ship', 'tell')
  ]

  it('keeps every straight run 10px or more off', () => {
    const routes = routeArrows({ nodes, frames, arrows })
    const by = new Map(arrows.map((a) => [a.id, a]))
    const hugs = routes.flatMap((r) =>
      nodes
        .filter((n) => ![by.get(r.id)!.source, by.get(r.id)!.target].includes(n.id))
        // `passesInside` allows 2px in, so 12px around is "closer than 10px".
        .filter((n) =>
          passesInside(straightRuns(r), {
            x: n.x - 12,
            y: n.y - 12,
            width: n.width + 24,
            height: n.height + 24
          })
        )
        .map((n) => `${r.id} beside ${n.id}`)
    )
    expect(hugs).toEqual([])
  })
})

describe('a label never sits on the part two arrows share', () => {
  // "retry" leaves the top of "from" together with an unlabelled arrow, 44px on one line.
  const nodes = [
    node('ask', 780, 0, 170, 104, 'diamond'),
    node('n2', 1040, 0, 160, 72),
    node('n3', 0, 200, 160, 56),
    node('n4', 260, 200, 132, 56, 'ellipse'),
    node('far', 520, 200, 180, 56),
    node('n6', 780, 200, 132, 72),
    node('near', 1040, 200, 160, 88),
    node('from', 1040, 400, 160, 72)
  ]
  const arrows = [
    labelled('n3', 'n6'),
    labelled('ask', 'n3'),
    labelled('near', 'n3'),
    labelled('n2', 'n4', 'retry'),
    labelled('far', 'n2'),
    labelled('from', 'near', 'retry'),
    labelled('from', 'far')
  ]

  it('skips a spot over the shared start', () => {
    const drawnBy = route({ nodes, arrows })
    const own = drawnBy['from-near']
    const sibling = drawnBy['from-far']
    // Both leave one point going up: the shared start ends where the first of the two turns.
    expect(sibling.start).toEqual(own.start)
    const shared = own.start.y - Math.max(own.turns[0].y, sibling.turns[0].y)
    expect(shared).toBeGreaterThan(24)

    const segments = drawn(own)
    const lengths = segments.map(([a, b]) => Math.hypot(b.x - a.x, b.y - a.y))
    let left = lengths.reduce((sum, l) => sum + l, 0) * own.labelAt
    let i = 0
    while (left > lengths[i]) left -= lengths[i++]
    const [a, b] = segments[i]
    const { width, height } = arrows[5].pill!
    const label = {
      x: a.x + ((b.x - a.x) * left) / lengths[i] - width / 2,
      y: a.y + ((b.y - a.y) * left) / lengths[i] - height / 2,
      width,
      height
    }
    const top = { x: own.start.x, y: own.start.y - shared }
    expect(passesInside([[own.start, top]], label)).toBe(false)
    // Nor the sibling anywhere else: a label over its crossing names neither of the two.
    expect(passesInside(drawn(sibling), label)).toBe(false)
  })
})

describe('a label does not cover the name of a frame', () => {
  // A release flow drawn downwards, as the pane hands it to the router: two phases side by side,
  // and a second "yes" whose other spots have its sibling's line under them.
  const input = release as RouteInput

  it('takes a spot clear of nodes and names before it looks at the lines under it', () => {
    const covered = routeArrows(input).flatMap((r) => {
      const pill = input.arrows.find((a) => a.id === r.id)!.pill
      if (!pill) return []
      const segments = drawn(r)
      const lengths = segments.map(([a, b]) => Math.hypot(b.x - a.x, b.y - a.y))
      let left = lengths.reduce((sum, l) => sum + l, 0) * r.labelAt
      let i = 0
      while (left > lengths[i]) left -= lengths[i++]
      const [a, b] = segments[i]
      const x = a.x + ((b.x - a.x) * left) / lengths[i] - pill.width / 2
      const y = a.y + ((b.y - a.y) * left) / lengths[i] - pill.height / 2
      const under = (box: { x: number; y: number; width: number; height: number }): boolean =>
        x < box.x + box.width &&
        box.x < x + pill.width &&
        y < box.y + box.height &&
        box.y < y + pill.height
      return [
        ...input.nodes.filter(under).map((n) => `${r.id} on node ${n.id}`),
        ...input.frames!.filter((f) => under(f.name!)).map((f) => `${r.id} on name of ${f.id}`)
      ]
    })
    expect(covered).toEqual([])
  })
})
