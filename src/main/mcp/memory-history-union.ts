/**
 * A page of entries put together from its versions (memory safe store S-3). An entry is what ends
 * with a `> provenance:` stamp. Pure: bytes in, bytes out.
 */

import { rollupLinks } from '../memory-runner/core'
import { readBriefPage } from './digest-core'
import { splitFrontmatter } from './memory-core'
import { parseEntries } from './memory-entries'

/** Pages that grow by entries, as against pages rewritten whole. */
export const isEntryPage = (page: string): boolean =>
  page === 'decisions.md' || /^(sessions|learning)\/[^/]+\.md$/.test(page)

export const pageText = (bytes: Buffer): string =>
  bytes
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\0/g, '')

/**
 * A page a character for a byte, so that what is not UTF-8 goes out as it came in. Everything a
 * page is cut at is ASCII.
 */
const bytewise = (bytes: Buffer): string =>
  bytes
    .toString('latin1')
    .replace(/^\xEF\xBB\xBF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\0/g, '')

const asBytewise = (text: string): string => Buffer.from(text, 'utf8').toString('latin1')

/** Space, tab and line breaks only: `trim()` would take bytes of a letter too. */
const SPACE = new Set([' ', '\t', '\r', '\n'])
function cropEnd(text: string): string {
  let end = text.length
  while (end > 0 && SPACE.has(text[end - 1])) end--
  return text.slice(0, end)
}
function crop(text: string): string {
  let start = 0
  while (start < text.length && SPACE.has(text[start])) start++
  return cropEnd(text.slice(start))
}

/** A letter or a digit; a byte or a character beyond ASCII is part of a word too. */
const WORD = /[A-Za-z0-9\u0080-\uFFFF]/

/**
 * A text by its words. What an editor changes when it only reformats is folded away: white space,
 * line breaks, list marks, emphasis marks, and the lines that only draw a rule or a table.
 */
export const words = (text: string): string =>
  text
    .split('\n')
    .map((line) => (/^[|:*_ \t\r-]+$/.test(line) ? '' : line.replace(/^[ \t]*[-*+][ \t]+/, '')))
    .join(' ')
    // Only at the edge of a word: `snake_case` and `2*3` are words of their own.
    .replace(/[*_]+/g, (run, at: number, all: string) =>
      WORD.test(all[at - 1] ?? '') && WORD.test(all[at + run.length] ?? '') ? run : ''
    )
    .split(/[ \t\r\n]+/)
    .filter(Boolean)
    .join(' ')

/** The lines of a block, each by its words. */
export const foldedLines = (block: string): string[] => block.split('\n').map(words)

/**
 * The lines written in `before` (those Harnu writes aside), and how many of them `after` no longer
 * has. This runs at every snapshot and folding costs time: an append leaves every line as it was,
 * and nothing is then cut or folded. A line that is not there as it was is looked for by its words,
 * in the entries that changed: a page that was only reformatted has lost nothing.
 */
export function linesLost(
  before: string,
  after: string,
  seed: string,
  fold: (block: string) => string[] = foldedLines
): { written: number; lost: number } {
  const scaffold = new Set(seed.split('\n'))
  const kept = new Set(after.split('\n'))
  const written = before
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('>') && !scaffold.has(line))
  const missing = written.filter((line) => !kept.has(line))
  if (missing.length === 0) return { written: written.length, lost: 0 }

  const blocksOf = (text: string): string[] => {
    const { head, entries, tail } = partsOf(text, seed)
    return [head, ...entries, tail].filter(Boolean)
  }
  const had = new Set(blocksOf(before))
  const changed = new Set(
    blocksOf(after)
      .filter((block) => !had.has(block))
      .flatMap(fold)
  )
  const lost = fold(missing.join('\n')).filter((line) => line !== '' && !changed.has(line))
  return { written: written.length, lost: lost.length }
}

/** What tells whether a paragraph is in `text`, by its words. */
function reader(text: string): (paragraph: string) => boolean {
  const lines = new Set(text.split('\n').map(words))
  const all = ` ${words(text)} `
  // Its lines, each somewhere in the text, or all of it in one piece however its lines break.
  return (paragraph) =>
    paragraph
      .split('\n')
      .map(words)
      .every((line) => line === '' || lines.has(line)) || all.includes(` ${words(paragraph)} `)
}

interface Parts {
  /** What a page has above its first entry. */
  head: string
  entries: string[]
  /** What follows the last stamp. */
  tail: string
}

/** Cut line by line: a pattern over a whole page takes time by its square. */
export function partsOf(text: string, seed = ''): Parts {
  const top = cropEnd(seed)
  let head: string
  let lines: string[]
  if (top && text.startsWith(top)) {
    head = top
    lines = text.slice(top.length).split('\n')
  } else {
    const { frontmatter, body } = splitFrontmatter(text)
    lines = body.split('\n')
    let i = 0
    // A title and its notes, as `parseEntries` tells them from a first entry.
    while (
      i < lines.length &&
      (crop(lines[i]) === '' || /^(#[ \t]|>(?! (entry|provenance):))/.test(lines[i]))
    ) {
      i++
    }
    head = cropEnd(`${frontmatter}${lines.slice(0, i).join('\n')}`)
    lines = lines.slice(i)
  }
  const entries: string[] = []
  let open: string[] = []
  for (const line of lines) {
    open.push(line)
    if (!line.startsWith('> provenance:')) continue
    entries.push(crop(open.join('\n')))
    open = []
  }
  return { head, entries, tail: crop(open.join('\n')) }
}

const paragraphs = (text: string): string[] =>
  text
    .split(/\n[ \t]*\n/)
    .map(crop)
    .filter(Boolean)

const metaOf = (entry: string): ReturnType<typeof parseEntries>[number]['meta'] | undefined =>
  parseEntries(Buffer.from(entry, 'latin1').toString('utf8'))[0]?.meta

/**
 * A page without the mark Harnu itself takes off a header line: `local only`, when a person asks
 * for the session (the import). Reads a page as text or as {@link bytewise}.
 */
const unmarked = (text: string): string =>
  text.replace(/^(_Session `[0-9a-f]+`.*?) \u00c2?\u00b7 local only(?= \u00c2?\u00b7 )/gm, '$1')

const DIGEST_HEADER = /^_Session `([0-9a-f]+)`.* · auto-digest · evidence: /m

/**
 * The brief entry of `before` that Harnu wrote again in `after` (`replaceBriefEntry`, which only
 * takes one it finds as it wrote it): the session's summary is there, with other words.
 */
function writtenAgain(before: string, after: string): string | null {
  const brief = readBriefPage(before)
  if (brief.full || brief.before === null) return null
  const old = partsOf(before).entries.at(-1) ?? ''
  // The newest entry is again one Harnu wrote, for the same session: an edit breaks its stamp.
  const newest = partsOf(after).entries.at(-1) ?? ''
  const same = DIGEST_HEADER.exec(newest)?.[1] === DIGEST_HEADER.exec(old)?.[1]
  return same && readBriefPage(after).before !== null ? old : null
}

/** A line of a week's block that is neither Harnu's heading, a row nor the stamp. */
const isTyped = (line: string): boolean =>
  !/^(>|# Rollup )/.test(line) && rollupLinks(line).length === 0

/**
 * Whether an entry of `before` is gone from `after`, the two versions of `page` with `\n` breaks.
 * Harnu's own rewrites are no loss: a mark taken off, a brief entry written again, a week's page
 * that gained lines. A page that was only reformatted has lost nothing either.
 */
export function goneFrom(page: string, before: string, after: string): (entry: string) => boolean {
  const now = unmarked(after)
  const again = writtenAgain(before, after)
  const listed = new Set(page.startsWith('sessions/rollup-') ? rollupLinks(after) : [])
  let folded: string | undefined
  return (entry) => {
    const rows = page.startsWith('sessions/rollup-') ? rollupLinks(entry) : []
    if (rows.length > 0) {
      // Its rows by their links, and what a person typed beside them by its words.
      const has = (folded ??= words(now))
      return (
        !rows.every((row) => listed.has(row)) ||
        entry.split('\n').some((line) => isTyped(line) && !has.includes(words(line)))
      )
    }
    if (entry === again) return false
    const own = unmarked(entry)
    return !now.includes(own) && !(folded ??= words(now)).includes(words(own))
  }
}

/** An entry is its id, and without one its words, whatever Harnu's marks on it say. */
const keyOf = (entry: string): string => metaOf(entry)?.id ?? words(unmarked(entry))

/** `entry` with the mark that it was replaced by `by`, on its own `> entry:` line. */
const marked = (entry: string, id: string, by: string): string =>
  metaOf(entry)?.supersededBy
    ? entry
    : entry
        .split('\n')
        .map((line) =>
          line.startsWith(`> entry: ${id}`)
            ? `${cropEnd(line)}${asBytewise(` · superseded_by=${by}`)}`
            : line
        )
        .join('\n')

/**
 * Every entry of the versions added, each once, where it was first seen, with the newest words it
 * had. A mark that one was replaced stays. Text with no stamp is not gathered from every version:
 * it is what the first one added has, and what the newest has beside that.
 */
export class PageEntries {
  private readonly entries = new Map<string, string>()
  private readonly marks = new Map<string, string>()
  private readonly seed: string
  /** The first version added: the last one that was whole. */
  private whole: string | null = null
  private newest: Buffer = Buffer.alloc(0)

  constructor(seed = '') {
    this.seed = asBytewise(seed)
  }

  /** A version of the page, oldest first. */
  add(bytes: Buffer): void {
    this.newest = bytes
    const text = bytewise(bytes)
    this.whole ??= text
    for (const entry of partsOf(text, this.seed).entries) {
      const by = metaOf(entry)?.supersededBy
      if (by) this.marks.set(keyOf(entry), by)
      this.entries.set(keyOf(entry), entry)
    }
  }

  /** The head, and the text under the entries, of a page that ends as `last`. */
  private rest(last: string): { head: string; loose: string[] } {
    const first = partsOf(this.whole ?? '', this.seed)
    const now = partsOf(last, this.seed)
    const had = reader(this.whole ?? '')
    const has = reader(last)
    const taken = new Set([...this.entries.values()].flatMap(paragraphs).map(words))
    const loose = (text: string): string[] => paragraphs(text).filter((p) => !taken.has(words(p)))
    /** The newest text where it has all the old one had; else the old, and what is new beside it. */
    const merge = (old: string, newest: string): string[] => {
      const mine = loose(newest)
      return loose(old).every(has) ? mine : [...loose(old), ...mine.filter((p) => !had(p))]
    }
    // A head that is only the seed gives way to the person's own.
    const bare = first.head === cropEnd(this.seed) && now.head !== ''
    return {
      head: bare ? now.head : merge(first.head, now.head).join('\n\n') || first.head,
      loose: merge(first.tail, now.tail)
    }
  }

  /** Whether `text` has every entry and mark that was added, and the loose text of `rest`. */
  private lacksNothing(text: string, rest: { head: string; loose: string[] }): boolean {
    const own = new Map(partsOf(text, this.seed).entries.map((e) => [keyOf(e), e]))
    return (
      [...this.entries.keys()].every((key) => own.has(key)) &&
      [...this.marks.keys()].every((key) => metaOf(own.get(key)!)?.supersededBy) &&
      [rest.head, ...rest.loose].every(reader(text))
    )
  }

  /**
   * What the page is to be, `now` being what it is, and how many entries that brings back. Null
   * when it lacks nothing.
   */
  join(now: Buffer | null): { bytes: Buffer; broughtBack: number } | null {
    const current = now && bytewise(now)
    const had = new Set(current ? partsOf(current, this.seed).entries.map(keyOf) : [])
    const newest = this.newest
    if (now) this.add(now)
    const broughtBack = [...this.entries.keys()].filter((key) => !had.has(key)).length
    const last = current ?? bytewise(newest)
    const rest = this.rest(last)
    if (current !== null && broughtBack === 0 && this.lacksNothing(current, rest)) return null
    // A version that has all of it is given back byte for byte.
    if (!now && this.lacksNothing(last, rest)) return { bytes: newest, broughtBack }
    const blocks = [...this.entries].map(([key, entry]) => {
      const by = this.marks.get(key)
      return by ? marked(entry, key, by) : entry
    })
    const text = [rest.head, ...blocks, ...rest.loose].filter(Boolean).join('\n\n')
    return { bytes: Buffer.from(`${text}\n`, 'latin1'), broughtBack }
  }
}
