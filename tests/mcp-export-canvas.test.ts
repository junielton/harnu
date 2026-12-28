import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  promises as fs,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync
} from 'node:fs'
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
import { CommandBridgeError, type CommandBridge } from '../src/main/command-bridge'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { MCP_TOOLS, isGrantableVerb, toolByName } from '../src/main/mcp/tool-catalog'
import { parseToolInput } from '../src/main/mcp/validate'
import { planToolCall } from '../src/main/mcp/plan-tool-call'
import { buildPlanInput } from '../src/main/mcp/plan-input'
import { OBSERVE_MCP_ALLOW, OBSERVE_MCP_DENY } from '../src/main/scheduler-core'
import { serializeCanvasDocument, type CanvasDocument } from '../src/main/canvas-core'
import { realTmpdir } from './helpers/tmp'

/**
 * Canvas export S-1: the `export_canvas` verb, through the REAL wired handler and the REAL command
 * bridge, with only the window faked (spec `docs/specs/2026-12-28-canvas-export/spec.md`, AC-5 and
 * AC-6). The window's drawing and its size rule are proved in the built app and in
 * `canvas-export.test.ts`.
 */

const NOW = '2026-12-28T12:00:00.000Z'

const BOARD: CanvasDocument = {
  capycanvas: 1,
  meta: { createdAt: NOW, updatedAt: NOW },
  nodes: [
    { id: 'a', shape: 'box', x: 0, y: 0, width: 160, height: 56, label: 'a', origin: 'agent' },
    { id: 'b', shape: 'box', x: 240, y: 0, width: 160, height: 56, label: 'b', origin: 'agent' }
  ],
  edges: [{ id: 'e1', source: 'a', target: 'b', origin: 'agent' }]
}

/** Stands for the PNG the window answers: the verb writes the bytes, it does not read them. */
const BYTES = Buffer.from('\x89PNG\r\n\x1a\nthe drawn board', 'latin1')
const DRAWN = { ok: true, data: BYTES.toString('base64'), width: 848, height: 208, scale: 2 }

let root: string
let folder: string
let outside: string

const boardFile = (): string =>
  path.join(folder, '.harnu', 'out', 'canvas', 'board.harnucanvas.json')
const defaultOut = (): string => path.join(path.dirname(boardFile()), 'exports', 'board.png')

function writeBoard(doc: CanvasDocument, name = 'board'): void {
  const file = path.join(folder, '.harnu', 'out', 'canvas', `${name}.harnucanvas.json`)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, serializeCanvasDocument(doc), 'utf8')
}

interface Sent {
  requestId: string
  command: string
  payload: { doc: CanvasDocument; dir: string; ids?: string[]; size?: string }
}

/** A bridge wired as the app wires it, over a window that answers `reply`. */
function wired(reply: () => unknown = () => ({ ...DRAWN, problems: [] })): {
  bridge: CommandBridge
  sent: Sent[]
} {
  const sent: Sent[] = []
  const win = {
    isDestroyed: () => false,
    webContents: {
      isLoading: () => false,
      send: (_channel: string, message: Sent) => {
        sent.push(message)
        queueMicrotask(() => bridge.ack(message.requestId, reply()))
      }
    }
  }
  const bridge = registerCommandBridge(() => win as unknown as BrowserWindow).bridge
  ipc.on.get('renderer:ready')!()
  return { bridge, sent }
}

function run(
  args: Record<string, unknown>,
  ctx: { bridge?: CommandBridge; denyFolders?: string[] } = {}
): Promise<CallToolResult> {
  const handler = WIRED_TOOLS.find((t) => t.op === 'export_canvas')!.handler!
  return handler({ folder, format: 'png', ...args }, {
    folder,
    folders: [],
    denyFolders: ctx.denyFolders ?? [],
    bridge: 'bridge' in ctx ? ctx.bridge : wired().bridge
  } as never) as Promise<CallToolResult>
}

function text(res: CallToolResult): string {
  const first = res.content[0]
  if (!first || first.type !== 'text') throw new Error('expected a text content block')
  return first.text
}

/** Every file under the temporary root, with its bytes: what "writes nothing" is measured on. */
function snapshot(dir = root): Record<string, string> {
  const out: Record<string, string> = {}
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out[`${full}/`] = ''
      Object.assign(out, snapshot(full))
    } else if (entry.isSymbolicLink()) out[full] = 'link'
    else out[full] = readFileSync(full, 'base64')
  }
  return out
}

async function refused(
  args: Record<string, unknown>,
  code: string,
  ctx?: { bridge?: CommandBridge; denyFolders?: string[] }
): Promise<void> {
  const before = snapshot()
  const res = await run(args, ctx)
  expect(res.isError, `${JSON.stringify(args)} was answered: ${text(res)}`).toBe(true)
  expect(JSON.parse(text(res))).toMatchObject({ ok: false, error: code })
  expect(snapshot(), `${JSON.stringify(args)} wrote something`).toEqual(before)
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-export-canvas-'))
  folder = path.join(root, 'repo')
  outside = path.join(root, 'outside')
  mkdirSync(folder)
  mkdirSync(outside)
  ;(globalThis as Record<string, unknown>).__TEST_ROOT__ = folder
  writeBoard(BOARD)
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
  delete (globalThis as Record<string, unknown>).__TEST_ROOT__
})

describe('writes the export', () => {
  it('next to the board when no `out` is given, and says what it wrote', async () => {
    const window = wired()
    const boardBytes = await fs.readFile(boardFile())
    const res = await run({}, { bridge: window.bridge })

    expect(res.isError).toBeFalsy()
    expect(JSON.parse(text(res))).toEqual({
      ok: true,
      path: defaultOut(),
      format: 'png',
      bytes: BYTES.length,
      width: 848,
      height: 208,
      scale: 2
    })
    expect(res.content).toHaveLength(1)
    expect((await fs.readFile(defaultOut())).equals(BYTES)).toBe(true)
    // The board itself is untouched.
    expect((await fs.readFile(boardFile())).equals(boardBytes)).toBe(true)
    // No temporary file is left behind.
    expect(readdirSync(path.dirname(defaultOut()))).toEqual(['board.png'])
    // The window is asked for the export's own size, of the saved file.
    expect(window.sent).toHaveLength(1)
    expect(window.sent[0].command).toBe('canvas.picture')
    expect(window.sent[0].payload.size).toBe('export')
    expect(window.sent[0].payload.dir).toBe(path.dirname(boardFile()))
    expect(window.sent[0].payload.doc.nodes.map((n) => n.id)).toEqual(['a', 'b'])
    expect(window.sent[0].payload.ids).toBeUndefined()
  })

  it('at `out`, relative or absolute, creating the folder', async () => {
    const relative = await run({ out: 'docs/images/flow.png' })
    expect(JSON.parse(text(relative)).path).toBe(path.join(folder, 'docs', 'images', 'flow.png'))
    expect(existsSync(path.join(folder, 'docs', 'images', 'flow.png'))).toBe(true)

    const absolute = path.join(folder, 'art', 'deep', 'flow.PNG')
    const res = await run({ out: absolute })
    expect(JSON.parse(text(res)).path).toBe(absolute)
    expect((await fs.readFile(absolute)).equals(BYTES)).toBe(true)
  })

  it('over an earlier export', async () => {
    mkdirSync(path.dirname(defaultOut()), { recursive: true })
    writeFileSync(defaultOut(), 'an older export')
    const res = await run({})
    expect(res.isError).toBeFalsy()
    expect((await fs.readFile(defaultOut())).equals(BYTES)).toBe(true)
  })

  it('of the nodes `ids` names, from the board `path` names', async () => {
    writeBoard(BOARD, 'other')
    const window = wired()
    const res = await run(
      { path: '.harnu/out/canvas/other.harnucanvas.json', ids: ['e1'] },
      { bridge: window.bridge }
    )
    expect(JSON.parse(text(res)).path).toBe(path.join(path.dirname(defaultOut()), 'other.png'))
    expect(window.sent[0].payload.ids).toEqual(['e1'])
  })

  it('in a folder that is itself reached through a link', async () => {
    const alias = path.join(root, 'alias')
    await fs.symlink(folder, alias)
    const real = folder
    folder = alias
    ;(globalThis as Record<string, unknown>).__TEST_ROOT__ = alias
    const res = await run({ out: 'shots/x.png' })
    expect(res.isError, text(res)).toBeFalsy()
    expect(existsSync(path.join(real, 'shots', 'x.png'))).toBe(true)
  })

  it('is gated like draw_canvas and is never replayed', () => {
    const def = toolByName('export_canvas')!
    const draw = toolByName('draw_canvas')!
    expect(def.mutates).toBe(true)
    expect(def.grantable).toBe(draw.grantable)
    expect(def.alwaysAllowable).toBe(draw.alwaysAllowable)
    expect(def.silentAllowInAgentFolder).toBe(draw.silentAllowInAgentFolder)
    expect(isGrantableVerb('export_canvas')).toBe(true)
    // An identical call must draw the board as it is now, not answer from the last one.
    expect(def.replayable?.({ folder, format: 'png' })).toBe(false)

    const args = { folder, path: 'x', format: 'png', ids: ['a'], out: 'y.png' }
    const input = buildPlanInput('export_canvas', args, folder)
    expect(input).toEqual(args)
    expect(parseToolInput('export_canvas', input).ok).toBe(true)
  })
})

describe('refuses and writes nothing', () => {
  it('an `out` outside the folder', async () => {
    await refused({ out: '../outside/x.png' }, 'PATH_NOT_ALLOWED')
    await refused({ out: path.join(outside, 'x.png') }, 'PATH_NOT_ALLOWED')
    await refused({ out: 'docs/../../x.png' }, 'PATH_NOT_ALLOWED')
    await refused({ out: `${folder}-sibling/x.png` }, 'PATH_NOT_ALLOWED')
  })

  it('an `out` that leaves the folder through a link', async () => {
    await fs.symlink(outside, path.join(folder, 'linked'))
    await refused({ out: 'linked/x.png' }, 'PATH_NOT_ALLOWED')
    await refused({ out: 'linked/new/deeper/x.png' }, 'PATH_NOT_ALLOWED')

    writeFileSync(path.join(outside, 'theirs.png'), 'theirs')
    await fs.symlink(path.join(outside, 'theirs.png'), path.join(folder, 'theirs.png'))
    await refused({ out: 'theirs.png' }, 'PATH_NOT_ALLOWED')

    // A link that leads nowhere yet.
    await fs.symlink(path.join(outside, 'later'), path.join(folder, 'dangling'))
    await refused({ out: 'dangling/x.png' }, 'PATH_NOT_ALLOWED')
    await fs.symlink(path.join(outside, 'later.png'), path.join(folder, 'dangling.png'))
    await refused({ out: 'dangling.png' }, 'PATH_NOT_ALLOWED')
  })

  it('the default place, when `exports` is a link out of the folder', async () => {
    await fs.symlink(outside, path.dirname(defaultOut()))
    await refused({}, 'PATH_NOT_ALLOWED')
  })

  it('an `out` in .git or in project memory, also through a link', async () => {
    mkdirSync(path.join(folder, '.git', 'hooks'), { recursive: true })
    mkdirSync(path.join(folder, '.harnu', 'memory'), { recursive: true })
    await fs.symlink(path.join(folder, '.git'), path.join(folder, 'to-git'))
    await fs.symlink(path.join(folder, '.harnu', 'memory'), path.join(folder, 'to-memory'))
    for (const out of [
      '.git/x.png',
      '.git/hooks/x.png',
      '.GIT/x.png',
      'sub/.git/x.png',
      '.harnu/memory/x.png',
      '.harnu/memory/roadmap/x.png',
      'nested/.harnu/memory/x.png',
      'to-git/x.png',
      'to-memory/x.png'
    ]) {
      await refused({ out }, 'PATH_NOT_ALLOWED')
    }
  })

  it('an `out` named .png that is a link to another kind of file in the folder', async () => {
    writeFileSync(path.join(folder, 'package.json'), '{}')
    await fs.symlink(path.join(folder, 'package.json'), path.join(folder, 'innocent.png'))
    await refused({ out: 'innocent.png' }, 'PATH_NOT_ALLOWED')
  })

  it('an `out` with the wrong extension', async () => {
    for (const out of ['x.svg', 'x', 'x.png.sh', 'package.json']) {
      await refused({ out }, 'PATH_NOT_ALLOWED')
    }
  })

  it('a board it may not read, an empty board and an unknown id', async () => {
    writeBoard({ ...BOARD, nodes: [], edges: [] }, 'empty')
    await refused({ path: '.harnu/out/canvas/empty.harnucanvas.json' }, 'EMPTY_BOARD')
    await refused({ ids: ['a', 'nope'] }, 'UNKNOWN_ID')
    await refused({ path: 'board.harnucanvas.json' }, 'PATH_NOT_ALLOWED')
  })

  it('a format it does not write', async () => {
    await refused({ format: 'gif', out: 'x.gif' }, 'BAD_ARGS')
    expect(parseToolInput('export_canvas', { folder, format: 'gif' }).ok).toBe(false)
    expect(parseToolInput('export_canvas', { folder }).ok).toBe(false)
  })

  it('with no window, or a window that does not answer with a picture', async () => {
    mkdirSync(path.dirname(defaultOut()), { recursive: true })
    writeFileSync(defaultOut(), 'an older export')
    await refused({}, 'NO_WINDOW', { bridge: undefined })
    await refused({}, 'PICTURE_FAILED', { bridge: wired(() => ({ ok: false })).bridge })
    await refused({}, 'PICTURE_TIMEOUT', {
      bridge: {
        dispatch: () => Promise.reject(new CommandBridgeError('TIMEOUT', 'timed out'))
      } as unknown as CommandBridge
    })
  })

  it.skipIf(process.getuid?.() === 0)(
    'keeps an earlier export when the new one cannot be written',
    async () => {
      mkdirSync(path.dirname(defaultOut()), { recursive: true })
      writeFileSync(defaultOut(), 'an older export')
      await fs.chmod(path.dirname(defaultOut()), 0o500)
      try {
        await refused({}, 'WRITE_FAILED')
      } finally {
        await fs.chmod(path.dirname(defaultOut()), 0o700)
      }
    }
  )

  it('in a blocked folder', async () => {
    const def = toolByName('export_canvas')!
    const plan = planToolCall({
      tool: def.name,
      input: { folder, format: 'png' },
      policy: {
        serverEnabled: true,
        denyFolders: [folder],
        allowFolders: [folder],
        knownRoots: [folder]
      },
      now: Date.parse(NOW)
    })
    expect(plan.verdict).toBe('deny')
    expect(JSON.stringify(plan)).toContain('FOLDER_NOT_ALLOWED')

    // A block inside the folder covers what `out` names there.
    const blocked = path.join(folder, 'private')
    mkdirSync(blocked)
    await refused({ out: 'private/x.png' }, 'FOLDER_NOT_ALLOWED', {
      bridge: wired().bridge,
      denyFolders: [blocked]
    })
  })

  it('from a read-only automation', () => {
    expect(MCP_TOOLS.some((t) => t.name === 'export_canvas')).toBe(true)
    expect(OBSERVE_MCP_DENY).toContain('mcp__harnu__export_canvas')
    expect(OBSERVE_MCP_ALLOW.some((v) => v.endsWith('__export_canvas'))).toBe(false)
  })
})

/** Stands for the file the window answers for `svg`: text, in board units. */
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="424" height="104">ü</svg>'
const DRAWN_SVG = { ok: true, data: SVG, width: 424, height: 104, scale: 1, problems: [] }

describe('writes an SVG', () => {
  const svgOut = (): string => path.join(path.dirname(boardFile()), 'exports', 'board.svg')
  const svg = (
    args: Record<string, unknown> = {},
    ctx: { bridge?: CommandBridge; denyFolders?: string[] } = {}
  ): Promise<CallToolResult> =>
    run({ format: 'svg', ...args }, { bridge: wired(() => DRAWN_SVG).bridge, ...ctx })

  it('next to the board, as UTF-8 text, and says what it wrote', async () => {
    const window = wired(() => DRAWN_SVG)
    const res = await svg({}, { bridge: window.bridge })

    expect(res.isError, text(res)).toBeFalsy()
    expect(JSON.parse(text(res))).toEqual({
      ok: true,
      path: svgOut(),
      format: 'svg',
      bytes: Buffer.byteLength(SVG),
      width: 424,
      height: 104,
      scale: 1
    })
    expect(await fs.readFile(svgOut(), 'utf8')).toBe(SVG)
    expect(window.sent[0].payload).toMatchObject({ size: 'export', format: 'svg' })
  })

  it('at `out` with `ids`, over an earlier export, and draws a `png` as before', async () => {
    mkdirSync(path.join(folder, 'docs'))
    writeFileSync(path.join(folder, 'docs', 'flow.svg'), 'an older export')
    const window = wired(() => DRAWN_SVG)
    const res = await svg({ out: 'docs/flow.svg', ids: ['a'] }, { bridge: window.bridge })
    expect(JSON.parse(text(res)).path).toBe(path.join(folder, 'docs', 'flow.svg'))
    expect(await fs.readFile(path.join(folder, 'docs', 'flow.svg'), 'utf8')).toBe(SVG)
    expect(window.sent[0].payload.ids).toEqual(['a'])

    const png = wired()
    await run({}, { bridge: png.bridge })
    expect(png.sent[0].payload).not.toHaveProperty('format')
  })

  it('refuses under the rules of the PNG, writing nothing', async () => {
    const bridge = wired(() => DRAWN_SVG).bridge
    const no = (args: Record<string, unknown>, code: string, ctx = {}): Promise<void> =>
      refused({ format: 'svg', ...args }, code, { bridge, ...ctx })

    await no({ out: '../outside/x.svg' }, 'PATH_NOT_ALLOWED')
    await no({ out: 'x.png' }, 'PATH_NOT_ALLOWED')
    await no({ out: '.git/x.svg' }, 'PATH_NOT_ALLOWED')
    await no({ out: '.harnu/memory/x.svg' }, 'PATH_NOT_ALLOWED')
    await fs.symlink(outside, path.join(folder, 'linked'))
    await no({ out: 'linked/x.svg' }, 'PATH_NOT_ALLOWED')
    await no({ ids: ['nope'] }, 'UNKNOWN_ID')
    writeBoard({ ...BOARD, nodes: [], edges: [] }, 'empty')
    await no({ path: '.harnu/out/canvas/empty.harnucanvas.json' }, 'EMPTY_BOARD')
    await refused({ format: 'svg' }, 'NO_WINDOW', { bridge: undefined })
    // A window that answers something that is not an SVG.
    await refused({ format: 'svg' }, 'PICTURE_FAILED', { bridge: wired().bridge })
    const blocked = path.join(folder, 'private')
    mkdirSync(blocked)
    await no({ out: 'private/x.svg' }, 'FOLDER_NOT_ALLOWED', { denyFolders: [blocked] })
  })
})
