/**
 * S-1 (spec 2026-12-01-fast-cold-boot) — what a session whose derivation is unfinished means to the
 * rest of the app: AC-7 (a live session is never head-only) and AC-8 (consumers read a head-only
 * session as "no evidence" and report the marker).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

const h = vi.hoisted(() => ({
  userDataDir: '',
  scanOverride: null as null | (() => unknown[])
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

// Only the MCP read of "the fleet" is swapped (AC-8's end-to-end half); the real scanner still runs
// for the model (AC-7), because the spread keeps `scanFoldersUncached` and every hook.
vi.mock('../src/main/claude-reader', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/claude-reader')>()
  return {
    ...real,
    scanFolders: async (...a: Parameters<typeof real.scanFolders>) =>
      h.scanOverride ? h.scanOverride() : real.scanFolders(...a)
  }
})
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readUserProjects: async (): Promise<unknown> => ({ projects: [] })
}))

import {
  __resetHeaderCacheForTests,
  __jsonlBytesReadForTests,
  markSessionLive,
  type SessionEntry
} from '../src/main/claude-reader'
import {
  getFleetFolders,
  __setRootDirForTests,
  __resetFleetModelForTests,
  __setCompletionDepsForTests,
  __flushCompletionForTests
} from '../src/main/fleet-model'
import { handleToolCall } from '../src/main/mcp/server'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { buildFleetSnapshot } from '../src/main/mcp/fleet-snapshot'
import { classifyFleetState, isNeedsInput } from '../src/renderer/src/stores/fleet-state'

const DAY = 86_400_000
const SID = 'bbbb0000-0000-4000-8000-0000000000aa'
const SID_FULL = 'bbbb0000-0000-4000-8000-0000000000bb'
const GONE = path.join(os.tmpdir(), 'harnu-derivation-head-gone')

let root: string
beforeEach(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harnu-derivation-ud-'))
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'harnu-derivation-'))
  __resetHeaderCacheForTests()
  await __resetFleetModelForTests()
  __setRootDirForTests(root)
  __setCompletionDepsForTests({ autoStart: false, isQuiet: () => true, waitMs: async () => {} })
})
afterEach(async () => {
  h.scanOverride = null
  await __resetFleetModelForTests()
  await fs.rm(root, { recursive: true, force: true })
  await fs.rm(h.userDataDir, { recursive: true, force: true })
})

const env = (sid: string): object => ({
  sessionId: sid,
  cwd: GONE,
  gitBranch: 'main',
  entrypoint: 'cli',
  isSidechain: false
})

/** An old, large transcript with a gone cwd whose tail says `working`. */
async function oldWorkingSession(sid: string, slug = '-derivation'): Promise<string> {
  const dir = path.join(root, slug)
  await fs.mkdir(dir, { recursive: true })
  const lines = [
    JSON.stringify({
      ...env(sid),
      type: 'user',
      uuid: `u-${sid}`,
      message: { role: 'user', content: 'first' }
    }),
    ...Array.from({ length: 80 }, () =>
      JSON.stringify({ type: 'attachment', sessionId: sid, pad: 'x'.repeat(1900) })
    ),
    JSON.stringify({
      ...env(sid),
      type: 'assistant',
      uuid: `a-${sid}`,
      message: {
        role: 'assistant',
        model: 'm',
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }],
        usage: { input_tokens: 1000, cache_read_input_tokens: 2000 }
      }
    })
  ]
  const file = path.join(dir, `${sid}.jsonl`)
  await fs.writeFile(file, lines.join('\n') + '\n')
  const old = new Date(Date.now() - 30 * DAY)
  await fs.utimes(file, old, old)
  return file
}

async function sessionById(sid: string): Promise<SessionEntry | undefined> {
  return (await getFleetFolders()).flatMap((f) => f.sessions).find((s) => s.sessionId === sid)
}

describe('a live session is promoted (AC-7)', () => {
  it('a live session is promoted', async () => {
    const file = await oldWorkingSession(SID)
    const size = (await fs.stat(file)).size

    // Boot: the old, gone-cwd session is head-only.
    const head = await sessionById(SID)
    expect(head?.derivation).toBe('head')
    expect(head?.transcriptState).toBe('unknown')

    // The moment Harnu learns it is live (PTY, hook event or a `claude` process the monitor sees),
    // the model finishes it, whatever its cwd and age.
    markSessionLive(SID)
    await __flushCompletionForTests()
    const after = await sessionById(SID)
    expect(after?.derivation).toBeUndefined()
    expect(after?.transcriptState).toBe('working')
    expect(after?.ctxPct).not.toBeNull()
    expect(after?.fullPath).toBe(file)
    expect(__jsonlBytesReadForTests()).toBeGreaterThanOrEqual(size)
  })

  it('a session known live before boot is fully scraped by the boot scan', async () => {
    const file = await oldWorkingSession(SID)
    const size = (await fs.stat(file)).size
    markSessionLive(SID)
    const before = __jsonlBytesReadForTests()
    const row = await sessionById(SID)
    expect(row?.derivation).toBeUndefined()
    expect(row?.transcriptState).toBe('working')
    expect(__jsonlBytesReadForTests() - before).toBeGreaterThanOrEqual(size)
  })
})

describe('consumers ignore head-only derived fields (AC-8)', () => {
  it('consumers ignore head-only derived fields', async () => {
    await oldWorkingSession(SID)
    await oldWorkingSession(SID_FULL, '-derivation-full')
    markSessionLive(SID_FULL)
    const rows = (await getFleetFolders()).flatMap((f) => f.sessions)
    const headRow = rows.find((s) => s.sessionId === SID)!
    const fullRow = rows.find((s) => s.sessionId === SID_FULL)!

    // The marker is on the head-only row, and only there; its derived fields are the neutral ones.
    expect(headRow.derivation).toBe('head')
    expect(fullRow.derivation).toBeUndefined()
    expect(headRow.transcriptState).toBe('unknown')
    expect(headRow.awaySummary).toBe('')
    expect(headRow.stagnation.stagnant).toBe(false)
    expect(headRow.ctxPct).toBeNull()

    // The fleet classifier reads it as "no evidence": neither working nor awaiting.
    const classify = (s: SessionEntry): string =>
      classifyFleetState(
        {
          transcriptState: s.transcriptState,
          stagnation: s.stagnation,
          status: s.status,
          modifiedMs: Date.parse(s.modified),
          liveAgentCount: 0,
          hasParkedApproval: false,
          lastViewedMs: 0,
          isViewing: false,
          isLive: false
        },
        { nowMs: Date.now(), stuckAfterMs: 180_000, forgottenAfterMs: 600_000 }
      )
    expect(classify(headRow)).toBe('idle')
    expect(isNeedsInput({ transcriptState: headRow.transcriptState, isLive: true })).toBe(false)

    // MCP `get_fleet` / `get_session` report the marker on that row and only that row.
    const snap = buildFleetSnapshot(
      {
        folders: [{ path: GONE }],
        sessions: rows.map((s) => ({
          sessionId: s.sessionId,
          folderPath: s.projectPath,
          status: s.status,
          isSidechain: s.isSidechain,
          modified: s.modified,
          ...(s.derivation === 'head' ? { derivation: 'head' as const } : {})
        })),
        taskStates: {},
        inflightAgentSessions: []
      },
      { redactPaths: true }
    )
    expect(snap.sessions.find((s) => s.sessionId === SID)?.derivation).toBe('head')
    expect(snap.sessions.find((s) => s.sessionId === SID_FULL)).not.toHaveProperty('derivation')

    // ... and through the real tool pipeline, which builds the inputs from the model's rows.
    h.scanOverride = () => [
      { path: GONE, alias: 'gone', sessions: rows, expanded: false } as unknown
    ]
    const call = async (op: string, args: Record<string, unknown>): Promise<CallToolResult> =>
      handleToolCall(
        WIRED_TOOLS.find((t) => t.op === op)!,
        args
      )
    const text = (r: CallToolResult): Record<string, unknown> => {
      const first = r.content[0]
      if (!first || first.type !== 'text') throw new Error('expected text content')
      return JSON.parse(first.text)
    }
    const fleet = text(await call('get_fleet', {}))
    const fleetRows = (fleet.sessions ?? []) as Array<Record<string, unknown>>
    expect(fleetRows.find((s) => s.sessionId === SID)?.derivation).toBe('head')
    expect(fleetRows.find((s) => s.sessionId === SID_FULL)).not.toHaveProperty('derivation')
    const one = text(await call('get_session', { sessionId: SID }))
    expect((one.session as Record<string, unknown>).derivation).toBe('head')
  })
})
