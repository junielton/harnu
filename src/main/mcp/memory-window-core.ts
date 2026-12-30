/**
 * Memory safe store S-6: the window a `memory_read` of a named page answers with. Pure.
 *
 * A window holds whole lines, each with its newline, so the windows of a walk join back into the
 * page. Cursors are line numbers: an append adds lines at the end, a `decisions` supersede mark
 * edits a line in place, and the line a typed page's mark adds is counted with the line above it, so
 * no line moves. A line longer than the window comes alone, in parts, and `column` says where in
 * that line a part starts.
 */

export const WINDOW_DEFAULT_CHARS = 12_000
export const WINDOW_MIN_CHARS = 500
export const WINDOW_MAX_CHARS = 64_000

/** The window arguments of `memory_read`; `column` belongs to the cursor it comes with. */
export interface WindowRequest {
  maxChars?: number
  fromLine?: number
  beforeLine?: number
  column?: number
}

/** What a named page read answers besides its page id. */
export interface PageWindow {
  content: string
  startLine: number
  endLine: number
  totalLines: number
  /** The `from_line` of the next window, null at the end of the page. */
  nextLine: number | null
  /** The `before_line` of the previous window, null at the top of the page. */
  previousLine: number | null
  /** True when the content is not the whole page. */
  truncated: boolean
  /** A part of a line only: where it starts, 1-based. */
  column?: number
  /** A part of a line only, with more of it to come: where the next part starts. */
  nextColumn?: number
  /** A card in part only: what to do before replacing its body. */
  note?: string
}

const CARD_NOTE =
  'Part of the card only. Before update_card replaceBody, read it whole: max_chars 64000, or from_line 1 and every nextLine.'

/** The window arguments as the tool takes them, or why they cannot apply to this read. */
export function parseWindowArgs(
  args: Record<string, unknown>,
  namedPage: boolean
): { ok: true; value: WindowRequest } | { ok: false; detail: string } {
  const num = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isInteger(v) ? v : undefined
  const value: WindowRequest = {
    maxChars: num(args.max_chars),
    fromLine: num(args.from_line),
    beforeLine: num(args.before_line),
    column: num(args.column)
  }
  const given = Object.values(value).some((v) => v !== undefined)
  if (given && !namedPage) {
    return {
      ok: false,
      detail: 'max_chars, from_line, before_line and column are only accepted with a named page'
    }
  }
  if (value.fromLine !== undefined && value.beforeLine !== undefined) {
    return { ok: false, detail: 'give from_line or before_line, not both' }
  }
  if (value.column !== undefined && (value.fromLine ?? value.beforeLine) === undefined) {
    return { ok: false, detail: 'column is only accepted with from_line or before_line' }
  }
  return { ok: true, value }
}

/** Whole lines `first` to `end` (0-based, `end` excluded), or one part of the line `line`. */
type Span = { first: number; end: number } | { line: number; from: number; to: number }

const isHighSurrogate = (s: string, i: number): boolean => (s.charCodeAt(i) & 0xfc00) === 0xd800

/** At most `max` characters of a line from `from`, never cutting a surrogate pair. */
function partFrom(line: string, index: number, from: number, max: number): Span {
  let to = Math.min(line.length, from + max)
  if (to < line.length && isHighSurrogate(line, to - 1)) to--
  return { line: index, from, to }
}

/** At most `max` characters of a line up to `to`, never cutting a surrogate pair. */
function partBefore(line: string, index: number, to: number, max: number): Span {
  let from = Math.max(0, to - max)
  if (from > 0 && isHighSurrogate(line, from - 1)) from++
  return { line: index, from, to }
}

/** The window that opens at line `at` (0-based) and character `offset` of it. */
function forward(lines: string[], at: number, offset: number, max: number): Span {
  if (at < lines.length && offset >= lines[at]!.length) return forward(lines, at + 1, 0, max)
  const line = lines[at]
  if (line !== undefined && (offset > 0 || line.length > max)) {
    return partFrom(line, at, offset, max)
  }
  let end = Math.min(at, lines.length)
  for (let size = 0; end < lines.length && size + lines[end]!.length <= max; end++) {
    size += lines[end]!.length
  }
  return { first: Math.min(at, lines.length), end }
}

/** The window that closes before character `offset` of line `at` (0-based). */
function backward(lines: string[], at: number, offset: number, max: number): Span {
  const cut = lines[at]
  if (cut !== undefined && offset > 0) {
    // A cursor at the end of its line takes the line whole.
    if (offset >= cut.length) return backward(lines, at + 1, 0, max)
    return partBefore(cut, at, offset, max)
  }
  const end = Math.min(at, lines.length)
  const last = lines[end - 1]
  if (last !== undefined && last.length > max) return partBefore(last, end - 1, last.length, max)
  let first = end
  for (let size = 0; first > 0 && size + lines[first - 1]!.length <= max; first--) {
    size += lines[first - 1]!.length
  }
  return { first, end }
}

/**
 * The newest window of `decisions`, moved to where a whole entry starts. An entry is the text up to
 * its `> provenance:` line. With no whole entry in reach, the last lines stay as they are.
 */
function newestEntries(lines: string[], max: number): Span {
  const span = backward(lines, lines.length, 0, max)
  if (!('first' in span)) return span
  const ends = (i: number): boolean => lines[i]!.trim().startsWith('> provenance:')
  for (let first = span.first; first < span.end; first++) {
    if (first > 0 && !ends(first - 1)) continue
    return lines.slice(first).some((_, i) => ends(first + i)) ? { first, end: span.end } : span
  }
  return span
}

/** The lines of a page, each with its newline, as the cursors count them. */
function cursorLines(page: string, content: string): string[] {
  const lines = content.match(/[^\n]*\n|[^\n]+$/g) ?? []
  if (!page.startsWith('pages/') || !/^\uFEFF?---\s*$/.test(lines[0] ?? '')) return lines
  // A supersede adds `superseded_by:` to the front matter: it shares the number of the line above.
  for (let i = 1; i < lines.length && !/^---\s*$/.test(lines[i]!); i++) {
    if (lines[i]!.startsWith('superseded_by:')) {
      lines.splice(i - 1, 2, lines[i - 1]! + lines[i]!)
      break
    }
  }
  return lines
}

/**
 * The window line (the number `from_line` and `before_line` take) that holds line `fileLine` of the
 * page's file, as `memory_query` and a file tool count it.
 */
export function windowLineOf(page: string, content: string, fileLine: number): number {
  const lines = cursorLines(page, content)
  let inFile = 0
  for (let i = 0; i < lines.length; i++) {
    inFile += lines[i]!.match(/[^\n]*\n|[^\n]+$/g)!.length
    if (inFile >= fileLine) return i + 1
  }
  return lines.length
}

/** The window of `content` that `request` asks for. */
export function windowPage(page: string, content: string, request: WindowRequest): PageWindow {
  const lines = cursorLines(page, content)
  const max = Math.min(
    WINDOW_MAX_CHARS,
    Math.max(WINDOW_MIN_CHARS, request.maxChars ?? WINDOW_DEFAULT_CHARS)
  )
  const offset = Math.max(0, (request.column ?? 1) - 1)
  let span: Span
  if (request.beforeLine !== undefined) {
    span = backward(lines, Math.max(0, request.beforeLine - 1), offset, max)
  } else if (request.fromLine === undefined && page === 'decisions') {
    span = newestEntries(lines, max)
  } else {
    span = forward(lines, Math.max(0, (request.fromLine ?? 1) - 1), offset, max)
  }

  const answer = describe(lines, span, content.length)
  if (page.startsWith('roadmap/') && answer.truncated) answer.note = CARD_NOTE
  return answer
}

/** What a span of a page of `length` characters answers. */
function describe(lines: string[], span: Span, length: number): PageWindow {
  const total = lines.length
  if ('line' in span) {
    const line = lines[span.line]!
    const more = span.to < line.length
    const number = span.line + 1
    const text = line.slice(span.from, span.to)
    return {
      content: text,
      startLine: number,
      endLine: number,
      totalLines: total,
      nextLine: more ? number : number < total ? number + 1 : null,
      previousLine: span.line > 0 || span.from > 0 ? number : null,
      truncated: text.length < length,
      column: span.from + 1,
      ...(more ? { nextColumn: span.to + 1 } : {})
    }
  }
  const text = lines.slice(span.first, span.end).join('')
  return {
    content: text,
    startLine: span.first + 1,
    endLine: span.end,
    totalLines: total,
    nextLine: span.end < total ? span.end + 1 : null,
    previousLine: span.first > 0 ? span.first + 1 : null,
    truncated: text.length < length
  }
}
