import * as fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearClaudePathCache } from '../../src/main/claude-cli'
import { ingest, resetHubForTests } from '../../src/main/detect/task-state-hub'
import { resolveMemoryLocation } from '../../src/main/mcp/memory-store'
import { registerMemoryReadHandlers } from '../../src/main/memory-ipc'
import {
  closeMemoryRunner,
  setMemoryRunnerNoticeBridge,
  startMemoryRunner,
  type ConsolidationView,
  type TickReport
} from '../../src/main/memory-runner/runtime'
import { mkRealTmp } from '../helpers/tmp'

/**
 * Memory U3 S-4 — the idle gate: no tick while someone works in the repository or one of its
 * worktrees. Driven through the real IPC with a fake clock, the task-state hub fed through its
 * real `ingest`, and a fake `claude` on PATH.
 */

const env = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (event: unknown, args: unknown) => unknown>()
}))
const fleet = vi.hoisted(() => ({ folders: [] as unknown[] }))

vi.mock('electron', () => ({
  app: { getPath: () => env.userData },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, args: unknown) => unknown) => {
      env.handlers.set(channel, fn)
    },
    on: () => undefined
  },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('../../src/main/fleet-model', () => ({
  // No transcripts root: the look on disk is origin.test.ts's.
  fleetProjectsRoot: () => '/nonexistent/projects',
  getFleetFolders: async () => fleet.folders
}))
vi.mock('../../src/main/claude-reader', async (original) => ({
  ...(await original<typeof import('../../src/main/claude-reader')>()),
  scanFolders: async () => []
}))

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** 10:00 local, so an hour or two later is still the same day. */
const START = new Date(2026, 10, 10, 10, 0, 0).getTime()
const TODAY = '2026-11-10'

const realDelay = setTimeout
const realPath = process.env.PATH

let root = ''
let records = ''

const write = (file: string, content: string): string => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}

/** Moves the fake clock, and lets the real disk and process work it started finish. */
async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
}

async function settle(): Promise<void> {
  for (let i = 0; i < 40; i++) {
    await new Promise((done) => realDelay(done, 5))
    await vi.advanceTimersByTimeAsync(0)
  }
}

async function until(cond: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    if (await cond()) return
    await new Promise((done) => realDelay(done, 5))
    await vi.advanceTimersByTimeAsync(0)
  }
  throw new Error(`timed out waiting for ${what}`)
}

async function invoke<T>(channel: string, args: unknown): Promise<T> {
  const handler = env.handlers.get(channel)
  if (!handler) throw new Error(`no IPC handler for ${channel}`)
  return (await handler({}, args)) as T
}

// ---- the fake claude ---------------------------------------------------------

interface Script {
  stdout?: string
  code?: number
  hang?: boolean
}

interface Call {
  argv: string[]
  cwd: string
  cwdEntries: string[]
  env: Record<string, string>
  stdin: string
  pid: number
}

function fakeClaude(): void {
  const bin = path.join(root, 'bin')
  write(
    path.join(bin, 'claude'),
    `#!/usr/bin/env node
const fs = require('fs')
const path = require('path')
const dir = ${JSON.stringify(records)}
let stdin = ''
process.stdin.on('data', (d) => (stdin += d))
process.stdin.on('end', () => {
  const script = JSON.parse(fs.readFileSync(path.join(dir, 'script.json'), 'utf8'))
  const n = fs.readdirSync(dir).filter((f) => /^call-\\d+\\.json$/.test(f)).length
  const call = {
    argv: process.argv.slice(2),
    cwd: process.cwd(),
    cwdEntries: fs.readdirSync(process.cwd()),
    env: process.env,
    stdin,
    pid: process.pid
  }
  fs.writeFileSync(path.join(dir, 'call.tmp'), JSON.stringify(call))
  fs.renameSync(path.join(dir, 'call.tmp'), path.join(dir, 'call-' + n + '.json'))
  if (script.hang) return setInterval(() => {}, 1000)
  process.stdout.write(script.stdout || '', () => process.exit(script.code || 0))
})
`
  )
  fs.chmodSync(path.join(bin, 'claude'), 0o755)
  process.env.PATH = `${bin}${path.delimiter}${realPath}`
  clearClaudePathCache()
}

const answer = (script: Script): void => {
  write(path.join(records, 'script.json'), JSON.stringify(script))
}

const calls = (): Call[] => {
  const names = fs.readdirSync(records).filter((f) => /^call-\d+\.json$/.test(f))
  return names
    .sort((a, b) => Number(a.slice(5, -5)) - Number(b.slice(5, -5)))
    .map((f) => JSON.parse(fs.readFileSync(path.join(records, f), 'utf8')) as Call)
}

/** A CLI result holding these proposals, having used this many tokens. */
const reply = (proposals: unknown[], tokens = 1000): Script => ({
  stdout: JSON.stringify({
    type: 'result',
    is_error: false,
    result: JSON.stringify({ proposals }),
    usage: { input_tokens: tokens, output_tokens: 0 },
    total_cost_usd: 0.25
  })
})

// ---- repositories, digests and sessions --------------------------------------

interface Repo {
  path: string
  memoryDir: string
}

async function repo(name: string): Promise<Repo> {
  const at = path.join(root, name)
  fs.mkdirSync(at, { recursive: true })
  return { path: at, memoryDir: (await resolveMemoryLocation(at)).memoryDir }
}

/** Pins the repository, as the sidebar does, then flips its switch through the IPC. */
async function turn(r: Repo, on: boolean): Promise<void> {
  const res = await invoke<{ ok: boolean }>('memory:consolidation:set', { folder: r.path, on })
  expect(res.ok).toBe(true)
}

async function pin(...repos: Repo[]): Promise<void> {
  write(
    path.join(env.userData, 'projects.json'),
    JSON.stringify({
      version: 1,
      projects: repos.map((r) => ({ path: r.path, alias: path.basename(r.path) }))
    })
  )
}

const sessionId = (n: number): string => `${String(n).repeat(8)}-0000-4000-8000-000000000001`

function digest(r: Repo, date: string, n: number): string {
  const name = `${date}-${String(n).repeat(8)}.md`
  write(
    path.join(r.memoryDir, 'sessions', name),
    `# Store notes on disk

## Evidence

**Commits (1)**

- the notes store writes one file per note

> provenance: author=harnu · at=${date} · branch=main · session=${sessionId(n)}
`
  )
  return name
}

/** A session of the fleet model whose transcript last moved `ago` milliseconds before now. */
function session(r: Repo, n: number, ago = HOUR, at = r.path): void {
  const file = write(
    path.join(root, 'transcripts', `${sessionId(n)}.jsonl`),
    JSON.stringify({
      type: 'user',
      uuid: `u-${n}`,
      message: { role: 'user', content: 'Keep one file per note.' }
    }) + '\n'
  )
  const entry = { sessionId: sessionId(n), fullPath: file, fileMtime: Date.now() - ago, agents: [] }
  fleet.folders.push({ path: at, alias: path.basename(at), sessions: [entry] })
}

const hook = (n: number, event: 'UserPromptSubmit' | 'Stop'): void => {
  ingest({ sessionId: sessionId(n), event, ts: Date.now(), source: 'hook' }, () => null)
}

async function view(r: Repo): Promise<ConsolidationView> {
  const res = await invoke<{ ok: true; data: ConsolidationView }>('memory:consolidation:view', {
    folder: r.path
  })
  expect(res.ok).toBe(true)
  return res.data
}

const report = async (r: Repo): Promise<TickReport | null> => (await view(r)).lastReport

/** Waits for a report newer than the clock reading `since`. */
async function reported(r: Repo, since: number): Promise<TickReport> {
  await until(
    async () => {
      const last = await report(r)
      return !!last && Date.parse(last.at) >= since
    },
    `a report of ${path.basename(r.path)}`
  )
  return (await report(r)) as TickReport
}

/**
 * Moves to the runner's next look, `ms` from now, and returns what it reported for `r`. A long
 * wait only moves the clock: firing every timer of it would time a call out before its process,
 * which runs in real time, could answer.
 */
async function beat(r: Repo, ms = 5_000): Promise<TickReport> {
  const since = Date.now() + 1
  vi.setSystemTime(Date.now() + ms - 5_000)
  await advance(5_000)
  return reported(r, since)
}

const notices: Array<{ title: string; description: string; folderPath: string }> = []

beforeEach(async () => {
  root = mkRealTmp('harnu-runner-rt-')
  records = path.join(root, 'records')
  fs.mkdirSync(records)
  env.userData = path.join(root, 'userData')
  fs.mkdirSync(env.userData)
  fleet.folders = []
  notices.length = 0
  fakeClaude()
  answer(reply([]))
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  })
  vi.setSystemTime(START)
  registerMemoryReadHandlers()
  setMemoryRunnerNoticeBridge({
    dispatch: async (_op, args) => {
      notices.push(args as (typeof notices)[number])
      return { ok: true }
    }
  })
  startMemoryRunner()
})

afterEach(async () => {
  await closeMemoryRunner()
  vi.useRealTimers()
  resetHubForTests()
  process.env.PATH = realPath
  clearClaudePathCache()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('a working persisted session skips and a run without session persistence does not', () => {
  const ready = async (): Promise<Repo> => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    await turn(r, true)
    return r
  }

  it('skips while a session of the repository is working, and starts no process', async () => {
    const r = await ready()
    session(r, 1)
    hook(1, 'UserPromptSubmit')

    expect((await beat(r)).skipped).toBe('repo-working')
    expect((await beat(r, HOUR + 5_000)).skipped).toBe('repo-working')
    expect(calls()).toEqual([])
  })

  it('skips while a session of one of its worktrees is working', async () => {
    const r = await ready()
    session(r, 7, HOUR, path.join(r.path, '.claude', 'worktrees', 'wt'))
    hook(7, 'UserPromptSubmit')

    expect((await beat(r)).skipped).toBe('repo-working')
    expect(calls()).toEqual([])
  })

  it('skips within 10 minutes of transcript activity, then ticks', async () => {
    const r = await ready()
    session(r, 1, 9 * MINUTE)

    expect((await beat(r)).skipped).toBe('repo-recently-active')
    expect(calls()).toEqual([])

    expect((await beat(r, HOUR + 5_000)).status).toBe('ok')
    expect(calls()).toHaveLength(1)
  })

  it('counts the transcript activity of a subagent', async () => {
    const r = await ready()
    session(r, 1)
    const folder = fleet.folders[0] as { sessions: { agents: { fileMtime: number }[] }[] }
    folder.sessions[0].agents = [{ fileMtime: Date.now() - MINUTE }]

    expect((await beat(r)).skipped).toBe('repo-recently-active')
  })

  it('is not held back by a working run that writes no transcript, or by another repository', async () => {
    const r = await ready()
    const other = await repo('web-api')
    session(other, 2, MINUTE)
    hook(2, 'UserPromptSubmit')
    // A run started without session persistence: the hub hears it, the fleet model never does.
    hook(3, 'UserPromptSubmit')

    expect((await beat(r)).status).toBe('ok')
    expect(calls()).toHaveLength(1)
  })

  it('says there is nothing new and starts no process', async () => {
    const r = await repo('example-web')
    await pin(r)
    await turn(r, true)

    expect((await beat(r)).skipped).toBe('nothing-new')
    expect(calls()).toEqual([])
  })

  it('is due 2 minutes after a tick ended while digests wait', async () => {
    const r = await ready()
    digest(r, TODAY, 2)
    const first = await beat(r)

    await advance(2 * MINUTE - 10_000)
    await settle()
    expect(calls()).toHaveLength(1)

    const second = await beat(r, 15_000)
    expect(calls()).toHaveLength(2)
    expect(Date.parse(second.at) - Date.parse(first.at)).toBeGreaterThanOrEqual(2 * MINUTE)
  })

  it('records why a blocked repository is left alone', async () => {
    const r = await ready()
    const file = path.join(env.userData, 'projects.json')
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
    stored.projects[0].agentDenied = true
    write(file, JSON.stringify(stored))

    expect((await beat(r)).skipped).toBe('blocked')
    expect(calls()).toEqual([])
  })
})
