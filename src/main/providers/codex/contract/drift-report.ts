/**
 * Codex CLI's drift report (T545 F4, spec §5.11 layer 3): the provider-neutral reporter of
 * `../../contract/drift-report-core.ts`, bound to Codex.
 */
import { createDriftReporter } from '../../contract/drift-report-core'

export const codexDrift = createDriftReporter({
  id: 'codex',
  displayName: 'Codex CLI',
  contractDir: 'src/main/providers/codex/contract/'
})
