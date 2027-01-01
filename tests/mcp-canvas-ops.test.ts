import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import {
  applyCanvasOps,
  canvasAssetsDir,
  canvasShapeCatalogAck,
  canvasEdgeStyleAck,
  canvasShapeNames,
  canvasVerbCode,
  defaultCanvasPath,
  planCanvasAssets,
  resolveCanvasWritePath,
  CANVAS_OP_NAMES,
  CANVAS_WRITE_DIRS,
  MAX_CANVAS_IMAGES_PER_CALL,
  MAX_CANVAS_OPS_PER_CALL,
  type CanvasIdMinter
} from '../src/main/mcp/canvas-ops'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'
import {
  CANVAS_SHAPE_CATALOG,
  canvasShapeSpec,
  CANVAS_EDGE_STYLE,
  CANVAS_HTML_SHAPES,
  CANVAS_STYLE_DEFAULTS,
  CANVAS_STYLE_KEYS,
  CANVAS_STYLE_VALUES,
  LEGACY_CANVAS_SHAPE_NAMES
} from '../src/main/mcp/canvas-shapes'
import {
  MAX_CANVAS_LABEL_CHARS,
  emptyCanvasDocument,
  serializeCanvasDocument,
  type CanvasDocument
} from '../src/main/canvas-core'
import { DEFAULT_SIZE_BY_SHAPE } from '../src/renderer/src/components/canvas/canvas-cells'
import { readCanvasFile } from '../src/main/canvas-read'
import { writeCanvasFile } from '../src/main/canvas-write'
import { __resetCanvasWatchStateForTests } from '../src/main/canvas-watch'
import { realTmpdir } from './helpers/tmp'

/**
 * T218 U5 — the `draw_canvas` verb's PURE half (spec §8): path containment,
 * the seven ops, and every validation rule of §8.3.
 *
 * The last block runs the SHELL's exact composition (read → apply → write)
 * against a real temp directory, because U5-2's "no partial apply" is a claim
 * about BYTES ON DISK: a batch whose 17th op is invalid must leave the file
 * byte-identical, not 16 ops applied. Asserting only that an error came back
 * would not catch a writer that had already committed. Electron is stubbed the
 * same way `tests/canvas-read-write.test.ts` stubs it.
 */

vi.mock('electron', () => ({
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

vi.mock('../src/main/markdown-read', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/markdown-read')>()
  return {
    ...actual,
    markdownKnownRoots: async () => [(globalThis as Record<string, unknown>).__TEST_ROOT__]
  }
})

/** Deterministic id minter: `n-0`, `n-1`, … so assertions can name ids. */
function counterMinter(): CanvasIdMinter {
  const seen = { n: 0, e: 0 }
  return (prefix) => `${prefix}-${seen[prefix]++}`
}

const NOW = '2026-08-24T12:00:00.000Z'

function docWith(
  nodes: CanvasDocument['nodes'] = [],
  edges: CanvasDocument['edges'] = []
): CanvasDocument {
  return { ...emptyCanvasDocument(NOW), nodes, edges }
}

// ---------------------------------------------------------------- shapes ----

describe('shape manifest (§5.2)', () => {
  it('the catalog carries every built-in kind plus the registered HTML shape', () => {
    expect(canvasShapeNames()).toEqual([
      'box',
      'ellipse',
      'diamond',
      'text',
      'image',
      'frame',
      'harnu/mockup-card'
    ])
  })

  it('every registered HTML shape is namespaced `harnu/` so it can never collide with a built-in', () => {
    for (const s of CANVAS_HTML_SHAPES) expect(s.name.startsWith('harnu/')).toBe(true)
  })

  it('the ACK catalog is name + one-line description + defaultSize + style, nothing else', () => {
    const ack = canvasShapeCatalogAck()
    expect(ack).toHaveLength(CANVAS_SHAPE_CATALOG.length)
    for (const entry of ack) {
      expect(Object.keys(entry).sort()).toEqual([
        'defaultSize',
        'description',
        ...(entry.name === 'box' ? ['icons'] : []),
        'name',
        'style'
      ])
      expect(entry.description.length).toBeGreaterThan(0)
      expect(entry.defaultSize.width).toBeGreaterThan(0)
      expect(entry.defaultSize.height).toBeGreaterThan(0)
    }
  })

  it('DRIFT VALVE: the manifest default sizes equal the pane fallbacks in canvas-cells.ts', () => {
    // The manifest lives in `src/main` (composite-tsconfig boundary — see its
    // module doc); this pins the duplication so a node the verb sizes and a node
    // the pane sizes can never come out different.
    //
    // It walks the WHOLE catalog rather than naming shapes one at a time (T218
    // U7): the two-shape version passed while `image` (240×160 in the manifest,
    // 132×52 in the pane) and later `harnu/mockup-card` were both already
    // drifting — a test that only checks what it was written for is a test that
    // goes quiet exactly when a shape is added.
    for (const spec of CANVAS_SHAPE_CATALOG) {
      expect(DEFAULT_SIZE_BY_SHAPE[spec.name], `no pane fallback for shape "${spec.name}"`).toEqual(
        { ...spec.defaultSize }
      )
    }
    // …and nothing in the pane's map that the manifest has never heard of: an
    // orphan entry is the same drift pointing the other way.
    // The pane also keeps the pre-rename `capy/<name>` aliases so old boards render.
    const withoutLegacy = Object.keys(DEFAULT_SIZE_BY_SHAPE).filter(
      (n) => !(n in LEGACY_CANVAS_SHAPE_NAMES)
    )
    expect(withoutLegacy.sort()).toEqual(canvasShapeNames().sort())
    for (const [legacy, current] of Object.entries(LEGACY_CANVAS_SHAPE_NAMES)) {
      expect(DEFAULT_SIZE_BY_SHAPE[legacy]).toEqual(DEFAULT_SIZE_BY_SHAPE[current])
    }
  })
})

// ------------------------------------------------ rule 2: path containment ---

describe('§8.3 rule 2 — path containment', () => {
  const FOLDER = '/repo'

  it('defaults to the folder board under .harnu/out/canvas/', () => {
    const res = resolveCanvasWritePath(FOLDER)
    expect(res).toMatchObject({ ok: true, path: defaultCanvasPath(FOLDER), name: 'board' })
  })

  it('accepts both allowed directories, relative or absolute', () => {
    for (const dir of CANVAS_WRITE_DIRS) {
      const rel = resolveCanvasWritePath(FOLDER, `${dir}/plan.harnucanvas.json`)
      expect(rel.ok, `${dir} (relative)`).toBe(true)
      const abs = resolveCanvasWritePath(FOLDER, `${FOLDER}/${dir}/plan.harnucanvas.json`)
      expect(abs.ok, `${dir} (absolute)`).toBe(true)
    }
  })

  it('writes new boards as *.harnucanvas.json under .harnu/out/canvas/ (AC-3)', () => {
    expect(defaultCanvasPath(FOLDER)).toBe('/repo/.harnu/out/canvas/board.harnucanvas.json')
    expect(CANVAS_WRITE_DIRS).toEqual(['.harnu/out/canvas', 'docs/canvas'])
  })

  it('still accepts the legacy .capycanvas.json suffix under both allowed directories (AC-3)', () => {
    for (const dir of CANVAS_WRITE_DIRS) {
      const res = resolveCanvasWritePath(FOLDER, `${dir}/old-plan.capycanvas.json`)
      expect(res, `${dir}`).toMatchObject({ ok: true, name: 'old-plan' })
    }
  })

  it('does not accept the legacy .capy/out/canvas/ directory as a write target (AC-3)', () => {
    expect(resolveCanvasWritePath(FOLDER, '.capy/out/canvas/b.capycanvas.json')).toMatchObject({
      ok: false,
      code: 'PATH_NOT_ALLOWED'
    })
  })

  it('derives the asset filename stem from the basename, without the double extension', () => {
    const res = resolveCanvasWritePath(FOLDER, 'docs/canvas/service-map.harnucanvas.json')
    expect(res).toMatchObject({ ok: true, name: 'service-map' })
  })

  it('refuses a path outside the two allowed directories with PATH_NOT_ALLOWED', () => {
    const res = resolveCanvasWritePath(FOLDER, 'src/board.harnucanvas.json')
    expect(res).toMatchObject({ ok: false, code: 'PATH_NOT_ALLOWED' })
    // Never clamped into an allowed dir — the refusal names what it wanted.
    if (!res.ok) expect(res.error).toContain('.harnu/out/canvas')
  })

  it('refuses a traversal escape and an absolute re-root', () => {
    expect(
      resolveCanvasWritePath(FOLDER, '../elsewhere/.harnu/out/canvas/b.harnucanvas.json')
    ).toMatchObject({ ok: false, code: 'PATH_NOT_ALLOWED' })
    expect(
      resolveCanvasWritePath(FOLDER, '/etc/.harnu/out/canvas/b.harnucanvas.json')
    ).toMatchObject({ ok: false, code: 'PATH_NOT_ALLOWED' })
  })

  it('refuses a file that is not a canvas (suffix, not extname)', () => {
    expect(resolveCanvasWritePath(FOLDER, '.harnu/out/canvas/board.json')).toMatchObject({
      ok: false,
      code: 'PATH_NOT_ALLOWED'
    })
  })

  it('refuses a directory prefix that only LOOKS allowed', () => {
    expect(
      resolveCanvasWritePath(FOLDER, '.harnu/out/canvas-secrets/b.harnucanvas.json')
    ).toMatchObject({ ok: false, code: 'PATH_NOT_ALLOWED' })
  })

  it('the assets dir is the canvas file sibling', () => {
    expect(canvasAssetsDir('/repo/.harnu/out/canvas/board.harnucanvas.json')).toBe(
      '/repo/.harnu/out/canvas/assets'
    )
  })
})

// --------------------------------------------- U5-1: the seven ops in order ---

describe('U5-1 — each of the seven ops applies correctly and in order (§8.2)', () => {
  it('covers all seven op names', () => {
    expect([...CANVAS_OP_NAMES].sort()).toEqual(
      [
        'add_edge',
        'add_node',
        'clear',
        'remove_edge',
        'remove_node',
        'update_edge',
        'update_node'
      ].sort()
    )
  })

  it('add_node assigns an id, stamps origin agent, and fills the shape default size', () => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [{ op: 'add_node', shape: 'box', x: 10, y: 20, label: 'Reader' }],
      mintId: counterMinter()
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.applied).toEqual([{ op: 'add_node', id: 'n-0' }])
    expect(res.doc.nodes[0]).toEqual({
      id: 'n-0',
      shape: 'box',
      x: 10,
      y: 20,
      width: canvasShapeSpec('box')?.defaultSize.width,
      height: canvasShapeSpec('box')?.defaultSize.height,
      label: 'Reader',
      origin: 'agent'
    })
  })

  it('an explicit width/height beats the shape default', () => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [{ op: 'add_node', shape: 'box', x: 0, y: 0, width: 300, height: 90 }],
      mintId: counterMinter()
    })
    expect(res.ok && res.doc.nodes[0]).toMatchObject({ width: 300, height: 90 })
  })

  it('add_edge binds two nodes added EARLIER IN THE SAME CALL (rule 8, mid-batch)', () => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [
        { op: 'add_node', shape: 'box', x: 0, y: 0, label: 'A' },
        { op: 'add_node', shape: 'box', x: 200, y: 0, label: 'B' },
        { op: 'add_edge', source: 'n-0', target: 'n-1', label: 'reads', router: 'manhattan' }
      ],
      mintId: counterMinter()
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.edges).toEqual([
      {
        id: 'e-0',
        source: 'n-0',
        target: 'n-1',
        label: 'reads',
        origin: 'agent',
        router: 'manhattan'
      }
    ])
    expect(res.applied.map((a) => a.op)).toEqual(['add_node', 'add_node', 'add_edge'])
  })

  it('update_node changes only the named fields and leaves origin alone', () => {
    const doc = docWith([
      {
        id: 'n-1',
        shape: 'box',
        x: 0,
        y: 0,
        width: 100,
        height: 40,
        label: 'old',
        origin: 'operator'
      }
    ])
    const res = applyCanvasOps({
      doc,
      ops: [{ op: 'update_node', id: 'n-1', x: 500, label: 'new' }],
      mintId: counterMinter()
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.nodes[0]).toEqual({
      id: 'n-1',
      shape: 'box',
      x: 500,
      y: 0,
      width: 100,
      height: 40,
      label: 'new',
      // §4.4: the stamp is CREATION provenance, not ownership — the agent may
      // move the operator's node without laundering it into its own.
      origin: 'operator'
    })
  })

  it('update_edge changes label and router only', () => {
    const doc = docWith(
      [
        { id: 'a', shape: 'box', x: 0, y: 0, origin: 'agent' },
        { id: 'b', shape: 'box', x: 9, y: 9, origin: 'agent' }
      ],
      [{ id: 'e1', source: 'a', target: 'b', label: 'was', origin: 'agent' }]
    )
    const res = applyCanvasOps({
      doc,
      ops: [{ op: 'update_edge', id: 'e1', label: 'is', router: 'orth' }],
      mintId: counterMinter()
    })
    expect(res.ok && res.doc.edges[0]).toMatchObject({ label: 'is', router: 'orth', source: 'a' })
  })

  const movable = (): CanvasDocument =>
    docWith(
      [
        { id: 'a', shape: 'box', x: 0, y: 0, origin: 'agent' },
        { id: 'b', shape: 'box', x: 300, y: 0, origin: 'agent' },
        { id: 'c', shape: 'box', x: 300, y: 200, origin: 'operator' },
        { id: 'f', shape: 'frame', x: -20, y: -40, origin: 'agent', props: { around: ['a'] } }
      ],
      [
        {
          id: 'e1',
          source: 'a',
          target: 'b',
          label: 'was',
          router: 'manhattan',
          origin: 'operator',
          props: { style: { tone: 'green' }, kept: 1 }
        }
      ]
    )
  const moveEnd = (op: Record<string, unknown>): ReturnType<typeof applyCanvasOps> =>
    applyCanvasOps({
      doc: movable(),
      ops: [{ op: 'update_edge', id: 'e1', ...op }],
      mintId: counterMinter()
    })

  it('update_edge moves an end', () => {
    const before = movable().edges[0]
    const target = moveEnd({ target: 'c' })
    expect(target.ok && target.doc.edges).toEqual([{ ...before, target: 'c' }])
    const source = moveEnd({ source: 'c' })
    expect(source.ok && source.doc.edges).toEqual([{ ...before, source: 'c' }])
    const both = moveEnd({ source: 'c', target: 'a' })
    expect(both.ok && both.doc.edges).toEqual([{ ...before, source: 'c', target: 'a' }])
    // The description is how a session learns that the two fields exist.
    const draw = MCP_TOOLS.find((t) => t.op === 'draw_canvas')!
    const ops = (draw.inputSchema as unknown as { shape: { ops: { description?: string } } }).shape
      .ops
    expect(ops.description).toContain('update_edge{id, any of source,target,label,style}')
  })

  it('update_edge takes the key of a node added earlier in the call', () => {
    const res = applyCanvasOps({
      doc: movable(),
      ops: [
        { op: 'add_node', shape: 'box', key: 'new', label: 'New' },
        { op: 'update_edge', id: 'e1', target: 'new' }
      ],
      mintId: counterMinter()
    })
    expect(res.ok && res.doc.edges[0]).toMatchObject({
      source: 'a',
      target: res.ok && res.keys.new
    })
  })

  it('update_edge accepts a repeated arrow and a loop, as add_edge does', () => {
    const loop = moveEnd({ target: 'a' })
    expect(loop.ok && loop.doc.edges[0]).toMatchObject({ source: 'a', target: 'a' })
    const twice = applyCanvasOps({
      doc: movable(),
      ops: [
        { op: 'add_edge', source: 'a', target: 'c' },
        { op: 'update_edge', id: 'e1', target: 'c' }
      ],
      mintId: counterMinter()
    })
    expect(twice.ok && twice.doc.edges.map((e) => e.target)).toEqual(['c', 'c'])
  })

  it.each([
    ['an unknown node', { target: 'nope' }, 'UNKNOWN_ID'],
    ['an unknown source', { source: 'nope', target: 'c' }, 'UNKNOWN_ID'],
    ['a frame', { target: 'f' }, 'BAD_ARGS'],
    ['a frame as source', { source: 'f' }, 'BAD_ARGS'],
    ['an empty string', { target: '' }, 'BAD_ARGS'],
    ['a number', { source: 3 }, 'BAD_ARGS']
  ])('update_edge refuses %s and writes nothing', (_what, op, code) => {
    const res = moveEnd(op)
    expect(res).toMatchObject({ ok: false, code })
    expect('doc' in res).toBe(false)
  })

  it('update_edge refuses a node removed earlier in the same call', () => {
    const res = applyCanvasOps({
      doc: movable(),
      ops: [
        { op: 'remove_node', id: 'c' },
        { op: 'update_edge', id: 'e1', target: 'c' }
      ],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'UNKNOWN_ID' })
  })

  it('T536 U2 — agent edits leave an edge’s props untouched', () => {
    const props = { style: { tone: 'green' } }
    const doc = docWith(
      [
        { id: 'a', shape: 'box', x: 0, y: 0, origin: 'agent' },
        { id: 'b', shape: 'box', x: 9, y: 9, origin: 'agent' }
      ],
      [{ id: 'e1', source: 'a', target: 'b', label: 'was', props, origin: 'agent' }]
    )
    const relabelled = applyCanvasOps({
      doc,
      ops: [{ op: 'update_edge', id: 'e1', label: 'is' }],
      mintId: counterMinter()
    })
    expect(relabelled.ok && relabelled.doc.edges[0]).toMatchObject({ label: 'is', props })
    const moved = applyCanvasOps({
      doc,
      ops: [{ op: 'update_node', id: 'a', x: 40 }],
      mintId: counterMinter()
    })
    expect(moved.ok && moved.doc.edges[0].props).toEqual(props)
  })

  it('remove_edge removes exactly one edge', () => {
    const doc = docWith(
      [
        { id: 'a', shape: 'box', x: 0, y: 0, origin: 'agent' },
        { id: 'b', shape: 'box', x: 9, y: 9, origin: 'agent' }
      ],
      [
        { id: 'e1', source: 'a', target: 'b', origin: 'agent' },
        { id: 'e2', source: 'b', target: 'a', origin: 'agent' }
      ]
    )
    const res = applyCanvasOps({
      doc,
      ops: [{ op: 'remove_edge', id: 'e1' }],
      mintId: counterMinter()
    })
    expect(res.ok && res.doc.edges.map((e) => e.id)).toEqual(['e2'])
  })

  it('ops are applied IN ORDER — a later op sees the earlier one', () => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [
        { op: 'add_node', shape: 'box', x: 0, y: 0, label: 'first' },
        { op: 'update_node', id: 'n-0', label: 'second' },
        { op: 'update_node', id: 'n-0', label: 'third' }
      ],
      mintId: counterMinter()
    })
    expect(res.ok && res.doc.nodes[0].label).toBe('third')
  })

  it('a remove earlier in the batch makes a later reference UNKNOWN_ID', () => {
    const doc = docWith([{ id: 'n-1', shape: 'box', x: 0, y: 0, origin: 'agent' }])
    const res = applyCanvasOps({
      doc,
      ops: [
        { op: 'remove_node', id: 'n-1' },
        { op: 'update_node', id: 'n-1', label: 'ghost' }
      ],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'UNKNOWN_ID' })
  })

  it('the input document is never mutated, even on success', () => {
    const doc = docWith([{ id: 'n-1', shape: 'box', x: 0, y: 0, origin: 'operator' }])
    const before = JSON.stringify(doc)
    applyCanvasOps({
      doc,
      ops: [{ op: 'update_node', id: 'n-1', x: 999 }],
      mintId: counterMinter()
    })
    expect(JSON.stringify(doc)).toBe(before)
  })

  it('mints a fresh id when the first candidate collides with an existing one', () => {
    const doc = docWith([{ id: 'n-0', shape: 'box', x: 0, y: 0, origin: 'operator' }])
    const res = applyCanvasOps({
      doc,
      ops: [{ op: 'add_node', shape: 'box', x: 1, y: 1 }],
      mintId: counterMinter()
    })
    expect(res.ok && res.doc.nodes.map((n) => n.id)).toEqual(['n-0', 'n-1'])
  })
})

// ------------------------------------- U5-6: remove_node cascades to edges ---

describe('U5-6 — remove_node cascades to every edge touching it', () => {
  const doc = (): CanvasDocument =>
    docWith(
      [
        { id: 'a', shape: 'box', x: 0, y: 0, origin: 'agent' },
        { id: 'b', shape: 'box', x: 200, y: 0, origin: 'agent' },
        { id: 'c', shape: 'box', x: 400, y: 0, origin: 'operator' }
      ],
      [
        { id: 'e-in', source: 'c', target: 'b', origin: 'operator' },
        { id: 'e-out', source: 'b', target: 'a', origin: 'agent' },
        { id: 'e-self', source: 'b', target: 'b', origin: 'agent' },
        { id: 'e-far', source: 'a', target: 'c', origin: 'agent' }
      ]
    )

  it('removes incoming, outgoing and self edges, whatever their origin', () => {
    const res = applyCanvasOps({
      doc: doc(),
      ops: [{ op: 'remove_node', id: 'b' }],
      mintId: counterMinter()
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.nodes.map((n) => n.id)).toEqual(['a', 'c'])
    expect(res.doc.edges.map((e) => e.id)).toEqual(['e-far'])
    expect(res.applied).toEqual([
      { op: 'remove_node', id: 'b', cascadedEdges: ['e-in', 'e-out', 'e-self'] }
    ])
  })

  it('leaves a valid document — the cascade is what prevents a dangling edge', () => {
    const res = applyCanvasOps({
      doc: doc(),
      ops: [{ op: 'remove_node', id: 'b' }],
      mintId: counterMinter()
    })
    // `applyCanvasOps` runs U1's `validateCanvasDocument` as its final gate, so
    // reaching ok:true IS the proof the result has no dangling edge.
    expect(res.ok).toBe(true)
  })
})

// ----------------------------------------------- U5-4: clear is agent-only ---

describe('U5-4 — clear removes only origin "agent" elements', () => {
  const mixed = (): CanvasDocument =>
    docWith(
      [
        { id: 'agent-1', shape: 'box', x: 0, y: 0, label: 'drawn', origin: 'agent' },
        { id: 'agent-2', shape: 'box', x: 100, y: 0, origin: 'agent' },
        { id: 'human-1', shape: 'text', x: 0, y: 200, label: 'my note', origin: 'operator' },
        { id: 'human-2', shape: 'box', x: 200, y: 200, label: 'my box', origin: 'operator' }
      ],
      [
        { id: 'e-agent', source: 'agent-1', target: 'agent-2', origin: 'agent' },
        { id: 'e-human', source: 'human-1', target: 'human-2', origin: 'operator' }
      ]
    )

  it('the operator’s nodes and their edge survive; the agent’s are gone', () => {
    const res = applyCanvasOps({ doc: mixed(), ops: [{ op: 'clear' }], mintId: counterMinter() })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.nodes.map((n) => n.id)).toEqual(['human-1', 'human-2'])
    expect(res.doc.nodes.map((n) => n.label)).toEqual(['my note', 'my box'])
    expect(res.doc.edges.map((e) => e.id)).toEqual(['e-human'])
    expect(res.applied).toEqual([{ op: 'clear', removedNodes: 2, removedEdges: 1 }])
  })

  it('an operator edge whose ENDPOINT was an agent node cannot outlive it', () => {
    // Not a loophole in "agent-only": a dangling edge is a validation failure
    // (§4.3), so the schema offers no way to keep it. The cascade is the only
    // outcome that leaves a valid document.
    const doc = docWith(
      [
        { id: 'agent-1', shape: 'box', x: 0, y: 0, origin: 'agent' },
        { id: 'human-1', shape: 'box', x: 100, y: 0, origin: 'operator' }
      ],
      [{ id: 'e-cross', source: 'human-1', target: 'agent-1', origin: 'operator' }]
    )
    const res = applyCanvasOps({ doc, ops: [{ op: 'clear' }], mintId: counterMinter() })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.nodes.map((n) => n.id)).toEqual(['human-1'])
    expect(res.doc.edges).toEqual([])
  })

  it('clear on an all-operator canvas removes nothing at all', () => {
    const doc = docWith([{ id: 'h', shape: 'box', x: 0, y: 0, origin: 'operator' }])
    const res = applyCanvasOps({ doc, ops: [{ op: 'clear' }], mintId: counterMinter() })
    expect(res.ok && res.doc.nodes).toHaveLength(1)
    expect(res.ok && res.applied[0]).toEqual({ op: 'clear', removedNodes: 0, removedEdges: 0 })
  })

  it('clear then draw is the "redraw my diagram" flow, in one call', () => {
    const res = applyCanvasOps({
      doc: mixed(),
      ops: [{ op: 'clear' }, { op: 'add_node', shape: 'box', x: 0, y: 0, label: 'fresh' }],
      mintId: counterMinter()
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.nodes.map((n) => n.label)).toEqual(['my note', 'my box', 'fresh'])
  })
})

// ------------------------------------------ U5-3: caller-supplied origin ----

describe('U5-3 — a caller-supplied origin is REFUSED, not overwritten (§8.3 rule 9)', () => {
  it.each(['operator', 'agent'])('refuses origin "%s" on add_node', (origin) => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [{ op: 'add_node', shape: 'box', x: 0, y: 0, origin }],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'ORIGIN_NOT_ALLOWED' })
  })

  it('refuses origin on add_edge', () => {
    const doc = docWith([
      { id: 'a', shape: 'box', x: 0, y: 0, origin: 'agent' },
      { id: 'b', shape: 'box', x: 1, y: 1, origin: 'agent' }
    ])
    const res = applyCanvasOps({
      doc,
      ops: [{ op: 'add_edge', source: 'a', target: 'b', origin: 'operator' }],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'ORIGIN_NOT_ALLOWED' })
  })

  it('refuses origin on an UPDATE too — relabelling cannot launder provenance', () => {
    const doc = docWith([{ id: 'a', shape: 'box', x: 0, y: 0, origin: 'agent' }])
    const res = applyCanvasOps({
      doc,
      ops: [{ op: 'update_node', id: 'a', origin: 'operator' }],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'ORIGIN_NOT_ALLOWED' })
  })

  it('refuses even origin:"agent" — the server stamps it, the caller never asserts it', () => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [{ op: 'clear', origin: 'agent' }],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'ORIGIN_NOT_ALLOWED' })
  })

  it('a refused origin means NOTHING from the batch is applied', () => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [
        { op: 'add_node', shape: 'box', x: 0, y: 0, label: 'ok' },
        { op: 'add_node', shape: 'box', x: 9, y: 9, origin: 'operator' }
      ],
      mintId: counterMinter()
    })
    expect(res.ok).toBe(false)
  })
})

// ----------------------------------------------- U5-5: the shape catalog -----

describe('U5-5 — the ACK carries the catalog; an unknown shape is refused listing it', () => {
  it('refuses an unknown shape by name, listing every valid one', () => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [{ op: 'add_node', shape: 'hexagon', x: 0, y: 0 }],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'UNKNOWN_SHAPE' })
    if (res.ok) return
    expect(res.error).toContain('"hexagon"')
    for (const name of canvasShapeNames()) expect(res.error).toContain(name)
  })

  it('refuses an unregistered harnu/ shape — a namespace is not a licence', () => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [{ op: 'add_node', shape: 'harnu/not-a-thing', x: 0, y: 0 }],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'UNKNOWN_SHAPE' })
  })

  it('still READS the legacy capy/mockup-card shape name, and the catalog never advertises it (AC-3)', () => {
    expect(canvasShapeNames()).not.toContain('capy/mockup-card')
    expect(canvasShapeSpec('capy/mockup-card')).toBe(canvasShapeSpec('harnu/mockup-card'))
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [{ op: 'add_node', shape: 'capy/mockup-card', x: 0, y: 0 }],
      mintId: counterMinter()
    })
    expect(res.ok).toBe(true)
    expect(LEGACY_CANVAS_SHAPE_NAMES).toEqual({ 'capy/mockup-card': 'harnu/mockup-card' })
  })

  it.each([
    ['ellipse', { width: 132, height: 64 }],
    ['diamond', { width: 132, height: 80 }]
  ])(
    'T536 U2 — %s is a prop-less built-in: added as agent, sized, advertised in the ACK',
    (shape, size) => {
      const res = applyCanvasOps({
        doc: docWith(),
        ops: [{ op: 'add_node', shape, x: 5, y: 6, label: 'Decide' }],
        mintId: counterMinter()
      })
      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.doc.nodes[0]).toEqual({
        id: 'n-0',
        shape,
        x: 5,
        y: 6,
        ...size,
        label: 'Decide',
        origin: 'agent'
      })
      expect(canvasShapeCatalogAck().find((s) => s.name === shape)?.defaultSize).toEqual(size)
      expect(canvasShapeSpec(shape)?.props).toEqual([])
    }
  )

  it.each(['ellipse', 'diamond'])('T536 U2 — props on %s are BAD_PROPS', (shape) => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [{ op: 'add_node', shape, x: 0, y: 0, props: { x: 1 } }],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
  })

  it('T536 U2 — update_node cannot change a diamond into another shape (`shape` is BAD_ARGS)', () => {
    const doc = docWith([{ id: 'd', shape: 'diamond', x: 0, y: 0, origin: 'agent' }])
    const res = applyCanvasOps({
      doc,
      ops: [{ op: 'update_node', id: 'd', shape: 'ellipse' }],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'BAD_ARGS' })
  })

  it('accepts every name the catalog advertises', () => {
    for (const name of canvasShapeNames()) {
      // A frame takes no position, only the nodes it goes around.
      const res = applyCanvasOps({
        doc: docWith([{ id: 'a', shape: 'box', x: 0, y: 0, origin: 'agent' }]),
        ops: [
          name === 'frame'
            ? { op: 'add_node', shape: name, props: { around: ['a'] } }
            : { op: 'add_node', shape: name, x: 0, y: 0 }
        ],
        mintId: counterMinter()
      })
      expect(res.ok, `shape ${name}`).toBe(true)
    }
  })
})

// -------------------------------------- U5-2: every §8.3 rule, no partial ----

describe('U5-2 — §8.3 rules refuse with their documented code', () => {
  it('rule 4 — an empty ops array is BAD_ARGS', () => {
    expect(applyCanvasOps({ doc: docWith(), ops: [], mintId: counterMinter() })).toMatchObject({
      ok: false,
      code: 'BAD_ARGS'
    })
  })

  it(`rule 4 — more than ${MAX_CANVAS_OPS_PER_CALL} ops is BAD_ARGS`, () => {
    const ops = Array.from({ length: MAX_CANVAS_OPS_PER_CALL + 1 }, () => ({
      op: 'add_node',
      shape: 'box',
      x: 0,
      y: 0
    }))
    expect(applyCanvasOps({ doc: docWith(), ops, mintId: counterMinter() })).toMatchObject({
      ok: false,
      code: 'BAD_ARGS'
    })
  })

  it(`rule 4 — exactly ${MAX_CANVAS_OPS_PER_CALL} ops is accepted`, () => {
    const ops = Array.from({ length: MAX_CANVAS_OPS_PER_CALL }, (_, i) => ({
      op: 'add_node',
      shape: 'box',
      x: i,
      y: 0
    }))
    expect(applyCanvasOps({ doc: docWith(), ops, mintId: counterMinter() }).ok).toBe(true)
  })

  it('rule 4 — a non-array ops payload is BAD_ARGS', () => {
    expect(
      applyCanvasOps({ doc: docWith(), ops: { op: 'clear' }, mintId: counterMinter() })
    ).toMatchObject({ ok: false, code: 'BAD_ARGS' })
  })

  it('an unknown op name is BAD_ARGS and lists the seven', () => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [{ op: 'add_frame' }],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'BAD_ARGS' })
    if (!res.ok) for (const name of CANVAS_OP_NAMES) expect(res.error).toContain(name)
  })

  it('an undeclared key on an op is BAD_ARGS — a typo is never silently ignored', () => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [{ op: 'add_node', shape: 'box', x: 0, y: 0, colour: 'red' }],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'BAD_ARGS' })
    if (!res.ok) expect(res.error).toContain('"colour"')
  })

  it('rule 6 — a prop the shape does not declare is BAD_PROPS, listing what it reads', () => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [
        { op: 'add_node', shape: 'image', x: 0, y: 0, props: { src: 'assets/a.png', href: 'x' } }
      ],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    if (!res.ok) {
      expect(res.error).toContain('"href"')
      expect(res.error).toContain('src')
    }
  })

  it('rule 6 — a declared prop is stored', () => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [{ op: 'add_node', shape: 'image', x: 0, y: 0, props: { src: 'assets/a.png' } }],
      mintId: counterMinter()
    })
    expect(res.ok && res.doc.nodes[0].props).toEqual({ src: 'assets/a.png' })
  })

  it('rule 6 — a shape that declares no props refuses any prop at all', () => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [{ op: 'add_node', shape: 'box', x: 0, y: 0, props: { src: 'x' } }],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
  })

  it('rule 6 — non-object props are BAD_PROPS', () => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [{ op: 'add_node', shape: 'box', x: 0, y: 0, props: 'nope' }],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
  })

  it('rule 6 — update_node validates props against the node’s OWN shape', () => {
    const doc = docWith([{ id: 'i', shape: 'image', x: 0, y: 0, origin: 'agent' }])
    expect(
      applyCanvasOps({
        doc,
        ops: [{ op: 'update_node', id: 'i', props: { src: 'assets/b.png' } }],
        mintId: counterMinter()
      }).ok
    ).toBe(true)
    expect(
      applyCanvasOps({
        doc,
        ops: [{ op: 'update_node', id: 'i', props: { title: 'x' } }],
        mintId: counterMinter()
      })
    ).toMatchObject({ ok: false, code: 'BAD_PROPS' })
  })

  it.each([
    ['x', Number.NaN],
    ['y', Number.POSITIVE_INFINITY],
    ['x', '10'],
    ['width', 0],
    ['height', -40],
    ['width', Number.NaN]
  ])('rule 7 — %s = %p is BAD_GEOMETRY', (field, value) => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [{ op: 'add_node', shape: 'box', x: 0, y: 0, [field]: value }],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'BAD_GEOMETRY' })
  })

  it('rule 7 — geometry is checked on update_node too', () => {
    const doc = docWith([{ id: 'a', shape: 'box', x: 0, y: 0, origin: 'agent' }])
    expect(
      applyCanvasOps({
        doc,
        ops: [{ op: 'update_node', id: 'a', width: -1 }],
        mintId: counterMinter()
      })
    ).toMatchObject({ ok: false, code: 'BAD_GEOMETRY' })
  })

  it('rule 8 — add_edge to a node that does not exist is UNKNOWN_ID', () => {
    const doc = docWith([{ id: 'a', shape: 'box', x: 0, y: 0, origin: 'agent' }])
    expect(
      applyCanvasOps({
        doc,
        ops: [{ op: 'add_edge', source: 'a', target: 'ghost' }],
        mintId: counterMinter()
      })
    ).toMatchObject({ ok: false, code: 'UNKNOWN_ID' })
  })

  it.each(['update_node', 'remove_node'])('rule 8 — %s on an unknown id is UNKNOWN_ID', (op) => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [{ op, id: 'nope', ...(op === 'update_node' ? { label: 'x' } : {}) }],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'UNKNOWN_ID' })
  })

  it.each(['update_edge', 'remove_edge'])('rule 8 — %s on an unknown id is UNKNOWN_ID', (op) => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [{ op, id: 'nope', ...(op === 'update_edge' ? { label: 'x' } : {}) }],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'UNKNOWN_ID' })
  })

  it('rule 8 — an edge id is not a node id (the two namespaces do not cross)', () => {
    const doc = docWith(
      [
        { id: 'a', shape: 'box', x: 0, y: 0, origin: 'agent' },
        { id: 'b', shape: 'box', x: 1, y: 1, origin: 'agent' }
      ],
      [{ id: 'e1', source: 'a', target: 'b', origin: 'agent' }]
    )
    expect(
      applyCanvasOps({ doc, ops: [{ op: 'remove_node', id: 'e1' }], mintId: counterMinter() })
    ).toMatchObject({ ok: false, code: 'UNKNOWN_ID' })
  })

  it('rule 10 — a label over the cap is LABEL_TOO_LONG (U1’s rule, mapped)', () => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [
        { op: 'add_node', shape: 'box', x: 0, y: 0, label: 'x'.repeat(MAX_CANVAS_LABEL_CHARS + 1) }
      ],
      mintId: counterMinter()
    })
    expect(res).toMatchObject({ ok: false, code: 'LABEL_TOO_LONG' })
  })

  it('rule 10 — a label exactly at the cap is accepted', () => {
    const res = applyCanvasOps({
      doc: docWith(),
      ops: [
        { op: 'add_node', shape: 'box', x: 0, y: 0, label: 'x'.repeat(MAX_CANVAS_LABEL_CHARS) }
      ],
      mintId: counterMinter()
    })
    expect(res.ok).toBe(true)
  })

  it('an update needs at least one field to change', () => {
    const doc = docWith([{ id: 'a', shape: 'box', x: 0, y: 0, origin: 'agent' }])
    expect(
      applyCanvasOps({ doc, ops: [{ op: 'update_node', id: 'a' }], mintId: counterMinter() })
    ).toMatchObject({ ok: false, code: 'BAD_ARGS' })
  })

  it('every core deny code maps to a verb code (no unmapped refusal)', () => {
    const codes = [
      'invalid-path',
      'outside-roots',
      'not-found',
      'too-large',
      'read-failed',
      'write-failed',
      'parse-failed',
      'schema-unsupported',
      'invalid-document',
      'missing-origin',
      'invalid-origin',
      'duplicate-id',
      'dangling-edge',
      'too-many-nodes',
      'too-many-edges',
      'label-too-long'
    ] as const
    for (const c of codes) expect(typeof canvasVerbCode(c)).toBe('string')
    expect(canvasVerbCode('schema-unsupported')).toBe('SCHEMA_UNSUPPORTED')
  })
})

// ------------------------------------------------- rule 11: image sources ----

describe('§8.3 rule 11 — image sources use the board’s jail verbatim', () => {
  const FOLDER = '/repo'

  it('accepts a source inside the folder and names the destination server-side', () => {
    const res = planCanvasAssets('board', [`${FOLDER}/shot.png`], homedir(), FOLDER)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.assets[0]).toMatchObject({ filename: 'board-1.png', ext: '.png' })
  })

  it('accepts a source under ~/.claude/image-cache/', () => {
    const res = planCanvasAssets(
      'board',
      [join(homedir(), '.claude', 'image-cache', 'abc', 'x.png')],
      homedir(),
      FOLDER
    )
    expect(res.ok).toBe(true)
  })

  it('refuses a source elsewhere on the machine (SOURCE_NOT_ALLOWED)', () => {
    expect(planCanvasAssets('board', ['/etc/ssh/id_rsa.png'], homedir(), FOLDER)).toMatchObject({
      ok: false,
      code: 'SOURCE_NOT_ALLOWED'
    })
  })

  it('refuses a non-image extension (SOURCE_NOT_IMAGE)', () => {
    expect(planCanvasAssets('board', [`${FOLDER}/secrets.env`], homedir(), FOLDER)).toMatchObject({
      ok: false,
      code: 'SOURCE_NOT_IMAGE'
    })
  })

  it(`refuses more than ${MAX_CANVAS_IMAGES_PER_CALL} per call`, () => {
    const many = Array.from(
      { length: MAX_CANVAS_IMAGES_PER_CALL + 1 },
      (_, i) => `${FOLDER}/s${i}.png`
    )
    expect(planCanvasAssets('board', many, homedir(), FOLDER)).toMatchObject({
      ok: false,
      code: 'BAD_ARGS'
    })
  })

  it('validates ALL sources before returning any — one bad source rejects the batch', () => {
    const res = planCanvasAssets(
      'board',
      [`${FOLDER}/ok.png`, '/etc/passwd.png'],
      homedir(),
      FOLDER
    )
    expect(res.ok).toBe(false)
  })

  it('numbers destinations from 1, in call order', () => {
    const res = planCanvasAssets('plan', [`${FOLDER}/a.png`, `${FOLDER}/b.jpg`], homedir(), FOLDER)
    expect(res.ok && res.assets.map((a) => a.filename)).toEqual(['plan-1.png', 'plan-2.jpg'])
  })
})

// ----------------------------- U5-2: NO PARTIAL APPLY, proven against disk ---

describe('U5-2 — no partial apply: the FILE is byte-identical after a rejected batch', () => {
  let dir: string
  let canvasPath: string

  const SEED: CanvasDocument = {
    capycanvas: 1,
    meta: { title: 'Seed', createdAt: NOW, updatedAt: NOW },
    nodes: [
      {
        id: 'human-1',
        shape: 'box',
        x: 0,
        y: 0,
        width: 120,
        height: 40,
        label: 'mine',
        origin: 'operator'
      }
    ],
    edges: []
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(realTmpdir(), 'harnu-draw-canvas-'))
    ;(globalThis as Record<string, unknown>).__TEST_ROOT__ = dir
    const resolved = resolveCanvasWritePath(dir)
    if (!resolved.ok) throw new Error('fixture path refused')
    canvasPath = resolved.path
    mkdirSync(join(dir, '.harnu', 'out', 'canvas'), { recursive: true })
    writeFileSync(canvasPath, serializeCanvasDocument(SEED), 'utf8')
    __resetCanvasWatchStateForTests()
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    delete (globalThis as Record<string, unknown>).__TEST_ROOT__
  })

  /** The shell's exact sequence: read → apply → write. */
  async function drawCanvas(
    ops: unknown[]
  ): Promise<{ ok: boolean; code?: string; nodeCount?: number }> {
    const read = await readCanvasFile(canvasPath)
    if (!read.ok) return { ok: false, code: canvasVerbCode(read.code) }
    const applied = applyCanvasOps({ doc: read.doc, ops, mintId: counterMinter() })
    if (!applied.ok) return { ok: false, code: applied.code }
    const written = await writeCanvasFile(canvasPath, applied.doc)
    if (!written.ok) return { ok: false, code: canvasVerbCode(written.code) }
    return { ok: true, nodeCount: applied.doc.nodes.length }
  }

  it('20 ops with an invalid 17th leave the file EXACTLY as it was', async () => {
    const before = readFileSync(canvasPath)
    const ops: unknown[] = Array.from({ length: 20 }, (_, i) => ({
      op: 'add_node',
      shape: 'box',
      x: i * 10,
      y: 0,
      label: `n${i}`
    }))
    // op 17 (index 16) names a shape that does not exist.
    ops[16] = { op: 'add_node', shape: 'hexagon', x: 0, y: 0 }

    const res = await drawCanvas(ops)
    expect(res).toMatchObject({ ok: false, code: 'UNKNOWN_SHAPE' })
    // Not "16 ops applied" — nothing applied. Bytes, not a count.
    expect(readFileSync(canvasPath).equals(before)).toBe(true)
  })

  it('a rejected batch never touches the operator’s node', async () => {
    const before = readFileSync(canvasPath)
    const res = await drawCanvas([
      { op: 'update_node', id: 'human-1', label: 'renamed by the agent' },
      { op: 'remove_node', id: 'does-not-exist' }
    ])
    expect(res).toMatchObject({ ok: false, code: 'UNKNOWN_ID' })
    expect(readFileSync(canvasPath).equals(before)).toBe(true)
  })

  it('a caller-supplied origin mid-batch leaves the file untouched', async () => {
    const before = readFileSync(canvasPath)
    const res = await drawCanvas([
      { op: 'add_node', shape: 'box', x: 0, y: 0, label: 'fine' },
      { op: 'add_node', shape: 'box', x: 50, y: 0, origin: 'operator' }
    ])
    expect(res).toMatchObject({ ok: false, code: 'ORIGIN_NOT_ALLOWED' })
    expect(readFileSync(canvasPath).equals(before)).toBe(true)
  })

  it('a VALID batch does write, and stamps every new element origin "agent"', async () => {
    const res = await drawCanvas([
      { op: 'add_node', shape: 'box', x: 0, y: 100, label: 'Reader' },
      { op: 'add_node', shape: 'box', x: 200, y: 100, label: 'Writer' },
      { op: 'add_edge', source: 'n-0', target: 'n-1', label: 'writes' }
    ])
    expect(res.ok).toBe(true)
    const after = JSON.parse(readFileSync(canvasPath, 'utf8')) as CanvasDocument
    expect(after.nodes.map((n) => n.origin)).toEqual(['operator', 'agent', 'agent'])
    expect(after.edges).toHaveLength(1)
    expect(after.edges[0].origin).toBe('agent')
  })

  it('clear on the real file keeps the operator node and drops the agent ones', async () => {
    await drawCanvas([
      { op: 'add_node', shape: 'box', x: 0, y: 100, label: 'A' },
      { op: 'add_node', shape: 'box', x: 90, y: 100, label: 'B' }
    ])
    const res = await drawCanvas([{ op: 'clear' }])
    expect(res.ok).toBe(true)
    const after = JSON.parse(readFileSync(canvasPath, 'utf8')) as CanvasDocument
    expect(after.nodes.map((n) => n.id)).toEqual(['human-1'])
  })

  it('rule 3 — an unknown schema major refuses with SCHEMA_UNSUPPORTED and writes nothing', async () => {
    writeFileSync(canvasPath, JSON.stringify({ capycanvas: 99, nodes: [], edges: [] }), 'utf8')
    const before = readFileSync(canvasPath)
    const res = await drawCanvas([{ op: 'add_node', shape: 'box', x: 0, y: 0 }])
    expect(res).toMatchObject({ ok: false, code: 'SCHEMA_UNSUPPORTED' })
    expect(readFileSync(canvasPath).equals(before)).toBe(true)
  })

  it('rule 2 — the confined writer refuses a path outside the known roots', async () => {
    const outside = join(realTmpdir(), 'not-a-known-root.harnucanvas.json')
    const res = await writeCanvasFile(outside, emptyCanvasDocument(NOW))
    expect(res).toMatchObject({ ok: false, code: 'outside-roots' })
  })

  it('repeated identical writes produce byte-identical files (a Save is a minimal diff)', async () => {
    await drawCanvas([{ op: 'add_node', shape: 'box', x: 0, y: 0, label: 'once' }])
    const first = readFileSync(canvasPath)
    const read = await readCanvasFile(canvasPath)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    await writeCanvasFile(canvasPath, read.doc)
    expect(readFileSync(canvasPath).equals(first)).toBe(true)
  })
})

// ------------------------------------------------- T536 U3: node style -------

describe('T536 U3 — node style', () => {
  const styleKeysOf = (name: string): string[] => Object.keys(canvasShapeSpec(name)!.style)

  function run(
    ops: Record<string, unknown>[],
    doc: CanvasDocument = docWith()
  ): ReturnType<typeof applyCanvasOps> {
    return applyCanvasOps({ doc, ops, mintId: counterMinter() })
  }

  function styledNode(
    props: Record<string, unknown> | undefined,
    shape = 'box'
  ): CanvasDocument['nodes'][number] {
    return {
      id: 's',
      shape,
      x: 0,
      y: 0,
      origin: 'operator',
      ...(props === undefined ? {} : { props })
    }
  }

  it('the catalog: every shape lists a subset of the style keys, in order, with the table values', () => {
    for (const spec of CANVAS_SHAPE_CATALOG) {
      const keys = Object.keys(spec.style)
      const expected = CANVAS_STYLE_KEYS.filter((k) => keys.includes(k))
      expect(keys, spec.name).toEqual(expected)
      for (const k of keys) {
        expect(spec.style[k as keyof typeof spec.style], `${spec.name}.${k}`).toEqual(
          CANVAS_STYLE_VALUES[k as keyof typeof CANVAS_STYLE_VALUES]
        )
      }
      expect(spec.props, spec.name).not.toContain('style')
    }
  })

  it('the catalog: which shape takes which keys (design.md §6 Node styles)', () => {
    // `line` and the two heads are the arrow's own keys: no shape takes them. Canvas shapes S-3:
    // `motion` moves the border of the three drawn shapes, so they share it with arrows.
    const all = CANVAS_STYLE_KEYS.filter((k) => !['line', 'startHead', 'endHead'].includes(k))
    expect(styleKeysOf('box')).toEqual(all)
    expect(styleKeysOf('frame')).toEqual(['tone'])
    expect(styleKeysOf('ellipse')).toEqual(all.filter((k) => k !== 'corners'))
    expect(styleKeysOf('diamond')).toEqual(all.filter((k) => k !== 'corners'))
    expect(styleKeysOf('text')).toEqual(['tone', 'fontSize', 'align', 'opacity'])
    expect(styleKeysOf('image')).toEqual(['opacity'])
    expect(canvasShapeSpec('harnu/mockup-card')!.style).toEqual({})
  })

  it('the table: every default is a member of its value list', () => {
    for (const k of CANVAS_STYLE_KEYS) {
      expect(CANVAS_STYLE_VALUES[k], k).toContain(CANVAS_STYLE_DEFAULTS[k])
    }
  })

  it('add_node stores the style under props, stamped agent', () => {
    const res = run([
      { op: 'add_node', shape: 'box', x: 0, y: 0, style: { tone: 'green', stroke: 'dashed' } }
    ])
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.nodes[0].props).toEqual({ style: { tone: 'green', stroke: 'dashed' } })
    expect(res.doc.nodes[0].origin).toBe('agent')
  })

  it('add_node refuses a value outside the key list, listing the six tones, and returns no doc', () => {
    const res = run([{ op: 'add_node', shape: 'box', x: 0, y: 0, style: { tone: 'pink' } }])
    expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    if (res.ok) return
    for (const t of ['default', 'accent', 'green', 'amber', 'red', 'blue', 'purple', 'muted']) {
      expect(res.error).toContain(t)
    }
    expect('doc' in res).toBe(false)
  })

  it('add_node refuses a key the shape does not take, naming the keys it takes', () => {
    const res = run([{ op: 'add_node', shape: 'ellipse', x: 0, y: 0, style: { corners: 'sharp' } }])
    expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    if (res.ok) return
    expect(res.error).toContain('"corners"')
    expect(res.error).toContain('tone, stroke, strokeWidth, fontSize, align, opacity, motion')
  })

  it('a shape with no style table says it takes no style', () => {
    const res = run([
      { op: 'add_node', shape: 'harnu/mockup-card', x: 0, y: 0, style: { tone: 'red' } }
    ])
    expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    if (res.ok) return
    expect(res.error).toContain('takes no style')
  })

  it('opacity is a JSON number from the list: 50 is ok, "50" and 40 are BAD_PROPS', () => {
    const ok = run([{ op: 'add_node', shape: 'image', x: 0, y: 0, style: { opacity: 50 } }])
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.doc.nodes[0].props).toEqual({ style: { opacity: 50 } })
    for (const bad of ['50', 40]) {
      const res = run([{ op: 'add_node', shape: 'image', x: 0, y: 0, style: { opacity: bad } }])
      expect(res, String(bad)).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    }
  })

  it('a style inside props is refused and pointed at the style field', () => {
    const res = run([
      { op: 'add_node', shape: 'box', x: 0, y: 0, props: { style: { tone: 'red' } } }
    ])
    expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    if (res.ok) return
    expect(res.error).toContain('"style" field')
  })

  it('style must be a non-empty plain object', () => {
    expect(run([{ op: 'add_node', shape: 'box', x: 0, y: 0, style: {} }])).toMatchObject({
      ok: false,
      code: 'BAD_ARGS'
    })
    expect(run([{ op: 'add_node', shape: 'box', x: 0, y: 0, style: 'red' }])).toMatchObject({
      ok: false,
      code: 'BAD_PROPS'
    })
    expect(run([{ op: 'add_node', shape: 'box', x: 0, y: 0, style: ['red'] }])).toMatchObject({
      ok: false,
      code: 'BAD_PROPS'
    })
  })

  it('update_node with only style merges per key, and counts as a change', () => {
    const doc = docWith([styledNode({ style: { tone: 'green' } })])
    const res = run([{ op: 'update_node', id: 's', style: { stroke: 'dotted' } }], doc)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.nodes[0].props).toEqual({ style: { tone: 'green', stroke: 'dotted' } })
  })

  it('update_node style null removes the key; the last key out removes style and props', () => {
    const doc = docWith([styledNode({ style: { tone: 'green' } })])
    const res = run([{ op: 'update_node', id: 's', style: { tone: null } }], doc)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect('props' in res.doc.nodes[0]).toBe(false)
  })

  it('update_node writing the default value removes the key (a reset equals never styled)', () => {
    const doc = docWith([styledNode({ style: { tone: 'green', stroke: 'dashed' } })])
    const res = run([{ op: 'update_node', id: 's', style: { tone: 'default' } }], doc)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.nodes[0].props).toEqual({ style: { stroke: 'dashed' } })

    const add = run([{ op: 'add_node', shape: 'box', x: 0, y: 0, style: { tone: 'default' } }])
    expect(add.ok).toBe(true)
    if (add.ok) expect('props' in add.doc.nodes[0]).toBe(false)
  })

  it.each([
    ['constructor', { constructor: 'x' }],
    ['toString', { toString: null }],
    ['hasOwnProperty', { hasOwnProperty: 'x' }],
    ['__proto__', JSON.parse('{"__proto__":"x"}')]
  ])('an inherited property name (%s) is an undeclared style key, never a throw', (_n, style) => {
    const add = run([{ op: 'add_node', shape: 'box', x: 0, y: 0, style }])
    expect(add).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    expect('doc' in add).toBe(false)
    if (!add.ok) expect(add.error).toContain('takes')

    const noStyle = run([{ op: 'add_node', shape: 'harnu/mockup-card', x: 0, y: 0, style }])
    expect(noStyle).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    if (!noStyle.ok) expect(noStyle.error).toContain('takes no style')

    const upd = run([{ op: 'update_node', id: 's', style }], docWith([styledNode(undefined)]))
    expect(upd).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    expect('doc' in upd).toBe(false)
  })

  it('a file whose style already holds __proto__ / constructor keys survives a merge intact', () => {
    const fileStyle = JSON.parse('{"__proto__":{"x":1},"constructor":"c","tone":"green"}')
    const doc = docWith([styledNode({ style: fileStyle })])
    const res = run([{ op: 'update_node', id: 's', style: { tone: 'red' } }], doc)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const out = (res.doc.nodes[0].props as { style: Record<string, unknown> }).style
    expect(Object.keys(out).sort()).toEqual(['__proto__', 'constructor', 'tone'])
    expect(out.tone).toBe('red')
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
  })

  it('update_node refusals return no doc (no partial apply)', () => {
    const doc = docWith([styledNode({ style: { tone: 'green' } })])
    const res = run([{ op: 'update_node', id: 's', style: { tone: 'pink' } }], doc)
    expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    expect('doc' in res).toBe(false)
  })

  it('update_node keeps keys the file holds that this build does not know', () => {
    const doc = docWith([styledNode({ style: { glow: true, tone: 'green' } })])
    const res = run([{ op: 'update_node', id: 's', style: { tone: 'red' } }], doc)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.nodes[0].props).toEqual({ style: { glow: true, tone: 'red' } })
  })

  it('update_node props replace keeps the existing style (Review Focus 2)', () => {
    const doc = docWith([styledNode({ src: 'assets/a.png', style: { opacity: 50 } }, 'image')])
    const res = run([{ op: 'update_node', id: 's', props: { src: 'assets/b.png' } }], doc)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.nodes[0].props).toEqual({ src: 'assets/b.png', style: { opacity: 50 } })

    const both = run(
      [{ op: 'update_node', id: 's', props: { src: 'assets/b.png' }, style: { opacity: null } }],
      doc
    )
    expect(both.ok).toBe(true)
    if (!both.ok) return
    expect(both.doc.nodes[0].props).toEqual({ src: 'assets/b.png' })
  })

  it("update_node validates style against the node's own shape", () => {
    const doc = docWith([styledNode(undefined, 'image')])
    const res = run([{ op: 'update_node', id: 's', style: { tone: 'red' } }], doc)
    expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
  })

  it('does not mutate the input document', () => {
    const doc = docWith([styledNode({ style: { tone: 'green' } })])
    const before = JSON.stringify(doc)
    run([{ op: 'update_node', id: 's', style: { tone: 'red' } }], doc)
    expect(JSON.stringify(doc)).toBe(before)
  })

  it("the ACK catalog carries each shape's style table", () => {
    const ack = canvasShapeCatalogAck()
    const box = ack.find((s) => s.name === 'box')!
    expect(box.style.tone).toEqual([
      'default',
      'accent',
      'green',
      'amber',
      'red',
      'blue',
      'purple',
      'muted'
    ])
    expect(box.style.opacity).toEqual([25, 50, 75, 100])
    expect(ack.find((s) => s.name === 'harnu/mockup-card')!.style).toEqual({})
  })
})

// ------------------------------------------------ T536 U5: edge style ---------

describe('T536 U5 — edge style', () => {
  function run(
    ops: Record<string, unknown>[],
    doc: CanvasDocument = docWith()
  ): ReturnType<typeof applyCanvasOps> {
    return applyCanvasOps({ doc, ops, mintId: counterMinter() })
  }

  const ENDS: CanvasDocument['nodes'] = [
    { id: 'a', shape: 'box', x: 0, y: 0, origin: 'operator' },
    { id: 'b', shape: 'box', x: 200, y: 0, origin: 'operator' }
  ]

  function docWithEdge(props: Record<string, unknown> | undefined): CanvasDocument {
    return docWith(ENDS, [
      {
        id: 'e1',
        source: 'a',
        target: 'b',
        origin: 'operator',
        ...(props === undefined ? {} : { props })
      }
    ])
  }

  it('add_edge stores the style under props, stamped agent', () => {
    const res = run(
      [{ op: 'add_edge', source: 'a', target: 'b', style: { tone: 'green', stroke: 'dashed' } }],
      docWith(ENDS)
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.edges[0].props).toEqual({ style: { tone: 'green', stroke: 'dashed' } })
    expect(res.doc.edges[0].origin).toBe('agent')
  })

  it('add_edge without style writes no props; a default-valued style writes none either', () => {
    const plain = run([{ op: 'add_edge', source: 'a', target: 'b' }], docWith(ENDS))
    expect(plain.ok).toBe(true)
    if (plain.ok) expect('props' in plain.doc.edges[0]).toBe(false)
    const reset = run(
      [{ op: 'add_edge', source: 'a', target: 'b', style: { tone: 'default', stroke: 'solid' } }],
      docWith(ENDS)
    )
    expect(reset.ok).toBe(true)
    if (reset.ok) expect('props' in reset.doc.edges[0]).toBe(false)
  })

  it('add_edge refuses accent (an arrow has no accent tone), listing the five edge tones', () => {
    const res = run(
      [{ op: 'add_edge', source: 'a', target: 'b', style: { tone: 'accent' } }],
      docWith(ENDS)
    )
    expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    if (res.ok) return
    expect(res.error).toContain(
      'style "tone" must be one of "default", "green", "amber", "red", "blue", "purple", "muted"'
    )
    expect('doc' in res).toBe(false)
  })

  it('add_edge refuses a node-only key, naming what an edge takes', () => {
    const res = run(
      [{ op: 'add_edge', source: 'a', target: 'b', style: { strokeWidth: 'bold' } }],
      docWith(ENDS)
    )
    expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    if (res.ok) return
    expect(res.error).toContain('an edge does not take style key')
    expect(res.error).toContain('"strokeWidth"')
    expect(res.error).toContain('it takes tone, stroke')
    expect('doc' in res).toBe(false)
  })

  it('add_edge refuses a bad stroke, an empty style and a non-object style, with no doc', () => {
    const wavy = run(
      [{ op: 'add_edge', source: 'a', target: 'b', style: { stroke: 'wavy' } }],
      docWith(ENDS)
    )
    expect(wavy).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    expect('doc' in wavy).toBe(false)
    const empty = run([{ op: 'add_edge', source: 'a', target: 'b', style: {} }], docWith(ENDS))
    expect(empty).toMatchObject({ ok: false, code: 'BAD_ARGS' })
    expect('doc' in empty).toBe(false)
    const str = run([{ op: 'add_edge', source: 'a', target: 'b', style: 'red' }], docWith(ENDS))
    expect(str).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    expect('doc' in str).toBe(false)
  })

  it('update_edge with only style merges per key, keeps other props, and counts as a change', () => {
    const doc = docWithEdge({ style: { tone: 'red' }, weight: 2 })
    const res = run([{ op: 'update_edge', id: 'e1', style: { stroke: 'dotted' } }], doc)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.edges[0].props).toEqual({
      style: { tone: 'red', stroke: 'dotted' },
      weight: 2
    })
  })

  it('update_edge style null removes the key; the last key out removes style and props', () => {
    const res = run(
      [{ op: 'update_edge', id: 'e1', style: { tone: null } }],
      docWithEdge({ style: { tone: 'red' } })
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect('props' in res.doc.edges[0]).toBe(false)
  })

  it('update_edge writing the default removes the key and keeps unrelated props', () => {
    const res = run(
      [{ op: 'update_edge', id: 'e1', style: { tone: 'default' } }],
      docWithEdge({ style: { tone: 'red' }, weight: 2 })
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.edges[0].props).toEqual({ weight: 2 })
  })

  it('update_edge keeps style keys the file holds that this build does not know', () => {
    const res = run(
      [{ op: 'update_edge', id: 'e1', style: { tone: 'amber' } }],
      docWithEdge({ style: { glow: 1, tone: 'red' } })
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.edges[0].props).toEqual({ style: { glow: 1, tone: 'amber' } })
  })

  it('update_edge refuses a bad value with no doc, leaving the input untouched', () => {
    const doc = docWithEdge({ style: { tone: 'red' } })
    const before = JSON.stringify(doc)
    const res = run([{ op: 'update_edge', id: 'e1', style: { tone: 'accent' } }], doc)
    expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    expect('doc' in res).toBe(false)
    expect(JSON.stringify(doc)).toBe(before)
  })

  it('update_edge refuses an empty, string, null or accent style, with the refusals update_node gives', () => {
    const doc = docWithEdge({ style: { tone: 'red' } })
    const empty = run([{ op: 'update_edge', id: 'e1', style: {} }], doc)
    expect(empty).toMatchObject({ ok: false, code: 'BAD_ARGS' })
    expect('doc' in empty).toBe(false)

    const str = run([{ op: 'update_edge', id: 'e1', style: 'red' }], doc)
    expect(str).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    expect('doc' in str).toBe(false)

    // `null` is not a style object: the same refusal update_node gives it.
    const nul = run([{ op: 'update_edge', id: 'e1', style: null }], doc)
    expect(nul).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    expect('doc' in nul).toBe(false)
    const node = run([{ op: 'update_node', id: 'a', style: null }], docWith(ENDS))
    expect(node).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    if (!nul.ok && !node.ok) {
      expect(nul.error.replace('ops[0]:', '')).toBe(node.error.replace('ops[0]:', ''))
    }

    const accent = run([{ op: 'update_edge', id: 'e1', style: { tone: 'accent' } }], doc)
    expect(accent).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    expect('doc' in accent).toBe(false)
    if (!accent.ok) {
      expect(accent.error).toContain(
        'style "tone" must be one of "default", "green", "amber", "red", "blue", "purple", "muted"'
      )
    }
  })

  it('update_edge with no field still says it needs one, and style counts', () => {
    const res = run([{ op: 'update_edge', id: 'e1' }], docWithEdge(undefined))
    expect(res).toMatchObject({ ok: false, code: 'BAD_ARGS' })
    const ok = run(
      [{ op: 'update_edge', id: 'e1', style: { tone: 'green' } }],
      docWithEdge(undefined)
    )
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.doc.edges[0].props).toEqual({ style: { tone: 'green' } })
  })

  it('update_edge on label alone leaves a styled edge props byte-equal', () => {
    const props = { style: { tone: 'red', stroke: 'dashed' }, weight: 2 }
    const res = run([{ op: 'update_edge', id: 'e1', label: 'x' }], docWithEdge(props))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(JSON.stringify(res.doc.edges[0].props)).toBe(JSON.stringify(props))
    expect(res.doc.edges[0].label).toBe('x')
  })

  it('a node still refuses a bad key with the exact text it always did (regression)', () => {
    const res = run([{ op: 'add_node', shape: 'ellipse', x: 0, y: 0, style: { corners: 'sharp' } }])
    expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    if (res.ok) return
    expect(res.error).toBe(
      'ops[0]: shape "ellipse" does not take style key "corners" — it takes tone, stroke, strokeWidth, fontSize, align, opacity, motion'
    )
  })

  it('canvasEdgeStyleAck mirrors CANVAS_EDGE_STYLE, and every value is one the node table knows', () => {
    expect(canvasEdgeStyleAck()).toEqual(CANVAS_EDGE_STYLE)
    expect(canvasEdgeStyleAck().tone).toEqual([
      'default',
      'green',
      'amber',
      'red',
      'blue',
      'purple',
      'muted'
    ])
    expect(canvasEdgeStyleAck().stroke).toEqual(['solid', 'dashed', 'dotted'])
    for (const [key, values] of Object.entries(CANVAS_EDGE_STYLE)) {
      const allowed = CANVAS_STYLE_VALUES[key as keyof typeof CANVAS_STYLE_VALUES]
      for (const v of values ?? []) expect(allowed, `${key}=${String(v)}`).toContain(v)
      expect(values, key).toContain(
        CANVAS_STYLE_DEFAULTS[key as keyof typeof CANVAS_STYLE_DEFAULTS]
      )
    }
  })
})

describe('T536 U4 — zIndex', () => {
  function run(
    ops: Record<string, unknown>[],
    doc: CanvasDocument = docWith()
  ): ReturnType<typeof applyCanvasOps> {
    return applyCanvasOps({ doc, ops, mintId: counterMinter() })
  }

  function stacked(zIndex?: number): CanvasDocument['nodes'][number] {
    return {
      id: 's',
      shape: 'image',
      x: 0,
      y: 0,
      origin: 'operator',
      ...(zIndex === undefined ? {} : { zIndex }),
      props: { src: 'assets/a.png' }
    }
  }

  it('add_node stores the zIndex as given, stamped agent', () => {
    const res = run([{ op: 'add_node', shape: 'box', x: 0, y: 0, zIndex: 3 }])
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.nodes[0].zIndex).toBe(3)
    expect(res.doc.nodes[0].origin).toBe('agent')
  })

  it('add_node without a zIndex writes no zIndex key', () => {
    const res = run([{ op: 'add_node', shape: 'box', x: 0, y: 0 }])
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect('zIndex' in res.doc.nodes[0]).toBe(false)
  })

  it.each([[0], [-1], [2.5], ['3'], [NaN], [Infinity]])(
    'refuses zIndex %j with BAD_ARGS naming zIndex, and returns no doc',
    (zIndex) => {
      for (const op of [
        { op: 'add_node', shape: 'box', x: 0, y: 0, zIndex },
        { op: 'update_node', id: 's', zIndex }
      ]) {
        const res = run([op], docWith([stacked()]))
        expect(res).toMatchObject({ ok: false, code: 'BAD_ARGS' })
        if (res.ok) continue
        expect(res.error).toContain('zIndex')
        expect('doc' in res).toBe(false)
      }
    }
  )

  it('update_node with only a zIndex is a valid change and touches nothing else', () => {
    const before = stacked()
    const res = run([{ op: 'update_node', id: 's', zIndex: 4 }], docWith([before]))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.nodes[0]).toEqual({ ...before, zIndex: 4 })
  })

  it('update_node zIndex null removes the field', () => {
    const res = run([{ op: 'update_node', id: 's', zIndex: null }], docWith([stacked(4)]))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect('zIndex' in res.doc.nodes[0]).toBe(false)
  })

  it('add_node refuses a null zIndex (there is nothing to remove)', () => {
    const res = run([{ op: 'add_node', shape: 'box', x: 0, y: 0, zIndex: null }])
    expect(res).toMatchObject({ ok: false, code: 'BAD_ARGS' })
    if (res.ok) return
    expect(res.error).toContain('zIndex')
  })

  it('a props replace keeps the zIndex (it is not a prop)', () => {
    const res = run(
      [{ op: 'update_node', id: 's', props: { src: 'assets/b.png' } }],
      docWith([stacked(5)])
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.doc.nodes[0].zIndex).toBe(5)
    expect(res.doc.nodes[0].props).toEqual({ src: 'assets/b.png' })
  })

  it('the serialized node places zIndex after origin and before props', () => {
    const res = run([{ op: 'update_node', id: 's', zIndex: 2 }], docWith([stacked()]))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const node = (JSON.parse(serializeCanvasDocument(res.doc)) as CanvasDocument).nodes[0]
    const keys = Object.keys(node)
    expect(keys.indexOf('zIndex')).toBe(keys.indexOf('origin') + 1)
    expect(keys.indexOf('props')).toBe(keys.indexOf('zIndex') + 1)
  })

  it('does not mutate the input document', () => {
    const doc = docWith([stacked(2)])
    const before = JSON.stringify(doc)
    run([{ op: 'update_node', id: 's', zIndex: 9 }], doc)
    expect(JSON.stringify(doc)).toBe(before)
  })
})

// ------------------------------------------ canvas map S-2: the board look ---

/** Run a batch on `doc`, failing the test if it is refused. */
function applied(ops: Record<string, unknown>[], doc: CanvasDocument = docWith()): CanvasDocument {
  const res = applyCanvasOps({ doc, ops, mintId: counterMinter() })
  if (!res.ok) throw new Error(`${res.code}: ${res.error}`)
  return res.doc
}
/** The refusal code of a batch, or `'ok'`; the input document is never touched. */
function refusal(ops: Record<string, unknown>[], doc: CanvasDocument = docWith()): string {
  const before = JSON.stringify(doc)
  const res = applyCanvasOps({ doc, ops, mintId: counterMinter() })
  expect(JSON.stringify(doc)).toBe(before)
  return res.ok ? 'ok' : res.code
}
const boxAt = (
  id: string,
  x: number,
  y: number,
  extra: Partial<CanvasDocument['nodes'][number]> = {}
): CanvasDocument['nodes'][number] => ({
  id,
  shape: 'box',
  x,
  y,
  width: 100,
  height: 40,
  origin: 'agent',
  ...extra
})
const frameOf = (doc: CanvasDocument, id?: string): CanvasDocument['nodes'][number] => {
  const found = doc.nodes.find((n) => n.shape === 'frame' && (id === undefined || n.id === id))
  if (!found) throw new Error('no frame')
  return found
}
const geometry = (n: CanvasDocument['nodes'][number]): number[] => [
  n.x,
  n.y,
  n.width ?? -1,
  n.height ?? -1
]

describe('frames follow their nodes', () => {
  const base = (): CanvasDocument => docWith([boxAt('a', 0, 0), boxAt('b', 300, 100)])
  const addFrame = { op: 'add_node', shape: 'frame', label: 'Build', props: { around: ['a', 'b'] } }

  it('sizes a frame around its nodes with 18px sides and bottom and 34px on top', () => {
    const doc = applied([addFrame], base())
    // a..b spans 0..400 × 0..140
    expect(geometry(frameOf(doc))).toEqual([-18, -34, 436, 192])
    expect(frameOf(doc).props?.around).toEqual(['a', 'b'])
    expect(frameOf(doc).label).toBe('Build')
  })

  it('follows a node a later call moves, and comes before every other node in the file', () => {
    const first = applied([addFrame], base())
    const moved = applied([{ op: 'update_node', id: 'b', x: 500, y: 200 }], first)
    expect(geometry(frameOf(moved))).toEqual([-18, -34, 636, 292])
    expect(moved.nodes.map((n) => n.shape)).toEqual(['frame', 'box', 'box'])
  })

  it('frames a node added in the same call, and keeps frames first after later adds', () => {
    const doc = applied([
      { op: 'add_node', shape: 'box', x: 10, y: 50 },
      { op: 'add_node', shape: 'frame', props: { around: ['n-0'] } },
      { op: 'add_node', shape: 'box', x: 900, y: 900 }
    ])
    // box default size is 132×52
    expect(geometry(frameOf(doc))).toEqual([-8, 16, 168, 104])
    expect(doc.nodes.map((n) => n.shape)).toEqual(['frame', 'box', 'box'])
    expect(JSON.parse(serializeCanvasDocument(doc)).nodes[0].shape).toBe('frame')
  })

  it('is recomputed by a call that does not mention it', () => {
    const stale = docWith([
      { ...boxAt('f', 0, 0), shape: 'frame', props: { around: ['a'] } },
      boxAt('a', 40, 60)
    ])
    const doc = applied([{ op: 'add_node', shape: 'box', x: 900, y: 900 }], stale)
    expect(geometry(frameOf(doc))).toEqual([22, 26, 136, 92])
  })

  it('never writes a zIndex on a frame', () => {
    const doc = applied([addFrame], base())
    expect('zIndex' in frameOf(doc)).toBe(false)
  })

  it('refuses a position, a size or a zIndex for a frame', () => {
    const doc = applied([addFrame], base())
    const id = frameOf(doc).id
    for (const field of ['x', 'y', 'width', 'height', 'zIndex']) {
      expect(refusal([{ ...addFrame, props: { around: ['a'] }, [field]: 5 }], base()), field).toBe(
        'BAD_ARGS'
      )
      expect(refusal([{ op: 'update_node', id, [field]: 5 }], doc), field).toBe('BAD_ARGS')
    }
  })

  it('refuses an arrow from or to a frame', () => {
    const doc = applied([addFrame], base())
    const id = frameOf(doc).id
    expect(refusal([{ op: 'add_edge', source: 'a', target: id }], doc)).toBe('BAD_ARGS')
    expect(refusal([{ op: 'add_edge', source: id, target: 'a' }], doc)).toBe('BAD_ARGS')
  })

  it('lets a frame be renamed and toned, keeping its nodes', () => {
    const doc = applied([addFrame], base())
    const next = applied(
      [{ op: 'update_node', id: frameOf(doc).id, label: 'Ship', style: { tone: 'blue' } }],
      doc
    )
    expect(frameOf(next).label).toBe('Ship')
    expect(frameOf(next).props).toEqual({ around: ['a', 'b'], style: { tone: 'blue' } })
  })

  it('takes a tone and no other style', () => {
    expect(refusal([{ ...addFrame, style: { stroke: 'dotted' } }], base())).toBe('BAD_PROPS')
  })

  it('drops a removed node from around, and keeps its size when none is left', () => {
    const doc = applied([addFrame], base())
    const one = applied([{ op: 'remove_node', id: 'b' }], doc)
    expect(frameOf(one).props?.around).toEqual(['a'])
    expect(geometry(frameOf(one))).toEqual([-18, -34, 136, 92])
    const none = applied([{ op: 'remove_node', id: 'a' }], one)
    expect(frameOf(none).props?.around).toEqual([])
    expect(geometry(frameOf(none))).toEqual([-18, -34, 136, 92])
  })

  it('clear removes a frame the agent drew', () => {
    const doc = applied([addFrame], base())
    expect(applied([{ op: 'clear' }], doc).nodes).toEqual([])
  })
})

describe('refuses a wrong look', () => {
  const box = { op: 'add_node', shape: 'box', x: 0, y: 0 }

  it('takes an icon from the list and a one-line subtitle', () => {
    const doc = applied([{ ...box, props: { icon: 'rocket', subtitle: 'ships it' } }])
    expect(doc.nodes[0].props).toEqual({ icon: 'rocket', subtitle: 'ships it' })
  })

  it('lists the 30 icons on the box entry of the catalog, and on no other', () => {
    const ack = canvasShapeCatalogAck() as { name: string; icons?: readonly string[] }[]
    expect(ack.find((e) => e.name === 'box')?.icons).toEqual(
      (
        'target flag play split merge repeat code terminal test-tube bug wrench package ' +
        'git-branch rocket file-text folder database server cloud globe search shield-check ' +
        'clock lightbulb triangle-alert circle-question-mark message-square user users bot'
      ).split(' ')
    )
    expect(ack.filter((e) => e.icons !== undefined).map((e) => e.name)).toEqual(['box'])
  })

  it('refuses an icon outside the list and a subtitle that is not text, writing nothing', () => {
    for (const props of [
      { icon: 'unicorn' },
      { icon: 3 },
      { subtitle: 7 },
      { subtitle: ['a'] },
      { subtitle: null }
    ]) {
      expect(refusal([{ ...box, props }]), JSON.stringify(props)).toBe('BAD_PROPS')
    }
    // All-or-nothing: the good op before it is not applied either (`refusal` checks the input).
    expect(refusal([box, { ...box, props: { icon: 'unicorn' } }])).toBe('BAD_PROPS')
  })

  it('stores center beside an icon, where left is the default, and nowhere else', () => {
    const centred = { align: 'center' }
    const doc = applied([
      { ...box, props: { icon: 'bug' }, style: centred },
      { ...box, x: 300, style: centred }
    ])
    expect(doc.nodes[0].props).toEqual({ icon: 'bug', style: centred })
    expect(doc.nodes[1].props).toBeUndefined()
  })

  it('refuses icon and subtitle on a shape that is not a box', () => {
    expect(refusal([{ ...box, shape: 'ellipse', props: { icon: 'bug' } }])).toBe('BAD_PROPS')
  })

  it('leaves a subtitle on another shape that reads one as it was', () => {
    // The text rule is a box's: the mockup card declared `subtitle` before boxes had one.
    const doc = applied([{ ...box, shape: 'harnu/mockup-card', props: { subtitle: 7 } }])
    expect(doc.nodes[0].props).toEqual({ subtitle: 7 })
  })

  it('refuses a frame with no node, an unknown id, or a node two frames would hold', () => {
    const doc = applied(
      [{ op: 'add_node', shape: 'frame', props: { around: ['a'] } }],
      docWith([boxAt('a', 0, 0), boxAt('b', 200, 0)])
    )
    const frame = (around: unknown): Record<string, unknown> => ({
      op: 'add_node',
      shape: 'frame',
      props: { around }
    })
    expect(refusal([frame([])], doc)).toBe('BAD_PROPS')
    expect(refusal([frame('a')], doc)).toBe('BAD_PROPS')
    expect(refusal([frame([3])], doc)).toBe('BAD_PROPS')
    expect(refusal([{ op: 'add_node', shape: 'frame' }], doc)).toBe('BAD_PROPS')
    expect(refusal([frame(['ghost'])], doc)).toBe('UNKNOWN_ID')
    expect(refusal([frame(['a'])], doc)).toBe('BAD_PROPS')
    expect(refusal([frame([frameOf(doc).id])], doc)).toBe('BAD_PROPS')
    // Its own nodes are not "another frame".
    expect(
      refusal([{ op: 'update_node', id: frameOf(doc).id, props: { around: ['a', 'b'] } }], doc)
    ).toBe('ok')
  })

  it('drops the id of a node deleted by hand on the next call, without an error', () => {
    const hand = docWith([
      { ...boxAt('f', 0, 0), shape: 'frame', props: { around: ['a', 'gone'] } },
      boxAt('a', 0, 0)
    ])
    const doc = applied([{ op: 'update_node', id: 'f', label: 'Still here' }], hand)
    expect(frameOf(doc).props?.around).toEqual(['a'])
  })
})

// ------------------------------------------- canvas map S-3: keys and the answer ---

/** The whole answer of a batch that must succeed. */
function answered(
  ops: Record<string, unknown>[],
  doc: CanvasDocument = docWith(),
  layout?: 'auto' | 'rows' | 'down'
): Extract<ReturnType<typeof applyCanvasOps>, { ok: true }> {
  const res = applyCanvasOps({ doc, ops, layout, mintId: counterMinter() })
  if (!res.ok) throw new Error(`${res.code}: ${res.error}`)
  return res
}

describe('connects by key in one call', () => {
  const ops = [
    { op: 'add_node', shape: 'box', label: 'Plan', key: 'plan' },
    { op: 'add_node', shape: 'box', label: 'Build', key: 'build' },
    { op: 'add_edge', source: 'plan', target: 'build' },
    {
      op: 'add_node',
      shape: 'frame',
      label: 'Delivery',
      key: 'phase',
      props: { around: ['build'] }
    }
  ]

  it('one call creates the nodes, the arrow and the frame, and answers with the ids', () => {
    const res = answered(ops)
    expect(res.keys).toEqual({ plan: 'n-0', build: 'n-1', phase: 'n-2' })
    expect(res.doc.edges[0]).toMatchObject({ source: 'n-0', target: 'n-1' })
    const frame = res.doc.nodes.find((n) => n.shape === 'frame')!
    expect(frame).toMatchObject({ id: 'n-2', label: 'Delivery' })
    expect(frame.props?.around).toEqual(['n-1'])
  })

  it('no key reaches the file', () => {
    const file = serializeCanvasDocument(answered(ops).doc)
    expect(file).not.toContain('"key"')
    for (const key of ['plan', 'build', 'phase']) expect(file).not.toContain(`"${key}"`)
  })

  it('the three added fields are always there, empty when there is nothing', () => {
    expect(answered([{ op: 'add_node', shape: 'box', x: 0, y: 0 }])).toMatchObject({
      keys: {},
      moved: [],
      overlaps: []
    })
  })

  it('refuses a repeated key, a key that is an id, and a key that is not a word', () => {
    const box = { op: 'add_node', shape: 'box' }
    expect(
      refusal([
        { ...box, key: 'a' },
        { ...box, key: 'a' }
      ])
    ).toBe('BAD_ARGS')
    expect(refusal([{ ...box, key: 'old' }], docWith([boxAt('old', 0, 0)]))).toBe('BAD_ARGS')
    for (const key of ['', 3, null]) expect(refusal([{ ...box, key }])).toBe('BAD_ARGS')
  })

  it('a key means nothing before the op that defines it, or in another call', () => {
    expect(
      refusal([
        { op: 'add_edge', source: 'a', target: 'a' },
        { op: 'add_node', shape: 'box', key: 'a' }
      ])
    ).toBe('UNKNOWN_ID')
    const doc = answered([{ op: 'add_node', shape: 'box', key: 'a' }]).doc
    expect(refusal([{ op: 'add_edge', source: 'a', target: 'a' }], doc)).toBe('UNKNOWN_ID')
  })
})

describe('positions are optional', () => {
  const box = { op: 'add_node', shape: 'box' }

  it('takes both or neither', () => {
    expect(refusal([{ ...box, x: 1 }])).toBe('BAD_ARGS')
    expect(refusal([{ ...box, y: 1 }])).toBe('BAD_ARGS')
    expect(refusal([box])).toBe('ok')
  })

  it('`layout` places every node again, with no ops at all', () => {
    const doc = docWith(
      [boxAt('a', 40, 90), boxAt('b', 40, 90)],
      [{ id: 'e', source: 'a', target: 'b', origin: 'agent' }]
    )
    const res = answered([], doc, 'rows')
    // 40 + 100 + 60
    expect(res.doc.nodes.map((n) => [n.x, n.y])).toEqual([
      [40, 90],
      [200, 90]
    ])
    expect(res.moved).toEqual(['b'])
    expect(res.doc.meta.layout).toBe('rows')
  })

  it('refuses `layout` with a position, and an empty batch without `layout`', () => {
    const doc = docWith([boxAt('a', 0, 0)])
    for (const ops of [[{ ...box, x: 1, y: 1 }], [{ op: 'update_node', id: 'a', x: 5 }]]) {
      const res = applyCanvasOps({ doc, ops, layout: 'rows', mintId: counterMinter() })
      expect(res).toMatchObject({ ok: false, code: 'BAD_ARGS' })
    }
    expect(applyCanvasOps({ doc, ops: [], mintId: counterMinter() })).toMatchObject({
      ok: false,
      code: 'BAD_ARGS'
    })
  })

  it('a board that `clear` empties of everything else is laid out afresh', () => {
    const doc = docWith([boxAt('a', 700, 700)])
    const res = answered([{ op: 'clear' }, box], doc)
    expect(res.doc.nodes.map((n) => [n.x, n.y])).toEqual([[0, 0]])
    expect(res.doc.meta.layout).toBe('rows')
  })

  it('a frame left empty by the same call that made it is still written', () => {
    const res = answered([
      { op: 'add_node', shape: 'box', key: 'a' },
      { op: 'add_node', shape: 'frame', props: { around: ['a'] } },
      { op: 'remove_node', id: 'n-0' }
    ])
    expect(res.doc.nodes.map((n) => [n.shape, n.props?.around])).toEqual([['frame', []]])
  })

  it('making room keeps the board’s direction', () => {
    const doc = docWith([boxAt('a', 0, 0)])
    const res = answered([box], { ...doc, meta: { ...doc.meta, layout: 'down' } })
    expect(res.doc.meta.layout).toBe('down')
  })
})

describe('reports overlaps', () => {
  it('lists every pair by id, the caller’s own positions included', () => {
    const res = answered(
      [
        { op: 'add_node', shape: 'box', x: 50, y: 10 },
        { op: 'add_node', shape: 'box', x: 500, y: 500 }
      ],
      docWith([boxAt('a', 0, 0), boxAt('b', 60, 20), boxAt('c', 900, 900)])
    )
    expect(res.overlaps).toEqual([
      ['a', 'b'],
      ['a', 'n-0'],
      ['b', 'n-0']
    ])
  })

  it('counts only more than 1px in both directions, and never a frame', () => {
    const res = answered(
      [{ op: 'add_node', shape: 'frame', props: { around: ['a'] } }],
      docWith([boxAt('a', 0, 0), boxAt('b', 99, 0), boxAt('c', 0, 39)])
    )
    expect(res.overlaps).toEqual([])
    expect(
      answered(
        [{ op: 'update_node', id: 'b', x: 98, y: 38 }],
        docWith([boxAt('a', 0, 0), boxAt('b', 0, 0)])
      ).overlaps
    ).toEqual([['a', 'b']])
  })

  it('`moved` lists only nodes that were on the board before and moved', () => {
    const res = answered(
      [
        { op: 'update_node', id: 'a', x: 10 },
        { op: 'update_node', id: 'b', label: 'same place' },
        { op: 'add_node', shape: 'box', x: 400, y: 400 }
      ],
      docWith([boxAt('a', 0, 0), boxAt('b', 200, 0)])
    )
    expect(res.moved).toEqual(['a'])
  })
})

// ── Canvas map S-4: the loop a session follows ────────────────────────────────

describe('draw_canvas — canvas map S-4', () => {
  // The skill is off by default, so the loop has to reach a session through the verb itself.
  it('the verb carries the loop', () => {
    const description = MCP_TOOLS.find((t) => t.op === 'draw_canvas')!.description
    // Look: at the picture and at the list.
    expect(description).toMatch(/look at the picture and at `?problems`?/i)
    // Zoom, where the text is too small to read.
    expect(description).toMatch(/zoom in with `?view_canvas`?/i)
    expect(description).toMatch(/under 0\.7/)
    // Fix the structure first, and place by hand only one node.
    expect(description).toMatch(/fix the structure first/i)
    expect(description).toMatch(/`layout` again/)
    expect(description).toMatch(/by hand only a single node/i)
    expect(description).toMatch(/never delete an arrow or invent a step/i)
    // An empty list is not a pass.
    expect(description).toMatch(/empty `?problems`? is not a pass/i)
    // At most three calls to fix, then name what is left.
    expect(description).toMatch(/at most three calls (made )?to fix/i)
    expect(description).toMatch(/name every problem still there/i)
    // And say when nothing was checked.
    expect(description).toMatch(/say that the drawing was not checked/i)
  })

  it('offers no router beside telling the session not to give one', () => {
    const tool = MCP_TOOLS.find((t) => t.op === 'draw_canvas')!
    expect(tool.description).toMatch(/do not give arrows a `router`/i)
    const ops = (tool.inputSchema as unknown as { shape: { ops: { description: string } } }).shape
      .ops.description
    expect(ops).not.toMatch(/router/i)
  })
})

// ---------------------------------------------------------------- path ------

describe('path labelAt', () => {
  const ENDS: CanvasDocument['nodes'] = [
    { id: 'a', shape: 'box', x: 0, y: 0, origin: 'operator' },
    { id: 'b', shape: 'box', x: 300, y: 0, origin: 'operator' }
  ]
  const board = (props?: Record<string, unknown>, label = 'yes'): CanvasDocument =>
    docWith(ENDS, [
      {
        id: 'e1',
        source: 'a',
        target: 'b',
        label,
        origin: 'operator',
        ...(props === undefined ? {} : { props })
      }
    ])
  const update = (
    op: Record<string, unknown>,
    doc: CanvasDocument
  ): ReturnType<typeof applyCanvasOps> =>
    applyCanvasOps({
      doc,
      ops: [{ op: 'update_edge', id: 'e1', ...op }],
      mintId: counterMinter()
    })
  const edgeOf = (res: ReturnType<typeof applyCanvasOps>): Record<string, unknown> => {
    if (!res.ok) throw new Error(res.error)
    return res.doc.edges[0] as unknown as Record<string, unknown>
  }

  it('add_edge sets the place, and writes no props without one', () => {
    const add = (path: unknown): Record<string, unknown> => {
      const res = applyCanvasOps({
        doc: docWith(ENDS),
        ops: [{ op: 'add_edge', source: 'a', target: 'b', label: 'go', path }],
        mintId: counterMinter()
      })
      if (!res.ok) throw new Error(res.error)
      return res.doc.edges[0] as unknown as Record<string, unknown>
    }
    expect(add({ labelAt: 0.2 }).props).toEqual({ path: { labelAt: 0.2 } })
    expect('props' in add({ labelAt: null })).toBe(false)
    expect('props' in add(null)).toBe(false)
  })

  it('add_edge takes style and path together', () => {
    const res = applyCanvasOps({
      doc: docWith(ENDS),
      ops: [
        {
          op: 'add_edge',
          source: 'a',
          target: 'b',
          style: { tone: 'green' },
          path: { labelAt: 1 }
        }
      ],
      mintId: counterMinter()
    })
    expect(res.ok && res.doc.edges[0].props).toEqual({
      style: { tone: 'green' },
      path: { labelAt: 1 }
    })
  })

  it('update_edge with only path merges per key and keeps the rest of props', () => {
    const doc = board({ style: { tone: 'red' }, path: { labelAt: 0.9, later: 1 }, weight: 2 })
    expect(edgeOf(update({ path: { labelAt: 0 } }, doc)).props).toEqual({
      style: { tone: 'red' },
      path: { labelAt: 0, later: 1 },
      weight: 2
    })
  })

  it('labelAt null removes the place; an emptied path and emptied props go with it', () => {
    expect(
      'props' in edgeOf(update({ path: { labelAt: null } }, board({ path: { labelAt: 0.3 } })))
    ).toBe(false)
    const styled = board({ style: { tone: 'red' }, path: { labelAt: 0.3 } })
    expect(edgeOf(update({ path: { labelAt: null } }, styled)).props).toEqual({
      style: { tone: 'red' }
    })
  })

  it('path null removes the whole key, whatever the file holds there', () => {
    const doc = board({ path: { labelAt: 0.3, later: 1 }, weight: 2 })
    expect(edgeOf(update({ path: null }, doc)).props).toEqual({ weight: 2 })
    expect('props' in edgeOf(update({ path: null }, board({ path: 'odd' })))).toBe(false)
  })

  it('a label that goes takes its place with it', () => {
    const doc = board({ path: { labelAt: 0.3 } })
    expect('props' in edgeOf(update({ label: '  ' }, doc))).toBe(false)
    expect(edgeOf(update({ label: 'new' }, doc)).props).toEqual({ path: { labelAt: 0.3 } })
  })

  it.each([
    ['over 1', { labelAt: 1.5 }],
    ['under 0', { labelAt: -0.1 }],
    ['a string', { labelAt: '0.5' }],
    ['not finite', { labelAt: Number.NaN }],
    ['a boolean', { labelAt: true }],
    ['an unknown key', { labelat: 0.5 }],
    // A readable value beside it, so only the unknown key can be what refuses it.
    ['an unknown key beside a good one', { labelAt: 0.5, x: 1 }],
    ['a number for path', 0.5],
    ['a string for path', 'middle'],
    ['a list for path', [0.5]]
  ])('refuses %s with BAD_PROPS and no document', (_what, path) => {
    const res = update({ path }, board())
    expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    expect('doc' in res).toBe(false)
    const added = applyCanvasOps({
      doc: docWith(ENDS),
      ops: [{ op: 'add_edge', source: 'a', target: 'b', path }],
      mintId: counterMinter()
    })
    expect(added).toMatchObject({ ok: false, code: 'BAD_PROPS' })
  })

  it('refuses an empty path as it refuses an empty style', () => {
    expect(update({ path: {} }, board())).toMatchObject({ ok: false, code: 'BAD_ARGS' })
  })

  it('the description tells a session how to set and clear the place', () => {
    const tool = MCP_TOOLS.find((t) => t.op === 'draw_canvas')!
    const ops = (tool.inputSchema as unknown as { shape: { ops: { description: string } } }).shape
      .ops.description
    expect(ops).toMatch(/path\?/)
    expect(ops).toMatch(/labelAt/)
  })
})

describe('arrow heads', () => {
  const HEADS = ['none', 'arrow', 'triangle', 'circle', 'diamond', 'bar']
  const ENDS: CanvasDocument['nodes'] = [
    { id: 'a', shape: 'box', x: 0, y: 0, origin: 'operator' },
    { id: 'b', shape: 'box', x: 200, y: 0, origin: 'operator' }
  ]
  const run = (
    ops: Record<string, unknown>[],
    doc: CanvasDocument = docWith(ENDS)
  ): ReturnType<typeof applyCanvasOps> => applyCanvasOps({ doc, ops, mintId: counterMinter() })
  const withEdge = (props: Record<string, unknown>): CanvasDocument =>
    docWith(ENDS, [{ id: 'e1', source: 'a', target: 'b', origin: 'operator', props }])
  const add = (style: Record<string, unknown>): Record<string, unknown> => ({
    op: 'add_edge',
    source: 'a',
    target: 'b',
    style
  })

  it('a session sets a head at each end, any of the six', () => {
    for (const startHead of HEADS) {
      for (const endHead of HEADS) {
        const res = run([add({ startHead, endHead })])
        expect(res.ok, `${startHead} ${endHead}`).toBe(true)
        if (!res.ok) return
        const want = {
          ...(startHead === 'none' ? {} : { startHead }),
          ...(endHead === 'arrow' ? {} : { endHead })
        }
        expect(res.doc.edges[0].props).toEqual(
          Object.keys(want).length === 0 ? undefined : { style: want }
        )
      }
    }
  })

  it('a default or null leaves no key, and the other keys stay', () => {
    const doc = withEdge({ style: { startHead: 'bar', endHead: 'circle', tone: 'red' } })
    for (const style of [
      { startHead: 'none', endHead: 'arrow' },
      { startHead: null, endHead: null }
    ]) {
      const res = run([{ op: 'update_edge', id: 'e1', style }], doc)
      expect(res.ok && res.doc.edges[0].props).toEqual({ style: { tone: 'red' } })
    }
    const one = run([{ op: 'update_edge', id: 'e1', style: { startHead: 'diamond' } }], doc)
    expect(one.ok && one.doc.edges[0].props).toEqual({
      style: { startHead: 'diamond', endHead: 'circle', tone: 'red' }
    })
  })

  it('edgeStyle lists both with their six values, after the keys there were', () => {
    const ack = canvasEdgeStyleAck()
    expect(Object.keys(ack)).toEqual(['tone', 'stroke', 'motion', 'line', 'startHead', 'endHead'])
    expect(ack.startHead).toEqual(HEADS)
    expect(ack.endHead).toEqual(HEADS)
    expect(CANVAS_STYLE_DEFAULTS.startHead).toBe('none')
    expect(CANVAS_STYLE_DEFAULTS.endHead).toBe('arrow')
  })

  it('another value is BAD_PROPS with nothing written', () => {
    for (const key of ['startHead', 'endHead']) {
      for (const value of ['star', 1, true]) {
        const doc = withEdge({ style: { tone: 'red' } })
        const before = JSON.stringify(doc)
        for (const op of [
          add({ [key]: value }),
          { op: 'update_edge', id: 'e1', style: { [key]: value } }
        ]) {
          const res = run([op], doc)
          expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
          expect('doc' in res).toBe(false)
          if (!res.ok) expect(res.error).toContain(`style "${key}" must be one of "none", "arrow"`)
        }
        expect(JSON.stringify(doc)).toBe(before)
      }
    }
  })

  it('a node takes neither key', () => {
    for (const key of ['startHead', 'endHead']) {
      const res = run([{ op: 'add_node', shape: 'box', x: 0, y: 200, style: { [key]: 'bar' } }])
      expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
      for (const spec of CANVAS_SHAPE_CATALOG) expect(spec.style).not.toHaveProperty(key)
    }
  })

  it('another value already in the file is kept', () => {
    const res = run(
      [{ op: 'update_edge', id: 'e1', style: { tone: 'amber' } }],
      withEdge({ style: { endHead: 'comet' } })
    )
    expect(res.ok && res.doc.edges[0].props).toEqual({ style: { endHead: 'comet', tone: 'amber' } })
  })
})

describe('reverses an arrow', () => {
  const ENDS: CanvasDocument['nodes'] = [
    { id: 'a', shape: 'box', x: 0, y: 0, origin: 'operator' },
    { id: 'b', shape: 'box', x: 200, y: 0, origin: 'operator' }
  ]
  const run = (
    op: Record<string, unknown>,
    doc: CanvasDocument
  ): ReturnType<typeof applyCanvasOps> =>
    applyCanvasOps({
      doc,
      ops: [{ op: 'update_edge', id: 'e1', ...op }],
      mintId: counterMinter()
    })
  const board = (
    props: Record<string, unknown> | undefined,
    more: CanvasDocument['edges'] = [],
    target = 'b'
  ): CanvasDocument =>
    docWith(ENDS, [
      { id: 'e1', source: 'a', target, origin: 'operator', ...(props ? { props } : {}) },
      ...more
    ])
  const first = (res: ReturnType<typeof applyCanvasOps>): unknown => res.ok && res.doc.edges[0]

  it('both ends swapped: the text stays where it was, the heads stay with their ends', () => {
    const style = { startHead: 'bar', endHead: 'circle' }
    const res = run({ source: 'b', target: 'a' }, board({ style, path: { labelAt: 0.3 } }))
    expect(first(res)).toEqual({
      id: 'e1',
      source: 'b',
      target: 'a',
      origin: 'operator',
      props: { style, path: { labelAt: 0.7 } }
    })
  })

  it('twice over gives the arrow back, to the last digit', () => {
    let doc = board({ path: { labelAt: 0.3 } })
    for (const [source, target] of [
      ['b', 'a'],
      ['a', 'b']
    ]) {
      const res = run({ source, target }, doc)
      expect(res.ok).toBe(true)
      if (res.ok) doc = res.doc
    }
    expect(doc.edges[0].props).toEqual({ path: { labelAt: 0.3 } })
  })

  it('an arrow with no stored place gains none', () => {
    const res = run({ source: 'b', target: 'a' }, board(undefined))
    expect(res.ok && res.doc.edges[0]).not.toHaveProperty('props')
  })

  it('accepts the swap when the opposite arrow exists', () => {
    const back = { id: 'e2', source: 'b', target: 'a', origin: 'operator' as const }
    const res = run({ source: 'b', target: 'a' }, board({ path: { labelAt: 0.3 } }, [back]))
    expect(res.ok && res.doc.edges).toHaveLength(2)
    expect(res.ok && res.doc.edges[0].props).toEqual({ path: { labelAt: 0.7 } })
  })

  it('a place sent with the swap is the one stored', () => {
    const res = run(
      { source: 'b', target: 'a', path: { labelAt: 0.2 } },
      board({ path: { labelAt: 0.3 } })
    )
    expect(res.ok && res.doc.edges[0].props).toEqual({ path: { labelAt: 0.2 } })
  })

  it('one end moved, or both sent where they are, is no reversal', () => {
    const doc = board({ path: { labelAt: 0.3 } })
    for (const op of [{ source: 'b' }, { target: 'a' }, { source: 'a', target: 'b' }]) {
      const res = run(op, doc)
      expect(res.ok && res.doc.edges[0].props).toEqual({ path: { labelAt: 0.3 } })
    }
    const loop = run({ source: 'a', target: 'a' }, board({ path: { labelAt: 0.3 } }, [], 'a'))
    expect(loop.ok && loop.doc.edges[0].props).toEqual({ path: { labelAt: 0.3 } })
  })
})

describe('arrow line', () => {
  const CHOSEN = ['straight', 'curve', 'elbow']
  const ENDS: CanvasDocument['nodes'] = [
    { id: 'a', shape: 'box', x: 0, y: 0, origin: 'operator' },
    { id: 'b', shape: 'box', x: 200, y: 0, origin: 'operator' }
  ]
  const run = (
    ops: Record<string, unknown>[],
    doc: CanvasDocument = docWith(ENDS)
  ): ReturnType<typeof applyCanvasOps> => applyCanvasOps({ doc, ops, mintId: counterMinter() })
  const withEdge = (props: Record<string, unknown>, extra = {}): CanvasDocument =>
    docWith(ENDS, [{ id: 'e1', source: 'a', target: 'b', origin: 'operator', props, ...extra }])
  const add = (style: Record<string, unknown>): Record<string, unknown> => ({
    op: 'add_edge',
    source: 'a',
    target: 'b',
    style
  })
  const set = (style: Record<string, unknown>): Record<string, unknown> => ({
    op: 'update_edge',
    id: 'e1',
    style
  })

  it('a session sets it in `style`, on a new arrow and on one there was', () => {
    for (const line of CHOSEN) {
      const made = run([add({ line })])
      expect(made.ok && made.doc.edges[0].props, line).toEqual({ style: { line } })
      const changed = run([set({ line })], withEdge({ style: { tone: 'red' } }))
      expect(changed.ok && changed.doc.edges[0].props, line).toEqual({
        style: { tone: 'red', line }
      })
    }
  })

  it('the default leaves no key, as `auto` or as `null`', () => {
    const made = run([add({ line: 'auto' })])
    expect(made.ok && made.doc.edges[0]).not.toHaveProperty('props')
    for (const line of ['auto', null]) {
      const res = run([set({ line })], withEdge({ style: { line: 'curve' } }))
      expect(res.ok && res.doc.edges[0], String(line)).not.toHaveProperty('props')
    }
  })

  it('`edgeStyle` lists it, its default first', () => {
    expect(canvasEdgeStyleAck().line).toEqual(['auto', ...CHOSEN])
    expect(CANVAS_STYLE_DEFAULTS.line).toBe('auto')
  })

  it('another value is BAD_PROPS with nothing written, and a node takes none', () => {
    for (const value of ['bezier', 1, true]) {
      const doc = withEdge({ style: { tone: 'red' } })
      const before = JSON.stringify(doc)
      for (const op of [add({ line: value }), set({ line: value })]) {
        const res = run([op], doc)
        expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
        expect('doc' in res).toBe(false)
        if (!res.ok) expect(res.error).toContain('style "line" must be one of "auto", "straight"')
      }
      expect(JSON.stringify(doc)).toBe(before)
    }
    const node = run([{ op: 'add_node', shape: 'box', x: 0, y: 200, style: { line: 'curve' } }])
    expect(node).toMatchObject({ ok: false, code: 'BAD_PROPS' })
    for (const spec of CANVAS_SHAPE_CATALOG) expect(spec.style).not.toHaveProperty('line')
  })

  it("`line: 'auto'` keeps `labelAt` and `router`", () => {
    const doc = withEdge(
      { style: { line: 'elbow' }, path: { labelAt: 0.3 } },
      { label: 'x', router: 'manhattan' }
    )
    for (const line of ['auto', null]) {
      const res = run([set({ line })], doc)
      expect(res.ok && res.doc.edges[0], String(line)).toEqual({
        id: 'e1',
        source: 'a',
        target: 'b',
        origin: 'operator',
        label: 'x',
        router: 'manhattan',
        props: { path: { labelAt: 0.3 } }
      })
    }
  })
})

// ------------------------------------------------- canvas shapes S-3 ----

describe('a border that moves', () => {
  const MOVING = ['box', 'ellipse', 'diamond']
  const STILL = ['text', 'image', 'harnu/mockup-card']
  const add = (shape: string, motion: unknown): Record<string, unknown> => ({
    op: 'add_node',
    shape,
    x: 0,
    y: 0,
    style: { motion }
  })
  const run = (
    ops: Record<string, unknown>[],
    doc: CanvasDocument = docWith()
  ): ReturnType<typeof applyCanvasOps> => applyCanvasOps({ doc, ops, mintId: counterMinter() })
  const node = (
    shape: string,
    style?: Record<string, unknown>
  ): CanvasDocument['nodes'][number] => ({
    id: 's',
    shape,
    x: 0,
    y: 0,
    origin: 'operator',
    ...(style ? { props: { style } } : {})
  })

  it('a session sets it on a box, an ellipse and a diamond', () => {
    for (const shape of MOVING) {
      const res = run([add(shape, 'flow')])
      expect(res.ok, shape).toBe(true)
      if (res.ok) expect(res.doc.nodes[0].props, shape).toEqual({ style: { motion: 'flow' } })
    }
  })

  it('merges it per key on a shape that is already there', () => {
    const res = run(
      [{ op: 'update_node', id: 's', style: { motion: 'flow' } }],
      docWith([node('ellipse', { tone: 'green', stroke: 'dotted' })])
    )
    expect(res.ok && res.doc.nodes[0].props).toEqual({
      style: { tone: 'green', stroke: 'dotted', motion: 'flow' }
    })
  })

  it('the default and null leave no key', () => {
    for (const shape of MOVING) {
      for (const value of ['none', null]) {
        const kept = run(
          [{ op: 'update_node', id: 's', style: { motion: value } }],
          docWith([node(shape, { motion: 'flow', tone: 'red' })])
        )
        expect(kept.ok && kept.doc.nodes[0].props, `${shape} ${value}`).toEqual({
          style: { tone: 'red' }
        })
        const emptied = run(
          [{ op: 'update_node', id: 's', style: { motion: value } }],
          docWith([node(shape, { motion: 'flow' })])
        )
        expect(emptied.ok, `${shape} ${value}`).toBe(true)
        if (emptied.ok) expect(emptied.doc.nodes[0]).not.toHaveProperty('props')
      }
    }
    const born = run([add('box', 'none')])
    expect(born.ok).toBe(true)
    if (born.ok) expect(born.doc.nodes[0]).not.toHaveProperty('props')
  })

  it('the catalog lists it for the three shapes only, with the arrow’s values', () => {
    for (const entry of canvasShapeCatalogAck()) {
      expect(entry.style.motion, entry.name).toEqual(
        MOVING.includes(entry.name) ? CANVAS_EDGE_STYLE.motion : undefined
      )
    }
    expect(CANVAS_EDGE_STYLE.motion).toEqual(['none', 'flow'])
  })

  it('another value is BAD_PROPS and nothing is written', () => {
    for (const shape of MOVING) {
      for (const value of ['spin', 'Flow', 1, true]) {
        const res = run([add('box', 'flow'), add(shape, value)])
        expect(res, `${shape} ${value}`).toMatchObject({ ok: false, code: 'BAD_PROPS' })
        expect(res).not.toHaveProperty('doc')
      }
    }
  })

  it('another shape is BAD_PROPS and nothing is written', () => {
    const others = [
      ...STILL.map((shape) => add(shape, 'flow')),
      { op: 'add_node', shape: 'frame', props: { around: ['n-0'] }, style: { motion: 'flow' } }
    ]
    for (const bad of others) {
      const res = run([{ op: 'add_node', shape: 'box', x: 0, y: 0 }, bad])
      expect(res, String(bad.shape)).toMatchObject({ ok: false, code: 'BAD_PROPS' })
      if (!res.ok)
        expect(res.error).toContain(bad.shape === 'harnu/mockup-card' ? 'style' : 'motion')
      expect(res).not.toHaveProperty('doc')
    }
  })
})

// ── Arrows spec S-6: paths shaped by hand ───────────────────────────────────

type PathProps = Record<string, unknown>

const boxNode = (id: string, x: number, y: number): CanvasDocument['nodes'][number] => ({
  id,
  shape: 'box',
  x,
  y,
  width: 120,
  height: 60,
  origin: 'agent'
})

const shapedEdge = (path: PathProps, extra: PathProps = {}): CanvasDocument['edges'][number] => ({
  id: 'e-1',
  source: 'n-a',
  target: 'n-b',
  label: 'yes',
  origin: 'agent',
  props: { path, ...extra }
})

const THREE = [boxNode('n-a', 0, 0), boxNode('n-b', 320, 0), boxNode('n-c', 0, 240)]

function shapedAfter(doc: CanvasDocument, ops: unknown[], layout?: 'auto'): CanvasDocument {
  const res = applyCanvasOps({ doc, ops, layout, mintId: counterMinter() })
  if (!res.ok) throw new Error(res.error)
  return res.doc
}

const pathOf = (doc: CanvasDocument, id = 'e-1'): PathProps | undefined =>
  doc.edges.find((e) => e.id === id)?.props?.path as PathProps | undefined

describe('path bends', () => {
  const BENDS = [
    { x: 200, y: 130 },
    { x: 260, y: -40 }
  ]
  const RUNS = [{ axis: 'h', at: 120, moved: true }]
  const plain = (): CanvasDocument => docWith(THREE, [shapedEdge({ labelAt: 0.3 })])

  it('sets bends on a new arrow and on one that is there', () => {
    const doc = shapedAfter(plain(), [
      { op: 'add_edge', source: 'n-a', target: 'n-c', path: { bends: BENDS } },
      { op: 'update_edge', id: 'e-1', path: { bends: BENDS } }
    ])

    expect(pathOf(doc, 'e-0')).toEqual({ bends: BENDS })
    expect(pathOf(doc)).toEqual({ labelAt: 0.3, bends: BENDS })
  })

  it.each([null, []])('removes them with %j, and keeps the rest of the path', (bends) => {
    const doc = shapedAfter(docWith(THREE, [shapedEdge({ labelAt: 0.3, bends: BENDS })]), [
      { op: 'update_edge', id: 'e-1', path: { bends } }
    ])

    expect(pathOf(doc)).toEqual({ labelAt: 0.3 })
  })

  it('removes the runs of an arrow that is given bends', () => {
    const doc = shapedAfter(docWith(THREE, [shapedEdge({ runs: RUNS })]), [
      { op: 'update_edge', id: 'e-1', path: { bends: BENDS } }
    ])

    expect(pathOf(doc)).toEqual({ bends: BENDS })
  })

  it('takes 20 points', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ x: i, y: -i }))

    const doc = shapedAfter(plain(), [{ op: 'update_edge', id: 'e-1', path: { bends: many } }])

    expect(pathOf(doc)!.bends).toEqual(many)
  })

  it.each([
    ['21 points', Array.from({ length: 21 }, (_, i) => ({ x: i, y: i }))],
    ['a number that is not finite', [{ x: Number.NaN, y: 0 }]],
    ['a point too far to draw', [{ x: 1e308, y: -1e308 }]],
    ['a point just past the limit', [{ x: 0, y: 1_000_001 }]],
    ['an endless number', [{ x: 0, y: Number.POSITIVE_INFINITY }]],
    ['a number in a string', [{ x: '1', y: 2 }]],
    ['a point with one number', [{ x: 1 }]],
    ['a point with more than x and y', [{ x: 1, y: 2, z: 3 }]],
    ['pairs', [[1, 2]]],
    ['one point that is not in a list', { x: 1, y: 2 }],
    ['a word', 'above']
  ])('refuses %s as BAD_PROPS and writes nothing', (_name, bends) => {
    for (const op of [
      { op: 'add_edge', source: 'n-a', target: 'n-c', path: { bends } },
      { op: 'update_edge', id: 'e-1', path: { bends } }
    ]) {
      const res = applyCanvasOps({
        doc: plain(),
        ops: [{ op: 'add_node', shape: 'box', x: 600, y: 0 }, op],
        mintId: counterMinter()
      })

      expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
      expect(res).not.toHaveProperty('doc')
    }
  })

  it('refuses runs: a session does not set them', () => {
    const res = applyCanvasOps({
      doc: plain(),
      ops: [{ op: 'update_edge', id: 'e-1', path: { runs: RUNS } }],
      mintId: counterMinter()
    })

    expect(res).toMatchObject({ ok: false, code: 'BAD_PROPS' })
  })

  it.each([
    [
      'a new elbow arrow',
      [
        {
          op: 'add_edge',
          source: 'n-a',
          target: 'n-c',
          style: { line: 'elbow' },
          path: { bends: BENDS }
        }
      ]
    ],
    [
      'an arrow made an elbow by the same op',
      [{ op: 'update_edge', id: 'e-1', style: { line: 'elbow' }, path: { bends: BENDS } }]
    ],
    [
      'an arrow that is an elbow',
      [
        { op: 'update_edge', id: 'e-1', style: { line: 'elbow' } },
        { op: 'update_edge', id: 'e-1', path: { bends: BENDS } }
      ]
    ]
  ])('refuses bends on %s as BAD_ARGS and writes nothing', (_name, ops) => {
    const res = applyCanvasOps({ doc: plain(), ops, mintId: counterMinter() })

    expect(res).toMatchObject({ ok: false, code: 'BAD_ARGS' })
    expect(res).not.toHaveProperty('doc')
  })

  it('lets `line: auto` and bends in one op leave an automatic arrow with the bends', () => {
    const old = [{ x: 1, y: 1 }]
    const doc = shapedAfter(
      docWith(THREE, [shapedEdge({ bends: old }, { style: { line: 'curve' } })]),
      [{ op: 'update_edge', id: 'e-1', style: { line: 'auto' }, path: { bends: BENDS } }]
    )

    expect(doc.edges[0].props).toEqual({ path: { bends: BENDS } })
  })

  it('applies the ends before the bends', () => {
    const doc = shapedAfter(docWith(THREE, [shapedEdge({ runs: RUNS })]), [
      { op: 'update_edge', id: 'e-1', target: 'n-c', path: { bends: BENDS } }
    ])

    expect(doc.edges[0]).toMatchObject({ target: 'n-c', props: { path: { bends: BENDS } } })
    expect(pathOf(doc)).toEqual({ bends: BENDS })
  })
})

describe('paths when something else changes', () => {
  const BENDS = [
    { x: 200, y: 130 },
    { x: 260, y: -40 }
  ]
  const RUNS = [
    { axis: 'h', at: 120, moved: true },
    { axis: 'v', at: 200, moved: false }
  ]
  type Bends = typeof BENDS
  type Runs = typeof RUNS
  const shiftBends = (x: number, y: number): Bends => BENDS.map((p) => ({ x: p.x + x, y: p.y + y }))
  const shiftRuns = (x: number, y: number): Runs =>
    RUNS.map((run) => ({ ...run, at: run.at + (run.axis === 'h' ? y : x) }))

  const move = (id: string, x: number, y: number): PathProps => ({ op: 'update_node', id, x, y })
  const edge = (change: PathProps): PathProps => ({ op: 'update_edge', id: 'e-1', ...change })

  // The table of S-6, row by row. `null`: the key is removed.
  const ROWS: [string, PathProps[], Bends | null, Runs | null][] = [
    ['one end’s shape moves', [move('n-b', 360, 50)], BENDS, RUNS],
    ['one end’s shape is resized', [{ op: 'update_node', id: 'n-b', width: 200 }], BENDS, RUNS],
    [
      'both ends’ shapes move by the same amount in one call',
      [move('n-a', 10, 20), move('n-b', 330, 20)],
      shiftBends(10, 20),
      shiftRuns(10, 20)
    ],
    ['both move, by different amounts', [move('n-a', 10, 20), move('n-b', 320, 90)], BENDS, RUNS],
    ['an end is moved to another shape', [edge({ target: 'n-c' })], BENDS, null],
    [
      'the arrow is reversed',
      [edge({ source: 'n-b', target: 'n-a' })],
      [...BENDS].reverse(),
      [...RUNS].reverse()
    ],
    ['the line is set to straight', [edge({ style: { line: 'straight' } })], BENDS, null],
    ['the line is set to curve', [edge({ style: { line: 'curve' } })], BENDS, null],
    ['the line is set to elbow', [edge({ style: { line: 'elbow' } })], null, RUNS],
    ['the line is set to auto', [edge({ style: { line: 'auto' } })], null, null],
    ['the line is set to null', [edge({ style: { line: null } })], null, null]
  ]

  const after = (path: PathProps, ops: PathProps[], layout?: 'auto'): PathProps | undefined =>
    pathOf(shapedAfter(docWith(THREE, [shapedEdge(path)]), ops, layout))

  it.each(ROWS)('%s', (_name, ops, bends, runs) => {
    expect(after({ labelAt: 0.3, bends: BENDS }, ops)).toEqual({
      labelAt: _name === 'the arrow is reversed' ? 0.7 : 0.3,
      ...(bends ? { bends } : {})
    })
    expect(after({ labelAt: 0.3, runs: RUNS }, ops)).toEqual({
      labelAt: _name === 'the arrow is reversed' ? 0.7 : 0.3,
      ...(runs ? { runs } : {})
    })
  })

  it('`layout` removes the path of every arrow, and its label place with it', () => {
    expect(after({ labelAt: 0.3, bends: BENDS }, [], 'auto')).toBeUndefined()
    expect(after({ labelAt: 0.3, runs: RUNS }, [], 'auto')).toBeUndefined()
    // An arrow that loses nothing keeps its label where it was put.
    expect(after({ labelAt: 0.3 }, [], 'auto')).toEqual({ labelAt: 0.3 })
  })

  it('moves a path with its shapes when Harnu makes room for a new step', () => {
    const board = (path: PathProps): CanvasDocument =>
      docWith(
        [
          boxNode('n-t', 0, 0),
          boxNode('n-u', 320, 0),
          boxNode('n-a', 0, 100),
          boxNode('n-b', 320, 100)
        ],
        [{ id: 'e-0', source: 'n-t', target: 'n-u', origin: 'agent' }, shapedEdge(path)]
      )
    // A step put in front of the first one: Harnu pushes the row along to make room for it.
    const ops = [
      { op: 'add_node', key: 'first', shape: 'box' },
      { op: 'add_edge', source: 'first', target: 'n-a' }
    ]

    const doc = shapedAfter(board({ bends: BENDS }), ops)
    const along = doc.nodes.find((n) => n.id === 'n-a')!.x

    expect(along, 'Harnu moved the shapes of the arrow').toBeGreaterThan(0)
    expect(doc.nodes.find((n) => n.id === 'n-b')!.x - 320).toBe(along)
    expect(pathOf(doc)).toEqual({ bends: shiftBends(along, 0) })
    expect(pathOf(shapedAfter(board({ runs: RUNS }), ops))).toEqual({ runs: shiftRuns(along, 0) })
  })

  it('leaves where they were put the bends a call sets while it moves both shapes', () => {
    const doc = shapedAfter(docWith(THREE, [shapedEdge({ runs: RUNS })]), [
      edge({ path: { bends: BENDS } }),
      move('n-a', 10, 20),
      move('n-b', 330, 20)
    ])

    expect(pathOf(doc)).toEqual({ bends: BENDS })
  })

  it('leaves a path it cannot read in the file', () => {
    const odd = { bends: 'above', runs: [{ axis: 'x' }] }

    expect(after(odd, [move('n-a', 10, 20), move('n-b', 330, 20)])).toEqual(odd)
    expect(after(odd, [edge({ style: { line: 'auto' } })])).toEqual(odd)
    expect(after(odd, [], 'auto')).toEqual(odd)
  })
})
