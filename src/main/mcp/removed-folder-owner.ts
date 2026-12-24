/**
 * Whose a removed folder was. Every repository that could have had it is asked, nearest first, and
 * the first that git confirms is its owner. A look git does not answer is not a "no": the folder
 * stays unplaced rather than going to a repository further out.
 *
 * Read only: nothing here writes, and a removed folder is never created again. Free of the import,
 * so that Cleanup's recovery can ask the same question.
 */

import { promises as fs } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { probeGitIdentity } from '../git-probe'
import { runFile } from '../spawn-runner'
import { resolveMemoryCheckout } from './memory-core'

export type RemovedFolderOwner =
  | { kind: 'owner'; checkout: string }
  | { kind: 'nobody' }
  /** Git did not answer; `checkouts` are those the folder may have been part of. */
  | { kind: 'unchecked'; checkouts: string[] }

export interface OwnerQuestion {
  /** Only this checkout matters: where no candidate is it, no history is looked through. */
  of?: string
  /** Read between two folders and before each history look; what is not decided is left out. */
  cancelled?: () => boolean
  /** Bytes of history read at once; more than this and each folder is asked about on its own. */
  maxOutput?: number
}

const GIT_TIMEOUT_MS = 2_000
const GIT_MAX_BUFFER = 4 << 20
/** Pathspecs in one command line, which Windows keeps short. */
const PATHS_PER_LOOK = 100

interface Candidate {
  root: string
  /** The checkout whose memory `root` shares. */
  checkout: string
  /**
   * `placed`: where the folder stood says it. `history`: git must have had the path. `silent`: git
   * could not be asked.
   */
  proof: 'placed' | 'history' | 'silent'
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.stat(path)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

const TOO_LONG = Symbol('more output than is read at once')

/** Git's answer; null where it gave none. */
async function git(
  cwd: string,
  args: string[],
  maxBuffer = GIT_MAX_BUFFER
): Promise<string | null | typeof TOO_LONG> {
  try {
    const { stdout } = await runFile('git', ['-C', cwd, ...args], {
      timeout: GIT_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer
    })
    return stdout
  } catch (err) {
    return (err as { code?: unknown }).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
      ? TOO_LONG
      : null
  }
}

/** The checkout `root` shares its memory with; null for a plain folder, which is nobody's owner. */
async function checkoutAt(root: string): Promise<{ checkout: string; silent: boolean } | null> {
  // A checkout's own top: a plain folder inside one has no `.git`.
  if (!(await exists(join(root, '.git')))) return null
  const probe = await probeGitIdentity(root)
  if (probe.state === 'not-a-repo') return null
  return {
    checkout: resolveMemoryCheckout(root, probe.meta.repoId),
    silent: probe.state === 'unknown'
  }
}

/** The repositories that could have had `folder`, nearest first; `ups` are its ancestors. */
function places(folder: string, ups: string[]): { root: string; top: string; beside: boolean }[] {
  const marker = `${sep}.claude${sep}worktrees${sep}`
  const above: { root: string; top: string; beside: boolean }[] = []
  for (let at = folder.lastIndexOf(marker); at > 0; at = folder.lastIndexOf(marker, at - 1)) {
    const root = folder.slice(0, at)
    above.push({ root, top: root, beside: false })
  }
  const named = ups.flatMap((up) => {
    const name = /^(.+?)[-.]worktrees$/.exec(basename(up))?.[1]
    // `top` is the folder above the `-worktrees` one, so that one is looked at too.
    return name ? [{ root: join(dirname(up), name), top: dirname(up), beside: true }] : []
  })
  return [...above, ...named, ...ups.map((root) => ({ root, top: root, beside: false }))]
}

/** Whether the part of the path that is still there, below `top`, belongs to another repository. */
async function standsElsewhere(
  anchor: string,
  top: string,
  checkout: string
): Promise<'no' | 'yes' | 'silent'> {
  const under = top.endsWith(sep) ? top : top + sep
  for (let dir = anchor; dir.startsWith(under); dir = dirname(dir)) {
    const at = await checkoutAt(dir)
    if (at?.silent) return 'silent'
    if (at && at.checkout !== checkout) return 'yes'
  }
  return 'no'
}

/** The candidates for one folder, up to the first whose place alone settles it. */
async function candidatesFor(folder: string): Promise<Candidate[]> {
  const ups: string[] = []
  for (let dir = dirname(folder); dirname(dir) !== dir; dir = dirname(dir)) ups.push(dir)
  let anchor = dirname(folder)
  while (!(await exists(anchor)) && dirname(anchor) !== anchor) anchor = dirname(anchor)

  const out: Candidate[] = []
  for (const { root, top, beside } of places(folder, ups)) {
    const at = await checkoutAt(root)
    if (!at) continue
    const elsewhere = at.silent ? 'silent' : await standsElsewhere(anchor, top, at.checkout)
    if (elsewhere === 'yes') continue
    const placed = beside || relative(root, folder).startsWith(join('.claude', 'worktrees') + sep)
    const proof = elsewhere === 'silent' ? 'silent' : placed ? 'placed' : 'history'
    out.push({ root, checkout: at.checkout, proof })
    if (proof === 'placed') break
  }
  return out
}

/** The worktrees git still lists below `root`. */
async function worktreesBelow(root: string): Promise<string[] | null> {
  const listed = await git(root, ['worktree', 'list', '--porcelain'])
  if (typeof listed !== 'string') return null
  return listed
    .split(/\r?\n/)
    .filter((line) => line.startsWith('worktree '))
    .map((line) => resolve(line.slice('worktree '.length)))
    .filter((tree) => tree.startsWith(resolve(root) + sep))
}

/**
 * Which of `rels` had files of `root` under them at any time, in one walk of its history, merge
 * commits included: what `git subtree add` brings is in no other. A submodule is only a link, with
 * nothing under it.
 */
async function pathsInHistory(
  root: string,
  rels: string[],
  maxOutput: number
): Promise<Set<string> | null | typeof TOO_LONG> {
  const found = new Set<string>()
  for (let i = 0; i < rels.length; i += PATHS_PER_LOOK) {
    const specs = rels.slice(i, i + PATHS_PER_LOOK).map((rel) => `:(literal)${rel}`)
    const out = await git(
      root,
      [
        'log',
        '--all',
        '--full-history',
        '-m',
        '--no-renames',
        '--diff-filter=A',
        '--format=',
        '--name-only',
        '-z',
        '--',
        ...specs
      ],
      maxOutput
    )
    if (typeof out !== 'string') return out
    for (const path of out.split('\0')) {
      const parts = path.replace(/^\n+/, '').split('/')
      for (let n = parts.length - 1; n > 0; n--) found.add(parts.slice(0, n).join('/'))
    }
  }
  return found
}

/** The same question about one path, answered in one line however much is under it. */
async function hasHistory(root: string, rel: string): Promise<boolean | null> {
  const name = rel.replace(/[*?[\]\\]/g, '\\$&')
  // `--full-history`, as the walk has it: without it git drops a side branch whose merge changed
  // nothing here, and a folder that lived only there was never had.
  const out = await git(root, [
    'log',
    '--all',
    '--full-history',
    '-1',
    '--format=%H',
    '--',
    `:(glob)${name}/**`
  ])
  return typeof out === 'string' ? !!out.trim() : null
}

const relInGit = (root: string, folder: string): string =>
  relative(root, folder).split(sep).join('/')

/** Whether git has had each folder under each root; null where it did not say. */
async function askRoots(
  wanted: Map<string, string[]>,
  cancelled: () => boolean,
  maxOutput: number
): Promise<Map<string, Map<string, boolean | null>>> {
  const answers = new Map<string, Map<string, boolean | null>>()
  for (const [root, folders] of wanted) {
    const answer = new Map<string, boolean | null>()
    answers.set(root, answer)
    const trees = await worktreesBelow(root)
    if (cancelled()) break
    if (!trees) {
      for (const folder of folders) answer.set(folder, null)
      continue
    }
    const rest: string[] = []
    for (const folder of folders) {
      const at = resolve(folder)
      if (trees.some((tree) => at === tree || at.startsWith(tree + sep))) answer.set(folder, true)
      else rest.push(folder)
    }
    if (!rest.length) continue
    const history = await pathsInHistory(
      root,
      rest.map((folder) => relInGit(root, folder)),
      maxOutput
    )
    for (const folder of rest) {
      if (history !== TOO_LONG) {
        answer.set(folder, history ? history.has(relInGit(root, folder)) : null)
        continue
      }
      // One heavy folder must not decide for the others: each is asked about on its own.
      if (cancelled()) break
      answer.set(folder, await hasHistory(root, relInGit(root, folder)))
    }
  }
  return answers
}

export async function ownersOfRemovedFolders(
  folders: readonly string[],
  { of, cancelled = () => false, maxOutput = GIT_MAX_BUFFER }: OwnerQuestion = {}
): Promise<Map<string, RemovedFolderOwner>> {
  const owners = new Map<string, RemovedFolderOwner>()
  const open = new Map<string, Candidate[]>()
  const wanted = new Map<string, string[]>()
  for (const folder of folders) {
    if (cancelled()) return owners
    const candidates = await candidatesFor(folder)
    if (!candidates.length || (of && !candidates.some((c) => c.checkout === of))) {
      owners.set(folder, { kind: 'nobody' })
      continue
    }
    open.set(folder, candidates)
    for (const c of candidates) {
      if (c.proof !== 'history') continue
      wanted.set(c.root, [...(wanted.get(c.root) ?? []), folder])
    }
  }

  const answers = await askRoots(wanted, cancelled, maxOutput)
  if (cancelled()) return owners

  for (const [folder, candidates] of open) {
    const silent: string[] = []
    let owner: string | null = null
    for (const c of candidates) {
      const had = c.proof === 'history' ? (answers.get(c.root)?.get(folder) ?? null) : null
      if (c.proof === 'silent' || (c.proof === 'history' && had === null)) silent.push(c.checkout)
      else if (c.proof === 'placed' || had) {
        owner = c.checkout
        break
      }
    }
    if (silent.length) {
      owners.set(folder, {
        kind: 'unchecked',
        checkouts: owner ? [...silent, owner] : silent
      })
    } else owners.set(folder, owner ? { kind: 'owner', checkout: owner } : { kind: 'nobody' })
  }
  return owners
}
