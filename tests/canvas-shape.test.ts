import { describe, expect, it } from 'vitest'
import {
  clearOfLabel,
  drawnShape,
  planFromDot,
  planFromLine,
  released,
  removed,
  runsOfPoints,
  shapedAt,
  shapeDots,
  type Drawn
} from '../src/renderer/src/components/canvas/canvas-shape'

/**
 * What a drag makes of the bends and runs of an arrow (arrows spec, S-6). Board units; the
 * distances the operator feels are screen pixels, so each is tried at another zoom too.
 */

const p = (x: number, y: number): { x: number; y: number } => ({ x, y })

/** `h 100, v 300, h 180`: the example of the spec, as Harnu would draw it. */
const corners = [p(0, 100), p(300, 100), p(300, 180), p(500, 180)]

const automatic = (): Drawn => drawnShape({ line: 'auto' }, null, { corners, line: corners })

const dragRun = (drawn: Drawn, run: number, to: number, zoom = 1): unknown => {
  const dot = shapeDots(drawn, 1).find((d) => d.at === run)!
  return shapedAt(planFromDot(drawn, dot, dot)!, p(dot.x, to), zoom)
}

describe('which kind a drag does', () => {
  it('an automatic arrow of level and upright runs with a corner moves runs', () => {
    expect(automatic().by).toBe('runs')
  })

  it('one straight run, and a slanted line, bend', () => {
    const level = [p(0, 0), p(200, 0)]
    const slanted = [p(0, 0), p(200, 90)]
    for (const points of [level, slanted]) {
      expect(drawnShape({ line: 'auto' }, null, { corners: points, line: points }).by).toBe('bends')
    }
  })

  it('reads the runs of a route, one for stretches that go the same way', () => {
    const route = [p(0, 0), p(40, 0), p(90, 0), p(90, 60)]
    expect(runsOfPoints(route)?.map((r) => [r.axis, r.from, r.to])).toEqual([
      ['h', p(0, 0), p(90, 0)],
      ['v', p(90, 0), p(90, 60)]
    ])
    expect(runsOfPoints([p(0, 0), p(30, 40)])).toBeNull()
  })
})

describe('moving a run', () => {
  it('h 100, v 300, h 180 with the first run dragged to 178 becomes h 180, moved', () => {
    expect(dragRun(automatic(), 0, 178)).toEqual({ runs: [{ axis: 'h', at: 180, moved: true }] })
  })

  it('takes the runs it is drawn with, less the first and the last', () => {
    expect(dragRun(automatic(), 0, 20)).toEqual({
      runs: [
        { axis: 'h', at: 20, moved: true },
        { axis: 'v', at: 300, moved: false }
      ]
    })
  })

  it('joins within 6 px on screen, whatever the zoom', () => {
    const joined = { runs: [{ axis: 'h', at: 180, moved: true }] }
    expect(dragRun(automatic(), 0, 174)).toEqual(joined)
    expect(dragRun(automatic(), 0, 173)).not.toEqual(joined)
    expect(dragRun(automatic(), 0, 177, 2)).toEqual(joined)
    expect(dragRun(automatic(), 0, 176, 2)).not.toEqual(joined)
  })

  it('a double press takes out a moved run, and the whole list with the last one', () => {
    const runs = [
      { axis: 'h' as const, at: 20, moved: true },
      { axis: 'v' as const, at: 300, moved: false },
      { axis: 'h' as const, at: 240, moved: true }
    ]
    const drawn: Drawn = {
      by: 'runs',
      runs,
      pieces: runs.map(({ axis }, index) => ({
        axis,
        from: p(0, 0),
        to: axis === 'h' ? p(100, 0) : p(0, 100),
        index,
        slot: 0
      }))
    }
    const dots = shapeDots(drawn, 1)
    expect(dots.map((d) => d.kept)).toEqual([true, false, true])
    expect(removed(drawn, dots[0])).toEqual({ runs: runs.slice(1) })
    expect(removed(drawn, dots[1])).toBeNull()
    expect(removed({ ...drawn, runs: runs.slice(0, 2) }, dots[0])).toEqual({ runs: [] })
  })

  it('a run shorter than 24 px on screen has no dot', () => {
    const route = [p(0, 0), p(20, 0), p(20, 200), p(200, 200)]
    const drawn = drawnShape({ line: 'auto' }, null, { corners: route, line: route })
    expect(shapeDots(drawn, 1).map((d) => d.at)).toEqual([1, 2])
    expect(shapeDots(drawn, 1.5).map((d) => d.at)).toEqual([0, 1, 2])
  })
})

describe('a list of runs has a limit', () => {
  it('a drag that would make it longer changes nothing', () => {
    const runs = Array.from({ length: 100 }, (_, i) => ({ axis: 'v' as const, at: i, moved: true }))
    // A stretch the list does not hold takes a place of its own in it.
    const pieces = [{ axis: 'h' as const, from: p(0, 0), to: p(100, 0), index: null, slot: 3 }]

    const shaped = shapedAt({ by: 'runs', runs, pieces, piece: 0 }, p(50, 40), 1)

    expect(shaped).toEqual({ runs })
  })
})

describe('bending', () => {
  const bent = (bends: { x: number; y: number }[]): Drawn => {
    const points = [p(0, 0), ...bends, p(400, 0)]
    return {
      by: 'bends',
      bends,
      gaps: points.slice(1).map((to, i) => [points[i], to])
    }
  }

  it('one dot with no bend, whatever the length', () => {
    const short = drawnShape({ line: 'straight' }, null, {
      corners: [p(0, 0), p(30, 10)],
      line: [p(0, 0), p(30, 10)]
    })
    expect(shapeDots(short, 1)).toMatchObject([{ kind: 'add', x: 15, y: 5, kept: false }])
  })

  it('a dot between neighbours at least 70 px apart on screen', () => {
    const drawn = bent([p(60, 0), p(200, 0)])
    const adds = (zoom: number): number[] =>
      shapeDots(drawn, zoom)
        .filter((d) => d.kind === 'add')
        .map((d) => d.at)
    expect(adds(1)).toEqual([1, 2])
    expect(adds(2)).toEqual([0, 1, 2])
  })

  it('holds 20: no dots between them, and the line does nothing', () => {
    const drawn = bent(Array.from({ length: 20 }, (_, i) => p(i * 100, 0)))
    expect(shapeDots(drawn, 1).every((d) => d.kind === 'bend')).toBe(true)
    expect(planFromLine(drawn, p(50, 3))).toBeNull()
  })

  it('a drag of the line bends the pressed piece at that point', () => {
    const plan = planFromLine(bent([p(100, 0)]), p(250, 4))!
    expect(shapedAt(plan, p(250, 84), 1)).toEqual({ bends: [p(100, 0), p(250, 80)] })
  })

  it('a bend released within 6 px of its neighbours’ line goes, whatever the zoom', () => {
    const drawn = bent([p(200, 50)])
    const dot = shapeDots(drawn, 1)[0]
    const plan = planFromDot(drawn, dot, dot)!
    const ends = { start: p(0, 0), end: p(400, 0) }
    const left = (y: number, zoom: number): unknown =>
      released(plan, shapedAt(plan, p(200, y), zoom), ends, zoom)
    expect(left(6, 1)).toEqual({ bends: [] })
    expect(left(7, 1)).toEqual({ bends: [p(200, 7)] })
    expect(left(3, 2)).toEqual({ bends: [] })
    expect(left(4, 2)).toEqual({ bends: [p(200, 4)] })
  })
})

describe('a dot near the text', () => {
  const line = [p(0, 100), p(400, 100)]
  const label = { x: 180, y: 88, width: 40, height: 24 }

  it('moves along the line until it is 10 px clear', () => {
    const shown = clearOfLabel(p(200, 100), label, line, 1)
    expect(shown.y).toBe(100)
    const off = shown.x > 200 ? shown.x - 220 : 180 - shown.x
    expect(off).toBeGreaterThanOrEqual(10)
    expect(off).toBeLessThan(11.5)
  })

  it('goes under the text when no place on the line is clear', () => {
    const wide = { x: -20, y: 88, width: 440, height: 24 }
    expect(clearOfLabel(p(200, 100), wide, line, 1)).toEqual(p(200, 122))
    expect(clearOfLabel(p(200, 100), wide, line, 2)).toEqual(p(200, 117))
  })

  it('stays where it is when already clear', () => {
    expect(clearOfLabel(p(40, 100), label, line, 1)).toEqual(p(40, 100))
    expect(clearOfLabel(p(40, 100), null, line, 1)).toEqual(p(40, 100))
  })
})
