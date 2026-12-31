import { describe, it, expect } from 'vitest'
import {
  EDGE_STYLE_KIND,
  MIXED,
  STYLE_PANEL_WIDTH,
  mergeCanvasStyle,
  edgeLineAttrs,
  edgeToneStroke,
  panelValues,
  readCanvasStyle,
  sharedStyleKeys,
  sharedStyleOptions,
  styleOptionsFor,
  styleKeysFor,
  stylePanelCollapsed,
  stylePanelTop,
  toneColors
} from '../src/renderer/src/components/canvas/canvas-style'
import type { CanvasPalette } from '../src/renderer/src/components/canvas/canvas-theme'
import { STYLE_MERGE_CASES } from './fixtures/canvas-style-merge'

/**
 * The pure style module behind the node-style rendering and the properties panel
 * (T536 U3). No DOM, no X6: everything here is a function of plain data.
 */
const P: CanvasPalette = {
  bg: '#bg',
  surface: '#surface',
  border: '#border',
  border2: '#border2',
  text: '#text',
  text2: '#text2',
  text3: '#text3',
  accent: '#accent',
  accentSoft: '#accentSoft',
  green: '#green',
  greenSoft: '#greenSoft',
  warning: '#warning',
  warningSoft: '#warningSoft',
  red: '#red',
  redSoft: '#redSoft',
  blue: '#blue',
  blueSoft: '#blueSoft',
  purple: '#purple',
  purpleSoft: '#purpleSoft',
  fontSans: 'TestSans'
}

describe('readCanvasStyle', () => {
  it('keeps only known keys with known values', () => {
    expect(readCanvasStyle({ style: { tone: 'pink', fontSize: 'm', glow: 1 } }, 'box')).toEqual({
      fontSize: 'm'
    })
  })

  it('reads a numeric opacity strictly — "50" is not 50', () => {
    expect(readCanvasStyle({ style: { opacity: 50 } }, 'box')).toEqual({ opacity: 50 })
    expect(readCanvasStyle({ style: { opacity: '50' } }, 'box')).toEqual({})
    expect(readCanvasStyle({ style: { opacity: 40 } }, 'box')).toEqual({})
  })

  it('returns {} for a style that is not an object', () => {
    expect(readCanvasStyle({ style: 'red' }, 'box')).toEqual({})
    expect(readCanvasStyle({ style: ['tone'] }, 'box')).toEqual({})
    expect(readCanvasStyle({ style: null }, 'box')).toEqual({})
    expect(readCanvasStyle(undefined, 'box')).toEqual({})
    expect(readCanvasStyle('x', 'box')).toEqual({})
  })

  it('ignores a key the kind does not take', () => {
    expect(readCanvasStyle({ style: { corners: 'sharp' } }, 'ellipse')).toEqual({})
    expect(readCanvasStyle({ style: { tone: 'red', opacity: 50 } }, 'image')).toEqual({
      opacity: 50
    })
  })

  it('returns {} for a kind that takes no style', () => {
    expect(readCanvasStyle({ style: { tone: 'red' } }, 'harnu/mockup-card')).toEqual({})
    expect(readCanvasStyle({ style: { tone: 'red' } }, 'hexagon')).toEqual({})
  })

  it('does not read inherited names as style keys', () => {
    const style = JSON.parse('{"__proto__":{"tone":"red"},"constructor":"x"}')
    expect(readCanvasStyle({ style }, 'box')).toEqual({})
  })
})

describe('styleKeysFor', () => {
  it('lists the keys a kind takes, in table order', () => {
    expect(styleKeysFor('box')).toEqual([
      'tone',
      'stroke',
      'strokeWidth',
      'corners',
      'fontSize',
      'align',
      'opacity',
      'motion'
    ])
    expect(styleKeysFor('ellipse')).not.toContain('corners')
    expect(styleKeysFor('text')).toEqual(['tone', 'fontSize', 'align', 'opacity'])
    expect(styleKeysFor('image')).toEqual(['opacity'])
  })

  it('is [] for the mockup card, an unknown kind, and an inherited object name', () => {
    expect(styleKeysFor('harnu/mockup-card')).toEqual([])
    expect(styleKeysFor('harnu/unknown')).toEqual([])
    expect(styleKeysFor('constructor')).toEqual([])
    expect(styleKeysFor('__proto__')).toEqual([])
  })
})

describe('mergeCanvasStyle — the shared fixture table', () => {
  for (const c of STYLE_MERGE_CASES) {
    it(c.name, () => {
      const before = JSON.stringify(c.props)
      const out = mergeCanvasStyle(c.props, c.patch)
      expect(out).toEqual(c.expected)
      // Strict about own keys such as __proto__, which toEqual alone can gloss over.
      expect(JSON.stringify(out)).toBe(JSON.stringify(c.expected))
      expect(JSON.stringify(c.props), 'props must not be mutated').toBe(before)
    })
  }
})

describe('sharedStyleKeys', () => {
  it('is the keys every kind takes, in table order', () => {
    expect(sharedStyleKeys(['box', 'text'])).toEqual(['tone', 'fontSize', 'align', 'opacity'])
    expect(sharedStyleKeys(['box', 'ellipse'])).not.toContain('corners')
    expect(sharedStyleKeys(['box'])).toEqual(styleKeysFor('box'))
  })

  it('is [] when any kind takes no style, and for an empty list', () => {
    expect(sharedStyleKeys(['box', 'harnu/mockup-card'])).toEqual([])
    expect(sharedStyleKeys([])).toEqual([])
  })
})

describe('panelValues', () => {
  it('is "mixed" where the nodes disagree', () => {
    const v = panelValues([
      { kind: 'box', props: { style: { tone: 'green' } } },
      { kind: 'box', props: { style: { tone: 'red' } } }
    ])
    expect(v.tone).toBe(MIXED)
  })

  it('is the default where nothing is set', () => {
    const v = panelValues([{ kind: 'box' }, { kind: 'box', props: {} }])
    expect(v.tone).toBe('default')
    expect(v.opacity).toBe(100)
    expect(v.corners).toBe('round')
  })

  it('is the shared value where the nodes agree, treating unset as the default', () => {
    expect(
      panelValues([{ kind: 'box', props: { style: { tone: 'green' } } }, { kind: 'box' }]).tone
    ).toBe(MIXED)
    expect(
      panelValues([
        { kind: 'box', props: { style: { tone: 'green' } } },
        { kind: 'ellipse', props: { style: { tone: 'green' } } }
      ]).tone
    ).toBe('green')
  })

  it('only reports keys every node takes', () => {
    const v = panelValues([{ kind: 'box' }, { kind: 'text' }])
    expect(Object.keys(v)).toEqual(['tone', 'fontSize', 'align', 'opacity'])
  })

  it('shows the alignment that is drawn beside an icon', () => {
    const icon = (height: number, style?: Record<string, unknown>) => ({
      kind: 'box',
      height,
      props: { icon: 'bug', ...(style ? { style } : {}) }
    })
    expect(panelValues([icon(72)]).align).toBe('left')
    expect(panelValues([icon(72, { align: 'center' })]).align).toBe('center')
    expect(panelValues([icon(72, { align: 'right' })]).align).toBe('right')
    // From 120px the icon is above the text, which is centred.
    expect(panelValues([icon(120)]).align).toBe('center')
    expect(panelValues([{ kind: 'box', height: 72 }]).align).toBe('center')
    expect(panelValues([icon(72), { kind: 'box', height: 72 }]).align).toBe(MIXED)
  })

  it('is {} for no nodes', () => {
    expect(panelValues([])).toEqual({})
  })
})

describe('panel geometry', () => {
  it('collapses below the panel width plus 200px of board', () => {
    expect(STYLE_PANEL_WIDTH).toBe(184)
    expect(stylePanelCollapsed(383)).toBe(true)
    expect(stylePanelCollapsed(384)).toBe(false)
  })

  it('sits 8px below the zoom cluster, or below the toolbar when it has its own row', () => {
    expect(stylePanelTop(48, false, 0)).toBe(56)
    expect(stylePanelTop(48, true, 120)).toBe(128)
  })
})

describe('toneColors', () => {
  it('maps every framed tone to its token pair (design.md §6 tone table)', () => {
    const rows: [string, string, string, string][] = [
      ['default', P.border2, P.surface, P.text],
      ['accent', P.accent, P.accentSoft, P.text],
      ['green', P.green, P.greenSoft, P.text],
      ['amber', P.warning, P.warningSoft, P.text],
      ['red', P.red, P.redSoft, P.text],
      ['muted', P.border, P.bg, P.text3]
    ]
    for (const [tone, stroke, fill, label] of rows) {
      expect(toneColors(tone, 'box', P), tone).toEqual({ stroke, fill, label })
    }
    expect(toneColors('amber', 'box', P)).toEqual({
      stroke: P.warning,
      fill: P.warningSoft,
      label: P.text
    })
  })

  it('defaults to the default tone, also for a value it does not know', () => {
    expect(toneColors(undefined, 'box', P)).toEqual(toneColors('default', 'box', P))
    expect(toneColors('pink', 'box', P)).toEqual(toneColors('default', 'box', P))
    expect(toneColors(40, 'box', P)).toEqual(toneColors('default', 'box', P))
  })

  it('colours a bare text node by its label alone', () => {
    expect(toneColors('accent', 'text', P).label).toBe(P.accent)
    expect(toneColors('green', 'text', P).label).toBe(P.green)
    expect(toneColors('amber', 'text', P).label).toBe(P.warning)
    expect(toneColors('red', 'text', P).label).toBe(P.red)
    expect(toneColors('muted', 'text', P).label).toBe(P.text3)
    expect(toneColors(undefined, 'text', P).label).toBe(P.text2)
    expect(toneColors('default', 'text', P).label).toBe(P.text2)
  })
})

describe('arrow styles — the pseudo-kind (T536 U5)', () => {
  const TONES = ['default', 'green', 'amber', 'red', 'blue', 'purple', 'muted']
  const STROKES = ['solid', 'dashed', 'dotted']
  const MOTIONS = ['none', 'flow']
  const HEADS = ['none', 'arrow', 'triangle', 'circle', 'diamond', 'bar']
  const LINES = ['auto', 'straight', 'curve', 'elbow']

  it('styleOptionsFor an arrow is its own table, with no accent tone', () => {
    expect(styleOptionsFor(EDGE_STYLE_KIND)).toEqual({
      tone: TONES,
      stroke: STROKES,
      motion: MOTIONS,
      line: LINES,
      startHead: HEADS,
      endHead: HEADS
    })
    expect(styleKeysFor(EDGE_STYLE_KIND)).toEqual([
      'tone',
      'stroke',
      'motion',
      'line',
      'startHead',
      'endHead'
    ])
  })

  it('styleOptionsFor a shape is its keys with the full value lists, and {} for the rest', () => {
    expect(Object.keys(styleOptionsFor('box'))).toEqual([...styleKeysFor('box')])
    expect(styleOptionsFor('box').tone).toContain('accent')
    expect(styleOptionsFor('image')).toEqual({ opacity: [25, 50, 75, 100] })
    expect(styleOptionsFor('harnu/mockup-card')).toEqual({})
    expect(styleOptionsFor('hexagon')).toEqual({})
    expect(styleOptionsFor('constructor')).toEqual({})
  })

  it('sharedStyleOptions intersects the values, not only the keys (Review Focus 3)', () => {
    expect(sharedStyleOptions(['box', EDGE_STYLE_KIND])).toEqual({
      tone: ['default', 'green', 'amber', 'red', 'blue', 'purple', 'muted'],
      stroke: ['solid', 'dashed', 'dotted'],
      motion: ['none', 'flow']
    })
    expect(sharedStyleOptions(['text', EDGE_STYLE_KIND])).toEqual({ tone: TONES })
    expect(sharedStyleOptions(['harnu/mockup-card', EDGE_STYLE_KIND])).toEqual({})
    expect(sharedStyleOptions([])).toEqual({})
  })

  it('sharedStyleOptions over shapes alone keeps every value, in table order', () => {
    expect(sharedStyleOptions(['box', 'text'])).toEqual({
      tone: ['default', 'accent', 'green', 'amber', 'red', 'blue', 'purple', 'muted'],
      fontSize: ['s', 'm', 'l', 'xl'],
      align: ['left', 'center', 'right'],
      opacity: [25, 50, 75, 100]
    })
    expect(Object.keys(sharedStyleOptions(['box', 'text']))).toEqual(
      sharedStyleKeys(['box', 'text'])
    )
  })

  it('sharedStyleKeys is the keys of sharedStyleOptions', () => {
    // Canvas shapes S-3: the border of a box moves too, so motion is shared with arrows.
    expect(sharedStyleKeys(['box', EDGE_STYLE_KIND])).toEqual(['tone', 'stroke', 'motion'])
    expect(sharedStyleKeys(['text', EDGE_STYLE_KIND])).toEqual(['tone'])
    expect(sharedStyleKeys([EDGE_STYLE_KIND])).toEqual([
      'tone',
      'stroke',
      'motion',
      'line',
      'startHead',
      'endHead'
    ])
  })

  it('readCanvasStyle on an arrow ignores a value the arrow table lacks', () => {
    expect(
      readCanvasStyle({ style: { tone: 'accent', stroke: 'dashed' } }, EDGE_STYLE_KIND)
    ).toEqual({ stroke: 'dashed' })
    expect(
      readCanvasStyle({ style: { tone: 'red', strokeWidth: 'bold' } }, EDGE_STYLE_KIND)
    ).toEqual({ tone: 'red' })
    // The same value on a node still reads: only the arrow table drops accent.
    expect(readCanvasStyle({ style: { tone: 'accent' } }, 'box')).toEqual({ tone: 'accent' })
  })

  it('panelValues accepts arrow entries next to nodes', () => {
    expect(
      panelValues([
        { kind: EDGE_STYLE_KIND, props: { style: { tone: 'red' } } },
        { kind: 'box', props: { style: { tone: 'red' } } }
      ]).tone
    ).toBe('red')
    expect(panelValues([{ kind: EDGE_STYLE_KIND }]).tone).toBe('default')
    expect(Object.keys(panelValues([{ kind: EDGE_STYLE_KIND }]))).toEqual([
      'tone',
      'stroke',
      'motion',
      'line',
      'startHead',
      'endHead'
    ])
    expect(
      panelValues([{ kind: EDGE_STYLE_KIND, props: { style: { tone: 'green' } } }, { kind: 'box' }])
        .tone
    ).toBe(MIXED)
  })

  it('edgeToneStroke maps each tone to its token; unknown and absent are the accent', () => {
    expect(edgeToneStroke(undefined, P)).toBe(P.accent)
    expect(edgeToneStroke('default', P)).toBe(P.accent)
    expect(edgeToneStroke('green', P)).toBe(P.green)
    expect(edgeToneStroke('amber', P)).toBe(P.warning)
    expect(edgeToneStroke('red', P)).toBe(P.red)
    expect(edgeToneStroke('muted', P)).toBe(P.text3)
    expect(edgeToneStroke('pink', P)).toBe(P.accent)
    expect(edgeToneStroke('accent', P)).toBe(P.accent)
    expect(edgeToneStroke(40, P)).toBe(P.accent)
    expect(edgeToneStroke('constructor', P)).toBe(P.accent)
  })

  it('edgeLineAttrs: the unstyled line, then tone and stroke from props.style', () => {
    const base = {
      stroke: P.accent,
      strokeWidth: 1.5,
      targetMarker: { name: 'block', width: 8, height: 6 }
    }
    expect(edgeLineAttrs(undefined, P)).toEqual(base)
    expect(edgeLineAttrs({ style: { tone: 'green' } }, P)).toEqual({ ...base, stroke: P.green })
    expect(edgeLineAttrs({ style: { stroke: 'dashed' } }, P)).toEqual({
      ...base,
      strokeDasharray: '6 4'
    })
    expect(edgeLineAttrs({ style: { stroke: 'dotted' } }, P).strokeDasharray).toBe('2 3')
    expect('strokeDasharray' in edgeLineAttrs({ style: { stroke: 'solid' } }, P)).toBe(false)
    // The arrowhead is never dashed, whatever the line does.
    expect(edgeLineAttrs({ style: { stroke: 'dashed' } }, P).targetMarker).toEqual(
      base.targetMarker
    )
  })
})
