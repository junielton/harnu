/**
 * T545 F6: arming a session of another client. It is refused, with the reason, unless the client says
 * it asks Harnu before each tool call of that session; and it touches nothing of Claude's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { realTmpdir } from './helpers/tmp'

let userDataDir = ''
vi.mock('electron', () => ({
  app: { getPath: () => userDataDir, isPackaged: false, getAppPath: () => process.cwd() },
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
/** Who holds which session. As in `pty.ts`, another client's row is under its bare id or its launch id. */
const held = vi.hoisted(() => new Map<string, 'agent' | 'operator'>())
vi.mock('../src/main/pty', async (orig) => ({
  ...(await orig<object>()),
  sessionOwnedByHarnu: (key: string) => held.has(key),
  spawnOriginForSession: (key: string) => held.get(key)
}))

import { registerFactoryForTests, resetAdaptersForTests } from '../src/main/adapter-registry'
import { resetAdapterRouterForTests, routeAdapterEvent } from '../src/main/adapter-router'
import type { FolderEntry } from '../src/main/folder-model'
import {
  _resetInflightRegistry,
  registerInflightSession
} from '../src/main/mcp/inflight-session-registry'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { armedFolderOf, listArmedSessionIds, sweepOnBoot } from '../src/main/orchestrator-guard'
import { armRow, disarmRow, enforcedArmedIds, refreshRowGate } from '../src/main/orchestrator-role'
import { installSignalMonitor, type SignalMonitor } from '../src/main/session-signal'
import { ALL_OFF_MANIFEST } from '../src/shared/capability-gates'
import type { AgentAdapter, ToolGateReading } from '../src/shared/agent-adapter'

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const CLAUDE_ID = '6a1f3a8e-2b4c-4d5e-8f90-123456789abc'
let folder = ''
let reading: ToolGateReading
const toolGate = vi.fn(async () => reading)
const NOT_TRUSTED = 'Codex CLI does not trust Harnu’s hook yet.'

const folders = (): FolderEntry[] => [
  {
    path: folder,
    alias: 'example-web',
    sessions: [
      { sessionId: ID, provider: 'fake', projectPath: folder, status: 'idle', agents: [] },
      { sessionId: CLAUDE_ID, provider: 'claude', projectPath: folder, status: 'idle', agents: [] }
    ]
  } as unknown as FolderEntry
]
const verb = async (op: string, sessionId: string): Promise<Record<string, unknown>> => {
  const res: CallToolResult = await WIRED_TOOLS.find((t) => t.op === op)!.handler!({ sessionId }, {
    folder,
    folders: folders(),
    denyFolders: [],
    bridge: undefined
  } as never)
  const first = res.content[0]
  return JSON.parse(first.type === 'text' ? first.text : '{}')
}
const claudeSettings = (): boolean => existsSync(join(folder, '.claude/settings.local.json'))

let unregister: () => void
beforeEach(() => {
  userDataDir = mkdtempSync(join(realTmpdir(), 'role-ud-'))
  folder = mkdtempSync(join(realTmpdir(), 'role-folder-'))
  reading = { on: true }
  held.clear()
  held.set(ID, 'agent')
  toolGate.mockClear()
  unregister = registerFactoryForTests('fake', {
    make: () => ({ id: 'fake', displayName: 'Fake CLI', toolGate }) as unknown as AgentAdapter,
    defaults: ALL_OFF_MANIFEST
  })
})
afterEach(() => {
  unregister()
  _resetInflightRegistry()
  resetAdapterRouterForTests()
  resetAdaptersForTests()
  installSignalMonitor(null)
})

describe('orchestrator_arm on another client’s session', () => {
  it('is refused with the client’s reason, and arms nothing', async () => {
    reading = { on: false, why: NOT_TRUSTED }
    const res = await verb('orchestrator_arm', `fake:${ID}`)
    expect(res).toMatchObject({ error: 'GUARD_NOT_ENFORCED' })
    expect(res.message).toContain(NOT_TRUSTED)
    expect(toolGate).toHaveBeenCalledWith({ nativeId: ID })
    expect(await listArmedSessionIds()).toEqual([])
  })

  it('arms under the session’s address, asked fresh, and writes nothing for Claude', async () => {
    expect(await verb('orchestrator_arm', `fake:${ID}`)).toMatchObject({ ok: true, armed: true })
    expect(await armedFolderOf(`fake:${ID}`)).toBe(folder)
    expect(await armedFolderOf(ID)).toBeNull()
    expect(claudeSettings()).toBe(false)
    expect(await verb('orchestrator_disarm', `fake:${ID}`)).toMatchObject({ ok: true })
    expect(await listArmedSessionIds()).toEqual([])
  })

  it('knows the session by the id Harnu launched it under too', async () => {
    held.clear()
    held.set('synthetic-1', 'agent')
    const ref = { harnuSessionId: 'synthetic-1', nativeId: ID }
    routeAdapterEvent('fake', {
      ref,
      at: 1,
      type: 'session.started',
      provider: 'fake',
      cwd: folder
    })
    routeAdapterEvent('fake', { ref, at: 1, type: 'identity.bound', ...ref })
    expect(await verb('orchestrator_arm', `fake:${ID}`)).toMatchObject({ ok: true, armed: true })
    expect(await listArmedSessionIds()).toEqual([`fake:${ID}`])
    expect(await verb('orchestrator_disarm', `fake:${ID}`)).toMatchObject({ ok: true })
    expect(await listArmedSessionIds()).toEqual([])
  })

  it.each([
    ['the operator’s own', 'TARGET_OPERATOR_OWNED', 'operator'],
    ['one Harnu does not run', 'TARGET_NOT_HARNU_SPAWNED', null]
  ] as const)('%s is neither armed nor disarmed', async (_name, error, by) => {
    held.clear()
    if (by) held.set(ID, by)
    await armRow(ID, folder, folders())
    expect(await verb('orchestrator_disarm', `fake:${ID}`)).toMatchObject({ error })
    expect(await listArmedSessionIds()).toEqual([`fake:${ID}`])
    await disarmRow(ID, folders())
    expect(await verb('orchestrator_arm', `fake:${ID}`)).toMatchObject({ error })
    expect(await listArmedSessionIds()).toEqual([])
  })

  it('one still starting is not armed as a Claude session', async () => {
    held.set('synthetic-2', 'agent')
    registerInflightSession({
      syntheticId: 'synthetic-2',
      folderPath: folder,
      provider: 'fake',
      createdAt: Date.now()
    })
    reading = { on: false, why: NOT_TRUSTED }
    expect(await verb('orchestrator_arm', 'synthetic-2')).toMatchObject({
      error: 'GUARD_NOT_ENFORCED'
    })
    expect(await listArmedSessionIds()).toEqual([])
    expect(claudeSettings()).toBe(false)
  })

  it('leaves whole files only', async () => {
    await verb('orchestrator_arm', `fake:${ID}`)
    expect(readdirSync(join(userDataDir, 'orchestrator-guard'))).toEqual(['armed.json'])
  })
})

describe('the menu', () => {
  it('names a row by its bare id, and arms the session it stands for', async () => {
    await armRow(ID, folder, folders())
    expect(await listArmedSessionIds()).toEqual([`fake:${ID}`])
    await disarmRow(ID, folders())
    expect(await listArmedSessionIds()).toEqual([])
  })

  it('is refused with the reason too', async () => {
    reading = { on: false, why: NOT_TRUSTED }
    await expect(armRow(ID, folder, folders())).rejects.toThrow(NOT_TRUSTED)
    expect(await listArmedSessionIds()).toEqual([])
  })

  it('a session whose row is gone can still be demoted', async () => {
    await armRow(ID, folder, folders())
    await disarmRow(ID, [])
    expect(await listArmedSessionIds()).toEqual([])
  })

  it('so can one whose client has not listed it: its row has the id it was started under', async () => {
    await armRow(ID, folder, folders())
    const ref = { harnuSessionId: 'synthetic-3', nativeId: ID }
    routeAdapterEvent('fake', { ref, at: 1, type: 'identity.bound', ...ref } as never)
    await disarmRow('synthetic-3', [])
    expect(await listArmedSessionIds()).toEqual([])
  })

  it('opening it asks the client again; Claude has nothing to ask', async () => {
    await refreshRowGate(ID, folders())
    expect(toolGate).toHaveBeenCalledTimes(1)
    await refreshRowGate(CLAUDE_ID, folders())
    expect(toolGate).toHaveBeenCalledTimes(1)
  })

  it('Claude is armed as before', async () => {
    await armRow(CLAUDE_ID, folder, folders())
    expect(
      JSON.parse(readFileSync(join(userDataDir, 'orchestrator-guard/armed.json'), 'utf8'))
    ).toEqual({
      [CLAUDE_ID]: { folder, armedAt: expect.any(Number), source: 'manual' }
    })
    expect(claudeSettings()).toBe(true)
    expect(toolGate).not.toHaveBeenCalled()
  })
})

describe('who shows as an orchestrator', () => {
  it('another client’s session only while the client asks Harnu about its calls', async () => {
    await armRow(ID, folder, folders())
    await armRow(CLAUDE_ID, folder, folders())
    expect(await enforcedArmedIds()).toEqual(new Set([CLAUDE_ID]))
    installSignalMonitor({
      snapshot: () => [
        { harnuSessionId: 'row', nativeId: ID, noSignal: false, unknown: false, toolGate: true }
      ]
    } as unknown as SignalMonitor)
    expect(await enforcedArmedIds()).toEqual(new Set([CLAUDE_ID, `fake:${ID}`]))
  })
})

it('the boot sweep asks the client of the address, and keeps what it cannot say', async () => {
  await armRow(ID, folder, folders())
  const asked: unknown[] = []
  await sweepOnBoot(
    (provider) =>
      ({
        sessionExists: async (ref: unknown) => {
          asked.push([provider, ref])
          return 'unknown'
        }
      }) as unknown as AgentAdapter
  )
  expect(asked).toEqual([['fake', { harnuSessionId: `fake:${ID}`, nativeId: ID }]])
  expect(await listArmedSessionIds()).toEqual([`fake:${ID}`])
})
