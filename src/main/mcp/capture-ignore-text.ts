/**
 * How the text of a command and of an output is read for names, for `.harnu/capture-ignore`. No
 * reader here takes time that grows with the square of a line. Pure.
 */

import { posix } from 'node:path'
import { innerCommands, shellParts, type Word } from './command-withhold'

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

// ---- Text that does not say whose it is -------------------------------------------------

/** After a pipe these leave a printed name where it was. */
const KEEPS_NAMES: ReadonlySet<string> = new Set('head tail sort uniq wc less cat tee'.split(' '))
/** What may stand before the program of a simple command. */
const BEFORE_PROGRAM = /^(?:[A-Za-z_]\w*=.*|command|builtin|time|sudo)$/

/** What a command reads of many files. `tail` cuts a diff's header away, not a search's names. */
type Source = 'diff' | 'search' | null

/** The flags with which git prints a diff where it would not. */
const PATCH = /^(?:-p|-u|-up|--patch|--patch-with-stat|--cc|-U\d*|--unified(?:=\d+)?)$/

/** A search over folders, or git printing what files hold. */
function readsFiles(words: readonly Word[], fed: boolean): Source {
  const names = namesOf(words)
  const has = (word: RegExp): boolean => words.some((w) => word.test(w.text))
  if (names.includes('git')) {
    if (has(/^grep$/)) return 'search'
    if (has(/^(?:diff|show)$/)) return 'diff'
    if (has(/^(?:log|stash|reflog|diff-tree|diff-index|diff-files)$/) && has(PATCH)) return 'diff'
    if (has(/^format-patch$/) && has(/^--stdout$/)) return 'diff'
  }
  if (names.some((n) => /^(?:gh)$/.test(n)) && has(/^pr$/) && has(/^diff$/)) return 'diff'
  // Fed by a pipe and not handed names, these search the pipe.
  if (names.some((n) => /^(?:rg|ag|ack)$/.test(n))) {
    return !fed || names.includes('xargs') ? 'search' : null
  }
  const walks =
    names.some((n) => /^[efz]?grep$/.test(n)) &&
    (names.includes('xargs') ||
      has(
        /^(?:-[a-zA-Z]*[rR][a-zA-Z]*|--(?:dereference-)?recursive|(?:--directories=|-d)?recurse)$/
      ))
  return walks ? 'search' : null
}

/** A search told to leave the names out, or to print them in a way that is not read. */
const namesUnread = (words: readonly Word[]): boolean =>
  words.some((w) =>
    /^(?:-[a-zA-Z]*[hzZ][a-zA-Z]*|-[a-zA-Z]*0|--(?:no-?filename|heading|null(?:-data)?|json))$/.test(
      w.text
    )
  ) ||
  (namesOf(words).includes('rg') &&
    words.some((w) => /^(?:-[a-zA-Z]*[Ip][a-zA-Z]*|--pretty)$/.test(w.text)))

/** Of two sources, the one a pipe can take more from. */
const worse = (a: Source, b: Source): Source => (a === 'diff' ? a : (b ?? a))

/** What a command such as `bash -c` runs of those. */
function wrapped(words: readonly Word[], depth: number): Source {
  let source: Source = null
  if (depth >= 4) return source
  for (const inner of innerCommands(words)) {
    const read = shellParts(inner)
    for (const part of read?.parts ?? []) {
      source = worse(source, readsFiles(part, read!.piped.has(part)))
      source = worse(source, wrapped(part, depth + 1))
    }
  }
  return source
}

/**
 * A search or a diff over files whose output does not show whose text it prints: a search told not
 * to name its files as read, or either one piped into a program that can take the names away.
 */
export function losesNames(parts: readonly Word[][], piped: ReadonlySet<Word[]>): boolean {
  let source: Source = null
  for (const words of parts) {
    const fed = piped.has(words as Word[])
    const program = words.find((w) => !BEFORE_PROGRAM.test(w.text))?.text ?? ''
    const keeps = KEEPS_NAMES.has(basename(program))
    if (source && fed && !(keeps && !(source === 'diff' && basename(program) === 'tail'))) {
      return true
    }
    const reads = readsFiles(words, fed)
    if (reads === 'search' && namesUnread(words)) return true
    source = worse(source, worse(reads, wrapped(words, 0)))
  }
  return false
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
}

/** What a command's output is likely to hold, told from the command. */
export const printingOf = (command: string): Printing => ({
  git: /\bgit\b/.test(command),
  search: /\b(?:[efz]?grep|rg|ag|ack)\b/.test(command),
  lister:
    /\b(?:ls|tree|find|fd|du|wc|dir|exa|eza|lsd|ls-files|ls-tree)\b|--name-(?:only|status)\b/.test(
      command
    ),
  status: /\bstatus\b/.test(command)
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
