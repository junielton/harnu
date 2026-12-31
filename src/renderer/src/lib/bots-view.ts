/**
 * Automations P8 S-6: the pure part of the bots on the main screen and of the bot form (design.md §6 "Bots",
 * "Path", "Bot form"). No Vue import, so it unit-tests in the plain `node` vitest environment.
 */
import type { AutomationView, BotRow, RoutineDraft } from '../../../preload'
import { draftToSave, type AutomationDraft } from './automation-form'
import { clockTime, foldText, refusalText, sinceAgo, type Translate } from './automations-view'

export type TodayRow = BotRow['today'][number]

// ── The path of points (`ui/FinishPath.vue`) ─────────────────────────────────────────────────────

/** What a point is: design.md "Path". */
export type PointState = 'passed' | 'running' | 'current' | 'later' | 'asks' | 'stopped' | 'failed'

export interface PathPoint {
  key: string
  label: string
  state: PointState
  /** Under the label: a time, or a word. */
  note?: string
  /** The note is a word, not a time. */
  noteIsWord?: boolean
  /** What `state` is called here, for the tooltip and a screen reader. */
  word: string
  /** The one step a screen reader calls the current one. */
  now?: boolean
}

/** What a row of today says of itself: main's state, and `failed` for a run that ended badly. */
type DayState = TodayRow['state'] | 'failed'

const STATE: Record<DayState, PointState> = {
  done: 'passed',
  failed: 'failed',
  running: 'running',
  next: 'current',
  later: 'later',
  missed: 'stopped'
}
const WORD: Record<DayState, string> = {
  done: 'automations.bots.done',
  failed: 'automations.bots.failed',
  running: 'automations.state.running',
  next: 'automations.bots.next',
  later: 'automations.bots.later',
  missed: 'automations.bot.missed'
}

/** The states whose word stands under the point, in place of the time: colour alone does not tell them. */
const SAID: ReadonlySet<DayState> = new Set(['failed', 'running', 'missed'])

/** The most points a day track shows (spec "Screens"). */
export const TRACK_POINTS = 5

/**
 * The points of a bot's day track, and how many of today's times it leaves out: those still to come (`more`)
 * and the others (`earlier`). More than five: the two before the next one, the next one and the two after it;
 * with nothing next, the last five. A `blocked` bot runs nothing, so none of its points is the next one.
 */
export function dayTrack(
  today: readonly TodayRow[],
  nameOf: (automationId: string) => string,
  t: Translate,
  blocked = false
): { points: PathPoint[]; earlier: number; more: number } {
  let shown = today
  if (today.length > TRACK_POINTS) {
    const next = today.findIndex((r) => r.state === 'next')
    shown = next < 0 ? today.slice(-TRACK_POINTS) : today.slice(Math.max(0, next - 2), next + 3)
  }
  const stateOf = (r: TodayRow): DayState =>
    r.failed ? 'failed' : blocked && r.state === 'next' ? 'later' : r.state
  const now =
    shown.find((r) => stateOf(r) === 'running') ?? shown.find((r) => stateOf(r) === 'next')
  const more = today.filter(
    (r) => !shown.includes(r) && (r.state === 'next' || r.state === 'later')
  ).length
  return {
    points: shown.map((r) => {
      const time = clockTime(r.at)
      const state = stateOf(r)
      const said = SAID.has(state)
      const word = t(WORD[state])
      return {
        key: `${r.automationId} ${r.at}`,
        label: nameOf(r.automationId),
        state: STATE[state],
        note: said ? word : time,
        ...(said ? { noteIsWord: true } : {}),
        word: said ? time : word,
        ...(r === now ? { now: true } : {})
      }
    }),
    earlier: today.length - shown.length - more,
    more
  }
}

// ── The card ─────────────────────────────────────────────────────────────────────────────────────

/** Where general bots live, as the operator reads it (`generalHome` in main). */
export const GENERAL_PLACE = '~/Harnu/bots'

/** Where a bot lives, in a few words: its project's name, or the short path of a general bot's home. */
export function placeOf(row: BotRow, nameOf: (folder: string) => string): string {
  const { home, folder, slug } = row.bot
  return home === 'general' ? `${GENERAL_PLACE}/${slug}` : nameOf(folder)
}

/** When its next routine starts today, if one still does. */
export const nextAt = (row: BotRow): number | undefined =>
  row.today.find((r) => r.state === 'next')?.at

/** How old its last useful line is, when that is not from today; '' otherwise. */
export function usefulAge(row: BotRow, now: number, t: Translate): string {
  const at = row.lastUseful?.at
  return at === undefined || new Date(at).toDateString() === new Date(now).toDateString()
    ? ''
    : sinceAgo(at, now, t)
}

/** Why a bot does not run, as main names it; its text wants the bot's name and the path. */
export function blockedText(row: BotRow, t: Translate): string {
  return row.blocked
    ? t(`automations.bot.${row.blocked}`, { bot: row.bot.name, path: row.path, ...row.way })
    : ''
}

/** What holds a routine of a bot. `warn`: only the operator can let it go on. */
export interface Held {
  text: string
  warn: boolean
}

/** The worker whose turn a routine waits for, in `folder` or, without one, in any of its projects. */
export function waitsHeld(
  a: Pick<AutomationView, 'projects'>,
  t: Translate,
  folder?: string | null
): Held | undefined {
  const waits = a.projects.find((p) => p.waitsFor && (!folder || p.folder === folder))?.waitsFor
  if (!waits) return undefined
  const { worker, needsYou } = waits
  return {
    text: t(needsYou ? 'automations.bot.waitsForYou' : 'automations.bot.waitsForWorker', {
      worker
    }),
    warn: needsYou
  }
}

/** Why a routine of a bot did not start: a reason main names, or a worker's turn it waits for. */
export const heldOf = (
  a: Pick<AutomationView, 'blocked' | 'projects'>,
  t: Translate,
  folder?: string | null
): Held | undefined =>
  a.blocked
    ? { text: t(`automations.bot.${a.blocked.key}`, a.blocked.params), warn: true }
    : waitsHeld(a, t, folder)

/** The bots the search keeps: by name, place or last line, without case or accents; in name order. */
export function filterBots(
  rows: readonly BotRow[],
  query: string,
  nameOf: (folder: string) => string
): BotRow[] {
  const q = foldText(query.trim())
  return rows
    .filter((r) =>
      [r.bot.name, placeOf(r, nameOf), r.lastUseful?.line ?? ''].some((s) =>
        foldText(s).includes(q)
      )
    )
    .sort((a, b) => a.bot.name.localeCompare(b.bot.name))
}

/**
 * Whether what `rows` say of today is out of date at `now`: a time that was still to come has come, or the
 * day is another one than when they were read.
 */
export const todayIsOld = (rows: readonly BotRow[], readAt: number, now: number): boolean =>
  new Date(readAt).toDateString() !== new Date(now).toDateString() ||
  rows.some((r) => (nextAt(r) ?? Infinity) <= now)

// ── The form ─────────────────────────────────────────────────────────────────────────────────────

/** The limits main holds a bot to (`bots-core.ts` NAME_LIMIT and WHO_LIMIT), held equal by a test. */
export const BOT_NAME_LIMIT = 40
export const BOT_WHO_LIMIT = 32 * 1024

/** The start of `text` that fits in `limit` bytes of UTF-8, without half a character at the cut. */
export function clampBytes(text: string, limit: number): string {
  const bytes = new TextEncoder().encode(text)
  if (bytes.length <= limit) return text
  let to = limit
  while (to > 0 && (bytes[to] & 0xc0) === 0x80) to--
  return new TextDecoder().decode(bytes.subarray(0, to))
}

/** What the form says of a field: found by the form itself, or the refusals of `bots:save` that are its own. */
export const FIELD_WORDS: Readonly<Record<string, string>> = {
  needName: 'automations.bot.needName',
  needWho: 'automations.bot.needWho',
  nameTaken: 'automations.bot.nameTaken',
  homeTaken: 'automations.bot.homeTaken',
  linkedAsk: 'automations.bot.linkedAsk'
}

/** Why main could not do something, without the file it failed on: that is a temporary one of ours. */
export const causeOf = (err: unknown): string =>
  refusalText(err).replace(/, \w+ '[^']*'(?: -> '[^']*')?$/, '')

/** What `bots:save` gets for a new routine: the dialog's draft without folder and owner. */
export function routineToSave(draft: AutomationDraft): RoutineDraft {
  const { id: _id, folders: _folders, chosen: _chosen, ...rest } = draftToSave(draft)
  void _id
  void _folders
  void _chosen
  return JSON.parse(JSON.stringify(rest)) as RoutineDraft
}
