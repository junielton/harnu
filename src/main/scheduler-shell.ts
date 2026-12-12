/**
 * T294 (T291 U4) — the scheduler runner.
 *
 * One module-level `setInterval` (30s) drives every worker — N per-worker
 * timers would be N states to drift and clean up on every enable/disable/
 * delete. Each due worker becomes a headless `claude -p` tick: stdin is
 * `/dev/null` (`-p` otherwise waits ~3s for stdin and warns), cwd is the
 * worker's own folder, and the tick is killed at `timeoutSeconds` or by an
 * explicit `stop()`.
 *
 * Pure/thin-shell split per ADR-0001: every decision (`dueWorkers`,
 * `tickArgv`) lives in `scheduler-core.ts` (the failure classes in
 * `scheduler-failure-core.ts`) and is
 * unit-tested there; `runFromResult` below — reading what the spawned
 * process actually said — is pure too and unit-tested in this file's test.
 * Everything else here (spawn, timers, fs, IPC, notify) is the env-bound
 * shell, excluded from coverage per the project's ADR-0001 convention.
 *
 * Notification policy (spec §5.3): the scheduler notifies ONLY about
 * itself — a worker disabled by its failure streak, or a worker disabled
 * because its folder vanished. Never per-tick. A worker that wants to say
 * something calls `mcp__harnu__notify` itself, from inside the tick
 * (allowlisted for `observe`, unrestricted for `act`).
 */

import { ipcMain, type BrowserWindow } from 'electron'
import { promises as fs, existsSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import type { CommandBridge } from './command-bridge'
import { resolveClaudePath } from './claude-cli'
import { stageSkillsForTick } from './bundled-skills'
import { hookSettingsBlobJson } from './hook-bridge'
import { atomicWriteFile } from './mcp/atomic-write'
import {
  releaseCompanionSpawn,
  tickEnv,
  type CompanionSpawnProvider
} from './companion/spawn-inject'
import type { SpawnOwner } from './companion/session-table'
import {
  capResult,
  dueWorkers,
  newWorker,
  parseSkillMentions,
  partitionExtraReadCommands,
  pinWorker,
  runNotificationText,
  shouldNotifyRun,
  tickPlan,
  workerClientRefusal,
  workerProvider,
  type ClientForWorker,
  type WorkerChange,
  type WorkerClientRefusalCode,
  unpinWorker,
  type Effort,
  type Run,
  type RunStatus,
  type TickContext,
  type WakeReason,
  type Worker,
  type WorkerMode
} from './scheduler-core'
import {
  appendRun,
  deleteWorkerRuns,
  loadRuns,
  loadWorkersForBoot,
  saveWorkers,
  type NetworkLossNotice
} from './scheduler-store'
import { runFile, spawnChild, type SpawnedChild } from './spawn-runner'
import { spawnEnvOnce } from './appimage-env'
import { runGhAuthCheck } from './gh-runner'
import { noticeKeys } from './notice-keys'
import {
  classifyFailure,
  nextFailureStep,
  schedulerNoticeKey,
  SIGN_IN_CHECK_MS,
  SIGN_IN_COMMAND,
  type FailureNotice,
  type SignInService
} from './scheduler-failure-core'
import type { Scope } from './mcp/scope'
import type { HeadlessResult, ProcessSpec } from '../shared/agent-adapter'
import { adapterFor, clientInfos, probeManifest } from './adapter-registry'
import { isCliNotInstalled } from './cli-not-installed'
import { DEFAULT_SESSION_PROVIDER } from '../shared/session-id'

/** State pushed to the renderer on every change (`scheduler:changed`). */
export interface SchedulerState {
  workers: Worker[]
  runningIds: string[]
}

/** How often the ticker looks for due workers. Not a per-worker timer. */
const TICK_INTERVAL_MS = 30_000

/** `runOnBoot` workers are staggered by this much, in list order (spec §4.6). */
const BOOT_STAGGER_MS = 5_000

/**
 * Interpret one finished tick. Pure: the spawn is env-bound but *reading what
 * the process said* is where the bugs live, so it is unit-tested separately.
 * A non-zero exit is an error even when the output parsed — a CLI that
 * printed a result and then failed is not a healthy tick.
 *
 * T545 D6: `parse` is the worker's adapter's `parseHeadlessOutput`, so the
 * record no longer assumes Claude's envelope. What a client does not report
 * stays at zero.
 */
export function runFromResult(
  workerId: string,
  startedAt: number,
  endedAt: number,
  stdout: string,
  exitCode: number,
  parse: (stdout: string) => HeadlessResult
): Run {
  const base = {
    workerId,
    startedAt,
    endedAt,
    durationMs: endedAt - startedAt,
    tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
    denials: [] as string[],
    numTurns: 0,
    costUsd: 0
  }
  const doc = parse(stdout)
  if (!doc.ok) {
    return {
      ...base,
      status: 'error',
      result: capResult(stdout.trim()),
      terminalReason: 'unparseable'
    }
  }
  const usage = doc.usage
  const failed = doc.isError || exitCode !== 0
  return {
    ...base,
    status: failed ? 'error' : 'ok',
    result: capResult(doc.text),
    terminalReason: doc.stopReason ?? '',
    numTurns: doc.turns ?? 0,
    costUsd: usage?.costUsd ?? 0,
    tokens: {
      in: usage?.inputTokens ?? 0,
      out: usage?.outputTokens ?? 0,
      cacheRead: usage?.cacheReadTokens ?? 0,
      cacheWrite: usage?.cacheWriteTokens ?? 0
    },
    denials: doc.denials ?? []
  }
}

/** A run record for a tick that never produced process output at all. */
function runForOutcome(
  workerId: string,
  startedAt: number,
  endedAt: number,
  status: Extract<RunStatus, 'timeout' | 'stopped' | 'error' | 'skipped'>,
  result: string
): Run {
  return {
    workerId,
    startedAt,
    endedAt,
    durationMs: endedAt - startedAt,
    status,
    result: capResult(result),
    terminalReason: status,
    numTurns: 0,
    costUsd: 0,
    tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
    denials: []
  }
}

// ---------------------------------------------------------------------------
// Runtime state (module-level — one runner per process)
// ---------------------------------------------------------------------------

interface LiveTick {
  worker: Worker
  child: SpawnedChild
  startedAt: number
  stdout: string
  timeoutHandle: ReturnType<typeof setTimeout>
  /** Set right before `kill()` so the exit handler knows why it died. */
  outcome: 'timeout' | 'stopped' | null
  settled: boolean
  /** T389: the spawn-ledger owner of this tick's token; released when the child closes. */
  companionOwner?: SpawnOwner
  /** BUG-169: mentions the stager refused for this tick, shown in the run's denials. */
  skillRejections: string[]
  /** T545 D6: the worker's client's reader for what the tick printed. */
  parse: (stdout: string) => HeadlessResult
}

/** A client with no headless reader: every output reads as unparseable, and is kept as text. */
const UNREADABLE = (): HeadlessResult => ({ ok: false, reason: 'unparseable' })

/**
 * T389: the companion mod's spawn provider for ticks (the same one `pty.ts` uses). `null` — the
 * default and the answer whenever the mod is off — leaves a tick's argv and env as they were.
 */
let companionPlanProvider: CompanionSpawnProvider = async () => null

export function setSchedulerCompanionProvider(fn: CompanionSpawnProvider): void {
  companionPlanProvider = fn
}

function releaseTickSpawn(live: LiveTick): void {
  if (live.companionOwner) releaseCompanionSpawn(live.companionOwner, 'tick-done')
}

let workersCache: Worker[] = []
const lastRunAt: Record<string, number> = {}
const liveTicks = new Map<string, LiveTick>()
let getWindowRef: (() => BrowserWindow | null) | null = null
let bridgeRef: CommandBridge | null = null
let tickerHandle: ReturnType<typeof setInterval> | null = null
/**
 * T308: hoisted out of `registerScheduler` so `createWorkerForAgent`/
 * `listWorkersForAgent` (the MCP verbs' in-process entry points — no IPC/
 * renderer round trip, they call straight into this module's own
 * `workersCache`) can await the SAME boot-load race guard every `ipcMain`
 * handler already does — see the comment on `registerScheduler` below.
 *
 * BUG-121: this placeholder is an ALREADY-RESOLVED promise, so before
 * `registerScheduler` assigns the real one, `await ready` waits for nothing.
 * That is deliberate for the READ paths (`scheduler:list`, `scheduler:runs`,
 * `listWorkersForAgent`) — an empty read is harmless. It is NOT enough for the
 * write paths, which is what {@link storeLoaded} below exists for.
 */
let ready: Promise<void> = Promise.resolve()

/**
 * BUG-121: has the on-disk store actually been read into `workersCache` yet?
 *
 * `workersCache` is `[]` in two completely different situations — *"the store
 * has not loaded yet"* and *"the store loaded and the operator owns zero
 * workers"* — and {@link ready}'s resolved placeholder cannot tell them apart.
 * Chained with `persistWorkers()`, which is a WHOLE-FILE overwrite and not an
 * append, the first situation is unrecoverable data loss: a write that lands
 * before the load stamps an empty (or one-element) list over every worker the
 * operator owns, with no error and nothing to restore from.
 *
 * So the distinction gets its own flag, set at exactly the instant the cache
 * reflects disk, and every path that MUTATES `workersCache` refuses while it is
 * false. Refuse on "not loaded", never on "empty" — a first-boot install
 * genuinely has zero workers and must still be able to create one.
 */
let storeLoaded = false

/**
 * Campaign ch.5a Delta 1: resolves once `initScheduler` has read the store into `workersCache`.
 * Unlike {@link ready} (an already-resolved placeholder until `registerScheduler` runs), this stays
 * PENDING until the load really happened — which is what a caller that may run before the Scheduler
 * is registered (the hook bridge's boot reconcile) needs to wait on.
 */
let resolveSchedulerLoaded: () => void = () => {}
const schedulerLoaded: Promise<void> = new Promise<void>((resolve) => {
  resolveSchedulerLoaded = resolve
})

/** Wait for the Scheduler's store to have loaded. Pending until `registerScheduler` has run and loaded it. */
export function whenSchedulerLoaded(): Promise<void> {
  return schedulerLoaded
}

/**
 * Thrown by every write path that runs before the store has loaded. A typed
 * error, not a silent no-op: an invisible refusal would just trade one silent
 * failure for another, and the caller (an MCP verb, an IPC handler) has to be
 * able to say *why* nothing was written.
 */
export class SchedulerNotReadyError extends Error {
  readonly code = 'SCHEDULER_NOT_READY'

  constructor() {
    super(
      'SCHEDULER_NOT_READY: the scheduler store has not finished loading. ' +
        'Writing now would overwrite schedulers.json with an incomplete set of ' +
        'workers and destroy the ones already on disk. Retry once the app has booted.'
    )
    this.name = 'SchedulerNotReadyError'
  }
}

/** Guard the write paths share. Throws {@link SchedulerNotReadyError}. */
function assertStoreLoaded(): void {
  if (!storeLoaded) throw new SchedulerNotReadyError()
}

/**
 * Recognise the refusal ACROSS module instances. Prefer this over
 * `instanceof SchedulerNotReadyError` at any boundary: a duplicated module
 * instance (a test registry reset, two bundles resolving this file separately)
 * gives you a *different* class object and `instanceof` silently answers false,
 * turning a handled refusal back into an unhandled throw. The `code` string
 * survives that.
 */
export function isSchedulerNotReady(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 'SCHEDULER_NOT_READY'
}

/**
 * `<userData>/harnu.mcp.json` — the same path `mcp/server.ts` writes (T93).
 * That module doesn't export a getter for its running state, so a tick's MCP
 * wiring is best-effort here: the file's mere presence is treated as "the
 * control server is up", the same TOCTOU-narrowing (not eliminating) posture
 * `shouldInjectMcpConfig`'s doc describes — never point `claude` at a file
 * that doesn't exist right now.
 */
function mcpConfigPathIfPresent(): string | undefined {
  const p = join(app.getPath('userData'), 'harnu.mcp.json')
  return existsSync(p) ? p : undefined
}

function stageModeOf(mode: WorkerMode): 'observe' | 'act' {
  return mode === 'act' ? 'act' : 'observe'
}

function emitChanged(): void {
  const win = getWindowRef?.()
  if (win && !win.isDestroyed()) {
    const state: SchedulerState = { workers: workersCache, runningIds: [...liveTicks.keys()] }
    win.webContents.send('scheduler:changed', state)
  }
}

/** A notice text the renderer can translate, with the English fallback it shows otherwise. */
interface NoticeText {
  text: string
  key?: string
  params?: Record<string, string | number>
}

async function notifySelf(
  worker: Worker,
  description: string | NoticeText,
  kind: 'info' | 'warning' = 'warning',
  dedupeKey?: string
): Promise<void> {
  if (!bridgeRef) return
  const body: NoticeText = typeof description === 'string' ? { text: description } : description
  // Automations P1 (D-10): the scheduler's own notices obey the same seven-day key as `notify`.
  const claim = dedupeKey
    ? await noticeKeys()
        .claim(worker.folder, dedupeKey)
        .catch(() => undefined)
    : undefined
  if (claim?.deduped) return
  try {
    await bridgeRef.dispatch('notify.push', {
      folderPath: worker.folder,
      title: `Scheduler: ${worker.name}`,
      titleKey: 'scheduler.notice.title',
      description: body.text,
      ...(body.key ? { descriptionKey: body.key } : {}),
      params: { name: worker.name, ...(body.params ?? {}) },
      kind
    })
  } catch {
    // Best-effort — a notify failure must never break the tick runner.
    await claim?.release().catch(() => {})
  }
}

/**
 * T545 D6: one warning when a worker's ticks start being skipped because its client cannot run it
 * (a gate the CLI no longer passes, a CLI that is gone). A skipped run never notifies on its own,
 * so without this a client release that drops a declared flag would stall every worker silently.
 * Keyed per worker and cause, so it is said once a week, not once a tick.
 */
async function noticeClientSkip(worker: Worker, client: string, cause: string): Promise<void> {
  await notifySelf(
    worker,
    {
      text: `Ticks are being skipped: ${client} can't run this worker right now. The Runs tab says why.`,
      key: 'scheduler.notice.clientSkipped',
      params: { client }
    },
    'warning',
    `scheduler:${worker.id}:client-skip:${cause}`
  )
}

/** The notice a failure step owes, as text the renderer can translate (`scheduler.notice.*`). */
function failureNoticeText(notice: FailureNotice, service: SignInService | undefined): NoticeText {
  switch (notice) {
    case 'paused-failures':
      return {
        text: 'Paused after 3 failed runs in a row. Fix the cause, then press Try again.',
        key: 'scheduler.notice.pausedFailures'
      }
    case 'paused-sign-in': {
      const command = SIGN_IN_COMMAND[service ?? 'claude']
      return {
        text: `Paused: ${service ?? 'claude'} is signed out. Run \`${command}\` in a terminal; the worker resumes by itself within 5 minutes.`,
        key: 'scheduler.notice.pausedSignIn',
        params: { service: service ?? 'claude', command }
      }
    }
    case 'transient-long':
      return {
        text: 'Has been failing for 24 hours on network, GitHub or usage-limit errors. It keeps trying every hour.',
        key: 'scheduler.notice.transientLong'
      }
  }
}

function updateWorker(id: string, patch: Partial<Worker>): Worker | undefined {
  let updated: Worker | undefined
  workersCache = workersCache.map((w) => {
    if (w.id !== id) return w
    updated = { ...w, ...patch }
    return updated
  })
  return updated
}

/**
 * BUG-121: the single choke point every mutation funnels through, and therefore
 * the right place for the last line of defence. `saveWorkers` is a whole-file
 * overwrite, so this function is where an un-loaded cache becomes an erased
 * `schedulers.json` — it refuses rather than write.
 *
 * **This assert is a BACKSTOP, not the real guard.** Its callers
 * (`scheduler:save`, `scheduler:delete`, `completeTick`, `startTick`) have
 * already mutated `workersCache` by the time they get here, so a throw at this
 * point leaves cache and disk diverged with no rollback. That is unreachable
 * today — all four run after `await ready` inside `registerScheduler` — and it
 * is still the wrong shape to rely on. The REAL guard is the identical assert
 * at the top of `createWorkerForAgent`, placed BEFORE its mutation; that is the
 * pattern any new write path should copy, and neither assert should be deleted
 * as redundant, because they protect different instants.
 */
async function persistWorkers(): Promise<void> {
  assertStoreLoaded()
  await saveWorkers(workersCache, pendingNetworkNotice)
}

/** The worker's most recent recorded result, for `carryLastResult`. */
async function lastResultFor(workerId: string): Promise<string | undefined> {
  const runs = await loadRuns(workerId)
  return runs.length > 0 ? runs[runs.length - 1].result : undefined
}

/**
 * Fold one finished tick into the worker and, if the worker asked for it, say
 * so out loud.
 *
 * **Every outcome funnels through here** — `ok`, `error`, `timeout`, `stopped`
 * and a tick that never spawned all arrive as a `Run` on this one function, so
 * this is the ONLY place T304's per-run notification branches. Scattering
 * `notifySelf` calls across the exit paths is precisely how "notify on failure"
 * regresses into "notify on the failures someone remembered to wire up"; the
 * decision itself is `shouldNotifyRun` in the pure core, and this function only
 * carries it out.
 */
async function completeTick(
  worker: Worker,
  run: Run,
  skillRejections: readonly string[] = [],
  rawOutput?: string
): Promise<void> {
  liveTicks.delete(worker.id)
  // BUG-108 / BUG-164: `observe` has no shell, so an extra read command never reaches
  // the allowlist. Record it alongside the tick's own permission denials so the
  // Runs tab shows the refusal instead of the operator wondering why their rule
  // did nothing. `act` has no allowlist to widen, so the field is inert there.
  if (worker.mode === 'observe') {
    const { rejected } = partitionExtraReadCommands(worker.extraReadCommands)
    if (rejected.length > 0) {
      run = { ...run, denials: [...rejected.map((r) => `rejected rule: ${r}`), ...run.denials] }
    }
  }
  // BUG-169: a refused skill mention, next to the tick's own permission denials.
  if (skillRejections.length > 0) {
    run = { ...run, denials: [...skillRejections, ...run.denials] }
  }
  await appendRun(run)

  // Automations P1: the failure class decides what this tick means (scheduler-failure-core.ts).
  // Read the CURRENT worker, not the snapshot the tick started with: a Try again or a free
  // sign-in check may have changed it while the tick ran.
  const current = workersCache.find((w) => w.id === worker.id) ?? worker
  const now = Date.now()
  const cls = classifyFailure({ ...run, output: rawOutput }, now)
  const step = nextFailureStep({ streak: current.failureStreak, paused: current.paused }, cls, now)
  const pauseChanged = JSON.stringify(step.paused) !== JSON.stringify(current.paused)
  if (step.streak !== current.failureStreak || pauseChanged) {
    updateWorker(worker.id, {
      failureStreak: step.streak,
      ...(step.paused ? { paused: step.paused } : { paused: undefined })
    })
    if (!step.paused) stripPause(worker.id)
    await persistWorkers()
  }
  if (step.notice) {
    await notifySelf(
      current,
      failureNoticeText(step.notice, step.paused?.service),
      'warning',
      schedulerNoticeKey(worker.id, step.notice)
    )
  }
  // A pause notice already reports this very tick, with more consequence attached — a second
  // line about the same run would be the double-notification this setting exists to prevent.
  // A transient failure is not the worker failing, so the per-run failure notice skips it too.
  const quietRun = step.notice !== undefined || cls.kind === 'transient' || cls.kind === 'sign-in'
  if (!quietRun && shouldNotifyRun(worker, run.status)) {
    await notifySelf(worker, runNotificationText(run), run.status === 'ok' ? 'info' : 'warning')
  }
  emitChanged()
}

/** Remove the `paused` key outright, so a lifted pause never reaches the file as `undefined`. */
function stripPause(id: string): void {
  workersCache = workersCache.map((w) => {
    if (w.id !== id || !('paused' in w)) return w
    const { paused: _p, ...rest } = w
    void _p
    return rest
  })
}

function finishLiveTick(id: string, exitCode: number | null): void {
  const live = liveTicks.get(id)
  if (!live || live.settled) return
  live.settled = true
  clearTimeout(live.timeoutHandle)
  releaseTickSpawn(live)
  const endedAt = Date.now()

  let run: Run
  if (live.outcome === 'timeout') {
    run = runForOutcome(id, live.startedAt, endedAt, 'timeout', live.stdout)
  } else if (live.outcome === 'stopped') {
    run = runForOutcome(id, live.startedAt, endedAt, 'stopped', live.stdout)
  } else {
    run = runFromResult(id, live.startedAt, endedAt, live.stdout, exitCode ?? 1, live.parse)
  }
  // The tail is enough to classify, and bounds the regex work on a chatty tick.
  void completeTick(live.worker, run, live.skillRejections, live.stdout.slice(-20_000))
}

/**
 * Start one tick for `worker`. Never called for a worker already in
 * `liveTicks` — callers (the ticker, `runNow`) are responsible for that
 * check so this function can stay a straight line.
 */
async function startTick(worker: Worker): Promise<void> {
  // Missions v4 S-38: a steward that an older Harnu left behind never ticks; boot retires it.
  if (worker.category === 'steward') return
  lastRunAt[worker.id] = Date.now()

  // Spec's vanished-folder rule: check BEFORE spawning, disable + notify,
  // never spawn into a dead cwd.
  const folderOk = await fs
    .access(worker.folder)
    .then(() => true)
    .catch(() => false)
  if (!folderOk) {
    const updated = updateWorker(worker.id, { enabled: false })
    await persistWorkers()
    if (updated) await notifySelf(updated, `Disabled — folder no longer exists: ${worker.folder}`)
    emitChanged()
    return
  }

  const startedAt = Date.now()

  // T545 D6: the tick runs on its worker's client. A client that was turned off, or can no longer
  // run this worker (its allowlist stopped being exact), skips the tick: the operator's switch is
  // not the worker failing, so it neither counts toward a pause nor disables anything.
  const provider = workerProvider(worker)
  const client = await clientForWorker(provider).catch(() => null)
  const refusal = workerClientRefusal(worker, client, {
    isCreate: false,
    modelSet: false,
    modeSet: true,
    systemPromptSet: true
  })
  // An installed client Harnu could not check is an error run, not a skip: nothing starts, and the
  // run says why. A client that is not installed stays a skip (plan D-8).
  const uncheckedFailure =
    refusal?.code === 'CLIENT_UNCHECKED' && client?.manifest.unchecked !== 'not-installed'
  if (uncheckedFailure) {
    await completeTick(
      worker,
      runForOutcome(
        worker.id,
        startedAt,
        Date.now(),
        'error',
        `${refusal.code}: ${refusal.message}`
      )
    )
    return
  }
  if (refusal || !client) {
    await completeTick(
      worker,
      runForOutcome(
        worker.id,
        startedAt,
        Date.now(),
        'skipped',
        refusal?.message ?? `Harnu has no client "${provider}".`
      )
    )
    // The operator's own switch needs no notice; anything else would stall the worker silently.
    if (refusal?.code !== 'CLIENT_DISABLED') {
      await noticeClientSkip(worker, client?.displayName ?? provider, refusal?.code ?? 'UNKNOWN')
    }
    return
  }
  const adapter = adapterFor(provider)
  const extensions = client.manifest.extensions

  // T305: the prompt's `/skill` mentions are staged alongside the folder's
  // enabled bundled skills. Derived from `worker.prompt` HERE, at spawn time —
  // never read off a stored field, which is what keeps the staged set and the
  // text the model reads from ever disagreeing.
  // BUG-169: an observe tick is staged in observe mode — bundled names resolve to the bundled
  // skill, and a skill that declares hooks is refused and reported on the run.
  // T545 D6: Harnu's bundled skills and companion mod are Claude Code plugins; a client whose
  // manifest does not list them gets neither.
  const { staged, rejected: skillRejected } = extensions.includes('bundled-skills')
    ? await stageSkillsForTick(
        worker.folder,
        parseSkillMentions(worker.prompt),
        stageModeOf(worker.mode)
      ).catch(() => ({ staged: null, rejected: [] }))
    : { staged: null, rejected: [] }
  const lastResult = worker.carryLastResult ? await lastResultFor(worker.id) : undefined
  const mcpConfigPath = await tickMcpConfigFor(worker)

  // BUG-111: a tick runs with `--setting-sources ''`, so the globally-installed
  // Harnu hooks never load. Inject them the same way the PTY path does, from the
  // same provider — `null` when the bridge is down or injection is opted out,
  // in which case the tick simply spawns without them, as it always did.
  const hookSettingsJson = hookSettingsBlobJson()

  // T389: the companion mod rides a tick as the first `--plugin-dir`, with a token owned by this
  // run. Sensor-only (trust `tick`).
  const companionPlan = extensions.includes('companion-mod')
    ? await companionPlanProvider({ cwd: worker.folder, trust: 'tick' })
    : null

  const ctx: TickContext = {
    ...(companionPlan ? { companionPluginDir: companionPlan.pluginDir } : {}),
    ...(staged ? { pluginDir: staged.dir } : {}),
    ...(mcpConfigPath ? { mcpConfigPath } : {}),
    ...(lastResult ? { lastResult } : {}),
    ...(hookSettingsJson ? { hookSettingsJson } : {})
  }

  const plan = tickPlan(worker, ctx)
  let spec: ProcessSpec
  try {
    if (!adapter.runHeadless)
      throw new Error(`${client.displayName ?? provider} has no headless run.`)
    spec = await adapter.runHeadless({
      cwd: worker.folder,
      model: plan.model,
      effort: plan.effort,
      prompt: { at: 'end', text: plan.prompt },
      tick: plan
    })
  } catch (err) {
    // A plan the client cannot spell is an error run, and so is a missing `claude`, as it always
    // was. Another client's missing CLI is skipped (plan D-8): the operator never installed it,
    // which is not the worker failing.
    const notInstalled = provider !== DEFAULT_SESSION_PROVIDER && isCliNotInstalled(err)
    if (notInstalled)
      await noticeClientSkip(worker, client.displayName ?? provider, 'NOT_INSTALLED')
    await completeTick(
      worker,
      runForOutcome(
        worker.id,
        startedAt,
        Date.now(),
        notInstalled ? 'skipped' : 'error',
        err instanceof Error ? err.message : String(err)
      ),
      skillRejected.map(skillRejectionText)
    )
    return
  }

  const companionOwner: SpawnOwner | undefined = companionPlan
    ? { kind: 'tick', workerId: worker.id, runId: `${worker.id}-${startedAt}` }
    : undefined
  const tokenEnv = tickEnv(
    process.env,
    companionPlan && companionOwner ? companionPlan.mintToken(companionOwner) : null
  )
  // The client's own variables over the tick's. A client that adds none (Claude) leaves the env
  // exactly as it always was: inherited unless a token changed it.
  const env =
    Object.keys(spec.env).length > 0 ? { ...(tokenEnv ?? process.env), ...spec.env } : tokenEnv
  const child = spawnChild(spec.command, spec.args, {
    cwd: worker.folder,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...(env ? { env } : {})
  })

  const timeoutHandle = setTimeout(() => {
    const l = liveTicks.get(worker.id)
    if (!l || l.settled) return
    l.outcome = 'timeout'
    l.child.kill('SIGTERM')
  }, worker.timeoutSeconds * 1000)

  const live: LiveTick = {
    worker,
    child,
    startedAt,
    stdout: '',
    outcome: null,
    settled: false,
    timeoutHandle,
    skillRejections: skillRejected.map(skillRejectionText),
    parse: adapter.parseHeadlessOutput ?? UNREADABLE,
    ...(companionOwner ? { companionOwner } : {})
  }
  liveTicks.set(worker.id, live)
  emitChanged()

  child.stdout?.on('data', (d: Buffer) => {
    live.stdout += d.toString()
  })
  child.stderr?.on('data', (d: Buffer) => {
    live.stdout += d.toString()
  })
  child.on('error', (err) => {
    const l = liveTicks.get(worker.id)
    if (!l || l.settled) return
    l.settled = true
    clearTimeout(l.timeoutHandle)
    releaseTickSpawn(l)
    void completeTick(
      worker,
      runForOutcome(worker.id, startedAt, Date.now(), 'error', String(err)),
      l.skillRejections
    )
  })
  child.on('exit', (code) => {
    finishLiveTick(worker.id, code)
  })
}

/** BUG-169: how a refused mention reads in the Runs tab. */
function skillRejectionText(r: {
  mention: string
  reason: 'hooks' | 'unsafe-layout' | 'unsafe-frontmatter'
}): string {
  const why =
    r.reason === 'hooks'
      ? 'declares hooks'
      : r.reason === 'unsafe-frontmatter'
        ? 'unsafe frontmatter'
        : 'unsafe files'
  return `rejected skill: /${r.mention} (${why})`
}

/** One 30s beat: start every worker `dueWorkers` says is ready. */
async function tick(): Promise<void> {
  const now = Date.now()
  const running = [...liveTicks.keys()]
  const due = dueWorkers(workersCache, lastRunAt, running, now)
  for (const worker of due) {
    void startTick(worker)
  }
}

/**
 * BUG-166: the migration notice that is owed but not yet delivered. Persisted with every workers
 * write (see {@link persistWorkers}), so it survives a restart until a dispatch succeeds.
 */
let pendingNetworkNotice: NetworkLossNotice[] = []

let networkNoticeRetryMs = 2_000
const NETWORK_NOTICE_MAX_TRIES = 90

/** Bumped on every scheduler start and stop, so a stale delivery loop ends instead of lingering. */
let noticeEpoch = 0

/** Test seam: the wait between delivery attempts. */
export function setNetworkNoticeRetryMs(ms: number): void {
  networkNoticeRetryMs = ms
}

/**
 * BUG-166: one notice, listing the observe workers that just lost `WebFetch` because their saved
 * definition predates the opt-in and their prompt names a URL or the tool. Posted into the
 * operator's Activity history under the first affected worker's folder.
 *
 * The command bridge REFUSES to dispatch until the renderer has announced itself, and this runs
 * from `initScheduler`, before the window exists. A single fire-and-forget dispatch (the first
 * version) was therefore lost every time, and since the file had already been healed it could never
 * be sent again. So the notice is retried like `data-dir-boot`'s, and the record is cleared only
 * after a dispatch SUCCEEDED. If this boot never gets a ready bridge, the record stays on disk and
 * the next boot delivers it.
 */
async function deliverNetworkNotice(epoch: number): Promise<void> {
  for (let attempt = 0; attempt < NETWORK_NOTICE_MAX_TRIES; attempt++) {
    if (epoch !== noticeEpoch) return
    const lost = pendingNetworkNotice
    if (lost.length === 0) return
    const names = lost.map((w) => w.name || w.id).join(', ')
    try {
      if (!bridgeRef) throw new Error('no bridge')
      await bridgeRef.dispatch('notify.push', {
        folderPath: lost[0].folder,
        title: 'Scheduler: network access is now opt-in',
        description: `Observe workers no longer get WebFetch by default. These mention a URL or WebFetch and now run without it: ${names}. Turn on "Network access" in a worker's Settings if it needs it.`,
        kind: 'warning'
      })
    } catch {
      await new Promise((r) => setTimeout(r, networkNoticeRetryMs))
      continue
    }
    if (epoch !== noticeEpoch) return
    pendingNetworkNotice = []
    await persistWorkers().catch(() => {})
    return
  }
}

async function initScheduler(): Promise<void> {
  const boot = await loadWorkersForBoot()
  workersCache = boot.workers
  // BUG-121: set at exactly the instant the cache reflects disk — after the
  // read, before anything that could await and let a write interleave. From
  // here on an empty `workersCache` means the operator owns zero workers.
  storeLoaded = true
  resolveSchedulerLoaded()
  // BUG-166: every worker now carries an explicit `allowNetwork`, written back in the same write
  // that records the notice that is owed for it, so the two can never be split by a crash. The
  // notice is then delivered in the background, with retry (see deliverNetworkNotice).
  const owed = [...boot.pendingNotice, ...boot.lostNetwork].filter(
    (w, i, all) => all.findIndex((x) => x.id === w.id) === i
  )
  pendingNetworkNotice = owed
  const epoch = ++noticeEpoch
  if (boot.needsHeal || owed.length > 0) await persistWorkers()
  if (owed.length > 0) void deliverNetworkNotice(epoch)
  for (const w of workersCache) {
    const runs = await loadRuns(w.id)
    if (runs.length > 0) lastRunAt[w.id] = runs[runs.length - 1].startedAt
  }
  emitChanged()

  // §4.6: runOnBoot workers fire at startup, staggered so they never land in
  // the same second.
  const bootWorkers = workersCache.filter((w) => w.enabled && w.runOnBoot && !w.paused)
  bootWorkers.forEach((w, i) => {
    setTimeout(() => {
      if (!liveTicks.has(w.id)) void startTick(w)
    }, i * BOOT_STAGGER_MS)
  })
}

// ---------------------------------------------------------------------------
// T308: the MCP verbs' entry points (create_worker / list_workers)
//
// Straight-line calls into THIS module's own `workersCache` — no IPC, no
// renderer round trip. The MCP server already runs in the main process, and a
// worker's live state is exactly `workersCache` + `scheduler-store.ts`'s
// on-disk runs, so routing through the renderer (like `notify`/`speak` do,
// because THEIR target genuinely lives there) would just be a second, slower
// path to the same state this module already owns. Both await the module-level
// `ready` for the same reason every `ipcMain` handler below does: a call that
// lands while `initScheduler()` is still loading must not race the boot load.
// ---------------------------------------------------------------------------

/** Input for {@link createWorkerForAgent} — the `create_worker` MCP verb's shape. */
export interface CreateWorkerAgentInput {
  folder: string
  name: string
  prompt: string
  everyMinutes: number
  mode: WorkerMode
  model?: string
  effort?: Effort
  /** T316 AC-5: defaults to {@link newWorker}'s 300s when omitted. */
  timeoutSeconds?: number
  /** BUG-166: opt in to WebFetch. Defaults to off. */
  allowNetwork?: boolean
  /** T545 D6: the client the worker runs on. Omitted: the default client. */
  provider?: string
}

/** Result of {@link createWorkerForAgent}. */
export interface CreateWorkerAgentResult {
  worker: Worker
  /**
   * T305: of the skills the prompt `/mentions`, the ones that did NOT resolve
   * to anything staged for this folder — reported so the ACK can warn instead
   * of silently accepting a mention that will never stage (AC-6).
   */
  missingSkills: string[]
  /** BUG-169: mentions an `observe` tick will refuse to stage because the skill declares hooks. */
  rejectedSkills: string[]
}

/**
 * Create a worker on behalf of an agent (T308 AC-1). Unlike {@link newWorker}
 * (born `enabled: false` — the UI form's half-typed-prompt guard, see its own
 * doc), every field arrives atomically in one call here, so there is no
 * in-between state to protect against: the worker is born ENABLED and fires
 * from the Scheduler's next 30s tick.
 *
 * BUG-121: rejects with {@link SchedulerNotReadyError} when the store has not
 * loaded. `await ready` alone is not that check — before `registerScheduler`
 * runs, `ready` is an already-resolved placeholder that waits for nothing, so
 * this call would append to an EMPTY cache and then whole-file overwrite
 * `schedulers.json` with just the one new worker. The assert is placed before
 * any mutation, so a refused call leaves even the in-memory cache untouched.
 */
export async function createWorkerForAgent(
  input: CreateWorkerAgentInput
): Promise<CreateWorkerAgentResult> {
  await ready
  assertStoreLoaded()
  const base = newWorker(randomUUID())
  const worker: Worker = {
    ...base,
    // T545 D6: the default client is stored as no field at all (the store drops it anyway).
    ...(input.provider !== undefined && input.provider !== workerProvider(base)
      ? { provider: input.provider }
      : {}),
    name: input.name,
    prompt: input.prompt,
    folder: input.folder,
    everyMinutes: input.everyMinutes,
    mode: input.mode,
    model: input.model ?? base.model,
    effort: input.effort ?? base.effort,
    timeoutSeconds: input.timeoutSeconds ?? base.timeoutSeconds,
    allowNetwork: input.allowNetwork === true,
    enabled: true
  }
  await assertClientTakes(worker, { isCreate: true, modelSet: input.model !== undefined })
  workersCache = [...workersCache, worker]
  await persistWorkers()
  emitChanged()

  const mentions = parseSkillMentions(worker.prompt)
  let missingSkills: string[] = []
  let rejectedSkills: string[] = []
  if (mentions.length > 0 && !(await takesHarnuSkills(worker))) {
    // T545 D6: a client that takes no Harnu skills stages none, so every mention is unresolved.
    missingSkills = mentions
  } else if (mentions.length > 0) {
    const out = await stageSkillsForTick(worker.folder, mentions, stageModeOf(worker.mode)).catch(
      () => null
    )
    const resolved = new Set(out?.staged?.mentioned ?? [])
    rejectedSkills = (out?.rejected ?? []).map((r) => r.mention)
    missingSkills = mentions.filter((m) => !resolved.has(m) && !rejectedSkills.includes(m))
  }
  return { worker, missingSkills, rejectedSkills }
}

/** One redacted-at-the-source row {@link listWorkersForAgent} returns. Folder redaction is the MCP handler's job (fleet-read parity), not this shell's. */
export interface AgentWorkerRow {
  id: string
  name: string
  folder: string
  mode: WorkerMode
  /** T545 D6: the client it runs on. */
  provider: string
  everyMinutes: number
  enabled: boolean
  lastRun?: { status: RunStatus; startedAt: number }
}

/**
 * List workers on behalf of an agent (T308 AC-4), optionally scoped to one
 * folder. Returns the RAW folder path — the MCP handler (`tool-handlers.ts`)
 * redacts it to an alias the same way `get_fleet`/`list_worktrees` do; this
 * shell layer only assembles the truth.
 */
export async function listWorkersForAgent(folder?: string): Promise<AgentWorkerRow[]> {
  await ready
  const scoped = folder ? workersCache.filter((w) => w.folder === folder) : workersCache
  return Promise.all(
    scoped.map(async (w) => {
      const runs = await loadRuns(w.id)
      const last = runs[runs.length - 1]
      const row: AgentWorkerRow = {
        id: w.id,
        name: w.name,
        folder: w.folder,
        mode: w.mode,
        provider: workerProvider(w),
        everyMinutes: w.everyMinutes,
        enabled: w.enabled
      }
      if (last) row.lastRun = { status: last.status, startedAt: last.startedAt }
      return row
    })
  )
}

/**
 * T545 D6: thrown by {@link createWorkerForAgent}, {@link updateWorkerForAgent} and the form's save
 * when the worker's client cannot run it (`workerClientRefusal`). Nothing has been written.
 */
export class WorkerClientRefusedError extends Error {
  constructor(
    readonly code: WorkerClientRefusalCode,
    message: string
  ) {
    super(`${code}: ${message}`)
    this.name = 'WorkerClientRefusedError'
  }
}

/** Recognise the refusal across module instances (see {@link isWorkerNotFound}). */
export function isWorkerClientRefused(err: unknown): err is WorkerClientRefusedError {
  return (err as { name?: unknown } | null)?.name === 'WorkerClientRefusedError'
}

/**
 * T545 D6: what `workerClientRefusal` needs about `provider`'s client, from the registry. A client
 * that is on but not probed yet is probed now (cached per CLI version, so this runs no process twice),
 * and so is one whose last probe could not check it: a failed probe is not cached, so this asks again.
 */
export async function clientForWorker(provider: string): Promise<ClientForWorker | null> {
  const info = clientInfos().find((c) => c.provider === provider)
  if (!info) return null
  const needsProbe = info.enabled && (!info.manifest || info.manifest.unchecked !== undefined)
  const manifest = needsProbe ? await probeManifest(provider) : info.manifest
  if (!manifest) return null
  if (!info.enabled) return { displayName: info.displayName, enabled: false, manifest }
  const adapter = adapterFor(provider)
  return {
    displayName: info.displayName,
    enabled: true,
    manifest,
    ...(adapter.validateModel ? { validateModel: (m) => adapter.validateModel!(m) } : {})
  }
}

/** T545 D6: whether `w`'s client loads Harnu's bundled skills (a Claude Code plugin). */
async function takesHarnuSkills(w: Worker): Promise<boolean> {
  const client = await clientForWorker(workerProvider(w)).catch(() => null)
  return client?.manifest.extensions.includes('bundled-skills') ?? false
}

/** Throw {@link WorkerClientRefusedError} when `w`'s client refuses it. */
async function assertClientTakes(w: Worker, change: WorkerChange): Promise<void> {
  const client = await clientForWorker(workerProvider(w))
  const refusal = workerClientRefusal(w, client, change)
  if (refusal) throw new WorkerClientRefusedError(refusal.code, refusal.message)
}

/**
 * Thrown by {@link updateWorkerForAgent} / {@link deleteWorkerForAgent} when
 * `id` names no worker. A typed error, not a silent no-op, so the MCP handler
 * can say precisely why nothing changed — same convention as
 * {@link SchedulerNotReadyError}.
 */
export class WorkerNotFoundError extends Error {
  readonly code = 'WORKER_NOT_FOUND'

  constructor(id: string) {
    super(`WORKER_NOT_FOUND: no worker with id "${id}"`)
    this.name = 'WorkerNotFoundError'
  }
}

/**
 * Recognise the refusal ACROSS module instances — same reasoning as
 * {@link isSchedulerNotReady}: `instanceof` silently answers false across a
 * duplicated module instance, turning a handled refusal back into an
 * unhandled throw.
 */
export function isWorkerNotFound(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 'WORKER_NOT_FOUND'
}

/**
 * T316: synchronous in-memory lookup — the folder a worker belongs to, or
 * `undefined` if `id` names no worker (or the store has not loaded yet).
 * `update_worker`/`delete_worker` address a worker by `id` alone and carry no
 * `folder` field of their own, so the MCP gate (`server.ts`) resolves its
 * anchor from here — the same shape `resolveSessionGateFolder` resolves a
 * `message_session`/`orchestrator_arm` target's folder from a `sessionId`,
 * applied to a worker instead of a session. An unresolved id fails CLOSED
 * (the gate denies FOLDER_NOT_ALLOWED) rather than defaulting to some folder.
 */
export function folderForWorkerId(id: string): string | undefined {
  return workersCache.find((w) => w.id === id)?.folder
}

/** The subset of `Worker` fields `update_worker` may change. */
export type UpdateWorkerPatch = Partial<
  Pick<
    Worker,
    | 'name'
    | 'prompt'
    | 'everyMinutes'
    | 'mode'
    | 'model'
    | 'effort'
    | 'timeoutSeconds'
    | 'enabled'
    | 'runOnBoot'
    | 'carryLastResult'
    | 'notifyOn'
    | 'extraReadCommands'
    | 'systemPrompt'
    | 'allowNetwork'
    | 'provider'
  >
>

/** Input for {@link updateWorkerForAgent} — the `update_worker` MCP verb's shape. */
export interface UpdateWorkerAgentInput {
  id: string
  set: UpdateWorkerPatch
}

/** Result of {@link updateWorkerForAgent}. */
export interface UpdateWorkerAgentResult {
  worker: Worker
  /** T305/AC-6 parity with create_worker — only recomputed when `set.prompt` changed. */
  missingSkills: string[]
  /** BUG-169: see {@link CreateWorkerAgentResult.rejectedSkills}. */
  rejectedSkills: string[]
  /**
   * T316 decision 4: an edit never reaches a tick already running — it takes
   * effect starting the NEXT tick. `true` means a tick was live (with the
   * PRE-edit worker) at the moment this call landed.
   */
  tickInFlight: boolean
}

/**
 * Edit an EXISTING worker on behalf of an agent (T316 AC-1/AC-2) — the fix
 * half `create_worker` never had. Routes through {@link updateWorker}, the
 * SAME in-memory-cache mutation `completeTick`/`startTick` already share
 * (T316 decision 3): there is never a second, competing way to change
 * `workersCache`, so a write here can never be clobbered by the next UI save
 * (there is no watcher that reloads `schedulers.json` from disk). Unlike
 * {@link createWorkerForAgent} this NEVER creates a worker — `id` must already
 * exist, or it rejects with {@link WorkerNotFoundError}.
 */
export async function updateWorkerForAgent(
  input: UpdateWorkerAgentInput
): Promise<UpdateWorkerAgentResult> {
  await ready
  assertStoreLoaded()
  const target = workersCache.find((w) => w.id === input.id)
  if (!target) throw new WorkerNotFoundError(input.id)

  const tickInFlight = liveTicks.has(input.id)
  // T483: `pinnedAt` is the operator's curation and `UpdateWorkerPatch` excludes it by type; strip
  // it at runtime too so no caller (a future one, a cast) can set or clear a pin through this path.
  const { pinnedAt: _ignoredPin, ...safeSet } = input.set as UpdateWorkerPatch & {
    pinnedAt?: unknown
  }
  void _ignoredPin
  // T545 D6: judged on the worker the edit would leave, before anything is written.
  const next: Worker = { ...target, ...safeSet }
  if (next.provider === workerProvider({})) delete next.provider
  await assertClientTakes(next, {
    isCreate: false,
    modelSet: safeSet.model !== undefined,
    providerSet: safeSet.provider !== undefined && safeSet.provider !== workerProvider(target),
    modeSet: safeSet.mode !== undefined && safeSet.mode !== target.mode,
    systemPromptSet: safeSet.systemPrompt !== undefined
  })
  if (safeSet.provider !== undefined && safeSet.provider === workerProvider({})) {
    // Back on the default client: no field, as for every other default-client worker.
    safeSet.provider = undefined
  }
  const updated = updateWorker(input.id, safeSet)
  if (!updated) throw new WorkerNotFoundError(input.id)
  await persistWorkers()
  emitChanged()

  let missingSkills: string[] = []
  let rejectedSkills: string[] = []
  if (input.set.prompt !== undefined || input.set.provider !== undefined) {
    const mentions = parseSkillMentions(updated.prompt)
    if (mentions.length > 0 && !(await takesHarnuSkills(updated))) {
      missingSkills = mentions
    } else if (mentions.length > 0) {
      const out = await stageSkillsForTick(
        updated.folder,
        mentions,
        stageModeOf(updated.mode)
      ).catch(() => null)
      const resolved = new Set(out?.staged?.mentioned ?? [])
      rejectedSkills = (out?.rejected ?? []).map((r) => r.mention)
      missingSkills = mentions.filter((m) => !resolved.has(m) && !rejectedSkills.includes(m))
    }
  }
  return { worker: updated, missingSkills, rejectedSkills, tickInFlight }
}

/**
 * T483: pin or unpin a worker — the operator's curation, reachable only through the
 * `scheduler:setPinned` IPC (no MCP verb carries it). Goes through the same cache mutation and
 * persistence as every other write, so a stale debounced `scheduler:save` can never resurrect an
 * old pin state: `scheduler:save` ignores `pinnedAt` and this is the only door that moves it.
 */
export async function setWorkerPinned(id: string, pinned: boolean): Promise<Worker[]> {
  await ready
  assertStoreLoaded()
  const idx = workersCache.findIndex((w) => w.id === id)
  if (idx < 0) throw new WorkerNotFoundError(id)
  workersCache = workersCache.map((w) =>
    w.id === id ? (pinned ? pinWorker(w, Date.now()) : unpinWorker(w)) : w
  )
  await persistWorkers()
  emitChanged()
  return workersCache
}

/**
 * Delete a worker on behalf of an agent (T316 AC-4) — the same effect as the
 * `scheduler:delete` IPC handler below (kills a live tick, drops the worker
 * AND its run history), just callable without a renderer round trip.
 */
export async function deleteWorkerForAgent(id: string): Promise<{ wasRunning: boolean }> {
  await ready
  assertStoreLoaded()
  const target = workersCache.find((w) => w.id === id)
  if (!target) throw new WorkerNotFoundError(id)

  const live = liveTicks.get(id)
  const wasRunning = live !== undefined
  if (live) {
    live.outcome = 'stopped'
    live.child.kill('SIGTERM')
  }
  workersCache = workersCache.filter((w) => w.id !== id)
  await persistWorkers()
  await deleteWorkerRuns(id)
  emitChanged()
  return { wasRunning }
}

// ---------------------------------------------------------------------------
// Missions v4 S-38: the steward is gone; what is left is the way out
// ---------------------------------------------------------------------------

/**
 * Missions v4 S-27 / S-38: nothing creates, wakes or ticks a steward any more. A Scheduler worker
 * with `category: 'steward'` can still be in an older install's `schedulers.json`; it is kept in
 * memory only so boot can name its mission, delete it and remove the hooks it left behind.
 */

export type WakeOutcome = { woke: true } | { woke: false; reason: string; deferred?: true }

/**
 * Kept only because `missions/observer.ts` (S-40 deletes that file) still calls it: there is no
 * steward to wake, so the answer is always "no". Nothing starts a process.
 */
export async function wakeStewardForMission(
  _missionId: string,
  _reason: WakeReason
): Promise<WakeOutcome> {
  return { woke: false, reason: 'stewards are retired' }
}

/**
 * Missions v4 S-25: writes the `--mcp-config` of an observe tick (the observer credential for its
 * folder). Set by the control server when it registers (this module cannot import it: it imports us).
 */
let observerConfigWriter: ((scope: Scope) => Promise<string | undefined>) | null = null

/** Wire the observer-credential writer (called once by `mcp/server.ts`). */
export function setObserverMcpConfigWriter(
  fn: ((scope: Scope) => Promise<string | undefined>) | null
): void {
  observerConfigWriter = fn
}

/**
 * The `--mcp-config` a tick presents. An observe worker has the OBSERVER credential for its folder
 * (the observe allowlist's read verbs, bound to that folder), and when the control server cannot
 * write one (or is not up yet) it gets NO config, never the main one; an `act` worker keeps the
 * main config. `undefined` is "no Harnu verbs for this tick".
 */
export async function tickMcpConfigFor(worker: Worker): Promise<string | undefined> {
  if (worker.category === 'steward') return undefined
  if (worker.mode === 'observe') {
    // No writer yet (the Scheduler registers before the control server, and a `runOnBoot` worker starts
    // at once) is the same as no credential: the tick runs WITHOUT Harnu verbs, never on the main config.
    return observerConfigWriter
      ? observerConfigWriter({ role: 'observer', folder: worker.folder })
      : undefined
  }
  return mcpConfigPathIfPresent()
}

/** The MCP config file a steward tick used to write; retiring a steward deletes a leftover one. */
function legacyStewardConfigPath(workerId: string): string {
  return join(app.getPath('userData'), 'steward-mcp', `${workerId}.json`)
}

/** Delete every steward of `missionId` (and its runs, its tick, its leftover MCP config). Returns how many went. */
export async function retireStewardForMission(missionId: string): Promise<number> {
  await ready
  assertStoreLoaded()
  const doomed = workersCache.filter((w) => w.category === 'steward' && w.missionId === missionId)
  for (const w of doomed) {
    const live = liveTicks.get(w.id)
    if (live) {
      live.outcome = 'stopped'
      live.child.kill('SIGTERM')
    }
    await fs.unlink(legacyStewardConfigPath(w.id)).catch(() => {})
    await deleteWorkerRuns(w.id)
  }
  if (doomed.length > 0) {
    workersCache = workersCache.filter((w) => !doomed.includes(w))
    await persistWorkers()
    emitChanged()
  }
  return doomed.length
}

/** Every steward an older Harnu left in the store (boot retirement and the hook refcount). */
export function listStewards(): Array<{ workerId: string; missionId: string; folder: string }> {
  return workersCache.flatMap((w) =>
    w.category === 'steward' && w.missionId
      ? [{ workerId: w.id, missionId: w.missionId, folder: w.folder }]
      : []
  )
}

// ── the hooks a steward left in a folder ─────────────────────────────────────

type HookHandler = Record<string, unknown>
type SettingsDoc = Record<string, unknown>

/**
 * `curl -s -X POST --data-binary @- http://127.0.0.1:<port>/steward/<token>/<route>` followed by
 * anything up to whitespace. Our handlers are recognised by this URL shape, not by a sentinel key
 * (Claude Code strips unknown keys when it rewrites the file); a user hook that only mentions the
 * path is not ours.
 */
const LEGACY_STEWARD_HOOK =
  /^curl -s -X POST --data-binary @- http:\/\/127\.0\.0\.1:\d+\/steward\/[^/\s]+\/(brief|precompact|wake)( |$)/

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isLegacyStewardHook(handler: unknown): boolean {
  if (!isObject(handler)) return false
  const h: HookHandler = handler
  return (
    h.type === 'command' && typeof h.command === 'string' && LEGACY_STEWARD_HOOK.test(h.command)
  )
}

/**
 * Strip our handlers from one event's entries. An entry that held ours and has nothing else left is
 * dropped; every other entry — including a user's empty one — is kept as it was.
 */
function stripLegacyStewardHooks(entries: unknown[]): { kept: unknown[]; removed: boolean } {
  let removed = false
  const kept: unknown[] = []
  for (const e of entries) {
    if (!isObject(e) || !Array.isArray(e.hooks)) {
      kept.push(e)
      continue
    }
    const left = e.hooks.filter((h) => !isLegacyStewardHook(h))
    if (left.length === e.hooks.length) {
      kept.push(e)
      continue
    }
    removed = true
    if (left.length > 0) kept.push({ ...e, hooks: left })
  }
  return { kept, removed }
}

/** `existing` without the steward hooks, and nothing else changed. Returns a new object. */
export function removeStewardHooks(existing: unknown): SettingsDoc {
  const base: SettingsDoc = isObject(existing) ? structuredClone(existing) : {}
  if (!isObject(base.hooks)) return base
  const hooks: Record<string, unknown> = { ...base.hooks }
  let touched = false
  for (const [event, value] of Object.entries(hooks)) {
    if (!Array.isArray(value)) continue
    const { kept, removed } = stripLegacyStewardHooks(value)
    if (!removed) continue
    touched = true
    if (kept.length === 0) delete hooks[event]
    else hooks[event] = kept
  }
  if (!touched) return base
  if (Object.keys(hooks).length === 0) delete base.hooks
  else base.hooks = hooks
  return base
}

export type HooksOutcome = 'removed' | 'unchanged' | 'skipped'

type SettingsRead =
  { kind: 'missing' } | { kind: 'ok'; value: unknown; mode: number } | { kind: 'unreadable' }

async function readSettingsLocal(file: string): Promise<SettingsRead> {
  let raw: string
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT'
      ? { kind: 'missing' }
      : { kind: 'unreadable' }
  }
  try {
    const value: unknown = JSON.parse(raw)
    if (!isObject(value)) return { kind: 'unreadable' }
    const mode = (await fs.stat(file).catch(() => null))?.mode ?? 0o644
    return { kind: 'ok', value, mode: mode & 0o777 }
  } catch {
    return { kind: 'unreadable' }
  }
}

/** Remove the steward hooks from `folder`'s `.claude/settings.local.json`, and nothing else. */
async function removeStewardHooksFrom(folder: string): Promise<HooksOutcome> {
  const file = join(folder, '.claude', 'settings.local.json')
  const read = await readSettingsLocal(file)
  if (read.kind === 'unreadable') return 'skipped'
  if (read.kind === 'missing') return 'unchanged'
  const next = removeStewardHooks(read.value)
  if (JSON.stringify(next) === JSON.stringify(read.value)) return 'unchanged'
  await fs.mkdir(dirname(file), { recursive: true })
  await atomicWriteFile(file, JSON.stringify(next, null, 2) + '\n', read.mode)
  return 'removed'
}

// ── boot retirement (AC-69) ──────────────────────────────────────────────────

export interface RetiredSteward {
  missionId: string
  folder: string
}

/**
 * Delete every steward's Scheduler worker, then take our hooks out of each owner folder that no
 * steward needs any more. Never throws; a steward that could not be retired is left for the next boot
 * and is not in the returned list.
 */
async function retireAllStewards(): Promise<RetiredSteward[]> {
  const found = listStewards()
  const retired: RetiredSteward[] = []
  for (const s of found) {
    try {
      await retireStewardForMission(s.missionId)
      retired.push({ missionId: s.missionId, folder: s.folder })
    } catch (err) {
      console.warn('[steward] could not retire the steward of', s.missionId, err)
    }
  }
  const remaining = listStewards()
  for (const folder of new Set(found.map((s) => resolve(s.folder)))) {
    if (remaining.some((s) => resolve(s.folder) === folder)) continue
    try {
      await removeStewardHooksFrom(folder)
    } catch (err) {
      console.warn('[steward] could not remove the steward hooks from', folder, err)
    }
  }
  return retired
}

const NOTICE_RETRY_MS = 2_000
const NOTICE_MAX_TRIES = 30

export interface RetireNoticeDeps {
  /** The command bridge's dispatch: `notify.push` posts the Activity notice. */
  dispatch: (command: string, payload: unknown) => Promise<unknown>
  wait?: (ms: number) => Promise<void>
}

/** The one Activity notice: what vanished, and why nothing is lost. */
function retirementNotice(retired: RetiredSteward[]): {
  folderPath: string
  title: string
  description: string
  kind: 'info'
} {
  const list = retired.map((r) => `${r.missionId} (${basename(r.folder)})`).join(', ')
  return {
    folderPath: retired[0].folder,
    title: 'Mission stewards retired',
    description:
      `Missions no longer have a steward. Harnu removed its Scheduler worker and its hooks for ` +
      `${retired.length === 1 ? '1 mission' : `${retired.length} missions`}: ${list}. ` +
      `The session that leads each mission carries on; no mission file was changed.`,
    kind: 'info'
  }
}

/**
 * Boot: once the Scheduler has loaded (it boots on its own clock, so reading its list earlier would
 * find nothing), retire every steward and raise ONE Activity notice naming the missions affected.
 * The bridge refuses to dispatch until the renderer has announced itself, so the notice is retried for
 * a minute before it is dropped. It never reads or writes a mission file: the missions are named from
 * the workers themselves.
 */
export async function retireStewardsOnBoot(
  deps: RetireNoticeDeps
): Promise<{ retired: RetiredSteward[] }> {
  await whenSchedulerLoaded()
  const retired = await retireAllStewards()
  if (retired.length === 0) return { retired }
  const wait = deps.wait ?? ((ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms)))
  const notice = retirementNotice(retired)
  for (let attempt = 0; attempt < NOTICE_MAX_TRIES; attempt++) {
    try {
      await deps.dispatch('notify.push', notice)
      return { retired }
    } catch {
      await wait(NOTICE_RETRY_MS)
    }
  }
  console.warn('[steward] the retirement notice was not delivered:', notice.description)
  return { retired }
}

/**
 * Register the scheduler's IPC surface and start its ticker. Call once at
 * boot, alongside the other `register*` calls in `index.ts`.
 */
export function registerScheduler(
  getWindow: () => BrowserWindow | null,
  bridge: CommandBridge
): void {
  getWindowRef = getWindow
  bridgeRef = bridge

  // Every handler below awaits this FIRST. Without it, a `scheduler:save`
  // that lands while `loadWorkers()` is still in flight races the boot-time
  // load: the load's own `workersCache = await loadWorkers()` can resolve
  // AFTER the save's synchronous mutation, silently discarding the just-saved
  // worker when it overwrites the module-level variable.
  //
  // BUG-121: this line is also what flips `storeLoaded`, so calling it is what
  // makes the write paths usable AT ALL. That used to be an invisible ordering
  // dependency on `index.ts` calling `registerScheduler` before
  // `registerMcpServer` — reorder them and `create_worker` would erase
  // `schedulers.json` in silence. It now refuses instead, loudly, and the
  // ordering itself is pinned by tests/scheduler-store-load-guard.test.ts.
  ready = initScheduler()

  ipcMain.handle('scheduler:list', async (): Promise<Worker[]> => {
    await ready
    return workersCache
  })

  ipcMain.handle('scheduler:save', async (_e, draft: Partial<Worker>): Promise<Worker[]> => {
    await ready
    const id = draft.id && draft.id.length > 0 ? draft.id : randomUUID()
    // The form can never mint a steward (no `steward` mode, category or mission binding in a draft).
    if (draft.mode === 'steward') draft = { ...draft, mode: 'observe' }
    if ('category' in draft || 'missionId' in draft) {
      const { category: _c, missionId: _m, ...plain } = draft
      void _c
      void _m
      draft = plain
    }
    const existingIdx = workersCache.findIndex((w) => w.id === id)
    const base: Worker = existingIdx >= 0 ? workersCache[existingIdx] : newWorker(id)
    // T483: a draft never moves the pin — `scheduler:setPinned` is the only door. The renderer's
    // debounced draft is built from a snapshot, so honoring its `pinnedAt` could undo a pin made
    // after the snapshot was taken.
    // T545 D6: nor the client: the form has no client choice (plan D-10), and a draft that carried
    // `provider: undefined` would move the worker back to the default client.
    const {
      pinnedAt: _draftPin,
      paused: _draftPause,
      provider: _draftProvider,
      ...draftWithoutPin
    } = draft
    void _draftPin
    void _draftProvider
    // Automations P1: nor the pause — only the engine and `scheduler:tryAgain` move it, for the
    // same snapshot reason.
    void _draftPause
    const merged: Worker = { ...base, ...draftWithoutPin, id }
    await assertClientTakes(merged, {
      isCreate: existingIdx < 0,
      modelSet: merged.model !== base.model,
      modeSet: merged.mode !== base.mode,
      systemPromptSet: (merged.systemPrompt ?? '') !== (base.systemPrompt ?? '')
    })
    if (existingIdx >= 0) workersCache[existingIdx] = merged
    else workersCache = [...workersCache, merged]
    await persistWorkers()
    emitChanged()
    return workersCache
  })

  ipcMain.handle(
    'scheduler:setPinned',
    async (_e, id: string, pinned: boolean): Promise<Worker[]> =>
      setWorkerPinned(id, pinned === true)
  )

  ipcMain.handle('scheduler:delete', async (_e, id: string): Promise<Worker[]> => {
    await ready
    const live = liveTicks.get(id)
    if (live) {
      live.outcome = 'stopped'
      live.child.kill('SIGTERM')
    }
    workersCache = workersCache.filter((w) => w.id !== id)
    await persistWorkers()
    await deleteWorkerRuns(id)
    emitChanged()
    return workersCache
  })

  ipcMain.handle('scheduler:runNow', async (_e, id: string): Promise<void> => {
    await ready
    if (liveTicks.has(id)) return
    const worker = workersCache.find((w) => w.id === id)
    if (worker) void startTick(worker)
  })

  ipcMain.handle('scheduler:tryAgain', async (_e, id: string): Promise<Worker[]> => tryAgain(id))

  ipcMain.handle('scheduler:stop', async (_e, id: string): Promise<void> => {
    await ready
    const live = liveTicks.get(id)
    if (!live) return
    live.outcome = 'stopped'
    live.child.kill('SIGTERM')
  })

  ipcMain.handle('scheduler:runs', async (_e, id: string): Promise<Run[]> => {
    await ready
    return loadRuns(id)
  })

  tickerHandle = setInterval(() => {
    void tick()
  }, TICK_INTERVAL_MS)
  signInHandle = setInterval(() => {
    void checkSignInPauses()
  }, SIGN_IN_CHECK_MS)
}

// ---------------------------------------------------------------------------
// Automations P1: lifting a pause — Try again, and the free sign-in check
// ---------------------------------------------------------------------------

let signInHandle: ReturnType<typeof setInterval> | null = null

/**
 * The operator's **Try again**: lift the pause, reset the streak and run the worker now. The
 * same door for every pause reason. `enabled` is untouched: a worker the operator turned off
 * stays off, and one the old rule turned off before this existed stays off too.
 */
export async function tryAgain(id: string): Promise<Worker[]> {
  await ready
  assertStoreLoaded()
  const target = workersCache.find((w) => w.id === id)
  if (!target) throw new WorkerNotFoundError(id)
  updateWorker(id, { failureStreak: 0 })
  stripPause(id)
  await persistWorkers()
  emitChanged()
  const worker = workersCache.find((w) => w.id === id)
  if (worker && worker.enabled && !liveTicks.has(id)) void startTick(worker)
  return workersCache
}

/**
 * Whether `service` is signed in, without a model call or a GitHub request: `gh auth token`
 * reads the stored token, `claude auth status` reads the stored login. Any failure reads as
 * "still signed out", so a broken check never resumes a worker that cannot run.
 */
export async function isSignedIn(service: SignInService): Promise<boolean> {
  try {
    if (service === 'gh') {
      await runGhAuthCheck()
      return true
    }
    const env = await spawnEnvOnce()
    const claudePath = await resolveClaudePath()
    if (!claudePath) return false
    const out = await runFile(claudePath, ['auth', 'status'], { timeout: 15_000, env })
    return parseClaudeAuthStatus(out.stdout)
  } catch {
    return false
  }
}

/** `claude auth status` prints JSON with `loggedIn`; anything else is not signed in. */
export function parseClaudeAuthStatus(stdout: string): boolean {
  try {
    return (JSON.parse(stdout) as { loggedIn?: unknown }).loggedIn === true
  } catch {
    return false
  }
}

/** Test seam for the free check. */
let signInCheck: (service: SignInService) => Promise<boolean> = isSignedIn
export function setSignInCheck(fn: ((service: SignInService) => Promise<boolean>) | null): void {
  signInCheck = fn ?? isSignedIn
}

/**
 * Every {@link SIGN_IN_CHECK_MS}: for each worker paused on a sign-in, run the free check once per
 * service and lift the pause of every worker whose service is back. A lifted worker is due on the
 * next beat, not after a whole cadence.
 */
export async function checkSignInPauses(): Promise<string[]> {
  if (!storeLoaded) return []
  const waiting = workersCache.filter((w) => w.paused?.why === 'sign-in')
  if (waiting.length === 0) return []
  const services = [...new Set(waiting.map((w) => w.paused?.service ?? 'claude'))]
  const back = new Set<SignInService>()
  for (const service of services) if (await signInCheck(service)) back.add(service)
  if (back.size === 0) return []
  const resumed: string[] = []
  for (const w of waiting) {
    if (!back.has(w.paused?.service ?? 'claude')) continue
    // Re-read: the pause may have been lifted while the check ran.
    if (workersCache.find((x) => x.id === w.id)?.paused?.why !== 'sign-in') continue
    stripPause(w.id)
    delete lastRunAt[w.id]
    resumed.push(w.id)
  }
  if (resumed.length > 0) {
    await persistWorkers()
    emitChanged()
  }
  return resumed
}

/** Test/quit hook — never called by production code paths otherwise. */
export function stopSchedulerTicker(): void {
  noticeEpoch++
  if (tickerHandle) clearInterval(tickerHandle)
  tickerHandle = null
  if (signInHandle) clearInterval(signInHandle)
  signInHandle = null
}
