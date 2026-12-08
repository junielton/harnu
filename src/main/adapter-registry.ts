/**
 * The one door from the rest of the main process to the provider adapters (T545 C2, ADR-0028 §1).
 *
 * Code outside `src/main/providers/` never imports a provider directory; it asks this module for the
 * adapter of a provider id and reads its manifest. The router (`adapter-router.ts`, C4) starts the
 * adapters' event sources and routes what they emit. Adapters are created on first use, so nothing
 * here runs at boot.
 */
import type { AgentAdapter, ProviderId } from '../shared/agent-adapter'
import { DEFAULT_SESSION_PROVIDER } from '../shared/session-id'
import { createClaudeAdapter, CLAUDE_PROVIDER_ID } from './providers/claude/adapter'

const factories = new Map<ProviderId, () => AgentAdapter>([
  [CLAUDE_PROVIDER_ID, () => createClaudeAdapter()]
])
const adapters = new Map<ProviderId, AgentAdapter>()

/** The adapter of `provider` (the provider a bare session id means, by default). Throws on an unknown id. */
export function adapterFor(provider: ProviderId = DEFAULT_SESSION_PROVIDER): AgentAdapter {
  const existing = adapters.get(provider)
  if (existing) return existing
  const make = factories.get(provider)
  if (!make) throw new Error(`No adapter for provider "${provider}"`)
  const adapter = make()
  adapters.set(provider, adapter)
  return adapter
}

/** Every provider id Harnu has an adapter for. A session id naming any other provider is refused. */
export function knownProviders(): ProviderId[] {
  return [...factories.keys()]
}

/** How long after boot the manifests are probed: well clear of window creation and first paint. */
export const MANIFEST_WARM_DELAY_MS = 15_000

/**
 * Probe every provider's manifest once, a while after boot (T545 C7, ADR-0028 §9 and §10). An
 * adapter keeps its result per CLI version on disk, so a boot with an unchanged CLI runs no
 * process here; a new CLI version runs its help pages once, through the spawn runner. Errors
 * are swallowed: a probe that fails leaves the defaults in place. Returns a cancel function.
 */
export function warmProviderManifests(delayMs = MANIFEST_WARM_DELAY_MS): () => void {
  const timer = setTimeout(() => {
    for (const provider of factories.keys()) {
      void adapterFor(provider)
        .probe()
        .catch(() => undefined)
    }
  }, delayMs)
  timer.unref?.()
  return () => clearTimeout(timer)
}

/** Test-only: forget every adapter, so the next `adapterFor` builds a fresh one. */
export function resetAdaptersForTests(): void {
  adapters.clear()
}
