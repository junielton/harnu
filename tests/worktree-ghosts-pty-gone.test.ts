/**
 * T24: a worktree removed outside Harnu while a session or terminal still ran in it is left in the
 * sidebar, and retried when that process ends. Ending a process changes nothing in git, so the
 * PTY exit loop in `pty.ts` is the only trigger. This runs the real `createPty` exit path (only
 * electron and node-pty stubbed) through the production `subscribePtyGone` and `isLive` wiring.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'

interface FakeProc {
  emitExit: (code: number) => void
}

const h = vi.hoisted(() => ({
  userDataDir: '',
  procs: [] as unknown[]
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

vi.mock('node-pty', () => ({
  spawn: (): unknown => {
    const exitCbs: Array<(e: { exitCode: number }) => void> = []
    const proc = {
      pid: 4243,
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

let wt: string
let pty: typeof import('../src/main/pty')
let ghosts: typeof import('../src/main/gc/worktree-ghosts')

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-ghost-pty-ud-'))
  wt = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-ghost-pty-wt-'))
  pty = await import('../src/main/pty')
  ghosts = await import('../src/main/gc/worktree-ghosts')
  pty.registerPtyHandlers(() => null)
})

describe('a worktree left for a live PTY', () => {
  it('is reconciled once the PTY exits, through onPtyGone', async () => {
    await pty.createPty(
      { kind: 'shell', cmd: '/bin/sh', cwd: wt, cols: 80, rows: 24 },
      {
        getWindow: () => ({ webContents: { send: vi.fn() } }) as never,
        flushNow: vi.fn(),
        runPolicy: vi.fn(() => [] as string[])
      }
    )
    const prod = ghosts.worktreeGhostDeps(() => null)
    const reconciled: string[] = []
    const reconciler = ghosts.createWorktreeGhostReconciler(
      {
        ...prod,
        canonicalize: async (p) => p,
        existence: async (p) => (p === wt ? 'missing' : 'exists'),
        parentReadable: async () => true,
        isShelved: async () => false,
        recheck: async () => [],
        reconcile: async (p) => reconciled.push(p)
      },
      ghosts.subscribePtyGone
    )
    // `subscribePtyGone` imports pty.ts lazily; let it register before the exit.
    await new Promise((r) => setTimeout(r, 20))
    expect(await reconciler.onListing('/r/.git', ['/r', wt], ['/r'], '/r')).toEqual([])
    expect(reconciled).toEqual([])

    ;(h.procs[h.procs.length - 1] as FakeProc).emitExit(0)
    await vi.waitFor(() => expect(reconciled).toEqual([wt]))
  })
})
