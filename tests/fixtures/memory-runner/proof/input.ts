/**
 * The input of the closed call's proof (memory U3 AC-38): the planted fixture's first session,
 * padded with invented transcript turns until the staged input reaches its cap. All of it is made
 * up: a small notes app, no real project.
 *
 * The padding is ordinary work chatter that decides nothing. The planted turns sit in the middle of
 * the transcript, so the cap drops the oldest padding and keeps them. Deterministic: no clock, no
 * randomness.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { buildTickInput, type StagedInput } from '../../../../src/main/memory-runner/core'
import type { TranscriptEntry } from '../../../../src/main/transcript-truth'

const PLANTED = path.join(__dirname, '../planted')
const planted = (file: string): string => readFileSync(path.join(PLANTED, file), 'utf8')

const AREAS = [
  'the list view',
  'the tag chips',
  'the empty state',
  'keyboard focus in the editor',
  'the export button',
  'the delete dialog',
  'the sort menu',
  'the title field',
  'the loading spinner',
  'the narrow layout'
]

const FILES = [
  'src/ui/NoteList.vue',
  'src/ui/TagChips.vue',
  'src/ui/EmptyState.vue',
  'src/ui/Editor.vue',
  'src/ui/ExportButton.vue',
  'src/ui/DeleteDialog.vue',
  'src/ui/SortMenu.vue',
  'src/ui/TitleField.vue',
  'src/ui/Spinner.vue',
  'src/ui/layout.css'
]

const CHECKS = [
  'renders with no notes',
  'keeps the selection after a refresh',
  'moves focus to the next row',
  'escapes the title',
  'closes on the escape key',
  'shows the count in the header',
  'wraps a long word',
  'announces the change to a screen reader'
]

const pick = <T>(list: readonly T[], n: number): T => list[n % list.length]

const toolOutput = (n: number): string =>
  [
    ` ${pick(FILES, n)}`,
    ...Array.from(
      { length: 14 },
      (_, i) =>
        `  ✓ ${pick(FILES, n + i)} > ${pick(CHECKS, n * 3 + i)} (${((n + i * 7) % 37) + 2} ms)`
    ),
    `  Test Files  1 passed (1)`,
    `  Tests  14 passed (14)`,
    `  Duration  ${((n % 9) + 3) / 10}s`
  ].join('\n')

/** One round of work: the operator asks, the assistant looks, runs a check and reports. */
function round(n: number): TranscriptEntry[] {
  const area = pick(AREAS, n)
  const file = pick(FILES, n)
  const id = (k: number): string =>
    `99999999-0000-4000-8000-${String(n * 10 + k).padStart(12, '0')}`
  const entry = (k: number, type: 'user' | 'assistant', content: unknown): TranscriptEntry =>
    ({ type, uuid: id(k), message: { role: type, content } }) as unknown as TranscriptEntry
  const text = (value: string): unknown => [{ type: 'text', text: value }]
  return [
    entry(1, 'user', `Next, take another look at ${area} and tidy what you see there.`),
    entry(2, 'assistant', text(`I am reading ${file} and the check that covers ${area}.`)),
    entry(3, 'user', [{ type: 'tool_result', tool_use_id: `toolu_${n}`, content: toolOutput(n) }]),
    entry(
      4,
      'assistant',
      text(
        `The checks for ${area} pass. I renamed two local variables in ${file} and removed an unused class, so nothing changes on screen.`
      )
    )
  ]
}

const rounds = (from: number, count: number): TranscriptEntry[] =>
  Array.from({ length: count }, (_, i) => round(from + i)).flat()

export function proofInput(): StagedInput {
  const session = planted('transcripts/2026-11-02-11111111.jsonl')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as TranscriptEntry)
  return buildTickInput({
    repo: 'example-web',
    sessionId: '11111111-0000-4000-8000-000000000001',
    digestPage: 'sessions/2026-11-02-11111111',
    date: '2026-11-02',
    digestText: planted('digests/2026-11-02-11111111.md'),
    transcript: [...rounds(0, 55), ...session, ...rounds(100, 34)],
    signals: {
      stopFailure: false,
      noCommits: false,
      unmetCriteria: false,
      repeatDispatch: false
    },
    candidates: []
  })
}
