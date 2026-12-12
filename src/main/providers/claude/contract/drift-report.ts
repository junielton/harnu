/**
 * Claude Code's drift report (T545 C7, spec §5.11 layer 3): the provider-neutral reporter of
 * `../../contract/drift-report-core.ts`, bound to Claude. See that module for the rules.
 */
import { createDriftReporter } from '../../contract/drift-report-core'

export type { DriftIssue } from '../../contract/drift-report-core'

const reporter = createDriftReporter({
  id: 'claude',
  displayName: 'Claude Code',
  contractDir: 'src/main/providers/claude/contract/'
})

export const driftIssueTitle = reporter.driftIssueTitle
/** The hidden line the workflow searches existing issues for. */
export const driftIssueMarker = reporter.driftIssueMarker
export const driftIssues = reporter.driftIssues
export const driftSummary = reporter.driftSummary
