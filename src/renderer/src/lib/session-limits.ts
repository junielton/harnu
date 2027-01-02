import type { ClientInfo } from '../../../shared/agent-adapter'
import type { CapabilityGates } from '../../../shared/capability-gates'
import { DEFAULT_SESSION_PROVIDER } from '../../../shared/session-id'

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
 *
 * `provider` is the row's client; absent means the default client (a bare session id is Claude's).
 * The one exception to "ask a gate, never the client": Claude's approvals are always asked in
 * Claude's own UI (T545 stp-18), the way every Claude session has worked since native interception
 * was removed, so its preview does not list that as something it gives up. The clients matrix still
 * shows it.
 */
export function sessionLimits(
  gates: CapabilityGates,
  t: (key: string) => string,
  provider: string = DEFAULT_SESSION_PROVIDER
): string[] {
  const out: string[] = []
  if (!gates.approvalInbox.on && provider !== DEFAULT_SESSION_PROVIDER)
    out.push(t('sessionLimits.approvalsInClient'))
  if (!gates.environmentDoc.on) out.push(t('sessionLimits.noEnvironmentDoc'))
  if (!gates.mcpVerbs.on) out.push(t('sessionLimits.noMcpVerbs'))
  return out
}

/** T545 stp-10: a key of `sessionLimits`, one full sentence each. */
export type SessionWarning =
  | 'modelAnswers'
  | 'modelMayHaveAnswered'
  | 'autoModeFailed'
  | 'noReviewer'
  | 'requestsUnseen'
  | 'readOnlyCanWrite'
  | 'readOnlyMayHaveWritten'
  | 'readOnlyNotLimited'

/** The lines that warn about a session, in plain words. */
export const warningLines = (
  warnings: readonly SessionWarning[],
  t: (key: string) => string
): string[] => warnings.map((w) => t(`sessionLimits.${w}`))

/**
 * The tested maximum to name when an experimental client's installed version is outside the range
 * Harnu was tested against (T545 E6); null otherwise. Never the default client: its row and hover
 * stay as they were before the experimental clients.
 */
export function untestedMax(
  info: Pick<ClientInfo, 'experimental' | 'cliVersion' | 'manifest'> | undefined
): string | null {
  if (!info?.experimental || !info.cliVersion || !info.manifest) return null
  return info.manifest.withinTestedRange ? null : info.manifest.testedRange.max || null
}

/** The preview's line for such a session, or null. */
export function untestedVersionLine(
  info: Pick<ClientInfo, 'displayName' | 'experimental' | 'cliVersion' | 'manifest'> | undefined,
  t: (key: string, p?: Record<string, unknown>) => string
): string | null {
  const max = untestedMax(info)
  return max === null
    ? null
    : t('sessionLimits.untested', { client: info!.displayName, version: info!.cliVersion, max })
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
