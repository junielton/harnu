/**
 * What Harnu asks of Codex when it starts or resumes a thread (T545 F5). Only what the operator
 * chose is sent: a field left out keeps the value of Codex's own `config.toml`. Harnu's instructions
 * leave Codex's base text alone (`baseInstructions`), but `developerInstructions` takes the place of
 * the operator's own `developer_instructions`, so those go in it too: {@link besideOwn}.
 */
import { basename } from 'node:path'
import type { LaunchRequest, Posture } from '../../../shared/agent-adapter'

interface CodexPosture {
  approvalPolicy: 'on-request' | 'never'
  sandbox: 'read-only' | 'workspace-write' | 'danger-full-access'
}

/**
 * How Codex spells each posture it has. In `read-only` a plain write fails in the sandbox and nobody
 * is asked; `on-request` (the operator's choice) has Codex ask before it runs a command outside it.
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

/** What the config says for a session in this folder, and which of its layers Codex left out. */
export const configReadParams = (req: LaunchRequest): Record<string, unknown> => ({
  cwd: req.cwd,
  includeLayers: true
})

interface ConfigLayer {
  config?: { developer_instructions?: unknown } | null
  disabledReason?: unknown
}

/**
 * Harnu's instructions after the operator's own, from the answer to `config/read`. Undefined when
 * nobody can say what the operator's are: then Harnu's are not sent, so theirs stay as they are.
 *
 * Codex leaves out the config of a project it does not trust yet, and may trust it when the session
 * starts. If that config has instructions, which ones will count is not known before.
 */
export function besideOwn(answer: unknown, instructions: string): string | undefined {
  const { config, layers } = (answer ?? {}) as { config?: unknown; layers?: unknown }
  if (typeof config !== 'object' || config === null || !Array.isArray(layers)) return undefined
  const mayChange = (layer: ConfigLayer | null): boolean =>
    typeof layer !== 'object' ||
    layer === null ||
    (layer.disabledReason != null && layer.config?.developer_instructions != null)
  if (layers.some(mayChange)) return undefined
  const own = (config as { developer_instructions?: unknown }).developer_instructions ?? ''
  if (typeof own !== 'string') return undefined
  return own.trim() ? `${own}\n\n${instructions}` : instructions
}

export function threadStartParams(req: LaunchRequest): Record<string, unknown> {
  return {
    cwd: req.cwd,
    ...(req.posture ? postureParams(req.posture) : {}),
    ...(req.model ? { model: req.model } : {}),
    // The stable protocol has no effort field; `config` takes any key of config.toml.
    ...(req.effort ? { config: { model_reasoning_effort: req.effort } } : {}),
    ...(req.instructions ? { developerInstructions: req.instructions } : {})
  }
}

/** `excludeTurns`: Harnu reads no history, and Codex marks sending the whole of it as deprecated. */
export function threadResumeParams(
  req: LaunchRequest & { nativeId: string }
): Record<string, unknown> {
  return { threadId: req.nativeId, excludeTurns: true, ...threadStartParams(req) }
}

/** The copy has its source's turns and name; the settings are this launch's. */
export function threadForkParams(
  req: LaunchRequest & { fromNativeId: string }
): Record<string, unknown> {
  return { threadId: req.fromNativeId, excludeTurns: true, ...threadStartParams(req) }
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
