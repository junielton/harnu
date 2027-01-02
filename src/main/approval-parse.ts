/**
 * Approval Inbox — PURE CORE (T545 stp-18, restored from the approval-inbox spec §4.1). Zero
 * electron/node deps. Extracts the tool call from a provider's gate hook (already put in the bridge's
 * words by the adapter's `normalizeHook`) and builds a short, readable summary so the operator can
 * decide from the Needs you row. Fail-safe and total: never throws.
 *
 * Two kinds of request reach it: a Copilot or Antigravity gate hook ({@link parseApprovalBody}), and
 * a request a client raised over its own protocol ({@link parseEventApproval}, T545 F2). Claude Code
 * never does: its `/hook` never parks a call.
 */
import type {
  ApprovalAnswer as AdapterApprovalAnswer,
  AskedAccess,
  SessionRef
} from '../shared/agent-adapter'
import { hasHiddenChars, visibleText } from '../shared/visible-text'

/**
 * Why a pending approval left the queue: ADR-0028 §3's `approval.resolved.by`. Harnu's own Inbox
 * answers are `harnu`; `timeout` a request nobody answered within the window; `cancelled` a request
 * whose session ended under it.
 */
export type { ApprovalResolvedBy } from '../shared/agent-adapter'

/**
 * What an Approval row can show of a call (design.md §6 "Needs you rows", BUG-25). `whole`: the call
 * line carries everything that counts. `part`: some argument is not on it, so Allow waits until the
 * row lists them all. `unreadable`: the arguments or the tool name could not be read; never Allow.
 */
export type CallView = 'whole' | 'part' | 'unreadable'

/** The wire shape of a pending approval (main → renderer). */
export interface PendingApprovalWire {
  requestId: string
  /** The session's address (`copilot:<uuid>`) in main. The renderer gets the row's id at sending. */
  sessionId: string
  /**
   * T545 F5: the session's address, on what the renderer gets: a row takes another id when its client
   * lists it, while its request stays open.
   */
  address?: string
  /** The client that asked (`copilot`, `antigravity`). */
  provider: string
  /** The folder the call runs in (the hook's `cwd`), '' when absent. */
  cwd: string
  /** body.tool_name, '' when absent. */
  toolName: string
  /** body.tool_input normalized to a flat string→string record (complex values become short JSON). */
  toolInput: Record<string, string>
  /**
   * Short readable summary (e.g. `shell(rm -rf build)`), its argument cut at {@link DEFAULT_MAX_LEN}.
   * A technical string (tool names untranslated, design.md §8), not i18n copy. The renderer rebuilds
   * the call uncut from `toolInput` with {@link toolSummary}.
   */
  summary: string
  /** How much of the call the row shows, decided here by {@link callView}. */
  view: CallView
  createdAtMs: number
  /** When Harnu stops waiting; null for an event row, which waits until the client settles it. */
  deadlineMs: number | null
  /**
   * T545 F5: the folder the session runs in, when the client says it. The row then names the call's own
   * folder on a line of its own (design.md §6 "Needs you rows").
   */
  sessionCwd?: string
  /** T545 F5: why the client asks, in its own words. */
  reason?: string
  /** BUG-37: the access the call asks for beyond its session's; `unreadable` takes no Allow. */
  access?: AskedAccess[] | 'unreadable'
  /** BUG-37: allowed, the call may run without the client's sandbox. Only on a row that has an Allow. */
  mayLeaveSandbox?: true
  /** Allowed, it lasts for the rest of the turn. Only on a row that has an Allow. */
  lastsTurn?: true
  /** The answers the row takes. Absent means both (every hook row Harnu can read). */
  answers?: Array<'allow' | 'deny'>
}

/** What a routed approval.requested opens (the shell builds it from the RoutedEvent). */
export interface EventApprovalInput {
  provider: string
  /** The routed address (`codex:<thread id>`), the key the sidebar rows and cancelFor use. */
  address: string
  ref: SessionRef
  /** The adapter's own request id (Codex: the JSON-RPC id, as a string). Main-process only. */
  adapterRequestId: string
  tool: string
  input: unknown
  /** ADR-0028 §3 options. Allow is offered only with 'allow-once', Deny only with 'deny'. */
  options: AdapterApprovalAnswer[]
  sessionCwd?: string
  reason?: string
  access?: AskedAccess[] | 'unreadable'
  mayLeaveSandbox?: true
  lastsTurn?: true
}

interface ApprovalMeta {
  requestId: string
  provider: string
  createdAtMs: number
  deadlineMs: number
}

function shortJson(v: unknown): string {
  try {
    return JSON.stringify(v) ?? String(v)
  } catch {
    return String(v)
  }
}

/**
 * Normalize a raw tool_input into a flat string→string record, or null when it is not an object (there
 * is nothing to read). `fromEntries` keeps every key as its own property, `__proto__` included.
 */
function normalizeInput(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).map(([k, v]) => [
      k,
      typeof v === 'string' ? v : shortJson(v)
    ])
  )
}

/** Extract the approval fields from a normalized hook body. PURE, fail-safe, never throws. */
export function parseApprovalBody(
  body: Record<string, unknown>,
  meta: ApprovalMeta
): PendingApprovalWire {
  const toolName = typeof body.tool_name === 'string' ? body.tool_name : ''
  const input = normalizeInput(body.tool_input)
  const toolInput = input ?? {}
  const view = callView(meta.provider, toolName, input)
  return {
    requestId: meta.requestId,
    sessionId: String(body.session_id ?? ''),
    provider: meta.provider,
    cwd: typeof body.cwd === 'string' ? body.cwd : '',
    toolName,
    toolInput,
    summary: toolSummary(toolName, toolInput),
    view,
    createdAtMs: meta.createdAtMs,
    deadlineMs: meta.deadlineMs,
    ...(view === 'unreadable' ? { answers: ['deny' as const] } : {})
  }
}

/**
 * Build the wire of a client's own protocol request (an event row). PURE, never throws. A call the row
 * cannot read ({@link callView}) offers no Allow, and neither does one whose access could not be read. One
 * that asks for more access is opened first, whatever its line shows.
 */
export function parseEventApproval(
  e: EventApprovalInput,
  meta: { requestId: string; createdAtMs: number }
): PendingApprovalWire {
  const input = normalizeInput(e.input)
  const toolInput = input ?? {}
  const read = callView(e.provider, e.tool, input, e.sessionCwd)
  const openFirst = e.access !== undefined || hasHiddenChars(e.reason ?? '')
  const view = read === 'whole' && openFirst ? 'part' : read
  const readable = view !== 'unreadable' && e.access !== 'unreadable'
  const cwd = input ? (e.input as Record<string, unknown>).cwd : undefined
  const answers: Array<'allow' | 'deny'> = []
  if (readable && e.options.includes('allow-once')) answers.push('allow')
  if (e.options.includes('deny')) answers.push('deny')
  return {
    requestId: meta.requestId,
    sessionId: e.address,
    provider: e.provider,
    cwd: typeof cwd === 'string' ? cwd : '',
    toolName: e.tool,
    toolInput,
    summary: toolSummary(e.tool, toolInput),
    view,
    createdAtMs: meta.createdAtMs,
    deadlineMs: null,
    ...(e.sessionCwd !== undefined ? { sessionCwd: e.sessionCwd } : {}),
    ...(e.reason !== undefined ? { reason: e.reason } : {}),
    ...(e.access !== undefined ? { access: e.access } : {}),
    ...(e.mayLeaveSandbox && answers.includes('allow') ? { mayLeaveSandbox: true } : {}),
    ...(e.lastsTurn && answers.includes('allow') ? { lastsTurn: true } : {}),
    answers
  }
}

/**
 * The primary argument to surface per tool name. Copilot and Antigravity name their tools their own
 * way; an unknown tool falls back to its first argument.
 */
const PRIMARY_ARG: Record<string, string> = {
  bash: 'command',
  shell: 'command',
  powershell: 'command',
  run_command: 'CommandLine',
  edit: 'path',
  create: 'path',
  view: 'path',
  write_file: 'path',
  read_file: 'path',
  apply_patch: 'files',
  request_permissions: 'asks'
}

/**
 * Calls whose line only names what is inside, by client: never whole, whatever their arguments are.
 * Codex: a file change and a permission request (`src/main/providers/codex/approvals.ts`).
 */
const OPENED_FIRST = new Map<string, readonly string[]>([
  ['codex', ['apply_patch', 'request_permissions']]
])

/**
 * Whether an argument is the text of a file, or a diff of one: the row then says once that its lines end
 * in CRLF (design.md §6). Null for anything else, a command above all.
 */
export function fileText(toolName: string, arg: string): 'text' | 'diff' | null {
  if (toolName === 'apply_patch') {
    if (arg.startsWith('update ')) return 'diff'
    return /^(add|delete) /.test(arg) ? 'text' : null
  }
  return PRIMARY_ARG[toolName] === 'path' && arg !== 'path' ? 'text' : null
}

/**
 * Arguments that change nothing about what runs, by client and tool: they do not count as hidden.
 * Anything not listed counts, and an argument that changes where or how the call runs (`Cwd`) never
 * belongs here. Every entry needs recorded evidence.
 *
 * Antigravity `run_command`: `WaitMsBeforeAsync` (how long `agy` waits before it backgrounds the
 * command) and `toolSummary` (the call's own description of itself), both in the recorded `agy` 1.5.30
 * call, `docs/studies/T545-E/agy-1.5.30/hooks/baseline.PreToolUse.json`.
 */
const HARMLESS_ARGS = new Map<string, ReadonlyMap<string, readonly string[]>>([
  ['antigravity', new Map([['run_command', ['WaitMsBeforeAsync', 'toolSummary']]])]
])

/** The argument the call line shows: the tool's primary one, else the first. */
function shownArg(toolName: string, toolInput: Record<string, string>): string | undefined {
  const key = PRIMARY_ARG[toolName]
  return key !== undefined && Object.hasOwn(toolInput, key) ? key : Object.keys(toolInput)[0]
}

const ABSOLUTE = /^(\/|\\\\|[A-Za-z]:[\\/])/

/** Whether a call's folder is the one its session runs in. Only an absolute folder says which it is. */
export const isOwnFolder = (cwd: string | undefined, sessionCwd: string | undefined): boolean =>
  cwd !== undefined && cwd === sessionCwd && ABSOLUTE.test(cwd)

/**
 * Whether the call line ({@link toolSummary}, uncut) shows all of a call. PURE, never throws. An empty
 * value is not on the line, so an argument with one counts as hidden. A call with a character the row
 * writes out ({@link visibleText}), in any name or value, is never whole: it is opened first.
 *
 * T545 F5: with `sessionCwd` the row also names the call's folder (`cwd`), which counts as shown when it
 * is the session's own. Any other folder, an empty one or none counts as hidden.
 */
export function callView(
  provider: string,
  toolName: string,
  toolInput: Record<string, string> | null,
  sessionCwd?: string
): CallView {
  if (!toolName || !toolInput) return 'unreadable'
  if (OPENED_FIRST.get(provider)?.includes(toolName)) return 'part'
  const arg = shownArg(toolName, toolInput)
  const shown = arg !== undefined && toolInput[arg] !== '' ? arg : undefined
  const harmless = HARMLESS_ARGS.get(provider)?.get(toolName) ?? []
  if ([toolName, ...Object.entries(toolInput).flat()].some(hasHiddenChars)) return 'part'
  const ownFolder = isOwnFolder(toolInput.cwd, sessionCwd) ? 'cwd' : undefined
  if (sessionCwd !== undefined && ownFolder === undefined) return 'part'
  const isShown = (k: string): boolean => k === shown || k === ownFolder || harmless.includes(k)
  return Object.keys(toolInput).every(isShown) ? 'whole' : 'part'
}

const DEFAULT_MAX_LEN = 48

function truncate(s: string, maxLen: number): string {
  return s.length <= maxLen ? s : s.slice(0, maxLen - 1) + '…'
}

/**
 * The short, readable summary of a tool call (e.g. `bash(rm -rf build)`, `github-create_pr(repo=x)`).
 * Truncates the argument at `maxLen`. PURE: the raw technical tool name verbatim, never an i18n key.
 * Falls back to the bare tool name when there is no argument. A hidden character is an escape
 * ({@link visibleText}). Never throws.
 */
export function toolSummary(
  toolName: string,
  toolInput: Record<string, string>,
  maxLen: number = DEFAULT_MAX_LEN
): string {
  if (!toolName) return ''
  const key = shownArg(toolName, toolInput)
  const arg =
    key === undefined
      ? undefined
      : key === PRIMARY_ARG[toolName]
        ? toolInput[key]
        : `${key}=${toolInput[key]}`
  const name = visibleText(toolName)
  if (arg === undefined || arg === '') return name
  return `${name}(${truncate(visibleText(arg), maxLen)})`
}
