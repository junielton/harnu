// Pure view model of the Cleanup screen (design.md "Workspace GC — unified Cleanup"): turns the
// `gc:snapshot` payload into regions, buckets, blocks, totals and the selection rules, and builds
// the `gc:clean` payload. No DOM, no Vue, no i18n — unit-tested in tests/gc-model.test.ts.

import type { BotInside, Bucket, ReviewCode, WorktreeBundle } from '../../../main/gc/bundle-core'
import { botsBeyond } from '../../../main/gc/gc-bot-facts'
import { removability, removabilityAll, type RemovalRefusal } from './gc-removability'
import { remoteDeleteOffered, type RemotePolicy } from './gc-remote-delete'
import type { RemoteFacts } from '../../../main/gc/gc-remote-delete'
import type {
  GcCleanOptions,
  GcDockerCard,
  GcExpected,
  GcPrep,
  GcSnapshot,
  OrphanVolumeItem
} from '../../../main/gc/gc-wire'

export type BlockKind = 'worktree' | 'volume'
export type ReasonCode = ReviewCode | 'no-known-worktree'

export interface GcBlock {
  id: string
  kind: BlockKind
  bucket: Bucket
  repoPath: string | null
  repoLabel: string | null
  /** Short identity: the worktree folder, or the volume name. */
  name: string
  branch: string | null
  bytes: number
  hasBytes: boolean
  reasonCode: ReasonCode | null
  /** The engine's English sentence with the concrete fact; shown as detail, never as the headline. */
  reasonDetail: string | null
  project: string | null
  stackIds: string[]
  ownedVolumes: string[]
  depsBytes: number | null
  /**
   * Set for a worktree whose dependencies were dropped (AC-D4): `bytesLeft` is what the checkout
   * still holds on disk. Dehydration never moves the bucket, so this only changes what a row says.
   */
  hydration: { state: 'dehydrated'; bytesLeft: number | null } | null
  /**
   * What the CURRENT prefs say protects this worktree: a Keep mark or a never-clean path added since
   * the scan is not in the bundle's flags, but Remove must stop being offered at once.
   */
  protection: 'never-clean' | 'kept' | null
  bundle: WorktreeBundle | null
  volume: OrphanVolumeItem | null
}

export interface BucketGroup {
  bucket: Bucket
  blocks: GcBlock[]
  bytes: number
}

export interface RepoRegion {
  repoPath: string
  label: string
  /** `proj/www`-style label for the region header (the full path is its tooltip). */
  displayLabel: string
  bytes: number
  worktrees: number
  counts: Record<Bucket, number>
  groups: BucketGroup[]
}

export interface BucketTotal {
  count: number
  bytes: number
}

export interface GcModel {
  regions: RepoRegion[]
  /** Worktree blocks only (the map). */
  blocks: GcBlock[]
  /** Every block by id, orphan volumes included. */
  byId: Map<string, GcBlock>
  /** Needs review items, biggest first — the "Needs review" list. Orphan volumes included. */
  review: GcBlock[]
  ready: GcBlock[]
  /**
   * The ready items one click can clean: ready, not refused on its facts, and not refused by main at
   * the reprobe lately. The hero, its count and the first-cycle prompt read this; the map and the list
   * still show every ready item, so one that main keeps refusing stays visible, with the reason.
   */
  cleanable: GcBlock[]
  totals: {
    ready: BucketTotal
    review: BucketTotal
    'in-use': BucketTotal
    orphanVolumes: BucketTotal
    /** What the autopilot's next Docker housekeeping would reclaim (cache + dangling images), when it is on. */
    docker: BucketTotal
  }
  /** The snapshot's Docker figures, null per figure when Docker did not answer for it. */
  docker: GcDockerCard
  /** Ready + Needs review + orphan volumes + Docker cache/images: everything that is not untouched. */
  reclaimableBytes: number
  /** False when no worktree reports a size (Windows): the map has nothing to draw. */
  hasBytes: boolean
}

const BUCKET_ORDER: Bucket[] = ['ready', 'review', 'in-use']

export const volumeBlockId = (name: string): string => `volume:${name}`

const basename = (p: string): string =>
  p
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() || p

/**
 * The label a map region wears: the last two path segments (`proj/www`, `org/portal`), so a repo with
 * an org parent reads like the mockup's `org/proj/www` and two repos called `www` stay apart.
 */
export function repoDisplayLabel(repoPath: string): string {
  const parts = repoPath
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .filter(Boolean)
  return parts.slice(-2).join('/') || repoPath
}

const bigFirst = (a: GcBlock, b: GcBlock): number =>
  b.bytes - a.bytes || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)

/**
 * The detail line under a reason. A halted cleanup reads "Cleanup stopped at <step>" and, when
 * known, the folder; anything after that (the raw git or file-system error) is cut, so no
 * producer can put engine text on screen. Other reasons keep their own sentence.
 */
export function shownDetail(reason: { code: string; detail: string } | null): string | null {
  if (!reason) return null
  if (reason.code !== 'cleanup-failed') return reason.detail
  const m = /^Cleanup stopped at ([a-z][a-z-]*)(.*)$/s.exec(reason.detail)
  if (!m) return null
  // Only the exact shape main writes carries a folder; a ": <error>" tail is cut.
  const folder = /^ in (\/.+?)\.?$/s.exec(m[2]!)?.[1]
  return `Cleanup stopped at ${m[1]}${folder ? ` in ${folder}` : ''}.`
}

const looseKey = (p: string): string =>
  p.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '')

/**
 * Keep and never-clean as the prefs say now, so a mark made since the scan hides Remove at once. A
 * never-clean repo covers every worktree of it. Paths are compared as written, which is a SUBSET of what
 * main decides on real paths (a symlinked entry): that wider answer arrives with the next snapshot, whose
 * bundles main brings up to date (`withCurrentNeverClean`), so this can only be early, never wrong.
 */
function protectionOf(b: WorktreeBundle, prefs: GcSnapshot['prefs']): GcBlock['protection'] {
  const listed = new Set((prefs.neverClean ?? []).map(looseKey))
  const paths = [b.item.path, b.item.repoPath].filter((p): p is string => !!p)
  if (paths.some((p) => listed.has(looseKey(p)))) return 'never-clean'
  if (prefs.keep?.[b.item.id] !== undefined) return 'kept'
  return null
}

function worktreeBlock(b: WorktreeBundle, prefs: GcSnapshot['prefs']): GcBlock {
  const { item } = b
  const bytes = item.diskBytes
  return {
    id: item.id,
    kind: 'worktree',
    bucket: b.bucket,
    repoPath: item.repoPath,
    repoLabel: repoDisplayLabel(item.repoPath),
    name: item.path ? basename(item.path) : (item.branch ?? item.id),
    branch: item.branch ?? null,
    bytes: bytes ?? 0,
    hasBytes: bytes !== null && bytes !== undefined,
    reasonCode: b.reason?.code ?? null,
    reasonDetail: shownDetail(b.reason),
    project: null,
    stackIds: b.stackIds,
    ownedVolumes: b.ownedVolumes,
    depsBytes: b.depsBytes,
    hydration:
      item.hydration?.state === 'dehydrated'
        ? { state: 'dehydrated', bytesLeft: bytes ?? null }
        : null,
    protection: protectionOf(b, prefs),
    bundle: b,
    volume: null
  }
}

function volumeBlock(v: OrphanVolumeItem): GcBlock {
  return {
    id: v.id,
    kind: 'volume',
    bucket: 'review',
    repoPath: null,
    repoLabel: null,
    name: v.name,
    branch: null,
    bytes: v.sizeBytes ?? 0,
    hasBytes: v.sizeBytes !== null,
    reasonCode: v.reason.code,
    reasonDetail: v.reason.detail,
    project: v.project,
    stackIds: [],
    ownedVolumes: [v.name],
    depsBytes: null,
    hydration: null,
    protection: null,
    bundle: null,
    volume: v
  }
}

const emptyTotal = (): BucketTotal => ({ count: 0, bytes: 0 })

export function buildGcModel(snapshot: GcSnapshot): GcModel {
  const worktrees = snapshot.bundles.map((b) => worktreeBlock(b, snapshot.prefs))
  const volumes = snapshot.orphanVolumes.map(volumeBlock)

  const byRepo = new Map<string, GcBlock[]>()
  for (const b of worktrees) {
    const list = byRepo.get(b.repoPath ?? '')
    if (list) list.push(b)
    else byRepo.set(b.repoPath ?? '', [b])
  }

  const regions: RepoRegion[] = [...byRepo.entries()].map(([repoPath, blocks]) => {
    const counts: Record<Bucket, number> = { ready: 0, review: 0, 'in-use': 0 }
    const groups: BucketGroup[] = []
    for (const bucket of BUCKET_ORDER) {
      const inBucket = blocks.filter((b) => b.bucket === bucket).sort(bigFirst)
      counts[bucket] = inBucket.length
      if (inBucket.length > 0) {
        groups.push({ bucket, blocks: inBucket, bytes: inBucket.reduce((a, b) => a + b.bytes, 0) })
      }
    }
    return {
      repoPath,
      label: basename(repoPath),
      displayLabel: repoDisplayLabel(repoPath),
      bytes: blocks.reduce((a, b) => a + b.bytes, 0),
      worktrees: blocks.length,
      counts,
      groups
    }
  })
  regions.sort((a, b) => b.bytes - a.bytes || (a.label < b.label ? -1 : 1))

  const totals = {
    ready: emptyTotal(),
    review: emptyTotal(),
    'in-use': emptyTotal(),
    orphanVolumes: emptyTotal(),
    docker: emptyTotal()
  }
  const docker: GcDockerCard = snapshot.docker ?? {
    buildCacheReclaimableBytes: null,
    danglingImages: null,
    orphanVolumesHidden: null
  }
  if (snapshot.prefs.categories.dockerCache) {
    totals.docker.count = docker.danglingImages?.count ?? 0
    totals.docker.bytes =
      (docker.buildCacheReclaimableBytes ?? 0) + (docker.danglingImages?.bytes ?? 0)
  }
  for (const b of worktrees) {
    totals[b.bucket].count++
    totals[b.bucket].bytes += b.bytes
  }
  for (const v of volumes) {
    totals.orphanVolumes.count++
    totals.orphanVolumes.bytes += v.bytes
  }

  const byId = new Map<string, GcBlock>()
  for (const b of [...worktrees, ...volumes]) byId.set(b.id, b)

  return {
    regions,
    blocks: worktrees,
    byId,
    review: [...worktrees.filter((b) => b.bucket === 'review'), ...volumes].sort(bigFirst),
    ready: worktrees.filter((b) => b.bucket === 'ready').sort(bigFirst),
    cleanable: worktrees
      .filter((b) => b.bucket === 'ready' && !b.bundle?.reprobeRefusal && isRemovable(b))
      .sort(bigFirst),
    totals,
    docker,
    reclaimableBytes:
      totals.ready.bytes + totals.review.bytes + totals.orphanVolumes.bytes + totals.docker.bytes,
    hasBytes: worktrees.length === 0 || worktrees.some((b) => b.hasBytes)
  }
}

// ---- selection ------------------------------------------------------------------------------

/** Only Needs review items are selectable: ready items are cleaned by the hero, in-use items are never touched. */
export const isCheckable = (b: GcBlock): boolean => b.bucket === 'review'

export function toggleChecked(
  model: GcModel,
  selection: ReadonlySet<string>,
  id: string
): Set<string> {
  const next = new Set(selection)
  const block = model.byId.get(id)
  if (next.has(id)) {
    next.delete(id)
  } else if (block && isCheckable(block)) {
    next.add(id)
  }
  return next
}

/**
 * "Select all in repo": that repo's Needs review worktrees that can be removed. One main would refuse
 * can still be ticked by hand (to Keep or Dehydrate it), but a bulk tick never picks it up. Orphan
 * volumes belong to no repo.
 */
export function selectAllInRepo(model: GcModel, repoPath: string): string[] {
  return model.blocks
    .filter((b) => b.repoPath === repoPath && isCheckable(b) && isRemovable(b))
    .map((b) => b.id)
}

export function selectionStats(
  model: GcModel,
  selection: ReadonlySet<string>
): { count: number; bytes: number } {
  let count = 0
  let bytes = 0
  for (const id of selection) {
    const b = model.byId.get(id)
    if (!b) continue
    count++
    bytes += b.bytes
  }
  return { count, bytes }
}

/** A selected item that was cleaned, kept or re-bucketed drops out on its own. */
export function prunedSelection(model: GcModel, selection: ReadonlySet<string>): Set<string> {
  const next = new Set<string>()
  for (const id of selection) {
    const b = model.byId.get(id)
    if (b && isCheckable(b)) next.add(id)
  }
  return next
}

// ---- hero -----------------------------------------------------------------------------------

export type HeroState =
  | { kind: 'clean'; count: number; bytes: number; soft: boolean }
  /** Ready items exist, but the scan could not see Docker: cleaning waits for Docker and a new scan. */
  | { kind: 'blind'; count: number; bytes: number }
  | { kind: 'empty' }
  | { kind: 'running'; done: number; total: number; freedBytes: number; trashedBytes: number }

export function heroState(
  model: GcModel,
  running: { done: number; total: number; freedBytes: number; trashedBytes?: number } | null,
  firstReportAcknowledged: boolean
): HeroState {
  if (running) {
    return {
      kind: 'running',
      done: running.done,
      total: running.total,
      freedBytes: running.freedBytes,
      trashedBytes: running.trashedBytes ?? 0
    }
  }
  if (model.cleanable.length === 0) {
    const blind = model.ready.filter((b) => b.bundle?.dockerBlind === true)
    if (blind.length > 0) {
      return { kind: 'blind', count: blind.length, bytes: blind.reduce((a, b) => a + b.bytes, 0) }
    }
    return { kind: 'empty' }
  }
  return {
    kind: 'clean',
    count: model.cleanable.length,
    bytes: model.cleanable.reduce((a, b) => a + b.bytes, 0),
    soft: !firstReportAcknowledged
  }
}

// ---- confirm dialog -------------------------------------------------------------------------

export type RemovalChip = 'stack' | 'volume' | 'deps' | 'checkout' | 'branch'

export interface DialogRow {
  id: string
  kind: BlockKind
  repo: string | null
  name: string
  branch: string | null
  bytes: number
  chips: RemovalChip[]
  /** Stacks this removal stops (the breakdown line sums them). */
  stackCount: number
  reasonCode: ReasonCode | null
  reasonDetail: string | null
  project: string | null
  /** The worktree may hold work no other branch has. */
  risk: boolean
  /** "Also delete the branch on the remote" can apply to this row (AC-D5). Absent means no. */
  remoteEligible?: boolean
  /** The 12-character HEAD sha (the one its archive ref is named with) of a detached worktree, whose commit is archived by it; null for any other row. */
  detachedAt: string | null
  /** Every untracked path in the folder, sorted: named in the confirm, archived in the wip ref. */
  untracked: string[]
  /** The bots that need the folder, whatever its first reason is: named in the confirm. */
  bots?: BotInside[]
  /** The list of bots could not be read. */
  botsUnread?: boolean
}

/** A worktree with no branch: its commit is archived by sha when it is removed. */
export function isDetachedBlock(b: Pick<GcBlock, 'bundle'>): boolean {
  return b.bundle?.item.kind === 'detached-worktree'
}

/**
 * In review for a bot alone: merged for real and read as clean, so no work in it is nowhere else. As in
 * `bucketOf`, only a green `local-clean` shows that: a verdict of `harvestable` also covers a failed probe.
 */
function onlyBotHolds(b: GcBlock): boolean {
  const x = b.bundle
  const bot = ['bot-home', 'bot-routine', 'bots-unread'].includes(x?.reason?.code ?? '')
  const clean = x?.item.checkpoints.find((c) => c.id === 'local-clean')?.state === 'green'
  return (
    bot && clean && x?.fate.fate === 'merged' && x.fate.strong && x.item.verdict === 'harvestable'
  )
}

/** What the scan's list of bots says of a block, for the dialogs that remove it. */
export function botFactsOf(b: GcBlock): { bots?: BotInside[]; botsUnread?: boolean } {
  const { bots, botsUnread } = b.bundle ?? {}
  return { ...(bots ? { bots } : {}), ...(botsUnread ? { botsUnread } : {}) }
}

export function dialogRows(
  model: GcModel,
  ids: readonly string[],
  /** The Reaper's remote-delete protections; unknown (null) offers no remote delete at all. */
  remotePolicy: RemotePolicy | null = null,
  /** What the probe found, by block id; a row nobody probed is never offered the remote delete. */
  remoteFacts: Readonly<Record<string, RemoteFacts>> = {}
): DialogRow[] {
  const rows: DialogRow[] = []
  for (const id of ids) {
    const b = model.byId.get(id)
    if (!b) continue
    const chips: RemovalChip[] = []
    if (b.kind === 'volume') {
      chips.push('volume')
    } else {
      if (b.stackIds.length > 0) chips.push('stack')
      if ((b.depsBytes ?? 0) > 0) chips.push('deps')
      chips.push('checkout')
      if (b.branch) chips.push('branch')
    }
    rows.push({
      id,
      kind: b.kind,
      repo: b.repoLabel,
      name: b.name,
      branch: b.branch,
      bytes: b.bytes,
      chips,
      stackCount: b.kind === 'volume' ? 0 : b.stackIds.length,
      reasonCode: b.reasonCode,
      reasonDetail: b.reasonDetail,
      project: b.project,
      // Any review worktree may hold work no other branch has. The reasons that once read as safe
      // (an idle session, a shared stack) are refused outright now and never reach this dialog.
      risk: b.kind === 'worktree' && b.bucket === 'review' && !onlyBotHolds(b),
      remoteEligible: remoteDeleteOffered(b, remotePolicy, remoteFacts[id]),
      detachedAt: isDetachedBlock(b) ? (b.bundle?.localTip ?? '').slice(0, 12) || null : null,
      untracked: [...(b.bundle?.item.untracked ?? [])].sort(),
      ...botFactsOf(b)
    })
  }
  return rows
}

/** The numbers behind the dialog's breakdown line. A worktree's volumes are kept, so only volume ROWS count. */
export interface DialogBreakdown {
  stacks: number
  deps: number
  worktrees: number
  volumes: number
}

export function dialogBreakdown(rows: readonly DialogRow[]): DialogBreakdown {
  return {
    stacks: rows.reduce((a, r) => a + r.stackCount, 0),
    deps: rows.filter((r) => r.chips.includes('deps')).length,
    worktrees: rows.filter((r) => r.kind === 'worktree').length,
    volumes: rows.filter((r) => r.kind === 'volume').length
  }
}

// ---- gc:clean payload -----------------------------------------------------------------------

export interface CleanRequest {
  ids: string[]
  options: Required<Pick<GcCleanOptions, 'expected'>> &
    Pick<GcCleanOptions, 'confirmed' | 'deleteRemote' | 'confirmedNotFound' | 'prepare'>
}

const sorted = (xs: readonly string[]): string[] => [...xs].sort()

/**
 * The request with the operator's "Also delete the branch on the remote" choice applied: the ids
 * of the rows that qualified, or the request unchanged when the box is unticked.
 */
export function withRemoteDelete(
  req: CleanRequest,
  rows: readonly DialogRow[],
  checked: boolean
): CleanRequest {
  if (!checked) return req
  const ids = rows
    .filter((r) => r.remoteEligible === true && req.ids.includes(r.id))
    .map((r) => r.id)
  if (ids.length === 0) return req
  return { ...req, options: { ...req.options, deleteRemote: ids } }
}

/** Whether `gc:clean` can take this block, judged from its facts (see gc-removability.ts). */
export function isRemovable(b: GcBlock, now: number = Date.now()): boolean {
  return removability(b, now).ok
}

/** The ids among `ids` the model knows but `gc:clean` would refuse. */
export function unremovableIds(model: GcModel, ids: readonly string[]): string[] {
  return ids.filter((id) => {
    const b = model.byId.get(id)
    return !!b && !isRemovable(b)
  })
}

/** An item left out of a confirm because main would refuse it: the reason, and the command that clears it. */
export interface RefusedRow {
  id: string
  kind: BlockKind
  repo: string | null
  name: string
  refusal: RemovalRefusal
  hint?: string
}

/**
 * The items among `ids` that belong to this mode's bucket and that main would refuse, in the order
 * given. Ids the model does not know, or that sit in another bucket, are not "refused": they are
 * dropped, as `cleanRequestFor` drops them.
 */
export function refusedRows(
  model: GcModel,
  ids: readonly string[],
  mode: 'ready' | 'review',
  now: number = Date.now()
): RefusedRow[] {
  const rows: RefusedRow[] = []
  for (const id of ids) {
    const b = model.byId.get(id)
    if (!b || !inMode(b, mode)) continue
    const v = removability(b, now)
    if (v.ok) continue
    rows.push({
      id,
      kind: b.kind,
      repo: b.repoLabel,
      name: b.name,
      refusal: v.reason,
      ...(v.hint === undefined ? {} : { hint: v.hint })
    })
  }
  return rows
}

/**
 * The facts a row showed for one item, in the shape `gc:clean` compares them with a fresh gather.
 * Mirrors `expectedOf` / `orphanExpectedOf` in `src/main/gc/gc-confirm.ts` (same semantics; the
 * renderer never imports main code). A worktree's `bytes` is sent but not compared; a volume's size
 * and project are, and a missing project counts as a change. `path` is the worktree folder as the row
 * showed it (null for a volume): a worktree moved with `git worktree move` keeps its id, head and reason.
 */
export function expectedFor(b: GcBlock): GcExpected {
  if (b.kind === 'volume') {
    return {
      bucket: 'orphan-volume',
      reasonCode: b.reasonCode,
      headSha: null,
      stackIds: [],
      ownedVolumes: [b.name],
      bytes: b.hasBytes ? b.bytes : null,
      path: null,
      project: b.project
    }
  }
  return {
    bucket: b.bucket,
    reasonCode: b.reasonCode,
    headSha: b.bundle?.localTip ?? null,
    stackIds: sorted(b.stackIds),
    ownedVolumes: sorted(b.ownedVolumes),
    bytes: b.hasBytes ? b.bytes : null,
    path: b.bundle?.item.path ?? null,
    workStamp: b.bundle?.item.workStamp ?? null,
    ...(b.bundle?.bots ? { bots: b.bundle.bots.map(({ id, notes }) => ({ id, notes })) } : {}),
    ...(b.bundle?.botsUnread ? { botsUnread: true } : {})
  }
}

/** A halted ready item: shown as review (`cleanup-failed`), retried as the ready item it still is. */
export function isRetryAsReady(b: GcBlock): boolean {
  return b.kind === 'worktree' && b.bucket === 'review' && b.bundle?.retryAs === 'ready'
}

/** Whether a confirm in `mode` takes this block: its bucket, or a halted ready item on the ready path. */
function inMode(b: GcBlock, mode: 'ready' | 'review'): boolean {
  return b.bucket === mode || (mode === 'ready' && isRetryAsReady(b))
}

/**
 * The single place that builds the `gc:clean` payload, so a change of the wire contract is one edit.
 * `ready` is the hero's bulk clean (expected facts, nothing confirmed); `review` is Remove selected
 * (every id confirmed, expected for each). Ids the model no longer knows, and ids main would refuse
 * (a detached or locked worktree, a shared stack, an open session…), are dropped, never sent blind.
 */
export function cleanRequestFor(
  model: GcModel,
  ids: readonly string[],
  mode: 'ready' | 'review'
): CleanRequest {
  const kept: string[] = []
  const expected: Record<string, GcExpected> = {}
  for (const id of ids) {
    const b = model.byId.get(id)
    // A ready item whose cleanup halted is listed as review (`retryAs`), but its Retry is the
    // ready path: guarded, and needing no confirmation of its own.
    if (!b || !inMode(b, mode) || !isRemovable(b)) continue
    kept.push(id)
    expected[id] = expectedFor(b)
  }
  const options: CleanRequest['options'] = { expected }
  if (mode === 'review') options.confirmed = [...kept]
  return { ids: kept, options }
}

// ---- the dialog binds to what it showed -------------------------------------------------------

/** What a confirm dialog showed when it opened: its rows and the exact request it will send. */
export interface CapturedConfirm {
  mode: 'ready' | 'review'
  /** The ids that survived capture (unknown or wrong-bucket ids are dropped, never sent blind). */
  ids: string[]
  rows: DialogRow[]
  /** What was asked for but main would refuse: shown apart in the dialog, never counted or sent. */
  refused: RefusedRow[]
  request: CleanRequest
}

/** Freeze the dialog's rows and `expected` facts at the moment it opens; null when nothing is valid. */
export function captureConfirm(
  model: GcModel,
  ids: readonly string[],
  mode: 'ready' | 'review',
  remotePolicy: RemotePolicy | null = null
): CapturedConfirm | null {
  const request = cleanRequestFor(model, ids, mode)
  if (request.ids.length === 0) return null
  return {
    mode,
    ids: request.ids,
    rows: dialogRows(model, request.ids, remotePolicy),
    refused: refusedRows(model, ids, mode),
    request
  }
}

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i])

/**
 * Same comparison main makes (`bundleChangedSince` / `volumeChangedSince`): bucket, reason, head, stacks and
 * volumes — and, for an orphan volume only, its size and project. A worktree's disk use drifts without
 * anything having changed, so its bytes are not compared.
 */
/** Slashes and `.` / `..` segments normalized, so a spelling difference of the same folder is not a change. */
function pathKey(p: string | null | undefined): string | null {
  if (!p) return null
  const abs = /^[\\/]/.test(p)
  const out: string[] = []
  for (const seg of p.split(/[\\/]+/)) {
    if (!seg || seg === '.') continue
    if (seg === '..' && out.length > 0 && out[out.length - 1] !== '..') out.pop()
    else out.push(seg)
  }
  return (abs ? '/' : '') + out.join('/')
}

function sameFacts(a: GcExpected, b: GcExpected): boolean {
  if (a.bucket !== b.bucket || a.reasonCode !== b.reasonCode || a.headSha !== b.headSha)
    return false
  if (!sameList(a.stackIds, b.stackIds) || !sameList(a.ownedVolumes, b.ownedVolumes)) return false
  if (a.bucket === 'orphan-volume')
    return a.bytes === b.bytes && (a.project ?? null) === (b.project ?? null)
  return !botsBeyond(a, b) && !botsBeyond(b, a) && pathKey(a.path) === pathKey(b.path)
}

/**
 * Whether what the open dialog showed is no longer what the model says (a cycle or a job refreshed the
 * snapshot underneath it). The dialog then blocks its confirm until it is reopened.
 */
export function confirmChanged(model: GcModel, captured: CapturedConfirm): boolean {
  const fresh = cleanRequestFor(model, captured.ids, captured.mode)
  if (!sameList(fresh.ids, captured.ids)) return true
  return captured.ids.some(
    (id) => !sameFacts(fresh.options.expected[id], captured.request.options.expected[id])
  )
}

// ---- guided "…and remove": the request carries each item's prep ------------------------------------

/** What no prep can lift: the operator's own protections and an item that is working right now. */
const NOT_GUIDABLE: ReadonlySet<RemovalRefusal> = new Set([
  'main-checkout',
  'never-clean',
  'kept',
  'in-use'
])

/**
 * The `gc:clean` payload of a guided "…and remove" ("No dead ends"). Built although `removability()`
 * refuses these items today: the prep (unlock, close the idle session, stop or leave a stack) is what
 * lifts the refusal, and main re-judges the item on a fresh gather after it. Still every id is confirmed
 * by name and bound to the facts shown; an id the model lost, one with no prep, or one a prep cannot
 * lift (a Keep mark, a main checkout, a working session) is dropped, never sent.
 */
export function guidedRequestFor(
  model: GcModel,
  ids: readonly string[],
  prepFor: (id: string) => GcPrep | GcPrep[] | null,
  now: number = Date.now()
): CleanRequest {
  const kept: string[] = []
  const expected: Record<string, GcExpected> = {}
  const prepare: Record<string, GcPrep | GcPrep[]> = {}
  for (const id of ids) {
    const b = model.byId.get(id)
    if (!b || b.kind !== 'worktree') continue
    // Any cause a prep cannot lift (a Keep mark, a main checkout, a working session) rules the item out,
    // whatever other causes are stacked with it.
    if (removabilityAll(b, now).some((r) => NOT_GUIDABLE.has(r.reason))) continue
    const prep = prepFor(id)
    if (!prep) continue
    kept.push(id)
    expected[id] = expectedFor(b)
    prepare[id] = prep
  }
  return { ids: kept, options: { expected, confirmed: [...kept], prepare } }
}

/** Whether what a guided dialog captured is no longer what the model shows (it blocks its confirm). */
export function guidedChanged(
  model: GcModel,
  captured: { ids: readonly string[]; request: CleanRequest }
): boolean {
  return captured.ids.some((id) => {
    const b = model.byId.get(id)
    const before = captured.request.options.expected[id]
    return !b || !before || !sameFacts(expectedFor(b), before)
  })
}
