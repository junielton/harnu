/**
 * Git in a folder a bot can write to (Automations P8 S-3).
 *
 * Harnu runs git with the operator's rights and in no sandbox: for a status, a list of worktrees, a diff, a
 * cleanup. Git runs what a repository's config names (`core.fsmonitor`, a filter, a hook), and a bot can
 * make a repository in any subfolder of its project. So in every folder a bot has worked in, git reads the
 * config of the project itself, which the gate keeps the bot from writing, or it does not run.
 *
 * What git runs is decided from where the files are, never from what a config says at the time: a bot can
 * change a file between a look and a use. So wherever a bot can write, git is told which repository's config to
 * read, and that there is none when none was found. It never takes a folder for a bare repository there. Folders
 * no bot has worked in are not touched. Electron-free.
 */
import { promises as fs, type Stats } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import * as path from 'node:path'
import { NOT_A_LINK, readPlain } from '../plain-file'
import { runFile, setCommandGuard, type GuardedCommand, type RunFileOptions } from '../spawn-runner'
import { nearestReal, staysIn } from './files'
import { inOneOf, leadsTo, sandboxPlaces } from './network'

type Setting = readonly [key: string, value: string]
// These win over every config file.
const NO_BARE: Setting = ['safe.bareRepository', 'explicit']
const NO_SUBMODULES: readonly Setting[] = [
  ['push.recurseSubmodules', 'no'],
  ['submodule.recurse', 'false']
]
const FLAGS: readonly Setting[] = [['core.fsmonitor', 'false'], NO_BARE, ...NO_SUBMODULES]
const NO_HOOKS: Setting = ['core.hooksPath', '/dev/null']
/** As the common git folder: git then finds no repository at all, also one that comes after the look. */
const NO_REPO = '/dev/null'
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
export const botCanWriteCards = (memoryDir: string): Promise<boolean> =>
  botCanWrite(memoryDir, 'memory')

/** The same for the mission records of the project at `root`. The gate closes both folders, or neither. */
export const botCanWriteMissions = (root: string): Promise<boolean> =>
  botCanWrite(path.join(root, '.harnu', 'missions-v4'), 'missions-v4')

async function botCanWrite(dir: string, name: 'memory' | 'missions-v4'): Promise<boolean> {
  const all = await known()
  if (all.length === 0) return false
  const root = path.resolve(dir, '..', '..')
  const [at, realRoot] = [await nearestReal(dir), await nearestReal(root)]
  if (!under(all, at) && !under(all, realRoot)) return false
  const usual = path.resolve(dir) === path.join(root, '.harnu', name)
  return !(usual && kept(all, realRoot, 'cards') && (await staysIn(root, dir)))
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

/** Whether git takes the folder `at` itself for a git folder, as a bare repository is one. */
async function isGitFolder(at: string): Promise<boolean> {
  const head = await lstat(path.join(at, 'HEAD'))
  if (!head || head.isDirectory()) return false
  const has = async (name: string): Promise<boolean> => !!(await lstat(path.join(at, name)))
  return (await has('commondir')) || ((await has('objects')) && (await has('refs')))
}

/** The repository git would find from `dir`, as git looks for it, without running it. Null for a bare one too. */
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
    if (path.dirname(at) === at || (await isGitFolder(at))) return null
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
  // Where any bot can write besides: a `.git` file in its project can name a git folder there.
  const tmp = [...(await Promise.all(tmpDirs.map(nearestReal))), ...(await sandboxPlaces())]
  const inTmp = (p: string): boolean => tmp.some((t) => within(t, p))

  const real = await nearestReal(dir)
  // A bot can point a link of its own elsewhere after the look.
  const linked = await throughLink(dir, [...roots, ...tmp])
  const open = linked || writable(real)
  const repo = await find(dir)
  const keptIn = async (
    env: NodeJS.ProcessEnv,
    risky: readonly string[]
  ): Promise<GuardedCommand> => {
    const run = { ...opts, env }
    if (args[sub] === 'push')
      for (const p of await pushesTo(args, sub, repo!, run)) {
        const at = await nearestReal(p)
        if (writable(at) || inTmp(at) || (await throughLink(p, [...roots, ...tmp])))
          throw no(repo!.at, `it could have put hooks in ${p}`)
      }
    return { args: await noSubmodules(args, sub, repo!, run, risky), env }
  }
  if (!repo) return open || inTmp(real) ? withFlags(args, opts, NO_REPO) : null

  if (!open && !writable(repo.common)) {
    // A bot can add any folder to the list of its project's worktrees, one it made in a tmp folder too.
    if (inTmp(repo.at) && (await listed(repo.at, roots)))
      throw no(repo.at, 'its project lists it as a worktree, which it is not')
    // The project above a submodule that a bot works in: its own config is the operator's.
    const above = command === 'git' && roots.some((r) => within(repo.at, r))
    const settings = [...(inTmp(real) ? [NO_BARE] : []), ...(above ? NO_SUBMODULES : [])]
    if (settings.length === 0) return null
    const env = withSettings(opts.env, settings)
    return above ? keptIn(env, roots) : { args: [...args], env }
  }

  // The project's own .git, which the gate protects, or one where no bot can write.
  const own =
    path.basename(repo.common) === '.git' &&
    kept(all, path.dirname(repo.common), 'git') &&
    (await lstat(repo.common))?.isDirectory() === true
  if (!own && (writable(repo.common) || inTmp(repo.common)))
    throw no(repo.at, 'it could have made that repository')

  const config = path.join(repo.common, 'config')
  for (const p of await included(config)) {
    const real = await nearestReal(p)
    if (writable(real) || inTmp(real)) throw no(repo.at, `its config includes ${p}`)
  }
  if (repo.linked) await checkWorktreeConfig(repo, config)

  const done = withFlags(
    args,
    opts,
    linked || repo.linked || repo.gitDir !== path.join(repo.at, '.git')
      ? repo.common
      : path.join(repo.top, '.git')
  )
  if (command !== 'git') return done
  // The git folders of its submodules lie in the common one.
  return keptIn(done.env, writable(repo.common) ? [repo.at] : roots)
}

/** Whether a link in one of `places` is on the way to `dir`. */
const throughLink = async (dir: string, places: readonly string[]): Promise<boolean> =>
  (await leadsTo(path.resolve(dir), (at, isLink) => isLink && inOneOf(places, at)).catch(
    () => '' // `dir` is not there
  )) === null

/** The folders on this computer that a `push` goes to. Git runs the hooks of a repository there. */
async function pushesTo(
  args: readonly string[],
  sub: number,
  repo: Repo,
  opts: Pick<RunFileOptions, 'cwd' | 'env'>
): Promise<string[]> {
  const ask = [...args.slice(0, sub), 'remote', 'get-url', '--push', '--all', args[sub + 1] ?? '']
  const { stdout } = await runFile('git', ask, { ...opts, unguarded: true })
  const urls = stdout.split('\n').map((url) => url.replace(/^file:\/\//, ''))
  // `host:path` and `https://…` lead to another computer.
  const local = urls.filter((url) => url && !/^[^/]*:/.test(url))
  return local.map((p) => path.resolve(repo.at, p))
}

/**
 * The command, kept out of submodules. Git looks into one with the submodule's own config, and no config can stop it.
 * Nor can an argument of `add`, which is refused when one of them lies in one of `risky`, or around it.
 *
 * What a diff shows comes from git alone: a config of the operator may name a program that lies in the project.
 */
async function noSubmodules(
  args: readonly string[],
  sub: number,
  repo: Repo,
  opts: Pick<RunFileOptions, 'cwd' | 'env'>,
  risky: readonly string[]
): Promise<string[]> {
  const verb = args[sub]
  const out = [...args]
  if (verb === 'status' || verb === 'diff') out.splice(sub + 1, 0, '--ignore-submodules=dirty')
  // Or an operator's `diff.submodule` has git show the changes in one, with that one's own programs.
  if (verb === 'diff' || verb === 'log' || verb === 'show')
    out.splice(sub + 1, 0, '--submodule=short', '--no-ext-diff', '--no-textconv')
  if (verb === 'fetch') out.splice(sub + 1, 0, '--no-recurse-submodules')
  if (verb !== 'add') return out
  // All of them: `add` does not stop at the folder it runs in.
  const list = [...args.slice(0, sub), 'ls-files', '-s', '-z', '--full-name', ':/']
  const { stdout } = await runFile('git', list, { ...opts, maxBuffer: 1 << 28, unguarded: true })
  const links = stdout.split('\0').filter((l) => l.startsWith('160000 '))
  const places = links.map((l) => path.join(repo.at, l.slice(l.indexOf('\t') + 1)))
  if (places.some((at) => risky.some((r) => within(r, at) || within(at, r))))
    throw no(repo.at, 'it has a submodule')
  return out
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

function withSettings(
  given: NodeJS.ProcessEnv | undefined,
  settings: readonly Setting[]
): NodeJS.ProcessEnv {
  const env = { ...(given ?? process.env) }
  let n = Number(env.GIT_CONFIG_COUNT ?? 0) || 0
  for (const [key, value] of settings) {
    env[`GIT_CONFIG_KEY_${n}`] = key
    env[`GIT_CONFIG_VALUE_${n}`] = value
    n++
  }
  env.GIT_CONFIG_COUNT = String(n)
  return env
}

function withFlags(
  args: readonly string[],
  opts: Pick<RunFileOptions, 'env' | 'hooks'>,
  common: string
): GuardedCommand {
  const env = withSettings(opts.env, opts.hooks ? FLAGS : [...FLAGS, NO_HOOKS])
  env.GIT_COMMON_DIR = common
  return { args: [...args], env }
}
