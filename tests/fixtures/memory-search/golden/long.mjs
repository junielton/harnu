/**
 * Queries far longer than a person types, with repeated parts and odd signs, over invented pages
 * that hold them. `record.mjs` runs this over the search of commit cc8d1f6b1 and keeps what it
 * answers in `long.jsonl`; the test runs it over the search of today, under a heap limit:
 *
 *   node long.mjs <bundle of memory-words-core> <read|kept>
 */
import { createHash } from 'node:crypto'
import { pathToFileURL, fileURLToPath } from 'node:url'

/** Lines of `line` up to about `size` characters. */
const fill = (line, size) => line.repeat(Math.ceil(size / line.length)).slice(0, size)

/** A fixed sequence of numbers below `n`. */
const sequence = (seed) => (n) => {
  seed = (Math.imul(seed, 48271) >>> 0) % 0x7fffffff || 1
  return seed % n
}

export function longCases() {
  const next = sequence(20261230)
  const letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
  const blob = (length) => Array.from({ length }, () => letters[next(52)]).join('')
  /** Two thousand parts, no two alike. */
  const parts = Array.from(
    { length: 2000 },
    (_, i) => 'q' + [676, 26, 1].map((by) => letters[Math.floor(i / by) % 26]).join('')
  )
  const camel = parts.map((part) => part[0].toUpperCase() + part.slice(1)).join('')
  const ab = fill('ab ab ab ab\n', 13_000)
  const periodic = fill('ab ab ab ac ab ab\nab ab ac ab\n', 13_000)
  /** One line that holds `unit` `times` over, so a run of that many parts stands on it. */
  const row = (unit, times) => unit.repeat(times) + '\n'
  const pages = (...of) => of.map((content, i) => ({ page: `sessions/${i}`, content }))
  const cases = [
    [
      'Ab a thousand times',
      'Ab'.repeat(1000),
      pages(ab, row('ab ', 1500), 'ab ab ac\n', row('Ab', 40))
    ],
    [
      'Ab a thousand times, a long page',
      'Ab'.repeat(1000),
      pages(fill('ab ab ab ab\n', 100_000), row('ab ', 3000))
    ],
    ['a run that just fits', 'Ab'.repeat(12), pages(ab, 'ab '.repeat(11), 'ab '.repeat(12))],
    ['aB repeated', 'aB'.repeat(500), pages('a ba ba ba ba b\n', 'a ' + 'ba '.repeat(499) + 'b\n')],
    [
      'two parts repeated',
      'AbCd'.repeat(300),
      pages(fill('ab cd ab cd ab\n', 13_000), row('ab cd ', 700))
    ],
    ['a pattern with its own beginnings', 'AbAbAcAbAb', pages(periodic, 'ab ab ab ab ac ab ab')],
    ['the same, long', 'AbAbAc'.repeat(100), pages(fill('ab ab ac ', 13_000), periodic)],
    [
      'getUser',
      'getUser'.repeat(300),
      pages(
        fill('get the user list and set it\n', 13_000),
        'get ' + 'userget '.repeat(299) + 'user\n'
      )
    ],
    ['many parts, all there', camel, pages(fill(parts.join(' ') + '\n', 60_000), ab)],
    ['many parts, over many pages', camel, pages(...Array(150).fill(fill(parts[0] + ' ', 4000)))],
    ['an encoded blob', blob(8000), pages(fill('the a b c d e f is on to at\n', 50_000))],
    ['a long identifier', 'a.b.'.repeat(2000), pages(fill('a.b a.b.a.b\n', 13_000), ab)],
    [
      'many words',
      parts.slice(0, 200).join(' '),
      pages(fill(parts.slice(0, 400).join(' '), 13_000))
    ],
    ['a long phrase', ab.slice(0, 4000), pages(ab, ab.slice(0, 2000))],
    ['dotted capital i', 'İ'.repeat(500) + ' İa'.repeat(50), pages(fill('İİİ i̇a ia\n', 13_000))],
    ['marks without end', 'a' + '\u0301'.repeat(3000) + 'B', pages('a' + '\u0301'.repeat(3000))],
    ['capitals written as pairs', '𐐨𐐀'.repeat(500), pages(fill('𐐨𐐀 𐐀 𐐨\n', 13_000))],
    ['half pairs', '\ud800a\udc00B'.repeat(300), pages(fill('\ud800 a \udc00 b\n', 13_000))]
  ]
  return cases.map(([name, query, of]) => ({ name, query, pages: of }))
}

/** One line for each case: how many pages were found, and the digest of the whole answer. */
export async function answersOfLong(words, mode) {
  const lines = []
  for (const { name, query, pages } of longCases()) {
    const search = words.wordSearch(query)
    for (const { page, content } of pages) {
      if (mode === 'kept') search.readKept(page, words.cutPage(content))
      else search.read({ page, content })
    }
    const found = await search.found(
      () => ({ title: 'ab ab ab ac, get user', headings: [1] }),
      async () => {}
    )
    const missing = pages.map(({ page }) => search.missingOf(page))
    const answer = createHash('sha256').update(JSON.stringify({ found, missing })).digest('hex')
    lines.push(JSON.stringify({ name, hits: found.length, answer }))
  }
  return lines
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [bundle, mode] = process.argv.slice(2)
  const words = await import(pathToFileURL(bundle).href)
  for (const line of await answersOfLong(words, mode)) console.log(line)
}
