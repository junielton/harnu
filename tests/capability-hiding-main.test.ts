/**
 * T545 D2: the main-process rows of ADR-0028 §8's table read the gates of the session's client.
 * Each refusal runs before any side effect; the default client is unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'

let userDataDir = ''
vi.mock('electron', () => ({
  app: { getPath: () => userDataDir, isPackaged: false, getAppPath: () => process.cwd() },
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

const h = vi.hoisted(() => ({ armed: [] as string[], owned: new Set<string>() }))
vi.mock('../src/main/orchestrator-guard', async (orig) => ({
  ...(await orig<object>()),
  arm: async (id: string) => {
    h.armed.push(id)
  }
}))
vi.mock('../src/main/pty', async (orig) => ({
  ...(await orig<object>()),
  sessionOwnedByHarnu: (key: string) => h.owned.has(key),
  spawnOriginForSession: () => 'agent'
}))

import { gatesForFleetRow, gatesForSessionId } from '../src/main/session-gates'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { shapeDenial } from '../src/main/mcp/deny-hint'
import { sentinelResolver } from '../src/main/sentinel-resolver'
import {
  writeMode,
  setInterceptFolders,
  _resetResponderState
} from '../src/main/responder-registry'
import { parseHookRequest } from '../src/main/responder-dispatch'
import { resetAdaptersForTests } from '../src/main/adapter-registry'
import { resetExperimentalClientsForTests } from '../src/main/experimental-clients'
import { evaluateFleet, DEFAULT_POLICY } from '../src/main/fleet-policy'
import { routeAdapterEvent, resetAdapterRouterForTests } from '../src/main/adapter-router'
import type { FolderEntry } from '../src/main/folder-model'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

const NATIVE = '0f8fad5b-d9cb-469f-a165-70867728950e'
const CLAUDE_ID = '6a1f3a8e-2b4c-4d5e-8f90-123456789abc'
const handler = (op: string) => WIRED_TOOLS.find((t) => t.op === op)!.handler!

function folders(sessionId: string, provider: string): FolderEntry[] {
  return [
    {
      path: '/w/example-web',
      alias: 'example-web',
      sessions: [
        {
          sessionId,
          provider,
          fullPath: '',
          projectPath: '/w/example-web',
          status: 'idle',
          agents: [],
          resumable: true
        } as unknown as FolderEntry['sessions'][number]
      ]
    } as FolderEntry
  ]
}
const ctx = (f: FolderEntry[]) =>
  ({ folder: '/w/example-web', folders: f, denyFolders: [], bridge: undefined }) as never
const errorOf = (res: CallToolResult) => {
  const first = res.content[0]
  return first?.type === 'text' ? (JSON.parse(first.text) as { error: string }) : { error: '' }
}

beforeEach(() => {
  userDataDir = mkdtempSync(join(realTmpdir(), 'cap-main-'))
  h.armed.length = 0
  h.owned.clear()
})
afterEach(() => {
  resetAdapterRouterForTests()
  resetExperimentalClientsForTests()
  resetAdaptersForTests()
})

describe('gatesForSessionId', () => {
  it('a bare id is the default client, with every feature', () => {
    expect(gatesForSessionId(CLAUDE_ID).orchestratorGuard.on).toBe(true)
    expect(gatesForSessionId(CLAUDE_ID).messageSession.on).toBe(true)
  })
  it('a disabled or unknown client reads all-off', () => {
    expect(gatesForSessionId(`copilot:${NATIVE}`).orchestratorGuard.on).toBe(false)
    expect(gatesForSessionId(`codex:${NATIVE}`).messageSession.on).toBe(false)
    expect(gatesForSessionId('').fork.on).toBe(false)
  })
})

describe('gatesForFleetRow', () => {
  it("reads a row's client by its bare id, the way the sidebar addresses it", () => {
    expect(gatesForFleetRow(NATIVE, folders(NATIVE, 'copilot')).orchestratorGuard.on).toBe(false)
    expect(gatesForFleetRow(CLAUDE_ID, folders(CLAUDE_ID, 'claude')).orchestratorGuard.on).toBe(
      true
    )
  })
})

describe('orchestrator_arm', () => {
  it('refuses CLIENT_LACKS_CAPABILITY on a client that cannot gate tool calls, and arms nothing', async () => {
    h.owned.add(NATIVE)
    const res = await handler('orchestrator_arm')(
      { sessionId: `copilot:${NATIVE}` },
      ctx(folders(NATIVE, 'copilot'))
    )
    expect(errorOf(res).error).toBe('CLIENT_LACKS_CAPABILITY')
    expect(h.armed).toEqual([])
  })
  it('an unknown id is still SESSION_NOT_FOUND first', async () => {
    const res = await handler('orchestrator_arm')({ sessionId: `copilot:${NATIVE}` }, ctx([]))
    expect(errorOf(res).error).toBe('SESSION_NOT_FOUND')
  })
})

describe("another client's row by its bare native id", () => {
  // Review I-1: the bare uuid parses as the default client's id, so it must not reach the row.
  it('orchestrator_arm does not find it, and arms nothing', async () => {
    h.owned.add(NATIVE)
    const res = await handler('orchestrator_arm')(
      { sessionId: NATIVE },
      ctx(folders(NATIVE, 'copilot'))
    )
    expect(errorOf(res).error).toBe('SESSION_NOT_FOUND')
    expect(h.armed).toEqual([])
  })
  it('message_session does not find it', async () => {
    h.owned.add(NATIVE)
    const res = await handler('message_session')(
      { sessionId: NATIVE, message: 'hello' },
      ctx(folders(NATIVE, 'copilot'))
    )
    expect(errorOf(res).error).toBe('SESSION_NOT_FOUND')
  })
  it('a Claude row is still found by its bare id', async () => {
    h.owned.add(CLAUDE_ID)
    const res = await handler('orchestrator_arm')(
      { sessionId: CLAUDE_ID },
      ctx(folders(CLAUDE_ID, 'claude'))
    )
    expect(errorOf(res).error).not.toBe('SESSION_NOT_FOUND')
  })
})

describe('message_session', () => {
  it('refuses RECIPIENT_CANNOT_RECEIVE for a client that receives no messages, before any wake', async () => {
    const res = await handler('message_session')(
      { sessionId: `copilot:${NATIVE}`, message: 'hello' },
      ctx(folders(NATIVE, 'copilot'))
    )
    expect(errorOf(res).error).toBe('RECIPIENT_CANNOT_RECEIVE')
  })
})

describe('get_fleet owner', () => {
  it("a client row Harnu launched reads harnu through the router's binding of its native id", async () => {
    h.owned.add('synthetic-live-1')
    routeAdapterEvent('copilot', {
      ref: { harnuSessionId: 'synthetic-live-1', nativeId: NATIVE },
      at: Date.now(),
      type: 'identity.bound',
      harnuSessionId: 'synthetic-live-1',
      nativeId: NATIVE
    } as never)
    const res = await handler('get_fleet')({}, ctx(folders(NATIVE, 'copilot')))
    const first = res.content[0]
    const fleet = JSON.parse(first?.type === 'text' ? first.text : '{}') as {
      sessions: Array<{ qualifiedId?: string; owner: string }>
    }
    expect(fleet.sessions.find((s) => s.qualifiedId === `copilot:${NATIVE}`)?.owner).toBe('harnu')
  })
})

describe('the refusals steer', () => {
  it('each new code carries a message and a next action', () => {
    for (const code of ['CLIENT_LACKS_CAPABILITY', 'RECIPIENT_CANNOT_RECEIVE']) {
      const d = shapeDenial(code)
      expect(d?.error).toBe(code)
      expect(d?.nextActions.length).toBeGreaterThan(0)
    }
  })
})

describe('the Sentinel', () => {
  const WT = '/repo/wt'
  const req = (address: string) =>
    parseHookRequest(
      'PreToolUse',
      undefined,
      { session_id: 'S1', cwd: WT, tool_name: 'Bash', tool_input: { command: 'rm -rf /' } },
      address
    )
  beforeEach(() => {
    _resetResponderState()
    writeMode('active')
    setInterceptFolders([WT])
  })
  it('abstains for a client whose sentinelAutoDeny gate is off', () => {
    expect(
      sentinelResolver.resolve(req(`codex:${NATIVE}`), new AbortController().signal)
    ).toBeNull()
  })
  it('still denies for the default client', () => {
    const d = sentinelResolver.resolve(req(CLAUDE_ID), new AbortController().signal)
    expect(d).toMatchObject({ permissionDecision: 'deny' })
  })
})

describe('parking (D-3)', () => {
  it('an agent PTY (kind shell) is never parked, however idle', () => {
    const now = 10 * 3_600_000
    const evicted = evaluateFleet(
      [
        {
          sessionKey: NATIVE,
          kind: 'shell',
          taskState: 'idle',
          lastFocusedAt: 0,
          lastActivityAt: 0,
          isSelected: false,
          hasPendingApproval: false
        }
      ],
      now,
      DEFAULT_POLICY,
      'sweep' as never
    )
    expect(evicted).toEqual([])
  })
})
