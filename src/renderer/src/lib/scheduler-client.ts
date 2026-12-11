import type { ClientInfo, ProviderId } from '../../../shared/agent-adapter'
import { DEFAULT_SESSION_PROVIDER } from '../../../shared/session-id'

/**
 * T545 D6, D-10: the name of the client a Scheduler worker runs on, or null for the default client,
 * so a worker on Claude Code renders exactly as it always did.
 */
export function workerClientName(
  provider: ProviderId | undefined,
  info: Pick<ClientInfo, 'displayName'> | undefined
): string | null {
  if (provider === undefined || provider === DEFAULT_SESSION_PROVIDER) return null
  return info?.displayName ?? provider
}

/** Main's worker-client refusal codes (scheduler-core `WorkerClientRefusalCode`). */
const REFUSAL_RE =
  /(?:UNKNOWN_PROVIDER|CLIENT_DISABLED|HEADLESS_NOT_SUPPORTED|OBSERVE_NOT_SUPPORTED|ACT_NOT_SUPPORTED|MODEL_REQUIRED|MODEL_NOT_RECOGNIZED|SYSTEM_PROMPT_NOT_SUPPORTED): (.+)$/s

/** The reason of a save main refused for the worker's client, out of the IPC rejection; null otherwise. */
export function clientRefusalText(err: unknown): string | null {
  if (!(err instanceof Error)) return null
  const m = REFUSAL_RE.exec(err.message)
  return m ? m[1].trim() : null
}
