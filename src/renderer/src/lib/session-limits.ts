import type { ClientInfo } from '../../../shared/agent-adapter'
import type { CapabilityGates } from '../../../shared/capability-gates'

/**
 * Small readers of a row's capability gates (T545 D2, ADR-0028 §8), shared by the session menu, the
 * sidebar, the preview and the tab. Each asks a gate, never which client the row runs.
 */

/**
 * Whether Harnu reads this client's transcript as the record (`transcriptTruth`): the gate behind
 * the transcript copies, the context digest, open-to-the-side (it resumes from the transcript) and
 * the preview's transcript lines.
 */
export function transcriptReadable(gates: CapabilityGates): boolean {
  return gates.taskStateAfterRestart.on
}

/** The command that resumes `nativeId` in the operator's own terminal, or null when the client has none. */
export function resumeCommandFor(info: ClientInfo | undefined, nativeId: string): string | null {
  const template = info?.resumeCommand
  return template ? template.split('{id}').join(nativeId) : null
}

/** A row's subagent children, or none when the client has no subagents. */
/** Whether the preview shows its cost and context line: telemetry arrived and the client reports usage. */
export function previewShowsUsage(tele: unknown, gates: CapabilityGates): boolean {
  return Boolean(tele) && gates.usagePanels.on
}

export function agentsShown<T>(agents: T[], gates: CapabilityGates): T[] {
  return gates.subagentChildren.on ? agents : []
}

/**
 * The preview's limits line: what a session of this client gives up inside Harnu, one short phrase
 * each. Empty for a client that gives up none of them.
 */
export function sessionLimits(gates: CapabilityGates, t: (key: string) => string): string[] {
  const out: string[] = []
  if (!gates.approvalInbox.on) out.push(t('sessionLimits.approvalsInClient'))
  if (!gates.environmentDoc.on) out.push(t('sessionLimits.noEnvironmentDoc'))
  if (!gates.mcpVerbs.on) out.push(t('sessionLimits.noMcpVerbs'))
  return out
}

/**
 * Whether a session-menu toggle applies to a row. Promote to orchestrator needs a client that gates
 * every tool call; Remote control is a Claude launch flag, so a row that launches through another
 * client's adapter has none.
 */
export function sessionToggleVisible(
  toggle: 'orchestrator' | 'remoteControl',
  gates: CapabilityGates,
  launchesThroughAdapter: boolean
): boolean {
  return toggle === 'orchestrator' ? gates.orchestratorGuard.on : !launchesThroughAdapter
}
