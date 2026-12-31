// @vitest-environment jsdom
/**
 * A board over the limit is not drawn until the operator asks (design.md §6 "A board too big to draw at once"),
 * and a file rewritten many times a second leaves the window a rest between two drawings.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { CanvasDocument, CanvasNode } from '../src/main/canvas-core'
import { installJsdomSvgShim } from './helpers/jsdom-svg'
import {
  CANVAS_PANE,
  mountPane,
  nodeEl,
  settle,
  unmountPanes,
  waitFor
} from './helpers/canvas-pane-harness'

const counts = vi.hoisted(() => ({ labels: [] as string[], takes: 0 }))
/** The count is `tests/canvas-work.test.ts`'s; here a board says whether it is over the limit. */
vi.mock('../src/renderer/src/lib/canvas-work', () => ({
  CANVAS_WORK_LIMIT: 1,
  imagesTooBig: (images: Record<string, string>) => Object.values(images).includes('heavy'),
  canvasWork: (doc: CanvasDocument, use: string) => {
    counts.labels.push(doc.nodes[0]?.label ?? '')
    const until = performance.now() + counts.takes
    while (performance.now() < until);
    return doc.meta.title === 'big' || doc.meta.title === `big for a ${use}` ? 2 : 0
  }
}))
/** `drawn` is held back when `hold` is set: X6's word that every cell is on screen. */
const renders = vi.hoisted(() => ({
  labels: [] as string[],
  takes: 0,
  fits: 0,
  hold: false,
  drawn: undefined as (() => void) | undefined
}))
vi.mock('../src/renderer/src/components/canvas/canvas-graph', async (original) => {
  const real = await original<typeof import('../src/renderer/src/components/canvas/canvas-graph')>()
  return {
    ...real,
    fitCanvas: () => {
      renders.fits++
    },
    renderCanvasDocument: (...args: Parameters<typeof real.renderCanvasDocument>) => {
      const [graph] = args
      const once = graph.once.bind(graph)
      graph.once = ((name: string, done: () => void) => {
        if (!renders.hold || name !== 'render:done') return once(name, done)
        renders.drawn = done
        return graph
      }) as typeof graph.once
      renders.labels.push(args[1].nodes[0]?.label ?? '')
      const until = performance.now() + renders.takes
      while (performance.now() < until);
      return real.renderCanvasDocument(...args)
    }
  }
})
const routings = vi.hoisted(() => ({ sizes: [] as number[] }))
vi.mock('../src/renderer/src/components/canvas/canvas-route', async (original) => {
  const real = await original<typeof import('../src/renderer/src/components/canvas/canvas-route')>()
  return {
    ...real,
    routeArrows: (input: Parameters<typeof real.routeArrows>[0]) => {
      routings.sizes.push(input.arrows.length)
      return real.routeArrows(input)
    }
  }
})
import { drawBoardPicture } from '../src/renderer/src/lib/canvas-picture'
import { useThemeStore } from '../src/renderer/src/stores/theme'

installJsdomSvgShim()
// jsdom lacks it, and X6 calls it on a node's `mouseup`.
Object.assign(document, { elementFromPoint: () => null })

const node = (id: string, label: string): CanvasNode => ({
  id,
  shape: 'box',
  x: 40,
  y: 40,
  width: 120,
  height: 60,
  label,
  origin: 'agent'
})
const board = (label: string, title = 'small'): CanvasDocument => ({
  capycanvas: 1,
  meta: { title },
  nodes: [node('a', label), { ...node('b', 'B'), x: 300 }],
  edges: [{ id: 'e', source: 'a', target: 'b', origin: 'agent' }]
})

let onDisk: CanvasDocument
let changed: (p: { path: string }) => void
const read = vi.fn(async () => ({
  ok: true,
  doc: structuredClone(onDisk),
  path: CANVAS_PANE.filePath
}))
const images = vi.fn(async (): Promise<object> => ({ ok: false }))

beforeEach(() => {
  setActivePinia(createPinia())
  renders.labels = []
  renders.takes = 0
  renders.fits = 0
  renders.hold = false
  counts.labels = []
  counts.takes = 0
  read.mockClear()
  images.mockClear()
  ;(window as unknown as { api: unknown }).api = {
    canvasRead: read,
    canvasWrite: vi.fn(async () => ({ ok: true })),
    canvasWatchStart: vi.fn(async () => undefined),
    canvasWatchStop: vi.fn(async () => undefined),
    onCanvasChanged: (cb: typeof changed) => ((changed = cb), () => undefined),
    markdownRead: images
  }
})
afterEach(unmountPanes)

const rewrite = (doc: CanvasDocument): void => {
  onDisk = doc
  changed({ path: CANVAS_PANE.filePath })
}
const notice = (w: VueWrapper) => w.find('[data-testid="diagram-too-big"]')
const staleBanner = (w: VueWrapper): boolean =>
  w.find('[data-testid="diagram-stale-banner"]').exists()
const dirtyDot = (w: VueWrapper): boolean => w.find('[data-testid="diagram-dirty-dot"]').exists()
/** Long enough for every rest that was started to be over. */
const rested = (ms = 60): Promise<void> => new Promise((r) => setTimeout(r, ms))
/** An unsaved edit of the operator: the box is picked and deleted. */
async function edit(w: VueWrapper, id = 'b'): Promise<void> {
  const el = nodeEl(w, id)
  const at = { clientX: id === 'b' ? 310 : 50, clientY: 50 }
  for (const type of ['mousedown', 'mouseup', 'click'])
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, ...at }))
  await settle()
  ;(w.element.querySelector('[tabindex="0"]') as HTMLElement).focus()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }))
  await waitFor('the edit', () => dirtyDot(w))
}

describe('a board over the limit', () => {
  it('shows both counts and a button, and measures, routes and draws nothing', async () => {
    onDisk = board('A', 'big')
    onDisk.nodes.push({ ...node('i', ''), shape: 'image', props: { src: 'assets/a.png' } })
    const w = mountPane()
    await waitFor('the notice', () => notice(w).exists())
    expect(notice(w).text()).toContain('shapes: 3, arrows: 1')
    expect(w.find('[data-testid="diagram-zoom"]').exists()).toBe(false)
    useThemeStore().set('light')
    await settle()
    expect(renders.labels).toEqual([])
    expect(images, 'not even its images are read').not.toHaveBeenCalled()
  })

  it('is drawn once the operator asks, and stays drawn when the file changes', async () => {
    onDisk = board('A', 'big')
    const w = mountPane()
    await waitFor('the notice', () => notice(w).exists())
    await notice(w).find('button').trigger('click')
    await waitFor('the board', () => nodeEl(w, 'a') !== null)
    expect(notice(w).exists()).toBe(false)
    await rested()
    rewrite(board('A2', 'big'))
    await waitFor('the new version', () => renders.labels.at(-1) === 'A2')
    expect(notice(w).exists()).toBe(false)
  })

  it('stays drawn when the operator comes back to the folder, not in another pane', async () => {
    onDisk = board('A', 'big')
    const w = mountPane({ id: 'h-asked' })
    await waitFor('the notice', () => notice(w).exists())
    await notice(w).find('button').trigger('click')
    await waitFor('the board', () => nodeEl(w, 'a') !== null)
    w.unmount()
    const back = mountPane({ id: 'h-asked' })
    await waitFor('the board again', () => nodeEl(back, 'a') !== null)
    const other = mountPane({ id: 'h-other' })
    await waitFor('the notice of the other', () => notice(other).exists())
  })

  it('takes the place of a clean board that is rewritten past the limit, and gives it back', async () => {
    onDisk = board('A')
    const w = mountPane({ id: 'h-1' })
    await waitFor('the board', () => nodeEl(w, 'a') !== null)
    await rested()
    rewrite(board('A2', 'big'))
    await waitFor('the notice', () => notice(w).exists())
    expect(nodeEl(w, 'a')).toBeNull()
    expect(dirtyDot(w)).toBe(false)
    await rested()
    rewrite(board('A3'))
    await waitFor('the board', () => nodeEl(w, 'a') !== null)
    expect(notice(w).exists()).toBe(false)
  })

  it('never takes the place of unsaved edits: the banner does', async () => {
    onDisk = board('A')
    const w = mountPane({ id: 'h-2' })
    await waitFor('the board', () => nodeEl(w, 'b') !== null)
    await edit(w)
    rewrite(board('A2', 'big'))
    await waitFor('the banner', () => w.find('[data-testid="diagram-stale-banner"]').exists())
    expect(notice(w).exists()).toBe(false)
    expect(nodeEl(w, 'a')).not.toBeNull()
    expect(dirtyDot(w)).toBe(true)
  })
})

it('is judged for a picture on its own: drawn in the pane, and no picture', async () => {
  onDisk = board('A', 'big for a picture')
  const w = mountPane({ id: 'h-11' })
  await waitFor('the board', () => nodeEl(w, 'a') !== null)
  const picture = await drawBoardPicture({ doc: onDisk, dir: '/wt' })
  expect(picture).toMatchObject({ ok: false, code: 'BOARD_TOO_BIG' })
})

it('waits too when one of its images is too much to draw, and gets no picture', async () => {
  onDisk = board('A')
  onDisk.nodes.push({ ...node('i', ''), shape: 'image', props: { src: 'assets/a.svg' } })
  images.mockResolvedValue({ ok: true, kind: 'image', content: 'heavy' })
  try {
    const w = mountPane({ id: 'h-12' })
    await waitFor('the notice', () => notice(w).exists())
    expect(await drawBoardPicture({ doc: onDisk, dir: '/wt' })).toMatchObject({
      code: 'BOARD_TOO_BIG'
    })
    expect(renders.labels).toEqual([])
    await notice(w).find('button').trigger('click')
    await waitFor('the board', () => nodeEl(w, 'a') !== null)
  } finally {
    images.mockResolvedValue({ ok: false })
  }
})

it('gets no picture: the answer is a code, and nothing is drawn for it', async () => {
  const picture = await drawBoardPicture({ doc: board('A', 'big'), dir: '/wt' })
  expect(picture).toMatchObject({ ok: false, code: 'BOARD_TOO_BIG' })
  expect(renders.labels).toEqual([])
})

/** Holds back the next read of a file, which then finds `doc`. */
function slowRead(doc: CanvasDocument): { started: () => boolean; answer: () => void } {
  let answer: (() => void) | undefined
  read.mockImplementationOnce(async () => {
    await new Promise<void>((r) => (answer = r))
    return { ok: true, doc, path: CANVAS_PANE.filePath }
  })
  return { started: () => answer !== undefined, answer: () => answer!() }
}

describe('two loads at once', () => {
  it('the older one, which ends last, does not take the place of the newer', async () => {
    onDisk = board('new')
    const older = slowRead(board('old'))
    const w = mountPane({ id: 'h-13' })
    await waitFor('the first read', older.started)
    await w.setProps({ pane: { ...CANVAS_PANE, id: 'h-13', filePath: '/wt/b.harnucanvas.json' } })
    await waitFor('the newer board', () => nodeEl(w, 'a') !== null)
    older.answer()
    await rested()
    expect(renders.labels).toEqual(['new'])
  })

  it('a Reload during the first load still fits the board to the view', async () => {
    const sizes = (['clientWidth', 'clientHeight'] as const).map((side) =>
      vi.spyOn(HTMLElement.prototype, side, 'get').mockReturnValue(800)
    )
    try {
      onDisk = board('A')
      const first = slowRead(board('A'))
      const w = mountPane({ id: 'h-14' })
      await waitFor('the first read', first.started)
      await w.find('[aria-label="Reload canvas"]').trigger('click')
      await waitFor('the board', () => nodeEl(w, 'a') !== null)
      first.answer()
      await rested()
      expect(renders.fits).toBe(1)
    } finally {
      for (const size of sizes) size.mockRestore()
    }
  })
})

describe('a file rewritten again and again', () => {
  it('waits for X6 to have drawn every cell before it follows the file', async () => {
    onDisk = board('A')
    renders.hold = true
    const w = mountPane({ id: 'h-15' })
    await waitFor('the board', () => nodeEl(w, 'a') !== null && renders.drawn !== undefined)
    rewrite(board('A2'))
    await rested(300)
    expect(renders.labels).toEqual(['A'])
    renders.hold = false
    renders.drawn!()
    await waitFor('the new version', () => renders.labels.at(-1) === 'A2')
  })

  it('is drawn with a rest as long as the drawing, and ends on the last version', async () => {
    onDisk = board('0')
    const w = mountPane({ id: 'h-3' })
    await waitFor('the board', () => nodeEl(w, 'a') !== null)
    await rested()
    renders.labels = []
    renders.takes = 60
    for (let i = 1; i <= 15; i++) {
      rewrite(board(String(i)))
      await rested(10)
    }
    await waitFor('the last version', () => renders.labels.at(-1) === '15')
    // Fifteen versions; without a rest every one of them would be drawn.
    expect(renders.labels.length).toBeLessThan(8)
    await rested(400)
    expect(renders.labels.at(-1)).toBe('15')
  })

  it('rests after the count too, on a board that is not drawn', async () => {
    onDisk = board('0', 'big')
    const w = mountPane({ id: 'h-8' })
    await waitFor('the notice', () => notice(w).exists())
    await rested()
    counts.labels = []
    counts.takes = 60
    for (let i = 1; i <= 15; i++) {
      rewrite(board(String(i), 'big'))
      await rested(10)
    }
    await waitFor('the last version', () => counts.labels.at(-1) === '15')
    expect(counts.labels.length).toBeLessThan(8)
  })

  it('follows a file that comes back at once: a failed read leaves nothing to rest from', async () => {
    onDisk = board('A')
    const w = mountPane({ id: 'h-9' })
    await waitFor('the board', () => nodeEl(w, 'a') !== null)
    await rested()
    read.mockResolvedValueOnce({ ok: false, code: 'not-found' } as never)
    changed({ path: CANVAS_PANE.filePath })
    await waitFor(
      'the error',
      () => w.text().includes("can't be found") || w.text().includes('not found')
    )
    await rested()
    rewrite(board('back'))
    await rested(300)
    expect(renders.labels.at(-1)).toBe('back')
  })

  it('keeps an edit made while the new version was being read', async () => {
    onDisk = board('A')
    const w = mountPane({ id: 'h-4' })
    await waitFor('the board', () => nodeEl(w, 'b') !== null)
    await rested()
    let answer: (() => void) | undefined
    read.mockImplementationOnce(async () => {
      await new Promise<void>((r) => (answer = r))
      return { ok: true, doc: board('A2'), path: CANVAS_PANE.filePath }
    })
    rewrite(board('A2'))
    await waitFor('the read', () => answer !== undefined)
    await edit(w)
    expect(staleBanner(w), 'before the read is over').toBe(true)
    answer!()
    await rested()
    expect(staleBanner(w)).toBe(true)
    expect(dirtyDot(w)).toBe(true)
    expect(renders.labels).toEqual(['A'])
  })

  it('says so at once when the operator edits a board whose newer version waits for the rest', async () => {
    onDisk = board('A')
    renders.takes = 300
    const w = mountPane({ id: 'h-6' })
    await waitFor('the board', () => nodeEl(w, 'b') !== null)
    const reads = read.mock.calls.length
    rewrite(board('A2'))
    await edit(w)
    expect(read.mock.calls.length, 'still resting').toBe(reads)
    expect(staleBanner(w)).toBe(true)
    // Saved over it, with the warning in sight: that is the file now, and there is nothing to warn of.
    await w.find('[data-testid="diagram-save"]').trigger('click')
    await waitFor('the save', () => !dirtyDot(w))
    expect(staleBanner(w)).toBe(false)
    await edit(w, 'a')
    expect(staleBanner(w), 'at the next edit').toBe(false)
  })

  it('routes a rewritten board once', async () => {
    onDisk = board('A')
    const w = mountPane({ id: 'h-7' })
    await waitFor('the board', () => nodeEl(w, 'a') !== null)
    await rested()
    routings.sizes = []
    rewrite(board('A2'))
    await waitFor('the new version', () => renders.labels.at(-1) === 'A2')
    await rested()
    expect(routings.sizes.filter((arrows) => arrows > 0)).toEqual([1])
  })

  it('keeps the zoom buttons and the toolbar in place while a newer version is read', async () => {
    onDisk = board('A')
    const w = mountPane({ id: 'h-10' })
    await waitFor('the board', () => nodeEl(w, 'a') !== null)
    await rested()
    let answer: (() => void) | undefined
    read.mockImplementationOnce(async () => {
      await new Promise<void>((r) => (answer = r))
      return { ok: true, doc: board('A2'), path: CANVAS_PANE.filePath }
    })
    rewrite(board('A2'))
    await waitFor('the read', () => answer !== undefined)
    await settle()
    expect(w.find('[data-testid="diagram-zoom"]').exists()).toBe(true)
    expect(w.find('[data-testid="canvas-toolbar"]').exists()).toBe(true)
    answer!()
    await waitFor('the new version', () => renders.labels.at(-1) === 'A2')
  })

  it('hears a write that lands while an earlier one is being read', async () => {
    onDisk = board('A')
    const w = mountPane({ id: 'h-5' })
    await waitFor('the board', () => nodeEl(w, 'a') !== null)
    await rested()
    let answer: (() => void) | undefined
    read.mockImplementationOnce(async () => {
      await new Promise<void>((r) => (answer = r))
      return { ok: true, doc: board('old'), path: CANVAS_PANE.filePath }
    })
    rewrite(board('old'))
    await waitFor('the read', () => answer !== undefined)
    rewrite(board('new'))
    answer!()
    await waitFor('the last version', () => renders.labels.at(-1) === 'new')
    await rested()
    expect(renders.labels.at(-1)).toBe('new')
  })
})
