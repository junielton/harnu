/**
 * The channels that remove a worktree without the Cleanup screen's confirm (`reaper:clean`, `reaper:sweep`)
 * and the one the sidebar's Remove asks (`worktree:bots`), as they are registered. The executor and the
 * list of bots are real, over a throwaway repository; electron and the OS trash are not.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'
import type { CleanResult } from '../src/main/reaper/executor-core'

const h = vi.hoisted(() => ({
  root: '',
  ipc: new Map<string, (e: unknown, arg: unknown) => unknown>(),
  items: [] as unknown[],
  sent: [] as Array<[string, unknown]>,
  trashed: [] as string[],
  onTrash: (): void => {}
}))

vi.mock('electron', () => ({
  app: { getPath: (): string => h.root, isPackaged: false },
  ipcMain: {
    handle: (c: string, fn: (e: unknown, arg: unknown) => unknown): void => void h.ipc.set(c, fn),
    on: (): void => {}
  },
  shell: { trashItem: async (): Promise<void> => undefined }
}))
vi.mock('../src/main/claude-reader', () => ({ scanFolders: async () => [] }))
vi.mock('../src/main/reaper/scanner-shell', () => ({
  scanAll: async () => ({ repos: [] }),
  scanIdle: async () => undefined,
  lastSnapshot: () => ({ repos: [{ repoPath: '', items: h.items }] }),
  isFolderInUse: async () => false,
  readRepoManifest: async () => null,
  reaperExec: async () => ''
}))
vi.mock('../src/main/reaper/prefs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/reaper/prefs')>()),
  readPrefs: async () => ({
    ...(await importOriginal<typeof import('../src/main/reaper/prefs')>()).defaultPrefs(),
    autoScan: false
  })
}))
vi.mock('../src/main/gc/trash-shell', () => ({
  defaultTrashEnv: () => ({}),
  recordTrash: async (_env: unknown, p: string) => {
    rmSync(p, { recursive: true })
    h.trashed.push(path.basename(p))
    h.onTrash()
    return null
  }
}))

import { setBotSource } from '../src/main/gc/gc-bots'
import { registerReaperHandlers } from '../src/main/reaper/reaper-ipc'
import { registerWorktreeHandlers } from '../src/main/worktree-ipc'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const wt = (name: string): string => path.join(h.root, 'wt', name)
const item = (name: string): Record<string, unknown> => ({
  id: name,
  repoPath: path.join(h.root, 'repo'),
  kind: 'worktree',
  branch: name,
  path: wt(name),
  hidden: false,
  ageDays: 9,
  diskBytes: 1,
  checkpoints: [],
  verdict: 'harvestable',
  blockers: [],
  needsRemoteDelete: false,
  untracked: [],
  justifiedBy: 'ancestor',
  hydration: null
})
const live = (name: string): void =>
  setBotSource(async () => ({
    bots: [{ id: 'b1', name: 'Ada', folder: wt(name) }],
    automations: []
  }))
const call = (channel: string, arg: unknown): Promise<unknown> =>
  Promise.resolve(h.ipc.get(channel)!({}, arg))

beforeEach(() => {
  h.root = mkdtempSync(path.join(realTmpdir(), 'harnu-bot-handlers-'))
  const repo = path.join(h.root, 'repo')
  mkdirSync(repo)
  const git = (...args: string[]): Buffer => execFileSync('git', ['-C', repo, ...args])
  git('init', '-q', '-b', 'main')
  git('-c', 'user.name=T', '-c', 'user.email=a@b.c', 'commit', '-q', '--allow-empty', '-m', 'one')
  for (const name of ['one', 'two']) git('worktree', 'add', '-q', '-b', name, wt(name))
  h.ipc.clear()
  h.trashed = []
  h.onTrash = () => {}
  h.items = [item('one'), item('two')]
  setBotSource(async () => ({ bots: [], automations: [] }))
  h.sent = []
  const send = (c: string, a: unknown): void => void h.sent.push([c, a])
  registerReaperHandlers(() => ({ isDestroyed: () => false, webContents: { send } }) as never)
  registerWorktreeHandlers(() => null)
})

afterEach(() => rmSync(h.root, { recursive: true, force: true }))

describe('a folder a bot needs is refused by the channels that name no bot', () => {
  it('reaper:clean', async () => {
    live('one')
    const r = (await call('reaper:clean', { itemId: 'one', deleteRemote: false })) as CleanResult
    expect(r.steps).toMatchObject([{ id: 'guard', ok: false }])
    expect(r.steps[0]!.error).toMatch(/a bot lives here/)
    expect(h.trashed).toEqual([])
    // The control: the same call takes a folder no bot needs.
    await call('reaper:clean', { itemId: 'two', deleteRemote: false })
    expect(h.trashed).toEqual(['two'])
  })

  it('reaper:sweep, which asks for each folder as its turn comes', async () => {
    // The bot is made while the first folder goes.
    h.onTrash = () => live('two')
    const r = (await call('reaper:sweep', {
      itemIds: ['one', 'two'],
      deleteRemote: false
    })) as CleanResult[]
    expect(h.trashed).toEqual(['one'])
    expect(r.map((x) => x.itemId)).toEqual(['one', 'two'])
    expect(r[1]).toMatchObject({ ok: false, steps: [{ id: 'guard', ok: false }] })
    // The dialog reads only what is sent while it runs: the refused one has to be in there too.
    const told = h.sent.filter(([c]) => c === 'reaper:progress').map(([, a]) => a as CleanResult)
    expect(told.map((x) => [x.itemId, x.ok])).toEqual([
      ['one', true],
      ['two', false]
    ])
  })

  it('says ways out that work from there: what is hidden is never in Needs review', async () => {
    live('one')
    const why = async (): Promise<string> => {
      const r = await call('reaper:clean', { itemId: 'one', deleteRemote: false })
      return (r as CleanResult).steps[0]!.error!
    }
    expect(await why()).toMatch(/unhide the folder.*Needs review/i)
    expect(await why()).toMatch(/copy.*notes.*Remove bot in Automations/i)
    setBotSource(async () => null)
    expect(await why()).toMatch(/try again.*unhide the folder.*Needs review/i)
  })

  it('both, when the list cannot be read', async () => {
    setBotSource(async () => null)
    const one = (await call('reaper:clean', { itemId: 'one', deleteRemote: false })) as CleanResult
    expect(one.steps[0]!.error).toMatch(/could not read its list of bots/)
    await call('reaper:sweep', { itemIds: ['one', 'two'], deleteRemote: false })
    expect(h.trashed).toEqual([])
  })
})

describe('worktree:bots', () => {
  it('answers what the list says of that worktree', async () => {
    live('one')
    const ada = { id: 'b1', name: 'Ada', notes: true }
    expect(await call('worktree:bots', wt('one'))).toEqual({ bots: [ada], unread: false })
    expect(await call('worktree:bots', wt('two'))).toEqual({ bots: [], unread: false })
    setBotSource(async () => null)
    expect(await call('worktree:bots', wt('one'))).toEqual({ bots: [], unread: true })
  })
})
