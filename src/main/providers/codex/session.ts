/**
 * One live Codex session (T545 F5): the server it runs on, Harnu's connection to it, and its thread.
 *
 * Nothing is told about a session until its terminal can open it, so a launch that fails at any step
 * leaves no event behind and lets go of all it took. What Codex says meanwhile is kept and folded
 * after the id. From then on every event names both ids, which is what binds two sessions started
 * together to their own rows.
 *
 * The connection may drop and come back: the client reconnects (`rpc-client.ts`) and the session joins
 * its thread again. When it cannot, or the server ends on its own, the session says so once and stays
 * silent until the host lets go of it.
 *
 * The operator can move the terminal to another thread (`/new`, `/resume`: `thread-follow.ts`). The
 * session goes with it: it says so with one more `identity.bound`, and from then on tells that thread's
 * state, tokens and requests, and nothing of the one it left. What it opened while the connection was down
 * is looked for when the connection is back.
 *
 * What Codex asks is the operator's to answer, in the terminal or from the Inbox
 * (`session-approvals.ts`). Nothing else here answers a request. In a session an agent started, Codex has a
 * model answer it instead, until that fails (`auto-mode.ts`).
 */
import type {
  AdapterEvent,
  AdapterLogger,
  AdapterNotice,
  ApprovalAnswer,
  LaunchRequest,
  ServerPort,
  SessionMetadata,
  SessionRef,
  ToolGateReading
} from '../../../shared/agent-adapter'
import { adapterOwner, withOwner } from '../../monitor/stall-owner'
import { CODEX_PROVIDER_ID } from './provider-id'
import { noSuchReviewer, openedByHand, ownPolicy, reviewFailed, type AutoMode } from './auto-mode'
import {
  codexHandshake,
  createCodexRpcClient,
  CodexRpcError,
  wasDropped,
  type CodexNotification,
  type CodexRpcClient,
  type CodexSocket
} from './rpc-client'
import type { TrustQuestion } from './folder-trust'
import { codexGuardEntry, GUARD_OFF, readGuardTrust } from './guard-hook'
import type { CodexAsk } from './listing'
import { codexServerKey, codexServerSpec } from './server-spec'
import { createSessionApprovals } from './session-approvals'
import { createThreadFold, type ThreadFold, needsOperator } from './thread-events'
import { createThreadFollow, type MissedThread, type OpenedThread } from './thread-follow'
import { madeAt } from './thread-id'
import {
  ASKED,
  besideOwn,
  canWrite,
  configReadParams,
  lostSandbox,
  nameIsFree,
  threadForkParams,
  threadName,
  threadResumeParams,
  settingsOfNew,
  settingsOfUnread,
  shutSettings,
  threadStartParams,
  whoAnswers,
  type ThreadRequest
} from './thread-params'
import { updateThreadSettings } from './thread-settings'
import {
  askReadLimit,
  heldTo,
  isHeld,
  noSettings,
  profileOf,
  UnknownReadLimit,
  type HeldProfile,
  type ReadLimit,
  type Writes
} from './read-limit'
import {
  isHeldProfile,
  policyOf,
  sandboxToKeep,
  type SandboxToKeep,
  type SavedSettings
} from './saved-settings'

/** What holds Harnu up in a launch: the server's spawn, and the frame that carries the environment doc. */
const LAUNCH_OWNER = adapterOwner(CODEX_PROVIDER_ID, 'launch')

export interface CodexSessionDeps {
  servers: ServerPort
  log: AdapterLogger
  emit(event: AdapterEvent): void
  /** The terminal moved to this thread. False when another row runs it: the session stays. */
  moveThread(threadId: string): boolean
  /** Rejects when a thread that can write may not run in the folder, with what to do about it. */
  mayStart(question: TrustQuestion): Promise<void>
  /** What the threads Harnu opened may do, for when they are opened again. */
  saved: SavedSettings
  /** Tell the operator in Activity. */
  notice?(n: AdapterNotice): unknown
  /** Whether this was not said of the thread before, while Harnu runs. */
  firstTime(threadId: string, what: string): boolean
  /** Harnu's data folder, whose guard hook goes with the thread. Absent: the thread gets no hook. */
  guardDir?: string
  /** Harnu's version, for Codex's own log of its clients. */
  clientVersion: string
  now?: () => number
  openSocket?: (socketPath: string) => CodexSocket
  requestTimeoutMs?: number
  reconnectDelaysMs?: readonly number[]
  lookAgainMs?: number
}

export interface CodexSessionOpen {
  bin: string
  socketPath: string
  req: LaunchRequest
  /** Resume this thread instead of starting one. */
  resumeId?: string
  /** Start with a copy of this thread. */
  forkId?: string
}

export interface CodexSession {
  /** Resolves with the thread's id once its terminal can open it; rejects with a reason to act on. */
  readonly ready: Promise<string>
  /** Ask its server something about any session. Undefined while it starts and once it is lost. */
  readonly ask: CodexAsk | undefined
  /** Stop the turn that runs; nothing when none does. */
  interrupt(): Promise<void>
  /** Send the operator's answer to a request, unless it is settled or gone. */
  answer(
    requestId: string,
    answer: ApprovalAnswer
  ): 'allowed' | 'denied' | 'expired' | 'already-settled'
  /** Whether Codex runs Harnu's guard hook before each call of this thread. Asks Codex; never rejects. */
  toolGate(): Promise<ToolGateReading>
  /**
   * Start a turn with `text` on `threadId`, as if the operator had sent it, when the terminal is on that
   * thread and it is idle. `id` marks the text for Codex, so an answer that is lost can be looked up:
   * the text never goes out twice. What the operator has typed and not sent stays as it is.
   */
  say(threadId: string, text: string, id: string): Promise<Said>
  /**
   * Close the connection and let go of the server, also while the session starts (`ready` then
   * rejects). Resolves when the server is gone. A session that fails to start closes itself.
   */
  close(): Promise<void>
}

/**
 * `not-now`: Codex was not told. `unsure`: it may have the text, and could not say so. `refused`: it
 * answered with an error.
 */
export type Said = 'said' | 'not-now' | 'unsure' | 'refused'

/** How many of a thread's last turns are searched for a text whose answer was lost. */
const TURNS_SEARCHED = 3

/** Connections in a row that may drop while the session joins its thread again. */
const MAX_REJOINS = 5

/** After a look that left something open, Harnu looks again by itself: the operator may be typing there. */
const LOOK_AGAIN_MS = 5_000

/** What Codex can say before a session's id is known; its server serves this one session. */
const MAX_HELD = 512

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err))

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {}

const noTokensYet = (head: { ref: SessionRef; at: number }): AdapterEvent => ({
  ...head,
  type: 'telemetry.updated',
  telemetry: { sessionTokens: 0 }
})

const readOnlyHolds = (head: { ref: SessionRef; at: number }): AdapterEvent => ({
  ...head,
  type: 'session.metadata.updated',
  metadata: { readOnly: 'holds' }
})

/** Codex lets one server write a thread. The daemon of a plain `codex` keeps it after a quit (L7). */
const HAS_A_WRITER = /already has an active writer/
const OPEN_ELSEWHERE =
  'Codex CLI has this session open in another terminal, or had it until about a minute ago. ' +
  'Quit it there, wait a minute, and open it again.'

/**
 * The conversations opened in the terminal that Harnu gives its settings: those of `/new` and `/clear`,
 * which have only what Codex's config says, and those that were there before, which have what they were
 * saved with. Codex saves the change with the conversation (the operator's decision of 2026-12-31). A copy
 * keeps its source's.
 */
const GETS_SETTINGS: ReadonlySet<OpenedThread['kind']> = new Set(['new', 'earlier'])

/** Harnu's settings for one conversation. `sent` until Codex answers. */
interface Given {
  state: 'sent' | 'taken' | 'refused'
  /** Never rejects. */
  done: Promise<void>
  /** Nothing can run in the conversation. */
  shut?: true
}

interface SendOptions {
  /** Say nothing of a refusal: it was said before. */
  quiet?: boolean
}

/** One that Codex refused, or the lost connection took with it, is sent again. */
const stillGiven = (given: Given | undefined): Given | undefined =>
  given?.state === 'refused' ? undefined : given

const isActive = (status: unknown): boolean => obj(status).type === 'active'

/** Pages of the server's open threads. A session has a few. */
const MAX_PAGES = 20

const closedEarly = (): Error => new Error('The session was closed while it started.')

/** Run one step; its failure says what did not work, in words for the operator. */
async function step<T>(sentence: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    throw new Error(`${sentence} (${reason(err)})`, { cause: err })
  }
}

/** Why a session cannot open, when its requests do not go to the operator. */
function notAsked(answer: unknown, auto: boolean): string | undefined {
  switch (whoAnswers(answer)) {
    case 'operator':
      return undefined
    case 'unsaid':
      return 'It did not say who answers its requests, so Harnu cannot tell that they come to you.'
    // The company's managed settings can choose the reviewer over what Harnu sends.
    case 'model':
      if (auto) return undefined
      return 'Its settings have a model answer its requests in your place, and Harnu’s choice did not change that. Settings your organization manages can do this.'
  }
}

/** `auto`: a model may answer them. */
function mustAskOperator(sentence: string, answer: unknown, auto = false): void {
  const why = notAsked(answer, auto)
  if (why) throw new Error(`${sentence} ${why}`)
}

/** What is known of a thread before it is opened again: `blank` is one without a turn. */
interface Was {
  blank: boolean
  /** Its last turn. */
  last: unknown
  sandbox: SandboxToKeep | undefined
  /** Nobody can say what it may do, so it is opened read-only. Why: it has no turn, or the notes cannot be read. */
  unknown?: 'blank' | 'unreadable'
  /** It goes on in the read-only sandbox Codex saved, not in the profile, and its note says so still. */
  apart?: boolean
}

/** Where a session of this posture may write, when Harnu chose that. */
const writesOf = (posture: LaunchRequest['posture']): Writes | undefined =>
  posture === 'read-only' ? 'none' : posture === 'ask' ? 'ask' : undefined

/** The same, of a conversation whose sandbox was noted. */
const writesIn = ({ writableRoots, networkAccess }: NonNullable<SandboxToKeep>): Writes =>
  networkAccess === true || (Array.isArray(writableRoots) && writableRoots.length > 0)
    ? 'ask'
    : 'folder'

/** What one gets that had a sandbox nobody knows: the least that `workspace-write` is. */
const FOLDER_ONLY: NonNullable<SandboxToKeep> = {
  type: 'workspaceWrite',
  writableRoots: [],
  networkAccess: false
}

/** Such a note says nothing more: Codex had no sandbox that writes, and not full access either. */
const startedReadOnly = (sandbox: NonNullable<SandboxToKeep>): boolean =>
  Object.keys(sandbox).length === 1

/** The conversation of an agent in which a model is to answer. `failed`: none does, from the start or since. */
interface AgentsThread {
  id: string
  failed?: 'no-reviewer' | 'auto-failed'
}

interface ThreadAnswer {
  thread?: { id?: unknown; status?: unknown; parentThreadId?: unknown; forkedFromId?: unknown }
  approvalPolicy?: unknown
  sandbox?: unknown
  activePermissionProfile?: unknown
  runtimeWorkspaceRoots?: unknown
  approvalsReviewer?: unknown
}

interface TurnsAnswer {
  data?: Array<{
    id?: unknown
    startedAt?: unknown
    items?: Array<{ type?: unknown; clientId?: unknown }>
  }>
}

export function openCodexSession(
  deps: CodexSessionDeps,
  { bin, socketPath, req, resumeId, forkId }: CodexSessionOpen
): CodexSession {
  const now = deps.now ?? Date.now
  const row = req.harnuSessionId
  const key = codexServerKey(row)

  /** The thread its terminal shows. */
  let threadId: string | undefined
  /** The workspace roots of its last turn, once Codex has answered. */
  let roots: Promise<unknown> | undefined
  /** Set once the session is told; until then what Codex says is held. */
  let fold: ThreadFold | undefined
  let held: Array<() => void> = []
  /** The session said it is lost, or was let go: nothing more is told. */
  let silent = false
  let closing: Promise<void> | undefined
  let droppedRejoins = 0
  /** Whether what the session may do was chosen when it was started, and not left to the config. */
  let chosen = req.posture !== undefined
  /** What holds the thread Harnu opened to the operator's permission profile, where that hides files. */
  let bound: { id?: string; to: HeldProfile; config: Record<string, unknown> } | undefined
  /** Whether Harnu hears all of the thread: its items, tokens and requests, not only its state. */
  let joined: 'yes' | 'no' | 'joining' = 'yes'
  /** The last turn of a session that is opened again, from before that. */
  let lastBefore: unknown
  /** The connection is back, and what the thread does by now is not known yet. */
  let rejoining = false
  /** Whether the thread is one the terminal made, by `/new` or `/fork`. */
  let startedHere = false
  /** The name Harnu gave a thread of `/new`, until its first prompt or the operator gives a better one. */
  let givenName: string | undefined
  let statusesHeard = 0
  let auto: AgentsThread | undefined
  let handingOver = false
  /** What was last told of the guard hook. */
  let gated = false
  /** Whether this thread is to have Harnu's settings, and those it was sent. */
  let getsSettings = false
  let openedAs: OpenedThread['kind'] = 'new'
  let given: Given | undefined
  /** Where the terminal was before the copy it just made, and what that one got of Harnu. */
  let copiedFrom: { id: string; given: Given } | undefined
  /** A turn of this thread began in a gap, and nobody looked yet who reviewed it. */
  let beganUnseen = false
  /** Whether a turn of this thread runs, as far as Harnu heard. */
  let busy = false
  /** It began while Harnu's settings were under way, and nobody looked yet who reviews it. */
  let beganEarly = false
  /**
   * Read-only by its posture, or, opened again or copied without one, by what Codex kept. What its
   * terminal opens stays read-only then.
   */
  let readOnly = req.posture === 'read-only'
  /** An agent started it, and nobody opened it since. */
  const ofAgent = req.unattended === true
  /** Other threads that wait for the operator. Codex sends a subagent's request once, not after a gap. */
  const askingElsewhere = new Set<string>()
  /** thread → how often Codex told its status since the connection came: an answer asked for before is older. */
  const statusesOf = new Map<unknown, number>()
  /** Called when a turn of the thread the terminal opened begins: nothing waits for the settings then. */
  let turnBegan: () => void = () => {}
  /** What the row was last told. A session opens with the operator answering, in its own sandbox. */
  let told: Required<
    Pick<SessionMetadata, 'requestsAnsweredBy' | 'readOnly' | 'requestsSeen' | 'readOnlySoFar'>
  > = {
    requestsAnsweredBy: 'operator',
    readOnly: 'holds',
    requestsSeen: 'all',
    readOnlySoFar: 'held'
  }
  /** When the connection was lost, until Harnu knows what it missed since. */
  let lostAt: number | undefined
  /** Codex did not say all of what was missed: Harnu asks again, at once when a thread or a message gives cause. */
  let inDoubt = false
  let nextLook: NodeJS.Timeout | undefined
  /** Those Codex could not describe, which got what {@link settingsOfUnread} says. */
  const unread = new Map<string, Given>()
  /** The app knows that the terminal left the row's thread. */
  let toldLeft = false
  /** When the terminal was last seen on the row's thread, in ms. */
  let seenAt = 0
  /** Threads opened in a gap, with Harnu's settings: the terminal may show one of them. */
  const waiting = new Map<string, { thread: MissedThread; given: Given; began?: number }>()
  /** Running ones the row did not go to, as Codex did not say when their turn began: looked at again. */
  const untimed = new Map<string, { thread: MissedThread; given: Given | undefined }>()
  /** Threads heard to start work while Harnu looks for what it missed. */
  let startedMeanwhile: Set<string> | undefined
  let acquired: Promise<unknown> = Promise.resolve()

  /** Now, or once the session is told. */
  const onceTold = (run: () => void): void => {
    if (fold) run()
    else if (held.length < MAX_HELD) held.push(run)
  }

  const tell = (events: AdapterEvent[]): void => {
    if (!silent) for (const e of events) deps.emit(e)
  }

  const client: CodexRpcClient = createCodexRpcClient({
    socketPath,
    ...(deps.openSocket ? { openSocket: deps.openSocket } : {}),
    ...(deps.requestTimeoutMs !== undefined ? { requestTimeoutMs: deps.requestTimeoutMs } : {}),
    ...(deps.reconnectDelaysMs ? { reconnectDelaysMs: deps.reconnectDelaysMs } : {}),
    log: deps.log,
    handshake: codexHandshake(deps.clientVersion),
    onNotification: (n) => onceTold(() => heard(n)),
    onServerRequest: (r) => onceTold(() => void approvals.asked(r)),
    onLost() {
      // Before the session is told there is no terminal yet, so nothing is missed.
      if (fold) lostAt ??= now()
      inDoubt = false
      askingElsewhere.clear()
      statusesOf.clear()
      approvals.lost()
      follow.lost()
    },
    onState(change) {
      if (change === 'gave-up') lost('blind')
      else if (change === 'reconnected') {
        void rejoin()
        void lookForMissed()
      }
    }
  })

  const approvals = createSessionApprovals({
    own: () => ({
      threadId: threadId as string,
      ref: { harnuSessionId: row, nativeId: threadId as string }
    }),
    cwd: req.cwd,
    async parentOf(id) {
      const { thread } = await client.request<ThreadAnswer>('thread/read', { threadId: id })
      const parent = thread?.parentThreadId
      return typeof parent === 'string' ? parent : null
    },
    // A subagent keeps the ones it was started with, which nobody tells.
    rootsOf: async (id) => (id === threadId ? roots : undefined),
    respond: (request, result) => client.respond(request, result),
    emit: tell,
    asking: (on) => fold && tell(fold.asking(on)),
    now
  })

  const follow = createThreadFollow({
    current: () => threadId as string,
    async read(id) {
      const before = statusesOf.get(id)
      const thread = (await client.request<ThreadAnswer>('thread/read', { threadId: id }))?.thread
      if (thread?.parentThreadId && statusesOf.get(id) === before) noteAsking(id, thread.status)
      return thread
    },
    opened: (thread) => {
      waiting.clear()
      for (const id of untimed.keys()) follow.claim(id)
      untimed.clear()
      if (inDoubt) lostAt = undefined
      inDoubt = false
      moveTo(thread)
    }
  })

  function heard(n: CodexNotification): void {
    if (fold) tell(fold.fold(n))
    approvals.note(n)
    follow.note(n)
    const p = obj(n.params)
    // A subagent has the same model. One the operator gave a conversation of their own is theirs.
    if (auto && reviewFailed(n) && (p.threadId !== threadId || auto.id === threadId)) {
      void handOver(auto)
    }
    if (n.method === 'thread/status/changed') {
      statusesOf.set(p.threadId, (statusesOf.get(p.threadId) ?? 0) + 1)
      noteAsking(p.threadId, p.status)
      if (isActive(p.status)) startsWork(p.threadId)
      else stopsWork(p.threadId)
    }
    if (p.threadId !== threadId) return
    if (n.method === 'turn/started') {
      turnBegan()
      copiedFrom = undefined
      if (joined === 'yes') void lookAtSettings().then(() => giveSettings(true))
    } else if (n.method === 'turn/completed') {
      busy = false
      if (isWatched()) void lookAtSettings().then(() => giveSettings(true))
    } else if (n.method === 'thread/status/changed') {
      statusesHeard++
      if (!busy && isActive(p.status)) {
        beganEarly = given?.state === 'sent'
        seenAt = now()
      }
      busy = isActive(p.status)
      if (busy) turnBegan()
      if (busy && joined === 'no') void join()
    } else if (n.method === 'thread/archived' && copiedFrom) {
      // The terminal took its `/fork` back: the copy may do something else than its source. It stayed there.
      const { id, given } = copiedFrom
      moveTo({ id, kind: 'earlier', status: undefined }, { given })
    } else if (n.method === 'thread/name/updated') {
      if (p.threadName !== givenName) givenName = undefined
    } else if (n.method === 'item/started' && obj(p.item).type === 'userMessage') {
      nameByPrompt(obj(p.item).content)
    }
    if (n.method === 'turn/started' || n.method === 'turn/completed') void toolGate()
  }

  function noteAsking(id: unknown, status: unknown): void {
    if (typeof id !== 'string') return
    if (id !== threadId && needsOperator(status)) askingElsewhere.add(id)
    else askingElsewhere.delete(id)
  }

  /** The model could not answer: from the next turn on the operator does. */
  async function handOver(of: AgentsThread): Promise<void> {
    const { id } = of
    // After it failed there can be a model again only by the operator's choice.
    if (handingOver || (of.failed && told.requestsAnsweredBy !== 'model')) return
    handingOver = true
    try {
      await updateThreadSettings({ ...deps, socketPath }, id, ASKED)
      of.failed = 'auto-failed'
      if (fold && id === threadId) tellWhat({ requestsAnsweredBy: 'auto-failed' })
      if (silent || !deps.firstTime(id, 'review-failed')) return
      await deps.notice?.({
        folderPath: req.cwd,
        sessionId: row,
        kind: 'warning',
        title: 'Codex CLI could not check what a session asked for',
        description:
          'The model that answers for you did not respond, so Codex CLI refused the request. You answer this session’s requests from its next turn on.',
        titleKey: 'clients.notice.reviewFailedTitle',
        descriptionKey: 'clients.notice.reviewFailedDescription',
        params: { client: 'Codex CLI' }
      })
    } catch (err) {
      if (!silent) deps.log.warn(`[codex] a model could not answer a request: ${reason(err)}`)
    } finally {
      handingOver = false
    }
  }

  /** From the start the operator answers in a session an agent started: nothing was refused. */
  async function tellNoReviewer(): Promise<void> {
    try {
      await deps.notice?.({
        folderPath: req.cwd,
        sessionId: row,
        kind: 'warning',
        title: 'No model can answer for a Codex CLI session',
        description:
          'An agent or an automation started it, and a model was to answer its requests. Codex CLI has none for it, so you answer them.',
        titleKey: 'clients.notice.noReviewerTitle',
        descriptionKey: 'clients.notice.noReviewerDescription',
        params: { client: 'Codex CLI' }
      })
    } catch (err) {
      deps.log.warn(`[codex] could not tell that the operator answers: ${reason(err)}`)
    }
  }

  function tellGate(on: boolean): void {
    if (on === gated || threadId === undefined) return
    gated = on
    const ref = { harnuSessionId: row, nativeId: threadId }
    const metadata = { toolCallGate: on ? ('per-call' as const) : ('none' as const) }
    tell([{ ref, at: now(), type: 'session.metadata.updated', metadata }])
  }

  /**
   * Codex tells nobody when the operator trusts a hook or switches it off, so this is asked: when the
   * session starts, around each turn, and whenever Harnu is about to rely on it.
   */
  async function toolGate(): Promise<ToolGateReading> {
    const of = fold
    if (!of || silent) return { on: false, why: GUARD_OFF.closed }
    if (deps.guardDir === undefined) return { on: false, why: GUARD_OFF.absent }
    const trust = await client.request('hooks/list', { threadId }).then(
      (answer) => readGuardTrust(answer, deps.guardDir as string),
      () => 'unknown' as const
    )
    if (fold !== of || silent) return { on: false, why: GUARD_OFF.closed }
    tellGate(trust === 'trusted')
    return trust === 'trusted' ? { on: true } : { on: false, why: GUARD_OFF[trust] }
  }

  /** Only the terminal starts a turn in a thread the operator opened: it shows this one. */
  function startsWork(id: unknown): void {
    if (typeof id !== 'string') return
    startedMeanwhile?.add(id)
    if (!goesOnIn(id) && id !== threadId) lookAgain([id])
  }

  /** A running one the row did not go to is over: the next turn there is one Harnu hears begin. */
  function stopsWork(id: unknown): void {
    const ran = untimed.get(id as string)
    if (!ran?.given) return
    untimed.delete(ran.thread.id)
    // What was heard of it before, such as a question, was no new turn.
    startedMeanwhile?.delete(ran.thread.id)
    follow.claim(ran.thread.id)
    waiting.set(ran.thread.id, { thread: ran.thread, given: ran.given })
  }

  /** The row goes to a thread that was found in a gap. False when it is none of them. */
  function goesOnIn(id: string): boolean {
    const missed = waiting.get(id)
    if (!missed) return false
    // The others may be next. This one can go on telling of itself after the terminal has left it.
    waiting.delete(id)
    moveTo({ ...missed.thread, status: { type: 'active' } }, { given: missed.given })
    return true
  }

  /** Codex counts in seconds. */
  const inSeconds = (ms: number): number => Math.floor(ms / 1000) * 1000

  /** `started`: threads that were heard to start work. */
  function lookAgain(started: string[] = []): void {
    if (inDoubt) void lookForMissed(started)
  }

  /**
   * The terminal shows another thread now. `gap`: Harnu found it after a lost connection, with the
   * settings it sent already, if any, and when it was last seen to work.
   */
  function moveTo(
    { id, kind, status, used = false }: OpenedThread & Partial<MissedThread>,
    gap?: { given?: Given; began?: number }
  ): void {
    if (silent || !fold || threadId === undefined || id === threadId) return
    if (!deps.moveThread(id)) {
      deps.log.warn('[codex] a terminal opened a session that another row runs')
      return
    }
    approvals.drop()
    askingElsewhere.clear()
    // The hook is in the config of the thread Harnu opened, not of this one.
    tellGate(false)
    approvals.isRoot(threadId)
    approvals.isRoot(id)
    const none: Given = { state: 'taken', done: Promise.resolve() }
    copiedFrom = kind === 'forked' && !gap ? { id: threadId, given: given ?? none } : undefined
    threadId = id
    roots = undefined
    toldLeft = false
    seenAt = gap?.began ?? now()
    const ref = { harnuSessionId: row, nativeId: id }
    const head = { ref, at: now() }
    const isNew = kind === 'new' && !used
    fold = createThreadFold({ ref, threadId: id, now, usedBefore: !isNew })
    tell([
      {
        ...head,
        type: 'identity.bound',
        harnuSessionId: row,
        nativeId: id,
        ...(isNew && !isActive(status) ? { blank: true as const } : {})
      },
      ...fold.status(status),
      ...(isNew ? [noTokensYet(head)] : [])
    ])
    joined = 'no'
    droppedRejoins = 0
    busy = isActive(status)
    startedHere = kind !== 'earlier'
    // One that has a turn can be joined as it is, and Codex names it by its prompt.
    givenName = isNew && !busy ? threadName({ ...req, prompt: undefined }) : undefined
    if (!gap) tellWhat({ requestsSeen: 'all', readOnlySoFar: 'held' })
    getsSettings = gap !== undefined || GETS_SETTINGS.has(kind) || ofAgent
    openedAs = kind
    given = stillGiven(gap?.given)
    beganUnseen = gap !== undefined && !given
    beganEarly = busy && given?.state === 'sent'
    // A turn keeps who reviewed it when it began: first Harnu looks at who that is.
    if (!busy && !beganUnseen) giveSettings()
    void join()
    void toolGate()
  }

  /** Harnu's settings for the thread the terminal shows, once. `again`: also when Codex refused them. */
  function giveSettings(again = false): void {
    if (silent || !getsSettings || (again ? stillGiven(given) : given)) return
    const of = fold
    given = sendSettings(threadId as string, openedAs)
    void given.done.then(() => {
      if (fold === of && !silent && joined === 'yes' && !busy && isWatched()) void lookAtSettings()
    })
  }

  /** Without them the session goes on, as Codex has it. */
  function sendSettings(
    id: string,
    kind: OpenedThread['kind'] | 'unread',
    { quiet = false }: SendOptions = {}
  ): Given {
    const sent: Given = { state: 'sent', done: Promise.resolve() }
    const send = async (): Promise<void> => {
      const { settings, shut } = await settingsFor(id, kind)
      await updateThreadSettings({ ...deps, socketPath }, id, settings)
      if (shut) sent.shut = true
      sent.state = 'taken'
      if (!shut) return
      await noteOrTell(id, shut)
      if (deps.firstTime(id, 'shut')) void tellShut()
    }
    sent.done = send().catch((err: unknown) => {
      sent.state = 'refused'
      if (!silent && !quiet) {
        deps.log.warn(`[codex] could not give a thread its settings: ${reason(err)}`)
      }
    })
    return sent
  }

  /**
   * What a conversation the terminal opened gets. Where that names a sandbox, a profile's list of what may
   * be read would go with it, and what Codex's config says for one thread cannot be given later. So with
   * such a list, or one Harnu cannot read, nothing runs in the conversation: `shut`, as Harnu notes it.
   */
  async function settingsFor(
    id: string,
    kind: OpenedThread['kind'] | 'unread'
  ): Promise<{ settings: Record<string, unknown>; shut?: HeldProfile }> {
    const posture = readOnly ? 'read-only' : req.posture
    let settings =
      kind === 'unread'
        ? settingsOfUnread(posture)
        : ofAgent && !readOnly
          ? openedByHand(kind)
          : settingsOfNew(posture)
    let writes: Writes | undefined
    if ('sandboxPolicy' in settings) writes = posture === 'read-only' ? 'none' : 'folder'
    else if (kind === 'earlier' && (await wasReadOnly(id))) {
      writes = 'none'
      settings = settingsOfNew('read-only')
    }
    if (writes === undefined) return { settings }
    let limit: ReadLimit | undefined
    try {
      limit = await readLimitOf(client.request('config/read', configReadParams(req)))
      if (limit?.hides !== 'listed') return { settings }
    } catch (err) {
      if (!(err instanceof UnknownReadLimit)) throw err
    }
    return {
      settings: shutSettings(settings),
      shut: { type: 'profile', ...(limit ? { profile: limit.profile } : {}), writes }
    }
  }

  /**
   * Whether Harnu held this one to read only by its profile. Codex saved it with the profile alone, which
   * can write. Not when the operator gave it something else in a terminal since. While the notes cannot be
   * read, one in a profile may have been such a one.
   */
  async function wasReadOnly(id: string): Promise<boolean> {
    const noted = await deps.saved.of(id)
    const unreadable = noted === 'unreadable'
    if (!unreadable && (!isHeldProfile(noted) || noted.writes !== 'none')) return false
    const answer = await resumeThread(id).catch((err: unknown) => {
      if (wasDropped(err)) throw err
      return undefined
    })
    if (!answer) return true
    const profile = profileOf(answer)
    return canWrite(answer) && (unreadable ? profile !== undefined : profile === noted.profile)
  }

  const readLimitOf = (config: Promise<unknown>): Promise<ReadLimit | undefined> =>
    askReadLimit(config, () => client.request('configRequirements/read', {}))

  async function warnOperator(
    words: Pick<AdapterNotice, 'title' | 'description' | 'titleKey' | 'descriptionKey'>
  ): Promise<void> {
    try {
      await deps.notice?.({
        folderPath: req.cwd,
        sessionId: row,
        kind: 'warning',
        ...words,
        params: { client: 'Codex CLI' }
      })
    } catch (err) {
      deps.log.warn(`[codex] could not tell the operator "${words.title}": ${reason(err)}`)
    }
  }

  const tellShut = (): Promise<void> =>
    warnOperator({
      title: 'Codex CLI can run nothing in a conversation opened in its terminal',
      description:
        'Your permission profile lists what Codex CLI may read. In a session with limits, a conversation opened in the terminal cannot keep that list. Start a New session instead.',
      titleKey: 'clients.notice.shutTitle',
      descriptionKey: 'clients.notice.shutDescription'
    })

  /** Of a session that goes on without a note, which a later one may still write. */
  async function noteOrTell(...args: Parameters<SavedSettings['add']>): Promise<void> {
    if ((await deps.saved.add(...args)) || !deps.firstTime(args[0], 'not-noted')) return
    void warnOperator({
      title: 'Harnu could not write down what a Codex CLI session may do',
      description:
        'Harnu could not save it in its data folder and may not know it after you quit Harnu. Check that the disk is not full.',
      titleKey: 'clients.notice.notNotedTitle',
      descriptionKey: 'clients.notice.notNotedDescription'
    })
  }

  /**
   * What the terminal opened while the connection was down. Every thread of the operator's gets Harnu's
   * settings; which one the terminal shows, Codex does not say. The one whose turn began last in the gap
   * is taken for it, one that runs before one whose turn is over when Codex does not say when it began, and
   * otherwise the row stays until one of them starts to work. What Codex does not
   * say of one keeps nothing from the others, and is asked again: {@link lookAgain}. Such a one still gets
   * the operator to answer, unless it is known to be a subagent. One that Codex refuses the settings for
   * is in doubt too, until it takes them: a model can answer there. `quiet`: a look nothing gave cause for.
   */
  async function lookForMissed(started: string[] = [], quiet = false): Promise<void> {
    const since = lostAt
    if (silent || !fold || since === undefined) return
    const of = fold
    const active = (startedMeanwhile = new Set(started))
    clearTimeout(nextLook)
    inDoubt = false
    let unsure = false
    const unsaid = (err: unknown): void => {
      if (wasDropped(err)) throw err
      unsure = true
      if (!silent && !quiet) {
        deps.log.warn(`[codex] could not see all its terminal opened meanwhile: ${reason(err)}`)
      }
    }
    try {
      const had = new Map(waiting)
      const open = await openThreads().catch((err: unknown) => {
        unsaid(err)
        return [...active]
      })
      const seen = await follow.missed(open, since, new Set(had.keys()))
      if (silent) return
      unsure ||= seen.unsaid.length > 0
      for (const id of seen.unsaid) {
        if (approvals.isChild(id) || follow.isSubagent(id)) continue
        if (stillGiven(had.get(id)?.given ?? untimed.get(id)?.given ?? unread.get(id))) continue
        unread.set(id, sendSettings(id, 'unread', { quiet }))
      }
      const found = await Promise.all(
        seen.threads.map(async (thread) => {
          const { id } = thread
          const before = stillGiven(had.get(id)?.given ?? untimed.get(id)?.given ?? unread.get(id))
          let timed = true
          const began = await beganSince(thread, since, active).catch((err: unknown) => {
            unsaid(err)
            timed = false
            return isActive(thread.status) || active.has(id) ? inSeconds(since) : undefined
          })
          // In an agent's session one of `/new` gets limits, which what it got unread does not name.
          const sends = before ? ofAgent && before === unread.get(id) : began === undefined
          return {
            thread,
            began,
            timed,
            given: sends ? sendSettings(id, thread.kind, { quiet }) : before
          }
        })
      )
      if (silent) return
      // A move that was heard meanwhile says better where the terminal is.
      const stays = fold === of
      inDoubt = unsure && stays
      if (!inDoubt) lostAt = undefined
      const missed = found.filter(({ thread: { id } }) =>
        had.has(id) ? waiting.has(id) : follow.claim(id)
      )
      const worked = missed
        .filter((f) => f.began !== undefined)
        .sort(
          // One whose turn is known to have begun in the gap comes before one of which Codex said nothing.
          (a, b) => (b.began as number) - (a.began as number) || Number(b.timed) - Number(a.timed)
        )
      // One that runs, though nobody knows since when, comes before one whose turn is over.
      const runs = worked.findIndex((f) => !f.timed && isActive(f.thread.status))
      if (runs > 0 && !isActive(worked[0].thread.status)) worked.unshift(...worked.splice(runs, 1))
      // The row's own thread can have worked since. What an earlier look weighed already says nothing new.
      const isLater = ({ thread: { id }, began = 0, timed }: (typeof worked)[number]): boolean =>
        began >= inSeconds(seenAt) && began !== had.get(id)?.began && (timed || !untimed.has(id))
      const last = stays && worked[0] && isLater(worked[0]) ? worked.shift() : undefined
      if (last) {
        waiting.delete(last.thread.id)
        moveTo(last.thread, { given: last.given, began: last.timed ? last.began : now() })
      } else if (stays && !unsure && missed.some((f) => !untimed.has(f.thread.id))) {
        // The session may have lost Harnu's tools there. In doubt a message waits, so Harnu asks again.
        tellLeft()
      }
      const unasked = worked.filter((f) => !f.given)
      for (const f of unasked) f.given = sendSettings(f.thread.id, f.thread.kind, { quiet })
      // Of a thread the row does not go to, nobody looks who answered.
      if (unsure || unasked.length > 0) tellUnseen()
      for (const f of missed) untimed.delete(f.thread.id)
      if (!stays) return
      for (const f of missed) {
        const { thread, given: sent, timed } = f
        if (f === last) continue
        // One that works while the row goes to a later one was left by the terminal.
        if (!isActive(thread.status)) {
          const began = timed ? f.began : undefined
          if (sent) waiting.set(thread.id, { thread, given: sent, began })
        } else if (!timed) {
          follow.unclaim(thread.id)
          untimed.set(thread.id, { thread, given: sent })
        }
      }
      for (const id of active) goesOnIn(id)
      const shown = fold
      await Promise.all(found.map((f) => f.given?.done))
      // A later look, or a move that was heard, has its own answer.
      if (silent || startedMeanwhile !== active || fold !== shown) return
      if (found.some((f) => f.given?.state === 'refused')) {
        inDoubt = true
        lostAt ??= since
        tellUnseen()
      }
    } catch (err) {
      // The next connection looks again, from the first loss on.
      if (silent || wasDropped(err)) return
      inDoubt = true
      if (!quiet) {
        deps.log.warn(`[codex] the look for what its terminal opened failed: ${reason(err)}`)
      }
      tellUnseen()
    } finally {
      if (startedMeanwhile === active) startedMeanwhile = undefined
    }
    const again = [...active].filter((id) => !started.includes(id) && id !== threadId)
    if (again.length > 0) return lookAgain(again)
    if (!inDoubt || silent) return
    nextLook = setTimeout(
      () => inDoubt && void lookForMissed([], true),
      deps.lookAgainMs ?? LOOK_AGAIN_MS
    )
    nextLook.unref()
  }

  /** Every thread the server has open. */
  async function openThreads(): Promise<string[]> {
    const ids: string[] = []
    let cursor: unknown
    for (let page = 0; page < MAX_PAGES; page++) {
      const answer = await client.request<{ data?: unknown; nextCursor?: unknown }>(
        'thread/loaded/list',
        cursor === undefined ? {} : { cursor }
      )
      if (!Array.isArray(answer?.data)) throw new Error('its answer has no list')
      ids.push(...answer.data.map(String))
      cursor = answer.nextCursor ?? undefined
      if (cursor === undefined) return ids
    }
    throw new Error('its list has no end')
  }

  /** When a turn of it began in the gap, in ms; undefined when none did. */
  async function beganSince(
    thread: MissedThread,
    since: number,
    active: ReadonlySet<string>
  ): Promise<number | undefined> {
    const works = isActive(thread.status) || active.has(thread.id)
    if (!works && !thread.used) return undefined
    const at = (await lastTurn(thread.id))?.startedAt
    if (typeof at === 'number' && at * 1000 >= inSeconds(since)) return at * 1000
    return works ? now() : undefined
  }

  /** Whether its last turn began in the gap, or Codex does not say when. */
  async function ranSince(id: string, since: number): Promise<boolean> {
    try {
      const last = await lastTurn(id)
      const at = last?.startedAt
      return last !== undefined && !(typeof at === 'number' && at * 1000 < inSeconds(since))
    } catch (err) {
      if (wasDropped(err)) throw err
      return true
    }
  }

  /**
   * The operator can hand their requests to a model in the terminal ("Approve for me"), and Codex tells
   * no other client. Its answer to a `thread/resume` says it, so Harnu asks when a turn starts. It only
   * looks: what the operator chose there stays. After a warning, or while a model answers, it asks when
   * the turn ends too: a turn keeps who reviewed it when it began, whatever the answer says meanwhile.
   */
  async function lookAtSettings(): Promise<void> {
    const of = fold
    try {
      const answer = await resumeThread(threadId as string)
      if (fold === of) readSettings(answer)
    } catch (err) {
      if (!silent) deps.log.warn(`[codex] could not read a thread's settings: ${reason(err)}`)
    }
  }

  const modelAnswers = (): boolean =>
    told.requestsAnsweredBy === 'model' || told.requestsAnsweredBy === 'auto'
  const isWatched = (): boolean => modelAnswers() || told.readOnly === 'can-write'

  /**
   * Tell the row what an answer of Codex changes. One that leaves something out is no promise of it.
   * `midTurn`: a turn may have begun before what the answer says, so a warning stays until it ends.
   */
  function readSettings(answer: ThreadAnswer, midTurn = false): void {
    const model = whoAnswers(answer) !== 'operator'
    const wide = readOnly && !given?.shut && canWrite(answer)
    const keeps = midTurn && isWatched()
    if (!keeps || model || wide) {
      tellWhat({
        requestsAnsweredBy:
          keeps && !model && modelAnswers() ? told.requestsAnsweredBy : answeredBy(model),
        readOnly: wide || (keeps && told.readOnly === 'can-write') ? 'can-write' : 'holds'
      })
    }
    // A turn went by, or one runs, that began before Harnu's settings were there: what Codex says is what
    // it had. When they were under way, which of the two came first is not known.
    const has = stillGiven(given)
    const without = beganUnseen || (busy && getsSettings && !has)
    const maybe = busy && !!has && (beganEarly || has.state === 'sent')
    tellUnseen({ requests: maybe || (without && model), writes: maybe || (without && wide) })
    beganUnseen = beganEarly = false
  }

  function tellLeft(): void {
    if (toldLeft) return
    toldLeft = true
    const ref = { harnuSessionId: row, nativeId: threadId as string }
    const metadata: SessionMetadata = { terminalLeft: true }
    tell([{ ref, at: now(), type: 'session.metadata.updated', metadata }])
  }

  /** What may have happened where Harnu's settings were not: a model answered, a read-only session wrote. */
  const tellUnseen = ({ requests = true, writes = true } = {}): void =>
    tellWhat({
      ...(requests ? { requestsSeen: 'not-all' as const } : {}),
      ...(writes && readOnly ? { readOnlySoFar: 'maybe-not' as const } : {})
    })

  /** In the conversation an agent started a model is meant to answer, until it fails. */
  function answeredBy(model: boolean): (typeof told)['requestsAnsweredBy'] {
    const here = auto?.id === threadId ? auto : undefined
    if (model) return here && !here.failed ? 'auto' : 'model'
    return here?.failed ?? 'operator'
  }

  function tellWhat(current: Partial<typeof told>): void {
    const changed = Object.entries(current).filter(([k, v]) => told[k as keyof typeof told] !== v)
    if (changed.length === 0) return
    told = { ...told, ...current }
    const ref = { harnuSessionId: row, nativeId: threadId as string }
    const metadata: SessionMetadata = Object.fromEntries(changed)
    tell([{ ref, at: now(), type: 'session.metadata.updated', metadata }])
  }

  /**
   * Hear all of the thread. What fails here is tried again when the thread starts to work. It waits for
   * Harnu's settings, unless a turn begins first: who reviews that one is asked at once.
   */
  async function join(): Promise<void> {
    const of = fold
    const id = threadId as string
    joined = 'joining'
    try {
      if (given && !busy) {
        await Promise.race([given.done, new Promise<void>((resolve) => (turnBegan = resolve))])
      }
      if (fold !== of || silent) return
      await nameNew(id)
      if (fold !== of || silent) return
      const before = statusesHeard
      const early = ofAgent && openedAs === 'new' && given?.state === 'sent' ? given : undefined
      const answer = await resumeThread(id)
      if (fold !== of || silent) return
      joined = 'yes'
      const { thread } = answer
      // What was heard since is newer than the answer.
      if (statusesHeard === before) {
        busy = isActive(thread?.status)
        tell(of!.status(thread?.status))
      }
      readSettings(answer)
      giveSettings(busy)
      const last = (await lastTurn(id))?.id
      if (typeof last === 'string') of!.joinedIn(last)
      // One that nothing runs in is noted already, with the limits it has when it is opened again.
      if (given?.shut) return
      // One that can write in a read-only session is not noted: opened again, it is read-only.
      if (!startedHere || (readOnly && canWrite(answer))) return
      // A turn has Codex save its settings. It saves nothing before the name, so not what Harnu gave the
      // thread either. Harnu's note is for both: Codex never uses a saved `workspace-write` again.
      // An answer from before Harnu's limits says what the config gave it.
      await early?.done
      const has = early?.state === 'taken' ? await resumeThread(id) : answer
      if (fold !== of || silent) return
      if (busy || last !== undefined) await note(has, id)
      else await saveSettings(has, id)
    } catch (err) {
      if (fold !== of || silent) return
      if (joined === 'joining') joined = 'no'
      deps.log.warn(`[codex] could not join a thread its terminal opened: ${reason(err)}`)
      // The next connection looks who answered, and gives them.
      if (wasDropped(err)) return
      if (getsSettings && !stillGiven(given) && (beganUnseen || busy)) tellUnseen()
      giveSettings(busy)
    }
  }

  /** A thread of `/new` can be joined, and opened again later, only once it has a name or a turn. */
  async function nameNew(id: string): Promise<void> {
    if (givenName !== undefined) {
      await client.request('thread/name/set', { threadId: id, name: givenName })
    }
  }

  function nameByPrompt(content: unknown): void {
    if (givenName === undefined) return
    const prompt = (Array.isArray(content) ? content : [])
      .flatMap((c) => (typeof obj(c).text === 'string' ? [obj(c).text] : []))
      .join('\n')
    const name = threadName({ ...req, prompt })
    const better = name !== givenName
    givenName = undefined
    if (!better) return
    client.request('thread/name/set', { threadId, name }).catch((err: unknown) => {
      if (!silent) deps.log.warn(`[codex] could not name a thread: ${reason(err)}`)
    })
  }

  /** Harnu's own `thread/resume` of a thread of this session. The settings stay the thread's own. */
  async function resumeThread(id: string): Promise<ThreadAnswer> {
    follow.joining(id)
    const asked = client.request<ThreadAnswer>('thread/resume', {
      threadId: id,
      excludeTurns: true
    })
    // Harnu also asks about threads the row is not on, whose folders are not the ones a request here names.
    if (id === threadId) {
      roots = asked.then(
        (answer) => answer?.runtimeWorkspaceRoots,
        () => undefined
      )
    }
    try {
      return (await asked) ?? {}
    } catch (err) {
      follow.notJoined(id)
      throw err
    }
  }

  async function lastTurn(id: string): Promise<{ id?: unknown; startedAt?: unknown } | undefined> {
    const params = { threadId: id, limit: 1 }
    return (await client.request<TurnsAnswer>('thread/turns/list', params))?.data?.[0]
  }

  async function say(id: string, text: string, messageId: string): Promise<Said> {
    // A state of before a lost connection, or of a thread half heard, may hide an open approval.
    if (rejoining || joined !== 'yes' || approvals.pending() || askingElsewhere.size > 0) {
      return 'not-now'
    }
    // The terminal may show another one, which it opened while the connection was down.
    if (lostAt !== undefined || waiting.size > 0) {
      lookAgain()
      return 'not-now'
    }
    if (silent || id !== threadId || !fold?.isIdle()) return 'not-now'
    try {
      await client.request(
        'turn/start',
        { threadId: id, input: [{ type: 'text', text }], clientUserMessageId: messageId },
        { onlyIfReady: true }
      )
      return 'said'
    } catch (err) {
      const code = err instanceof CodexRpcError ? err.code : undefined
      if (code === 'NOT_SENT') return 'not-now'
      if (code === 'RPC_ERROR') return 'refused'
      return (await hasMessage(id, messageId)) ? 'said' : 'unsure'
    }
  }

  /** Whether Codex lists this message of Harnu's. A lost connection is waited for. */
  async function hasMessage(id: string, messageId: string): Promise<boolean> {
    const params = { threadId: id, limit: TURNS_SEARCHED, itemsView: 'full' }
    const answer = await client.request<TurnsAnswer>('thread/turns/list', params).catch(() => null)
    return (answer?.data ?? []).some((turn) =>
      (turn.items ?? []).some((i) => i.type === 'userMessage' && i.clientId === messageId)
    )
  }

  const offExit = deps.servers.onExit((exit) => {
    if (exit.key === key && !exit.expected) lost('ended')
  })

  /**
   * Nobody can say what the thread does now. `blind`: its server and its terminal may go on, and ask
   * without Harnu. Before the session is told, the open itself fails.
   */
  function lost(how: 'ended' | 'blind'): void {
    if (silent || !fold || threadId === undefined) return
    approvals.lost()
    tellGate(false)
    if (how === 'blind') {
      // Nobody limits the next conversation of its terminal.
      tellWhat({ requestsSeen: 'none', ...(readOnly ? { readOnlySoFar: 'maybe-not' } : {}) })
    }
    const head = { ref: { harnuSessionId: row, nativeId: threadId }, at: now() }
    tell([
      { ...head, type: 'provider.error', kind: 'disconnected' },
      { ...head, type: 'state.changed', state: 'unknown' }
    ])
    silent = true
    client.close()
  }

  /** A new connection hears of a thread only after it resumes it. */
  async function rejoin(): Promise<void> {
    if (silent || !fold) return
    const of = fold
    const id = threadId as string
    const since = lostAt
    rejoining = true
    try {
      if (joined !== 'yes') await nameNew(id)
      // Its settings went with the connection, and a turn can have gone by without them.
      if (getsSettings && given?.state !== 'taken' && since !== undefined) {
        beganUnseen ||= await ranSince(id, since)
      }
      const answer = await resumeThread(id)
      droppedRejoins = 0
      rejoining = false
      if (fold !== of || silent) return
      joined = 'yes'
      busy = isActive(answer.thread?.status)
      tell(of.rejoined(answer.thread?.status))
      given = stillGiven(given)
      readSettings(answer, busy)
      giveSettings()
      void checkLastTurn(of, id)
    } catch (err) {
      if (silent) return
      if (fold !== of) {
        rejoining = false
        return
      }
      // Dropped again: the client is already reconnecting, and calls this once more or gives up.
      if (wasDropped(err) && ++droppedRejoins < MAX_REJOINS) return
      deps.log.warn(`[codex] could not join a thread again: ${reason(err)}`)
      lost('blind')
    }
  }

  /** Whether a turn went by unseen: its tokens must not be added to the last one's. */
  async function checkLastTurn(of: ThreadFold, id: string): Promise<void> {
    try {
      const last = (await lastTurn(id))?.id
      if (fold === of) tell(of.lastTurnIs(typeof last === 'string' ? last : undefined))
    } catch (err) {
      // The session goes on; its last turn shows no count, and the next one does.
      if (!silent) deps.log.warn(`[codex] could not read a thread's last turn: ${reason(err)}`)
    }
  }

  function close(): Promise<void> {
    if (!silent) {
      // Its open requests end here: the host keeps rows of a session that is opened again at once. What
      // the session does now is the host's to say, so nothing is told of its state.
      fold = undefined
      approvals.drop()
      silent = true
    }
    closing ??= (async () => {
      offExit()
      client.close()
      // Let go only of what was taken: a release that overtakes its acquire would leave the server.
      await acquired.catch(() => {})
      await deps.servers.release(key, row)
    })()
    return closing
  }

  let configRead: Promise<unknown> | undefined
  /** What Codex's own settings are here, asked once. */
  const ownConfig = (): Promise<unknown> =>
    (configRead ??= client.request('config/read', configReadParams(req)))

  /**
   * The request beside what the operator has in Codex's config: their instructions come before Harnu's,
   * and their own MCP server keeps its name. What is not certain leaves Harnu's out.
   */
  async function keepingOwn(): Promise<ThreadRequest> {
    if (!req.instructions && !req.mcp) return req
    // Its error can quote a line of the config, and the config holds what is not Harnu's to log.
    const config = await ownConfig().catch(() => undefined)
    const registerMcp = req.mcp !== undefined && nameIsFree(config, req.mcp.name)
    if (req.mcp && !registerMcp) {
      deps.log.warn(
        `[codex] left out Harnu’s MCP server: the operator has one named "${req.mcp.name}" in Codex’s config, or Codex could not say`
      )
      // The server has the key in its environment already, and a conversation could read it there.
      req.mcp.leftOut?.()
    }
    const ours = [req.instructions, registerMcp && req.mcp?.instructions]
      .filter(Boolean)
      .join('\n\n')
    const instructions = ours && besideOwn(config, ours)
    if (instructions === undefined) {
      deps.log.warn(
        '[codex] left out Harnu’s instructions: the operator’s own in Codex’s config are not certain'
      )
    }
    return { ...req, instructions, registerMcp }
  }

  /**
   * Have Codex save what a thread was started with, which it does by itself only from the first turn on.
   * Any change saves all of it once the thread has a name, so this names the approval policy the thread has
   * already. Without it the session goes on; opened again before its first turn it is read-only.
   */
  async function saveSettings(answer: ThreadAnswer, id: string): Promise<void> {
    const { approvalPolicy } = answer
    let unsaved = false
    try {
      if (approvalPolicy == null) throw new Error('its answer names no approval policy')
      await updateThreadSettings({ ...deps, socketPath }, id, { approvalPolicy })
    } catch (err) {
      unsaved = true
      if (!silent) deps.log.warn(`[codex] could not save a thread's settings: ${reason(err)}`)
    }
    await note(answer, id, unsaved)
  }

  /**
   * Harnu's own note of what a thread may do, for when it is opened again. One the terminal opened that has
   * the operator's whole profile keeps it: Codex saves its name. A copy made by `/fork` has its source's
   * limits, which Codex does not save.
   */
  async function note(answer: ThreadAnswer, id: string, unsaved = false): Promise<void> {
    const copied = openedAs === 'forked' && id === threadId
    if (bound?.id === id) return noteHeld(id, bound.to, unsaved)
    if (bound && copied) return noteOrTell(id, bound.to)
    const whole = bound !== undefined && profileOf(answer) !== undefined
    const noted = chosen && !whole ? sandboxToKeep(answer) : null
    if (noted || !unsaved) await noteOrTell(id, noted, { unsaved })
  }

  /** Codex saves the profile alone: without the note the session would come back with all it gives. */
  async function noteHeld(id: string, to: HeldProfile, unsaved = false): Promise<void> {
    if (await deps.saved.add(id, to, { unsaved })) return
    throw new Error(
      'Harnu could not write down what this session may do, and would forget it, so it did not open it. Check that the disk is not full, then open the session again.'
    )
  }

  const limitHere = (): Promise<ReadLimit | undefined> =>
    readLimitOf(ownConfig()).catch((err: unknown) => {
      // It opens nothing either way, and says why.
      throw wasDropped(err) ? noSettings() : err
    })

  /**
   * The request with the operator's permission profile in place of a sandbox, where the profile hides files.
   * `select`: put the thread in it, since it may have been opened in another.
   */
  async function hold(
    asked: ThreadRequest,
    writes: Writes | undefined,
    { select = false } = {}
  ): Promise<ThreadRequest> {
    if (writes === undefined) return asked
    const limit = await limitHere()
    if (!limit) return asked
    return holdTo(asked, { type: 'profile', profile: limit.profile, writes }, select)
  }

  async function holdTo(
    asked: ThreadRequest,
    to: HeldProfile & { profile?: string },
    select = false
  ): Promise<ThreadRequest> {
    const { profile = '', writes } = to
    const config = heldTo(await ownConfig(), { profile, writes, cwd: req.cwd })
    bound = { to, config }
    return { ...asked, held: { config, ...(select ? { select: profile } : {}) } }
  }

  /** Before a terminal opens it. `others`: the operator may have chosen another profile in a terminal. */
  function mustHold(answer: ThreadAnswer, { others = false } = {}): void {
    if (!bound) return
    const { to, config } = bound
    if (
      others && profileOf(answer) !== to.profile ? !lostSandbox(answer) : isHeld(answer, to, config)
    )
      return
    throw new Error(
      `Codex CLI could not hold this session to what it may do and to your permission profile "${to.profile}" both, so Harnu did not open it.`
    )
  }

  /**
   * What is sent to open a thread again, or to copy it. One with a turn has its settings saved, and so has
   * one Codex was made to save them of. Of any other nobody can say what it may do, so it may only read, and
   * so may each of which Harnu's note cannot be read.
   */
  async function asItWas(
    asked: ThreadRequest,
    id: string,
    sentence: string
  ): Promise<{ opened: ThreadRequest; was: Was }> {
    const turn = await step(sentence, () => lastTurn(id))
    const blank = turn === undefined
    const last = turn?.id
    const found = await deps.saved.of(id, { blank })
    const noted = found === 'unreadable' ? undefined : found
    const sandbox = isHeldProfile(noted) ? sandboxToKeep({}) : noted
    const was: Was = { blank, last, sandbox }
    if (asked.posture !== undefined) {
      const writes = writesOf(asked.posture)
      return { opened: await hold(asked, writes, { select: true }), was }
    }
    if (isHeldProfile(noted)) return { opened: await asNoted(asked, noted), was }
    if (sandbox) {
      // It was started before the operator had the profile, or by a Harnu that did not know of it. Beside a
      // list of what may be read, the read-only sandbox Codex saved still writes in the temporary folders.
      // So a Read only one is put in the profile, whatever was picked in its terminal since. Beside a `deny`
      // it stays in what Codex saved, and so does its note: the profile can have such a list later.
      const reads = startedReadOnly(sandbox)
      const select = reads && (await limitHere())?.hides === 'listed'
      const opened = await hold(asked, reads ? 'none' : writesIn(sandbox), { select })
      return { opened, was: { ...was, apart: reads && !select } }
    }
    const unknown =
      found === 'unreadable' ? found : blank && noted === undefined ? 'blank' : undefined
    if (!unknown) return { opened: asked, was }
    return {
      opened: await hold({ ...asked, posture: 'read-only' }, 'none', { select: true }),
      was: { ...was, sandbox: sandboxToKeep({}), unknown }
    }
  }

  async function asNoted(asked: ThreadRequest, noted: HeldProfile): Promise<ThreadRequest> {
    const { profile, writes } = noted
    if (profile === undefined) {
      const posture = writes === 'none' ? 'read-only' : 'ask'
      const ownFolderOnly = writes === 'folder'
      return hold({ ...asked, posture, ownFolderOnly }, writes, { select: true })
    }
    try {
      return await holdTo(asked, noted)
    } catch (err) {
      throw new Error(
        `This session has the permission profile "${profile}", which Harnu cannot read in Codex’s config now, so Harnu cannot tell which files it hides from Codex. Put the profile back there to open the session again.`,
        { cause: err }
      )
    }
  }

  const mayStart = (posture: LaunchRequest['posture']): Promise<void> =>
    deps.mayStart({
      cwd: req.cwd,
      posture,
      config: ownConfig,
      configOfUser: () => client.request('config/read', { cwd: '/', includeLayers: true })
    })

  /**
   * Before a terminal opens a thread that was opened again or copied: it has the sandbox it had, and one
   * without a turn is judged as a new one is, by what Codex says it may do.
   */
  async function goesOn(
    answer: ThreadAnswer,
    id: string,
    was: Was,
    asked: ThreadRequest
  ): Promise<ThreadAnswer> {
    const { blank } = was
    // Harnu has no note of it. Codex did save that it asks, and one the operator gave full access does not.
    const narrowed = was.sandbox === undefined && !blank && !bound && lostSandbox(answer)
    const sandbox = narrowed ? FOLDER_ONLY : was.sandbox
    let kept = answer
    mustHold(answer, { others: !asked.held?.select })
    if (!bound && sandbox && lostSandbox(answer)) {
      await step(
        'Codex CLI would open this session with full access, which it did not have, so Harnu did not open it.',
        () =>
          updateThreadSettings({ ...deps, socketPath }, id, { sandboxPolicy: policyOf(sandbox) })
      )
      kept = { ...answer, sandbox }
    }
    if (blank) await mayStart(canWrite(kept) ? 'ask' : 'read-only')
    if (bound && !was.apart) {
      bound.id = id
      await noteHeld(id, bound.to)
    } else if (blank || sandbox !== undefined) await noteOrTell(id, sandbox ?? null)
    chosen = !!sandbox || bound !== undefined
    if (was.unknown) void tellUnknown(was.unknown)
    if (narrowed) void tellNarrowed()
    return kept
  }

  /** Once for a conversation: from here on Harnu has a note of it. */
  const tellUnknown = (why: NonNullable<Was['unknown']>): Promise<void> =>
    warnOperator({
      title: 'A Codex CLI session opened Read only',
      titleKey: 'clients.notice.openedReadOnlyTitle',
      ...(why === 'blank'
        ? {
            description:
              'It has no message yet, and Harnu does not know what it was started with. Change it in its terminal with /permissions.',
            descriptionKey: 'clients.notice.openedReadOnlyDescription'
          }
        : {
            description:
              'Harnu cannot read its notes of what earlier sessions may do, so it does not know what this one was started with. Change it in its terminal with /permissions.',
            descriptionKey: 'clients.notice.notesUnreadableDescription'
          })
    })

  const tellNarrowed = (): Promise<void> =>
    warnOperator({
      title: 'Harnu did not give a Codex CLI session full access',
      description:
        'Your Codex CLI settings give it full access, but the session still asks for approval and Harnu does not know what it was started with. It works in its folder now. Change it in its terminal with /permissions.',
      titleKey: 'clients.notice.fullAccessTakenTitle',
      descriptionKey: 'clients.notice.fullAccessTakenDescription'
    })

  /** A copy has its source's turns and name, so its terminal opens it as it is. */
  async function forkThread(asked: ThreadRequest, fromNativeId: string): Promise<ThreadAnswer> {
    const sentence = 'Codex CLI could not fork this session.'
    const maybeLeft = ' A copy may stay in Codex’s conversations.'
    const { opened, was } = await asItWas(asked, fromNativeId, sentence)
    const since = now()
    const answer = await step(sentence, () =>
      client.request<ThreadAnswer>('thread/fork', threadForkParams({ ...opened, fromNativeId }))
    )
    const id = answer?.thread?.id
    if (typeof id !== 'string' || !id) {
      throw new Error(`${sentence} (its answer has no id)${maybeLeft}`)
    }
    if (id === fromNativeId) throw new Error(`${sentence} (it answered with its source)`)
    try {
      mustAskOperator(sentence, answer)
      const kept = await goesOn(answer, id, was, opened)
      threadId = id
      keepsReadOnly(kept)
      return kept
    } catch (err) {
      const removed = await removeCopy(answer, id, fromNativeId, since)
      throw removed ? err : new Error(`${reason(err)}${maybeLeft}`, { cause: err })
    }
  }

  function keepsReadOnly(answer: ThreadAnswer): void {
    if (req.posture === undefined) readOnly = !canWrite(answer)
  }

  /**
   * Codex wrote the copy before Harnu could refuse it. Only what it names as a copy of this session, and
   * made after the request, is removed: an earlier copy is the operator's.
   */
  async function removeCopy(
    answer: ThreadAnswer,
    id: string,
    of: string,
    since: number
  ): Promise<boolean> {
    if (answer.thread?.forkedFromId !== of || !((madeAt(id) ?? 0) >= since)) return false
    try {
      await client.request('thread/delete', { threadId: id })
      return true
    } catch (err) {
      deps.log.warn(`[codex] could not remove the copy of a refused fork: ${reason(err)}`)
      return false
    }
  }

  /** In a session an agent started, a model answers. One that is read-only has the operator. */
  async function autoMode(): Promise<AutoMode | undefined> {
    if (!ofAgent || req.posture === 'read-only') return undefined
    // Its error can quote a line of the config.
    const policy = ownPolicy(await ownConfig().catch(() => undefined))
    return { policy, reviewer: 'auto_review' }
  }

  /** With the operator in the model's place where this Codex has no such model. */
  async function withReviewer<T>(mode: AutoMode, run: (mode: AutoMode) => Promise<T>): Promise<T> {
    try {
      return await run(mode)
    } catch (err) {
      if (!noSuchReviewer(err)) throw err
      return run({ ...mode, reviewer: 'user' })
    }
  }

  async function openThread(): Promise<ThreadAnswer> {
    const mode = await autoMode()
    const opened: ThreadRequest = {
      ...(await keepingOwn()),
      ...(deps.guardDir !== undefined ? { guard: codexGuardEntry(deps.guardDir) } : {})
    }
    // Only a new thread saves trust. Last before the start, so little can change in between.
    if (forkId === undefined && resumeId === undefined) {
      await mayStart(mode ? 'auto' : req.posture)
    }
    if (forkId !== undefined) return forkThread(opened, forkId)
    if (resumeId === undefined) {
      const sentence = 'Codex CLI could not start a session.'
      const startWith = (settings: ThreadRequest): Promise<ThreadAnswer> =>
        withOwner(LAUNCH_OWNER, 'job', () =>
          client.request<ThreadAnswer>('thread/start', threadStartParams(settings))
        )
      // An agent's prompt the operator started. Their own Ask keeps what their config adds to the folder.
      const ownFolderOnly = req.askedByAgent === true && req.posture === 'ask'
      const writes = mode || ownFolderOnly ? 'folder' : writesOf(req.posture)
      const asked = await hold({ ...opened, ownFolderOnly }, writes)
      const answer = await step(sentence, () =>
        mode
          ? withReviewer(mode, (settings) => startWith({ ...asked, auto: settings }))
          : startWith(asked)
      )
      const id = answer?.thread?.id
      if (typeof id !== 'string' || !id) throw new Error(`${sentence} (its answer has no id)`)
      mustAskOperator(sentence, answer, mode !== undefined)
      mustHold(answer)
      if (bound) bound.id = id
      threadId = id
      if (mode) {
        chosen = true
        auto = { id, ...(whoAnswers(answer) === 'operator' ? { failed: 'no-reviewer' } : {}) }
      }
      // A thread Harnu starts opens in the terminal only once it has a name (F1 S1).
      await step('Codex CLI could not name the new session, so its terminal cannot open it.', () =>
        client.request('thread/name/set', { threadId: id, name: threadName(req) })
      )
      // Before the terminal opens it, so that nothing the operator changes there is undone.
      await saveSettings(answer, id)
      return answer
    }
    const sentence = 'Codex CLI could not resume this session.'
    const { opened: again, was } = await asItWas(opened, resumeId, sentence)
    const answer = await step(sentence, () =>
      client.request<ThreadAnswer>(
        'thread/resume',
        threadResumeParams({ ...again, nativeId: resumeId })
      )
    ).catch((err: Error) => {
      throw HAS_A_WRITER.test(err.message) ? new Error(OPEN_ELSEWHERE, { cause: err }) : err
    })
    if (answer?.thread?.id !== resumeId) {
      throw new Error(`${sentence} (it answered with another session)`)
    }
    mustAskOperator(sentence, answer)
    const kept = await goesOn(answer, resumeId, was, again)
    threadId = resumeId
    lastBefore = was.last
    keepsReadOnly(kept)
    return kept
  }

  async function start(): Promise<string> {
    const mcpToken = req.mcp?.headers.Authorization?.replace(/^Bearer /, '')
    acquired = deps.servers.acquire(
      {
        ...codexServerSpec({
          bin,
          key,
          cwd: req.cwd,
          socketPath,
          ...(mcpToken ? { mcpToken } : {})
        }),
        owner: LAUNCH_OWNER
      },
      row
    )
    await step(
      'Codex CLI could not start its server. Run "codex app-server" in a terminal to see why.',
      () => acquired
    )
    await step('Codex CLI did not accept Harnu’s connection.', () => client.connect())
    const { thread } = await openThread()
    if (closing) throw closedEarly()

    const id = threadId as string
    const ref = { harnuSessionId: row, nativeId: id }
    const head = { ref, at: now() }
    const threadFold = createThreadFold({ ref, threadId: id, now })
    if (typeof lastBefore === 'string') threadFold.joinedIn(lastBefore)
    tell([
      { ...head, type: 'session.started', provider: CODEX_PROVIDER_ID, cwd: req.cwd },
      { ...head, type: 'identity.bound', harnuSessionId: row, nativeId: id },
      ...threadFold.status(thread?.status),
      // A new thread has used nothing yet: its first turn is counted from here. Codex itself tells the
      // count of a resumed one, and none of a copy before its first turn.
      ...(resumeId === undefined && forkId === undefined ? [noTokensYet(head)] : []),
      ...(readOnly ? [readOnlyHolds(head)] : [])
    ])
    fold = threadFold
    if (auto) tellWhat({ requestsAnsweredBy: auto.failed ?? 'auto' })
    if (auto?.failed) void tellNoReviewer()
    for (const run of held.splice(0)) run()
    void toolGate()
    return id
  }

  const ready = start().catch((err: unknown) => {
    held = []
    const early = closing !== undefined
    // Not awaited: the operator reads the reason now, and stopping the server takes seconds.
    close().catch((e: unknown) => deps.log.warn(`[codex] a failed launch: ${reason(e)}`))
    throw early ? closedEarly() : err
  })

  return {
    ready,
    get ask() {
      return fold && !silent ? client.request : undefined
    },
    async interrupt() {
      const turnId = fold?.activeTurn()
      if (silent || turnId === undefined) return
      await client.request('turn/interrupt', { threadId, turnId })
    },
    toolGate,
    answer: (requestId, answer) => (silent ? 'expired' : approvals.answer(requestId, answer)),
    say,
    close
  }
}
