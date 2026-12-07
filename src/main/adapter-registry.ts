/**
 * The one door from the rest of the main process to the provider adapters (T545 C2, ADR-0028 §1).
 *
 * Code outside `src/main/providers/` never imports a provider directory; it asks this module for the
 * adapter of a provider id and reads its manifest. The router of C4 (`adapter-router.ts`) takes this
 * module over once events flow through the adapters. Adapters are created on first use, so nothing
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
