/**
 * Memory safe store S-8, pure: the rules that find a decision which may no longer hold.
 *
 * A false flag is the expensive mistake here, since it tells an agent to doubt a good decision: every
 * rule needs positive evidence, and what cannot be told is left unflagged. The shell
 * (`memory-checks.ts`) reads the pages and asks git.
 */

import type { MemoryFile } from './memory-core'
import { entriesOf, isExpired, isStanding, retractedIds, type ParsedEntry } from './memory-entries'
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
}

interface Located {
  page: string
  entry: ParsedEntry
}

const DETAIL_PART_MAX = 80

/**
 * Text that came from a page or from a file name, made safe to put in a sentence an agent reads: no
 * space, line break, fence or bracket survives, and a long one keeps its end.
 */
function plain(text: string): string {
  const safe = text.replace(/[^\p{L}\p{N}._/@+$()-]+/gu, '-')
  return safe.length > DETAIL_PART_MAX ? `...${safe.slice(3 - DETAIL_PART_MAX)}` : safe
}

const trimPath = (p: string): string => p.replace(/^(\.\/)+/, '').replace(/\/+$/, '')

/** The entries that still stand. Only `decisions` and typed pages hold entries that are checked. */
function standingEntries(files: readonly MemoryFile[]): Located[] {
  const retracted = retractedIds(files)
  return files
    .filter((f) => f.page === 'decisions' || f.page.startsWith('pages/'))
    .flatMap((f) =>
      entriesOf(f)
        .filter((entry) => isStanding(entry, retracted))
        .map((entry) => ({ page: f.page, entry }))
    )
}

// ---- expired ----------------------------------------------------------------

/**
 * Whether the entry says `expires` in a way nothing reads (`2027-13-40`, a block list), so that it
 * silently never ends. A blank or null value is no value.
 */
function unreadableExpires(file: MemoryFile, entry: ParsedEntry): boolean {
  if (entry.meta.expires) return false
  const lines = file.content.split(/\r?\n/)
  if (!file.page.startsWith('pages/')) {
    for (let i = entry.endLine - 1; i >= 0; i--) {
      const line = lines[i].trim()
      if (line.startsWith('> entry:') && line.includes(entry.meta.id)) {
        return /(?:\s|·)expires\s*[=:]/i.test(line)
      }
    }
    return false
  }
  for (let i = 1; i < lines.length && lines[i].trimEnd() !== '---'; i++) {
    const value = /^expires\s*:(.*)$/i.exec(lines[i])?.[1]
    if (value === undefined) continue
    const written = value.replace(/(^|\s)#.*$/, '').trim()
    if (written === '') return /^\s*-\s+\S/.test(lines[i + 1] ?? '')
    return !/^(null|~|''|"")$/i.test(written) && !readExpires(written)
  }
  return false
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
export function watchedPaths(files: readonly MemoryFile[], today: string): string[] {
  const out = new Set<string>()
  for (const { entry } of standingEntries(files)) {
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
}

/** The output of `git log --diff-filter=DR --name-status -z --format=`, newest first. */
export function parseGitChanges(stdout: string): GitChange[] {
  const parts = stdout.split('\0')
  const out: GitChange[] = []
  for (let i = 0; i < parts.length; i++) {
    const status = parts[i].replace(/^\n+/, '')
    if (status === 'D') out.push({ from: parts[++i] })
    else if (/^R\d+$/.test(status)) out.push({ from: parts[++i], to: parts[++i] })
  }
  return out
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
 */
export function goneDetail(
  watch: string,
  changes: readonly GitChange[],
  tree: HeadTree
): string | null {
  const name = trimPath(watch)
  const at = watch.endsWith('/') ? -1 : changes.findIndex((c) => c.from === name)
  if (at === -1) {
    const under = changes.some((c) => c.from.startsWith(`${name}/`))
    return under ? `files under ${plain(name)}/ were deleted or moved` : null
  }
  let change = changes[at]
  // Only a newer change can move on what this one made, so the walk goes one way and ends.
  for (let i = at - 1; i >= 0 && change.to; i--) {
    if (changes[i].from === change.to) change = changes[i]
  }
  return change.to && tree.paths.has(fold(change.to))
    ? `${plain(name)} was renamed to ${plain(change.to)}`
    : `${plain(name)} was deleted`
}

// ---- clash ------------------------------------------------------------------

/** A first line without what it quotes from somewhere else, and without dates. */
const ownWords = (title: string): string =>
  title.replace(/"[^"]*"|“[^”]*”|«[^»]*»/g, ' ').replace(/\d{4}-\d{2}-\d{2}/g, ' ')

const subjectWords = (title: string): Set<string> =>
  new Set(
    ownWords(title)
      .toLowerCase()
      .match(/[\p{L}\p{N}]{4,}/gu) ?? []
  )

const decisionNumbers = (title: string): number[] =>
  [...ownWords(title).matchAll(/(?<![\p{L}\p{N}-])D-(\d+)(?![\p{L}\p{N}]|-[\p{L}\p{N}])/gu)].map(
    (m) => Number(m[1])
  )

const isSpecFile = (watch: string): boolean => /^docs\/specs\/[^*]*\.[A-Za-z0-9]+$/.test(watch)

interface Subject {
  id: string
  contradicts?: string
  watches: string[]
  numbers: number[]
  words: Set<string>
}

/** The sentence the two entries share, or null when they do not clash. The strongest rule wins. */
function clashDetail(a: Subject, b: Subject): string | null {
  const pair = [a.id, b.id].sort().join(' and ')
  if (a.contradicts === b.id || b.contradicts === a.id) {
    return `${pair}: one says it contradicts the other`
  }
  const shared = a.watches.filter((w) => b.watches.includes(w)).sort()
  if (shared.length === 0) return null

  const spec = shared.find(isSpecFile)
  const number = a.numbers.filter((n) => b.numbers.includes(n)).sort((x, y) => x - y)[0]
  if (spec && number !== undefined) return `${pair} both record D-${number} of ${plain(spec)}`

  const both = [...a.words].filter((w) => b.words.has(w)).length
  const all = a.words.size + b.words.size - both
  if (both === 0 || both * 2 < all) return null
  return `${pair} say much the same about ${plain(shared[0])}`
}

// ---- All of them ------------------------------------------------------------

export interface CheckInput {
  files: readonly MemoryFile[]
  /** `YYYY-MM-DD`, the local day. */
  today: string
  /** The sentence for each watched path (as written) that is gone. */
  gone: ReadonlyMap<string, string>
}

/** Every flag over `files`, in page order. */
export function checkFlags({ files, today, gone }: CheckInput): MemoryFlag[] {
  const flags: MemoryFlag[] = []
  const live: Array<Located & { subject: Subject }> = []
  const byPage = new Map(files.map((f) => [f.page, f]))
  const at = ({ page, entry }: Located): Omit<MemoryFlag, 'kind' | 'detail'> => ({
    entryId: entry.meta.id,
    page,
    startLine: entry.fromLine ?? entry.startLine,
    endLine: entry.endLine
  })

  for (const found of standingEntries(files)) {
    const { page, entry } = found
    if (isExpired(entry.meta, today)) {
      const detail = `its last day was ${entry.meta.expires}`
      flags.push({ ...at(found), kind: 'expired', detail })
      continue
    }
    if (unreadableExpires(byPage.get(page)!, entry)) {
      const detail = 'expires is written but is not a date (YYYY-MM-DD), so it never ends'
      flags.push({ ...at(found), kind: 'expired', detail })
    }
    // Two spellings of one path read as one sentence, and so as one flag.
    for (const detail of new Set((entry.meta.watches ?? []).map((w) => gone.get(w)))) {
      if (detail) flags.push({ ...at(found), kind: 'code-gone', detail })
    }
    live.push({
      ...found,
      subject: {
        id: entry.meta.id,
        contradicts: entry.meta.contradicts,
        watches: (entry.meta.watches ?? []).map(trimPath),
        numbers: decisionNumbers(entry.title),
        words: subjectWords(entry.title)
      }
    })
  }

  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const [a, b] = [live[i], live[j]]
      if (a.subject.id === b.subject.id) continue
      const detail = clashDetail(a.subject, b.subject)
      if (!detail) continue
      flags.push({ ...at(a), kind: 'clash', detail, other: b.subject.id })
      flags.push({ ...at(b), kind: 'clash', detail, other: a.subject.id })
    }
  }

  const pageOrder = files.map((f) => f.page)
  return flags.sort(
    (a, b) => pageOrder.indexOf(a.page) - pageOrder.indexOf(b.page) || a.startLine - b.startLine
  )
}

// ---- Dismissed ----------------------------------------------------------------

/** What a dismissal is keyed by. */
export type Dismissal = Pick<MemoryFlag, 'entryId' | 'kind' | 'detail'>

export const dismissalKey = (d: Dismissal): string => `${d.entryId}\n${d.kind}\n${d.detail}`
