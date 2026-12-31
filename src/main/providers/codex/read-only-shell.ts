/**
 * Whether a shell command only reads (T545 F6): what an armed Codex session may still run itself, so
 * it can look at the repo as `docs/harnu-orchestrator.md` says. An allowlist, in both steps: text this
 * file cannot split for certain is refused, and so is a program, a subcommand or an option it does not
 * know. A command that writes is fine when every place it writes to is allowed.
 *
 * Codex runs the text with the operator's own shell (sh, bash, zsh or fish), so what these read in
 * different ways is refused: substitutions, subshells, here-documents, brace lists, glob qualifiers.
 *
 * It keeps an orchestrator from drifting into the work, like the guard it is part of. It is no sandbox.
 */
import { resolve } from 'node:path'

export interface ShellRules {
  /** The folder the command runs in. Undefined: a relative place to write to is refused. */
  cwd: string | undefined
  /** An absolute path the command may write to. */
  mayWrite(path: string): boolean
}

interface Command {
  words: string[]
  /** The targets of its redirects that write. */
  writes: string[]
}

/** The text split into its commands, or null when it holds anything not read for certain. */
function split(text: string): Command[] | null {
  const commands: Command[] = []
  let cmd: Command = { words: [], writes: [] }
  let word: string | null = null
  /** What the next word is, after a redirect. */
  let target: 'write' | 'read' | null = null

  const endWord = (): void => {
    if (word === null) return
    if (target === 'write') cmd.writes.push(word)
    else if (target === null) cmd.words.push(word)
    target = null
    word = null
  }
  /** False where a separator has no command before it. */
  const endCommand = (mayBeEmpty: boolean): boolean => {
    endWord()
    if (target !== null) return false
    if (cmd.words.length === 0) return mayBeEmpty && cmd.writes.length === 0
    commands.push(cmd)
    cmd = { words: [], writes: [] }
    return true
  }
  /** `$NAME` or `${NAME}` at `i`: its length. Any other `$` that stands for something: null. */
  const variable = (i: number): number | null => {
    const m = /^\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})/.exec(text.slice(i, i + 200))
    if (m && !/^[[(:]/.test(text.slice(i + m[0].length, i + m[0].length + 1))) return m[0].length
    return null
  }

  for (let i = 0; i < text.length;) {
    const c = text[i]
    const next = text[i + 1]
    if (c === ' ' || c === '\t') {
      endWord()
      i++
    } else if (c < ' ' && c !== '\n') {
      return null
    } else if (c === "'") {
      const end = text.indexOf("'", i + 1)
      // fish reads a backslash before the quote as part of the text.
      if (end < 0 || text[end - 1] === '\\') return null
      word = (word ?? '') + text.slice(i + 1, end)
      i = end + 1
    } else if (c === '"') {
      word ??= ''
      for (i++; text[i] !== '"';) {
        if (i >= text.length || text[i] === '`') return null
        if (text[i] === '\\') {
          if (i + 1 >= text.length) return null
          // Before any other character the backslash stays.
          if (text[i + 1] !== '\n')
            word += /["\\$`]/.test(text[i + 1]) ? text[i + 1] : text.slice(i, i + 2)
          i += 2
        } else if (text[i] === '$') {
          const n = variable(i)
          if (n === null) return null
          word += text.slice(i, i + n)
          i += n
        } else word += text[i++]
      }
      i++
    } else if (c === '\\') {
      if (next === undefined) return null
      if (next !== '\n') word = (word ?? '') + next
      i += 2
    } else if (c === '$') {
      const n = variable(i)
      if (n === null) return null
      word = (word ?? '') + text.slice(i, i + n)
      i += n
    } else if (c === '`' || c === '(' || c === ')') {
      return null
    } else if (c === '{') {
      // `stash@{0}` is a plain word; `{a,b}` and `{1..3}` are lists.
      const m = /^\{[\w-]+\}/.exec(text.slice(i, i + 80))
      if (!m || word === null) return null
      word += m[0]
      i += m[0].length
    } else if (c === '}' || (c === '#' && word === null)) {
      return null
    } else if (c === '\n' || c === ';') {
      if (!endCommand(c === '\n')) return null
      i++
    } else if (c === '|') {
      if (next === '&' || !endCommand(false)) return null
      i += next === '|' ? 2 : 1
    } else if (c === '&') {
      if (next === '&') {
        if (!endCommand(false)) return null
        i += 2
      } else if (next === '>') {
        endWord()
        i++
      } else return null
    } else if (c === '<') {
      if (/^[<>&(]/.test(next ?? '')) return null
      endWord()
      if (target !== null) return null
      target = 'read'
      i++
    } else if (c === '>') {
      // A number right before it is a file descriptor, not a word.
      if (word !== null && /^\d$/.test(word)) word = null
      endWord()
      if (target !== null) return null
      const m = /^>(?:&([\d-])(?![^\s;|&<>])|>|\|)?/.exec(text.slice(i, i + 4)) as RegExpExecArray
      i += m[0].length
      if (m[1] === undefined) {
        if (/^[&(!>|]/.test(text[i] ?? '')) return null
        target = 'write'
      }
    } else {
      word = (word ?? '') + c
      i++
    }
  }
  return endCommand(true) && commands.length > 0 ? commands : null
}

const isOption = (w: string): boolean => w.startsWith('-') && w !== '-' && w !== '--'
const operands = (args: string[]): string[] => args.filter((a) => !isOption(a) && a !== '--')

/** One rule per program: whether it only reads with these arguments. */
type Rule = (args: string[]) => boolean
const always: Rule = () => true
/** None of its options may match. */
const without =
  (bad: RegExp): Rule =>
  (args) =>
    !args.some((a) => bad.test(a))
/** Every option is one of these, and there is no other argument. */
const listing =
  (options: RegExp): Rule =>
  (args) =>
    args.every((a) => options.test(a))

/** Options that write a file, or run a program, with any git command that has them. */
const GIT_BAD = /^(-[a-zA-Z]*O|--ou(?!rs)|--op|--ext|--textconv|--filters|--exec|--upload)/

const GIT: Record<string, Rule> = {
  status: always,
  log: always,
  diff: always,
  show: always,
  blame: always,
  grep: always,
  shortlog: always,
  describe: always,
  'cat-file': always,
  'diff-tree': always,
  'for-each-ref': always,
  'ls-files': always,
  'ls-tree': always,
  'merge-base': always,
  'name-rev': always,
  'rev-list': always,
  'rev-parse': always,
  'show-ref': always,
  branch: listing(
    /^(-[arv]+|--(all|remotes|list|show-current|verbose|merged|no-merged|sort=.*|format=.*))$/
  ),
  tag: listing(/^(-l|--list|--sort=.*)$/),
  remote: (args) => args.length === 0 || args[0] === 'get-url' || args.join() === '-v',
  stash: (args) => args[0] === 'list' || args[0] === 'show',
  worktree: (args) => args[0] === 'list',
  reflog: without(/^(expire|delete|drop|write)$/),
  config: (args) => /^(--get|--get-all|--list|-l)$/.test(args[0] ?? '')
}

function git(args: string[]): boolean {
  let i = 0
  for (; isOption(args[i] ?? ''); i++) {
    if (args[i] === '-C') i++
    else if (args[i] !== '--no-pager') return false
  }
  const rest = args.slice(i + 1)
  const rule = Object.hasOwn(GIT, args[i] ?? '') ? GIT[args[i]] : undefined
  return rule !== undefined && rule(rest) && without(GIT_BAD)(rest)
}

const GH: Record<string, RegExp> = {
  pr: /^(view|list|status|checks|diff)$/,
  issue: /^(view|list|status)$/,
  run: /^(view|list)$/,
  release: /^(view|list)$/,
  repo: /^(view|list)$/
}

/** `sed -n` with addresses to print, such as `1,200p`: the only form with no write or run command. */
function sed(args: string[]): boolean {
  const [flag, program, ...files] = args
  return (
    flag === '-n' &&
    /^(\d+|\$)(,(\d+|\$))?p(;(\d+|\$)(,(\d+|\$))?p)*$/.test(program ?? '') &&
    !files.some(isOption)
  )
}

const READERS: Record<string, Rule> = {
  ...Object.fromEntries(
    [
      'basename cat cd cksum cmp comm cut diff dirname du df echo egrep fgrep grep head hexdump id jq',
      'ls md5 md5sum nl od ps pwd readlink realpath sha256sum shasum stat strings tail tr true false',
      'type uname wc which whoami'
    ]
      .join(' ')
      .split(' ')
      .map((name) => [name, always])
  ),
  command: (args) => args[0] === '-v' || args[0] === '-V',
  date: (args) => args.every((a) => a === '-u' || a.startsWith('+')),
  file: without(/^(-[a-zA-Z]*C|--co)/),
  find: without(/^-(exec|ok|delete|fprint|fls)/),
  gh: (args) => Object.hasOwn(GH, args[0] ?? '') && GH[args[0]].test(args[1] ?? ''),
  git,
  rg: without(/^--(pre|hostname-bin)/),
  sed,
  sort: without(/^(-[a-zA-Z]*o|--o|--co)/),
  tree: without(/^(-[a-zA-Z]*o|--output)/),
  uniq: (args) => operands(args).length < 2
}

/** Programs that write to the places they name: those places, or null when that is not certain. */
const WRITERS: Record<string, (args: string[]) => string[] | null> = {
  mkdir: operands,
  touch: operands,
  tee: operands,
  rm: operands,
  mv: operands,
  cp: (args) => (operands(args).length > 1 ? operands(args).slice(-1) : null)
}

/** Whether every command in `text` only reads, or writes where it may. */
export function onlyReads(text: string, rules: ShellRules): boolean {
  const commands = split(text)
  if (commands === null) return false
  // After a `cd` a relative path means a place only the shell knows.
  let cwd = rules.cwd
  const mayWrite = (target: string): boolean => {
    if (target === '/dev/null') return true
    // The shell makes another path of these.
    if (target === '' || /[*?[\]{}~$^=!#\\\n]/.test(target)) return false
    if (!target.startsWith('/') && cwd === undefined) return false
    return rules.mayWrite(resolve(cwd ?? '/', target))
  }
  return commands.every(({ words, writes }) => {
    if (!writes.every(mayWrite)) return false
    const name = words[0].replace(/^(\/usr)?\/bin\//, '')
    const args = words.slice(1)
    if (name === 'cd') cwd = undefined
    if (Object.hasOwn(READERS, name)) return READERS[name](args)
    if (!Object.hasOwn(WRITERS, name)) return false
    const simple = args.filter(isOption).every((o) => /^-[a-su-zA-Z]+$/.test(o))
    const places = WRITERS[name](args)
    return (
      simple &&
      !args.includes('--') &&
      places !== null &&
      places.length > 0 &&
      places.every(mayWrite)
    )
  })
}
