/**
 * The switch as the app wires it: the live digest engine, its handoff and Cleanup's gather. The
 * other `session-digests-*` tests hand the engine its dependencies; these hold that the running
 * app hands it the same ones.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir, getLocale: () => 'en' },
  BrowserWindow: { getAllWindows: (): never[] => [] },
  ipcMain: { handle: (): void => {} }
}))
const fleet = vi.hoisted(() => ({
  sessions: [] as Array<{ sessionId: string; projectPath: string; fullPath: string }>
}))
vi.mock('../src/main/claude-reader', async (original) => ({
  ...(await original<object>()),
  scanFolders: async () => [{ sessions: fleet.sessions }]
}))
const hook = vi.hoisted(() => ({ emit: (_ev: unknown): void => {} }))
vi.mock('../src/main/detect/task-state-hub', async (original) => ({
  ...(await original<object>()),
  addTaskEventObserver: (cb: (ev: unknown) => void) => {
    hook.emit = cb
    return () => {}
  }
}))
// Native and Electron-only; Cleanup asks them only which sessions are running.
vi.mock('../src/main/pty', () => ({ liveSessionKeys: () => [] }))
vi.mock('../src/main/hibernation', async (original) => ({
  ...(await original<object>()),
  hibernatedKeys: () => []
}))

import {
  closeDigestEngine,
  digestOrphanTranscript,
  registerDigestEngine
} from '../src/main/memory-digest'
import { realOrphanSource } from '../src/main/gc/gc-orphan-shell'
import { buildMemoryWrite, memoryDirFor } from '../src/main/mcp/memory-core'
import { setSessionDigests } from '../src/main/session-digests'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const SID = '7d2ce4e5-af5f-48d9-b20c-ade2f1608e8c'
const OTHER = '99999999-0000-4000-8000-000000000009'

let tmp: string
let repo: string

const git = (cwd: string, ...args: string[]): void => {
  execFileSync(
    'git',
    ['-C', cwd, '-c', 'user.name=Dev', '-c', 'user.email=dev@example.test', ...args],
    { stdio: 'ignore' }
  )
}

/** A transcript of `turns` exchanges, where Claude Code keeps the ones of `folder`. */
function transcript(id: string, folder: string, turns: number): string {
  const dir = join(tmp, '.claude', 'projects', folder.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${id}.jsonl`)
  const at = new Date(Date.now() - 48 * 3_600_000).toISOString()
  const line = (type: 'user' | 'assistant', content: unknown): string =>
    JSON.stringify({
      type,
      sessionId: id,
      cwd: folder,
      entrypoint: 'cli',
      timestamp: at,
      message: { role: type, content }
    })
  const lines = Array.from({ length: turns }, (_, i) => [
    line('user', `step ${i}`),
    line('assistant', [{ type: 'text', text: `did step ${i}` }])
  ]).flat()
  writeFileSync(file, `${lines.join('\n')}\n`)
  utimesSync(file, new Date(at), new Date(at)) // Cleanup lists only transcripts a day old
  return file
}

beforeEach(() => {
  tmp = mkRealTmp('digest-live-')
  userData.dir = join(tmp, 'userData')
  vi.stubEnv('HOME', tmp)
  repo = join(tmp, 'proj')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'chore: start')
  fleet.sessions = []
})

afterEach(() => {
  closeDigestEngine()
  vi.unstubAllEnvs()
  rmSync(tmp, { recursive: true, force: true })
})

describe('the running app', () => {
  it('asks the switch before the live engine writes a digest', async () => {
    registerDigestEngine()
    const off = join(tmp, 'gone-off')
    await setSessionDigests(off, false)
    const orphan = (sessionId: string, folder: string) => ({
      sessionId,
      transcriptPath: transcript(sessionId, folder, 3),
      folder,
      memoryFolder: repo,
      branch: null
    })
    await digestOrphanTranscript(orphan(SID, off))
    await digestOrphanTranscript(orphan(OTHER, join(tmp, 'gone-on')))
    const pages = readdirSync(join(memoryDirFor(repo), 'sessions'))
    expect(pages.filter((p) => p.endsWith('.md'))).toEqual([
      expect.stringContaining(OTHER.slice(0, 8))
    ])
  })

  it('asks the folder the quoted session ran in before the live handoff quotes it', async () => {
    const elsewhere = join(tmp, 'other-checkout')
    mkdirSync(elsewhere)
    fleet.sessions = [
      { sessionId: SID, projectPath: repo, fullPath: transcript(SID, repo, 1) },
      { sessionId: OTHER, projectPath: elsewhere, fullPath: transcript(OTHER, elsewhere, 1) }
    ]
    const sessions = join(memoryDirFor(repo), 'sessions')
    mkdirSync(sessions, { recursive: true })
    writeFileSync(
      join(sessions, `2026-12-23-${OTHER.slice(0, 8)}.md`),
      buildMemoryWrite({
        existing: '',
        entry: `# T\n\n_Session \`${OTHER.slice(0, 8)}\` · ended · auto-digest · evidence: commits_\n\n## Last message\n\n> Said in the other checkout.`,
        provenance: { author: 'agent', at: '2026-12-23', branch: 'main', sessionId: OTHER },
        mode: 'append'
      })
    )
    const hot = join(memoryDirFor(repo), 'hot.md')
    const page = (): string => (existsSync(hot) ? readFileSync(hot, 'utf8') : '')
    const end = (): void =>
      hook.emit({ sessionId: SID, event: 'SessionEnd', taskState: 'completed', ts: Date.now() })
    registerDigestEngine()

    end()
    await vi.waitFor(() => expect(page()).toContain('Said in the other checkout.'))

    await setSessionDigests(elsewhere, false)
    rmSync(hot)
    end()
    await vi.waitFor(() => expect(page()).toContain('## Branch'))
    expect(page()).not.toContain('Said in the other checkout.')
  })

  it('tells Cleanup why a removed worktree is left undigested', async () => {
    const worktree = join(repo, '.claude', 'worktrees', 'card-one')
    mkdirSync(join(repo, '.claude', 'worktrees'), { recursive: true })
    transcript(SID, worktree, 3)
    await setSessionDigests(worktree, false)
    const items = await realOrphanSource({ known: [repo], repoPaths: [repo] })
    expect(items.map((i) => [i.folder, i.digest?.refused])).toEqual([
      [worktree, { why: 'off', sessions: 1 }]
    ])
  })
})
