/**
 * How the text of a command and of an output is read for names, for `.harnu/capture-ignore`. No
 * reader here takes time that grows with the square of a line. Pure.
 */

import { posix } from 'node:path'
import type { Word } from './command-withhold'

const { basename } = posix

// ---- A command's quotes ---------------------------------------------------------------

const ESCAPE = /^(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|([0-7]{1,3})|([\s\S]))/
const LETTERS: Record<string, string> = { n: '\n', t: '\t', r: '\r' }
const HEREDOC = /^<<-?[ \t]*["'\\]?([A-Za-z_]\w*)["']?/

/** `$'…'` and `$"…"` written as the plain quotes they stand for, escapes read. */
export function plainQuotes(command: string): string {
  if (!/\$["']/.test(command)) return command
  let out = ''
  let quote = ''
  /** The closing lines of the heredocs opened on this line. */
  const ends: string[] = []
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (c === '\\' && quote !== "'") {
      out += c + (command[++i] ?? '')
      continue
    }
    if (quote) {
      if (c === quote) quote = ''
    } else if (c === '"' || c === "'") quote = c
    else if (c === '$' && command[i + 1] === '"') continue
    else if (c === '$' && command[i + 1] === "'") {
      let body = ''
      for (i += 2; i < command.length && command[i] !== "'"; i++) {
        const found = command[i] === '\\' ? ESCAPE.exec(command.slice(i + 1, i + 6)) : null
        if (!found) {
          body += command[i]
          continue
        }
        const [all, hex, wide, octal, other] = found
        const code = hex ?? wide ?? octal
        body += code
          ? String.fromCharCode(parseInt(code, octal ? 8 : 16))
          : (LETTERS[other] ?? other)
        i += all.length
      }
      out += `'${body.replace(/'/g, `'\\''`)}'`
      continue
    } else if (c === '<' && command[i + 1] === '<' && command[i + 2] !== '<') {
      const found = HEREDOC.exec(command.slice(i, i + 200))
      if (found) {
        ends.push(found[1])
        out += found[0]
        i += found[0].length - 1
        continue
      }
    } else if (c === '\n') {
      // What a heredoc holds is copied as it is: a quote in it opens nothing.
      for (const end of ends.splice(0)) {
        for (let line = ''; line.trim() !== end && i < command.length - 1;) {
          const stop = command.indexOf('\n', i + 1)
          line = command.slice(i + 1, stop < 0 ? undefined : stop)
          out += command[i] + line
          i += line.length + 1
          if (stop < 0) break
        }
      }
      out += command[i] ?? ''
      continue
    }
    out += c
  }
  return out
}

// ---- Who runs a text --------------------------------------------------------------------

/** Handed a text, these run it. */
const SHELL = /^(?:(?:ba|da|z|k|a|fi)?sh|ssh|eval|watch|powershell|pwsh|cmd)(?:\.exe)?$/
/** And these, with `-c`. */
const RUNS_WITH_C: ReadonlySet<string> = new Set(['script', 'su', 'flock'])
/** What git prints files with. */
const GIT_READS: ReadonlySet<string> = new Set(
  'show blame annotate diff grep log cat-file'.split(' ')
)

const namesOf = (words: readonly Word[]): string[] => words.map((w) => basename(w.text))

/** Whether a command hands a text to something that runs it. */
export const runsText = (parts: readonly Word[][]): boolean =>
  parts.some((words) => {
    const names = namesOf(words)
    return (
      names.some((n) => SHELL.test(n)) ||
      (names.some((n) => RUNS_WITH_C.has(n)) && names.some((n) => /^-[a-z]*c$/.test(n))) ||
      (names.includes('env') && names.some((n) => n === '-S' || n === '--split-string'))
    )
  })

/** What prints a file's text and not its name. */
const PRINTS: ReadonlySet<string> = new Set(
  'cat tac head tail sed awk gawk nl less more strings xxd od base64 jq yq'.split(' ')
)

/** It may print any file: a git reader handed a variable, a printer handed names by another. */
export const handedUnseen = (words: readonly Word[]): boolean => {
  const names = namesOf(words)
  const fed =
    names.includes('xargs') || (names.includes('fd') && words.some((w) => /^-[xX]$/.test(w.text)))
  return (
    (fed && names.some((n) => PRINTS.has(n))) ||
    (words.some((w) => w.expands) &&
      names.includes('git') &&
      words.some((w) => GIT_READS.has(w.text)))
  )
}

// ---- An output's names ------------------------------------------------------------------

/** The bytes git writes as octal, outside ASCII, read back. */
export const unoctal = (text: string): string =>
  text.replace(/(?:\\[0-7]{3})+/g, (run) =>
    Buffer.from(
      run
        .split('\\')
        .slice(1)
        .map((byte) => parseInt(byte, 8))
    ).toString('utf8')
  )

/** A git path as it is: out of its quotes, and both names of a rename. */
export function gitNames(written: string): string[] {
  const unquoted = (name: string): string =>
    name.startsWith('"') && name.endsWith('"')
      ? unoctal(name.slice(1, -1)).replace(/\\(.)/g, '$1')
      : name
  if (!written.includes(' => ')) return [unquoted(written)]
  const braced = /^([^{]*)\{(.*) => (.*)\}([^}]*)$/.exec(written)
  const names = braced
    ? [braced[1] + braced[2] + braced[4], braced[1] + braced[3] + braced[4]]
    : written.split(' => ')
  return [written, ...names].map(unquoted)
}

export interface Printing {
  git: boolean
  search: boolean
  /** It prints names of files, one a line. */
  lister: boolean
  status: boolean
  /** A search told to leave the names out. */
  nameless: boolean
}

/** The simple commands that search and leave the file names out, each gone over once. */
const nameless = (command: string): string[] =>
  command.split(/[|;&\n]/).filter((part) => {
    const at = part.search(/\b(?:[efz]?grep|rg|ag|ack)\b/)
    if (at < 0) return false
    const flags = part.slice(at)
    return (
      /\s(?:-[a-zA-Z]*h|--no-?filename\b)/.test(flags) ||
      (/^rg\b/.test(flags) && /\s-[a-zA-Z]*I/.test(flags))
    )
  })

/** Flags whose value is the next word. */
const VALUED = /^(?:-[efgtABCm]|--(?:regexp|file|glob|type|include|exclude|exclude-dir))$/

/**
 * A search that names no file and walks a tree may print any file's text. The tree matters where it
 * is the whole checkout, or a folder a line of the list starts from.
 */
export function walksUnnamed(command: string, tops: readonly string[]): boolean {
  const plain = command.replace(/(["'])[^"'\n]*[\s|;&][^"'\n]*\1/g, 'Q')
  return nameless(plain).some((part) => {
    if (!/\b(?:rg|ag|ack|xargs|git\s+grep)\b|\s(?:-[a-zA-Z]*[rR]|--recursive\b)/.test(part)) {
      return false
    }
    const at = part.search(/\b(?:[efz]?grep|rg|ag|ack)\b/)
    const words = part.slice(at).replace(/["']/g, '').trim().split(/\s+/).slice(1)
    const operands = words.filter((w, i) => !/^-|[<>]/.test(w) && !VALUED.test(words[i - 1] ?? ''))
    // The first is the pattern, unless a flag gave it.
    const folders = operands.slice(words.some((w) => /^-[ef]$/.test(w)) ? 0 : 1)
    return (
      !folders.length ||
      folders.some((folder) => {
        const f = folder.replace(/^(?:\.\/)+/, '')
        return !f || /^(?:\.$|\.\.|[/~$])/.test(f) || tops.includes(f.split('/')[0])
      })
    )
  })
}

/** What a command's output is likely to hold, told from the command. */
export const printingOf = (command: string): Printing => ({
  git: /\bgit\b/.test(command),
  search: /\b(?:[efz]?grep|rg|ag|ack)\b/.test(command),
  lister:
    /\b(?:ls|tree|find|fd|du|wc|dir|exa|eza|lsd|ls-files|ls-tree)\b|--name-(?:only|status)\b/.test(
      command
    ),
  status: /\bstatus\b/.test(command),
  nameless: nameless(command).length > 0
})

type Shape = [RegExp, ((printing: Printing) => boolean)?]

/** The places of a line where a path stands, each with the commands it holds for. */
const SHAPES: readonly Shape[] = [
  [/^diff --(?:git|cc|combined) (.+)$/],
  [/^(?:--- |\+\+\+ |rename (?:from|to) |copy (?:from|to) |==> )(.+?)(?:\t.*| <==)?$/],
  // `name:<line>:` of a search, `name-<line>-` around it, and `name:` before its line.
  [/^(.+?):\d+:/],
  [/^(.+?)[:-]\d+[:-]/, (p) => p.search],
  [/^([^:]+):/, (p) => p.search],
  // `--stat`, the two kinds of status, `ls -l`, `tree` and `wc`.
  [/^ (.+?)\s+\|\s+(?:\d+|Bin)\b/],
  [/^[ MADRCTU?!]{2} (.+)$/, (p) => p.status],
  [/^\s+(?:modified|new file|deleted|renamed|copied|both modified|typechange):\s+(.+)$/],
  [/^[-dlbcsp][-rwxsStT]{9}[.+@]?\s+\d+(?:\s+\S+){6}\s+(.+)$/],
  [/^[\s│|]*(?:├──|└──|\|--|`--)\s+(.+)$/],
  [/^\s*\d+\s+(.+)$/, (p) => p.lister]
]

/** The paths one line of an output names, read from the line whole. */
export function* namedOn(line: string, printing: Printing): Generator<string> {
  // A long run of blanks is cut, so that no shape goes back over it again and again.
  const short = line.replace(/\s{8,}/g, '        ')
  for (const [shape, holds] of SHAPES) {
    if (holds && !holds(printing)) continue
    const name = shape.exec(short)?.[1]
    if (!name) continue
    yield* name.split(' -> ')
    // The two names of a diff's header.
    if (short.startsWith('diff --')) {
      for (const { index } of name.matchAll(/ b\//g)) {
        yield name.slice(0, index)
        yield name.slice(index + 1)
      }
    }
  }
}

/** Finds any of `names` in a text, with the edge of a path on both sides. */
export function finderOf(names: readonly string[]): ((text: string) => boolean) | null {
  if (!names.length) return null
  const any = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const found = new RegExp(
    `(?<![\\p{L}\\p{N}_.-])(?:${any})(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`,
    'u'
  )
  return (text) => found.test(text)
}
