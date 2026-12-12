/**
 * Automations phase 3: the pure rules on what an automation reacts to. Phase 5 extends this module
 * with event matching, dedupe keys and joins.
 *
 * Framework-free and side-effect-free, per ADR-0001.
 */

import { globToRegExp, matchesGlob } from '../review-core'
import type { TaskState } from '../hook-state'
import type { Automation, Condition, Trigger, Trust } from './types'

/**
 * The facts conditions are checked against. Every field is optional: a clock run knows only `now`
 * and `timeZone`, so a stored event condition fails instead of letting it through.
 */
export interface ConditionContext {
  /** Epoch-ms of the run. */
  now?: number
  /** IANA name of the time zone `hours` is read in. */
  timeZone?: string
  draft?: boolean
  /** GitHub login of whoever caused the event. */
  login?: string
  branch?: string
  labels?: readonly string[]
  /** Changed files, relative to the repo root. */
  paths?: readonly string[]
  /** Failures in a row. */
  failedTimes?: number
}

/** Whether all of `conditions` hold. None of them is no restriction. */
export function evaluateConditions(
  conditions: readonly Condition[],
  context: ConditionContext
): boolean {
  return conditions.every((condition) => holds(condition, context))
}

function holds(condition: Condition, context: ConditionContext): boolean {
  switch (condition.kind) {
    case 'not-draft':
      return context.draft === false
    case 'people':
      return context.login !== undefined && includesName(condition.logins, context.login)
    case 'branch':
      // The whole name: `matchesGlob` would also let `main` match `fork/main` by its basename.
      return context.branch !== undefined && globToRegExp(condition.glob).test(context.branch)
    case 'label':
      return (
        context.labels !== undefined &&
        includesName(context.labels, condition.name) === condition.has
      )
    case 'paths':
      return (
        context.paths !== undefined &&
        context.paths.some((path) => condition.globs.some((glob) => matchesGlob(glob, path)))
      )
    case 'failed-times':
      return context.failedTimes !== undefined && context.failedTimes >= condition.n
    case 'hours':
      return withinHours(condition, context)
    default:
      // A kind written by a newer Harnu.
      return false
  }
}

/** GitHub logins and label names ignore case. */
function includesName(names: readonly string[], name: string): boolean {
  const wanted = name.toLowerCase()
  return names.some((n) => n.toLowerCase() === wanted)
}

/** `from` is inside the window and `to` is not, so equal ends make an empty window. */
function withinHours(window: { from: string; to: string }, context: ConditionContext): boolean {
  const { now, timeZone } = context
  if (now === undefined || timeZone === undefined) return false
  const from = minuteOfDay(window.from)
  const to = minuteOfDay(window.to)
  const at = minuteOfDay(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).format(now)
  )
  if (from === undefined || to === undefined || at === undefined) return false
  return from <= to ? at >= from && at < to : at >= from || at < to
}

function minuteOfDay(time: string): number | undefined {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time)
  return match ? Number(match[1]) * 60 + Number(match[2]) : undefined
}

/**
 * Who can cause `trigger`: the "Who writes it" column of PRD §6. Any `pr` event but a merge counts
 * as `others`, even with `mine`; only repo members merge.
 */
export function triggerTrust(trigger: Trigger): Trust {
  switch (trigger.kind) {
    case 'interval':
    case 'times':
    case 'session':
    case 'mission':
    case 'card':
    case 'file':
      return 'self'
    case 'pr':
      return trigger.on === 'merged' ? 'self' : 'others'
    case 'issue':
    default:
      // `default` is a kind written by a newer Harnu.
      return 'others'
  }
}

/**
 * PRD §5.10 rule 2: an automation that can make changes, and that a stranger can start, must say
 * whose events count. Phase 5 enforces it; nothing calls this before then (D-2).
 */
export function needsPeople(
  automation: Pick<Automation, 'mode' | 'triggers' | 'conditions'>
): boolean {
  return (
    automation.mode === 'act' &&
    automation.triggers.some((trigger) => triggerTrust(trigger) === 'others') &&
    !automation.conditions.some((condition) => condition.kind === 'people')
  )
}

// ---- Automations P5 S-2: the local events ------------------------------------------------------

/**
 * One thing that happened, in the shape every source emits (spec R-1 to R-6). Built only here, so
 * tests can feed it. `from`, `to` and `path` are the details R-2 matches a card or a file trigger on.
 */
export interface AutomationEvent {
  kind: Trigger['kind']
  /** The trigger's `on`, or `changed` for a file. */
  on: string
  /** The project folder it belongs to. */
  folder: string
  /** What one queued run stands for: `session:<id>`, `mission:<id>#<step>`, `card:T12`, `file:<path>`. */
  subject: string
  /** Dedupe key (R-3): `<subject>:<on>:<version>`. */
  key: string
  /** The `Trigger:` line (R-6): enum values and ids only. */
  line: string
  /** Facts for conditions, never prose. */
  facts: ConditionContext
  at: number
  /** A card's status before and after the move. */
  from?: string
  to?: string
  /** A file trigger's own path, as the operator wrote it. */
  path?: string
}

/**
 * `value` when it is a plain id or path a `Trigger:` line may carry, else `undefined`. No space, no
 * control character, no colon: nothing that could read as a second line or a second field.
 */
export function safeToken(value: string): string | undefined {
  return /^[A-Za-z0-9._/@#-]{1,120}$/.test(value) ? value : undefined
}

const SESSION_LABEL = {
  stopped: 'session stopped',
  'needs-input': 'session needs input',
  failed: 'session failed'
} as const

/**
 * The session source (D-4): `stopped` is the `Stop` hook moving the session into idle, at the end of
 * each turn; `needs-input` and `failed` fire on the move into them. A session an automation run
 * started (R-7), a subagent's own hook and a session whose folder is unknown emit nothing.
 */
export function sessionEvent(
  input: {
    sessionId: string
    folder?: string
    prev?: TaskState
    next: TaskState
    event: string
    ts: number
    agentId?: string
    failureReason?: string
  },
  ticks: ReadonlySet<string>
): AutomationEvent | null {
  const { sessionId, folder, prev, next, event, ts } = input
  if (!folder || input.agentId !== undefined || ticks.has(sessionId)) return null
  const id = safeToken(sessionId)
  if (!id) return null
  let on: keyof typeof SESSION_LABEL
  if (event === 'Stop' && next === 'idle') on = 'stopped'
  else if (next === 'needs-input' && prev !== 'needs-input') on = 'needs-input'
  else if (next === 'failed' && prev !== 'failed') on = 'failed'
  else return null
  const reason = on === 'failed' && input.failureReason ? safeToken(input.failureReason) : undefined
  const subject = `session:${id}`
  return {
    kind: 'session',
    on,
    folder,
    subject,
    key: `${subject}:${on}:${ts}`,
    line: ['Trigger: ' + SESSION_LABEL[on], id, ...(reason ? [reason] : [])].join(' · '),
    facts: {},
    at: ts
  }
}

/**
 * The mission source: the steps of one mission that moved into done since the last pass. No last
 * pass is the baseline (R-9), and a step the last pass did not see emits nothing.
 */
export function stepDoneEvents(
  prev: Readonly<Record<string, string>> | undefined,
  current: Readonly<Record<string, string>>,
  where: { folder: string; missionId: string; at: number }
): AutomationEvent[] {
  const missionId = safeToken(where.missionId)
  if (!prev || !missionId) return []
  const out: AutomationEvent[] = []
  for (const [stepId, state] of Object.entries(current)) {
    const before = prev[stepId]
    const step = safeToken(stepId)
    if (state !== 'done' || before === undefined || before === 'done' || !step) continue
    const subject = `mission:${missionId}#${step}`
    out.push({
      kind: 'mission',
      on: 'step-done',
      folder: where.folder,
      subject,
      key: `${subject}:step-done:done`,
      line: `Trigger: step done · ${missionId} · ${step}`,
      facts: {},
      at: where.at
    })
  }
  return out
}

/** A short stable name for a card whose id and slug are both unfit for a line. */
function hashOf(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}

/**
 * The card source: a card whose status changed since the last read. A card the last read did not
 * hold (new, or the baseline) emits nothing. The card's frontmatter id is quoted only when it is a
 * plain id; else its slug, else nothing.
 */
export function cardMovedEvent(
  prev: { status: string } | undefined,
  card: { id: string; slug: string; status: string },
  folder: string,
  at: number
): AutomationEvent | null {
  if (!prev || prev.status === card.status) return null
  const from = safeToken(prev.status)
  const to = safeToken(card.status)
  if (!from || !to) return null
  const id = safeToken(card.id) ?? safeToken(card.slug)
  const subject = `card:${id ?? '#' + hashOf(card.slug)}`
  return {
    kind: 'card',
    on: 'moved',
    folder,
    subject,
    key: `${subject}:moved:${to}`,
    line: `Trigger: card moved · ${id ?? 'card'} · ${from} → ${to}`,
    facts: {},
    from,
    to,
    at
  }
}

/** A trigger path in one spelling: no `./`, no trailing slash, `.` for the whole project. */
function normalPath(p: string): string {
  const parts = p.split(/[\\/]+/).filter((s) => s !== '' && s !== '.')
  return parts.length === 0 ? '.' : parts.join('/')
}

/**
 * Whether `p` can be a file trigger's path: text, relative, and inside the project once `.` and `..`
 * are resolved. An absolute path would never match a change (changes are relative to the project),
 * and anything else would throw where the watch resolves it, so both are skipped and refused.
 */
export function isProjectPath(p: unknown): p is string {
  if (typeof p !== 'string' || p.includes('\u0000')) return false
  if (/^[\\/]/.test(p) || /^[A-Za-z]:/.test(p)) return false
  let depth = 0
  for (const part of p.split(/[\\/]+/)) {
    if (part === '..') depth--
    else if (part !== '' && part !== '.') depth++
    if (depth < 0) return false
  }
  return true
}

/**
 * Whether a change at `changedRel` (relative to the project) is one the file trigger at `triggerPath`
 * listens to: the path itself or anything under it, never inside `.git/` or `node_modules/`.
 */
export function fileTriggerMatches(triggerPath: string, changedRel: string): boolean {
  const changed = normalPath(changedRel)
  const parts = changed.split('/')
  if (parts.includes('.git') || parts.includes('node_modules')) return false
  const path = normalPath(triggerPath)
  return path === '.' || changed === path || changed.startsWith(path + '/')
}

/** At most this many changed paths ride an event's facts. */
const FILE_FACT_PATHS = 50

/** The file source: one event per settled change, named by the trigger's own path. */
export function fileChangedEvent(input: {
  folder: string
  triggerPath: string
  /** The changed file or files (a debounced burst), relative to the project. */
  changed: string | readonly string[]
  mtimeMs: number
  at: number
}): AutomationEvent {
  const path = input.triggerPath
  const shown = safeToken(normalPath(path))
  const subject = `file:${path}`
  return {
    kind: 'file',
    on: 'changed',
    folder: input.folder,
    subject,
    key: `${subject}:changed:${Math.round(input.mtimeMs)}`,
    line: `Trigger: file changed · ${shown ?? 'file'}`,
    facts: {
      paths: [
        ...new Set(
          (typeof input.changed === 'string' ? [input.changed] : input.changed).map(normalPath)
        )
      ].slice(0, FILE_FACT_PATHS)
    },
    path,
    at: input.at
  }
}

/** What the local sources must watch for the automations as they are now. */
export interface WantedSources {
  session: boolean
  missionFolders: Set<string>
  cardFolders: Set<string>
  /** Project folder to the trigger paths named in it. */
  files: Map<string, Set<string>>
}

/**
 * A source runs only while an enabled automation has a trigger that needs it, in a project that is
 * not paused (spec § Sources). Clock, PR and issue triggers need no local source.
 */
export function wantedSources(
  automations: readonly Pick<Automation, 'enabled' | 'triggers' | 'folders' | 'perFolder'>[]
): WantedSources {
  const wanted: WantedSources = {
    session: false,
    missionFolders: new Set(),
    cardFolders: new Set(),
    files: new Map()
  }
  for (const a of automations) {
    if (!a.enabled) continue
    for (const folder of a.folders) {
      if (a.perFolder[folder]?.paused) continue
      for (const t of a.triggers) {
        if (t.kind === 'session') wanted.session = true
        else if (t.kind === 'mission') wanted.missionFolders.add(folder)
        else if (t.kind === 'card') wanted.cardFolders.add(folder)
        else if (t.kind === 'file') {
          if (!isProjectPath(t.path)) continue
          const paths = wanted.files.get(folder) ?? new Set<string>()
          paths.add(t.path)
          wanted.files.set(folder, paths)
        }
      }
    }
  }
  return wanted
}
