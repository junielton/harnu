/**
 * A page of entries put together from its versions (memory safe store S-3). An entry is what ends
 * with a `> provenance:` stamp. Pure: bytes in, bytes out.
 */

import { splitFrontmatter } from './memory-core'
import { markSuperseded, parseEntries } from './memory-entries'

/** Pages that grow by entries, as against pages rewritten whole. */
export const isEntryPage = (page: string): boolean =>
  page === 'decisions.md' || /^(sessions|learning)\/[^/]+\.md$/.test(page)

export const pageText = (bytes: Buffer): string =>
  bytes
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\0/g, '')

interface Parts {
  /** What a page has above its first entry. */
  head: string
  entries: string[]
  /** What follows the last stamp. */
  tail: string
}

/** Cut line by line: a pattern over a whole page takes time by its square. */
export function partsOf(text: string, seed = ''): Parts {
  const top = seed.trimEnd()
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
      (lines[i].trim() === '' || /^(#\s|>(?! (entry|provenance):))/.test(lines[i]))
    ) {
      i++
    }
    head = `${frontmatter}${lines.slice(0, i).join('\n')}`.trimEnd()
    lines = lines.slice(i)
  }
  const entries: string[] = []
  let open: string[] = []
  for (const line of lines) {
    open.push(line)
    if (!line.startsWith('> provenance:')) continue
    entries.push(open.join('\n').trim())
    open = []
  }
  return { head, entries, tail: open.join('\n').trim() }
}

const metaOf = (entry: string): ReturnType<typeof parseEntries>[number]['meta'] | undefined =>
  parseEntries(entry)[0]?.meta

/** An entry is its id, and without one its words. */
const keyOf = (entry: string): string => metaOf(entry)?.id ?? entry

/**
 * Every entry of the versions added, each once, where it was first seen, with the newest words it
 * had. A mark that one was replaced stays.
 */
export class PageEntries {
  private readonly entries = new Map<string, string>()
  private readonly marks = new Map<string, string>()
  private readonly tails = new Set<string>()
  private head = ''
  private ownHead = ''
  private newest: Buffer = Buffer.alloc(0)

  constructor(private readonly seed = '') {}

  /** A version of the page, oldest first. */
  add(bytes: Buffer): void {
    this.newest = bytes
    const { head, entries, tail } = partsOf(pageText(bytes), this.seed)
    this.head = head
    if (head && head !== this.seed.trimEnd()) this.ownHead = head
    for (const entry of entries) {
      const by = metaOf(entry)?.supersededBy
      if (by) this.marks.set(keyOf(entry), by)
      this.entries.set(keyOf(entry), entry)
    }
    if (tail) this.tails.add(tail)
  }

  /** Whether `text` has all that was added. */
  private lacksNothing(text: string): boolean {
    const own = new Map(partsOf(text, this.seed).entries.map((e) => [keyOf(e), e]))
    return (
      [...this.entries.keys()].every((key) => own.has(key)) &&
      [...this.marks.keys()].every((key) => metaOf(own.get(key)!)?.supersededBy) &&
      [...this.tails].every((tail) => text.includes(tail))
    )
  }

  /**
   * What the page is to be, `now` being what it is, and how many entries that brings back. Null
   * when it lacks nothing.
   */
  join(now: Buffer | null): { bytes: Buffer; broughtBack: number } | null {
    const had = new Set(now ? partsOf(pageText(now), this.seed).entries.map(keyOf) : [])
    const newest = this.newest
    if (now) this.add(now)
    const broughtBack = [...this.entries.keys()].filter((key) => !had.has(key)).length
    if (now && broughtBack === 0 && this.lacksNothing(pageText(now))) return null
    // A version that has all of it is given back byte for byte.
    if (!now && this.lacksNothing(pageText(newest))) return { bytes: newest, broughtBack }
    const blocks = [...this.entries].map(([key, entry]) => {
      const by = this.marks.get(key)
      return (by && markSuperseded(entry, key, by)) || entry
    })
    const head = this.ownHead || this.head
    const whole = [head, ...blocks].join('\n')
    const loose = [...this.tails].filter(
      (tail, _, all) => !whole.includes(tail) && !all.some((o) => o !== tail && o.includes(tail))
    )
    const text = [head, ...blocks, ...loose].filter(Boolean).join('\n\n')
    return { bytes: Buffer.from(`${text}\n`), broughtBack }
  }
}
