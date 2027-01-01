/**
 * T545 stp-13: `armed.json` is there and Harnu cannot read it. What it held is not known, so nothing may
 * write over it: that would drop every other orchestrator. A promote or demote is refused with the
 * reason, and a new session that its folder starts as Orchestrator starts, and the operator is told that
 * nothing guards it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({ userDataDir: '', spawns: [] as string[][] }))
vi.mock('electron', () => ({
  app: { getPath: () => h.userDataDir, isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('node-pty', () => ({
  spawn: (_command: string, args: string[]): unknown => {
    h.spawns.push([...args])
    const nothing = (): void => {}
    return {
      pid: 4242,
      onData: nothing,
      onExit: nothing,
      write: nothing,
      resize: nothing,
      kill: nothing,
      pause: nothing,
      resume: nothing
    }
  }
}))
vi.mock('../src/main/claude-cli', async (orig) => ({
  ...(await orig<object>()),
  resolveClaudePath: async (): Promise<string> => '/usr/bin/claude'
}))
vi.mock('../src/main/user-projects', async (orig) => ({
  ...(await orig<object>()),
  getUserProjectAutoOrganize: async (): Promise<boolean> => false,
  getUserProjectOrchestratorDefault: async (): Promise<boolean> => true
}))
vi.mock('../src/main/appimage-env', async (orig) => ({
  ...(await orig<object>()),
  loginPathOnce: async (): Promise<null> => null
}))
const ID = '6a1f3a8e-2b4c-4d5e-8f90-123456789abc'
vi.mock('../src/main/pty', async (orig) => ({
  ...(await orig<object>()),
  sessionOwnedByHarnu: () => true,
  spawnOriginForSession: () => 'agent'
}))

import { ingest } from '../src/main/detect/task-state-hub'
import type { FolderEntry } from '../src/main/folder-model'
import { HARNU_ORCHESTRATOR_DOC } from '../src/main/harnu-orchestrator'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import * as guard from '../src/main/orchestrator-guard'
import { armRow, disarmRow } from '../src/main/orchestrator-role'
import { createPty } from '../src/main/pty'

const OTHER = '{\n  "other": { "folder": "/w", "armedAt": 1 }\n}\n'
let folder = ''
const file = (): string => join(h.userDataDir, 'orchestrator-guard', 'armed.json')
const folders = (): FolderEntry[] => [
  {
    path: folder,
    alias: 'example-web',
    sessions: [
      { sessionId: ID, provider: 'claude', projectPath: folder, status: 'idle', agents: [] }
    ]
  } as unknown as FolderEntry
]
const verb = async (op: string): Promise<Record<string, unknown>> => {
  const ctx = { folder, folders: folders(), denyFolders: [], bridge: undefined } as never
  const run = WIRED_TOOLS.find((t) => t.op === op)!.handler!
  const res: CallToolResult = await run({ sessionId: ID }, ctx)
  const first = res.content[0]
  return { isError: res.isError, ...JSON.parse(first.type === 'text' ? first.text : '{}') }
}

const notices: Record<string, unknown>[] = []
beforeEach(() => {
  h.userDataDir = mkdtempSync(join(realTmpdir(), 'armed-ud-'))
  folder = mkdtempSync(join(realTmpdir(), 'armed-folder-'))
  mkdirSync(join(h.userDataDir, 'orchestrator-guard'))
  h.spawns.length = 0
  notices.length = 0
  guard.setUnguardedNotifier((n) => void notices.push({ ...n }))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  guard.setUnguardedNotifier(null)
  vi.restoreAllMocks()
})

describe.each<[string, () => void, RegExp]>([
  ['cut short', () => writeFileSync(file(), OTHER.slice(0, -4)), /not valid JSON/],
  ['empty', () => writeFileSync(file(), ''), /not valid JSON/],
  ['not a list of sessions', () => writeFileSync(file(), '["other"]'), /no list of sessions/],
  // A folder in its place fails to read for every user, root on a CI machine too.
  ['not readable', () => mkdirSync(file()), /E[A-Z]+/]
])('armed.json is %s', (_, damage, why) => {
  let before: string | null
  const now = (): string | null => {
    try {
      return readFileSync(file(), 'utf8')
    } catch {
      return null
    }
  }
  beforeEach(() => {
    damage()
    before = now()
  })
  /** As it was, and no half-written copy beside it. */
  const untouched = (): void => {
    expect(now()).toBe(before)
    expect(readdirSync(join(h.userDataDir, 'orchestrator-guard'))).toEqual(['armed.json'])
  }

  it('a promote and a demote from the menu are refused with the reason', async () => {
    for (const change of [() => armRow(ID, folder, folders()), () => disarmRow(ID, folders())]) {
      const err = await change().then(
        () => null,
        (e: Error) => e
      )
      expect(err?.message).toMatch(/^ARMED_LIST_UNREADABLE: /)
      expect(err?.message).toContain(file())
      expect(err?.message).toMatch(why)
    }
    untouched()
    expect(existsSync(join(folder, '.claude/settings.local.json'))).toBe(false)
  })

  it('so are orchestrator_arm and orchestrator_disarm, and the agent is told to leave the file', async () => {
    for (const op of ['orchestrator_arm', 'orchestrator_disarm']) {
      const res = await verb(op)
      expect(res, op).toMatchObject({ isError: true, error: 'ARMED_LIST_UNREADABLE' })
      expect(res.message).toMatch(why)
      expect(JSON.stringify(res.nextActions)).toMatch(/operator/)
      expect(JSON.stringify(res.nextActions)).toMatch(/do not .*(change|delete)/i)
    }
    untouched()
  })

  it('a new session of a folder that starts them as Orchestrator starts, and the operator is told', async () => {
    await createPty({ cwd: folder, cols: 80, rows: 24, kind: 'claude-new' } as never, {
      getWindow: () => null,
      runPolicy: () => []
    })
    expect(h.spawns).toHaveLength(1)
    const [flag, id] = h.spawns[0]
    expect(flag).toBe('--session-id')
    // Nothing holds it to the role, so it is not told that it has one.
    expect(h.spawns[0].join()).not.toContain(HARNU_ORCHESTRATOR_DOC)
    expect(notices).toEqual([
      expect.objectContaining({
        folderPath: folder,
        sessionId: id,
        kind: 'warning',
        titleKey: 'orchestrator.notice.unguardedTitle',
        descriptionKey: 'orchestrator.notice.unguardedDescription',
        params: { why: expect.stringMatching(why) }
      })
    ])
    untouched()
  })

  it('Harnu still starts, and the end of a session changes nothing', async () => {
    const { close } = await guard.registerOrchestratorGuard()
    ingest(
      { sessionId: ID, event: 'SessionEnd', ts: Date.now(), source: 'hook' } as never,
      () => null
    )
    await new Promise((r) => setTimeout(r, 20))
    close()
    expect(now()).toBe(before)
  })
})

it('a list that is not there yet is an empty one', async () => {
  await armRow(ID, folder, folders())
  expect(await guard.armedFolderOf(ID)).toBe(folder)
  await disarmRow(ID, folders())
  expect(await guard.armedFolderOf(ID)).toBeNull()
})
