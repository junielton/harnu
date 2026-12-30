/**
 * Git in a folder a bot can write to (Automations P8 S-3).
 *
 * Harnu runs git with the operator's rights and in no sandbox: for a status, a list of worktrees, a diff, a
 * cleanup. Git runs what a repository's config names (`core.fsmonitor`, a filter, a hook), and a bot can
 * make a repository in any subfolder of its project. So in every folder a bot has worked in, git reads the
 * config of the project itself, which the gate keeps the bot from writing, or it does not run.
 *
 * What git runs is decided from where the files are, never from what a config says at the time: a bot can
 * change a file between a look and a use. Folders no bot has worked in are not touched. Electron-free.
 */
import { promises as fs, type Stats } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import * as path from 'node:path'
import { NOT_A_LINK, readPlain } from '../plain-file'
import { runFile, setCommandGuard, type GuardedCommand, type RunFileOptions } from '../spawn-runner'
import { nearestReal, staysIn } from './files'

/** Wins over every config file. */
const FLAGS: readonly (readonly [string, string])[] = [
  ['core.fsmonitor', 'false'],
  ['safe.bareRepository', 'explicit'],
  ['push.recurseSubmodules', 'no']
]
const NO_HOOKS = ['core.hooksPath', '/dev/null'] as const
/** What may stand in the config of a linked worktree, which the gate does not keep a bot from writing. */
const WORKTREE_KEYS = /^(core\.(bare|worktree|sparsecheckout|sparsecheckoutcone)|index\.sparse)$/i

/** A folder a bot has worked in, by its real path. */
interface Entry {
  at: string
  /** No bot ever wrote `<at>/.git/config` or its hooks: the repository was there first, and the gate keeps them. */
  git?: true
  /** The same for the cards in `<at>/.harnu/memory`. */
  cards?: true
}

let file: string | null = null
let tmpDirs: string[] = []
let entries: Promise<Entry[]> | null = null

const within = (root: string, p: string): boolean => p === root || p.startsWith(root + path.sep)
const lstat = (p: string): Promise<Stats | null> => fs.lstat(p).catch(() => null)
const no = (at: string, why: string): Error =>
  Object.assign(new Error(`git was not run in ${at}: a bot can write there, and ${why}`), {
    code: 'BOT_CAN_WRITE',
    stdout: '',
    stderr: ''
  })

async function read(from: string): Promise<Entry[]> {
  let text: string
  try {
    text = await fs.readFile(from, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw e
  }
  return text.split('\n').flatMap((l) => (l ? [JSON.parse(l) as Entry] : []))
}

/** Guard every git Harnu runs from here on. The folders are kept in `userData`, one JSON object a line. */
export function installGitGuard(userData: string, opts: { tmpDirs?: string[] } = {}): void {
  const at = path.join(userData, 'bot-folders')
  if (at !== file || opts.tmpDirs) {
    file = at
    entries = null
    tmpDirs = opts.tmpDirs ?? [tmpdir(), '/tmp', '/var/tmp']
  }
  setCommandGuard(guard)
}

async function known(): Promise<Entry[]> {
  if (!file) return []
  entries ??= read(file).catch((e) => {
    entries = null // the next git reads it again
    throw e
  })
  return entries
}
/** Every folder a bot has worked in, by its real path. Asked after {@link installGitGuard}. */
export const botFolders = async (): Promise<string[]> => (await known()).map((e) => e.at)
const under = (all: readonly Entry[], p: string): boolean => all.some((e) => within(e.at, p))

/** What a bot's session is about to work in. Real paths. */
export interface BotWork {
  workFolder: string
  home: string
  mainCheckout?: string
  worktrees: readonly string[]
  gitDir?: string
}

/** Told before the session starts. A folder stays guarded for good: what a bot planted outlives it. */
export async function recordBotWork(work: BotWork): Promise<void> {
  if (!file) throw new Error('the git guard is not installed')
  const all = await known()
  const { mainCheckout, workFolder, gitDir } = work
  const more: Entry[] = []
  // One already inside another was open to a bot before, so nothing in it can be vouched for.
  const add = (at: string | undefined, kept: boolean): void => {
    if (!at || at === gitDir || under([...all, ...more], at)) return
    const git = kept && gitDir === path.join(at, '.git')
    more.push({ at, ...(git ? { git } : {}), ...(kept ? { cards: true as const } : {}) })
  }
  add(mainCheckout, true)
  add(workFolder, true)
  for (const p of [...work.worktrees, work.home]) add(p, false)
  if (more.length === 0) return
  await fs.appendFile(file, more.map((e) => `${JSON.stringify(e)}\n`).join(''), { mode: 0o600 })
  all.push(...more)
}

/** The folder is vouched for, and no wider one was opened to a bot since. */
const kept = (all: readonly Entry[], at: string, what: 'git' | 'cards'): boolean =>
  all.some((e) => e.at === at && e[what]) && !all.some((e) => e.at !== at && within(e.at, at))

/** Whether a bot has worked in `folder` or above it, so that what stands there may be its own. */
export async function isBotFolder(folder: string): Promise<boolean> {
  const all = await known()
  return all.length > 0 && under(all, await nearestReal(folder))
}

/** Whether a bot can write card files in `memoryDir` by itself, with no mark that it did. */
export async function botCanWriteCards(memoryDir: string): Promise<boolean> {
  const all = await known()
  if (all.length === 0) return false
  const root = path.resolve(memoryDir, '..', '..')
  const [at, realRoot] = [await nearestReal(memoryDir), await nearestReal(root)]
  if (!under(all, at) && !under(all, realRoot)) return false
  const usual = path.resolve(memoryDir) === path.join(root, '.harnu', 'memory')
  return !(usual && kept(all, realRoot, 'cards') && (await staysIn(root, memoryDir)))
}

interface Repo {
  /** The folder with the `.git`, spelled as the caller spelled it. */
  top: string
  /** The same, real. */
  at: string
  /** What git calls its git folder. */
  gitDir: string
  /** Where the config is. */
  common: string
  linked: boolean
}

/** The repository git would find from `dir`, as git looks for it, without running it. */
async function find(dir: string): Promise<Repo | null> {
  const real = await nearestReal(dir)
  for (let at = real; ; at = path.dirname(at)) {
    const dot = path.join(at, '.git')
    const is = await lstat(dot)
    if (is) {
      const rest = path.relative(at, real)
      const asked = path.resolve(dir)
      const top =
        rest === ''
          ? asked
          : asked.endsWith(path.sep + rest)
            ? asked.slice(0, -rest.length - 1)
            : at
      if (is.isDirectory()) return { top, at, gitDir: dot, common: dot, linked: false }
      let target = await nearestReal(dot)
      if (is.isFile()) {
        const named = /^gitdir: (.+?)\r?\n?$/.exec(await readPlain(dot, NOT_A_LINK).catch(() => ''))
        if (!named) return { top, at, gitDir: dot, common: dot, linked: false }
        target = await nearestReal(path.resolve(at, named[1]))
      }
      const main = path.dirname(path.dirname(target))
      const linked = path.basename(path.dirname(target)) === 'worktrees'
      return { top, at, gitDir: target, common: linked ? main : target, linked }
    }
    if (path.dirname(at) === at) return null
  }
}

/**
 * Whether the repository whose common git folder is `gitDir` (a real path) is the one of `folder`. A `.git` can name
 * any repository, and a bot can write one. So it counts only when it is that git folder itself, or when the git
 * folder names it back: a worktree in its `gitdir`, a submodule in `core.worktree`. One that `git init
 * --separate-git-dir` keeps apart names nothing back. False when it cannot be told.
 */
export async function isRepoOf(folder: string, gitDir: string): Promise<boolean> {
  const repo = await find(folder)
  if (!repo || repo.common !== gitDir) return false
  // A bot that takes the `.git` of its folder away gets the repository above, a home folder kept in git for example.
  const all = await known()
  if (repo.at !== folder && under(all, folder) && !under(all, repo.at)) return false
  if (repo.gitDir === path.join(repo.at, '.git')) return true
  if (repo.linked) {
    const back = (await readPlain(path.join(repo.gitDir, 'gitdir'))).trim()
    const dot = path.resolve(repo.gitDir, back)
    return path.basename(dot) === '.git' && (await nearestReal(path.dirname(dot))) === repo.at
  }
  const config = path.join(gitDir, 'config')
  const args = ['config', '--file', config, '--no-includes', '--get', 'core.worktree']
  const { stdout } = await runFile('git', args, { unguarded: true, timeout: 10_000 })
  return (await nearestReal(path.resolve(gitDir, stdout.replace(/\r?\n$/, '')))) === repo.at
}

/**
 * Whether git tracks the link at `link`: a bot can have committed it, and the operator taken it in with a pull. True
 * also when git cannot tell, or when a bot could have changed what git says.
 *
 * Every repository above the link is asked, not only the first: when a commit turns a submodule into a plain folder, a
 * pull leaves the submodule's `.git` there, and that one does not know the link.
 */
export async function isTracked(link: string): Promise<boolean> {
  // Not the way git looks for it: a commit can hold a folder that looks like a git folder, but no `.git`.
  let repo = await find(path.dirname(link))
  while (repo) {
    if (await tracks(repo, link)) return true
    const above = path.dirname(repo.at)
    repo = above === repo.at ? null : await find(above)
  }
  return false
}

async function tracks(repo: Repo, link: string): Promise<boolean> {
  const all = await known()
  if (under(all, repo.at) || under(all, repo.common)) return true
  try {
    const where = [`--git-dir=${path.join(repo.at, '.git')}`, `--work-tree=${repo.at}`]
    const { stdout } = await runFile(
      'git',
      [...FLAGS.flatMap(([k, v]) => ['-c', `${k}=${v}`]), ...where, 'ls-files', '-s', '-z'],
      { cwd: repo.at, unguarded: true, timeout: 30_000, maxBuffer: 1 << 28 }
    )
    // By what it is, not by its name: a disk can take other capitals or accents for the same name.
    const is = await fs.lstat(link, { bigint: true })
    for (const entry of stdout.split('\0')) {
      if (!entry.startsWith('120000 ')) continue
      const at = path.join(repo.at, entry.slice(entry.indexOf('\t') + 1))
      const same = await fs.lstat(at, { bigint: true }).catch(() => null)
      if (same?.dev === is.dev && same.ino === is.ino) return true
    }
    return false
  } catch {
    return true
  }
}

/** The paths a config includes. The gate keeps `config` itself from the bot, so this cannot change under us. */
async function included(config: string): Promise<string[]> {
  const text = await fs.readFile(config, 'utf8').catch(() => '')
  if (!/\[\s*include/i.test(text)) return []
  const args = [
    'config',
    '--file',
    config,
    '--no-includes',
    '-z',
    '--get-regexp',
    '^include(if\\..*)?\\.path$'
  ]
  const { stdout } = await runFile('git', args, { unguarded: true }).catch((e) => {
    if (e.code === 1) return { stdout: '' } // no such key: the word stands in a comment
    throw e
  })
  return stdout.split('\0').flatMap((entry) => {
    const p = entry.slice(entry.indexOf('\n') + 1)
    if (!p) return []
    return [path.resolve(path.dirname(config), p.replace(/^~(?=\/)/, homedir()))]
  })
}

/** Where the command runs: its `cwd`, moved by each `-C`. And where its subcommand is in `args`. */
function placeOf(args: readonly string[], cwd: string): { dir: string; sub: number } {
  let dir = cwd
  let i = 0
  for (; i < args.length && args[i].startsWith('-'); i++) {
    if (args[i] === '-C') dir = path.resolve(dir, args[i + 1] ?? '')
    if (args[i] === '-C' || args[i] === '-c') i++
  }
  return { dir, sub: i }
}

async function guard(
  command: string,
  args: readonly string[],
  opts: Pick<RunFileOptions, 'cwd' | 'env' | 'hooks'>
): Promise<GuardedCommand | null> {
  // `gh` asks git about the folder it runs in.
  if (command !== 'git' && command !== 'gh') return null
  const all = await known()
  if (all.length === 0) return null
  const roots = all.map((e) => e.at)
  const cwd = opts.cwd ?? process.cwd()
  const { dir, sub } = command === 'git' ? placeOf(args, cwd) : { dir: cwd, sub: 0 }
  const writable = (p: string): boolean => under(all, p)
  const inTmp = async (p: string): Promise<boolean> =>
    (await Promise.all(tmpDirs.map(nearestReal))).some((t) => within(t, p))

  const repo = await find(dir)
  if (!repo) return writable(await nearestReal(dir)) ? withFlags(args, opts) : null

  if (!writable(repo.at) && !writable(repo.common)) {
    // A bot can add any folder to the list of its project's worktrees, one it made in a tmp folder too.
    if (!(await inTmp(repo.at)) || !(await listed(repo.at, roots))) return null
    throw no(repo.at, 'its project lists it as a worktree, which it is not')
  }

  // The project's own .git, which the gate protects, or one where no bot can write.
  const own =
    path.basename(repo.common) === '.git' &&
    kept(all, path.dirname(repo.common), 'git') &&
    (await lstat(repo.common))?.isDirectory() === true
  if (!own && (writable(repo.common) || (await inTmp(repo.common))))
    throw no(repo.at, 'it could have made that repository')

  const config = path.join(repo.common, 'config')
  for (const p of await included(config)) {
    const real = await nearestReal(p)
    if (writable(real) || (await inTmp(real))) throw no(repo.at, `its config includes ${p}`)
  }
  if (repo.linked) await checkWorktreeConfig(repo, config)

  const out = [...args]
  const verb = command === 'git' ? args[sub] : undefined
  // Git looks into a submodule with the submodule's own config, and no config can stop it.
  if (verb === 'status' || verb === 'diff') out.splice(sub + 1, 0, '--ignore-submodules=dirty')
  if (verb === 'fetch') out.splice(sub + 1, 0, '--no-recurse-submodules')
  const done = withFlags(
    out,
    opts,
    repo.linked || repo.gitDir !== path.join(repo.at, '.git')
      ? repo.common
      : path.join(repo.top, '.git')
  )
  if (verb === 'add') {
    const { stdout } = await runFile('git', [...args.slice(0, sub), 'ls-files', '-s'], {
      ...opts,
      env: done.env,
      maxBuffer: 1 << 28,
      unguarded: true
    })
    if (/^160000 /m.test(stdout)) throw no(repo.at, 'it has a submodule')
  }
  return done
}

/** Whether a project of `roots` lists `at` as one of its worktrees. */
async function listed(at: string, roots: readonly string[]): Promise<boolean> {
  for (const root of roots) {
    const all = path.join(root, '.git', 'worktrees')
    for (const name of await fs.readdir(all).catch(() => [])) {
      const text = await readPlain(path.join(all, name, 'gitdir')).catch(() => '')
      if (!text.trim()) continue
      const place = path.dirname(path.resolve(all, name, text.trim()))
      if ((await nearestReal(place).catch(() => '')) === at) return true
    }
  }
  return false
}

/** With `extensions.worktreeConfig`, a linked worktree has a config of its own, where a bot can write. */
async function checkWorktreeConfig(repo: Repo, config: string): Promise<void> {
  if (!/worktreeconfig/i.test(await fs.readFile(config, 'utf8').catch(() => ''))) return
  const own = path.join(repo.gitDir, 'config.worktree')
  const is = await lstat(own)
  if (!is) return
  // Git would wait for a pipe. One that comes after this look ends with the time.
  if (!is.isFile()) throw no(repo.at, 'the config of the worktree is no plain file')
  const args = ['config', '--file', own, '--no-includes', '-z', '--name-only', '--list']
  const { stdout } = await runFile('git', args, { unguarded: true, timeout: 10_000 })
  if (stdout.split('\0').some((key) => key && !WORKTREE_KEYS.test(key)))
    throw no(repo.at, 'the worktree has a config of its own')
}

function withFlags(
  args: readonly string[],
  opts: Pick<RunFileOptions, 'env' | 'hooks'>,
  common?: string
): GuardedCommand {
  const env = { ...(opts.env ?? process.env) }
  let n = Number(env.GIT_CONFIG_COUNT ?? 0) || 0
  for (const [key, value] of opts.hooks ? FLAGS : [...FLAGS, NO_HOOKS]) {
    env[`GIT_CONFIG_KEY_${n}`] = key
    env[`GIT_CONFIG_VALUE_${n}`] = value
    n++
  }
  env.GIT_CONFIG_COUNT = String(n)
  if (common) env.GIT_COMMON_DIR = common
  return { args: [...args], env }
}
