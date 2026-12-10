/**
 * Cloud-stub classification, shared by `App.vue` (which panel to render) and
 * `TerminalPane.vue` (whether to refuse a doomed `claude --resume`).
 *
 * See `design.md` §6 → "Cloud session panel" and
 * `docs/specs/BUG-198-cloud-panel-false-positive.md`.
 */
import type { CapabilityGates } from '../../../shared/capability-gates'

/** The slice of a `Session` the classification reads. */
export interface CloudStubInput {
  resumable: boolean
  isShellTerminal?: boolean
  resumeAnyway?: boolean
}

/**
 * Whether the selected session should render `CloudSessionPanel` instead of the
 * terminal. Only a row with no live terminal in this app run qualifies: while
 * the process that will write the turns is alive, disk's turn count says
 * nothing (G1). "Resume anyway" lifts the classification for good (G4).
 */
export function isCloudStub(
  session: CloudStubInput | null | undefined,
  hasLiveTerminal: boolean
): boolean {
  if (!session || session.resumable !== false) return false
  return !session.isShellTerminal && !session.resumeAnyway && !hasLiveTerminal
}

/**
 * Whether `TerminalPane` must refuse to spawn `claude --resume` for this row
 * (a doomed process: "No conversation found …"). Lifted by "Resume anyway".
 */
export function isSpawnRefused(session: CloudStubInput | null | undefined): boolean {
  return session?.resumable === false && !session.resumeAnyway
}

/**
 * T545 D2: how the nothing-to-resume panel looks for a row's client. "Lives in the cloud" is a Claude
 * fact; another client's session with nothing to resume (a Copilot session never prompted) shows the
 * "unknown" ring and a neutral title instead. No gates (the default client before load): the cloud.
 */
export function cloudPanelLook(gates?: CapabilityGates): {
  icon: 'cloud' | 'dashed'
  fallbackTitleKey: 'cloudSession.title' | 'cloudSession.titleNothingYet'
} {
  return gates && !gates.taskStateAfterRestart.on
    ? { icon: 'dashed', fallbackTitleKey: 'cloudSession.titleNothingYet' }
    : { icon: 'cloud', fallbackTitleKey: 'cloudSession.title' }
}
