/**
 * T545 D7 (re-review of #563): what Copilot CLI's own screen says about its composer.
 *
 * Copilot (1.0.124, on the alternate screen) draws its prompt at the bottom: a full-width rule, the
 * composer rows (`❯ ` then the text, wrapped rows indented by two spaces), another rule, and a
 * footer line. The footer of an idle, empty composer carries Copilot's own hint `? help`; with text
 * in the composer it shows `@ files/sessions`, while a turn runs `Working`. A picker (`/model`) or a
 * permission dialog draws its own box, rules one column in, and moves the cursor out of the composer.
 *
 * So a notice is pasted only into `empty`, and submitted only while the composer holds exactly the
 * notice (`composerHolds`). Anything this does not recognize is `unknown`, which pastes nothing: a
 * Copilot that draws its prompt differently holds messages until they expire, never types into the
 * wrong place. The behaviour pin `composer-screen-shape` records the shape.
 */
import type { ComposerState, ScreenSnapshot } from '../../../shared/agent-adapter'

/** A full-width rule drawn from column 0 (a picker's rule starts one column in). */
const RULE = /^─{20,}$/
/** The first composer row: the prompt glyph at column 0. */
const FIRST = /^❯(?: (.*))?$/
/** A wrapped composer row: two spaces of indent. */
const WRAPPED = /^ {2}(.*)$/
/** Copilot's hint on the footer of an idle, empty composer. */
const EMPTY_HINT = '? help'
/** The composer never takes more rows than this before Copilot scrolls it. */
const MAX_COMPOSER_ROWS = 12

const UNKNOWN: ComposerState = { kind: 'unknown' }

export function readCopilotComposer(screen: ScreenSnapshot): ComposerState {
  if (!screen.altScreen) return UNKNOWN
  const rows = screen.rows.map((r) => r.replace(/\s+$/, ''))
  let footer = rows.length - 1
  while (footer >= 0 && rows[footer] === '') footer--
  const lower = footer - 1
  if (lower < 2 || !RULE.test(rows[lower]!)) return UNKNOWN
  let upper = lower - 1
  while (upper >= 0 && lower - upper <= MAX_COMPOSER_ROWS && !RULE.test(rows[upper]!)) upper--
  if (upper < 0 || !RULE.test(rows[upper]!) || upper === lower - 1) return UNKNOWN
  const first = FIRST.exec(rows[upper + 1]!)
  if (!first) return UNKNOWN
  const parts = [first[1] ?? '']
  for (let r = upper + 2; r < lower; r++) {
    const wrapped = WRAPPED.exec(rows[r]!)
    if (!wrapped) return UNKNOWN
    parts.push(wrapped[1]!)
  }
  if (screen.cursor.row <= upper || screen.cursor.row >= lower) return UNKNOWN
  const text = parts.join('\n').trim()
  if (text !== '') return { kind: 'text', text }
  return rows[footer]!.includes(EMPTY_HINT) ? { kind: 'empty' } : UNKNOWN
}

/** Whether the composer's text is exactly `line`, wherever Copilot wrapped it. */
export function composerHolds(text: string, line: string): boolean {
  const squash = (s: string): string => s.replace(/\s+/g, '')
  return text !== '' && squash(text) === squash(line)
}
