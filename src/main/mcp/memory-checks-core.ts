/**
 * Memory safe store S-8, pure: the rules that find a decision which may no longer hold.
 *
 * A false flag is the expensive mistake here, since it tells an agent to doubt a good decision: every
 * rule needs positive evidence, and what cannot be told is left unflagged. The shell
 * (`memory-checks.ts`) reads the pages and asks git.
 */

import type { MemoryFile } from './memory-core'
import { entriesOf, isExpired, isStanding, type ParsedEntry } from './memory-entries'
import { readExpires } from './memory-pages-core'

export type CheckKind = 'expired' | 'code-gone' | 'clash'

export interface MemoryFlag {
  entryId: string
  /** `decisions`, or `pages/<kind>-<slug>`. */
  page: string
  /** 1-indexed; a match on any line from here to `endLine` is inside the flagged entry. */
  startLine: number
  endLine: number
  kind: CheckKind
  /** A short plain sentence an agent reads. It is stable: a dismissal is keyed on it. */
  detail: string
  /** The other entry of a clash. */
  other?: string
  /** What the operator's screen says of it, as written. No agent is given it. */
  seen?: Partial<Pick<GonePath, 'path' | 'movedTo'>> & { expires?: string }
}

/** A watched path that is gone: the sentence an agent reads, and the path or paths as written. */
export interface GonePath {
  detail: string
  path: string
  /** Where a rename took it. */
  movedTo?: string
}

interface Located {
  page: string
  content: string
  entry: ParsedEntry
}

const DETAIL_PART_MAX = 80

/**
 * Text that came from a page or from a file name, fit for a sentence an agent reads: nothing that
 * breaks a line, reorders it or poses as markup, and a long one keeps its end.
 */
function plain(text: string): string {
  const safe = Array.from(
    text.replace(
      /[\p{Cc}\p{Zl}\p{Zp}\u200E\u200F\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}`<>[\]]+/gu,
      ''
    )
  )
  return safe.length > DETAIL_PART_MAX
    ? `...${safe.slice(3 - DETAIL_PART_MAX).join('')}`
    : safe.join('')
}

const trimPath = (p: string): string => p.replace(/^(\.\/)+/, '').replace(/\/+$/, '')

/**
 * The entries that still stand. Only `decisions` and typed pages hold entries that are checked. Each
 * page is parsed here, so call this once and hand the result to both readers below.
 */
export function standingEntries(files: readonly MemoryFile[]): Located[] {
  const all = files
    .filter((f) => f.page === 'decisions' || f.page.startsWith('pages/'))
    .flatMap(({ page, content }) =>
      entriesOf({ page, content }).map((entry) => ({ page, content, entry }))
    )
  // As `retractedIds`, without parsing every page again.
  const retracted = new Set(all.filter((l) => l.entry.retracted).map((l) => l.entry.meta.id))
  return all.filter((l) => isStanding(l.entry, retracted))
}

export type Standing = ReturnType<typeof standingEntries>

// ---- expired ----------------------------------------------------------------

const isBlank = (value: string): boolean => /^(|null|~|''|"")$/i.test(value)

/** The `> entry:` line of every entry on a page, by id; the last one wins, as in the parser. */
function entryLines(content: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const [line, id] of content.matchAll(/^[ \t]*> entry:[ \t]*(e-[0-9a-f]{8}).*$/gm)) {
    out.set(id, line.trimEnd())
  }
  return out
}

/** Whether a `> entry:` line gives `expires` a value, which the parser then could not read. */
function lineSaysExpires(line: string): boolean {
  const field = /(?:\s|·)expires\s*[=:]([^·]*?)(?=·|\s(?:expires|contradicts)\s*=|$)/gi
  return [...line.matchAll(field)].some((m) => !isBlank(m[1].trim()))
}

/** The same for the front matter of a typed page, where a value may also be a block list. */
function frontMatterSaysExpires(content: string): boolean {
  const end = content.indexOf('\n---', 3)
  const front = content.slice(0, end === -1 ? content.length : end)
  const field = /^expires[ \t]*:(.*)(?:\r?\n([ \t]*-[ \t]+\S.*))?$/gim
  return [...front.matchAll(field)].some(([, rest, item]) => {
    const value = rest.replace(/(^|\s)#.*$/, '').trim()
    if (value === '') return item !== undefined
    return !isBlank(value) && !readExpires(value)
  })
}

// ---- code-gone --------------------------------------------------------------

/** A watch the history can be asked about: a repo path with a `/` and no `*`. */
function isRepoPath(watch: string): boolean {
  return (
    watch.includes('/') &&
    !watch.includes('*') &&
    !/^([/\\~]|[A-Za-z]:)/.test(watch) &&
    !watch.split('/').includes('..')
  )
}

/** The paths the standing entries watch, as written: a trailing `/` says it is a folder. */
export function watchedPaths(standing: Standing, today: string): string[] {
  const out = new Set<string>()
  for (const { entry } of standing) {
    if (isExpired(entry.meta, today)) continue
    for (const w of entry.meta.watches ?? []) if (isRepoPath(w)) out.add(w)
  }
  return [...out]
}

/** The name of a watched path as git records it. */
export const watchTarget = trimPath

export interface GitChange {
  from: string
  /** Set for a rename. */
  to?: string
  /** The day of the commit, `YYYY-MM-DD`. */
  date: string
}

/** What the history says, indexed once so that asking about a path costs no walk over it. */
export interface GitHistory {
  /** Newest first. */
  changes: GitChange[]
  /** Where each path was deleted or renamed, as indexes into `changes`, newest first. */
  from: Map<string, number[]>
  /** The newest change under each folder. */
  folders: Map<string, number>
}

/** The output of `git log --diff-filter=DR --name-status -z --format=%x01%cs`, newest first. */
export function parseGitHistory(stdout: string): GitHistory {
  const history: GitHistory = { changes: [], from: new Map(), folders: new Map() }
  const parts = stdout.split('\0')
  let date = ''
  for (let i = 0; i < parts.length; i++) {
    const token = parts[i].replace(/^\n+/, '')
    if (token.startsWith('\x01')) {
      date = token.slice(1).trim()
      continue
    }
    if (token !== 'D' && !/^R\d+$/.test(token)) continue
    const change: GitChange = { from: parts[++i], date }
    if (token !== 'D') change.to = parts[++i]
    const at = history.changes.push(change) - 1
    const known = history.from.get(change.from)
    if (known) known.push(at)
    else history.from.set(change.from, [at])
    for (let cut = change.from.indexOf('/'); cut !== -1; cut = change.from.indexOf('/', cut + 1)) {
      const folder = change.from.slice(0, cut)
      if (!history.folders.has(folder)) history.folders.set(folder, at)
    }
  }
  return history
}

/** What `HEAD` holds, compared without case: a case-only rename does not make a path gone. */
export interface HeadTree {
  paths: Set<string>
  /** Folders that are another repository. */
  submodules: Set<string>
}

const fold = (p: string): string => p.normalize('NFC').toLowerCase()

/** The output of `git ls-tree -r -t -z --full-tree`. */
export function parseHeadTree(stdout: string): HeadTree {
  const tree: HeadTree = { paths: new Set(), submodules: new Set() }
  for (const record of stdout.split('\0')) {
    const tab = record.indexOf('\t')
    if (tab === -1) continue
    const name = fold(record.slice(tab + 1))
    tree.paths.add(name)
    if (record.startsWith('160000 ')) tree.submodules.add(name)
  }
  return tree
}

/** Whether `HEAD` still answers for this path: it holds it, or a submodule above it may. */
export function headHolds(tree: HeadTree, watch: string): boolean {
  const name = fold(trimPath(watch))
  if (tree.paths.has(name)) return true
  const parts = name.split('/')
  return parts.some((_, i) => i > 0 && tree.submodules.has(parts.slice(0, i).join('/')))
}

/**
 * The sentence for a path that is neither on disk nor in `HEAD`, when the history says it was
 * deleted or renamed; null when the history never held it. A rename is followed to the last name.
 * It is a fact with its day, not a verdict: the entry may record that very removal.
 */
export function goneDetail(watch: string, history: GitHistory, tree: HeadTree): GonePath | null {
  const { changes, from, folders } = history
  const name = trimPath(watch)
  let at = watch.endsWith('/') ? undefined : from.get(name)?.[0]
  if (at === undefined) {
    const under = folders.get(name)
    if (under === undefined) return null
    const detail = `files under ${plain(name)}/ were deleted or moved on ${changes[under].date}`
    return { detail, path: `${name}/` }
  }
  // Only a newer change can move on what this one made, so the walk goes one way and ends.
  for (let to = changes[at].to; to; to = changes[at].to) {
    const before: number = at
    const newer = from.get(to)?.filter((i) => i < before)
    if (!newer?.length) break
    at = newer[newer.length - 1]
  }
  const { to, date } = changes[at]
  return to && tree.paths.has(fold(to))
    ? { detail: `${plain(name)} was renamed to ${plain(to)} on ${date}`, path: name, movedTo: to }
    : { detail: `${plain(name)} was deleted on ${date}`, path: name }
}

// ---- clash ------------------------------------------------------------------

/** A first line without what it quotes from somewhere else, and without dates. */
const ownWords = (title: string): string =>
  title
    .normalize('NFC')
    .replace(/"[^"]*"|“[^”]*”|«[^»]*»/g, ' ')
    .replace(/\d{4}-\d{2}-\d{2}/g, ' ')

const UNIT =
  'px|ms|s|h|d|kb|mb|gb|%|k|chars|seconds?|minutes?|hours?|days?|weeks?|months?|years?|' +
  'bytes?|characters?|words?|lines?|pages?|entries|items|times|percent|pixels'
/** A number with a unit is a value, which two entries may disagree about, and not a name. */
const MEASURE = new RegExp(`^[\\p{N}.]+(?:${UNIT})$`, 'u')
const LONE_UNIT = new RegExp(`^(?:${UNIT})$`)

/** `I` is a numeral after a word that gets numbered, and the pronoun after any other. */
const NUMBERED =
  /^(phase|wave|part|stage|tier|step|chapter|level|type|class|group|round|milestone|slice|sprint|release|version|iteration|volume|act|appendix|section)$/i
/** One capital letter, or a Roman numeral up to 39. Longer alphabets read `CI` and `CD` as numbers. */
const LETTER_NAME = /^(?:[A-Z]|(?=[XVI])X{0,3}(?:IX|IV|V?I{0,3}))$/
const PLAIN_WORD = /^\p{L}[\p{L}\p{M}-]*$/u

/**
 * Whether a token names one of several by letter (`Wave A`, `Phase III`): it follows a word with
 * only spaces between, which an article that opens a line or a clause does not.
 */
function isLetterName(token: string, before: string | undefined, between: string): boolean {
  if (before === undefined || !/^[ \t]+$/.test(between)) return false
  if (!LETTER_NAME.test(token) || !PLAIN_WORD.test(before)) return false
  return token !== 'I' || NUMBERED.test(before)
}

/**
 * A first line split into what it is about and which one it is. An identifier is a run that holds a
 * digit, with its letters and joining `-`, `#` or `.` (`S-2`, `#44`, `v0.3.27`), but not a value
 * (`22px`, `5 seconds`); a bare number takes the word before it (`chapter 2`), which stays a word,
 * and so does a letter name. The words are those of four letters or more.
 */
function subjectOf(title: string): { words: Set<string>; identifiers: Set<string> } {
  const line = ownWords(title)
    .replace(/(?<=\d),(?=\d{3}(?!\d))/g, '')
    .replace(/['’]s(?!\p{L})/giu, '')
  const found = [...line.matchAll(/#?[\p{L}\p{M}\p{N}]+(?:[-#.][\p{L}\p{M}\p{N}]+)*%?|%/gu)]
  const tokens = found.map((m) => m[0].toLowerCase())
  const identifiers = new Set<string>()
  const words = new Set<string>()
  tokens.forEach((token, i) => {
    if (!/\p{N}/u.test(token)) {
      const last = found[i - 1]
      const between = last ? line.slice(last.index + last[0].length, found[i].index) : ''
      if (isLetterName(found[i][0], last?.[0], between)) {
        identifiers.add(`${tokens[i - 1]} ${token}`)
      } else {
        for (const word of token.match(/[\p{L}\p{M}]{4,}/gu) ?? []) words.add(word)
      }
      return
    }
    const bare = /^[\p{N}.]+$/u.test(token)
    if (MEASURE.test(token) || (bare && LONE_UNIT.test(tokens[i + 1] ?? ''))) return
    const before = bare ? tokens[i - 1] : undefined
    identifiers.add(before && !/\p{N}/u.test(before) ? `${before} ${token}` : token)
  })
  return { words, identifiers }
}

/**
 * Whether two first lines name different things: each has an identifier the other lacks. A line
 * that only says more than the other, or nothing at all, says nothing against it.
 */
const namesDiffer = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
  [...a].some((i) => !b.has(i)) && [...b].some((i) => !a.has(i))

const decisionNumbers = (title: string): number[] =>
  [...ownWords(title).matchAll(/(?<![\p{L}\p{N}-])D-(\d+)(?![\p{L}\p{N}]|-[\p{L}\p{N}])/gu)].map(
    (m) => Number(m[1])
  )

const isSpecFile = (watch: string): boolean => /^docs\/specs\/[^*]*\.[A-Za-z0-9]+$/.test(watch)

interface Subject {
  id: string
  contradicts?: string
  watches: Set<string>
  numbers: number[]
  words: Set<string>
  identifiers: Set<string>
}

/** The sentence the two entries share, or null when they do not clash. The strongest rule wins. */
function clashDetail(a: Subject, b: Subject): string | null {
  let shared: string[] | undefined
  for (const w of a.watches) if (b.watches.has(w)) (shared ??= []).push(w)
  const declared = a.contradicts === b.id || b.contradicts === a.id
  if (!declared && !shared) return null

  const pair = (): string => [a.id, b.id].sort().join(' and ')
  if (declared) return `${pair()}: one says it contradicts the other`
  shared!.sort()

  const spec = shared!.find(isSpecFile)
  const number = a.numbers.filter((n) => b.numbers.includes(n)).sort((x, y) => x - y)[0]
  if (spec && number !== undefined) return `${pair()} both record D-${number} of ${plain(spec)}`

  // Two lines that name different things are not one subject, however alike their words.
  if (namesDiffer(a.identifiers, b.identifiers)) return null
  if (a.words.size < 2 || b.words.size < 2) return null
  let both = 0
  for (const w of a.words) if (b.words.has(w)) both++
  if (both * 2 < a.words.size + b.words.size - both) return null
  return `${pair()} say much the same about ${plain(shared![0])}`
}

// ---- All of them ------------------------------------------------------------

export interface CheckInput {
  files: readonly MemoryFile[]
  /** `YYYY-MM-DD`, the local day. */
  today: string
  /** Each watched path (as the entry wrote it) that is gone. */
  gone: ReadonlyMap<string, GonePath>
}

/** A few milliseconds of comparisons. */
const PAIRS_PER_PIECE = 20_000

/**
 * Every flag over `files`, in page order. It pauses between pieces of the pair comparison, which
 * grows with the square of the entries, so that the caller can let other work run.
 */
export function* flagPieces(
  { files, today, gone }: CheckInput,
  standing: Standing = standingEntries(files)
): Generator<void, MemoryFlag[]> {
  const flags: MemoryFlag[] = []
  const live: Array<{ found: Located; subject: Subject }> = []
  const lines = new Map<string, Map<string, string>>()
  const at = ({ page, entry }: Located): Omit<MemoryFlag, 'kind' | 'detail'> => ({
    entryId: entry.meta.id,
    page,
    startLine: entry.fromLine ?? entry.startLine,
    endLine: entry.endLine
  })
  const unreadable = ({ page, content, entry }: Located): boolean => {
    if (page.startsWith('pages/')) return frontMatterSaysExpires(content)
    let ofPage = lines.get(page)
    if (!ofPage) lines.set(page, (ofPage = entryLines(content)))
    return lineSaysExpires(ofPage.get(entry.meta.id) ?? '')
  }

  for (const found of standing) {
    const { entry } = found
    if (isExpired(entry.meta, today)) {
      const detail = `its last day was ${entry.meta.expires}`
      flags.push({ ...at(found), kind: 'expired', detail, seen: { expires: entry.meta.expires } })
      continue
    }
    if (!entry.meta.expires && unreadable(found)) {
      const detail = 'expires is written but is not a date (YYYY-MM-DD), so it never ends'
      flags.push({ ...at(found), kind: 'expired', detail })
    }
    // Two spellings of one path read as one sentence, and so as one flag.
    const said = new Map<string, GonePath>()
    for (const watch of entry.meta.watches ?? []) {
      const path = gone.get(watch)
      if (path) said.set(path.detail, path)
    }
    for (const { detail, path, movedTo } of said.values()) {
      flags.push({ ...at(found), kind: 'code-gone', detail, seen: { path, movedTo } })
    }
    live.push({
      found,
      subject: {
        id: entry.meta.id,
        contradicts: entry.meta.contradicts,
        watches: new Set((entry.meta.watches ?? []).map(trimPath)),
        numbers: decisionNumbers(entry.title),
        ...subjectOf(entry.title)
      }
    })
  }

  let pairs = 0
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      if (++pairs % PAIRS_PER_PIECE === 0) yield
      const [a, b] = [live[i], live[j]]
      if (a.subject.id === b.subject.id) continue
      const detail = clashDetail(a.subject, b.subject)
      if (!detail) continue
      flags.push({ ...at(a.found), kind: 'clash', detail, other: b.subject.id })
      flags.push({ ...at(b.found), kind: 'clash', detail, other: a.subject.id })
    }
  }

  const order = new Map(files.map((f, i) => [f.page, i]))
  return flags.sort((a, b) => order.get(a.page)! - order.get(b.page)! || a.startLine - b.startLine)
}

/** {@link flagPieces} in one go. */
export function checkFlags(input: CheckInput, standing?: Standing): MemoryFlag[] {
  const pieces = flagPieces(input, standing)
  for (;;) {
    const piece = pieces.next()
    if (piece.done) return piece.value
  }
}

// ---- Dismissed, and how many are shown ----------------------------------------

/** What a dismissal is keyed by. */
export type Dismissal = Pick<MemoryFlag, 'entryId' | 'kind' | 'detail'>

/** Most flags of one kind that one entry shows. */
export const FLAGS_PER_KIND = 5

/** A sentence without the count {@link capFlags} added: that changes, the flag does not. */
export const baseDetail = (detail: string): string => detail.replace(/ \(and \d+ more\)$/, '')

export const dismissalKey = (d: Dismissal): string =>
  `${d.entryId}\n${d.kind}\n${baseDetail(d.detail)}`

/**
 * The first {@link FLAGS_PER_KIND} of each kind for each entry, the last one counting the rest. It
 * runs after the dismissed are gone, so dismissing one brings the next into view.
 */
export function capFlags(flags: readonly MemoryFlag[]): MemoryFlag[] {
  const seen = new Map<string, number>()
  const fifth = new Map<string, MemoryFlag>()
  const out: MemoryFlag[] = []
  for (const flag of flags) {
    const key = `${flag.entryId}\n${flag.kind}`
    const n = (seen.get(key) ?? 0) + 1
    seen.set(key, n)
    if (n > FLAGS_PER_KIND) continue
    const copy = { ...flag }
    out.push(copy)
    if (n === FLAGS_PER_KIND) fifth.set(key, copy)
  }
  for (const [key, flag] of fifth) {
    const rest = seen.get(key)! - FLAGS_PER_KIND
    if (rest > 0) flag.detail += ` (and ${rest} more)`
  }
  return out
}
