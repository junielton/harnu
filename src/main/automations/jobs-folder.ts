/**
 * Automations phase 6, S-5: a worker shares its folder with other sessions
 * (`docs/specs/2026-12-22-automations-p6-workers/spec.md` § Sharing the folder).
 *
 * The one rule behind all of it: a worker never takes somebody else's uncommitted change for its own.
 * `tree` holds only what the worker itself made. A path joins it only if it was not somebody else's
 * when the turn started, and either one of the worker's file tools wrote it, or it changed during one
 * of the worker's shell calls while no other session worked in the folder. Every doubt goes the other
 * way: an unread status, a hook that never came or a call that never finished leaves the change as
 * somebody else's.
 *
 * Git is only read, with `--no-optional-locks`, so a status taken while the operator works neither
 * writes the index nor blocks their command. Electron-free.
 */

import { createHash } from 'node:crypto'
import { promises as fs, realpathSync } from 'node:fs'
import * as path from 'node:path'
import { runFile } from '../spawn-runner'
import { SHELL_SLACK_MS, type ToolUse } from './run-ledger'
import type { TreeFile, WorkerJob } from './jobs-types'

/** A file over this is compared by size and time, not read. */
const HASH_MAX_BYTES = 4 * 1024 * 1024
const GIT_TIMEOUT_MS = 15_000
const GIT_MAX_BUFFER = 16 * 1024 * 1024
/** A rewrite this soon after the worker's own write is its formatter's, not somebody else's. */
export const REWRITE_WINDOW_MS = 10_000
const GONE = 'gone'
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

async function describeFile(root: string, file: string): Promise<ChangedFile> {
  const abs = path.join(root, file)
  try {
    const st = await fs.lstat(abs)
    const stamp = Math.max(st.mtimeMs, st.ctimeMs)
    if (st.isSymbolicLink()) return { path: file, hash: `link:${await fs.readlink(abs)}`, stamp }
    if (st.isDirectory()) return { path: file, hash: 'dir', stamp }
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
  /** Another session is working in the job's folder right now. */
  othersWorking(job: WorkerJob): boolean
  askSession?(
    folder: string,
    prefer: string | undefined,
    own: ReadonlySet<string>
  ): Promise<string | undefined>
  /** Every worker's sessions: none of them is asked. */
  ownSessions(): ReadonlySet<string>
}

interface Shell {
  from: number
  contested: boolean
  /** What was already deleted when it opened. */
  gone: Set<string>
}

/** What is known of a job's turn besides what the store keeps. */
interface Turn {
  /** What was somebody else's before anything of a wake was handed over. */
  before?: TreeFile[]
  /** The status could not be read when it started: nothing of it can be told apart. */
  blind: boolean
  contested: boolean
  shells: Map<string, Shell>
  /** When each path was last claimed. */
  claimed: Map<string, number>
}

export interface FolderShare {
  /** A turn of the worker's session starts: what is somebody else's in it. */
  turnStart(jobId: string): Promise<TreeFile[]>
  turnEnd(jobId: string): Promise<void>
  /** A file tool or a shell call of the worker's session; `at` is when its hook arrived. */
  tool(jobId: string, use: ToolUse, at: number): Promise<void>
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
      turn = { blind: false, contested: false, shells: new Map(), claimed: new Map() }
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

  /** Outside its turns: a path of the tree that is gone or changed is no longer the worker's. */
  const prune = (job: WorkerJob, files: readonly ChangedFile[]): Promise<void> =>
    save(
      job,
      (job.tree ?? []).filter((t) => files.some((f) => sameFile(t, f)))
    )

  async function turnStart(jobId: string): Promise<TreeFile[]> {
    const job = deps.job(jobId)
    if (!job || !deps.read) return []
    const turn = turnOf(jobId)
    const running = job.turn !== undefined
    const known = [...(job.turn?.foreign ?? []), ...(turn.before ?? [])]
    const prior = [...new Map(known.map((f) => [f.path, f])).values()]
    // Said again inside a turn: with a shell call on, what is new may be its own half-done work.
    if (running && turn.shells.size > 0) return prior
    const changes = await read(job)
    if (!changes) {
      turn.blind = !running && turn.before === undefined
      return prior
    }
    const before = pathsOf(prior)
    const mine = running ? pathsOf(job.tree ?? []) : undefined
    const foreign = changes.files
      .filter(
        (f) =>
          before.has(f.path) ||
          (mine ? !mine.has(f.path) : !(job.tree ?? []).some((t) => sameFile(t, f)))
      )
      .map(plain)
    if (!running) {
      await prune(job, changes.files)
      turn.shells.clear()
      turn.claimed.clear()
      turn.contested = false
    }
    delete turn.before
    turn.blind = false
    if (deps.othersWorking(job)) turn.contested = true
    return foreign
  }

  /** Add to the tree what `pick` says the worker just made. */
  async function claim(
    job: WorkerJob,
    turn: Turn,
    changes: FolderChanges,
    pick: (file: ChangedFile) => boolean,
    at: number
  ): Promise<void> {
    const foreign = pathsOf([...(job.turn?.foreign ?? []), ...(turn.before ?? [])])
    const mine = changes.files.filter((f) => !foreign.has(f.path) && pick(f))
    for (const f of mine) turn.claimed.set(f.path, at)
    const taken = pathsOf(mine)
    const present = pathsOf(changes.files)
    const kept = (job.tree ?? []).filter((t) => present.has(t.path) && !taken.has(t.path))
    await save(job, [...kept, ...mine.map(plain)])
  }

  async function tool(jobId: string, use: ToolUse, at: number): Promise<void> {
    const job = deps.job(jobId)
    if (!job || !deps.read) return
    const turn = turnOf(jobId)
    // No turn it knows the start of: there is no telling what was already there.
    if ((job.turn === undefined && turn.before === undefined) || turn.blind) return
    if (use.phase === 'shell-open') {
      const shell: Shell = { from: at, contested: deps.othersWorking(job), gone: new Set() }
      turn.shells.set(use.id, shell)
      const changes = await read(job)
      if (!changes) turn.shells.delete(use.id)
      else for (const f of changes.files) if (f.hash === GONE) shell.gone.add(f.path)
      return
    }
    if (use.phase === 'shell-close') {
      const shell = turn.shells.get(use.id)
      turn.shells.delete(use.id)
      if (!shell || shell.contested || deps.othersWorking(job)) return
      const changes = await read(job)
      if (!changes) return
      await claim(
        job,
        turn,
        changes,
        (f) =>
          f.stamp === undefined
            ? !shell.gone.has(f.path)
            : f.stamp >= shell.from - SHELL_SLACK_MS && f.stamp <= at + SHELL_SLACK_MS,
        at
      )
      return
    }
    const changes = await read(job)
    if (!changes || !use.file) return
    const abs = path.resolve(job.folder, use.file)
    const real = path.join(realFolder(path.dirname(abs)), path.basename(abs))
    const written = path.relative(changes.root, real).split(path.sep).join('/')
    await claim(job, turn, changes, (f) => f.path === written, at)
  }

  async function turnEnd(jobId: string): Promise<void> {
    const job = deps.job(jobId)
    const turn = turns.get(jobId)
    turns.delete(jobId)
    if (!job || !turn || (job.tree ?? []).length === 0) return
    const changes = await read(job)
    if (!changes) return
    const tree = (job.tree ?? []).flatMap((t) => {
      const now = changes.files.find((f) => f.path === t.path)
      if (!now) return []
      if (now.hash === t.hash) return [t]
      const claimed = turn.claimed.get(t.path)
      const rewritten =
        !turn.contested &&
        claimed !== undefined &&
        now.stamp !== undefined &&
        now.stamp <= claimed + REWRITE_WINDOW_MS
      return rewritten ? [plain(now)] : []
    })
    await save(job, tree)
  }

  function noteOthers(): void {
    for (const [jobId, turn] of turns) {
      const job = deps.job(jobId)
      if (!job || !deps.othersWorking(job)) continue
      turn.contested = true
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
      await prune(job, changes.files)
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
    const changes = await read(job)
    if (!changes) return []
    const started = pathsOf(job.turn?.foreign ?? [])
    const mine = pathsOf(job.tree ?? [])
    return changes.files.filter((f) => started.has(f.path) || !mine.has(f.path)).map(plain)
  }

  return { turnStart, turnEnd, tool, noteOthers, note, foreignNow }
}
