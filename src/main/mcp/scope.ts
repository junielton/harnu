/**
 * Missions v4 S-25 (AC-64, AC-65) — the scoped credential of the sessions Harnu spawns (BUG-253).
 *
 * Until now a session Harnu spawned for an agent held no `mcp__harnu__` verb at all (the MCP config is
 * withheld from an agent-controlled spawn so an agent cannot start a recursive Conductor). That left a
 * dispatched worker, a verifier and the Scheduler's observe worker with no way to read their mission,
 * link their pull request, say they are blocked or settle a criterion. This module gives each of them a
 * credential of its own, in the shape of the retired steward's bearer: derived from the
 * server secret, never the secret itself, never shown to the model (it lives in a 0600 config file the
 * `claude` process reads; argv carries only the file's path).
 *
 * Three roles, and no role can lead, attach itself or touch another mission (spec "Sessions Harnu
 * spawns"):
 *
 * | role       | verbs                                                                    | bound to                   |
 * | ---------- | ------------------------------------------------------------------------ | -------------------------- |
 * | `worker`   | `mission_get`, `mission_link`, `mission_log`, `mission_set_blocker`,     | one session, mission, step |
 * |            | `mission_settle_ac` (a claim only: it built the step, it never settles)  |                            |
 * | `verifier` | the same; its `mission_settle_ac` settles a step it did not build        | one session, mission, step |
 * | `observer` | the observe allowlist's read verbs (`OBSERVE_MCP_ALLOW`), `mission_get`, `mission_list` | one folder |
 * | `run`      | every catalog verb (what an act tick held on the shared config)          | one automation run         |
 * | `bot`      | the closed list of its column ({@link botVerbs})                        | one bot's session, its repository |
 *
 * Automations P5 S-12 (R-7): a `run` credential is minted per _Make changes_ run. It narrows nothing; it
 * names the run, so the sessions it starts, the cards it stamps and the turns its messages cause can be
 * told from the operator's and never trigger an automation. The server keeps it apart from the step and
 * observer roles (`McpCaller.kind: 'run'`), so none of their checks applies to it.
 *
 * **The session id comes from the credential, never from the call** (AC-65): a worker or verifier is the
 * session id minted into its bearer, so a verifier that built its step is a builder (its check reads as
 * a self-check) whatever `sessionId` an argument says. An ordinary session (one the operator started)
 * has no credential and still declares its own id, as S-24 built it.
 *
 * **A worker writes only its own step** (C3-60): a step it names must be its own, one it leaves out
 * defaults to its own, and a mission or folder that is not the one in its credential is refused. Every
 * refusal is `CODE: what to do next`.
 *
 * Pure apart from the pending-spawn registry at the bottom (an in-memory list). The server recognises a
 * bearer (`mcp/server.ts`), the argv injection is `pty.ts`'s, and the files a config lives in are the
 * server's; this module only says who a credential is and what that caller may do.
 */

import { isBareSessionUuid } from '../../shared/session-id'
import { createHmac, timingSafeEqual } from 'node:crypto'
import * as path from 'node:path'
import { mcpToolName } from './config-file'
import { OBSERVE_MCP_ALLOW } from '../scheduler-core'
import type { BotColumn } from '../bots/gate-core'
import { MCP_TOOLS } from './tool-catalog'

// ---- Roles and what each holds ---------------------------------------------------------

export type ScopedRole = 'worker' | 'verifier' | 'observer' | 'run' | 'job'

/** What a credential proves: who the caller is and the one thing it is bound to. */
export type Scope =
  | {
      role: 'worker' | 'verifier'
      /** The Claude session this credential was minted for: the caller's id, whatever a call says. */
      sessionId: string
      /** The folder the session was spawned in. */
      folder: string
      missionId: string
      stepId: string
    }
  | { role: 'observer'; folder: string }
  | RunScope
  | JobScope
  | BotScope

/** Automations P5 S-12: one _Make changes_ run of one automation in one project. */
export interface RunScope {
  role: 'run'
  automationId: string
  /** The project the run works in. */
  folder: string
  /** The run's own Claude session id (`--session-id`, minted by the engine). */
  sessionId: string
}

/**
 * Automations P6: one session of one worker job. (`worker` above is a mission step's worker; this
 * role is a job in `workers.json`.)
 */
export interface JobScope {
  role: 'job'
  workerId: string
  /** The job's folder. */
  folder: string
  sessionId: string
}

/** Automations P8 S-3: one session of a bot. Its column decides its verbs; its folder, its repository. */
export interface BotScope {
  role: 'bot'
  botId: string
  /** A child has no verbs, so no credential is minted for one. */
  column: Exclude<BotColumn, 'child'>
  /** The folder the session works in. */
  folder: string
  sessionId: string
  /** The routine, when the session is a run of one. */
  automationId?: string
}

/** A step or observer credential: the roles the server narrows to one step or one folder. */
export type NarrowScope = Exclude<Scope, RunScope | JobScope | BotScope>

/**
 * What an observe tick may call, by name: the allowlist the Scheduler's tick already uses
 * (`OBSERVE_MCP_ALLOW`, the one source), with the server-name prefix taken off. A verb added to that
 * allowlist is allowed to the observer in the same edit, and one that is not on it is refused to both.
 */
const OBSERVER_VERBS: readonly string[] = OBSERVE_MCP_ALLOW.filter((n) =>
  n.startsWith(mcpToolName(''))
).map((n) => n.slice(mcpToolName('').length))

/**
 * What a session bound to one step may call. Both step roles hold the same verbs; what differs is what
 * `mission_settle_ac` does for each ({@link claimsOnly}).
 */
const STEP_ROLE_VERBS: readonly string[] = [
  'mission_get',
  'mission_link',
  'mission_log',
  'mission_set_blocker',
  'mission_settle_ac'
]

/** The verbs each role may call, by name. Everything else is refused, and is not even listed. */
export const SCOPED_VERBS: Readonly<Record<ScopedRole, readonly string[]>> = {
  worker: STEP_ROLE_VERBS,
  verifier: STEP_ROLE_VERBS,
  observer: OBSERVER_VERBS,
  // Every verb the shared config gives an act tick: a run's credential changes who is calling, not what.
  run: MCP_TOOLS.map((t) => t.op),
  // Automations P6: the same for a worker's session. What it may not do, the verbs refuse by caller.
  job: MCP_TOOLS.map((t) => t.op)
}

/** The read-only list. Named one by one: a verb an observe tick gets later is not a bot's until it is named here. */
const BOT_READ_VERBS: readonly string[] = [
  'memory_read',
  'memory_query',
  'get_fleet',
  'get_session',
  'list_worktrees',
  'list_containers',
  'list_cleanup',
  'github_budget',
  'mission_get',
  'mission_list',
  'list_terminals',
  'read_terminal',
  'browser_list',
  'browser_snapshot',
  'browser_screenshot',
  'browser_console',
  'browser_wait_for',
  'create_card',
  'update_card',
  'notify',
  'open_file',
  'your_move'
]
const BOT_WORK_VERBS: readonly string[] = [
  ...BOT_READ_VERBS,
  'create_session',
  'submit_manifest',
  'move_card',
  'create_worktree',
  'message_session'
]

/** What a bot's session may call: a closed list per column, so a verb added later is refused. */
export function botVerbs(column: BotColumn): readonly string[] {
  switch (column) {
    case 'read-only':
    case 'talk-no-sandbox':
      return BOT_READ_VERBS
    case 'make-changes':
    case 'talk':
      return BOT_WORK_VERBS
    case 'child':
      return []
  }
}

/** The verbs a credential's session is offered. */
export const verbsOf = (scope: Scope): readonly string[] =>
  scope.role === 'bot' ? botVerbs(scope.column) : SCOPED_VERBS[scope.role]

/**
 * A worker built its step by definition, so its `mission_settle_ac` records a claim and never settles,
 * whether or not the dispatch managed to put a `session` link on the step.
 */
export const claimsOnly = (scope: Scope): boolean => scope.role === 'worker'

/** Whether a scope is a run's (S-12), which the server leaves unnarrowed. */
export const isRunScope = (scope: Scope): scope is RunScope => scope.role === 'run'
export const isBotScope = (scope: Scope): scope is BotScope => scope.role === 'bot'

/** Whether a scope is a worker job's (P6), which the server leaves unnarrowed too. */
export const isJobScope = (scope: Scope): scope is JobScope => scope.role === 'job'

/** The verbs that write a step: a worker's own step is theirs, and only theirs. */
const STEP_VERBS: ReadonlySet<string> = new Set([
  'mission_link',
  'mission_log',
  'mission_set_blocker',
  'mission_settle_ac'
])

/** `mcp__harnu__<verb>` for each verb of the role: the `--allowedTools` rules of the spawned session. */
export function scopedAllowedTools(scope: Scope): string[] {
  return verbsOf(scope).map((verb) => mcpToolName(verb))
}

// ---- The credential --------------------------------------------------------------------

const PREFIX = 'scp_'

function canonical(scope: Scope): string {
  return JSON.stringify(
    scope.role === 'observer'
      ? { role: scope.role, folder: scope.folder }
      : scope.role === 'bot'
        ? {
            role: scope.role,
            botId: scope.botId,
            column: scope.column,
            folder: scope.folder,
            sessionId: scope.sessionId,
            ...(scope.automationId ? { automationId: scope.automationId } : {})
          }
        : scope.role === 'run'
          ? {
              role: scope.role,
              automationId: scope.automationId,
              folder: scope.folder,
              sessionId: scope.sessionId
            }
          : scope.role === 'job'
            ? {
                role: scope.role,
                workerId: scope.workerId,
                folder: scope.folder,
                sessionId: scope.sessionId
              }
            : {
                role: scope.role,
                sessionId: scope.sessionId,
                folder: scope.folder,
                missionId: scope.missionId,
                stepId: scope.stepId
              }
  )
}

const macOf = (secret: string, payload: string): string =>
  createHmac('sha256', secret).update(`scoped:${payload}`).digest('hex')

/** The bearer a spawned session presents: `scp_<payload>.<hmac>`. Derived from the secret; not the secret. */
export function mintScopedBearer(secret: string, scope: Scope): string {
  const payload = Buffer.from(canonical(scope), 'utf8').toString('base64url')
  return `${PREFIX}${payload}.${macOf(secret, payload)}`
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)

const BOT_COLUMNS: readonly BotScope['column'][] = [
  'read-only',
  'make-changes',
  'talk',
  'talk-no-sandbox'
]

/** The scope a bearer was minted for, or `null` for anything else (the main secret, a forgery, garbage). */
export function verifyScopedBearer(secret: string, presented: string): Scope | null {
  if (!presented.startsWith(PREFIX)) return null
  const body = presented.slice(PREFIX.length)
  const cut = body.lastIndexOf('.')
  if (cut <= 0) return null
  const payload = body.slice(0, cut)
  const given = Buffer.from(body.slice(cut + 1), 'utf8')
  const want = Buffer.from(macOf(secret, payload), 'utf8')
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>
  } catch {
    return null
  }
  const folder = str(raw.folder)
  if (!folder) return null
  if (raw.role === 'observer') return { role: 'observer', folder }
  const sessionId = str(raw.sessionId)
  if (raw.role === 'run') {
    const automationId = str(raw.automationId)
    if (!automationId || !sessionId || !isBareSessionUuid(sessionId)) return null
    return { role: 'run', automationId, folder, sessionId }
  }
  if (raw.role === 'job') {
    const workerId = str(raw.workerId)
    if (!workerId || !sessionId || !isBareSessionUuid(sessionId)) return null
    return { role: 'job', workerId, folder, sessionId }
  }
  if (raw.role === 'bot') {
    const botId = str(raw.botId)
    const column = BOT_COLUMNS.find((c) => c === raw.column)
    const automationId = str(raw.automationId)
    if (!botId || !column || !sessionId || !isBareSessionUuid(sessionId)) return null
    return {
      role: 'bot',
      botId,
      column,
      folder,
      sessionId,
      ...(automationId ? { automationId } : {})
    }
  }
  const missionId = str(raw.missionId)
  const stepId = str(raw.stepId)
  if ((raw.role !== 'worker' && raw.role !== 'verifier') || !sessionId || !missionId || !stepId) {
    return null
  }
  if (!isBareSessionUuid(sessionId)) return null
  return { role: raw.role, sessionId, folder, missionId, stepId }
}

/** A short, non-reversible handle on a credential: what the server keys an MCP session by. */
export function scopeKey(scope: Scope): string {
  if (scope.role === 'run') return `scoped:run:${scope.sessionId}`
  if (scope.role === 'job') return `scoped:job:${scope.sessionId}`
  if (scope.role === 'bot') return `scoped:bot:${scope.botId}:${scope.sessionId}:${scope.column}`
  return scope.role === 'observer'
    ? `scoped:observer:${scope.folder}`
    : `scoped:${scope.role}:${scope.sessionId}:${scope.missionId}:${scope.stepId}`
}

// ---- What a caller may do --------------------------------------------------------------

const samePath = (a: string, b: string): boolean => path.resolve(a) === path.resolve(b)

/**
 * Which folder a pane or a terminal belongs to, as the registries know it (the server supplies them: this
 * module stays free of electron). `undefined` is "no such pane": the verb answers that itself.
 */
export interface ScopeLookups {
  paneFolder?: (paneId: string) => string | undefined
  terminalFolder?: (terminalId: string) => string | undefined
  /**
   * A bot's: whether a path is in its repository or a worktree of it (`top`: is one of those itself), and
   * which sessions are whose.
   */
  inRepo?: (p: string, top?: boolean) => boolean
  sessionFolder?: (sessionId: string) => string | undefined
  isChild?: (sessionId: string) => boolean
}

/** The keys a verb's catalog schema takes (looking through a refine), so "addresses a pane" is read, not listed. */
function schemaKeys(op: string): Set<string> {
  let schema = MCP_TOOLS.find((t) => t.name === op)?.inputSchema as unknown as
    { _def?: { schema?: unknown }; shape?: Record<string, unknown> } | undefined
  while (schema?._def?.schema) schema = schema._def.schema as typeof schema
  return new Set(Object.keys(schema?.shape ?? {}))
}

/** The list verbs that take an optional `folder`: left out, it is the observer's own, never "every folder". */
const OBSERVER_DEFAULT_FOLDER: ReadonlySet<string> = new Set([
  'browser_list',
  'list_terminals',
  'list_worktrees',
  'list_containers',
  'list_cleanup',
  'list_workers'
])

export type ScopeCall = { ok: true; args: Record<string, unknown> } | { ok: false; error: string }

const refuse = (code: string, message: string): ScopeCall => ({
  ok: false,
  error: `${code}: ${message}`
})

/**
 * Judge one verb call made on a scoped credential: the refusal, or the arguments to run with. A verb
 * outside the role is refused; a `folder` other than the credential's is refused; for a worker or a
 * verifier a `missionId` other than its own is refused and a `stepId` other than its own is refused (a
 * `stepId` it leaves out is its own, so a link or a log lands on the step and never on the mission).
 * Never reads a session id from the call: the caller's is in the credential.
 */
export function scopeCallRefusal(input: {
  op: string
  args: Record<string, unknown>
  scope: Scope
  lookups: ScopeLookups
}): ScopeCall {
  const { op, scope } = input
  // A run or a worker holds every verb and is bound to nothing it calls: what it may do is what an act
  // tick, or any new session of the project, could.
  if (scope.role === 'run' || scope.role === 'job') return { ok: true, args: input.args }
  if (scope.role === 'bot') return botCallRefusal(op, { ...input.args }, scope, input.lookups)
  const args = { ...input.args }
  const allowed = SCOPED_VERBS[scope.role]
  if (!allowed.includes(op)) {
    return refuse(
      'SCOPE_VERB_NOT_ALLOWED',
      scope.role === 'observer'
        ? `this is an observe tick, so it may call only the read verbs of the observe list; ${op} is outside it. It never writes: say what you found in your result.`
        : `this session was started for one step of ${scope.missionId}, so it may call only ${allowed.join(', ')}; ${op} is outside that. Leading, attaching and planning are the leader's and the operator's: say what you need in mission_log or mission_set_blocker.`
    )
  }
  const folder = args.folder
  if (typeof folder === 'string' && folder !== '' && !samePath(folder, scope.folder)) {
    return refuse(
      'SCOPE_FOLDER',
      `this session is bound to ${scope.folder}; ${folder} is another folder. Pass folder: ${scope.folder}.`
    )
  }
  // A mission verb reads the repo of the folder it is given, so a folder left out is the worker's own and
  // never "every repo"; any other verb keeps what it was given (a folder it names must be its own).
  if (
    op.startsWith('mission_') ||
    op.startsWith('campaign_') ||
    scope.role !== 'observer' ||
    OBSERVER_DEFAULT_FOLDER.has(op)
  ) {
    args.folder = scope.folder
  }
  if (scope.role === 'observer') {
    // A pane or a terminal is addressed by id and carries its own folder: the observer reaches only those of
    // its folder (readers too), whatever `folder` it passes. An id the registry does not know is the
    // verb's own PANE_NOT_FOUND / TERMINAL_NOT_FOUND.
    const keys = schemaKeys(op)
    for (const [key, lookup, noun] of [
      ['paneId', input.lookups.paneFolder, 'pane'],
      ['terminalId', input.lookups.terminalFolder, 'terminal']
    ] as const) {
      const id = args[key]
      if (!keys.has(key) || typeof id !== 'string' || id === '') continue
      const owner = lookup ? lookup(id) : scope.folder
      if (lookup === undefined) {
        return refuse(
          'SCOPE_FOLDER',
          `this session cannot tell which folder ${noun} ${id} belongs to, so it does not reach it.`
        )
      }
      if (owner !== undefined && !samePath(owner, scope.folder)) {
        return refuse(
          'SCOPE_FOLDER',
          `${noun} ${id} belongs to another folder; this session reaches only the ${noun}s of ${scope.folder}.`
        )
      }
    }
    return { ok: true, args }
  }

  const missionId = args.missionId
  if (typeof missionId === 'string' && missionId !== '' && missionId !== scope.missionId) {
    return refuse(
      'SCOPE_MISSION',
      `this session works on ${scope.missionId} only; ${missionId} is another mission. Pass missionId: ${scope.missionId}.`
    )
  }
  args.missionId = scope.missionId

  if (STEP_VERBS.has(op)) {
    const stepId = args.stepId
    if (typeof stepId === 'string' && stepId !== '' && stepId !== scope.stepId) {
      return refuse(
        'SCOPE_STEP',
        `this session writes its own step (${scope.stepId}) only; ${stepId} is another step. Pass stepId: ${scope.stepId}, or tell the leader in mission_log.`
      )
    }
    args.stepId = scope.stepId
  }
  return { ok: true, args }
}

/**
 * A bot's call. Everything it names (a folder, a file, a session, a pane, a terminal) must be in the
 * repository of the folder it works in; what cannot be placed is refused. `get_fleet` lists as it does
 * for an observe tick.
 */
function botCallRefusal(
  op: string,
  args: Record<string, unknown>,
  scope: BotScope,
  lookups: ScopeLookups
): ScopeCall {
  const allowed = botVerbs(scope.column)
  if (!allowed.includes(op)) {
    return refuse(
      'BOT_VERB_NOT_ALLOWED',
      `a bot may call only ${allowed.join(', ')} here; ${op} is outside that. To change a routine or bot.md, write a file in proposals/. For anything else, ask the operator with your_move.`
    )
  }
  const inside = (p: string | undefined): boolean =>
    p !== undefined && (samePath(p, scope.folder) || lookups.inRepo?.(path.resolve(p)) === true)
  const outside = (what: string): ScopeCall =>
    refuse(
      'SCOPE_FOLDER',
      `${what} is outside the repository of ${scope.folder}, or Harnu cannot tell where it is. This session reaches only that repository and its worktrees.`
    )
  const given = (key: string): string | undefined => str(args[key])

  const keys = schemaKeys(op)
  const folder = given('folder')
  // Git and Claude Code read the config of the folder they start in, and a bot can make any below the top.
  if (
    folder !== undefined &&
    !samePath(folder, scope.folder) &&
    !lookups.inRepo?.(path.resolve(folder), true)
  )
    return refuse(
      'SCOPE_FOLDER',
      `${folder} is not the top of the repository of ${scope.folder} or of a worktree of it, or Harnu cannot tell. Pass one of those as folder.`
    )
  if (folder === undefined && keys.has('folder')) args.folder = scope.folder
  if (op === 'open_file') {
    const file = given('path')
    if (file !== undefined && !inside(file)) return outside(file)
  }
  if (op === 'message_session') {
    const to = given('sessionId') ?? ''
    if (!lookups.isChild?.(to)) {
      return refuse(
        'BOT_NOT_ITS_CHILD',
        `${to} is not a session this bot started, so it cannot message it. Use your_move to reach the operator.`
      )
    }
  }
  for (const [key, lookup] of [
    ['sessionId', lookups.sessionFolder],
    ['ownerSessionId', lookups.sessionFolder],
    ['paneId', lookups.paneFolder],
    ['terminalId', lookups.terminalFolder]
  ] as const) {
    const id = given(key)
    if (id === undefined || id === scope.sessionId) continue
    if (!inside(lookup?.(id))) return outside(`${key} ${id}`)
  }
  return { ok: true, args }
}

// ---- A spawn waiting for its credential ------------------------------------------------

/** What `create_session` asks for, held until the spawn it describes reaches `pty:create`. */
export interface PendingSpawn {
  role: 'worker' | 'verifier'
  missionId: string
  stepId: string
}

const PENDING_TTL_MS = 120_000
/** A card's note is matched by its exact boot prompt, so it can outlast the operator's confirm. */
const CARD_TTL_MS = 30 * 60_000

interface Note {
  spawn: PendingSpawn
  expires: number
  /** The folder it spawns in; absent for a card whose worktree does not exist yet. */
  folder?: string
  /** A card's boot prompt, trimmed: the one thing that tells two cards of a folder apart. */
  prompt?: string
  /** `create_session`'s: only the agent-controlled spawn it asked for may take it. */
  agentOnly?: boolean
}

let notes: Note[] = []
const keyOf = (folder: string): string => path.resolve(folder)

const live = (now: number): Note[] => (notes = notes.filter((n) => n.expires > now))

/**
 * Remember that the next agent spawn in `folder` is a worker or a verifier. One create_session is in
 * flight per folder (the single-occupancy reservation), so the folder is a sound key, and a later
 * call for the same folder replaces an earlier one that never spawned.
 */
export function registerPendingSpawn(
  folder: string,
  spawn: PendingSpawn,
  now = Date.now(),
  opts: { agentOnly?: boolean } = {}
): void {
  const key = keyOf(folder)
  notes = live(now).filter((n) => n.folder !== key || n.prompt !== undefined)
  notes.push({
    spawn,
    folder: key,
    expires: now + PENDING_TTL_MS,
    ...(opts.agentOnly ? { agentOnly: true } : {})
  })
}

/**
 * Remember that the session a card's dispatch is about to spawn is a worker of the card's step. Cards
 * share a folder and boot one after another, so a note is told apart by the boot prompt (a later note
 * for the same prompt replaces the earlier one). `folder` is left out when the card is cut into a
 * worktree that does not exist yet. Returns the function that takes the note back.
 */
export function registerCardSpawn(
  note: { spawn: PendingSpawn; folder?: string; prompt?: string },
  now = Date.now()
): () => void {
  const prompt = note.prompt?.trim()
  const folder = note.folder === undefined ? undefined : keyOf(note.folder)
  notes = live(now).filter((n) =>
    prompt ? n.prompt !== prompt : n.folder !== folder || n.prompt !== undefined
  )
  const added: Note = {
    spawn: note.spawn,
    expires: now + (prompt ? CARD_TTL_MS : PENDING_TTL_MS),
    ...(folder !== undefined ? { folder } : {}),
    ...(prompt ? { prompt } : {})
  }
  notes.push(added)
  return () => {
    notes = notes.filter((n) => n !== added)
  }
}

/**
 * Take (and forget) the note of a spawn in `folder`, or `undefined` when none is for it or it expired.
 * `claim` is what the spawn says of itself. An agent-controlled spawn (`create_session`) takes only a
 * note of its folder that is not a card's. Any other agent spawn is a card's dispatch: it takes the
 * note of its boot prompt first, whatever folder it spawns in, and else a note of its folder that
 * names no prompt. With no `claim`, any note of the folder.
 */
export function takePendingSpawn(
  folder: string,
  now = Date.now(),
  claim?: { agentControlled?: boolean; prompt?: string }
): PendingSpawn | undefined {
  const key = keyOf(folder)
  const waiting = live(now)
  const inFolder = (n: Note): boolean => n.folder === key
  const unprompted = (n: Note): boolean => inFolder(n) && n.prompt === undefined
  const prompt = claim?.prompt?.trim()
  let found: Note | undefined
  if (!claim) found = waiting.find(inFolder)
  else if (claim.agentControlled) found = waiting.find(unprompted)
  else {
    const byPrompt = (n: Note): boolean => !!prompt && n.prompt === prompt
    found =
      waiting.find((n) => inFolder(n) && byPrompt(n)) ??
      waiting.find(byPrompt) ??
      waiting.find((n) => unprompted(n) && !n.agentOnly)
  }
  if (found) notes = notes.filter((n) => n !== found)
  return found?.spawn
}

/** Forget the notes of `folder` that are not a card's (a create_session that failed before it spawned). */
export function dropPendingSpawn(folder: string): void {
  const key = keyOf(folder)
  notes = notes.filter((n) => n.folder !== key || n.prompt !== undefined)
}

/** What the spawned session is told about itself: one line, in its system prompt, never a user turn. */
export function scopedSpawnLine(spawn: PendingSpawn): string {
  const verbs = SCOPED_VERBS[spawn.role].join(', ')
  const own =
    spawn.role === 'verifier'
      ? 'You may settle a criterion of that step you did not build'
      : 'You write only that step, and mission_settle_ac there records a claim the operator accepts'
  return `Harnu started this session as the ${spawn.role} of step ${spawn.stepId} of mission ${spawn.missionId}. Your only Harnu verbs are ${verbs}. ${own}; the leader and the operator do everything else, so when you need something from them, say it with mission_log or mission_set_blocker on your step. Your session id is part of your credential: you never pass one.`
}
