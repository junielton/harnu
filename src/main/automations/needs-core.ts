/**
 * Automations P4 S-3: the Needs you rows (`docs/specs/2026-12-08-automations-p4-screen/spec.md`
 * §Needs you, PRD §5.4).
 *
 * Pure: from the stored automations and the old-watchdog offer, the rows the takeover shows and the
 * Your move cards file. One problem is one row, whatever it stops: a sign-in that pauses five
 * automations, one automation paused by failures in three projects, one folder missing from three
 * automations. A row has no dismiss; it leaves when its cause does, which is why its `id` is the
 * cause (`signin:<service>`, `failures:<automationId>`, `folder-gone:<folder>`, `watchdogs`).
 *
 * Mission step stp-12 adds the two rows phase 4 still owed (spec NG-7): `transient:<automationId>`,
 * a transient failure past 24 hours (PRD §5.1), and `usage-limit`, one row for every automation a
 * usage limit holds while its reset is more than 5 hours away (PRD §10). Both depend on the clock as
 * well as the store, so {@link nextNeedsChangeAt} tells the shell when to look again. Its delta 1
 * (the operator's answer to blocker blk-5) adds `unmigrated`: the old entries the migration could
 * not move and the entries `store.ts` could not read, one red row with **Show file** and
 * **Remove**. Retired stewards are not counted: boot removes them and says so once.
 *
 * Automations P5 S-5 (R-11) adds `many-events:<automationId>`: a project's queue went over 20 and
 * every run but the 5 newest waits. **Run all** releases them, **Only the newest 5** drops them; the
 * engine keeps running the 5 newest meanwhile (`engine-core.ts#answerManyEvents`).
 *
 * Automations P8 S-3 adds `no-sandbox:<automationId>`: a bot's make-changes routine that this computer
 * cannot protect. Its second line says what to install; it leaves when a check of the sandbox passes.
 *
 * `no-curl`: a bot that runs commands started on a computer without `curl`, so Harnu hears nothing from it. One
 * row, whatever the number of bots; it leaves when `curl` is there.
 *
 * S-5 adds `proposals:<botId>`: one row per bot whose suggestions wait for an answer, with their number.
 *
 * {@link planNeedsAct} turns a row's button into what main must do. Choose folder and Remove it
 * here are planned here as the rewritten automations, so the shell only writes what was decided.
 */

import {
  SIGN_IN_COMMAND,
  TRANSIENT_NOTICE_AFTER_MS,
  USAGE_LIMIT_ROW_AFTER_MS,
  type SignInService
} from '../scheduler-failure-core'
import { answerManyEvents } from './engine-core'
import type { Automation, Bot, BotProposal, FolderState } from './types'

export type NeedsKind =
  | 'signin'
  | 'failures'
  | 'folder-gone'
  | 'watchdogs'
  | 'transient'
  | 'usage-limit'
  | 'unmigrated'
  | 'many-events'
  | 'no-sandbox'
  | 'no-curl'
  | 'proposals'
export type NeedsTone = 'red' | 'amber'
/** A row's buttons. `open` and `review` are the window's own; main acts on the others. */
export type NeedsAction =
  | 'open'
  | 'copyCommand'
  | 'tryAgain'
  | 'chooseFolder'
  | 'removeHere'
  | 'keep'
  | 'review'
  | 'showFile'
  | 'removeUnmigrated'
  | 'runAll'
  | 'onlyNewest'

/** One automation a row stops, with the projects it stops it in. */
export interface NeedsSubject {
  automationId: string
  name: string
  folders: string[]
}

export interface NeedsRow {
  /** Stable, from the cause: the same problem keeps the same id. */
  id: string
  kind: NeedsKind
  tone: NeedsTone
  /** When the cause began: the oldest pause it holds, or when the offer was filed. */
  since: number
  /** Ordered by name, then id. Empty for the watchdogs row. */
  subjects: NeedsSubject[]
  /** The buttons in order; the last is the one that solves it. */
  actions: NeedsAction[]
  /** The copy key and its parameters (`automations.needs.*`, `automations.update.row`). */
  text: { key: string; params: Record<string, string> }
  /** No-sandbox and no-curl: what to do about it, the row's second line. */
  note?: { key: string; params: Record<string, string> }
  /** The English sentence of `text`, for a card's fallback. */
  ask: string
  /** Sign-in only. */
  service?: SignInService
  /** Sign-in: the command that signs in again. No-sandbox and no-curl: the one that installs what is missing. */
  command?: string
  /** Folder-gone only: the missing folder. */
  folder?: string
  /** Folder-gone only: the automations for which it is the last project, which Remove it here keeps. */
  lastOf?: string[]
  /** Usage-limit only: epoch-ms the limit resets, the latest of the pauses it holds. */
  resetAt?: number
  /** Unmigrated only: the projects the entries name, sorted; a Your move card's label. */
  cardFolders?: string[]
}

/** The entries kept in `unmigrated` that Needs you owes a row for (retired stewards left out). */
export interface UnmigratedNeed {
  n: number
  /** When they were set aside, as near as Harnu knows (the old file's time); for ordering. */
  since: number
  /** The projects the entries name, when they name any. */
  folders?: string[]
}

/** Phase 2's offer to review old watchdogs, while it is open (not answered, some left). */
export interface WatchdogNeed {
  n: number
  since: number
}

export interface NeedsInput<A extends Automation = Automation> {
  automations: readonly A[]
  watchdogs?: WatchdogNeed | null
  unmigrated?: UnmigratedNeed | null
  /** Automations P8: the bots, by whose name a routine without a sandbox is told. */
  bots?: readonly Pick<Bot, 'id' | 'name'>[]
  /** Automations P8: every stored suggestion of a bot, answered ones too. */
  proposals?: readonly BotProposal[]
  /** What the last check of the sandbox said to do, in the operator's words and in English. */
  sandbox?: { note?: NonNullable<NeedsRow['note']>; english?: string; command?: string }
  /** Since when a bot that runs commands has started without `curl`, and how to install it. */
  noCurl?: { since: number; command?: string } | null
  /** Epoch-ms the rows are judged at: the transient and usage-limit rows depend on it. Default now. */
  now?: number
}

export interface NeedsActRequest {
  rowId: string
  action: NeedsAction
  /** Choose folder only: the folder the operator picked. */
  folder?: string
}

/** What a button asks of main. `write` holds only the automations that change. */
export type NeedsPlan<A extends Automation = Automation> =
  | { tryAgain: string[] }
  | { write: A[] }
  | { copy: string }
  | { keepWatchdogs: true }
  | { showFile: true }
  | { removeUnmigrated: true }
  | { error: 'ROW_NOT_FOUND' | 'NOT_AN_ACTION' | 'BAD_FOLDER' }

const SERVICE_NAME: Readonly<Record<SignInService, string>> = { gh: 'GitHub', claude: 'Claude' }

/** The project a folder names: its last path segment. */
export function projectName(folder: string): string {
  const parts = folder.split(/[\\/]+/).filter((p) => p.length > 0)
  return parts[parts.length - 1] ?? folder
}

const fill = (template: string, params: Record<string, string>): string =>
  template.replace(/\{(\w+)\}/g, (m, k: string) => params[k] ?? m)

/** The English of each copy key, as `en.json` says it (spec §Phase 4 copy). */
const ENGLISH: Readonly<Record<string, string>> = {
  'automations.needs.signIn': '{service} sign-in expired, so {name} is paused',
  'automations.needs.signInMany': '{service} sign-in expired, so {n} automations are paused',
  'automations.needs.failures': '{name} failed 3 times in {project}',
  'automations.needs.failuresMany': '{name} failed 3 times in {n} projects',
  'automations.needs.folderGone': '{project} was not found',
  'automations.needs.folderGoneLast':
    '{project} was not found, and it is the only project of {name}. Delete {name} or choose a folder.',
  'automations.needs.transient':
    '{name} has hit network or service errors for 24 hours in {project}',
  'automations.needs.transientMany':
    '{name} has hit network or service errors for 24 hours in {n} projects',
  'automations.needs.usageLimit': 'Usage limit reached, so {name} waits until {time}',
  'automations.needs.usageLimitMany': 'Usage limit reached, so {n} automations wait until {time}',
  'automations.needs.unmigrated': '{n} old entries could not be moved to Automations',
  'automations.needs.manyEvents': '{n} PRs at once. Run all, or only the newest 5?',
  'automations.needs.proposals': '{bot} suggests {n} changes',
  'automations.needs.noCurl':
    'Harnu cannot see what bots that run commands are doing, because curl is missing',
  'automations.bot.noSandboxLinux': 'Install what is missing: {command}',
  'automations.bot.noSandbox':
    '{routine} is paused: this computer cannot protect the rules of {bot} while it runs commands',
  'automations.update.row': '{n} old delivery watchdogs are no longer needed'
}

const pad = (n: number): string => String(n).padStart(2, '0')

/**
 * When a usage limit resets, in the computer's time zone: `HH:MM` within a day, else
 * `YYYY-MM-DD HH:MM` (a weekly limit). The same `HH:MM` the run rows use, in every locale.
 */
export function resetLabel(resetAt: number, now: number): string {
  const d = new Date(resetAt)
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  if (resetAt - now < 24 * 60 * 60_000) return time
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`
}

/** A transient pause, read as one of the two clock rows, or neither. */
type ClockCause =
  { row: 'transient' | 'usage-limit' | null; changesAt?: number; resetAt?: number } | undefined

/**
 * What a transient pause means for Needs you at `now`. A pause carrying a usage limit's reset
 * follows the usage-limit rule alone (a row while the reset is more than 5 hours away); any other
 * transient pause is a row once it is more than 24 hours old. `changesAt` is the next instant the
 * answer changes, if it does.
 */
function clockCause(paused: FolderState['paused'], now: number): ClockCause {
  if (paused?.why !== 'transient') return undefined
  if (paused.resetAt !== undefined) {
    const leaves = paused.resetAt - USAGE_LIMIT_ROW_AFTER_MS
    return now < leaves
      ? { row: 'usage-limit', changesAt: leaves, resetAt: paused.resetAt }
      : { row: null }
  }
  const appears = paused.since + TRANSIENT_NOTICE_AFTER_MS + 1
  return now >= appears ? { row: 'transient' } : { row: null, changesAt: appears }
}

const text = (key: string, params: Record<string, string>): Pick<NeedsRow, 'text' | 'ask'> => ({
  text: { key, params },
  ask: fill(ENGLISH[key] ?? key, params)
})

const TONE_RANK: Readonly<Record<NeedsTone, number>> = { red: 0, amber: 1 }

const bySubject = (x: NeedsSubject, y: NeedsSubject): number =>
  x.name.localeCompare(y.name) || x.automationId.localeCompare(y.automationId)

/** Collects the paused projects of one row. */
interface Bucket {
  since: number
  subjects: Map<string, NeedsSubject>
}

function add(
  buckets: Map<string, Bucket>,
  key: string,
  a: Automation,
  folder: string,
  since: number
): void {
  const b = buckets.get(key) ?? { since, subjects: new Map<string, NeedsSubject>() }
  b.since = Math.min(b.since, since)
  const s = b.subjects.get(a.id) ?? { automationId: a.id, name: a.name, folders: [] }
  s.folders.push(folder)
  b.subjects.set(a.id, s)
  buckets.set(key, b)
}

const subjectsOf = (b: Bucket): NeedsSubject[] => [...b.subjects.values()].sort(bySubject)

/** The rows, red before amber, then oldest first. */
export function needsRows<A extends Automation>(input: NeedsInput<A>): NeedsRow[] {
  const now = input.now ?? Date.now()
  const signIn = new Map<string, Bucket>()
  const failures = new Map<string, Bucket>()
  const gone = new Map<string, Bucket>()
  const transient = new Map<string, Bucket>()
  const limited = new Map<string, Bucket>()
  const many = new Map<string, Bucket>()
  const unprotected = new Map<string, Bucket>()
  /** The queued runs of each automation's held projects: the `{n}` of its row. */
  const manyQueued = new Map<string, number>()
  let resetAt = 0
  for (const a of input.automations) {
    for (const folder of a.folders) {
      const state = a.perFolder[folder]
      // R-11: an open many-events mark, on an automation that is on (turning it off drops the queue).
      if (a.enabled && state?.manyEvents && state.manyEvents.answer === undefined) {
        add(many, a.id, a, folder, state.manyEvents.since)
        manyQueued.set(a.id, (manyQueued.get(a.id) ?? 0) + (state.queue?.length ?? 0))
      }
      const paused = state?.paused
      if (!paused) continue
      // A folder that is gone holds its project whether or not the automation is on; the other
      // causes stop mattering once the operator turns it off.
      if (paused.why === 'folder-gone') add(gone, folder, a, folder, paused.since)
      else if (!a.enabled) continue
      else if (paused.why === 'sign-in')
        add(signIn, paused.service ?? 'claude', a, folder, paused.since)
      else if (paused.why === 'failures') add(failures, a.id, a, folder, paused.since)
      else if (paused.why === 'no-sandbox') add(unprotected, a.id, a, folder, paused.since)
      else {
        const cause = clockCause(paused, now)
        if (cause?.row === 'transient') add(transient, a.id, a, folder, paused.since)
        else if (cause?.row === 'usage-limit') {
          add(limited, 'usage-limit', a, folder, paused.since)
          resetAt = Math.max(resetAt, cause.resetAt ?? 0)
        }
      }
    }
  }

  const rows: NeedsRow[] = []
  for (const [service, b] of signIn) {
    const s = service as SignInService
    const subjects = subjectsOf(b)
    const params: Record<string, string> =
      subjects.length === 1
        ? { service: SERVICE_NAME[s], name: subjects[0].name }
        : { service: SERVICE_NAME[s], n: String(subjects.length) }
    rows.push({
      id: `signin:${s}`,
      kind: 'signin',
      tone: 'red',
      since: b.since,
      subjects,
      actions: ['open', 'copyCommand'],
      ...text(
        subjects.length === 1 ? 'automations.needs.signIn' : 'automations.needs.signInMany',
        params
      ),
      service: s,
      command: SIGN_IN_COMMAND[s]
    })
  }
  for (const [id, b] of failures) {
    const [subject] = subjectsOf(b)
    const one = subject.folders.length === 1
    rows.push({
      id: `failures:${id}`,
      kind: 'failures',
      tone: 'red',
      since: b.since,
      subjects: [subject],
      actions: ['open', 'tryAgain'],
      ...(one
        ? text('automations.needs.failures', {
            name: subject.name,
            project: projectName(subject.folders[0])
          })
        : text('automations.needs.failuresMany', {
            name: subject.name,
            n: String(subject.folders.length)
          }))
    })
  }
  for (const [id, b] of unprotected) {
    const [subject] = subjectsOf(b)
    const owner = input.automations.find((a) => a.id === id)?.ownerBot
    const { note, english, command } = input.sandbox ?? {}
    const said = text('automations.bot.noSandbox', {
      routine: subject.name,
      bot: input.bots?.find((x) => x.id === owner)?.name ?? ''
    })
    rows.push({
      id: `no-sandbox:${id}`,
      kind: 'no-sandbox',
      tone: 'red',
      since: b.since,
      subjects: [subject],
      actions: [...(command ? (['copyCommand'] as const) : []), 'tryAgain'],
      text: said.text,
      ask: english ? `${said.ask}. ${english}` : said.ask,
      ...(note ? { note } : {}),
      ...(command ? { command } : {})
    })
  }
  if (input.noCurl && input.bots?.length) {
    const { since, command } = input.noCurl
    const said = text('automations.needs.noCurl', {})
    const how = text('automations.bot.noSandboxLinux', { command: command ?? 'curl' })
    rows.push({
      id: 'no-curl',
      kind: 'no-curl',
      tone: 'amber',
      since,
      subjects: [],
      actions: [...(command ? (['copyCommand'] as const) : []), 'tryAgain'],
      text: said.text,
      ask: `${said.ask}. ${how.ask}`,
      note: how.text,
      ...(command ? { command } : {})
    })
  }
  for (const [folder, b] of gone) {
    const subjects = subjectsOf(b)
    const owners = new Map(input.automations.map((a) => [a.id, a]))
    const lastOf = subjects
      .filter((s) => (owners.get(s.automationId)?.folders.length ?? 0) <= 1)
      .map((s) => s.automationId)
    const project = projectName(folder)
    const lastName = subjects.find((s) => lastOf.includes(s.automationId))?.name
    rows.push({
      id: `folder-gone:${folder}`,
      kind: 'folder-gone',
      tone: 'amber',
      since: b.since,
      subjects,
      // With nothing it could remove, Remove it here is not offered.
      actions:
        lastOf.length === subjects.length ? ['chooseFolder'] : ['removeHere', 'chooseFolder'],
      ...(lastName !== undefined
        ? text('automations.needs.folderGoneLast', { project, name: lastName })
        : text('automations.needs.folderGone', { project })),
      folder,
      lastOf
    })
  }
  for (const [id, b] of transient) {
    const [subject] = subjectsOf(b)
    const one = subject.folders.length === 1
    rows.push({
      id: `transient:${id}`,
      kind: 'transient',
      tone: 'amber',
      since: b.since,
      subjects: [subject],
      actions: ['open', 'tryAgain'],
      ...(one
        ? text('automations.needs.transient', {
            name: subject.name,
            project: projectName(subject.folders[0])
          })
        : text('automations.needs.transientMany', {
            name: subject.name,
            n: String(subject.folders.length)
          }))
    })
  }
  for (const b of limited.values()) {
    const subjects = subjectsOf(b)
    const time = resetLabel(resetAt, now)
    rows.push({
      id: 'usage-limit',
      kind: 'usage-limit',
      tone: 'amber',
      since: b.since,
      subjects,
      actions: ['open', 'tryAgain'],
      ...(subjects.length === 1
        ? text('automations.needs.usageLimit', { name: subjects[0].name, time })
        : text('automations.needs.usageLimitMany', { n: String(subjects.length), time })),
      resetAt
    })
  }
  for (const [id, b] of many) {
    const [subject] = subjectsOf(b)
    rows.push({
      id: `many-events:${id}`,
      kind: 'many-events',
      tone: 'amber',
      since: b.since,
      subjects: [subject],
      actions: ['runAll', 'onlyNewest'],
      ...text('automations.needs.manyEvents', { n: String(manyQueued.get(id) ?? 0) })
    })
  }
  if (input.unmigrated && input.unmigrated.n > 0) {
    const n = String(input.unmigrated.n)
    const folders = [...new Set(input.unmigrated.folders ?? [])].sort()
    rows.push({
      id: 'unmigrated',
      kind: 'unmigrated',
      tone: 'red',
      since: input.unmigrated.since,
      subjects: [],
      actions: ['showFile', 'removeUnmigrated'],
      text: { key: 'automations.needs.unmigrated', params: { n } },
      ask:
        input.unmigrated.n === 1
          ? '1 old entry could not be moved to Automations'
          : fill(ENGLISH['automations.needs.unmigrated'], { n }),
      ...(folders.length > 0 ? { cardFolders: folders } : {})
    })
  }
  for (const bot of input.bots ?? []) {
    const waiting = (input.proposals ?? []).filter(
      (p) => p.botId === bot.id && ['open', 'moved', 'unfit'].includes(p.state)
    )
    if (waiting.length === 0) continue
    const said = text('automations.needs.proposals', { bot: bot.name, n: String(waiting.length) })
    rows.push({
      id: `proposals:${bot.id}`,
      kind: 'proposals',
      tone: 'amber',
      since: Math.min(...waiting.map((p) => p.readAt)),
      subjects: [],
      actions: ['review'],
      ...said,
      ...(waiting.length === 1 ? { ask: `${bot.name} suggests 1 change` } : {})
    })
  }
  if (input.watchdogs) {
    const n = String(input.watchdogs.n)
    rows.push({
      id: 'watchdogs',
      kind: 'watchdogs',
      tone: 'amber',
      since: input.watchdogs.since,
      subjects: [],
      actions: ['keep', 'review'],
      text: { key: 'automations.update.row', params: { n } },
      ask:
        input.watchdogs.n === 1
          ? '1 old delivery watchdog is no longer needed'
          : fill(ENGLISH['automations.update.row'], { n })
    })
  }
  return rows.sort(
    (x, y) => TONE_RANK[x.tone] - TONE_RANK[y.tone] || x.since - y.since || x.id.localeCompare(y.id)
  )
}

/**
 * The next instant after `now` at which a row appears or leaves without the store changing: a
 * transient pause turning 24 hours old, a usage limit's reset coming within 5 hours. `undefined`
 * when no pause waits on the clock, so a screen with nothing to show schedules nothing.
 */
export function nextNeedsChangeAt(
  input: Pick<NeedsInput, 'automations'>,
  now: number
): number | undefined {
  let next: number | undefined
  for (const a of input.automations) {
    if (!a.enabled) continue
    for (const folder of a.folders) {
      const at = clockCause(a.perFolder[folder]?.paused, now)?.changesAt
      if (at !== undefined && at > now && (next === undefined || at < next)) next = at
    }
  }
  return next
}

/** What a project carries to the folder that replaces it: its clocks, never its pause. */
function moved(prev: FolderState | undefined): FolderState {
  return {
    failureStreak: 0,
    seenKeys: prev?.seenKeys ?? [],
    ...(prev?.lastRunAt !== undefined ? { lastRunAt: prev.lastRunAt } : {})
  }
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _dropped, ...rest } = record
  void _dropped
  return rest
}

/**
 * `a` with `missing` replaced by `picked`, in place. An automation that already has `picked` just
 * drops `missing`, so neither `folders` nor `perFolder` ever holds a duplicate.
 */
export function replaceFolder<A extends Automation>(a: A, missing: string, picked: string): A {
  if (!a.folders.includes(missing)) return a
  const perFolder = without(a.perFolder, missing)
  if (a.folders.includes(picked)) {
    return { ...a, folders: a.folders.filter((f) => f !== missing), perFolder }
  }
  return {
    ...a,
    folders: a.folders.map((f) => (f === missing ? picked : f)),
    perFolder: { ...perFolder, [picked]: moved(a.perFolder[missing]) }
  }
}

/** `a` without `missing`; an automation for which it is the last project is left as it is. */
export function removeFolder<A extends Automation>(a: A, missing: string): A {
  if (!a.folders.includes(missing) || a.folders.length <= 1) return a
  return {
    ...a,
    folders: a.folders.filter((f) => f !== missing),
    perFolder: without(a.perFolder, missing)
  }
}

/** What `req` asks of main, decided on `input` as it is now. */
export function planNeedsAct<A extends Automation>(
  input: NeedsInput<A>,
  req: NeedsActRequest
): NeedsPlan<A> {
  const row = needsRows(input).find((r) => r.id === req.rowId)
  if (!row) return { error: 'ROW_NOT_FOUND' }
  if (!row.actions.includes(req.action)) return { error: 'NOT_AN_ACTION' }
  const named = new Set(row.subjects.map((s) => s.automationId))
  const rewrite = (change: (a: A) => A): { write: A[] } => ({
    write: input.automations.flatMap((a) => {
      if (!named.has(a.id)) return []
      const next = change(a)
      return next === a ? [] : [next]
    })
  })
  switch (req.action) {
    case 'tryAgain':
      return { tryAgain: row.subjects.map((s) => s.automationId) }
    case 'copyCommand':
      return row.command ? { copy: row.command } : { error: 'NOT_AN_ACTION' }
    case 'keep':
      return { keepWatchdogs: true }
    case 'showFile':
      return { showFile: true }
    case 'removeUnmigrated':
      return { removeUnmigrated: true }
    case 'chooseFolder': {
      const missing = row.folder as string
      const picked = req.folder
      if (typeof picked !== 'string' || picked.length === 0 || picked === missing) {
        return { error: 'BAD_FOLDER' }
      }
      return rewrite((a) => replaceFolder(a, missing, picked))
    }
    case 'removeHere':
      return rewrite((a) => removeFolder(a, row.folder as string))
    case 'runAll':
    case 'onlyNewest': {
      const answer = req.action === 'runAll' ? 'all' : 'newest'
      const now = input.now ?? Date.now()
      return rewrite((a) => {
        const open = a.folders.filter((f) => {
          const mark = a.perFolder[f]?.manyEvents
          return mark !== undefined && mark.answer === undefined
        })
        if (open.length === 0) return a
        const perFolder = { ...a.perFolder }
        for (const f of open) perFolder[f] = answerManyEvents(perFolder[f], answer, now)
        return { ...a, perFolder }
      })
    }
    default:
      return { error: 'NOT_AN_ACTION' }
  }
}
