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

/** Throws unless `id` is a UUID: it lands in argv and, later, in a path. */
export function assertCopilotSessionId(id: string): void {
  if (!UUID_RE.test(id)) throw new Error(`"${id}" is not a session id Copilot CLI accepts`)
}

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

  const args =
    start.kind === 'new'
      ? ['--session-id', start.nativeId, '--no-auto-update']
      : ['--resume', start.nativeId, '--no-auto-update']
  if (hooks) args.push('--plugin-dir', hooks.pluginDir)
  if (req.model) args.push('--model', req.model)
  if (req.effort) args.push('--reasoning-effort', req.effort)
  args.push(...posture, ...(req.extraArgs ?? []))
  return args
}
