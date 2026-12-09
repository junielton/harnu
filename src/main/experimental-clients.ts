/**
 * The experimental-clients flag (T545 D1, spec §8 Track D).
 *
 * An agent CLI other than Claude Code stays off until the operator names it: the `experimentalClients`
 * key of Harnu's `settings.json` (`["copilot"]`), or `HARNU_EXPERIMENTAL_CLIENTS=copilot` for
 * development and the live check. Off by default; there is no UI for it until the client picker (D4).
 *
 * Read once at boot (`loadExperimentalClients`), so a change applies on the next start. Every reader
 * after that is synchronous and reads the cache: the adapter registry asks on the MCP verbs' hot path.
 * A malformed value is ignored, never an error, so a typo leaves the client off. Claude is never an
 * experimental client: it is always on.
 */
import type { ProviderId } from '../shared/agent-adapter'
import { DEFAULT_SESSION_PROVIDER } from '../shared/session-id'

/** The environment override, comma-separated. */
export const EXPERIMENTAL_CLIENTS_ENV = 'HARNU_EXPERIMENTAL_CLIENTS'

/** The provider id rule of `parseSessionId`. */
const PROVIDER_RE = /^[a-z][a-z0-9-]*$/

let enabled: readonly ProviderId[] = []

/** The provider ids a settings value names; anything that is not a list of provider ids is dropped. */
export function parseExperimentalClients(value: unknown): ProviderId[] {
  if (!Array.isArray(value)) return []
  const out: ProviderId[] = []
  for (const v of value) {
    if (typeof v !== 'string' || !PROVIDER_RE.test(v)) continue
    if (v === DEFAULT_SESSION_PROVIDER || out.includes(v)) continue
    out.push(v)
  }
  return out
}

/**
 * Read the flag once. `read` returns the parsed `experimentalClients` value of `settings.json`
 * (undefined when absent); a read that throws keeps whatever was loaded before.
 */
export async function loadExperimentalClients(
  read: () => Promise<unknown>,
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  let fromSettings: unknown
  try {
    fromSettings = await read()
  } catch {
    return
  }
  const fromEnv = (env[EXPERIMENTAL_CLIENTS_ENV] ?? '').split(',').map((s) => s.trim())
  enabled = parseExperimentalClients([...parseExperimentalClients(fromSettings), ...fromEnv])
}

/** True when the operator turned this experimental client on. False for Claude and before load. */
export function isClientEnabled(provider: ProviderId): boolean {
  return enabled.includes(provider)
}

export function enabledExperimentalClients(): ProviderId[] {
  return [...enabled]
}

/** Test-only: back to the boot state (every experimental client off). */
export function resetExperimentalClientsForTests(): void {
  enabled = []
}
