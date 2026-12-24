/**
 * Electron shell for Your move: the only electron-bound file in this folder.
 *
 * Opens the store and the prefs, builds the inspector over the real `claude` binary, and
 * serves the Settings pane: `yourMove:list`, `yourMove:prefs:get`, `yourMove:prefs:set`,
 * `yourMove:inspectNow`, plus the `yourMove:changed` event. Every decision (gating, cursors,
 * verdicts) lives in the pure modules beside this file.
 */

import { app, ipcMain, type BrowserWindow } from 'electron'
import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import * as os from 'node:os'
import * as path from 'node:path'
import { sanitizeSpawnEnv } from '../appimage-env'
import { classifyTranscriptLines } from '../claude-watcher'
import { addTaskEventObserver, getTaskStates } from '../detect/task-state-hub'
import { workerOfSession } from '../automations/worker-holds'
import { resolveClaudePath } from '../claude-cli'
import { isFolderDenied } from '../mcp/permission-core'
import { setMissionListObserver } from '../mission-ipc'
import { setPtyExitObserver, spawnOriginForSession } from '../pty'
import { getSessionArchive } from '../session-archive-core'
import { readShelvedForUpdate, SHELVED_FILE } from '../gc/shelve-store'
import { onFolderRemoved, readUserProjects } from '../user-projects'
import {
  cardsPage,
  closeCard,
  freshCounts,
  HISTORY_PAGE_SIZE,
  pruneClosed,
  type CardView,
  type YourMoveCard
} from './core'
import { companionAuditFiles, createAgentOrigins } from './agent-origin'
import { applySavedCutoff, setPrefs, startFresh, type CutoffDeps } from './cutoff'
import { createInspector, laneFor, type InspectOutcome, type InspectRequest } from './inspector'
import { createJudgeRunner, type JudgeRunner } from './judge'
import { cleanupQueue, folderPresence, shelvedAware, sweepStaleCards } from './hygiene'
import { fleetTranscriptLocator } from '../fleet-index'
import { closeIneligibleCards, createOperatorGate } from './operator'
import {
  effectiveMode,
  isFolderDisabled,
  readYourMovePrefs,
  type YourMoveMode,
  type YourMovePrefs
} from './prefs'
import { openYourMoveStore, setYourMoveStore, type YourMoveStore } from './store'
import { buildSegment } from './segment'
import { latestNeedsRows, subscribeNeedsRows, syncAutomationCards } from './source-automations'
import { createGateWatch, watchArchive, watchFolderRemoval } from './source-gate'
import {
  readRecordViews,
  reconcileMissions,
  selectForReconcile,
  setMissionLeaderCheck
} from './source-mission'
import { readFrom } from './transcript'
import {
  SWEEP_MS,
  createEnsureCursor,
  createMidTurnSweep,
  createSystemCards,
  createTriggers
} from './triggers'

const STATE_FILE = 'your-move.json'
const PREFS_FILE = 'your-move-prefs.json'
const INSPECTIONS_FILE = 'your-move-inspections.jsonl'
const LABELS_FILE = 'your-move-labels.jsonl'
const AGENTS_FILE = 'your-move-agent-sessions.json'
const EMPTY_DIR = path.join('your-move', 'empty')
const NEWEST_CLOSED = 200
/** Closed cards past their window are dropped at most this often while the app stays open. */
const PRUNE_EVERY_MS = 60 * 60 * 1000
/** The inspection log is a debug aid: past this size it keeps only its newest half. */
const INSPECTIONS_MAX_BYTES = 2 * 1024 * 1024
const DENY_TTL_MS = 5_000
const SESSION_ID = /^[0-9a-zA-Z-]{8,64}$/

/** What the pane reads: the prefs with the mode resolved, so the renderer never re-derives the default. */
export type YourMovePrefsView = Omit<YourMovePrefs, 'mode'> & { mode: YourMoveMode }

/** What `yourMove:exit` answers: it never throws, `ok:false` says there was nothing to close. */
export type YourMoveExitResult = { ok: true } | { ok: false; reason: string }

const EXIT_LABELS = ['not-for-me', 'already-handled'] as const
type ExitLabel = (typeof EXIT_LABELS)[number]

/** What Start fresh would close right now, from how many sessions, and what stays open. */
export interface YourMoveFreshPreview {
  close: number
  sessions: number
  keep: number
}

/** What `yourMove:fresh:start` answers: it never throws. */
export type YourMoveFreshResult =
  { ok: true; closed: number; keep: number; since: number } | { ok: false; reason: string }

export interface InspectNowResult {
  outcome: InspectOutcome
  reason?: string
}

function promptPath(name: string): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'your-move', name)
    : path.join(app.getAppPath(), 'resources', 'your-move', name)
}

/** `~/.claude/projects/<slug>/<id>.jsonl`, found by id through the fleet index: the renderer never names a path. */
const transcripts = fleetTranscriptLocator()
const locateTranscript = (sessionId: string): Promise<string | null> =>
  transcripts.locate(sessionId)

/** The first `cwd` the transcript names: where a session with no hook payload runs. */
async function cwdFromTranscript(file: string): Promise<string | null> {
  let fh: Awaited<ReturnType<typeof fs.open>> | null = null
  try {
    fh = await fs.open(file, 'r')
    const buf = Buffer.alloc(16 * 1024)
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
    for (const line of buf.toString('utf8', 0, bytesRead).split('\n')) {
      try {
        const o = JSON.parse(line) as { cwd?: unknown }
        if (typeof o.cwd === 'string' && o.cwd !== '') return o.cwd
      } catch {
        /* a partial or malformed line */
      }
    }
    return null
  } catch {
    return null
  } finally {
    await fh?.close().catch(() => undefined)
  }
}

/** Does the newest part of the transcript already hold this reply? */
async function transcriptHasReply(file: string, text: string): Promise<boolean> {
  const wanted = text.trim()
  if (wanted === '') return true
  const res = await readFrom(file, { tail: 128 * 1024 })
  return buildSegment(res.lines).some((e) => e.tag === 'ASSISTANT' && e.text.includes(wanted))
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

let runner: JudgeRunner | null = null
let unsubscribe: (() => void) | null = null
let stopTriggers: (() => void) | null = null
/** File the automations cards again on the last Needs you rows (a mode or folder switch changed). */
let resyncNeeds: (() => void) | null = null

export function registerYourMove(getWindow: () => BrowserWindow | null): void {
  const userData = app.getPath('userData')
  const prefsPath = path.join(userData, PREFS_FILE)
  const inspectionsPath = path.join(userData, INSPECTIONS_FILE)
  const labelsPath = path.join(userData, LABELS_FILE)
  const emptyDir = path.join(userData, EMPTY_DIR)

  // A dispatched session's launch prompt reads as a human entry (BUG-308): who Harnu spawned for
  // an agent is written down, and the gate asks. Remembered across restarts.
  const origins = createAgentOrigins({
    file: path.join(userData, AGENTS_FILE),
    auditFiles: companionAuditFiles(userData),
    live: (id) => spawnOriginForSession(id),
    now: () => Date.now()
  })
  /** Whether a session's transcript holds an operator entry, remembered across asks (BUG-300). */
  const operatorGate = createOperatorGate({ agentSpawned: (id) => origins.isAgentSpawned(id) })
  // A shelved worktree has no folder on purpose, and its cards stay (BUG-308).
  const presence = shelvedAware(folderPresence, () =>
    readShelvedForUpdate(path.join(userData, SHELVED_FILE))
  )

  let prefs: YourMovePrefs | null = null
  let denyFolders: string[] = []
  let denyAt = 0
  let lastFailure = ''

  const refreshDeny = async (): Promise<void> => {
    if (Date.now() - denyAt < DENY_TTL_MS) return
    denyAt = Date.now()
    try {
      denyFolders = (await readUserProjects()).projects
        .filter((p) => p.agentDenied === true)
        .map((p) => p.path)
    } catch {
      /* keep the last known list */
    }
  }

  const notifyChanged = (): void => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send('yourMove:changed')
  }

  // A store that cannot be opened (an unreadable file, a failed copy-aside) leaves Your move
  // inactive: the failure is logged, every channel keeps answering, and app boot goes on.
  const ready: Promise<YourMoveStore | null> = (async () => {
    try {
      const store = await openYourMoveStore(path.join(userData, STATE_FILE))
      await store.transact((s) => ({ next: pruneClosed(s, Date.now()), result: null }))
      prefs = await readYourMovePrefs(prefsPath)
      // A cutoff saved before a crash closes its cards now (T848). No cutoff closes nothing.
      const cut = await applySavedCutoff(store, prefs, Date.now())
      if (cut > 0) console.log(`[your-move] closed ${cut} cards opened before the cutoff`)
      await fs.mkdir(emptyDir, { recursive: true })
      await trimInspections(inspectionsPath)
      unsubscribe = store.onChange(notifyChanged)
      setYourMoveStore(store)
      return store
    } catch (e) {
      console.error(`[your-move] inactive: the store could not be opened: ${(e as Error).message}`)
      return null
    }
  })()

  runner = createJudgeRunner({
    binary: async () => {
      const bin = await resolveClaudePath()
      if (!bin) throw new Error('claude CLI not found')
      return bin
    },
    detectPath: promptPath('gate-v1.md'),
    enrichPath: promptPath('enrich-v1.md'),
    emptyDir,
    env: sanitizeSpawnEnv(process.env),
    cores: os.availableParallelism()
  })
  const judge = runner

  const mode = (): YourMoveMode => (prefs ? effectiveMode(prefs) : 'off')
  const eligible = async (sessionId: string, folder: string): Promise<boolean> => {
    // A worker's session: its Needs you row is its one card (Automations P6, AC-28).
    if (workerOfSession(sessionId)) return false
    await refreshDeny()
    // A folder that is gone files nothing (BUG-308): its card could not be acted on.
    if ((await presence(folder)) === 'missing') return false
    return (
      !isFolderDenied(folder, denyFolders) &&
      !(getSessionArchive()?.has(sessionId) ?? false) &&
      !(prefs ? isFolderDisabled(prefs, folder) : false)
    )
  }
  const resolveFolder = async (
    _id: string,
    cwd: string | undefined,
    file: string
  ): Promise<string | null> => cwd ?? (await cwdFromTranscript(file))

  // Cards that come from no judge: a death, and a session that could not be checked.
  const systems = ready.then((store) =>
    store === null
      ? null
      : createSystemCards({
          store,
          mode,
          lane: () => laneFor(mode(), 'stop', prefs?.midTurnLive ?? false),
          eligible,
          locate: locateTranscript,
          resolveFolder,
          read: readFrom,
          mintId: () => randomUUID(),
          now: () => Date.now()
        })
  )

  let inspectorPromise: Promise<ReturnType<typeof createInspector> | null> | null = null
  /** Null while the store is unavailable: nothing reaches the judge then. */
  const inspector = (): Promise<ReturnType<typeof createInspector> | null> =>
    (inspectorPromise ??= ready.then(async (store) => {
      if (store === null) return null
      const system = await systems
      return createInspector({
        store,
        read: readFrom,
        detect: (input) => judge.detect(input),
        enrich: (input) => judge.enrich(input),
        now: () => Date.now(),
        mintId: () => randomUUID(),
        isBlocked: (folder) => isFolderDenied(folder, denyFolders),
        isArchived: (id) => getSessionArchive()?.has(id) ?? false,
        isFolderOff: (folder) => (prefs ? isFolderDisabled(prefs, folder) : false),
        mode,
        midTurnLive: () => prefs?.midTurnLive ?? false,
        activeSince: () => prefs?.activeSince,
        classify: classifyTranscriptLines,
        hasOperator: (id, file) => operatorGate.has(id, file, prefs?.activeSince),
        onFailure: (req, reason) => {
          lastFailure = reason
          system?.onInspectFailure(req, reason)
        },
        onSuccess: (req) => system?.onInspectSuccess(req),
        appendInspection: (row) => {
          void fs.appendFile(inspectionsPath, JSON.stringify(row) + '\n').catch(() => undefined)
        }
      })
    }))

  // Sources: wired only once the store is open. With no store nothing is observed, read or
  // judged, and nothing here throws.
  void ready
    .then(async (store) => {
      const insp = store ? await inspector() : null
      const system = store ? await systems : null
      if (!store || !insp || !system || runner === null) return
      const triggers = createTriggers({
        inspector: insp,
        store,
        mode,
        eligible,
        locate: locateTranscript,
        resolveFolder,
        now: () => Date.now(),
        setTimer: (fn, ms) => setTimeout(fn, ms).unref(),
        ensureCursor: createEnsureCursor({
          store,
          read: readFrom,
          classify: classifyTranscriptLines,
          now: () => Date.now()
        }),
        transcriptHas: transcriptHasReply,
        delay: sleep
      })
      const sweep = createMidTurnSweep({
        inspector: insp,
        store,
        mode,
        eligible,
        locate: locateTranscript,
        resolveFolder,
        read: readFrom,
        hasOperator: (id, file) => operatorGate.has(id, file, prefs?.activeSince),
        states: getTaskStates,
        now: () => Date.now()
      })
      // What is known about the world a card points at (BUG-308).
      const world = {
        store,
        lookup: (id: string) => transcripts.lookup(id),
        folder: presence,
        now: () => Date.now()
      }
      const leaderGone = async (id: string): Promise<boolean> =>
        (await transcripts.lookup(id)).state === 'missing'
      setMissionLeaderCheck(leaderGone)
      // One pass at start: judge cards filed before the rule existed, for sessions the operator
      // never typed in, are closed. Idempotent, and later cards of those sessions are never filed.
      void closeIneligibleCards({
        store,
        gate: operatorGate,
        lookup: (id) => transcripts.lookup(id),
        now: () => Date.now()
      })
        .then((n) => {
          if (n > 0) console.log(`[your-move] closed ${n} cards of sessions with no operator entry`)
        })
        .catch((e) => console.error(`[your-move] cleanup failed: ${(e as Error).message}`))
        // Then the queue rules on what is already on disk: gone, superseded, expired, missions.
        .then(() =>
          cleanupQueue({
            ...world,
            readViews: (roots) => readRecordViews(roots, { leaderGone }),
            lastReplyAt: async (id) => {
              const found = await transcripts.lookup(id)
              return found.state === 'found' ? operatorGate.lastReplyAt(found.path) : null
            },
            folderOff: (root) => (prefs ? isFolderDisabled(prefs, root) : false)
          })
        )
        .then((r) => {
          if (r.gone + r.superseded + r.expired + r.mission > 0) {
            console.log(
              `[your-move] queue cleanup closed: ${r.gone} gone, ${r.superseded} superseded, ` +
                `${r.expired} expired, ${r.mission} mission`
            )
          }
        })
        .catch((e) => console.error(`[your-move] queue cleanup failed: ${(e as Error).message}`))
      const gate = createGateWatch({
        store,
        mode,
        lane: () => laneFor(mode(), 'stop', prefs?.midTurnLive ?? false),
        eligible,
        locate: locateTranscript,
        resolveFolder,
        read: readFrom,
        size: async (file) => {
          try {
            return (await fs.stat(file)).size
          } catch {
            return 0
          }
        },
        states: getTaskStates,
        mintId: () => randomUUID(),
        now: () => Date.now()
      })
      let lastPrune = Date.now()
      const sweepTimer = setInterval(() => {
        void sweep.tick()
        void gate.tick()
        // The store keeps closed cards only for their window (BUG-277): a long uptime must not
        // let them pile up between launches. Riding this timer keeps it one timer, not two.
        // The same beat closes idle and gone open cards (BUG-308).
        if (Date.now() - lastPrune >= PRUNE_EVERY_MS) {
          lastPrune = Date.now()
          sweepStaleCards(world)
            .catch((e) => console.error(`[your-move] stale sweep failed: ${(e as Error).message}`))
            .then(() => store.transact((s) => ({ next: pruneClosed(s, Date.now()), result: null })))
            .catch((e) => console.error(`[your-move] prune failed: ${(e as Error).message}`))
        }
      }, SWEEP_MS)
      sweepTimer.unref()
      const unobserve = addTaskEventObserver((ev) => {
        // The path the hook carried is the one place a session's transcript is named for certain:
        // remember it, and nothing ever lists a directory to find this session. A subagent's
        // event names the subagent's own file, not the session's.
        if (ev.agentId === undefined) {
          transcripts.note(ev.sessionId, ev.payload?.transcriptPath)
          // The spawn marker is gone at the next restart: write it down while it is there.
          origins.note(ev.sessionId)
        }
        triggers.onTaskEvent(ev)
        system.onTaskEvent(ev)
        gate.onTaskEvent(ev)
      })
      const stopFolderWatch = watchFolderRemoval({
        store,
        subscribe: onFolderRemoved,
        now: () => Date.now()
      })
      // The archive store opens on its own schedule: attach as soon as it is there.
      let stopArchive: (() => void) | null = null
      let archiveRetry: ReturnType<typeof setTimeout> | null = null
      const attachArchive = (tries: number): void => {
        const archive = getSessionArchive()
        if (archive) {
          stopArchive = watchArchive({ store, archive, now: () => Date.now() })
        } else if (tries < 60) {
          archiveRetry = setTimeout(() => attachArchive(tries + 1), 1_000)
          archiveRetry.unref()
        }
      }
      attachArchive(0)
      // Automations P4 S-3: each Needs you row is a card. The rows are the same in every mode.
      const syncNeeds = (rows: Parameters<typeof syncAutomationCards>[1]): void => {
        store
          .transact((s) => ({
            next: syncAutomationCards(s, rows, {
              lane: mode() === 'off' ? null : laneFor(mode(), 'stop', false),
              folderOff: (folder) => (prefs ? isFolderDisabled(prefs, folder) : false),
              mintId: () => randomUUID(),
              now: Date.now()
            }),
            result: null
          }))
          .catch((e) =>
            console.error(`[your-move] automations source failed: ${(e as Error).message}`)
          )
      }
      const stopNeeds = subscribeNeedsRows(syncNeeds)
      resyncNeeds = () => {
        const rows = latestNeedsRows()
        if (rows) syncNeeds(rows)
      }
      setPtyExitObserver(system.onPtyExit)
      setMissionListObserver((result, roots) => {
        if (mode() === 'off') return
        // The owner's archive keeps a mission's items out of the queue (a card closed by archiving
        // must not come back with the next poll); a folder switched off leaves its cards untouched.
        const picked = selectForReconcile(result, roots, {
          ownerArchived: (id) => getSessionArchive()?.has(id) ?? false,
          folderOff: (root) => (prefs ? isFolderDisabled(prefs, root) : false)
        })
        const lane = laneFor(mode(), 'stop', prefs?.midTurnLive ?? false)
        store
          .transact((s) => ({
            next: reconcileMissions(
              s,
              picked.result,
              picked.roots,
              lane,
              () => randomUUID(),
              Date.now()
            ),
            result: undefined
          }))
          .catch((e) => console.error(`[your-move] mission source failed: ${(e as Error).message}`))
      })
      stopTriggers = () => {
        unobserve()
        stopNeeds()
        resyncNeeds = null
        setPtyExitObserver(null)
        setMissionListObserver(null)
        setMissionLeaderCheck(undefined)
        clearInterval(sweepTimer)
        if (archiveRetry) clearTimeout(archiveRetry)
        stopArchive?.()
        stopFolderWatch()
        gate.dispose()
        sweep.dispose()
        triggers.dispose()
      }
    })
    .catch((e) => console.error(`[your-move] sources not started: ${(e as Error).message}`))

  const view = (p: YourMovePrefs): YourMovePrefsView => ({ ...p, mode: effectiveMode(p) })
  /** What the pane sees while the store is unavailable: Off, and nothing is persisted. */
  const inactiveView = (): YourMovePrefsView => ({
    version: 1,
    mode: 'off',
    disabledFolders: [],
    firstRunNoticeSeen: false,
    midTurnLive: false
  })

  ipcMain.handle('yourMove:prefs:get', async (): Promise<YourMovePrefsView> => {
    if (!(await ready)) return inactiveView()
    return view(prefs as YourMovePrefs)
  })

  /** The prefs the judge reads are swapped in before the file is written (T848 races). */
  const cutoffDeps = (store: YourMoveStore): CutoffDeps => ({
    prefsPath,
    store,
    now: () => Date.now(),
    publish: (p) => {
      prefs = p
    }
  })

  ipcMain.handle('yourMove:prefs:set', async (_e, patch: unknown): Promise<YourMovePrefsView> => {
    const store = await ready
    if (!store) return inactiveView()
    // Leaving Off sets the cutoff, drops every cursor (days spent Off are never judged) and
    // closes what was opened before it. The pane can never set the cutoff itself.
    const next = await setPrefs(cutoffDeps(store), patch ?? {})
    // The queue reads the mode too: tell it, or Live shows nothing until a card changes.
    notifyChanged()
    resyncNeeds?.()
    return view(next)
  })

  ipcMain.handle('yourMove:fresh:preview', async (): Promise<YourMoveFreshPreview> => {
    const store = await ready
    if (!store) return { close: 0, sessions: 0, keep: 0 }
    return freshCounts(store.state(), Date.now())
  })

  // Start fresh from now: the cutoff moves to this moment and what came before it closes.
  ipcMain.handle('yourMove:fresh:start', async (): Promise<YourMoveFreshResult> => {
    const store = await ready
    if (!store) return { ok: false, reason: 'unavailable' }
    if (mode() === 'off') return { ok: false, reason: 'off' }
    try {
      const out = await startFresh(cutoffDeps(store))
      const since = out.prefs.activeSince ?? Date.now()
      return { ok: true, closed: out.closed, keep: freshCounts(store.state(), since).keep, since }
    } catch (e) {
      console.error(`[your-move] start fresh not saved: ${(e as Error).message}`)
      return { ok: false, reason: 'write failed' }
    }
  })

  ipcMain.handle('yourMove:list', async (): Promise<CardView[]> => {
    const store = await ready
    if (!store) return []
    const cards = store.state().cards
    const open = cards.filter((c) => c.closedAt === undefined)
    const closed = cards
      .filter((c) => c.closedAt !== undefined)
      .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
      .slice(0, NEWEST_CLOSED)
    return [...open, ...closed].map((c: YourMoveCard): CardView => ({
      ...c,
      // The judge's and the verb's cards carry answer buttons. Nothing is typed into a session
      // yet: until the answering unit, those buttons open the session.
      answerable: c.source === 'judge' || c.source === 'verb',
      optionDeliverable: (c.options ?? []).map(() => true)
    }))
  })

  // The Settings pane's list, one page at a time (BUG-277): the store can hold thousands of cards
  // and the pane must never be handed, or render, all of them. `limit` is not the caller's to
  // raise: a page is HISTORY_PAGE_SIZE cards at most, whatever is asked.
  ipcMain.handle(
    'yourMove:page',
    async (_e, args: unknown): Promise<{ total: number; cards: CardView[] }> => {
      const a = (args ?? {}) as { offset?: unknown }
      const store = await ready
      if (!store) return { total: 0, cards: [] }
      const offset = typeof a.offset === 'number' ? a.offset : 0
      const page = cardsPage(store.state(), offset, HISTORY_PAGE_SIZE)
      return {
        total: page.total,
        cards: page.cards.map((c): CardView => ({
          ...c,
          answerable: c.source === 'judge' || c.source === 'verb',
          optionDeliverable: (c.options ?? []).map(() => true)
        }))
      }
    }
  )

  // Not for me / Already handled. Neither tells the session anything. The card closes with that
  // reason, then the card as the operator saw it is appended to the labelled examples.
  ipcMain.handle('yourMove:exit', async (_e, args: unknown): Promise<YourMoveExitResult> => {
    const a = (args ?? {}) as { cardId?: unknown; label?: unknown }
    if (
      typeof a.cardId !== 'string' ||
      a.cardId === '' ||
      !EXIT_LABELS.includes(a.label as ExitLabel)
    ) {
      return { ok: false, reason: 'bad request' }
    }
    const store = await ready
    if (!store) return { ok: false, reason: 'unavailable' }
    const cardId = a.cardId
    const label = a.label as ExitLabel
    const now = Date.now()
    let seen: YourMoveCard | null
    try {
      seen = await store.transact((s) => {
        const open = s.cards.find((c) => c.id === cardId && c.closedAt === undefined) ?? null
        return { next: open ? closeCard(s, cardId, label, now) : s, result: open }
      })
    } catch (e) {
      // A store that cannot write (EACCES, ENOSPC): the card stays open and the caller is told.
      console.error(`[your-move] exit not saved: ${(e as Error).message}`)
      return { ok: false, reason: 'write failed' }
    }
    if (!seen) return { ok: false, reason: 'not found' }
    try {
      await fs.appendFile(labelsPath, JSON.stringify({ ts: now, label, card: seen }) + '\n', {
        mode: 0o600
      })
    } catch (e) {
      // The card is closed either way: a log that cannot be written must not undo that.
      console.error(`[your-move] label not logged: ${(e as Error).message}`)
    }
    return { ok: true }
  })

  ipcMain.handle('yourMove:inspectNow', async (_e, args: unknown): Promise<InspectNowResult> => {
    const a = (args ?? {}) as { sessionId?: unknown; folder?: unknown }
    if (
      typeof a.sessionId !== 'string' ||
      !SESSION_ID.test(a.sessionId) ||
      typeof a.folder !== 'string' ||
      a.folder === ''
    ) {
      return { outcome: 'skipped', reason: 'bad request' }
    }
    if (!(await ready)) return { outcome: 'skipped', reason: 'unavailable' }
    const transcriptPath = await locateTranscript(a.sessionId)
    if (!transcriptPath) return { outcome: 'skipped', reason: 'transcript not found' }
    await refreshDeny()
    lastFailure = ''
    const req: InspectRequest = {
      sessionId: a.sessionId,
      folder: a.folder,
      transcriptPath,
      trigger: 'manual'
    }
    const insp = await inspector()
    if (!insp) return { outcome: 'skipped', reason: 'unavailable' }
    const outcome = await insp.request(req)
    return outcome === 'failed' ? { outcome, reason: lastFailure } : { outcome }
  })
}

/** Keep the inspection log from growing forever: past the cap, only the newest half stays. */
async function trimInspections(file: string): Promise<void> {
  try {
    const { size } = await fs.stat(file)
    if (size <= INSPECTIONS_MAX_BYTES) return
    const body = await fs.readFile(file, 'utf8')
    const tail = body.slice(Math.floor(body.length / 2))
    await fs.writeFile(file, tail.slice(tail.indexOf('\n') + 1))
  } catch {
    /* no log yet */
  }
}

export function closeYourMove(): void {
  runner?.closeAll()
  runner = null
  unsubscribe?.()
  unsubscribe = null
  stopTriggers?.()
  stopTriggers = null
  setYourMoveStore(null)
}

export type { YourMoveStore }
