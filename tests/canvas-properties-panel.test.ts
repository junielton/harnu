// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import CanvasPropertiesPanel from '../src/renderer/src/components/CanvasPropertiesPanel.vue'
import CanvasPanelPopover from '../src/renderer/src/components/CanvasPanelPopover.vue'
import {
  CANVAS_STYLE_KEYS,
  CANVAS_STYLE_VALUES,
  MIXED,
  type CanvasStyleKey,
  type CanvasStyleValue,
  type StyleOptions
} from '../src/renderer/src/components/canvas/canvas-style'
import { LAYER_MOVES } from '../src/renderer/src/components/canvas/canvas-layers'
import { i18n } from '@renderer/i18n'

/**
 * Contract for the T536 U3 properties panel. Presentational: the pane feeds it the
 * keys, the resolved values and the collapse state as props, and reads the user's
 * intent back as `change` / `toggle` events.
 */

type Values = Partial<Record<CanvasStyleKey, CanvasStyleValue | typeof MIXED>>

function mountPanel(
  props: {
    keys?: readonly CanvasStyleKey[]
    values?: Values
    collapsed?: boolean
    open?: boolean
    layers?: boolean
    options?: StyleOptions
    edgeOnly?: boolean
  } = {}
): ReturnType<typeof mount> {
  return mount(CanvasPropertiesPanel, {
    props: {
      keys: props.keys ?? CANVAS_STYLE_KEYS,
      values: props.values ?? {},
      collapsed: props.collapsed ?? false,
      open: props.open ?? false,
      layers: props.layers ?? false,
      ...(props.options !== undefined ? { options: props.options } : {}),
      ...(props.edgeOnly !== undefined ? { edgeOnly: props.edgeOnly } : {})
    },
    global: { plugins: [i18n] }
  })
}

const option = (w: ReturnType<typeof mount>, key: string, value: string | number) =>
  w.get(`[data-testid="canvas-prop-${key}-${value}"]`)

/**
 * The keys that show their options in the panel, in panel order: an arrow's line comes first.
 * The two heads are a button each, in one group.
 */
const OPTION_KEYS: CanvasStyleKey[] = [
  'line',
  ...CANVAS_STYLE_KEYS.filter((k) => k !== 'line' && k !== 'startHead' && k !== 'endHead')
]

describe('CanvasPropertiesPanel', () => {
  it('renders one radiogroup per key, the line first, under a chrome root', () => {
    const w = mountPanel()
    const root = w.get('[data-testid="canvas-properties"]')
    expect(root.attributes('data-canvas-chrome')).toBeDefined()
    const groups = w.findAll('[role="radiogroup"]')
    expect(groups).toHaveLength(9)
    expect(groups.map((g) => g.attributes('data-testid'))).toEqual(
      OPTION_KEYS.map((k) => `canvas-prop-group-${k}`)
    )
    expect(groups.map((g) => g.attributes('aria-label'))).toEqual([
      'Line',
      'Color',
      'Stroke',
      'Stroke width',
      'Corners',
      'Text size',
      'Align',
      'Opacity',
      'Motion'
    ])
  })

  it('renders an option for every allowed value of every key', () => {
    const w = mountPanel()
    for (const key of OPTION_KEYS) {
      for (const value of CANVAS_STYLE_VALUES[key]) {
        expect(w.find(`[data-testid="canvas-prop-${key}-${value}"]`).exists()).toBe(true)
      }
    }
  })

  it('renders only the groups it is given', () => {
    const w = mountPanel({ keys: ['opacity'] })
    const groups = w.findAll('[role="radiogroup"]')
    expect(groups).toHaveLength(1)
    expect(groups[0].attributes('data-testid')).toBe('canvas-prop-group-opacity')
    expect(w.find('[data-testid="canvas-prop-tone-green"]').exists()).toBe(false)
  })

  it('checks exactly the option equal to the key value', () => {
    const w = mountPanel({ values: { tone: 'amber', opacity: 50 } })
    const checked = w
      .findAll('[role="radio"][aria-checked="true"]')
      .map((o) => o.attributes('data-testid'))
    expect(checked).toEqual(['canvas-prop-tone-amber', 'canvas-prop-opacity-50'])
  })

  it('checks nothing in a group whose value is mixed', () => {
    const w = mountPanel({ values: { tone: MIXED, stroke: 'dashed' } })
    const tone = w.get('[data-testid="canvas-prop-group-tone"]')
    expect(tone.findAll('[aria-checked="true"]')).toHaveLength(0)
    expect(option(w, 'stroke', 'dashed').attributes('aria-checked')).toBe('true')
  })

  it('emits change with the clicked value', async () => {
    const w = mountPanel({ values: { tone: 'default' } })
    await option(w, 'tone', 'green').trigger('click')
    expect(w.emitted('change')).toEqual([[{ tone: 'green' }]])
  })

  it('emits the opacity as a number', async () => {
    const w = mountPanel()
    await option(w, 'opacity', 50).trigger('click')
    expect(w.emitted('change')).toEqual([[{ opacity: 50 }]])
  })

  it('emits nothing when the already-checked option is clicked', async () => {
    const w = mountPanel({ values: { tone: 'green' } })
    await option(w, 'tone', 'green').trigger('click')
    expect(w.emitted('change')).toBeUndefined()
  })

  it('emits when an option of a mixed group is clicked', async () => {
    const w = mountPanel({ values: { tone: MIXED } })
    await option(w, 'tone', 'default').trigger('click')
    expect(w.emitted('change')).toEqual([[{ tone: 'default' }]])
  })

  it('collapsed and closed renders only the toggle', async () => {
    const w = mountPanel({ collapsed: true, open: false })
    const toggle = w.get('[data-testid="canvas-properties-toggle"]')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(toggle.attributes('title')).toBe('Show properties')
    expect(w.findAll('[role="radiogroup"]')).toHaveLength(0)
    await toggle.trigger('click')
    expect(w.emitted('toggle')).toHaveLength(1)
  })

  it('collapsed and open renders the toggle and the groups', () => {
    const w = mountPanel({ collapsed: true, open: true })
    expect(w.get('[data-testid="canvas-properties-toggle"]').attributes('aria-expanded')).toBe(
      'true'
    )
    expect(w.findAll('[role="radiogroup"]')).toHaveLength(9)
  })

  it('expanded renders no toggle', () => {
    const w = mountPanel({ collapsed: false })
    expect(w.find('[data-testid="canvas-properties-toggle"]').exists()).toBe(false)
  })

  it('keeps mousedown and pointerdown away from the canvas', async () => {
    const seen: string[] = []
    const parent = document.createElement('div')
    parent.addEventListener('mousedown', () => seen.push('mousedown'))
    parent.addEventListener('pointerdown', () => seen.push('pointerdown'))
    document.body.appendChild(parent)
    const w = mount(CanvasPropertiesPanel, {
      props: { keys: CANVAS_STYLE_KEYS, values: {}, collapsed: true, open: true, layers: false },
      global: { plugins: [i18n] },
      attachTo: parent
    })
    await option(w, 'tone', 'green').trigger('mousedown')
    await option(w, 'tone', 'green').trigger('pointerdown')
    await w.get('[data-testid="canvas-properties-toggle"]').trigger('mousedown')
    await w.get('[data-testid="canvas-properties"]').trigger('mousedown')
    expect(seen).toEqual([])
    w.unmount()
    parent.remove()
  })

  it('draws a tone swatch with the tone utilities and no inline colour', () => {
    const w = mountPanel()
    const swatch = option(w, 'tone', 'green').get('[data-testid="canvas-prop-swatch"]')
    expect(swatch.classes()).toEqual(expect.arrayContaining(['bg-green-soft', 'border-green']))
    expect(swatch.attributes('style') ?? '').not.toMatch(/color|background|border/i)
    const muted = option(w, 'tone', 'muted').get('[data-testid="canvas-prop-swatch"]')
    expect(muted.classes()).toEqual(expect.arrayContaining(['bg-bg', 'border-border']))
  })

  it('gives every option a localized title and aria-label', () => {
    const w = mountPanel()
    const radios = w.findAll('[role="radio"]')
    expect(radios).toHaveLength(OPTION_KEYS.reduce((n, k) => n + CANVAS_STYLE_VALUES[k].length, 0))
    for (const r of radios) {
      const label = r.attributes('aria-label')
      expect(label).toBeTruthy()
      expect(label).not.toMatch(/^diagramPane\./)
      expect(r.attributes('title')).toBe(label)
    }
    expect(option(w, 'tone', 'amber').attributes('aria-label')).toBe('Amber')
    expect(option(w, 'stroke', 'dotted').attributes('aria-label')).toBe('Dotted')
    expect(option(w, 'fontSize', 'xl').attributes('aria-label')).toBe('Extra large')
    expect(option(w, 'align', 'center').attributes('aria-label')).toBe('Center')
    expect(option(w, 'opacity', 50).attributes('aria-label')).toBe('50%')
  })

  it('marks active and idle options with the toolbar classes', () => {
    const w = mountPanel({ values: { tone: 'red' } })
    expect(option(w, 'tone', 'red').classes()).toEqual(
      expect.arrayContaining(['bg-accent-soft', 'text-accent'])
    )
    expect(option(w, 'tone', 'green').classes()).toEqual(
      expect.arrayContaining(['text-text-3', 'hover:bg-surface-2', 'hover:text-text'])
    )
  })
})

describe('CanvasPropertiesPanel — Layers (T536 U4)', () => {
  const layerButtons = (w: ReturnType<typeof mount>) =>
    w.get('[data-testid="canvas-layers"]').findAll('button')

  it('layers with no style keys renders only the Layers group, four buttons in move order', () => {
    const w = mountPanel({ keys: [], layers: true })
    expect(w.findAll('[role="radiogroup"]')).toHaveLength(0)
    const group = w.get('[data-testid="canvas-layers"]')
    expect(group.attributes('role')).toBe('group')
    expect(group.attributes('aria-label')).toBe('Layers')
    expect(layerButtons(w).map((b) => b.attributes('data-testid'))).toEqual(
      LAYER_MOVES.map((m) => `canvas-layer-${m}`)
    )
  })

  it('shows the Layers group after the style groups', () => {
    const w = mountPanel({ keys: ['tone'], layers: true })
    const tested = w
      .findAll('[data-testid="canvas-prop-group-tone"], [data-testid="canvas-layers"]')
      .map((g) => g.attributes('data-testid'))
    expect(tested).toEqual(['canvas-prop-group-tone', 'canvas-layers'])
  })

  it('emits layer with the clicked move', async () => {
    const w = mountPanel({ keys: [], layers: true })
    await w.get('[data-testid="canvas-layer-front"]').trigger('click')
    await w.get('[data-testid="canvas-layer-backward"]').trigger('click')
    expect(w.emitted('layer')).toEqual([['front'], ['backward']])
    expect(w.emitted('change')).toBeUndefined()
  })

  it('layers false renders no Layers group', () => {
    const w = mountPanel({ layers: false })
    expect(w.find('[data-testid="canvas-layers"]').exists()).toBe(false)
    expect(w.find('[data-testid^="canvas-layer-"]').exists()).toBe(false)
  })

  it('the buttons are actions: no radio role and no aria-checked', () => {
    const w = mountPanel({ keys: [], layers: true })
    for (const b of layerButtons(w)) {
      expect(b.attributes('role')).toBeUndefined()
      expect(b.attributes('aria-checked')).toBeUndefined()
      expect(b.attributes('type')).toBe('button')
      expect(b.classes()).toEqual(
        expect.arrayContaining(['text-text-3', 'hover:bg-surface-2', 'hover:text-text'])
      )
    }
  })

  it('gives every Layers button a localized title and aria-label', () => {
    const w = mountPanel({ keys: [], layers: true })
    const labels = layerButtons(w).map((b) => {
      expect(b.attributes('title')).toBe(b.attributes('aria-label'))
      return b.attributes('aria-label')
    })
    expect(labels).toEqual(['Send to back', 'Send backward', 'Bring forward', 'Bring to front'])
  })

  it('each Layers button stops its own press, before the panel root could', async () => {
    // The listeners sit on the Layers group, INSIDE the panel root: the root's own
    // `.stop` cannot shield them, so only each button's modifier keeps them silent.
    const w = mountPanel({ keys: [], layers: true })
    const group = w.get('[data-testid="canvas-layers"]').element
    const seen: string[] = []
    group.addEventListener('mousedown', () => seen.push('mousedown'))
    group.addEventListener('pointerdown', () => seen.push('pointerdown'))
    for (const move of LAYER_MOVES) {
      await w.get(`[data-testid="canvas-layer-${move}"]`).trigger('mousedown')
      await w.get(`[data-testid="canvas-layer-${move}"]`).trigger('pointerdown')
    }
    expect(seen).toEqual([])
    // The probe can hear: a press on the group itself reaches it.
    await w.get('[data-testid="canvas-layers"]').trigger('mousedown')
    expect(seen).toEqual(['mousedown'])
  })

  it('collapsed and open with only Layers renders the toggle and the Layers group (narrow pane)', () => {
    const w = mountPanel({ keys: [], layers: true, collapsed: true, open: true })
    expect(w.get('[data-testid="canvas-properties-toggle"]').attributes('aria-expanded')).toBe(
      'true'
    )
    expect(w.findAll('[role="radiogroup"]')).toHaveLength(0)
    expect(w.get('[data-testid="canvas-layers"]').findAll('button')).toHaveLength(4)
  })

  it('collapsed and closed hides the Layers group with the rest', () => {
    const w = mountPanel({ keys: [], layers: true, collapsed: true, open: false })
    expect(w.find('[data-testid="canvas-properties-toggle"]').exists()).toBe(true)
    expect(w.find('[data-testid="canvas-layers"]').exists()).toBe(false)
  })

  describe('per-key options and arrow glyphs (T536 U5)', () => {
    const ARROW_TONES = ['default', 'green', 'amber', 'red', 'blue', 'purple', 'muted'] as const

    it('renders only the offered tone values and no accent', () => {
      const w = mountPanel({ keys: ['tone'], options: { tone: ARROW_TONES } })
      const tones = w.findAll('[data-testid^="canvas-prop-tone-"]')
      expect(tones.map((t) => t.attributes('data-testid'))).toEqual(
        ARROW_TONES.map((v) => `canvas-prop-tone-${v}`)
      )
      expect(w.find('[data-testid="canvas-prop-tone-accent"]').exists()).toBe(false)
    })

    it('without options renders the six U3 tones', () => {
      const w = mountPanel({ keys: ['tone'] })
      expect(w.findAll('[data-testid^="canvas-prop-tone-"]')).toHaveLength(
        CANVAS_STYLE_VALUES.tone.length
      )
      expect(w.find('[data-testid="canvas-prop-tone-accent"]').exists()).toBe(true)
    })

    it('a key absent from options falls back to its full value list', () => {
      const w = mountPanel({ keys: ['tone', 'stroke'], options: { tone: ARROW_TONES } })
      for (const value of CANVAS_STYLE_VALUES.stroke) {
        expect(w.find(`[data-testid="canvas-prop-stroke-${value}"]`).exists()).toBe(true)
      }
    })

    it('edgeOnly draws each tone as a line glyph in the tone text class, not a swatch', () => {
      const w = mountPanel({
        keys: ['tone'],
        options: { tone: [...ARROW_TONES] },
        edgeOnly: true
      })
      const expected = {
        default: 'text-accent',
        green: 'text-green',
        amber: 'text-warning',
        red: 'text-red',
        blue: 'text-blue',
        purple: 'text-purple',
        muted: 'text-text-3'
      } as const
      expect(w.find('[data-testid="canvas-prop-swatch"]').exists()).toBe(false)
      for (const v of ARROW_TONES) {
        const glyph = option(w, 'tone', v).get('[data-testid="canvas-prop-glyph"]')
        expect(glyph.attributes('width')).toBe('16')
        expect(glyph.classes()).toContain(expected[v])
      }
    })

    it('edgeOnly: default is the accent line and differs from muted', () => {
      const w = mountPanel({ keys: ['tone'], options: { tone: [...ARROW_TONES] }, edgeOnly: true })
      const cls = (v: string): string[] =>
        option(w, 'tone', v).get('[data-testid="canvas-prop-glyph"]').classes()
      expect(cls('default')).toContain('text-accent')
      expect(cls('muted')).toContain('text-text-3')
      expect(cls('default')).not.toContain('text-text-3')
      expect(cls('muted')).not.toContain('text-accent')
    })

    it('edgeOnly maps the accent tone to text-accent', () => {
      const w = mountPanel({ keys: ['tone'], edgeOnly: true })
      expect(
        option(w, 'tone', 'accent').get('[data-testid="canvas-prop-glyph"]').classes()
      ).toContain('text-accent')
    })

    it('without edgeOnly tones keep the fill swatch', () => {
      const w = mountPanel({ keys: ['tone'], edgeOnly: false })
      expect(w.findAll('[data-testid="canvas-prop-swatch"]')).toHaveLength(
        CANVAS_STYLE_VALUES.tone.length
      )
      expect(option(w, 'tone', 'green').find('[data-testid="canvas-prop-glyph"]').exists()).toBe(
        false
      )
    })

    it('layers: false with tone and stroke renders no Layers group', () => {
      const w = mountPanel({ keys: ['tone', 'stroke'], layers: false, edgeOnly: true })
      expect(w.find('[data-testid="canvas-layers"]').exists()).toBe(false)
      expect(w.findAll('[role="radiogroup"]')).toHaveLength(2)
    })

    it('no option carries an inline colour style', () => {
      const w = mountPanel({
        keys: ['tone', 'stroke'],
        options: { tone: ARROW_TONES },
        edgeOnly: true
      })
      for (const el of w.findAll(
        '[data-testid^="canvas-prop-"] , [data-testid^="canvas-prop-"] *'
      )) {
        expect(el.attributes('style')).toBeUndefined()
      }
    })
  })
})

describe('CanvasPropertiesPanel: the Heads group', () => {
  const open = async (
    values: Record<string, unknown> = { startHead: 'none', endHead: 'arrow' }
  ) => {
    const w = mount(CanvasPropertiesPanel, {
      props: {
        keys: CANVAS_STYLE_KEYS,
        values,
        collapsed: false,
        open: false,
        layers: false,
        edgeOnly: true
      },
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    await w.get('[data-testid="canvas-head-end"]').trigger('click')
    await flushPromises()
    return w
  }
  const popover = (): HTMLElement | null =>
    document.querySelector('[data-testid="canvas-panel-popover"]')
  const option = (head: string): HTMLButtonElement =>
    document.querySelector(`[data-testid="canvas-head-option-${head}"]`)!

  it('is one group, after the line, with a button per end', async () => {
    const w = await open()
    const second = w.findAll('[data-testid^="canvas-prop-group-"]')[1]
    expect(second.attributes('data-testid')).toBe('canvas-prop-group-heads')
    expect(second.findAll('button').map((b) => b.attributes('aria-label'))).toEqual([
      'Start of the arrow',
      'End of the arrow'
    ])
    w.unmount()
  })

  it('reports the pick as a change of that end, and nothing for the head there is', async () => {
    const w = await open()
    option('arrow').click()
    await flushPromises()
    expect(w.emitted('change')).toBeUndefined()
    expect(popover()).toBeNull()
    await w.get('[data-testid="canvas-head-end"]').trigger('click')
    option('bar').click()
    expect(w.emitted('change')).toEqual([[{ endHead: 'bar' }]])
    w.unmount()
  })

  it('takes its listeners off the window when it closes and when the panel goes', async () => {
    const live = new Map<string, Set<unknown>>()
    const add = window.addEventListener.bind(window)
    const remove = window.removeEventListener.bind(window)
    const seen = vi.spyOn(window, 'addEventListener').mockImplementation((type, fn, opts) => {
      if (!live.has(type)) live.set(type, new Set())
      live.get(type)!.add(fn)
      add(type, fn as EventListener, opts)
    })
    const gone = vi.spyOn(window, 'removeEventListener').mockImplementation((type, fn, opts) => {
      live.get(type)?.delete(fn)
      remove(type, fn as EventListener, opts)
    })
    const count = (): number =>
      ['pointerdown', 'keydown', 'resize'].reduce((n, t) => n + (live.get(t)?.size ?? 0), 0)

    const w = await open()
    expect(count()).toBe(3)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(popover()).toBeNull()
    expect(count()).toBe(0)

    await w.get('[data-testid="canvas-head-start"]').trigger('click')
    await flushPromises()
    expect(count()).toBe(3)
    w.unmount()
    expect(popover()).toBeNull()
    expect(count()).toBe(0)
    seen.mockRestore()
    gone.mockRestore()
  })
})

describe('CanvasPanelPopover: taken down while it holds the keyboard', () => {
  const open = async () => {
    const pane = document.createElement('div')
    pane.setAttribute('data-canvas-viewport', '')
    pane.tabIndex = 0
    const anchor = document.createElement('button')
    pane.append(anchor)
    document.body.append(pane)
    const w = mount(CanvasPanelPopover, {
      props: { anchor },
      slots: { default: '<button data-testid="inside">inside</button>' }
    })
    await flushPromises()
    document.querySelector<HTMLElement>('[data-testid="inside"]')!.focus()
    return { w, pane, anchor }
  }

  it('gives it back to its button', async () => {
    const { w, pane, anchor } = await open()
    w.unmount()
    await flushPromises()
    expect(document.activeElement).toBe(anchor)
    pane.remove()
  })

  it('gives it to the pane when the button is gone', async () => {
    const { w, pane, anchor } = await open()
    anchor.remove()
    w.unmount()
    await flushPromises()
    expect(document.activeElement).toBe(pane)
    pane.remove()
  })

  it('leaves it alone after a press elsewhere', async () => {
    const { w, pane, anchor } = await open()
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    w.unmount()
    await flushPromises()
    expect(document.activeElement).not.toBe(anchor)
    expect(document.activeElement).not.toBe(pane)
    pane.remove()
  })
})
