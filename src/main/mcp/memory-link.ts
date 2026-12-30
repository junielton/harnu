/**
 * Whether a project's memory folder is reached by a link that git tracks, and how git is run for
 * the memory: with none of the machine's own set-up. It only reads the project. No Electron.
 */

import { promises as fs, type Stats } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DATA_DIR } from '../data-dir'
import { runFile } from '../spawn-runner'
import { createPageFile } from './atomic-write'

/** `link`, from the project's top folder: `.harnu`, `.harnu/memory`, or one they lead through. */
export interface NotFollowed {
  link: string
}

/** All the questions of one look at the project together: they are small, or they never answer. */
const PROJECT_MS = 5_000
const GIT_TIMEOUT_MS = 2 * 60_000
const MAX_OUTPUT = 64 * 1024 * 1024

export const within = (file: string, folder: string): boolean =>
  file === folder || file.startsWith(folder.endsWith(path.sep) ? folder : `${folder}${path.sep}`)

export async function statMaybe(file: string): Promise<Stats | null> {
  try {
    return await fs.stat(file)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw err
  }
}

/**
 * An empty config file and an empty hooks folder of our own, beside the history: what git is told
 * to use in the user's place. No device name, which Git for Windows refuses.
 */
const emptyDir = (): string => path.join(os.homedir(), '.harnu', 'history-empty')
export const emptyConfig = (): string => path.join(emptyDir(), 'config')
export const emptyHooks = (): string => path.join(emptyDir(), 'hooks')
/** For the one question of what is tracked: a project another user owns still answers it. */
const ownerConfig = (): string => path.join(emptyDir(), 'config-any-owner')

export async function ensureEmpty(): Promise<void> {
  await fs.mkdir(emptyHooks(), { recursive: true })
  await fs.writeFile(emptyConfig(), '')
  await createPageFile(ownerConfig(), '[safe]\n\tdirectory = *\n', 0o600)
}

/** The machine's own git set-up, and whatever `GIT_*` Harnu inherited, stay out. */
function gitEnv(): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('GIT_'))
  return {
    ...Object.fromEntries(inherited),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_SYSTEM: emptyConfig(),
    GIT_CONFIG_GLOBAL: emptyConfig(),
    GIT_ATTR_NOSYSTEM: '1',
    GIT_NO_LAZY_FETCH: '1',
    // For a git that does not know the line above: no transport, so no program of a partial clone.
    GIT_ALLOW_PROTOCOL: '',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Harnu',
    GIT_AUTHOR_EMAIL: 'history@harnu.local',
    GIT_COMMITTER_NAME: 'Harnu',
    GIT_COMMITTER_EMAIL: 'history@harnu.local'
  }
}

export async function gitIn(
  cwd: string | undefined,
  args: string[],
  opts: { stdin?: string; timeout?: number; env?: NodeJS.ProcessEnv } = {}
): Promise<string> {
  const run = await runFile('git', args, {
    cwd,
    env: { ...gitEnv(), ...opts.env },
    timeout: opts.timeout ?? GIT_TIMEOUT_MS,
    maxBuffer: MAX_OUTPUT,
    stdin: opts.stdin
  })
  return run.stdout
}

/** A question to a repository of the project. It only reads; null when git cannot answer. */
export type Ask = (cwd: string, args: string[], env?: NodeJS.ProcessEnv) => Promise<string | null>

/** The questions of one look at the project: all of them share `PROJECT_MS`. */
export function asker(): Ask {
  const until = Date.now() + PROJECT_MS
  return async (cwd, args, env) => {
    const timeout = until - Date.now()
    if (timeout <= 0) return null
    return gitIn(cwd, args, { timeout, env }).then(
      (out) => out.trim(),
      () => null
    )
  }
}

/** The links met inside `root` on the way from it along `parts`, however far each one leads. */
async function linksOnTheWay(root: string, parts: string[]): Promise<string[]> {
  const links: string[] = []
  const rest = [...parts]
  let at = root
  for (let hops = 0; rest.length > 0 && hops <= 40;) {
    const name = rest.shift()!
    if (name === '' || name === '.') continue
    if (name === '..') {
      at = path.dirname(at)
      continue
    }
    const next = path.join(at, name)
    const to = await fs.readlink(next).catch(() => null)
    if (to === null) {
      at = next
      continue
    }
    hops += 1
    if (within(next, root)) links.push(next)
    const from = path.parse(to).root
    if (from) at = from
    rest.unshift(...to.slice(from.length).split(path.sep === '/' ? '/' : /[\\/]/))
  }
  return links
}

/** The nearest folder at or above `folder` that has a `.git`, or null. */
async function repoOf(folder: string): Promise<string | null> {
  for (let at = folder; ; at = path.dirname(at)) {
    if (await statMaybe(path.join(at, '.git'))) return at
    if (path.dirname(at) === at) return null
  }
}

/**
 * The link the memory folder is reached by when git tracks it, or cannot say: it is not followed,
 * wherever it leads. A person's own link is followed. Null for any other folder than
 * `<project>/.harnu/memory`.
 */
export async function clonedMemoryLink(
  memoryDir: string,
  ask: Ask = asker()
): Promise<NotFollowed | null> {
  const dir = path.resolve(memoryDir)
  const parent = path.dirname(dir)
  if (path.basename(dir) !== 'memory' || path.basename(parent) !== DATA_DIR) return null
  const project = await fs.realpath(path.dirname(parent)).catch(() => null)
  if (!project) return null
  const links = await linksOnTheWay(project, [DATA_DIR, 'memory'])
  // Any tracked link on the way refuses; the one nearest its end is the one named.
  for (const link of links.reverse()) {
    // Asked of the repository that holds the link.
    const repo = await repoOf(path.dirname(link))
    if (!repo) continue
    await ensureEmpty()
    const at = path.relative(repo, link).split(path.sep).join('/')
    const tracked = await ask(
      repo,
      ['-c', 'core.fsmonitor=false', 'ls-files', '--', `:(icase,literal)${at}`],
      { GIT_CONFIG_GLOBAL: ownerConfig() }
    )
    if (tracked !== '') return { link: path.relative(project, link).split(path.sep).join('/') }
  }
  return null
}
