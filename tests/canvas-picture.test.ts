import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { promises as fs, mkdirSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'

const ipc = vi.hoisted(() => ({
  on: new Map<string, (...args: unknown[]) => void>(),
  handle: new Map<string, (...args: unknown[]) => unknown>()
}))

vi.mock('electron', () => ({
  app: {
    getPath: (): string => realTmpdir(),
    isPackaged: false,
    getAppPath: () => process.cwd()
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    on: (channel: string, fn: (...args: unknown[]) => void) => ipc.on.set(channel, fn),
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => ipc.handle.set(channel, fn)
  }
}))

vi.mock('../src/main/markdown-read', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/markdown-read')>()
  return {
    ...actual,
    markdownKnownRoots: async () => [(globalThis as Record<string, unknown>).__TEST_ROOT__]
  }
})

import type { BrowserWindow } from 'electron'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { registerCommandBridge } from '../src/main/command-bridge-ipc'
import type { CommandBridge } from '../src/main/command-bridge'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { parseViewCanvas } from '../src/main/mcp/validate'
import { planToolCall } from '../src/main/mcp/plan-tool-call'
import { CANVAS_PICTURE_COMMAND } from '../src/main/mcp/canvas-picture'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'
import { COMMAND_OPS } from '../src/renderer/src/stores/command-router'
import type { ProblemKind } from '../src/renderer/src/components/canvas/canvas-problems'
import { xmlSafe } from '../src/renderer/src/components/canvas/canvas-xml'
import { serializeCanvasDocument, type CanvasDocument } from '../src/main/canvas-core'
import {
  boardProblems,
  pictureFrame,
  problemsForIds,
  type BoardGeometry,
  type MeasuredArrow,
  type MeasuredNode
} from '../src/renderer/src/components/canvas/canvas-problems'
import { realTmpdir } from './helpers/tmp'

/**
 * Canvas map S-4: the session sees the board (spec `docs/specs/2026-12-22-canvas-map/spec.md`).
 *
 * The first block drives `view_canvas` through the REAL wired handler and the REAL command bridge,
 * with only the window faked, because AC-9 is a claim about what comes back when there is no window
 * to draw in. The rest is the geometry of the problem list, which needs no app.
 */

const NOW = '2026-12-23T12:00:00.000Z'

const doc = (nodes: CanvasDocument['nodes']): CanvasDocument => ({
  capycanvas: 1,
  meta: { createdAt: NOW, updatedAt: NOW },
  nodes,
  edges: nodes.length > 1 ? [{ id: 'e1', source: 'a', target: 'b', origin: 'agent' as const }] : []
})

const TWO = doc([
  { id: 'a', shape: 'box', x: 0, y: 0, width: 160, height: 56, label: 'a', origin: 'agent' },
  { id: 'b', shape: 'box', x: 240, y: 0, width: 160, height: 56, label: 'b', origin: 'agent' }
])

let folder: string

const viewCanvas = (args: Record<string, unknown>, bridge: CommandBridge | undefined) =>
  WIRED_TOOLS.find((t) => t.op === 'view_canvas')!.handler!({ folder, ...args }, {
    folder,
    folders: [],
    denyFolders: [],
    bridge
  } as never)

function text(res: CallToolResult): string {
  const first = res.content[0]
  if (!first || first.type !== 'text') throw new Error('expected a text content block')
  return first.text
}

function board(document: CanvasDocument, name = 'board'): void {
  const file = path.join(folder, '.harnu', 'out', 'canvas', `${name}.harnucanvas.json`)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, serializeCanvasDocument(document), 'utf8')
}

interface Sent {
  requestId: string
  command: string
  payload: { doc: CanvasDocument; dir: string; ids?: string[] }
}

/** A bridge wired as the app wires it, over a window that answers `reply` (or never does). */
function wired(opts: {
  window: 'none' | 'loading' | 'up'
  ready?: boolean
  reply?: (sent: Sent) => unknown
}): { bridge: CommandBridge; sent: Sent[]; delivered: Promise<void> } {
  const sent: Sent[] = []
  let arrived = (): void => {}
  const delivered = new Promise<void>((resolve) => (arrived = resolve))
  const win = {
    isDestroyed: () => false,
    webContents: {
      isLoading: () => opts.window === 'loading',
      send: (_channel: string, message: Sent) => {
        sent.push(message)
        arrived()
        if (opts.reply) {
          queueMicrotask(() => bridge.ack(message.requestId, opts.reply!(message)))
        }
      }
    }
  }
  const bridge = registerCommandBridge(() =>
    opts.window === 'none' ? null : (win as unknown as BrowserWindow)
  ).bridge
  if (opts.ready !== false) ipc.on.get('renderer:ready')!()
  return { bridge, sent, delivered }
}

beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-canvas-picture-'))
  ;(globalThis as Record<string, unknown>).__TEST_ROOT__ = folder
  board(TWO)
})

afterEach(async () => {
  vi.useRealTimers()
  await fs.rm(folder, { recursive: true, force: true })
  delete (globalThis as Record<string, unknown>).__TEST_ROOT__
})

describe('view_canvas with no picture', () => {
  it('says why there is no picture', async () => {
    // No window at all.
    const none = await viewCanvas({}, wired({ window: 'none' }).bridge)
    expect(none.isError).toBe(true)
    expect(text(none)).toContain('NO_WINDOW')
    expect(JSON.parse(text(none))).toMatchObject({ ok: false, error: 'NO_WINDOW' })

    // A window whose renderer has not announced itself yet.
    const early = await viewCanvas({}, wired({ window: 'up', ready: false }).bridge)
    expect(text(early)).toContain('NO_WINDOW')

    // A window that is loading again (a reload): nothing is sent to it.
    const loading = wired({ window: 'loading' })
    const reloading = await viewCanvas({}, loading.bridge)
    expect(text(reloading)).toContain('NO_WINDOW')
    expect(loading.sent).toEqual([])

    // A window that was just reloaded: what was asked of the old page is dropped, and there is
    // no window to draw with yet.
    const reloaded = wired({ window: 'up' })
    const asked = viewCanvas({}, reloaded.bridge)
    await reloaded.delivered
    reloaded.bridge.rejectAll('renderer-reload')
    expect(JSON.parse(text(await asked))).toMatchObject({ ok: false, error: 'NO_WINDOW' })

    // A silent window: PICTURE_TIMEOUT at ten seconds, so within eleven.
    vi.useFakeTimers()
    const silent = wired({ window: 'up' })
    let answer: CallToolResult | undefined
    const call = viewCanvas({}, silent.bridge).then((res) => (answer = res))
    await silent.delivered
    await vi.advanceTimersByTimeAsync(9_000)
    expect(answer).toBeUndefined()
    await vi.advanceTimersByTimeAsync(2_000)
    await call
    expect(answer!.isError).toBe(true)
    expect(text(answer!)).toContain('PICTURE_TIMEOUT')
    expect(silent.bridge.size).toBe(0)
  })

  it('other commands are still sent to a loading window', () => {
    const loading = wired({ window: 'loading' })
    void loading.bridge.dispatch('pane.openMarkdown', {}).catch(() => {})
    expect(loading.sent.map((s) => s.command)).toEqual(['pane.openMarkdown'])
    loading.bridge.rejectAll('test-over')
  })

  it.each([
    ['the window could not draw it', { ok: false, code: 'PICTURE_FAILED' }],
    ['the renderer threw', { ok: false, error: 'boom' }],
    ['the answer is not a picture', { ok: true }]
  ])('PICTURE_FAILED when %s', async (_why, reply) => {
    const res = await viewCanvas({}, wired({ window: 'up', reply: () => reply }).bridge)
    expect(res.isError).toBe(true)
    expect(text(res)).toContain('PICTURE_FAILED')
  })

  it('says what the window said when it could not draw', async () => {
    const reply = {
      ok: false,
      code: 'PICTURE_FAILED',
      error: 'The source image cannot be decoded.'
    }
    const res = await viewCanvas({}, wired({ window: 'up', reply: () => reply }).bridge)
    expect(JSON.parse(text(res))).toEqual({
      ok: false,
      error: 'PICTURE_FAILED',
      message: 'the Harnu window could not draw the board: The source image cannot be decoded.'
    })
  })

  it('BOARD_TOO_BIG when the window judged the board too much work for a picture', async () => {
    const reply = { ok: false, code: 'BOARD_TOO_BIG', error: 'too big' }
    const res = await viewCanvas({}, wired({ window: 'up', reply: () => reply }).bridge)
    expect(res.isError).toBe(true)
    expect(JSON.parse(text(res))).toEqual({
      ok: false,
      error: 'BOARD_TOO_BIG',
      message: 'the board is too big for a picture; split it into smaller boards to see it'
    })
  })

  it('refuses an empty board, an unknown id, a missing file and a path outside the canvas folders', async () => {
    board(doc([]), 'empty')
    const bridge = wired({ window: 'up' }).bridge
    const empty = await viewCanvas({ path: '.harnu/out/canvas/empty.harnucanvas.json' }, bridge)
    expect(text(empty)).toContain('EMPTY_BOARD')
    expect(text(await viewCanvas({ ids: ['a', 'nope'] }, bridge))).toContain('UNKNOWN_ID')
    const missing = await viewCanvas({ path: '.harnu/out/canvas/no.harnucanvas.json' }, bridge)
    expect(missing.isError).toBe(true)
    const outside = await viewCanvas({ path: 'board.harnucanvas.json' }, bridge)
    expect(text(outside)).toContain('PATH_NOT_ALLOWED')
    expect(JSON.parse(text(outside))).toMatchObject({ ok: false, error: 'PATH_NOT_ALLOWED' })
  })
})

describe('view_canvas with a picture', () => {
  it('answers the picture and the problems, and keeps the window-only fields to itself', async () => {
    const window = wired({
      window: 'up',
      reply: () => ({
        ok: true,
        data: 'UE5H',
        width: 400,
        height: 60,
        scale: 1.2,
        problems: [{ kind: 'overlap', ids: ['a', 'b'] }],
        lines: { a: ['a'] },
        routes: {}
      })
    })
    const res = await viewCanvas({ ids: ['e1'] }, window.bridge)

    expect(res.isError).toBeFalsy()
    expect(JSON.parse(text(res))).toEqual({
      ok: true,
      path: path.join(folder, '.harnu', 'out', 'canvas', 'board.harnucanvas.json'),
      width: 400,
      height: 60,
      scale: 1.2,
      problems: [{ kind: 'overlap', ids: ['a', 'b'] }]
    })
    expect(res.content[1]).toEqual({ type: 'image', data: 'UE5H', mimeType: 'image/png' })
    expect(window.sent[0].command).toBe('canvas.picture')
    expect(window.sent[0].payload.ids).toEqual(['e1'])
    expect(window.sent[0].payload.doc.nodes.map((n) => n.id)).toEqual(['a', 'b'])
    expect(window.sent[0].payload.dir).toBe(path.join(folder, '.harnu', 'out', 'canvas'))
  })
})

// ── The problem list, over measured geometry ──────────────────────────────────

const node = (id: string, x: number, y: number, width = 100, height = 50): MeasuredNode => ({
  id,
  box: { x, y, width, height }
})

/** A straight-run arrow, sampled finely, the way the drawn path is. */
function arrow(
  id: string,
  source: string,
  target: string,
  ...turns: [number, number][]
): MeasuredArrow {
  const points = [{ x: turns[0][0], y: turns[0][1] }]
  for (let i = 1; i < turns.length; i++) {
    const [ax, ay] = turns[i - 1]
    const [bx, by] = turns[i]
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 3))
    for (let s = 1; s <= steps; s++) {
      points.push({ x: ax + ((bx - ax) * s) / steps, y: ay + ((by - ay) * s) / steps })
    }
  }
  return { id, source, target, points }
}

const geometry = (g: Partial<BoardGeometry>): BoardGeometry => ({
  layout: 'rows',
  nodes: [],
  arrows: [],
  texts: [],
  ...g
})

const kinds = (g: Partial<BoardGeometry>): string[] =>
  boardProblems(geometry(g)).map((p) => `${p.kind}:${p.ids.join('+')}`)

describe('the problem list', () => {
  it('overlap needs more than 1px both ways, and frames are left out', () => {
    expect(kinds({ nodes: [node('a', 0, 0), node('b', 99, 49)] })).toEqual([])
    expect(kinds({ nodes: [node('a', 0, 0), node('b', 98, 48)] })).toEqual(['overlap:a+b'])
  })

  it('a node a frame does not name is a stranger in it', () => {
    const frame = { ...node('f', 0, 0, 400, 200), around: ['a'] }
    expect(kinds({ nodes: [frame, node('a', 20, 40), node('s', 200, 40)] })).toEqual([
      'stranger-in-frame:f+s'
    ])
  })

  it('an arrow crosses a node only when more than 1px inside, and not at its ends', () => {
    const nodes = [node('a', 0, 0), node('c', 200, 0), node('b', 400, 0)]
    const through = arrow('e', 'a', 'b', [100, 25], [400, 25])
    expect(kinds({ nodes, arrows: [through] })).toEqual(['arrow-crosses-node:e+c'])
    const skimming = arrow('e', 'a', 'b', [100, 0.5], [400, 0.5])
    expect(kinds({ nodes, arrows: [skimming] })).toEqual([])
  })

  it('a head within 8px of a tail is a shared end', () => {
    const into = arrow('in', 'a', 'b', [0, 0], [100, 0])
    const near = arrow('out', 'b', 'c', [100, 8], [100, 90])
    const far = arrow('out', 'b', 'c', [100, 9], [100, 90])
    expect(kinds({ arrows: [into, near] })).toEqual(['shared-end:in+out'])
    expect(kinds({ arrows: [into, far] })).toEqual([])
  })

  it('two unrelated arrows along one line for more than 24px overlap, whichever way they run', () => {
    const base = arrow('one', 'a', 'b', [0, 0], [200, 0])
    const reversed = arrow('two', 'c', 'd', [130, 2], [70, 2])
    expect(kinds({ arrows: [base, reversed] })).toEqual(['arrows-overlap:one+two'])
    const short = arrow('two', 'c', 'd', [70, 2], [90, 2])
    expect(kinds({ arrows: [base, short] })).toEqual([])
    const apart = arrow('two', 'c', 'd', [70, 3], [130, 3])
    expect(kinds({ arrows: [base, apart] })).toEqual([])
    const sibling = arrow('two', 'a', 'd', [70, 0], [130, 0])
    expect(kinds({ arrows: [base, sibling] })).toEqual([])
    const crossing = arrow('two', 'c', 'd', [100, -60], [100, 60])
    expect(kinds({ arrows: [base, crossing] })).toEqual([])
  })

  it('loose text covering a node, or another loose text, collides', () => {
    const nodes = [node('t', 0, 0), node('n', 150, 0)]
    const caption = { owner: 't', loose: true, box: { x: 100, y: 10, width: 60, height: 14 } }
    expect(kinds({ nodes, texts: [caption] })).toEqual(['text-collision:t+n'])
    const pill = { owner: 'e', loose: true, box: { x: 110, y: 10, width: 30, height: 24 } }
    expect(kinds({ nodes: [node('t', 0, 0)], texts: [caption, pill] })).toEqual([
      'text-collision:t+e'
    ])
  })

  it('an arrow over a text is named with the text’s owner, never for its own pill', () => {
    const line = arrow('e', 'a', 'b', [0, 100], [300, 100])
    const name = { owner: 'f', loose: false, box: { x: 100, y: 92, width: 60, height: 14 } }
    const own = { owner: 'e', loose: true, box: { x: 200, y: 88, width: 30, height: 24 } }
    expect(kinds({ arrows: [line], texts: [name, own] })).toEqual(['arrow-crosses-label:e+f'])
  })

  it('a cut label is named', () => {
    expect(kinds({ nodes: [{ ...node('a', 0, 0), cut: true }] })).toEqual(['label-cut:a'])
  })

  it('backwards: right to left in one row on a rows board, bottom to top on a down board', () => {
    const rows = [node('a', 300, 0), node('b', 0, 0)]
    const back = arrow('e', 'a', 'b', [300, 25], [100, 25])
    expect(kinds({ nodes: rows, arrows: [back] })).toEqual(['backwards:e'])
    // The next row, 96px below, is a line break and not a step back.
    const wrapped = [node('a', 300, 0), node('b', 0, 146)]
    expect(kinds({ nodes: wrapped, arrows: [arrow('e', 'a', 'b', [350, 50], [50, 146])] })).toEqual(
      []
    )
    const down = [node('a', 0, 300), node('b', 0, 0)]
    const up = arrow('e', 'a', 'b', [50, 300], [50, 50])
    expect(kinds({ layout: 'down', nodes: down, arrows: [up] })).toEqual(['backwards:e'])
    // Side by side on a down board is not a step back.
    const beside = [node('a', 300, 0), node('b', 0, 0)]
    expect(kinds({ layout: 'down', nodes: beside, arrows: [back] })).toEqual([])
  })

  it('an arrow that closes a loop, or leads to a step whose every way out does, is not backwards', () => {
    const nodes = [node('a', 0, 0), node('b', 300, 0)]
    const loop = [
      arrow('go', 'a', 'b', [100, 10], [300, 10]),
      arrow('back', 'b', 'a', [300, 40], [100, 40])
    ]
    expect(kinds({ nodes, arrows: loop })).toEqual([])
    // A retry step off to the left, whose only way out goes back into the flow.
    const retry = [node('a', 300, 0), node('b', 600, 0), node('r', 0, 0)]
    expect(
      kinds({
        nodes: retry,
        arrows: [
          arrow('go', 'a', 'b', [400, 10], [600, 10]),
          arrow('fail', 'b', 'r', [650, 0], [650, -30], [50, -30], [50, 0]),
          arrow('again', 'r', 'a', [100, 40], [300, 40])
        ]
      })
    ).toEqual([])
  })

  it('with ids, keeps only what names them, an arrow standing for its two ends', () => {
    const g = geometry({
      nodes: [node('a', 0, 0), node('b', 50, 0), node('c', 500, 0), node('d', 550, 0)],
      arrows: [arrow('e', 'c', 'x', [600, 200], [700, 200])]
    })
    const all = boardProblems(g)
    expect(problemsForIds(all, g, ['a']).map((p) => p.ids)).toEqual([['a', 'b']])
    expect(problemsForIds(all, g, ['e']).map((p) => p.ids)).toEqual([['c', 'd']])
  })
})

describe('the area a picture covers', () => {
  it('leaves 24 units around, caps the longest side at 1568 and the scale at 2', () => {
    expect(pictureFrame({ x: 0, y: 0, width: 100, height: 50 })).toEqual({
      x: -24,
      y: -24,
      width: 148,
      height: 98,
      scale: 2,
      pixels: { width: 296, height: 196 }
    })
    const wide = pictureFrame({ x: 0, y: 0, width: 3088, height: 752 })
    expect(wide.scale).toBe(0.5)
    expect(wide.pixels).toEqual({ width: 1568, height: 400 })
  })
})

describe('the text of a picture', () => {
  it('drops the characters XML does not allow and keeps every other', () => {
    for (const bad of ['\u0000', '\u0001', '\u000b', '\u001b', '\ufffe', '\uffff']) {
      expect(xmlSafe(`a${bad}b`)).toBe('ab')
    }
    // Half an emoji, either half, alone or at an end.
    expect(xmlSafe('a\ud83db')).toBe('ab')
    expect(xmlSafe('a\ude00b')).toBe('ab')
    expect(xmlSafe('end\ud83d')).toBe('end')
    const fine = 'tab\t line\n\r emoji 😀 👩‍💻 日本語 عربى ไทย ё <&"> \ufffd'
    expect(xmlSafe(fine)).toBe(fine)
  })
})

describe('the scale of a picture', () => {
  it('is judged as it is answered, so small-text and scale agree', () => {
    // 1568 / 1574.3 is 0.996, which the answer rounds to 1: not a shrunken picture.
    expect(pictureFrame({ x: 0, y: 0, width: 1526.3, height: 10 }).scale).toBe(1)
    expect(pictureFrame({ x: 0, y: 0, width: 1536, height: 10 }).scale).toBe(0.99)
  })
})

describe('the picture code', () => {
  it('is loaded only when a picture is asked for', async () => {
    const app = await fs.readFile(path.resolve(__dirname, '../src/renderer/src/App.vue'), 'utf8')
    expect(app).not.toMatch(/^import (?!type ).*['"]\.\/lib\/canvas-picture['"]/m)
  })
})

describe('view_canvas arguments', () => {
  it('takes a list of ids and refuses an empty one', () => {
    expect(parseViewCanvas({ folder: '/work/app', ids: ['a'] })).toEqual({
      ok: true,
      value: { folder: '/work/app', ids: ['a'] }
    })
    expect(parseViewCanvas({ folder: '/work/app', ids: [] }).ok).toBe(false)
  })
})

// `docs/lessons/code-patterns/006`: a value written in two places needs a test that ties them.
describe('what the two sides share', () => {
  it('the window knows the command main sends', () => {
    expect(COMMAND_OPS).toContain(CANVAS_PICTURE_COMMAND)
  })

  it('view_canvas names every kind of problem', () => {
    const text = MCP_TOOLS.find((t) => t.name === 'view_canvas')!.description
    for (const kind of [
      'label-cut',
      'overlap',
      'text-collision',
      'arrow-crosses-node',
      'stranger-in-frame',
      'shared-end',
      'arrows-overlap',
      'arrow-crosses-label',
      'backwards',
      'small-text'
    ] satisfies ProblemKind[]) {
      expect(text).toContain(kind)
    }
  })
})

describe('view_canvas and a blocked folder', () => {
  it('is refused there, like every call', () => {
    const plan = planToolCall({
      tool: 'view_canvas',
      input: { folder: '/work/app' },
      policy: { serverEnabled: true, denyFolders: ['/work/app'], knownRoots: [], ask: false },
      now: 0
    })
    expect(plan.verdict).toBe('deny')
    expect(plan.auditRecord.result).toBe('FOLDER_NOT_ALLOWED')
  })
})
