/**
 * BUG-13: a folder stays listed while a Harnu process runs in it or under it.
 *
 * Every case drives a REAL removal door on a folder that is really gone from disk, with a real
 * `createPty` behind it (only electron, node-pty and the client adapter are stubbed). "Listed"
 * means: still pinned in `projects.json`, and no `folders:removed` sent to the window.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { execFileSync } from 'node:child_process'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'

// The first `createPty` of a run loads the spawn path cold, which alone takes seconds.
vi.setConfig({ testTimeout: 20_000 })

interface FakeProc {
  emitExit: (code: number) => void
}

const h = vi.hoisted(() => ({
  userDataDir: '',
  procs: [] as unknown[],
  /** Set to hold the next agent-client launch: it resolves only when the test says so. */
  agentGate: null as Promise<void> | null,
  /** The same for a Claude launch, held while it looks for the CLI. */
  claudeGate: null as Promise<void> | null,
  agentFails: false
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => process.cwd()
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

// A Claude launch runs the real `createPty`, which looks for the `claude` CLI: pin the resolver so
// the test does not depend on it being installed (CI has none).
vi.mock('../src/main/claude-cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudePath: async (): Promise<string> => {
    if (h.claudeGate) await h.claudeGate
    return '/usr/bin/claude'
  }
}))

vi.mock('node-pty', () => ({
  spawn: (): unknown => {
    const exitCbs: Array<(e: { exitCode: number }) => void> = []
    const proc = {
      pid: 4244,
      onData: (): void => {},
      onExit: (cb: (e: { exitCode: number }) => void): void => {
        exitCbs.push(cb)
      },
      write: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
      pause: (): void => {},
      resume: (): void => {},
      emitExit: (code: number): void => exitCbs.forEach((cb) => cb({ exitCode: code }))
    }
    h.procs.push(proc)
    return proc
  }
}))

// The client adapter is the slow part of a Copilot or Antigravity launch: the window in which a
// session is "starting" and has no process yet.
vi.mock('../src/main/agent-launch', () => ({
  assertClientRunsHere: () => {},
  resolveAgentLaunch: async (): Promise<unknown> => {
    if (h.agentGate) await h.agentGate
    if (h.agentFails) throw new Error('the client did not start')
    return {
      spec: { command: '/bin/sh', args: [], env: {} },
      nativeId: null,
      messageTool: false
    }
  }
}))

let pty: typeof import('../src/main/pty')
let up: typeof import('../src/main/user-projects')
let ghosts: typeof import('../src/main/gc/worktree-ghosts')
let base: string

const send = vi.fn()
const win = (): never => ({ isDestroyed: () => false, webContents: { send } }) as never
const deps = {
  getWindow: win,
  flushNow: vi.fn(),
  runPolicy: vi.fn(() => [] as string[])
}

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-bug13-boot-'))
  pty = await import('../src/main/pty')
  up = await import('../src/main/user-projects')
  ghosts = await import('../src/main/gc/worktree-ghosts')
  pty.registerPtyHandlers(() => null)
})

beforeEach(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-bug13-ud-'))
  base = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-bug13-'))
  h.agentGate = null
  h.claudeGate = null
  h.agentFails = false
  send.mockClear()
})

afterEach(async () => {
  for (const proc of h.procs.splice(0)) (proc as FakeProc).emitExit(0)
  await fs.rm(h.userDataDir, { recursive: true, force: true })
  await fs.rm(base, { recursive: true, force: true })
})

/** A pinned folder that exists on disk. */
async function pinned(name: string): Promise<string> {
  const dir = path.join(base, name)
  await fs.mkdir(dir, { recursive: true })
  await up.addUserProject({ path: dir, alias: name, addedAt: '2026-01-01', worktrees: [] })
  return dir
}

const gone = (dir: string): Promise<void> => fs.rm(dir, { recursive: true, force: true })

const isListed = async (dir: string): Promise<boolean> =>
  (await up.readUserProjects()).projects.some((p) => p.path === dir) &&
  !send.mock.calls.some((c) => c[0] === 'folders:removed' && c[1].path === dir)

type Opts = Parameters<typeof import('../src/main/pty').createPty>[0]

/** One of each thing that can run in a folder: the three clients and the two kinds of terminal. */
const RUNNERS: Array<[string, string, (cwd: string) => Opts]> = [
  [
    'Claude',
    'sess-claude',
    (cwd) => ({ kind: 'claude-new', sessionKey: 'sess-claude', cwd, cols: 80, rows: 24 })
  ],
  [
    'Copilot',
    'copilot:abc',
    (cwd) => ({
      agent: { provider: 'copilot' },
      sessionKey: 'copilot:abc',
      cwd,
      cols: 80,
      rows: 24
    })
  ],
  [
    'Antigravity',
    'antigravity:def',
    (cwd) => ({
      agent: { provider: 'antigravity' },
      sessionKey: 'antigravity:def',
      cwd,
      cols: 80,
      rows: 24
    })
  ],
  [
    'a folder terminal',
    'shellterm-1',
    (cwd) => ({ kind: 'shell', sessionKey: 'shellterm-1', cwd, cols: 80, rows: 24 })
  ],
  [
    'a pane terminal',
    'term-1',
    (cwd) => ({
      kind: 'shell',
      cwd,
      cols: 80,
      rows: 24,
      terminal: { terminalId: 'term-1', folder: cwd, origin: 'operator', ownerSessionId: null }
    })
  ]
]

const STATES: Array<[string, boolean]> = [
  ['a running session', false],
  ['a starting session', true]
]

/** An Antigravity launch in `dir`, held short of its process when `starting`. Returns its end. */
async function occupy(dir: string, starting: boolean): Promise<() => Promise<void>> {
  let release = (): void => {}
  if (starting) h.agentGate = new Promise<void>((r) => (release = r))
  const launch = pty.createPty(RUNNERS[2][2](dir), deps)
  if (!starting) await launch
  return async () => {
    release()
    await launch
  }
}

describe('the shared door (remove_folder and every cleanup behind it)', () => {
  it.each(RUNNERS)('keeps a folder where %s runs', async (_name, id, opts) => {
    const dir = await pinned('repo')
    await pty.createPty(opts(dir), deps)
    await gone(dir)

    const result = await up.removeGhostFolder(win, dir)

    expect(result).toMatchObject({ ok: false, error: 'SESSIONS_RUNNING' })
    expect(JSON.stringify(result)).toContain(id)
    expect(await isListed(dir)).toBe(true)
  })

  it.each(RUNNERS.filter(([n]) => n === 'Copilot' || n === 'Antigravity'))(
    'keeps a folder where %s is still starting',
    async (_name, id, opts) => {
      const dir = await pinned('repo')
      let release!: () => void
      h.agentGate = new Promise<void>((r) => (release = r))
      const launch = pty.createPty(opts(dir), deps)
      await gone(dir)

      const result = await up.removeGhostFolder(win, dir)
      release()
      await launch

      expect(result).toMatchObject({ ok: false, error: 'SESSIONS_RUNNING' })
      expect(JSON.stringify(result)).toContain(id)
    }
  )

  it('keeps a folder where a Claude session or a terminal is still starting', async () => {
    const dir = await pinned('repo')
    // No await between the call and the door: the launch has spawned nothing yet.
    const launches = [
      pty.createPty(RUNNERS[0][2](dir), deps),
      pty.createPty(RUNNERS[4][2](dir), deps)
    ]
    const spawned = h.procs.length
    await gone(dir)
    const result = await up.removeGhostFolder(win, dir)
    expect(spawned).toBe(0)
    expect(result).toMatchObject({ ok: false, error: 'SESSIONS_RUNNING' })
    await Promise.all(launches)
  })

  it('keeps both folders where two launches with no name of their own are still starting', async () => {
    const dirs = [await pinned('one'), await pinned('two')]
    let release!: () => void
    h.claudeGate = new Promise<void>((r) => (release = r))
    // A Claude pane beside a session names neither a row nor a terminal.
    const launches = dirs.map((cwd) =>
      pty.createPty({ kind: 'claude-new', cwd, cols: 80, rows: 24 }, deps)
    )
    await Promise.all(dirs.map(gone))
    const results = await Promise.all(dirs.map((dir) => up.removeGhostFolder(win, dir)))
    const spawned = h.procs.length
    release()
    await Promise.all(launches)

    expect(spawned).toBe(0)
    expect(results.map((r) => r.ok)).toEqual([false, false])
  })

  it('keeps a folder for a process that runs under it', async () => {
    const dir = await pinned('repo')
    const sub = path.join(dir, 'api')
    await fs.mkdir(sub)
    await pty.createPty(RUNNERS[0][2](sub), deps)
    await gone(dir)

    expect(await up.removeGhostFolder(win, dir)).toMatchObject({ error: 'SESSIONS_RUNNING' })
    expect(await isListed(dir)).toBe(true)
  })

  it('sees a folder reached through a link', async () => {
    const dir = await pinned('repo')
    const link = path.join(base, 'link')
    await fs.symlink(base, link)
    await pty.createPty(RUNNERS[0][2](path.join(link, 'repo')), deps)
    await gone(dir)

    expect(await up.removeGhostFolder(win, dir)).toMatchObject({ error: 'SESSIONS_RUNNING' })
  })

  it('a sibling with a longer name does not hold the folder', async () => {
    const dir = await pinned('repo')
    const sibling = await pinned('repo-two')
    await pty.createPty(RUNNERS[0][2](sibling), deps)
    await gone(dir)

    expect(await up.removeGhostFolder(win, dir)).toMatchObject({ ok: true })
  })

  it('removes a folder once nothing runs in it', async () => {
    const dir = await pinned('repo')
    await pty.createPty(RUNNERS[0][2](dir), deps)
    await gone(dir)
    ;(h.procs.splice(0)[0] as FakeProc).emitExit(0)

    expect(await up.removeGhostFolder(win, dir)).toMatchObject({ ok: true })
    expect(send).toHaveBeenCalledWith('folders:removed', { path: dir })
  })
})

describe('remove_folder (the MCP verb)', () => {
  it('is refused with a code that names the sessions, and changes nothing', async () => {
    const { WIRED_TOOLS } = await import('../src/main/mcp/tool-handlers')
    const { registerWorktreeHandlers } = await import('../src/main/worktree-ipc')
    registerWorktreeHandlers(win)
    const handler = WIRED_TOOLS.find((t) => t.op === 'remove_folder')!.handler
    const dir = await pinned('repo')
    await pty.createPty(RUNNERS[0][2](dir), deps)
    await pty.createPty(RUNNERS[4][2](dir), deps)
    await gone(dir)
    const before = await fs.readFile(up.userProjectsPath(), 'utf8')

    const res = await handler({ folder: dir }, { folder: dir } as never)

    expect(res.isError).toBe(true)
    const text = (res.content[0] as { text: string }).text
    expect(text).toMatch(/^SESSIONS_RUNNING: /)
    expect(text).toContain('sess-claude')
    expect(text).toContain('term-1')
    expect(await fs.readFile(up.userProjectsPath(), 'utf8')).toBe(before)
    expect(await isListed(dir)).toBe(true)
  })
})

describe('the sidebar Remove worktree action', () => {
  const git = (cwd: string, ...args: string[]): void => {
    execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' })
  }

  async function worktree(): Promise<string> {
    const repo = path.join(base, 'main')
    await fs.mkdir(repo)
    git(repo, 'init', '-q')
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'i', '--allow-empty')
    const wt = path.join(base, 'wt')
    git(repo, 'worktree', 'add', '-q', '-b', 'feat', wt)
    await up.addUserProject({ path: wt, alias: 'wt', addedAt: '2026-01-01', worktrees: [] })
    return wt
  }

  it.each(STATES)('keeps the row with %s', async (_name, starting) => {
    const { removeWorktree, registerWorktreeHandlers } = await import('../src/main/worktree-ipc')
    registerWorktreeHandlers(win)
    const wt = await worktree()
    const done = await occupy(wt, starting)

    // Force: there is no upstream to have pushed to.
    await removeWorktree(wt, wt, true, false)
    await done()

    await expect(fs.access(wt)).rejects.toThrow()
    expect(await isListed(wt)).toBe(true)
  })
})

describe('the cleanup doors', () => {
  it.each(STATES)('the engine sidebar-detach step keeps a folder with %s', async (_n, starting) => {
    const { buildDeps } = await import('../src/main/reaper/reaper-ipc')
    const dir = await pinned('repo')
    const done = await occupy(dir, starting)
    await gone(dir)

    await buildDeps(win).detachSidebar(dir)
    await done()

    expect(await isListed(dir)).toBe(true)
  })

  it.each(STATES)(
    'the reconcile after trashing transcripts keeps a folder with %s, and drops the idle one under it',
    async (_n, starting) => {
      const dir = await pinned('repo')
      const idle = await pinned('repo/idle')
      const busy = await pinned('repo/busy')
      const done = await occupy(busy, starting)
      await gone(dir)

      await up.removeGhostFoldersUnder(win, dir)
      await done()

      expect(await isListed(dir)).toBe(true)
      expect(await isListed(busy)).toBe(true)
      expect(await isListed(idle)).toBe(false)
    }
  )
})

describe('the automatic reconcile', () => {
  const start = (dir: string): { list: () => Promise<string[]> } => {
    const reconciler = ghosts.createWorktreeGhostReconciler(
      {
        ...ghosts.worktreeGhostDeps(win),
        canonicalize: async (p) => p,
        recheck: async () => []
      },
      ghosts.subscribePtyGone
    )
    const main = path.join(base, 'main')
    return { list: () => reconciler.onListing(`${main}/.git`, [main, dir], [main], main) }
  }

  it('waits for a starting session, then removes the folder when its process ends', async () => {
    const dir = await pinned('wt')
    let release!: () => void
    h.agentGate = new Promise<void>((r) => (release = r))
    const launch = pty.createPty(RUNNERS[2][2](dir), deps)
    await gone(dir)
    const { list } = start(dir)
    await new Promise((r) => setTimeout(r, 20))

    expect(await list()).toEqual([])
    release()
    await launch
    expect(await isListed(dir)).toBe(true)

    ;(h.procs.splice(0)[0] as FakeProc).emitExit(0)
    await vi.waitFor(async () => expect(await isListed(dir)).toBe(false))
  })

  it('removes a held folder when the starting session never gets a process', async () => {
    const dir = await pinned('wt')
    let release!: () => void
    h.agentGate = new Promise<void>((r) => (release = r))
    h.agentFails = true
    const launch = pty.createPty(RUNNERS[2][2](dir), deps).catch((e: Error) => e)
    await gone(dir)
    const { list } = start(dir)
    await new Promise((r) => setTimeout(r, 20))

    expect(await list()).toEqual([])
    release()
    expect(await launch).toBeInstanceOf(Error)
    await vi.waitFor(async () => expect(await isListed(dir)).toBe(false))
  })
})

describe('a start that lands while the automatic reconcile is removing', () => {
  it('is retried when the process ends', async () => {
    const dir = await pinned('wt')
    await gone(dir)
    const main = path.join(base, 'main')
    let checks = 0
    const reconcile = vi.fn(async () => [])
    let ended!: () => void
    const reconciler = ghosts.createWorktreeGhostReconciler(
      {
        ...ghosts.worktreeGhostDeps(win),
        canonicalize: async (p) => p,
        recheck: async () => [],
        // Idle when looked at, busy by the time the removal is asked for.
        isLive: async () => ++checks === 2,
        reconcile
      },
      (cb) => (ended = cb)
    )
    await reconciler.onListing(`${main}/.git`, [main, dir], [main], main)
    ended()
    await vi.waitFor(() => expect(reconcile).toHaveBeenCalledTimes(2))
  })
})

describe('shelving', () => {
  it('does not take a worktree where a terminal or a subfolder session runs', async () => {
    const { shelveInUse } = await import('../src/main/gc/shelve-exec-shell')
    const dir = await pinned('wt')
    const sub = path.join(dir, 'api')
    await fs.mkdir(sub)
    expect(await shelveInUse(dir, async () => false)).toBe(false)
    await pty.createPty(RUNNERS[4][2](sub), deps)
    expect(await shelveInUse(dir, async () => false)).toBe(true)
  })

  it('does not take a worktree where a session is still starting', async () => {
    const { shelveInUse } = await import('../src/main/gc/shelve-exec-shell')
    const dir = await pinned('wt')
    const done = await occupy(dir, true)
    expect(await shelveInUse(dir, async () => false)).toBe(true)
    await done()
  })
})
