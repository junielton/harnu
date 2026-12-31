/**
 * Automations P5 S-12 (R-7, AC-4): what `create_session` and `message_session` note when the caller
 * holds a run's credential. A run's child is in the run set from before its spawn (the synthetic id at
 * once, the real id when it materializes); a run's message marks the recipient's next turn before the
 * message is sent. A caller with no run credential notes nothing.
 */
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  send: null as
    | null
    | ((
        sid: string
      ) => { ok: true; pid: number; socket: string; bytes: number } | { ok: false; code: string })
}))

vi.mock('electron', () => ({
  app: { getPath: (): string => realTmpdir(), isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../../src/main/pty', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sessionOwnedByHarnu: (): boolean => true,
  spawnOriginForSession: (): string => 'agent'
}))
vi.mock('../../src/main/messaging', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendPeerMessage: async (sid: string) => h.send?.(sid) ?? { ok: false, code: 'PEER_NO_SOCKET' }
}))

import { WIRED_TOOLS } from '../../src/main/mcp/tool-handlers'
import {
  heldByMessagedTurn,
  isTickSession,
  isWithheldSession,
  resetTickSessionsForTests,
  takeRunSpawn
} from '../../src/main/automations/tick-sessions'
import { sessionEvent } from '../../src/main/automations/events-core'
import { tickSessions } from '../../src/main/automations/tick-sessions'
import { registerFactoryForTests } from '../../src/main/adapter-registry'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../../src/main/experimental-clients'
import {
  createServerShapedAdapter,
  SERVER_SHAPED_MANIFEST,
  SERVER_SHAPED_PROVIDER_ID as P
} from '../fakes/server-shaped-adapter'
import { realTmpdir } from '../helpers/tmp'

/** The three session events AC-4 names, through the real rule and the real set. */
const firesFor = (sessionId: string): Array<string | undefined> =>
  [
    { prev: 'working', next: 'idle', event: 'Stop' },
    { prev: 'working', next: 'failed', event: 'StopFailure' },
    { prev: 'working', next: 'needs-input', event: 'Notification' }
  ].map(
    (e) =>
      sessionEvent({ sessionId, folder: '/work/repo', ts: 1, ...e } as never, tickSessions())?.on
  )

type Handler = (
  args: Record<string, unknown>,
  ctx: Record<string, unknown>
) => Promise<{ isError?: boolean; content: Array<{ type: string; text?: string }> }>
const handler = (op: string): Handler =>
  WIRED_TOOLS.find((t) => t.op === op)!.handler as unknown as Handler

const RUN_SID = '88888888-8888-4888-8888-888888888888'
const REAL = '99999999-9999-4999-8999-999999999999'
const PEER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

let repo: string
const runCaller = (): Record<string, unknown> => ({
  kind: 'run',
  scope: { role: 'run', automationId: 'auto-1', folder: repo, sessionId: RUN_SID }
})

beforeEach(async () => {
  resetTickSessionsForTests()
  repo = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-run-handlers-'))
})
afterEach(async () => {
  h.send = null
  await fs.rm(repo, { recursive: true, force: true })
})

describe("create_session on a run's credential", () => {
  const bridge = (seenAtDispatch: Array<string | undefined>): unknown => ({
    dispatch: async () => {
      // The renderer's spawn reaches pty:create from here: the run's note must already be waiting.
      seenAtDispatch.push(takeRunSpawn(repo, Date.now(), { agentControlled: true }))
      return { syntheticId: 'synthetic-run-child' }
    },
    awaitMaterialization: async (syntheticId: string) => ({
      syntheticId,
      sessionId: REAL,
      folder: repo
    })
  })

  it('leaves the run note before the spawn and notes the synthetic and the real id', async () => {
    const seen: Array<string | undefined> = []
    const res = await handler('create_session')(
      { folder: repo },
      { folder: repo, folders: [], denyFolders: [], bridge: bridge(seen), caller: runCaller() }
    )
    expect(res.isError, res.content[0]?.text).toBeFalsy()
    expect(seen).toEqual([`run:${RUN_SID}`])
    expect(isTickSession('synthetic-run-child')).toBe(true)
    expect(isWithheldSession(REAL)).toBe(true)
    // AC-4: the child that stops, fails or needs input fires no session trigger; an operator's does.
    expect(firesFor(REAL)).toEqual([undefined, undefined, undefined])
    expect(firesFor(PEER)).toEqual(['stopped', 'failed', 'needs-input'])
  })

  it("notes another client's session by its address, which its events and a restart go by", async () => {
    await loadExperimentalClients(async () => [P], {})
    const undo = registerFactoryForTests(P, {
      make: () => createServerShapedAdapter({ dir: repo }),
      defaults: SERVER_SHAPED_MANIFEST
    })
    try {
      const res = await handler('create_session')(
        { folder: repo, provider: P, prePrompt: 'Add the search box' },
        { folder: repo, folders: [], denyFolders: [], bridge: bridge([]), caller: runCaller() }
      )
      expect(res.isError, res.content[0]?.text).toBeFalsy()
    } finally {
      undo()
      resetExperimentalClientsForTests()
    }
    expect(isWithheldSession(`${P}:${REAL}`)).toBe(true)
    expect(firesFor(`${P}:${REAL}`)).toEqual([undefined, undefined, undefined])
  })

  it("an operator's or a session's create_session notes nothing", async () => {
    const seen: Array<string | undefined> = []
    await handler('create_session')(
      { folder: repo },
      { folder: repo, folders: [], denyFolders: [], bridge: bridge(seen) }
    )
    expect(seen).toEqual([undefined])
    expect(isTickSession(REAL)).toBe(false)
    expect(isTickSession('synthetic-run-child')).toBe(false)
  })
})

describe("message_session on a run's credential", () => {
  const ctx = (caller?: Record<string, unknown>): Record<string, unknown> => ({
    folder: repo,
    folders: [{ path: repo, sessions: [{ sessionId: PEER }] }],
    denyFolders: [],
    bridge: undefined,
    ...(caller ? { caller } : {})
  })
  const startOfTurn = (ts: number) =>
    ({ sessionId: PEER, event: 'UserPromptSubmit', prev: 'idle', next: 'working', ts }) as const

  it('marks the recipient before the message is sent, so the turn it causes is held', async () => {
    const markedAtSend: boolean[] = []
    h.send = () => {
      // A turn that starts the instant the message lands is already covered.
      markedAtSend.push(heldByMessagedTurn(startOfTurn(Date.now()), Date.now()))
      return { ok: true, pid: 1, socket: '/tmp/s', bytes: 5 }
    }
    const res = await handler('message_session')(
      { sessionId: PEER, message: 'hello' },
      ctx(runCaller())
    )
    expect(res.isError, res.content[0]?.text).toBeFalsy()
    expect(markedAtSend).toEqual([true])
  })

  it('a send that fails leaves no mark', async () => {
    h.send = () => ({ ok: false, code: 'PEER_NO_SOCKET' })
    await handler('message_session')({ sessionId: PEER, message: 'hello' }, ctx(runCaller()))
    expect(heldByMessagedTurn(startOfTurn(Date.now() + 1), Date.now() + 1)).toBe(false)
  })

  it("a message no run sent marks nothing: the recipient's turn fires as usual", async () => {
    h.send = () => ({ ok: true, pid: 1, socket: '/tmp/s', bytes: 5 })
    await handler('message_session')({ sessionId: PEER, message: 'hello' }, ctx())
    expect(heldByMessagedTurn(startOfTurn(Date.now() + 1), Date.now() + 1)).toBe(false)
  })
})
