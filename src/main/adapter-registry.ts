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
import { isClientEnabled } from './experimental-clients'
import { createClaudeAdapter, CLAUDE_PROVIDER_ID } from './providers/claude/adapter'
import { createCopilotAdapter, COPILOT_PROVIDER_ID } from './providers/copilot/adapter'

interface Factory {
  make: () => AgentAdapter
  /** Offered only while the experimental-clients flag names it (T545 D1). */
  experimental: boolean
}

const factories = new Map<ProviderId, Factory>([
  [CLAUDE_PROVIDER_ID, { make: () => createClaudeAdapter(), experimental: false }],
  [COPILOT_PROVIDER_ID, { make: () => createCopilotAdapter(), experimental: true }]
])
const adapters = new Map<ProviderId, AgentAdapter>()

/** The adapter of `provider` (the provider a bare session id means, by default). Throws on an unknown id. */
export function adapterFor(provider: ProviderId = DEFAULT_SESSION_PROVIDER): AgentAdapter {
  const existing = adapters.get(provider)
  if (existing) return existing
  const factory = factories.get(provider)
  if (!factory || (factory.experimental && !isClientEnabled(provider))) {
    throw new Error(`No adapter for provider "${provider}"`)
  }
  const adapter = factory.make()
  adapters.set(provider, adapter)
  return adapter
}

/** Whether Harnu ships an adapter for `provider`, whether or not the flag turned it on. */
export function adapterExists(provider: ProviderId): boolean {
  return factories.has(provider)
}

/**
 * Every provider id Harnu has an adapter for: Claude, plus each experimental client the flag names.
 * A session id naming any other provider is refused.
 */
export function knownProviders(): ProviderId[] {
  return [...factories]
    .filter(([id, f]) => !f.experimental || isClientEnabled(id))
    .map(([id]) => id)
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
    for (const provider of knownProviders()) {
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
