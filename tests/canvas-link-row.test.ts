// @vitest-environment jsdom
import { describe, it, expect, beforeAll } from 'vitest'
import { Registry } from '@antv/x6'
import { toX6Node } from '../src/renderer/src/components/canvas/canvas-cells'
import { registerCanvasRowAttrs } from '../src/renderer/src/components/canvas/canvas-row'
import type { CanvasPalette } from '../src/renderer/src/components/canvas/canvas-theme'
import type { CanvasNode } from '../src/main/canvas-core'

/**
 * Canvas links S-3: the chips of a box's row. They are part of the box's cell, so the pane, the
 * picture and both exports draw one thing; which of them show is read from the box's width at each
 * draw.
 */
const PALETTE = new Proxy({} as CanvasPalette, {
  get: (_t, key) => (key === 'fontSans' ? 'TestSans' : `#${String(key)}`)
})

const link = (kind: string, ref: string): Record<string, string> => ({ kind, ref, by: 'agent' })

function cell(links: unknown[], over: Partial<CanvasNode> = {}): Record<string, unknown> {
  const node: CanvasNode = {
    id: 'n1',
    shape: 'box',
    x: 0,
    y: 0,
    width: 280,
    height: 80,
    label: 'Plan',
    origin: 'agent',
    props: { links },
    ...over
  }
  return toX6Node(node, PALETTE) as unknown as Record<string, unknown>
}

type Attrs = Record<string, Record<string, unknown>>
const attrsOf = (spec: Record<string, unknown>): Attrs => spec.attrs as Attrs
const chipsOf = (spec: Record<string, unknown>): string[] =>
  Object.keys(attrsOf(spec)).filter((k) => /^linkChip\d+$/.test(k))

/** What the registered attribute answers for a box of this size. */
function drawn(
  name: string,
  value: unknown,
  size: { width: number; height: number }
): Record<string, unknown> {
  const definition = Registry.Attr.registry.get(name) as unknown as {
    set: (value: unknown, options: unknown) => Record<string, unknown> | undefined
  }
  const elem = document.createElementNS('http://www.w3.org/2000/svg', 'text')
  const out = definition.set(value, {
    elem,
    view: { graph: {}, cell: { id: 'n1', getSize: () => size } }
  })
  return { ...out, text: elem.textContent }
}

beforeAll(() => registerCanvasRowAttrs())

describe('the chips of a box', () => {
  const three = [link('card', 'T102'), link('pr', '743'), link('file', 'docs/plan.md')]

  it('one per link that is shown, in order, named by its whole reference', () => {
    const spec = cell([{ kind: 'issue', ref: '9', by: 'agent' }, ...three])
    expect(chipsOf(spec)).toEqual(['linkChip0', 'linkChip1', 'linkChip2'])
    const attrs = attrsOf(spec)
    for (const [i, [label, name]] of [
      ['T102', 'T102'],
      ['#743', '#743'],
      ['docs/plan.md', 'plan.md']
    ].entries()) {
      expect(attrs[`linkChip${i}`]).toMatchObject({
        'data-canvas-link-chip': i,
        role: 'button',
        cursor: 'pointer',
        title: label,
        'aria-label': label
      })
      expect(attrs[`linkName${i}`].text).toBe(name)
    }
    expect(attrs.linkMore['data-canvas-link-more']).toBe('')
  })

  it('has none without a link, and none on a shape that is no box', () => {
    expect(chipsOf(cell([]))).toEqual([])
    expect(chipsOf(cell(three, { shape: 'diamond' }))).toEqual([])
  })

  it('shows what the width has room for, and counts the rest in "+n"', () => {
    const many = Array.from({ length: 12 }, (_, i) => link('card', `T${100 + i}`))
    const attrs = attrsOf(cell(many))
    const at = (selector: string, attr: string, width: number, height = 80) =>
      drawn(attr, attrs[selector][attr], { width, height })
    const shown = (width: number): number =>
      many.filter((_, i) => at(`linkChip${i}`, 'harnuChip', width).display === null).length

    expect(shown(132)).toBeGreaterThan(0)
    expect(shown(280)).toBeGreaterThan(shown(132))
    expect(shown(2000)).toBe(12)
    expect(at('linkMore', 'harnuMore', 2000).display).toBe('none')
    for (const width of [132, 280]) {
      expect(at('linkMore', 'harnuMore', width).display).toBeNull()
      expect(at('linkMoreText', 'harnuMoreText', width).text).toBe(`+${12 - shown(width)}`)
    }
    // Centred in the bottom 24 of the box.
    expect(at('linkChip0', 'harnuChip', 280).transform).toBe('translate(10, 60)')
    expect(at('linkChip0', 'harnuChip', 280, 120).transform).toBe('translate(10, 100)')
    // A box lower than its row draws none.
    expect(at('linkChip0', 'harnuChip', 280, 20).display).toBe('none')
  })
})

describe('the planned model in the row (S-5)', () => {
  const run = { model: 'sonnet', effort: 'medium', by: 'operator' }
  const withRun = (links: unknown[], over: Partial<CanvasNode> = {}): Record<string, unknown> =>
    cell(links, { props: { links, run }, ...over })
  const files = ['a.md', 'b.md', 'c.md'].map((ref) => link('file', ref))
  const at = (spec: Record<string, unknown>, width: number): Record<string, unknown> =>
    drawn('harnuRun', attrsOf(spec).runWords.harnuRun, { width, height: 80 })

  it('is drawn 12 in from the right end, as a right-aligned name, with the whole words as its name', () => {
    const attrs = attrsOf(withRun([]))
    expect(attrs.run['data-canvas-run']).toBe('')
    expect(attrs.run.title).toBe('sonnet · medium')
    expect(attrs.run['aria-label']).toBe('sonnet · medium')
    expect(attrs.run.role).toBeUndefined()
    expect(attrs.runWords.textAnchor).toBe('end')
    expect(at(withRun([]), 280)).toMatchObject({
      text: 'sonnet · medium',
      transform: 'translate(268, 68)'
    })
  })

  it('is cut only when the box is too narrow for the words and "+n"', () => {
    // 15 characters at the estimate of 11 × 0.62 are about 102 wide; with "+n" they need 158.
    expect(at(withRun(files), 170).text).toBe('sonnet · medium')
    const narrow = String(at(withRun(files), 132).text)
    expect(narrow).toMatch(/^sonn?.*…$/)
    expect(at(withRun(files), 60).text).toBe('')
  })

  it('has its width kept free of the chips', () => {
    const spec = withRun(files)
    const value = attrsOf(spec).linkMore.harnuMore
    const fit = drawn('harnuMore', value, { width: 170, height: 80 })
    expect(fit.transform).toBe('translate(10, 60)')
  })

  it('is not drawn on a box without a planned model, and hides with the row', () => {
    expect(attrsOf(cell(files)).run).toBeUndefined()
    expect(drawn('harnuRow', true, { width: 280, height: 20 }).display).toBe('none')
    expect(attrsOf(withRun([])).run.harnuRow).toBe(true)
  })
})
