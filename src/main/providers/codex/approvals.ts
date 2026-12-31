/**
 * The three requests of Codex that become Inbox rows, and the answers they take (T545 F5, ADR-0028 §3).
 * Pure: no socket, no clock.
 *
 * A row must show what its Allow would let run, so everything a request says goes on it, including a key
 * this version of Harnu does not know: only what is named here is left out, each for its reason. What
 * cannot be shown is sent as no input at all, and such a row offers no Allow
 * (`src/main/approval-parse.ts`). Every other request of Codex's opens no row and gets no answer: its
 * terminal asks.
 */
import type { AdapterEvent, ApprovalAnswer } from '../../../shared/agent-adapter'
import { askedAccess } from './access'
import type { CodexNotification, CodexServerRequest } from './rpc-client'

type Obj = Record<string, unknown>

const obj = (v: unknown): Obj | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : null

export interface FileUpdateChange {
  path: string
  kind: { type: string; move_path?: string | null; [more: string]: unknown }
  diff: string
  /** What this version of Harnu does not know. The row shows it. */
  [more: string]: unknown
}

/** The file changes of the items in progress: the request to apply them names only its item. */
export interface ItemChanges {
  note(n: CodexNotification): void
  /** Null when none are known, or when they cannot be shown whole. */
  of(threadId: unknown, itemId: unknown): FileUpdateChange[] | null
  clear(): void
}

/** More than this is not something a person reads in a row. A diff is never cut instead. */
const MAX_CHANGES_BYTES = 256 * 1024

const KINDS: readonly unknown[] = ['add', 'delete', 'update']

function readable(raw: unknown): FileUpdateChange[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null
  for (const c of raw) {
    const change = obj(c)
    if (typeof change?.path !== 'string' || typeof change.diff !== 'string') return null
    if (!KINDS.includes(obj(change.kind)?.type)) return null
  }
  return Buffer.byteLength(JSON.stringify(raw)) > MAX_CHANGES_BYTES ? null : raw
}

export function createItemChanges(): ItemChanges {
  /** thread id → item id → its changes. Two threads can use one item id. */
  const threads = new Map<unknown, Map<unknown, FileUpdateChange[]>>()

  function set(threadId: unknown, itemId: unknown, raw: unknown): void {
    const items = threads.get(threadId) ?? new Map<unknown, FileUpdateChange[]>()
    const changes = readable(raw)
    if (changes) items.set(itemId, changes)
    else items.delete(itemId)
    threads.set(threadId, items)
  }

  return {
    note({ method, params }) {
      const p = obj(params) ?? {}
      const item = obj(p.item) ?? {}
      if (method === 'item/started') {
        if (item.type === 'fileChange') set(p.threadId, item.id, item.changes)
      } else if (method === 'item/fileChange/patchUpdated') {
        set(p.threadId, p.itemId, p.changes)
      } else if (method === 'item/completed') {
        threads.get(p.threadId)?.delete(item.id)
      } else if (method === 'turn/completed') {
        threads.delete(p.threadId)
      }
    },
    of: (threadId, itemId) => threads.get(threadId)?.get(itemId) ?? null,
    clear: () => threads.clear()
  }
}

/** What a request asks, before the session it belongs to is known. */
export type ApprovalAsked = Omit<
  Extract<AdapterEvent, { type: 'approval.requested' }>,
  'ref' | 'at' | 'sessionCwd'
>

/** Which thread, turn and item asks, and since when. They name the request; they are not part of it. */
const NAMES = ['threadId', 'turnId', 'itemId', 'startedAtMs']
/** Ways to answer for more than this once, or another view of the command. Plain Allow applies none. */
const NOT_APPLIED = [
  'commandActions',
  'availableDecisions',
  'proposedExecpolicyAmendment',
  'proposedNetworkPolicyAmendments'
]

/** Every key that is set and not named: Codex sends an optional field it does not set as null. */
function rest(params: Obj, named: readonly string[]): Obj {
  return Object.fromEntries(
    Object.entries(params).filter(([k, v]) => v !== null && v !== undefined && !named.includes(k))
  )
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '')

function commandInput(p: Obj): Obj | null {
  if (!text(p.command).trim()) return null
  const more = rest(p, [...NAMES, ...NOT_APPLIED, 'reason', 'command', 'cwd'])
  if (more.kind === 'command') delete more.kind
  if (more.environmentId === 'local') delete more.environmentId
  if ('additionalPermissions' in more) {
    more.additionalPermissions = JSON.stringify(more.additionalPermissions, null, 2)
  }
  return { command: p.command, cwd: text(p.cwd), ...more }
}

/**
 * Codex asks for more than the command and does not say what: it proposes a rule and offers no decision
 * that applies it, which it does only for a command with `additionalPermissions`. A client of the stable
 * protocol is never sent those (0.180.0). A network request has decisions of its own.
 */
function leftOut(p: Obj): boolean {
  const { proposedExecpolicyAmendment: rule, availableDecisions: decisions } = p
  if (!rule || !Array.isArray(decisions) || p.networkApprovalContext) return false
  return !decisions.some((d) => obj(d)?.acceptWithExecpolicyAmendment)
}

/** The access a command asks for beyond its session's (BUG-37). Undefined when it asks for none. */
function commandAccess(p: Obj): ApprovalAsked['access'] {
  if (p.additionalPermissions != null) return askedAccess(p.additionalPermissions)
  return leftOut(p) ? 'unreadable' : undefined
}

/**
 * Whether Allow may run it without Codex's sandbox. The request has no field for it (0.180.0): a command
 * that asked to leave the sandbox looks like one a rule asks about, which stays in it. Only a command that
 * asks for more access is sure to stay. Input for a terminal is not: the terminal may be outside already.
 */
const mayLeaveSandbox = (p: Obj): boolean =>
  p.additionalPermissions == null || (p.kind ?? 'command') !== 'command'

/** The arguments of a row, in order. A name that is taken gets a number: none hides another. */
function named(entries: Array<[string, unknown]>): Obj {
  const shown = new Map<string, unknown>()
  for (const [name, value] of entries) {
    let key = name
    for (let n = 2; shown.has(key); n++) key = `${name} (${n})`
    shown.set(key, value)
  }
  return Object.fromEntries(shown)
}

/** `files` is what the call line shows (`src/main/approval-parse.ts`): the names, and no text of a file. */
function fileChangeInput(p: Obj, items: ItemChanges): Obj | null {
  const changes = items.of(p.threadId, p.itemId)
  if (!changes) return null
  const nameOf = ({ path, kind }: FileUpdateChange): string =>
    `${kind.type} ${path}${kind.move_path ? ` → ${kind.move_path}` : ''}`
  return named([
    ['files', changes.map(nameOf).join(', ')],
    ...Object.entries(rest(p, [...NAMES, 'reason'])),
    ...changes.flatMap((change): Array<[string, unknown]> => {
      const { kind, diff } = change
      const name = nameOf(change)
      const more = [
        ...Object.entries(rest(kind, ['type', 'move_path'])).map(([k, v]) => [`kind.${k}`, v]),
        ...Object.entries(rest(change, ['path', 'kind', 'diff']))
      ]
      return [[name, diff], ...more.map(([k, v]): [string, unknown] => [`${name}: ${k}`, v])]
    })
  ])
}

/** `asks` is what the call line shows (`src/main/approval-parse.ts`): the names of what is asked for. */
function permissionsInput(p: Obj): Obj | null {
  const asked = Object.entries(rest(obj(p.permissions) ?? {}, []))
  if (asked.length === 0) return null
  const more = rest(p, [...NAMES, 'reason', 'cwd', 'permissions'])
  if (more.environmentId === 'local') delete more.environmentId
  return named([
    ['asks', asked.map(([k]) => k).join(', ')],
    ['cwd', text(p.cwd)],
    ...asked.map(([k, v]): [string, unknown] => [k, JSON.stringify(v, null, 2)]),
    ...Object.entries(more)
  ])
}

const COMMAND = 'item/commandExecution/requestApproval'
const FILE_CHANGE = 'item/fileChange/requestApproval'
const PERMISSIONS = 'item/permissions/requestApproval'

/** The event that opens a row for a request, or null when Harnu does not answer its kind. */
export function approvalEvent(r: CodexServerRequest, items: ItemChanges): ApprovalAsked | null {
  const p = obj(r.params)
  if (!p) return null
  const asked = (
    tool: string,
    input: Obj | null,
    access?: ApprovalAsked['access']
  ): ApprovalAsked => ({
    type: 'approval.requested',
    // Codex uses an id again after it restarts; the token is this one asking, for the client's life.
    requestId: String(r.token),
    tool,
    input,
    ...(text(p.reason).trim() ? { reason: text(p.reason) } : {}),
    ...(access !== undefined ? { access } : {}),
    options: ['allow-once', 'deny']
  })
  switch (r.method) {
    case COMMAND:
      return {
        ...asked('shell', commandInput(p), commandAccess(p)),
        ...(mayLeaveSandbox(p) ? { mayLeaveSandbox: true } : {})
      }
    case FILE_CHANGE:
      return asked('apply_patch', fileChangeInput(p, items))
    case PERMISSIONS: {
      // Its call names what it asks for; only what Harnu cannot read needs saying.
      const unreadable = askedAccess(p.permissions) === 'unreadable'
      // The one request whose Allow is not for one call: `approvalAnswer` grants it with `scope: 'turn'`.
      return {
        ...asked('request_permissions', permissionsInput(p), unreadable ? 'unreadable' : undefined),
        lastsTurn: true
      }
    }
    default:
      return null
  }
}

/** What Codex reads as the operator's answer: this once, or for a permission this turn. */
export function approvalAnswer(r: CodexServerRequest, answer: ApprovalAnswer): Obj {
  if (answer !== 'allow-once' && answer !== 'deny') {
    throw new Error(`Harnu does not answer Codex with "${answer}".`)
  }
  const allow = answer === 'allow-once'
  if (r.method === PERMISSIONS) {
    return { permissions: allow ? obj(r.params)?.permissions : {}, scope: 'turn' }
  }
  return { decision: allow ? 'accept' : 'decline' }
}
