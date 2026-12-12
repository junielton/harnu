/**
 * Copilot CLI's argv for an interactive session (T545 D1). Pure: every flag here is declared in
 * `contract/contract.ts`, and `tests/copilot-contract.test.ts` checks that it stays so.
 *
 * Copilot always gets an id Harnu minted (`--session-id`): a `--session-id` naming an existing
 * session resumes it instead of failing (A4), so the adapter checks the id is new before launching.
 * D1 declares no instruction injection, MCP registration or tool policy, so a request for one is
 * refused here rather than silently dropped.
 */
import type { LaunchRequest, Posture } from '../../../shared/agent-adapter'
import { buildCatalogArgs, stripReserved } from '../../../shared/client-settings'
import { COPILOT_LAUNCH_CATALOG, COPILOT_VALUE_SHORT_FLAGS } from './launch-catalog'

export type CopilotSessionStart =
  { kind: 'new'; nativeId: string } | { kind: 'resume'; nativeId: string }

/** What Harnu's hook plugin needs on the command line (T545 D1, PR 3). */
export interface CopilotHookLaunch {
  pluginDir: string
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const POSTURE_FLAGS: Partial<Record<Posture, string[]>> = {
  ask: [],
  plan: ['--plan'],
  bypass: ['--allow-all']
}

/**
 * T545 D3: the longest first prompt Harnu puts on Copilot's command line. Copilot has no file form
 * for `--interactive`, so a longer one is refused rather than cut. The same budget as a Claude boot
 * prompt in argv (`PROMPT_ARGV_BUDGET_CHARS`), under Windows' 32,767-character command line.
 */
export const COPILOT_PROMPT_ARGV_MAX_CHARS = 24_000

/** Throws unless `id` is a UUID: it lands in argv and, later, in a path. */
export function assertCopilotSessionId(id: string): void {
  if (!UUID_RE.test(id)) throw new Error(`"${id}" is not a session id Copilot CLI accepts`)
}

/** The allow rule for Harnu's `message_read` (`<server>(<tool>)`, live 1.0.124). */
export const COPILOT_MESSAGE_READ_RULE = 'harnu(message_read)'

export function copilotLaunchArgs(
  start: CopilotSessionStart,
  req: LaunchRequest,
  hooks: CopilotHookLaunch | null
): string[] {
  assertCopilotSessionId(start.nativeId)
  if (req.instructions !== undefined) {
    throw new Error('Copilot CLI sessions cannot take Harnu instructions yet')
  }
  if (req.mcp !== undefined)
    throw new Error('Copilot CLI sessions cannot register an MCP server yet')
  if (req.toolPolicy !== undefined) {
    throw new Error('Copilot CLI sessions cannot start under a tool policy yet')
  }
  const posture = req.posture ? POSTURE_FLAGS[req.posture] : []
  if (!posture) throw new Error(`Copilot CLI has no "${req.posture}" posture`)
  if (req.prompt !== undefined && req.prompt.length > COPILOT_PROMPT_ARGV_MAX_CHARS) {
    throw new Error(
      `PROMPT_TOO_LARGE: a Copilot CLI first prompt is at most ${COPILOT_PROMPT_ARGV_MAX_CHARS} characters (this one is ${req.prompt.length}). Send a shorter prompt, or put the details in a file and point the prompt at it.`
    )
  }

  const args =
    start.kind === 'new'
      ? ['--session-id', start.nativeId, '--no-auto-update']
      : ['--resume', start.nativeId, '--no-auto-update']
  if (hooks) args.push('--plugin-dir', hooks.pluginDir)
  // T545 D7: the one Harnu tool that reads this session's messages. The allow rule grants the call
  // even when Harnu's hook is not there to answer `permissionRequest` (live check D-11).
  if (req.messageTool) {
    args.push(
      '--additional-mcp-config',
      `@${req.messageTool.configPath}`,
      '--allow-tool',
      COPILOT_MESSAGE_READ_RULE
    )
  }
  if (req.model) args.push('--model', req.model)
  if (req.effort) args.push('--reasoning-effort', req.effort)
  args.push(...posture)
  // One `--flag=value` argument, so a prompt starting with a dash is never read as a flag.
  if (start.kind === 'new' && req.prompt) args.push(`--interactive=${req.prompt}`)
  args.push(...buildCatalogArgs(COPILOT_LAUNCH_CATALOG, req.options ?? {}))
  // Extra arguments never carry a flag Harnu owns (T545 D5, D-5).
  args.push(
    ...stripReserved(
      req.extraArgs ?? [],
      COPILOT_LAUNCH_CATALOG.reservedFlags,
      COPILOT_VALUE_SHORT_FLAGS
    )
  )
  return args
}
