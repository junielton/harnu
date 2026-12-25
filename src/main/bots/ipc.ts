/**
 * Automations P8 S-2: the window's `bots:*` requests and their push (contracts §2).
 *
 * A bot and its routines change in one write of the automations store (`transactBots`).
 * `bots:proposal` comes with its own slice.
 */

import { ipcMain, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import * as path from 'node:path'
import { mergeAutomation, stampOff } from '../automations/ipc'
import type { StoredAutomation } from '../automations/store'
import type { Bot, BotProposal, Run } from '../automations/types'
import { setBotHomes } from '../markdown-read'
import {
  liveStarts,
  isAutomationsReadOnly,
  onAutomationsChange,
  readBots,
  transactBots
} from '../scheduler-shell'
import { loadRuns } from '../scheduler-store'
import { openTalk, sandboxLine, type BotLine } from './bot-sessions'
import {
  botHome,
  lastUseful,
  NAME_LIMIT,
  parseProposal,
  PROPOSAL_LIMIT,
  PROPOSALS_READ,
  slugOf,
  todayRows,
  WHO_LIMIT,
  type TodayRow
} from './bots-core'
import { createHome, generalHome, readBotHome, readInHome, saveHome } from './files'

export type BotField = 'name' | 'home' | 'who' | 'routines' | 'connectors'
/** `error` is a key of `automations.bot.*`; for `routines`, the sentence the automation save gives. */
export type BotRefusal = {
  ok: false
  field?: BotField
  error: string
  /** `bots:talk` only: what fills the sentence of `error`, and a second line. */
  params?: Record<string, string>
  more?: BotLine
}
/** An opened Talk: the window starts a new session with this id in this folder. */
export interface BotTalk {
  ok: true
  folder: string
  sessionId: string
  /** `talkReadOnly`, a key of `automations.bot.*`, with what fills it and a second line. */
  notice?: string
  params?: Record<string, string>
  more?: BotLine
}

export interface BotRow {
  bot: Bot
  /** The home on disk. */
  path: string
  /** Automation ids; the automations store has the rest. */
  routines: string[]
  today: TodayRow[]
  lastUseful?: { at: number; line: string }
  notes: number
  journalDays: number
  /** Open, moved and unfit. */
  proposals: BotProposal[]
  /** Proposal files that break a rule. */
  unread: number
  blocked?: 'badHome' | 'homeGone' | 'homeFailed' | 'storeUnread'
}

/** What the automation dialog sends to create an automation, without folder and owner. */
export type RoutineDraft = Partial<Omit<StoredAutomation, 'id' | 'folders' | 'ownerBot'>>

export interface BotDraft {
  id?: string
  name: string
  home: 'general' | 'repo'
  folder?: string
  /** The text of `bot.md`. An edit leaves it out when the operator did not change it. */
  who?: string
  connectors: string[]
  newRoutines: RoutineDraft[]
}

export type BotSaved = { ok: true; row: BotRow }

const refuse = (error: string, field?: BotField): BotRefusal => ({
  ok: false,
  ...(field ? { field } : {}),
  error
})

/** The most `bots:get` reads of a `bot.md` edited by hand. */
const WHOLE_FILE = 2 * 1024 * 1024
const PUSH_EVERY_MS = 250

type Stored = Awaited<ReturnType<typeof readBots>>

async function rowOf(bot: Bot, stored: Stored): Promise<BotRow> {
  const home = botHome(bot)
  const mine = stored.automations.filter((a) => a.ownerBot === bot.id)
  const runs = new Map(
    await Promise.all(mine.map(async (a) => [a.id, (await loadRuns(a.id)) as Run[]] as const))
  )
  const found = await readBotHome(bot)
  const files = found.ok ? found : { notes: [], journal: [], proposals: [] }
  // One at a time: a bot can leave any number of files there. What is not read counts as unread.
  let unread = Math.max(files.proposals.length - PROPOSALS_READ, 0)
  for (const f of files.proposals.slice(0, PROPOSALS_READ)) {
    const file = path.join(home, 'proposals', f)
    const text = (await readInHome(home, file, PROPOSAL_LIMIT + 1).catch(() => null)) ?? ''
    if (Buffer.byteLength(text) > PROPOSAL_LIMIT || parseProposal(text) === null) unread++
  }
  const useful = lastUseful([...runs.values()].flat())
  const blocked = stored.readOnly ? 'storeUnread' : found.ok ? undefined : found.error
  return {
    bot,
    path: home,
    routines: mine.map((a) => a.id),
    today: todayRows({
      routines: mine,
      runsOf: (id) => runs.get(id) ?? [],
      liveOf: liveStarts,
      now: Date.now(),
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone
    }),
    ...(useful ? { lastUseful: useful } : {}),
    notes: files.notes.length,
    journalDays: files.journal.length,
    proposals: stored.botProposals.filter(
      (p) => p.botId === bot.id && ['open', 'moved', 'unfit'].includes(p.state)
    ),
    unread,
    ...(blocked ? { blocked } : {})
  }
}

async function list(): Promise<BotRow[]> {
  const stored = await readBots()
  return Promise.all(stored.bots.map((b) => rowOf(b, stored)))
}

async function get(id: unknown): Promise<{ row: BotRow; who: string } | BotRefusal> {
  const stored = await readBots()
  const bot = stored.bots.find((b) => b.id === id)
  if (!bot) return refuse('gone')
  const row = await rowOf(bot, stored)
  const rules = path.join(row.path, 'bot.md')
  const who = await readInHome(row.path, rules, WHOLE_FILE).catch(() => null)
  return { row, who: who ?? '' }
}

const isFolder = (p: string): Promise<boolean> =>
  stat(p).then(
    (s) => s.isDirectory(),
    () => false
  )

/** The bot a draft makes, or why it cannot be one. Nothing is written. */
async function botFrom(d: BotDraft, bots: readonly Bot[]): Promise<Bot | BotRefusal> {
  const name = typeof d.name === 'string' ? d.name.trim() : ''
  if (name.length < 1 || name.length > NAME_LIMIT) return refuse('needName', 'name')
  const prev = d.id === undefined ? undefined : bots.find((b) => b.id === d.id)
  if (d.id !== undefined && !prev) return refuse('gone')
  if (d.who !== undefined || !prev) {
    const who = typeof d.who === 'string' ? d.who : ''
    if (who.trim() === '' || Buffer.byteLength(who, 'utf8') > WHO_LIMIT) {
      return refuse('needWho', 'who')
    }
  }
  if (d.home !== 'general' && d.home !== 'repo') return refuse('homeFailed', 'home')
  const slug = slugOf(name)
  // The place and the slug of a bot that exists never change.
  let place: Pick<Bot, 'home' | 'folder'>
  if (prev) {
    const { home, folder } = prev
    place = { home, folder: home === 'general' ? generalHome(slug) : folder }
  } else if (d.home === 'repo') {
    const folder = typeof d.folder === 'string' ? d.folder : ''
    if (!path.isAbsolute(folder) || !(await isFolder(folder))) return refuse('homeFailed', 'home')
    place = { home: 'repo', folder: path.resolve(folder) }
  } else place = { home: 'general', folder: generalHome(slug) }

  const wanted = botHome({ ...place, slug })
  if (bots.some((b) => b.id !== prev?.id && botHome(b) === wanted)) {
    return refuse('nameTaken', 'name')
  }
  return prev ? { ...prev, name } : { id: randomUUID(), name, ...place, slug, connectors: [] }
}

const isRefusal = (x: Bot | BotRefusal): x is BotRefusal => 'ok' in x

async function save(raw: unknown): Promise<BotSaved | BotRefusal> {
  const d = (raw ?? {}) as BotDraft
  const { bots, readOnly } = await readBots()
  if (readOnly) return refuse('storeUnread')
  const bot = await botFrom(d, bots)
  if (isRefusal(bot)) return bot
  const home = botHome(bot)

  if (!Array.isArray(d.newRoutines)) {
    return refuse('AUTOMATION_INVALID: new routines are a list', 'routines')
  }
  let routines: StoredAutomation[]
  try {
    routines = d.newRoutines.map((r) =>
      mergeAutomation(undefined, { ...r, folders: [home], ownerBot: bot.id }, randomUUID())
    )
  } catch (e) {
    return refuse((e as Error).message, 'routines')
  }

  let undo = async (): Promise<void> => {}
  if (d.id === undefined) {
    const made = await createHome(home, d.who as string)
    if (!made.ok) return refuse(made.error, made.error === 'homeTaken' ? 'name' : 'home')
    undo = made.undo
  } else {
    // A home can be made again; the project it is in cannot.
    if (bot.home === 'repo' && !(await isFolder(bot.folder))) return refuse('homeFailed', 'home')
    const saved = await saveHome(home, d.who)
    if (!saved.ok) return refuse(saved.error, 'home')
  }

  try {
    await transactBots((s) => {
      const had = s.bots ?? []
      return {
        next: {
          ...s,
          bots: d.id === undefined ? [...had, bot] : had.map((b) => (b.id === bot.id ? bot : b)),
          automations: [...s.automations, ...routines]
        },
        result: null
      }
    })
  } catch (e) {
    await undo()
    if (isAutomationsReadOnly(e)) return refuse('storeUnread')
    throw e
  }
  return { ok: true, row: await rowOf(bot, await readBots()) }
}

/** Take a bot off the list: its routines turn off and stay its own, and its folder stays. */
async function remove(id: unknown): Promise<{ ok: true } | BotRefusal> {
  if ((await readBots()).readOnly) return refuse('storeUnread')
  const found = await transactBots((s) => {
    const bots = s.bots ?? []
    if (!bots.some((b) => b.id === id)) return { next: s, result: false }
    return {
      next: {
        ...s,
        bots: bots.filter((b) => b.id !== id),
        ...(s.botProposals ? { botProposals: s.botProposals.filter((p) => p.botId !== id) } : {}),
        automations: s.automations.map((a) =>
          a.ownerBot === id && a.enabled ? stampOff(a, { ...a, enabled: false }) : a
        )
      },
      result: true
    }
  })
  return found ? { ok: true } : refuse('gone')
}

/** Open a session with a bot (contracts §2): its record is written, and nothing has started yet. */
async function talk(id: unknown): Promise<BotTalk | BotRefusal> {
  const opened = await openTalk(String(id))
  const sandbox = opened.ok ? opened.ready.sandbox : opened.sandbox
  const line = sandbox && sandboxLine(sandbox.why, sandbox.command)
  const more = line ? { more: line } : {}
  if (!opened.ok) return { ok: false, error: opened.key, params: opened.params, ...more }
  const { folder, sessionId, ready } = opened
  return {
    ok: true,
    folder,
    sessionId,
    ...(ready.column === 'talk-no-sandbox'
      ? { notice: 'talkReadOnly', params: { bot: ready.bot.name }, ...more }
      : {})
  }
}

/** One save or removal at a time: a save looks at the store, then at the disk, then writes both. */
let queue: Promise<unknown> = Promise.resolve()
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job)
  queue = run.catch(() => undefined)
  return run
}

/** Call once at boot, after `registerScheduler`. */
export function registerBotsIpc(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('bots:list', () => list())
  ipcMain.handle('bots:get', (_e, id: unknown) => get(id))
  ipcMain.handle('bots:save', (_e, draft: unknown) => inTurn(() => save(draft)))
  ipcMain.handle('bots:remove', (_e, id: unknown) => inTurn(() => remove(id)))
  ipcMain.handle('bots:talk', (_e, id: unknown) => talk(id))
  // The home of a general bot is no folder Harnu knows: the file viewer asks here.
  setBotHomes(async () => (await readBots()).bots.map(botHome))

  let timer: ReturnType<typeof setTimeout> | null = null
  onAutomationsChange(() => {
    timer ??= setTimeout(() => {
      timer = null
      const win = getWindow()
      if (win && !win.isDestroyed()) win.webContents.send('bots:changed')
    }, PUSH_EVERY_MS)
  })
}
