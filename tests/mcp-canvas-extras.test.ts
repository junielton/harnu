import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import * as path from 'node:path'

const ipc = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>()
}))

vi.mock('electron', () => ({
  app: { getPath: (): string => realTmpdir(), isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      ipc.handlers.set(channel, fn)
    },
    on: (): void => {}
  }
}))

vi.mock('../src/main/markdown-read', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/markdown-read')>()
  return {
    ...actual,
    markdownKnownRoots: async () => [(globalThis as Record<string, unknown>).__TEST_ROOT__]
  }
})

// The writer, with a door a test can hold: the only way to make two writes of one board
// really overlap instead of happening to follow each other.
const disk = vi.hoisted(() => ({
  hold: undefined as undefined | { reached: () => void; release: Promise<void>; fail?: boolean }
}))
vi.mock('../src/main/mcp/atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/mcp/atomic-write')>()
  return {
    ...actual,
    atomicWriteFile: async (...args: Parameters<typeof actual.atomicWriteFile>): Promise<void> => {
      const held = disk.hold
      disk.hold = undefined
      if (held) {
        held.reached()
        await held.release
        if (held.fail) throw new Error('disk full')
      }
      return actual.atomicWriteFile(...args)
    }
  }
})

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import {
  serializeCanvasDocument,
  type CanvasDocument,
  type CanvasEdge,
  type CanvasNode
} from '../src/main/canvas-core'
import { registerCanvasWriteHandlers, withBoardFile } from '../src/main/canvas-write'
import { __resetCanvasWatchStateForTests } from '../src/main/canvas-watch'
import { leastRowWidth } from '../src/shared/canvas-box-extras'
import { realTmpdir } from './helpers/tmp'

/**
 * Canvas links and texts S-1 — what a session writes on a box, driven through the REAL wired
 * `draw_canvas` handler: "nothing of the call is written" is a claim about bytes on disk.
 */
const drawCanvasHandler = WIRED_TOOLS.find((t) => t.op === 'draw_canvas')!.handler!

const NOW = '2026-12-31T12:00:00.000Z'

const box = (id: string, over: Partial<CanvasNode> = {}): CanvasNode => ({
  id,
  shape: 'box',
  x: 0,
  y: 0,
  width: 200,
  height: 76,
  label: id,
  origin: 'agent',
  ...over
})

const THEIRS = {
  text: [{ by: 'operator', body: 'Keep the **old** route.' }],
  links: [{ kind: 'card', ref: 'T1', by: 'operator' }],
  run: { model: 'opus', effort: 'high', by: 'operator' }
}

const SEED: CanvasDocument = {
  capycanvas: 1,
  meta: { createdAt: NOW, updatedAt: NOW },
  nodes: [
    box('agent-1'),
    box('theirs', { x: 300, props: { ...THEIRS } }),
    box('their-text', { x: 600, props: { text: THEIRS.text } }),
    box('their-link', { x: 900, props: { links: THEIRS.links } }),
    box('their-run', { x: 1200, props: { run: THEIRS.run } }),
    box('newer', { x: 1500, props: { text: 'a later Harnu', links: { a: 1 }, run: 'fast' } }),
    box('oval', { x: 1800, shape: 'ellipse', label: 'oval' }),
    box('panel', { x: 2100, shape: 'frame', label: 'panel', props: { around: ['agent-1'] } })
  ],
  edges: []
}

let folder: string
let canvasPath: string

const ctx = (): Parameters<typeof drawCanvasHandler>[1] =>
  ({ folder, folders: [], denyFolders: [], bridge: undefined }) as Parameters<
    typeof drawCanvasHandler
  >[1]

const draw = (ops: unknown[]): Promise<CallToolResult> =>
  drawCanvasHandler({ folder, ops, open: false }, ctx()) as Promise<CallToolResult>

function textOf(res: CallToolResult): string {
  const first = res.content[0]
  if (!first || first.type !== 'text') throw new Error('expected a text content block')
  return first.text
}

interface Ack {
  applied: { op: string; id?: string; kept?: string[] }[]
  overlaps: [string, string][]
}
async function ok(ops: unknown[]): Promise<Ack> {
  const res = await draw(ops)
  expect(res.isError ?? false, textOf(res)).toBe(false)
  return JSON.parse(textOf(res)) as Ack
}

const board = (): CanvasDocument => JSON.parse(readFileSync(canvasPath, 'utf8')) as CanvasDocument
const nodeOn = (id: string): CanvasNode => board().nodes.find((n) => n.id === id)!
const propsOf = (id: string): Record<string, unknown> => nodeOn(id).props ?? {}
const write = (doc: CanvasDocument): void =>
  writeFileSync(canvasPath, serializeCanvasDocument(doc), 'utf8')

/** The call is refused with `code`, and the file is byte for byte what it was. */
async function refused(ops: unknown[], code: string, says?: RegExp): Promise<void> {
  const before = readFileSync(canvasPath)
  // A valid first op: a refusal later in the call must take it down too.
  const res = await draw([{ op: 'add_node', shape: 'box', label: 'first' }, ...ops])
  expect(res.isError, textOf(res)).toBe(true)
  expect(textOf(res)).toMatch(new RegExp(`^${code}: `))
  if (says) expect(textOf(res)).toMatch(says)
  expect(readFileSync(canvasPath).equals(before)).toBe(true)
}

beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-canvas-extras-'))
  ;(globalThis as Record<string, unknown>).__TEST_ROOT__ = folder
  canvasPath = path.join(folder, '.harnu', 'out', 'canvas', 'board.harnucanvas.json')
  mkdirSync(path.dirname(canvasPath), { recursive: true })
  write(SEED)
  disk.hold = undefined
  __resetCanvasWatchStateForTests()
})

afterEach(async () => {
  await fs.rm(folder, { recursive: true, force: true })
  delete (globalThis as Record<string, unknown>).__TEST_ROOT__
})

const agent = (body: string): Record<string, string> => ({ by: 'agent', body })

describe('writes a card', () => {
  it('a new box takes a text, links and a model, marked as the agent’s', async () => {
    const ack = await ok([
      {
        op: 'add_node',
        shape: 'box',
        label: 'Build the API',
        addText: 'Keep the old route.',
        links: [
          { kind: 'card', ref: 'T1028' },
          { kind: 'url', ref: 'https://example.test/a' }
        ],
        run: { model: 'sonnet', effort: 'high' }
      }
    ])
    expect(propsOf(ack.applied[0].id!)).toEqual({
      text: [agent('Keep the old route.')],
      links: [
        { kind: 'card', ref: 'T1028', by: 'agent' },
        { kind: 'url', ref: 'https://example.test/a', by: 'agent' }
      ],
      run: { model: 'sonnet', effort: 'high', by: 'agent' }
    })
  })

  it('an existing box: two addTexts in order, and replaceText leaves the operator’s alone', async () => {
    await ok([{ op: 'update_node', id: 'their-text', addText: 'one' }])
    await ok([{ op: 'update_node', id: 'their-text', addText: 'two' }])
    expect(propsOf('their-text').text).toEqual([...THEIRS.text, agent('one'), agent('two')])

    await ok([{ op: 'update_node', id: 'their-text', replaceText: 'three' }])
    expect(JSON.stringify(propsOf('their-text').text)).toBe(
      JSON.stringify([...THEIRS.text, agent('three')])
    )
    await ok([{ op: 'update_node', id: 'their-text', replaceText: null }])
    expect(JSON.stringify(propsOf('their-text').text)).toBe(JSON.stringify(THEIRS.text))
  })

  it('links keep the operator’s first, and [] removes only the agent’s', async () => {
    await ok([
      {
        op: 'update_node',
        id: 'their-link',
        links: [
          { kind: 'pr', ref: '12' },
          { kind: 'card', ref: 'T1' },
          { kind: 'pr', ref: '12' }
        ]
      }
    ])
    expect(propsOf('their-link').links).toEqual([
      ...THEIRS.links,
      { kind: 'pr', ref: '12', by: 'agent' }
    ])
    await ok([{ op: 'update_node', id: 'their-link', links: [] }])
    expect(propsOf('their-link').links).toEqual(THEIRS.links)
  })

  it('run merges per key, and null removes a key or all of it', async () => {
    await ok([{ op: 'update_node', id: 'agent-1', run: { model: 'haiku' } }])
    await ok([{ op: 'update_node', id: 'agent-1', run: { effort: 'low' } }])
    expect(propsOf('agent-1').run).toEqual({ model: 'haiku', effort: 'low', by: 'agent' })
    await ok([{ op: 'update_node', id: 'agent-1', run: { model: null } }])
    expect(propsOf('agent-1').run).toEqual({ effort: 'low', by: 'agent' })
    await ok([{ op: 'update_node', id: 'agent-1', run: null }])
    expect(nodeOn('agent-1').props).toBeUndefined()
  })

  it('a props replace touches none of the three keys', async () => {
    await ok([
      { op: 'update_node', id: 'theirs', props: { subtitle: 'later' }, style: { tone: 'red' } }
    ])
    const { subtitle, style, ...extras } = propsOf('theirs')
    expect({ subtitle, style }).toEqual({ subtitle: 'later', style: { tone: 'red' } })
    expect(extras).toEqual(THEIRS)
    await ok([{ op: 'update_node', id: 'theirs', props: {} }])
    expect(propsOf('theirs')).toEqual({ ...THEIRS, style: { tone: 'red' } })
  })

  it('the name, the subtitle, the place and the style of their box stay open', async () => {
    await ok([{ op: 'update_node', id: 'theirs', label: 'renamed', x: 40, style: { tone: 'red' } }])
    expect(nodeOn('theirs')).toMatchObject({
      label: 'renamed',
      x: 40,
      props: { ...THEIRS, style: { tone: 'red' } }
    })
  })
})

describe('keeps the operator’s words', () => {
  it.each(['theirs', 'their-text', 'their-link', 'their-run', 'newer'])(
    'remove_node on %s is OPERATOR_OWNED',
    async (id) => {
      await refused([{ op: 'remove_node', id }], 'OPERATOR_OWNED')
    }
  )

  it('a new run on a box whose run is theirs is OPERATOR_OWNED, removing it too', async () => {
    await refused(
      [{ op: 'update_node', id: 'their-run', run: { model: 'haiku' } }],
      'OPERATOR_OWNED'
    )
    await refused([{ op: 'update_node', id: 'their-run', run: null }], 'OPERATOR_OWNED')
  })

  it('a box of agent words only can be removed', async () => {
    await ok([{ op: 'update_node', id: 'agent-1', addText: 'mine', run: { effort: 'low' } }])
    await ok([{ op: 'remove_node', id: 'agent-1' }])
    expect(board().nodes.find((n) => n.id === 'agent-1')).toBeUndefined()
  })

  it('clear keeps such a box, leaves no arrow to a shape that is gone, and names it', async () => {
    const edge = (id: string, source: string, target: string, origin: string): CanvasEdge =>
      ({ id, source, target, origin }) as CanvasEdge
    write({
      ...SEED,
      edges: [
        edge('a-kept', 'theirs', 'their-text', 'agent'),
        edge('a-gone', 'agent-1', 'theirs', 'agent'),
        edge('o-gone', 'theirs', 'agent-1', 'operator'),
        edge('o-kept', 'theirs', 'their-link', 'operator')
      ]
    })
    const ack = await ok([{ op: 'clear' }])
    const left = board()
    const stay = ['theirs', 'their-text', 'their-link', 'their-run', 'newer']
    expect(left.nodes.map((n) => n.id)).toEqual(stay)
    expect(left.edges.map((e) => e.id)).toEqual(['o-kept'])
    expect(ack.applied[0].kept).toEqual(stay)
    expect(left.nodes[0].props).toEqual(THEIRS)
  })

  it('clear says nothing of kept boxes when none has anything of theirs', async () => {
    write({ ...SEED, nodes: [box('agent-1')] })
    const ack = await ok([{ op: 'clear' }])
    expect(ack.applied[0]).not.toHaveProperty('kept')
  })

  const gate = (fail = false): { reached: Promise<void>; release: () => void } => {
    let release!: () => void
    let reached!: () => void
    const hit = new Promise<void>((resolve) => (reached = resolve))
    disk.hold = { reached, fail, release: new Promise<void>((resolve) => (release = resolve)) }
    return { reached: hit, release }
  }
  /** Long enough for a call that did not wait to have read and written. */
  const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150))
  const bodies = (id: string): string[] =>
    (propsOf(id).text as { body: string }[]).map((p) => p.body).sort()

  it('two calls made at once on one box both keep their parts', async () => {
    const held = gate()
    const first = ok([{ op: 'update_node', id: 'agent-1', addText: 'first' }])
    await held.reached
    const second = ok([{ op: 'update_node', id: 'agent-1', addText: 'second' }])
    await pause()
    held.release()
    await Promise.all([first, second])
    expect(bodies('agent-1')).toEqual(['first', 'second'])
  })

  it('a call that waited for a Save works on what was saved', async () => {
    registerCanvasWriteHandlers()
    const save = ipc.handlers.get('canvas:write')!
    const saved: CanvasDocument = {
      ...SEED,
      nodes: [box('agent-1', { props: { text: [{ by: 'operator', body: 'saved' }] } })]
    }
    const held = gate()
    const saving = save({}, { path: canvasPath, doc: saved }) as Promise<{ ok: boolean }>
    await held.reached
    const call = ok([{ op: 'update_node', id: 'agent-1', addText: 'after' }])
    await pause()
    held.release()
    expect((await saving).ok).toBe(true)
    await call
    expect(bodies('agent-1')).toEqual(['after', 'saved'])
  })

  it('one file reached through a link is the same file', async () => {
    const link = path.join(folder, 'link')
    await fs.symlink(path.dirname(canvasPath), link, 'junction')
    const order: string[] = []
    let release!: () => void
    const first = withBoardFile(canvasPath, async () => {
      await new Promise<void>((resolve) => (release = resolve))
      order.push('first')
    })
    const second = withBoardFile(path.join(link, path.basename(canvasPath)), async () => {
      order.push('second')
    })
    await pause()
    expect(order).toEqual([])
    release()
    await Promise.all([first, second])
    expect(order).toEqual(['first', 'second'])
  })

  it('a write that fails lets the next one go', async () => {
    const held = gate(true)
    const first = draw([{ op: 'update_node', id: 'agent-1', addText: 'lost' }])
    await held.reached
    const second = ok([{ op: 'update_node', id: 'agent-1', addText: 'second' }])
    held.release()
    expect((await first).isError).toBe(true)
    await second
    expect(bodies('agent-1')).toEqual(['second'])
  })
})

describe('refuses a bad card', () => {
  const add = (fields: Record<string, unknown>): unknown => ({
    op: 'add_node',
    shape: 'box',
    ...fields
  })
  const update = (fields: Record<string, unknown>, id = 'agent-1'): unknown => ({
    op: 'update_node',
    id,
    ...fields
  })
  const link = (kind: string, ref: unknown): unknown => add({ links: [{ kind, ref }] })
  const cards = (n: number): unknown[] =>
    Array.from({ length: n }, (_, i) => ({ kind: 'card', ref: `T${i + 10}` }))

  it.each<[string, unknown, string, RegExp?]>([
    ['text inside props', add({ props: { text: [] } }), 'BAD_PROPS', /"addText"/],
    ['links inside props', update({ props: { links: [] } }), 'BAD_PROPS', /"links" field/],
    ['run inside props', update({ props: { run: {} } }), 'BAD_PROPS', /"run" field/],
    ['a by on the op', update({ addText: 'x', by: 'operator' }), 'BAD_PROPS', /"addText"/],
    ['a by on an arrow op', { op: 'add_edge', by: 'operator' }, 'BAD_PROPS'],
    ['a by in props', update({ props: { by: 'operator' } }), 'BAD_PROPS', /"addText"/],
    ['a by in a link', add({ links: [{ kind: 'card', ref: 'T1', by: 'operator' }] }), 'BAD_PROPS'],
    ['a by in run', add({ run: { model: 'x', by: 'operator' } }), 'BAD_PROPS'],
    ['addText with replaceText', update({ addText: 'a', replaceText: 'b' }), 'BAD_ARGS'],
    ['addText with replaceText null', update({ addText: 'a', replaceText: null }), 'BAD_ARGS'],
    ['addText on an ellipse', update({ addText: 'a' }, 'oval'), 'BAD_ARGS'],
    ['replaceText on a frame', update({ replaceText: 'a' }, 'panel'), 'BAD_ARGS'],
    ['links on a new diamond', { op: 'add_node', shape: 'diamond', links: [] }, 'BAD_ARGS'],
    ['run on a new text', { op: 'add_node', shape: 'text', run: { model: 'x' } }, 'BAD_ARGS'],
    ['an addText that is no string', add({ addText: 3 }), 'BAD_PROPS'],
    ['an addText that is null', add({ addText: null }), 'BAD_PROPS'],
    ['an empty addText', add({ addText: '' }), 'BAD_PROPS'],
    ['an empty replaceText', update({ replaceText: '  ' }), 'BAD_PROPS'],
    ['a part past 4,000', add({ addText: 'x'.repeat(4001) }), 'BAD_PROPS'],
    ['links that are no list', add({ links: 'T1' }), 'BAD_PROPS'],
    ['a link that is no object', add({ links: ['T1'] }), 'BAD_PROPS'],
    [
      'a link with one key more',
      add({ links: [{ kind: 'pr', ref: '1', title: 'x' }] }),
      'BAD_PROPS'
    ],
    ['more links than a session fills', add({ links: cards(9) }), 'BAD_PROPS'],
    ['run that is no object', add({ run: 'sonnet' }), 'BAD_PROPS'],
    ['an empty run', add({ run: {} }), 'BAD_PROPS'],
    ['a run with another key', add({ run: { budget: 1 } }), 'BAD_PROPS'],
    ['an empty model', add({ run: { model: '' } }), 'BAD_PROPS'],
    ['a model with a space', add({ run: { model: 'son net' } }), 'BAD_PROPS'],
    ['a model past 64', add({ run: { model: 'x'.repeat(65) } }), 'BAD_PROPS'],
    ['an unknown effort', add({ run: { effort: 'huge' } }), 'BAD_PROPS'],
    ['a text a newer Harnu made', update({ addText: 'a' }, 'newer'), 'BAD_PROPS'],
    ['links a newer Harnu made', update({ links: [] }, 'newer'), 'BAD_PROPS'],
    ['a run a newer Harnu made', update({ run: { model: 'x' } }, 'newer'), 'BAD_PROPS'],
    ['an unknown kind', link('issue', '1'), 'BAD_PROPS'],
    ['a card that is no id', link('card', '1028'), 'BAD_PROPS'],
    ['a pr that is no number', link('pr', '#12'), 'BAD_PROPS'],
    ['a pr of 8 digits', link('pr', '12345678'), 'BAD_PROPS'],
    ['an absolute file', link('file', '/etc/passwd'), 'BAD_PROPS'],
    ['a file with ..', link('file', 'a/../b'), 'BAD_PROPS'],
    ['a file in .git', link('file', '.git/config'), 'BAD_PROPS'],
    ['a file past 1,000', link('file', 'x'.repeat(1001)), 'BAD_PROPS'],
    ['a url of another scheme', link('url', 'javascript:alert(1)'), 'BAD_PROPS'],
    ['a url past 2,000', link('url', `https://example.test/${'x'.repeat(2000)}`), 'BAD_PROPS'],
    ['an empty ref', link('url', ''), 'BAD_PROPS'],
    ['a ref that is no string', link('pr', 12), 'BAD_PROPS']
  ])('%s', async (_name, op, code, says) => {
    await refused([op], code, says)
  })

  it('a text past what a session may fill: 16 parts, or 12,000 characters', async () => {
    const parts = Array.from({ length: 16 }, (_, i) => ({ by: 'operator', body: `o${i}` }))
    write({ ...SEED, nodes: [box('agent-1', { props: { text: parts } })] })
    await refused([update({ addText: 'one more' })], 'BAD_PROPS')

    const long = Array.from({ length: 3 }, () => ({ by: 'operator', body: 'x'.repeat(3999) }))
    write({ ...SEED, nodes: [box('agent-1', { props: { text: long } })] })
    await refused([update({ addText: 'x'.repeat(4) })], 'BAD_PROPS')
    await ok([update({ addText: 'x'.repeat(3) })])
  })
})

describe('sizes for the row', () => {
  const BASE = { op: 'add_node', shape: 'box', label: 'n' }
  const EXTRAS: Record<string, Record<string, unknown>> = {
    text: { addText: 'body' },
    links: { links: [{ kind: 'card', ref: 'T1' }] },
    run: { run: { model: 'claude-sonnet-5-6', effort: 'xhigh' } }
  }
  const MIXES = [
    ['text'],
    ['links'],
    ['run'],
    ['text', 'links'],
    ['text', 'run'],
    ['links', 'run'],
    ['text', 'links', 'run']
  ]
  const fieldsOf = (mix: string[]): Record<string, unknown> =>
    Object.assign({}, ...mix.map((k) => EXTRAS[k]))
  /** The main process estimates a word of the row as it does a subtitle. */
  const least = (id: string): number => leastRowWidth(propsOf(id), (t) => t.length * 0.62 * 11)
  const added = async (fields: Record<string, unknown>): Promise<CanvasNode> => {
    const ack = await ok([{ ...BASE, ...fields }])
    return nodeOn(ack.applied[0].id!)
  }

  it.each(MIXES.map((names) => ({ mix: names.join(', '), names })))(
    'a new box with $mix is 24 higher once and wide enough',
    async ({ names }) => {
      const plain = await added({})
      const full = await added(fieldsOf(names))
      expect(full.height).toBe(plain.height + 24)
      expect(full.width).toBeGreaterThanOrEqual(Math.max(plain.width, least(full.id)))
      expect(full.width).toBeLessThanOrEqual(Math.max(plain.width, Math.ceil(least(full.id)) + 1))
    }
  )

  it('a size the session gives stays, and a box without extras is as today', async () => {
    const given = await added({ ...fieldsOf(['text', 'links', 'run']), width: 90, height: 40 })
    expect([given.width, given.height]).toEqual([90, 40])
    const plain = await added({})
    const nothing = await added({ replaceText: null, links: [], run: null })
    expect([nothing.width, nothing.height]).toEqual([plain.width, plain.height])
  })

  it('the first extra makes an old box 24 higher, once', async () => {
    await ok([{ op: 'update_node', id: 'agent-1', addText: 'first' }])
    expect([nodeOn('agent-1').width, nodeOn('agent-1').height]).toEqual([200, 100])
    await ok([{ op: 'update_node', id: 'agent-1', ...EXTRAS.run }])
    const now = nodeOn('agent-1')
    expect(now.height).toBe(100)
    expect(now.width).toBeGreaterThan(200)
    expect(now.width).toBeGreaterThanOrEqual(least('agent-1'))
    expect([now.x, now.y]).toEqual([0, 0])
    await ok([{ op: 'update_node', id: 'agent-1', replaceText: null, run: null }])
    expect([nodeOn('agent-1').width, nodeOn('agent-1').height]).toEqual([now.width, 100])
  })

  it('a width or a height given with the first extra stays', async () => {
    await ok([{ op: 'update_node', id: 'agent-1', ...EXTRAS.run, width: 90, height: 40 }])
    expect([nodeOn('agent-1').width, nodeOn('agent-1').height]).toEqual([90, 40])
  })

  it('a box that had a row keeps its height, and a call without extras changes no size', async () => {
    await ok([{ op: 'update_node', id: 'their-text', addText: 'more' }])
    expect(nodeOn('their-text').height).toBe(76)
    await ok([{ op: 'update_node', id: 'theirs', label: 'renamed' }])
    expect([nodeOn('theirs').width, nodeOn('theirs').height]).toEqual([200, 76])
  })

  it('overlaps names what the taller box now covers', async () => {
    write({ ...SEED, nodes: [box('agent-1'), box('below', { y: 90 })] })
    const ack = await ok([{ op: 'update_node', id: 'agent-1', addText: 'first' }])
    expect(ack.overlaps).toEqual([['agent-1', 'below']])
  })
})
