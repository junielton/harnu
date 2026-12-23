/**
 * The typed handoff (memory U2, spec F-4), pure. Stub: the tests come first.
 */

export interface HandoffLabels {
  title: string
  branch: string
  pullRequest: string
  filesTouched: string
  nextAction: string
  lastSession: string
  openQuestions: string
  failedApproaches: string
  recentDecisions: string
  branchesInFlight: string
  notes: string
  base: string
  commitsAhead: string
  uncommitted: string
  last: string
  lastKnown: string
  ci: string
  minAgo: string
  hoursAgo: string
  daysAgo: string
  you: string
}

export interface HandoffBranch {
  name: string
  base: string
  ahead: number
  uncommitted: number
  lastCommit?: { shortHash: string; subject: string; at: string }
}

export interface HandoffPr {
  number: number
  title: string
  state: 'open' | 'merged' | 'closed'
  ci: 'green' | 'red' | 'running' | 'unknown'
  observedAt: string
}

export type NextSource = 'mission' | 'card' | 'pr' | 'uncommitted' | 'session'

export interface LastSession {
  conclusion: string
  questions: string[]
  page: string
}

export interface HandoffInput {
  now: string
  sessionId: string
  locale: string
  labels: HandoffLabels
  branch?: HandoffBranch
  pr?: HandoffPr
  files: Array<{ path: string; added: number; deleted: number }>
  next: { text: string; source: NextSource } | null
  lastSession?: LastSession
  questions: Array<{ id: string; text: string; origin: string }>
  failed: Array<{ text: string; ref: string }>
  decisions: Array<{ id: string; text: string }>
  inFlight: Array<{ branch: string; card: string; title: string; pr?: number }>
  notes: string
}

export interface NextSources {
  mission?: { id: string; step: string; title: string; ask?: string }
  card?: { slug: string; line: string }
  pr?: HandoffPr
  uncommitted: number
  lastSession?: LastSession
}

export const HANDOFF_MAX_CHARS = 7_000
export const NOTES_BEGIN = '<!-- harnu:notes:begin -->'
export const NOTES_END = '<!-- harnu:notes:end -->'

export function handoffLabelsFor(locale: string): { locale: string; labels: HandoffLabels } {
  return { locale, labels: {} as HandoffLabels }
}

export function deriveHandoff(_input: HandoffInput): string {
  return ''
}

export function pickNext(_sources: NextSources, _labels: HandoffLabels): HandoffInput['next'] {
  return null
}

export function lastSessionFromDigest(_content: string, _page: string): LastSession | undefined {
  return undefined
}

export function branchWords(_name: string): string[] {
  return []
}

export function rankDecisions(
  _decisions: string,
  _query: { paths: string[]; topics: string[] }
): HandoffInput['decisions'] {
  return []
}
