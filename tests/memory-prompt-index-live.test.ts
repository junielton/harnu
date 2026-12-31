/**
 * The prompt index as the app wires it: set up with the live digest engine, built on its edges and
 * on its catch-up pass, and gone when it closes. `memory-prompt-index` holds the index itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir, getLocale: () => 'en' },
  BrowserWindow: { getAllWindows: (): never[] => [] },
  ipcMain: { handle: (): void => {} }
}))
const fleet = vi.hoisted(() => ({ sessions: [] as Array<Record<string, unknown>> }))
vi.mock('../src/main/fleet-model', async (original) => ({
  ...(await original<object>()),
  getFleetFolders: async () => [{ sessions: fleet.sessions }]
}))
vi.mock('../src/main/claude-reader', async (original) => ({
  ...(await original<object>()),
  scanFolders: async () => []
}))
const hook = vi.hoisted(() => ({ emit: (_ev: unknown): void => {} }))
vi.mock('../src/main/detect/task-state-hub', async (original) => ({
  ...(await original<object>()),
  addTaskEventObserver: (cb: (ev: unknown) => void) => {
    hook.emit = cb
    return () => {}
  }
}))
vi.mock('../src/main/pty', () => ({ liveSessionKeys: () => [] }))

import { closeDigestEngine, registerDigestEngine } from '../src/main/memory-digest'
import { searchPromptIndex } from '../src/main/mcp/prompt-index'
import { writeCaptureDefault } from '../src/main/memory-ipc'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const SID = '11111111-0000-4000-8000-000000000001'

let tmp: string
let repo: string

beforeEach(() => {
  tmp = mkRealTmp('prompt-live-')
  userData.dir = join(tmp, 'userData')
  repo = join(tmp, 'proj')
  mkdirSync(repo)
  execFileSync('git', ['-C', repo, 'init', '-q'], { stdio: 'ignore' })
  const transcript = join(tmp, `${SID}.jsonl`)
  writeFileSync(
    transcript,
    `${JSON.stringify({
      uuid: 'u-1',
      type: 'user',
      timestamp: '2026-12-20T10:00:00.000Z',
      message: { role: 'user', content: 'walrus, please' },
      origin: { kind: 'human' }
    })}\n`
  )
  fleet.sessions = [{ sessionId: SID, projectPath: repo, fullPath: transcript, fileMtime: 1 }]
})

afterEach(() => {
  closeDigestEngine()
  vi.useRealTimers()
  rmSync(tmp, { recursive: true, force: true })
})

const found = async (): Promise<number> =>
  (await searchPromptIndex(repo, 'walrus', { build: false })).prompts?.length ?? 0

describe('the app’s prompt index', () => {
  it('is built when a session stops, and gone when the engine closes', async () => {
    registerDigestEngine()
    expect(await found()).toBe(0)
    hook.emit({ sessionId: SID, event: 'Stop', taskState: 'idle' })
    await vi.waitFor(async () => expect(await found()).toBe(1), { timeout: 4_000 })

    closeDigestEngine()
    expect(await searchPromptIndex(repo, 'walrus')).toEqual({})
  })

  // A row that names no folder cannot be told apart: it goes only where the default is off.
  it('is told the default, so it erases what it cannot place while capture is off', async () => {
    registerDigestEngine()
    const dir = join(userData.dir, 'prompt-index')
    mkdirSync(dir, { recursive: true })
    const stray = join(dir, `${'a'.repeat(24)}.kept.jsonl.u.aside`)
    writeFileSync(stray, '{"text":"puffin"}\n')
    await expect(writeCaptureDefault(false)).resolves.toEqual({ ok: true, enabled: false })
    expect(existsSync(stray)).toBe(false)
  })

  it('is built by the first catch-up pass, a minute after start', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] })
    registerDigestEngine()
    await vi.advanceTimersByTimeAsync(60_000)
    vi.useRealTimers()
    await vi.waitFor(async () => expect(await found()).toBe(1), { timeout: 4_000 })
  })
})
