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
export const WORKER_CLIENT_REFUSAL_CODES = [
  'UNKNOWN_PROVIDER',
  'CLIENT_UNSUPPORTED_HERE',
  'CLIENT_DISABLED',
  'HEADLESS_NOT_SUPPORTED',
  'OBSERVE_NOT_SUPPORTED',
  'CLIENT_UNCHECKED',
  'ACT_NOT_SUPPORTED',
  'MODEL_REQUIRED',
  'MODEL_NOT_RECOGNIZED',
  'SYSTEM_PROMPT_NOT_SUPPORTED',
  'CLIENT_CHANGED'
] as const

export type WorkerClientRefusalCode = (typeof WORKER_CLIENT_REFUSAL_CODES)[number]

const REFUSAL_RE = new RegExp(`(${WORKER_CLIENT_REFUSAL_CODES.join('|')}): `)

/**
 * The code of a save main refused for the worker's client, out of the IPC rejection; null otherwise.
 * Only the code crosses: main's message is English, so the form says it with
 * {@link refusalMessageKey} in the operator's language.
 */
export function clientRefusalCode(err: unknown): WorkerClientRefusalCode | null {
  if (!(err instanceof Error)) return null
  const m = REFUSAL_RE.exec(err.message)
  return m ? (m[1] as WorkerClientRefusalCode) : null
}

/** The i18n key of a refusal code's message (`scheduler.refusal.*`, with `{client}`). */
export function refusalMessageKey(code: WorkerClientRefusalCode): string {
  const camel = code.toLowerCase().replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
  return `scheduler.refusal.${camel}`
}
