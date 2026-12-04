/**
 * The provider badge of a session (local-provider-endpoints spec, D6): the name of the non-default endpoint a session
 * runs against, or null. Moved from the Topbar to the footer in tabs shell S-9 ("Orchestrator and provider badges":
 * the footer, beside the model, only when they apply).
 *
 * The effective provider is the session's one-shot `bootOverride.provider` (synthetic launches), else the resolved
 * global ⊕ folder provider for its folder. Resolved asynchronously when the session changes.
 */
import { ref, watch, type Ref } from 'vue'
import { useClaudeBootStore } from '../stores/claudeBoot'
import type { Session } from '../stores/sessions'

export function useSessionProviderName(
  session: () => Session | null | undefined
): Ref<string | null> {
  const boot = useClaudeBootStore()
  const name = ref<string | null>(null)
  watch(
    () => session()?.sessionId,
    async () => {
      name.value = null
      const s = session()
      // A folder terminal runs a plain shell: no Claude provider to surface.
      if (!s || s.isShellTerminal) return
      try {
        await boot.init()
        let providerId = s.bootOverride?.provider
        if (!providerId) {
          const resolved = await boot.getResolved(s.projectPath)
          providerId = resolved?.provider
        }
        // A selection that changed while this resolved keeps its own answer.
        if (session()?.sessionId !== s.sessionId || !providerId) return
        name.value = boot.endpointById(providerId)?.name ?? null
      } catch {
        // No answer about the provider is no badge: the footer never breaks over it.
      }
    },
    { immediate: true }
  )
  return name
}
