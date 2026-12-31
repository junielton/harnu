/**
 * T545 F6: the bridge's answer to a client's guard hook (`/agent/codex/<token>/preToolUse`), end to
 * end with the real decision and the real `armed.json`. It asks nobody and tells no session state.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'
import { AGENT_REPLY_NONCE_HEADER, AGENT_REPLY_PROOF_HEADER } from '../src/shared/agent-reply-proof'

let userDataDir = ''
vi.mock('electron', () => ({
  app: { getPath: () => userDataDir, isPackaged: false, getAppPath: () => process.cwd() },
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

import { startHookServer, type BridgeEvent } from '../src/main/hook-bridge'
import { arm, armedFolderOf } from '../src/main/orchestrator-guard'
import { createCodexAdapter } from '../src/main/providers/codex/adapter'
import { isToolGuardSource } from '../src/main/hook-source'

const TOKEN = 't-1'
const NONCE = 'ab'.repeat(16)
let close: () => Promise<void>
let port: number
let events: BridgeEvent[]
const askOperator = vi.fn(async () => null)

beforeEach(async () => {
  userDataDir = mkdtempSync(join(realTmpdir(), 'bridge-guard-'))
  events = []
  askOperator.mockClear()
  const adapter = createCodexAdapter()
  if (!isToolGuardSource(adapter)) throw new Error('the Codex adapter answers no guard hook')
  const s = await startHookServer((ev) => events.push(ev), TOKEN, {
    askOperator,
    toolGuard: (provider) =>
      provider === 'codex'
        ? (event, body) => adapter.answerGuardHook(event, body, armedFolderOf)
        : null
  })
  close = s.close
  port = s.port
})
afterEach(async () => {
  await close()
  rmSync(userDataDir, { recursive: true, force: true })
})

const post = async (
  body: unknown,
  over: { path?: string; headers?: Record<string, string> } = {}
): Promise<{ status: number; text: string; proof: string | null }> => {
  const res = await fetch(
    `http://127.0.0.1:${port}${over.path ?? `/agent/codex/${TOKEN}/preToolUse`}`,
    {
      method: 'POST',
      headers: { [AGENT_REPLY_NONCE_HEADER]: NONCE, ...over.headers },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    }
  )
  return {
    status: res.status,
    text: await res.text(),
    proof: res.headers.get(AGENT_REPLY_PROOF_HEADER)
  }
}
const write = {
  session_id: 'thr-1',
  cwd: '/w',
  tool_name: 'apply_patch',
  tool_input: { command: '*** Begin Patch\n*** Add File: a\n+x\n*** End Patch' }
}

describe('the guard route', () => {
  it('denies an armed session’s write, and says nothing about any other', async () => {
    expect(await post(write)).toEqual({ status: 200, text: '{}', proof: NONCE })
    await arm('codex:thr-1', '/w')
    const denied = await post(write)
    expect(denied).toMatchObject({ status: 200, proof: NONCE })
    expect(denied.text).toMatch(/^\{"deny":"orchestrator session — [^"\\]+"\}$/)
    const own = { command: '*** Begin Patch\n*** Add File: .harnu/a\n+x\n*** End Patch' }
    expect((await post({ ...write, tool_input: own })).text).toBe('{}')
  })

  it('opens no row and tells no state', async () => {
    await arm('codex:thr-1', '/w')
    await post(write)
    expect(askOperator).not.toHaveBeenCalled()
    expect(events).toEqual([])
  })

  it('a Claude session armed under the same id is not this one', async () => {
    mkdirSync(join(userDataDir, 'orchestrator-guard'))
    writeFileSync(
      join(userDataDir, 'orchestrator-guard/armed.json'),
      JSON.stringify({ 'thr-1': { folder: '/w', armedAt: 1 } })
    )
    expect((await post(write)).text).toBe('{}')
  })

  it('answers an error, which the script denies on, when it cannot tell', async () => {
    expect((await post('not json')).status).toBe(500)
    expect((await post('[1]')).status).toBe(500)
    mkdirSync(join(userDataDir, 'orchestrator-guard'))
    writeFileSync(join(userDataDir, 'orchestrator-guard/armed.json'), '{"codex:thr-1": {')
    const unread = await post(write)
    expect(unread).toMatchObject({ status: 200, proof: NONCE })
    expect(unread.text).toContain('armed.json')
  })

  it('judges a patch of more than 1 MB like any other', async () => {
    await arm('codex:thr-1', '/w')
    const big = (path: string): object => ({
      ...write,
      tool_input: {
        command: `*** Begin Patch\n*** Add File: ${path}\n${'+x\n'.repeat(1 << 20)}*** End Patch`
      }
    })
    expect((await post(big('.harnu/big.md'))).text).toBe('{}')
    expect((await post(big('big.md'))).text).toContain('delegate this write')
  })

  it('needs the token and knows one event; another client has no such route', async () => {
    expect((await post(write, { path: '/agent/codex/nope/preToolUse' })).status).toBe(403)
    expect((await post(write, { path: `/agent/codex/${TOKEN}/stop` })).status).toBe(404)
    expect((await post(write, { path: `/agent/copilot/${TOKEN}/preToolUse` })).status).toBe(404)
  })

  it('sends back only a nonce that is one', async () => {
    expect((await post(write, { headers: { [AGENT_REPLY_NONCE_HEADER]: 'x' } })).proof).toBeNull()
  })
})
