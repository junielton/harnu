/**
 * The workspace-GC service and its IPC surface (design: workspace-gc §6, slice 3).
 *
 * Request/response channels `gc:snapshot/clean/keep/unkeep/prefs:get/prefs:set/
 * ackFirstReport/jobs/opinion`, plus the `gc:progress`, `gc:done`, `gc:cycle`,
 * `gc:opinion:result` and `gc:opinion:done` pushes. There is no
 * timer here: the cycle rides the Reaper tick through `ReaperControl.setAfterScan`, so the
 * scan and the clean share one clock. Cleaning is UI-only on purpose: no MCP verb reaches it.
 *
 * Every decision lives in a tested core (`planCycle`, `refusalFor`, the job queue, the cycle
 * and manual-clean orchestrators). This file only wires them to electron, docker and disk.
 */

import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import { Notification, app, ipcMain, shell, type BrowserWindow } from 'electron'
import {
  getUserProjectCleanOnPrMerge,
  removeGhostFoldersUnder,
  setUserProjectCleanOnPrMerge
} from '../user-projects'
import type { OrphanTranscriptItem } from './gc-orphan-transcripts'
import { trashTranscriptsRecorded } from './gc-orphan-trash'
import { appendTombstone } from '../reaper/journal'
import { defaultTrashEnv } from './trash-shell'
import { runStackLeftoverCleanup, type StackLeftoverItem } from './gc-stack-leftovers'
import {
  dockerActions,
  runDocker,
  scanContainers,
  spawnDockerStream
} from '../containers/containers-shell'
import {
  appendTombstone as appendContainersTombstone,
  journalFile as containersJournalFile,
  readJournal as readContainersJournal
} from '../containers/containers-journal'
import { defaultPrefs as defaultContainersPrefs } from '../containers/containers-prefs'
import {
  readBridgeCapacity,
  readEmptyComposeNetworks,
  watchNetworkEvents
} from '../containers/docker-facts-shell'
import { createDockerGarbage } from './docker-garbage-shell'
import { buildNotificationOptions, logNotificationFailures } from '../notifications'
import { prefsFile as containersPrefsFile } from '../containers/containers-prefs'
import { prefsPath as reaperPrefsPath } from '../reaper/prefs'
import type { ReaperControl } from '../reaper/reaper-ipc'
import { forgetItems } from '../reaper/scanner-shell'
import { afterJob } from './gc-ghosts'
import { bucketFeed, setInheritedBuckets } from './gc-buckets'
import { withActor } from './gc-actor'
import { planNextClean } from './autopilot-core'
import { workStampOf } from './gc-work-stamp'
import { reaperExec } from '../reaper/scanner-shell'
import { pressKeep, protectedFromGather } from './gc-keep'
import {
  LEFTOVERS_FILE,
  readLeftovers,
  withLeftovers,
  writeLeftovers,
  type Leftover
} from './gc-leftovers'
import { setLeftoverRememberer } from './gc-leftover-registry'
import { createCycleState, runGcCycle, type GcCycleDeps, type GcGather } from './gc-cycle'
import { gatherGc, type GcGathered } from './gc-scan-shell'
import { createAgentService, createGatherer } from './gc-gatherer'
import { setGcService } from './gc-service-registry'
import { createJobQueue, type GcJobInfo } from './gc-jobs-core'
import { submitManualClean } from './gc-manual'
import { guidanceFor, prepareClean } from './gc-guided'
import { defaultGuidedDeps } from './gc-guided-shell'
import {
  PREP_JOURNAL_FILE,
  ackRecovery,
  actOnRecovery,
  createPrepJournal,
  listRecovery,
  recoverPrepJournal,
  type RecoveryDeps
} from './gc-prep-journal'
import { recheckItem } from './gc-recheck'
import {
  mergeIncomingPrefs,
  prefsFile,
  readGcPrefs,
  withAcknowledged,
  withDockerAcknowledged,
  withDockerDisabled,
  withoutKeep,
  withPrBinding,
  withWorktreeRestored,
  withShelveAcknowledged,
  withShelveDisabled,
  writeGcPrefs,
  type GcPrefs,
  type PrBinding
} from './gc-prefs'
import { ackWatchNotices, runCapacityPass } from './capacity-watcher-core'
import {
  CAPACITY_DEBOUNCE_MS,
  CAPACITY_INTERVAL_MS,
  createCapacityWatcher
} from './capacity-watcher'
import { composeDockerPlanners, heldDockerReport, runDockerCycle } from './docker-cycle'
import { createParkPlanner } from './park-cycle'
import { listOpenPaneUrls } from '../browser/browser-service'
import { getContainersService } from '../containers/containers-ipc'
import { readStackActivity } from '../containers/docker-facts-shell'
import { execRun, readEstablishedPorts } from '../containers/docker-listeners-shell'
import { runShelveCycle } from './shelve-cycle'
import { defaultShelveExecDeps, shelveWorktree } from './shelve-exec-shell'
import { probeShelve } from './shelve-probe-shell'
import { dockerLockPath, withLockFile, withRepoLock } from './repo-lock-shell'
import { SHELVED_FILE, readShelvedForUpdate } from './shelve-store'
import { onShelvedChanged, restoreShelvedById, toRestoreAck } from './shelve-restore-shell'
import { recheckDiskExistence } from '../fleet-model'
import { parseOptions } from './gc-options'
import type {
  GcCleanAck,
  GcGuidance,
  GcRecheckResult,
  GcSnapshot,
  OrphanVolumeItem,
  ShelveRestoreAck
} from './gc-wire'
import { createGcOps, defaultGcShellDeps, resolveRealPaths, type GcShellDeps } from './gc-shell'
import { withCurrentNeverClean } from './autopilot-core'
import { AS_GIVEN } from './bundle-core'
import { createDryReprobe, createForcedGcOps } from './gc-forced-ops'
import { runHousekeeping } from './housekeeping-shell'
import {
  createOpinionCache,
  createOpinionService,
  type GcOpinionAck,
  type Opinion as GcOpinion
} from './opinion-core'
import { createOpinionShell } from './opinion-shell'
import { remoteFactsService } from './gc-remote-shell'
import type { RemoteFacts } from './gc-remote-delete'
import {
  deleteConfirmedArchives,
  emptyHarnuTrashNow,
  expireArchivesNow,
  runGcInRepo,
  type ArchiveDeleteAck,
  type ArchiveDeleteRequest,
  type EmptyTrashAck
} from './gc-exhaust-shell'
import { NO_ARCHIVES } from './archives-core'
import { NO_TRASH } from './trash-core'
import { claudeProjectsRoot } from '../providers/claude/paths'
import { archiveIdleSessions } from '../session-archive-ipc'

/** One Activity line, in the shape `notify.push` takes. */
export interface GcActivityNotice {
  folderPath: string
  title: string
  description: string
  kind: 'info'
}

let activitySink: ((n: GcActivityNotice) => unknown) | null = null

/**
 * How Cleanup's PR-binding lines reach Activity (the operator's history); registered once by the
 * shell that owns the command bridge, like the Review move notices.
 */
export function setGcActivitySink(fn: ((n: GcActivityNotice) => unknown) | null): void {
  activitySink = fn
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export interface GcService {
  snapshot(opts?: { refresh?: boolean }): Promise<GcSnapshot>
  clean(ids: unknown, opts: unknown): GcCleanAck
  keep(id: unknown): Promise<GcPrefs>
  unkeep(id: unknown): Promise<GcPrefs>
  /** "Check again" on a demoted item: forgets its remembered refusal and reprobes it once (read-only). */
  recheck(id: unknown): Promise<GcRecheckResult>
  /**
   * What GitHub and the remote say about these branches, probed when the remove dialog opens (never
   * on a gather): by bundle id, only for branches a merged PR vouches for. Shared and cached ten minutes.
   */
  remoteFacts(ids: unknown): Promise<Record<string, RemoteFacts>>
  prefs(): GcPrefs
  setPrefs(raw: unknown): Promise<GcPrefs>
  ackFirstReport(): Promise<GcPrefs>
  /** Acknowledges the first shelving report (its own switch, independent of the autopilot's). */
  ackShelveReport(): Promise<GcPrefs>
  /** Acknowledges the first Docker autonomy report (its own switch, independent of shelving's and the autopilot's). */
  ackDockerReport(): Promise<GcPrefs>
  /** Restore button: brings one shelved worktree back by its id (the restore service, same as a resume). */
  restoreShelved(rawId: unknown): Promise<ShelveRestoreAck>
  jobs(): GcJobInfo[]
  /** What main sees about a refused item right now (lock reason, sessions, shared stacks, …). Read-only. */
  guide(id: unknown): Promise<GcGuidance>
  /** "Ask for an opinion": on demand only, read-only, advisory. Never removes anything. */
  opinion(ids: unknown): GcOpinionAck
  /** The peek: cached opinions that still match their item. Never asks the model. */
  opinionCached(ids: unknown): Promise<Record<string, GcOpinion>>
  /**
   * Deletes the archive refs the operator confirmed in one repo, each only if it still has the shas
   * it was shown with. Deletes refs only: git reclaims the space on its next gc.
   */
  deleteArchives(raw: unknown): Promise<ArchiveDeleteAck>
  /** "Run git gc now" for one repo, after its own confirm. */
  runArchiveGc(repoPath: unknown): Promise<{ ok: boolean; error?: string }>
  /**
   * "Empty what Harnu moved to the trash": only the entries the operator confirmed by id, each only
   * while it is still exactly the entry Harnu recorded. Never the autopilot.
   */
  emptyTrash(ids: unknown): Promise<EmptyTrashAck>
  /**
   * Records the PR a Harnu-spawned session opened from a worktree (the `gh pr create` hook). It
   * only writes the binding; a later gather decides what, if anything, it leads to.
   */
  recordPrBinding(binding: PrBinding): Promise<void>
}

/** Ids from an untrusted payload: strings only, bounded. */
function parseIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new Error('gc:clean expects an array of ids')
  const ids = raw.filter((x): x is string => typeof x === 'string' && x.length > 0)
  if (ids.length !== raw.length) throw new Error('gc:clean ids must be non-empty strings')
  if (ids.length > 500) throw new Error('gc:clean takes at most 500 ids')
  return ids
}

/** The `gc:archives:delete` payload from the renderer: one repo and the archives it confirmed. */
function parseArchiveRequest(raw: unknown): ArchiveDeleteRequest {
  const r = raw as { repoPath?: unknown; archives?: unknown } | null
  if (!r || typeof r.repoPath !== 'string' || !r.repoPath || !Array.isArray(r.archives)) {
    throw new Error('gc:archives:delete expects { repoPath, archives }')
  }
  if (r.archives.length > 5000) throw new Error('gc:archives:delete takes at most 5000 archives')
  const sha = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
  return {
    repoPath: r.repoPath,
    archives: r.archives.map(
      (a: { namespace?: unknown; tipSha?: unknown; wipSha?: unknown; members?: unknown }) => {
        if (typeof a?.namespace !== 'string' || !a.namespace.startsWith('refs/archive/')) {
          throw new Error('gc:archives:delete: not an archive namespace')
        }
        let members: Array<{ ref: string; sha: string }> | undefined
        if (a.members !== undefined) {
          if (!Array.isArray(a.members) || a.members.length > 2000) {
            throw new Error('gc:archives:delete: bad members')
          }
          members = a.members.map((m: { ref?: unknown; sha?: unknown }) => {
            if (
              typeof m?.ref !== 'string' ||
              !m.ref.startsWith('refs/archive/') ||
              typeof m.sha !== 'string' ||
              !/^[0-9a-f]{40,64}$/.test(m.sha)
            ) {
              throw new Error('gc:archives:delete: not an archive member')
            }
            return { ref: m.ref, sha: m.sha }
          })
        }
        return {
          namespace: a.namespace,
          tipSha: sha(a.tipSha),
          wipSha: sha(a.wipSha),
          ...(members ? { members } : {})
        }
      }
    )
  }
}

/** Registers the handlers and arms the cycle on the Reaper tick. */
export async function registerGcHandlers(
  getWindow: () => BrowserWindow | null,
  reaper: ReaperControl,
  iconPath: string
): Promise<GcService> {
  const userData = app.getPath('userData')
  const file = prefsFile(userData)
  let prefs: GcPrefs = await readGcPrefs(file, {
    reaper: reaperPrefsPath(),
    containers: containersPrefsFile(userData)
  })
  const state = createCycleState()
  /** When each Keep was last written, and which are still waiting for a fresh gather. */
  const keepWrites = new Map<string, number>()
  const provisionalKeeps = new Set<string>()
  // What cleaned worktrees left in Docker, so their volumes can be offered for review (D1).
  const leftoversFile = path.join(userData, LEFTOVERS_FILE)
  let leftovers = readLeftovers(leftoversFile)
  const remember = (entries: Leftover[]): void => {
    if (entries.length === 0) return
    leftovers = withLeftovers(leftovers, entries)
    writeLeftovers(leftoversFile, leftovers)
  }
  // The sidebar's own Remove hands its stacks to this same writer (gc-leftover-registry).
  setLeftoverRememberer(remember)
  const send = (channel: string, payload: unknown): void => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }

  const persist = async (next: GcPrefs): Promise<GcPrefs> => {
    prefs = next
    await writeGcPrefs(file, prefs)
    return prefs
  }

  /**
   * One gather at a time; it also feeds the Containers view and clears outdated marks. A
   * halted item reads Needs review here, once, for the snapshot, the feed, the jobs and the
   * cycle. The persistence rules (which marks a gather may clear, what it writes) live in
   * `gc-gatherer`, where they are tested.
   */
  const gatherer = createGatherer({
    prefs: () => prefs,
    persistPrefs: persist,
    gatherGc,
    state,
    leftovers: {
      get: () => leftovers,
      set: (next) => {
        leftovers = next
        writeLeftovers(leftoversFile, leftovers)
      }
    },
    feed: (g) => setInheritedBuckets(bucketFeed(g.bundles, g.canonical)),
    // A Keep pressed meanwhile (or still provisional) must survive a verdict on older prefs.
    protectedKeeps: (startedAt) => protectedFromGather(keepWrites, provisionalKeeps, startedAt),
    now: () => Date.now(),
    archiveSessions: archiveIdleSessions,
    activity: (n) => {
      activitySink?.({ ...n, kind: 'info' })
    }
  })
  const gather = (): Promise<GcGathered> => gatherer.gather()

  /** A gather that STARTS after this call: waits for the one in flight, which may predate it. */
  const gatherFresh = (): Promise<GcGathered> => gatherer.fresh()

  /** Orphan volumes per a gather that starts now (see ManualCleanDeps.freshOrphans). */
  const freshOrphans = async (): Promise<OrphanVolumeItem[]> => (await gatherFresh()).orphanVolumes
  /** Orphaned transcript folders per a gather that starts now (checked right before the trash). */
  const freshOrphanTranscripts = async (): Promise<OrphanTranscriptItem[]> =>
    (await gatherFresh()).orphanTranscripts
  /** Stack leftovers per a gather that starts now (checked right before docker is asked). */
  const freshStackLeftovers = async (): Promise<StackLeftoverItem[]> =>
    (await gatherFresh()).stackLeftovers
  const transcriptsRoot = claudeProjectsRoot()

  const queue = createJobQueue({
    newId: () => randomUUID(),
    // On the Reaper's op chain: after a running scan and any queued sweep or dehydrate,
    // and before the next one, so the two never remove things at the same time.
    around: (work) => reaper.runExclusive(work),
    emitProgress: (p) => send('gc:progress', p),
    emitDone: (d) => {
      send('gc:done', d)
      // The Reaper's last scan still lists what the job just removed, and a gather already in
      // flight read the world before the trash: forget, invalidate, then refresh from a gather
      // that starts now (gc-ghosts), or the cleaned worktrees come back as review ghosts.
      afterJob(d, { forgetItems, invalidate: () => gatherer.invalidate(), refresh: gather })
    }
  })

  const shellDeps = await defaultGcShellDeps(getWindow)
  const prepJournal = createPrepJournal(path.join(userData, PREP_JOURNAL_FILE))
  const guidedDeps = { ...(await defaultGuidedDeps(shellDeps)), journal: prepJournal }
  const withRun = (actor: 'operator' | 'autopilot'): GcShellDeps =>
    withActor(shellDeps, actor, () => prefs)

  const recoveryChanged = (): void => send('gc:recovery:changed', null)

  const notify = (n: { title: string; body: string }): void => {
    try {
      if (!Notification.isSupported()) return
      const note = new Notification(buildNotificationOptions(n, iconPath))
      logNotificationFailures(note, 'gc')
      note.on('click', () => {
        const win = getWindow()
        if (!win || win.isDestroyed()) return
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
      })
      note.show()
    } catch (err) {
      console.error('[gc] notification failed', err)
    }
  }
  // What a guided prep had changed when Harnu last stopped (see gc-prep-journal.ts): a lock goes back only
  // on the very same worktree, containers are never started by Harnu on its own, and whatever needs the
  // operator stays as a notice until it is answered. A notice is announced once, and kept until the
  // renderer acknowledges it, so a boot that finishes before the window is up loses nothing.
  const recoveryDeps: RecoveryDeps = {
    exists: (p) =>
      import('node:fs/promises').then((fs) =>
        fs.access(p).then(
          () => true,
          () => false
        )
      ),
    lockReason: (repo, p) => guidedDeps.lockReason(repo, p),
    identityOf: (repo, p) => guidedDeps.identityOf(repo, p),
    lock: (repo, p, reason) => guidedDeps.lock(repo, p, reason),
    // Of these ids, the containers that still exist (a docker that cannot answer counts them all present).
    containersPresent: async (ids) => {
      try {
        const { stacks } = await shellDeps.listStacks()
        const all = new Set(stacks.flatMap((s) => s.containers.map((c) => c.id)))
        return ids.filter((id) => all.has(id))
      } catch {
        return ids
      }
    },
    start: (ids) => guidedDeps.docker.start(ids)
  }
  void recoverPrepJournal(prepJournal, recoveryDeps)
    .then(async () => {
      const fresh = (await listRecovery(prepJournal)).filter((i) => !i.announced)
      if (fresh.length > 0) {
        notify({
          title: 'Harnu has something to tell you about an interrupted clean',
          body: `${fresh.length} item(s) in Cleanup.`
        })
      }
      recoveryChanged()
    })
    .catch((err) => console.error('[gc] prep journal recovery failed', messageOf(err)))

  // Shelving (autonomous cleanup U2.2): its own switch and its own report-only first cycle. The
  // executor is the only code that deletes a folder for it; every dependency is the real one.
  const shelveExec = defaultShelveExecDeps(path.join(userData, SHELVED_FILE))

  // Pausing idle stacks (autonomous cleanup U3.5). Every read is the real one; the containers
  // service is the only code that brings a stack down.
  const pausedStackIds = (): string[] => {
    const snap = getContainersService()?.snapshot() ?? null
    return snap && snap.dockerAvailable ? snap.paused.map((p) => p.stack) : []
  }
  const parkPlanner = createParkPlanner({
    prefs: () => prefs,
    bundles: () => gatherer.cached()?.bundles ?? [],
    snapshot: async () => {
      try {
        return (await getContainersService()?.scan()) ?? null
      } catch {
        return null
      }
    },
    journal: async () => {
      try {
        return (await getContainersService()?.journal()) ?? null
      } catch {
        return null
      }
    },
    activity: async () => {
      const r = await readStackActivity({ run: runDocker })
      return r.ok ? r.value : null
    },
    paneUrls: listOpenPaneUrls,
    established: () => readEstablishedPorts({ run: execRun, platform: process.platform }),
    pause: (decision, actor) => {
      const svc = getContainersService()
      // No service yet (the window is still starting): nothing ran, which is a refusal, not a failure.
      if (!svc) {
        return Promise.resolve({
          ok: false,
          outcome: 'refused',
          code: 'DOCKER_UNAVAILABLE',
          message: 'the containers service is not running yet'
        })
      }
      return svc.pause(decision, actor)
    },
    activityLine: notify,
    now: () => Date.now()
  })

  // Docker garbage removal (U3.3): empty compose networks and orphan stacks, volumes always kept.
  // Every docker mutation is one of three plain calls (stop, rm, network rm); the journal is the
  // Containers one, written as the `autopilot`.
  const containersJournal = containersJournalFile(userData)
  const dockerGarbage = createDockerGarbage({
    emptyNetworks: () => readEmptyComposeNetworks({ run: runDocker }),
    scan: async () =>
      scanContainers({
        zombieAfterDays: defaultContainersPrefs().zombieAfterDays,
        journal: await readContainersJournal(containersJournal),
        now: Date.now()
      }),
    // A corrupt store throws (never reads as empty), which excludes every orphan stack.
    shelvedPaths: async () =>
      (await readShelvedForUpdate(path.join(userData, SHELVED_FILE))).entries.map(
        (e) => e.worktreePath
      ),
    mutators: {
      stop: dockerActions.stop,
      removeContainers: dockerActions.removeContainers,
      removeNetwork: dockerActions.removeNetwork
    },
    appendTombstone: (t) => appendContainersTombstone(containersJournal, t),
    now: () => Date.now()
  })
  // The Docker slot: garbage first (U3.3), then pauses (U3.5), dispatched by the kind each owns.
  const dockerPlanners = composeDockerPlanners([
    {
      owns: (kind) => kind === 'prune-network' || kind === 'remove-orphan',
      plan: dockerGarbage.plan,
      execute: dockerGarbage.execute
    },
    parkPlanner
  ])

  const cycleDeps: GcCycleDeps = {
    prefs: () => prefs,
    gather: async (): Promise<GcGather> => gather(),
    opsFor: () => createGcOps(withRun('autopilot')),
    queue,
    housekeeping: (plan) => runHousekeeping(plan),
    notify,
    emitCycle: (record) => send('gc:cycle', record),
    rememberLeftovers: remember,
    pruneStagedSkills: async () => (await import('../bundled-skills')).pruneStagedSkillsLive(),
    // The one place the autopilot deletes refs: the cycle calls it only when the operator turned
    // "Expire archives automatically" on.
    expireArchives: (keepDays, now, neverClean) => expireArchivesNow(keepDays, now, neverClean),
    shelve: (bundles) =>
      runShelveCycle(
        {
          prefs: () => prefs,
          driftedCwds: () => gatherer.cached()?.driftedCwds ?? [],
          // A stack Cleanup Paused is down and holds no bind mount: it no longer blocks shelving.
          pausedStackIds: () => pausedStackIds(),
          shelvedIds: async () => {
            const list = await readShelvedForUpdate(path.join(userData, SHELVED_FILE))
            return new Set(list.entries.map((e) => e.id))
          },
          probe: (b) => probeShelve(b),
          shelve: (d) => shelveWorktree(d, shelveExec),
          lock: withRepoLock,
          queue,
          journal: appendTombstone,
          // The failure-streak kill switch: persisted, so a restart does not start shelving again.
          disableShelving: async () => {
            await persist(withShelveDisabled(prefs))
          },
          notify,
          activity: (n) => {
            activitySink?.({ ...n, kind: 'info' })
          },
          now: () => Date.now()
        },
        bundles,
        state
      ),
    // Docker autonomy (U3.1): its own switch and report-only first cycle. The slot's plan is a
    // composition point: garbage (U3.3) first, then pauses (U3.5).
    docker: () =>
      runDockerCycle(
        {
          prefs: () => prefs,
          ...dockerPlanners,
          // Docker is one daemon per machine: one lock across Harnu instances (`--user-data-dir`).
          lock: (work) => withLockFile(dockerLockPath(), work),
          // The failure-streak kill switch: persisted, so a restart does not start acting again.
          disableDocker: async () => {
            await persist(withDockerDisabled(prefs))
          },
          notify,
          now: () => Date.now()
        },
        state
      ),
    state,
    now: () => Date.now()
  }

  reaper.setAfterScan(async () => {
    await runGcCycle(cycleDeps, 'timer')
  })

  // Capacity watcher (U3.6): free bridge slots on a short trigger, not only on the hourly cycle. It
  // runs the SAME composed Docker planners, lock and kill switch as the cycle's Docker slot.
  let lastWatchKey = ''
  const capacityPassDeps = {
    prefs: () => prefs,
    readCapacity: () => readBridgeCapacity({ run: runDocker }),
    ...dockerPlanners,
    lock: <T>(work: () => Promise<T>) => withLockFile(dockerLockPath(), work),
    disableDocker: async () => {
      await persist(withDockerDisabled(prefs))
    },
    notify,
    now: () => Date.now()
  }
  const capacityWatcher = createCapacityWatcher({
    pass: async (trigger) => {
      const rec = await runCapacityPass(capacityPassDeps, state, trigger)
      // Pushed only when something besides the clock changed: a quiet machine sends nothing.
      const key = JSON.stringify({ ...rec, at: 0, trigger: 'timer' })
      if (key === lastWatchKey) return
      lastWatchKey = key
      send('gc:docker:watch', rec)
    },
    subscribe: (onEvent) => watchNetworkEvents({ spawn: spawnDockerStream }, () => onEvent()),
    intervalMs: CAPACITY_INTERVAL_MS,
    debounceMs: CAPACITY_DEBOUNCE_MS
  })
  app.on('before-quit', () => capacityWatcher.stop())
  capacityWatcher.start()
  reaper.setBusy(() => queue.busy())

  /** The Reaper timer owns the interval, so its live value is the one shown. */
  const livePrefs = (): GcPrefs => ({ ...prefs, intervalMs: reaper.intervalMs() })

  const buildSnapshot = (g: GcGathered): GcSnapshot => ({
    scannedAt: g.scannedAt,
    bundles: g.bundles,
    orphanVolumes: g.orphanVolumes,
    orphanTranscripts: g.orphanTranscripts,
    stackLeftovers: g.stackLeftovers,
    docker: g.docker,
    prefs: livePrefs(),
    lastCycle: state.last,
    dockerWatch: state.dockerWatch,
    dockerNoticesPending: state.dockerNoticesPending,
    dockerReport: heldDockerReport(state, prefs),
    nextCycleAt: reaper.autoScan() ? reaper.nextTickAt() : null,
    nextClean: planNextClean(g.bundles, livePrefs()),
    backgroundScan: reaper.autoScan(),
    archives: g.archives ?? NO_ARCHIVES,
    trash: g.trash ?? NO_TRASH,
    shelved: g.shelved ?? []
  })

  // The advisor is reachable from the `gc:opinion` handler below and from nowhere else: the
  // cycle, the timer and the autopilot never touch it (tests/gc-opinion-wiring.test.ts).
  const opinions = createOpinionService({
    cache: createOpinionCache(),
    ...createOpinionShell({
      current: async () => gatherer.cached() ?? (await gather()),
      git: shellDeps.executor.git
    }),
    emitResult: (r) => send('gc:opinion:result', r),
    emitDone: (d) => send('gc:opinion:done', d),
    newId: () => randomUUID()
  })

  const service: GcService = {
    recordPrBinding: async (binding) => {
      await persist(withPrBinding(prefs, binding))
    },
    snapshot: async (opts) => {
      const g = opts?.refresh || !gatherer.cached() ? await gather() : gatherer.cached()!
      // A never-clean path added since the scan, read on real paths as main reads it.
      const paths = [
        ...prefs.neverClean,
        ...g.bundles.flatMap((b) => [b.item.path, b.item.repoPath].filter((p): p is string => !!p))
      ]
      const canonical =
        prefs.neverClean.length > 0
          ? await resolveRealPaths(paths, async (p) => {
              const real = await shellDeps.realpath(p)
              if (real === null) throw new Error('unreadable')
              return real
            })
          : AS_GIVEN
      return buildSnapshot({ ...g, bundles: withCurrentNeverClean(g.bundles, prefs, canonical) })
    },
    clean: (rawIds, rawOpts) =>
      submitManualClean(
        {
          prefs: () => prefs,
          gather,
          opsFor: (_actor, forced) =>
            forced ? createForcedGcOps(withRun('operator')) : createGcOps(withRun('operator')),
          // S4's runner builds the argv itself (`docker volume rm <name>`, name-checked).
          freshOrphans,
          // One gather per request, whatever its kinds; the three per-kind looks below are only
          // the fallback of an older caller.
          freshGather: () =>
            gatherFresh().then((g) => ({
              orphanVolumes: g.orphanVolumes,
              orphanTranscripts: g.orphanTranscripts,
              stackLeftovers: g.stackLeftovers
            })),
          freshOrphanTranscripts,
          freshStackLeftovers,
          // Containers and networks only, one id per call: never a volume (rule D1).
          removeStackLeftovers: (item) =>
            runStackLeftoverCleanup(item, (argv) =>
              runDocker(argv, { windowsHide: true, timeout: 120_000, maxBuffer: 4 << 20 })
            ),
          // One project folder of ~/.claude/projects, to the OS trash; a slug is never a path.
          // The move is recorded as an exact trash entry, like a worktree removal's.
          trashTranscripts: (slug, facts) =>
            trashTranscriptsRecorded({
              root: transcriptsRoot,
              slug,
              facts,
              env: defaultTrashEnv(),
              trash: (p) => shell.trashItem(p),
              appendTombstone,
              now: () => Date.now()
            }),
          reconcileFolder: (folder) =>
            removeGhostFoldersUnder(getWindow, folder).then(() => undefined),
          folderExists: (p) =>
            import('node:fs/promises').then((fs) =>
              fs.access(p).then(
                () => true,
                () => false
              )
            ),
          // A guided "…and remove": its one prep step, then a gather that starts after it.
          gatherFresh,
          prepare: (prep, b, o) => prepareClean(prep, b, guidedDeps, o),
          // The same reprobe the remove runs, read-only, on the bundle with the prep's cause assumed fixed.
          dryReprobe: (b, forced) => createDryReprobe(withRun('operator'), forced)(b),
          workStampOf: (p) => workStampOf(reaperExec, p),
          removeOrphanVolumes: (names) =>
            runHousekeeping({
              builderPruneUntilHours: null,
              danglingImages: false,
              orphanVolumes: names
            }),
          rememberLeftovers: remember,
          queue,
          state,
          now: () => Date.now()
        },
        parseIds(rawIds),
        parseOptions(rawOpts)
      ),
    keep: async (rawId) => {
      if (typeof rawId !== 'string') throw new Error('gc:keep expects a bundle id')
      const next = await pressKeep(rawId, {
        prefs: () => prefs,
        persist,
        cachedBundles: () => gatherer.cached()?.bundles ?? [],
        gatherFresh: async () => (await gatherFresh()).bundles,
        keepWrites,
        provisionalKeeps,
        now: () => Date.now()
      })
      void gather().catch((err) => console.error('[gc] refresh after keep failed', err))
      return next
    },
    unkeep: async (rawId) => {
      if (typeof rawId !== 'string') throw new Error('gc:unkeep expects a bundle id')
      const next = await persist(withoutKeep(prefs, [rawId]))
      void gather().catch((err) => console.error('[gc] refresh after unkeep failed', err))
      return next
    },
    recheck: async (rawId) => {
      if (typeof rawId !== 'string') throw new Error('gc:recheck expects a bundle id')
      return recheckItem(
        {
          gather: () => gatherer.fresh(),
          // The ordinary ops: their reprobe only reads, and never archives or touches the item.
          reprobe: (b) => createGcOps(withRun('operator')).reprobe(b),
          state,
          now: () => Date.now()
        },
        rawId
      )
    },
    remoteFacts: (rawIds) => {
      if (!Array.isArray(rawIds))
        return Promise.reject(new Error('gc:remoteFacts expects an array of ids'))
      const ids = new Set(rawIds.filter((x): x is string => typeof x === 'string').slice(0, 500))
      return (gatherer.cached() ? Promise.resolve(gatherer.cached()!) : gather()).then((g) =>
        remoteFactsService().facts(g.bundles.filter((b) => ids.has(b.item.id)))
      )
    },
    guide: async (rawId) => {
      if (typeof rawId !== 'string') throw new Error('gc:guide expects a bundle id')
      const g = gatherer.cached() ?? (await gather())
      const b = g.bundles.find((x) => x.item.id === rawId)
      if (!b) {
        return { id: rawId, lock: null, sessions: null, stacks: [], unreadable: null, docker: null }
      }
      return guidanceFor(b, guidedDeps)
    },
    prefs: () => livePrefs(),
    setPrefs: async (raw) => {
      const next = mergeIncomingPrefs(livePrefs(), raw)
      const intervalChanged = next.intervalMs !== reaper.intervalMs()
      await persist(next)
      // The Reaper timer is the one clock, so its interval is the one that must change.
      if (intervalChanged) await reaper.setIntervalMs(next.intervalMs)
      return next
    },
    ackFirstReport: () => persist(withAcknowledged(prefs)),
    ackShelveReport: () => persist(withShelveAcknowledged(prefs)),
    ackDockerReport: () => {
      state.dockerReport = null
      return persist(withDockerAcknowledged(prefs))
    },
    restoreShelved: async (rawId) => {
      if (typeof rawId !== 'string' || !rawId) {
        throw new Error('gc:shelve:restore expects the id of a shelved worktree')
      }
      return toRestoreAck(await restoreShelvedById(rawId))
    },
    jobs: () => queue.jobs(),
    opinion: (ids) => opinions.start(ids),
    opinionCached: (ids) => opinions.cached(ids),
    deleteArchives: async (raw) => {
      // A shelved worktree's archive is what restores it: those are refused here, whatever the screen sent.
      // An unreadable shelved store is refused, never read as empty: that would delete the only copy.
      const shelvedStore = await readShelvedForUpdate(path.join(userData, SHELVED_FILE)).catch(
        (err: unknown) => {
          throw new Error(
            `Archives were left alone: the list of shelved worktrees cannot be read (${err instanceof Error ? err.message : String(err)}).`
          )
        }
      )
      const shelved = new Map(shelvedStore.entries.map((e) => [e.namespace, e]))
      const ack = await deleteConfirmedArchives(
        parseArchiveRequest(raw),
        prefs.neverClean,
        undefined,
        shelved
      )
      void gatherer.fresh().catch((err) => console.error('[gc] refresh after archives failed', err))
      return ack
    },
    runArchiveGc: async (repoPath) => {
      if (typeof repoPath !== 'string' || !repoPath)
        throw new Error('gc:archives:gc expects a repo path')
      const ack = await runGcInRepo(repoPath)
      void gatherer.fresh().catch((err) => console.error('[gc] refresh after git gc failed', err))
      return ack
    },
    emptyTrash: async (rawIds) => {
      if (!Array.isArray(rawIds) || rawIds.some((x) => typeof x !== 'string')) {
        throw new Error('gc:trash:empty expects the ids of the entries the dialog listed')
      }
      if (rawIds.length > 5000) throw new Error('gc:trash:empty takes at most 5000 ids')
      const ack = await emptyHarnuTrashNow(rawIds as string[])
      void gatherer.fresh().catch((err) => console.error('[gc] refresh after emptying failed', err))
      return ack
    }
  }

  // The agent-facing seam (T445). Deliberately narrow: no clean, keep or prefs method, and its
  // snapshot never triggers a write (a persisting gather belongs to the timer and the operator).
  setGcService(
    createAgentService({
      gatherer,
      snapshotOf: buildSnapshot,
      prefs: () => prefs,
      persistPrefs: persist
    })
  )

  ipcMain.handle('gc:snapshot', (_e, opts?: { refresh?: boolean }) =>
    service.snapshot({ refresh: opts?.refresh === true })
  )
  ipcMain.handle('gc:clean', (_e, ids: unknown, opts: unknown) => service.clean(ids, opts))
  ipcMain.handle('gc:keep', (_e, id: unknown) => service.keep(id))
  ipcMain.handle('gc:unkeep', (_e, id: unknown) => service.unkeep(id))
  ipcMain.handle('gc:recheck', (_e, id: unknown) => service.recheck(id))
  ipcMain.handle('gc:remoteFacts', (_e, ids: unknown) => service.remoteFacts(ids))
  ipcMain.handle('gc:guide', (_e, id: unknown) => service.guide(id))
  ipcMain.handle('gc:recovery:list', () => listRecovery(prepJournal, recoveryDeps))
  ipcMain.handle('gc:recovery:ack', async (_e, ids: unknown) => {
    if (!Array.isArray(ids)) return
    await ackRecovery(
      prepJournal,
      ids.filter((x): x is string => typeof x === 'string')
    )
  })
  ipcMain.handle('gc:recovery:act', async (_e, raw: unknown) => {
    const r = (raw ?? {}) as { id?: unknown; action?: unknown }
    if (
      typeof r.id !== 'string' ||
      (r.action !== 'start' &&
        r.action !== 'lock' &&
        r.action !== 'lock-anyway' &&
        r.action !== 'dismiss')
    ) {
      return { ok: false, error: 'bad request' }
    }
    const out = await actOnRecovery(prepJournal, r.id, r.action, recoveryDeps)
    recoveryChanged()
    return out
  })
  ipcMain.handle('gc:prefs:get', () => service.prefs())
  ipcMain.handle('gc:prefs:set', (_e, raw: unknown) => service.setPrefs(raw))
  ipcMain.handle('gc:ackFirstReport', () => service.ackFirstReport())
  ipcMain.handle('gc:shelve:ack', () => service.ackShelveReport())
  ipcMain.handle('gc:docker:ack', () => service.ackDockerReport())
  // The per-repo "Clean up worktrees when their PR merges or closes" switch (off by default),
  // stored in user-projects.json beside reviewOnPrOpen.
  ipcMain.handle('gc:cleanOnPrMerge:get', async (_e, repos: unknown) => {
    const out: Record<string, boolean> = {}
    if (!Array.isArray(repos)) return out
    for (const r of repos) {
      if (typeof r !== 'string' || r === '') continue
      out[r] = await getUserProjectCleanOnPrMerge(r).catch(() => false)
    }
    return out
  })
  ipcMain.handle('gc:cleanOnPrMerge:set', async (_e, repo: unknown, enabled: unknown) => {
    if (typeof repo !== 'string' || repo === '') return false
    await setUserProjectCleanOnPrMerge(repo, enabled === true)
    return getUserProjectCleanOnPrMerge(repo)
  })
  // The renderer has recorded these out-of-capacity notices (Activity + push): stop holding them.
  ipcMain.handle('gc:docker:watch:ack', (_e, ats: unknown) => {
    if (Array.isArray(ats) && ats.every((a) => typeof a === 'number')) ackWatchNotices(state, ats)
  })
  ipcMain.handle('gc:shelve:restore', (_e, id: unknown) => service.restoreShelved(id))
  // A worktree came back (a resume, a terminal or the button): the snapshot and every open
  // Cleanup screen follow.
  onShelvedChanged((entry) => {
    // Before the gather below: a PR that ended while the worktree was shelved must not act on it now.
    const next = withWorktreeRestored(prefs, entry.worktreePath, Date.now())
    if (next !== prefs) {
      void persist(next).catch((err) => console.error('[gc] restore time not saved', err))
    }
    void gatherer.fresh().catch((err) => console.error('[gc] refresh after a restore failed', err))
    // T24: the fleet model still holds the folder as gone from disk; without a recheck the next
    // sidebar reload classifies the restored worktree stale and its row vanishes.
    void recheckDiskExistence().catch((err) =>
      console.error('[gc] disk recheck after a restore failed', err)
    )
    send('gc:shelved:changed', undefined)
  })
  ipcMain.handle('gc:jobs', () => service.jobs())
  ipcMain.handle('gc:opinion', (_e, ids: unknown) => service.opinion(ids))
  ipcMain.handle('gc:opinion:cached', (_e, ids: unknown) => service.opinionCached(ids))
  ipcMain.handle('gc:archives:delete', (_e, raw: unknown) => service.deleteArchives(raw))
  ipcMain.handle('gc:archives:gc', (_e, repoPath: unknown) => service.runArchiveGc(repoPath))
  ipcMain.handle('gc:trash:empty', (_e, ids: unknown) => service.emptyTrash(ids))

  // Seed the Containers feed once at start-up so the view is right before the first tick.
  void gather().catch((err) => console.error('[gc] first gather failed:', messageOf(err)))
  return service
}
