/**
 * Automations P8 S-2: bots and their routines (spec "Files and what a run reads", contracts §1, §2
 * and §6). Pure: no Electron, no fs, no clock of its own.
 *
 * A bot is a folder of notes plus the automations it owns, its routines. What keeps it from its own
 * rules is `gate-core.ts`; this module only says what a bot is, what it is told and what its day is.
 */

import * as path from 'node:path'
import { runKind } from '../scheduler-core'
import type { StoredAutomation } from '../automations/store'
import {
  HHMM,
  isDayList,
  localDay,
  MAX_TIMES,
  nextIntervalDayStart,
  nextTime
} from '../automations/times-core'
import type {
  Bot,
  BotProposal,
  Change,
  RoutineSet,
  Run,
  StartedBy,
  Trigger
} from '../automations/types'

export const NAME_LIMIT = 40
/** `bot.md` keeps its first 32 KiB in the prompt, and the journal its last. */
export const WHO_LIMIT = 32 * 1024
export const JOURNAL_LIMIT = 32 * 1024
/** The memory index: this many notes, the newest, and this much of each one's first line. */
export const MEMORY_LINES = 200
export const FIRST_LINE_LIMIT = 160
/**
 * The two parts contracts §6 gives no limit. With `bot.md` and the journal the whole stays under 124 KiB:
 * Linux takes no argument over 128 KiB, and a longer one would keep the bot from starting at all.
 */
export const MEMORY_LIMIT = 36 * 1024
export const ROUTINES_LIMIT = 16 * 1024
/** What Harnu reads of `proposals/`: this many files, the newest, and none longer than this. */
export const PROPOSALS_READ = 100
export const PROPOSAL_LIMIT = 128 * 1024

// ---- The bot --------------------------------------------------------------------------------

/** The slug of a new bot. It names the folder, so only `a-z`, `0-9` and `-` are in it. */
export function slugOf(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-/, '')
    .slice(0, NAME_LIMIT)
    .replace(/-$/, '')
  return slug || 'bot'
}

/** Where the bot's files are: `bot.md`, `memory/`, `journal/` and `proposals/`. */
export function botHome(bot: Pick<Bot, 'home' | 'folder' | 'slug'>): string {
  return bot.home === 'general' ? bot.folder : path.join(bot.folder, '.harnu', 'bots', bot.slug)
}

/**
 * The folders of a routine, on every save: a repo bot's works in its project, a general bot's in its
 * home or in one or more projects. An ordinary automation, and a routine whose bot is gone, is as it was.
 */
export function applyRoutineRules(a: StoredAutomation, bots: readonly Bot[]): StoredAutomation {
  const bot = bots.find((b) => b.id === a.ownerBot)
  if (!bot) return a
  const home = botHome(bot)
  const projects = bot.home === 'repo' ? [bot.folder] : a.folders.filter((f) => f !== home)
  const folders = projects.length > 0 ? projects : [home]
  const same = folders.length === a.folders.length && folders.every((f, i) => f === a.folders[i])
  return same ? a : { ...a, folders }
}

/** What the operator chooses in one save, with the real path each folder leads to now. */
export interface Choice {
  /** The folder of the bot `id`. None: it is not there now. */
  bot?: { id: string; real?: string }
  /** Projects of the routine that is saved. */
  folders?: Record<string, string | undefined>
  /** The ones of `folders` that it had already, and that the operator chose again. */
  again?: readonly string[]
}

/** `a` with the real paths of its projects as `prev` had them: only `choice` adds one, or changes one. */
export function keepChosen(
  prev: StoredAutomation | undefined,
  a: StoredAutomation,
  bots: readonly Bot[],
  choice: Choice = {}
): StoredAutomation {
  const own = bots.find((b) => b.id === a.ownerBot)?.folder
  const real: Record<string, string> = {}
  for (const f of a.ownerBot === undefined ? [] : a.folders) {
    const had = prev?.folders.includes(f) && !choice.again?.includes(f)
    const at = had ? prev?.realFolders?.[f] : choice.folders?.[f]
    // The bot's own folder is kept with the bot.
    if (at !== undefined && f !== own) real[f] = at
  }
  const { realFolders: _set, ...rest } = a
  void _set
  return Object.keys(real).length > 0 ? { ...rest, realFolders: real } : rest
}

/** The same for the folder of the bot `b`. */
export function keepBotChosen(prev: Bot | undefined, b: Bot, choice: Choice = {}): Bot {
  const real = choice.bot?.id === b.id ? choice.bot.real : prev?.real
  const { real: _set, ...rest } = b
  void _set
  return real === undefined ? rest : { ...rest, real }
}

// ---- What every session of a bot is told (contracts §6) ---------------------------------------

export interface MemoryNote {
  /** Its name in `memory/`. */
  name: string
  firstLine: string
  /** When it was last written, epoch ms. */
  at: number
}

export interface RoutineLine {
  id: string
  name: string
  when: string
  prompt: string
}

export interface BotContextInput {
  bot: Bot
  who: string
  memory: MemoryNote[]
  journal: string
  /** The local date, `YYYY-MM-DD`. */
  today: string
  routines: RoutineLine[]
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()

/** The first (or last) `limit` bytes of `text`, without half a character at the cut. */
function keepBytes(text: string, limit: number, end: 'first' | 'last'): string | undefined {
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length <= limit) return undefined
  const inside = (i: number): boolean => (bytes[i] & 0xc0) === 0x80
  if (end === 'first') {
    let to = limit
    while (to > 0 && inside(to)) to--
    return bytes.toString('utf8', 0, to)
  }
  let from = bytes.length - limit
  while (from < bytes.length && inside(from)) from++
  return bytes.toString('utf8', from)
}

const cutLine = (where: string): string => `[cut: the rest is in ${where}]`

function textPart(text: string, limit: number, end: 'first' | 'last', where: string): string {
  if (text.trim() === '') return 'Nothing yet.'
  const kept = keepBytes(text, limit, end)
  return kept === undefined ? text.trimEnd() : `${kept.trimEnd()}\n${cutLine(where)}`
}

function memoryPart(notes: readonly MemoryNote[], where: string): string {
  if (notes.length === 0) return 'Nothing yet.'
  let cut = notes.length > MEMORY_LINES
  let left = MEMORY_LIMIT
  const lines = [...notes]
    .sort((a, b) => b.at - a.at)
    .slice(0, MEMORY_LINES)
    .map((n) => {
      const line = [...oneLine(n.firstLine)]
      const long = line.length > FIRST_LINE_LIMIT
      cut ||= long
      return `${oneLine(n.name)}: ${line.slice(0, FIRST_LINE_LIMIT).join('')}${long ? '…' : ''}`
    })
    .filter((line) => {
      // Newest first: once one does not fit, neither does an older one.
      left -= Buffer.byteLength(line) + 1
      cut ||= left < 0
      return left >= 0
    })
  return [...lines, ...(cut ? [cutLine(where)] : [])].join('\n')
}

/** One line each. Over the limit every long one is cut alike, so each id can still be named in a suggestion. */
function routinesPart(routines: readonly RoutineLine[]): string {
  if (routines.length === 0) return 'Nothing yet.'
  const lines = routines.map((r) => [r.id, r.name, r.when, r.prompt].map(oneLine).join(' · '))
  const size = lines.reduce((n, line) => n + Buffer.byteLength(line) + 1, 0)
  if (size <= ROUTINES_LIMIT) return lines.join('\n')
  const each = Math.floor(ROUTINES_LIMIT / lines.length) - '…\n'.length * 2
  return lines
    .map((line) => {
      const kept = keepBytes(line, each, 'first')
      return kept === undefined ? line : `${kept}…`
    })
    .join('\n')
}

/** What Harnu adds to the system prompt of a bot's session. */
export function buildBotContext(input: BotContextInput): string {
  const { bot, today } = input
  const home = botHome(bot)
  const journal = `journal/${today}.md`
  return `You are ${bot.name}, a bot in Harnu. The operator wrote who you are, below.

Your notes are in ${home}:
- memory/: what you learned. One fact per file, a short name ending in .md, the fact in the first line.
- ${journal}: what you did today. Add to the end.
- proposals/: changes you suggest. Nothing there is in force until the operator accepts it.

You cannot change bot.md or your routines, and Harnu blocks it. When you think one should change, or the
operator asks you to change one, write one file in proposals/, with a short name ending in .json, in one
of these two forms, and say that you suggested it:
{"target":"bot.md","title":"...","reason":"...","find":"text that is in bot.md exactly once","replace":"..."}
{"target":"routine","routineId":"...","title":"...","reason":"...","set":{"at":["17:00"]}}
In "set" use only: days (0 is Sunday) and at ("HH:MM"), or everyMinutes; prompt; enabled.
Say in "reason" what you saw that makes you suggest it.

## Who you are
${textPart(input.who, WHO_LIMIT, 'first', path.join(home, 'bot.md'))}

## Your routines
${routinesPart(input.routines)}

## What you know (memory/)
${memoryPart(input.memory, path.join(home, 'memory') + path.sep)}

## Today so far (${journal})
${textPart(input.journal, JOURNAL_LIMIT, 'last', path.join(home, journal))}`
}

/** When a routine runs, with the days as the numbers a suggestion uses. */
export function whenOf(triggers: readonly Trigger[]): string {
  return triggers
    .map((t) => {
      const days = 'days' in t && t.days ? `days ${t.days.join(', ')}` : ''
      if (t.kind === 'times') return `${days} at ${t.at.join(', ')}`
      if (t.kind === 'interval') return `every ${t.everyMinutes} minutes${days && ` on ${days}`}`
      return t.kind === 'file' ? `on file ${t.path}` : `on ${t.kind} ${t.on}`
    })
    .join('; ')
}

// ---- A suggested change, as the bot writes it (contracts §1) ------------------------------------

export type ProposalFile = Pick<BotProposal, 'title' | 'reason' | 'change'>

const TITLE_LIMIT = 120
const REASON_LIMIT = 300

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0

const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(o).every((k) => keys.includes(k))

/** The checks of an automation's save (`assertValid`), one per key. */
const SET_RULES: { [K in keyof Required<RoutineSet>]: (v: unknown) => boolean } = {
  days: isDayList,
  at: (v) =>
    Array.isArray(v) &&
    v.length >= 1 &&
    v.length <= MAX_TIMES &&
    v.every((x) => typeof x === 'string' && HHMM.test(x)),
  everyMinutes: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 1,
  prompt: (v) => typeof v === 'string',
  enabled: (v) => typeof v === 'boolean'
}

function isRoutineSet(v: unknown): v is RoutineSet {
  if (!isObject(v) || Object.keys(v).length === 0) return false
  if ('everyMinutes' in v && ('days' in v || 'at' in v)) return false
  return Object.entries(v).every(
    ([k, value]) => Object.hasOwn(SET_RULES, k) && SET_RULES[k as keyof RoutineSet](value)
  )
}

/** The text of a file in `proposals/`, or null when it breaks a rule. Whether it still fits is not asked. */
export function parseProposal(text: string): ProposalFile | null {
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch {
    return null
  }
  if (!isObject(doc)) return null
  const { target, title, reason, find, replace, routineId, set } = doc
  if (!isText(title) || title.length > TITLE_LIMIT) return null
  if (!isText(reason) || reason.length > REASON_LIMIT) return null
  let change: Change
  if (target === 'bot.md') {
    if (!onlyKeys(doc, ['target', 'title', 'reason', 'find', 'replace'])) return null
    if (typeof find !== 'string' || find === '' || typeof replace !== 'string') return null
    change = { target, find, replace }
  } else if (target === 'routine') {
    if (!onlyKeys(doc, ['target', 'title', 'reason', 'routineId', 'set'])) return null
    if (!isText(routineId) || !isRoutineSet(set)) return null
    change = { target, routineId, set }
  } else return null
  return { title, reason, change }
}

// ---- The rows of today (contracts §2) -----------------------------------------------------------

export interface TodayRow {
  automationId: string
  /** The planned time, when Run now was pressed, or the end of any other run. */
  at: number
  state: 'done' | 'running' | 'missed' | 'next' | 'later'
  /** With `done`: the run failed. */
  failed?: true
  line?: string
  result?: string
}

export interface TodayInput {
  /** The bot's own automations. */
  routines: readonly StoredAutomation[]
  runsOf: (automationId: string) => readonly Run[]
  /** What started each of its live runs. */
  liveOf: (automationId: string) => readonly (StartedBy | undefined)[]
  now: number
  tz: string
}

/** A time is missed once the engine is past starting it on its own (two beats, `engine-core.ts`). */
const ON_TIME_MS = 60_000
const HOUR_MS = 3_600_000

function localToday(now: number, tz: string): { start: number; end: number } {
  const today = localDay(now, tz)
  return {
    // 26 hours back is another day, also on a day of 25 hours.
    start: nextIntervalDayStart([today], now - 26 * HOUR_MS, tz) as number,
    end: nextIntervalDayStart([(today + 1) % 7], now, tz) as number
  }
}

/** The times `a` has between `start` and `end`, in order. A trigger that is not valid has none. */
function plannedTimes(a: StoredAutomation, start: number, end: number, tz: string): number[] {
  const out = new Set<number>()
  for (const t of a.triggers) {
    if (t.kind !== 'times') continue
    try {
      for (let at = nextTime(t, start - 1, tz); at < end; at = nextTime(t, at, tz)) out.add(at)
    } catch {
      // A hand-edited trigger holds nothing.
    }
  }
  return [...out].sort((x, y) => x - y)
}

const firstLineOf = (text: string): string => oneLine(text.trim().split('\n')[0] ?? '')

/** What a finished run says in one line: its `result:` line, or its failure. */
function lineOf(r: Run): string | undefined {
  if (r.summary) return r.summary
  if (r.status === 'ok') return r.useful ? firstLineOf(r.result) || undefined : undefined
  // A run that was cut has half an answer; one that failed says why.
  const said = r.status === 'error' ? firstLineOf(r.result) : ''
  return said || r.terminalReason || r.status
}

function doneRow(automationId: string, at: number, r: Run): TodayRow {
  const line = lineOf(r)
  return {
    automationId,
    at,
    state: 'done',
    ...(runKind(r) === 'failed' ? { failed: true as const } : {}),
    ...(line ? { line } : {}),
    ...(r.result ? { result: r.result } : {})
  }
}

/** A row before the whole bot is known: `coming` becomes `next` or `later`. */
type DayRow = Omit<TodayRow, 'state'> & { state: TodayRow['state'] | 'coming' }

const startOf = (r: Run): StartedBy | undefined =>
  r.startedBy ?? (r.trigger ? { by: 'event' } : undefined)

const lastToEnd = (runs: readonly Run[]): Run | undefined =>
  runs.reduce<Run | undefined>((x, r) => (!x || r.endedAt >= x.endedAt ? r : x), undefined)

/** The day of one routine. */
function rowsOf(a: StoredAutomation, input: TodayInput, start: number, end: number): DayRow[] {
  const { now, tz } = input
  const today = (at: number): boolean => at >= start && at < end
  const ran = input.runsOf(a.id).filter((r) => r.status !== 'skipped')
  const live = input.liveOf(a.id)
  const timed = a.triggers.some((t) => t.kind === 'times')
  // It had no times before it was created.
  const planned = plannedTimes(a, start, end, tz).filter((at) => at >= (a.createdAt ?? 0))

  const open = a.enabled ? a.folders.filter((f) => !a.perFolder[f]?.paused) : []
  const waits = (at: number): boolean =>
    open.some((f) => a.perFolder[f]?.pending?.key === `time:${at}`)
  // A run from before `startedBy` does not say which time it is for: it is the last one before it.
  const past = planned.filter((s) => s <= now)
  const slotOf = (instant: number): number | undefined => past.filter((s) => s <= instant).at(-1)

  const forTime = (by: StartedBy | undefined, startedAt: number): number | undefined =>
    by ? (by.by === 'time' ? by.at : undefined) : slotOf(startedAt)
  const pressed = (by: StartedBy | undefined): number | undefined =>
    by?.by === 'now' ? by.at : undefined

  /** The row at `at` of the runs `atOf` places there, when there is one. */
  const rowOfRuns = (
    at: number,
    atOf: (by: StartedBy | undefined, startedAt: number) => number | undefined
  ): DayRow | undefined => {
    if (live.some((by) => atOf(by, now) === at)) return { automationId: a.id, at, state: 'running' }
    const last = lastToEnd(ran.filter((r) => atOf(startOf(r), r.startedAt) === at))
    return last && doneRow(a.id, at, last)
  }
  const instants = (
    atOf: (by: StartedBy | undefined, startedAt: number) => number | undefined
  ): number[] =>
    [...ran.map((r) => atOf(startOf(r), r.startedAt)), ...live.map((by) => atOf(by, now))].filter(
      (at): at is number => at !== undefined && today(at)
    )

  // A time that was taken off the routine keeps the run it had.
  const times = [...new Set([...planned, ...instants(forTime)])]
  const presses = [...new Set(instants(pressed))]
  const loose = ran.filter((r) => {
    const by = startOf(r)
    const own = by ? by.by === 'time' || by.by === 'now' : timed
    return !own && today(r.endedAt) && ['useful', 'failed'].includes(runKind(r))
  })
  return [
    ...loose.map((r) => doneRow(a.id, r.endedAt, r)),
    ...presses.flatMap((at) => rowOfRuns(at, pressed) ?? []),
    ...times.flatMap((at): DayRow[] => {
      const row = rowOfRuns(at, forTime)
      if (row) return [row]
      if (open.length === 0) return []
      const coming = at > now - ON_TIME_MS || waits(at)
      return [{ automationId: a.id, at, state: coming ? 'coming' : 'missed' }]
    })
  ]
}

/** The day of one bot, by time: the times its routines have, each Run now, and the other finished runs. */
export function todayRows(input: TodayInput): TodayRow[] {
  const { start, end } = localToday(input.now, input.tz)
  const rows = input.routines.flatMap((a) => rowsOf(a, input, start, end))
  let next = true
  return rows
    .sort((x, y) => x.at - y.at)
    .map((r): TodayRow => {
      if (r.state !== 'coming') return { ...r, state: r.state }
      const state = next ? 'next' : 'later'
      next = false
      return { ...r, state }
    })
}

/** The latest run whose `result:` line says something other than "nothing", with that line. */
export function lastUseful(runs: readonly Run[]): { at: number; line: string } | undefined {
  let last: { at: number; line: string } | undefined
  for (const r of runs) {
    if (r.useful && r.summary && (!last || r.endedAt >= last.at)) {
      last = { at: r.endedAt, line: r.summary }
    }
  }
  return last
}
