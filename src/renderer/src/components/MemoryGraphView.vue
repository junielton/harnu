<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Edge, Graph, Node } from '@antv/x6'
import { useHelpersStore } from '../stores/helpers'
import { useThemeStore } from '../stores/theme'
import { useUiStore } from '../stores/ui'
import {
  applyCanvasPalette,
  CANVAS_FIT_PADDING,
  createCanvasGraph,
  fitCanvas,
  restyleCanvasEdge,
  restyleCanvasNode,
  zoomCanvasBy
} from './canvas/canvas-graph'
import { toX6Cells } from './canvas/canvas-cells'
import { OWN_TITLE_ATTR } from './canvas/canvas-label'
import CanvasViewControls from './canvas/CanvasViewControls.vue'
import { readCanvasPalette } from './canvas/canvas-theme'
import { buildMemoryGraphDocumentInSlices, memoryGraphView } from '../lib/memory-graph'
import type { CanvasDocument } from '../../../main/canvas-core'
import type { MemoryGraph } from '../../../preload'

/**
 * The "graph" tab of the Memory pane (memory U4, design.md §6 "Memory pane"): a read-only board of
 * the pages that link to each other. The memory is read only while this is mounted; leaving the tab
 * throws the board away. A large graph is laid out and drawn in slices.
 */
interface Props {
  folder: string
  worktreePath: string
  /** Bumped by the pane's reload button: read every page again, then redraw and fit. */
  revision: number
}
const props = defineProps<Props>()

const { t, locale } = useI18n()
const helpers = useHelpersStore()
const theme = useThemeStore()
const ui = useUiStore()

/** Cells added or repainted between two turns of the window. */
const DRAW_SLICE = 100
/** The board's size where nothing is laid out yet (a hidden pane, a test). */
const FALLBACK_SIZE = { width: 600, height: 400 }
/** Page kinds with a name of their own; any other is just a page. */
const NAMED_KINDS = new Set([
  'decision',
  'gotcha',
  'rule',
  'concept',
  'global-rule',
  'global-gotcha',
  'card',
  'session',
  'archive',
  'learning'
])

type Status = 'loading' | 'ready' | 'empty' | 'error'
const status = ref<Status>('loading')
const data = shallowRef<MemoryGraph | null>(null)
const hostEl = ref<HTMLElement | null>(null)

let board: HTMLElement | null = null
let graph: Graph | null = null
let doc: CanvasDocument | null = null
let observer: ResizeObserver | null = null
/** The board has had no real size yet: frame the picture as soon as it gets one. */
let needsFit = false
let alive = true
/** Every read or redraw takes a number; an older one stops at its next turn. */
let run = 0

const truncated = computed(() => (data.value?.truncated ? data.value : null))

/** A turn for the window, then whether this run is still the one wanted. */
function turn(mine: number): Promise<boolean> {
  return new Promise((resolve) => setTimeout(() => resolve(alive && mine === run), 0))
}

function size(): { width: number; height: number } | null {
  const width = hostEl.value?.clientWidth ?? 0
  const height = hostEl.value?.clientHeight ?? 0
  return width > 0 && height > 0 ? { width, height } : null
}

function disposeGraph(): void {
  graph?.dispose()
  graph = null
  board?.remove()
  board = null
}

/** What the view shows, in percent. */
const zoomPct = ref(100)

/** Open the picture: whole when its labels can be read, else readable on the biggest group. */
function frame(): void {
  if (!graph || !doc) return
  const measured = size()
  needsFit = !measured
  const view = memoryGraphView(doc, measured ?? FALLBACK_SIZE, CANVAS_FIT_PADDING)
  if (view.fit) fitCanvas(graph)
  else {
    graph.zoomTo(view.zoom)
    graph.centerPoint(view.x, view.y)
  }
}

function onFit(): void {
  if (graph) fitCanvas(graph)
}

function onZoom(factor: number): void {
  if (graph) zoomCanvasBy(graph, factor)
}

/** The kind and the whole title: the colour of a box is never the only sign. */
function hoverText(id: string): string | null {
  const node = data.value?.nodes.find((n) => n.id === id)
  if (!node) return null
  // The two root pages are their own kind: saying it again says nothing.
  if (node.kind === 'hot' || node.kind === 'decisions') return node.title
  const kind = NAMED_KINDS.has(node.kind) ? node.kind : 'page'
  return `${t(`memoryPane.graph.kind.${kind}`)} · ${node.title}`
}

/** The canvas puts a cut label in `title`; marked, the node keeps the graph's text instead. */
function setHoverTitle(container: Element, text: string): void {
  container.setAttribute(OWN_TITLE_ATTR, '')
  container.setAttribute('title', text)
}

function retitle(): void {
  if (!graph) return
  for (const node of graph.getNodes()) {
    const text = hoverText(node.id)
    const view = text ? graph.findViewByCell(node) : null
    if (text && view) setHoverTitle(view.container, text)
  }
}

async function openPage(id: string): Promise<void> {
  const node = data.value?.nodes.find((n) => n.id === id)
  if (!node || !data.value) return
  // A global page is outside the project's memory, and its node carries the whole path.
  const path = node.scope === 'global' ? node.file : `${data.value.memoryDir}/${node.file}`
  const res = await window.api.markdownRead(path)
  if (!alive) return
  // Gone since the graph was read. Any other refusal is for the pane to explain.
  if (!res.ok && res.code === 'not-found') {
    ui.pushToast({ kind: 'warning', title: t('memoryPane.graph.pageGone') })
    void load(false)
    return
  }
  helpers.addMarkdownHelper(props.worktreePath, path, props.worktreePath)
}

function ensureGraph(): Graph {
  if (graph) return graph
  const measured = size()
  board = document.createElement('div')
  hostEl.value!.appendChild(board)
  graph = createCanvasGraph({
    container: board,
    palette: readCanvasPalette(),
    ...(measured ?? FALLBACK_SIZE),
    editable: false
  })
  graph.on('view:mounted', ({ view }) => {
    const text = view.cell.isNode() ? hoverText(view.cell.id) : null
    if (text) setHoverTitle(view.container, text)
  })
  graph.on('node:click', ({ node }) => void openPage(node.id))
  graph.on('scale', ({ sx }) => (zoomPct.value = Math.round(sx * 100)))
  return graph
}

/** Put `doc` on the board in the palette in force now, a slice at a time. */
async function draw(mine: number): Promise<boolean> {
  if (!doc) return false
  const palette = readCanvasPalette()
  const target = ensureGraph()
  applyCanvasPalette(target, palette)
  const cells = toX6Cells(doc, palette).cells
  // No ports: nothing connects on this board, and they are four elements a box.
  const nodes = cells.slice(0, doc.nodes.length).map(({ ports: _ports, ...node }) => node)
  const edges = cells.slice(doc.nodes.length)
  target.clearCells()
  for (let i = 0; i < nodes.length; i += DRAW_SLICE) {
    target.addNodes(nodes.slice(i, i + DRAW_SLICE))
    if (!(await turn(mine))) return false
  }
  for (let i = 0; i < edges.length; i += DRAW_SLICE) {
    target.addEdges(edges.slice(i, i + DRAW_SLICE))
    if (!(await turn(mine))) return false
  }
  return true
}

/** Repaint what is on the board in the palette in force now; nothing moves and nothing blinks. */
async function recolour(mine: number): Promise<void> {
  if (!graph) return
  const palette = readCanvasPalette()
  applyCanvasPalette(graph, palette)
  const cells = graph.getCells()
  for (let i = 0; i < cells.length; i += DRAW_SLICE) {
    for (const cell of cells.slice(i, i + DRAW_SLICE)) {
      if (cell.isNode()) restyleCanvasNode(cell as Node, palette, {})
      else restyleCanvasEdge(cell as Edge, palette)
    }
    if (!(await turn(mine))) return
  }
}

async function load(rebuild: boolean): Promise<void> {
  const mine = ++run
  status.value = 'loading'
  const res = await window.api.memoryGraph(props.folder, rebuild)
  if (!alive || mine !== run) return
  if (!res.ok || res.data.edges.length === 0) {
    data.value = res.ok ? res.data : null
    doc = null
    disposeGraph()
    status.value = res.ok ? 'empty' : 'error'
    return
  }
  data.value = res.data
  const next = await buildMemoryGraphDocumentInSlices(res.data, () => turn(mine))
  if (!next) return
  doc = next
  await nextTick()
  const paintedIn = theme.current
  if (!(await draw(mine)) || !graph) return
  frame()
  status.value = 'ready'
  // The theme changed while the slices went in: the first ones carry the old colours.
  if (theme.current !== paintedIn) await recolour(mine)
}

watch(
  () => props.revision,
  () => void load(true)
)
watch(
  () => props.folder,
  () => void load(false)
)
watch(locale, retitle)
watch(
  () => theme.current,
  async () => {
    await nextTick()
    // A read in flight paints itself in the new palette.
    if (status.value === 'ready') void recolour(++run)
  }
)

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined' && hostEl.value) {
    observer = new ResizeObserver(() => {
      const measured = size()
      if (!graph || !measured) return
      graph.resize(measured.width, measured.height)
      if (needsFit && status.value === 'ready') frame()
    })
    observer.observe(hostEl.value)
  }
  void load(false)
})

onBeforeUnmount(() => {
  alive = false
  observer?.disconnect()
  disposeGraph()
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <p
      v-if="truncated"
      class="shrink-0 border-b border-border text-text-3"
      style="font-size: 11px; padding: 4px 10px"
      data-testid="memory-graph-truncated"
    >
      {{
        $t('memoryPane.graph.truncated', {
          shown: truncated.nodes.length,
          total: truncated.totalNodes
        })
      }}
    </p>
    <div class="relative min-h-0 flex-1">
      <div ref="hostEl" class="memory-graph absolute inset-0 overflow-hidden" />
      <CanvasViewControls
        v-if="status === 'ready'"
        :zoom-pct="zoomPct"
        readout-testid="memory-graph-zoom"
        @fit="onFit"
        @zoom-out="onZoom(1 / 1.2)"
        @zoom-in="onZoom(1.2)"
      />
      <div
        v-if="status === 'loading'"
        class="absolute inset-0 grid place-items-center bg-bg text-text-3"
        style="font-size: 12px"
        data-testid="memory-graph-loading"
      >
        {{ $t('memoryPane.graph.loading') }}
      </div>
      <div
        v-else-if="status === 'error'"
        class="absolute inset-0 flex items-center justify-center text-center text-text-3"
        style="font-size: 12px; padding: 24px"
        data-testid="memory-graph-error"
      >
        {{ $t('memoryPane.graph.error') }}
      </div>
      <div
        v-else-if="status === 'empty'"
        class="absolute inset-0 flex flex-col items-center justify-center text-center"
        style="padding: 24px; gap: 6px"
        data-testid="memory-graph-empty"
      >
        <div class="text-text-2" style="font-size: 12.5px; font-weight: 600">
          {{ $t('memoryPane.graph.empty.title') }}
        </div>
        <div class="text-text-3" style="font-size: 11.5px; max-width: 280px; line-height: 1.5">
          {{ $t('memoryPane.graph.empty.body') }}
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.memory-graph :deep(.x6-node),
.memory-graph :deep(.x6-node *) {
  cursor: pointer;
}
</style>
