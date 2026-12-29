/**
 * What Harnu asks of Codex when it starts or resumes a thread (T545 F5). Only what the operator
 * chose is sent: a field left out keeps the value of Codex's own `config.toml`.
 */
import { basename } from 'node:path'
import type { LaunchRequest, Posture } from '../../../shared/agent-adapter'

interface CodexPosture {
  approvalPolicy: 'on-request' | 'never'
  sandbox: 'read-only' | 'workspace-write' | 'danger-full-access'
}

/**
 * How Codex spells each posture it has. `read-only` awaits the operator's word on its approval
 * policy (`on-request` asks before a write leaves the sandbox; `never` lets it fail), so the
 * manifest does not offer it yet: this line and `CODEX_POSTURES` in `adapter.ts` are all it takes.
 */
const POSTURES: Partial<Record<Posture, CodexPosture>> = {
  ask: { approvalPolicy: 'on-request', sandbox: 'workspace-write' },
  'read-only': { approvalPolicy: 'on-request', sandbox: 'read-only' },
  bypass: { approvalPolicy: 'never', sandbox: 'danger-full-access' }
}

function postureParams(posture: Posture): CodexPosture {
  const params = Object.hasOwn(POSTURES, posture) ? POSTURES[posture] : undefined
  if (!params) throw new Error(`Codex CLI has no "${posture}" posture`)
  return params
}

export function threadStartParams(req: LaunchRequest): Record<string, unknown> {
  return {
    cwd: req.cwd,
    ...(req.posture ? postureParams(req.posture) : {}),
    ...(req.model ? { model: req.model } : {}),
    // The stable protocol has no effort field; `config` takes any key of config.toml.
    ...(req.effort ? { config: { model_reasoning_effort: req.effort } } : {})
  }
}

/** `excludeTurns`: Harnu reads no history, and Codex marks sending the whole of it as deprecated. */
export function threadResumeParams(
  req: LaunchRequest & { nativeId: string }
): Record<string, unknown> {
  return { threadId: req.nativeId, excludeTurns: true, ...threadStartParams(req) }
}

const NAME_MAX = 60

/**
 * The thread's first name: the first prompt line that says something, else the folder's name. A
 * thread Harnu starts opens in the terminal only once it has one (F1 S1).
 */
export function threadName(req: LaunchRequest): string {
  const line = (req.prompt ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0)
  if (line) return Array.from(line).slice(0, NAME_MAX).join('')
  return basename(req.cwd) || req.cwd
}
