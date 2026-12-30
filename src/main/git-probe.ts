import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { GitMeta } from './folder-model'
import { runFile } from './spawn-runner'

/**
 * Per-folder git metadata probe for the folder-first model (spec §4.2).
 *
 * Unlike `worktree.ts` (which enumerates a repo's worktrees for the Add-folder
 * dialog), this resolves the *additive* git fields of a single folder:
 *   - `gitBranch`     — the short branch name (omitted when detached).
 *   - `repoId`        — the realpath'd git common-dir; folders sharing it are
 *                       worktrees of the same repo.
 *   - `isMainWorktree`— whether this folder owns the common-dir.
 *
 * Identity is read from the files git itself writes (`.git`, `commondir`, `HEAD`), with no process. Only the
 * git-fallback cases (see {@link readGitIdentity}) run `git -C <path> rev-parse --abbrev-ref HEAD
 * --git-common-dir`. A lookup that fails answers `unknown`, which is not `not-a-repo`: the fleet model keeps
 * what it already knows about an unknown folder.
 */

export type GitState = 'known' | 'not-a-repo' | 'unknown'

export type ProbeFailure =
  | 'timeout'
  | 'path-missing'
  | 'gitdir-missing'
  | 'git-missing'
  | 'exit-128'
  | 'helper-error'
  | 'read-error'

export interface GitProbe {
  state: GitState
  /** `{}` unless known, except an unknown `.claude/worktrees/` folder ({@link slugFallbackRepoId}). */
  meta: GitMeta
  reason?: ProbeFailure
}

/** What the files say about a folder, before any git process. */
export type GitIdentity =
  | {
      kind: 'repo'
      /** Real path of the common dir. */
      repoId: string
      /** Real path of the probed folder. */
      folder: string
      /** As `--abbrev-ref` words it: the branch name, or `HEAD` when detached. */
      branch: string
    }
  | { kind: 'not-a-repo' }
  | { kind: 'git-fallback'; dotGitFound: boolean }
  | { kind: 'unknown'; reason: ProbeFailure }

/** What the probes did since the last batch started (logged once per full rescan). */
export interface GitProbeCounters {
  folders: number
  fileReads: number
  gitFallbacks: number
  spawns: number
  unknown: number
}

// 60 s (perf spec 2026-06-22 §5.1c): a full re-scan probes ~one git per folder;
// at the old 5 s TTL, back-to-back reloads re-shelled every folder. Branch/
// common-dir change slowly, and a branch switch is also surfaced live by the
// session watcher, so a longer TTL trades negligible staleness for far fewer
// subprocess spawns during reload bursts.
const CACHE_TTL_MS = 60_000
const PROBE_TIMEOUT_MS = 500
const MAX_CONCURRENCY = 8
const MAX_LOGGED_FAILURES = 1000
/** With any of these set, git's discovery is not the walk below, so git answers. */
const FALLBACK_ENV = ['GIT_DIR', 'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM']

const cache = new Map<string, { at: number; value: GitProbe }>()
const loggedFailures = new Set<string>()
let logFullReported = false

function emptyCounters(folders = 0): GitProbeCounters {
  return { folders, fileReads: 0, gitFallbacks: 0, spawns: 0, unknown: 0 }
}
let counters = emptyCounters()

/** Split the two `rev-parse` output lines into `{ branch, commonDir }`. */
export function parseRevParse(stdout: string): { branch: string; commonDir: string } {
  const lines = stdout.split(/\r?\n/)
  return { branch: (lines[0] ?? '').trim(), commonDir: (lines[1] ?? '').trim() }
}

/**
 * Derive `GitMeta` from a successful probe. `realRepoId`/`realFolderPath` are
 * expected already symlink-resolved so the `dirname === folder` main-worktree
 * test is reliable. `gitBranch` is omitted (no key) when detached (`HEAD`) or
 * empty.
 */
export function buildGitMeta(branch: string, realRepoId: string, realFolderPath: string): GitMeta {
  const meta: GitMeta = {
    repoId: realRepoId,
    isMainWorktree: path.dirname(realRepoId) === realFolderPath
  }
  if (branch && branch !== 'HEAD') meta.gitBranch = branch
  return meta
}

/**
 * Fallback `repoId` from the Claude worktree path convention
 * (`<repo>/.claude/worktrees/<name>` → `<repo>/.git`). Used when the git probe
 * fails so a transient git outage doesn't un-group worktrees. Returns
 * `undefined` for non-worktree paths.
 *
 * Matches either separator so it works on Windows native paths too, and builds
 * the result by string concatenation (NOT `path.join`, which would rewrite the
 * codebase's forward-slash convention to `\` on Windows and break repoId grouping).
 */
export function slugFallbackRepoId(folderPath: string): string | undefined {
  const match = /[/\\]\.claude[/\\]worktrees[/\\]/.exec(folderPath)
  if (!match) return undefined
  return folderPath.slice(0, match.index) + '/.git'
}

/** Best-effort `realpath`; falls back to the input on any error. */
async function realpath(p: string): Promise<string> {
  try {
    return await fs.realpath(p)
  } catch {
    return p
  }
}

/**
 * The path a `.git` file points at. git writes `gitdir: <path>`, relative to the directory holding the
 * file or absolute. `''` when the content is not that. `pathApi` picks the platform rules.
 */
export function resolveGitdir(
  dotGitContent: string,
  dotGitDir: string,
  pathApi: typeof path.posix | typeof path.win32
): string {
  const match = /^gitdir: (.+?)[\r\n]*$/.exec(dotGitContent)
  return match ? pathApi.resolve(dotGitDir, match[1]) : ''
}

/** `core.worktree` of a git config, or `undefined`. A value read wrongly only costs a git call. */
function coreWorktreeOf(config: string): string | undefined {
  let inCore = false
  let value: string | undefined
  for (const raw of config.split(/\r?\n/)) {
    let line = raw.trim()
    const section = /^\[([^\]]*)\]\s*(.*)$/.exec(line)
    if (section) {
      inCore = section[1].trim().toLowerCase() === 'core'
      line = section[2]
    }
    const entry = inCore ? /^worktree\s*=\s*(.*)$/i.exec(line) : null
    if (!entry) continue
    const quoted = /^"((?:\\.|[^"\\])*)"/.exec(entry[1])
    value = quoted ? quoted[1].replace(/\\(.)/g, '$1') : entry[1].replace(/\s*[#;].*$/, '')
  }
  return value
}

/** Every `fs` call the reader makes goes through here, so it is counted. */
function counted<T>(call: Promise<T>): Promise<T> {
  counters.fileReads++
  return call
}

function isAbsent(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** `null` when the path is absent; any other failure is thrown. */
async function orAbsent<T>(call: Promise<T>): Promise<T | null> {
  try {
    return await counted(call)
  } catch (err) {
    if (isAbsent(err)) return null
    throw err
  }
}

/** A bare repo, or the inside of a `.git`: `HEAD` plus `objects/` and `refs/`. */
async function isGitDirectory(dir: string): Promise<boolean> {
  if (!(await orAbsent(fs.stat(path.join(dir, 'HEAD'))))?.isFile()) return false
  for (const name of ['objects', 'refs']) {
    if (!(await orAbsent(fs.stat(path.join(dir, name))))?.isDirectory()) return false
  }
  return true
}

/** Identity from the `.git` found in `dir`, on the way up from `folder`. */
async function readDotGit(
  folder: string,
  dir: string,
  dotGit: string,
  isDirectory: boolean
): Promise<GitIdentity> {
  let gitDir = dotGit
  if (!isDirectory) {
    gitDir = resolveGitdir(await counted(fs.readFile(dotGit, 'utf8')), dir, path)
    if (!gitDir || !(await orAbsent(fs.stat(gitDir)))) {
      return { kind: 'unknown', reason: 'gitdir-missing' }
    }
  }
  const commondir = await orAbsent(fs.readFile(path.join(gitDir, 'commondir'), 'utf8'))
  const commonDir =
    commondir === null ? gitDir : path.resolve(gitDir, commondir.replace(/[\r\n]+$/, ''))
  // A `.git` file whose common dir is no git directory (a linked worktree's `commondir` missing,
  // empty or cut short) is one git itself refuses, so it says nothing about whose the folder is.
  if (!isDirectory && !(await isGitDirectory(commonDir))) {
    return { kind: 'unknown', reason: 'gitdir-missing' }
  }
  const head = await counted(fs.readFile(path.join(gitDir, 'HEAD'), 'utf8'))
  const repoId = await counted(fs.realpath(commonDir))

  // git writes `core.worktree` into every submodule, pointing back at its own folder; only one that
  // points elsewhere makes the files and git disagree.
  const config = await orAbsent(fs.readFile(path.join(repoId, 'config'), 'utf8'))
  const workTree = config === null ? undefined : coreWorktreeOf(config)
  if (workTree !== undefined) {
    const target = await orAbsent(fs.realpath(path.resolve(repoId, workTree)))
    if (target !== dir) return { kind: 'git-fallback', dotGitFound: true }
  }

  const branch = /^ref: refs\/heads\/(.+?)\s*$/.exec(head)?.[1] ?? 'HEAD'
  return { kind: 'repo', repoId, folder, branch }
}

/** git's discovery, from the folder up one directory at a time, stopping at a filesystem boundary. */
async function walk(folderPath: string): Promise<GitIdentity> {
  // The real path first: git discovers from where a symlink lands, not from where it sits.
  const folder = await orAbsent(fs.realpath(folderPath))
  const stats = folder === null ? null : await orAbsent(fs.stat(folder))
  if (folder === null || !stats?.isDirectory()) return { kind: 'unknown', reason: 'path-missing' }

  const envFallback = FALLBACK_ENV.some((name) => process.env[name] !== undefined)
  let dir = folder
  for (;;) {
    const dotGit = path.join(dir, '.git')
    const found = await orAbsent(fs.stat(dotGit))
    if (found) {
      if (envFallback) return { kind: 'git-fallback', dotGitFound: true }
      return readDotGit(folder, dir, dotGit, found.isDirectory())
    }
    if (await isGitDirectory(dir)) return { kind: 'git-fallback', dotGitFound: false }
    const parent = path.dirname(dir)
    if (parent === dir || (await counted(fs.stat(parent))).dev !== stats.dev) break
    dir = parent
  }
  return envFallback ? { kind: 'git-fallback', dotGitFound: false } : { kind: 'not-a-repo' }
}

/**
 * Which repo `folderPath` belongs to, read from files. Never throws, starts no process.
 *
 * `git-fallback` when only git can say: `GIT_DIR`, `GIT_CEILING_DIRECTORIES` or
 * `GIT_DISCOVERY_ACROSS_FILESYSTEM` is set, a directory on the walk is itself a git directory, or
 * `core.worktree` points somewhere else. It reads identity only, so a repo git would refuse for dubious
 * ownership still reads as known, on purpose.
 */
export async function readGitIdentity(folderPath: string): Promise<GitIdentity> {
  try {
    return await walk(folderPath)
  } catch {
    return { kind: 'unknown', reason: 'read-error' }
  }
}

/** Once per path and reason per app run; bounded, since a machine can hold many dead folders. */
function logFailure(reason: ProbeFailure, folderPath: string): void {
  const key = `${reason}\0${folderPath}`
  if (loggedFailures.has(key)) return
  if (loggedFailures.size < MAX_LOGGED_FAILURES) {
    loggedFailures.add(key)
    console.warn('[git-probe]', reason, folderPath)
  } else if (!logFullReported) {
    logFullReported = true
    console.warn('[git-probe] failure log full')
  }
}

async function unknownProbe(folderPath: string, reason: ProbeFailure): Promise<GitProbe> {
  counters.unknown++
  logFailure(reason, folderPath)
  return { state: 'unknown', meta: await fallback(folderPath), reason }
}

async function fallback(folderPath: string): Promise<GitMeta> {
  const repoId = slugFallbackRepoId(folderPath)
  if (!repoId) return {}
  return { repoId: await realpath(repoId), isMainWorktree: false }
}

/** The git-fallback cases: one `rev-parse`, its failure mapped to a state. */
async function askGit(folderPath: string, dotGitFound: boolean): Promise<GitProbe> {
  try {
    counters.spawns++
    const { stdout } = await runFile(
      'git',
      ['-C', folderPath, 'rev-parse', '--abbrev-ref', 'HEAD', '--git-common-dir'],
      { timeout: PROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 1 << 20 }
    )
    const { branch, commonDir } = parseRevParse(stdout)
    if (!commonDir) return unknownProbe(folderPath, 'helper-error')
    const realFolderPath = await realpath(folderPath)
    const realRepoId = await realpath(path.resolve(folderPath, commonDir))
    return { state: 'known', meta: buildGitMeta(branch, realRepoId, realFolderPath) }
  } catch (err) {
    const { killed, code } = err as { killed?: boolean; code?: unknown }
    if (killed) return unknownProbe(folderPath, 'timeout')
    if (code === 'ENOENT') return unknownProbe(folderPath, 'git-missing')
    if (code !== 128) return unknownProbe(folderPath, 'helper-error')
    if (dotGitFound) return unknownProbe(folderPath, 'exit-128')
    return { state: 'not-a-repo', meta: {} }
  }
}

async function probeUncached(folderPath: string): Promise<GitProbe> {
  const identity = await readGitIdentity(folderPath)
  switch (identity.kind) {
    case 'repo':
      return {
        state: 'known',
        meta: buildGitMeta(identity.branch, identity.repoId, identity.folder)
      }
    case 'not-a-repo':
      return { state: 'not-a-repo', meta: {} }
    case 'unknown':
      return unknownProbe(folderPath, identity.reason)
    case 'git-fallback':
      counters.gitFallbacks++
      return askGit(folderPath, identity.dotGitFound)
  }
}

/**
 * Probe one folder. Never throws. Known and not-a-repo are cached for 60 s by input path; unknown is
 * never cached, so the next call asks again.
 */
export async function probeGitIdentity(folderPath: string): Promise<GitProbe> {
  const cached = cache.get(folderPath)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value

  const value = await probeUncached(folderPath)
  if (value.state !== 'unknown') cache.set(folderPath, { at: Date.now(), value })
  return value
}

/** The meta alone, for callers that have nothing to keep from an earlier answer. */
export async function probeGitMeta(folderPath: string): Promise<GitMeta> {
  return (await probeGitIdentity(folderPath)).meta
}

/** Every unique path probed with bounded concurrency. */
async function probeAll(unique: string[]): Promise<Map<string, GitProbe>> {
  const out = new Map<string, GitProbe>()
  // Sliding pool: each worker takes the next path the moment its previous probe
  // settles, so one slow git never holds back the other seven slots.
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < unique.length) {
      const p = unique[next++]
      out.set(p, await probeGitIdentity(p))
    }
  }
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENCY, unique.length) }, worker))
  return out
}

/**
 * Probe many folders. Returns a `Map<path, GitProbe>` for every unique input path and restarts the
 * {@link gitProbeCounters}. Order-independent; safe on hundreds of folders.
 */
export async function probeGitIdentityBatch(paths: string[]): Promise<Map<string, GitProbe>> {
  const unique = [...new Set(paths)]
  counters = emptyCounters(unique.length)
  return probeAll(unique)
}

/** {@link probeGitIdentityBatch} for the meta alone; leaves the scan counters running. */
export async function probeGitMetaBatch(paths: string[]): Promise<Map<string, GitMeta>> {
  const probes = await probeAll([...new Set(paths)])
  return new Map([...probes].map(([p, probe]) => [p, probe.meta]))
}

export function gitProbeCounters(): GitProbeCounters {
  return { ...counters }
}

/** Forces the next probe of every path to look again. */
export function clearGitProbeCache(): void {
  cache.clear()
}
