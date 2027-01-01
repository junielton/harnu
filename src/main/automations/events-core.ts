/**
 * Automations phase 3: the pure rules on what an automation reacts to. Phase 5 extends this module
 * with event matching, dedupe keys and joins.
 *
 * Framework-free and side-effect-free, per ADR-0001.
 */

import { globToRegExp, matchesGlob } from '../review-core'
import { isMemoryTemp } from '../mcp/memory-write-note'
import type { TaskState } from '../hook-state'
import { checkState } from '../pr-stack-core'
import { GITHUB_LOGIN_RE, type ReaderIssue, type ReaderPr } from './github-reader-core'
import type { Automation, Condition, OwnProbe, Trigger, Trust } from './types'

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
  /**
   * A review request or a reply (D-6): the PR's author, `null` when it could not be read. Absent for
   * every other kind, whose `login` already is the author.
   */
  author?: string | null
  /** The operator's own login: it always passes the author half of D-6. */
  viewer?: string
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
      return (
        context.login !== undefined &&
        includesName(condition.logins, context.login) &&
        authorPasses(condition.logins, context)
      )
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

/** D-6: the PR's author is on the list or is the operator; nothing to check when there is no author fact. */
function authorPasses(logins: readonly string[], context: ConditionContext): boolean {
  const { author, viewer } = context
  if (author === undefined) return true
  if (author === null) return false
  return includesName(logins, author) || (viewer !== undefined && includesName([viewer], author))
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
 * as `others`; only repo members merge. A check on your own PR (`mine`) is yours too (R-10): PRD §6
 * says checks are written by others only on other people's PRs.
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
      if (trigger.on === 'merged') return 'self'
      return trigger.mine === true && (trigger.on === 'check-red' || trigger.on === 'check-green')
        ? 'self'
        : 'others'
    case 'issue':
    default:
      // `default` is a kind written by a newer Harnu.
      return 'others'
  }
}

/**
 * PRD §5.10 rule 2: an automation that can make changes, and that a stranger can start, must say
 * whose events count (R-10). The verbs, the form's save and the engine enforce it.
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
  /** A PR event: whether the PR's author is the operator (R-2 matches a trigger's `mine` on it). */
  mine?: boolean
  /**
   * T90: what the run ledger judges whether a run of the automation made this change by. Only a file,
   * a card and a step-done event carry any; none means no run can own it.
   */
  probes?: OwnProbe[]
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
  where: { folder: string; missionId: string; at: number },
  /**
   * T90: per step, the session whose stored settle closed it, for the run ledger. Only for a step with
   * no fact criterion: a fact has no time, so a step one of them closed is no run's own.
   */
  closers: Readonly<Record<string, string>> = {}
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
      at: where.at,
      ...(closers[stepId] ? { probes: [{ kind: 'settle' as const, by: closers[stepId] }] } : {})
    })
  }
  return out
}

/**
 * T90: per step, the session whose stored settle was the latest, for the run ledger: the step-done
 * event of a step closed by settles alone names who closed it. A step with a fact criterion names no
 * one (a fact has no time, so a fact may have closed it), nor does one with an unsettled criterion.
 */
export function stepClosers(
  steps: readonly {
    id: string
    acs: readonly { by: string; settled?: { at: string; by: string } }[]
  }[]
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const step of steps) {
    if (step.acs.length === 0 || step.acs.some((c) => c.by === 'fact' || !c.settled)) continue
    let latest: { at: number; by: string } | undefined
    for (const c of step.acs) {
      const at = Date.parse(c.settled!.at)
      if (!Number.isFinite(at)) continue
      if (!latest || at >= latest.at) latest = { at, by: c.settled!.by }
    }
    if (latest && latest.by && latest.by !== 'operator') out[step.id] = latest.by
  }
  return out
}

/** A short stable name for a card whose id and slug are both unfit for a line. */
export function hashOf(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}

/**
 * The card source: a card whose status changed since the last read. A card the last read did not
 * hold (new, or the baseline) emits nothing. The card's frontmatter id is quoted only when it is a
 * plain id; else its slug, else nothing. The key ends with the card file's mtime when the read has it
 * (R-3), so review → in progress → review is two moves, not one seen twice.
 */
export function cardMovedEvent(
  prev: { status: string } | undefined,
  card: { id: string; slug: string; status: string; mtimeMs?: number; file?: string },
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
    key:
      card.mtimeMs !== undefined && Number.isFinite(card.mtimeMs)
        ? `${subject}:moved:${to}:${Math.trunc(card.mtimeMs)}`
        : `${subject}:moved:${to}`,
    line: `Trigger: card moved · ${id ?? 'card'} · ${from} → ${to}`,
    facts: {},
    from,
    to,
    at,
    // T90: the card file as it was read, for the run ledger.
    ...(card.file && card.mtimeMs !== undefined && Number.isFinite(card.mtimeMs)
      ? { probes: [{ kind: 'write' as const, file: card.file, mtimeMs: card.mtimeMs }] }
      : {})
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
 * The link cache a `memory_query` writes: an automation that searches would start itself again. It is
 * the `.index` of a memory folder in the repo, or of a central one, `<name>--<8 hex>`
 * (`centralMemoryFolderName`), which can sit inside a watched project.
 */
const LINK_CACHE = /(?:^|\/)(?:\.harnu\/memory|[^/]+--[0-9a-f]{8})\/\.index(?:\/|$)/

/**
 * Whether a change at `changedRel` (relative to the project) is one the file trigger at `triggerPath`
 * listens to: the path itself or anything under it, never inside `.git/` or `node_modules/`.
 */
export function fileTriggerMatches(triggerPath: string, changedRel: string): boolean {
  const changed = normalPath(changedRel)
  const parts = changed.split('/')
  if (parts.includes('.git') || parts.includes('node_modules')) return false
  if (LINK_CACHE.test(changed)) return false
  if (isMemoryTemp(parts.at(-1)!)) return false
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
  /** T90: each changed file, absolute, with the last mtime the watch saw, for the run ledger. */
  writes?: readonly { file: string; mtimeMs: number }[]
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
    at: input.at,
    ...(input.writes && input.writes.length > 0
      ? { probes: input.writes.map((w) => ({ kind: 'write' as const, ...w })) }
      : {})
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

// ---- Automations P5 S-3: the GitHub events --------------------------------------------------

/** Where a GitHub event belongs: the project, its `org/repo`, the operator's login, and when. */
export interface GithubWhere {
  folder: string
  /** `org/repo`, from the project's origin remote. */
  repo: string
  /** The `gh` login, or `null` when it is not known yet. */
  viewer: string | null
  at: number
}

export const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+$/

const asObj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {}

/** A login a line may carry, or `undefined`. */
function loginOf(v: unknown): string | undefined {
  return typeof v === 'string' && GITHUB_LOGIN_RE.test(v) ? v : undefined
}

/** The first 7 of a full commit sha, or `undefined` for anything else. */
function sha7(v: unknown): string | undefined {
  return typeof v === 'string' && /^[0-9a-f]{40}$/.test(v) ? v.slice(0, 7) : undefined
}

export type CheckRollup = 'failing' | 'passing' | 'pending' | 'unknown'

/** The worst state of a PR's `statusCheckRollup`, read as the PR stack reads each entry. */
export function rollupOf(p: ReaderPr): CheckRollup {
  const entries = Array.isArray(p.statusCheckRollup) ? p.statusCheckRollup : []
  let pending = false
  let passing = false
  for (const e of entries) {
    const s = checkState(asObj(e))
    if (s === 'failing') return 'failing'
    if (s === 'pending') pending = true
    else if (s === 'passing') passing = true
  }
  return pending ? 'pending' : passing ? 'passing' : 'unknown'
}

/** Condition facts of a PR (R-6: read for conditions only, never written into a line). */
function prFacts(p: ReaderPr): ConditionContext {
  const facts: ConditionContext = {}
  const login = loginOf(asObj(p.author).login)
  if (login) facts.login = login
  if (typeof p.headRefName === 'string') facts.branch = p.headRefName
  if (typeof p.isDraft === 'boolean') facts.draft = p.isDraft
  if (Array.isArray(p.labels)) {
    facts.labels = p.labels
      .map((l) => (typeof l === 'string' ? l : asObj(l).name))
      .filter((l): l is string => typeof l === 'string' && l.length > 0)
  }
  return facts
}

const sameLogin = (a: unknown, b: string | null): boolean =>
  typeof a === 'string' && b !== null && a.toLowerCase() === b.toLowerCase()

const PR_LABEL = {
  opened: 'PR opened',
  merged: 'PR merged',
  'check-red': 'checks red',
  'check-green': 'checks green',
  'updated-after-review': 'updated after review',
  'review-requested': 'review requested',
  reply: 'reply'
} as const

/** One PR event. `version` ends the key (R-3); the line carries the short sha when it is safe. */
export function prEvent(
  on: keyof typeof PR_LABEL,
  p: ReaderPr | undefined,
  number: number,
  version: string,
  where: GithubWhere
): AutomationEvent {
  const subject = `pr:${where.repo}#${number}`
  const sha = p ? sha7(p.headRefOid) : undefined
  return {
    kind: 'pr',
    on,
    folder: where.folder,
    subject,
    key: `${subject}:${on}:${version}`,
    line: [`Trigger: ${PR_LABEL[on]}`, `${where.repo}#${number}`, ...(sha ? [sha] : [])].join(
      ' · '
    ),
    facts: p ? prFacts(p) : {},
    mine: p ? sameLogin(asObj(p.author).login, where.viewer) : false,
    at: where.at
  }
}

const validNumber = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0

/**
 * The PR source: what changed between the source's last-seen read and this one (spec § Sources).
 * A PR is new when its number is above every number of the last read (`gh pr list` lists the newest
 * 100, so an older PR can drop out of a read and come back). Checks and "updated after review" count
 * on open PRs only; a check event fires on the move into failing or passing, or on a new head.
 */
export function prDiffEvents(
  prev: readonly ReaderPr[],
  current: readonly ReaderPr[],
  where: GithubWhere
): AutomationEvent[] {
  if (!REPO_RE.test(where.repo)) return []
  const before = new Map(prev.map((p) => [p.number, p]))
  const maxBefore = prev.reduce((m, p) => Math.max(m, p.number), 0)
  const out: AutomationEvent[] = []
  for (const p of current) {
    if (!validNumber(p.number)) continue
    const sha = sha7(p.headRefOid) ?? 'nosha'
    const was = before.get(p.number)
    if (!was) {
      if (p.number <= maxBefore) continue
      out.push(prEvent('opened', p, p.number, sha, where))
      if (p.state === 'MERGED') out.push(prEvent('merged', p, p.number, sha, where))
      continue
    }
    if (was.state !== 'MERGED' && p.state === 'MERGED') {
      out.push(prEvent('merged', p, p.number, sha, where))
    }
    if (p.state !== 'OPEN') continue
    const sameHead = was.headRefOid === p.headRefOid
    const ci = rollupOf(p)
    const ciBefore = rollupOf(was)
    if (ci === 'failing' && !(ciBefore === 'failing' && sameHead)) {
      out.push(prEvent('check-red', p, p.number, `failing-${sha}`, where))
    } else if (ci === 'passing' && !(ciBefore === 'passing' && sameHead)) {
      out.push(prEvent('check-green', p, p.number, `passing-${sha}`, where))
    }
    if (!sameHead && where.viewer !== null) {
      const reviews = Array.isArray(p.latestReviews) ? p.latestReviews : []
      const reviewedEarlier = reviews.some((r) => {
        const review = asObj(r)
        return (
          sameLogin(asObj(review.author).login, where.viewer) &&
          asObj(review.commit).oid !== p.headRefOid
        )
      })
      if (reviewedEarlier) out.push(prEvent('updated-after-review', p, p.number, sha, where))
    }
  }
  return out
}

// The notifications source is only a hint now: R-12 confirms it with a read before it becomes an
// event (`github-confirm-core.ts`, stp-16).

/** The issues source: an issue created at or after the cursor the read asked from is new. */
export function issueOpenedEvents(
  items: readonly ReaderIssue[],
  since: string,
  where: Omit<GithubWhere, 'viewer'>
): AutomationEvent[] {
  const from = Date.parse(since)
  if (!REPO_RE.test(where.repo) || !Number.isFinite(from)) return []
  const out: AutomationEvent[] = []
  for (const i of items) {
    const created = Date.parse(i.createdAt)
    if (!validNumber(i.number) || !Number.isFinite(created) || created < from) continue
    const subject = `issue:${where.repo}#${i.number}`
    const facts: ConditionContext = i.author
      ? { login: i.author, labels: [...i.labels] }
      : { labels: [...i.labels] }
    out.push({
      kind: 'issue',
      on: 'opened',
      folder: where.folder,
      subject,
      key: `${subject}:opened:${created}`,
      line: `Trigger: issue opened · ${where.repo}#${i.number}`,
      facts,
      at: where.at
    })
  }
  return out
}

/** The projects whose live triggers need a PR read, the notifications read, or an issues read. */
export interface WantedGithub {
  /** Every project with a PR trigger: the PR read also gives notifications their sha and facts. */
  pr: Set<string>
  /** Projects with a `review-requested` or `reply` trigger. */
  notifications: Set<string>
  issues: Set<string>
}

/** Like {@link wantedSources}, for the GitHub triggers: enabled automations in unpaused projects. */
export function wantedGithub(
  automations: readonly Pick<Automation, 'enabled' | 'triggers' | 'folders' | 'perFolder'>[]
): WantedGithub {
  const wanted: WantedGithub = { pr: new Set(), notifications: new Set(), issues: new Set() }
  for (const a of automations) {
    if (!a.enabled) continue
    for (const folder of a.folders) {
      if (a.perFolder[folder]?.paused) continue
      for (const t of a.triggers) {
        if (t.kind === 'pr') {
          wanted.pr.add(folder)
          if (t.on === 'review-requested' || t.on === 'reply') wanted.notifications.add(folder)
        } else if (t.kind === 'issue') wanted.issues.add(folder)
      }
    }
  }
  return wanted
}
