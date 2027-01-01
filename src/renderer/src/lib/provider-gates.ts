/**
 * What a session's provider can do, as main reads it from the adapter's capability manifest (`adapters:gates`,
 * `shared/capability-gates.ts`). Asked once per window; a caller that needs the answer awaits it, so a click made
 * before it arrives waits for it.
 */
import { parseSessionId } from '../../../shared/session-id'

export type ProviderGates = Record<string, { resume: boolean }>

let read: Promise<ProviderGates> | null = null

/** Whether a closed session of this id's provider can be opened again. An unknown provider cannot. */
export async function canResume(sessionId: string): Promise<boolean> {
  read ??= Promise.resolve(window.api?.adaptersGates?.())
    .then((gates) => gates ?? {})
    .catch(() => {
      read = null
      return {}
    })
  const gates = await read
  const provider = parseSessionId(sessionId)?.provider
  return !!provider && gates?.[provider]?.resume === true
}
