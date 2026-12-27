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
import type { ApprovalAnswer as AdapterApprovalAnswer, SessionRef } from '../shared/agent-adapter'

/**
 * Why a pending approval left the queue: ADR-0028 §3's `approval.resolved.by`. Harnu's own Inbox
 * answers are `harnu`; `timeout` a request nobody answered within the window; `cancelled` a request
 * whose session ended under it.
 */
export type { ApprovalResolvedBy } from '../shared/agent-adapter'

/** The wire shape of a pending approval (main → renderer). */
export interface PendingApprovalWire {
  requestId: string
  /** The session's address (`copilot:<uuid>`, `antigravity:<uuid>`), the key the sidebar rows use. */
  sessionId: string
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
  createdAtMs: number
  /** When Harnu stops waiting; null for an event row, which waits until the client settles it. */
  deadlineMs: number | null
  /** The buttons the row shows, in this order. Absent means both (every hook row). */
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

/** Normalize a raw tool_input into a flat string→string record. */
function normalizeInput(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    out[k] = typeof v === 'string' ? v : shortJson(v)
  }
  return out
}

/** Extract the approval fields from a normalized hook body. PURE, fail-safe, never throws. */
export function parseApprovalBody(
  body: Record<string, unknown>,
  meta: ApprovalMeta
): PendingApprovalWire {
  const toolName = typeof body.tool_name === 'string' ? body.tool_name : ''
  const toolInput = normalizeInput(body.tool_input)
  return {
    requestId: meta.requestId,
    sessionId: String(body.session_id ?? ''),
    provider: meta.provider,
    cwd: typeof body.cwd === 'string' ? body.cwd : '',
    toolName,
    toolInput,
    summary: toolSummary(toolName, toolInput),
    createdAtMs: meta.createdAtMs,
    deadlineMs: meta.deadlineMs
  }
}

/**
 * Build the wire of a client's own protocol request (an event row). PURE, never throws. An input that
 * is not an object cannot be shown (the row would read only the tool's name), so it offers no Allow.
 */
export function parseEventApproval(
  e: EventApprovalInput,
  meta: { requestId: string; createdAtMs: number }
): PendingApprovalWire {
  const toolInput = normalizeInput(e.input)
  const readable = !!e.input && typeof e.input === 'object' && !Array.isArray(e.input)
  const cwd = readable ? (e.input as Record<string, unknown>).cwd : undefined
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
    createdAtMs: meta.createdAtMs,
    deadlineMs: null,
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
  run_command: 'command',
  edit: 'path',
  create: 'path',
  view: 'path',
  write_file: 'path',
  read_file: 'path'
}

const DEFAULT_MAX_LEN = 48

function truncate(s: string, maxLen: number): string {
  return s.length <= maxLen ? s : s.slice(0, maxLen - 1) + '…'
}

/**
 * The short, readable summary of a tool call (e.g. `bash(rm -rf build)`, `github-create_pr(repo=x)`).
 * Truncates the argument at `maxLen`. PURE: the raw technical tool name verbatim, never an i18n key.
 * Falls back to the bare tool name when there is no argument. Never throws.
 */
export function toolSummary(
  toolName: string,
  toolInput: Record<string, string>,
  maxLen: number = DEFAULT_MAX_LEN
): string {
  if (!toolName) return ''
  const key = PRIMARY_ARG[toolName]
  let arg: string | undefined
  if (key !== undefined && toolInput[key] !== undefined) arg = toolInput[key]
  else {
    const firstKey = Object.keys(toolInput)[0]
    if (firstKey !== undefined) arg = `${firstKey}=${toolInput[firstKey]}`
  }
  if (arg === undefined || arg === '') return toolName
  return `${toolName}(${truncate(arg, maxLen)})`
}
