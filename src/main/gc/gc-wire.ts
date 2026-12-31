// Wire types of the workspace-GC IPC surface. Plain data only: everything here survives
// `JSON.parse(JSON.stringify(x))`, and the file imports types only, so the preload and the
// renderer can read it without pulling in a main-process module.

import type { WorktreeBundle } from './bundle-core'
import type { BotRef } from './gc-bot-facts'
import type { CycleMode } from './autopilot-core'
import type { GcPrefs } from './gc-prefs'
import type { GcItemResult } from './pipeline-core'
import type { HousekeepingResult } from './housekeeping-core'
import type { OrphanVolumeItem } from './gc-housekeeping-input'
import type { GcJobDone, GcJobInfo, GcJobProgress } from './gc-jobs-core'
import type { GcDockerCard, OrphanVolumesHidden } from './gc-docker-card'
import type { OrphanTranscriptItem } from './gc-orphan-transcripts'
import type { StackLeftoverItem } from './gc-stack-leftovers'
import type { ArchiveEntry, ArchiveRepoGroup, GcArchivesCard } from './archives-core'
import type { GcTrashCard, TrashListEntry } from './trash-core'
import type { ShelvedEntry } from './shelve-store'
import type { ShelvedRestoreFailure } from './shelve-restore-shell'
import type {
  GcOpinionAck,
  GcOpinionDone,
  GcOpinionResult,
  Opinion,
  OpinionRefusal,
  OpinionVerdict
} from './opinion-core'

export type {
  ShelvedEntry,
  ArchiveEntry,
  ArchiveRepoGroup,
  GcArchivesCard,
  GcTrashCard,
  TrashListEntry,
  GcDockerCard,
  OrphanVolumesHidden,
  GcOpinionAck,
  GcOpinionDone,
  GcOpinionResult,
  Opinion as GcOpinion,
  OpinionRefusal as GcOpinionRefusal,
  OpinionVerdict as GcOpinionVerdict,
  CycleMode,
  GcJobDone,
  GcJobInfo,
  GcJobProgress,
  OrphanVolumeItem,
  OrphanTranscriptItem,
  StackLeftoverItem,
  GcItemResult
}

/** One worktree a shelving cycle shelved; the Activity line is rendered from it. */
export interface ShelvedSummary {
  id: string
  /** Null for a detached worktree. */
  branch: string | null
  /** Basename of the folder that was freed. */
  folderAlias: string
  folderPath: string
  /** Whole days it had been idle. */
  idleDays: number
  freedBytes: number | null
}

/** What the shelving half of one cycle did (autonomous cleanup U2.2). */
export interface ShelveCycleRecord {
  /**
   * `off`: the switch is off. `paused`: the global pause is on. `report`: first cycle, nothing
   * shelved. `shelve`: acted.
   */
  mode: 'off' | 'paused' | 'report' | 'shelve'
  /** Eligible worktrees seen this cycle. */
  found: number
  /** Disk they occupy. */
  foundBytes: number
  shelved: ShelvedSummary[]
  /** Refused at the executor because the world had moved (changed since decided, in use, locked). */
  refused: number
  /** Real failures; they count toward the kill switch. */
  failed: number
  /** Eligible worktrees the per-cycle cap left for a later cycle. */
  deferred: number
  /** Shelving switched itself off this cycle after a streak of failures. */
  paused: boolean
  /** Skipped because another Harnu holds the repo's lock. */
  locked: number
  /** Shelves whose journal line could not be written (the shelve itself stands). */
  journalFailed: number
}

/** What a Docker action is, in the words the UI uses: a network removed, an orphan stack removed, a stack paused. */
export type DockerReportKind = 'network' | 'orphan' | 'pause'

/** One thing a report-only Docker pass would do (U3.6): kind, the network or stack, and why. */
export interface DockerReportItem {
  kind: DockerReportKind
  /** The network or stack id the action would touch. */
  target: string
  /** One English sentence, the same the journal would carry. */
  reason: string
}

/**
 * The list the operator acknowledges (U3.6): what the newest pass that actually PLANNED in report
 * mode would do, from the hourly cycle or the capacity watcher. A record that was locked, off,
 * paused or did not plan never replaces it; it is cleared once the first report is acknowledged.
 */
export interface DockerReportList {
  at: number
  source: 'cycle' | 'watcher'
  /** The true number of planned actions; `items` is capped at {@link DOCKER_REPORT_ITEMS_MAX}. */
  found: number
  items: DockerReportItem[]
}

/** The most items a record carries; `found` stays the true count. */
export const DOCKER_REPORT_ITEMS_MAX = 100

/** What the Docker slot of one cycle did (autonomous cleanup U3.1). */
export interface DockerCycleRecord {
  /** `off`: the switch is off. `paused`: the global pause. `report`: first cycle, acted on nothing. `act`: acted. */
  mode: 'off' | 'paused' | 'report' | 'act'
  /** Actions the planner found this cycle . */
  found: number
  /** Actions that ran and succeeded. */
  acted: number
  /** Refused at the executor because the world had moved. */
  refused: number
  /** Real failures; they count toward the kill switch. */
  failed: number
  /** Found actions the per-cycle cap left for a later cycle. */
  deferred: number
  /** Another Harnu holds the Docker lock: the slot did nothing this cycle. */
  locked: boolean
  /** Docker autonomy switched itself off this cycle after a streak of failures. */
  paused: boolean
  /** Why it switched itself off, in words; null otherwise. */
  pausedReason: string | null
  /**
   * Report-only pass (the first one, before the operator acknowledges): the LIST of what it would
   * do, capped at {@link DOCKER_REPORT_ITEMS_MAX}. Empty in every other mode.
   */
  items: DockerReportItem[]
}

/** Free bridge-network slots as the UI shows them: counted, or unknown with the reason (design C11). */
export type DockerCapacityView =
  | { known: true; total: number; used: number; free: number; source: 'daemon.json' | 'default' }
  | { known: false; reason: string }

/** The out-of-capacity notice a pass raised (U3.6): `low` at the low-water mark, `zero` at no free slot. */
export interface DockerCapacityNotice {
  level: 'low' | 'zero'
  free: number
  total: number
  mark: number
  /**
   * Set when Docker cleanup was not acting on this pass: the Docker switch is `off` or the global
   * pause is on (`paused`). The heads-up still fires, and says why nothing was freed. Absent otherwise.
   */
  autonomyOff?: 'off' | 'paused'
}

/** Where the out-of-capacity notice stands; it only re-arms once capacity is above the mark again. */
export type CapacityNoticeState = 'none' | 'low' | 'zero'

/**
 * What one pass of the capacity watcher did (U3.6), pushed on `gc:docker:watch` and kept in
 * `GcSnapshot.dockerWatch`. Counts mean what they mean in {@link DockerCycleRecord}; when capacity
 * recovers mid-pass the rest of the plan is simply not run and is not counted as deferred.
 */
export interface DockerWatchRecord {
  at: number
  trigger: 'boot' | 'event' | 'timer'
  /** `off`: the Docker switch. `paused`: the global pause. Both still read capacity (for the heads-up) but plan and run nothing. `report`: first pass, acted on nothing. */
  mode: 'off' | 'paused' | 'report' | 'act'
  /** The low-water mark in force: acts at or below it. */
  mark: number
  /** Null only when the pass could not read anything at all (never in `off`/`paused` on a readable engine). */
  capacity: DockerCapacityView | null
  /** Known free slots were at or below the mark when the pass started. */
  pressure: boolean
  found: number
  acted: number
  refused: number
  failed: number
  deferred: number
  /** Another pass or Harnu holds the Docker lock: nothing was done. */
  locked: boolean
  /** Docker autonomy switched itself off during this pass. */
  paused: boolean
  pausedReason: string | null
  /** Capacity is still at or below the mark and nothing is left that Cleanup may free. */
  nothingLeft: boolean
  /** Report-only pass: what it would do, capped at {@link DOCKER_REPORT_ITEMS_MAX}. Empty otherwise. */
  items: DockerReportItem[]
  /** Set on the pass that raised the out-of-capacity notice; the renderer records it once. */
  notice: DockerCapacityNotice | null
  /** The held first-report list as of this pass (see {@link DockerReportList}); null once acknowledged or when none. */
  report: DockerReportList | null
}

/** What one pass of the autopilot did. Pushed on `gc:cycle` and kept as `lastCycle`. */
export interface CycleRecord {
  at: number
  trigger: 'timer' | 'manual'
  mode: CycleMode
  /** Eligible ready items seen this cycle. */
  found: number
  /** Disk those ready items occupy. */
  foundBytes: number
  cleaned: GcItemResult[]
  /** Bytes actually deleted: the dependency folders plus what Docker housekeeping reclaimed. */
  freedBytes: number
  /** Bytes of checkouts moved to the OS trash by this cycle: on disk until the trash is emptied. */
  trashedBytes: number
  /** Archive refs the autopilot deleted this cycle (0 unless "Expire archives automatically"). */
  archivesExpired: number
  /** Eligible ready items the per-cycle cap left for a later cycle. */
  deferred: number
  housekeeping: HousekeepingResult | null
  /** Whether this cycle raised its one notification. */
  notified: boolean
  /** The job the cycle ran through, when it ran one. */
  jobId: string | null
  /** The shelving half of the cycle; absent when shelving is not wired. */
  shelve?: ShelveCycleRecord
  /** The Docker half of the cycle; absent when it is not wired or the cycle was paused. */
  docker?: DockerCycleRecord
  /** The global "pause autonomous cleanup" was on: the cycle gathered and acted on nothing. */
  paused?: true
}

/** `gc:snapshot`: everything the Cleanup surface shows, from the last gather. */
export interface GcSnapshot {
  scannedAt: number
  bundles: WorktreeBundle[]
  /** Orphan volumes offered in Needs review. Removed only by an explicit, confirmed action. */
  orphanVolumes: OrphanVolumeItem[]
  /**
   * Claude transcript folders whose project folder is gone and that no live or parked session uses,
   * listed under "Other leftovers". Moved to the trash only by an explicit, confirmed action
   * (`gc:clean` with id `transcripts:<slug>`, its own entry in `confirmed`, bucket `orphan-transcripts`).
   */
  orphanTranscripts: OrphanTranscriptItem[]
  /**
   * What worktrees Harnu removed left in Docker: their stopped containers and networks (cleaned by
   * `gc:clean` with id `stack-leftover:<project>`, its own entry in `confirmed`, bucket
   * `stack-leftover`) and, listed apart, their orphan volumes (removed only through the
   * `volume:<name>` ids, each with its own confirm: volumes are never removed with the stack).
   */
  stackLeftovers: StackLeftoverItem[]
  /**
   * The Docker card: `buildCacheReclaimableBytes`, `danglingImages { count, bytes }` and
   * `orphanVolumesHidden { reason, folders } | null`. The first two are null when docker was
   * absent or did not answer for them; the last says why the orphan list is empty when an
   * unresolved compose name or a scan limit hides it (null when nothing is hidden, and also null when no volume is left unused by a container, since then there is nothing to hide).
   */
  docker: GcDockerCard
  prefs: GcPrefs
  lastCycle: CycleRecord | null
  /** The capacity watcher's last pass (U3.6); null before its first one. */
  dockerWatch: DockerWatchRecord | null
  /**
   * Out-of-capacity notices raised while no renderer was listening (the boot pass runs before the
   * window exists), oldest first. The renderer records each once and acknowledges them with
   * `gc:docker:watch:ack`; the pushes on `gc:docker:watch` carry the same records live.
   */
  dockerNoticesPending: DockerWatchRecord[]
  /** The list "Acknowledge first report" will act on, held in main; null once acknowledged or when none. */
  dockerReport: DockerReportList | null
  /** When the next timer tick fires, or null when the Reaper background scan is off. */
  nextCycleAt: number | null
  /**
   * What the next cycle would clean once cleaning is allowed (autopilot on, report acknowledged):
   * the figure the first-cycle banner discloses before the operator enables it. Null when the
   * worktrees category is off.
   */
  nextClean: { count: number; bytes: number } | null
  /** The Reaper's "Automatic background scan" toggle: with it off no cycle ever runs. */
  backgroundScan: boolean
  /** Every repo's `refs/archive/**`: what Cleanup's own removals left behind, and the retention. */
  archives: GcArchivesCard
  /** What Harnu moved to the OS trash that is still there (see `trash-core.ts`). */
  trash: GcTrashCard
  /**
   * Worktrees Harnu shelved (autonomous cleanup): the folder is gone on purpose, the branch and the
   * archive stay, and the sessions stay listed. They are not removed worktrees, and none of the
   * buckets above holds them. The sidebar's Archived section that shows them is U2.3.
   */
  shelved: ShelvedEntry[]
}

/**
 * The facts a Cleanup row showed the operator for one item. `gc:clean` compares them with a
 * fresh gather when the job runs and refuses an item that differs (`changed-since-confirm`).
 *
 * For a worktree bundle they are read straight off the `WorktreeBundle` in the snapshot:
 * `bucket`, `reason?.code` (`reasonCode`, null for a ready item), `localTip` (`headSha`),
 * `stackIds`, `ownedVolumes`, `item.diskBytes` (`bytes`). For an orphan volume (id
 * `volume:<name>`): `bucket: 'orphan-volume'`, `reasonCode` the item's reason code, `bytes`
 * its `sizeBytes`, `project` its compose project, `ownedVolumes: [name]`.
 *
 * "Different" means a different folder, bucket, reason or head, any stack or volume that was not
 * listed, or (for a volume) a different size or project. `bytes` of a worktree is not
 * compared: disk use drifts without anything having changed.
 */
export interface GcExpected {
  bucket: 'ready' | 'review' | 'in-use' | 'orphan-volume' | 'orphan-transcripts' | 'stack-leftover'
  reasonCode: string | null
  headSha: string | null
  stackIds: string[]
  ownedVolumes: string[]
  bytes: number | null
  /**
   * The folder of the worktree the operator was looking at (`bundle.item.path`; null for an
   * orphan volume). A worktree moved with `git worktree move` keeps its id, its head and its
   * reason, so only the path tells the confirmation no longer describes it. Compared after
   * normalization (slashes, `.` and `..`), so a spelling difference is not a change.
   */
  path: string | null
  /**
   * Fingerprint of the worktree's uncommitted work as the scan saw it (`item.workStamp`; null
   * when it had none). The force path probes the folder again and refuses (`work-changed-since-
   * confirm`) when the stamp differs: a file edited after the operator looked never rides along.
   * `'unknown'` means the scan's probe could not answer: the force path refuses it (`work-unreadable`).
   */
  workStamp?: string | null
  /** The bots that were named (`bundle.bots`): more than that now makes the confirm stale (`botsBeyond`). */
  bots?: BotRef[]
  /** The dialog said that the list of bots could not be read. */
  botsUnread?: true
  /** Orphan volumes only: the compose project shown with the volume. */
  project?: string | null
  /** Stack leftovers only: the networks that were shown (container ids ride in `stackIds`). */
  networkIds?: string[]
  /** Orphan transcripts only: whether the folder was proven gone or only not found when shown. */
  proof?: 'proven' | 'not-found'
}

/**
 * The `gc:clean(ids, opts)` contract.
 *
 * - `expected` is REQUIRED for every id, ready items included. An id without an entry is refused
 *   `missing-expected`; an item whose fresh facts differ is refused `changed-since-confirm`.
 * - `confirmed` lists the ids the operator explicitly confirmed. A review worktree and an
 *   orphan volume (`volume:<name>`) need their OWN entry: confirming one id confirms no
 *   other, and without it the item is refused `needs-confirmation`. A ready item needs none.
 * - The autopilot never passes `confirmed`; there is no boolean "confirm everything".
 * - in-use items, main checkouts, `neverClean` paths and Keep marks are refused whatever is
 *   confirmed.
 */
export interface GcCleanOptions {
  confirmed?: string[]
  expected?: Record<string, GcExpected>
  /**
   * Ids of the worktrees whose branch the operator also wants deleted on the remote ("Also delete
   * the branch on the remote", off by default). Main honours it per item only for a branch merged
   * by strong proof, not protected, with the remote delete switched on; otherwise the item is
   * cleaned locally and its result says why the remote was left. Absent means none.
   */
  deleteRemote?: string[]
  /**
   * Ids of orphaned transcript folders the operator confirmed with the STRONGER confirm: their
   * folder is missing but nothing proves it gone ("I checked: it is not on a drive that is
   * unplugged"). A `not-found` item without its own entry here is refused, whatever `confirmed` says.
   */
  confirmedNotFound?: string[]
  /**
   * Ids of orphaned transcript folders the operator chose to trash WITHOUT a digest ("Trash
   * without a digest"): some of their sessions have no digest in the owning repo's memory. An item
   * with `digest.done < digest.total` and no entry here is refused `needs-undigested-confirmation`.
   */
  confirmedUndigested?: string[]
  /**
   * A guided action's one preparatory step, per id, run inside the job before that item is judged
   * for the ordinary guarded remove ("No dead ends"). Only a confirmed review worktree takes one, and
   * only when it still applies to what main finds (see `prepareClean`).
   */
  prepare?: Record<string, GcPrep | GcPrep[]>
}

/** The step a guided "…and remove" runs first. */
export type GcPrep =
  /** `git worktree unlock` on a locked worktree. */
  | { kind: 'unlock' }
  /** Park the idle Harnu sessions open in the worktree (only an explicit idle, completed or stopped one). */
  | { kind: 'close-session' }
  /** Stop (never remove) the running containers of these shared stacks; started again if the remove refuses. */
  | { kind: 'stop-stack'; stackIds: string[] }
  /** Remove the worktree and leave these shared stacks running (only when none binds the folder). */
  | { kind: 'leave-stack'; stackIds: string[] }

/** What the operator can answer to a recovery notice. */
export type GcRecoveryAction = 'start' | 'lock' | 'lock-anyway' | 'dismiss'

/**
 * One thing the prep journal wants the operator to know (see gc-prep-journal.ts): a `notice` stays until it
 * is answered or dismissed; a `resolved` one (a lock Harnu put back) is shown once and then goes.
 */
export interface GcRecoveryItem {
  id: string
  state: 'notice' | 'resolved'
  kind: 'unlock' | 'stop-stack'
  notice?: 'stack-stopped' | 'lock-skipped' | 'lock-failed' | 'containers-gone'
  outcome?: 'relocked'
  path: string
  /** Container names for a stack, or what went wrong. */
  detail: string
  /** Already announced in Activity: it is not announced again. */
  announced: boolean
  /** A lock: the click-time identity check failed again, in words; only "Lock this worktree anyway" is left. */
  mismatch?: string
  /** A stopped stack: whether starting it again is possible now (its folders still exist). */
  canStart?: boolean
  /** Why it is not: starting it would recreate empty folders. */
  cannotStart?: string
}

/** One stack other folders use too, as a guided dialog shows it. */
export interface GcGuidedStack {
  id: string
  name: string
  /** Folders (other than this worktree) the stack's containers run from or mount. */
  otherFolders: string[]
  /** Whether any container of the stack runs from, or bind-mounts, this worktree. */
  bindsThisFolder: boolean
  containers: number
  /** The containers a "Stop stack" would stop, by name: the confirm lists them. */
  containerNames: string[]
  /**
   * Why the stack must not be stopped, when it must not: it is the main checkout's own stack, or a
   * folder that has a live or parked session uses it too.
   */
  stopBlocked: 'main-checkout' | 'in-use-elsewhere' | null
}

/**
 * `gc:guide`: what main sees about a refused item right now, for the guided dialog. Each part is
 * null when it does not apply. Read-only.
 */
export interface GcGuidance {
  id: string
  /** Git lists the worktree as locked; `reason` is what `git worktree lock --reason` recorded. */
  lock: { reason: string | null } | null
  /** Harnu sessions open in it: those idle (closable) and those working or waiting (never closed). */
  sessions: { idle: number; busy: number; userOpened: number } | null
  stacks: GcGuidedStack[]
  /** The exact folder the scan could not read, who owns it and a command that fixes it. */
  unreadable: { path: string; owner: string | null; fixCommand: string } | null
  /** The scan ran without Docker: the command that starts it on this platform, when there is one. */
  docker: { hint: string | null } | null
}

/** `gc:clean` acknowledges at once; the work streams on `gc:progress` and ends on `gc:done`. */
export interface GcCleanAck {
  jobId: string
  /** True when another job was already running and this one waits its turn. */
  queued: boolean
}

/**
 * `gc:recheck`: what "Check again" found for one item. `cleared`: nothing refuses it now (the
 * remembered refusal is gone and the next gather shows it as the scan sees it). `still-refused`: main
 * refuses it again for `code`, and it stays demoted. `unchecked`: the check itself could not answer
 * (Docker down, a probe that failed), so nothing was concluded. `unknown-item`: not in the gather.
 */
export interface GcRecheckResult {
  id: string
  outcome: 'cleared' | 'still-refused' | 'unchecked' | 'unknown-item'
  code?: string
}

/**
 * What Cleanup's Restore button gets back (autonomous cleanup U2.3a). `status` is the restore
 * service's outcome; `reason` and `message` are set only for `failed`, `attached` and `movedAside`
 * only for `restored` (`movedAside` is where a folder that stood in the way went).
 */
export interface ShelveRestoreAck {
  ok: boolean
  status: 'not-shelved' | 'present' | 'restored' | 'failed'
  attached?: boolean
  movedAside?: string | null
  reason?: ShelvedRestoreFailure
  message?: string
  /** Not restored, but the folder there is a checkout a bot uses: a session of it opens there as it is. */
  usable?: true
}
