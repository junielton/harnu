/**
 * S-5 as the app wires it: the import registration hands the pass to the digest engine, which runs
 * it at start, before the first catch-up, and posts its one notice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir, getLocale: () => 'en' },
  BrowserWindow: { getAllWindows: (): never[] => [] },
  ipcMain: { handle: (): void => {} }
}))
const fleet = vi.hoisted(() => ({ sessions: [] as Array<Record<string, unknown>> }))
vi.mock('../src/main/claude-reader', async (original) => ({
  ...(await original<object>()),
  scanFolders: async () => [{ sessions: fleet.sessions }]
}))
const hub = vi.hoisted(() => ({ edge: null as null | ((ev: unknown) => void) }))
vi.mock('../src/main/detect/task-state-hub', async (original) => ({
  ...(await original<object>()),
  addTaskEventObserver: (observer: (ev: unknown) => void) => {
    hub.edge = observer
    return () => {}
  }
}))
vi.mock('../src/main/pty', () => ({ liveSessionKeys: () => [] }))

import {
  closeDigestEngine,
  registerDigestEngine,
  setDigestNoticeBridge
} from '../src/main/memory-digest'
import { registerMemoryImportHandlers } from '../src/main/memory-import-ipc'
import { digestMark } from '../src/main/mcp/handoff-core'
import { memoryDirFor } from '../src/main/mcp/memory-core'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

let tmp: string
let notices: Array<{ command: string; payload: unknown }>

const sid = (n: number): string => `${String(n).padStart(8, 'a')}-0000-4000-8000-000000000000`

function repoAt(name: string): string {
  const dir = join(tmp, name)
  mkdirSync(dir)
  const git = (...args: string[]): void => {
    execFileSync(
      'git',
      ['-C', dir, '-c', 'user.name=Dev', '-c', 'user.email=dev@example.test', ...args],
      { stdio: 'ignore' }
    )
  }
  git('init', '-q', '-b', 'main')
  git('-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'chore: start')
  return dir
}

/** A session of three turns, last active `hoursAgo`, as the fleet model lists it. */
function session(n: number, folder: string, hoursAgo: number): void {
  const dir = join(tmp, 'projects', folder.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${sid(n)}.jsonl`)
  const at = new Date(Date.now() - hoursAgo * 3_600_000)
  const line = (type: 'user' | 'assistant', content: unknown): string =>
    JSON.stringify({
      type,
      sessionId: sid(n),
      cwd: folder,
      entrypoint: 'cli',
      timestamp: at.toISOString(),
      message: { role: type, content }
    })
  const lines = [0, 1, 2].flatMap((i) => [
    line('user', `step ${i}`),
    line('assistant', [{ type: 'text', text: `did step ${i}` }])
  ])
  writeFileSync(file, `${lines.join('\n')}\n`)
  utimesSync(file, at, at)
  fleet.sessions.push({
    sessionId: sid(n),
    fullPath: file,
    projectPath: folder,
    fileMtime: at.getTime(),
    gitBranch: 'main',
    firstPrompt: 'step 0',
    isSidechain: false
  })
}

const pages = (repo: string): string[] => {
  const dir = join(memoryDirFor(repo), 'sessions')
  try {
    // A write in flight leaves its `.tmp` beside the pages: it is no page.
    return readdirSync(dir)
      .filter((n) => n.endsWith('.md'))
      .map((n) => readFileSync(join(dir, n), 'utf8'))
  } catch {
    return []
  }
}

const realDelay = setTimeout
/** Moves the app's clock and lets the disk and git work it starts get on. */
async function steps(n: number, until: () => boolean = () => false): Promise<void> {
  for (let i = 0; i < n && !until(); i++) {
    await vi.advanceTimersByTimeAsync(20)
    await new Promise((done) => realDelay(done, 5))
  }
}

/** The app as it starts, its notices taken by `dispatch`. */
function start(projects: object = {}, dispatch?: () => Promise<void>): void {
  writeFileSync(
    join(userData.dir, 'projects.json'),
    JSON.stringify({ version: 1, projects: [], ...projects })
  )
  registerMemoryImportHandlers()
  setDigestNoticeBridge({
    dispatch: async (command, payload) => {
      await dispatch?.()
      notices.push({ command, payload })
    }
  })
  registerDigestEngine()
}

/** The fill's notices. A catch-up an earlier test left running can post a failure of its own. */
const said = (): unknown[] =>
  notices.filter((n) => (n.payload as { kind?: string }).kind === 'info')

/** The pages of the session numbered `n`. */
const pagesOf = (repo: string, n: number): string[] =>
  pages(repo).filter((text) => text.includes(`session=${sid(n)}`))

beforeEach(() => {
  tmp = mkRealTmp('first-open-')
  userData.dir = join(tmp, 'userData')
  mkdirSync(userData.dir)
  vi.stubEnv('HOME', tmp)
  fleet.sessions = []
  notices = []
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})

afterEach(() => {
  closeDigestEngine()
  setDigestNoticeBridge(null)
  vi.useRealTimers()
  vi.unstubAllEnvs()
  rmSync(tmp, { recursive: true, force: true })
})

describe('the running app', () => {
  it('fills an empty memory at start, ahead of the catch-up, and says so once', async () => {
    const repo = repoAt('proj')
    const hidden = repoAt('hidden')
    const blocked = repoAt('blocked')
    for (let n = 1; n <= 26; n++) session(n, repo, n)
    session(31, hidden, 1)
    session(32, blocked, 1)
    writeFileSync(
      join(userData.dir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [
          { path: blocked, alias: 'b', addedAt: '2026-01-01', worktrees: [], agentDenied: true }
        ],
        hiddenPaths: [hidden]
      })
    )
    registerMemoryImportHandlers()
    setDigestNoticeBridge({
      dispatch: async (command, payload) => void notices.push({ command, payload })
    })
    registerDigestEngine()

    // Past the catch-up's first turn, which is due while the fill still runs.
    await vi.advanceTimersByTimeAsync(61_000)
    await vi.waitFor(() => expect(pages(repo)).toHaveLength(26), { timeout: 30_000 })

    // The 25 newest are the fill's; the one left is the catch-up's, after it.
    expect(pages(repo).filter((p) => p.includes(' · imported, last active '))).toHaveLength(25)
    // It holds words from before the fill, so it stays on this computer too.
    expect(pages(repo).map(digestMark)).toEqual(Array(26).fill('local only'))
    expect(notices).toEqual([
      {
        command: 'notify.push',
        payload: expect.objectContaining({ params: { folder: 'proj', count: 25 } })
      }
    ])
    // A hidden or blocked repository gets no past sessions.
    expect([...pages(hidden), ...pages(blocked)].map(digestMark)).not.toContain('local only')
  }, 60_000)

  it('leaves out a hidden worktree and a blocked folder of a shown repository', async () => {
    const repo = repoAt('proj')
    const tree = join(repo, '.claude', 'worktrees', 'put-away')
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'feat/x', tree], {
      stdio: 'ignore'
    })
    mkdirSync(join(tree, 'src'))
    mkdirSync(join(repo, 'private'))
    session(1, repo, 1)
    session(2, tree, 2)
    session(3, join(tree, 'src'), 3)
    session(4, join(repo, 'private'), 4)
    start({
      projects: [
        {
          path: join(repo, 'private'),
          alias: 'p',
          addedAt: '2026-01-01',
          worktrees: [],
          agentDenied: true
        }
      ],
      hiddenPaths: [tree]
    })

    await vi.advanceTimersByTimeAsync(6_000)
    await steps(1_000, () => said().length > 0)
    expect(said()).toMatchObject([{ payload: { params: { count: 1 } } }])
    expect(pagesOf(repo, 1).map(digestMark)).toEqual(['local only'])
    expect([...pagesOf(repo, 2), ...pagesOf(repo, 3), ...pagesOf(repo, 4)]).toEqual([])
  }, 60_000)

  it('keeps a filled session local only when the app sees it end', async () => {
    const repo = repoAt('proj')
    session(1, repo, 1)
    start()
    await vi.advanceTimersByTimeAsync(6_000)
    await steps(1_000, () => said().length > 0)

    hub.edge!({ sessionId: sid(1), event: 'SessionEnd', ts: Date.now() })
    await steps(
      1_000,
      () =>
        (
          pages(repo)
            .join('')
            .match(/^_Session /gm) ?? []
        ).length > 1
    )
    const heads = pages(repo)
      .join('')
      .split('\n')
      .filter((l) => l.startsWith('_Session '))
    expect(heads).toHaveLength(2)
    for (const head of heads) expect(head).toContain(' · local only · ')
  }, 60_000)

  it('tries the notice until the app can show it, and posts it once', async () => {
    const repo = repoAt('proj')
    session(1, repo, 1)
    let refused = 0
    start({}, async () => {
      if (refused < 3) {
        refused++
        throw new Error('not ready')
      }
    })
    await vi.advanceTimersByTimeAsync(6_000)
    await steps(1_000, () => refused > 0)
    await vi.advanceTimersByTimeAsync(60_000)
    await steps(200, () => said().length > 0)
    expect(refused).toBe(3)
    expect(said()).toHaveLength(1)
  }, 60_000)

  it('stops with the app, and goes on at the next start', async () => {
    const repo = repoAt('proj')
    for (let n = 1; n <= 8; n++) session(n, repo, n)
    start()
    await vi.advanceTimersByTimeAsync(6_000)
    await steps(1_000, () => pages(repo).length > 0)
    closeDigestEngine()
    await steps(300, () => pages(repo).length === 8)
    expect(pages(repo).length).toBeLessThan(8)
    expect(said()).toEqual([])
    // Nothing further was even tried: a session is noted as kept local right before its write.
    const noted = join(userData.dir, '.harnu', 'first-import', 'local')
    expect(readdirSync(noted).length).toBeLessThan(8)

    registerDigestEngine()
    await vi.advanceTimersByTimeAsync(6_000)
    await steps(1_000, () => said().length > 0)
    expect(pages(repo)).toHaveLength(8)
    expect(said()).toMatchObject([{ payload: { params: { count: 8 } } }])
  }, 60_000)
})
