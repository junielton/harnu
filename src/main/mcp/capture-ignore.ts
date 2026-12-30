/**
 * `.harnu/capture-ignore`: the paths a project leaves out of its memory (capture gaps S-7). One
 * glob per line, from the top of the checkout; a worktree without the file reads the main
 * checkout's. The file only ever removes: nothing in it adds to what is captured.
 *
 * A line with no `/` in it names a file or folder at any depth, one with a `/` is read from the
 * top, one that ends in `/` names a folder, and what a folder holds goes with it. `*`, `?`, `[…]`,
 * `**` and `{a,b}` are read; blank lines, `#` lines and `!` lines (nothing is taken back in) are
 * not.
 *
 * Where it cannot tell, it leaves more out: a list that cannot be read, or holds a line that is no
 * glob, leaves everything out, and so does a command too long to work through.
 *
 * {@link createCaptureIgnore} is pure. {@link loadCaptureIgnore} is the only thing that reads a
 * disk.
 */

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { DATA_DIR } from '../data-dir'
import { innerCommands, READERS, shellParts, withKnownValues, type Word } from './command-withhold'
import { trackedLink } from './memory-folder-link'

export const IGNORE_FILE = 'capture-ignore'
const FILE_MAX_BYTES = 64 * 1024
const PATTERNS_MAX = 500
export const PATTERN_MAX_CHARS = 500
/** The most patterns the braces of one line stand for. */
const BRACES_MAX = 64
/** The most comparisons one question takes; past it, the answer is "left out". */
export const STEP_BUDGET = 500_000
/** How many names and paths keep their answer. */
const REMEMBERED_MAX = 20_000
const COMMAND_MAX = 256 * 1024
/** The most folders a command's words are read from. */
const BASES_MAX = 128

export type Verdict = 'keep' | 'no-output' | 'out'

export interface CaptureIgnore {
  /** There is a list; without one nothing here leaves anything out. */
  readonly active: boolean
  /** The list cannot be applied, so everything is left out. */
  readonly all: boolean
  /** What to say where the file list would stand, when the list cannot be applied. */
  readonly broken: string | null
  /** Whether a path as git prints it, from the top of the checkout, is left out. */
  file(gitPath: string): boolean
  /** What may be kept of a command run in `cwd`. */
  command(command: string, cwd: string): Verdict
  /** Whether what a command printed shows a left-out path. */
  shows(full: string, kept: string, command: string, cwd: string): boolean
  /** The comparisons the last question took. */
  steps(): number
}

export interface IgnoreContext {
  /** The top of the worktree and of the main checkout, as they are written and as they resolve. */
  roots: readonly string[]
  /** The repository's other worktrees: a path may lead into one. */
  others?: readonly string[]
  /** Whether a folder stands at a path; without an answer one is taken to. */
  isDir?: (path: string) => boolean
  platform?: NodeJS.Platform
  home: string
  /** The disk takes `A` and `a` for one name. */
  caseless: boolean
}

// ---- Globs ------------------------------------------------------------------------

type Atom = string | { one: true } | { any: true } | { not: boolean; ranges: [string, string][] }

interface Segment {
  text: string
  atoms: Atom[]
  wild: boolean
  /** Set for `*` and then plain letters, as `*.key` is: the letters. */
  ending?: string
}

const DEEP = '**'

/** The atoms of one segment; null where a `[` is not closed. */
function compile(text: string): Segment | null {
  const atoms: Atom[] = []
  let wild = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\\' && i + 1 < text.length) atoms.push(text[++i])
    else if (c === '*') {
      wild = true
      atoms.push({ any: true })
    } else if (c === '?') {
      wild = true
      atoms.push({ one: true })
    } else if (c === '[') {
      const not = text[i + 1] === '!' || text[i + 1] === '^'
      const from = i + (not ? 2 : 1)
      // A `]` right at the start is one of the letters.
      const end = text.indexOf(']', from + 1)
      if (end < 0) return null
      const ranges: [string, string][] = []
      for (let j = from; j < end; j++) {
        if (text[j + 1] === '-' && j + 2 < end) {
          ranges.push([text[j], text[j + 2]])
          j += 2
        } else ranges.push([text[j], text[j]])
      }
      wild = true
      atoms.push({ not, ranges })
      i = end
    } else atoms.push(c)
  }
  const [head, ...rest] = atoms
  const plain =
    typeof head === 'object' && 'any' in head && rest.every((a) => typeof a === 'string')
  return { text, atoms, wild, ...(plain ? { ending: rest.join('') } : {}) }
}

/** The patterns the braces of `text` stand for; null when one is open or they are too many. */
function braces(text: string): string[] | null {
  const out: string[] = []
  const open: string[] = [text]
  while (open.length) {
    const next = open.pop()!
    let start = -1
    let depth = 0
    const commas: number[] = []
    let end = -1
    for (let i = 0; i < next.length && end < 0; i++) {
      const c = next[i]
      if (c === '\\') i++
      else if (c === '{') {
        if (depth++ === 0) start = i
      } else if (c === '}') {
        if (depth === 0) return null
        if (--depth === 0) {
          if (commas.length) end = i
          else start = -1
        }
      } else if (c === ',' && depth === 1) commas.push(i)
    }
    if (depth) return null
    if (end < 0) out.push(next)
    else {
      const cuts = [start, ...commas, end]
      for (let i = 0; i + 1 < cuts.length; i++) {
        open.push(next.slice(0, start) + next.slice(cuts[i] + 1, cuts[i + 1]) + next.slice(end + 1))
      }
    }
    if (out.length + open.length > BRACES_MAX) return null
  }
  return out
}

interface Pattern {
  segments: (Segment | typeof DEEP)[]
  /** The line ends in `/`. */
  folder: boolean
}

/** The list's patterns; the number of the first line that cannot be applied. */
function parse(text: string): Pattern[] | number {
  const out: Pattern[] = []
  for (const [at, line] of text
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\r|\n/)
    .entries()) {
    const written = line.trim()
    if (!written || written.startsWith('#') || written.startsWith('!')) continue
    if (written.length > PATTERN_MAX_CHARS || written.includes('\0')) return at + 1
    const each = braces(written)
    if (!each) return at + 1
    for (const glob of each) {
      const trimmed = glob.replace(/^\.\//, '').replace(/\/+$/, '')
      const names = trimmed.split('/').filter((name) => name && name !== '.')
      if (!names.length || names.includes('..')) return at + 1
      const segments: Pattern['segments'] = trimmed.includes('/') ? [] : [DEEP]
      for (const name of names) {
        const segment = name === DEEP ? DEEP : compile(name)
        if (!segment) return at + 1
        if (segment !== DEEP || segments[segments.length - 1] !== DEEP) segments.push(segment)
      }
      out.push({ segments, folder: glob.endsWith('/') })
      if (out.length > PATTERNS_MAX) return at + 1
    }
  }
  return out
}

class TooMuch extends Error {}

// ---- What a command names -----------------------------------------------------------

/** What a command nobody can parse is split at. */
const BETWEEN = /[\s"'`()<>;|&=,:@]+/
/** What a piece of code or prose is split at to find the paths written in it. */
const TOKEN = /[\s"'`()<>;|{}\[\]]+/
const QUOTED = /"([^"\n]{1,300})"|'([^'\n]{1,300})'|`([^`\n]{1,300})`/g
/** After each of these a word may go on with a path: `name=`, `rev:`, `@file`, `a,b`. */
const PREFIX_END = /[:=@,<>]/g
/** Git's `:(top)`, `:/` and `:!` before a path, and a redirection written onto it. */
const MAGIC = /^(?::\([^)]*\)|:[/!^]+|\d*[<>&]+\s*)/
/** Flags that name the folder the rest is read from. */
const FOLDER_FLAG = /^(?:-C|--cwd|--directory|--prefix|--project-directory|--chdir|--workdir)$/
const BEFORE_CD: ReadonlySet<string> = new Set(
  '! { then do else elif if while until builtin command time sudo'.split(' ')
)
const SHELL = /^(?:(?:ba|da|z|k)?sh|ssh)$/
/** How many commands inside one another are looked into. */
const DEPTH = 4
/** Their first operand is a pattern or a program, unless a flag gave it. */
const PATTERN_FIRST: ReadonlySet<string> = new Set(
  'grep egrep fgrep zgrep rg ag ack awk gawk mawk sed jq yq'.split(' ')
)
const PATTERN_FLAG = /^(?:-[a-zA-Z]*[ef]|--(?:regexp|expression|file|from-file)(?:=.*)?)$/
/** Readers whose name is also a subcommand, as in `gh pr view`: read only as the command. */
const SUBCOMMANDS: ReadonlySet<string> = new Set(['pr', 'view'])

interface Named {
  /** The words that may be paths, each taken whole. */
  words: Set<string>
  /** Patterns and programs handed to a search: only a name the list writes out counts. */
  programs: Set<string>
  /** The folders a `cd` or a flag sends it to. */
  moves: string[]
  /** What it reads cannot be told: what it prints is not kept. */
  untold: boolean
  /** The globs a reader of files is handed. */
  globs: string[]
}

function namedBy(command: string, windows: boolean): Named {
  const out: Named = {
    words: new Set(),
    programs: new Set(),
    moves: [],
    untold: false,
    globs: []
  }
  /** Code and prose hold paths in quotes or with a `/`; the rest of them is not a path. */
  const code = (text: string): void => {
    for (const [, a, b, c] of text.matchAll(QUOTED)) out.words.add(a ?? b ?? c)
    for (const token of text.split(TOKEN)) if (token.includes('/')) out.words.add(token)
  }
  /** Notes what one simple command reads; the word it takes for a pattern or a program. */
  const reads = (words: readonly Word[], at: number): { any: boolean; program?: Word } => {
    const reader = words.findIndex((w, i) => {
      const name = path.posix.basename(w.text)
      return READERS.has(name) && (i === at || !SUBCOMMANDS.has(name))
    })
    if (reader < 0) return { any: false }
    const rest = words.slice(reader + 1)
    const operands = rest.filter((w) => !w.text.startsWith('-') && w.text !== '[')
    const first =
      PATTERN_FIRST.has(path.posix.basename(words[reader].text)) &&
      !rest.some((w) => PATTERN_FLAG.test(w.text))
    const program = first ? operands.shift() : undefined
    for (const word of operands) {
      if (word.expands || word.text === '{}') out.untold = true
      else if (word.glob) out.globs.push(word.text)
    }
    return { any: true, program }
  }
  /** `judged`: these are the words to say from whether what is read can be told. */
  const takeParts = (parts: readonly Word[][], depth: number, judged: boolean): void => {
    let lost = false
    let reading = false
    for (const words of parts) {
      const at = words.findIndex((w) => !BEFORE_CD.has(w.text))
      const first = words[at]?.text
      if (first === 'cd' || first === 'pushd') {
        const to = words.slice(at + 1).find((w) => !w.text.startsWith('-') || w.text === '-')
        if (to) {
          out.moves.push(to.text)
          // It is a folder by what is done with it.
          out.words.add(`${to.text}/`)
          lost ||= to.text === '-' || to.text.includes('$')
        }
      }
      const read = reads(words, at)
      if (judged && read.any) reading = true
      for (const [i, word] of words.entries()) {
        const { text } = word
        const to = FOLDER_FLAG.test(text) ? words[i + 1]?.text : /^-C./.test(text) && text.slice(2)
        // `-C 3` counts lines.
        if (to && !/^\d+$/.test(to)) {
          out.moves.push(to)
          out.words.add(`${to}/`)
        }
        const into = word === read.program ? out.programs : out.words
        for (const one of word.brace ? (braces(text) ?? [text]) : [text]) into.add(one)
        if (/\s/.test(text)) code(text)
      }
      // `bash -c`, `ssh` and their like run a string as a command of its own.
      if (depth < DEPTH) for (const inner of innerCommands(words)) takeText(inner, depth + 1)
    }
    // A reader after a folder nobody can name.
    if (judged && lost && reading) out.untold = true
  }
  const takeText = (text: string, depth: number): void => {
    const read = shellParts(text)
    if (!read) {
      for (const piece of text.split(BETWEEN)) out.words.add(piece)
      // Inside a word, an unclosed quote is mostly prose.
      out.untold ||= depth === 0
      return
    }
    // Where the command sets a variable itself, the paths it then names are written in.
    const known = depth === 0 ? withKnownValues(text) : null
    takeParts(read.parts, depth, !known)
    if (known) takeParts(known, DEPTH, true)
    const toShell = read.parts.some((words) =>
      words.some((w) => SHELL.test(path.posix.basename(w.text)))
    )
    for (const body of read.text) {
      if (toShell && depth < DEPTH) takeText(body, depth + 1)
      else code(body)
    }
  }
  takeText(command, 0)
  // Inside quotes, a `\` of a Windows path is no escape.
  if (windows) for (const [, a, b] of command.matchAll(QUOTED)) out.words.add(a ?? b ?? '')
  return out
}

/** The word, and what follows each prefix it may carry. */
function* formsOf(word: string): Generator<string> {
  const bare = word.replace(MAGIC, '')
  yield bare
  const line = /(?::\d+)+:?$/.exec(bare)
  if (line) yield bare.slice(0, line.index)
  for (const { index } of bare.matchAll(PREFIX_END)) yield bare.slice(index + 1).replace(MAGIC, '')
  // A value joined to a short flag, as in `-Idata/x`.
  if (bare.startsWith('-') && bare.length > 2) yield bare.slice(2)
}

// ---- What an output names ------------------------------------------------------------

/** A line that names a file over or before what follows, each with the name it gives. */
const NAMED_LINE: readonly RegExp[] = [
  /^(?:--- |\+\+\+ |rename (?:from|to) |copy (?:from|to) |==> )(.+?)(?:\t.*| <==)?$/,
  // `name:<line>:` and `name-<line>-` of a search, and `name:` before its line.
  /^(.+?)[:-]\d+[:-]/,
  /^([^:]+):/,
  // `--stat`, the two kinds of status, `ls -l`, `tree` and `wc`.
  /^ (.+?)\s+\|\s+(?:\d+|Bin)\b/,
  /^[ MADRCTU?!]{2} (.+)$/,
  /^\s+(?:modified|new file|deleted|renamed|copied|both modified|typechange):\s+(.+)$/,
  /^[-dlbcsp][-rwxsStT]{9}[.+@]?\s+\d+(?:\s+\S+){6}\s+(.+)$/,
  /^[\s│|]*(?:├──|└──|\|--|`--)\s+(.+)$/,
  /^\s*\d+\s+(.+)$/
]
/** Commands whose output names the files its lines come from, when they print names at all. */
const NAMES_FILES =
  /\bgit\b[^|;&\n]*?\s(?:diff|show|blame|grep|status|stash\s+show|log\b[^|;&\n]*\s(?:-p|--patch|--stat))\b/
const SEARCH_WITHOUT_NAMES =
  /\b(?:[efz]?grep|rg|ag|ack)\b[^|;&\n]*\s(?:-[a-zA-Z]*h[a-zA-Z]*|--no-filename)\b/

/** The paths one line of an output names, read from the line whole. */
function* namedOn(line: string): Generator<string> {
  const header = /^diff --(?:git|cc|combined) (.+)$/.exec(line)
  if (header) {
    const quoted = header[1].match(/"(?:[^"\\]|\\.)*"/g)
    if (quoted) yield* quoted
    for (const { index } of header[1].matchAll(/ b\//g)) {
      yield header[1].slice(0, index)
      yield header[1].slice(index + 1)
    }
  }
  for (const shape of NAMED_LINE) {
    const name = shape.exec(line)?.[1]
    if (name) yield* name.split(' -> ')
  }
}

/** Whether some name is both globs'. */
function overlap(a: readonly Atom[], b: readonly Atom[], step: () => void): boolean {
  const star = (atom: Atom | undefined): boolean => typeof atom === 'object' && 'any' in atom
  // What the rest of `b` can meet, from the last atom of `a` to the first.
  let next: boolean[] = []
  for (let i = a.length; i >= 0; i--) {
    const row: boolean[] = new Array(b.length + 1).fill(false)
    for (let j = b.length; j >= 0; j--) {
      step()
      const x = a[i]
      const y = b[j]
      if (x === undefined && y === undefined) row[j] = true
      else if (star(x)) row[j] = next[j] || (y !== undefined && row[j + 1])
      else if (star(y)) row[j] = row[j + 1] || (x !== undefined && next[j])
      else if (x !== undefined && y !== undefined) {
        const clash = typeof x === 'string' && typeof y === 'string' && x !== y
        row[j] = !clash && one(x, y) && next[j + 1]
      }
    }
    next = row
  }
  return next[0]
}

/** Whether one letter can stand for both atoms. */
function one(x: Atom, y: Atom): boolean {
  if (typeof x !== 'string') return typeof y !== 'string' || holds(x, y)
  return typeof y === 'string' ? x === y : holds(y, x)
}

/** Whether a `?` or a `[…]` takes the letter. */
const holds = (atom: Atom, letter: string): boolean =>
  typeof atom !== 'object' ||
  !('ranges' in atom) ||
  atom.ranges.some(([from, to]) => letter >= from && letter <= to) !== atom.not

// ---- The rules ----------------------------------------------------------------------

const normal = (p: string): string => path.posix.normalize(p).replace(/(.)\/+$/, '$1')
const absolute = (p: string): boolean => p.startsWith('/') || /^[A-Za-z]:\//.test(p)
/** A worktree under the checkout holds the same paths one level down. */
const WORKTREE = /^\.claude\/worktrees\/[^/]+(?:\/|$)/

/** A git path as it is: out of its quotes, and both names of a rename. */
function gitNames(written: string): string[] {
  const unquoted = (name: string): string => {
    if (!name.startsWith('"') || !name.endsWith('"')) return name
    // Git writes bytes outside ASCII as octal.
    const bytes = name
      .slice(1, -1)
      .replace(/\\([0-7]{3})|\\(.)/g, (_, octal: string | undefined, other: string) =>
        octal ? String.fromCharCode(parseInt(octal, 8)) : other
      )
    return Buffer.from(bytes, 'latin1').toString('utf8')
  }
  const braced = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(written)
  const names = braced
    ? [braced[1] + braced[2] + braced[4], braced[1] + braced[3] + braced[4]]
    : written.split(' => ')
  return [written, ...names].map(unquoted)
}

/**
 * The rules of one list. `text` is its content, `null` where there is none and `false` where one is
 * there and cannot be read.
 */
export function createCaptureIgnore(
  text: string | null | false,
  context: IgnoreContext
): CaptureIgnore {
  const fold = (s: string): string => (context.caseless ? s.toLowerCase() : s)
  const windows = (context.platform ?? process.platform) === 'win32'
  const isDir = context.isDir ?? ((): boolean => true)
  const parsed = typeof text === 'string' ? parse(fold(text)) : text === null ? [] : 0
  const patterns = typeof parsed === 'number' ? [] : parsed
  const all = typeof parsed === 'number'
  const active = all || patterns.length > 0
  const broken = !all
    ? null
    : `\`${DATA_DIR}/${IGNORE_FILE}\` cannot be applied${parsed ? ` (line ${parsed})` : ''}: no command is recorded and no file is listed until it is mended.`
  /** A path as it is compared: with `/`, and `/c/…` of Git Bash as `C:/…`. */
  const slashed = (p: string): string =>
    windows ? p.replace(/\\/g, '/').replace(/^\/([a-zA-Z])(?=\/|$)/, (_, d: string) => `${d}:`) : p
  const clean = (p: string): string => fold(normal(slashed(p)))
  const roots = [...new Set(context.roots.map(clean))]
  // The deepest first: a path belongs to the worktree it is in.
  const tops = [...new Set([...roots, ...(context.others ?? []).map(clean)])].sort(
    (a, b) => b.length - a.length
  )
  // A name with a blank or a letter outside ASCII is one an output may write unreadably.
  const hard = patterns.some((p) =>
    p.segments.some((s) => s !== DEEP && /\s|[^\x20-\x7e]/.test(s.text))
  )
  let steps = 0
  const step = (n = 1): void => {
    steps += n
    if (steps > STEP_BUDGET) throw new TooMuch()
  }

  /** A glob over one name, going back to the last `*` only. */
  function fits({ atoms, wild, ending }: Segment, name: string): boolean {
    step()
    if (ending !== undefined) return name.endsWith(ending)
    if (!wild) return name === atoms.join('')
    let a = 0
    let n = 0
    let star = -1
    let mark = 0
    while (n < name.length) {
      step()
      const atom = atoms[a]
      if (typeof atom === 'object' && 'any' in atom) {
        star = a++
        mark = n
      } else if (atom !== undefined && one(atom, name[n])) {
        a++
        n++
      } else if (star >= 0) {
        a = star + 1
        n = ++mark
      } else return false
    }
    while (a < atoms.length && typeof atoms[a] === 'object' && 'any' in (atoms[a] as object)) a++
    return a === atoms.length
  }

  /** Whether one name of a path, as written or as a glob of the command, is the segment's. */
  function meets(segment: Segment, name: string, first: boolean): boolean {
    if (name === segment.text || fits(segment, name)) return true
    // The name may be a glob of the command, which then means a file the list writes out. A
    // bare `*`, or a regex such as `[a-z]*`, means one only under a folder the command wrote.
    if (segment.wild || !/[*?[]/.test(name)) return false
    if (first && !/[\p{L}\p{N}]/u.test(name.replace(/\[[^\]]*\]/g, ''))) return false
    const glob = compile(name)
    return !!glob && fits(glob, segment.text)
  }

  // Most lines name a file or folder at any depth: each name is asked about them once.
  const anyDepth = ({ segments: s }: Pattern): boolean => s.length === 2 && s[0] === DEEP
  const byName = patterns.filter(anyDepth)
  const byPath = patterns.filter((p) => !anyDepth(p))
  const nameAnswers = new Map<string, 'any' | 'folder' | 'none'>()
  const pathAnswers = new Map<string, boolean>()
  const remembered = <T>(map: Map<string, T>, key: string, ask: () => T): T => {
    step()
    let answer = map.get(key)
    if (answer === undefined) {
      answer = ask()
      if (map.size >= REMEMBERED_MAX) map.clear()
      map.set(key, answer)
    }
    return answer
  }

  /**
   * Where along `names` the pattern is met, the path or a folder over it being one it names; -1
   * where it is not.
   */
  function metAt<T>(
    { segments }: Pattern,
    names: readonly T[],
    meet: (segment: Segment, name: T, first: boolean) => boolean
  ): number {
    const reach = (set: Set<number>, i: number): void => {
      set.add(i)
      while (segments[i] === DEEP) set.add(++i)
    }
    let at = new Set<number>()
    reach(at, 0)
    for (const [n, name] of names.entries()) {
      const next = new Set<number>()
      for (const i of at) {
        const segment = segments[i]
        step()
        if (segment === undefined) continue
        if (segment === DEEP) reach(next, i)
        else if (meet(segment, name, i === 0 || segments[i - 1] === DEEP)) reach(next, i + 1)
      }
      if (next.has(segments.length)) return n
      if (!next.size) break
      at = next
    }
    return -1
  }

  /** Whether `relative`, read from `root`, is left out. `slash`: it was written with a `/`. */
  const matchesRelative = (root: string, relative: string, slash = false): boolean =>
    remembered(pathAnswers, `${root}\0${relative}${slash ? '/' : ''}`, () => {
      const names = relative.split('/').filter((n) => n && n !== '.' && n !== '..')
      /** A line that names a folder wants one: something under it, a `/`, or one on disk. */
      const stands = (n: number): boolean =>
        n < names.length - 1 || slash || isDir(`${root}/${names.slice(0, n + 1).join('/')}`)
      for (const [n, name] of names.entries()) {
        const met = remembered(nameAnswers, name, () => {
          const hits = byName.filter((p) => meets(p.segments[1] as Segment, name, true))
          return hits.some((p) => !p.folder) ? 'any' : hits.length ? 'folder' : 'none'
        })
        if (met === 'any' || (met === 'folder' && stands(n))) return true
      }
      return byPath.some((pattern) => {
        const n = metAt(pattern, names, meets)
        return n >= 0 && (!pattern.folder || stands(n))
      })
    })

  /**
   * Whether an absolute path inside a checkout is left out. It is read from the top of the deepest
   * one, so that the folder a worktree stands in never counts.
   */
  function matchesAbsolute(full: string, slash: boolean): boolean {
    const top = tops.find((root) => full === root || full.startsWith(`${root}/`))
    if (top === undefined || full === top) return false
    const relative = full.slice(top.length + 1).replace(WORKTREE, '')
    return matchesRelative(full.slice(0, full.length - relative.length - 1), relative, slash)
  }

  /** `~`, `$HOME` and `$PWD` written out, in the case the list is read in. */
  const expanded = (word: string, cwd: string): string =>
    fold(
      slashed(word)
        .replace(/^~(?=\/|$)/, context.home)
        .replace(/\$(?:HOME\b|\{HOME\})/g, context.home)
        .replace(/\$(?:PWD\b|\{PWD\})/g, cwd)
    )

  /** The folders a command's relative words are read from: where it starts, each move taken from
   * there on its own, as in a subshell, and the moves taken one after another.
   */
  function basesOf(moves: readonly string[], cwd: string): string[] {
    const starts = [clean(cwd), ...roots]
    const bases = new Set(starts)
    let at = starts[0]
    for (const move of moves) {
      const to = expanded(move, cwd)
      if (to === '-' || to.includes('$')) continue
      const from = (base: string): string => normal(absolute(to) ? to : `${base}/${to}`)
      at = from(at)
      bases.add(at)
      for (const start of starts) bases.add(from(start))
      if (bases.size > BASES_MAX) throw new TooMuch()
    }
    return [...bases]
  }

  /** Whether a glob a reader is handed can reach a file the list names. */
  function reaches(glob: string, bases: readonly string[], cwd: string): boolean {
    const written = expanded(glob, cwd)
    const full = absolute(written) ? [written] : bases.map((base) => `${base}/${written}`)
    return full.some((each) => {
      const whole = normal(each)
      const top = tops.find((root) => whole.startsWith(`${root}/`))
      if (top === undefined) return false
      const relative = whole.slice(top.length + 1).replace(WORKTREE, '')
      const segments = relative.split('/').map((name) => compile(name))
      // A bracket that is not closed cannot be read: in doubt.
      if (segments.some((segment) => !segment)) return true
      const both = (a: Segment, b: Segment): boolean => overlap(a.atoms, b.atoms, step)
      return patterns.some((pattern) => metAt(pattern, segments as Segment[], both) >= 0)
    })
  }

  function names(word: string, bases: readonly string[], cwd: string): boolean {
    const written = expanded(word, cwd)
    const slash = written.endsWith('/')
    const parts = written.split('/')
    const unknown = parts.map((p) => p.includes('$')).lastIndexOf(true)
    // What stands after a variable may be read from the top of the checkout.
    if (unknown >= 0) {
      const rest = normal(parts.slice(unknown + 1).join('/'))
      if (roots.some((root) => matchesRelative(root, rest, slash))) return true
    }
    const read = (full: string): boolean => {
      // Work on a path is work: a long word under many folders counts.
      step(1 + (full.length >> 5))
      return matchesAbsolute(normal(full), slash)
    }
    return absolute(written) ? read(written) : bases.some((base) => read(`${base}/${written}`))
  }

  /** Whether a word is one the list writes out, or a path it matches. */
  const writtenOut = (word: string, bases: readonly string[], cwd: string): boolean =>
    word.includes('/')
      ? names(word, bases, cwd)
      : patterns.some(
          ({ segments }) =>
            segments.length === 2 && !(segments[1] as Segment).wild && names(word, bases, cwd)
        )

  /** `answer`, or `gaveUp` where there is too much to work through. */
  const bounded = <T>(gaveUp: T, answer: () => T): T => {
    steps = 0
    try {
      return answer()
    } catch (err) {
      if (err instanceof TooMuch) return gaveUp
      throw err
    }
  }

  // A command is read once, for what it names and then for what it printed.
  let last: { command: string; named: Named } | null = null
  const read = (command: string): Named => {
    if (last?.command !== command) last = { command, named: namedBy(command, windows) }
    return last.named
  }

  return {
    active,
    all,
    broken,
    steps: () => steps,
    file(gitPath) {
      if (all) return true
      if (!active) return false
      return bounded(true, () =>
        gitNames(gitPath).some((name) => {
          const relative = clean(name).replace(WORKTREE, '')
          return matchesRelative(roots[0] ?? '', relative)
        })
      )
    },
    command(command, cwd) {
      if (all) return 'out'
      if (!active) return 'keep'
      if (command.length > COMMAND_MAX) return 'out'
      return bounded<Verdict>('out', () => {
        const named = read(command)
        const bases = basesOf(named.moves, cwd)
        for (const word of named.words) {
          for (const form of formsOf(word)) if (names(form, bases, cwd)) return 'out'
        }
        for (const word of named.programs) if (writtenOut(word, bases, cwd)) return 'out'
        const untold = named.untold || named.globs.some((glob) => reaches(glob, bases, cwd))
        return untold ? 'no-output' : 'keep'
      })
    },
    shows(full, kept, command, cwd) {
      if (all) return true
      if (!active) return false
      return bounded(true, () => {
        const bases = basesOf(read(command).moves, cwd)
        const seen = new Set<string>()
        const hit = (shown: string, test = names): boolean => {
          const asked = `${test === names}\0${shown}`
          if (seen.has(asked)) return false
          seen.add(asked)
          return gitNames(shown).some(
            // A diff writes `a/` and `b/` before the two names.
            (name) =>
              test(name, bases, cwd) || (/^[ab]\//.test(name) && test(name.slice(2), bases, cwd))
          )
        }
        let named = false
        for (const line of full.split(/\r?\n/)) {
          for (const name of namedOn(line)) {
            named = true
            for (const form of formsOf(name)) if (hit(form)) return true
          }
        }
        // A listing: one name a line, and whatever in it is written as a path.
        for (const line of kept.split(/\r?\n/)) {
          const whole = line.trim().replace(MAGIC, '')
          if (whole && hit(whole)) return true
          for (const token of line.split(TOKEN)) {
            if (token && hit(token, writtenOut)) return true
          }
        }
        if (!hard || !kept.trim()) return false
        return SEARCH_WITHOUT_NAMES.test(command) || (NAMES_FILES.test(command) && !named)
      })
    }
  }
}

// ---- The one read ---------------------------------------------------------------------

/** The top of the checkout a folder is in: the nearest folder up with a `.git`. */
function topOf(folder: string): string | null {
  for (let at = path.resolve(folder); ; at = path.dirname(at)) {
    if (existsSync(path.join(at, '.git'))) return at
    if (path.dirname(at) === at) return null
  }
}

/** The repository's linked worktrees, as git records where each one stands. */
function worktreesOf(checkout: string): string[] {
  const admin = path.join(checkout, '.git', 'worktrees')
  let names: string[]
  try {
    names = readdirSync(admin)
  } catch {
    return []
  }
  return names.flatMap((name) => {
    try {
      const dotGit = readFileSync(path.join(admin, name, 'gitdir'), 'utf8').trim()
      return [path.dirname(path.resolve(admin, name, dotGit))]
    } catch {
      return []
    }
  })
}

const realOr = (p: string): string => {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

/** A file read whole and still: asked again when it changed while being read; else `false`. */
export function readSteady(
  stat: () => { size: number; mtimeMs: number },
  read: () => string
): string | false {
  let before = stat()
  for (let tries = 0; tries < 3; tries++) {
    const text = read()
    const after = stat()
    if (after.size === before.size && after.mtimeMs === before.mtimeMs) return text
    before = after
  }
  return false
}

/** The list of one checkout; null without one, `false` when what is there cannot be read. */
async function listOf(top: string): Promise<{ text: string; caseless: boolean } | null | false> {
  const file = path.join(top, DATA_DIR, IGNORE_FILE)
  try {
    lstatSync(file)
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException
    return code === 'ENOENT' || code === 'ENOTDIR' ? null : false
  }
  try {
    // The memory's own rule: a link git tracks is not followed, a person's own is.
    if (await trackedLink(realpathSync(top), [DATA_DIR, IGNORE_FILE])) return false
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > FILE_MAX_BYTES) return false
    let caseless = false
    try {
      // The same file under its name in capitals: this disk does not tell the two apart.
      caseless = statSync(path.join(top, DATA_DIR, IGNORE_FILE.toUpperCase())).ino === stat.ino
    } catch {
      caseless = false
    }
    const text = readSteady(
      () => statSync(file),
      () => readFileSync(file, 'utf8')
    )
    return text === false ? false : { text, caseless }
  } catch {
    return false
  }
}

const folderAt = (p: string): boolean => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

/**
 * The rules for what runs in `cwd` of a session of `folder`, whose repository's main checkout is
 * `checkout`: the list of the checkout `cwd` is in, else the main one's.
 */
export async function loadCaptureIgnore(
  folder: string,
  checkout: string,
  cwd: string = folder
): Promise<CaptureIgnore> {
  const own = topOf(cwd)
  const session = topOf(folder)
  const top = own ?? session
  const list = (top ? await listOf(top) : null) ?? (await listOf(checkout))
  const roots = [own, session, checkout].filter((r): r is string => r !== null)
  const others = worktreesOf(checkout)
  return createCaptureIgnore(list ? list.text : list, {
    roots: [...roots, ...roots.map(realOr)],
    others: [...others, ...others.map(realOr)],
    isDir: folderAt,
    home: homedir(),
    caseless: list ? list.caseless : false
  })
}
