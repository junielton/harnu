/**
 * How much work a board is to draw, counted from its file (design.md §6 "A board too big to draw at once").
 * Nothing here draws: the counts were set against the built app, and these pin which boards they let through.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import * as path from 'node:path'
import type { CanvasDocument, CanvasEdge, CanvasNode } from '../src/main/canvas-core'
import { emptyCanvasDocument } from '../src/main/canvas-core'
import { applyCanvasOps } from '../src/main/mcp/canvas-ops'
import { CANVAS_WORK_LIMIT, canvasWork } from '../src/renderer/src/lib/canvas-work'

const REFERENCES = path.resolve(import.meta.dirname, '../resources/skills/skills/canvas/references')

type Fields<T> = Partial<T> | ((i: number) => Partial<T>)
const of = <T>(fields: Fields<T>, i: number): Partial<T> =>
  typeof fields === 'function' ? fields(i) : fields

/** `count` boxes in rows of `columns`, 220 x 200 apart. */
const grid = (count: number, columns: number, fields: Fields<CanvasNode> = {}): CanvasNode[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `n${i}`,
    shape: 'box',
    x: (i % columns) * 220,
    y: Math.floor(i / columns) * 200,
    width: 160,
    height: 60,
    label: `Step ${i}`,
    origin: 'agent',
    ...of(fields, i)
  }))
const arrows = (count: number, fields: Fields<CanvasEdge>): CanvasEdge[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `e${i}`,
    source: `n${i}`,
    target: `n${i + 1}`,
    origin: 'agent',
    ...of(fields, i)
  }))
const board = (nodes: CanvasNode[], edges: CanvasEdge[] = []): CanvasDocument => ({
  capycanvas: 1,
  meta: {},
  nodes,
  edges
})
/** A board as `draw_canvas` lays it out: a chain of steps with a branch at every fourth. */
function laidOut(steps: number): CanvasDocument {
  let minted = 0
  const res = applyCanvasOps({
    doc: emptyCanvasDocument('2026-12-31T00:00:00.000Z'),
    ops: Array.from({ length: steps }, (_, i) => [
      { op: 'add_node', shape: 'box', key: `k${i}`, label: `Step ${i}` },
      ...(i > 0 ? [{ op: 'add_edge', source: `k${i - 1}`, target: `k${i}` }] : []),
      ...(i > 3 && i % 4 === 0 ? [{ op: 'add_edge', source: `k${i - 4}`, target: `k${i}` }] : [])
    ]).flat(),
    mintId: (prefix) => `${prefix}-${minted++}`
  })
  if (!res.ok) throw new Error(res.message)
  return res.doc
}
const unlike = (i: number, chars: number, space: string): string =>
  Array.from({ length: chars / 5 }, (_, k) => ((i * 7919 + k * 104729) % 46656).toString(36))
    .join(space)
    .slice(0, chars)

describe('a board under the limit', () => {
  it.each(readdirSync(REFERENCES))('%s of the canvas skill, for the pane and a picture', (page) => {
    const text = readFileSync(path.join(REFERENCES, page), 'utf8')
    for (const [, block] of text.matchAll(/```json\n([\s\S]*?)```/g)) {
      let minted = 0
      const res = applyCanvasOps({
        doc: emptyCanvasDocument('2026-12-31T00:00:00.000Z'),
        ops: JSON.parse(block),
        mintId: (prefix) => `${prefix}-${minted++}`
      })
      if (!res.ok) throw new Error(res.message)
      expect(canvasWork(res.doc, 'picture')).toBeLessThan(CANVAS_WORK_LIMIT / 2)
    }
  })

  it.each([
    ['a flow of 60 steps', laidOut(60)],
    ['400 boxes with no arrow', board(grid(400, 20))],
    ['a hundred steps placed by hand, each to the next', board(grid(100, 10), arrows(99, {}))]
  ])('%s', (_name, doc) => {
    expect(canvasWork(doc, 'pane')).toBeLessThan(CANVAS_WORK_LIMIT)
  })

  it('an empty one is no work', () => {
    expect(canvasWork(board([]), 'picture')).toBe(0)
  })
})

/** A ring of four walls round `at`, so no arrow gets in. */
const walls = (x: number, y: number): CanvasNode[] =>
  [
    [x - 100, y - 100, 300, 10],
    [x - 100, y + 160, 300, 10],
    [x - 100, y - 100, 10, 270],
    [x + 190, y - 100, 10, 270]
  ].map(([x, y, width, height], i) => ({
    ...grid(1, 1)[0],
    id: `wall${i}`,
    ...{ x, y, width, height }
  }))

describe('a board over the limit', () => {
  it.each<[string, CanvasDocument]>([
    ['2,000 boxes', board(grid(2000, 50))],
    [
      '400 boxes and 800 arrows between them',
      board(
        grid(400, 20),
        arrows(800, (i) => ({ source: `n${(i * 7) % 400}`, target: `n${(i * 13 + 5) % 400}` }))
      )
    ],
    [
      'arrows to a box with walls all round it',
      board(
        [...grid(20, 5), ...walls(4000, 400), { ...grid(1, 1)[0], id: 'in', x: 4000, y: 400 }],
        arrows(6, { target: 'in' })
      )
    ],
    [
      'long words in tall boxes',
      board(grid(450, 25, (i) => ({ height: 2000, y: i * 2100, label: unlike(i, 2000, '') })))
    ],
    [
      'long texts in very wide boxes',
      board(grid(200, 1, (i) => ({ width: 7000, label: unlike(i, 2000, ' ') })))
    ],
    [
      'long subtitles',
      board(
        grid(40, 8, (i) => ({
          width: 7000,
          height: 80,
          y: i * 100,
          props: { subtitle: unlike(i, 40_000, '') }
        }))
      )
    ],
    [
      'arrows with a router of their own',
      board(
        grid(200, 20),
        arrows(199, (i) => ({ target: `n${(i * 13 + 5) % 200}`, router: 'manhattan' }))
      )
    ],
    [
      'a box as big as a country, in the way of every search',
      board(
        [...grid(40, 8), { ...grid(1, 1)[0], id: 'big', width: 900_000, height: 900_000 }],
        arrows(20, { router: 'manhattan' })
      )
    ],
    ['a box out where numbers have no steps left', board(grid(2, 1, (i) => ({ x: i * 1e18 })))]
  ])('%s', (_name, doc) => {
    expect(canvasWork(doc, 'pane')).toBeGreaterThan(CANVAS_WORK_LIMIT)
  })

  it.each<[string, CanvasDocument]>([
    [
      'one arrow a mile long past sixty boxes',
      board(
        [...grid(60, 10), { ...grid(1, 1)[0], id: 'far', x: 700_000 }],
        [{ id: 'e', source: 'n0', target: 'far', origin: 'agent' }]
      )
    ],
    [
      'tall boxes one over the other, which every line goes round',
      board(
        grid(80, 1, { height: 4000 }),
        arrows(50, (i) => ({ source: `n${i}`, target: `n${i + 2}` }))
      )
    ],
    [
      'arrows past a few of very long rows, which can go round them all',
      board(
        grid(600, 120, (i) => ({ x: (i % 120) * 2000 })),
        arrows(5, (i) => ({ source: `n${i}`, target: `n${i + 480}` }))
      )
    ],
    [
      'ninety line breaks each',
      board(grid(240, 1, (i) => ({ y: i * 3000, height: 2000, label: 'a\n'.repeat(90) })))
    ],
    [
      'a hundred pictures',
      board(grid(100, 10, { shape: 'image', props: { src: 'assets/a.png' } }))
    ],
    [
      'dots round very large boxes',
      board(
        grid(450, 45, (i) => ({
          x: (i % 45) * 21_000,
          y: Math.floor(i / 45) * 21_000,
          width: 20_000,
          height: 20_000,
          props: { style: { stroke: 'dotted' } }
        }))
      )
    ]
  ])('for a picture, which measures what the pane does not: %s', (_name, doc) => {
    expect(canvasWork(doc, 'pane')).toBeLessThan(CANVAS_WORK_LIMIT)
    expect(canvasWork(doc, 'picture')).toBeGreaterThan(CANVAS_WORK_LIMIT)
  })
})

it('counts, so the same file is always judged the same', () => {
  const doc = laidOut(40)
  expect(canvasWork(structuredClone(doc), 'picture')).toBe(canvasWork(doc, 'picture'))
})

it('stops counting at the limit: the largest file is judged at once', () => {
  const nodes = grid(2000, 50, { label: '' })
  const doc = board(
    nodes,
    arrows(2000, (i) => ({ source: `n${(i * 7) % 2000}`, target: `n${(i * 13 + 5) % 2000}` }))
  )
  const from = performance.now()
  canvasWork(doc, 'picture')
  // Tens of milliseconds here; a slow computer gets twenty times that.
  expect(performance.now() - from).toBeLessThan(2000)
})

describe('what an ordinary board never has is not counted but refused', () => {
  const one = (fields: Partial<CanvasNode>): CanvasDocument => board(grid(1, 1, fields))
  const zero = '\u200b'
  it.each<[string, CanvasDocument, CanvasDocument]>([
    [
      'a text of more than 2,000 characters',
      one({ props: { subtitle: 'ab '.repeat(666) } }),
      one({ props: { subtitle: 'ab '.repeat(667) } })
    ],
    [
      'a text of 1,000 characters, more than half of which take no room',
      one({ label: 'a\u0301'.repeat(500) }),
      one({ label: 'a\u0301'.repeat(500) + '\u0301' })
    ],
    [
      'more than 200 characters that take no room and stand on their own',
      one({ label: 'word' + zero.repeat(200) + 'word '.repeat(300) }),
      one({ label: 'word' + zero.repeat(201) + 'word '.repeat(300) })
    ],
    [
      'more than 200 control characters',
      one({ label: 'word\u0001'.repeat(200) }),
      one({ label: 'word\u0001'.repeat(201) })
    ],
    [
      'the same in an arrow, with accents',
      board(grid(2, 2), arrows(1, { label: 'a\u0301'.repeat(500) })),
      board(grid(2, 2), arrows(1, { label: 'a\u0301'.repeat(500) + '\u0301' }))
    ],
    [
      'a text of more than a hundred lines',
      board(grid(2, 2), arrows(1, { label: 'a\n'.repeat(99) })),
      board(grid(2, 2), arrows(1, { label: 'a\n'.repeat(100) }))
    ],
    ['a shape wider than 20,000', one({ width: 20_000 }), one({ width: 20_001 })],
    ['a shape taller than 20,000', one({ height: 20_000 }), one({ height: 20_001 })],
    [
      'more ids in its frames than a board can have nodes',
      one({ shape: 'frame', props: { around: Array(2000).fill('') } }),
      one({ shape: 'frame', props: { around: Array(2001).fill('') } })
    ]
  ])('%s', (_name, most, over) => {
    for (const use of ['pane', 'picture'] as const) {
      expect(canvasWork(most, use)).toBeLessThan(CANVAS_WORK_LIMIT)
      expect(canvasWork(over, use)).toBeGreaterThan(CANVAS_WORK_LIMIT)
    }
  })

  it.each([
    ['Thai', 'กรุณาตรวจสอบข้อมูลให้ถูกต้องก่อนส่งแบบฟอร์มนี้ เพราะเมื่อส่งแล้วจะแก้ไขไม่ได้'],
    [
      'Hindi',
      'कृपया यह फ़ॉर्म भेजने से पहले सभी जानकारी की जाँच करें, क्योंकि बाद में इसे बदला नहीं जा सकता।'
    ],
    [
      'Burmese',
      'ဤပုံစံကို မပို့မီ အချက်အလက်များကို မှန်ကန်ကြောင်း စစ်ဆေးပါ။ ပို့ပြီးနောက် ပြင်ဆင်၍ မရပါ။'
    ],
    [
      'Arabic with its vowels',
      'يُولَدُ جَمِيعُ النَّاسِ أَحْرَارًا مُتَسَاوِينَ فِي الْكَرَامَةِ وَالْحُقُوقِ.'
    ],
    [
      'Vietnamese, each accent on its own',
      'Vui lòng kiểm tra lại mọi thông tin trước khi gửi.'.normalize('NFD')
    ],
    [
      'Persian, with its joiners',
      'می\u200cخواهم این کتاب\u200cها را بخوانم، اما نمی\u200cدانم کجا هستند.'
    ],
    ['Persian, a joiner in every word', 'نمی\u200cخواسته\u200cام'],
    ['a family of emoji', '👨\u200d👩\u200d👧\u200d👦'],
    ['the flag of Scotland', '🏴\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}'],
    ['tabs', '\t']
  ])('%s fills a text of 2,000 characters like any other writing', (_name, sentence) => {
    const label = `${sentence} `.repeat(100).slice(0, 2000)
    for (const use of ['pane', 'picture'] as const)
      expect(canvasWork(one({ label }), use)).toBeLessThan(CANVAS_WORK_LIMIT)
  })

  it('ordinary writing is not mistaken for it: joined emoji, accents, Thai, Hindi, Arabic', () => {
    const label = '👩‍👩‍👧‍👦🏴󠁧󠁢󠁥󠁮󠁧󠁿 e\u0301\u0302 ที่นี่ผู้ใหญ่ हिन्दी में लिखा بِسْمِ اللَّهِ'
    expect(canvasWork(one({ label }), 'picture')).toBeLessThan(CANVAS_WORK_LIMIT / 100)
  })

  it.each([
    ['almost half of it U+200B', `${zero.repeat(990)}${'W'.repeat(999)}`],
    ['control characters', '\u0080'.repeat(1990)]
  ])('383 boxes, each with a text of its own: %s', (_name, text) => {
    const doc = board(grid(383, 20, (i) => ({ width: 132, height: 52, label: `${i} ${text}` })))
    for (const use of ['pane', 'picture'] as const)
      expect(canvasWork(doc, use)).toBeGreaterThan(CANVAS_WORK_LIMIT)
  })

  it('many shapes on one spot get no picture; the pane draws them', () => {
    const doc = board(grid(1200, 1, { x: 0, y: 0, label: 'a' }))
    expect(canvasWork(doc, 'pane')).toBeLessThan(CANVAS_WORK_LIMIT)
    expect(canvasWork(doc, 'picture')).toBeGreaterThan(CANVAS_WORK_LIMIT)
  })

  it('long names of frames across the whole way of an arrow, one under the other', () => {
    const names = (label: string): CanvasDocument =>
      board(
        [
          ...grid(2, 2, (i) => ({ x: i * 3000 })),
          ...grid(12, 1, (i) => ({
            id: `f${i}`,
            shape: 'frame',
            x: 400,
            y: i < 6 ? -40 - i * 18 : 58 + (i - 6) * 18,
            width: 2800,
            height: 1,
            label,
            props: { around: [] }
          })),
          // A box in the straight way, and a frame that shuts the end of the names.
          { ...grid(1, 1)[0], id: 'n2', x: 600, y: -20, height: 96 },
          { ...grid(1, 1)[0], id: 'end', shape: 'frame', x: 3180, y: -40, width: 20, height: 110 }
        ],
        arrows(40, { source: 'n0', target: 'n1' })
      )
    expect(canvasWork(names('wide words here '.repeat(100)), 'pane')).toBeGreaterThan(
      CANVAS_WORK_LIMIT
    )
    expect(canvasWork(names('Phase'), 'picture')).toBeLessThan(CANVAS_WORK_LIMIT)
  })
})

describe('a file cannot switch the count off', () => {
  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])(
    'with a shape named %s, which every object has',
    (shape) => {
      const nodes = grid(400, 20)
      const odd: CanvasNode = { id: 'odd', shape, x: 0, y: 5000, origin: 'agent' }
      const edges = arrows(800, (i) => ({
        source: `n${(i * 7) % 400}`,
        target: `n${(i * 13 + 5) % 400}`
      }))
      for (const use of ['pane', 'picture'] as const) {
        expect(canvasWork(board([...nodes, odd], edges), use)).toBeGreaterThan(CANVAS_WORK_LIMIT)
        const plain = { ...odd, shape: 'nope' }
        expect(canvasWork(board([odd]), use), 'as any unknown shape').toBe(
          canvasWork(board([plain]), use)
        )
      }
    }
  )

  it('a count that is not a number is too much', () => {
    for (const use of ['pane', 'picture'] as const)
      expect(canvasWork(board(grid(1, 1, { width: NaN })), use)).toBe(Infinity)
  })
})

describe('each part of the count', () => {
  const across = (y: number): CanvasNode[] => grid(8, 4, (i) => ({ y: Math.floor(i / 4) * y }))
  it.each<[string, CanvasDocument, 'pane' | 'picture']>([
    [
      'arrows between two rows, all in one band',
      board(
        across(300),
        arrows(200, (i) => ({ source: `n${i % 4}`, target: `n${4 + (i % 4)}` }))
      ),
      'pane'
    ],
    [
      'arrows along one row',
      board(grid(2, 2), arrows(600, { source: 'n0', target: 'n1' })),
      'pane'
    ],
    [
      'long lines that cross',
      board(
        grid(80, 40, (i) => ({ x: (i % 40) * 30, y: Math.floor(i / 40) * 1500, width: 20 })),
        arrows(40, (i) => ({ source: `n${i}`, target: `n${79 - i}` }))
      ),
      'picture'
    ],
    [
      'the texts in the props',
      board(
        grid(800, 40, (i) => ({
          shape: 'harnu/mockup-card',
          label: '',
          props: { title: 'a', body: unlike(i, 1900, ' ') }
        }))
      ),
      'pane'
    ]
  ])('%s', (_name, doc, use) => {
    expect(canvasWork(doc, use)).toBeGreaterThan(CANVAS_WORK_LIMIT)
  })

  it('a board that runs down is judged as the same board on its side', () => {
    const nodes = grid(60, 6, { width: 100, height: 100, label: '' })
    const edges = arrows(60, (i) => ({ source: `n${i}`, target: `n${(i * 7 + 3) % 60}` }))
    const turned = nodes.map((n) => ({ ...n, x: n.y, y: n.x }))
    const down = { ...board(turned, edges), meta: { layout: 'down' as const } }
    expect(canvasWork(down, 'pane')).toBe(canvasWork(board(nodes, edges), 'pane'))
    expect(canvasWork(down, 'pane')).not.toBe(canvasWork(board(turned, edges), 'pane'))
  })
})
