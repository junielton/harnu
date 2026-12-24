// @vitest-environment jsdom
/**
 * T624 S-3 — the "graph" tab of the Memory pane: a read-only picture of the pages that link to each
 * other, drawn by the real X6 graph over a jsdom SVG shim.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { Graph } from '@antv/x6'
import MemoryPane from '../src/renderer/src/components/MemoryPane.vue'
import { useHelpersStore } from '@renderer/stores/helpers'
import { useThemeStore } from '@renderer/stores/theme'
import { useUiStore } from '@renderer/stores/ui'
import { i18n } from '@renderer/i18n'
import { installJsdomSvgShim } from './helpers/jsdom-svg'
import { down, move, up, waitFor } from './helpers/canvas-pane-harness'
import { resolveAnchor } from '@renderer/lib/tooltip'

const WT = '/home/user/example-web'
const IN_PROJECT = `${WT}/.harnu/memory`
const CENTRAL = '/home/user/vault/example-web--0a1b2c3d'

const TITLE = 'A long title about how the parser loses the last line of a file on close'

interface GraphData {
  memoryDir: string
  nodes: {
    id: string
    kind: string
    title: string
    degree: number
    scope: 'repo' | 'global'
    file: string
  }[]
  edges: { from: string; to: string }[]
  totalNodes: number
  truncated: boolean
  unresolved: number
}

const page = (id: string, kind: string, title: string): GraphData['nodes'][number] => ({
  id,
  kind,
  title,
  degree: 1,
  scope: 'repo',
  file: `${id}.md`
})

function sample(memoryDir = IN_PROJECT): GraphData {
  return {
    memoryDir,
    nodes: [
      page('decisions', 'decisions', 'Decisions'),
      page('pages/parser', 'gotcha', TITLE),
      page('roadmap/T1', 'card', 'Read the links')
    ],
    edges: [
      { from: 'pages/parser', to: 'roadmap/T1' },
      { from: 'roadmap/T1', to: 'decisions' }
    ],
    totalNodes: 3,
    truncated: false,
    unresolved: 0
  }
}

let graph: GraphData
let api: Record<string, ReturnType<typeof vi.fn>>
let wrapper: VueWrapper | null = null
let proposals = false

beforeEach(() => {
  installJsdomSvgShim()
  // X6 asks what is under the pointer on release; jsdom has no layout to answer with.
  document.elementFromPoint = () => null
  setActivePinia(createPinia())
  i18n.global.locale.value = 'en'
  graph = sample()
  proposals = false
  api = {
    memoryRead: vi.fn(async () => ({
      ok: true,
      data: {
        exists: true,
        memoryDir: graph.memoryDir,
        hot: '# Where we left off',
        hotPreview: '',
        decisions: null,
        timeline: []
      }
    })),
    memoryGraph: vi.fn(async () => ({ ok: true, data: graph })),
    markdownRead: vi.fn(async (path: string) => ({ ok: true, path, kind: 'text', content: '' })),
    memoryProposals: vi.fn(async () => ({ ok: true, data: { parked: [], applied: [] } })),
    onMemoryProposalsChanged: vi.fn(() => () => undefined),
    memoryConsolidationView: vi.fn(async () =>
      proposals
        ? { ok: true, data: { enabled: true, waiting: 0, pending: 0, lastReport: null } }
        : { ok: false }
    )
  }
  ;(window as unknown as { api: unknown }).api = api
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('style')
  vi.restoreAllMocks()
})

async function open(): Promise<VueWrapper> {
  wrapper = mount(MemoryPane, {
    props: { pane: { id: 'h1', type: 'memory', folder: WT }, worktreePath: WT } as never,
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  await flushPromises()
  return wrapper
}

const tabs = (w: VueWrapper): string[] => w.findAll('[role="tab"]').map((t) => t.text())

async function selectTab(w: VueWrapper, label: string): Promise<void> {
  await w
    .findAll('[role="tab"]')
    .find((t) => t.text() === label)!
    .trigger('click')
  await flushPromises()
}

const cell = (w: VueWrapper, id: string): Element | null =>
  w.element.querySelector(`[data-cell-id="${id}"]`)

/** The whole picture is up: the loading line goes once the last arrow is in. */
const drawn = (w: VueWrapper): boolean =>
  !w.find('[data-testid="memory-graph-loading"]').exists() &&
  w.element.querySelectorAll('.x6-edge').length === graph.edges.length

async function openGraph(): Promise<VueWrapper> {
  const w = await open()
  await selectTab(w, 'graph')
  await waitFor('the graph to be drawn', () => cell(w, 'roadmap/T1') !== null && drawn(w))
  return w
}

async function click(el: Element): Promise<void> {
  const target = el.querySelector('rect')!
  down(target, [20, 20])
  // Released over the node, as a real click is (it bubbles on to the document).
  target.dispatchEvent(
    new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: 20, clientY: 20 })
  )
  await flushPromises()
}

const markdownPanes = (): { filePath?: string; cwd: string }[] =>
  (useHelpersStore().byWorktree.get(WT)?.panes ?? []).filter((p) => p.type === 'markdown') as never

describe('Memory pane — graph tab', () => {
  it('the graph tab renders read-only', async () => {
    const w = await open()
    expect(tabs(w)).toEqual(['hot', 'decisions', 'timeline', 'graph', 'global'])
    expect(api.memoryGraph).not.toHaveBeenCalled()

    await selectTab(w, 'graph')
    await waitFor('the graph to be drawn', () => cell(w, 'roadmap/T1') !== null && drawn(w))

    expect(api.memoryGraph).toHaveBeenCalledWith(WT, false)
    expect(cell(w, 'pages/parser')).not.toBeNull()
    expect(w.element.querySelectorAll('.x6-edge')).toHaveLength(2)

    const node = cell(w, 'pages/parser')!
    const before = node.getAttribute('transform')
    down(node.querySelector('rect')!, [30, 30])
    move([90, 70])
    move([160, 120])
    up([160, 120])
    await flushPromises()
    expect(node.getAttribute('transform')).toBe(before)
    // A drag is not a click either.
    expect(markdownPanes()).toEqual([])
    // Nothing on the pane writes: the only calls about the graph are reads.
    expect(Object.keys(api)).not.toContain('canvasWrite')
  })

  it('keeps Proposed last, and nothing before it moves when it appears', async () => {
    proposals = true
    const w = await open()
    expect(tabs(w)).toEqual(['hot', 'decisions', 'timeline', 'graph', 'global', 'proposed'])
  })

  it.each([
    ['in-project', IN_PROJECT],
    ['central', CENTRAL]
  ])('clicking a node opens the page in the markdown pane (%s memory)', async (_mode, dir) => {
    graph = sample(dir)
    const w = await openGraph()

    await click(cell(w, 'pages/parser')!)

    expect(markdownPanes()).toEqual([
      expect.objectContaining({ filePath: `${dir}/pages/parser.md`, cwd: WT })
    ])
    // A second click goes to the pane already open.
    await click(cell(w, 'pages/parser')!)
    expect(markdownPanes()).toHaveLength(1)
  })

  it('clicking a global node opens the file in the global memory', async () => {
    // A global page is outside the project's memory: its node carries the whole path.
    const file = '/home/user/.harnu/global/rules/close-the-file.md'
    graph = sample()
    graph.nodes.push({
      ...page('global/rules/close-the-file', 'global-rule', 'Close the file'),
      scope: 'global',
      file
    })
    graph.edges.push({ from: 'decisions', to: 'global/rules/close-the-file' })
    const w = await openGraph()

    await click(cell(w, 'global/rules/close-the-file')!)

    expect(api.markdownRead).toHaveBeenCalledWith(file)
    expect(markdownPanes()).toEqual([expect.objectContaining({ filePath: file, cwd: WT })])
  })

  it('says a page deleted since the read is gone, and reads the graph again', async () => {
    const w = await openGraph()
    api.markdownRead.mockResolvedValue({ ok: false, code: 'not-found', error: 'file not found' })
    graph = { ...sample(), nodes: sample().nodes.slice(0, 1), edges: [] }

    await click(cell(w, 'pages/parser')!)

    expect(markdownPanes()).toEqual([])
    expect(useUiStore().toasts.map((t) => [t.kind, t.title])).toEqual([
      ['warning', 'That page no longer exists']
    ])
    expect(api.memoryGraph).toHaveBeenCalledTimes(2)
    await waitFor('the empty note', () => w.find('[data-testid="memory-graph-empty"]').exists())
  })

  it('still opens a page the pane itself can explain', async () => {
    const w = await openGraph()
    api.markdownRead.mockResolvedValue({ ok: false, code: 'too-large', error: 'too large' })
    await click(cell(w, 'pages/parser')!)
    expect(markdownPanes()).toHaveLength(1)
  })

  it('says the kind and the whole title of a page on hover', async () => {
    const w = await openGraph()
    const rect = cell(w, 'pages/parser')!.querySelector('rect')!
    expect(resolveAnchor(rect)?.text).toBe(`Gotcha · ${TITLE}`)
    expect(resolveAnchor(cell(w, 'roadmap/T1')!.querySelector('rect'))?.text).toBe(
      'Card · Read the links'
    )
    i18n.global.locale.value = 'pt-BR'
    await nextTick()
    expect(resolveAnchor(rect)?.text).toBe(`Armadilha · ${TITLE}`)
  })

  it('says a root page by its title alone on hover', async () => {
    graph = sample()
    graph.nodes.push(page('hot', 'hot', 'Where we left off'))
    graph.edges.push({ from: 'hot', to: 'decisions' })
    const w = await openGraph()
    const text = (id: string): string | undefined =>
      resolveAnchor(cell(w, id)!.querySelector('rect'))?.text

    expect(text('decisions')).toBe('Decisions')
    expect(text('hot')).toBe('Where we left off')
    expect(text('roadmap/T1')).toBe('Card · Read the links')
  })

  it('opens a large graph where it can be read, with the canvas zoom controls', async () => {
    const nodes = Array.from({ length: 80 }, (_, i) => page(`pages/n${i}`, 'card', `Page ${i}`))
    graph = {
      ...sample(),
      nodes,
      edges: Array.from({ length: 40 }, (_, i) => ({
        from: nodes[i * 2].id,
        to: nodes[i * 2 + 1].id
      })),
      totalNodes: nodes.length
    }
    const w = await open()
    await selectTab(w, 'graph')
    await waitFor('the graph to be drawn', () => cell(w, 'pages/n0') !== null && drawn(w))
    const zoom = (): number =>
      Number(
        /matrix\(([^,]+)/.exec(
          w.element.querySelector('.x6-graph-svg-viewport')!.getAttribute('transform')!
        )![1]
      )

    expect(zoom()).toBe(0.75)
    expect(w.find('[data-testid="memory-graph-zoom"]').text()).toBe('75%')

    await w.find('button[aria-label="Fit to view"]').trigger('click')
    expect(zoom()).toBeLessThan(0.75)
    await w.find('button[aria-label="Zoom in"]').trigger('click')
    await w.find('button[aria-label="Zoom out"]').trigger('click')
    expect(w.find('[data-testid="memory-graph-zoom"]').text()).toMatch(/%$/)
  })

  it('says there is nothing to draw when no page links to another', async () => {
    graph = { ...sample(), nodes: sample().nodes.slice(0, 1), edges: [] }
    const w = await open()
    await selectTab(w, 'graph')
    await waitFor('the empty note', () => w.find('[data-testid="memory-graph-empty"]').exists())
    expect(w.element.querySelector('.x6-graph')).toBeNull()
    expect(w.find('[data-testid="memory-graph-truncated"]').exists()).toBe(false)
  })

  it('says how many linked pages are left out', async () => {
    graph = { ...sample(), totalNodes: 512, truncated: true }
    const w = await openGraph()
    expect(w.get('[data-testid="memory-graph-truncated"]').text()).toBe(
      'Showing 3 of 512 linked pages, the most linked first.'
    )
  })

  it('says the graph could not be read', async () => {
    api.memoryGraph.mockResolvedValue({ ok: false, error: 'outside-roots' })
    const w = await open()
    await selectTab(w, 'graph')
    expect(w.get('[data-testid="memory-graph-error"]').text()).toBe(
      'Could not read the memory graph.'
    )
  })

  it('reads every page again on reload, keeping one board', async () => {
    const w = await openGraph()
    graph = {
      ...sample(),
      nodes: [...sample().nodes, page('pages/new', 'rule', 'Fresh')],
      edges: [...sample().edges, { from: 'pages/new', to: 'decisions' }]
    }

    await w.get('button[aria-label="Reload memory"]').trigger('click')
    await waitFor('the new page', () => cell(w, 'pages/new') !== null)

    expect(api.memoryGraph).toHaveBeenLastCalledWith(WT, true)
    expect(w.element.querySelectorAll('.x6-graph')).toHaveLength(1)
  })

  it('a theme switch recolours the graph', async () => {
    const root = document.documentElement.style
    root.setProperty('--color-accent', '#111111')
    root.setProperty('--color-text-3', '#222222')
    const w = await openGraph()
    const stroke = (): string | null =>
      cell(w, 'pages/parser')!.querySelector('rect')!.getAttribute('stroke')
    const arrows = (): (string | null)[] =>
      [...w.element.querySelectorAll('.x6-edge path[stroke]:not([stroke="transparent"])')].map(
        (p) => p.getAttribute('stroke')
      )
    expect(stroke()).toBe('#111111')
    expect(arrows()).toContain('#222222')
    const view = (): string | null =>
      w.element.querySelector('.x6-graph-svg-viewport')!.getAttribute('transform')
    const placed = view()

    root.setProperty('--color-accent', '#aaaaaa')
    root.setProperty('--color-text-3', '#bbbbbb')
    useThemeStore().set('light')
    await waitFor('the new colours', () => stroke() === '#aaaaaa' && arrows().includes('#bbbbbb'))

    expect(arrows()).toContain('#bbbbbb')
    expect(arrows()).not.toContain('#222222')
    // The view stays where the operator left it.
    expect(view()).toBe(placed)
    expect(api.memoryGraph).toHaveBeenCalledTimes(1)
  })

  it('throws the board away on leaving and draws one again on coming back', async () => {
    const dispose = vi.spyOn(Graph.prototype, 'dispose')
    const w = await openGraph()

    await selectTab(w, 'hot')
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(w.element.querySelector('.x6-graph')).toBeNull()

    await selectTab(w, 'graph')
    await waitFor('the graph again', () => cell(w, 'roadmap/T1') !== null)
    expect(w.element.querySelectorAll('.x6-graph')).toHaveLength(1)
    expect(api.memoryGraph).toHaveBeenCalledTimes(2)

    w.unmount()
    wrapper = null
    expect(dispose).toHaveBeenCalledTimes(2)
  })

  it('draws nothing when the tab is left before the read answers', async () => {
    let answer!: (value: unknown) => void
    api.memoryGraph.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const w = await open()
    await selectTab(w, 'graph')
    await selectTab(w, 'hot')
    const addNodes = vi.spyOn(Graph.prototype, 'addNodes')
    const appended = vi.spyOn(HTMLElement.prototype, 'appendChild')

    answer({ ok: true, data: graph })
    for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 5))
    await flushPromises()

    expect(addNodes).not.toHaveBeenCalled()
    expect(appended).not.toHaveBeenCalled()
    expect(w.element.querySelector('.x6-graph')).toBeNull()
  })

  it('stops adding cells when the tab is left while the board is being drawn', async () => {
    const nodes = Array.from({ length: 250 }, (_, i) => page(`pages/n${i}`, 'card', `Page ${i}`))
    graph = {
      ...sample(),
      nodes,
      edges: nodes.slice(1).map((n) => ({ from: n.id, to: nodes[0].id })),
      totalNodes: nodes.length
    }
    const addEdges = vi.spyOn(Graph.prototype, 'addEdges')
    const addNodes = vi.spyOn(Graph.prototype, 'addNodes')
    const w = await open()
    await selectTab(w, 'graph')
    await waitFor('the first slice', () => addNodes.mock.calls.length > 0)

    await selectTab(w, 'hot')
    const added = addNodes.mock.calls.length
    for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 5))

    expect(addNodes).toHaveBeenCalledTimes(added)
    expect(addEdges).not.toHaveBeenCalled()
  })
})
