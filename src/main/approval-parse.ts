/**
 * Approval Inbox — PURE CORE (T545 stp-18, restored from the approval-inbox spec §4.1). Zero
 * electron/node deps. Extracts the tool call from a provider's gate hook (already put in the bridge's
 * words by the adapter's `normalizeHook`) and builds a short, readable summary so the operator can
 * decide from the Needs you row. Fail-safe and total: never throws.
 *
 * Only Copilot and Antigravity sessions reach it: Claude Code's `/hook` never parks a call.
 */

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
  deadlineMs: number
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
