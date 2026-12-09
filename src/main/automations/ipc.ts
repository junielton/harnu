/**
 * Automations phase 3, S-3: the window's `automations:*` requests and the one push.
 *
 * Every write goes through the Scheduler shell, which owns the store and the ticks. Each project has
 * its own `nextRunAt`, computed here in main so the window never computes a time. Today's renderer
 * moves here in S-5.
 */

import { ipcMain, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import {
  automationDays,
  automationProjectState,
  deleteAutomation,
  onAutomationsChange,
  putAutomation,
  readAutomations,
  runAutomationNow,
  stopAutomationRun,
  WorkerNotFoundError
} from '../scheduler-shell'
import { loadRuns } from '../scheduler-store'
import type { Run } from '../scheduler-core'
import type { StoredAutomation } from './store'
import { HHMM, MAX_TIMES } from './times-core'
import { msUntilLocalMidnight, type DaySummary } from './day-counts'

export interface AutomationProject {
  folder: string
  /** Epoch-ms; `0` means on the next beat. Absent when nothing is scheduled. */
  nextRunAt?: number
  running: boolean
  /**
   * Automations P4: useful runs in this project, today and the 6 days before. Main always sets it;
   * optional so a placeholder row the window builds before the next push still type-checks.
   */
  usefulThisWeek?: number
}

/**
 * Automations P4: what the main screen draws, from the day counts in memory (never a run file).
 * `days` is 14 local days summed across projects, today last.
 */
export type AutomationView = StoredAutomation & {
  projects: AutomationProject[]
  days: DaySummary['days']
  lastUsefulAt?: number
  usefulThisWeek: number
}

export interface AutomationList {
  items: AutomationView[]
  /** Why every save is refused, when it is. */
  readOnly?: string
}

/** The push: only what differs from the last one. */
export interface AutomationsChange {
  items: AutomationView[]
  removed: string[]
}

const PUSH_EVERY_MS = 250

function view(a: StoredAutomation): AutomationView {
  const counted = automationDays(a.id)
  return {
    ...a,
    projects: a.folders.map((folder) => ({
      folder,
      ...automationProjectState(a, folder),
      usefulThisWeek: counted.projects[folder]?.usefulThisWeek ?? 0
    })),
    days: counted.days,
    ...(counted.lastUsefulAt !== undefined ? { lastUsefulAt: counted.lastUsefulAt } : {}),
    usefulThisWeek: counted.usefulThisWeek
  }
}

async function list(): Promise<AutomationList> {
  const { automations, readOnly } = await readAutomations()
  return { items: automations.map(view), ...(readOnly ? { readOnly } : {}) }
}

async function get(id: string): Promise<AutomationView | null> {
  return (await list()).items.find((a) => a.id === id) ?? null
}

/** What a draft may set. Origin, per-project state and the pin are never the window's to write. */
const DRAFT_KEYS = [
  'name',
  'enabled',
  'subject',
  'triggers',
  'conditions',
  'do',
  'folders',
  'mode',
  'model',
  'effort',
  'timeoutSeconds',
  'carryLastResult',
  'allowNetwork',
  'systemPrompt',
  'ifMissed',
  'runOnBoot',
  'notifyOn',
  'ownerBot'
] as const

const TRIGGER_KINDS = ['interval', 'times', 'pr', 'issue', 'session', 'mission', 'card', 'file']

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

class AutomationInvalidError extends Error {
  readonly code = 'AUTOMATION_INVALID'

  constructor(what: string) {
    super(`AUTOMATION_INVALID: ${what}`)
  }
}

function assertValid(a: StoredAutomation): void {
  const fail = (what: string): never => {
    throw new AutomationInvalidError(what)
  }
  if (typeof a.name !== 'string') fail('a name is text')
  const { triggers, conditions, folders } = a
  if (!Array.isArray(triggers) || triggers.length < 1 || triggers.length > 5) {
    fail('1 to 5 triggers')
  }
  for (const t of triggers) {
    if (!isObject(t) || !TRIGGER_KINDS.includes(String(t.kind))) fail('unknown trigger')
    if (t.kind === 'interval' && !(Number.isFinite(t.everyMinutes) && t.everyMinutes >= 1)) {
      fail('an interval is 1 minute or more')
    }
    if (t.kind === 'times') {
      const at: unknown = t.at
      if (!Array.isArray(at) || at.length < 1 || at.length > MAX_TIMES) {
        fail(`a times trigger takes 1 to ${MAX_TIMES} times`)
      }
      if (!(at as unknown[]).every((x) => typeof x === 'string' && HHMM.test(x))) {
        fail('a time is written HH:MM')
      }
    }
  }
  if (!Array.isArray(conditions) || conditions.length > 8 || !conditions.every(isObject)) {
    fail('0 to 8 conditions')
  }
  if (!Array.isArray(folders) || folders.length < 1 || folders.length > 20) fail('1 to 20 projects')
  if (!folders.every((f) => typeof f === 'string' && f.length > 0)) fail('a project is a folder')
  if (new Set(folders).size !== folders.length) fail('each project once')
  const what: unknown = a.do
  const valid =
    isObject(what) &&
    ((what.kind === 'prompt' && typeof what.prompt === 'string') || what.kind === 'worker')
  if (!valid) fail('nothing to do')
  if (a.mode !== 'observe' && a.mode !== 'act') fail('mode is observe or act')
}

/** The stored automation with the draft's own fields over it. */
function merge(
  prev: StoredAutomation | undefined,
  draft: Record<string, unknown>,
  id: string
): StoredAutomation {
  const set = Object.fromEntries(
    DRAFT_KEYS.filter((k) => draft[k] !== undefined).map((k) => [k, draft[k]])
  )
  const next = {
    ...(prev ?? {
      name: '',
      enabled: false,
      subject: 'upkeep',
      origin: { by: 'operator' },
      conditions: [],
      mode: 'observe',
      model: 'haiku',
      effort: 'low',
      timeoutSeconds: 300,
      carryLastResult: false,
      allowNetwork: false,
      ifMissed: 'skip',
      runOnBoot: false,
      notifyOn: 'silent',
      perFolder: {}
    }),
    ...set,
    id
  } as StoredAutomation
  assertValid(next)
  return next
}

async function save(draft: unknown): Promise<AutomationView> {
  if (!isObject(draft)) throw new AutomationInvalidError('not an automation')
  const id = typeof draft.id === 'string' && draft.id.length > 0 ? draft.id : randomUUID()
  await putAutomation(id, (prev) => merge(prev, draft, id))
  return (await get(id)) as AutomationView
}

async function setEnabled(id: string, enabled: boolean): Promise<AutomationView> {
  await putAutomation(id, (prev) => {
    if (!prev) throw new WorkerNotFoundError(id)
    return { ...prev, enabled }
  })
  return (await get(id)) as AutomationView
}

/** At most one push every 250 ms, carrying only the automations that changed. */
function pushChanges(getWindow: () => BrowserWindow | null, sent: Map<string, string>): void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = async (): Promise<void> => {
    // Cleared before the read, so a change that lands during it schedules the next push.
    timer = null
    const { items } = await list()
    const changed = items.filter((a) => sent.get(a.id) !== JSON.stringify(a))
    const ids = new Set(items.map((a) => a.id))
    const removed = [...sent.keys()].filter((id) => !ids.has(id))
    if (changed.length === 0 && removed.length === 0) return
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    for (const a of changed) sent.set(a.id, JSON.stringify(a))
    for (const id of removed) sent.delete(id)
    const change: AutomationsChange = { items: changed, removed }
    win.webContents.send('automations:changed', change)
  }
  const schedule = (): void => {
    timer ??= setTimeout(() => void flush(), PUSH_EVERY_MS)
  }
  onAutomationsChange(schedule)
  // Automations P4: the bars move to the new day at local midnight, in one push (each `days`
  // names its dates, so every automation differs from what the window holds).
  const atMidnight = (): void => {
    const t = setTimeout(() => {
      schedule()
      atMidnight()
    }, msUntilLocalMidnight(Date.now()))
    t.unref?.()
  }
  atMidnight()
}

const optionalFolder = (folder: unknown): string | undefined =>
  typeof folder === 'string' && folder.length > 0 ? folder : undefined

/** Call once at boot, after `registerScheduler`. */
export function registerAutomationsIpc(getWindow: () => BrowserWindow | null): void {
  // What the window holds, by id: filled by every read it makes and by every push. An automation it
  // read at boot and that is deleted before the first push is still known here, so `removed` names it.
  const sent = new Map<string, string>()
  ipcMain.handle('automations:list', async () => {
    const read = await list()
    for (const a of read.items) sent.set(a.id, JSON.stringify(a))
    return read
  })
  ipcMain.handle('automations:get', (_e, id: string) => get(id))
  ipcMain.handle('automations:save', (_e, draft: unknown) => save(draft))
  ipcMain.handle('automations:delete', (_e, id: string) => deleteAutomation(id))
  ipcMain.handle('automations:setEnabled', (_e, id: string, enabled: unknown) =>
    setEnabled(id, enabled === true)
  )
  ipcMain.handle('automations:runNow', (_e, id: string, folder?: unknown) =>
    runAutomationNow(id, optionalFolder(folder))
  )
  ipcMain.handle('automations:stopRun', (_e, id: string, folder?: unknown) =>
    stopAutomationRun(id, optionalFolder(folder))
  )
  ipcMain.handle('automations:runs', (_e, id: string): Promise<Run[]> => loadRuns(id))
  pushChanges(getWindow, sent)
}
