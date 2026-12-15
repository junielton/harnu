/**
 * The MCP terminal fence (spec 2026-12-09 typing path, S-3a). A terminal id can be bound to a new
 * PTY while a `read_terminal` or a `send_terminal` is waiting, and `writeTerminalPty` finds the PTY
 * by id. Both verbs keep the `ptyId` their first gate saw: once it differs, nothing is returned from
 * the screen and nothing more is typed.
 *
 * Driven through `handleToolCall`, over the real `pty.ts` with a fake node-pty.
 */
import { promises as fs } from 'fs'
import path from 'path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

const h = vi.hoisted(() => ({
  userDataDir: '',
  open: '',
  blocked: false,
  procs: [] as Array<{
    writes: string[]
    onWrite: ((data: string) => void) | null
    emitData: (d: string) => void
    emitExit: (code: number) => void
  }>
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

vi.mock('node-pty', () => ({
  spawn: (): unknown => {
    const dataCbs: Array<(d: string) => void> = []
    const exitCbs: Array<(e: { exitCode: number }) => void> = []
    const proc = {
      pid: 4343,
      writes: [] as string[],
      onWrite: null as ((data: string) => void) | null,
      onData: (cb: (d: string) => void): void => {
        dataCbs.push(cb)
      },
      onExit: (cb: (e: { exitCode: number }) => void): void => {
        exitCbs.push(cb)
      },
      write: (data: string): void => {
        proc.writes.push(data)
        proc.onWrite?.(data)
      },
      resize: (): void => {},
      kill: (): void => {},
      pause: (): void => {},
      resume: (): void => {},
      emitData: (d: string): void => dataCbs.forEach((cb) => cb(d)),
      emitExit: (code: number): void => exitCbs.forEach((cb) => cb({ exitCode: code }))
    }
    h.procs.push(proc)
    return proc
  }
}))

vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readUserProjects: async (): Promise<unknown> => ({
    projects: [{ path: h.open, ...(h.blocked ? { agentDenied: true } : {}) }]
  })
}))

import { handleToolCall, registerMcpServer } from '../src/main/mcp/server'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { createConfirmCore } from '../src/main/mcp/confirm-core'
import { terminalRegistry } from '../src/main/terminal-registry'
import { disconnectTerminal } from '../src/main/terminal-gate'
import { dropScreenModel, ScreenModel } from '../src/main/terminal-screen'
import { terminalWriteQueue } from '../src/main/terminal-write-queue'
import { writeMcpAsk, writeAgentTerminalWrites } from '../src/main/mcp/prefs'
import { _resetIdempotencyRegistry } from '../src/main/mcp/idempotency-registry'
import { _resetInflightRegistry } from '../src/main/mcp/inflight-session-registry'
import { realTmpdir } from './helpers/tmp'

const def = (op: string): (typeof WIRED_TOOLS)[number] => WIRED_TOOLS.find((t) => t.op === op)!
const spawnHandler = def('spawn_terminal').handler!
type Ctx = Parameters<typeof spawnHandler>[1]
type Proc = (typeof h.procs)[number]

const spawnCtx = (): Ctx =>
  ({
    folder: h.open,
    folders: [{ path: h.open, alias: path.basename(h.open), sessions: [] }],
    denyFolders: [],
    bridge: {
      dispatch: vi.fn(async (_c: string, p: unknown) => ({
        paneId: (p as { paneId: string }).paneId
      }))
    }
  }) as unknown as Ctx

function body(res: CallToolResult): Record<string, unknown> {
  const first = res.content[0]
  if (!first || first.type !== 'text') throw new Error('expected text content')
  try {
    return JSON.parse(first.text)
  } catch {
    return { error: first.text }
  }
}

const call = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> =>
  body(await handleToolCall(def(op), args))

async function spawnAgent(): Promise<{ id: string; ptyId: string; proc: Proc }> {
  const ack = body(await spawnHandler({ folder: h.open }, spawnCtx()))
  const id = ack.terminalId as string
  return { id, ptyId: terminalRegistry.get(id)!.ptyId, proc: h.procs.at(-1)! }
}

/** A terminal with a screen of its own, and a second PTY its id can be bound to. */
async function twoPtys(): Promise<{
  id: string
  first: Proc
  other: Proc
  rebind: () => void
}> {
  const first = await spawnAgent()
  const second = await spawnAgent()
  terminalRegistry.forget(second.id)
  dropScreenModel(second.id)
  first.proc.emitData('SCREEN-OF-THE-FIRST-PTY\r\n')
  const rebind = (): void => {
    const rec = terminalRegistry.get(first.id)!
    terminalRegistry.forget(first.id)
    terminalRegistry.register({
      terminalId: first.id,
      ptyId: second.ptyId,
      folder: rec.folder,
      origin: rec.origin,
      ownerSessionId: null,
      size: rec.size
    })
  }
  return { id: first.id, first: first.proc, other: second.proc, rebind }
}

/** Run `interrupt` while the screen model's next `method` is pending. */
function during(method: 'read' | 'prepareSend', interrupt: () => void): void {
  const original = ScreenModel.prototype[method] as (...args: unknown[]) => Promise<unknown>
  vi.spyOn(ScreenModel.prototype, method).mockImplementationOnce(async function (
    this: ScreenModel,
    ...args: unknown[]
  ) {
    const result = await original.apply(this, args)
    interrupt()
    return result as never
  })
}

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-fence-ud-'))
  h.open = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-fence-open-'))
  const pty = await import('../src/main/pty')
  pty.registerPtyHandlers(() => null)
})

beforeEach(async () => {
  h.procs.length = 0
  h.blocked = false
  await registerMcpServer(() => null, {
    bridge: { dispatch: vi.fn(async () => ({})) } as never,
    confirm: createConfirmCore({
      send: () => true,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      now: () => Date.now()
    })
  })
  _resetIdempotencyRegistry()
  _resetInflightRegistry()
  await writeMcpAsk(false)
  await writeAgentTerminalWrites(true)
})

afterEach(() => {
  vi.restoreAllMocks()
  for (const r of terminalRegistry.list()) {
    terminalWriteQueue.prune(() => false)
    terminalRegistry.forget(r.terminalId)
    dropScreenModel(r.terminalId)
  }
})

describe('a rebound terminal id gets no output and no write', () => {
  it('read_terminal returns no screen when the id is rebound while it reads', async () => {
    const { id, rebind } = await twoPtys()
    during('read', rebind)
    const out = await call('read_terminal', { terminalId: id })
    expect(out.error).toContain('TERMINAL_EXITED')
    expect(JSON.stringify(out)).not.toContain('SCREEN-OF-THE-FIRST-PTY')
  })

  it('send_terminal types nothing when the id is rebound before its first write', async () => {
    const { id, first, other, rebind } = await twoPtys()
    during('prepareSend', rebind)
    const out = await call('send_terminal', { terminalId: id, input: 'rm -rf build' })
    expect(out.error).toContain('TERMINAL_EXITED')
    expect([first.writes, other.writes]).toEqual([[], []])
  })

  it('send_terminal writes nothing more when the id is rebound between two writes', async () => {
    const { id, first, other, rebind } = await twoPtys()
    // An Esc followed by more bytes goes out as two writes, 50 ms apart.
    first.onWrite = () => rebind()
    const out = await call('send_terminal', { terminalId: id, keys: ['Esc', 'Enter'] })
    expect(out).toMatchObject({ ok: false, error: 'SEND_INCOMPLETE', reason: 'TERMINAL_EXITED' })
    expect(first.writes).toEqual(['\x1b'])
    expect(other.writes).toEqual([])
  })

  it('send_terminal returns no screen when the id is rebound during its last read', async () => {
    const { id, other, rebind } = await twoPtys()
    during('read', rebind)
    const out = await call('send_terminal', {
      terminalId: id,
      input: 'ls',
      waitFor: { pattern: 'SCREEN', idleMs: 50, timeoutMs: 200 }
    })
    expect(out).toMatchObject({
      ok: true,
      state: 'exited',
      output: '',
      cursor: null,
      sent: { inputChars: 2, keys: [] }
    })
    expect(out.wait).not.toHaveProperty('match')
    expect(JSON.stringify(out)).not.toContain('SCREEN-OF-THE-FIRST-PTY')
    expect(other.writes).toEqual([])
  })

  it('read_terminal returns no screen when the folder is blocked while it reads', async () => {
    const { id } = await twoPtys()
    during('read', () => (h.blocked = true))
    const out = await call('read_terminal', { terminalId: id })
    expect(out.error).toContain('FOLDER_NOT_ALLOWED')
    expect(JSON.stringify(out)).not.toContain('SCREEN-OF-THE-FIRST-PTY')
  })

  it('read_terminal returns no screen when the operator disconnects while it reads', async () => {
    const { id } = await twoPtys()
    during('read', () => disconnectTerminal(id))
    const out = await call('read_terminal', { terminalId: id })
    expect(out.error).toContain('TERMINAL_DISCONNECTED')
    expect(JSON.stringify(out)).not.toContain('SCREEN-OF-THE-FIRST-PTY')
  })
})

describe('a terminal that ends before its spawn is answered (S-3b-1, AC-12)', () => {
  it('a terminal that ended while its pane opened is not reported as running', async () => {
    const ctx = spawnCtx()
    ctx.bridge!.dispatch = vi.fn(async (_c: string, p: unknown) => {
      h.procs.at(-1)!.emitExit(3)
      return { paneId: (p as { paneId: string }).paneId }
    }) as never
    const ack = body(await spawnHandler({ folder: h.open }, ctx))
    expect(ack).toMatchObject({ ok: true, state: 'exited', exit: { code: 3, reason: 'natural' } })
  })
})
