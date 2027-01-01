/**
 * Canvas map S-4: `draw_canvas` with "ask before agent actions" on, through the REAL
 * `handleToolCall` pipeline.
 *
 * The picture travels beside the answer's JSON, in a block of its own. Two paths rebuild the answer
 * from the JSON: a mission grant adds the budget left, and a confirm answered late is read back with
 * `get_approval`. Both have to keep the picture (AC-23).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

const h = vi.hoisted(() => ({ userDataDir: '', folder: '' }))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => process.cwd()
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readUserProjects: async (): Promise<unknown> => ({ projects: [{ path: h.folder }] })
}))
vi.mock('../src/main/markdown-read', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  markdownKnownRoots: async (): Promise<string[]> => [h.folder]
}))

import { handleToolCall, registerMcpServer, closeMcpServer } from '../src/main/mcp/server'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { writeMcpAsk } from '../src/main/mcp/prefs'
import { createGrant } from '../src/main/mcp/grant-registry'
import { CONFIRM_WINDOW_MS, type ConfirmOutcome } from '../src/main/mcp/confirm-core'
import type { CommandBridge } from '../src/main/command-bridge'
import { realTmpdir } from './helpers/tmp'
import { recordingIdle } from '../src/main/artifacts/record'

const PNG = 'aGVsbG8='

const PICTURE = { type: 'image', data: PNG, mimeType: 'image/png' }

/** The operator's answer to the confirm raised last. */
let allow = (): void => {}

const call = (op: string, args: Record<string, unknown>): Promise<CallToolResult> =>
  handleToolCall(
    WIRED_TOOLS.find((t) => t.op === op)!,
    args
  )

const draw = (label: string): Promise<CallToolResult> =>
  call('draw_canvas', {
    folder: h.folder,
    ops: [{ op: 'add_node', shape: 'box', label }],
    open: false
  })

const json = (res: CallToolResult): Record<string, unknown> => {
  const [first] = res.content
  if (first?.type !== 'text') throw new Error('expected a text content block')
  return JSON.parse(first.text)
}

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-grant-ud-'))
  h.folder = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-grant-repo-'))
  const bridge = {
    dispatch: async () => ({
      ok: true,
      data: PNG,
      width: 100,
      height: 80,
      scale: 1,
      problems: []
    })
  } as unknown as CommandBridge
  const confirm = {
    park: () => ({
      kind: 'parked',
      id: 'confirm-1',
      settled: new Promise<ConfirmOutcome>((resolve) => {
        allow = () => resolve({ verdict: 'allow', reason: 'RESPONDED' })
      })
    })
  }
  await registerMcpServer(() => null, { bridge, confirm: confirm as never })
  await writeMcpAsk(true)
})

afterAll(async () => {
  vi.useRealTimers()
  await closeMcpServer()
  // A verb does not wait for its artifact record: let it end before the folder goes.
  await recordingIdle()
  await fs.rm(h.userDataDir, { recursive: true, force: true })
  await fs.rm(h.folder, { recursive: true, force: true })
})

describe('draw_canvas with "ask before agent actions" on', () => {
  it('keeps the picture of a confirm answered late', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let pending: CallToolResult | undefined
    void draw('late').then((res) => (pending = res))
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(CONFIRM_WINDOW_MS)
      expect(pending).toBeDefined()
    })
    expect(json(pending!)).toMatchObject({ status: 'pending', approvalId: 'confirm-1' })
    vi.useRealTimers()

    allow()
    await vi.waitFor(async () => {
      const res = await call('get_approval', { approvalId: 'confirm-1' })
      expect(json(res)).toMatchObject({ status: 'allowed', result: { ok: true } })
      expect(res.content[1]).toEqual(PICTURE)
    })
  })

  it('keeps the picture beside the budget of a mission grant', async () => {
    createGrant({
      goal: 'diagram the services',
      folders: [h.folder],
      verbs: ['draw_canvas'],
      budget: 3,
      ttlMinutes: 5
    })

    const res = await draw('granted')

    expect(res.isError).toBeFalsy()
    expect(json(res)).toMatchObject({ ok: true, grantBudgetRemaining: 2 })
    expect(res.content[1]).toEqual(PICTURE)
  })
})
