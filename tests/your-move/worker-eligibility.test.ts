/**
 * Automations P6 (AC-28): a worker's session is nobody's Your move. Its question is the worker's
 * Needs you row, and a wake typed into it reads as the operator typing, so the turn judge would
 * file a second card. `eligible()` in `ipc.ts` says no for it, to every source.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import * as path from 'node:path'
import { setWorkerHolds } from '../../src/main/automations/worker-holds'
import { realTmpdir } from '../helpers/tmp'

type Eligible = (sessionId: string, folder: string) => Promise<boolean>

const h = vi.hoisted(() => ({
  userData: '',
  eligible: undefined as undefined | ((id: string, folder: string) => Promise<boolean>)
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userData,
    getAppPath: (): string => h.userData
  },
  ipcMain: { handle: (): void => undefined },
  BrowserWindow: class {}
}))
vi.mock('../../src/main/mission-ipc', () => ({ setMissionListObserver: (): void => undefined }))
vi.mock('../../src/main/pty', () => ({
  setPtyExitObserver: (): void => undefined,
  spawnOriginForSession: () => undefined
}))
vi.mock('../../src/main/detect/task-state-hub', () => ({
  getTaskStates: () => new Map(),
  addTaskEventObserver: (): (() => void) => () => undefined
}))
vi.mock('../../src/main/claude-watcher', () => ({ classifyTranscriptLines: () => null }))
vi.mock('../../src/main/claude-cli', () => ({ resolveClaudePath: async () => null }))
vi.mock('../../src/main/user-projects', () => ({
  readUserProjects: async () => ({ version: 1, projects: [] }),
  onFolderRemoved: (): (() => void) => () => undefined
}))
// The one deps object every source shares: take its `eligible`.
vi.mock('../../src/main/your-move/triggers', async (orig) => {
  const real = await orig<typeof import('../../src/main/your-move/triggers')>()
  return {
    ...real,
    createTriggers: (deps: Parameters<typeof real.createTriggers>[0]) => {
      h.eligible = deps.eligible
      return real.createTriggers(deps)
    }
  }
})

let dir: string
let close: () => void
beforeAll(async () => {
  dir = await mkdtemp(path.join(realTmpdir(), 'your-move-worker-'))
  h.userData = dir
  const ipc = await import('../../src/main/your-move/ipc')
  ipc.registerYourMove(() => null)
  close = ipc.closeYourMove
  await vi.waitFor(() => expect(h.eligible).toBeTypeOf('function'), { timeout: 10_000 })
}, 60_000)
afterAll(async () => {
  close()
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

describe('worker sessions and Your move', () => {
  it('files nothing for the session of a live worker, and only for that one', async () => {
    const off = setWorkerHolds(() => ({
      folders: [dir],
      sessions: new Map([['worker-session', { workerId: 'wk-1', goal: 'Get it merged' }]]),
      prompting: new Set()
    }))
    try {
      const eligible = h.eligible as Eligible
      expect(await eligible('worker-session', dir)).toBe(false)
      expect(await eligible('operator-session', dir)).toBe(true)
    } finally {
      off()
    }
  })
})
