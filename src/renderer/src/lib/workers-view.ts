/**
 * Automations phase 6, S-7 — the view model of the workers (design.md §6 "Automations (takeover)" →
 * "Workers section", "Worker card and progress path", "Worker detail"; PRD §7.7, §7.12, §7.16).
 *
 * Pure: from a worker as main sends it, what each part of the screen says. Nothing here reads a
 * clock or a store.
 */

import { APPROVAL_TEXT, PLAN_TEXT, QUESTION_TEXT } from '../../../shared/worker-texts'
import type { StartupMode, WorkerDetailView, WorkerView } from '../../../preload'
import { folderHue } from './folder-hue'
import {
  clockTime,
  localDay,
  sinceAgo,
  type AutomationGroupModel,
  type RunDay,
  type Translate
} from './automations-view'

export type { Translate }

const DAY_MS = 24 * 60 * 60_000
/** "Finished this week" on the main screen; a project keeps them as long as the engine does. */
export const WEEK_MS = 7 * DAY_MS
export const PROJECT_FINISHED_MS = 90 * DAY_MS
/** Cards shown before "Show all {n}". */
export const CARDS_SHOWN = 6
/** The engine stops a worker after this many failed wakes in a row. */
const FAILURES = 3
/** Ready answers shown with a question. */
const ANSWERS_SHOWN = 2

const W = 'automations.workers'
const D = 'automations.worker'

export type CardState = 'needs-you' | 'stopped' | 'working' | 'asleep' | 'finished'

/** The word the card says. A wake on its way reads as working. */
export function cardState(w: WorkerView): CardState {
  if (w.state === 'finished' || w.state === 'needs-you' || w.state === 'stopped') return w.state
  return w.state === 'working' || w.starting ? 'working' : 'asleep'
}

export const STATE_KEY: Record<CardState, string> = {
  'needs-you': 'automations.state.needsYou',
  stopped: 'automations.state.stopped',
  working: 'automations.state.working',
  asleep: 'automations.state.asleep',
  finished: 'automations.state.finished'
}

export type FinishIcon = 'pr' | 'checks' | 'step' | 'card' | 'confirm'
export const finishIcon = (w: WorkerView): FinishIcon => w.finish.kind

// ── the lists ───────────────────────────────────────────────────────────────

/** A finished card is drawn only while it lingers, and by default where a working one sits. */
const RANK: Record<CardState, number> = {
  'needs-you': 0,
  stopped: 1,
  working: 2,
  finished: 2,
  asleep: 3
}

export interface OverviewOptions {
  now: number
  /** Jobs that just finished: they stay among the cards for a moment (PRD §7.16). */
  lingering?: ReadonlySet<string>
  /** What a lingering job was before it finished, so its card does not move. */
  before?: ReadonlyMap<string, WorkerView>
  /** The order held while the pointer is over the grid. */
  held?: readonly string[] | null
  showAll?: boolean
  match?: (w: WorkerView) => boolean
}

export interface Overview {
  cards: WorkerView[]
  total: number
  hidden: number
  /** Every card's id in the order drawn, to hold. */
  order: string[]
}

const NONE: ReadonlySet<string> = new Set()

export function overviewCards(workers: readonly WorkerView[], opts: OverviewOptions): Overview {
  const lingering = opts.lingering ?? NONE
  const place = (w: WorkerView): WorkerView => opts.before?.get(w.id) ?? w
  const sorted = workers
    .filter((w) => w.state !== 'finished' || lingering.has(w.id))
    .filter((w) => opts.match?.(w) ?? true)
    .sort((x, y) => {
      const [a, b] = [place(x), place(y)]
      return (
        RANK[cardState(a)] - RANK[cardState(b)] ||
        b.activeAt - a.activeAt ||
        a.id.localeCompare(b.id)
      )
    })
  const held = opts.held
  if (held) {
    // Stable: a card the held order does not know keeps its sorted place, after the known ones.
    const at = (w: WorkerView): number => {
      const i = held.indexOf(w.id)
      return i < 0 ? held.length : i
    }
    sorted.sort((a, b) => at(a) - at(b))
  }
  const cards = opts.showAll ? sorted : sorted.slice(0, CARDS_SHOWN)
  return {
    cards,
    total: sorted.length,
    hidden: sorted.length - cards.length,
    order: sorted.map((w) => w.id)
  }
}

/** Find: the goal, the project, the branch and the brief, without accents (PRD §7.10). */
export function filterWorkers(
  workers: readonly WorkerView[],
  query: string,
  nameOf: (folder: string) => string
): WorkerView[] {
  const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase()
  const needle = fold(query.trim())
  if (!needle) return [...workers]
  return workers.filter((w) =>
    [w.goal, nameOf(w.folder), w.branch ?? '', w.brief].some((s) => fold(s).includes(needle))
  )
}

const byName = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { sensitivity: 'base' })

/**
 * By project, with a card for each folder that has workers in progress and no automation: the card
 * carries the chip and opens the project (AC-29).
 */
export function withWorkerFolders(
  groups: readonly AutomationGroupModel[],
  workers: readonly WorkerView[],
  nameOf: (folder: string) => string
): AutomationGroupModel[] {
  const known = new Set(groups.map((g) => g.folder))
  const extra = [...new Set(workers.filter((w) => w.state !== 'finished').map((w) => w.folder))]
    .filter((folder) => !known.has(folder))
    .map((folder): AutomationGroupModel => ({
      key: `project:${folder}`,
      kind: 'project',
      folder,
      name: nameOf(folder),
      hue: folderHue(folder),
      onCount: 0,
      usefulThisWeek: 0,
      rows: []
    }))
  if (extra.length === 0) return [...groups]
  return [...groups, ...extra].sort(
    (x, y) => byName(x.name, y.name) || byName(x.folder ?? '', y.folder ?? '')
  )
}

/** The jobs finished since `since`, newest first, but not the ones still drawn as cards. */
export function finishedSince(
  workers: readonly WorkerView[],
  since: number,
  lingering: ReadonlySet<string> = NONE
): WorkerView[] {
  return workers
    .filter((w) => w.state === 'finished' && (w.ended?.at ?? 0) >= since && !lingering.has(w.id))
    .sort((a, b) => (b.ended?.at ?? 0) - (a.ended?.at ?? 0))
}

/** The jobs in progress in one folder. */
export const folderWorkers = (workers: readonly WorkerView[], folder: string): WorkerView[] =>
  workers.filter((w) => w.folder === folder && w.state !== 'finished')

export const workingCount = (workers: readonly WorkerView[]): number =>
  workers.filter((w) => cardState(w) === 'working').length

export interface FooterPill {
  kind: 'needs' | 'working' | 'running' | 'quiet'
  n: number
}

/** Needs you wins over working, and working over running (design.md "Automations footer pill"). */
export function footerPill(needs: number, working: number, running: number): FooterPill {
  if (needs > 0) return { kind: 'needs', n: needs }
  if (working > 0) return { kind: 'working', n: working }
  if (running > 0) return { kind: 'running', n: running }
  return { kind: 'quiet', n: 0 }
}

// ── words shared by the card and the detail ─────────────────────────────────

const WHY: Readonly<Record<string, string>> = {
  start: 'start',
  'check failed': 'checkFailed',
  conflict: 'conflict',
  'time of day': 'timeOfDay',
  'step done': 'stepDone',
  'card moved': 'cardMoved',
  review: 'review',
  comment: 'comment',
  'changes requested': 'changesRequested',
  approval: 'approval',
  'wake now': 'wakeNow',
  'try again': 'tryAgain',
  reply: 'reply',
  message: 'message',
  'no answer': 'noAnswer',
  'Harnu was closed while you were working': 'interrupted'
}

/** Why it woke, from its wake line (ids and enum words, never a sentence of GitHub's). */
export function whyOf(line: string, t: Translate): string {
  const parts = line.split(' · ')
  const many = /^(\d+) events( while Harnu was closed)?$/.exec(parts[0])
  if (many) {
    const n = Number(many[1])
    return t(`${D}.why.${many[2] ? 'whileClosed' : 'events'}`, { n }, n)
  }
  const known = WHY[parts[0]]
  const why = known ? t(`${D}.why.${known}`) : parts[0]
  const by = parts.find((p) => p.startsWith('by '))
  return by ? t(`${D}.why.by`, { why, who: by.slice(3) }) : why
}

function whenKey(trigger: WorkerView['wakes'][number]): string {
  switch (trigger.kind) {
    case 'interval':
    case 'times':
      return 'time'
    case 'issue':
      return 'issueOpened'
    case 'session':
      return trigger.on === 'stopped'
        ? 'sessionStopped'
        : trigger.on === 'failed'
          ? 'sessionFailed'
          : 'sessionInput'
    case 'mission':
      return 'stepDone'
    case 'card':
      return 'cardMoved'
    case 'file':
      return 'file'
    case 'pr':
      return {
        'review-requested': 'reviewRequested',
        'updated-after-review': 'updatedAfterReview',
        reply: 'reply',
        opened: 'opened',
        'check-red': 'checkRed',
        'check-green': 'checkGreen',
        merged: 'merged',
        conflict: 'conflict',
        review: 'review'
      }[trigger.on]
  }
}

/** "a check turns red, someone reviews or the branch has a conflict", or `''` with no wakes. */
function whenList(w: WorkerView, t: Translate): string {
  const items = [
    ...new Set(
      w.wakes.map((trigger) =>
        t(
          `${W}.when.${whenKey(trigger)}`,
          trigger.kind === 'file' ? { path: trigger.path } : undefined
        )
      )
    )
  ]
  const last = items.pop()
  if (last === undefined) return ''
  if (items.length === 0) return last
  const head = items.reduce((a, b) => t(`${W}.when.listItem`, { a, b }))
  return t(`${W}.when.list`, { a: head, b: last })
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * "1 day and 20 hours": how long, in words and at most two units, for the detail's strip. A card's
 * "Woke 2m ago" stays in `sinceShort`'s form, as the automations are.
 */
function durationWords(then: number, now: number, t: Translate): string {
  const total = Math.max(1, Math.floor((now - then) / 60_000))
  const part = (unit: 'days' | 'hours' | 'minutes', n: number): string =>
    n > 0 ? t(`${D}.duration.${unit}`, { n }, n) : ''
  const [big, small] =
    total >= 24 * 60
      ? [
          part('days', Math.floor(total / (24 * 60))),
          part('hours', Math.floor((total % (24 * 60)) / 60))
        ]
      : [part('hours', Math.floor(total / 60)), part('minutes', total % 60)]
  return big && small ? t(`${D}.duration.both`, { a: big, b: small }) : big || small
}

/**
 * Which words the detail header keeps at a takeover width (0: not measured yet). The crumb's and
 * the shell title's go before the name is squeezed out; then the buttons keep only their icons.
 */
export function headerFit(width: number): { crumb: boolean; buttons: boolean; title: boolean } {
  const over = (limit: number): boolean => width === 0 || width > limit
  return { crumb: over(760), buttons: over(620), title: over(420) }
}

/** Whole days left before its day limit. */
function daysLeft(w: WorkerView, now: number, t: Translate): string {
  const n = Math.max(0, Math.ceil((w.startedAt + w.limits.days * DAY_MS - now) / DAY_MS))
  return t(`${W}.daysLeft`, { n }, n)
}

/** What a question says: the session's own words, or Harnu's for the ones it could not read. */
function askedText(text: string, t: Translate): string {
  if (text === PLAN_TEXT) return t('automations.needs.workerPlan')
  if (text === QUESTION_TEXT) return t('automations.needs.workerAsked')
  if (text === APPROVAL_TEXT) return t('automations.needs.workerApproval')
  return text
}

function limitText(w: WorkerView, t: Translate): string {
  const days = w.ask?.text === 'days'
  const n = days ? w.limits.days : w.wakeCount
  return t(`${D}.strip.${days ? 'limitDays' : 'limitWakes'}`, { n }, n)
}

const stoppedText = (w: WorkerView, t: Translate): string =>
  w.stoppedWhy === 'folder-gone'
    ? t(`${D}.strip.folderGone`)
    : t(`${D}.strip.failures`, { n: FAILURES })

export interface Result {
  /** "Merged · 2 wakes". */
  text: string
  /** "Merged". */
  result: string
  /** `false`: closed without merging, or ended by the operator. */
  done: boolean
}

export function resultOf(w: WorkerView, t: Translate): Result {
  const how = w.ended?.how
  const done = how === 'fact'
  const key =
    how === 'closed-unmerged'
      ? 'closed'
      : how === 'you'
        ? 'ended'
        : // Merged before it was green often enough: that ended it, not its checks.
          w.finish.kind === 'checks' && w.facts.pr === 'MERGED'
          ? 'merged'
          : { pr: 'merged', checks: 'checks', step: 'step', card: 'card', confirm: 'confirmed' }[
              w.finish.kind
            ]
  const result = t(`${W}.result.${key}`)
  const n = w.wakeCount
  return { text: t(`${W}.resultWakes`, { result, n }, n), result, done }
}

/** The day of a finished row: Today, Yesterday, else the short weekday. */
export function finishedDay(at: number, now: number, t: Translate, locale: string): string {
  const midnight = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0)
  const today = midnight(now)
  if (midnight(at) === today) return t('automations.detail.today')
  if (midnight(at) === midnight(today - 1)) return t('automations.detail.yesterday')
  return weekday(at, locale)
}

/** The head's second line: "{project} · {branch or step}" (PRD §7.7). */
export function whereLine(w: WorkerView, project: string): string {
  const at =
    w.finish.kind === 'step'
      ? w.finish.stepId
      : (w.branch ?? (w.finish.kind === 'checks' ? w.finish.branch : undefined))
  return [project, at].filter((part) => !!part).join(' · ')
}

// ── the card ────────────────────────────────────────────────────────────────

export interface NowLine {
  text: string
  /** A question or a problem: full ink, 500. */
  strong: boolean
}

function asleepLine(w: WorkerView, t: Translate): string {
  if (w.finish.kind === 'checks') {
    return t(`${W}.now.checks`, { greens: w.facts.greens ?? 0, times: w.finish.times })
  }
  const when = whenList(w, t)
  if (w.finish.kind === 'confirm') {
    return when ? t(`${W}.now.confirm`, { when }) : t(`${W}.now.confirmNoWakes`)
  }
  const waits = t(`${W}.now.${w.finish.kind}`)
  return when ? t(`${W}.now.withWakes`, { waits, when }) : waits
}

/** `HH:MM` within a day, else `YYYY-MM-DD HH:MM`, as the Needs you rows write a reset. */
const retryTime = (at: number, now: number): string =>
  at - now < DAY_MS ? clockTime(at) : `${localDay(at)} ${clockTime(at)}`

/** The card's two lines: the first of these that applies (design.md "Now-lines"). */
export function nowLine(w: WorkerView, t: Translate, now: number): NowLine {
  const plain = (text: string): NowLine => ({ text, strong: false })
  const strong = (text: string): NowLine => ({ text, strong: true })
  if (w.state === 'finished') return plain(resultOf(w, t).text)
  if (w.state === 'stopped') return strong(stoppedText(w, t))
  if (w.state === 'needs-you' && w.ask) {
    if (w.ask.kind === 'limit') return strong(limitText(w, t))
    if (w.ask.kind === 'approval') return strong(t('automations.needs.workerApproval'))
    if (w.ask.kind === 'confirm') {
      return strong(t('automations.needs.workerConfirm', { text: w.ask.text }))
    }
    return strong(askedText(w.ask.text, t))
  }
  if (w.waiting) return plain(t(`${W}.now.waiting.${w.waiting}`))
  if (w.retry) {
    const { at, why } = w.retry
    const text = t(`${W}.now.retry.${why}`, { time: retryTime(at, now) })
    return why === 'limit' ? plain(text) : strong(text)
  }
  if (w.talking) return plain(t(`${W}.now.talk`))
  if (w.facts.prUnread) return plain(t(`${W}.now.prUnread`))
  if (w.facts.stepUnread) return plain(t(`${W}.now.stepUnread`))
  if (w.starting) return plain(t(`${W}.now.starting`))
  if (w.state === 'working') {
    return plain(
      w.wokeLine
        ? t(`${D}.strip.woke`, { why: whyOf(w.wokeLine, t) })
        : t('automations.state.working')
    )
  }
  return plain(asleepLine(w, t))
}

/** The card's footer: how often it woke, and what is left. */
export function footerText(w: WorkerView, now: number, t: Translate): string {
  const n = w.wakeCount
  // A finished card lingering on the screen has no days left to say.
  if (w.state === 'finished') return t(`${W}.wakes`, { n }, n)
  if (cardState(w) === 'working' && w.wokeAt !== undefined) {
    return t(`${W}.wokeAgo`, { ago: sinceAgo(w.wokeAt, now, t), n, max: w.limits.wakes })
  }
  return t(`${W}.wokeTimes`, { n, left: daysLeft(w, now, t) }, n)
}

// ── the progress path ───────────────────────────────────────────────────────

export type PointMark = 'ok' | 'now' | 'ask' | 'err' | ''

export interface PathPoint {
  id: string
  label: string
  mark: PointMark
  /** Drawn under the label on the detail's `lg` path. */
  caption: string
}

interface Point {
  id: string
  label: string
  ok: boolean
}

function points(w: WorkerView, t: Translate): Point[] {
  const done = w.ended?.how === 'fact'
  const point = (id: string, ok: boolean, params?: Record<string, unknown>): Point => ({
    id,
    label: t(`${W}.point.${id.split('-')[0]}`, params),
    ok: done || ok
  })
  const hasPr = w.pr !== undefined
  switch (w.finish.kind) {
    case 'pr': {
      const green =
        w.facts.checks === 'passing' || (w.facts.pr !== undefined && w.facts.checks === 'unknown')
      return [
        point('opened', true),
        point('checks', green),
        point('review', false),
        point('merged', false)
      ]
    }
    case 'checks': {
      const { times } = w.finish
      const greens = w.facts.greens ?? 0
      if (times <= 1) {
        return [
          point('started', true),
          point('running', greens >= 1),
          point('greenOnly', greens >= 1)
        ]
      }
      const first = Math.max(1, times - 2)
      return [
        point('started', true),
        ...Array.from({ length: times - first + 1 }, (_, i) =>
          point(`green-${first + i}`, greens >= first + i, { n: first + i })
        )
      ]
    }
    case 'step':
    case 'card':
      return [
        point('started', true),
        point('prOpen', hasPr),
        point(w.finish.kind === 'step' ? 'checked' : 'review', false),
        point('done', false)
      ]
    case 'confirm':
      return [
        point('started', true),
        point('saysDone', w.ask?.kind === 'confirm'),
        point('youConfirm', false)
      ]
  }
}

const weekday = (ms: number, locale: string): string =>
  new Date(ms).toLocaleDateString(locale, { weekday: 'short' })

const dayTime = (ms: number, locale: string): string => `${weekday(ms, locale)} ${clockTime(ms)}`

export function pathPoints(w: WorkerView, t: Translate, locale: string): PathPoint[] {
  const all = points(w, t)
  const state = cardState(w)
  const current = w.state === 'finished' ? -1 : all.findIndex((p) => !p.ok)
  const ring: PointMark = state === 'needs-you' ? 'ask' : state === 'stopped' ? 'err' : 'now'

  return all.map((p, i): PathPoint => {
    const mark: PointMark = i === current ? ring : p.ok ? 'ok' : ''
    const last = i === all.length - 1
    let caption = ''
    if (i === 0) caption = dayTime(w.startedAt, locale)
    else if (mark === 'ask') caption = t(`${W}.cap.waitingYou`)
    else if (mark === 'err') caption = t(`${W}.cap.stopped`)
    else if (p.id === 'checks' && w.facts.checks) {
      const word = { passing: 'green', failing: 'red', pending: 'running' }[w.facts.checks]
      caption = word ? t(`${W}.cap.${word}`) : ''
    } else if (last) {
      caption = p.ok && w.ended ? dayTime(w.ended.at, locale) : t(`${W}.cap.endsHere`)
    }
    return { id: p.id, label: p.label, mark, caption }
  })
}

// ── the project's "What happened here" ───────────────────────────────────────

export interface ProjectEvent {
  id: string
  at: number
  time: string
  done: boolean
  text: string
}

/** The workers' part of the project's list: the last 7 days, newest first (PRD §7.13). */
export function projectEvents(
  details: readonly WorkerDetailView[],
  now: number,
  t: Translate
): ProjectEvent[] {
  const out: ProjectEvent[] = []
  for (const w of details) {
    const number = w.finish.kind === 'pr' ? w.finish.number : w.pr?.number
    w.events.forEach((e, i) => {
      // Going back to sleep follows every wake: it says nothing here.
      if (e.kind === 'slept' || e.at < now - WEEK_MS) return
      let text: string
      if (e.kind === 'finished') {
        const how = e.text as 'fact'
        text =
          w.finish.kind === 'pr' && how !== ('you' as string)
            ? t(`${D}.project.${how === ('closed-unmerged' as string) ? 'closed' : 'merged'}`, {
                pr: w.finish.number
              })
            : t(`${D}.project.finished`, {
                goal: w.goal,
                result: resultOf({ ...w, ended: { at: e.at, how } }, t).result
              })
      } else {
        const what = happened(w, e, t).text
        text =
          number === undefined
            ? t(`${D}.project.goal`, { goal: w.goal, what })
            : t(`${D}.project.pr`, { pr: number, what })
      }
      out.push({
        id: `${w.id}-${i}`,
        at: e.at,
        time: clockTime(e.at),
        done: e.kind === 'finished',
        text
      })
    })
  }
  return out.sort((a, b) => b.at - a.at)
}

export type ProjectRow<R> = { at: number; run: R } | { at: number; worker: ProjectEvent }

/** The runs' days with the workers' rows among them, newest first. */
export function projectDays(
  days: readonly RunDay[],
  workerRows: readonly ProjectEvent[]
): Array<{
  date: string
  start: number
  quiet: number
  rows: ProjectRow<RunDay['rows'][number]>[]
}> {
  const out = new Map(
    days.map((d) => [
      d.date,
      {
        date: d.date,
        start: d.start,
        quiet: d.quiet,
        rows: d.rows.map((run): ProjectRow<RunDay['rows'][number]> => ({ at: run.startedAt, run }))
      }
    ])
  )
  for (const worker of workerRows) {
    const date = localDay(worker.at)
    const day = out.get(date) ?? {
      date,
      start: new Date(worker.at).setHours(0, 0, 0, 0),
      quiet: 0,
      rows: []
    }
    day.rows.push({ at: worker.at, worker })
    out.set(date, day)
  }
  return [...out.values()]
    .map((d) => ({ ...d, rows: d.rows.sort((a, b) => b.at - a.at) }))
    .sort((a, b) => b.start - a.start)
}

// ── the detail ──────────────────────────────────────────────────────────────

export type DetailState = 'default' | 'working' | 'needs-you' | 'limit' | 'stopped' | 'done'

export function detailState(w: WorkerView): DetailState {
  const state = cardState(w)
  if (state === 'finished') return 'done'
  if (state === 'asleep') return 'default'
  if (state === 'needs-you' && w.ask?.kind === 'limit') return 'limit'
  return state
}

export type StripAction =
  'stop' | 'answer' | 'extend' | 'tryAgain' | 'openPr' | 'confirmNo' | 'confirmYes'

export interface Strip {
  tone: 'run' | 'you' | 'bad' | 'ok' | 'wait'
  title: string
  sub: string
  /** Ready answers, as text: the question is answered in the session. */
  chips: string[]
  actions: StripAction[]
}

export function stripModel(
  w: WorkerView,
  events: WorkerDetailView['events'],
  now: number,
  t: Translate,
  locale: string
): Strip | null {
  const strip = (
    tone: Strip['tone'],
    title: string,
    actions: StripAction[],
    sub = '',
    chips: string[] = []
  ): Strip => ({ tone, title, sub, chips, actions })
  const S = `${D}.strip`

  switch (detailState(w)) {
    case 'default': {
      const held = w.waiting || w.talking || w.facts.prUnread || w.facts.stepUnread
      if (w.retry && !w.waiting) {
        return strip(w.retry.why === 'limit' ? 'wait' : 'bad', nowLine(w, t, now).text, [])
      }
      return held ? strip('wait', nowLine(w, t, now).text, []) : null
    }
    case 'working': {
      const woke = events.findLast((e) => e.kind === 'woke')
      const line = woke?.text ?? w.wokeLine
      const sub = line ? t(`${S}.woke`, { why: whyOf(line, t) }) : ''
      // Stop does nothing while the wake is still being sent, so it is not offered then.
      if (w.starting) return strip('run', t(`${W}.now.starting`), [], sub)
      const since = woke?.at ?? w.wokeAt ?? w.startedAt
      return strip(
        'run',
        t(`${S}.working`, { duration: durationWords(since, now, t) }),
        ['stop'],
        sub
      )
    }
    case 'needs-you': {
      const ask = w.ask
      if (ask?.kind === 'confirm') {
        return strip(
          'you',
          t('automations.needs.confirmEnd'),
          ['confirmNo', 'confirmYes'],
          ask.text
        )
      }
      return strip(
        'you',
        nowLine(w, t, now).text,
        ['answer'],
        '',
        ask?.options?.slice(0, ANSWERS_SHOWN) ?? []
      )
    }
    case 'limit':
      return strip('you', limitText(w, t), ['extend'], t(`${S}.limitHint`))
    case 'stopped':
      return strip('bad', stoppedText(w, t), ['tryAgain'])
    case 'done': {
      const at = w.ended?.at ?? now
      const when = {
        date: new Date(at).toLocaleDateString(locale, {
          weekday: 'long',
          day: 'numeric',
          month: 'short'
        }),
        time: clockTime(at)
      }
      const how = w.ended?.how
      const title =
        how === 'you'
          ? t(`${S}.ended`, when)
          : w.finish.kind === 'pr'
            ? t(`${S}.${how === 'closed-unmerged' ? 'closed' : 'merged'}`, {
                ...when,
                pr: w.finish.number
              })
            : t(`${S}.done`, { ...when, result: resultOf(w, t).result })
      const n = w.wakeCount
      const sub = t(`${S}.doneStats`, {
        wakes: t(`${W}.wakes`, { n }, n),
        duration: durationWords(w.startedAt, at, t)
      })
      return strip('ok', title, w.pr ? ['openPr'] : [], sub)
    }
  }
}

export function headerActions(w: WorkerView): {
  openSession: boolean
  wakeNow: boolean
  end: boolean
} {
  const over = w.state === 'finished'
  return {
    openSession: w.sessionId !== undefined,
    wakeNow: cardState(w) === 'asleep',
    end: !over
  }
}

export interface Deal {
  ends: string
  wakes: string
  givesUp: string
  meter: { ratio: number; text: string }
  /** Why no comment wakes it, when the repository's collaborators cannot be read. */
  note: string | null
}

function endsText(w: WorkerView, t: Translate): string {
  const f = w.finish
  if (f.kind === 'pr') return t(`${D}.ends.pr`, { n: f.number })
  if (f.kind === 'checks') {
    return t(`${D}.ends.checks`, { branch: f.branch, n: f.times }, f.times)
  }
  return t(`${D}.ends.${f.kind}`)
}

export function dealModel(w: WorkerView, now: number, t: Translate): Deal {
  const when = whenList(w, t)
  const { days, wakes } = w.limits
  return {
    ends: endsText(w, t),
    wakes: when ? capital(when) : t(`${D}.wakesNothing`),
    givesUp: t(`${D}.givesUpValue`, { days, wakes }),
    meter: {
      ratio: Math.min(1, w.wakeCount / wakes),
      text: t(`${D}.meter`, { n: w.wakeCount, max: wakes, left: daysLeft(w, now, t) })
    },
    note: w.facts.collaboratorsUnreadable ? t(`${D}.unreadable`) : null
  }
}

export interface Allowed {
  text: string
  /** The mode's own name, when it can be named beside the sentence. */
  mode?: string
  /** Something may run unasked: the red note. */
  warn?: boolean
}

/**
 * What "Allowed to" says, in the New worker dialog and on the detail, from the mode the folder's
 * sessions start with. While it is being read (`null`) it says so and claims nothing; a read that
 * failed or could not tell is `unknown`, with the red note.
 */
export function allowedModel(read: StartupMode | null, t: Translate): Allowed {
  const F = `${D}.form`
  if (!read) return { text: t(`${F}.modeChecking`) }
  if (read.kind === 'unknown') return { text: t(`${F}.modeUnknown`), warn: true }
  const { mode } = read
  if (mode === 'bypassPermissions') return { text: t(`${F}.bypass`), warn: true }
  if (mode === 'acceptEdits') return { text: t(`${F}.modeAcceptEdits`), mode }
  if (read.unset) return { text: t(`${F}.modeUnset`), mode, warn: true }
  if (mode === 'auto') return { text: t(`${F}.modeAuto`), mode, warn: true }
  if (mode === 'dontAsk') return { text: t(`${F}.modeDontAsk`), mode }
  // Only a mode that asks may say approvals come to the operator.
  const asks = ['default', 'manual', 'plan'].includes(mode)
  return { text: asks ? t(`${D}.allowedValue`) : '', mode }
}

/**
 * The same on the detail of `w`. The mode of a session already running is not known: it started
 * with what the settings said then, so the sentence says only what the project starts with now.
 */
export function workerAllowed(w: WorkerView, read: StartupMode | null, t: Translate): Allowed {
  const allowed = allowedModel(read, t)
  const running =
    cardState(w) === 'working' ||
    (w.state === 'needs-you' && (w.ask?.kind === 'question' || w.ask?.kind === 'approval'))
  if (!running || !read) return allowed
  const note = t(`${D}.allowedRunning`)
  return { ...allowed, text: allowed.warn ? `${allowed.text} ${note}` : note }
}

/** What its session is doing, for the "Its session" panel. */
export function sessionText(w: WorkerView, t: Translate): string {
  const state = cardState(w)
  const key =
    state === 'working'
      ? 'running'
      : state === 'needs-you'
        ? 'waitingYou'
        : state === 'finished'
          ? 'kept'
          : 'asleep'
  return w.sessionId ? t(`${D}.session.${key}`) : t(`${D}.session.none`)
}

export type HappenedIcon =
  'woke' | 'done' | 'slept' | 'asked' | 'answered' | 'stopped' | 'start' | 'fresh'

export interface HappenedRow {
  at: number
  time: string
  icon: HappenedIcon
  text: string
}

export interface HappenedDay {
  key: number
  label: string
  rows: HappenedRow[]
}

export interface HappenedOptions {
  now: number
  t: Translate
  locale: string
  /** The name of the session that handed it off, when Harnu knows it. */
  startedBy: string | null
}

function happened(
  w: WorkerView,
  e: WorkerDetailView['events'][number],
  t: Translate
): { icon: HappenedIcon; text: string } {
  const E = `${D}.event`
  const say = (
    icon: HappenedIcon,
    key: string,
    params?: Record<string, unknown>
  ): { icon: HappenedIcon; text: string } => ({ icon, text: t(`${E}.${key}`, params) })
  switch (e.kind) {
    case 'woke':
      return say('woke', 'woke', { why: whyOf(e.text, t) })
    case 'slept':
      return say('slept', 'slept')
    case 'asked':
      return say('asked', e.text === 'approval' ? 'approval' : 'question')
    case 'answered':
      return say('answered', 'answered')
    case 'limit':
      return say('asked', e.text === 'days' ? 'limitDays' : 'limitWakes')
    case 'confirm':
      return say('asked', 'confirm')
    case 'extended':
      return say('answered', 'extended')
    case 'stopped':
      return e.text === 'folder-gone'
        ? say('stopped', 'folderGone')
        : say('stopped', 'failures', { n: FAILURES })
    case 'finished':
      return say('done', 'finished', {
        result: resultOf({ ...w, ended: { at: e.at, how: e.text as 'fact' } }, t).result
      })
    case 'new-session':
      return say('fresh', 'newSession')
  }
}

/** What happened, newest first, by local day, its start last. */
export function happenedDays(
  w: WorkerView,
  events: WorkerDetailView['events'],
  { now, t, locale, startedBy }: HappenedOptions
): HappenedDay[] {
  const started = startedBy
    ? t(`${D}.event.startedByName`, { name: startedBy })
    : t(`${D}.event.${w.origin.by === 'session' ? 'startedByAgent' : 'startedByYou'}`)
  const rows: HappenedRow[] = [
    ...events.map((e) => ({ at: e.at, time: clockTime(e.at), ...happened(w, e, t) })).reverse(),
    { at: w.startedAt, time: clockTime(w.startedAt), icon: 'start' as const, text: started }
  ]
  const midnight = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0)
  const today = midnight(now)
  const label = (start: number): string => {
    if (start === today) return t('automations.detail.today')
    if (midnight(today - 1) === start) return t('automations.detail.yesterday')
    return new Date(start).toLocaleDateString(locale, {
      weekday: 'long',
      day: 'numeric',
      month: 'short'
    })
  }
  const days: HappenedDay[] = []
  for (const row of rows) {
    const key = midnight(row.at)
    const last = days.at(-1)
    if (last?.key === key) last.rows.push(row)
    else days.push({ key, label: label(key), rows: [row] })
  }
  return days
}
