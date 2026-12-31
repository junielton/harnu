// Gathers everything a GC cycle and the `gc:snapshot` read need (design: workspace-gc §3.1):
// the last Reaper scan, the Docker picture, the sessions per folder and the prefs, joined into
// worktree bundles. It reuses both existing scans and invents no new probing.
//
// env-bound (electron, docker, git, node:fs) ⇒ e2e-only per ADR-0001; every decision it feeds
// is made by the pure cores, which are unit-tested.

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { app } from 'electron'
import { getFleetFolders } from '../fleet-model'
import { readUserProjects } from '../user-projects'
import {
  computeFolderSets,
  lastFateInputs,
  lastRepoScans,
  lastSnapshot,
  listAllWorktreePaths,
  listLockedWorktreePaths,
  type RepoScan
} from '../reaper/scanner-shell'
import { inspectAll, runDocker } from '../containers/containers-shell'
import { journalFile, readJournal as readContainersJournal } from '../containers/containers-journal'
import {
  COMPOSE_PROJECT_LABEL,
  COMPOSE_WORKING_DIR_LABEL,
  attributionRung,
  groupStacks,
  harnuStopTimes,
  normalizePath,
  parseDfVolumes,
  type InspectedContainer,
  type KnownFolder,
  type VolumeFact
} from '../containers/containers-core'
import {
  buildBundles,
  composeDefaultProject,
  containerFolderPaths,
  staleReleases,
  withDockerBlind,
  type CanonicalPath
} from './bundle-core'
import {
  dockerDaemonDown,
  dockerIsUnavailable,
  findForeignCheckouts,
  resolveRealPaths
} from './gc-shell'
import { collectForeignCheckouts } from './gc-foreign'
import { lockedItemIds } from './gc-locked'
import { operationsOf } from './gc-operation'
import { botsByItem, readBotClaims } from './gc-bots'
import { sessionsFromFleet } from './gc-sessions'
import {
  attributeBySlug,
  fsTranscriptProbe,
  mergeActivityFolders,
  scanTranscripts,
  withGraceUnknown
} from './gc-transcripts'
import {
  buildDirExists,
  foldersForBundles,
  existenceCandidates,
  hiddenWhenCandidates,
  orphanVolumeItems,
  toHousekeepingVolumes,
  volumeGuards,
  type OrphanVolumeItem
} from './gc-housekeeping-input'
import { planHousekeeping } from './housekeeping-core'
import { scanProjectFiles, type FsProbe, type ProjectFile } from './gc-project-files'
import {
  NO_DOCKER_CARD,
  dockerCardFacts,
  withOrphanVolumesHidden,
  type GcDockerCard
} from './gc-docker-card'
import { gatherArchives, gatherTrash } from './gc-exhaust-shell'
import type { GcArchivesCard, GcTrashCard } from './gc-wire'
import type { GcGather } from './gc-cycle'
import { realOrphanSource, type OrphanSource } from './gc-orphan-shell'
import {
  listComposeNetworks,
  planStackLeftovers,
  type StackLeftoverItem
} from './gc-stack-leftovers'
import type { OrphanTranscriptItem } from './gc-orphan-transcripts'
import { judgeKeeps, type StaleKeep } from './gc-keep'
import {
  SHELVED_FILE,
  readShelvedForUpdate,
  shelvedFolders,
  type ShelvedEntry
} from './shelve-store'
import type { GcPrefs, PrBindingRef } from './gc-prefs'
import { getUserProjectCleanOnPrMerge } from '../user-projects'
import { getTaskStates } from '../hook-bridge'
import { liveSessionKeys } from '../pty'
import { holdsTarget, yourMoveGuardStore } from '../your-move/guard'
import { isInside } from '../containers/containers-core'
import { canonicalPathKey, type WorktreeBundle } from './bundle-core'
import { sessionActivityAt } from './gc-sessions'
import { shelveCandidate } from './shelve-eligibility-core'
import { readShelveManifest } from './shelve-manifest-shell'
import {
  applyPrBindings,
  staleBindings,
  type OpenSession,
  type PrArchive,
  type PrBindingInput,
  type PrNotice,
  type PrRelease
} from './pr-binding-core'

/** A gather plus what only the snapshot needs. */
export interface GcGathered extends GcGather {
  scannedAt: number
  /** Real paths of everything the bundles were built from; the Containers feed is keyed on them. */
  canonical: CanonicalPath
  df: Map<string, VolumeFact>
  /** False when docker was absent or down, so `df` and the container list say nothing. */
  dockerAvailable: boolean
  /** The Docker card's figures; null inside when docker could not answer. */
  docker: GcDockerCard
  orphanVolumes: OrphanVolumeItem[]
  /** Transcript folders of folders that are gone, none of them live or parked (AC-D1). */
  orphanTranscripts: OrphanTranscriptItem[]
  /** Stopped containers, networks and volumes a removed worktree's stack left in Docker (AC-D3). */
  stackLeftovers: StackLeftoverItem[]
  /**
   * Compose projects Docker still holds anything of (a container or a network), or every
   * remembered project when the network listing failed: the leftovers file forgets none of these.
   */
  leftoverProjectsAlive: string[]
  /** Keep marks whose branch fate has changed since; the caller clears them from the prefs. */
  staleKeeps: StaleKeep[]
  /** Releases whose bundle is gone or no longer strongly merged; the caller clears them. */
  staleReleases: string[]
  /** Items kept although their folder is gone, because a halted cleanup left a note on them. */
  goneItemIds: string[]
  /** What Cleanup's own removals left behind in git: every repo's `refs/archive/**`. */
  archives: GcArchivesCard
  /** What Harnu moved to the OS trash that is still there. */
  trash: GcTrashCard
  /** Worktrees Harnu shelved: folder gone on purpose, branch and archive kept. */
  shelved: ShelvedEntry[]
  /** Folders a session drifted into (C4): a worktree any of them lies in is never shelved. */
  driftedCwds: string[]
  /**
   * What the worktrees' PR bindings lead to (clean-worktree-on-pr-merge). Decided by a persisting
   * gather only; the gatherer persists the releases, runs the archives, posts the notices and drops
   * the stale bindings. Empty on a read-only gather.
   */
  prActions?: PrActions
}

export interface PrActions {
  releases: PrRelease[]
  archives: PrArchive[]
  notices: PrNotice[]
  /** Bindings that no longer apply (see `staleBindings`), as they were judged. */
  staleBindings: PrBindingRef[]
}

const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml']
const SMALL_FILE = 256 * 1024
const DF_OPTS = { windowsHide: true, timeout: 90_000, maxBuffer: 64 << 20 } as const

async function readSmall(file: string): Promise<string | undefined> {
  try {
    const stat = await fs.stat(file)
    if (!stat.isFile() || stat.size > SMALL_FILE) return undefined
    return await fs.readFile(file, 'utf8')
  } catch {
    return undefined
  }
}

/** The compose file a folder would use, read cheaply; the first one that exists wins. */
/** The filesystem as the project-file walk sees it: names, kinds, and small text files only. */
const fsProbe: FsProbe = {
  readdir: async (dir) =>
    (await fs.readdir(dir, { withFileTypes: true })).map((e) => ({
      name: e.name,
      isDir: e.isDirectory()
    })),
  readFile: readSmall
}

/** Files and whether a cap cut the scan short: `truncated` fails closed downstream. */
async function scanFolder(p: string): Promise<{ files: ProjectFile[]; truncated: boolean }> {
  const scanned = await scanProjectFiles(p, fsProbe)
  return { files: scanned.files, truncated: scanned.truncated }
}

async function readComposeFile(dir: string): Promise<string | undefined> {
  for (const name of COMPOSE_FILES) {
    const text = await readSmall(path.join(dir, name))
    if (text !== undefined) return text
  }
  return undefined
}

/**
 * `docker system df -v`, strict: a failure throws when docker is up. A missing volume fact
 * would make a volume another compose project created look owned, so "could not read" must
 * stop the gather rather than read as "no facts".
 */
async function strictVolumeFacts(): Promise<Map<string, VolumeFact>> {
  const { stdout } = await runDocker(
    ['system', 'df', '-v', '--format', '{{json .Volumes}}'],
    DF_OPTS
  )
  return parseDfVolumes(stdout)
}

/** Containers and volume facts; both empty when docker is genuinely absent or down. */
async function dockerPicture(): Promise<{
  containers: InspectedContainer[]
  df: Map<string, VolumeFact>
  available: boolean
  /** The CLI is there but the daemon did not answer: what is "none" here was really "unseen". */
  blind: boolean
}> {
  try {
    const containers = await inspectAll({ strict: true })
    return { containers, df: await strictVolumeFacts(), available: true, blind: false }
  } catch (err) {
    if (dockerIsUnavailable(err)) {
      return { containers: [], df: new Map(), available: false, blind: dockerDaemonDown(err) }
    }
    throw err
  }
}

/** Every folder Harnu knows, hidden ones and every worktree of every repo included. */
async function everyKnownFolder(repoPaths: string[], itemPaths: string[]): Promise<string[]> {
  const [fleet, pinned, worktrees] = await Promise.all([
    getFleetFolders(),
    readUserProjects(),
    listAllWorktreePaths(repoPaths)
  ])
  return [
    ...new Set([
      ...fleet.map((f) => f.path),
      ...pinned.projects.map((p) => p.path),
      ...(pinned.hiddenPaths ?? []),
      ...repoPaths,
      ...itemPaths,
      ...worktrees
    ])
  ]
}

/**
 * The worktrees Harnu shelved. Null when the list is there but cannot be read, which is not an empty
 * one: nothing can then say which missing folders are shelved on purpose.
 */
async function readShelvedList(): Promise<ShelvedEntry[] | null> {
  try {
    return (await readShelvedForUpdate(path.join(app.getPath('userData'), SHELVED_FILE))).entries
  } catch (err) {
    console.warn('[gc] could not read the shelved store', err instanceof Error ? err.message : err)
    return null
  }
}

/** The tip each release was made at; a mark that recorded none is left out and never applies. */
function releasedTipsOf(prefs: GcPrefs): Map<string, string> {
  const tips = new Map<string, string>()
  for (const [id, from] of Object.entries(prefs.releasedFrom)) {
    if (from.localTip) tips.set(id, from.localTip)
  }
  return tips
}

/** The folders among `paths` that are gone. An unreadable one is not gone: it stays. */
async function missingFolders(paths: readonly string[]): Promise<Set<string>> {
  const gone = new Set<string>()
  await Promise.all(
    [...new Set(paths)].map(async (p) => {
      try {
        // lstat: a dangling symlink is still there (its target is what is missing).
        await fs.lstat(p)
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'ENOTDIR') gone.add(p)
      }
    })
  )
  return gone
}

export async function gatherGc(
  prefs: GcPrefs,
  now: number,
  /** Compose project → folders a cleaned worktree ran from (gc-leftovers.ts). */
  rememberedDirs: ReadonlyMap<string, readonly string[]> = new Map(),
  /**
   * Items with a pending failure note. A cleanup that halted after the trash (prune,
   * branch-delete) leaves the folder gone but a git registration and a branch behind: such an
   * item stays visible, so what is left is never silently dropped.
   */
  keepGone: ReadonlySet<string> = new Set(),
  /**
   * False for a read-only gather (an agent's `list_cleanup`): it must not write a file, so the trash
   * ledger is read but not tidied.
   */
  persisting = true,
  /** Where the orphaned transcript folders come from; the real filesystem unless a test says otherwise. */
  orphanSource: OrphanSource = realOrphanSource
): Promise<GcGathered> {
  const snap = lastSnapshot()
  // Read with the snapshot: a scan that ends while this gather runs says nothing about these items.
  const repoScans = lastRepoScans()
  const listed = snap?.repos.flatMap((r) => r.items) ?? []
  // The last scan can still list a worktree that is gone (a clean job just removed it, or
  // someone deleted it by hand). A folder that is not there is not a bundle: left in, it only
  // fails every probe and reads as a "Needs review" ghost. An unreadable folder is not gone.
  const gone = await missingFolders(listed.flatMap((i) => (i.path ? [i.path] : [])))
  const items = listed.filter((i) => !i.path || !gone.has(i.path) || keepGone.has(i.id))
  const goneItemIds = items.filter((i) => i.path && gone.has(i.path)).map((i) => i.id)
  const repoPaths = snap?.repos.map((r) => r.repoPath) ?? []
  const itemPaths = items.flatMap((i) => (i.path ? [i.path] : []))

  const [{ containers, df, available, blind }, sets, fleet, known, journal, lockedPaths, bots] =
    await Promise.all([
      dockerPicture(),
      computeFolderSets(),
      getFleetFolders(),
      everyKnownFolder(repoPaths, itemPaths),
      readContainersJournal(journalFile(app.getPath('userData'))),
      listLockedWorktreePaths(repoPaths),
      readBotClaims()
    ])

  // Sessions on real paths: the folders of every running session and every item are read
  // through their real locations, so a session reached through a symlink still counts.
  // Every folder of the transcript index, whoever wrote it (a headless `claude -p` run, a
  // Scheduler worker, a legacy index gone stale), so grace counts any terminal under the
  // worktree, outside Harnu included, and a session parked a while ago.
  const transcripts = await scanTranscripts(fsTranscriptProbe(), Date.now())
  // The worktrees Harnu shelved: missing on purpose, so nothing below may read them as removed.
  // A store that is there but unreadable is not an empty one: without it nothing can say which
  // missing folders are shelved on purpose, so no transcript is offered as an orphan this time.
  const shelvedList = await readShelvedList()
  const shelvedKnown = shelvedList !== null
  const shelved = shelvedList ?? []
  // A transcript whose folder cannot be told still tells something: its project slug. It counts
  // for every worktree that slug could belong to, as either spelling of the path.
  const slugCandidates =
    transcripts.bySlug.length === 0
      ? []
      : [...itemPaths, ...(await Promise.all(itemPaths.map((p) => fs.realpath(p).catch(() => p))))]
  const activity = mergeActivityFolders(
    mergeActivityFolders(fleet, transcripts.folders),
    attributeBySlug(transcripts.bySlug, slugCandidates)
  )
  const sessionCanonical = await resolveRealPaths(
    [...itemPaths, ...activity.map((f) => f.path), ...sets.live, ...sets.inUse],
    (p) => fs.realpath(p)
  )
  const sessions = sessionsFromFleet(activity, sets, sessionCanonical)

  // Read-only listings for the Docker card; skipped, not guessed, when docker is absent.
  const docker = available
    ? await dockerCardFacts((argv) =>
        runDocker(argv, { windowsHide: true, timeout: 60_000, maxBuffer: 8 << 20 })
      )
    : NO_DOCKER_CARD

  // Housekeeping facts first: the bundle builder needs them too. Existence fails closed and
  // explicit project names come from the files, exactly as for the orphan planner.
  const workingDirs = containers.flatMap((c) => c.labels[COMPOSE_WORKING_DIR_LABEL] ?? [])
  const dirExists = await buildDirExists(
    existenceCandidates({ known, workingDirs, remembered: rememberedDirs }),
    (p) => fs.stat(p)
  )
  const sources = await Promise.all(
    known
      .filter((p) => dirExists(p))
      .map(async (p) => ({
        path: p,
        env: await readSmall(path.join(p, '.env')),
        compose: await readComposeFile(p),
        // Subfolders too: docker/compose.yml pins a project just as the root one does.
        ...(await scanFolder(p))
      }))
  )
  const guards = volumeGuards(sources, dirExists)

  const stacks = groupStacks(containers)
  const knownForStacks: KnownFolder[] = itemPaths.map((p) => ({
    path: p,
    lastActivityAt: null,
    liveSessionId: null
  }))
  const stackPaths = new Map<string, string>()
  for (const s of stacks) {
    const { path: attributed } = attributionRung(s.containers, knownForStacks, process.platform)
    if (attributed) stackPaths.set(s.id, attributed)
  }

  // Real paths of everything the bundle builder compares, read once: a symlink or a `..`
  // would otherwise hide that two spellings are the same folder. A path that does not
  // resolve keeps its bundle out of the ready bucket (path-unresolved).
  const canonical = await resolveRealPaths(
    [
      ...itemPaths,
      ...repoPaths,
      ...[...containers, ...stacks.flatMap((s) => s.containers)].flatMap(containerFolderPaths),
      ...sessions.keys(),
      ...stackPaths.values(),
      ...prefs.neverClean,
      ...guards.knownFolders,
      ...lockedPaths,
      ...bots.claims.map((c) => c.folder)
    ],
    (p) => fs.realpath(p)
  )

  // Is another checkout (a worktree of another repo, a plain clone) hiding inside a worktree?
  // One walk per worktree on its real path; a walk that fails leaves the worktree out of the
  // answers, so it can never be ready, and its cause is named in the review reason.
  // A folder that is gone has nothing to walk.
  const foreign = await collectForeignCheckouts(
    items.filter((i) => !goneItemIds.includes(i.id)),
    canonical,
    (p) => findForeignCheckouts(p)
  )

  // Only folders that cannot pose as a worktree nested in a bundle (see foldersForBundles).
  const bundleFolders = foldersForBundles(guards.knownFolders, itemPaths, repoPaths)

  const input = {
    items,
    fateInputs: lastFateInputs(),
    stacks,
    stackPaths,
    containers,
    sessions,
    neverClean: new Set(prefs.neverClean),
    harnuStoppedAt: harnuStopTimes(journal),
    now,
    graceDays: prefs.graceDays,
    volumes: df,
    // A volume is owned only when no other folder may share its project (delta 1, item 1).
    knownFolders: bundleFolders,
    protectedProjects: guards.protectedProjects,
    canonical,
    foreignCheckouts: foreign.found,
    released: new Map(Object.entries(prefs.released)),
    releasedTips: releasedTipsOf(prefs),
    // Git's own lock: such a worktree cannot be unregistered, so it is review, not ready.
    locked: lockedItemIds(items, lockedPaths, canonical, process.platform),
    // A rebase, bisect or git am keeps its state in the folder, on a branch worktree as well.
    operations: await operationsOf(items),
    // A worktree a bot needs is the operator's to remove, never Harnu's.
    bots: botsByItem(items, bots.claims, canonical, process.platform),
    botsUnread: bots.unread
  }
  // A Keep mark holds only while the fate it was made under still holds: judge the fates
  // first, then rebuild with the marks that are still valid.
  let bundles = buildBundles({ ...input, keep: new Set() })
  const { keep, stale: staleKeeps } = judgeKeeps(bundles, prefs.keep)
  if (keep.size > 0) bundles = buildBundles({ ...input, keep })
  // The review reason names the path and says the probe failed; the cause stays in the log.
  for (const [id, cause] of foreign.failed)
    console.warn('[gc] foreign-checkout walk failed', id, cause)
  // A daemon that was down at this scan says nothing about the stacks: no bundle was judged on them.
  if (blind) bundles = withDockerBlind(bundles)

  // The PR each worktree opened: shown on every gather, acted on only by a persisting one.
  const pr = await applyBindings(bundles, {
    prefs,
    now,
    persisting,
    fateInputs: input.fateInputs,
    canonical,
    fleet,
    sessionCanonical,
    driftedCwds: transcripts.drifted,
    activityUnknown: transcripts.rootUnreadable,
    repoScans,
    shelved: shelvedList,
    scannedRepos: repoPaths
  })
  bundles = pr.bundles
  // An unreadable transcripts root says nothing about recent activity: nothing is ready. After the
  // bindings, since a release judges its bucket again.
  if (transcripts.rootUnreadable) bundles = withGraceUnknown(bundles)

  // A release is dropped only when its bundle is in this gather and no longer strongly merged,
  // so a branch that reopens does not come back pre-released. A gather that cannot see the
  // bundle (app start, before the first scan) leaves the mark alone.
  // The cleaned case also needs the disk: only the folders of marks whose bundle is absent
  // from a repo that WAS scanned are looked at, and only "not found" counts as gone.
  const scannedRepos = new Set(repoPaths.map((p) => normalizePath(p, process.platform)))
  const inGather = new Set(bundles.map((b) => b.item.id))
  const missingPaths = await missingFolders(
    Object.keys(prefs.released).flatMap((id) => {
      const from = prefs.releasedFrom[id]
      const scanned = from && scannedRepos.has(normalizePath(from.repoPath, process.platform))
      return from && scanned && !inGather.has(id) ? [from.path] : []
    })
  )
  const staleReleaseIds = staleReleases(bundles, prefs.released, {
    scannedRepos,
    from: prefs.releasedFrom,
    missingPaths
  })
  const volumes = toHousekeepingVolumes(df)
  const housekeeping = {
    volumes,
    containers,
    dirExists,
    knownFolders: known,
    protectedProjects: guards.protectedProjects,
    rememberedDirs,
    protectAllProjects: guards.unresolved
  }
  const orphanNames = planHousekeeping(
    { cacheMaxAgeDays: 0, danglingImages: false, orphanVolumes: true },
    volumes,
    containers,
    dirExists,
    known,
    guards.protectedProjects,
    rememberedDirs,
    guards.unresolved
  ).orphanVolumes

  // The stack leftovers: what the cleanup remembers of removed worktrees' projects. A network
  // listing that fails is "unknown", never "none": nothing is offered and nothing is forgotten.
  const orphanVolumeList = orphanVolumeItems(orphanNames, df)
  const networks = available
    ? await listComposeNetworks((argv) =>
        runDocker(argv, { windowsHide: true, timeout: 60_000, maxBuffer: 8 << 20 })
      ).catch(() => null)
    : []
  const stackLeftovers =
    networks === null
      ? []
      : planStackLeftovers({
          remembered: rememberedDirs,
          dirExists,
          containers,
          networks,
          orphanVolumes: orphanVolumeList,
          // A compose name somewhere could not be resolved: no project is provably nobody's.
          protectAll: guards.unresolved,
          // What a live folder owns is never a leftover: the names the main checkout and every
          // existing worktree pin, and the default name each one runs as.
          protectedProjects: new Set([
            ...guards.protectedProjects,
            ...known.filter((p) => dirExists(p)).map(composeDefaultProject)
          ])
        })
  const leftoverProjectsAlive =
    networks === null
      ? [...rememberedDirs.keys()]
      : [
          ...new Set([
            ...containers.flatMap((c) => {
              const project = c.labels[COMPOSE_PROJECT_LABEL]
              return project ? [project] : []
            }),
            ...networks.map((n) => n.project)
          ])
        ]

  return {
    bundles,
    housekeeping,
    scannedAt: now,
    canonical,
    df,
    dockerAvailable: available,
    // With docker absent there are no volumes to hide, so the card carries no explanation.
    docker: available
      ? withOrphanVolumesHidden(docker, hiddenWhenCandidates(guards.hidden, volumes, containers))
      : docker,
    orphanVolumes: orphanVolumeList,
    stackLeftovers,
    leftoverProjectsAlive,
    orphanTranscripts: shelvedKnown
      ? await orphanSource({
          known,
          repoPaths,
          shelvedFolders: shelvedFolders({ version: 1, entries: shelved })
        })
      : [],
    staleKeeps,
    staleReleases: staleReleaseIds,
    goneItemIds,
    // Their own try/catch inside: a git or trash hiccup never fails the gather.
    archives: await gatherArchives(prefs, now),
    trash: await gatherTrash(undefined, { persist: persisting }),
    shelved,
    driftedCwds: transcripts.drifted,
    prActions: pr.actions
  }
}

/**
 * The sessions open (a live process) in a worktree or any folder under it, with what the archive
 * rules need to know about each. Read once per gather; a worktree is answered from memory.
 */
async function openSessionReader(
  fleet: ReadonlyArray<{
    path: string
    sessions: ReadonlyArray<{ sessionId: string; fileMtime?: number; modified?: string }>
  }>,
  canonical: CanonicalPath
): Promise<(worktreePath: string) => OpenSession[] | null> {
  const live = liveSessionKeys()
  const states = getTaskStates()
  let cards: Set<string> | null
  try {
    const guard = await yourMoveGuardStore()
    cards = new Set(
      guard
        ? guard
            .state()
            .cards.filter(holdsTarget)
            .flatMap((c) => (c.sessionId ? [c.sessionId] : []))
        : []
    )
  } catch {
    cards = null // the queue could not be read: nobody is archived
  }
  const platform = process.platform
  const key = (p: string): string => canonicalPathKey(canonical(p).path, platform)
  return (worktreePath) => {
    if (cards === null) return null
    const root = key(worktreePath)
    const out: OpenSession[] = []
    for (const f of fleet) {
      if (!f.path || !isInside(key(f.path), root)) continue
      for (const s of f.sessions) {
        if (!live.has(s.sessionId)) continue
        const state = states.get(s.sessionId)
        out.push({
          sessionId: s.sessionId,
          busy: state === 'working' || state === 'needs-input',
          openCard: cards.has(s.sessionId),
          lastActivityAt: sessionActivityAt(s)
        })
      }
    }
    return out
  }
}

/** The repos among these whose WORKTREE.md delegates create or remove; unreadable counts as one. */
async function delegatingRepos(repoPaths: ReadonlySet<string>): Promise<Set<string>> {
  const out = new Set<string>()
  for (const repo of repoPaths) {
    const delegates = await readShelveManifest(repo).then(
      (m) => m.delegates,
      () => true
    )
    if (delegates) out.add(repo)
  }
  return out
}

/**
 * Applies the PR bindings to the bundles (`pr-binding-core`). A read-only gather only labels the
 * bundles with their PR; a persisting one also decides releases, archives and early shelves, and
 * which bindings are stale. Any failure here leaves the bundles as they were.
 */
async function applyBindings(
  bundles: WorktreeBundle[],
  ctx: {
    prefs: GcPrefs
    now: number
    persisting: boolean
    fateInputs: ReturnType<typeof lastFateInputs>
    canonical: CanonicalPath
    fleet: Awaited<ReturnType<typeof getFleetFolders>>
    sessionCanonical: CanonicalPath
    driftedCwds: string[]
    /**
     * The transcripts root could not be read, so nothing can say what ran in a worktree lately: no
     * opener is archived and nothing is marked for an early shelve.
     */
    activityUnknown: boolean
    /** Each repo's own last scan, as of the snapshot the bundles were built from. */
    repoScans: ReadonlyMap<string, RepoScan>
    /** The shelved worktrees, as this gather read them; null when the list is unreadable. */
    shelved: readonly ShelvedEntry[] | null
    scannedRepos: string[]
  }
): Promise<{ bundles: WorktreeBundle[]; actions: PrActions | undefined }> {
  const { prefs } = ctx
  if (Object.keys(prefs.prBindings).length === 0) return { bundles, actions: undefined }
  try {
    const repos = [...new Set(bundles.map((b) => b.item.repoPath))]
    const switches = new Map<string, boolean>()
    if (ctx.persisting) {
      for (const r of repos)
        switches.set(r, await getUserProjectCleanOnPrMerge(r).catch(() => false))
    }
    const reader =
      ctx.persisting && !ctx.activityUnknown
        ? await openSessionReader(ctx.fleet, ctx.sessionCanonical)
        : (): null => null
    const input: PrBindingInput = {
      bundles,
      bindings: prefs.prBindings,
      fateInputs: ctx.fateInputs,
      canonical: ctx.canonical,
      scanStartedAt: (repo) => ctx.repoScans.get(repo)?.startedAt ?? null,
      now: ctx.now,
      persisting: ctx.persisting,
      switchOn: (repo) => switches.get(repo) === true,
      autopilotActive: prefs.autopilot && prefs.firstReportAcknowledged && !prefs.pauseAutonomous,
      shelvingActive:
        prefs.shelve.enabled &&
        prefs.shelve.firstReportAcknowledged &&
        !prefs.pauseAutonomous &&
        !ctx.activityUnknown,
      released: prefs.released,
      releasedFrom: prefs.releasedFrom,
      openSessions: reader,
      shelveBlocked: (b) =>
        shelveCandidate(b, {
          prefs,
          driftedCwds: ctx.driftedCwds,
          shelvedIds: ctx.shelved ? new Set(ctx.shelved.map((e) => e.id)) : null,
          canonical: ctx.canonical
        }) !== null,
      shelvedPaths: new Set((ctx.shelved ?? []).map((e) => e.worktreePath))
    }
    let outcome = applyPrBindings(input)
    // Shelving refuses every worktree of a repo whose WORKTREE.md delegates create or remove, so the
    // opener of a closed PR must not be archived for it. The manifest is read only for the repos this
    // would archive one in, once each, and then the (pure) decision is taken again with the answer.
    const asked = new Set(
      outcome.archives.filter((a) => a.why === 'closed').map((a) => a.before.item.repoPath)
    )
    const delegating = await delegatingRepos(asked)
    if (delegating.size > 0) {
      outcome = applyPrBindings({
        ...input,
        shelveBlocked: (b) => delegating.has(b.item.repoPath) || (input.shelveBlocked?.(b) ?? false)
      })
    }
    if (!ctx.persisting) return { bundles: outcome.bundles, actions: undefined }
    const bound = Object.values(prefs.prBindings)
    const missing = await missingFolders(bound.map((b) => b.path))
    // A worktree shelved or restored while this gather ran is on one of two reads, before and after
    // looking at the folders: an entry is written before its folder goes and forgotten after it is back.
    const later = missing.size > 0 ? await readShelvedList() : ctx.shelved
    const shelvedPaths =
      ctx.shelved && later ? new Set([...ctx.shelved, ...later].map((e) => e.worktreePath)) : null
    return {
      bundles: outcome.bundles,
      actions: {
        releases: outcome.releases,
        archives: outcome.archives,
        notices: outcome.notices,
        staleBindings: staleBindings(prefs.prBindings, outcome.outdated, {
          scannedRepos: new Set(ctx.scannedRepos),
          missingPaths: missing,
          shelvedPaths,
          prState: (b) => {
            const prs = ctx.repoScans.get(b.repoPath)?.prByBranch
            return [...(prs?.values() ?? [])].find((p) => p.number === b.prNumber)?.state ?? null
          }
        })
      }
    }
  } catch (err) {
    console.warn('[gc] PR bindings not applied', err instanceof Error ? err.message : err)
    return { bundles, actions: undefined }
  }
}
