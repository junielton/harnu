/**
 * T478 — a mutating verb that opts out of replay (`replayable: false`, i.e. `spawn_terminal`) has
 * no idempotency `callId`, but it is still a mutation: when it trips the tool deadline it must
 * keep its timeout and late-completion audit entries just like a replayable mutation.
 * A timed-out read only records the timeout.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: (): string => '/tmp', getAppPath: (): string => '/tmp' },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

import { actuate } from '../src/main/mcp/server'
import { TOOL_CALL_DEADLINE_MS } from '../src/main/mcp/deadline'
import { getAuditLog } from '../src/main/mcp/audit-log'
import { _resetIdempotencyRegistry } from '../src/main/mcp/idempotency-registry'
import type { McpToolDef } from '../src/main/mcp/tool-catalog'

type Ctx = Parameters<typeof actuate>[2]
const ctx = { folder: '/work/app', folders: [], denyFolders: [], bridge: undefined } as Ctx
const ok: CallToolResult = { content: [{ type: 'text', text: '{"ok":true}' }] }

function def(over: Partial<McpToolDef>, handler: McpToolDef['handler']): McpToolDef {
  return {
    name: 'x',
    description: 'x',
    inputSchema: {} as never,
    mutates: true,
    op: 'spawn_terminal',
    handler,
    ...over
  } as McpToolDef
}

/** Run one call whose handler settles AFTER the deadline, and let the late settlement land. */
async function runLate(d: McpToolDef): Promise<CallToolResult> {
  let release!: () => void
  const slow = new Promise<CallToolResult>((resolve) => {
    release = () => resolve(ok)
  })
  d.handler = (): Promise<CallToolResult> => slow
  const p = actuate(d, {}, ctx)
  await vi.advanceTimersByTimeAsync(TOOL_CALL_DEADLINE_MS + 1)
  const res = await p
  release()
  await vi.advanceTimersByTimeAsync(1)
  return res
}

beforeEach(() => {
  vi.useFakeTimers()
  _resetIdempotencyRegistry()
})
afterEach(() => vi.useRealTimers())

describe('actuate — TOOL_TIMEOUT trail for a non-replayable mutation', () => {
  it('a replayable mutation keeps its timeout audit entry and late-completion trail (baseline)', async () => {
    const offset = getAuditLog().length
    const res = await runLate(def({ op: 'create_session' }, undefined))
    expect(res.isError).toBe(true)
    expect(
      getAuditLog()
        .slice(offset)
        .map((r) => r.verdict)
    ).toEqual(['timeout', 'late-completion'])
  })

  it('a non-replayable mutation (spawn_terminal) keeps the SAME trail', async () => {
    const offset = getAuditLog().length
    const res = await runLate(def({ op: 'spawn_terminal', replayable: false }, undefined))
    expect(res.isError).toBe(true)
    expect(
      getAuditLog()
        .slice(offset)
        .map((r) => r.verdict)
    ).toEqual(['timeout', 'late-completion'])
  })

  it('a read records the timeout without a late mutation entry', async () => {
    const offset = getAuditLog().length
    await runLate(def({ op: 'list_terminals', mutates: false }, undefined))
    expect(
      getAuditLog()
        .slice(offset)
        .map((r) => r.verdict)
    ).toEqual(['timeout'])
  })
})
