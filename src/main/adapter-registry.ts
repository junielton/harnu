/**
 * The one door from the rest of the main process to the provider adapters (T545 C2, ADR-0028 §1).
 *
 * Code outside `src/main/providers/` never imports a provider directory; it asks this module for the
 * adapter of a provider id and reads its manifest. The router (`adapter-router.ts`, C4) starts the
 * adapters' event sources and routes what they emit. Adapters are created on first use, so nothing
 * here runs at boot.
 */
import type {
  AgentAdapter,
  CapabilityManifest,
  ClientInfo,
  ClientStatics,
  ProviderId
} from '../shared/agent-adapter'
import { DEFAULT_SESSION_PROVIDER } from '../shared/session-id'
import { isClientEnabled } from './experimental-clients'
import {
  createClaudeAdapter,
  CLAUDE_CLIENT_STATICS,
  CLAUDE_MANIFEST_DEFAULTS,
  CLAUDE_PROVIDER_ID
} from './providers/claude/adapter'
import {
  createCopilotAdapter,
  COPILOT_CLIENT_STATICS,
  COPILOT_MANIFEST_DEFAULTS,
  COPILOT_PROVIDER_ID
} from './providers/copilot/adapter'

interface Factory {
  make: () => AgentAdapter
  /** Offered only while the experimental-clients flag names it (T545 D1). */
  experimental: boolean
  statics: ClientStatics
  /** The manifest the adapter declares before a probe switches anything off. */
  defaults: Omit<CapabilityManifest, 'cliVersion'>
}

const factories = new Map<ProviderId, Factory>([
  [
    CLAUDE_PROVIDER_ID,
    {
      make: () => createClaudeAdapter(),
      experimental: false,
      statics: CLAUDE_CLIENT_STATICS,
      defaults: CLAUDE_MANIFEST_DEFAULTS
    }
  ],
  [
    COPILOT_PROVIDER_ID,
    {
      make: () => createCopilotAdapter(),
      experimental: true,
      statics: COPILOT_CLIENT_STATICS,
      defaults: COPILOT_MANIFEST_DEFAULTS
    }
  ]
])
const adapters = new Map<ProviderId, AgentAdapter>()
/** The last manifest each provider's probe returned (T545 D2): what `clientInfos` reports. */
const probed = new Map<ProviderId, CapabilityManifest>()
const changeListeners = new Set<() => void>()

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
      void probeManifest(provider).catch(() => undefined)
    }
  }, delayMs)
  timer.unref?.()
  return () => clearTimeout(timer)
}

/**
 * Probe `provider`'s manifest (cached per CLI version by the adapter) and keep the result for
 * {@link clientInfos}. A result that differs from the one kept tells the change listeners, so the
 * renderer re-reads the client list (`clients:changed`).
 */
export async function probeManifest(provider: ProviderId): Promise<CapabilityManifest> {
  const manifest = await adapterFor(provider).probe()
  const before = probed.get(provider)
  probed.set(provider, manifest)
  if (before === undefined || JSON.stringify(before) !== JSON.stringify(manifest)) {
    for (const listener of changeListeners) {
      try {
        listener()
      } catch (err) {
        console.error('[adapter-registry] clients listener threw', err)
      }
    }
  }
  return manifest
}

/** Hear when a probe changed what {@link clientInfos} reports. Returns the unsubscribe. */
export function onClientsChanged(listener: () => void): () => void {
  changeListeners.add(listener)
  return () => {
    changeListeners.delete(listener)
  }
}

/**
 * Every client Harnu ships an adapter for, from what is cached: no process runs and no disabled
 * client's adapter is built (T545 D2, D-2). The default client is described by its defaults until
 * its probe lands, so a fresh boot keeps today's features; an enabled experimental client has no
 * manifest until then, so its rows read all-off. A disabled client is described from its defaults.
 */
export function clientInfos(): ClientInfo[] {
  return [...factories].map(([provider, f]) => {
    const enabled = !f.experimental || isClientEnabled(provider)
    const manifest = probed.get(provider)
    const described: CapabilityManifest | null =
      manifest ??
      (!enabled || provider === DEFAULT_SESSION_PROVIDER
        ? { ...structuredClone(f.defaults), cliVersion: null }
        : null)
    return {
      provider,
      ...f.statics,
      experimental: f.experimental,
      enabled,
      installed: manifest ? manifest.cliVersion !== null : null,
      cliVersion: manifest?.cliVersion ?? null,
      manifest: described
    }
  })
}

/** Test-only: forget every adapter and probe result, so the next `adapterFor` builds a fresh one. */
export function resetAdaptersForTests(): void {
  adapters.clear()
  probed.clear()
}
