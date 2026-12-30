/**
 * `.harnu/capture-ignore`: the paths a project leaves out of its memory (capture gaps S-7). One
 * glob per line, from the top of the checkout; a worktree without the file reads the main
 * checkout's. The file only ever removes: nothing in it adds to what is captured.
 *
 * A line with no `/` in it names a file or folder at any depth, one with a `/` is read from the
 * top, and what a folder holds goes with it. `*`, `?`, `[…]`, `**` and `{a,b}` are read; blank
 * lines, `#` lines and `!` lines (nothing is taken back in) are not.
 *
 * Where it cannot tell, it leaves more out: a list that cannot be read, or holds a line that is no
 * glob, leaves everything out, and so does a command too long to work through.
 *
 * {@link createCaptureIgnore} is pure. {@link loadCaptureIgnore} is the only thing that reads a
 * disk.
 */

import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { DATA_DIR } from '../data-dir'
import { READERS, shellParts, shownPaths, withKnownValues, type Word } from './command-withhold'
import { within } from './memory-folder-link'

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

/** The list's patterns, each as its segments; null when a line cannot be applied. */
function parse(text: string): (Segment | typeof DEEP)[][] | null {
  const out: (Segment | typeof DEEP)[][] = []
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const written = line.trim()
    if (!written || written.startsWith('#') || written.startsWith('!')) continue
    if (written.length > PATTERN_MAX_CHARS || written.includes('\0')) return null
    const each = braces(written)
    if (!each) return null
    for (const glob of each) {
      const trimmed = glob.replace(/^\.\//, '').replace(/\/+$/, '')
      const names = trimmed.split('/').filter((name) => name && name !== '.')
      if (!names.length || names.includes('..')) return null
      const segments: (Segment | typeof DEEP)[] = trimmed.includes('/') ? [] : [DEEP]
      for (const name of names) {
        const segment = name === DEEP ? DEEP : compile(name)
        if (!segment) return null
        if (segment !== DEEP || segments[segments.length - 1] !== DEEP) segments.push(segment)
      }
      out.push(segments)
      if (out.length > PATTERNS_MAX) return null
    }
  }
  return out
}

class TooMuch extends Error {}

// ---- What a command names -----------------------------------------------------------

/** What a word is split at to find a path inside it: code, `name=path`, `rev:path`, `@path`. */
const BETWEEN = /[\s"'`()<>;|&=,:@]+/
/** Flags that name the folder the rest is read from. */
const FOLDER_FLAG = /^(?:-C|--cwd|--directory|--prefix|--project-directory|--chdir|--workdir)$/
const BEFORE_CD: ReadonlySet<string> = new Set(
  '! { then do else elif if while until builtin command time sudo'.split(' ')
)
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
  /** Everything in the command that may be a path. */
  words: Set<string>
  /** The folders a `cd` or a flag sends it to. */
  moves: string[]
  /** What it reads cannot be told: what it prints is not kept. */
  untold: boolean
  /** The globs a reader of files is handed. */
  globs: string[]
}

function namedBy(command: string): Named {
  const out: Named = { words: new Set(), moves: [], untold: false, globs: [] }
  const split = (text: string): void => {
    for (const piece of text.split(BETWEEN)) {
      if (!piece) continue
      out.words.add(piece)
      // A value joined to a short flag, as in `-Idata/x`.
      if (piece.startsWith('-') && piece.length > 2) out.words.add(piece.slice(2))
    }
  }
  /** Notes what one simple command reads that is not written out. */
  const reads = (words: readonly Word[], at: number): boolean => {
    const reader = words.findIndex((w, i) => {
      const name = path.posix.basename(w.text)
      return READERS.has(name) && (i === at || !SUBCOMMANDS.has(name))
    })
    if (reader < 0) return false
    const rest = words.slice(reader + 1)
    const operands = rest.filter((w) => !w.text.startsWith('-') && w.text !== '[')
    const program = PATTERN_FIRST.has(path.posix.basename(words[reader].text))
    if (program && !rest.some((w) => PATTERN_FLAG.test(w.text))) operands.shift()
    for (const word of operands) {
      if (word.expands || word.text === '{}') out.untold = true
      else if (word.glob) out.globs.push(word.text)
    }
    return true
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
          lost ||= to.text === '-' || to.text.includes('$')
        }
      }
      if (judged && reads(words, at)) reading = true
      for (const [i, word] of words.entries()) {
        const { text } = word
        const to = FOLDER_FLAG.test(text) ? words[i + 1]?.text : /^-C./.test(text) && text.slice(2)
        // `-C 3` counts lines.
        if (to && !/^\d+$/.test(to)) out.moves.push(to)
        for (const one of word.brace ? (braces(text) ?? [text]) : [text]) out.words.add(one)
        split(text)
        // A string with blanks may be a command of its own, as `bash -c` and `ssh` run it.
        if (depth < DEPTH && /\s/.test(text)) takeText(text, depth + 1)
      }
    }
    // A reader after a folder nobody can name.
    if (judged && lost && reading) out.untold = true
  }
  const takeText = (text: string, depth: number): void => {
    split(text)
    const read = shellParts(text)
    if (!read) {
      // Inside a word, an unclosed quote is mostly prose, such as a commit message.
      out.untold ||= depth === 0
      return
    }
    // Where the command sets a variable itself, the paths it then names are written in.
    const known = depth === 0 ? withKnownValues(text) : null
    takeParts(read.parts, depth, !known)
    if (known) takeParts(known, DEPTH, true)
    for (const body of read.text) split(body)
  }
  takeText(command, 0)
  return out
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

const slashed = (p: string): string => (process.platform === 'win32' ? p.replace(/\\/g, '/') : p)
const normal = (p: string): string => path.posix.normalize(slashed(p)).replace(/(.)\/+$/, '$1')
const absolute = (p: string): boolean => p.startsWith('/') || /^[A-Za-z]:\//.test(p)
/** A worktree under the checkout holds the same paths one level down. */
const WORKTREE = /^\.claude\/worktrees\/[^/]+\//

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
  const patterns = typeof text === 'string' ? parse(fold(text)) : text === null ? [] : null
  const all = patterns === null
  const active = all || patterns.length > 0
  const roots = [...new Set(context.roots.map((r) => fold(normal(r))))]
  let steps = 0
  const step = (): void => {
    if (++steps > STEP_BUDGET) throw new TooMuch()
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
  const anyDepth = (p: (Segment | typeof DEEP)[]): boolean => p.length === 2 && p[0] === DEEP
  const byName = (patterns ?? []).filter(anyDepth).map((p) => p[1] as Segment)
  const byPath = (patterns ?? []).filter((p) => !anyDepth(p))
  const nameAnswers = new Map<string, boolean>()
  const pathAnswers = new Map<string, boolean>()
  const remembered = (map: Map<string, boolean>, key: string, ask: () => boolean): boolean => {
    step()
    let answer = map.get(key)
    if (answer === undefined) {
      answer = ask()
      if (map.size >= REMEMBERED_MAX) map.clear()
      map.set(key, answer)
    }
    return answer
  }

  /** Whether the path, or a folder over it, is one the pattern names. */
  function matches(pattern: (Segment | typeof DEEP)[], names: readonly string[]): boolean {
    const reach = (set: Set<number>, at: number): void => {
      set.add(at)
      while (pattern[at] === DEEP) set.add(++at)
    }
    let at = new Set<number>()
    reach(at, 0)
    for (const name of names) {
      const next = new Set<number>()
      for (const i of at) {
        const segment = pattern[i]
        step()
        if (segment === undefined) continue
        if (segment === DEEP) {
          reach(next, i)
          continue
        }
        if (meets(segment, name, i === 0 || pattern[i - 1] === DEEP)) reach(next, i + 1)
      }
      if (next.has(pattern.length)) return true
      if (!next.size) return false
      at = next
    }
    return false
  }

  const matchesRelative = (relative: string): boolean =>
    remembered(pathAnswers, relative, () => {
      const names = relative.split('/').filter((n) => n && n !== '.' && n !== '..')
      if (!names.length) return false
      return (
        names.some((name) =>
          remembered(nameAnswers, name, () => byName.some((segment) => meets(segment, name, true)))
        ) || byPath.some((pattern) => matches(pattern, names))
      )
    })

  /** Whether an absolute path inside one of the checkouts is left out. */
  const matchesAbsolute = (full: string): boolean =>
    roots.some((root) => {
      if (!full.startsWith(`${root}/`)) return false
      const relative = full.slice(root.length + 1)
      return (
        matchesRelative(relative) ||
        (WORKTREE.test(relative) && matchesRelative(relative.replace(WORKTREE, '')))
      )
    })

  /** `~`, `$HOME` and `$PWD` written out, in the case the list is read in. */
  const expanded = (word: string, cwd: string): string =>
    fold(
      slashed(word)
        .replace(/^~(?=\/|$)/, context.home)
        .replace(/\$(?:HOME\b|\{HOME\})/g, context.home)
        .replace(/\$(?:PWD\b|\{PWD\})/g, cwd)
    )

  /**
   * The folders a command's relative words are read from: where it starts, each move taken from
   * there on its own, as in a subshell, and the moves taken one after another.
   */
  function basesOf(moves: readonly string[], cwd: string): string[] {
    const starts = [fold(normal(cwd)), ...roots]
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
      return roots.some((root) => {
        if (!whole.startsWith(`${root}/`)) return false
        const relative = whole.slice(root.length + 1).replace(WORKTREE, '')
        const segments = relative.split('/').map((name) => compile(name))
        // A bracket that is not closed cannot be read: in doubt.
        if (segments.some((segment) => !segment)) return true
        const names = segments as Segment[]
        return patterns!.some((pattern) => crosses(pattern, names))
      })
    })
  }

  /** {@link matches}, where both sides may be globs. */
  function crosses(pattern: (Segment | typeof DEEP)[], names: readonly Segment[]): boolean {
    let at = new Set<number>()
    const reach = (set: Set<number>, i: number): void => {
      set.add(i)
      while (pattern[i] === DEEP) set.add(++i)
    }
    reach(at, 0)
    for (const name of names) {
      const next = new Set<number>()
      for (const i of at) {
        const segment = pattern[i]
        step()
        if (segment === undefined) continue
        if (segment === DEEP) reach(next, i)
        else if (overlap(segment.atoms, name.atoms, step)) reach(next, i + 1)
      }
      if (next.has(pattern.length)) return true
      at = next
    }
    return false
  }

  function names(word: string, bases: readonly string[], cwd: string): boolean {
    step()
    const written = expanded(word, cwd)
    const parts = written.split('/')
    const unknown = parts.map((p) => p.includes('$')).lastIndexOf(true)
    // What stands after a variable may be read from the top of the checkout.
    if (unknown >= 0 && matchesRelative(normal(parts.slice(unknown + 1).join('/')))) return true
    if (absolute(written)) return matchesAbsolute(normal(written))
    return bases.some((base) => matchesAbsolute(normal(`${base}/${written}`)))
  }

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
    if (last?.command !== command) last = { command, named: namedBy(command) }
    return last.named
  }

  return {
    active,
    all,
    steps: () => steps,
    file(gitPath) {
      if (all) return true
      if (!active) return false
      return bounded(true, () =>
        gitNames(gitPath).some((name) => {
          const relative = normal(fold(name))
          return (
            matchesRelative(relative) ||
            (WORKTREE.test(relative) && matchesRelative(relative.replace(WORKTREE, '')))
          )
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
        for (const word of named.words) if (names(word, bases, cwd)) return 'out'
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
        const hit = (shown: string): boolean => {
          if (seen.has(shown)) return false
          seen.add(shown)
          // A diff writes `a/` and `b/` before the two names.
          return (
            names(shown, bases, cwd) || (/^[ab]\//.test(shown) && names(shown.slice(2), bases, cwd))
          )
        }
        for (const shown of shownPaths(full)) if (hit(shown)) return true
        return kept.split(BETWEEN).some((word) => /[./]/.test(word) && hit(word))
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

const realOr = (p: string): string => {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

/** The list of one checkout; null without one, `false` when what is there cannot be read. */
function listOf(top: string, checkout: string): { text: string; caseless: boolean } | null | false {
  const file = path.join(top, DATA_DIR, IGNORE_FILE)
  try {
    lstatSync(file)
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException
    return code === 'ENOENT' || code === 'ENOTDIR' ? null : false
  }
  try {
    const real = realpathSync(file)
    // A link that leads out of the project is not followed.
    if (![top, checkout].some((root) => within(real, realOr(root)))) return false
    const stat = statSync(real)
    if (!stat.isFile() || stat.size > FILE_MAX_BYTES) return false
    let caseless = false
    try {
      // The same file under its name in capitals: this disk does not tell the two apart.
      caseless = statSync(path.join(top, DATA_DIR, IGNORE_FILE.toUpperCase())).ino === stat.ino
    } catch {
      caseless = false
    }
    return { text: readFileSync(real, 'utf8'), caseless }
  } catch {
    return false
  }
}

/**
 * The rules for what runs in `cwd` of a session of `folder`, whose repository's main checkout is
 * `checkout`: the list of the checkout `cwd` is in, else the main one's.
 */
export function loadCaptureIgnore(
  folder: string,
  checkout: string,
  cwd: string = folder
): CaptureIgnore {
  const own = topOf(cwd)
  const session = topOf(folder)
  const top = own ?? session
  const list = (top ? listOf(top, checkout) : null) ?? listOf(checkout, checkout)
  const roots = [own, session, checkout].filter((r): r is string => r !== null)
  return createCaptureIgnore(list ? list.text : list, {
    roots: [...roots, ...roots.map(realOr)],
    home: homedir(),
    caseless: list ? list.caseless : false
  })
}
