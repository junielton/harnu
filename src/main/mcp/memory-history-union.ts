/**
 * A page of entries put together from its versions (memory safe store S-3). An entry is what ends
 * with a `> provenance:` stamp. Pure: bytes in, bytes out.
 */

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

const linesOf = (texts: string[]): Set<string> => new Set(texts.flatMap((text) => text.split('\n')))

const metaOf = (entry: string): ReturnType<typeof parseEntries>[number]['meta'] | undefined =>
  parseEntries(Buffer.from(entry, 'latin1').toString('utf8'))[0]?.meta

/** An entry is its id, and without one its words. */
const keyOf = (entry: string): string => metaOf(entry)?.id ?? entry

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
    const had = linesOf([this.whole ?? ''])
    const taken = new Set([...this.entries.values()].flatMap(paragraphs))
    const beside = (text: string): string[] =>
      paragraphs(text).filter((p) => !taken.has(p) && !p.split('\n').every((line) => had.has(line)))
    // A head that is only the seed gives way to the person's own.
    const bare = first.head === cropEnd(this.seed) && now.head !== ''
    return {
      head: bare ? now.head : [first.head, ...beside(now.head)].filter(Boolean).join('\n\n'),
      loose: [...paragraphs(first.tail).filter((p) => !taken.has(p)), ...beside(now.tail)]
    }
  }

  /** Whether `text` has every entry and mark that was added, and the loose text of `rest`. */
  private lacksNothing(text: string, rest: { head: string; loose: string[] }): boolean {
    const own = new Map(partsOf(text, this.seed).entries.map((e) => [keyOf(e), e]))
    const lines = linesOf([text])
    return (
      [...this.entries.keys()].every((key) => own.has(key)) &&
      [...this.marks.keys()].every((key) => metaOf(own.get(key)!)?.supersededBy) &&
      [rest.head, ...rest.loose].every((p) => p.split('\n').every((line) => lines.has(line)))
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
