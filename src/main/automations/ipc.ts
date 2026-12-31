/**
 * Automations phase 3, S-3: the window's `automations:*` requests and the one push.
 *
 * Every write goes through the Scheduler shell, which owns the store and the ticks. Each project has
 * its own `nextRunAt`, computed here in main so the window never computes a time. Today's renderer
 * moves here in S-5.
 */

import { app, clipboard, ipcMain, shell, type BrowserWindow } from 'electron'
import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  automationDays,
  automationProjectState,
  workerWaitedFor,
  checkBotSandbox,
  deleteAutomation,
  dropAutomationDays,
  lastSandboxCheck,
  moveAutomationDays,
  onAutomationsChange,
  putAutomation,
  readAutomations,
  readBots,
  removeUnmigrated,
  rewriteAutomations,
  routineRefusals,
  runAutomationNow,
  stopAutomationRun,
  tryAgain,
  unmigratedNeed,
  WorkerNotFoundError
} from '../scheduler-shell'
import {
  choiceChanged,
  chooseFolder,
  movedFolders,
  refusalText as botRefusalText,
  missingCurl,
  onCurlChange,
  sandboxLine,
  sandboxText,
  type BotRefusal,
  type BotRefusalKey,
  type Place
} from '../bots/bot-sessions'
import type { Choice } from '../bots/bots-core'
import { loadRuns } from '../scheduler-store'
import { isProjectPath, needsPeople } from './events-core'
import { githubReader, type CollaboratorsRead } from './github-reader'
import type { Run } from '../scheduler-core'
import { publishNeedsRows } from '../your-move/source-automations'
import {
  needsRows,
  nextNeedsChangeAt,
  planNeedsAct,
  type NeedsAction,
  type NeedsActRequest,
  type NeedsInput,
  type NeedsRow,
  type WatchdogNeed,
  type WorkerNeedsOp
} from './needs-core'
import type { StoredAutomation } from './store'
import type { Bot, Run as AutomationRun } from './types'
import type { WorkerJob } from './jobs-types'
import { HHMM, isDayList, MAX_TIMES, storedInterval } from './times-core'
import { stillNamed } from './skills-core'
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
  /** stp-12: the skills the prompt names that did not stage here last time. Absent when none. */
  missingSkills?: string[]
  /**
   * Automations P8: the goal of the worker whose turn this routine of a bot waits for. `needsYou`: that worker
   * itself waits for an answer of the operator.
   */
  waitsFor?: { worker: string; needsYou: boolean }
}

/**
 * Automations P4: what the main screen draws, from the day counts in memory (never a run file).
 * `days` is 14 local days summed across projects, today last.
 */
export type AutomationView = StoredAutomation & {
  /**
   * Automations P4 S-6: epoch-ms the automation was last turned off, while it is off; the detail's
   * "Off since {date}". Absent while it is on, and on one turned off before the stamp existed.
   */
  offAt?: number
  projects: AutomationProject[]
  /** Automations P8: a bot's routine that does not start, and why, as a key of `automations.bot.*`. */
  blocked?: { key: BotRefusalKey; params: Record<string, string> }
  /** A bot's routine: its projects that are no longer the folder the operator chose, and where each leads. */
  moved?: Record<string, string>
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

function view(
  a: StoredAutomation,
  no?: BotRefusal,
  moved: Record<string, string> = {}
): AutomationView {
  const counted = automationDays(a.id)
  return {
    ...a,
    projects: a.folders.map((folder) => {
      const missingSkills =
        a.do.kind === 'prompt' ? stillNamed(a.do.prompt, a.perFolder[folder]?.missingSkills) : []
      const turn = workerWaitedFor(a, folder)
      return {
        folder,
        ...automationProjectState(a, folder),
        ...(turn ? { waitsFor: { worker: turn.goal, needsYou: turn.needsYou } } : {}),
        usefulThisWeek: counted.projects[folder]?.usefulThisWeek ?? 0,
        ...(missingSkills.length > 0 ? { missingSkills } : {})
      }
    }),
    ...(no ? { blocked: { key: no.key, params: no.params } } : {}),
    ...(Object.keys(moved).length > 0 ? { moved } : {}),
    days: counted.days,
    ...(counted.lastUsefulAt !== undefined ? { lastUsefulAt: counted.lastUsefulAt } : {}),
    usefulThisWeek: counted.usefulThisWeek
  }
}

async function list(): Promise<AutomationList> {
  const stored = await readBots()
  const { automations, readOnly } = stored
  const no = await routineRefusals(automations)
  const items = automations.map(async (a) => view(a, no.get(a.id), await movedFolders(stored, a)))
  return { items: await Promise.all(items), ...(readOnly ? { readOnly } : {}) }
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
    if (t.kind === 'interval' && t.days !== undefined && !isDayList(t.days)) {
      fail('an interval takes days, 1 to 7 distinct numbers from 0 (Sunday) to 6')
    }
    if (t.kind === 'file' && !isProjectPath(t.path)) {
      fail('a file trigger takes a relative path inside the project')
    }
    if (t.kind === 'times') {
      const at: unknown = t.at
      if (!Array.isArray(at) || at.length < 1 || at.length > MAX_TIMES) {
        fail(`a times trigger takes 1 to ${MAX_TIMES} times`)
      }
      if (!(at as unknown[]).every((x) => typeof x === 'string' && HHMM.test(x))) {
        fail('a time is written HH:MM')
      }
      const days: unknown = t.days
      const isDay = (d: unknown): boolean =>
        Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6
      if (
        !Array.isArray(days) ||
        days.length < 1 ||
        !days.every(isDay) ||
        new Set(days).size !== days.length
      ) {
        fail('a times trigger takes 1 to 7 different days, 0 (Sunday) to 6')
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
  // R-10: the form will not save Make changes on a trigger others can cause without its people.
  if (needsPeople(a)) {
    fail('TRIGGER_NEEDS_PEOPLE: Make changes on a trigger other people can cause needs its people')
  }
}

/** An automation as stored, with the turn-off stamp `ipc.ts` writes (the store keeps unknown keys). */
type StampedAutomation = StoredAutomation & { offAt?: number }

/**
 * Stamp when an automation is turned off (S-6: the detail's "Off since {date}"). Turned off now:
 * `offAt` is now. Still off: the stamp it had, or none for one turned off before stamps existed
 * (the detail then falls back to its last run). On: no stamp.
 */
export function stampOff(
  prev: StoredAutomation | undefined,
  next: StoredAutomation,
  now = Date.now()
): StoredAutomation {
  const out: StampedAutomation = { ...next }
  delete out.offAt
  if (next.enabled) return out
  const had = prev && !prev.enabled ? (prev as StampedAutomation).offAt : now
  if (typeof had === 'number' && Number.isFinite(had)) out.offAt = had
  return out
}

/** The stored automation with the draft's own fields over it. Throws when it is not valid. */
export function mergeAutomation(
  prev: StoredAutomation | undefined,
  draft: Record<string, unknown>,
  id: string
): StoredAutomation {
  const set = Object.fromEntries(
    DRAFT_KEYS.filter((k) => draft[k] !== undefined).map((k) => [k, draft[k]])
  )
  // Automations P8: a routine is its bot's from its first save, and no later one changes that.
  if (prev) delete set.ownerBot
  else if (set.ownerBot !== undefined && typeof set.ownerBot !== 'string') {
    throw new AutomationInvalidError('an owner is a bot')
  }
  const next = {
    ...(prev ?? {
      name: '',
      enabled: false,
      subject: set.ownerBot ? 'personal' : 'upkeep',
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
  // An every-day interval stores no days, so a file from before days existed is written unchanged.
  const triggers = next.triggers.map((t) => (t.kind === 'interval' ? storedInterval(t) : t))
  return stampOff(prev, { ...next, triggers })
}

/** Nothing was saved: these projects are links, and lead there. The save goes through with the same `links` in it. */
export interface LinkedProjects {
  links: Record<string, string>
}

/**
 * Where the projects lead that the operator chooses in this save, for a routine of a general bot: the ones it did not
 * have, and the ones the draft names in `chosen`. One with a link on the way counts only when the draft has in `links`
 * where the form said that it leads. Throws the reason why one is no choice. The projects of an ordinary automation
 * are names only.
 */
async function choiceOf(
  id: string,
  draft: Record<string, unknown>
): Promise<Choice | LinkedProjects | undefined> {
  const { automations, bots } = await readBots()
  const prev = automations.find((a) => a.id === id)
  const bot = bots.find((b) => b.id === (prev?.ownerBot ?? draft.ownerBot))
  if (!bot || bot.home === 'repo' || !Array.isArray(draft.folders)) return undefined
  const again = Array.isArray(draft.chosen) ? draft.chosen.filter((f) => typeof f === 'string') : []
  const shown = isObject(draft.links) ? draft.links : {}
  const folders: Record<string, string | undefined> = {}
  const links: Record<string, string> = {}
  for (const f of draft.folders) {
    if (typeof f !== 'string' || (prev?.folders.includes(f) && !again.includes(f))) continue
    const { real, linked } = await placeOfChoice(bot, f)
    if (linked && real !== undefined && real !== shown[f]) links[f] = real
    else if (!linked && shown[f] !== undefined)
      throw new Error(botRefusalText(choiceChanged(bot, f)))
    folders[f] = real
  }
  return Object.keys(links).length > 0 ? { links } : { folders, again }
}

async function placeOfChoice(bot: Pick<Bot, 'name'>, folder: string): Promise<Place> {
  const place = await chooseFolder(bot, folder)
  if ('ok' in place) throw new Error(botRefusalText(place))
  return place
}

/** The same for **Choose folder** in Needs you, which has no form to show in where a link leads. */
async function plainChoice(bot: Pick<Bot, 'name'>, folder: string): Promise<Choice> {
  const { real, linked } = await placeOfChoice(bot, folder)
  if (linked)
    throw new Error(
      `${folder} is a link to ${real}. Choose that folder, or add this one in the form.`
    )
  return { folders: { [folder]: real } }
}

async function save(draft: unknown): Promise<AutomationView | LinkedProjects> {
  if (!isObject(draft)) throw new AutomationInvalidError('not an automation')
  const id = typeof draft.id === 'string' && draft.id.length > 0 ? draft.id : randomUUID()
  const choice = await choiceOf(id, draft)
  if (choice && 'links' in choice) return choice
  await putAutomation(id, (prev) => mergeAutomation(prev, draft, id), choice)
  return (await get(id)) as AutomationView
}

async function setEnabled(id: string, enabled: boolean): Promise<AutomationView> {
  await putAutomation(id, (prev) => {
    if (!prev) throw new WorkerNotFoundError(id)
    return stampOff(prev, { ...prev, enabled })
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

// ---------------------------------------------------------------------------
// Automations P4 S-3: Needs you
// ---------------------------------------------------------------------------

/** Phase 2's offer, as `scheduler-ipc.ts` serves it: open while not answered and some are left. */
export interface WatchdogNeeds {
  need(): Promise<WatchdogNeed | null>
  /** Keep them: the offer's own answer. */
  keep(): Promise<void>
}

/** The workers behind Needs you (Automations P6). `jobs-ipc.ts` supplies them once it is up. */
export interface WorkerNeeds {
  list(): Promise<readonly WorkerJob[]>
  /** Resolves to the engine's refusal code, or nothing when it did it. */
  act(id: string, op: WorkerNeedsOp, yes?: boolean): Promise<string | void>
}

/** What `automations:needsAct` answers. `command` is the one Copy command copied. */
export type NeedsActResult = { ok: true; command?: string } | { ok: false; error: string }

const NEEDS_ACTIONS: readonly NeedsAction[] = [
  'open',
  'copyCommand',
  'tryAgain',
  'chooseFolder',
  'removeHere',
  'keep',
  'review',
  'showFile',
  'removeUnmigrated',
  'runAll',
  'onlyNewest',
  'answer',
  'reviewPrompt',
  'extend',
  'confirmNo',
  'confirmYes'
]

let watchdogNeeds: WatchdogNeeds | null = null
let needsWindow: (() => BrowserWindow | null) | null = null
let needsTimer: ReturnType<typeof setTimeout> | null = null
/** Wakes the push when a row turns on the clock alone (a transient pause turning 24 hours old). */
let needsWake: ReturnType<typeof setTimeout> | null = null
/** What Your move was last told; null until the first rows, which it always gets. */
let needsPublished: string | null = null
/** What the window was last sent. It reads the rows when it opens, so it starts with none. */
let needsSent = '[]'

let workerNeeds: WorkerNeeds | null = null

/** `jobs-ipc.ts` hands over the workers; the rows follow at once. */
export function setWorkerNeeds(w: WorkerNeeds | null): void {
  workerNeeds = w
  refreshNeeds()
}

/** `scheduler-ipc.ts` hands over the offer; the rows follow at once. */
export function setWatchdogNeeds(w: WatchdogNeeds | null): void {
  watchdogNeeds = w
  refreshNeeds()
}

/** What the last check of the sandbox leaves the operator to do. */
function sandboxAdvice(): NeedsInput['sandbox'] {
  const check = lastSandboxCheck()
  if (!check || check.ok) return undefined
  const line = sandboxLine(check.why, check.command)
  if (!line) return undefined
  return {
    note: { key: `automations.bot.${line.key}`, params: line.params },
    english: sandboxText(line),
    ...(check.command ? { command: check.command } : {})
  }
}

async function needsInput(): Promise<NeedsInput<StoredAutomation> & { now: number }> {
  const { automations, bots, botProposals } = await readBots()
  const watchdogs = watchdogNeeds ? await watchdogNeeds.need().catch(() => null) : null
  const owed = await unmigratedNeed()
  // The old file's time orders the row; read only when there is a row to order.
  const unmigrated = owed ? { ...owed, since: await oldFileTime() } : null
  const workers = workerNeeds ? await workerNeeds.list().catch(() => []) : []
  return {
    automations,
    bots,
    proposals: botProposals,
    sandbox: sandboxAdvice(),
    noCurl: await missingCurl(),
    watchdogs,
    unmigrated,
    workers,
    now: Date.now()
  }
}

/**
 * The file **Show file** shows (stp-12 delta 1): the old `schedulers.json`, which the migration
 * read and never writes; without it (entries only `automations.json` could not read), that file.
 */
function oldEntriesFile(): string {
  const old = join(app.getPath('userData'), 'schedulers.json')
  return existsSync(old) ? old : join(app.getPath('userData'), 'automations.json')
}

async function oldFileTime(): Promise<number> {
  return stat(oldEntriesFile()).then(
    (s) => s.mtimeMs,
    () => 0
  )
}

/** The longest a wake waits: `setTimeout` overflows past about 24.8 days. */
const MAX_WAKE_MS = 24 * 60 * 60_000

/**
 * Look again when the next clock row is due (mission step stp-12). One timer at most; none when no
 * pause waits on the clock, so a quiet screen schedules nothing.
 */
function wakeNeedsAt(at: number | undefined, now: number): void {
  if (needsWake) clearTimeout(needsWake)
  needsWake = null
  if (at === undefined) return
  needsWake = setTimeout(
    () => {
      needsWake = null
      refreshNeeds()
    },
    Math.min(Math.max(at - now, 0), MAX_WAKE_MS)
  )
  needsWake.unref?.()
}

/** The rows as they are now. */
export async function currentNeeds(): Promise<NeedsRow[]> {
  return needsRows(await needsInput())
}

/**
 * The rows may have changed: at most once every 250 ms, push them to the window and to Your move
 * when they did. A no-op until the channels are registered.
 */
export function refreshNeeds(): void {
  if (!needsWindow || needsTimer) return
  needsTimer = setTimeout(() => {
    // Cleared before the read, so a change that lands during it schedules the next push.
    needsTimer = null
    void needsInput()
      .then((input) => {
        const rows = needsRows(input)
        wakeNeedsAt(nextNeedsChangeAt(input, input.now), input.now)
        const said = JSON.stringify(rows)
        if (said !== needsPublished) {
          needsPublished = said
          publishNeedsRows(rows)
        }
        if (said === needsSent) return
        const win = needsWindow?.()
        if (!win || win.isDestroyed()) return
        needsSent = said
        win.webContents.send('automations:needsChanged', rows)
      })
      .catch((e) => console.error(`[automations] needs not read: ${(e as Error).message}`))
  }, PUSH_EVERY_MS)
  needsTimer.unref?.()
}

function parseNeedsAct(raw: unknown): NeedsActRequest | null {
  if (!isObject(raw)) return null
  const { rowId, action, folder } = raw
  if (typeof rowId !== 'string' || rowId.length === 0) return null
  if (!NEEDS_ACTIONS.includes(action as NeedsAction)) return null
  return {
    rowId,
    action: action as NeedsAction,
    ...(typeof folder === 'string' ? { folder } : {})
  }
}

const codeOf = (e: unknown): string => {
  const code = (e as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : (e as Error)?.message || String(e)
}

/** One Needs you button, decided by `needs-core` on the rows as they are now. */
export async function needsAct(raw: unknown): Promise<NeedsActResult> {
  const req = parseNeedsAct(raw)
  if (!req) return { ok: false, error: 'BAD_REQUEST' }
  try {
    const input = await needsInput()
    const plan = planNeedsAct(input, req)
    if ('error' in plan) return { ok: false, error: plan.error }
    let out: NeedsActResult = { ok: true }
    if ('tryAgain' in plan) {
      for (const id of plan.tryAgain) await tryAgain(id)
      for (const id of plan.workers ?? []) {
        const refused = await workerNeeds?.act(id, 'wakeNow')
        if (refused) out = { ok: false, error: refused }
      }
    } else if ('write' in plan) {
      // Decided again on the committed state, so a write that landed meanwhile is not undone.
      let written: string[] = []
      // P8: **Choose folder** is a choice of the operator's, for a bot's routine too.
      const picks = req.action === 'chooseFolder' ? req.folder : undefined
      const owner = input.bots?.find((b) => plan.write.some((a) => a.ownerBot === b.id))
      const choice = picks !== undefined && owner ? await plainChoice(owner, picks) : undefined
      await rewriteAutomations((automations) => {
        const again = planNeedsAct({ automations, watchdogs: input.watchdogs, now: input.now }, req)
        const write = 'write' in again ? again.write : []
        written = write.map((a) => a.id)
        return write
      }, choice)
      // P8: a routine of a repo bot stays in its project (`applyRoutineRules`), and so do its counts.
      const from = needsRows(input).find((r) => r.id === req.rowId)?.folder
      const stay = (await readAutomations()).automations.filter((a) =>
        a.folders.includes(from ?? '')
      )
      written = written.filter((id) => !stay.some((a) => a.id === id))
      // Automations P4 (AC-6): the day counts follow the folder. Choose folder moves the gone
      // project's counts to the picked folder; Remove it here drops them. Only for the automations
      // the write changed: one whose last folder it is keeps both its folder and its counts.
      const gone = needsRows(input).find((r) => r.id === req.rowId)?.folder
      if (gone && req.action === 'chooseFolder' && req.folder) {
        moveAutomationDays(gone, req.folder, written)
      } else if (gone && req.action === 'removeHere') {
        for (const id of written) dropAutomationDays(id, gone)
      }
    } else if ('worker' in plan) {
      const { id, op, yes } = plan.worker
      const refused = await workerNeeds?.act(id, op, yes)
      if (refused) out = { ok: false, error: refused }
    } else if ('showFile' in plan) {
      shell.showItemInFolder(oldEntriesFile())
    } else if ('removeUnmigrated' in plan) {
      await removeUnmigrated()
    } else if ('copy' in plan) {
      clipboard.writeText(plan.copy)
      out = { ok: true, command: plan.copy }
    } else if (watchdogNeeds) {
      await watchdogNeeds.keep()
    }
    refreshNeeds()
    return out
  } catch (e) {
    return { ok: false, error: codeOf(e) }
  }
}

/**
 * `remove_folder`: removing a folder a folder-gone row names does what that row's Remove it here
 * does. Answers whether it did. Nothing happens before the channels are registered.
 */
export async function removeGoneFolder(spellings: readonly string[]): Promise<boolean> {
  if (!needsWindow) return false
  const rows = await currentNeeds()
  let removed = false
  for (const folder of new Set(spellings)) {
    const row = rows.find((r) => r.id === `folder-gone:${folder}`)
    if (!row?.actions.includes('removeHere')) continue
    const res = await needsAct({ rowId: row.id, action: 'removeHere' })
    removed ||= res.ok
  }
  return removed
}

// ---------------------------------------------------------------------------
// Automations P4 S-6: the project detail's runs
// ---------------------------------------------------------------------------

/** The most days `automations:projectRuns` reads back: the day counts keep 14. */
const MAX_PROJECT_DAYS = 14

/** Local midnight `days - 1` days before the one `now` falls in: today and the days before it. */
function sinceLocalDays(now: number, days: number): number {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - (days - 1))
  return d.getTime()
}

/**
 * What happened in one project: the runs of every automation that has it, started in the last
 * `sinceDays` local days (today and the days before it), newest first. A run names its project;
 * one from before runs did is counted only for an automation whose only project this is. Each run
 * file holds the last 200 runs, so this shows what they cover.
 */
export async function projectRuns(
  folder: unknown,
  sinceDays: unknown,
  now = Date.now()
): Promise<AutomationRun[]> {
  if (typeof folder !== 'string' || folder.length === 0) {
    throw new AutomationInvalidError('a project is a folder')
  }
  const days = Number(sinceDays)
  if (!Number.isInteger(days) || days < 1 || days > MAX_PROJECT_DAYS) {
    throw new AutomationInvalidError(`1 to ${MAX_PROJECT_DAYS} days`)
  }
  const since = sinceLocalDays(now, days)
  const { automations } = await readAutomations()
  const here = automations.filter((a) => a.folders.includes(folder))
  const read = await Promise.all(
    here.map(async (a) => {
      const only = a.folders.length === 1
      const runs = (await loadRuns(a.id)) as AutomationRun[]
      return runs.filter(
        (r) => r.startedAt >= since && (r.folder === folder || (r.folder === undefined && only))
      )
    })
  )
  return read.flat().sort((x, y) => y.startedAt - x.startedAt)
}

const optionalFolder = (folder: unknown): string | undefined =>
  typeof folder === 'string' && folder.length > 0 ? folder : undefined

/** Call once at boot, after `registerScheduler`. */
export function registerAutomationsIpc(getWindow: () => BrowserWindow | null): void {
  // What the window holds, by id: filled by every read it makes and by every push. An automation it
  // read at boot and that is deleted before the first push is still known here, so `removed` names it.
  const sent = new Map<string, string>()
  ipcMain.handle('automations:list', async () => {
    // The screen opens: a bot's routine may be held, or free again.
    void checkBotSandbox().catch((e) => console.warn('[bots] the sandbox was not checked', e))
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
  ipcMain.handle('automations:projectRuns', (_e, folder: unknown, sinceDays: unknown) =>
    projectRuns(folder, sinceDays)
  )
  pushChanges(getWindow, sent)
  ipcMain.handle('automations:needs', (): Promise<NeedsRow[]> => currentNeeds())
  ipcMain.handle('automations:needsAct', (_e, req: unknown) => needsAct(req))
  // P5 S-5 (R-10, D-12): the people picker offers the project's collaborators with push, read
  // through the shared reader (consumer `automations`, cached a day).
  ipcMain.handle('automations:collaborators', (_e, folder: unknown): Promise<CollaboratorsRead> =>
    typeof folder === 'string' && folder.length > 0
      ? githubReader.collaborators(folder)
      : Promise.resolve({ status: 'failed', logins: [] })
  )
  needsWindow = getWindow
  needsPublished = null
  needsSent = '[]'
  onAutomationsChange(refreshNeeds)
  onCurlChange(refreshNeeds)
  refreshNeeds()
}
