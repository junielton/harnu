/**
 * A small Claude Code transcript for the memory redaction tests (S-1b): three operator turns, one
 * `git commit` call, one `AskUserQuestion` round, an away recap, a last prompt and a last
 * assistant message. Each text field can be overridden, so a test puts a secret in exactly one of
 * them.
 */

export interface SecretTranscriptFields {
  title?: string
  question?: string
  answer?: string
  lastText?: string
  awaySummary?: string
  lastPrompt?: string
  /**
   * The last assistant message written as several text blocks of the same message, one JSONL line
   * each (delta 1, D-3). Replaces `lastText` when set.
   */
  lastTexts?: string[]
}

/** The transcript's epoch: every line is minutes after it. */
export const SECRET_T0 = Date.parse('2026-12-01T10:00:00.000Z')

/** When the session's one `git commit` ran (unix ms): a commit at this time is attributed to it. */
export const SECRET_COMMIT_MS = SECRET_T0 + 25 * 60_000

const iso = (min: number): string => new Date(SECRET_T0 + min * 60_000).toISOString()

/** The JSONL lines of the transcript. */
export function secretTranscriptLines(fields: SecretTranscriptFields = {}): string[] {
  const f = {
    title: 'Fix the login flow',
    question: 'Which database should the tests use?',
    answer: 'The local one',
    lastText: 'Done: the login flow is fixed and tested. Should I open the pull request now?',
    awaySummary: 'Goal: fix the login flow. Next: open the pull request.',
    lastPrompt: 'Run the tests again please',
    ...fields
  }
  const user = (min: number, content: unknown, extra: Record<string, unknown> = {}): object => ({
    type: 'user',
    timestamp: iso(min),
    ...extra,
    message: { role: 'user', content }
  })
  const assistant = (min: number, id: string, content: unknown[]): object => ({
    type: 'assistant',
    timestamp: iso(min),
    message: { id, role: 'assistant', content }
  })
  const lines: object[] = [
    { type: 'custom-title', customTitle: f.title },
    user(0, 'turn one: look at the login flow'),
    assistant(1, 'm1', [{ type: 'text', text: 'Looking.' }]),
    user(10, 'turn two: fix it'),
    assistant(11, 'm2', [
      {
        type: 'tool_use',
        id: 'ask1',
        name: 'AskUserQuestion',
        input: { questions: [{ question: f.question }] }
      }
    ]),
    user(12, [{ type: 'tool_result', tool_use_id: 'ask1', content: 'answered' }], {
      toolUseResult: { answers: { [f.question]: f.answer } }
    }),
    user(20, 'turn three: commit it'),
    assistant(25, 'm3', [
      { type: 'tool_use', id: 'git1', name: 'Bash', input: { command: 'git commit -m "fix"' } }
    ]),
    user(25.1, [{ type: 'tool_result', tool_use_id: 'git1', content: '[main abc1234] fix' }]),
    { type: 'system', subtype: 'away_summary', timestamp: iso(29), content: f.awaySummary },
    { type: 'last-prompt', lastPrompt: f.lastPrompt },
    ...(fields.lastTexts ?? [f.lastText]).map((text, i) =>
      assistant(30 + i * 0.1, 'm4', [{ type: 'text', text }])
    )
  ]
  return lines.map((l) => JSON.stringify(l))
}
