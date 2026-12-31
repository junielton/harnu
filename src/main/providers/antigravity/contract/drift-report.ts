/**
 * Antigravity CLI's drift report (T545 E2, spec §5.11 layer 3): the provider-neutral reporter of
 * `../../contract/drift-report-core.ts`, bound to Antigravity.
 */
import { createDriftReporter } from '../../contract/drift-report-core'

export const antigravityDrift = createDriftReporter({
  id: 'antigravity',
  displayName: 'Antigravity CLI',
  contractDir: 'src/main/providers/antigravity/contract/'
})
