/**
 * T294 (T291 U4) — the scheduler runner.
 *
 * One module-level `setInterval` (30s) drives every automation — N per-worker
 * timers would be N states to drift and clean up on every enable/disable/
 * delete. The same look at the clock happens at boot and when the computer
 * wakes. Each due project becomes a headless `claude -p` tick: stdin is
 * `/dev/null` (`-p` otherwise waits ~3s for stdin and warns), cwd is the
 * project's folder, and the tick is killed at `timeoutSeconds` or by an
 * explicit `stop()`.
 *
 * Pure/thin-shell split per ADR-0001: what is due lives in
 * `automations/engine-core.ts`, the argv in `scheduler-core.ts` (the failure
 * classes in `scheduler-failure-core.ts`), and they are
 * unit-tested there; `runFromResult` below — reading what the spawned
 * process actually said — is pure too and unit-tested in this file's test.
 * Everything else here (spawn, timers, fs, IPC, notify) is the env-bound
 * shell, excluded from coverage per the project's ADR-0001 convention.
 *
 * Notification policy (spec §5.3): the scheduler notifies ONLY about
 * itself — a project paused by its failures, its sign-in or a folder that
 * vanished. Never per-tick, unless the worker asks for it. A worker that wants to say
 * something calls `mcp__harnu__notify` itself, from inside the tick
 * (allowlisted for `observe`, unrestricted for `act`).
 */

import { powerMonitor, type BrowserWindow } from 'electron'
import { promises as fs } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { sameFolder } from './automations/jobs-folder'
import { noteTickSession } from './automations/tick-sessions'
import { workerTurns, type WorkerTurn } from './automations/worker-holds'
import {
  beginRun,
  endRun,
  isBusy as runIsBusy,
  isOwn as runIsOwn,
  OWN_RUN_TAIL_MS
} from './automations/run-ledger'
import { onAutomationEvent } from './automations/event-sources'
import type { AutomationEvent } from './automations/events-core'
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
  MAX_CONCURRENT_TICKS,
  newWorker,
  parseSkillMentions,
  partitionExtraReadCommands,
  pinWorker,
  runNotificationText,
  shouldNotifyRun,
  splitResultLine,
  tickArgv,
  unpinWorker,
  usefulOf,
  type Effort,
  type Run,
  type RunStatus,
  type TickContext,
  type WakeReason,
  type Worker,
  type WorkerMode
} from './scheduler-core'
import { appendRun, deleteWorkerRuns, loadRuns, readSchedulersFile } from './scheduler-store'
import { fromWorker, migrateSchedulers, stewardsOf, toWorker } from './automations/migrate'
import type { LeftSteward } from './automations/migrate'
import { skillsNotFound, withMissingSkills } from './automations/skills-core'
import { AutomationRuleError, automationRuleRefusal } from './automations/rules-core'
import { projectRefusal } from './automations/project-checks'
import { applyRoutineRules, keepBotChosen, keepChosen, type Choice } from './bots/bots-core'
import {
  botRefusal,
  checkFinal,
  dropStart,
  enterFolder,
  openForRoutine,
  prepareBotSession,
  sandboxNow,
  refusalText,
  sessionEnded,
  setBotStore,
  startFailed,
  stillHolds,
  whyNotStarted,
  type BotReady,
  type BotRefusal
} from './bots/bot-sessions'
import { setBotSource } from './gc/gc-bots'
import type { SandboxCheck } from './bots/sandbox-probe'
import {
  openDayCounts,
  summarizeDays,
  type DayCountsStore,
  type DaySummary
} from './automations/day-counts'
import {
  AutomationsReadOnlyError,
  openAutomationsStore,
  type AutomationsState,
  type AutomationsStore,
  type StoredAutomation
} from './automations/store'
import {
  applyPlan,
  nextRunAt,
  plan,
  projectKey,
  runKey,
  settleEdit,
  causeOf,
  owedTime,
  type Plan,
  type PlanReason,
  type ProjectRef,
  type RunTrigger
} from './automations/engine-core'
import type {
  Automation,
  Bot,
  BotProposal,
  RemovedBot,
  Condition,
  FolderState,
  OwnProbe,
  Run as ProjectRun,
  SkipReason,
  StartedBy,
  Trigger,
  UnmigratedEntry
} from './automations/types'
import { runFile, spawnChild, type SpawnedChild } from './spawn-runner'
import { spawnEnvOnce } from './appimage-env'
import { runGhAuthCheck } from './gh-runner'
import { noticeKeys } from './notice-keys'
import {
  holdsRuns,
  classifyFailure,
  nextFailureStep,
  schedulerNoticeKey,
  SIGN_IN_CHECK_MS,
  SIGN_IN_COMMAND,
  type FailureNotice,
  type SignInService
} from './scheduler-failure-core'
import type { Scope } from './mcp/scope'

/** How often the ticker looks for due workers. Not a per-worker timer. */
const TICK_INTERVAL_MS = 30_000

/** `runOnBoot` workers are staggered by this much, in list order (spec §4.6). */
const BOOT_STAGGER_MS = 5_000

/** Roll `permission_denials` up as "Tool ×N", newest tool order preserved. */
function rollupDenials(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const counts = new Map<string, number>()
  for (const d of raw) {
    const name = (d as { tool_name?: string })?.tool_name
    if (typeof name !== 'string') continue
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return [...counts].map(([tool, n]) => `${tool} ×${n}`)
}

/**
 * Interpret one finished tick. Pure: the spawn is env-bound but *reading what
 * the process said* is where the bugs live, so it is unit-tested separately.
 * A non-zero exit is an error even when the JSON parsed — a `claude` that
 * printed a result and then failed is not a healthy tick.
 *
 * Automations P4: a run started with the `result:` instruction (`asked`) has its last `result:`
 * line read off the RAW result, before {@link capResult} could cut it, and removed from what is
 * stored, so the notification and Carry the last result read what they read before.
 */
export function runFromResult(
  workerId: string,
  startedAt: number,
  endedAt: number,
  stdout: string,
  exitCode: number,
  opts: { asked?: boolean } = {}
): ProjectRun {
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
  let doc: Record<string, unknown> | undefined
  try {
    doc = JSON.parse(stdout.trim().split('\n').pop() ?? '') as Record<string, unknown>
  } catch {
    return {
      ...base,
      status: 'error',
      result: capResult(stdout.trim()),
      terminalReason: 'unparseable'
    }
  }
  const usage = (doc.usage ?? {}) as Record<string, number>
  const failed = doc.is_error === true || exitCode !== 0
  const status: RunStatus = failed ? 'error' : 'ok'
  const raw = typeof doc.result === 'string' ? doc.result : ''
  let result = raw
  let said: Pick<ProjectRun, 'asked' | 'useful' | 'summary'> = {}
  if (opts.asked) {
    const { text, summary } = splitResultLine(raw)
    const useful = usefulOf(status, text, summary)
    result = text
    said = { asked: true, useful, ...(useful && summary ? { summary } : {}) }
  }
  return {
    ...base,
    status,
    result: capResult(result),
    ...said,
    terminalReason: typeof doc.terminal_reason === 'string' ? doc.terminal_reason : '',
    numTurns: typeof doc.num_turns === 'number' ? doc.num_turns : 0,
    costUsd: typeof doc.total_cost_usd === 'number' ? doc.total_cost_usd : 0,
    tokens: {
      in: usage.input_tokens ?? 0,
      out: usage.output_tokens ?? 0,
      cacheRead: usage.cache_read_input_tokens ?? 0,
      cacheWrite: usage.cache_creation_input_tokens ?? 0
    },
    denials: rollupDenials(doc.permission_denials)
  }
}

/** A run record for a tick that never produced process output at all. */
function runForOutcome(
  workerId: string,
  startedAt: number,
  endedAt: number,
  status: Extract<RunStatus, 'timeout' | 'stopped' | 'error'>,
  result: string,
  asked = false
): ProjectRun {
  return {
    ...(asked ? { asked: true, useful: false } : {}),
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
  /** Its key in `liveTicks`: the project, plus the subject for an event run (`runKey`). */
  key: string
  /** Automations P5 S-4: the event that started it, written on its run line (R-6). */
  trigger?: RunTrigger
  startedBy?: StartedBy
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
  /** T90: the run's own session id, its key in the run ledger. */
  runSessionId?: string
}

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
  // T90: the run is over. Its automation's events held meanwhile are judged once the tail passes.
  if (live.runSessionId) {
    endRun(live.runSessionId)
    scheduleOwnRunRelease()
  }
}

/** T90: a look right after a run's tail, so the events held for it are judged then, not at a beat. */
let ownRunTimer: ReturnType<typeof setTimeout> | null = null
function scheduleOwnRunRelease(): void {
  if (ownRunTimer) clearTimeout(ownRunTimer)
  ownRunTimer = setTimeout(() => {
    ownRunTimer = null
    if (tickerHandle) void runEngine('event').catch(() => {})
  }, OWN_RUN_TAIL_MS + JOIN_SLACK_MS)
}

/** Automations P3: `automations.json`, the only store the Scheduler writes. */
let automationsStore: AutomationsStore | null = null
/** Automations P4: `automation-days.json`, the counts behind the main screen's bars. */
let dayCounts: DayCountsStore | null = null
/** The engine's view of it: one `Worker` per automation with an interval prompt (until S-4). */
let workersCache: Worker[] = []
/** The stewards this boot's migration set aside, until their leftovers are removed. */
let leftStewards: LeftSteward[] = []
/** Keyed by automation and project, plus the subject for an event run (`runKey`). */
const liveTicks = new Map<string, LiveTick>()
/** Runs between "start it" and their process, by the same key, with what started them: they hold a slot too. */
const starting = new Map<string, StartedBy | undefined>()
/** Work that outlives the call that started it: a run on its way to a process, or being recorded. */
const settling = new Set<Promise<unknown>>()

/** Count `work` as under way. A rejection still reaches whoever holds the returned promise. */
function track<T>(work: Promise<T>): Promise<T> {
  const tracked: Promise<T> = work.finally(() => settling.delete(tracked))
  settling.add(tracked)
  return tracked
}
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
 * A write is a WHOLE-FILE overwrite and not an append, so confusing the first
 * situation with the second is unrecoverable data loss: a write that lands
 * before the load stamps an empty (or one-element) list over every worker the
 * operator owns, with no error and nothing to restore from.
 *
 * So the distinction gets its own flag, set at exactly the instant the cache
 * reflects disk, and every path that WRITES the store refuses while it is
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
        'Writing now would overwrite automations.json with an incomplete set of ' +
        'workers and destroy the ones already on disk. Retry once the app has booted.'
    )
    this.name = 'SchedulerNotReadyError'
  }
}

/**
 * Guard the write paths share, called BEFORE any side effect (a killed tick, a deleted history).
 * Throws {@link SchedulerNotReadyError}, or {@link AutomationsReadOnlyError} for a file this Harnu
 * must not touch.
 */
function writableStore(): AutomationsStore {
  if (!storeLoaded || !automationsStore) throw new SchedulerNotReadyError()
  if (automationsStore.readOnly) throw new AutomationsReadOnlyError(automationsStore.readOnly)
  return automationsStore
}

const project = (s: AutomationsState): Worker[] => s.automations.flatMap((a) => toWorker(a) ?? [])

/** The one write path: decide on the committed automations, then refresh the projection. */
async function writeAutomations(
  decide: (s: AutomationsState) => AutomationsState,
  choice?: Choice
): Promise<void> {
  const store = writableStore()
  await store.transact((s) => ({ next: settleEdits(s, decide(s), choice), result: null }))
  workersCache = project(store.state())
}

/**
 * Every automation an edit touched, with its clocks settled (`settleEdit`) and, for a bot's routine,
 * its folders as the bot's rules say. Every save goes through here, whatever door it comes from: so none
 * but the operator's `choice` changes where a chosen folder is.
 */
function settleEdits(
  prev: AutomationsState,
  next: AutomationsState,
  choice?: Choice
): AutomationsState {
  if (next === prev) return next
  const before = new Map(prev.automations.map((a) => [a.id, a]))
  const bots = next.bots?.map((b) =>
    keepBotChosen(
      prev.bots?.find((p) => p.id === b.id),
      b,
      choice
    )
  )
  const now = Date.now()
  const settle = (a: StoredAutomation): StoredAutomation => {
    const was = before.get(a.id)
    if (was === a) return a
    const placed = applyRoutineRules(was ? a : { ...a, createdAt: now }, bots ?? [])
    return settleEdit(was, keepChosen(was, placed, bots ?? [], choice), now)
  }
  return { ...next, ...(bots ? { bots } : {}), automations: next.automations.map(settle) }
}

/** `s` with the automation `id` replaced by `change(it)`; untouched when it returns nothing. */
function replaceAutomation(
  s: AutomationsState,
  id: string,
  change: (a: StoredAutomation) => StoredAutomation | undefined
): AutomationsState {
  const i = s.automations.findIndex((a) => a.id === id)
  const next = i < 0 ? undefined : change(s.automations[i])
  if (!next) return s
  return { ...s, automations: s.automations.map((a, j) => (j === i ? next : a)) }
}

/**
 * Change one worker, on the committed state. `change` returning its argument writes nothing.
 * Answers the changed worker, or `undefined` when `id` names none. With `judge`, the automation the
 * change leaves is held to the automation rules first: one it breaks throws
 * {@link AutomationRuleError} and nothing is written.
 */
async function changeWorker(
  id: string,
  change: (w: Worker) => Worker,
  { judge = false }: { judge?: boolean } = {}
): Promise<Worker | undefined> {
  let out: Worker | undefined
  await writeAutomations((s) =>
    replaceAutomation(s, id, (a) => {
      const worker = toWorker(a)
      if (!worker) return undefined
      out = change(worker)
      if (out === worker) return undefined
      const next = fromWorker(out, a)
      const refusal = judge ? automationRuleRefusal(next) : undefined
      if (refusal) throw new AutomationRuleError(refusal)
      return next
    })
  )
  return out
}

const emptyFolderState = (): FolderState => ({ failureStreak: 0, seenKeys: [] })

/** Change what one automation remembers about one of its projects. */
async function writeProject(
  id: string,
  folder: string,
  change: (s: FolderState) => FolderState
): Promise<void> {
  await writeAutomations((s) =>
    replaceAutomation(s, id, (a) => {
      if (!a.folders.includes(folder)) return undefined
      const prev = a.perFolder[folder] ?? emptyFolderState()
      const next = change(prev)
      return next === prev ? undefined : { ...a, perFolder: { ...a.perFolder, [folder]: next } }
    })
  )
}

/**
 * One project of an automation, as a tick takes it. `ownerBot` is always said, so no start can forget to
 * tell that it is a bot's (Automations P8).
 */
type TickWorker = Worker & { ownerBot: string | undefined }
function tickWorker(a: StoredAutomation, folder: string): TickWorker | undefined {
  const worker = toWorker({
    ...a,
    folders: [folder],
    triggers: [{ kind: 'interval', everyMinutes: 0 }]
  })
  // `toWorker` gives the old screen `silent` for `found`; a run reads the automation's own value,
  // since Automations P4 makes `found` real.
  return worker && { ...worker, notifyOn: a.notifyOn, ownerBot: a.ownerBot }
}

const findAutomation = (id: string): StoredAutomation | undefined =>
  automationsStore?.state().automations.find((a) => a.id === id)

/** Whether this project has a run going or about to start. */
const isBusy = (id: string, folder: string): boolean =>
  liveTicks.has(projectKey(id, folder)) || starting.has(projectKey(id, folder))

const timeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone

const liveTicksOf = (id: string): LiveTick[] =>
  [...liveTicks.values()].filter((l) => l.worker.id === id)

const removeAutomation = (id: string): Promise<void> =>
  writeAutomations((s) =>
    s.automations.some((a) => a.id === id)
      ? { ...s, automations: s.automations.filter((a) => a.id !== id) }
      : s
  )

/**
 * What every delete door does: stop its live tick, drop the automation, its run history and its day
 * counts (P4 AC-6), then tell the window. The doors check the id and the store first.
 */
async function dropAutomation(id: string): Promise<void> {
  stopTick(id)
  await removeAutomation(id)
  await deleteWorkerRuns(id)
  dayCounts?.removeAutomation(id)
  emitChanged()
}

function withoutPause<T extends { paused?: unknown }>(x: T): T {
  if (!('paused' in x)) return x
  const { paused: _p, ...rest } = x
  void _p
  return rest as T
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

function stageModeOf(mode: WorkerMode): 'observe' | 'act' {
  return mode === 'act' ? 'act' : 'observe'
}

const changeListeners = new Set<() => void>()

/** Told on every change of the store or of what is running (the `automations:changed` push). */
export function onAutomationsChange(listener: () => void): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

const botRunListeners = new Set<(botId: string) => void>()

/** Automations P8: told when a run of a bot's routine has ended. */
export function onBotRunEnd(listener: (botId: string) => void): () => void {
  botRunListeners.add(listener)
  return () => botRunListeners.delete(listener)
}

function emitChanged(): void {
  for (const listener of changeListeners) listener()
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
      title: `Automations: ${worker.name}`,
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
        text: `Paused: ${service ?? 'claude'} is signed out. Run \`${command}\` in a terminal; the automation resumes by itself within 5 minutes.`,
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

/** A run has ended: what was waiting for its slot starts now, not on the next beat. */
function serveQueue(): void {
  const waiting = automationsStore
    ?.state()
    .automations.some((a) =>
      a.folders.some((f) => a.perFolder[f]?.pending || a.perFolder[f]?.queue)
    )
  if (waiting) void runEngine('tick-end').catch(() => {})
}

/** The runs of `id` that belong to `folder`. A line from before projects belongs to the first one. */
function runsOfProject(runs: Run[], folder: string, firstFolder: string): ProjectRun[] {
  return (runs as ProjectRun[]).filter((r) => (r.folder ?? firstFolder) === folder)
}

const firstFolderOf = (id: string): string =>
  automationsStore?.state().automations.find((a) => a.id === id)?.folders[0] ?? ''

/** Append a run to its run file and count it in the day counts (Automations P4). */
async function recordRunLine(line: ProjectRun): Promise<void> {
  await appendRun(line)
  dayCounts?.record(line, firstFolderOf(line.workerId))
}

/**
 * Automations P4: one automation's 14 days, from memory. The main screen never reads a run file.
 */
export function automationDays(id: string): DaySummary {
  return dayCounts?.summary(id) ?? summarizeDays({ version: 1, automations: {} }, id, Date.now())
}

/** Choose folder: the named automations' counts for `from` move to `to`, summed. */
export function moveAutomationDays(from: string, to: string, ids: readonly string[]): void {
  dayCounts?.moveFolder(from, to, ids)
}

/** Remove it here: the project's counts go with it. */
export function dropAutomationDays(id: string, folder: string): void {
  dayCounts?.dropFolder(id, folder)
}

/** Read the day counts, or rebuild them from the run files the first time. */
async function openAutomationDays(store: AutomationsStore): Promise<DayCountsStore | null> {
  const rebuildFrom = (): Promise<Array<{ id: string; firstFolder: string; runs: ProjectRun[] }>> =>
    Promise.all(
      store.state().automations.map(async (a) => ({
        id: a.id,
        firstFolder: a.folders[0] ?? '',
        runs: (await loadRuns(a.id)) as ProjectRun[]
      }))
    )
  return openDayCounts(join(app.getPath('userData'), 'automation-days.json'), rebuildFrom).catch(
    (err) => {
      console.warn('[automations] could not open the day counts', err)
      return null
    }
  )
}

/** The project's most recent recorded run. A skip is none. */
async function lastRunFor(worker: Worker): Promise<ProjectRun | undefined> {
  const runs = runsOfProject(await loadRuns(worker.id), worker.folder, firstFolderOf(worker.id))
  return runs.filter((r) => r.status !== 'skipped').at(-1)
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
  run: ProjectRun,
  tick: { key: string } & StartOf,
  skillRejections: readonly string[] = [],
  rawOutput?: string
): Promise<void> {
  liveTicks.delete(tick.key)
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
  const line: ProjectRun = {
    ...run,
    folder: worker.folder,
    ...(tick.trigger ? { trigger: tick.trigger } : {}),
    ...(tick.startedBy ? { startedBy: tick.startedBy } : {})
  }
  await recordRunLine(line)

  // Automations P1: the failure class decides what this tick means (scheduler-failure-core.ts).
  // Each project keeps its own failures. Read the CURRENT state, not the snapshot the tick started
  // with: a Try again or a free sign-in check may have changed it while the tick ran.
  const automation = findAutomation(worker.id)
  const current = (automation && tickWorker(automation, worker.folder)) ?? worker
  const now = Date.now()
  const cls = classifyFailure({ ...run, output: rawOutput }, now)
  const stepFor = (
    s: Pick<FolderState, 'failureStreak' | 'paused'>
  ): ReturnType<typeof nextFailureStep> =>
    nextFailureStep({ streak: s.failureStreak, paused: s.paused }, cls, now)
  let step = stepFor(current)
  await writeProject(worker.id, worker.folder, (s) => {
    step = stepFor(s)
    const samePause = JSON.stringify(step.paused) === JSON.stringify(s.paused)
    if (step.streak === s.failureStreak && samePause) return s
    return {
      ...withoutPause(s),
      failureStreak: step.streak,
      ...(step.paused ? { paused: step.paused } : {})
    }
  })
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
  if (!quietRun && shouldNotifyRun(worker, run.status, run.useful)) {
    await notifySelf(worker, runNotificationText(run), run.status === 'ok' ? 'info' : 'warning')
  }
  emitChanged()
  if (automation?.ownerBot !== undefined) {
    for (const listener of botRunListeners) listener(automation.ownerBot)
  }
}

function finishLiveTick(key: string, exitCode: number | null): void {
  const live = liveTicks.get(key)
  if (!live || live.settled) return
  const id = live.worker.id
  live.settled = true
  clearTimeout(live.timeoutHandle)
  releaseTickSpawn(live)
  const endedAt = Date.now()

  // Every tick this module spawns was asked for the `result:` line (`spawnTick`).
  let run: ProjectRun
  if (live.outcome === 'timeout') {
    run = runForOutcome(id, live.startedAt, endedAt, 'timeout', live.stdout, true)
  } else if (live.outcome === 'stopped') {
    run = runForOutcome(id, live.startedAt, endedAt, 'stopped', live.stdout, true)
  } else {
    run = runFromResult(id, live.startedAt, endedAt, live.stdout, exitCode ?? 1, { asked: true })
  }
  // The tail is enough to classify, and bounds the regex work on a chatty tick.
  void track(
    completeTick(live.worker, run, live, live.skillRejections, live.stdout.slice(-20_000)).then(
      serveQueue
    )
  )
}

/**
 * Start one tick for `worker` (one project of an automation). Never called for a project already
 * running or starting — the callers check, so this function can stay a straight line.
 */
function startTick(worker: TickWorker, run: PlannedRun = {}): Promise<void> {
  return track(claimAndSpawn(worker, run))
}

async function claimAndSpawn(worker: TickWorker, run: PlannedRun): Promise<void> {
  // A store this Harnu may not write could not record the outcome, so nothing runs from it.
  if (automationsStore?.readOnly) return
  const key = runKey(worker.id, worker.folder, run.subject)
  starting.set(key, run.startedBy)
  try {
    // A retry is for what the run it tries again was for.
    const startedBy = run.startedBy ?? (await lastRunFor(worker))?.startedBy
    await spawnTick(worker, key, {
      ...(run.trigger ? { trigger: run.trigger } : {}),
      ...(startedBy ? { startedBy } : {})
    })
  } catch (e) {
    // A run that went wrong before it began: without a line in its history nobody would know.
    if (liveTicks.has(key)) throw e
    console.error('[automations] a run did not start', e)
    await failedStart(worker, key, run, startFailedText(e))
  } finally {
    starting.delete(key)
  }
}

const startFailedText = (e: unknown): string =>
  `This computer did not let Claude Code start (${whyNotStarted(e)}).`

/** Nothing started, and the history of `worker` says why. */
async function failedStart(
  worker: TickWorker,
  key: string,
  start: StartOf,
  why: string
): Promise<void> {
  const now = Date.now()
  const { trigger, startedBy } = start
  await completeTick(worker, runForOutcome(worker.id, now, now, 'error', why), {
    key,
    ...(trigger ? { trigger } : {}),
    ...(startedBy ? { startedBy } : {})
  })
}

/** What a run is for: an event run's trigger (R-6), and what started it. */
interface StartOf {
  trigger?: RunTrigger
  startedBy?: StartedBy
}

/** What the engine adds to a start: also an event run's subject, its slot. */
type PlannedRun = StartOf & { subject?: string }

/** The planned time `folder` still has to run, if there is one (`owedTime`). */
function owedNow(id: string, folder: string, now: number): FolderState['pending'] {
  const a = findAutomation(id)
  return a && owedTime(a, a.perFolder[folder] ?? emptyFolderState(), now, timeZone())
}

/**
 * Start a run the engine did not plan, pressed at `at`. It serves what waited and an interval counts
 * from it, but a planned time that is owed is not used up: after Run now it has a run of its own.
 * Try again (`again`) starts one run only, so there it is the run for that time.
 */
function startManual(worker: TickWorker, at: number, again = false): Promise<void> {
  return track(claimManual(worker, at, again))
}

async function claimManual(worker: TickWorker, at: number, again: boolean): Promise<void> {
  const owed = owedNow(worker.id, worker.folder, at)
  const startedBy: StartedBy = again && owed ? causeOf(owed) : { by: 'now', at }
  starting.set(projectKey(worker.id, worker.folder), startedBy)
  await writeProject(worker.id, worker.folder, (s) => {
    const next = { ...s, lastRunAt: Math.max(at, s.lastRunAt ?? 0) }
    delete next.pending
    return owed && !again ? { ...next, pending: owed } : next
  }).catch((err) => console.warn('[automations] could not record the run', err))
  await startTick(worker, { startedBy })
}

async function spawnTick(worker: TickWorker, key: string, start: StartOf): Promise<void> {
  const { trigger } = start
  if (worker.ownerBot !== undefined) await openForRoutine(worker.ownerBot, worker.folder, worker.id)
  // The vanished-folder rule: check BEFORE spawning, never spawn into a dead cwd. That project
  // waits for its folder; the others keep running.
  if (!(await folderExists(worker.folder))) {
    let paused = false
    await writeProject(worker.id, worker.folder, (s) => {
      if (holdsRuns(s.paused) && s.paused.why !== 'transient') return s
      paused = true
      return { ...s, paused: { why: 'folder-gone', since: Date.now() } }
    })
    if (paused) await notifyFolderGone(worker)
    emitChanged()
    return
  }

  const claudePath = await resolveClaudePath()
  const startedAt = Date.now()
  if (!claudePath) {
    await completeTick(
      worker,
      runForOutcome(
        worker.id,
        startedAt,
        Date.now(),
        'error',
        'Could not find the `claude` CLI on PATH.'
      ),
      { key, ...start }
    )
    return
  }

  // T305: the prompt's `/skill` mentions are staged alongside the folder's
  // enabled bundled skills. Derived from `worker.prompt` HERE, at spawn time —
  // never read off a stored field, which is what keeps the staged set and the
  // text the model reads from ever disagreeing.
  // BUG-169: an observe tick is staged in observe mode — bundled names resolve to the bundled
  // skill, and a skill that declares hooks is refused and reported on the run.
  const mentions = parseSkillMentions(worker.prompt)
  const isBot = worker.ownerBot !== undefined
  const staging = await stageSkillsForTick(
    worker.folder,
    mentions,
    stageModeOf(worker.mode),
    isBot
  ).catch(() => null)
  const { staged, rejected: skillRejected } = staging ?? { staged: null, rejected: [] }
  // stp-12 (PRD §10): the run starts anyway; the row says "Skill not found: /name". Not when
  // staging itself failed, which says nothing about the skills.
  if (staging) {
    const missing = skillsNotFound(
      mentions,
      staged?.mentioned ?? [],
      skillRejected.map((r) => r.mention)
    )
    const had = findAutomation(worker.id)?.perFolder[worker.folder]
    if (had && withMissingSkills(had, missing) !== had) {
      void writeProject(worker.id, worker.folder, (s) => withMissingSkills(s, missing))
        .then(emitChanged)
        .catch(() => {})
    }
  }
  const lastResult = worker.carryLastResult ? (await lastRunFor(worker))?.result : undefined

  // Automations P5 S-2 (R-7): the run's session id is chosen here and noted before the spawn, so
  // its own Stop can never trigger an automation, with or without the companion. The companion
  // still feeds the set when a `/clear` re-keys the binding. S-12: it is minted before the MCP
  // config too, since a Make changes run's credential names it.
  const sessionId = randomUUID()
  noteTickSession(sessionId)
  let mcpConfigPath = isBot ? undefined : await tickMcpConfigFor(worker, sessionId)

  // BUG-111: a tick runs with `--setting-sources ''`, so the globally-installed
  // Harnu hooks never load. Inject them the same way the PTY path does, from the
  // same provider — `null` when the bridge is down or injection is opted out,
  // in which case the tick simply spawns without them, as it always did.
  // T90 (A-1): with the run ledger's tool hooks, which only run sessions get.
  const hookSettingsJson = hookSettingsBlobJson({ runTools: true, bot: isBot })

  // Automations P8 S-3: a bot's run is checked first, and all it may do comes with its gate.
  let ready: BotReady | undefined
  if (worker.ownerBot !== undefined) {
    const made = await prepareBotSession({
      botId: worker.ownerBot,
      kind: 'routine',
      mode: worker.mode === 'act' ? 'make-changes' : 'read-only',
      folder: worker.folder,
      sessionId,
      webSwitch: worker.allowNetwork === true,
      hookSettingsJson,
      httpHooksJson: hookSettingsBlobJson({ runTools: true, bot: 'http' }),
      automationId: worker.id,
      routine: worker.name
    })
    if (!made.ok) return holdRoutine(worker, made, key, start)
    ready = made
    mcpConfigPath = made.mcpConfigPath
  }

  // T389: the companion mod rides a tick as the first `--plugin-dir`, with a token owned by this
  // run. Sensor-only (trust `tick`).
  const companionPlan = isBot
    ? null
    : await companionPlanProvider({ cwd: worker.folder, trust: 'tick' })

  const ctx: TickContext = {
    sessionId,
    ...(companionPlan ? { companionPluginDir: companionPlan.pluginDir } : {}),
    // A bot's gate names the real path.
    ...(staged ? { pluginDir: isBot ? await fs.realpath(staged.dir) : staged.dir } : {}),
    ...(ready ? { bot: { gate: ready.gate, context: ready.context ?? '' } } : {}),
    ...(mcpConfigPath ? { mcpConfigPath } : {}),
    ...(lastResult ? { lastResult } : {}),
    ...(hookSettingsJson ? { hookSettingsJson } : {}),
    // Automations P4: every automation run ends with a `result:` line (PRD §5.1).
    askResult: true,
    // Automations P5 S-4 (R-6): an event run reads its trigger first.
    ...(trigger ? { triggerLine: trigger.line } : {})
  }

  const argv = tickArgv(worker, ctx)
  if (ready) {
    const lost = await checkFinal(argv, ready, worker.folder)
    if (lost) return holdRoutine(worker, lost, key, start)
    heldBack.delete(worker.id)
    await liftNoSandbox(worker)
  }
  const companionOwner: SpawnOwner | undefined = companionPlan
    ? { kind: 'tick', workerId: worker.id, runId: randomUUID() }
    : undefined
  const env = tickEnv(
    process.env,
    companionPlan && companionOwner ? companionPlan.mintToken(companionOwner) : null
  )
  // S-12: a run's credential does not outlive the run (the server also clears them at every boot).
  const dropRunConfig = (): void => {
    if ((worker.mode === 'act' || isBot) && mcpConfigPath)
      void fs.rm(mcpConfigPath, { force: true }).catch(() => {})
    if (ready) void sessionEnded(ready)
  }
  const failure = (e: unknown): string =>
    ready ? refusalText(startFailed(ready, e)) : startFailedText(e)
  let child: SpawnedChild
  try {
    child = spawnChild(claudePath, argv, {
      cwd: ready ? await enterFolder(ready) : worker.folder,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(env ? { env } : {})
    })
  } catch (e) {
    const why = ready && startFailed(ready, e)
    if (ready && why?.key === 'linkedFolder') {
      await dropStart(ready)
      return holdRoutine(worker, why, key, start)
    }
    console.error('[automations] a run did not start', e)
    if (companionOwner) releaseCompanionSpawn(companionOwner, 'spawn-aborted')
    if (ready) await dropStart(ready)
    else dropRunConfig()
    return failedStart(worker, key, start, failure(e))
  }
  // T90: what this run writes is its own, so it never restarts its own automation. Begun only
  // once the spawn returned, so a spawn that throws leaves no open run; still the same
  // synchronous step, so no hook of the run can arrive before it.
  beginRun(sessionId, { automationId: worker.id, folder: worker.folder })

  const timeoutHandle = setTimeout(() => {
    const l = liveTicks.get(key)
    if (!l || l.settled) return
    l.outcome = 'timeout'
    l.child.kill('SIGTERM')
  }, worker.timeoutSeconds * 1000)

  const live: LiveTick = {
    worker,
    key,
    ...start,
    child,
    startedAt,
    stdout: '',
    outcome: null,
    settled: false,
    timeoutHandle,
    skillRejections: skillRejected.map(skillRejectionText),
    runSessionId: sessionId,
    ...(companionOwner ? { companionOwner } : {})
  }
  liveTicks.set(key, live)
  emitChanged()

  child.stdout?.on('data', (d: Buffer) => {
    live.stdout += d.toString()
  })
  child.stderr?.on('data', (d: Buffer) => {
    live.stdout += d.toString()
  })
  child.on('error', (err) => {
    dropRunConfig()
    const l = liveTicks.get(key)
    if (!l || l.settled) return
    l.settled = true
    clearTimeout(l.timeoutHandle)
    releaseTickSpawn(l)
    void track(
      completeTick(
        worker,
        runForOutcome(worker.id, startedAt, Date.now(), 'error', failure(err), true),
        l,
        l.skillRejections
      ).then(serveQueue)
    )
  })
  child.on('exit', (code) => {
    dropRunConfig()
    finishLiveTick(key, code)
  })
}

// ---- Automations P8 S-3: a bot's routine that does not start ----------------------------------

/** What the last check of the sandbox said, for the second line of its Needs you row. */
let lastSandbox: SandboxCheck | undefined
export const lastSandboxCheck = (): SandboxCheck | undefined => lastSandbox

/**
 * Routines whose last command line lacked the gate, whose bots folder had too many folders, or whose folder had a
 * link of a bot's on the way. Everything else that stops one is read when asked.
 */
const heldBack = new Map<string, BotRefusal>()

/**
 * Nothing started. A missing sandbox pauses the routine, and its row says what is wrong with its bot, for as
 * long as it is: those are no failures. The row knows of nothing else, so that is a failed run.
 */
async function holdRoutine(
  worker: TickWorker,
  why: BotRefusal,
  key: string,
  start: StartOf
): Promise<void> {
  console.warn('[bots] a routine did not start:', worker.id, why.key)
  if (why.sandbox) {
    lastSandbox = why.sandbox
    await pauseNoSandbox(worker.id, worker.folder)
  }
  const kept = ['gateLost', 'tooManyHomes', 'linkedFolder'].includes(why.key)
  if (kept) heldBack.set(worker.id, why)
  const shown = why.sandbox || kept || (await botRefusal(worker.ownerBot!)) !== null
  if (!shown) await failedStart(worker, key, start, refusalText(why))
  emitChanged()
}

/** Pause for want of a sandbox; one already paused keeps its reason and its time. */
const pauseNoSandbox = (id: string, folder: string): Promise<void> =>
  writeProject(id, folder, (s) =>
    s.paused && s.paused.why !== 'transient'
      ? s
      : { ...s, paused: { why: 'no-sandbox', since: Date.now() } }
  )

const liftNoSandbox = (at: Pick<Worker, 'id' | 'folder'>): Promise<void> =>
  writeProject(at.id, at.folder, (s) => (s.paused?.why === 'no-sandbox' ? withoutPause(s) : s))

/**
 * Check the sandbox for every routine that needs one, when Harnu starts and when the screen opens: without
 * it they are paused before they are due, and with it a pause for want of one ends.
 */
export async function checkBotSandbox(): Promise<void> {
  const { bots, automations, readOnly } = await readBots()
  if (readOnly) return
  const known = new Set(bots.map((b) => b.id))
  const mine = automations.filter(
    (a) => a.ownerBot !== undefined && known.has(a.ownerBot) && a.enabled && a.mode === 'act'
  )
  if (mine.length === 0) return
  const said = JSON.stringify(lastSandbox)
  lastSandbox = await sandboxNow()
  const pausedNow = (): string[] =>
    mine.flatMap(({ id }) =>
      Object.entries(findAutomation(id)?.perFolder ?? {}).flatMap(([f, s]) =>
        s.paused ? [`${id} ${f} ${s.paused.why}`] : []
      )
    )
  const before = pausedNow().join('\n')
  for (const a of mine) {
    for (const folder of a.folders) {
      if (lastSandbox.ok) await liftNoSandbox({ id: a.id, folder })
      else await pauseNoSandbox(a.id, folder)
    }
  }
  if (pausedNow().join('\n') !== before || JSON.stringify(lastSandbox) !== said) emitChanged()
}

/** Why each routine of a bot does not run, by automation id; one that may run is not in it. */
export async function routineRefusals(
  automations: readonly StoredAutomation[]
): Promise<Map<string, BotRefusal>> {
  const byBot = new Map<string, Promise<BotRefusal | null>>()
  const out = new Map<string, BotRefusal>()
  for (const { id, ownerBot } of automations) {
    if (ownerBot === undefined) continue
    let asked = byBot.get(ownerBot)
    if (!asked) byBot.set(ownerBot, (asked = botRefusal(ownerBot)))
    const held = heldBack.get(id)
    if (held && !(await stillHolds(ownerBot, held, id))) heldBack.delete(id)
    const no = (await asked) ?? heldBack.get(id)
    if (no) out.set(id, no)
  }
  return out
}

const folderExists = (folder: string): Promise<boolean> =>
  fs
    .access(folder)
    .then(() => true)
    .catch(() => false)

/** The same, and also true for one that cannot be looked at. */
const folderMayExist = (folder: string): Promise<boolean> =>
  fs.access(folder).then(
    () => true,
    (e: NodeJS.ErrnoException) => e.code === 'EACCES' || e.code === 'EPERM'
  )

const notifyFolderGone = (worker: Worker): Promise<void> =>
  notifySelf(
    worker,
    `Paused in this project: the folder no longer exists: ${worker.folder}. It resumes by itself when the folder is back.`,
    'warning',
    schedulerNoticeKey(worker.id, 'paused-folder-gone')
  )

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

// ---------------------------------------------------------------------------
// Automations P3 S-4: the engine. `engine-core.plan` decides; this only writes and spawns.
// ---------------------------------------------------------------------------

/** One look at the clock at a time, so no instant is planned twice. */
let engineQueue: Promise<unknown> = Promise.resolve()

/**
 * Look at the clock now: the 30s beat, the computer waking, or the app starting. Resolves once what
 * it started has its process; the next look only waits for this one's decision.
 */
export async function runEngine(reason: PlanReason): Promise<void> {
  const { launched } = await decide(reason)
  await launched
}

/** Queue one look. Resolves once it is decided and written, with what it is still starting. */
function decide(
  reason: PlanReason,
  events?: readonly AutomationEvent[]
): Promise<{ launched: Promise<unknown> }> {
  const job = (): Promise<{ launched: Promise<unknown> }> => engineStep(reason, events)
  const step = engineQueue.then(job, job)
  engineQueue = step.catch((err) => console.warn('[automations] the engine failed', err))
  return step
}

/** Nothing is looked at before the boot look, so a run on boot is never also a due run. */
let booted = false
let resolveBooted: () => void = () => {}
/** Resolves at the boot look: an event that arrives before it waits for it (R-9, R-4). */
const bootLooked: Promise<void> = new Promise<void>((resolve) => {
  resolveBooted = resolve
})
/** When the engine looked last: a long gap since then is a computer that slept. */
let lookedAt: number | undefined

async function engineStep(
  reason: PlanReason,
  events?: readonly AutomationEvent[]
): Promise<{ launched: Promise<unknown> }> {
  const store = automationsStore
  const nothing = { launched: Promise.resolve() }
  if (!storeLoaded || !store) return nothing
  if (reason === 'boot') {
    booted = true
    resolveBooted()
  }
  if (!booted) return nothing
  const folders = [...new Set(store.state().automations.flatMap((a) => a.folders))]
  // Another bot may have closed the way to a bot's folder. That one is there, and a start opens the way.
  const ofBots = new Set(
    store.state().automations.flatMap((a) => (a.ownerBot !== undefined ? a.folders : []))
  )
  const there = await Promise.all(
    folders.map((f) => (ofBots.has(f) ? folderMayExist(f) : folderExists(f)))
  )
  const missing = new Set(folders.filter((_, i) => !there[i]))
  const now = Date.now()
  const zone = timeZone()
  const readOnly = store.readOnly !== undefined
  // A store this Harnu may not write cannot queue an event, so it is not kept: the rejection reaches
  // the source, which holds its cursor or hint and offers the event again later (R-4).
  if (readOnly && events && events.length > 0) {
    throw new AutomationsReadOnlyError(store.readOnly as string)
  }
  const engine = {
    reason,
    missing,
    lookedAt,
    readOnly,
    ...(events ? { events } : {}),
    // T90: a run's own changes never restart its automation.
    guard: {
      busy: (automationId: string, folder: string) => runIsBusy(automationId, folder, now),
      own: (automationId: string, folder: string, probes: readonly OwnProbe[]) =>
        runIsOwn(automationId, folder, probes, now)
    },
    workerIn: (folder: string) => workerTurnIn(folder) !== undefined
  }
  // A run ending or an event is no look at the clock: after a wake it must not hide the sleep.
  if (reason !== 'tick-end' && reason !== 'event') lookedAt = now
  const look = (s: AutomationsState): Plan =>
    plan(s.automations, engine, now, zone, [...liveTicks.keys(), ...starting.keys()])
  // Decided and written in one step: a slot is on disk as consumed before its run starts. A store
  // this Harnu may not write could not consume one, and its plan is empty.
  const planned = readOnly
    ? look(store.state())
    : await store.transact((s) => {
        const result = look(s)
        const next =
          result.update.length > 0 ? { ...s, automations: applyPlan(s.automations, result) } : s
        return { next, result }
      })
  workersCache = project(store.state())

  for (const { automationId, folder, skipReason, trigger } of planned.skip) {
    await recordRunLine(skippedRun(automationId, folder, skipReason, now, trigger))
  }
  const workerFor = ({ automationId, folder }: ProjectRef): TickWorker | undefined => {
    const a = findAutomation(automationId)
    return a && tickWorker(a, folder)
  }
  const launched = Promise.all([
    ...planned.gone.map((p) => {
      const worker = workerFor(p)
      return worker && notifyFolderGone(worker)
    }),
    ...planned.start.map((p, i) => {
      const worker = workerFor(p)
      return worker && (reason === 'boot' ? startStaggered(worker, i, p) : startTick(worker, p))
    })
  ])
  if (planned.update.length > 0 || planned.skip.length > 0) emitChanged()
  scheduleJoinClose(store.state(), now)
  return { launched }
}

// ---------------------------------------------------------------------------
// Automations P5 S-4: events reach the engine
// ---------------------------------------------------------------------------

/** The events of one burst, decided in one look. */
let eventBatch: { events: AutomationEvent[]; kept: Promise<void> } | null = null

/**
 * Hand one event to the engine. Events published in the same burst share one look, which waits for
 * the boot look. Resolves once the look is written: the event is in the pending queue on disk, or was
 * dropped or skipped for good (R-4), so a source may forget it. Rejects when it could not be written.
 */
function takeEvent(ev: AutomationEvent): Promise<void> {
  if (!eventBatch) {
    const events: AutomationEvent[] = []
    const kept = Promise.resolve().then(async () => {
      eventBatch = null
      await bootLooked
      const { launched } = await decide('event', events)
      void launched.catch((err) => console.warn('[automations] an event run failed to start', err))
    })
    eventBatch = { events, kept }
  }
  eventBatch.events.push(ev)
  return eventBatch.kept
}

let stopTakingEvents: (() => void) | null = null
let joinTimer: ReturnType<typeof setTimeout> | null = null
/** A join closes a little after its time, so the look that serves it sees it closed. */
const JOIN_SLACK_MS = 50

/** One timer for the earliest join still open: when it closes, its run may start (R-4). */
function scheduleJoinClose(s: AutomationsState, now: number): void {
  if (joinTimer) clearTimeout(joinTimer)
  joinTimer = null
  if (!tickerHandle) return // stopped: nothing may start
  let next = Infinity
  for (const a of s.automations) {
    for (const f of a.folders) {
      for (const q of a.perFolder[f]?.queue ?? []) {
        if (q.closesAt > now) next = Math.min(next, q.closesAt)
      }
    }
  }
  if (!Number.isFinite(next)) return
  joinTimer = setTimeout(
    () => {
      joinTimer = null
      void runEngine('event').catch(() => {})
    },
    next - now + JOIN_SLACK_MS
  )
}

/** §4.6: what starts at boot is staggered, so no two runs land in the same second. */
const bootTimers = new Set<ReturnType<typeof setTimeout>>()

function startStaggered(worker: TickWorker, index: number, run: PlannedRun = {}): Promise<void> {
  // It holds its slot from the decision on, not from the moment its timer fires.
  starting.set(runKey(worker.id, worker.folder, run.subject), run.startedBy)
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      bootTimers.delete(timer)
      void startTick(worker, run).then(resolve)
    }, index * BOOT_STAGGER_MS)
    bootTimers.add(timer)
  })
}

/** A slot that was consumed without a process. */
function skippedRun(
  workerId: string,
  folder: string,
  skipReason: SkipReason,
  now: number,
  trigger?: RunTrigger
): ProjectRun {
  return {
    workerId,
    folder,
    ...(trigger ? { trigger } : {}),
    startedAt: now,
    endedAt: now,
    durationMs: 0,
    status: 'skipped',
    skipReason,
    result: '',
    terminalReason: skipReason,
    numTurns: 0,
    costUsd: 0,
    tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
    denials: []
  }
}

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
    // Owed in `automations.json` itself, written there by the same write as the migrated heal.
    const lost = automationsStore?.state().pendingNetworkNotice ?? []
    if (lost.length === 0) return
    const names = lost.map((w) => w.name || w.id).join(', ')
    try {
      if (!bridgeRef) throw new Error('no bridge')
      await bridgeRef.dispatch('notify.push', {
        folderPath: lost[0].folder,
        title: 'Automations: network access is now opt-in',
        description: `Observe automations no longer get WebFetch by default. These mention a URL or WebFetch and now run without it: ${names}. Turn on "Read pages on the web" under Allowed to, in the automation's Edit dialog, if it needs it.`,
        kind: 'warning'
      })
    } catch {
      await new Promise((r) => setTimeout(r, networkNoticeRetryMs))
      continue
    }
    if (epoch !== noticeEpoch) return
    await writeAutomations((s) => {
      const { pendingNetworkNotice: _owed, ...rest } = s
      void _owed
      return rest
    }).catch(() => {})
    return
  }
}

/** The one-time migration: runs only while there is no `automations.json`. */
async function seedFromSchedulers(): Promise<AutomationsState | null> {
  const text = await readSchedulersFile()
  if (text === null) return null
  const state = migrateSchedulers(text)
  leftStewards = stewardsOf(state)
  return state
}

/** Each project's `lastRunAt` is at least its last run's, started or skipped. */
async function seedLastRunAt(): Promise<void> {
  const seen = new Map<string, number>()
  for (const a of automationsStore?.state().automations ?? []) {
    const runs = await loadRuns(a.id)
    for (const folder of a.folders) {
      const last = runsOfProject(runs, folder, a.folders[0]).at(-1)
      if (last) seen.set(projectKey(a.id, folder), last.startedAt)
    }
  }
  await writeAutomations((s) => {
    const update: Plan['update'] = []
    for (const a of s.automations) {
      for (const folder of a.folders) {
        const at = seen.get(projectKey(a.id, folder))
        const prev = a.perFolder[folder] ?? emptyFolderState()
        if (at === undefined || (prev.lastRunAt ?? 0) >= at) continue
        update.push({ automationId: a.id, folder, state: { ...prev, lastRunAt: at } })
      }
    }
    return update.length > 0 ? { ...s, automations: applyPlan(s.automations, { update }) } : s
  })
}

async function initScheduler(): Promise<void> {
  automationsStore = await openAutomationsStore(
    join(app.getPath('userData'), 'automations.json'),
    seedFromSchedulers
  )
  // Automations P4: read before the store counts as loaded, so the first list has its bars. Writes
  // are still refused here, so nothing can change the store while the counts open.
  dayCounts?.close()
  dayCounts = await openAutomationDays(automationsStore)
  workersCache = project(automationsStore.state())
  // BUG-121: set at exactly the instant the cache reflects disk — after the
  // read, before anything that could await and let a write interleave. From
  // here on an empty `workersCache` means the operator owns zero workers.
  storeLoaded = true
  resolveSchedulerLoaded()
  if (automationsStore.readOnly) console.warn('[automations]', automationsStore.readOnly)
  // BUG-166: the notice is delivered in the background, with retry (see deliverNetworkNotice). A
  // read-only store could never record it as delivered, so it stays owed.
  const epoch = ++noticeEpoch
  if (!automationsStore.readOnly) {
    void deliverNetworkNotice(epoch)
    await seedLastRunAt().catch((err) => console.warn('[automations] could not seed', err))
  }
  emitChanged()
  // Runs on boot and what If missed still owes. Only the decision is waited for.
  const boot = await decide('boot').catch(() => undefined)
  void boot?.launched.catch((err) => console.warn('[automations] a boot run failed to start', err))
}

// ---------------------------------------------------------------------------
// T308: the MCP verbs' entry points (create_worker / list_workers)
//
// Straight-line calls into THIS module's own `workersCache` and store — no IPC, no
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
 * this call would append to an EMPTY store and then whole-file overwrite
 * `automations.json` with just the one new worker. The guard is placed before
 * any mutation, so a refused call leaves even the in-memory cache untouched.
 */
export async function createWorkerForAgent(
  input: CreateWorkerAgentInput
): Promise<CreateWorkerAgentResult> {
  await ready
  writableStore()
  const base = newWorker(randomUUID())
  const worker: Worker = {
    ...base,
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
  await writeAutomations((s) => ({
    ...s,
    automations: [...s.automations, fromWorker(worker, undefined, { by: 'session' })]
  }))
  emitChanged()

  const mentions = parseSkillMentions(worker.prompt)
  let missingSkills: string[] = []
  let rejectedSkills: string[] = []
  if (mentions.length > 0) {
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
        everyMinutes: w.everyMinutes,
        enabled: w.enabled
      }
      if (last) row.lastRun = { status: last.status, startedAt: last.startedAt }
      return row
    })
  )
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
 * half `create_worker` never had. Routes through {@link changeWorker}, the
 * SAME write path `completeTick`/`startTick` share
 * (T316 decision 3): there is never a second, competing way to change
 * a worker, so a write here can never be clobbered by the next UI save
 * (there is no watcher that reloads the store from disk). Unlike
 * {@link createWorkerForAgent} this NEVER creates a worker — `id` must already
 * exist, or it rejects with {@link WorkerNotFoundError}.
 */
export async function updateWorkerForAgent(
  input: UpdateWorkerAgentInput
): Promise<UpdateWorkerAgentResult> {
  await ready
  writableStore()
  const target = workersCache.find((w) => w.id === input.id)
  if (!target) {
    if (findAutomation(input.id)) throw new NotAnIntervalError(input.id)
    throw new WorkerNotFoundError(input.id)
  }

  const tickInFlight = liveTicksOf(input.id).length > 0
  // T483: `pinnedAt` is the operator's curation and `UpdateWorkerPatch` excludes it by type; strip
  // it at runtime too so no caller (a future one, a cast) can set or clear a pin through this path.
  const { pinnedAt: _ignoredPin, ...safeSet } = input.set as UpdateWorkerPatch & {
    pinnedAt?: unknown
  }
  void _ignoredPin
  // The worker is an interval automation that may carry event triggers too, so `mode: 'act'` is
  // held to R-10 like `update_automation` holds it.
  const updated = await changeWorker(input.id, (w) => ({ ...w, ...safeSet }), { judge: true })
  if (!updated) throw new WorkerNotFoundError(input.id)
  emitChanged()

  let missingSkills: string[] = []
  let rejectedSkills: string[] = []
  if (input.set.prompt !== undefined) {
    const mentions = parseSkillMentions(updated.prompt)
    if (mentions.length > 0) {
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
  let found = false
  // On the automation itself, not on a worker projection: one on days and times has none.
  await writeAutomations((s) =>
    replaceAutomation(s, id, (a) => {
      found = true
      const next = pinned ? pinWorker(a, Date.now()) : unpinWorker(a)
      return next === a ? undefined : next
    })
  )
  if (!found) throw new WorkerNotFoundError(id)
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
  writableStore()
  // Every automation, not only the interval ones: one on days and times is deletable too.
  if (!findAutomation(id)) throw new WorkerNotFoundError(id)

  const wasRunning = liveTicksOf(id).length > 0
  await dropAutomation(id)
  return { wasRunning }
}

/**
 * Thrown by {@link updateWorkerForAgent} when `id` names an automation with no interval trigger:
 * `update_worker` edits `everyMinutes`, which it does not have. `update_automation` edits it.
 */
export class NotAnIntervalError extends Error {
  readonly code = 'NOT_AN_INTERVAL'

  constructor(id: string) {
    super(
      `NOT_AN_INTERVAL: automation "${id}" has no interval trigger, so update_worker cannot edit it. Use update_automation.`
    )
    this.name = 'NotAnIntervalError'
  }
}

/** Recognise {@link NotAnIntervalError} across module instances, by its `code`. */
export function isNotAnInterval(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 'NOT_AN_INTERVAL'
}

/** Recognise the store's read-only refusal (a file from a newer Harnu) across module instances. */
export function isAutomationsReadOnly(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 'AUTOMATIONS_READ_ONLY'
}

// ---------------------------------------------------------------------------
// Automations P3 S-6: the automation verbs for sessions
// ---------------------------------------------------------------------------

/**
 * Every folder of the automation `id`, or `undefined` when no automation has that id (or the store
 * has not loaded). The MCP gate judges each one, not only the first: the worker cache holds the
 * interval automations' first folder only.
 */
export function foldersForAutomationId(id: string): string[] | undefined {
  const a = findAutomation(id)
  return a ? [...a.folders] : undefined
}

/** What an agent may set on an automation: the form's fields, never its origin or project state. */
export interface AutomationAgentFields {
  name: string
  prompt: string
  folders: string[]
  triggers: Trigger[]
  conditions: Condition[]
  mode: 'observe' | 'act'
  ifMissed: 'run-once' | 'skip'
  model: string
  effort: Effort
  timeoutSeconds: number
  enabled: boolean
  runOnBoot: boolean
  carryLastResult: boolean
  notifyOn: Automation['notifyOn']
  systemPrompt: string
  allowNetwork: boolean
}

/** Skill mentions of `prompt` that will not stage in `folder` (T305 / BUG-169 parity). */
async function skillReport(
  prompt: string,
  folder: string,
  mode: 'observe' | 'act'
): Promise<{ missingSkills: string[]; rejectedSkills: string[] }> {
  const mentions = parseSkillMentions(prompt)
  if (mentions.length === 0 || !folder) return { missingSkills: [], rejectedSkills: [] }
  const out = await stageSkillsForTick(folder, mentions, stageModeOf(mode)).catch(() => null)
  const resolved = new Set(out?.staged?.mentioned ?? [])
  const rejectedSkills = (out?.rejected ?? []).map((r) => r.mention)
  const missingSkills = mentions.filter((m) => !resolved.has(m) && !rejectedSkills.includes(m))
  return { missingSkills, rejectedSkills }
}

/** `a` with the agent's `set` over it. Project state, origin and the pin are kept as they were. */
function withAgentFields(
  a: StoredAutomation,
  set: Partial<AutomationAgentFields>
): StoredAutomation {
  const { prompt, systemPrompt, ...rest } = set
  const next: StoredAutomation = { ...a, ...rest }
  if (prompt !== undefined && a.do.kind === 'prompt') next.do = { kind: 'prompt', prompt }
  if (systemPrompt !== undefined) next.systemPrompt = systemPrompt
  return next
}

/**
 * Automations P5 S-5: what an agent's automation must be before it is written: the kinds, each
 * condition where its fact exists and R-10 (`rules-core.ts`), then, when `projects`, what each project
 * must be for its triggers (a GitHub remote, a file path that stays inside). Throws
 * {@link AutomationRuleError}, which the verbs answer with its code.
 */
async function judgeForAgent(a: StoredAutomation, projects: boolean): Promise<void> {
  const refusal = automationRuleRefusal(a) ?? (projects ? await projectRefusal(a) : undefined)
  if (refusal) throw new AutomationRuleError(refusal)
}

/** Result of {@link createAutomationForAgent} and {@link updateAutomationForAgent}. */
export interface AutomationAgentResult {
  automation: StoredAutomation
  missingSkills: string[]
  rejectedSkills: string[]
}

/**
 * Create an automation on behalf of an agent (`create_automation`). Born enabled unless the call
 * says otherwise; `ifMissed` defaults to `run-once` with a `times` trigger and `skip` without (R-4).
 * Refuses with {@link SchedulerNotReadyError} before the store loaded, and with the store's
 * read-only error on a file from a newer Harnu.
 */
export async function createAutomationForAgent(
  input: Partial<AutomationAgentFields> &
    Pick<AutomationAgentFields, 'name' | 'prompt' | 'folders' | 'triggers'>
): Promise<AutomationAgentResult> {
  await ready
  writableStore()
  const base = newWorker(randomUUID())
  const hasTimes = input.triggers.some((t) => t.kind === 'times')
  const automation: StoredAutomation = withAgentFields(
    {
      id: base.id,
      name: input.name,
      enabled: true,
      subject: 'upkeep',
      origin: { by: 'session' },
      triggers: input.triggers,
      conditions: [],
      do: { kind: 'prompt', prompt: input.prompt },
      folders: input.folders,
      mode: 'observe',
      model: base.model,
      effort: base.effort,
      timeoutSeconds: base.timeoutSeconds,
      carryLastResult: base.carryLastResult,
      allowNetwork: false,
      ifMissed: hasTimes ? 'run-once' : 'skip',
      runOnBoot: false,
      notifyOn: 'silent',
      perFolder: {}
    },
    input
  )
  await judgeForAgent(automation, true)
  await writeAutomations((s) => ({ ...s, automations: [...s.automations, automation] }))
  emitChanged()
  const stored = findAutomation(automation.id) ?? automation
  return {
    automation: stored,
    ...(await skillReport(input.prompt, input.folders[0] ?? '', stored.mode))
  }
}

/**
 * Edit an automation on behalf of an agent (`update_automation`): the same merge as the form's save,
 * through the one write path. Rejects with {@link WorkerNotFoundError} for an unknown id.
 */
export async function updateAutomationForAgent(input: {
  id: string
  set: Partial<AutomationAgentFields>
}): Promise<AutomationAgentResult & { tickInFlight: boolean }> {
  await ready
  writableStore()
  const before = findAutomation(input.id)
  if (!before) throw new WorkerNotFoundError(input.id)
  // The projects are read before the write (git, the file system), and only when the set moves them.
  const moves = input.set.triggers !== undefined || input.set.folders !== undefined
  await judgeForAgent(withAgentFields(before, input.set), moves)
  const tickInFlight = liveTicksOf(input.id).length > 0
  let found = false
  await writeAutomations((s) =>
    replaceAutomation(s, input.id, (a) => {
      found = true
      const next = withAgentFields(a, input.set)
      // Judged again on what is really stored now, so a write that landed meanwhile cannot slip by.
      const refusal = automationRuleRefusal(next)
      if (refusal) throw new AutomationRuleError(refusal)
      return next
    })
  )
  if (!found) throw new WorkerNotFoundError(input.id)
  emitChanged()
  const automation = findAutomation(input.id) as StoredAutomation
  const prompt = automation.do.kind === 'prompt' ? automation.do.prompt : ''
  const skills =
    input.set.prompt !== undefined
      ? await skillReport(prompt, automation.folders[0] ?? '', automation.mode)
      : { missingSkills: [], rejectedSkills: [] }
  return { automation, tickInFlight, ...skills }
}

/** Delete an automation on behalf of an agent (`delete_automation`), saying whether a run was going. */
export async function deleteAutomationForAgent(id: string): Promise<{ wasRunning: boolean }> {
  await ready
  writableStore()
  if (!findAutomation(id)) throw new WorkerNotFoundError(id)
  const wasRunning = liveTicksOf(id).length > 0
  await deleteAutomation(id)
  return { wasRunning }
}

// ---------------------------------------------------------------------------
// Automations P3 S-3: the doors of `automations/ipc.ts` and of the watchdog review
// ---------------------------------------------------------------------------

/** Every stored automation, with why saves are refused when they are. */
export async function readAutomations(): Promise<{
  automations: StoredAutomation[]
  readOnly?: string
}> {
  await whenSchedulerLoaded()
  const store = automationsStore as AutomationsStore
  return {
    automations: store.state().automations,
    ...(store.readOnly ? { readOnly: store.readOnly } : {})
  }
}

/** Automations P8: the bots with everything their rows need, and why saves are refused when they are. */
export async function readBots(): Promise<{
  bots: Bot[]
  removedBots: RemovedBot[]
  botProposals: BotProposal[]
  automations: StoredAutomation[]
  readOnly?: string
}> {
  await whenSchedulerLoaded()
  const {
    bots = [],
    removedBots = [],
    botProposals = []
  } = (automationsStore as AutomationsStore).state()
  return { bots, removedBots, botProposals, ...(await readAutomations()) }
}

/** Automations P8: change bots and their routines in one write. */
export async function transactBots<T>(
  decide: (s: AutomationsState) => { next: AutomationsState; result: T },
  choice?: Choice
): Promise<T> {
  await ready
  const store = writableStore()
  const result = await store.transact((s) => {
    const decided = decide(s)
    return { next: settleEdits(s, decided.next, choice), result: decided.result }
  })
  workersCache = project(store.state())
  emitChanged()
  return result
}

/** A kept entry boot still needs: a retired steward, whose leftovers boot removes (stp-12 delta 1). */
const isRetiredSteward = (e: UnmigratedEntry): boolean => e.reason === 'steward-retired'

/** The folders an old entry names (`folder` on a worker, `folders` on an automation). */
function entryFolders(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object') return []
  const r = raw as { folder?: unknown; folders?: unknown }
  const list = typeof r.folder === 'string' ? [r.folder] : Array.isArray(r.folders) ? r.folders : []
  return list.filter((f): f is string => typeof f === 'string' && f.length > 0)
}

/**
 * The old entries Needs you owes a row for (mission step stp-12, delta 1): every kept entry but a
 * retired steward. `null` when there are none, so a quiet screen reads no file.
 */
export async function unmigratedNeed(): Promise<{ n: number; folders: string[] } | null> {
  await whenSchedulerLoaded()
  const owed = (automationsStore?.state().unmigrated ?? []).filter((e) => !isRetiredSteward(e))
  if (owed.length === 0) return null
  return { n: owed.length, folders: owed.flatMap((e) => entryFolders(e.raw)) }
}

/** **Remove** on that row: the entries leave `unmigrated`; the retired stewards stay for boot. */
export async function removeUnmigrated(): Promise<void> {
  await ready
  writableStore()
  await writeAutomations((s) => {
    const kept = (s.unmigrated ?? []).filter(isRetiredSteward)
    const next: AutomationsState = { ...s }
    if (kept.length > 0) next.unmigrated = kept
    else delete next.unmigrated
    return next
  })
  emitChanged()
}

/** When one project runs next and whether it runs now. A read-only store schedules nothing. */
export function automationProjectState(
  a: StoredAutomation,
  folder: string
): { nextRunAt?: number; running: boolean } {
  const next = automationsStore?.readOnly ? undefined : nextRunAt(a, folder, Date.now(), timeZone())
  return {
    ...(next !== undefined ? { nextRunAt: next } : {}),
    running: [...liveTicks.keys()].some(
      (k) => k === projectKey(a.id, folder) || k.startsWith(`${projectKey(a.id, folder)}\n`)
    )
  }
}

const workerTurnIn = (folder: string): WorkerTurn | undefined =>
  workerTurns().find((t) => sameFolder(t.folder, folder))

/** Automations P8: the worker whose turn a routine of a bot waits for in `folder`, when it has a run to start. */
export function workerWaitedFor(a: StoredAutomation, folder: string): WorkerTurn | undefined {
  const s = a.perFolder[folder]
  const owes = s?.pending !== undefined || (s?.queue?.length ?? 0) > 0
  const held = !a.enabled || s?.paused !== undefined || automationProjectState(a, folder).running
  return a.ownerBot !== undefined && owes && !held ? workerTurnIn(folder) : undefined
}

/** A worker took its turn or gave it back, so what a routine waits for may be another. */
export const workerTurnsChanged = (): void => emitChanged()

/** Automations P8: each run that is starting or live: its folder, and its session once it has one. */
export const runsUnderWay = (): { folder: string; sessionId?: string }[] => [
  ...[...starting.keys()]
    .filter((key) => !liveTicks.has(key))
    .map((key) => ({ folder: key.split('\n')[1] })),
  ...[...liveTicks.values()].map((l) => ({
    folder: l.worker.folder,
    ...(l.runSessionId ? { sessionId: l.runSessionId } : {})
  }))
]

/** Automations P8: what started each run of `id` that is live or starting now. */
export const liveStarts = (id: string): (StartedBy | undefined)[] => [
  ...[...starting].flatMap(([key, by]) => (key.startsWith(`${id}\n`) ? [by] : [])),
  ...liveTicksOf(id).map((l) => l.startedBy)
]

/** Replace or append one automation with what `build` makes of the stored one. */
export async function putAutomation(
  id: string,
  build: (prev: StoredAutomation | undefined) => StoredAutomation,
  choice?: Choice
): Promise<void> {
  await ready
  await writeAutomations(
    (s) =>
      s.automations.some((a) => a.id === id)
        ? replaceAutomation(s, id, build)
        : { ...s, automations: [...s.automations, build(undefined)] },
    choice
  )
  emitChanged()
}

/**
 * Automations P4 S-3: replace, by id, the automations `decide` returns, decided on the committed
 * state (Needs you's Choose folder and Remove it here). Returning none writes nothing.
 */
export async function rewriteAutomations(
  decide: (automations: readonly StoredAutomation[]) => StoredAutomation[],
  choice?: Choice
): Promise<void> {
  await ready
  await writeAutomations((s) => {
    const next = new Map(decide(s.automations).map((a) => [a.id, a]))
    if (next.size === 0) return s
    return { ...s, automations: s.automations.map((a) => next.get(a.id) ?? a) }
  }, choice)
  emitChanged()
}

/** Delete an automation, its live tick and its history. Unknown ids reject. */
export async function deleteAutomation(id: string): Promise<void> {
  await ready
  const store = writableStore()
  if (!store.state().automations.some((a) => a.id === id)) throw new WorkerNotFoundError(id)
  await dropAutomation(id)
}

/** The idle projects of `a` among `folders`, as ticks take them. */
function idleProjects(a: StoredAutomation, folders: readonly string[]): TickWorker[] {
  return folders.flatMap((f) => (isBusy(a.id, f) ? [] : (tickWorker(a, f) ?? [])))
}

/**
 * Run now, in `folder` or in every project. One project starts at once; several start as the cap
 * allows and the rest wait their turn. Answers the folders that will run.
 */
export async function runAutomationNow(id: string, folder?: string): Promise<string[]> {
  await ready
  writableStore()
  const a = findAutomation(id)
  if (!a) throw new WorkerNotFoundError(id)
  const workers = idleProjects(
    a,
    a.folders.filter((f) => folder === undefined || f === folder)
  )
  const free = Math.max(MAX_CONCURRENT_TICKS - liveTicks.size - starting.size, 0)
  const now = workers.length === 1 ? workers : workers.slice(0, free)
  const at = Date.now()
  for (const worker of now) void startManual(worker, at)
  for (const worker of workers.slice(now.length)) {
    // One run waits per project, and a planned time that is owed comes first.
    const owed = owedNow(id, worker.folder, at)
    await writeProject(id, worker.folder, (s) => ({
      ...s,
      ...(owed ? { lastRunAt: Math.max(owed.at, s.lastRunAt ?? 0) } : {}),
      pending: owed ?? { key: 'manual', line: 'manual', at }
    }))
  }
  return workers.map((w) => w.folder)
}

/** Stop the running tick, if it is in `folder` or no folder is named. */
export async function stopAutomationRun(id: string, folder?: string): Promise<void> {
  await ready
  stopTick(id, folder)
}

/** Stop the tick of `id` in `folder`, or in every project when no folder is named. */
function stopTick(id: string, folder?: string): void {
  for (const live of liveTicksOf(id)) {
    if (folder !== undefined && folder !== live.worker.folder) continue
    live.outcome = 'stopped'
    live.child.kill('SIGTERM')
  }
}

// ---------------------------------------------------------------------------
// Missions v4 S-38: the steward is gone; what is left is the way out
// ---------------------------------------------------------------------------

/**
 * Missions v4 S-27 / S-38: nothing creates, wakes or ticks a steward any more. A worker with
 * `category: 'steward'` can still be in an older install's `schedulers.json`; the migration into
 * `automations.json` sets it aside (`unmigrated`), and boot uses that list to name its mission and
 * remove the history and hooks it left behind. Nothing here writes the store.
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
 * (the observe allowlist's read verbs, bound to that folder). A _Make changes_ run has a RUN
 * credential of its own (Automations P5 S-12, R-7): every verb, naming the automation, the project
 * and `sessionId`, the run's session id, so what the run starts or messages is known to be its. When
 * the control server cannot write a credential (or is not up yet) the tick gets NO config, never the
 * main one. `undefined` is "no Harnu verbs for this tick".
 */
export async function tickMcpConfigFor(
  worker: Worker,
  sessionId?: string
): Promise<string | undefined> {
  if (worker.category === 'steward') return undefined
  // No writer yet (the Scheduler registers before the control server, and a `runOnBoot` worker starts
  // at once) is the same as no credential: the tick runs WITHOUT Harnu verbs, never on the main config.
  if (!observerConfigWriter) return undefined
  if (worker.mode === 'observe') {
    return observerConfigWriter({ role: 'observer', folder: worker.folder })
  }
  if (!sessionId) return undefined
  return observerConfigWriter({
    role: 'run',
    automationId: worker.id,
    folder: worker.folder,
    sessionId
  })
}

/** The MCP config file a steward tick used to write; retiring a steward deletes a leftover one. */
function legacyStewardConfigPath(workerId: string): string {
  return join(app.getPath('userData'), 'steward-mcp', `${workerId}.json`)
}

/** Remove what every steward of `missionId` left behind (runs, MCP config). Returns how many went. */
export async function retireStewardForMission(missionId: string): Promise<number> {
  await ready
  if (!storeLoaded) throw new SchedulerNotReadyError()
  const doomed = leftStewards.filter((s) => s.missionId === missionId)
  for (const s of doomed) {
    await fs.unlink(legacyStewardConfigPath(s.workerId)).catch(() => {})
    await deleteWorkerRuns(s.workerId)
  }
  leftStewards = leftStewards.filter((s) => !doomed.includes(s))
  return doomed.length
}

/** The stewards boot has still to retire (and the hook refcount). */
export function listStewards(): LeftSteward[] {
  return [...leftStewards]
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
 * Remove every set-aside steward's leftovers, then take our hooks out of each owner folder that no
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
      `Missions no longer have a steward. Harnu removed its automation and its hooks for ` +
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
  // Unused since P4 S-8 (the `scheduler:changed` push went with the old screen); the signature is
  // kept for `index.ts` and the tests that call it.
  _getWindow: () => BrowserWindow | null,
  bridge: CommandBridge
): void {
  bridgeRef = bridge
  setBotStore(readBots)
  setBotSource(async () => (storeLoaded ? readBots() : null), whenSchedulerLoaded)

  // Every handler below awaits this FIRST. Without it, a `scheduler:save`
  // that lands while the store is still opening has nothing to write to and
  // would be refused.
  //
  // BUG-121: this line is also what flips `storeLoaded`, so calling it is what
  // makes the write paths usable AT ALL. That used to be an invisible ordering
  // dependency on `index.ts` calling `registerScheduler` before
  // `registerMcpServer` — reorder them and `create_worker` would erase
  // the store in silence. It now refuses instead, loudly, and the
  // ordering itself is pinned by tests/scheduler-store-load-guard.test.ts.
  ready = initScheduler()
  // Automations P4: the day counts are written at most once a minute, so quit writes what is left.
  // Synchronous: `before-quit` does not wait for a promise.
  if (typeof app.on === 'function') app.on('before-quit', () => dayCounts?.flushSync())

  // Automations P4 S-8: the old screen's `scheduler:list`, `:save`, `:setPinned`, `:delete`,
  // `:runNow`, `:tryAgain`, `:stop` and `:runs` are gone with it. The window reads and writes
  // through `automations:*` (`automations/ipc.ts`); `scheduler:watchdogs:*` stay (NG-5).

  void ready
    .then(checkBotSandbox)
    .catch((err) => console.warn('[bots] the sandbox was not checked', err))

  tickerHandle = setInterval(() => {
    void runEngine('beat').catch(() => {})
  }, TICK_INTERVAL_MS)
  // Automations P5 S-4: the sources' events (`event-sources.ts`, `github-sources.ts`).
  stopTakingEvents?.()
  stopTakingEvents = onAutomationEvent(takeEvent)
  listenForResume(true)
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
  writableStore()
  const before = findAutomation(id)
  if (!before) throw new WorkerNotFoundError(id)
  const paused = before.folders.filter((f) => before.perFolder[f]?.paused)
  for (const folder of before.folders) {
    await writeProject(id, folder, (s) =>
      // For want of a sandbox: the start below checks again, and lifts it when it can.
      (!s.paused || s.paused.why === 'no-sandbox') && s.failureStreak === 0
        ? s
        : { ...withoutPause(s), failureStreak: 0 }
    )
  }
  emitChanged()
  const a = findAutomation(id)
  if (a?.enabled) {
    const at = Date.now()
    // The projects that were held back; with none, it is a Run now.
    for (const worker of idleProjects(a, paused.length > 0 ? paused : a.folders)) {
      void startManual(worker, at, true)
    }
  }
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
 * Every {@link SIGN_IN_CHECK_MS}: for each project paused on a sign-in, run the free check once per
 * service and lift the pause of every one whose service is back. A lifted interval is due on the
 * next beat, not after a whole cadence.
 */
export async function checkSignInPauses(): Promise<string[]> {
  if (!storeLoaded || !automationsStore || automationsStore.readOnly) return []
  const waiting = automationsStore.state().automations.flatMap((a) =>
    a.folders.flatMap((folder) => {
      const paused = a.perFolder[folder]?.paused
      return paused?.why === 'sign-in' ? [{ a, folder, service: paused.service ?? 'claude' }] : []
    })
  )
  if (waiting.length === 0) return []
  const back = new Set<SignInService>()
  for (const service of new Set(waiting.map((w) => w.service))) {
    if (await signInCheck(service)) back.add(service)
  }
  const resumed = new Set<string>()
  for (const { a, folder, service } of waiting) {
    if (!back.has(service)) continue
    // Decided on the committed state: the pause may have been lifted while the check ran.
    await writeProject(a.id, folder, (s) => {
      if (s.paused?.why !== 'sign-in') return s
      resumed.add(a.id)
      const next = withoutPause(s)
      if (a.triggers.some((t) => t.kind === 'interval')) delete next.lastRunAt
      return next
    })
  }
  if (resumed.size > 0) emitChanged()
  return [...resumed]
}

const onResume = (): void => {
  void runEngine('resume').catch(() => {})
}

/** The computer waking is a look at the clock too. */
function listenForResume(on: boolean): void {
  try {
    if (on) powerMonitor.on('resume', onResume)
    else powerMonitor.removeListener('resume', onResume)
  } catch {
    // No power monitor (a headless run of this module): the next beat catches up.
  }
}

/**
 * Test seam: resolves once no look, run start or run record is under way. A process that is still
 * running is not waited for, and neither is a boot run still on its stagger timer. Call it after
 * {@link stopSchedulerTicker}, which stops only the timers (boot runs still waiting are dropped).
 */
export async function whenSchedulerSettled(): Promise<void> {
  let looked: Promise<unknown>
  do {
    looked = engineQueue
    await looked
    await Promise.allSettled([...settling])
  } while (settling.size > 0 || looked !== engineQueue)
}

/** Test/quit hook — never called by production code paths otherwise. */
export function stopSchedulerTicker(): void {
  noticeEpoch++
  listenForResume(false)
  for (const timer of bootTimers) clearTimeout(timer)
  bootTimers.clear()
  if (tickerHandle) clearInterval(tickerHandle)
  tickerHandle = null
  stopTakingEvents?.()
  stopTakingEvents = null
  if (joinTimer) clearTimeout(joinTimer)
  joinTimer = null
  if (signInHandle) clearInterval(signInHandle)
  signInHandle = null
  dayCounts?.close()
}
