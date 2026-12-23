import { describe, expect, it } from 'vitest'

import { routeArrows, type RouteInput } from '../src/renderer/src/components/canvas/canvas-route'
import {
  TOGETHER,
  drawn,
  gapIsFull,
  generatedBoard,
  passesInside,
  together,
  transposed
} from './helpers/canvas-route-boards'

/**
 * Canvas map S-2 — the arrow rules over a few hundred generated boards. An arrow never passes
 * inside a node, and two arrows that share no end never read as one line unless their gap has no
 * lane left.
 */

const BOARDS = 300

interface Tally {
  arrows: number
  searched: number
  inside: string[]
  hidden: string[]
  full: number
}

function measure(input: RouteInput, name: string, tally: Tally): void {
  const routes = routeArrows(input)
  const lines = routes.map(drawn)
  const arrows = new Map(input.arrows.map((a) => [a.id, a]))
  tally.arrows += routes.length
  tally.searched += routes.filter((r) => r.kind === 'search').length
  for (const [i, route] of routes.entries()) {
    const arrow = arrows.get(route.id)!
    for (const node of input.nodes) {
      if (node.id === arrow.source || node.id === arrow.target) continue
      if (passesInside(lines[i], node)) tally.inside.push(`${name} ${route.id} in ${node.id}`)
    }
    for (let j = i + 1; j < routes.length; j++) {
      const other = arrows.get(routes[j].id)!
      const ends = [other.source, other.target]
      if (ends.includes(arrow.source) || ends.includes(arrow.target)) continue
      const shared = together(lines[i], lines[j])
      if (shared.length <= TOGETHER) continue
      const rest = lines.filter((_, k) => k !== i)
      if (shared.where && gapIsFull(shared.where, input.nodes, rest)) tally.full++
      else {
        tally.hidden.push(`${name} ${route.id}+${routes[j].id} ${Math.round(shared.length)}px`)
      }
    }
  }
}

describe.each(['rows', 'down'] as const)('generated %s boards', (layout) => {
  const tally: Tally = { arrows: 0, searched: 0, inside: [], hidden: [], full: 0 }
  for (let seed = 1; seed <= BOARDS; seed++) {
    const board = generatedBoard(seed)
    measure(layout === 'rows' ? board : transposed(board), `seed ${seed}`, tally)
  }
  console.log(
    `${layout}: ${tally.arrows} arrows, ${tally.searched} left to the search, ` +
      `${tally.hidden.length} hidden with a lane free, ${tally.full} with their gap full`
  )

  it('draw no arrow inside a node', () => {
    expect(tally.inside.slice(0, 5), `${tally.inside.length} in all`).toEqual([])
  })

  it('leave few arrows to the search', () => {
    expect(tally.searched).toBeLessThanOrEqual(0)
  })

  it('never hide one unrelated arrow under another while a lane is free', () => {
    expect(tally.hidden.slice(0, 5), `${tally.hidden.length} in all`).toEqual([])
  })

  it('run together only in a full gap, and seldom', () => {
    expect(tally.full).toBeLessThanOrEqual(0)
  })
})
