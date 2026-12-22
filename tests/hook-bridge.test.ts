import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { request } from 'node:http'
import { createHmac } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// BUG-54: the terminal-ledger integration test below persists through
// `atomicWriteFile` → `app.getPath('userData')`, so `electron` is mocked to a
// fresh tmpdir per test, mirroring the `orchestrator-guard.test.ts` approach.
let userDataDir = ''
vi.mock('electron', () => ({
  app: {
    getPath: () => userDataDir,
    isPackaged: false
  },
  ipcMain: { handle: vi.fn() }
}))

vi.mock('../src/main/claude-settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/claude-settings')>()),
  claudeSettingsPath: () => join(userDataDir, 'settings.json')
}))

import {
  closeHookBridge,
  getHookBridgeEndpoint,
  handleBridgeEvent,
  registerHookBridge,
  startHookServer,
  setRunToolHandler,
  type BridgeEvent
} from '../src/main/hook-bridge'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'
import { AGENT_REPLY_NONCE_HEADER, AGENT_REPLY_PROOF_HEADER } from '../src/shared/agent-reply-proof'
import {
  currentHookProofKey,
  removeHookEndpointSync,
  writeHookProofKey
} from '../src/main/hook-endpoint-file'
import { readUserProjects } from '../src/main/user-projects'
import { markHibernated, resetHibernation } from '../src/main/hibernation'
import {
  initTerminalLedger,
  handleHookTaskEvent,
  getRestorableTerminalEntries
} from '../src/main/terminal-ledger'
import { realTmpdir } from './helpers/tmp'

/** POST JSON to the local bridge and resolve with the status + raw response body. */
function post(
  port: number,
  path: string,
  body: unknown
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body)
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }
      },
      (res) => {
        let text = ''
        res.on('data', (c) => (text += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
      }
    )
    req.on('error', reject)
    req.write(data)
    req.end()
  })
}

it('boots with legacy interceptor preferences and only observes native permission requests', async () => {
  userDataDir = mkdtempSync(join(realTmpdir(), 'hook-observer-upgrade-'))
  const folder = join(userDataDir, 'example-web')
  writeFileSync(
    join(userDataDir, 'responder-prefs.json'),
    JSON.stringify({
      mode: 'active',
      trustAll: true
    })
  )
  writeFileSync(
    join(userDataDir, 'projects.json'),
    JSON.stringify({
      version: 1,
      projects: [{ path: folder, alias: 'Example', interceptActive: true }]
    })
  )
  try {
    await registerHookBridge(() => null)
    expect((await readUserProjects()).projects).toMatchObject([{ path: folder, alias: 'Example' }])
    const endpoint = getHookBridgeEndpoint()!
    const reply = await post(endpoint.port, `/hook/${endpoint.token}/PermissionRequest/_`, {
      session_id: 'observer-upgrade',
      cwd: folder,
      tool_name: 'Edit',
      tool_input: { file_path: join(folder, 'example.ts') }
    })
    expect(reply).toEqual({ status: 200, text: '{}' })
    // T545 stp-18: the provider Approval Inbox is wired, yet Claude's own gate still gets no decision.
    const gate = await post(endpoint.port, `/hook/${endpoint.token}/PreToolUse/Bash`, {
      session_id: 'observer-upgrade',
      cwd: folder,
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf build' }
    })
    expect(gate).toEqual({ status: 200, text: '{}' })
  } finally {
    await closeHookBridge()
    rmSync(userDataDir, { recursive: true, force: true })
  }
})

// T545 E8: the bridge makes the proof key at boot, keeps it in a 0600 file beside the endpoint file,
// answers Antigravity's hook with a hash made with it, and takes the file away when it closes.
it('boots with a proof key of its own, answers with it and removes it on close', async () => {
  userDataDir = mkdtempSync(join(realTmpdir(), 'hook-proof-key-'))
  const home = process.env.HOME
  process.env.HOME = userDataDir // the Antigravity adapter reads paths under the home directory
  await loadExperimentalClients(async () => ['antigravity'], {})
  const keyFile = join(userDataDir, 'hook-proof-key')
  try {
    await registerHookBridge(() => null)
    const key = readFileSync(keyFile, 'utf8').trim()
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    if (process.platform !== 'win32') expect(statSync(keyFile).mode & 0o777).toBe(0o600)
    const endpoint = getHookBridgeEndpoint()!
    expect(key).not.toContain(endpoint.token.replace(/-/g, ''))
    const nonce = '0123456789abcdef0123456789abcdef'
    const proof = await new Promise<string | undefined>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: endpoint.port,
          path: `/agent/antigravity/${endpoint.token}/Stop`,
          method: 'POST',
          headers: { [AGENT_REPLY_NONCE_HEADER]: nonce, 'content-type': 'application/json' }
        },
        (res) => {
          res.resume()
          res.on('end', () => resolve(res.headers[AGENT_REPLY_PROOF_HEADER] as string | undefined))
        }
      )
      req.on('error', reject)
      req.end('{}')
    })
    expect(proof).toBe(createHmac('sha256', Buffer.from(key, 'hex')).update(nonce).digest('hex'))
    await closeHookBridge()
    expect(existsSync(keyFile)).toBe(false)
  } finally {
    await closeHookBridge()
    if (home === undefined) delete process.env.HOME
    else process.env.HOME = home
    resetExperimentalClientsForTests()
    rmSync(userDataDir, { recursive: true, force: true })
  }
})

// A key that stayed the same from one start to the next would let an old answer pass again.
it('makes a new proof key at every start', async () => {
  const userData = mkdtempSync(join(realTmpdir(), 'hook-proof-key-'))
  const keyFile = join(userData, 'hook-proof-key')
  try {
    const keys: string[] = []
    // Two starts after a quit that removed the files, then one after a kill that left them.
    for (const quit of [true, false, false]) {
      await writeHookProofKey(userData)
      const key = readFileSync(keyFile, 'utf8').trim()
      expect(key).toMatch(/^[0-9a-f]{64}$/)
      expect(currentHookProofKey()).toBe(key)
      keys.push(key)
      if (quit) removeHookEndpointSync(join(userData, 'hook-endpoint'))
    }
    expect(new Set(keys).size).toBe(3)
  } finally {
    removeHookEndpointSync(join(userData, 'hook-endpoint'))
    rmSync(userData, { recursive: true, force: true })
  }
})

describe('hook bridge server', () => {
  let close: (() => Promise<void>) | null = null
  afterEach(async () => {
    if (close) await close()
    close = null
  })

  it('emits a BridgeEvent and answers 200 {} with no decision field (pure observation)', async () => {
    const events: BridgeEvent[] = []
    const started = await startHookServer((e) => events.push(e), 'tok')
    close = started.close
    const res = await post(started.port, '/hook/tok/Notification/permission_prompt', {
      session_id: 'S1'
    })
    expect(res.status).toBe(200)
    expect(res.text).toBe('{}') // never a permissionDecision/decision field
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      sessionId: 'S1',
      event: 'Notification',
      matcher: 'permission_prompt'
    })
  })

  it('carries the subagent id from the body (a subagent event is not a main-thread one)', async () => {
    const events: BridgeEvent[] = []
    const started = await startHookServer((e) => events.push(e), 'tok')
    close = started.close
    await post(started.port, '/hook/tok/PostToolUse/_', { session_id: 'S5', agent_id: 'agent-9' })
    await post(started.port, '/hook/tok/PostToolUse/_', { session_id: 'S5' })
    await post(started.port, '/hook/tok/PostToolUse/_', { session_id: 'S5', agent_id: '' })
    expect(events[0].agentId).toBe('agent-9')
    expect(events[1].agentId).toBeUndefined()
    expect(events[2].agentId).toBeUndefined()
  })

  it('T90: answers a run tool hook {} at once, hands it to the run ledger, never to the fold', async () => {
    const events: BridgeEvent[] = []
    const seen: Array<[string, Record<string, unknown>]> = []
    setRunToolHandler(async (event, body) => {
      seen.push([event, body])
    })
    try {
      const started = await startHookServer((e) => events.push(e), 'tok')
      close = started.close
      const res = await post(started.port, '/hook/tok/PreToolUse/run_tool', {
        session_id: 'S7',
        tool_name: 'Bash'
      })
      expect(res.status).toBe(200)
      expect(res.text).toBe('{}')
      await new Promise((r) => setTimeout(r, 10))
      expect(seen).toEqual([['PreToolUse', { session_id: 'S7', tool_name: 'Bash' }]])
      expect(events).toEqual([])
    } finally {
      setRunToolHandler(null)
    }
  })

  it('rejects a wrong token with 403 and emits nothing', async () => {
    const events: BridgeEvent[] = []
    const started = await startHookServer((e) => events.push(e), 'tok')
    close = started.close
    const res = await post(started.port, '/hook/WRONG/Stop/_', { session_id: 'S2' })
    expect(res.status).toBe(403)
    expect(events).toHaveLength(0)
  })

  it('maps the "_" tag to no matcher (event-only states)', async () => {
    const events: BridgeEvent[] = []
    const started = await startHookServer((e) => events.push(e), 'tok')
    close = started.close
    await post(started.port, '/hook/tok/Stop/_', { session_id: 'S3' })
    expect(events[0]).toMatchObject({ sessionId: 'S3', event: 'Stop' })
    expect(events[0].matcher).toBeUndefined()
  })

  it('derives the matcher from the body reason for SessionEnd', async () => {
    const events: BridgeEvent[] = []
    const started = await startHookServer((e) => events.push(e), 'tok')
    close = started.close
    await post(started.port, '/hook/tok/SessionEnd/_', { session_id: 'S4', reason: 'clear' })
    expect(events[0]).toMatchObject({ sessionId: 'S4', event: 'SessionEnd', matcher: 'clear' })
  })

  it('captures the StopFailure error_type + resets_at (ISO → epoch-ms), still observer-pure', async () => {
    const events: BridgeEvent[] = []
    const started = await startHookServer((e) => events.push(e), 'tok')
    close = started.close
    const iso = '2026-06-18T12:00:00.000Z'
    const res = await post(started.port, '/hook/tok/StopFailure/_', {
      session_id: 'S5',
      error_type: 'rate_limit',
      resets_at: iso
    })
    expect(res.status).toBe(200)
    expect(res.text).toBe('{}') // pure observer — never decides
    expect(events[0]).toMatchObject({
      sessionId: 'S5',
      event: 'StopFailure',
      failureReason: 'rate_limit'
    })
    expect(events[0].resetsAt).toBe(Date.parse(iso))
  })

  it('classifies a StopFailure with no error_type as unknown, no resetsAt', async () => {
    const events: BridgeEvent[] = []
    const started = await startHookServer((e) => events.push(e), 'tok')
    close = started.close
    await post(started.port, '/hook/tok/StopFailure/_', { session_id: 'S6' })
    expect(events[0].failureReason).toBe('unknown')
    expect(events[0].resetsAt).toBeUndefined()
  })

  it('does not leak failure parsing onto non-StopFailure events', async () => {
    const events: BridgeEvent[] = []
    const started = await startHookServer((e) => events.push(e), 'tok')
    close = started.close
    await post(started.port, '/hook/tok/Stop/_', { session_id: 'S7', error_type: 'rate_limit' })
    expect(events[0].failureReason).toBeUndefined()
    expect(events[0].resetsAt).toBeUndefined()
  })
})

/**
 * T178 row #8 — a `Stop`/`SessionEnd` POSTed by a dying (or already-dead)
 * process can land AFTER the kill and, unguarded, both notifies and
 * re-animates a parked row's `taskState`. `handleBridgeEvent` is the folded
 * fan-out `registerHookBridge` wires into `startHookServer` — extracted so the
 * guard is testable without spinning up the HTTP server or an electron
 * BrowserWindow.
 */
describe('handleBridgeEvent — dropping a late event for a parked session (T178 row #8)', () => {
  afterEach(() => resetHibernation())

  function fakeWindow(send: (channel: string, payload: unknown) => void): {
    isDestroyed: () => boolean
    webContents: { send: typeof send }
  } {
    return { isDestroyed: () => false, webContents: { send } }
  }

  it('sends nothing to the renderer for a hibernated session', () => {
    markHibernated('parked-1')
    const send = vi.fn()
    handleBridgeEvent({ sessionId: 'parked-1', event: 'Stop', ts: 1 }, () => fakeWindow(send))
    expect(send).not.toHaveBeenCalled()
  })

  it('never calls a task-event observer for a hibernated session', async () => {
    const { addTaskEventObserver } = await import('../src/main/hook-bridge')
    markHibernated('parked-1')
    const observer = vi.fn()
    const off = addTaskEventObserver(observer)
    handleBridgeEvent({ sessionId: 'parked-1', event: 'Stop', ts: 1 }, () => null)
    expect(observer).not.toHaveBeenCalled()
    off()
  })

  it('still forwards a claude:hook send for a LIVE session', () => {
    const send = vi.fn()
    handleBridgeEvent({ sessionId: 'live-1', event: 'Stop', ts: 1 }, () => fakeWindow(send))
    expect(send).toHaveBeenCalledWith(
      'claude:hook',
      expect.objectContaining({ sessionId: 'live-1', event: 'Stop' })
    )
  })

  it('still calls a task-event observer for a LIVE session', async () => {
    const { addTaskEventObserver } = await import('../src/main/hook-bridge')
    const observer = vi.fn()
    const off = addTaskEventObserver(observer)
    handleBridgeEvent({ sessionId: 'live-2', event: 'Stop', ts: 1 }, () => null)
    expect(observer).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'live-2' }))
    off()
  })
})

describe('terminal ledger integration (BUG-54)', () => {
  beforeEach(async () => {
    userDataDir = mkdtempSync(join(realTmpdir(), 'harnu-terminal-ledger-'))
    await initTerminalLedger() // fresh empty ledger — the tmpdir has no file yet
  })

  it('a StopFailure edge (folded to taskState "failed") reaches the ledger writer', () => {
    handleHookTaskEvent({
      sessionId: 'S-failed',
      taskState: 'failed',
      event: 'StopFailure',
      ts: 12_345,
      failureReason: 'rate_limit',
      resetsAt: 99_999
    })
    expect(getRestorableTerminalEntries({})).toContainEqual({
      sessionId: 'S-failed',
      state: 'failed',
      failureReason: 'rate_limit',
      resetsAt: 99_999,
      at: 12_345
    })
  })

  it('a completed edge reaches the ledger writer with no failure metadata', () => {
    handleHookTaskEvent({
      sessionId: 'S-completed',
      taskState: 'completed',
      event: 'SessionEnd',
      ts: 5_000
    })
    expect(getRestorableTerminalEntries({})).toContainEqual({
      sessionId: 'S-completed',
      state: 'completed',
      at: 5_000
    })
  })

  it("sheds a stale failed entry on the session's next sign of life", () => {
    handleHookTaskEvent({
      sessionId: 'S-resumed',
      taskState: 'failed',
      event: 'StopFailure',
      ts: 1,
      failureReason: 'unknown'
    })
    expect(getRestorableTerminalEntries({}).some((e) => e.sessionId === 'S-resumed')).toBe(true)
    handleHookTaskEvent({
      sessionId: 'S-resumed',
      taskState: 'working',
      event: 'UserPromptSubmit',
      ts: 2
    })
    expect(getRestorableTerminalEntries({}).some((e) => e.sessionId === 'S-resumed')).toBe(false)
  })
})

/**
 * T547 — a hook fired by a session's own subagent (`agent_id` set) is recorded
 * as that session's helper activity, so a mission can tell "idle, waiting on its
 * helpers" from "idle and stuck". The parent's folded state is not touched by it.
 */
describe('handleBridgeEvent — subagent activity (T547)', () => {
  afterEach(async () => {
    resetHibernation()
    ;(await import('../src/main/subagent-activity')).resetSubagentActivityForTests()
  })

  it('records the time of a hook that carries an agent id', async () => {
    const { lastSubagentActivity } = await import('../src/main/subagent-activity')
    handleBridgeEvent(
      { sessionId: 'parent-1', event: 'PreToolUse', agentId: 'agent-a', ts: 1234 },
      () => null
    )
    expect(lastSubagentActivity('parent-1')).toBe(1234)
  })

  it('ignores a hook fired by the main thread', async () => {
    const { lastSubagentActivity } = await import('../src/main/subagent-activity')
    handleBridgeEvent({ sessionId: 'parent-2', event: 'PreToolUse', ts: 1234 }, () => null)
    expect(lastSubagentActivity('parent-2')).toBeUndefined()
  })

  it('ignores a hook of a parked session', async () => {
    const { lastSubagentActivity } = await import('../src/main/subagent-activity')
    markHibernated('parent-3')
    handleBridgeEvent(
      { sessionId: 'parent-3', event: 'PreToolUse', agentId: 'agent-a', ts: 1234 },
      () => null
    )
    expect(lastSubagentActivity('parent-3')).toBeUndefined()
  })
})

/** The mission summary route (S-16b, AC-41): `POST /mission/<token>/summary` answers the text a hook prints. */
describe('mission summary route', () => {
  let close: (() => Promise<void>) | null = null
  afterEach(async () => {
    if (close) await close()
    close = null
  })

  it('answers the handler’s text as plain text, and hands it the parsed hook body', async () => {
    const seen: Array<Record<string, unknown>> = []
    const started = await startHookServer(() => undefined, 'tok', {
      missionSummary: async (body) => {
        seen.push(body)
        return 'the summary'
      }
    })
    close = started.close
    const res = await post(started.port, '/mission/tok/summary', {
      session_id: 'S1',
      cwd: '/x',
      source: 'compact'
    })
    expect(res.status).toBe(200)
    expect(res.text).toBe('the summary')
    expect(seen).toEqual([{ session_id: 'S1', cwd: '/x', source: 'compact' }])
  })

  it('with no handler, a throwing handler or an unreadable body it answers 200 and prints nothing', async () => {
    const none = await startHookServer(() => undefined, 'tok')
    expect((await post(none.port, '/mission/tok/summary', { session_id: 'S' })).text).toBe('')
    await none.close()

    const throwing = await startHookServer(() => undefined, 'tok', {
      missionSummary: async () => {
        throw new Error('boom')
      }
    })
    const res = await post(throwing.port, '/mission/tok/summary', { session_id: 'S' })
    expect(res).toEqual({ status: 200, text: '' })
    await throwing.close()

    let got: Record<string, unknown> | null = null
    const started = await startHookServer(() => undefined, 'tok', {
      missionSummary: async (body) => {
        got = body
        return 'x'
      }
    })
    close = started.close
    const raw = await new Promise<string>((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port: started.port, path: '/mission/tok/summary', method: 'POST' },
        (r) => {
          let t = ''
          r.on('data', (c) => (t += c))
          r.on('end', () => resolve(t))
        }
      )
      req.on('error', reject)
      req.end('{not json')
    })
    expect(raw).toBe('x')
    expect(got).toEqual({})
  })

  it('rejects a wrong token with 403 and never calls the handler', async () => {
    let calls = 0
    const started = await startHookServer(() => undefined, 'tok', {
      missionSummary: async () => {
        calls += 1
        return 'secret'
      }
    })
    close = started.close
    const res = await post(started.port, '/mission/WRONG/summary', { session_id: 'S' })
    expect(res.status).toBe(403)
    expect(res.text).not.toContain('secret')
    expect(calls).toBe(0)
  })

  it('only the summary route exists under /mission, and only by POST', async () => {
    const started = await startHookServer(() => undefined, 'tok', {
      missionSummary: async () => 'x'
    })
    close = started.close
    expect((await post(started.port, '/mission/tok/other', {})).status).toBe(404)
    expect((await post(started.port, '/mission/tok', {})).status).toBe(404)
  })

  it('an observer SessionStart event is not the summary: it still answers {} and emits', async () => {
    const events: BridgeEvent[] = []
    let calls = 0
    const started = await startHookServer((e) => events.push(e), 'tok', {
      missionSummary: async () => {
        calls += 1
        return 'x'
      }
    })
    close = started.close
    const res = await post(started.port, '/hook/tok/SessionStart/_', {
      session_id: 'S1',
      source: 'compact'
    })
    expect(res).toEqual({ status: 200, text: '{}' })
    expect(events).toHaveLength(1)
    expect(calls).toBe(0)
  })
})
