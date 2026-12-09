/**
 * An adapter lookup whose only adapter is a Claude adapter reading transcripts under `root`
 * (T545 C6): what `sweepOnBoot` and `registerOrchestratorGuard` take in a test instead of the
 * real registry. Any other provider throws, as `adapterFor` does for an unknown one.
 */
import type { AgentAdapter, ProviderId } from '../../src/shared/agent-adapter'
import { createClaudeAdapter, CLAUDE_PROVIDER_ID } from '../../src/main/providers/claude/adapter'

export function claudeAdapterAt(root: string): (provider: ProviderId) => AgentAdapter {
  const adapter = createClaudeAdapter({
    resolveCommand: async () => '/usr/bin/claude',
    resolveVersion: async () => null,
    probeStore: { read: async () => null, write: async () => {} },
    projectsRoot: () => root
  })
  return (provider) => {
    if (provider !== CLAUDE_PROVIDER_ID) throw new Error(`No adapter for provider "${provider}"`)
    return adapter
  }
}
