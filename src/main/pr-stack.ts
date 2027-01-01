/**
 * T198 — PR Stack Canvas: the imperative shell.
 *
 * Gathers the real `gh`/`git` state for ONE repo and hands it to the pure
 * `pr-stack-core` to assemble the merge graph. No decision logic lives here:
 * which PR is a staging tip, which is merge-next, and where a card sits are
 * all decided in the core.
 *
 * env-bound (`child_process` + electron `ipcMain`) ⇒ e2e-only per ADR-0001;
 * the logic surface is unit-tested in `tests/pr-stack-core.test.ts`.
 */

import * as path from 'node:path'
import { app, ipcMain } from 'electron'
import { spawnEnvOnce } from './appimage-env'
import { repoRoot } from './data-dir'
import {
  UNSURE,
  readHead,
  readRef,
  readSymbolicRef,
  resolveGitDirs,
  type GitDirs
} from './git/refs'
import { runGh } from './gh-runner'
import {
  createGithubReader,
  githubReader,
  githubReaderDeps,
  type GithubReader,
  type PrRead
} from './automations/github-reader'
import { createPrListFiles, type PrListFiles } from './automations/pr-list-file'
import { missionCacheTtlMs, prStackBackgroundPaused } from './github-budget-tracker'
import { isOpenPrViewJson, matchPrLinkToRemote } from './github-remote'
import { readPrefs, writePrefs, type PrStackPrefs } from './pr-stack-prefs'
import {
  parsePrItems,
  buildGraph,
  layoutGraph,
  graphEdges,
  kpis,
  shapeKey,
  parseReviewThreads,
  withReviewThreads,
  REVIEW_THREADS_QUERY,
  behindBaseRef,
  parseBehindCount,
  classifyGhFailure,
  type GhFailure,
  type PrEntry,
  type PrGraph,
  type PrStackSnapshot,
  type PrThreadCounts,
  type WorktreeNode
} from './pr-stack-core'
import { runFile as execFileAsync, type RunFileOptions } from './spawn-runner'
import { mapLimit } from './map-limit'

/** CI of one commit, as the PR stack and the mission facts report it (`unknown` also covers no checks at all). */
export type GateCi = 'passing' | 'failing' | 'pending' | 'unknown'

/** One workflow run as `gh run list --json status,conclusion` reports it. */
export interface CiRun {
  status?: string
  conclusion?: string
  /** The commit the run ran on (`gh run list --json headSha`). */
  headSha?: string
}

const RUN_FAIL = new Set([
  'failure',
  'timed_out',
  'cancelled',
  'startup_failure',
  'action_required'
])
const RUN_PASS = new Set(['success', 'neutral', 'skipped'])

/**
 * CI of one commit from its workflow runs: any failing run wins, then any run still
 * going, then all-success. No runs at all is `unknown` — a commit nothing ran on is
 * not a green one.
 */
export function ciOfRuns(runs: readonly CiRun[]): GateCi {
  if (runs.length === 0) return 'unknown'
  let pending = false
  for (const r of runs) {
    const status = (r.status ?? '').toLowerCase()
    const conclusion = (r.conclusion ?? '').toLowerCase()
    if (status && status !== 'completed') pending = true
    else if (RUN_FAIL.has(conclusion)) return 'failing'
    else if (!RUN_PASS.has(conclusion)) pending = true
  }
  return pending ? 'pending' : 'passing'
}

export type { PrStackSnapshot }

/**
 * Every `git` subprocess on this path goes through here so it is spawned with the
 * user's login-shell PATH (BUG-34). `gh` goes through the shared runner (`gh-runner.ts`, T611). A Dock-launched macOS build inherits
 * launchd's minimal PATH, which has no `/opt/homebrew/bin` — bare `gh` is then
 * ENOENT and the canvas reports "GitHub CLI is unavailable here" to a user
 * whose `gh` is installed and authenticated.
 */
async function runFile(
  file: string,
  args: readonly string[],
  opts: Omit<RunFileOptions, 'env'>
): Promise<{ stdout: string }> {
  return execFileAsync(file, [...args], { ...opts, env: await spawnEnvOnce() })
}

const GIT_OPTS = { windowsHide: true, timeout: 30_000, maxBuffer: 1 << 20 } as const
/** Budget for the small `gh api graphql` thread query. The PR list is read by the shared reader. */
const GH_OPTS = { windowsHide: true, timeout: 15_000, maxBuffer: 1 << 22 } as const

/** BUG-240: every cache below holds at most this many entries; the oldest insertion goes first. */
const CACHE_MAX = 512

/** A `Map` that evicts its oldest insertion once it holds {@link CACHE_MAX} entries. */
class BoundedCache<V> {
  private readonly map = new Map<string, V>()
  get(key: string): V | undefined {
    return this.map.get(key)
  }
  set(key: string, value: V): void {
    this.map.delete(key)
    if (this.map.size >= CACHE_MAX) {
      const oldest = this.map.keys().next().value
      if (oldest !== undefined) this.map.delete(oldest)
    }
    this.map.set(key, value)
  }
  delete(key: string): void {
    this.map.delete(key)
  }
  clear(): void {
    this.map.clear()
  }
}

/**
 * Single-flight memo: concurrent callers of one `key` await ONE promise. A rejection is
 * never kept, and neither is a value `keep` refuses (a "could not tell" answer), so the
 * next caller asks again.
 */
function singleFlight<V>(
  cache: BoundedCache<Promise<V>>,
  key: string,
  compute: () => Promise<V>,
  keep: (value: V) => boolean = () => true
): Promise<V> {
  const hit = cache.get(key)
  if (hit) return hit
  const flight = compute()
  cache.set(key, flight)
  flight.then(
    (value) => {
      if (!keep(value) && cache.get(key) === flight) cache.delete(key)
    },
    () => {
      if (cache.get(key) === flight) cache.delete(key)
    }
  )
  return flight
}

const headCache = new BoundedCache<Promise<Omit<WorktreePrJoin, 'prs'>>>()
const aheadCache = new BoundedCache<Promise<number | undefined>>()
const mergeOidCache = new BoundedCache<Promise<string | null>>()
const verdictCache = new BoundedCache<{
  settledAt: number | null
  ttlMs: number
  result: Promise<GateCi>
}>()
const defaultBranchCache = new BoundedCache<{ at: number; name: Promise<string> }>()
/** The CI of a base branch's current tip (BUG-294), by repo and branch. */
const tipVerdictCache = new BoundedCache<{ settledAt: number | null; result: Promise<GateCi> }>()

/** Test seam: forget everything the git/gh join caches hold. */
export function resetGitJoinCachesForTest(): void {
  headCache.clear()
  aheadCache.clear()
  mergeOidCache.clear()
  verdictCache.clear()
  tipVerdictCache.clear()
  defaultBranchCache.clear()
  prReader = createGithubReader(githubReaderDeps)
}

/** How long a repo with no `origin/HEAD` keeps its `main` fallback before asking git again. */
const NO_ORIGIN_HEAD_TTL_MS = 10 * 60_000

/** Today's answer: ask git for the repo's default branch, falling back to `main`. */
async function defaultBranchFromGit(repoPath: string): Promise<string> {
  try {
    const { stdout } = await runFile(
      'git',
      ['-C', repoPath, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
      GIT_OPTS
    )
    const short = stdout.trim()
    if (!short) return 'main'
    return short.startsWith('origin/') ? short.slice('origin/'.length) : short
  } catch {
    return 'main'
  }
}

/**
 * Resolves the repo's default branch, falling back to `main`.
 *
 * BUG-240: `origin/HEAD` is read from the repo's own file, so the answer follows it the
 * moment it moves and costs no spawn. A repo without one (or one this reader cannot
 * judge) asks git, and the former keeps its `main` fallback for 10 minutes.
 */
async function defaultBranchOf(repoPath: string): Promise<string> {
  const dirs = await resolveGitDirs(repoPath)
  if (dirs === null || dirs === UNSURE) return defaultBranchFromGit(repoPath)
  const target = await readSymbolicRef(dirs, 'refs/remotes/origin/HEAD')
  if (target === UNSURE) return defaultBranchFromGit(repoPath)
  if (target !== null) {
    const name = target.startsWith('refs/remotes/origin/')
      ? target.slice('refs/remotes/origin/'.length)
      : ''
    return name || defaultBranchFromGit(repoPath)
  }
  const hit = defaultBranchCache.get(dirs.commonDir)
  if (hit && Date.now() - hit.at < NO_ORIGIN_HEAD_TTL_MS) return hit.name
  const entry = { at: Date.now(), name: defaultBranchFromGit(repoPath) }
  defaultBranchCache.set(dirs.commonDir, entry)
  return entry.name
}

/**
 * One PR read: the PRs, whether `gh` is usable, and why a usable one failed. `at` is when the PRs were
 * read (epoch-ms), which can be before this ask; a failed read has none.
 */
type PrFetch = {
  prs: PrEntry[]
  ghAvailable: boolean
  ghFailure: GhFailure | null
  at?: number
}

/**
 * Automations P5 S-8: the PR stack reads pull requests only through the app's shared GitHub reader
 * (`automations/github-reader.ts`), so the canvas, the mission reads and every automation on a repo
 * share one read per reader period (PRD AC-19, D-11). A test swaps it with {@link usePrReaderForTest}.
 */
let prReader: GithubReader = githubReader

/** The PR lists kept on disk, for the first open after a launch (T83). */
const appPrLists = createPrListFiles({
  dir: () => path.join(app.getPath('userData'), 'pr-lists'),
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms).unref()
})
let prLists: PrListFiles = appPrLists

/**
 * Test seam: read PRs through `reader` (`null` puts the app's reader back), and keep its lists in
 * `lists` when given.
 */
export function usePrReaderForTest(reader: GithubReader | null, lists?: PrListFiles): void {
  prReader = reader ?? githubReader
  linkFailures.clear()
  prLists = lists ?? appPrLists
  if (reader && lists) lists.follow(reader)
}

/**
 * A reader answer as the canvas and the mission join read it. `ghAvailable: false` is reserved for
 * "gh genuinely cannot be used here" (no binary, no login, not a GitHub remote). A slow or failed
 * answer from a usable `gh` is `ghFailure` instead: the caller must treat `prs: []` there as
 * "unknown", not "no PRs" (BUG-148). Reads held back by the budget are `rateLimit`, as a throttled
 * `gh` call was before the reader (T611). The reader keeps its last good read on a failure; this
 * answer does not hand it out, so the store keeps its own last good canvas.
 */
export function prFetchOf(read: PrRead): PrFetch {
  switch (read.status) {
    case 'ok':
      return {
        prs: parsePrItems(read.current?.prs ?? []),
        ghAvailable: true,
        ghFailure: null,
        at: read.current?.at
      }
    case 'missing':
    case 'signed-out':
    case 'no-remote':
      return { prs: [], ghAvailable: false, ghFailure: null }
    case 'paused':
      return { prs: [], ghAvailable: true, ghFailure: 'rateLimit' }
    case 'failed': {
      const failure = read.error === undefined ? 'other' : classifyGhFailure(read.error)
      return { prs: [], ghAvailable: failure !== null, ghFailure: failure }
    }
  }
}

/**
 * The repo's PRs from the shared reader, served while the reader's last read is younger than
 * `maxAgeMs`. The canvas' background reload, and a canvas being shown (S-11), ask with the reader's own
 * age ({@link GithubReader.freshMs}), so they share the automations' poll; the manual refresh asks with
 * `0`, a fresh read.
 * The read is charged to consumer `reader` (D-2).
 *
 * It asks by the main checkout, the key the automations ask with, so a canvas or a mission on a linked
 * worktree shares their read. `repoRoot` is cached per directory, and a path outside any git repo is
 * its own root.
 */
async function fetchPrs(repoPath: string, maxAgeMs: number): Promise<PrFetch> {
  return prFetchOf(await prReader.prs(repoRoot(repoPath), { maxAgeMs }))
}

/** The last failed read a link saw, by the main folder it asked by. */
const linkFailures = new Map<string, { at: number; read: PrRead }>()

/**
 * The shared read for a canvas link. The reader keeps a good read for its age; a failed one is kept
 * here for as long, so that boards and `read_canvas` ask a `gh` that fails once an age too. Only the
 * links wait it out: a refresh by hand and the other screens ask the reader as before.
 */
async function readForLinks(root: string): Promise<PrRead & { failedAt?: number }> {
  const held = linkFailures.get(root)
  if (held && Date.now() - held.at < prReader.freshMs()) {
    return { ...held.read, failedAt: held.at }
  }
  const read = await prReader.prs(root, { maxAgeMs: prReader.freshMs() })
  // A paused read asks nothing, so it is asked again as soon as the pause ends.
  if (read.status === 'ok' || read.status === 'paused') {
    linkFailures.delete(root)
    return read
  }
  const at = Date.now()
  linkFailures.set(root, { at, read })
  return { ...read, failedAt: at }
}

/**
 * The shared reader as a canvas board asks it (canvas links S-4): by the main folder and with the
 * reader's own age, so a board shares one read a period with the PR stack and the automations. It
 * never adds to the list the automations poll.
 */
export const sharedPrReads = {
  read: readForLinks,
  last: (root: string) => prReader.lastPrs(root),
  ageMs: () => prReader.freshMs(),
  onRead: (listener: (root: string, read: PrRead) => void): (() => void) =>
    prReader.onRead((event) => {
      if (event.kind === 'prs') listener(event.repo, event.read)
    })
}

/**
 * How long one PR read serves the mission reads of a repo (Mission v3 §3.8): 60 s, stretched to
 * 5 min while the GitHub budget is `low`, and kept as the last known value while reads are paused
 * (T611). Read per call, so a state change applies to the next read.
 */
const prCacheTtlMs = missionCacheTtlMs

/**
 * Mission v3 §3.8 — {@link fetchPrs} for the mission reads, at {@link prCacheTtlMs}, or at the reader's
 * own period when that is longer (two minutes past ten polled repos, AC-12). The reader is
 * single flight per repo root and keeps its last good read, so every `mission_get`, every
 * `mission:list` derive and every door re-derive (MCP and IPC run in this one main process) share one
 * read, and share it with the canvas and the automations too (S-8). A failure is not served: the
 * next read retries.
 */
function fetchPrsCached(repoPath: string): Promise<PrFetch> {
  return fetchPrs(repoPath, Math.max(prCacheTtlMs(), prReader.freshMs()))
}

/** `pending`, or the "gh could not answer in time" result once `ms` elapses. */
async function withinBudget(pending: Promise<PrFetch>, ms: number | undefined): Promise<PrFetch> {
  if (ms === undefined) return pending
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<PrFetch>((resolve) => {
    timer = setTimeout(() => resolve({ prs: [], ghAvailable: false, ghFailure: null }), ms)
  })
  try {
    return await Promise.race([pending, late])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * T275 — unresolved review threads for every open PR, in ONE `gh api graphql`
 * call (1 rate-limit point for the whole repo — see `REVIEW_THREADS_QUERY`).
 * `gh pr list --json` has no field for thread resolution; it exists only on
 * GraphQL's `reviewThreads`.
 *
 * Degrades exactly like {@link fetchPrs}: a missing or unauthenticated `gh`, a
 * spent rate limit, or a non-GitHub remote (the `{owner}`/`{repo}` placeholders
 * then fail to resolve) is `null` — no thread data, an unchanged canvas — and
 * never a throw.
 */
async function fetchReviewThreads(repoPath: string): Promise<Map<number, PrThreadCounts> | null> {
  try {
    const { stdout } = await runGh(
      [
        'api',
        'graphql',
        '-F',
        'owner={owner}',
        '-F',
        'name={repo}',
        '-f',
        `query=${REVIEW_THREADS_QUERY}`
      ],
      { ...GH_OPTS, cwd: repoPath, consumer: 'pr-stack', resource: 'graphql' }
    )
    return parseReviewThreads(stdout)
  } catch {
    return null
  }
}

/** How many behind counts are read at once. */
const BEHIND_PARALLEL = 8

/**
 * How many commits each PR branch is behind its base — the "4 behind" chip's
 * magnitude. Best-effort and individually guarded.
 *
 * A measured `0` IS recorded (T274): it is the only evidence the card has for
 * "up to date". A branch that is not fetched locally has no key at all, which
 * the card reads as "could not measure locally" — never as zero. Whether the
 * chip shows at all is decided with GitHub's `mergeStateStatus`
 * (`prBehindState()` in `pr-stack-format.ts`); this count only enriches it.
 * The yardstick is the PR's own base (`behindBaseRef()`), and both it and the
 * parse (`parseBehindCount()`) are unit-tested in `pr-stack-core`.
 */
async function behindCounts(repoPath: string, graph: PrGraph): Promise<Record<number, number>> {
  const out: Record<number, number> = {}
  // At most BEHIND_PARALLEL `git rev-list` at once: many open PRs must not fork one git per PR.
  await mapLimit(graph.nodes, BEHIND_PARALLEL, async (node) => {
    const base = behindBaseRef(node, graph.defaultBranch)
    try {
      const { stdout } = await runFile(
        'git',
        ['-C', repoPath, 'rev-list', '--count', `${node.pr.branch}..${base}`],
        GIT_OPTS
      )
      const n = parseBehindCount(stdout)
      if (n !== null) out[node.pr.number] = n
    } catch {
      /* branch not present locally — no count, and that is not an error */
    }
  })
  return out
}

/**
 * Builds the snapshot for one repo.
 *
 * `worktrees` is supplied by the caller (the Reaper snapshot already knows
 * every worktree and its {@link import('./reaper/reaper-core').ReapVerdict}),
 * so the verdict is never recomputed here — the canvas and the Cleanup view
 * must never disagree about whether a worktree is done with.
 */
export async function loadPrStack(
  repoPath: string,
  worktrees: WorktreeNode[] = [],
  opts: { background?: boolean; opening?: boolean } = {}
): Promise<PrStackSnapshot> {
  // Started first and awaited last: the thread query overlaps the branch
  // probe, `gh pr list` and the behind fan-out instead of queueing after them,
  // so it costs a refresh no extra wall-clock beyond its own round trip.
  const threadsPending = fetchReviewThreads(repoPath)
  const defaultBranch = await defaultBranchOf(repoPath)
  const { prs, ghAvailable, ghFailure, at } = await fetchPrs(
    repoPath,
    opts.background === true || opts.opening === true ? prReader.freshMs() : 0
  )
  const topology = buildGraph(prs, defaultBranch)
  const [behind, threads] = await Promise.all([behindCounts(repoPath, topology), threadsPending])
  return snapshotOf(repoPath, withReviewThreads(topology, threads), worktrees, {
    // The age of the PRs shown: a background reload or an open can take them from an earlier shared read.
    fetchedAt: at ?? Date.now(),
    ghAvailable,
    ghFailure,
    behind
  })
}

/** The canvas payload of one graph: its layout, edges and counts. */
function snapshotOf(
  repoPath: string,
  graph: PrGraph,
  worktrees: WorktreeNode[],
  read: Pick<PrStackSnapshot, 'fetchedAt' | 'ghAvailable' | 'ghFailure' | 'behind'>
): PrStackSnapshot {
  const { placements, width, height } = layoutGraph(graph)
  return {
    repoPath,
    defaultBranch: graph.defaultBranch,
    graph,
    placements,
    edges: graphEdges(graph, worktrees),
    // A harvestable worktree leaves the graph for the tray; live ones stay.
    worktrees,
    kpis: kpis(graph),
    world: { width, height },
    shape: shapeKey(graph),
    ...read
  }
}

/** A linked worktree's git state plus the PRs whose head is its branch (T358 S6). */
export interface WorktreePrJoin {
  exists: boolean
  /** `null` for a detached HEAD or a path git cannot read. */
  branch: string | null
  head: { sha: string; subject: string; at: string } | null
  /**
   * T547: commits on this worktree's HEAD beyond its step's base — the branch
   * its open PR merges into, else the repo's default branch. Absent when git
   * could not count — never `0` for "unknown".
   */
  commits?: number
  prs: PrEntry[]
}

/** {@link findPrsForWorktrees}'s answer, keyed by the refs it was asked about. */
export interface MissionPrJoin {
  /** `null` when nothing needed `gh` (it was never called); `false` when it is absent or failed. */
  ghAvailable: boolean | null
  worktrees: Record<string, WorktreePrJoin>
  branches: Record<string, PrEntry[]>
  /** `null` for a number not in the repo's recent PRs (or when `gh` is unavailable). */
  numbers: Record<number, PrEntry | null>
}

/** Today's count: the first base ref that resolves wins; `undefined` when none does. */
async function commitsAheadFromGit(
  worktreePath: string,
  bases: readonly string[]
): Promise<number | undefined> {
  for (const base of bases) {
    for (const ref of [`origin/${base}`, base]) {
      try {
        const { stdout } = await runFile(
          'git',
          ['-C', worktreePath, 'rev-list', '--count', `${ref}..HEAD`],
          GIT_OPTS
        )
        const n = Number(stdout.trim())
        if (Number.isInteger(n) && n >= 0) return n
      } catch {
        /* this base ref does not exist here — try the next */
      }
    }
  }
  return undefined
}

/** The sha `HEAD` points at, read from the git dir; `UNSURE` / `null` when it cannot be. */
async function headShaOf(
  dirs: GitDirs
): Promise<{ sha: string; symbolic: string } | typeof UNSURE | null> {
  const head = await readHead(dirs)
  if (head === UNSURE) return UNSURE
  if (head.kind === 'detached') return { sha: head.sha, symbolic: 'detached' }
  const sha = await readRef(dirs, head.ref)
  if (sha === UNSURE) return UNSURE
  return sha === null ? null : { sha, symbolic: head.ref }
}

/**
 * Commits HEAD holds beyond `base` — the branch the step's open PR merges into,
 * else the repo's default branch — or `undefined` when no base ref resolves here
 * (a fresh clone with neither `origin/<base>` nor the local branch). A stacked
 * unit therefore counts only its own commits, not its parents'.
 * `origin/<base>` wins over the local branch: the local one may have moved.
 *
 * BUG-240: the answer is a pure function of HEAD's sha and of every ref a candidate
 * name can resolve to, so it is cached under exactly those. Anything the ref reader
 * cannot judge runs the spawn loop and stores nothing.
 */
async function commitsAhead(
  worktreePath: string,
  prBase: string | undefined
): Promise<number | undefined> {
  const defaultBranch = await defaultBranchOf(worktreePath)
  const bases = [prBase, defaultBranch].filter(
    (b, i, all): b is string => !!b && all.indexOf(b) === i
  )
  const dirs = await resolveGitDirs(worktreePath)
  if (dirs === null || dirs === UNSURE) return commitsAheadFromGit(worktreePath, bases)
  const head = await headShaOf(dirs)
  if (head === null || head === UNSURE) return commitsAheadFromGit(worktreePath, bases)

  // Every ref `git rev-list <name>..HEAD` could resolve `<name>` through.
  const names = bases.flatMap((b) => [`origin/${b}`, b])
  const shas: string[] = []
  for (const name of names) {
    for (const ref of [`refs/heads/${name}`, `refs/remotes/${name}`, `refs/tags/${name}`]) {
      const sha = await readRef(dirs, ref)
      if (sha === UNSURE) return commitsAheadFromGit(worktreePath, bases)
      shas.push(sha ?? 'missing')
    }
  }
  const key = [dirs.commonDir, head.sha, prBase ?? '', defaultBranch, shas.join(',')].join('\0')
  return singleFlight(aheadCache, key, () => commitsAheadFromGit(worktreePath, bases))
}

/** Branch + head commit of one worktree path, asked of git (two spawns). */
async function worktreeHeadFromGit(worktreePath: string): Promise<Omit<WorktreePrJoin, 'prs'>> {
  try {
    const { stdout } = await runFile(
      'git',
      ['-C', worktreePath, 'log', '-1', '--format=%H%x00%s%x00%cI'],
      GIT_OPTS
    )
    const [sha = '', subject = '', at = ''] = stdout.trim().split('\u0000')
    let branch: string | null = null
    try {
      const ref = await runFile(
        'git',
        ['-C', worktreePath, 'rev-parse', '--abbrev-ref', 'HEAD'],
        GIT_OPTS
      )
      const name = ref.stdout.trim()
      branch = name && name !== 'HEAD' ? name : null
    } catch {
      /* unborn or unreadable HEAD — no branch to join on */
    }
    return { exists: true, branch, head: sha ? { sha, subject, at } : null }
  } catch {
    return { exists: false, branch: null, head: null }
  }
}

/**
 * Branch + head commit of one worktree path; `exists: false` when git cannot read it.
 *
 * BUG-240: a path that is not a working tree is answered without a spawn (git's
 * failure is the only answer it could give). A working tree is cached under
 * `(git dir, head sha, symbolic ref)`: the subject and date are fixed by the sha, so
 * a hit is exact and a commit or checkout changes the key.
 */
async function worktreeHead(worktreePath: string): Promise<Omit<WorktreePrJoin, 'prs'>> {
  const dirs = await resolveGitDirs(worktreePath)
  if (dirs === null) return { exists: false, branch: null, head: null }
  if (dirs === UNSURE) return worktreeHeadFromGit(worktreePath)
  const head = await headShaOf(dirs)
  if (head === null || head === UNSURE) return worktreeHeadFromGit(worktreePath)
  const found = await singleFlight(
    headCache,
    [dirs.gitDir, head.sha, head.symbolic].join('\0'),
    () => worktreeHeadFromGit(worktreePath),
    (v) => v.exists
  )
  // A copy per caller: the cached object must not be shared into a mutable result.
  return { ...found, head: found.head ? { ...found.head } : null }
}

/**
 * T358 S6 — the one join `mission_get` reads commits and PRs through (design
 * §7): each linked worktree → its branch, head commit and the PRs whose head is
 * that branch; plus bare branches (a card's `executedIn`) and PR numbers (a
 * `pr` link). The PRs come from the shared reader ({@link fetchPrsCached}), asked
 * ONCE for the repo, so a mission with many links costs at most one read — shared by every mission
 * of that repo, the card watch, the canvas and the automations for a minute or the reader's period.
 *
 * Degrades like the canvas: `gh` absent or failing is `ghAvailable: false` with
 * empty PR lists, never a throw. `gh` is not called at all when no ref needs it.
 * A PR number is looked up among the PRs the shared reader holds: every open one (up to 200) and
 * the newest 100 of any state.
 *
 * `waitMs` bounds how long THIS call waits for `gh` (a door's re-derive): past
 * it the answer is `ghAvailable: false` — the mission reads its sticky
 * last-known states — while the fetch runs on and lands in the cache.
 */
export async function findPrsForWorktrees(
  repoPath: string,
  refs: { worktrees: readonly string[]; branches: readonly string[]; numbers: readonly number[] },
  opts: { waitMs?: number; skipGh?: boolean } = {}
): Promise<MissionPrJoin> {
  const heads = await Promise.all(refs.worktrees.map(worktreeHead))
  const wanted = new Set([...refs.branches, ...heads.flatMap((h) => (h.branch ? [h.branch] : []))])
  // `skipGh` (T611 D-5, a delivered mission): local git facts only, GitHub is not asked.
  const needsGh = opts.skipGh !== true && (wanted.size > 0 || refs.numbers.length > 0)
  const fetched = needsGh ? await withinBudget(fetchPrsCached(repoPath), opts.waitMs) : null
  const prs = fetched?.prs ?? []
  // A transient failure is "absent or failed" here too: this join has no
  // previous snapshot to fall back on, so it reports what it could not read.
  const ghAvailable = fetched ? fetched.ghAvailable && fetched.ghFailure === null : null
  const onBranch = (branch: string | null): PrEntry[] =>
    branch ? prs.filter((p) => p.branch === branch) : []
  const worktrees: Record<string, WorktreePrJoin> = {}
  // T547: commits are counted from the open PR's base once the PRs are known.
  const commits = await Promise.all(
    refs.worktrees.map((wt, i) =>
      heads[i].head
        ? commitsAhead(wt, onBranch(heads[i].branch).find((p) => p.state === 'OPEN')?.base)
        : undefined
    )
  )
  refs.worktrees.forEach((wt, i) => {
    worktrees[wt] = {
      ...heads[i],
      ...(commits[i] !== undefined ? { commits: commits[i] } : {}),
      prs: onBranch(heads[i].branch)
    }
  })
  const branches: Record<string, PrEntry[]> = {}
  for (const b of refs.branches) branches[b] = onBranch(b)
  const numbers: Record<number, PrEntry | null> = {}
  for (const n of refs.numbers) numbers[n] = prs.find((p) => p.number === n) ?? null
  return { ghAvailable, worktrees, branches, numbers }
}

/** How long a `pending` main-CI verdict is trusted before `gh` is asked again. */
const CI_PENDING_TTL_MS = 60_000
/** How long a finished (or empty) main-CI verdict is trusted — a CI re-run shows within this. */
const CI_FINISHED_TTL_MS = 10 * 60_000

/** A merged PR's merge-commit oid, or `null` when `gh` reports none. */
async function mergeOidOf(repoPath: string, number: number): Promise<string | null> {
  const view = await runGh(['pr', 'view', String(number), '--json', 'mergeCommit'], {
    ...GH_OPTS,
    cwd: repoPath,
    consumer: 'missions',
    resource: 'graphql'
  })
  const oid = (JSON.parse(view.stdout) as { mergeCommit?: { oid?: unknown } | null }).mergeCommit
    ?.oid
  return typeof oid === 'string' && oid.length > 0 ? oid : null
}

/** The verdict of commit `oid`'s workflow runs, held per its own freshness window. */
function verdictOf(repoPath: string, oid: string): Promise<GateCi> {
  const key = `${repoPath}#${oid}`
  const hit = verdictCache.get(key)
  // T611: a `low` budget stretches the window, an `exhausted` one keeps the last verdict.
  if (
    hit &&
    (hit.settledAt === null || Date.now() - hit.settledAt < Math.max(hit.ttlMs, prCacheTtlMs()))
  ) {
    return hit.result
  }
  const fresh = {
    settledAt: null as number | null,
    ttlMs: CI_FINISHED_TTL_MS,
    result: runGh(
      ['run', 'list', '--commit', oid, '--limit', '30', '--json', 'status,conclusion'],
      { ...GH_OPTS, cwd: repoPath, consumer: 'missions', resource: 'rest' }
    ).then(({ stdout }) => ciOfRuns(JSON.parse(stdout) as CiRun[]))
  }
  verdictCache.set(key, fresh)
  fresh.result.then(
    (verdict) => {
      fresh.settledAt = Date.now()
      fresh.ttlMs = verdict === 'pending' ? CI_PENDING_TTL_MS : CI_FINISHED_TTL_MS
    },
    () => {
      if (verdictCache.get(key) === fresh) verdictCache.delete(key)
    }
  )
  return fresh.result
}

/**
 * CI of PR `number`'s merge commit on the default branch; `null` when it cannot be read.
 * BUG-240: the merge commit of a merged PR never changes, so it is asked once per
 * process; the runs are asked again only when their cached verdict has aged out.
 */
async function mainCiOf(repoPath: string, number: number): Promise<GateCi | null> {
  const oid = await singleFlight(
    mergeOidCache,
    `${repoPath}#${number}`,
    () => mergeOidOf(repoPath, number),
    (v) => v !== null
  )
  return oid === null ? null : verdictOf(repoPath, oid)
}

/**
 * Campaign spec §3.2 `main` gate — the CI status of each merged PR's merge commit
 * on the default branch (`gh pr view --json mergeCommit`, then the workflow runs of
 * that commit). Degrades like {@link findPrsForWorktrees}: `gh` absent or failing is
 * `ghAvailable: false` with no answers, never a throw, so the caller reads its sticky
 * last-known value. `waitMs` bounds how long THIS call waits; the lookup keeps running
 * and lands in the caches above.
 */
export async function findMainCi(
  repoPath: string,
  numbers: readonly number[],
  opts: { waitMs?: number } = {}
): Promise<{ ghAvailable: boolean | null; byNumber: Record<number, GateCi | null> }> {
  if (numbers.length === 0) return { ghAvailable: null, byNumber: {} }
  const repo = path.resolve(repoPath)
  const byNumber: Record<number, GateCi | null> = {}
  let failed = false
  const one = async (n: number): Promise<void> => {
    try {
      byNumber[n] = await mainCiOf(repo, n)
    } catch {
      failed = true
    }
  }
  const all = Promise.all(numbers.map(one))
  if (opts.waitMs === undefined) await all
  else {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), opts.waitMs)
    })
    try {
      if ((await Promise.race([all.then(() => 'done' as const), late])) === 'late') failed = true
    } finally {
      clearTimeout(timer)
    }
  }
  return { ghAvailable: !failed, byNumber: failed ? {} : byNumber }
}

/**
 * How long a base branch's tip verdict is trusted. The tip moves with every merge, so it is held far
 * shorter than a merge commit's finished verdict: a fix that turned the branch green must show within
 * about a minute. A `low` GitHub budget stretches it, like every other mission read (T611).
 */
const TIP_TTL_MS = 60_000

/**
 * CI of the commit at the tip of `branch`: the newest run's commit, with every run of that commit.
 * `gh run list --branch` lists newest first, so one call answers it. No runs is `unknown`.
 */
function tipVerdictOf(repoPath: string, branch: string): Promise<GateCi> {
  const key = `${repoPath}#${branch}`
  const hit = tipVerdictCache.get(key)
  if (
    hit &&
    (hit.settledAt === null || Date.now() - hit.settledAt < Math.max(TIP_TTL_MS, prCacheTtlMs()))
  ) {
    return hit.result
  }
  const fresh = {
    settledAt: null as number | null,
    result: runGh(
      ['run', 'list', '--branch', branch, '--limit', '30', '--json', 'headSha,status,conclusion'],
      { ...GH_OPTS, cwd: repoPath, consumer: 'missions', resource: 'rest' }
    ).then(({ stdout }) => {
      const runs = JSON.parse(stdout) as CiRun[]
      const tip = runs[0]?.headSha
      return ciOfRuns(tip === undefined ? runs.slice(0, 1) : runs.filter((r) => r.headSha === tip))
    })
  }
  tipVerdictCache.set(key, fresh)
  fresh.result.then(
    () => {
      fresh.settledAt = Date.now()
    },
    () => {
      if (tipVerdictCache.get(key) === fresh) tipVerdictCache.delete(key)
    }
  )
  return fresh.result
}

/**
 * BUG-294 — the CI of the current tip of each base branch: "is main red NOW". One `gh run list` per
 * branch (never one per mission step), held {@link TIP_TTL_MS}. Degrades like {@link findMainCi}: a failed
 * or late read is `ghAvailable: false` with no answers, never a throw, so the caller keeps the merge
 * commits' own verdicts. `waitMs` bounds how long THIS call waits; the lookup lands in the cache.
 */
export async function findBaseCi(
  repoPath: string,
  bases: readonly string[],
  opts: { waitMs?: number } = {}
): Promise<{ ghAvailable: boolean | null; byBase: Record<string, GateCi | null> }> {
  if (bases.length === 0) return { ghAvailable: null, byBase: {} }
  const repo = path.resolve(repoPath)
  const byBase: Record<string, GateCi | null> = {}
  let failed = false
  const one = async (b: string): Promise<void> => {
    try {
      byBase[b] = await tipVerdictOf(repo, b)
    } catch {
      failed = true
    }
  }
  const all = Promise.all([...new Set(bases)].map(one))
  if (opts.waitMs === undefined) await all
  else {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), opts.waitMs)
    })
    try {
      if ((await Promise.race([all.then(() => 'done' as const), late])) === 'late') failed = true
    } finally {
      clearTimeout(timer)
    }
  }
  return { ghAvailable: !failed, byBase: failed ? {} : byBase }
}

/** The last snapshot served per repo: what a skipped background refresh hands back (T611). */
const lastSnapshots = new Map<string, PrStackSnapshot>()

/**
 * `pr-stack:load` behind the GitHub budget (T611, AC-5/AC-6). A load on open — and the manual
 * refresh — always runs. A BACKGROUND refresh (the canvas' interval timer passes
 * `{ background: true }`) is skipped while the budget is `low` (when the operator keeps "pause PR
 * Stack when low" on) or `exhausted`: the last snapshot comes back, with the worktrees the caller
 * just sent, and no `gh` call is spent. With nothing to serve yet, the load runs.
 * `{ opening: true }` (the canvas being shown) runs too, but takes the shared read while it is fresh (S-11).
 */
export async function loadPrStackThrottled(
  repoPath: string,
  worktrees: WorktreeNode[] = [],
  opts: { background?: boolean; opening?: boolean } = {}
): Promise<PrStackSnapshot> {
  const key = path.resolve(repoPath)
  const last = lastSnapshots.get(key)
  if (opts.background === true && last && prStackBackgroundPaused()) {
    return { ...last, worktrees, edges: graphEdges(last.graph, worktrees) }
  }
  const snap = await loadPrStack(repoPath, worktrees, opts)
  // A failed read is "unknown", not a snapshot worth serving later.
  if (snap.ghAvailable && snap.ghFailure === null) lastSnapshots.set(key, snap)
  return snap
}

/**
 * T83: the canvas of what is already known, without asking GitHub; `null` when nothing is. The renderer
 * asks for it next to the load of an open, paints it at once, and replaces it when the load lands, so
 * the open costs the same one read. The PRs are the shared reader's last read, whoever asked for it and
 * whatever its age, else the list saved on disk (the first open after a launch). `fetchedAt` is that
 * read's own time.
 *
 * When that read is the one behind the last canvas served, the whole canvas comes back. Otherwise the
 * review threads and behind counts are left out, which the cards read as "not known", never as zero:
 * counting them takes a GitHub call and one `git` per PR.
 */
export async function lastPrStack(
  repoPath: string,
  worktrees: WorktreeNode[] = []
): Promise<PrStackSnapshot | null> {
  const root = repoRoot(repoPath)
  const known = prReader.lastPrs(root) ?? (await prLists.read(root))
  if (!known) return null
  const last = lastSnapshots.get(path.resolve(repoPath))
  if (last && last.fetchedAt === known.at) {
    return { ...last, worktrees, edges: graphEdges(last.graph, worktrees) }
  }
  const graph = buildGraph(parsePrItems(known.prs), await defaultBranchOf(repoPath))
  return snapshotOf(repoPath, graph, worktrees, {
    fetchedAt: known.at,
    ghAvailable: true,
    ghFailure: null,
    behind: {}
  })
}

/** A `gh`/`git` round-trip for a link click must not stall the click for long. */
const LINK_OPTS = { windowsHide: true, timeout: 5_000, maxBuffer: 1 << 20 } as const

/**
 * Option+click on a PR link in a transcript: the PR number when `url` is an
 * OPEN pull request of this folder's own repo, else `null` (the renderer then
 * falls back to the browser). Never rejects — a missing or unauthenticated
 * `gh`, a timeout or any other error is simply "not resolvable".
 */
async function resolvePrLink(
  folderPath: unknown,
  url: unknown
): Promise<{ prNumber: number } | null> {
  if (typeof folderPath !== 'string' || !folderPath || typeof url !== 'string') return null
  try {
    const { stdout: remote } = await runFile(
      'git',
      ['-C', folderPath, 'remote', 'get-url', 'origin'],
      LINK_OPTS
    )
    const prNumber = matchPrLinkToRemote(remote, url)
    if (prNumber === null) return null
    const { stdout } = await runGh(['pr', 'view', String(prNumber), '--json', 'state'], {
      ...LINK_OPTS,
      cwd: folderPath,
      consumer: 'pr-stack',
      resource: 'graphql'
    })
    return isOpenPrViewJson(stdout) ? { prNumber } : null
  } catch {
    return null
  }
}

/** Registers the renderer-facing channels. Called once from `src/main/index.ts`. */
export function registerPrStack(): void {
  appPrLists.follow(githubReader)
  ipcMain.handle(
    'pr-stack:load',
    async (
      _e,
      repoPath: string,
      worktrees?: WorktreeNode[],
      opts?: { background?: boolean; opening?: boolean }
    ): Promise<PrStackSnapshot> =>
      loadPrStackThrottled(repoPath, Array.isArray(worktrees) ? worktrees : [], opts)
  )
  ipcMain.handle(
    'pr-stack:last',
    async (_e, repoPath: string, worktrees?: WorktreeNode[]): Promise<PrStackSnapshot | null> =>
      lastPrStack(repoPath, Array.isArray(worktrees) ? worktrees : [])
  )
  ipcMain.handle('pr-stack:resolveLink', (_e, folderPath: unknown, url: unknown) =>
    resolvePrLink(folderPath, url)
  )
  // Whole-object GET/PUT, same contract shape as the Reaper's prefs verbs —
  // the normalization on the way in is what makes a corrupt file harmless.
  ipcMain.handle('pr-stack:prefs', async (): Promise<PrStackPrefs> => readPrefs())
  ipcMain.handle('pr-stack:setPrefs', async (_e, raw: unknown): Promise<PrStackPrefs> =>
    writePrefs(raw)
  )
}
