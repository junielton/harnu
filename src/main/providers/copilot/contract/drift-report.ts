/**
 * Copilot CLI's drift report (T545 D1, spec §5.11 layer 3): the provider-neutral reporter of
 * `../../contract/drift-report-core.ts`, bound to Copilot.
 */
import { createDriftReporter } from '../../contract/drift-report-core'

export const copilotDrift = createDriftReporter({
  id: 'copilot',
  displayName: 'Copilot CLI',
  contractDir: 'src/main/providers/copilot/contract/'
})
