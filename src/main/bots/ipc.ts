/**
 * Automations P8 S-2: the window's `bots:*` requests and their push (contracts §2).
 *
 * A bot and its routines change in one write of the automations store (`transactBots`).
 * The suggestions of a bot are read here at four moments: when its routine's run ends, when a turn of Talk
 * ends, when a screen asks for the bot, and at start.
 */

import { app, ipcMain, type BrowserWindow } from 'electron'
import chokidar from 'chokidar'
import { randomUUID } from 'node:crypto'
import { lstat, realpath, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { mergeAutomation, stampOff } from '../automations/ipc'
import type { StoredAutomation } from '../automations/store'
import type { Bot, BotProposal, Run } from '../automations/types'
import { isFromAppWindow } from '../browser/folder-flag-ipc'
import { setBotHomes } from '../markdown-read'
import {
  liveStarts,
  isAutomationsReadOnly,
  onAutomationsChange,
  onBotRunEnd,
  readBots,
  transactBots
} from '../scheduler-shell'
import { loadRuns } from '../scheduler-store'
import {
  choiceChanged,
  choosePlace,
  linkOnWay,
  openTalk,
  sandboxLine,
  seeRecords,
  talkNotice,
  type BotLine,
  type TalkNotice
} from './bot-sessions'
import {
  botHome,
  lastUseful,
  NAME_LIMIT,
  slugOf,
  todayRows,
  WHO_LIMIT,
  type TodayRow
} from './bots-core'
import { answerProposal, isWaiting, readProposals } from './proposals'
import { createHome, generalHome, readBotHome, readInHome, saveHome } from './files'

export type BotField = 'name' | 'home' | 'who' | 'routines' | 'connectors'
/** `error` is a key of `automations.bot.*`; for `routines`, the sentence the automation save gives. */
export type BotRefusal = {
  ok: false
  field?: BotField
  error: string
  /** What fills the sentence of `error`, and for `bots:talk` a second line. */
  params?: Record<string, string>
  more?: BotLine
}
/** An opened Talk: the window starts a new session with this id in this folder. */
export interface BotTalk extends Partial<TalkNotice> {
  ok: true
  folder: string
  sessionId: string
}
export type { TalkNotice }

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
  /** Proposal files that break a rule, or are more than Harnu reads. */
  unread: number
  blocked?: 'badHome' | 'homeGone' | 'homeFailed' | 'linkedFolder' | 'storeUnread'
  /** `linkedFolder` only: the folder, and where it leads now. */
  way?: { path: string; real: string }
  /** `linkedFolder` only: where its own folder leads now, when the operator can choose that. */
  leads?: string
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
  /**
   * Where the form said that the folder leads, and the operator chose that: for a bot that exists, or when a link is
   * on the way to the folder of a new one (`linkedAsk`).
   */
  chosen?: string
}

export type BotSaved = { ok: true; row: BotRow }
export type BotAnswered = { ok: true; proposal: BotProposal }

const refuse = (error: string, field?: BotField, params?: Record<string, string>): BotRefusal => ({
  ok: false,
  ...(field ? { field } : {}),
  error,
  ...(params ? { params } : {})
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
  const files = found.ok ? found : { notes: [], journal: [] }
  const unread = await readProposals(bot)
  const { botProposals } = await readBots()
  const useful = lastUseful([...runs.values()].flat())
  const linked = stored.readOnly ? null : await linkOnWay(stored, bot)
  const leads = linked && (await choosePlace(bot))
  const blocked = stored.readOnly
    ? 'storeUnread'
    : linked
      ? 'linkedFolder'
      : found.ok
        ? undefined
        : found.error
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
    proposals: botProposals.filter((p) => p.botId === bot.id && isWaiting(p)),
    unread,
    ...(blocked ? { blocked } : {}),
    ...(linked ? { way: { path: linked.params.path, real: linked.params.real } } : {}),
    ...(leads && !('ok' in leads) && leads.real !== undefined ? { leads: leads.real } : {})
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

/**
 * Where the folder of `bot` leads, now that the operator chooses it, or why it is no choice. With a link on the way
 * it is one only when the form showed that place: `chosen`.
 */
async function placeChosen(
  bot: Bot,
  isNew: boolean,
  chosen?: string
): Promise<{ real?: string } | BotRefusal> {
  const place = await choosePlace(bot)
  if ('ok' in place) return refuse(place.key, 'home', place.params)
  const { real, linked } = place
  if (real !== chosen && (linked || chosen !== undefined)) {
    const now = { path: bot.folder, real: real ?? bot.folder }
    if (!isNew) return refuse('linkedFolder', 'home', { bot: bot.name, ...now })
    // A general bot's own folder is Harnu's to make: a link in its place is nothing to ask about.
    const own = bot.home === 'general' && (await lstat(bot.folder).catch(() => null))
    if (own && own.isSymbolicLink()) return refuse('badHome', 'home')
    if (linked) return refuse('linkedAsk', 'home', now)
    const no = choiceChanged(bot, bot.folder)
    return refuse(no.key, 'home', no.params)
  }
  return real === undefined ? {} : { real }
}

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
  // Before anything is written there.
  const chooses = d.id === undefined || typeof d.chosen === 'string'
  let place = chooses ? await placeChosen(bot, d.id === undefined, d.chosen) : {}
  if ('ok' in place) return place
  if (d.id === undefined) {
    const made = await createHome(home, d.who as string)
    if (!made.ok) return refuse(made.error, made.error === 'homeTaken' ? 'name' : 'home')
    undo = made.undo
    // A general bot's folder is there only now.
    place = await placeChosen(bot, true, d.chosen)
    if ('ok' in place) {
      await undo()
      return place
    }
  } else {
    // A home can be made again; the project it is in cannot.
    if (bot.home === 'repo' && !(await isFolder(bot.folder))) return refuse('homeFailed', 'home')
    const saved = await saveHome(home, d.who)
    if (!saved.ok) return refuse(saved.error, 'home')
  }

  try {
    await transactBots(
      (s) => {
        const had = s.bots ?? []
        return {
          next: {
            ...s,
            bots: d.id === undefined ? [...had, bot] : had.map((b) => (b.id === bot.id ? bot : b)),
            automations: [...s.automations, ...routines]
          },
          result: null
        }
      },
      chooses ? { bot: { id: bot.id, ...place } } : undefined
    )
  } catch (e) {
    await undo()
    if (isAutomationsReadOnly(e)) return refuse('storeUnread')
    throw e
  }
  // As it was saved: the store adds where its folder leads.
  const now = await readBots()
  return { ok: true, row: await rowOf(now.bots.find((b) => b.id === bot.id) ?? bot, now) }
}

/** Take a bot off the list: its routines turn off and stay its own, and its folder stays. */
async function remove(id: unknown): Promise<{ ok: true } | BotRefusal> {
  const now = await readBots()
  if (now.readOnly) return refuse('storeUnread')
  const bot = now.bots.find((b) => b.id === id)
  if (!bot) return refuse('gone')
  const home = await realpath(botHome(bot)).catch(() => botHome(bot))
  const found = await transactBots((s) => {
    const bots = s.bots ?? []
    if (!bots.some((b) => b.id === id)) return { next: s, result: false }
    return {
      next: {
        ...s,
        bots: bots.filter((b) => b.id !== id),
        removedBots: [...(s.removedBots ?? []), { id: bot.id, home }],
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
  if (!opened.ok) {
    const more = opened.sandbox && sandboxLine(opened.sandbox.why, opened.sandbox.command)
    return { ok: false, error: opened.key, params: opened.params, ...(more ? { more } : {}) }
  }
  void watchTurns()
  const { folder, sessionId, ready } = opened
  return { ok: true, folder, sessionId, ...talkNotice(ready) }
}

/** One save or removal at a time: a save looks at the store, then at the disk, then writes both. */
let queue: Promise<unknown> = Promise.resolve()
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job)
  queue = run.catch(() => undefined)
  return run
}

/** Read what a bot suggests, or every bot. A failure waits for the next moment. */
async function readSuggested(botId?: string): Promise<void> {
  try {
    const { bots } = await readBots()
    for (const b of bots) if (botId === undefined || b.id === botId) await readProposals(b)
  } catch (e) {
    console.error('[bots] suggestions could not be read', e)
  }
}

let watching = false
/**
 * The end of a turn is a new line in `<bot id>/<record id>.turns`, which the gate's own `Stop` hook writes.
 * A routine and a child have the file too: reading once more does no harm. The folder is there from the
 * first session of a bot on, so this is called at start and for each Talk.
 */
async function watchTurns(): Promise<void> {
  const root = path.join(app.getPath('userData'), 'bot-sessions')
  if (watching || !(await isFolder(root)) || watching) return
  watching = true
  const ended = (file: string): void => {
    if (file.endsWith('.turns')) void readSuggested(path.basename(path.dirname(file)))
  }
  chokidar
    .watch(root, { ignoreInitial: true, persistent: false, depth: 1, followSymlinks: false })
    .on('add', ended)
    .on('change', ended)
    .on('error', (e) => console.error('[bots] the ends of turns are not watched', e))
}

/** Call once at boot, after `registerScheduler`. */
export function registerBotsIpc(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('bots:list', () => list())
  ipcMain.handle('bots:get', (_e, id: unknown) => get(id))
  ipcMain.handle('bots:save', (_e, draft: unknown) => inTurn(() => save(draft)))
  ipcMain.handle('bots:remove', (_e, id: unknown) => inTurn(() => remove(id)))
  ipcMain.handle('bots:talk', (_e, id: unknown) => talk(id))
  void seeRecords().catch((e) => console.warn('[bots] the session records could not be read', e))
  ipcMain.handle('bots:proposal', async (e, d: unknown): Promise<BotAnswered | BotRefusal> => {
    // Only the operator answers: a page in a browser pane is another sender.
    if (!isFromAppWindow(e?.sender, getWindow())) {
      throw new Error('bots:proposal: refused, not sent by the app window')
    }
    // Not during a save, which writes the same `bot.md`.
    return inTurn(() => answerProposal(d))
  })
  onBotRunEnd((botId) => void readSuggested(botId))
  void watchTurns()
  void readSuggested()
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
