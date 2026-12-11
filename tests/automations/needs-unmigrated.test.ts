/**
 * Automations P4, mission step stp-12, ac-1 (delta 1, the operator's answer to blocker blk-5,
 * 2026-12-09): the old entries the migration could not move, and the entries `store.ts` could not
 * read, are one red Needs you row, "{n} old entries could not be moved to Automations", with
 * **Show file** (the old `schedulers.json` in the file manager) and **Remove** (after a confirm,
 * the entries leave `unmigrated` and the row leaves with them). Retired stewards get no row: boot
 * already removes them and says so in one Activity notice.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { needsRows, planNeedsAct, type NeedsRow } from '../../src/main/automations/needs-core'
import { emptyState } from '../../src/main/your-move/core'
import {
  syncAutomationCards,
  type AutomationsCardCtx
} from '../../src/main/your-move/source-automations'
import { realTmpdir } from '../helpers/tmp'

type IpcHandler = (event: unknown, ...args: never[]) => Promise<unknown>

const h = vi.hoisted(() => ({
  userData: '',
  ipc: new Map<string, (event: unknown, ...args: never[]) => Promise<unknown>>(),
  shown: [] as string[]
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userData,
    getAppPath: (): string => h.userData
  },
  clipboard: { writeText: (): void => {} },
  dialog: {},
  shell: { showItemInFolder: (p: string): void => void h.shown.push(p) },
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: IpcHandler): void => {
      h.ipc.set(channel, fn)
    },
    on: (): void => {}
  }
}))
vi.mock('../../src/main/claude-cli', async (orig) => ({
  ...(await orig<typeof import('../../src/main/claude-cli')>()),
  resolveClaudePath: async () => null
}))

const T = Date.UTC(2026, 11, 9, 9, 0, 0)

describe('the row', () => {
  it('is one red row with Show file then Remove, counted, in the singular for one', () => {
    const [row] = needsRows({ automations: [], unmigrated: { n: 3, since: T }, now: T })
    expect(row).toMatchObject({
      id: 'unmigrated',
      kind: 'unmigrated',
      tone: 'red',
      since: T,
      subjects: [],
      actions: ['showFile', 'removeUnmigrated'],
      text: { key: 'automations.needs.unmigrated', params: { n: '3' } },
      ask: '3 old entries could not be moved to Automations'
    })
    const [one] = needsRows({ automations: [], unmigrated: { n: 1, since: T }, now: T })
    expect(one.ask).toBe('1 old entry could not be moved to Automations')
  })

  it('is no row with nothing left', () => {
    expect(needsRows({ automations: [], unmigrated: { n: 0, since: T }, now: T })).toEqual([])
    expect(needsRows({ automations: [], unmigrated: null, now: T })).toEqual([])
  })

  it('plans Show file and Remove for main', () => {
    const input = { automations: [], unmigrated: { n: 2, since: T }, now: T }
    expect(planNeedsAct(input, { rowId: 'unmigrated', action: 'showFile' })).toEqual({
      showFile: true
    })
    expect(planNeedsAct(input, { rowId: 'unmigrated', action: 'removeUnmigrated' })).toEqual({
      removeUnmigrated: true
    })
    expect(planNeedsAct(input, { rowId: 'unmigrated', action: 'tryAgain' })).toEqual({
      error: 'NOT_AN_ACTION'
    })
  })

  it('is a `do` Your move card whose action is Remove, labelled by a project the entries name', () => {
    const rows = needsRows({
      automations: [],
      unmigrated: { n: 2, since: T, folders: ['/w/b', '/w/a'] },
      now: T
    })
    const ctx: AutomationsCardCtx = {
      lane: 'live',
      folderOff: () => false,
      mintId: () => 'c1',
      now: T
    }
    const [card] = syncAutomationCards(emptyState(), rows, ctx).cards
    expect(card).toMatchObject({
      kind: 'do',
      folder: '/w/a',
      source: 'automations',
      needs: { rowId: 'unmigrated', action: 'removeUnmigrated' },
      askKey: { key: 'automations.needs.unmigrated', params: { n: '2' } }
    })
  })
})

// ── through the real shell and the `automations:*` channels ──────────────────

const call = async <T>(channel: string, ...args: unknown[]): Promise<T> => {
  const fn = h.ipc.get(channel)
  if (!fn) throw new Error(`no handler for ${channel}`)
  return (await fn({}, ...(args as never[]))) as T
}

let stop: (() => void) | null = null

const BROKEN = {
  raw: { name: 'half a worker' },
  reason: 'not a worker: it needs an id and a folder'
}
const STEWARD = {
  raw: { id: 's1', name: 'steward', folder: '/w/www', mode: 'steward', missionId: 'mnt-1' },
  reason: 'steward-retired'
}
/** An automation `store.ts` cannot read: it lands in `unmigrated` when the file is read. */
const UNREADABLE = { id: '', folders: ['/w/api'] }

async function boot(file: Record<string, unknown>, schedulers = true): Promise<void> {
  await fs.writeFile(path.join(h.userData, 'automations.json'), JSON.stringify(file))
  if (schedulers) await fs.writeFile(path.join(h.userData, 'schedulers.json'), '{"workers":[]}')
  vi.resetModules()
  h.ipc.clear()
  const shell = await import('../../src/main/scheduler-shell')
  const { registerAutomationsIpc } = await import('../../src/main/automations/ipc')
  shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
  registerAutomationsIpc(() => null)
  stop = shell.stopSchedulerTicker
  await shell.whenSchedulerLoaded()
}

const needs = (): Promise<NeedsRow[]> => call<NeedsRow[]>('automations:needs')
const stored = async (): Promise<{ unmigrated?: { reason: string }[]; automations: unknown[] }> =>
  JSON.parse(await fs.readFile(path.join(h.userData, 'automations.json'), 'utf8'))

describe('in the app', () => {
  beforeEach(() => {
    h.userData = mkdtempSync(path.join(realTmpdir(), 'automations-unmigrated-'))
    h.shown = []
  })
  afterEach(() => {
    stop?.()
    stop = null
    rmSync(h.userData, { recursive: true, force: true })
  })

  it('counts broken and unreadable entries, never a retired steward', async () => {
    await boot({ version: 1, automations: [UNREADABLE], unmigrated: [BROKEN, STEWARD] })
    const rows = await needs()
    expect(rows.map((r) => r.id)).toEqual(['unmigrated'])
    expect(rows[0].text.params.n).toBe('2')
  })

  it('a retired steward alone is no row', async () => {
    await boot({ version: 1, automations: [], unmigrated: [STEWARD] })
    expect(await needs()).toEqual([])
  })

  it('Show file shows the old schedulers.json in the file manager', async () => {
    await boot({ version: 1, automations: [], unmigrated: [BROKEN] })
    expect(await call('automations:needsAct', { rowId: 'unmigrated', action: 'showFile' })).toEqual(
      { ok: true }
    )
    expect(h.shown).toEqual([path.join(h.userData, 'schedulers.json')])
  })

  it('Show file falls back to automations.json when there is no schedulers.json', async () => {
    await boot({ version: 1, automations: [UNREADABLE] }, false)
    await call('automations:needsAct', { rowId: 'unmigrated', action: 'showFile' })
    expect(h.shown).toEqual([path.join(h.userData, 'automations.json')])
  })

  it('Remove clears those entries, keeps the stewards boot still needs, and the row leaves', async () => {
    await boot({ version: 1, automations: [UNREADABLE], unmigrated: [BROKEN, STEWARD] })
    expect(
      await call('automations:needsAct', { rowId: 'unmigrated', action: 'removeUnmigrated' })
    ).toEqual({ ok: true })
    expect(await needs()).toEqual([])
    const file = await stored()
    expect(file.unmigrated?.map((e) => e.reason)).toEqual(['steward-retired'])
    expect(file.automations).toEqual([])
  })
})
