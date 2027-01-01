/**
 * Harnu's other writers of `.claude/settings.local.json` wait for the same lock as "Keep artifacts
 * local" (spec docs/specs/2026-12-30-artifacts, S-7): the orchestrator guard and "always allow this
 * verb here". A write between another's read and write would drop the block, or a user's key.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

const h = vi.hoisted(() => ({ userDataDir: '', folder: '' }))

vi.mock('electron', () => ({
  app: { getPath: (): string => h.userDataDir, isPackaged: false, getAppPath: (): string => '' },
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readUserProjects: async (): Promise<unknown> => ({ projects: [{ path: h.folder }] })
}))

import { withSettingsLock } from '../src/main/claude-settings'
import {
  ensureGuardHookRegistration,
  refreshGuardHookRegistration,
  removeGuardHookRegistration
} from '../src/main/orchestrator-guard'
import { closeMcpServer, handleToolCall, registerMcpServer } from '../src/main/mcp/server'
import { createConfirmCore, type ConfirmWire } from '../src/main/mcp/confirm-core'
import { writeMcpAsk } from '../src/main/mcp/prefs'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { mkRealTmpAsync } from './helpers/tmp'

const wires: ConfirmWire[] = []
const confirm = createConfirmCore({
  send: (wire) => {
    wires.push(wire)
    return true
  },
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now()
})

beforeAll(async () => {
  h.userDataDir = await mkRealTmpAsync('writers-ud-')
  await writeMcpAsk(true)
  await registerMcpServer(() => null, {
    bridge: { dispatch: vi.fn(async () => ({})) } as never,
    confirm
  })
})

afterAll(() => closeMcpServer())

const settingsFile = (dir: string): string => path.join(dir, '.claude', 'settings.local.json')
const json = async (file: string): Promise<Record<string, unknown>> =>
  JSON.parse(await fs.readFile(file, 'utf8'))
const pause = (): Promise<void> => new Promise((r) => setTimeout(r, 300))

async function checkout(content: unknown): Promise<string> {
  const dir = await mkRealTmpAsync('writers-')
  await fs.mkdir(path.join(dir, '.claude'), { recursive: true })
  await fs.writeFile(settingsFile(dir), JSON.stringify(content))
  await fs.chmod(settingsFile(dir), 0o600)
  return dir
}

/**
 * Holds the lock of `file` as a toggle does, runs `writer` meanwhile, then writes `theirs` and lets
 * go. The writer must not have touched the file while the lock was held.
 */
async function whileLocked(
  file: string,
  writer: () => Promise<unknown>,
  theirs: Record<string, unknown>
): Promise<Record<string, unknown>> {
  let release = (): void => {}
  const gate = new Promise<void>((r) => (release = r))
  const held = withSettingsLock(file, async () => {
    const before = await json(file)
    await gate
    expect(await json(file), 'written while the lock was held').toEqual(before)
    await fs.writeFile(file, JSON.stringify({ ...before, ...theirs }))
  })
  const done = writer()
  await pause()
  release()
  await held
  await done
  return json(file)
}

const HOOKS = { hooks: { PreToolUse: [expect.objectContaining({ matcher: expect.any(String) })] } }

describe('the orchestrator guard writes inside the settings lock', () => {
  it('to register its hook, keeping what was written meanwhile and the mode', async () => {
    const dir = await checkout({ model: 'opus' })
    const ino = (await fs.stat(settingsFile(dir))).ino
    const out = await whileLocked(settingsFile(dir), () => ensureGuardHookRegistration(dir), {
      enableArtifact: false
    })
    expect(out).toMatchObject({ model: 'opus', enableArtifact: false, ...HOOKS })
    // Written atomically (a new file takes the name), with the mode the file had.
    const info = await fs.stat(settingsFile(dir))
    expect(info.ino).not.toBe(ino)
    expect(info.mode & 0o777).toBe(0o600)
  })

  it('to refresh a stale hook and to remove it', async () => {
    const stale = {
      hooks: {
        PreToolUse: [
          {
            matcher: 'Edit|Write|NotebookEdit',
            hooks: [{ type: 'command', command: 'node "/old/Capy/orchestrator-guard/guard.mjs"' }]
          }
        ]
      }
    }
    const dir = await checkout(stale)
    const refreshed = await whileLocked(
      settingsFile(dir),
      () => refreshGuardHookRegistration(dir),
      { model: 'opus' }
    )
    expect(refreshed.model).toBe('opus')
    expect(JSON.stringify(refreshed)).not.toContain('/old/Capy/')

    const removed = await whileLocked(settingsFile(dir), () => removeGuardHookRegistration(dir), {
      enableArtifact: false
    })
    expect(removed).toMatchObject({ model: 'opus', enableArtifact: false })
    expect(JSON.stringify(removed)).not.toContain('guard.mjs')
  })

  it('on the file a link leads to, leaving the link', async () => {
    const main = await checkout({ model: 'opus' })
    const linked = await mkRealTmpAsync('writers-')
    await fs.mkdir(path.join(linked, '.claude'))
    await fs.symlink(settingsFile(main), settingsFile(linked))
    const out = await whileLocked(settingsFile(main), () => ensureGuardHookRegistration(linked), {
      enableArtifact: false
    })
    expect(out).toMatchObject({ enableArtifact: false, ...HOOKS })
    expect((await fs.lstat(settingsFile(linked))).isSymbolicLink()).toBe(true)
  })

  it('and still creates nothing on a refresh of a folder without settings', async () => {
    const dir = await mkRealTmpAsync('writers-')
    await refreshGuardHookRegistration(dir)
    await expect(fs.stat(path.join(dir, '.claude'))).rejects.toThrow()
  })
})

describe('"always allow this verb here" writes inside the settings lock', () => {
  it('keeping what was written meanwhile', async () => {
    h.folder = await checkout({ model: 'opus' })
    const def = WIRED_TOOLS.find((t) => t.op === 'memory_append')!
    const out = await whileLocked(
      settingsFile(h.folder),
      async () => {
        const call = handleToolCall(def, { folder: h.folder, page: 'decisions', entry: 'A note.' })
        await vi.waitFor(() => expect(wires.length).toBe(1))
        confirm.respond(wires[0].id, 'allow', { alwaysAllow: true })
        return call
      },
      { enableArtifact: false }
    )
    expect(out).toMatchObject({
      model: 'opus',
      enableArtifact: false,
      permissions: { allow: ['mcp__harnu__memory_append'] }
    })
    expect((await fs.stat(settingsFile(h.folder))).mode & 0o777).toBe(0o600)
  })
})
