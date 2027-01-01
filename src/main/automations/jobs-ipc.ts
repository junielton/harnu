/**
 * Automations phase 6, S-3: the worker engine wired to the app. It opens `workers.json`, gives
 * `jobs-shell.ts` its real effects (a normal session through the command bridge, a user turn, the
 * session's inbox, the park, the summary), runs the sources and the 30 s beat, and serves the
 * operator API the screen calls (`workers:*`).
 *
 * The API is registered at once; the store opens behind it, and every call waits for it.
 */

import { app, ipcMain, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { sanitizeSpawnEnv } from '../appimage-env'
import { deliverUserTurn } from '../browser/page-delivery'
import { resolveClaudePath } from '../claude-cli'
import { getResolvedConfig, resolveClaudeBootArgs } from '../claude-config'
import { scanFolders } from '../claude-reader'
import { maybeOfBot, ordinaryStarts } from '../bots/bot-sessions'
import type { CommandBridge } from '../command-bridge'
import { encodePathToSlug } from '../../shared/claude-slug'
import { fleetTranscriptLocator } from '../fleet-index'
import { fleetProjectsRoot } from '../fleet-model'
import { addTaskEventObserver, getTaskStates } from '../hook-bridge'
import { inFlightFolderFor } from '../mcp/agent-inflight-registry'
import { listInflightSessions } from '../mcp/inflight-session-registry'
import { spawnedSessionId } from '../mcp/session-boot'
import { sendPeerMessage } from '../messaging'
import { observeMissionsIn } from '../mission-ipc'
import {
  heldClaudeSessions,
  isSessionOnScreen,
  liveSessionFolders,
  onPtyGone,
  onScreenSessionsChanged,
  parkSessionByKey,
  pidForSession,
  resolveSessionAlias,
  waitForSessionReady
} from '../pty'
import { runsUnderWay, workerTurnsChanged } from '../scheduler-shell'
import { settingsNameEndpoint } from '../startup-mode'
import { getTelemetryPayload } from '../telemetry-store'
import { isPinnedFolder, readUserProjects } from '../user-projects'
import { adoptExistingFolder } from '../worktree-ipc'
import { readFrom } from '../your-move/transcript'
import { workerLocalDeps } from './event-sources-wiring'
import { workerGithubDeps } from './github-sources-wiring'
import { refreshNeeds, setWorkerNeeds } from './ipc'
import { currentSession, retryOf, type Retry } from './jobs-core'
import { chooseSession, readFolderChanges, sameFolder } from './jobs-folder'
import {
  createJobEngine,
  type ActAnswer,
  type HandOffBrief,
  type JobEngine,
  type JobEngineDeps,
  type StartWorkerInput
} from './jobs-shell'
import { createJobSources } from './jobs-sources'
import { openJobsStore } from './jobs-store'
import { createSummarizer, createTranscriptGate, isBlockedBy } from './jobs-summary'
import type { Limits, WorkerJob } from './jobs-types'
import { observeTools } from './run-ledger'
import { isTickSession, workerSessions } from './tick-sessions'
import { noteWorkerWake, setWorkerHolds, withUnsure } from './worker-holds'
import { createWorkerStarter } from './worker-start'

const BEAT_MS = 30_000
const PUSH_EVERY_MS = 250
/** The renderer announces itself before its session list is loaded. */
const READY_SETTLE_MS = 3_000
const START_TIMEOUT_MS = 120_000
const WAKE_READY_TIMEOUT_MS = 40_000
const SOCKET_WINDOW_MS = 10_000
const SOCKET_POLL_MS = 500
const TRANSCRIPT_TAIL_BYTES = 128 * 1024

export type { HandOffBrief } from './jobs-shell'

// ---- what the window reads ------------------------------------------------------------------

/** One worker as the screen reads it: a plain copy, without the engine's own bookkeeping. */
export interface WorkerView extends Pick<
  WorkerJob,
  | 'id'
  | 'goal'
  | 'brief'
  | 'folder'
  | 'branch'
  | 'origin'
  | 'finish'
  | 'wakes'
  | 'limits'
  | 'state'
  | 'waiting'
  | 'ask'
  | 'wakeCount'
  | 'startedAt'
  | 'ended'
  | 'pr'
  | 'sourceSessionId'
  | 'facts'
  | 'stoppedWhy'
  | 'contextPercent'
> {
  /** The session it runs in now. */
  sessionId?: string
  /** Every session it ran in, this one included: the sidebar folds them all away. */
  sessionIds: string[]
  /** Wakes not delivered yet. */
  queued: number
  /** A wake is on its way to its session: show it as working. */
  starting: boolean
  /** Its last start, wake or turn failed: when it tries again. */
  retry?: Retry
  /** A message to another session has no answer yet. */
  talking: boolean
  /** When anything last happened to it: the screen's "latest activity". */
  activeAt: number
  /** Its last wake: when, and the wake line (ids and enum words). */
  wokeAt?: number
  wokeLine?: string
}

export interface WorkerDetailView extends WorkerView {
  /** What happened, oldest first. */
  events: WorkerJob['events']
  sessions: WorkerJob['sessions']
}

export interface WorkersList {
  workers: WorkerView[]
  /** Why nothing can be changed, when `workers.json` cannot be written. */
  readOnly?: string
}

/** What New → Worker sends. The origin is always the operator. */
export interface WorkerDraft {
  goal: string
  folder: string
  brief?: string
  branch?: string
  finish: WorkerJob['finish']
  wakes: WorkerJob['wakes']
  limits?: Limits
  pr?: { repo: string; number: number }
  sourceSessionId?: string
  /** The user cleared the brief: the engine writes none from `sourceSessionId`. */
  noBrief?: boolean
}

export type WorkerAnswer =
  { ok: true; worker: WorkerView } | { ok: false; code: string; error?: string; workerId?: string }

export function workerView(job: WorkerJob): WorkerView {
  const sessionId = currentSession(job)?.id
  const woke = job.events.findLast((e) => e.kind === 'woke')
  return structuredClone({
    id: job.id,
    goal: job.goal,
    brief: job.brief,
    folder: job.folder,
    branch: job.branch,
    origin: job.origin,
    finish: job.finish,
    wakes: job.wakes,
    limits: job.limits,
    state: job.state,
    waiting: job.waiting,
    ask: job.ask,
    wakeCount: job.wakeCount,
    startedAt: job.startedAt,
    ended: job.ended,
    pr: job.pr,
    sourceSessionId: job.sourceSessionId,
    facts: job.facts,
    stoppedWhy: job.stoppedWhy,
    contextPercent: job.contextPercent,
    ...(sessionId ? { sessionId } : {}),
    sessionIds: job.sessions.map((s) => s.id),
    queued: job.queue.length,
    starting: job.sending !== undefined,
    retry: retryOf(job),
    talking: job.talk !== undefined,
    activeAt: job.events.at(-1)?.at ?? job.startedAt,
    ...(woke ? { wokeAt: woke.at, wokeLine: woke.text } : {})
  })
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)

const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0

/** A draft from the window, taken field by field. The engine judges the goal, folder and finish. */
export function draftOf(raw: unknown): StartWorkerInput {
  const d = isObject(raw) ? raw : {}
  const limits = isObject(d.limits) ? d.limits : {}
  const pr = isObject(d.pr) ? d.pr : {}
  return {
    goal: text(d.goal) ?? '',
    folder: text(d.folder) ?? '',
    finish: d.finish as WorkerJob['finish'],
    wakes: Array.isArray(d.wakes)
      ? (d.wakes.filter((t) => isObject(t) && text(t.kind)) as WorkerJob['wakes'])
      : [],
    origin: { by: 'operator' },
    ...(text(d.brief) ? { brief: d.brief as string } : {}),
    ...(text(d.branch) ? { branch: d.branch as string } : {}),
    ...(count(limits.days) && count(limits.wakes)
      ? { limits: { days: limits.days, wakes: limits.wakes } }
      : {}),
    ...(text(pr.repo) && count(pr.number)
      ? { pr: { repo: pr.repo as string, number: pr.number } }
      : {}),
    ...(text(d.sourceSessionId) ? { sourceSessionId: d.sourceSessionId as string } : {}),
    ...(d.noBrief === true ? { noBrief: true } : {})
  }
}

/** What the dialog asks a brief for, taken field by field. `null` without a session. */
function briefRequestOf(raw: unknown): HandOffBrief | null {
  const d = isObject(raw) ? raw : {}
  const pr = isObject(d.pr) ? d.pr : {}
  const sessionId = text(d.sessionId)
  if (!sessionId) return null
  return {
    sessionId,
    ...(text(d.goal) ? { goal: d.goal as string } : {}),
    ...(text(d.branch) ? { branch: d.branch as string } : {}),
    ...(text(pr.repo) && count(pr.number)
      ? { pr: { repo: pr.repo as string, number: pr.number } }
      : {})
  }
}

// ---- the engine's real effects --------------------------------------------------------------

/** The session's transcript file, or `null` when there is none on disk. */
async function transcriptPath(sessionId: string): Promise<string | null> {
  const found = await fleetTranscriptLocator().lookup(sessionId)
  if (found.state === 'found') return found.path
  // The locator remembers a miss for minutes, and a first turn may have written the file since:
  // look where the CLI writes it for this worker's folder before saying there is none.
  const folder = engine
    ?.list()
    .find((j) => j.sessions.some((session) => session.id === sessionId))?.folder
  if (!folder) return null
  const file = path.join(fleetProjectsRoot(), encodePathToSlug(folder), `${sessionId}.jsonl`)
  return existsSync(file) ? file : null
}

/** The folder a session runs in, as the scan or the two in-flight registries know it. */
async function folderOfSession(sessionId: string): Promise<string | undefined> {
  return (
    (await scanFolders()).flatMap((f) => f.sessions).find((s) => s.sessionId === sessionId)
      ?.projectPath ??
    listInflightSessions().find((e) => e.syntheticId === sessionId)?.folderPath ??
    inFlightFolderFor(sessionId)
  )
}

/** Read from disk each time: the operator can block a folder while a worker runs. */
const deniedFolders = async (): Promise<string[]> =>
  (await readUserProjects()).projects.filter((p) => p.agentDenied === true).map((p) => p.path)

const inReadableFolder = createTranscriptGate({ folderOf: folderOfSession, deniedFolders })

/** Where a session is not known, only a bot whose records say nothing of their place can own it. */
const ofBot = async (sessionId: string, folder?: string): Promise<boolean> =>
  maybeOfBot(sessionId, (await folderOfSession(sessionId)) ?? folder ?? path.parse(homedir()).root)

const mayReadTranscript: JobEngineDeps['mayReadTranscript'] = async (sessionId, folder) =>
  (await inReadableFolder(sessionId, folder)) && !(await ofBot(sessionId, folder))

/** A plain file beside the app (`claude --system-prompt-file` reads it), as Your move's are. */
const summaryPromptPath = (): string =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'automations', 'worker-summary-v1.md')
    : path.join(app.getAppPath(), 'resources', 'automations', 'worker-summary-v1.md')

/**
 * The key Harnu holds a session's process under: its own id, or, until the row is re-keyed, the
 * synthetic row the id was minted for.
 */
function ptyKey(sessionId: string): string {
  const key = resolveSessionAlias(sessionId)
  if (pidForSession(key) !== null) return key
  const born = liveSessionFolders().find((s) => spawnedSessionId(s.sessionKey) === sessionId)
  return born?.sessionKey ?? key
}

const running = (sessionId: string): boolean => pidForSession(ptyKey(sessionId)) !== null

/** End the session's process; the conversation stays on disk. */
function park(sessionId: string, force: boolean): 'parked' | 'gone' | 'deferred' {
  const key = ptyKey(sessionId)
  if (pidForSession(key) === null) return 'gone'
  const state = getTaskStates().get(sessionId) ?? getTaskStates().get(key)
  if (!force && (isSessionOnScreen(key) || state === 'working' || state === 'needs-input')) {
    return 'deferred'
  }
  return parkSessionByKey(key) ? 'parked' : 'gone'
}

/** Put a message in the session's inbox, resuming it first when it has no process. */
async function sendMessage(
  bridge: CommandBridge,
  sessionId: string,
  body: string
): Promise<boolean> {
  if (!running(sessionId)) {
    const woke = await bridge.dispatch('session.wake', { sessionId }).catch(() => null)
    if (!isObject(woke) || woke.queued !== true) return false
    if (!(await waitForSessionReady(sessionId, WAKE_READY_TIMEOUT_MS))) return false
  }
  const deadline = Date.now() + SOCKET_WINDOW_MS
  for (;;) {
    const sent = await sendPeerMessage(ptyKey(sessionId), body)
    if (sent.ok) return true
    // A session just resumed binds its socket a moment after its process is up.
    if (sent.code !== 'PEER_NO_SOCKET' || Date.now() >= deadline) return false
    await new Promise((r) => setTimeout(r, SOCKET_POLL_MS))
  }
}

/** When the usage window that is spent resets, from the live statusline readings. */
function usageResetsAt(): number | undefined {
  const { fiveHour, sevenDay } = getTelemetryPayload().fleet
  const resets = [fiveHour, sevenDay].flatMap((w) =>
    w !== null && w.usedPercent >= 100 && (w.resetsAtMs ?? 0) > Date.now() ? [w.resetsAtMs!] : []
  )
  return resets.length > 0 ? Math.max(...resets) : undefined
}

// ---- registration ---------------------------------------------------------------------------

let engine: JobEngine | null = null

/** The engine, once the store is open: what the `start_worker` and `finish_worker` verbs call. */
export const workerEngine = (): JobEngine | null => engine

/**
 * Register the operator API and start the engine. Returns the stop, for `before-quit`.
 */
export function registerWorkers(
  getWindow: () => BrowserWindow | null,
  bridge: CommandBridge
): () => void {
  const cleanups: (() => void)[] = []
  let stopped = false
  let ready = false
  /** Every job had its boot read: before that nothing is woken, so a finished PR starts nothing. */
  let booted = false
  let readOnly: string | undefined
  /** Notices raised while no window could take them. */
  const notices: unknown[] = []
  /** The folder each session's hooks reported, for sessions Harnu holds no PTY of. */
  const folders = new Map<string, string>()

  const windowOpen = (): boolean => {
    const win = getWindow()
    return ready && win !== null && !win.isDestroyed() && !win.webContents.isLoading()
  }

  /** The beat, once the store is open. */
  let onBeat: () => void = () => undefined
  let onReadyAgain: () => void = () => undefined
  const onReady = (): void => {
    ready = false
    setTimeout(() => {
      if (stopped) return
      ready = true
      onReadyAgain()
    }, READY_SETTLE_MS)
  }
  // Attached now, not behind the store: a renderer that announces itself early is still counted.
  ipcMain.on('renderer:ready', onReady)
  cleanups.push(() => void ipcMain.removeListener('renderer:ready', onReady))

  const flushNotices = (): void => {
    while (windowOpen() && notices.length > 0) {
      void bridge
        .dispatch('notify.push', notices.shift())
        .catch((err) => console.warn('[workers] could not raise a notice:', err))
    }
  }

  const summarizer = createSummarizer({
    binary: async () => {
      const bin = await resolveClaudePath()
      if (!bin) throw new Error('claude CLI not found')
      return bin
    },
    promptPath: summaryPromptPath(),
    emptyDir: path.join(app.getPath('userData'), 'worker-summary', 'empty'),
    env: sanitizeSpawnEnv(process.env),
    // An unknown folder may have one.
    ownEndpoint: async (folder) =>
      !folder ||
      (await resolveClaudeBootArgs(folder, [])).env.ANTHROPIC_BASE_URL !== undefined ||
      settingsNameEndpoint(await getResolvedConfig(folder), folder)
  })
  cleanups.push(() => summarizer.closeAll())

  // Named as no bot's (P8): a start that names nothing is refused while a bot's child is awaited.
  const starts = ordinaryStarts(bridge)
  const startSession = createWorkerStarter({
    dispatch: (folder, prompt) =>
      starts.dispatch('session.dispatchCard', { folderPath: folder, prompt }),
    park: (row) => void park(row, true),
    // The window may only not have loaded a pinned folder yet: adding it again would replace its entry.
    adopt: async (folder) => {
      if (!(await isPinnedFolder(folder))) await adoptExistingFolder(folder)
    },
    timeoutMs: START_TIMEOUT_MS
  })

  const deps = (jobs: JobEngineDeps['jobs']): JobEngineDeps => ({
    jobs,
    now: Date.now,
    newId: () => `wk-${randomUUID().slice(0, 8)}`,
    windowOpen: () => booted && windowOpen(),
    usageLimited: () => usageResetsAt() !== undefined,
    usageResetsAt,
    workingSessions() {
      const where = new Map(folders)
      for (const s of liveSessionFolders()) {
        where.set(spawnedSessionId(s.sessionKey) ?? s.sessionKey, s.cwd)
      }
      const states = getTaskStates()
      const working = [...states].flatMap(([sessionId, state]) => {
        const folder = where.get(sessionId)
        return state === 'working' && folder ? [{ sessionId, folder }] : []
      })
      // A run of an automation works from its start on, also before its first hook says so.
      const starting = runsUnderWay().filter((r) => !r.sessionId || !states.has(r.sessionId))
      return [...working, ...starting.map((r) => ({ sessionId: '', ...r }))]
    },
    folderExists: (folder) => existsSync(folder),
    folderBlocked: async (folder) => isBlockedBy(folder, await deniedFolders()),
    startSession,
    async deliverTurn({ sessionId, folder, text }) {
      const out = await deliverUserTurn(
        { dispatch: (c, p) => bridge.dispatch(c, p), waitForSessionReady },
        { sessionId, folder, text, source: 'worker' }
      )
      return out.status === 'delivered' && out.sessionId === sessionId
    },
    sendMessage: (sessionId, body) => sendMessage(bridge, sessionId, body),
    park,
    processAlive: running,
    taskState: (sessionId) => getTaskStates().get(sessionId),
    onScreen: (sessionId) => isSessionOnScreen(ptyKey(sessionId)),
    async transcriptSize(sessionId) {
      const file = await transcriptPath(sessionId)
      if (!file) return null
      return fs.stat(file).then(
        (s) => s.size,
        () => null
      )
    },
    async readTranscript(sessionId) {
      const file = await transcriptPath(sessionId)
      if (!file) return null
      const { lines } = await readFrom(file, { tail: TRANSCRIPT_TAIL_BYTES })
      return lines
    },
    mayReadTranscript,
    ofBot,
    // The folder it was started in decides its settings, not where its last command ran.
    summarize: async (req) =>
      summarizer.summarize({
        ...req,
        folder: req.folder ?? (await folderOfSession(req.sessionId))
      }),
    contextPercent: (sessionId) =>
      getTelemetryPayload().perSession.find((t) => t.sessionId === sessionId)?.contextPercent ??
      undefined,
    notify(job, how) {
      notices.push({
        folderPath: job.folder,
        title: `Worker: ${job.goal}`,
        description:
          how === 'closed-unmerged'
            ? 'Finished: the pull request was closed without merging.'
            : 'Finished.',
        kind: how === 'closed-unmerged' ? 'info' : 'success',
        ...(currentSession(job) ? { sessionId: currentSession(job)!.id } : {}),
        titleKey: 'scheduler.notice.workerTitle',
        descriptionKey:
          how === 'closed-unmerged'
            ? 'scheduler.notice.workerClosed'
            : 'scheduler.notice.workerFinished',
        params: { goal: job.goal }
      })
      flushNotices()
    },
    schedule: (fn, ms) => void setTimeout(fn, ms),
    noteWake: noteWorkerWake,
    readChanges: readFolderChanges,
    // A session of an automation's run holds no Harnu verbs, and a bot's none that reaches a worker, so
    // neither could answer.
    async askSession(folder, prefer, own) {
      const held = heldClaudeSessions().filter(
        (s) =>
          !s.sessionId.startsWith('synthetic-') &&
          !isTickSession(s.sessionId) &&
          sameFolder(s.folder, folder)
      )
      const bots = await Promise.all(held.map((s) => maybeOfBot(s.sessionId, s.folder)))
      return chooseSession(
        held.filter((_, i) => !bots[i]),
        folder,
        prefer,
        own
      )
    },
    log: (line) => console.warn(line)
  })

  const opened: Promise<JobEngine> = openJobsStore(
    path.join(app.getPath('userData'), 'workers.json')
  ).then((jobs) => {
    readOnly = jobs.readOnly
    const eng = createJobEngine(deps(jobs))
    engine = eng
    if (stopped) return eng
    cleanups.push(
      setWorkerHolds(() => (readOnly ? withUnsure(eng.holds(), workerSessions()) : eng.holds())),
      () => eng.dispose()
    )

    let timer: ReturnType<typeof setTimeout> | null = null
    let turns = JSON.stringify(eng.holds().turns)
    cleanups.push(
      eng.onChange(() => refreshNeeds()),
      eng.onChange(() => {
        const now = JSON.stringify(eng.holds().turns)
        if (now === turns) return
        turns = now
        workerTurnsChanged()
      }),
      eng.onChange(() => {
        timer ??= setTimeout(() => {
          timer = null
          const win = getWindow()
          if (!win || win.isDestroyed()) return
          win.webContents.send('workers:changed', list(eng))
        }, PUSH_EVERY_MS)
      })
    )
    if (readOnly) {
      console.warn(`[workers] ${readOnly}`)
      return eng
    }

    // A worker waiting on a mission step needs its folder read, pinned or not.
    const observeSteps = (): void =>
      observeMissionsIn(
        eng
          .list()
          .filter(
            (j) =>
              j.state !== 'finished' &&
              (j.finish.kind === 'step' || j.wakes.some((t) => t.kind === 'mission'))
          )
          .map((j) => j.folder)
      )
    observeSteps()

    const sources = createJobSources({
      ...workerLocalDeps,
      ...workerGithubDeps(),
      jobs: () => eng.list(),
      apply: (id, input) => eng.apply(id, input).then(() => undefined),
      log: (line) => console.warn(line)
    })
    const fail = (what: string) => (err: unknown) => console.warn(`[workers] ${what} failed:`, err)
    onBeat = (): void => {
      if (!booted) return
      void eng.beat().catch(fail('the beat'))
      // Not awaited: a slow GitHub read must not hold the engine's beat.
      void sources.beat().catch(fail('the source beat'))
    }
    onReadyAgain = (): void => {
      flushNotices()
      onBeat()
    }
    const interval = setInterval(() => onBeat(), BEAT_MS)
    cleanups.push(
      () => clearInterval(interval),
      () => sources.dispose(),
      eng.onChange(() => {
        observeSteps()
        sources.reconcile()
      }),
      observeTools((use) => void eng.toolEvent(use)),
      addTaskEventObserver((ev) => {
        if (ev.payload?.cwd) folders.set(ev.sessionId, ev.payload.cwd)
        fleetTranscriptLocator().note(ev.sessionId, ev.payload?.transcriptPath)
        void eng.taskEvent({
          sessionId: ev.sessionId,
          event: ev.event,
          taskState: ev.taskState,
          ...(ev.agentId !== undefined ? { agentId: ev.agentId } : {}),
          ...(ev.failureReason !== undefined ? { failureReason: ev.failureReason } : {}),
          ...(ev.resetsAt !== undefined ? { resetsAt: ev.resetsAt } : {})
        })
      }),
      onPtyGone(({ sessionKey, lost }) => {
        if (sessionKey) void eng.processEnded(spawnedSessionId(sessionKey) ?? sessionKey, lost)
      }),
      onScreenSessionsChanged(() => {
        if (booted) eng.sweepProcesses()
      })
    )

    void sources
      .start()
      .catch(fail('the boot read'))
      .finally(() => {
        booted = true
        onReadyAgain()
      })
    return eng
  })
  opened.catch((err) => console.error('[workers] could not start:', err))

  // Needs you reads the same jobs. It waits for the store, so a boot never closes a row's card
  // only to file it again.
  setWorkerNeeds({
    list: async () => (await opened).list(),
    async act(id, op, yes) {
      const eng = await opened
      const out =
        op === 'extend'
          ? await eng.extend(id)
          : op === 'tryAgain'
            ? await eng.tryAgain(id)
            : op === 'wakeNow'
              ? await eng.wakeNow(id, true)
              : await eng.confirm(id, yes === true)
      return out.ok ? undefined : out.code
    }
  })
  cleanups.push(() => setWorkerNeeds(null))

  const list = (eng: JobEngine): WorkersList => ({
    workers: eng.list().map(workerView),
    ...(readOnly ? { readOnly } : {})
  })

  const answered = (out: ActAnswer): WorkerAnswer =>
    out.ok ? { ok: true, worker: workerView(out.job) } : out

  const onJob = (
    channel: string,
    act: (eng: JobEngine, id: string) => Promise<ActAnswer>
  ): void => {
    ipcMain.handle(channel, async (_e, id: unknown) =>
      answered(await act(await opened, typeof id === 'string' ? id : ''))
    )
  }

  ipcMain.handle('workers:list', async () => list(await opened))
  ipcMain.handle('workers:get', async (_e, id: unknown): Promise<WorkerDetailView | null> => {
    const job = (await opened).get(typeof id === 'string' ? id : '')
    return job ? { ...workerView(job), events: [...job.events], sessions: [...job.sessions] } : null
  })
  ipcMain.handle('workers:start', async (_e, draft: unknown): Promise<WorkerAnswer> => {
    const out = await (await opened).startWorker(draftOf(draft))
    return out.ok ? { ok: true, worker: workerView(out.job) } : out
  })
  // The dialog is already open: the brief fills in when this answers.
  ipcMain.handle('workers:brief', async (_e, req: unknown): Promise<string> => {
    const ask = briefRequestOf(req)
    return ask ? (await opened).handOffBrief(ask) : ''
  })
  // Asked as the dialog opens, so it says so before anything is typed. `workers:start` judges it again.
  ipcMain.handle('workers:handOffRefusal', async (_e, req: unknown) => {
    const r = isObject(req) ? req : {}
    const sessionId = text(r.sessionId)
    return sessionId ? (await opened).handOffRefusal(sessionId, text(r.folder)) : null
  })
  onJob('workers:end', (eng, id) => eng.end(id))
  onJob('workers:stop', (eng, id) => eng.stop(id))
  onJob('workers:wakeNow', (eng, id) => eng.wakeNow(id))
  onJob('workers:extend', (eng, id) => eng.extend(id))
  onJob('workers:tryAgain', (eng, id) => eng.tryAgain(id))
  ipcMain.handle('workers:confirm', async (_e, id: unknown, yes: unknown) =>
    answered(await (await opened).confirm(typeof id === 'string' ? id : '', yes === true))
  )

  return () => {
    stopped = true
    engine = null
    for (const stop of cleanups.splice(0)) stop()
  }
}
