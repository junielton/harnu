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
vi.mock('../src/main/detect/task-state-hub', async (original) => ({
  ...(await original<object>()),
  addTaskEventObserver: () => () => {}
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
    return readdirSync(dir).map((n) => readFileSync(join(dir, n), 'utf8'))
  } catch {
    return []
  }
}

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
    const marks = pages(repo).map(digestMark)
    expect(marks.filter((m) => m === 'local only')).toHaveLength(25)
    expect(notices).toEqual([
      {
        command: 'notify.push',
        payload: expect.objectContaining({ params: { folder: 'proj', count: 25 } })
      }
    ])
    // A hidden or blocked repository gets no past sessions.
    expect([...pages(hidden), ...pages(blocked)].map(digestMark)).not.toContain('local only')
  }, 60_000)
})
