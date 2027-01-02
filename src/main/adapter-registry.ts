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
import type { ConfigDescriptor, LaunchCatalog } from '../shared/client-settings'
import { isClientEnabled, isClientEnabledAfterRestart } from './experimental-clients'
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
  COPILOT_PROVIDER_ID,
  resolveCopilotVersion
} from './providers/copilot/adapter'
import {
  createAntigravityAdapter,
  ANTIGRAVITY_CLIENT_STATICS,
  ANTIGRAVITY_MANIFEST_DEFAULTS,
  ANTIGRAVITY_PROVIDER_ID
} from './providers/antigravity/adapter'
import { resolveAntigravityVersion } from './providers/antigravity/cli'
import {
  defaultAntigravityHookDeps,
  removeAntigravityHooks
} from './providers/antigravity/hook-launch'
import {
  createCodexAdapter,
  CODEX_CLIENT_STATICS,
  CODEX_MANIFEST_DEFAULTS,
  CODEX_PROVIDER_ID,
  resolveCodexVersion
} from './providers/codex/adapter'

interface Factory {
  make: () => AgentAdapter
  /** Offered only while the experimental-clients flag names it (T545 D1). */
  experimental: boolean
  /**
   * False: while the flag does not name it, the client is not listed at all (T545 E2). No row in
   * Settings → Clients, no install check, and its id reads as unknown, exactly as before it existed.
   * For a client whose adapter cannot launch yet. Default true: an experimental client that is off
   * still shows its row and its toggle (D4).
   */
  listedWhenOff?: boolean
  statics: ClientStatics
  /** The manifest the adapter declares before a probe switches anything off. */
  defaults: Omit<CapabilityManifest, 'cliVersion'>
  /**
   * The installed CLI's version, null when there is none (T545 D4). Lets Settings → Clients say
   * whether an experimental client that is off is installed, without building its adapter.
   */
  installedVersion?: () => Promise<string | null>
  /**
   * Undo what the adapter wrote outside Harnu's own data while it was on (T545 E4: Antigravity's
   * hook group in the operator's `hooks.json`). Runs when the operator turns the client off, and at a
   * boot with it off; must touch nothing when the adapter never wrote anything.
   */
  onDisabled?: () => Promise<unknown>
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
      defaults: COPILOT_MANIFEST_DEFAULTS,
      installedVersion: () => resolveCopilotVersion()
    }
  ],
  [
    ANTIGRAVITY_PROVIDER_ID,
    {
      // The real `~/.gemini` and user-data paths are given here and nowhere else (T545 E4).
      make: () => createAntigravityAdapter({ hooks: defaultAntigravityHookDeps() }),
      experimental: true,
      statics: ANTIGRAVITY_CLIENT_STATICS,
      defaults: ANTIGRAVITY_MANIFEST_DEFAULTS,
      installedVersion: () => resolveAntigravityVersion(),
      // Only when a marker in Harnu's user data says the group was written (plan D-1).
      onDisabled: () => removeAntigravityHooks(defaultAntigravityHookDeps().markerFile)
    }
  ],
  [
    CODEX_PROVIDER_ID,
    {
      make: () => createCodexAdapter(),
      experimental: true,
      statics: CODEX_CLIENT_STATICS,
      defaults: CODEX_MANIFEST_DEFAULTS,
      installedVersion: () => resolveCodexVersion()
    }
  ]
])

const SYSTEM_NAMES: Readonly<Record<string, string>> = {
  win32: 'Windows',
  darwin: 'macOS',
  linux: 'Linux'
}

/** This system's name when `f` does not run on it yet (BUG-43), else null. */
function unsupportedSystem(f: Factory): string | null {
  const here = process.platform
  return f.statics.unsupportedPlatforms?.includes(here) ? (SYSTEM_NAMES[here] ?? here) : null
}

/** Why `provider` cannot start on this system, as one sentence without its full stop, or null (BUG-43). */
export function unsupportedReason(provider: ProviderId): string | null {
  const f = factories.get(provider)
  const system = f ? unsupportedSystem(f) : null
  return f && system ? `${f.statics.displayName} does not run on ${system} yet` : null
}

/** Whether `f` is on: it runs on this system, and it is not experimental or the flag names it. */
function isOn(id: ProviderId, f: Factory): boolean {
  return unsupportedSystem(f) === null && (!f.experimental || isClientEnabled(id))
}

/** The factories a reader may see: a hidden client that is off is left out (T545 E2). */
function listedFactories(): Array<[ProviderId, Factory]> {
  return [...factories].filter(([id, f]) => f.listedWhenOff !== false || isOn(id, f))
}

function listedFactory(provider: ProviderId): Factory | undefined {
  const f = factories.get(provider)
  return f && (f.listedWhenOff !== false || isOn(provider, f)) ? f : undefined
}
/**
 * The operator turned `provider` off (T545 E4): undo what its adapter wrote outside Harnu's data.
 * Never throws: a failure is logged and retried at the next boot with the client off.
 */
export async function clientDisabled(provider: ProviderId): Promise<void> {
  const f = factories.get(provider)
  if (!f?.experimental || !f.onDisabled) return
  try {
    await f.onDisabled()
  } catch (err) {
    console.warn(`[clients] cleaning up ${provider} failed`, err)
  }
}

/** At boot, after the flag is read: the cleanup of every experimental client that is off. */
export async function cleanupDisabledClients(): Promise<void> {
  for (const [id, f] of factories) {
    if (f.experimental && f.onDisabled && !isClientEnabled(id)) await clientDisabled(id)
  }
}

const adapters = new Map<ProviderId, AgentAdapter>()
/** The last manifest each provider's probe returned (T545 D2): what `clientInfos` reports. */
const probed = new Map<ProviderId, CapabilityManifest>()
/** The CLI version of a client that is off, from its version check alone (T545 D4). */
const versionOnly = new Map<ProviderId, string | null>()
const changeListeners = new Set<() => void>()

/** The adapter of `provider` (the provider a bare session id means, by default). Throws on an unknown id. */
export function adapterFor(provider: ProviderId = DEFAULT_SESSION_PROVIDER): AgentAdapter {
  const existing = adapters.get(provider)
  if (existing) return existing
  const factory = factories.get(provider)
  if (!factory || !isOn(provider, factory)) {
    throw new Error(`No adapter for provider "${provider}"`)
  }
  const adapter = factory.make()
  adapters.set(provider, adapter)
  return adapter
}

/**
 * T545 E1: whether Harnu mints `provider`'s session ids (ADR-0028 §2). It is a fact about the client,
 * not its version: a client either takes an id Harnu chose or returns its own. So the factory's
 * declared value answers, and a probe never changes it (a drift probe that loses Copilot's
 * `--session-id` must not turn its launches into ones that wait for a first prompt). True for an
 * unknown provider: the minted path is the normal one.
 */
export function mintsSessionIdFor(provider: ProviderId): boolean {
  return factories.get(provider)?.defaults.mintsSessionId ?? true
}

/**
 * T545 E8: whether `provider` can take Harnu's environment doc at all, by the factory's declared
 * value. Whether it takes it now is its probed manifest's answer.
 */
export function declaresInstructionInjection(provider: ProviderId): boolean {
  return factories.get(provider)?.defaults.instructionInjection === 'append'
}

/** T545 F5: whether `provider` takes Harnu's MCP server at launch, by the factory's declared value. */
export function registersMcpAtLaunch(provider: ProviderId): boolean {
  return factories.get(provider)?.defaults.mcpRegistration === 'launch'
}

/**
 * T545 E5: where `provider`'s "no signal" deadline starts (ADR-0028 §5). Like {@link mintsSessionIdFor}
 * it is a fact about how the client starts, not its version, so the factory's declared value answers
 * from the first launch, before any probe. `launch` for an unknown provider.
 */
export function livenessCountsFromFor(provider: ProviderId): 'launch' | 'first-prompt' {
  return factories.get(provider)?.defaults.liveness.countsFrom ?? 'launch'
}

/**
 * T545 E5: whether `provider` lists only the sessions Harnu started (its declared
 * `externalSessions: 'none'`). Such a client's own sessions are kept across restarts in the
 * own-session ledger; any other client's are never written there.
 */
export function listsOnlyOwnSessions(provider: ProviderId): boolean {
  return factories.get(provider)?.defaults.externalSessions === 'none'
}

/**
 * Whether Harnu ships an adapter for `provider`, whether or not the flag turned it on. A client
 * hidden while off (T545 E2) does not exist until the flag names it.
 */
export function adapterExists(provider: ProviderId): boolean {
  return listedFactory(provider) !== undefined
}

/**
 * Every provider id Harnu has an adapter for: Claude, plus each experimental client the flag names.
 * A session id naming any other provider is refused.
 */
export function knownProviders(): ProviderId[] {
  return [...factories].filter(([id, f]) => isOn(id, f)).map(([id]) => id)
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
  recordManifest(provider, manifest)
  return manifest
}

/**
 * Keep `manifest` as what `provider` declares now. Synchronous, for an adapter whose manifest changed
 * on its own (T545 E6): the next approval gate reads it.
 */
export function recordManifest(provider: ProviderId, manifest: CapabilityManifest): void {
  const before = probed.get(provider)
  probed.set(provider, manifest)
  if (before === undefined || JSON.stringify(before) !== JSON.stringify(manifest)) {
    notifyClientsChanged()
  }
}

/** An adapter says its own row changed (T545 E7, `AdapterContext.clientChanged`). */
export function clientChanged(): void {
  notifyClientsChanged()
}

/** Tell the listeners that what {@link clientInfos} reports changed. */
export function notifyClientsChanged(): void {
  for (const listener of changeListeners) {
    try {
      listener()
    } catch (err) {
      console.error('[adapter-registry] clients listener threw', err)
    }
  }
}

/**
 * Whether `provider`'s CLI is installed, on demand (T545 D4, spec §5.14). A client that is on is
 * probed in full ({@link probeManifest}, cached per CLI version); one that is off runs only its
 * version check, through the spawn runner, and builds no adapter. Unknown ids do nothing, and neither
 * does a client that does not run on this system (BUG-43): its CLI is never run there.
 */
export async function probeClientInstalled(provider: ProviderId): Promise<void> {
  const f = listedFactory(provider)
  if (!f || unsupportedSystem(f) !== null) return
  if (isOn(provider, f)) {
    await probeManifest(provider)
    return
  }
  if (!f.installedVersion) return
  const version = await f.installedVersion()
  const had = versionOnly.has(provider)
  const before = versionOnly.get(provider)
  versionOnly.set(provider, version)
  if (!had || before !== version) notifyClientsChanged()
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
  return listedFactories().map(([provider, f]) => {
    const enabled = isOn(provider, f)
    const manifest = probed.get(provider)
    const checked = versionOnly.has(provider)
    const version = versionOnly.get(provider) ?? null
    const unsupportedHere = unsupportedSystem(f)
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
      unverifiedHere: f.statics.unverifiedPlatforms?.includes(process.platform) ?? false,
      unsupportedHere,
      enabledAfterRestart:
        unsupportedHere === null && (!f.experimental || isClientEnabledAfterRestart(provider)),
      installed: manifest ? manifest.cliVersion !== null : checked ? version !== null : null,
      cliVersion: manifest ? manifest.cliVersion : version,
      manifest: described,
      // Only an adapter already built has read anything: none is built to answer this (D-2).
      hookFile: enabled ? (adapters.get(provider)?.hookFile?.() ?? null) : null
    }
  })
}

/**
 * A client's launch catalog (T545 D5), from its statics: no adapter is built and no process runs.
 * Null for an unknown client or one that declares none.
 */
export function launchCatalogFor(provider: ProviderId): LaunchCatalog | null {
  return listedFactory(provider)?.statics.settings?.launch ?? null
}

/** A client's config descriptor (T545 D5), from its statics. Null when it declares none. */
export function configDescriptorFor(provider: ProviderId): ConfigDescriptor | null {
  return listedFactory(provider)?.statics.settings?.config ?? null
}

/**
 * Test-only (T545 E1): ship one more client, a fake, until the returned function removes it. It is not
 * experimental unless a test says so, so no flag is needed to reach it.
 */
export function registerFactoryForTests(
  provider: ProviderId,
  f: Pick<Factory, 'make' | 'defaults'> & Partial<Factory>
): () => void {
  const previous = factories.get(provider)
  factories.set(provider, {
    experimental: false,
    statics: { displayName: provider, installCommand: null, resumeCommand: null, settings: null },
    ...f
  })
  return () => {
    if (previous) factories.set(provider, previous)
    else factories.delete(provider)
    adapters.delete(provider)
    probed.delete(provider)
  }
}

/** Test-only: forget every adapter and probe result, so the next `adapterFor` builds a fresh one. */
export function resetAdaptersForTests(): void {
  adapters.clear()
  probed.clear()
  versionOnly.clear()
}
