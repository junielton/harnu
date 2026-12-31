import { execFileSync } from 'node:child_process'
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
import { setCaptureByDefault, setSessionDigests } from '../../src/main/session-digests'
import { clearGitProbeCache } from '../../src/main/git-probe'
import en from '../../src/renderer/src/i18n/en.json'
import { mkRealTmp } from '../helpers/tmp'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

/**
 * Memory U3 S-4 — the runner at run time, driven through the real IPC with a fake clock, the
 * task-state hub fed through its real `ingest`, and a fake `claude` on PATH that records its
 * argv, working directory, environment and stdin and prints a scripted result.
 */

const env = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (event: unknown, args: unknown) => unknown>()
}))
const fleet = vi.hoisted(() => ({
  folders: [] as unknown[],
  /** Run by the next read of the fleet, to change something in the middle of a tick. */
  onRead: null as null | (() => void),
  failing: false
}))
/** The turn of the event loop each proposal was checked in. */
const loop = vi.hoisted(() => ({ turn: 0, checked: [] as number[] }))

/** Processes started, and what runs after the call's routing is read: the last step before one. */
const runs = vi.hoisted(() => ({ spawned: 0, onRoute: null as null | (() => void) }))

vi.mock('../../src/main/spawn-runner', async (original) => {
  const real = await original<typeof import('../../src/main/spawn-runner')>()
  return {
    ...real,
    spawnChild: (...args: Parameters<typeof real.spawnChild>) => {
      runs.spawned++
      return real.spawnChild(...args)
    }
  }
})
vi.mock('../../src/main/routing-policy', async (original) => {
  const real = await original<typeof import('../../src/main/routing-policy')>()
  return {
    ...real,
    resolveFolderRouting: async (...args: Parameters<typeof real.resolveFolderRouting>) => {
      const routing = await real.resolveFolderRouting(...args)
      const change = runs.onRoute
      runs.onRoute = null
      change?.()
      return routing
    }
  }
})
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
vi.mock('../../src/main/memory-runner/core', async (original) => {
  const real = await original<typeof import('../../src/main/memory-runner/core')>()
  return {
    ...real,
    validateProposal: (...args: Parameters<typeof real.validateProposal>) => {
      loop.checked.push(loop.turn)
      return real.validateProposal(...args)
    }
  }
})
vi.mock('../../src/main/fleet-model', () => ({
  // No transcripts root: the look on disk is origin.test.ts's.
  fleetProjectsRoot: () => '/nonexistent/projects',
  getFleetFolders: async () => {
    if (fleet.failing) throw new Error('the fleet cannot be read')
    const change = fleet.onRead
    fleet.onRead = null
    change?.()
    return fleet.folders
  }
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
const realConfigDir = process.env.CLAUDE_CONFIG_DIR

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
  /** Prints without end. */
  flood?: boolean
  /** Prints its reply and does not exit. */
  linger?: boolean
  /** A file the CLI's run changes before it answers. */
  write?: { file: string; content: string }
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
  if (script.linger) {
    return process.stdout.write(script.stdout, () => {
      fs.writeFileSync(path.join(dir, 'printed'), '')
      setInterval(() => {}, 1000)
    })
  }
  if (script.flood) {
    const chunk = 'x'.repeat(65536)
    const more = () => {
      while (process.stdout.write(chunk)) {}
      process.stdout.once('drain', more)
    }
    return more()
  }
  // As the app writes it: a reader never sees the file half written.
  if (script.write) {
    fs.writeFileSync(script.write.file + '.tmp', script.write.content)
    fs.renameSync(script.write.file + '.tmp', script.write.file)
  }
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

const proposal = (title: string, extra: Record<string, unknown> = {}): unknown => ({
  kind: 'decision',
  title,
  body: `${title}. It was decided while the notes store was written.`,
  // The Evidence section: the title section is tool output.
  evidence: ['d2'],
  ...extra
})

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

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

const state = (): {
  repos: Record<string, Record<string, unknown>>
  spentAll: { date: string; tokens: number }
} => JSON.parse(fs.readFileSync(path.join(env.userData, 'memory-runner', 'state.json'), 'utf8'))

const pages = (r: Repo): string[] => {
  try {
    return fs.readdirSync(path.join(r.memoryDir, 'pages')).sort()
  } catch {
    return []
  }
}

const notices: Array<{ title: string; description: string; folderPath: string }> = []

beforeEach(async () => {
  root = mkRealTmp('harnu-runner-rt-')
  records = path.join(root, 'records')
  fs.mkdirSync(records)
  env.userData = path.join(root, 'userData')
  fs.mkdirSync(env.userData)
  fleet.folders = []
  fleet.onRead = null
  fleet.failing = false
  notices.length = 0
  runs.spawned = 0
  runs.onRoute = null
  // The runner reads the settings files a session would: never the ones of whoever runs the tests.
  process.env.CLAUDE_CONFIG_DIR = path.join(root, 'claude-config')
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
  if (realConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = realConfigDir
  clearClaudePathCache()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('the switch per repo, off by default, with the routed model', () => {
  it('starts no call for a repo nobody turned on', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)

    await advance(3 * HOUR)
    await settle()

    expect((await view(r)).enabled).toBe(false)
    expect(calls()).toEqual([])
  })

  it('is read by a worktree from its repository', async () => {
    const r = await repo('example-web')
    await pin(r)
    const worktree = { path: path.join(r.path, '.claude', 'worktrees', 'wt'), memoryDir: '' }
    fs.mkdirSync(worktree.path, { recursive: true })

    await turn(worktree, true)

    expect((await view(worktree)).enabled).toBe(true)
    expect((await view(r)).enabled).toBe(true)
  })

  it('calls with the model and effort of the routing table scout row', async () => {
    const r = await repo('example-web')
    await pin(r)
    write(
      path.join(env.userData, 'routing-policy.json'),
      JSON.stringify({
        version: 1,
        folders: { [r.path]: { byKind: { scout: { model: 'sonnet', effort: 'medium' } } } }
      })
    )
    digest(r, TODAY, 1)

    await turn(r, true)
    await beat(r)

    const [{ argv }] = calls()
    expect(argv.slice(argv.indexOf('--model'), argv.indexOf('--model') + 4)).toEqual([
      '--model',
      'sonnet',
      '--effort',
      'medium'
    ])
  })

  it('stops on turn-off, keeps what it wrote and resumes from its watermark', async () => {
    const r = await repo('example-web')
    await pin(r)
    const first = digest(r, TODAY, 1)
    answer(reply([proposal('One file per note')]))
    await turn(r, true)
    expect((await beat(r)).status).toBe('ok')

    await turn(r, false)
    const second = digest(r, TODAY, 2)
    await advance(3 * HOUR)
    await settle()
    expect(calls()).toHaveLength(1)
    expect(pages(r)).toHaveLength(1)
    expect(state().repos[r.memoryDir].lastDigest).toBe(first)

    await turn(r, true)
    expect(await beat(r)).toMatchObject({ status: 'ok', digest: second })
  })
})

describe('one closed call at a time, in an empty directory', () => {
  it('spawns in an empty directory outside every repository, with the input on stdin', async () => {
    const r = await repo('example-web')
    await pin(r)
    session(r, 1)
    digest(r, TODAY, 1)
    digest(r, TODAY, 2)

    await turn(r, true)
    await beat(r)
    // Whatever a call leaves behind is gone before the next one starts.
    write(path.join(calls()[0].cwd, 'left-over.txt'), 'x')
    await beat(r, 2 * MINUTE)
    expect(calls()).toHaveLength(2)
    expect(calls()[1].cwdEntries).toEqual([])

    const [call] = calls()
    expect(call.cwd).toBe(path.join(env.userData, 'memory-runner', 'empty'))
    expect(call.cwdEntries).toEqual([])
    expect(call.cwd.startsWith(r.path)).toBe(false)
    expect(call.stdin).toContain('Keep one file per note.')
    expect(call.argv.join(' ')).not.toContain('Keep one file per note.')
    expect(call.argv).not.toContain('--plugin-dir')
  })

  it('does not spawn for a second due repository while one call runs', async () => {
    const a = await repo('example-web')
    const b = await repo('web-api')
    await pin(a, b)
    digest(a, TODAY, 1)
    digest(b, TODAY, 2)
    answer({ hang: true })

    await turn(a, true)
    await advance(5_000)
    await until(() => calls().length === 1, 'the first call')
    await turn(b, true)

    expect((await beat(b)).skipped).toBe('runner-busy')
    expect(calls()).toHaveLength(1)

    await advance(300_000)
    answer(reply([]))
    await reported(a, START)
    // A look left over from that long advance may still say `runner-busy` for b, and a beat is
    // dropped while it runs: offer b its turn until it takes it, never trust the first report.
    await until(async () => {
      vi.setSystemTime(Date.now() + 2 * MINUTE)
      await advance(5_000)
      // A process takes real time to start, and every turn here spends 5 s of its time limit.
      await settle()
      return calls().some((c) => c.stdin.includes('repo: web-api'))
    }, "the second repository's turn")
  })
})

describe('activity cancels the tick and keeps the watermark', () => {
  it('kills the call within 5 seconds, writes nothing and retries the same digest', async () => {
    const r = await repo('example-web')
    await pin(r)
    session(r, 1)
    const name = digest(r, TODAY, 1)
    answer({ hang: true, stdout: reply([proposal('One file per note')]).stdout })

    await turn(r, true)
    await advance(5_000)
    await until(() => calls().length === 1, 'the call')
    const [{ pid }] = calls()
    expect(alive(pid)).toBe(true)

    const started = Date.now()
    hook(1, 'UserPromptSubmit')
    await advance(5_000)

    const stopped = await reported(r, started)
    expect(stopped).toMatchObject({ status: 'stopped', digest: name, proposed: 0, applied: 0 })
    await until(() => !alive(pid), 'the call to die')
    expect(pages(r)).toEqual([])
    expect(state().repos[r.memoryDir].lastDigest).toBeNull()
    expect(state().repos[r.memoryDir].failures).toBeNull()

    hook(1, 'Stop')
    answer(reply([proposal('One file per note')]))
    const next = await beat(r, HOUR + 5_000)
    expect(next).toMatchObject({ status: 'ok', digest: name, applied: 1 })
  })
})

describe('every tick is charged under the daily and global budgets', () => {
  const spent = (r: Repo): number => (state().repos[r.memoryDir].spent as { tokens: number }).tokens

  it('charges an ok tick its usage and any other ending at least 500,000', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    digest(r, TODAY, 2)
    answer(reply([], 61_000))
    await turn(r, true)

    expect(await beat(r)).toMatchObject({ status: 'ok', tokens: 61_000, costUsd: 0.25 })
    expect(spent(r)).toBe(61_000)

    answer({ stdout: 'not json', code: 1 })
    expect((await beat(r, 2 * MINUTE + 5_000)).status).toBe('error')
    expect(spent(r)).toBe(561_000)
    expect(state().spentAll).toEqual({ date: TODAY, tokens: 561_000 })
  })

  it('kills a call still running after 300 seconds', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    answer({ hang: true })
    await turn(r, true)
    await advance(5_000)
    await until(() => calls().length === 1, 'the call')
    const [{ pid }] = calls()

    await advance(290_000)
    await settle()
    expect(alive(pid)).toBe(true)

    const since = Date.now()
    await advance(15_000)
    expect((await reported(r, since)).status).toBe('timeout')
    await until(() => !alive(pid), 'the call to die')
    expect(spent(r)).toBe(500_000)
  })

  it('skips until local midnight once a reserve no longer fits, with one notice a day', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    digest(r, TODAY, 2)
    answer(reply([], 3_600_000))
    await turn(r, true)
    expect((await beat(r)).status).toBe('ok')

    expect((await beat(r, 2 * MINUTE + 5_000)).skipped).toBe('daily-budget')
    expect((await beat(r, HOUR + 5_000)).skipped).toBe('daily-budget')
    expect(calls()).toHaveLength(1)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({
      folderPath: r.path,
      title: 'Memory consolidation paused for today: daily budget reached'
    })

    vi.setSystemTime(new Date(2026, 10, 11, 0, 5, 0).getTime())
    answer(reply([]))
    expect((await beat(r)).status).toBe('ok')
    expect(calls()).toHaveLength(2)
  })

  it('counts the spend of every repository against the global budget', async () => {
    const a = await repo('example-web')
    const b = await repo('web-api')
    await pin(a, b)
    digest(a, TODAY, 1)
    digest(b, TODAY, 2)
    answer(reply([], 9_600_000))
    await turn(a, true)
    expect((await beat(a)).status).toBe('ok')

    await turn(b, true)
    expect((await beat(b)).skipped).toBe('global-budget')
    expect(calls()).toHaveLength(1)
    expect(notices.map((n) => n.folderPath)).toEqual([b.path])
  })
})

describe('the sweep report, the watermark and the Memory pane view', () => {
  it('applies what may apply, keeps the report and advances by one digest', async () => {
    const r = await repo('example-web')
    await pin(r)
    const first = digest(r, TODAY, 1)
    const second = digest(r, TODAY, 2)
    answer(
      reply(
        [
          proposal('One file per note'),
          proposal('Notes are never edited in place', { kind: 'rule' }),
          proposal('A span nobody staged', { evidence: ['u99'] })
        ],
        48_000
      )
    )
    await turn(r, true)

    const done = await beat(r)
    expect(done).toEqual({
      kind: 'memory-sweep',
      at: done.at,
      sessionId: sessionId(1),
      digest: first,
      status: 'ok',
      proposed: 3,
      applied: 1,
      parked: 1,
      refused: 1,
      tokens: 48_000,
      costUsd: 0.25,
      watermark: first
    })
    const [page] = pages(r)
    expect(pages(r)).toHaveLength(1)
    const written = fs.readFileSync(path.join(r.memoryDir, 'pages', page), 'utf8')
    expect(written).toContain('One file per note')
    expect(written).toContain('author: worker')
    expect(written).toContain(`[[sessions/${first.slice(0, -3)}]]`)

    expect(await view(r)).toEqual({
      enabled: true,
      checkout: r.path,
      approval: false,
      waiting: 1,
      applied: 1,
      lastReport: done,
      oldestPending: TODAY,
      pending: 1,
      unreadable: null,
      rollupStuck: null
    })

    answer(reply([]))
    expect(await beat(r, 2 * MINUTE + 5_000)).toMatchObject({ digest: second, watermark: second })
    expect(await view(r)).toMatchObject({ oldestPending: null, pending: 0 })
  })

  it('takes a digest of the watermark date that was written after the watermark passed it', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 9)
    await turn(r, true)
    expect((await beat(r)).status).toBe('ok')

    const late = digest(r, TODAY, 2)
    expect(await beat(r, HOUR + 5_000)).toMatchObject({ status: 'ok', digest: late })
  })

  it('skips a digest whose tick failed twice', async () => {
    const r = await repo('example-web')
    await pin(r)
    const first = digest(r, TODAY, 1)
    const second = digest(r, TODAY, 2)
    answer({ stdout: 'not json', code: 1 })
    await turn(r, true)

    expect(await beat(r)).toMatchObject({ status: 'error', digest: first, watermark: null })
    expect(await beat(r, 2 * MINUTE + 5_000)).toMatchObject({
      status: 'error',
      digest: first,
      watermark: first
    })

    answer(reply([]))
    expect(await beat(r, 2 * MINUTE + 5_000)).toMatchObject({ status: 'ok', digest: second })
  })

  it('leaves out an old digest with no retrospective signal, and counts no call for it', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, '2026-09-01', 1)
    digest(r, '2026-11-01', 2)
    const quiet = digest(r, '2026-11-01', 3)
    const file = path.join(r.memoryDir, 'sessions', quiet)
    fs.writeFileSync(
      file,
      fs.readFileSync(file, 'utf8').replace('**Commits (1)**', '**Commits (0)**')
    )
    await turn(r, true)

    expect(await beat(r)).toMatchObject({ status: 'ok', digest: quiet })
    expect(calls()).toHaveLength(1)
    expect((await beat(r, HOUR + 5_000)).skipped).toBe('nothing-new')
  })

  it('completes a supersede a crash left half done instead of writing a twin', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    digest(r, TODAY, 2)
    // A proposal replaces the page it names only when both are about the same thing.
    const about = { watches: ['src/notes/store.ts'] }
    answer(reply([proposal('One file per note', about)]))
    await turn(r, true)
    await beat(r)
    const old = pages(r)[0]
    const oldFile = path.join(r.memoryDir, 'pages', old)
    const oldId = /^id: (e-[0-9a-f]+)/m.exec(fs.readFileSync(oldFile, 'utf8'))?.[1] as string

    const replacing = proposal('One folder per note', { ...about, supersedes: oldId })
    answer(reply([replacing]))
    await beat(r, 2 * MINUTE + 5_000)
    expect(pages(r)).toHaveLength(2)
    expect(fs.readFileSync(oldFile, 'utf8')).toContain('superseded_by')

    // The crash: the new page is on disk, the mark and the watermark are not.
    fs.writeFileSync(oldFile, fs.readFileSync(oldFile, 'utf8').replace(/^superseded_by:.*\n/m, ''))
    const last = digest(r, TODAY, 3)
    expect(await beat(r, HOUR + 5_000)).toMatchObject({ status: 'ok', digest: last, applied: 0 })
    expect(pages(r)).toHaveLength(2)
    expect(fs.readFileSync(oldFile, 'utf8')).toContain('superseded_by')
  })
})

// ---- the reads of a pass -----------------------------------------------------

const card = (r: Repo, slug: string, session: string, dispatches = 1): string =>
  write(
    path.join(r.memoryDir, 'roadmap', `${slug}.md`),
    `---
id: ${slug}
title: Card ${slug}
status: done
session: ${session}
${'dispatched-with: haiku·low\n'.repeat(dispatches)}---
`
  )

/** How often each digest and each card file of `r` was read from here on. */
function countReads(r: Repo): { digests: () => number; cards: () => number; reset: () => void } {
  const spy = vi.spyOn(fs.promises, 'readFile')
  const under = (dir: string): number =>
    spy.mock.calls.filter(([file]) =>
      String(file).startsWith(path.join(r.memoryDir, dir) + path.sep)
    ).length
  return {
    digests: () => under('sessions'),
    cards: () => under('roadmap'),
    reset: () => spy.mockClear()
  }
}

describe('a pass reads the board once, not once per digest', () => {
  afterEach(() => void vi.restoreAllMocks())

  it('reads each card and each digest of before turn-on once, and nothing on the next ask', async () => {
    const r = await repo('example-web')
    await pin(r)
    for (const n of [1, 2, 3, 4, 5, 6]) digest(r, '2026-11-01', n)
    for (const n of [1, 2, 3, 4]) card(r, `card-${n}`, sessionId(9))
    card(r, 'card-again', sessionId(3), 2)
    await turn(r, true)
    // Written after turn-on: pending whatever it holds, so the view has no reason to open it.
    digest(r, TODAY, 7)
    const reads = countReads(r)

    expect(await view(r)).toMatchObject({ pending: 2, oldestPending: '2026-11-01' })
    expect(reads.cards()).toBe(5)
    expect(reads.digests()).toBe(6)

    reads.reset()
    expect(await view(r)).toMatchObject({ pending: 2, oldestPending: '2026-11-01' })
    expect(reads.cards()).toBe(0)
    expect(reads.digests()).toBe(0)
  })

  it('reads each card once in a tick, and still finds the card that was dispatched again', async () => {
    const r = await repo('example-web')
    await pin(r)
    for (const n of [1, 2, 3, 4, 5]) digest(r, '2026-11-01', n)
    for (const n of [1, 2, 3, 4]) card(r, `card-${n}`, sessionId(9))
    card(r, 'card-again', sessionId(5), 2)
    await turn(r, true)
    const reads = countReads(r)

    // The tick alone: asking the view here would be a second pass of its own.
    await advance(5_000)
    await until(() => !!state().repos[r.memoryDir]?.lastReport, 'the report')
    await settle()

    expect(state().repos[r.memoryDir].lastReport).toMatchObject({
      status: 'ok',
      digest: '2026-11-01-55555555.md'
    })
    expect(calls()[0].stdin).toContain('repeatDispatch=true')
    expect(reads.cards()).toBe(5)
  })
})

describe('another provider: the closed call would not go there, so it does not run', () => {
  const userSettings = (): string => path.join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json')
  const inRepo = (r: Repo, name: string): string => path.join(r.path, '.claude', name)
  const boot = (global: object, folders: object = {}): void => {
    const endpoints = [{ id: 'local', name: 'Local', baseUrl: 'http://127.0.0.1:1234' }]
    write(
      path.join(env.userData, 'claude-boot.json'),
      JSON.stringify({ version: 2, global, folders, endpoints })
    )
  }
  const settings = (file: string, value: object): void => void write(file, JSON.stringify(value))
  const flags = (r: Repo, over: object): void => {
    const file = path.join(env.userData, 'projects.json')
    const row = { path: r.path, alias: 'example-web', memoryConsolidation: true, ...over }
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ version: 1, projects: [row] }))
    fs.renameSync(`${file}.tmp`, file)
  }
  const untouched = (r: Repo): void => {
    expect(runs.spawned).toBe(0)
    expect(calls()).toEqual([])
    expect(state().spentAll.tokens).toBe(0)
    expect(state().repos[r.memoryDir]).toMatchObject({ lastDigest: null, failures: null })
  }

  it.each<[string, (r: Repo) => void]>([
    ['an endpoint in its Startup options', (r) => boot({}, { [r.path]: { provider: 'local' } })],
    ['an endpoint in the global Startup options', () => boot({ provider: 'local' })],
    [
      'a base URL in the user settings',
      () => settings(userSettings(), { env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' } })
    ],
    [
      'a provider switch in the project settings',
      (r) => settings(inRepo(r, 'settings.json'), { env: { CLAUDE_CODE_USE_BEDROCK: '1' } })
    ],
    [
      'a key helper in the local settings',
      (r) => settings(inRepo(r, 'settings.local.json'), { apiKeyHelper: '/bin/true' })
    ]
  ])('says so, charges nothing and keeps the digest, with %s', async (_, configure) => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    configure(r)
    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'other-provider' })
    untouched(r)
  })

  it('says the file cannot be read, and holds the repository, with settings that do not parse', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    write(inRepo(r, 'settings.json'), '{ not json')
    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'settings-unreadable' })
    untouched(r)
  })

  it('does what the disclosure says it does', async () => {
    expect(en.folderMenu.memoryConsolidationDisclosure).toContain(
      'another provider, endpoint or key, it does not run'
    )
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    boot({ provider: 'local' })
    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'other-provider' })
    untouched(r)
  })

  it('holds the repository for a worktree with another provider, and says which', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    const at = path.join(root, 'example-web-search')
    const repoId = path.join(r.path, '.git')
    fleet.folders.push({
      path: at,
      alias: 'example-web-search',
      gitBranch: 'feat/search',
      repoId,
      sessions: []
    } as (typeof fleet.folders)[number])
    settings(path.join(at, '.claude', 'settings.json'), { apiKeyHelper: '/bin/true' })
    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'other-provider', folder: 'feat/search' })
    untouched(r)
  })

  it('calls when only the environment of Harnu itself names an endpoint: the call uses it', async () => {
    const had = process.env.ANTHROPIC_BASE_URL
    process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:1'
    try {
      const r = await repo('example-web')
      await pin(r)
      digest(r, TODAY, 1)
      await turn(r, true)

      expect(await beat(r)).toMatchObject({ status: 'ok' })
      expect(calls()[0].env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:1')
    } finally {
      if (had === undefined) delete process.env.ANTHROPIC_BASE_URL
      else process.env.ANTHROPIC_BASE_URL = had
    }
  })

  it.each<[string, (r: Repo) => void, string]>([
    [
      'another provider is configured',
      () => settings(userSettings(), { apiKeyHelper: '/bin/true' }),
      'other-provider'
    ],
    ['it is turned off', (r) => flags(r, { memoryConsolidation: false }), 'consolidation-off'],
    ['agents are blocked', (r) => flags(r, { agentDenied: true }), 'blocked']
  ])('starts no process when, right before it would, %s', async (_, change, reason) => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    await turn(r, true)
    runs.onRoute = () => change(r)

    expect(await beat(r)).toMatchObject({ skipped: reason })
    untouched(r)
  })

  it.each<[string, (r: Repo) => void, string]>([
    ['it is turned off', (r) => flags(r, { memoryConsolidation: false }), 'consolidation-off'],
    ['agents are blocked', (r) => flags(r, { agentDenied: true }), 'blocked']
  ])('asks the switch and the block last: %s during the provider check', async (_, change, why) => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    await turn(r, true)
    // The model list is read by the provider check: the change lands while that check runs.
    runs.onRoute = () => {
      fleet.onRead = () => {
        fleet.onRead = null
        change(r)
      }
    }

    expect(await beat(r)).toMatchObject({ skipped: why })
    untouched(r)
  })

  it('says nothing was sent when the last look throws, and gives the reserve back', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    await turn(r, true)
    runs.onRoute = () => {
      fleet.failing = true
    }

    expect(await beat(r)).toMatchObject({ skipped: 'check-failed' })
    fleet.failing = false
    untouched(r)
  })

  it('starts no process when a quit was asked for right before it would, and charges nothing', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    await turn(r, true)
    let closed: Promise<void> | null = null
    runs.onRoute = () => (closed = closeMemoryRunner())

    await advance(5_000)
    await until(() => closed !== null, 'the call to be routed')
    await closed
    untouched(r)
  })
})

describe('what cannot be read never stops the queue in silence', () => {
  const transcriptFile = (): string => path.join(root, 'transcripts', `${sessionId(1)}.jsonl`)

  // The fleet model is a fixed list in this file: what an unlisted file does is in origin.test.ts.
  it('leaves out a listed session whose transcript cannot be opened', async () => {
    const r = await repo('example-web')
    await pin(r)
    session(r, 1)
    fs.chmodSync(transcriptFile(), 0o000)
    digest(r, TODAY, 1)
    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'nothing-new', otherModel: 1 })
    expect(runs.spawned).toBe(0)
    fs.chmodSync(transcriptFile(), 0o600)
  })

  it.each<[string, () => void]>([
    ['was removed', () => fs.rmSync(transcriptFile())],
    [
      'sat in a folder that is now a file',
      () => {
        fs.rmSync(path.dirname(transcriptFile()), { recursive: true })
        fs.writeFileSync(path.dirname(transcriptFile()), '')
      }
    ]
  ])('consolidates the digest alone when the transcript %s', async (_, remove) => {
    const r = await repo('example-web')
    await pin(r)
    session(r, 1)
    remove()
    const name = digest(r, TODAY, 1)
    await turn(r, true)

    expect(await beat(r)).toMatchObject({ status: 'ok', digest: name })
    expect(calls()[0].stdin).not.toContain('Keep one file per note.')
  })

  it('leaves a report when the tick cannot be prepared, and charges nothing', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    // A file where the typed pages live: listing them throws.
    write(path.join(r.memoryDir, 'pages'), 'not a directory')
    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'check-failed' })
    expect(runs.spawned).toBe(0)
    expect(state().spentAll.tokens).toBe(0)
    expect(state().repos[r.memoryDir].lastDigest).toBeNull()
  })
})

describe('one entry of the saved state that holds no state', () => {
  it('drops that entry only, keeps a copy, and calls nothing for that repository today', async () => {
    const good = await repo('example-web')
    const bad = await repo('web-api')
    // The held one is looked at first: behind a call it would only hear that the runner is busy.
    await pin(bad, good)
    await turn(good, true)
    await turn(bad, true)
    const file = path.join(env.userData, 'memory-runner', 'state.json')
    const stored = state()
    const kept = { date: TODAY, tokens: 123 }
    stored.repos[good.memoryDir] = { ...stored.repos[good.memoryDir], spent: kept }
    delete stored.repos[bad.memoryDir].done
    fs.writeFileSync(file, JSON.stringify(stored))
    digest(good, TODAY, 1)
    digest(bad, TODAY, 2)

    expect((await view(good)).lastReport).toBeNull()
    expect(state().repos[good.memoryDir].spent).toEqual(kept)
    const aside = fs.readdirSync(path.dirname(file)).filter((f) => f.includes('.unreadable-'))
    expect(aside).toHaveLength(1)

    await advance(5_000)
    await until(async () => !!(await report(bad)) && calls().length === 1, 'both looks')
    expect(await report(bad)).toMatchObject({ skipped: 'state-unreadable' })
    expect(calls()[0].stdin).toContain('repo: example-web')
  })
})

describe('the window of the first backfill', () => {
  it('takes a digest 30 days old at turn-on and leaves one of 31', async () => {
    const r = await repo('example-web')
    await pin(r)
    // Both say the session ended badly (no commits), so only their age tells them apart.
    const old = (date: string, n: number): string => {
      const name = digest(r, date, n)
      const file = path.join(r.memoryDir, 'sessions', name)
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Commits (1)', 'Commits (0)'))
      return name
    }
    old('2026-10-10', 1)
    const inside = old('2026-10-11', 2)
    await turn(r, true)

    expect((await view(r)).pending).toBe(1)
    expect(await beat(r)).toMatchObject({ status: 'ok', digest: inside })
    expect((await view(r)).pending).toBe(0)
  })
})

describe('what stops a running call', () => {
  it('stops it on a transcript that moves, with no hook event at all', async () => {
    const r = await repo('example-web')
    await pin(r)
    session(r, 1)
    digest(r, TODAY, 1)
    answer({ hang: true })
    await turn(r, true)
    await advance(5_000)
    await until(() => calls().length === 1, 'the call')
    const [{ pid }] = calls()

    const [folder] = fleet.folders as { sessions: { fileMtime: number }[] }[]
    folder.sessions[0].fileMtime = Date.now()
    const since = Date.now() + 1
    await advance(5_000)

    expect(await reported(r, since)).toMatchObject({ status: 'stopped' })
    await until(() => !alive(pid), 'the call to die')
  })

  it('does not read a reply that was printed before the stop', async () => {
    const r = await repo('example-web')
    await pin(r)
    session(r, 1)
    digest(r, TODAY, 1)
    answer({ ...reply([proposal('One file per note')], 2_000_000), linger: true })
    await turn(r, true)
    await advance(5_000)
    await until(() => fs.existsSync(path.join(records, 'printed')), 'the reply to be printed')
    await settle()

    const since = Date.now() + 1
    hook(1, 'UserPromptSubmit')
    await advance(5_000)

    expect(await reported(r, since)).toMatchObject({
      status: 'stopped',
      proposed: 0,
      tokens: 500_000,
      costUsd: 0
    })
    expect(pages(r)).toEqual([])
  })
})

describe('the report is the last thing a tick does', () => {
  afterEach(() => void vi.restoreAllMocks())

  // Whoever reads the report may act at once: the runner must be about to be free.
  it('lists no digest after its report is written', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    await turn(r, true)

    /** For each listing of the digests, whether the report was already on disk. */
    const listed: boolean[] = []
    const real = fs.promises.readdir
    vi.spyOn(fs.promises, 'readdir').mockImplementation(((...args: Parameters<typeof real>) => {
      if (String(args[0]) === path.join(r.memoryDir, 'sessions')) {
        listed.push(!!state().repos[r.memoryDir]?.lastReport)
      }
      return real(...args)
    }) as typeof real)

    await advance(5_000)
    await until(() => !!state().repos[r.memoryDir]?.lastReport, 'the report')
    await settle()

    expect(listed.length).toBeGreaterThan(0)
    expect(listed).not.toContain(true)
  })
})

describe('the main process stays responsive', () => {
  it('lets the event loop turn between two proposals of a reply', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    // Refused ones included: checking one is the work, whether or not anything is written.
    const refused = [1, 2, 3, 4].map((n) =>
      proposal(`A span nobody staged ${n}`, { evidence: ['u9'] })
    )
    answer(reply(refused))
    await turn(r, true)
    let counting = true
    const count = (): void => {
      loop.turn++
      if (counting) setImmediate(count)
    }
    setImmediate(count)
    loop.checked.length = 0

    expect(await beat(r)).toMatchObject({ status: 'ok', refused: 4 })
    counting = false

    expect(loop.checked).toHaveLength(4)
    expect(new Set(loop.checked).size).toBe(4)
  })
})

describe('a saved state that cannot be read back', () => {
  const saved = (): string => path.join(env.userData, 'memory-runner', 'state.json')
  const aside = (): string[] =>
    fs.readdirSync(path.dirname(saved())).filter((f) => f.startsWith('state.json.unreadable-'))

  it.each([
    ['text that is not JSON', '{ "repos": { half'],
    ['JSON that is not a state', 'null']
  ])('keeps %s aside and calls no model until the next day', async (_, content) => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    await turn(r, true)
    fs.writeFileSync(saved(), content)

    expect((await beat(r)).skipped).toBe('state-unreadable')
    expect((await beat(r, HOUR + 5_000)).skipped).toBe('state-unreadable')
    expect(calls()).toEqual([])
    expect(aside()).toHaveLength(1)
    expect(fs.readFileSync(path.join(path.dirname(saved()), aside()[0]), 'utf8')).toBe(content)
    expect(notices.map((n) => n.title)).toEqual([
      'Memory consolidation paused for today: its saved state could not be read'
    ])

    vi.setSystemTime(new Date(2026, 10, 11, 0, 5, 0).getTime())
    expect((await beat(r)).status).toBe('ok')
    expect(calls()).toHaveLength(1)
  })

  it.skipIf(process.getuid?.() === 0)(
    'never writes over a state it was not allowed to read',
    async () => {
      const r = await repo('example-web')
      await pin(r)
      digest(r, TODAY, 1)
      await turn(r, true)
      const before = fs.readFileSync(saved(), 'utf8')
      fs.chmodSync(saved(), 0o000)

      await advance(5_000)
      await settle()
      fs.chmodSync(saved(), 0o600)

      expect(calls()).toEqual([])
      expect(fs.readFileSync(saved(), 'utf8')).toBe(before)
    }
  )
})

describe('the switch and the block hold while a tick is under way', () => {
  /** The pinned repository as the operator leaves it after turning it off, or blocking it. */
  const projects = (
    r: Repo,
    flags: Record<string, boolean>
  ): { file: string; content: string } => ({
    file: path.join(env.userData, 'projects.json'),
    content: JSON.stringify({
      version: 1,
      projects: [{ path: r.path, alias: 'example-web', ...flags }]
    })
  })
  const change = (r: Repo, flags: Record<string, boolean>): void => {
    const { file, content } = projects(r, flags)
    fs.writeFileSync(`${file}.tmp`, content)
    fs.renameSync(`${file}.tmp`, file)
  }

  it.each([
    ['turned off', { memoryConsolidation: false }, 'consolidation-off'],
    ['blocked for agents', { memoryConsolidation: true, agentDenied: true }, 'blocked']
  ])('starts no call for a repository %s while its input is built', async (_, flags, reason) => {
    const r = await repo('example-web')
    await pin(r)
    session(r, 1)
    digest(r, TODAY, 1)
    await turn(r, true)
    // The first read of the fleet is the idle gate's; the next is the stager's.
    fleet.onRead = () => {
      fleet.onRead = () => change(r, flags)
    }

    await advance(5_000)
    await settle()

    expect(calls()).toEqual([])
    expect(state().repos[r.memoryDir].lastReport).toMatchObject({ skipped: reason })
  })

  it('kills the call of a repository blocked while it runs', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    answer({ hang: true })
    await turn(r, true)
    await advance(5_000)
    await until(() => calls().length === 1, 'the call')
    const [{ pid }] = calls()

    const since = Date.now() + 1
    change(r, { memoryConsolidation: true, agentDenied: true })
    await advance(5_000)

    expect(await reported(r, since)).toMatchObject({ skipped: 'blocked' })
    await until(() => !alive(pid), 'the call to die')
    expect(state().repos[r.memoryDir].lastDigest).toBeNull()
  })

  it.each([
    ['turned off', { memoryConsolidation: false }, 'consolidation-off'],
    ['blocked for agents', { memoryConsolidation: true, agentDenied: true }, 'blocked']
  ])('writes no page for a repository %s before the reply', async (_, flags, reason) => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    answer({ ...reply([proposal('One file per note')], 2_000), write: projects(r, flags) })
    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: reason })
    expect(pages(r)).toEqual([])
    expect(state().repos[r.memoryDir].lastDigest).toBeNull()
    expect(state().spentAll.tokens).toBe(2_000)
  })

  it.skipIf(process.platform === 'win32')(
    'writes nothing when the memory became a tracked link while the model answered',
    async () => {
      const r = await repo('example-web')
      await pin(r)
      digest(r, TODAY, 1)
      execFileSync('git', ['-C', r.path, 'init', '-q', '-b', 'main'])
      const outside = write(path.join(root, 'outside', 'page.md'), 'MINE\n')
      answer(reply([proposal('One file per note')], 2_000))
      await turn(r, true)
      // The last step before the process starts: the link arrives while the call runs.
      runs.onRoute = () => {
        const link = path.join(r.memoryDir, 'pages', 'rule-x.md')
        fs.mkdirSync(path.dirname(link), { recursive: true })
        fs.symlinkSync(outside, link)
        execFileSync('git', ['-C', r.path, 'add', '-f', '.harnu/memory/pages/rule-x.md'])
      }

      await advance(5_000)
      await until(() => calls().length === 1, 'the call')
      await until(() => !!state().repos[r.memoryDir].lastReport, 'the report')

      expect(pages(r)).toEqual(['rule-x.md'])
      expect(state().repos[r.memoryDir].lastDigest).toBeNull()
      expect(state().spentAll.tokens).toBe(2_000)
    }
  )

  it('keeps a call running when the fleet cannot be read for a moment', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    answer({ hang: true })
    await turn(r, true)
    await advance(5_000)
    await until(() => calls().length === 1, 'the call')
    const [{ pid }] = calls()

    fleet.failing = true
    await advance(10_000)
    await settle()
    fleet.failing = false

    expect(alive(pid)).toBe(true)
  })
})

describe('what a tick is charged and records when it ends early', () => {
  const spentBy = (r: Repo): number =>
    (state().repos[r.memoryDir].spent as { tokens: number }).tokens

  it('kills a CLI that prints without end, long before the time limit', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    answer({ flood: true })
    await turn(r, true)

    expect(await beat(r)).toMatchObject({ status: 'error' })
    await until(() => !alive(calls()[0].pid), 'the call to die')
  })

  it('charges nothing for a call that could not be started', async () => {
    const r = await repo('example-web')
    await pin(r)
    const name = digest(r, TODAY, 1)
    // The directory the call runs in cannot be emptied.
    const locked = path.join(env.userData, 'memory-runner', 'empty', 'locked')
    write(path.join(locked, 'left-over.txt'), 'x')
    fs.chmodSync(locked, 0o500)
    await turn(r, true)
    try {
      expect(await beat(r)).toMatchObject({ status: 'error', digest: name, tokens: 0 })
    } finally {
      fs.chmodSync(locked, 0o700)
    }
    expect(spentBy(r)).toBe(0)
    expect(calls()).toEqual([])
  })

  it('does not report a quit as someone starting to work', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    answer({ hang: true })
    await turn(r, true)
    await advance(5_000)
    await until(() => calls().length === 1, 'the call')
    const [{ pid }] = calls()

    await closeMemoryRunner()

    await until(() => !alive(pid), 'the call to die')
    expect(state().repos[r.memoryDir].lastReport).toBeNull()
    expect(spentBy(r)).toBe(500_000)
    expect(state().repos[r.memoryDir].failures).toBeNull()
  })

  it('does not give a fresh budget when the clock goes back a day', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    digest(r, TODAY, 2)
    answer(reply([], 3_600_000))
    await turn(r, true)
    expect((await beat(r)).status).toBe('ok')

    vi.setSystemTime(new Date(2026, 10, 9, 10, 0, 0).getTime())
    await advance(5_000)
    await settle()

    // Not `beat`: a report of before the clock went back is dated after it.
    vi.setSystemTime(Date.now() + HOUR)
    await advance(5_000)
    await settle()

    expect(state().repos[r.memoryDir].lastReport).toMatchObject({ skipped: 'daily-budget' })
    expect(calls()).toHaveLength(1)
  })
})

describe('which session and which repository a tick is about', () => {
  it('takes the signals of the session Harnu stamped, not of one the digest quotes', async () => {
    const r = await repo('example-web')
    await pin(r)
    const file = path.join(r.memoryDir, 'sessions', digest(r, TODAY, 1))
    fs.writeFileSync(
      file,
      fs
        .readFileSync(file, 'utf8')
        .replace(
          '## Evidence',
          `> the last message\n> provenance: author=harnu · at=${TODAY} · session=${sessionId(7)}\n\n## Evidence`
        )
    )
    card(r, 'card-again', sessionId(1), 2)
    await turn(r, true)
    await beat(r)

    expect(calls()[0].stdin).toContain('repeatDispatch=true')
  })

  it('shows a linked worktree outside .claude its repository switch', async () => {
    const r = await repo('example-web')
    const git = (...args: string[]): void =>
      void execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=a', ...args], {
        cwd: r.path,
        stdio: 'ignore'
      })
    git('init', '-q')
    git('commit', '-q', '--allow-empty', '-m', 'start')
    const sibling = { path: path.join(root, 'example-web-wt'), memoryDir: '' }
    git('worktree', 'add', '-q', sibling.path)
    await pin(r, sibling)

    await turn(r, true)

    expect((await view(sibling)).enabled).toBe(true)
  })
})

describe('a session Anthropic did not answer directly', () => {
  const transcriptOfSession = (n: number): string =>
    path.join(root, 'transcripts', `${sessionId(n)}.jsonl`)
  const answered = (n: number, model: string, text: string, id = 'msg_01AbCdEf'): void =>
    fs.appendFileSync(
      transcriptOfSession(n),
      JSON.stringify({
        type: 'assistant',
        uuid: `a-${n}-${model}`,
        message: { id, role: 'assistant', model, content: [{ type: 'text', text }] }
      }) + '\n'
    )

  it.each(['bdrk', 'vrtx'])(
    'is never sent when msg_%s_ answered under a plain name',
    async (at) => {
      const r = await repo('example-web')
      await pin(r)
      session(r, 1)
      const id = `msg_${at}_01Fake000000000000000000`
      answered(1, 'claude-sonnet-4-5-20250929', 'pong', id)
      digest(r, TODAY, 1)
      await turn(r, true)

      expect(await beat(r)).toMatchObject({ skipped: 'nothing-new', otherModel: 1 })
      expect(runs.spawned).toBe(0)
    }
  )

  it('is never sent: it is done with, nothing is charged, and the next one goes', async () => {
    const r = await repo('example-web')
    await pin(r)
    session(r, 1)
    session(r, 2)
    answered(1, 'qwen3-coder:30b', 'Kept on this machine.')
    answered(1, 'claude-opus-5-6', 'Switched half way.')
    answered(2, 'claude-opus-5-6', 'One file per note.')
    digest(r, TODAY, 1)
    const second = digest(r, TODAY, 2)
    await turn(r, true)

    expect(await beat(r)).toMatchObject({ status: 'ok', digest: second, otherModel: 1 })
    expect(runs.spawned).toBe(1)
    expect(calls()[0].stdin).not.toContain('Kept on this machine.')
    expect(calls()[0].stdin).not.toContain(sessionId(1))
    expect((await view(r)).pending).toBe(0)
  })

  it('does not hold the repository when it is the only one', async () => {
    const r = await repo('example-web')
    await pin(r)
    session(r, 1)
    answered(1, 'glm-4.6', 'Kept on this machine.')
    digest(r, TODAY, 1)
    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'nothing-new', otherModel: 1 })
    expect(runs.spawned).toBe(0)
    expect(state().spentAll.tokens).toBe(0)
    expect((await view(r)).pending).toBe(0)
  })

  it('is seen in a worktree that has since been removed from beside the checkout', async () => {
    const r = await repo('example-web')
    await pin(r)
    session(r, 1, HOUR, path.join(root, 'example-web-gone'))
    answered(1, 'glm-4.6', 'Kept on this machine.')
    digest(r, TODAY, 1)
    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'nothing-new', otherModel: 1 })
    expect(runs.spawned).toBe(0)
  })
})

describe('a folder with session digests off sends nothing', () => {
  const NEXT_DAY = '2026-11-11'
  const switchFile = (): string => path.join(env.userData, 'session-digests.json')
  const worktree = (r: Repo, name: string): string => {
    const at = path.join(r.path, '.claude', 'worktrees', name)
    fs.mkdirSync(at, { recursive: true })
    return at
  }
  /** Which of the sessions a call was about. */
  const sent = (): number[] =>
    calls().map((c) => Number([1, 2, 3].find((n) => c.stdin.includes(sessionId(n)))))
  const untouched = (): void => {
    expect(calls()).toEqual([])
    expect(runs.spawned).toBe(0)
    expect(state().spentAll.tokens).toBe(0)
    expect(Object.values(state().repos)[0]).toMatchObject({ lastDigest: null, failures: null })
  }

  async function ready(name = 'example-web'): Promise<Repo> {
    const r = await repo(name)
    await pin(r)
    return r
  }

  it('keeps back a session of a repository that is off, and says so', async () => {
    const r = await ready()
    digest(r, TODAY, 1)
    session(r, 1)
    await setSessionDigests(r.path, false)

    await turn(r, true)

    const report = await beat(r)
    expect(report).toMatchObject({ skipped: 'digests-off' })
    // The folder of the switch itself: the line needs no name.
    expect(report).not.toHaveProperty('folder')
    untouched()
    expect((await view(r)).pending).toBe(1)
  })

  it('holds back one worktree of two, goes on with the other, and takes it when turned on', async () => {
    const r = await ready()
    const off = worktree(r, 'off')
    digest(r, TODAY, 1)
    session(r, 1, HOUR, off)
    digest(r, TODAY, 2)
    session(r, 2, HOUR, worktree(r, 'on'))
    digest(r, NEXT_DAY, 3)
    session(r, 3)
    await setSessionDigests(off, false)

    await turn(r, true)
    await beat(r)
    await beat(r, HOUR)
    expect(await beat(r, HOUR)).toMatchObject({ skipped: 'digests-off', folder: 'off' })
    expect(sent()).toEqual([2, 3])
    expect((await view(r)).pending).toBe(1)

    // The watermark is past it by now: it is still taken, and nothing is sent twice.
    await setSessionDigests(off, true)
    await beat(r, HOUR)
    expect(await beat(r, HOUR)).toMatchObject({ skipped: 'nothing-new' })
    expect(sent()).toEqual([2, 3, 1])
  })

  it('takes a held session of the same date without sending the others again', async () => {
    const r = await ready()
    const off = worktree(r, 'off')
    digest(r, TODAY, 1)
    session(r, 1, HOUR, off)
    digest(r, TODAY, 2)
    session(r, 2)
    await setSessionDigests(off, false)

    await turn(r, true)
    await beat(r)
    await setSessionDigests(off, true)
    await beat(r, HOUR)
    expect(await beat(r, HOUR)).toMatchObject({ skipped: 'nothing-new' })

    expect(sent()).toEqual([2, 1])
  })

  // Capture gaps S-6: with the default off, only a folder turned on sends anything.
  it('holds back a folder not turned on while the default is off', async () => {
    const r = await ready()
    digest(r, TODAY, 1)
    session(r, 1, HOUR, worktree(r, 'on'))
    digest(r, TODAY, 2)
    session(r, 2)
    await setCaptureByDefault(false, START - 2 * DAY)
    await setSessionDigests(path.join(r.path, '.claude', 'worktrees', 'on'), true, START - DAY)

    await turn(r, true)
    await beat(r)
    expect(await beat(r, HOUR)).toMatchObject({ skipped: 'digests-off' })
    expect(sent()).toEqual([1])
    expect((await view(r)).pending).toBe(1)
  })

  // A folder git cannot place is not known to be on, so nothing of it is sent.
  it('sends nothing of a repository git cannot read while the default is off', async () => {
    const r = await ready()
    digest(r, TODAY, 1)
    session(r, 1)
    await setCaptureByDefault(false, START - 2 * DAY)
    await setSessionDigests(path.join(root, 'portal'), true, START - DAY)
    write(path.join(r.path, '.git'), 'gitdir: nowhere\n')
    clearGitProbeCache()

    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'digests-off' })
    untouched()
    expect((await view(r)).pending).toBe(1)
  })

  it('asks again right before the call', async () => {
    const r = await ready()
    digest(r, TODAY, 1)
    session(r, 1)
    // Runs once the tick is planned and the call's routing is read.
    runs.onRoute = () => {
      write(switchFile(), JSON.stringify({ version: 1, folders: { [r.path]: { enabled: false } } }))
    }

    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'digests-off' })
    untouched()
  })

  it('sends nothing while the switch file cannot be read, and names the file', async () => {
    const r = await ready()
    digest(r, TODAY, 1)
    session(r, 1)
    write(switchFile(), '{ broken')

    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'digests-unreadable', folder: switchFile() })
    untouched()

    fs.rmSync(switchFile())
    await beat(r, HOUR)
    expect(sent()).toEqual([1])
  })

  it('asks nothing of the runner when the file cannot be read right before the call', async () => {
    const r = await ready()
    digest(r, TODAY, 1)
    session(r, 1)
    runs.onRoute = () => {
      write(switchFile(), '{ broken')
    }

    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'digests-unreadable' })
    untouched()
  })

  it('keeps the value of a worktree that was removed', async () => {
    const r = await ready()
    const gone = worktree(r, 'gone')
    await setSessionDigests(gone, false)
    fs.rmSync(gone, { recursive: true })
    digest(r, TODAY, 1)
    session(r, 1, HOUR, gone)

    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'digests-off' })
    untouched()
  })

  it('asks the repository about a session no folder lists', async () => {
    const r = await ready()
    digest(r, TODAY, 1)
    await setSessionDigests(r.path, false)

    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'digests-off' })
    untouched()
  })

  /** A session whose last message, holding words no digest has, was said at `at`. */
  function spoke(r: Repo, n: number, at: number, where = r.path): void {
    session(r, n, HOUR, where)
    write(
      path.join(root, 'transcripts', `${sessionId(n)}.jsonl`),
      JSON.stringify({
        type: 'user',
        uuid: `u-${n}`,
        timestamp: new Date(at).toISOString(),
        message: { role: 'user', content: 'The launch word is heron.' }
      }) + '\n'
    )
  }
  const DAY = 24 * HOUR
  const heldNames = (): unknown => Object.values(state().repos)[0].held ?? []
  /** Lets `ms` pass where no new report is expected. */
  const pass = async (ms: number): Promise<void> => {
    await advance(ms)
    await settle()
  }

  it('names no folder for a worktree that is off because its repository is', async () => {
    const r = await ready()
    digest(r, TODAY, 1)
    session(r, 1, HOUR, worktree(r, 'follows'))
    await setSessionDigests(r.path, false)

    await turn(r, true)
    const report = await beat(r)

    expect(report).toMatchObject({ skipped: 'digests-off' })
    expect(report).not.toHaveProperty('folder')
  })

  it('names the first of two worktrees that are off', async () => {
    const r = await ready()
    for (const [n, name] of [
      [1, 'alpha'],
      [2, 'beta']
    ] as const) {
      const off = worktree(r, name)
      digest(r, TODAY, n)
      session(r, n, HOUR, off)
      await setSessionDigests(off, false)
    }

    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'digests-off', folder: 'alpha' })
  })

  it('names the worktree switched off right before the call', async () => {
    const r = await ready()
    const off = worktree(r, 'late')
    digest(r, TODAY, 1)
    session(r, 1, HOUR, off)
    runs.onRoute = () => {
      write(switchFile(), JSON.stringify({ version: 1, folders: { [off]: { enabled: false } } }))
    }

    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'digests-off', folder: 'late' })
    untouched()
  })

  it('takes the held ones at the usual pace once digests are back on', async () => {
    const r = await ready()
    const off = worktree(r, 'off')
    digest(r, TODAY, 1)
    session(r, 1, HOUR, off)
    digest(r, TODAY, 2)
    session(r, 2, HOUR, off)
    await setSessionDigests(off, false)
    await turn(r, true)
    await beat(r)

    await setSessionDigests(off, true)
    await beat(r, HOUR)
    await pass(2 * MINUTE)

    expect(sent()).toEqual([1, 2])
  })

  it('does not look again soon for one it has just found kept back', async () => {
    const r = await ready()
    const off = worktree(r, 'off')
    digest(r, TODAY, 1)
    session(r, 1, HOUR, off)
    digest(r, TODAY, 2)
    session(r, 2)
    await setSessionDigests(off, false)
    await turn(r, true)
    const first = await beat(r)

    await pass(2 * MINUTE)

    expect((await view(r)).lastReport).toEqual(first)
    expect(sent()).toEqual([2])
  })

  it('sends the digest alone of a session not talked in since digests were turned on', async () => {
    const r = await ready()
    digest(r, TODAY, 1)
    spoke(r, 1, START - 2 * HOUR)
    await setSessionDigests(r.path, false, START - DAY)
    await setSessionDigests(r.path, true, START - HOUR)

    await turn(r, true)
    await beat(r)

    expect(calls()[0].stdin).toContain('the notes store writes one file per note')
    expect(calls()[0].stdin).not.toContain('heron')
  })

  it('stages a session talked in after digests were turned on as any other', async () => {
    const r = await ready()
    digest(r, TODAY, 1)
    spoke(r, 1, START - 2 * HOUR)
    await setSessionDigests(r.path, false, START - 2 * DAY)
    await setSessionDigests(r.path, true, START - DAY)

    await turn(r, true)
    await beat(r)

    expect(calls()[0].stdin).toContain('heron')
  })

  it('goes by the moment the folder of the session was turned on, not the repository', async () => {
    const r = await ready()
    const back = worktree(r, 'back')
    digest(r, TODAY, 1)
    spoke(r, 1, START - 2 * HOUR, back)
    await setSessionDigests(back, false, START - DAY)
    await setSessionDigests(back, true, START - HOUR)

    await turn(r, true)
    await beat(r)

    expect(calls()[0].stdin).not.toContain('heron')
  })

  it('sends the digest alone where only the second of two folders went off and on again', async () => {
    const r = await ready()
    const second = worktree(r, 'second')
    digest(r, TODAY, 1)
    spoke(r, 1, START - 2 * HOUR)
    fleet.folders.push({ ...(fleet.folders[0] as object), path: second, alias: 'second' })
    await setSessionDigests(second, false, START - DAY)
    await setSessionDigests(second, true, START - HOUR)

    await turn(r, true)
    await beat(r)

    expect(calls()[0].stdin).toContain('the notes store writes one file per note')
    expect(calls()[0].stdin).not.toContain('heron')
  })

  it('sends no words of a session when digests go off and on between staging and the call', async () => {
    const r = await ready()
    digest(r, TODAY, 1)
    spoke(r, 1, START - 2 * HOUR)
    let switched = false
    runs.onRoute = () => {
      switched = true
      const since = new Date(Date.now()).toISOString()
      write(
        switchFile(),
        JSON.stringify({ version: 1, folders: { [r.path]: { enabled: true, since } } })
      )
    }

    await turn(r, true)
    await pass(5_000)
    await until(() => switched, 'the call to be planned')
    await settle()
    untouched()

    await pass(2 * MINUTE)
    await until(() => calls().length === 1, 'the digest to be sent alone')
    expect(calls()[0].stdin).not.toContain('heron')
  })

  it('lets a held digest go once it is older than 30 days, and never sends it', async () => {
    const r = await ready()
    digest(r, TODAY, 1)
    session(r, 1)
    await setSessionDigests(r.path, false)
    await turn(r, true)
    await beat(r)

    await beat(r, 29 * DAY)
    expect(heldNames()).toHaveLength(1)

    expect(await beat(r, 2 * DAY)).toMatchObject({ skipped: 'nothing-new' })
    expect(heldNames()).toEqual([])
    await setSessionDigests(r.path, true)
    await beat(r, HOUR)
    expect(calls()).toEqual([])
    expect((await view(r)).pending).toBe(0)
  })

  it('does not count one as waiting once it is older than 30 days, behind one that still is', async () => {
    const r = await ready()
    const off = worktree(r, 'off')
    digest(r, TODAY, 1)
    session(r, 1)
    digest(r, NEXT_DAY, 2)
    session(r, 2, HOUR, off)
    const provider = path.join(r.path, '.claude', 'settings.json')
    await setSessionDigests(off, false)
    await turn(r, true)
    // The free one goes first; the next look finds the second one kept back.
    await beat(r)
    await beat(r, 2 * MINUTE)
    digest(r, TODAY, 3)
    session(r, 3)
    write(provider, JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' } }))

    await beat(r, 33 * DAY)

    expect((await view(r)).pending).toBe(1)
  })

  it('lets one go while the repository is held back for another provider too', async () => {
    const r = await ready()
    digest(r, TODAY, 1)
    session(r, 1)
    await setSessionDigests(r.path, false)
    await turn(r, true)
    await beat(r)

    write(
      path.join(r.path, '.claude', 'settings.json'),
      JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' } })
    )
    expect(await beat(r, 31 * DAY)).toMatchObject({ skipped: 'other-provider' })

    expect(heldNames()).toEqual([])
  })

  it('holds a session listed in two folders when the second one is off', async () => {
    const r = await ready()
    digest(r, TODAY, 1)
    session(r, 1)
    session(r, 1, HOUR, worktree(r, 'second'))
    await setSessionDigests(path.join(r.path, '.claude', 'worktrees', 'second'), false)

    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'digests-off' })
    untouched()
  })
})

describe('the consolidation switch', () => {
  it('is refused for a folder outside the known roots', async () => {
    const res = await invoke<{ ok: boolean; code?: string }>('memory:consolidation:set', {
      folder: path.join(root, 'elsewhere'),
      on: true
    })

    expect(res).toMatchObject({ ok: false, code: 'outside-roots' })
  })
})

describe('a log that cannot be read says it is the log', () => {
  const provider = (): void => {
    write(
      path.join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json'),
      JSON.stringify({ apiKeyHelper: '/bin/true' })
    )
  }

  it.each<[string, () => void]>([
    ['on its own', () => undefined],
    ['with another provider configured', provider],
    [
      'with settings that do not parse',
      () => void write(path.join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json'), '{ not json')
    ]
  ])('and names the file, not a check that failed, %s', async (_, configure) => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    write(path.join(r.memoryDir, 'proposals'), 'not a folder')
    configure()
    await turn(r, true)

    expect(await beat(r)).toMatchObject({ skipped: 'log-unreadable' })
    expect(runs.spawned).toBe(0)
    expect(notices).toEqual([expect.objectContaining({ description: 'proposals' })])
  })

  it.each(['memory:consolidation:view', 'memory:proposals:list'])(
    'answers %s where it breaks between the check and the read',
    async (channel) => {
      const r = await repo('example-web')
      await pin(r)
      await turn(r, true)
      const log = path.join(r.memoryDir, 'proposals')
      fs.mkdirSync(log, { recursive: true })
      // The folder lists once, for the check, and not after.
      const readdir = fs.promises.readdir.bind(fs.promises)
      let listed = 0
      const spy = vi.spyOn(fs.promises, 'readdir').mockImplementation((async (
        dir: string,
        options?: never
      ) => {
        if (String(dir) === log && ++listed > 1) {
          throw Object.assign(new Error('gone'), { code: 'ENOTDIR' })
        }
        return readdir(dir, options)
      }) as typeof fs.promises.readdir)

      const res = await invoke<{ ok: true; data: { unreadable?: string | null } }>(channel, {
        folder: r.path
      }).finally(() => spy.mockRestore())

      expect(res.data.unreadable).toBe('proposals')
    }
  )

  it('pauses when it breaks while the model is answering, and keeps the digest', async () => {
    const r = await repo('example-web')
    await pin(r)
    digest(r, TODAY, 1)
    await turn(r, true)
    const log = path.join(r.memoryDir, 'proposals')
    answer({ ...reply([proposal('One file per note')]), write: { file: log, content: 'x' } })

    expect(await beat(r)).toMatchObject({ skipped: 'log-unreadable' })

    expect(state().repos[r.memoryDir]).toMatchObject({ lastDigest: null, failures: null })
    expect(state().spentAll.tokens).toBe(1000)
    expect(pages(r)).toEqual([])
    expect(notices).toEqual([expect.objectContaining({ description: 'proposals' })])
  })
})

describe('a session left out and the proposal log', () => {
  it('writes no line for it, only for the one that was sent', async () => {
    const r = await repo('example-web')
    await pin(r)
    session(r, 1)
    session(r, 2)
    fs.appendFileSync(
      path.join(root, 'transcripts', `${sessionId(1)}.jsonl`),
      JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          model: 'glm-4.6',
          content: [{ type: 'text', text: 'Local.' }]
        }
      }) + '\n'
    )
    const left = digest(r, TODAY, 1)
    const sent = digest(r, TODAY, 2)
    await turn(r, true)
    answer(reply([proposal('One file per note')]))

    expect(await beat(r)).toMatchObject({ digest: sent, otherModel: 1 })

    const dir = path.join(r.memoryDir, 'proposals')
    const lines = fs
      .readdirSync(dir)
      .flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean))
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.join()).not.toContain(left.slice(0, -3))
    expect(lines.every((l) => l.includes(sent.slice(0, -3)))).toBe(true)
  })
})

// ---- brief pages (memory chapter 6, capture gaps S-2) -------------------------

describe('a short session is never consolidated', () => {
  /** One entry as the digest engine writes it; `mark` is `brief`, `local only` or none. */
  const entry = (n: number, mark: string): string =>
    `# A short question\n\n_Session \`${String(n).repeat(8)}\` · branch \`main\`${mark && ` · ${mark}`} · ended · auto-digest · evidence: no-commits_\n\n## Evidence\n\n**Commits (0)**\n\n> provenance: author=harnu · at=${TODAY} · branch=main · session=${sessionId(n)}\n\n`
  const marked = (r: Repo, n: number, mark: string): string => {
    const name = `${TODAY}-${String(n).repeat(8)}.md`
    write(path.join(r.memoryDir, 'sessions', name), entry(n, mark))
    return name
  }
  /** A session whose transcript holds words no other one does. */
  const talked = (r: Repo, n: number, words: string): void => {
    session(r, n)
    const line = { type: 'user', uuid: `u-${n}`, message: { role: 'user', content: words } }
    fs.writeFileSync(
      path.join(root, 'transcripts', `${sessionId(n)}.jsonl`),
      `${JSON.stringify(line)}\n`
    )
  }

  it('a brief page moves and sends nothing: not it, its name or its transcript, until it grows full', async () => {
    const r = await repo('example-web')
    await pin(r)
    talked(r, 1, 'Quokkas are the short question.')
    talked(r, 2, 'Keep one file per note.')
    talked(r, 3, 'Wombats are kept local.')
    const short = marked(r, 1, 'brief')
    const local = marked(r, 3, 'local only')
    await turn(r, true)
    const full = digest(r, TODAY, 2)

    expect(await beat(r)).toMatchObject({ status: 'ok', digest: full })
    expect(await view(r)).toMatchObject({ pending: 0 })
    await beat(r, HOUR + 5_000)
    expect(calls()).toHaveLength(1)
    for (const name of [short, local]) expect(calls()[0]!.stdin).not.toContain(name.slice(0, -3))
    expect(calls()[0]!.stdin).not.toMatch(/Quokkas|Wombats|A short question/)

    // The same day it grew: the watermark had not passed it.
    fs.appendFileSync(path.join(r.memoryDir, 'sessions', short), entry(1, ''))
    expect(await beat(r, HOUR + 5_000)).toMatchObject({ status: 'ok', digest: short })
    expect(calls()[1]!.stdin).toContain('Quokkas')
  })

  it('keeps a whole page back when one of its entries is local only', async () => {
    const r = await repo('example-web')
    await pin(r)
    talked(r, 2, 'Keep one file per note.')
    talked(r, 3, 'Wombats are kept local.')
    const local = marked(r, 3, 'local only')
    fs.appendFileSync(path.join(r.memoryDir, 'sessions', local), entry(3, ''))
    await turn(r, true)
    const full = digest(r, TODAY, 2)

    expect(await beat(r)).toMatchObject({ status: 'ok', digest: full })
    await beat(r, HOUR + 5_000)
    expect(calls()).toHaveLength(1)
    expect(calls()[0]!.stdin).not.toContain(local.slice(0, -3))
    expect(calls()[0]!.stdin).not.toContain('Wombats')
  })
})
