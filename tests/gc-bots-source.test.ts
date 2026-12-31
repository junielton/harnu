/**
 * The Scheduler is the one that gives the cleanup its list of bots. Driven through the real
 * `registerScheduler`, over a real `automations.json`.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({ userDataDir: '' }))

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

let stop: (() => void) | null = null

beforeEach(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-bot-source-'))
  const ada = {
    id: 'bot-0a1b2c3d',
    name: 'Ada',
    home: 'repo',
    folder: '/ws/wt/x',
    slug: 'ada',
    connectors: []
  }
  await fs.writeFile(
    path.join(h.userDataDir, 'automations.json'),
    JSON.stringify({ version: 1, automations: [], bots: [ada] })
  )
})
afterEach(() => {
  stop?.()
  stop = null
})

it('says "unread" at once until the store is read, and then names the bots in it', async () => {
  vi.resetModules()
  const shell = await import('../src/main/scheduler-shell')
  const { botListLoaded, readBotClaims } = await import('../src/main/gc/gc-bots')
  shell.registerScheduler(() => null, {} as Parameters<typeof shell.registerScheduler>[1])
  stop = shell.stopSchedulerTicker
  // The store is still opening: an answer that waited for it would hold up a scan, and "none" would be a lie.
  expect(await readBotClaims()).toEqual({ claims: [], unread: true })

  // What may wait (a restore) waits for exactly that.
  await botListLoaded()
  const { claims, unread } = await readBotClaims()
  expect(unread).toBe(false)
  expect(claims).toContainEqual(
    expect.objectContaining({ name: 'Ada', folder: '/ws/wt/x', notes: true })
  )
})
