/**
 * Automations phase 6, S-5: a worker shares its folder with other sessions
 * (`docs/specs/2026-12-22-automations-p6-workers/spec.md` § Sharing the folder).
 *
 * The one rule behind all of it: a worker never takes somebody else's uncommitted change for its own.
 * `tree` holds only what the worker itself made, each path with the hash it was left with. A path joins
 * it only if nothing has said it is somebody else's, and either one of the worker's file tools wrote
 * it, or it changed during one of the worker's shell calls while no other session worked anywhere in
 * the repository. Every doubt resolves against the worker: an unread status, a hook that never came, a
 * call that never finished, a file that changed again, or a change seen mid-turn that nothing claims,
 * leaves it as somebody else's.
 *
 * Git is only read, with `--no-optional-locks`, so a status taken while the operator works neither
 * writes the index nor blocks their command. Electron-free.
 */

import { createHash } from 'node:crypto'
import { existsSync, promises as fs, realpathSync } from 'node:fs'
import * as path from 'node:path'
import { runFile } from '../spawn-runner'
import { SHELL_SLACK_MS, type ToolUse } from './run-ledger'
import type { TreeFile, WorkerJob } from './jobs-types'

/** A file over this is compared by size and time, not read. */
const HASH_MAX_BYTES = 4 * 1024 * 1024
const GIT_TIMEOUT_MS = 15_000
const GIT_MAX_BUFFER = 16 * 1024 * 1024
const GONE = 'gone'
/** A filesystem may stamp a write this much earlier than the clock that timed the hook. */
const STAMP_GRAIN_MS = 10
/** A nested repository or a submodule: what is inside it is not told apart, so it is never claimed. */
const DIRECTORY = 'dir'
/** What may stand as a session id in a wake line. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/

export interface ChangedFile extends TreeFile {
  /** When it last changed, by the filesystem's clock; absent for a deleted one. */
  stamp?: number
}

export interface FolderChanges {
  /** The repository's top directory: every path is relative to it. */
  root: string
  files: ChangedFile[]
}

export function realFolder(folder: string): string {
  try {
    return realpathSync.native(folder)
  } catch {
    return path.resolve(folder)
  }
}

/** The same directory, however each side spells it. */
export const sameFolder = (a: string, b: string): boolean => realFolder(a) === realFolder(b)

/** The top of the repository `folder` is in, else the folder itself. Read at once, without git. */
function repositoryRoot(folder: string): string {
  const start = realFolder(folder)
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, '.git'))) return dir
    if (path.dirname(dir) === dir) return start
  }
}

/**
 * Whether `other` works on the same checkout as `folder`: anywhere in it, but not in a worktree or a
 * repository nested inside, which has a status of its own.
 */
export const inSameRepository = (folder: string, other: string): boolean =>
  repositoryRoot(folder) === repositoryRoot(other)

async function describeFile(root: string, file: string): Promise<ChangedFile> {
  const abs = path.join(root, file)
  try {
    const st = await fs.lstat(abs)
    const stamp = Math.max(st.mtimeMs, st.ctimeMs)
    if (st.isSymbolicLink()) return { path: file, hash: `link:${await fs.readlink(abs)}`, stamp }
    if (st.isDirectory()) return { path: file, hash: DIRECTORY, stamp }
    if (st.size > HASH_MAX_BYTES)
      return { path: file, hash: `size:${st.size}:${st.mtimeMs}`, stamp }
    const hash = createHash('sha1')
      .update(await fs.readFile(abs))
      .digest('hex')
    return { path: file, hash, stamp }
  } catch {
    return { path: file, hash: GONE }
  }
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await runFile(
    'git',
    ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', cwd, ...args],
    { timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, windowsHide: true }
  )
  return stdout
}

/** The uncommitted changes of the folder's repository; `null` when they cannot be read. */
export async function readFolderChanges(folder: string): Promise<FolderChanges | null> {
  try {
    const root = realFolder((await git(folder, ['rev-parse', '--show-toplevel'])).trim())
    const out = await git(root, [
      'status',
      '--porcelain',
      '-z',
      '--no-renames',
      '--untracked-files=all'
    ])
    const names = out
      .split('\0')
      .filter((entry) => entry.length > 3)
      .map((entry) => entry.slice(3).replace(/\/$/, ''))
    const files: ChangedFile[] = []
    for (const name of names) files.push(await describeFile(root, name))
    return { root, files }
  } catch {
    return null
  }
}

/** A session Harnu holds, live or parked. */
export interface HeldSession {
  sessionId: string
  folder: string
  activeAt: number
}

/**
 * Who a worker asks about changes it did not make: the session that handed off, else the one most
 * recently active in the worker's folder. Never a worker's own.
 */
export function chooseSession(
  sessions: readonly HeldSession[],
  folder: string,
  prefer: string | undefined,
  own: ReadonlySet<string>
): string | undefined {
  const here = sessions.filter((s) => !own.has(s.sessionId) && sameFolder(s.folder, folder))
  const preferred = here.find((s) => s.sessionId === prefer)
  if (preferred) return preferred.sessionId
  return here.sort((a, b) => b.activeAt - a.activeAt)[0]?.sessionId
}

const sameFile = (a: TreeFile, b: TreeFile): boolean => a.path === b.path && a.hash === b.hash
const plain = ({ path, hash }: TreeFile): TreeFile => ({ path, hash })
const pathsOf = (files: readonly TreeFile[]): Set<string> => new Set(files.map((f) => f.path))

/** What in `files` the worker did not leave there. */
const notOwn = (files: readonly ChangedFile[], tree: readonly TreeFile[]): TreeFile[] =>
  files.filter((f) => !tree.some((t) => sameFile(t, f))).map(plain)

export interface FolderShareDeps {
  job(jobId: string): WorkerJob | undefined
  /** Write the worker's own changes to disk. */
  save(jobId: string, tree: TreeFile[]): Promise<void>
  /** Absent: nothing is tracked and no change is named. */
  read?(folder: string): Promise<FolderChanges | null>
  /** Another session is working anywhere in the job's repository right now. */
  othersWorking(job: WorkerJob): boolean
  askSession?(
    folder: string,
    prefer: string | undefined,
    own: ReadonlySet<string>
  ): Promise<string | undefined>
  /** Every worker's sessions: none of them is asked. */
  ownSessions(): ReadonlySet<string>
}

/** A shell call in progress. */
interface Shell {
  from: number
  contested: boolean
  /** The status as the call opened: what it did not change since is never its own. */
  atOpen: Promise<FolderChanges | null>
}

/** What is known of a job's turn besides what the store keeps. */
interface Turn {
  /** What was somebody else's before anything of a wake was handed over. */
  before?: TreeFile[]
  /** Seen changed during the turn and not claimed: somebody else's from then on. */
  seen: Map<string, TreeFile>
  /** The status could not be read when it started: nothing of it can be told apart. */
  blind: boolean
  shells: Map<string, Shell>
}

export interface FolderShare {
  /** A prompt's hook arrived: a shell call still open will not be heard of as this turn's. */
  promptArrived(jobId: string): void
  /** A turn of the worker's session starts: what is somebody else's in it. */
  turnStart(jobId: string): Promise<TreeFile[]>
  turnEnd(jobId: string): Promise<void>
  /**
   * A file tool or a shell call of the worker's session, called as its hook arrives: what must be
   * known of that moment is taken before it returns. The returned function does the rest, in turn.
   */
  tool(jobId: string, use: ToolUse, at: number): () => Promise<void>
  /** Another session did something: whoever it works beside cannot claim a shell change. */
  noteOthers(): void
  /** What a wake about to be delivered says of the changes of others, or nothing. */
  note(jobId: string): Promise<string>
  /** The changes that are not the worker's, as they are now: what a message asks about. */
  foreignNow(jobId: string): Promise<TreeFile[]>
}

export function createFolderShare(deps: FolderShareDeps): FolderShare {
  const turns = new Map<string, Turn>()

  function turnOf(jobId: string): Turn {
    let turn = turns.get(jobId)
    if (!turn) {
      turn = { blind: false, seen: new Map(), shells: new Map() }
      turns.set(jobId, turn)
    }
    return turn
  }

  const read = async (job: WorkerJob): Promise<FolderChanges | null> =>
    (await deps.read?.(job.folder)) ?? null

  async function save(job: WorkerJob, tree: TreeFile[]): Promise<void> {
    const before = job.tree ?? []
    if (before.length === tree.length && before.every((f, i) => sameFile(f, tree[i]!))) return
    await deps.save(job.id, tree)
  }

  /** A path of the tree that is gone or changed is no longer the worker's. */
  const stillOwn = (job: WorkerJob, files: readonly ChangedFile[]): TreeFile[] =>
    (job.tree ?? []).filter((t) => files.some((f) => sameFile(t, f)))

  /** Everything the turn knows to be somebody else's. */
  const foreignOf = (job: WorkerJob, turn: Turn | undefined): TreeFile[] => [
    ...(job.turn?.foreign ?? []),
    ...(turn?.before ?? []),
    ...(turn?.seen.values() ?? [])
  ]

  /**
   * One read of the status during a turn: add to the tree what `claimable` says the worker just
   * made, and keep as somebody else's whatever is then changed and not in it. `at` is when what is
   * being heard of happened: what changed after it is for its own hook to claim.
   */
  async function settle(
    job: WorkerJob,
    turn: Turn,
    changes: FolderChanges,
    at: number,
    claimable: (file: ChangedFile) => boolean
  ): Promise<void> {
    const foreign = pathsOf(foreignOf(job, turn))
    const mine = changes.files.filter(
      (f) => !foreign.has(f.path) && f.hash !== DIRECTORY && claimable(f)
    )
    const taken = pathsOf(mine)
    const kept = stillOwn(job, changes.files).filter(
      (f) => !taken.has(f.path) && !foreign.has(f.path)
    )
    const tree = [...kept, ...mine.map(plain)]
    for (const f of changes.files) {
      if (tree.some((t) => sameFile(t, f))) continue
      // A read is not instant: a write that landed after the hook is not yet anybody's.
      if (f.stamp !== undefined && f.stamp > at - STAMP_GRAIN_MS) continue
      turn.seen.set(f.path, plain(f))
    }
    await save(job, tree)
  }

  async function turnStart(jobId: string): Promise<TreeFile[]> {
    const job = deps.job(jobId)
    if (!job || !deps.read) return []
    const turn = turnOf(jobId)
    const prior = [...new Map(foreignOf(job, turn).map((f) => [f.path, f])).values()]
    const changes = await read(job)
    if (!changes) {
      turn.blind = true
      return prior
    }
    const known = pathsOf(prior)
    const tree = stillOwn(job, changes.files).filter((f) => !known.has(f.path))
    const foreign = notOwn(changes.files, tree)
    await save(job, tree)
    turn.seen.clear()
    delete turn.before
    turn.blind = false
    return foreign
  }

  /** No turn whose start is known: there is no telling what was already there. */
  const claims = (job: WorkerJob, turn: Turn): boolean =>
    !turn.blind && (job.turn !== undefined || turn.before !== undefined)

  function tool(jobId: string, use: ToolUse, at: number): () => Promise<void> {
    const job = deps.job(jobId)
    if (!job || !deps.read) return async () => {}
    const turn = turnOf(jobId)
    // Read now: by the time its turn in line comes, somebody else may have changed the file.
    const now = read(job)

    if (use.phase === 'shell-open') {
      const shell: Shell = { from: at, contested: deps.othersWorking(job), atOpen: now }
      turn.shells.set(use.id, shell)
      return async () => {
        const changes = await now
        const current = deps.job(jobId)
        if (!changes) turn.shells.delete(use.id)
        else if (current && claims(current, turn))
          await settle(current, turn, changes, at, () => false)
      }
    }

    if (use.phase === 'shell-close') {
      const shell = turn.shells.get(use.id)
      turn.shells.delete(use.id)
      const contested = !shell || shell.contested || deps.othersWorking(job)
      return async () => {
        const [changes, opened] = await Promise.all([now, shell?.atOpen])
        const current = deps.job(jobId)
        if (!changes || !current || !claims(current, turn)) return
        const before = new Map(opened?.files.map((f) => [f.path, f]))
        await settle(current, turn, changes, at, (f) => {
          if (contested || !shell || !opened) return false
          // Left as the call found it. A status read late may already show the call's own work,
          // which its time tells apart; a deletion has none, so it counts as found.
          const was = before.get(f.path)
          if (was?.hash === f.hash && Math.floor(was.stamp ?? 0) <= shell.from) return false
          return (
            f.stamp === undefined ||
            (f.stamp >= shell.from - SHELL_SLACK_MS && f.stamp <= at + SHELL_SLACK_MS)
          )
        })
      }
    }

    return async () => {
      const changes = await now
      const current = deps.job(jobId)
      if (!changes || !current || !use.file || !claims(current, turn)) return
      const abs = path.resolve(current.folder, use.file)
      const real = path.join(realFolder(path.dirname(abs)), path.basename(abs))
      const written = path.relative(changes.root, real).split(path.sep).join('/')
      await settle(current, turn, changes, at, (f) => f.path === written)
    }
  }

  async function turnEnd(jobId: string): Promise<void> {
    turns.delete(jobId)
    const job = deps.job(jobId)
    if (!job || (job.tree ?? []).length === 0) return
    const changes = await read(job)
    if (changes) await save(job, stillOwn(job, changes.files))
  }

  function noteOthers(): void {
    for (const [jobId, turn] of turns) {
      if (turn.shells.size === 0) continue
      const job = deps.job(jobId)
      if (!job || !deps.othersWorking(job)) continue
      for (const shell of turn.shells.values()) shell.contested = true
    }
  }

  async function note(jobId: string): Promise<string> {
    const job = deps.job(jobId)
    if (!job || !deps.read) return ''
    const changes = await read(job)
    if (!changes) return ''
    const foreign = notOwn(changes.files, job.tree ?? [])
    if (job.turn === undefined) {
      // Kept for the turn this wake starts, whatever starts it first.
      turnOf(jobId).before = foreign
      await save(job, stillOwn(job, changes.files))
    }
    if (foreign.length === 0) return ''
    const named = ' · uncommitted changes'
    const asked = job.asked ?? []
    if (job.talk || foreign.every((f) => asked.some((a) => sameFile(a, f)))) {
      return `${named} · already asked`
    }
    const id = await deps
      .askSession?.(job.folder, job.sourceSessionId, deps.ownSessions())
      .catch(() => undefined)
    return id && SESSION_ID.test(id) ? `${named} · session ${id}` : `${named} · no session to ask`
  }

  async function foreignNow(jobId: string): Promise<TreeFile[]> {
    const job = deps.job(jobId)
    if (!job || !deps.read) return []
    const at = Date.now()
    const changes = await read(job)
    if (!changes) return []
    const turn = turns.get(jobId)
    if (turn && claims(job, turn)) await settle(job, turn, changes, at, () => false)
    const known = pathsOf(foreignOf(job, turns.get(jobId)))
    const tree = job.tree ?? []
    return changes.files
      .filter((f) => known.has(f.path) || !tree.some((t) => sameFile(t, f)))
      .map(plain)
  }

  return {
    promptArrived: (jobId) => turns.get(jobId)?.shells.clear(),
    turnStart,
    turnEnd,
    tool,
    noteOthers,
    note,
    foreignNow
  }
}
